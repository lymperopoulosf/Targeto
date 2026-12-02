import fs from "node:fs/promises";
import path from "node:path";

const INPUT_FILE = path.resolve("data/matches.json");
const OUT_DIR = path.resolve("data");

function extractYear(match) {
  const rawDate =
    match?.data?.match_date ||
    match?.match_date ||
    match?.date ||
    "";
  const str = String(rawDate);

  // Υποστήριξη π.χ. "2025-05-12", "12/05/2025", "12.05.2025", "2025"
  const fourDigit = str.match(/\b(19|20)\d{2}\b/);
  if (fourDigit) return Number(fourDigit[0]);

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.getUTCFullYear();
  }

  return null;
}

async function run() {
  const rawContent = await fs.readFile(INPUT_FILE, "utf8");
  const parsed = JSON.parse(rawContent);

  const matches = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.matches)
      ? parsed.matches
      : [];

  const lastCheck = parsed?.lastCheck ?? new Date().toISOString();
  const checkIntervalHours = Number(parsed?.checkIntervalHours ?? 6);

  const era1Matches = []; // 2014-2024 (και άγνωστη ημερομηνία)
  const era2Matches = []; // 2025-2035+

  for (const match of matches) {
    const year = extractYear(match);
    if (year !== null && year >= 2025) {
      era2Matches.push(match);
    } else {
      era1Matches.push(match);
    }
  }

  await fs.mkdir(OUT_DIR, { recursive: true });

  const file1Name = "matches-2014-2024.json";
  const file2Name = "matches-2025-2035.json";

  const payload1 = {
    range: "2014-2024",
    count: era1Matches.length,
    matches: era1Matches,
  };

  const payload2 = {
    range: "2025-2035",
    count: era2Matches.length,
    matches: era2Matches,
  };

  // Minified JSON (χωρίς περιττά κενά/αλλαγές γραμμής) για μικρότερο όγκο
  const out1Path = path.join(OUT_DIR, file1Name);
  const out2Path = path.join(OUT_DIR, file2Name);
  const indexPath = path.join(OUT_DIR, "index.json");

  await fs.writeFile(out1Path, JSON.stringify(payload1), "utf8");
  await fs.writeFile(out2Path, JSON.stringify(payload2), "utf8");

  const [stat1, stat2] = await Promise.all([
    fs.stat(out1Path),
    fs.stat(out2Path),
  ]);

  const indexPayload = {
    lastCheck,
    checkIntervalHours,
    totalMatches: matches.length,
    chunks: [
      {
        id: "2014-2024",
        label: "2014–2024",
        file: `./data/${file1Name}`,
        count: era1Matches.length,
      },
      {
        id: "2025-2035",
        label: "2025–2035",
        file: `./data/${file2Name}`,
        count: era2Matches.length,
      },
    ],
  };

  await fs.writeFile(indexPath, JSON.stringify(indexPayload, null, 2), "utf8");

  console.log("Ολοκληρώθηκε ο διαχωρισμός:");
  console.log(
    ` - ${file1Name}: ${era1Matches.length} αγώνες (${(stat1.size / (1024 * 1024)).toFixed(2)} MB)`
  );
  console.log(
    ` - ${file2Name}: ${era2Matches.length} αγώνες (${(stat2.size / (1024 * 1024)).toFixed(2)} MB)`
  );
  console.log(` - index.json: σύνολο ${matches.length} αγώνες`);
}

run().catch((err) => {
  console.error("Σφάλμα κατά τον διαχωρισμό:", err);
  process.exit(1);
});