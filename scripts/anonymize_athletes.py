import hashlib
import json
import os
import re
import unicodedata
from pathlib import Path

DATA_DIR = Path("data")
HASH_OUTPUT_PATH = Path("config/anonymized_hashes.json")
SECRET_ENV_LIST = os.getenv("ANONYMIZE_ATHLETES_LIST", "").strip()


def normalize_name(name: str) -> str:
    """Αφαιρεί τόνους, περιττά κενά και μετατρέπει σε πεζά για ακριβές ταίριασμα."""
    if not name:
        return ""
    text = unicodedata.normalize("NFD", str(name))
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    text = re.sub(r"\s+", " ", text).strip().lower()
    return text


def name_variants(name: str) -> set[str]:
    """Επιστρέφει παραλλαγές σειράς ('επώνυμο όνομα' και 'όνομα επώνυμο')."""
    norm = normalize_name(name)
    if not norm:
        return set()
    parts = norm.split(" ")
    variants = {norm}
    if len(parts) == 2:
        variants.add(f"{parts[1]} {parts[0]}")
    return variants


def make_pseudonym(normalized_key: str) -> str:
    """Δημιουργεί σταθερό ανώνυμο ψευδώνυμο ανά αθλητή."""
    digest = hashlib.sha256(normalized_key.encode("utf-8")).hexdigest()[:4].upper()
    return f"Ανώνυμος Αθλητής #{digest}"


def sha256_prefix(text: str, length: int = 16) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:length]


def load_target_athletes() -> dict[str, str]:
    """Φορτώνει τους αθλητές από το GitHub Secret ANONYMIZE_ATHLETES_LIST (ασφαλές για public repo)."""
    raw_names: list[str] = []
    if SECRET_ENV_LIST:
        for line in re.split(r"[\n,;]+", SECRET_ENV_LIST):
            val = line.strip()
            if val:
                raw_names.append(val)

    lookup: dict[str, str] = {}
    for raw in raw_names:
        canonical = normalize_name(raw)
        if not canonical:
            continue
        pseudo = make_pseudonym(canonical)
        for v in name_variants(raw):
            lookup[v] = pseudo

    return lookup


def write_clean_json(path: Path, payload: object) -> None:
    """Γράφει έγκυρο JSON καθαρά από την αρχή σε προσωρινό αρχείο και αντικαθιστά με ασφάλεια."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(serialized)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, path)


def export_hashes_file(lookup: dict[str, str]) -> None:
    """Εξάγει έγκυρο χάρτη {sha256_16: ψευδώνυμο} για το Live Score στο js/app.js."""
    hash_map = {sha256_prefix(k, 16): v for k, v in lookup.items()}
    write_clean_json(HASH_OUTPUT_PATH, hash_map)
    print(f"Ενημερώθηκε το {HASH_OUTPUT_PATH} με {len(hash_map)} hashes.")


def anonymize_node(obj, lookup: dict[str, str]) -> int:
    """Αναδρομική ανωνυμοποίηση ονομάτων αθλητών σε JSON δομές."""
    changes = 0
    if isinstance(obj, dict):
        for key, val in obj.items():
            if isinstance(val, str) and key.lower() in {"name", "athlete", "player", "fullname", "αθλητης"}:
                norm = normalize_name(val)
                if norm in lookup and val != lookup[norm]:
                    obj[key] = lookup[norm]
                    changes += 1
            else:
                changes += anonymize_node(val, lookup)
    elif isinstance(obj, list):
        for item in obj:
            changes += anonymize_node(item, lookup)
    return changes


def main():
    lookup = load_target_athletes()
    export_hashes_file(lookup)

    if not lookup or not DATA_DIR.exists():
        print("Δεν υπάρχουν δηλωμένοι αθλητές ή φάκελος data/.")
        return

    total_changes = 0
    for json_file in sorted(DATA_DIR.glob("matches*.json")):
        with open(json_file, "r", encoding="utf-8") as f:
            data = json.load(f)

        file_changes = anonymize_node(data, lookup)
        if file_changes > 0:
            write_clean_json(json_file, data)
            print(f"{json_file.name}: ανωνυμοποιήθηκαν {file_changes} εγγραφές.")
            total_changes += file_changes

    print(f"Ολοκληρώθηκε. Σύνολο αλλαγών: {total_changes}")


if __name__ == "__main__":
    main()
