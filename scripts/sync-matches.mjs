// scripts/sync-matches.mjs
import fs from "node:fs";
import path from "node:path";
import { processMatchData } from "../js/match-processor.js";

const DATA_DIR = path.resolve("data");
const FILE_ERA_1 = "matches-2014-2024.json";
const FILE_ERA_2 = "matches-2025-2035.json";
const INDEX_FILE = "index.json";
const LEGACY_FILE = "matches.json";
const API_BASE = "https://api.archery.org.gr/matches";

const args = process.argv.slice(2);
const modeArg = args.find((a) => !a.startsWith("--")) || "incremental";
const requireAthensSunday23 = args.includes("--athens-sunday-23");
const checkOnly = args.includes("--check-only");

function getAthensNowParts() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Athens",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    weekday: map.weekday,
    hour: Number(map.hour),
    minute: Number(map.minute),
  };
}

if (requireAthensSunday23) {
  const now = getAthensNowParts();
  if (now.weekday !== "Sun" || now.hour !== 23) {
    console.log(
      `Παράλειψη: τρέχουσα ώρα Αθήνας (${now.weekday} ${String(now.hour).padStart(2, "0")}:${String(now.minute).padStart(2, "0")}) — εκτέλεση μόνο Κυριακή 23:xx.`
    );
    process.exit(0);
  }
}

function readJsonSafe(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function extractYear(match) {
  const rawDate = match?.data?.match_date || match?.match_date || match?.date || "";
  const str = String(rawDate);
  const fourDigit = str.match(/\b(19|20)\d{2}\b/);
  if (fourDigit) return Number(fourDigit[0]);
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getUTCFullYear();
}

function loadExistingState() {
  const era1Path = path.join(DATA_DIR, FILE_ERA_1);
  const era2Path = path.join(DATA_DIR, FILE_ERA_2);
  const indexPath = path.join(DATA_DIR, INDEX_FILE);
  const legacyPath = path.join(DATA_DIR, LEGACY_FILE);

  const indexJson = readJsonSafe(indexPath, {});
  const era1Json = readJsonSafe(era1Path, {});
  const era2Json = readJsonSafe(era2Path, {});
  const legacyJson = readJsonSafe(legacyPath, {});

  const era1Matches = Array.isArray(era1Json)
    ? era1Json
    : Array.isArray(era1Json?.matches)
      ? era1Json.matches
      : [];
  const era2Matches = Array.isArray(era2Json)
    ? era2Json
    : Array.isArray(era2Json?.matches)
      ? era2Json.matches
      : [];
  const legacyMatches = Array.isArray(legacyJson?.matches) ? legacyJson.matches : [];

  const combined =
    era1Matches.length > 0 || era2Matches.length > 0
      ? [...era1Matches, ...era2Matches]
      : legacyMatches;

  return {
    lastCheck: indexJson.lastCheck || legacyJson.lastCheck || null,
    checkIntervalHours: Number(indexJson.checkIntervalHours || legacyJson.checkIntervalHours || 6),
    matches: combined,
  };
}

async function fetchOneMatch(id) {
  const url = `${API_BASE}/${id}/results`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "ArcheryStaticSync/1.0" },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const processed = processMatchData(json);
    if (!processed) return null;

    const hasName = Boolean(json?.match_name || json?.data?.match_name);
    const hasLeagues = Array.isArray(processed.leagues) && processed.leagues.length > 0;
    if (!hasName && !hasLeagues) return null;

    return { matchId: String(id), data: processed };
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scanRange(startId, endId, matchesMap, stopAfterConsecutiveEmpty = 0) {
  let addedOrUpdated = 0;
  let consecutiveEmpty = 0;

  for (let id = startId; id <= endId; id++) {
    const key = String(id);
    const fetched = await fetchOneMatch(id);

    if (fetched) {
      matchesMap.set(key, fetched);
      addedOrUpdated++;
      consecutiveEmpty = 0;
      console.log(`+ Αγώνας ID ${id}: ${fetched.data.match_name}`);
    } else {
      consecutiveEmpty++;
      if (stopAfterConsecutiveEmpty > 0 && consecutiveEmpty >= stopAfterConsecutiveEmpty) {
        console.log(`Διακοπή σάρωσης στο ID ${id} μετά από ${consecutiveEmpty} διαδοχικά κενά IDs.`);
        break;
      }
    }

    await sleep(60);
  }

  return addedOrUpdated;
}

async function run() {
  const existing = loadExistingState();
  const matchesMap = new Map();

  for (const item of existing.matches) {
    const id = String(item.matchId ?? item.id ?? "").trim();
    if (id && item.data) {
      matchesMap.set(id, { matchId: id, data: item.data });
    }
  }

  let changedCount = 0;

  if (!checkOnly) {
    if (modeArg === "initial") {
      console.log("Εκκίνηση αρχικού σκαναρίσματος αγώνων 0..848...");
      for (let id = 0; id <= 848; id++) {
        const key = String(id);
        if (matchesMap.has(key)) continue;
        const fetched = await fetchOneMatch(id);
        if (fetched) {
          matchesMap.set(key, fetched);
          changedCount++;
          console.log(`+ Νέος αγώνας ID ${id}: ${fetched.data.match_name}`);
        }
        await sleep(60);
      }
    } else {
      const numericIds = Array.from(matchesMap.keys())
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n) && n >= 0);

      const maxExistingId = numericIds.length > 0 ? Math.max(...numericIds) : 848;
      const startId = maxExistingId + 1;
      const endId = startId + 60;

      console.log(`Έλεγχος για νέους αγώνες από ID ${startId} έως ${endId}...`);
      changedCount = await scanRange(startId, endId, matchesMap, 15);
    }
  } else {
    console.log("Λειτουργία --check-only: ενημέρωση μόνο ώρας ελέγχου (lastCheck).");
  }

  const sortById = (a, b) => {
    const na = Number(a.matchId);
    const nb = Number(b.matchId);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a.matchId).localeCompare(String(b.matchId));
  };

  const allSorted = Array.from(matchesMap.values()).sort(sortById);
  const era1Matches = [];
  const era2Matches = [];

  for (const item of allSorted) {
    const year = extractYear(item);
    if (year !== null && year >= 2025) {
      era2Matches.push(item);
    } else {
      era1Matches.push(item);
    }
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(DATA_DIR, FILE_ERA_1),
    JSON.stringify({ range: "2014-2024", count: era1Matches.length, matches: era1Matches }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(DATA_DIR, FILE_ERA_2),
    JSON.stringify({ range: "2025-2035", count: era2Matches.length, matches: era2Matches }),
    "utf8"
  );

  const indexPayload = {
    lastCheck: new Date().toISOString(),
    checkIntervalHours: existing.checkIntervalHours || 6,
    totalMatches: allSorted.length,
    chunks: [
      { id: "2014-2024", label: "2014–2024", file: `./data/${FILE_ERA_1}`, count: era1Matches.length },
      { id: "2025-2035", label: "2025–2035", file: `./data/${FILE_ERA_2}`, count: era2Matches.length },
    ],
  };

  fs.writeFileSync(path.join(DATA_DIR, INDEX_FILE), JSON.stringify(indexPayload, null, 2), "utf8");

  console.log(
    `Ολοκληρώθηκε. Νέοι/ενημερωμένοι: ${changedCount} | 2014-2024: ${era1Matches.length} | 2025-2035: ${era2Matches.length}`
  );
}

run().catch((err) => {
  console.error("Σφάλμα συγχρονισμού:", err);
  process.exit(1);
});