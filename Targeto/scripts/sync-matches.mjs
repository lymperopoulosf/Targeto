// scripts/sync-matches.mjs
import fs from "node:fs";
import path from "node:path";
import { processMatchData } from "../js/match-processor.js";

const DATA_FILE = path.resolve("data/matches.json");
const API_BASE = "https://api.archery.org.gr/matches";

const args = process.argv.slice(2);
const modeArg = args.find((a) => !a.startsWith("--")) || "incremental";
const requireAthensSunday23 = args.includes("--athens-sunday-23");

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
    weekday: map.weekday, // "Sun" στην αγγλική locale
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

function loadExistingData() {
  if (!fs.existsSync(DATA_FILE)) {
    return { lastCheck: null, checkIntervalHours: 6, matches: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return {
      lastCheck: raw.lastCheck || null,
      checkIntervalHours: Number(raw.checkIntervalHours || 6),
      matches: Array.isArray(raw.matches) ? raw.matches : [],
    };
  } catch {
    return { lastCheck: null, checkIntervalHours: 6, matches: [] };
  }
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

    // Αν δεν έχει κανένα όνομα αγώνα και καμία κατηγορία/παίκτη, μάλλον είναι κενό ID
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
  const existing = loadExistingData();
  const matchesMap = new Map();

  for (const item of existing.matches) {
    const id = String(item.matchId ?? item.id ?? "").trim();
    if (id && item.data) {
      matchesMap.set(id, { matchId: id, data: item.data });
    }
  }

  let changedCount = 0;

  if (modeArg === "initial") {
    // Μία φορά αρχικό σκανάρισμα 0..848 (παραλείπει όσα ήδη υπάρχουν στο matchesMap αν θέλεις, ή τα συμπληρώνει)
    console.log("Εκκίνηση αρχικού σκαναρίσματος αγώνων 0..848...");
    for (let id = 0; id <= 848; id++) {
      const key = String(id);
      if (matchesMap.has(key)) continue; // Δεν ξανατραβάει όσα ήδη έχει
      const fetched = await fetchOneMatch(id);
      if (fetched) {
        matchesMap.set(key, fetched);
        changedCount++;
        console.log(`+ Νέος αγώνας ID ${id}: ${fetched.data.match_name}`);
      }
      await sleep(60);
    }
  } else {
    // Εβδομαδιαίος έλεγχος: μόνο μετά το μεγαλύτερο υπάρχον ID (χωρίς να ξανατραβάει το 0..848)
    const numericIds = Array.from(matchesMap.keys())
      .map((k) => Number(k))
      .filter((n) => Number.isInteger(n) && n >= 0);

    const maxExistingId = numericIds.length > 0 ? Math.max(...numericIds) : 848;
    const startId = maxExistingId + 1;
    const endId = startId + 60;

    console.log(`Εβδομαδιαίος έλεγχος για νέους αγώνες από ID ${startId} έως ${endId}...`);
    changedCount = await scanRange(startId, endId, matchesMap, 15);
  }

  // Ταξινόμηση κατά αριθμητικό matchId αν είναι αριθμός
  const sortedMatches = Array.from(matchesMap.values()).sort((a, b) => {
    const na = Number(a.matchId);
    const nb = Number(b.matchId);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a.matchId).localeCompare(String(b.matchId));
  });

  const updatedPayload = {
    lastCheck: new Date().toISOString(),
    checkIntervalHours: existing.checkIntervalHours || 6,
    matches: sortedMatches,
  };

  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(updatedPayload, null, 2), "utf8");

  console.log(
    `Ολοκληρώθηκε. Νέοι/ενημερωμένοι αγώνες: ${changedCount}. Σύνολο αγώνων στο data/matches.json: ${sortedMatches.length}.`
  );
}

run().catch((err) => {
  console.error("Σφάλμα συγχρονισμού:", err);
  process.exit(1);
});