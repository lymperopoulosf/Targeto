// scripts/excel-to-matches.mjs
import fs from "node:fs";
import path from "node:path";
import XLSX from "xlsx";

const [, , excelArg, outDirArg] = process.argv;

if (!excelArg) {
  console.error("Χρήση: node scripts/excel-to-matches.mjs <διαδρομη_αρχειου.xlsx> [data]");
  process.exit(1);
}

const excelPath = path.resolve(excelArg);
const outDir = path.resolve(outDirArg || "data");

const FILE_ERA_1 = "matches-2014-2024.json";
const FILE_ERA_2 = "matches-2025-2035.json";
const INDEX_FILE = "index.json";

function normalizeRow(row) {
  return Object.entries(row).reduce((acc, [key, value]) => {
    const cleanKey = String(key).trim().toLowerCase().replace(/[\s-]+/g, "_");
    acc[cleanKey] = value;
    return acc;
  }, {});
}

function textVal(v) {
  return v === undefined || v === null ? "" : String(v).trim();
}

function numVal(v, fallback = 0) {
  const t = textVal(v);
  if (!t) return fallback;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
}

function intVal(v, fallback = 0) {
  const n = Number(textVal(v));
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function rankVal(v) {
  const t = textVal(v);
  if (!t || t === "-" || t.toLowerCase() === "null") return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function boolVal(v) {
  const norm = textVal(v).toLowerCase();
  return v === true || norm === "true" || norm === "1" || norm === "yes" || norm === "ναι";
}

function arrowsVal(v) {
  const t = textVal(v);
  if (!t) return [];
  try {
    const parsed = JSON.parse(t);
    return Array.isArray(parsed) ? parsed.map(String) : [t];
  } catch {
    return [t];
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

function readJsonSafe(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

const workbook = XLSX.readFile(excelPath);
const matchesSheet = workbook.Sheets.Matches;
if (!matchesSheet) {
  console.error("Σφάλμα: Το αρχείο Excel πρέπει να περιέχει φύλλο 'Matches'.");
  process.exit(1);
}

const matchRows = XLSX.utils.sheet_to_json(matchesSheet, { defval: "" }).map(normalizeRow);
const resultsSheet = workbook.Sheets.Results;
const resultRows = resultsSheet
  ? XLSX.utils.sheet_to_json(resultsSheet, { defval: "" }).map(normalizeRow)
  : [];

const importedMap = new Map();

for (const row of matchRows) {
  const matchId = textVal(row.match_id);
  if (!matchId) continue;

  importedMap.set(matchId, {
    matchId,
    data: {
      match_name: textVal(row.match_name) || `Match ${matchId}`,
      match_type: textVal(row.match_type),
      match_date: textVal(row.match_date),
      match_location: textVal(row.match_location),
      has_scores: textVal(row.has_scores) ? boolVal(row.has_scores) : false,
      leagues: [],
    },
  });
}

const leagueGroups = new Map();

for (const row of resultRows) {
  const matchId = textVal(row.match_id);
  const entry = importedMap.get(matchId);
  if (!entry) continue;

  const leagueName = textVal(row.league) || "Unknown League";
  if (!leagueGroups.has(matchId)) {
    leagueGroups.set(matchId, new Map());
  }
  const byLeague = leagueGroups.get(matchId);
  if (!byLeague.has(leagueName)) {
    byLeague.set(leagueName, []);
  }

  byLeague.get(leagueName).push({
    name: textVal(row.name) || "Unknown",
    team: textVal(row.team) || "-",
    target: textVal(row.target) || "-",
    score: numVal(row.score, 0),
    rank: rankVal(row.rank),
    r1: numVal(row.r1, "-"),
    r2: numVal(row.r2, "-"),
    tens: intVal(row.tens, 0),
    nines: intVal(row.nines, 0),
    arrows_list: arrowsVal(row.arrows_list),
    arrows_csv: textVal(row.arrows_csv),
  });
}

for (const [matchId, entry] of importedMap.entries()) {
  const byLeague = leagueGroups.get(matchId);
  entry.data.leagues = byLeague
    ? Array.from(byLeague.entries()).map(([name, players]) => ({ name, players }))
    : [];

  if (!textVal(matchRows.find((r) => textVal(r.match_id) === matchId)?.has_scores)) {
    entry.data.has_scores = entry.data.leagues.some((l) =>
      l.players.some((p) => Number(p.score || 0) > 0)
    );
  }
}

const era1Path = path.join(outDir, FILE_ERA_1);
const era2Path = path.join(outDir, FILE_ERA_2);
const indexPath = path.join(outDir, INDEX_FILE);
const legacyPath = path.join(outDir, "matches.json");

const existingIndex = readJsonSafe(indexPath, {});
const existingLegacy = readJsonSafe(legacyPath, { matches: [] });

const era1Raw = readJsonSafe(era1Path, {});
const era2Raw = readJsonSafe(era2Path, {});

const era1List = Array.isArray(era1Raw) ? era1Raw : Array.isArray(era1Raw?.matches) ? era1Raw.matches : [];
const era2List = Array.isArray(era2Raw) ? era2Raw : Array.isArray(era2Raw?.matches) ? era2Raw.matches : [];

const mergedById = new Map();
for (const m of [...era1List, ...era2List, ...(Array.isArray(existingLegacy?.matches) ? existingLegacy.matches : [])]) {
  const id = String(m?.matchId ?? m?.id ?? "").trim();
  if (id && m?.data) mergedById.set(id, { matchId: id, data: m.data });
}
for (const [id, m] of importedMap.entries()) {
  mergedById.set(id, m);
}

const era1Matches = [];
const era2Matches = [];

for (const item of mergedById.values()) {
  const year = extractYear(item);
  if (year !== null && year >= 2025) {
    era2Matches.push(item);
  } else {
    era1Matches.push(item);
  }
}

const sortById = (a, b) => {
  const na = Number(a.matchId);
  const nb = Number(b.matchId);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return String(a.matchId).localeCompare(String(b.matchId));
};

era1Matches.sort(sortById);
era2Matches.sort(sortById);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(era1Path, JSON.stringify({ range: "2014-2024", count: era1Matches.length, matches: era1Matches }), "utf8");
fs.writeFileSync(era2Path, JSON.stringify({ range: "2025-2035", count: era2Matches.length, matches: era2Matches }), "utf8");

const checkIntervalHours = Number(existingIndex.checkIntervalHours || existingLegacy.checkIntervalHours || 6);
const indexPayload = {
  lastCheck: new Date().toISOString(),
  checkIntervalHours,
  totalMatches: era1Matches.length + era2Matches.length,
  chunks: [
    { id: "2014-2024", label: "2014–2024", file: `./data/${FILE_ERA_1}`, count: era1Matches.length },
    { id: "2025-2035", label: "2025–2035", file: `./data/${FILE_ERA_2}`, count: era2Matches.length },
  ],
};

fs.writeFileSync(indexPath, JSON.stringify(indexPayload, null, 2), "utf8");

console.log(
  `Ολοκληρώθηκε: εισηγμένοι ${importedMap.size} αγώνες | 2014-2024: ${era1Matches.length} | 2025-2035: ${era2Matches.length}`
);