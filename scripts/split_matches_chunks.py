import argparse
import json
import re
import shutil
from datetime import datetime
from pathlib import Path


def extract_year(match_obj: dict) -> int | None:
    """Προσπαθεί να εντοπίσει το έτος του αγώνα από γνωστά πεδία ημερομηνίας/κωδικού."""
    if not isinstance(match_obj, dict):
        return None

    data = match_obj.get("data") if isinstance(match_obj.get("data"), dict) else {}
    candidates = [
        data.get("match_date"),
        match_obj.get("match_date"),
        data.get("date"),
        match_obj.get("date"),
        data.get("match_name"),
        match_obj.get("match_name"),
    ]

    for val in candidates:
        if not val:
            continue
        text = str(val)
        # Αναζήτηση 4-ψήφιου έτους (π.χ. 2014..2024)
        for m in re.finditer(r"\b(19\d{2}|20\d{2})\b", text):
            yr = int(m.group(1))
            if 2000 <= yr <= 2035:
                return yr

    return None


def load_matches_list(raw: object) -> tuple[list, str, dict]:
    """Επιστρέφει (λίστα_αγώνων, μορφή_δομής, περιβάλλων_dict)."""
    if isinstance(raw, list):
        return raw, "list", {}
    if isinstance(raw, dict):
        if isinstance(raw.get("matches"), list):
            wrapper = {k: v for k, v in raw.items() if k != "matches"}
            return raw["matches"], "dict_matches", wrapper
    raise ValueError("Μη αναμενόμενη δομή στο matches-2014-2024.json (αναμενόταν list ή dict με 'matches').")


