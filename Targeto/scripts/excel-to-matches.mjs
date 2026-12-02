// scripts/excel-to-matches.mjs
import fs from "node:fs";
import path from "node:path";
import XLSX from "xlsx";

const [, , excelArg, outArg] = process.argv;

if (!excelArg) {
  console.error("Χρήση: node scripts/excel-to-matches.mjs <διαδρομη_αρχειου.xlsx> [data/matches.json]");
  process.exit(1);
}

const excelPath = path.resolve(excelArg);
const outPath = path.resolve(outArg || "data/matches.json");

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

const leagueGroups = new Map(); // matchId -> Map(leagueName -> players[])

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

  if (typeof entry.data.has_scores !== "boolean") {
    entry.data.has_scores = entry.data.leagues.some((l) =>
      l.players.some((p) => Number(p.score || 0) > 0)
    );
  } else if (!textVal(matchRows.find((r) => textVal(r.match_id) === matchId)?.has_scores)) {
    entry.data.has_scores = entry.data.leagues.some((l) =>
      l.players.some((p) => Number(p.score || 0) > 0)
    );
  }
}

// Συγχώνευση με υπάρχον data/matches.json αν υπάρχει
let existing = { lastCheck: null, checkIntervalHours: 6, matches: [] };
if (fs.existsSync(outPath)) {
  try {
    const parsedExisting = JSON.parse(fs.readFileSync(outPath, "utf8"));
    existing = {
      lastCheck: parsedExisting.lastCheck || null,
      checkIntervalHours: Number(parsedExisting.checkIntervalHours || 6),
      matches: Array.isArray(parsedExisting.matches) ? parsedExisting.matches : [],
    };
  } catch {
    // Αν είναι κενό/κατεστραμμένο, ξεκινάμε καθαρά
  }
}

const mergedById = new Map();
for (const m of existing.matches) {
  const id = String(m.matchId || m.id || "").trim();
  if (id) mergedById.set(id, { matchId: id, data: m.data });
}
for (const [id, m] of importedMap.entries()) {
  mergedById.set(id, m);
}

const outputPayload = {
  lastCheck: new Date().toISOString(),
  checkIntervalHours: existing.checkIntervalHours || 6,
  matches: Array.from(mergedById.values()),
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(outputPayload, null, 2), "utf8");

console.log(
  `Ολοκληρώθηκε: ενημερώθηκαν/εισήχθησαν ${importedMap.size} αγώνες (σύνολο στο αρχείο: ${outputPayload.matches.length}) στο ${outPath}.`
);