def write_json_atomic(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(content)
        f.flush()
    tmp_path.replace(path)


def format_payload(items: list, structure: str, wrapper: dict) -> object:
    if structure == "list":
        return items
    out = dict(wrapper)
    out["matches"] = items
    return out


def split_matches_file(
    source_path: Path,
    data_dir: Path,
    parts_count: int = 2,
    max_mib: float = 20.0,
) -> list[Path]:
    with open(source_path, "r", encoding="utf-8") as f:
        raw = json.load(f)

    matches, structure, wrapper = load_matches_list(raw)
    total = len(matches)
    if total == 0:
        raise ValueError("Το αρχείο δεν περιέχει αγώνες για διαίρεση.")

    # Διατηρούμε χρονική/εγγραφική σειρά και σπάμε σε ισορροπημένα chunks
    chunks: list[list] = []
    num_chunks = max(2, parts_count)
    base_size, remainder = divmod(total, num_chunks)
    cursor = 0
    for i in range(num_chunks):
        sz = base_size + (1 if i < remainder else 0)
        part = matches[cursor : cursor + sz]
        cursor += sz
        if part:
            chunks.append(part)

    # Αν κάποιο chunk υπερβαίνει το max_mib, το ξανασπάμε δυναμικά
    max_bytes = int(max_mib * 1024 * 1024)
    refined_chunks: list[list] = []
    for part in chunks:
        estimated_bytes = len(json.dumps(format_payload(part, structure, wrapper), ensure_ascii=False).encode("utf-8"))
        if estimated_bytes > max_bytes and len(part) > 1:
            mid = len(part) // 2
            refined_chunks.append(part[:mid])
            refined_chunks.append(part[mid:])
        else:
            refined_chunks.append(part)

    # Υπολογισμός ετικετών ετών ανά chunk (π.χ. 2014-2019, 2020-2024)
    created_files: list[Path] = []
    used_names: set[str] = set()
    prev_end_year = 2014

    for idx, part in enumerate(refined_chunks):
        years = [y for y in (extract_year(m) for m in part) if y is not None]
        if years:
            start_yr = min(years)
            end_yr = max(years)
        else:
            start_yr = prev_end_year
            end_yr = 2024 if idx == len(refined_chunks) - 1 else start_yr

        if idx == 0 and start_yr > 2014:
            start_yr = 2014
        if idx == len(refined_chunks) - 1 and end_yr < 2024:
            end_yr = 2024

        prev_end_year = min(2024, end_yr + 1)
        base_name = f"matches-{start_yr}-{end_yr}.json"
        if base_name in used_names:
            base_name = f"matches-{start_yr}-{end_yr}-part{idx + 1}.json"
        used_names.add(base_name)

        out_path = data_dir / base_name
        write_json_atomic(out_path, format_payload(part, structure, wrapper))
        size_mib = out_path.stat().st_size / (1024 * 1024)
        print(f"Δημιουργήθηκε {out_path.name}: {len(part)} αγώνες ({size_mib:.2f} MiB)")
        created_files.append(out_path)

    return created_files


def update_index_json(index_path: Path, data_dir: Path, new_chunk_files: list[Path], archive_old: bool = True) -> None:
    if index_path.exists():
        with open(index_path, "r", encoding="utf-8") as f:
            index_data = json.load(f)
        if not isinstance(index_data, dict):
            index_data = {}
    else:
        index_data = {}

    existing_chunks = index_data.get("chunks")
    if not isinstance(existing_chunks, list):
        existing_chunks = []

    new_entries = []
    for p in new_chunk_files:
        rel_file = f"./data/{p.name}"
        count = 0
        try:
            with open(p, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, list):
                count = len(loaded)
            elif isinstance(loaded, dict) and isinstance(loaded.get("matches"), list):
                count = len(loaded["matches"])
        except Exception:
            count = 0

        new_entries.append({
            "file": rel_file,
            "count": count,
        })

    new_file_set = {e["file"] for e in new_entries}
    remaining_entries = []
    for item in existing_chunks:
        if not isinstance(item, dict):
            continue
        f_val = str(item.get("file", "")).strip()
        if not f_val:
            continue
        # Αφαιρούμε το παλιό matches-2014-2024.json (ή το αρχειοθετούμε αν ζητηθεί)
        if f_val.endswith("/matches-2014-2024.json") or f_val == "data/matches-2014-2024.json":
            if archive_old:
                item_copy = dict(item)
                item_copy["archived"] = True
                remaining_entries.append(item_copy)
            continue
        if f_val not in new_file_set:
            remaining_entries.append(item)

    index_data["chunks"] = new_entries + [e for e in remaining_entries if not e.get("archived")]
    index_data["updatedAt"] = datetime.utcnow().isoformat(timespec="seconds") + "Z"

    write_json_atomic(index_path, index_data)
    print(f"Ενημερώθηκε το {index_path} με {len(index_data['chunks'])} ενεργά chunks.")


def main():
    parser = argparse.ArgumentParser(
        description="Σπάει το data/matches-2014-2024.json σε μικρότερα chunks (<25 MiB) και ενημερώνει το data/index.json."
    )
    parser.add_argument(
        "--source",
        default="data/matches-2014-2024.json",
        help="Διαδρομή αρχικού αρχείου (προεπιλογή: data/matches-2014-2024.json)",
    )
    parser.add_argument(
        "--data-dir",
        default="data",
        help="Φάκελος δεδομένων (προεπιλογή: data)",
    )
    parser.add_argument(
        "--index-file",
        default="data/index.json",
        help="Διαδρομή index.json (προεπιλογή: data/index.json)",
    )
    parser.add_argument(
        "--parts",
        type=int,
        default=2,
        help="Αρχικός αριθμός κομματιών (προεπιλογή: 2)",
    )
    parser.add_argument(
        "--max-mib",
        type=float,
        default=20.0,
        help="Μέγιστο επιθυμητό μέγεθος ανά chunk σε MiB (προεπιλογή: 20.0, κάτω από το όριο 25 MiB)",
    )
    parser.add_argument(
        "--delete-source",
        action="store_true",
        help="Διαγράφει το αρχικό matches-2014-2024.json αφού δημιουργηθούν τα νέα chunks",
    )
    parser.add_argument(
        "--move-source-to",
        default="",
        help="Μετακινεί το αρχικό matches-2014-2024.json σε άλλον φάκελο (π.χ. archive/matches-2014-2024.json)",
    )

    args = parser.parse_args()
    source_path = Path(args.source)
    data_dir = Path(args.data_dir)
    index_path = Path(args.index_file)

    if not source_path.exists():
        raise FileNotFoundError(f"Δεν βρέθηκε το αρχείο: {source_path}")

    created_files = split_matches_file(
        source_path=source_path,
        data_dir=data_dir,
        parts_count=args.parts,
        max_mib=args.max_mib,
    )
    update_index_json(
        index_path=index_path,
        data_dir=data_dir,
        new_chunk_files=created_files,
        archive_old=False,
    )

    if args.move_source_to:
        dest = Path(args.move_source_to)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source_path), str(dest))
        print(f"Μετακινήθηκε το αρχικό αρχείο στο {dest}")
    elif args.delete_source:
        source_path.unlink()
        print(f"Διαγράφηκε το αρχικό αρχείο {source_path}")


if __name__ == "__main__":
    main()
