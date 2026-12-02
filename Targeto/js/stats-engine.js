// js/stats-engine.js

export function asNumber(value) {
  if (value === null || value === undefined || value === "") return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function asRank(value) {
  if (value === null || value === undefined || value === "" || value === "-") {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.trunc(parsed);
}

export function asYear(value) {
  const match = String(value || "").match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : "Άγνωστο";
}

export function normalizeLowerNoAccents(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("el-GR")
    .trim();
}

export function normalizeGreekUpper(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleUpperCase("el-GR");
}

export function getVenueType(data) {
  const explicit = normalizeLowerNoAccents(data?.match_type);
  if (
    explicit.includes("indoor") ||
    explicit.includes("closed") ||
    explicit.includes("κλειστ")
  ) {
    return "indoor";
  }
  if (
    explicit.includes("outdoor") ||
    explicit.includes("open") ||
    explicit.includes("ανοιχτ")
  ) {
    return "outdoor";
  }

  const matchName = normalizeLowerNoAccents(data?.match_name);
  if (/(^|[^α-ωa-z])κ\s*\.\s*χ\.?([^α-ωa-z]|$)/i.test(matchName)) {
    return "indoor";
  }
  if (/(^|[^α-ωa-z])α\s*\.\s*χ\.?([^α-ωa-z]|$)/i.test(matchName)) {
    return "outdoor";
  }

  const searchable = `${matchName} ${normalizeLowerNoAccents(data?.match_location)}`;
  if (/(κ\s*\/\s*χ|indoor|closed|κλειστ|γυμναστ|hall)/i.test(searchable)) {
    return "indoor";
  }
  if (/(α\s*\/\s*χ|outdoor|open|ανοιχτ|field)/i.test(searchable)) {
    return "outdoor";
  }
  return "unknown";
}

export function isChampionshipOrCupMatch(data) {
  const searchable = [data?.match_name, data?.match_type]
    .filter(Boolean)
    .map(normalizeGreekUpper)
    .join(" ");

  return (
    /ΠΡΩΤΑΘΛΗΜ|ΚΥΠΕΛ/.test(searchable) ||
    /(^|[^A-Z])(CHAMPIONSHIP|CUP)(S)?([^A-Z]|$)/.test(searchable)
  );
}

export function isExcludedCategory(categoryName = "") {
  const text = normalizeLowerNoAccents(categoryName);
  if (!text) return false;

  return (
    /(αναπτυξιακ|development)/i.test(text) ||
    /(^|[^a-zα-ω])(trials?|δοκιμαστικ\w*|επιλογ\w*)([^a-zα-ω]|$)/i.test(text)
  );
}

export function isYouthCategory(categoryName = "") {
  const text = normalizeLowerNoAccents(categoryName);
  if (!text) return false;

  return (
    /\bu\s*[-]?\s*(10|11|12|13|14|15|16|17|18|20|21|23)\b/i.test(text) ||
    /(cadet|cadets|junior|juniors|youth|under\s*18|under\s*21|under\s*15)/i.test(
      text
    ) ||
    /(παμπαιδ\w*|παγκορασιδ\w*|παιδ\w*|κορασιδ\w*|νεανιδ\w*|εφηβ\w*|ανηλικ\w*)/i.test(
      text
    )
  );
}

export function getAgeCategory(categoryName = "") {
  const isYouth = isYouthCategory(categoryName);
  if (isYouth) {
    return {
      isYouth: true,
      isAdult: false,
      key: "youth",
      label: "Νέων / Ανήλικοι",
    };
  }

  return {
    isYouth: false,
    isAdult: true,
    key: "adult",
    label: "Ενήλικοι",
  };
}

/**
 * Εξάγει είδος τόξου (Recurve, Compound, Barebow, Traditional, Άλλο)
 * και αγωνιστική κατηγορία (Α' vs Β') από το όνομα κατηγορίας.
 */
export function parseCategoryMeta(categoryName = "") {
  const upper = normalizeGreekUpper(categoryName);

  let bowType = "other";
  let bowLabel = "Άλλο";

  if (/ΣΥΝΘΕΤ|COMPOUND/.test(upper)) {
    bowType = "compound";
    bowLabel = "Compound";
  } else if (/BAREBOW|ΒΑΡΕΜΠΟΟΥ|ΓΥΜΝΟ/.test(upper)) {
    bowType = "barebow";
    bowLabel = "Barebow";
  } else if (/ΠΑΡΑΔΟΣΙΑΚ|TRADITIONAL|LONGBOW/.test(upper)) {
    bowType = "traditional";
    bowLabel = "Παραδοσιακό";
  } else if (/ΟΛΥΜΠΙΑΚ|RECURVE/.test(upper)) {
    bowType = "recurve";
    bowLabel = "Recurve";
  }

  // Εντοπισμός Β' κατηγορίας (π.χ. "... ΑΝΔΡΩΝ Β", "... ΓΥΝΑΙΚΩΝ Β", "... Β' ΚΑΤ")
  const isClassB =
    /(?:^|[\s()\-_/])(Β|B)(?:['΄’])?(?:$|[\s()\-_/])/.test(upper) ||
    /(?:^|[\s()\-_/])ΚΑΤ(?:ΗΓΟΡΙΑ)?\.?\s*(Β|B)(?:['΄’])?(?:$|[\s()\-_/])/.test(upper);

  return {
    bowType,
    bowLabel,
    division: isClassB ? "B" : "A",
    divisionLabel: isClassB ? "Β' Κατ." : "Α' Κατ.",
  };
}

export function buildStatisticsForMatches(matchesList, options = {}) {
  const matches = Array.isArray(matchesList) ? matchesList : [];
  const excludeChampionshipOrCups =
    options.excludeChampionshipOrCups !== undefined
      ? Boolean(options.excludeChampionshipOrCups)
      : true;

  const athleteMap = new Map();
  const clubMap = new Map();
  const years = new Map();
  let registrations = 0;

  for (const match of matches) {
    const data = match?.data;
    if (!data || typeof data !== "object") continue;

    const isChampOrCup = isChampionshipOrCupMatch(data);
    const allowMedals = !excludeChampionshipOrCups || !isChampOrCup;
    const year = asYear(data.match_date);
    const venueType = getVenueType(data);
    const date = data.match_date || "Άγνωστη ημερομηνία";

    if (!years.has(year)) {
      years.set(year, {
        year,
        matches: 0,
        registrations: 0,
        athleteKeys: new Set(),
        clubKeys: new Set(),
        gold: 0,
        silver: 0,
        bronze: 0,
      });
    }
    const yearStats = years.get(year);
    yearStats.matches += 1;

    for (const league of data.leagues || []) {
      const categoryName = String(league?.name || "Άγνωστη κατηγορία").trim();

      // Εξαίρεση αναπτυξιακού και trials από παντού (αθλητές και μετάλλια συλλόγων)
      if (isExcludedCategory(categoryName)) continue;

      const ageCategory = getAgeCategory(categoryName);
      const isAdultCategory = ageCategory.isAdult;
      const catMeta = parseCategoryMeta(categoryName);

      for (const player of league?.players || []) {
        const name = String(player?.name || "").trim();
        if (!name) continue;

        const rawClub = String(player?.team || "").trim();
        const hasValidClub = Boolean(rawClub) && rawClub !== "-";
        const club = hasValidClub ? rawClub : "Χωρίς σύλλογο";

        const score = asNumber(player?.score);
        const rank = asRank(player?.rank);
        const athleteKey = normalizeLowerNoAccents(name);
        const clubKey = normalizeLowerNoAccents(club);

        const event = {
          matchId: String(match.matchId ?? match.id ?? ""),
          matchName: data.match_name || "",
          date,
          year,
          score,
          rank,
          club,
          venueType,
          category: categoryName,
          bowType: catMeta.bowType,
          bowLabel: catMeta.bowLabel,
          division: catMeta.division,
          divisionLabel: catMeta.divisionLabel,
        };

        registrations += 1;
        yearStats.registrations += 1;

        if (score > 0 && isAdultCategory) {
          yearStats.athleteKeys.add(athleteKey);
        }
        if (hasValidClub) {
          yearStats.clubKeys.add(clubKey);
        }

        if (allowMedals && hasValidClub) {
          if (rank === 1) yearStats.gold += 1;
          if (rank === 2) yearStats.silver += 1;
          if (rank === 3) yearStats.bronze += 1;
        }

        // Ατομικά στατιστικά ΜΟΝΟ εκτός κατηγοριών ανηλίκων & εξαιρούμενων με σκορ > 0
        if (isAdultCategory && score > 0) {
          if (!athleteMap.has(athleteKey)) {
            athleteMap.set(athleteKey, {
              name,
              appearances: 0,
              wins: 0,
              podiums: 0,
              gold: 0,
              silver: 0,
              bronze: 0,
              totalMedals: 0,
              clubs: new Set(),
              categories: new Map(),
            });
          }

          const athlete = athleteMap.get(athleteKey);
          athlete.appearances += 1;
          if (hasValidClub) {
            athlete.clubs.add(club);
          }

          if (allowMedals) {
            if (rank === 1) {
              athlete.wins += 1;
              athlete.gold += 1;
              athlete.totalMedals += 1;
            } else if (rank === 2) {
              athlete.silver += 1;
              athlete.totalMedals += 1;
            } else if (rank === 3) {
              athlete.bronze += 1;
              athlete.totalMedals += 1;
            }
            if (rank !== null && rank >= 1 && rank <= 3) {
              athlete.podiums += 1;
            }
          }

          if (!athlete.categories.has(categoryName)) {
            athlete.categories.set(categoryName, {
              name: categoryName,
              bowType: catMeta.bowType,
              bowLabel: catMeta.bowLabel,
              division: catMeta.division,
              divisionLabel: catMeta.divisionLabel,
              personalBest: 0,
              bestMatch: null,
              progress: [],
            });
          }

          const catStats = athlete.categories.get(categoryName);
          catStats.progress.push(event);
          if (score > catStats.personalBest) {
            catStats.personalBest = score;
            catStats.bestMatch = event;
          }
        }

        // Μετάλλια συλλόγων σε όλες τις κατηγορίες (εκτός αναπτυξιακού/trials και εκτός πρωταθλημάτων/κυπέλλων)
        if (allowMedals && hasValidClub && rank !== null && rank >= 1 && rank <= 3) {
          if (!clubMap.has(clubKey)) {
            clubMap.set(clubKey, {
              name: club,
              gold: 0,
              silver: 0,
              bronze: 0,
              totalMedals: 0,
              byYear: new Map(),
              ageCategories: new Map(),
            });
          }

          const clubStats = clubMap.get(clubKey);
          clubStats.totalMedals += 1;
          if (rank === 1) clubStats.gold += 1;
          if (rank === 2) clubStats.silver += 1;
          if (rank === 3) clubStats.bronze += 1;

          if (!clubStats.byYear.has(year)) {
            clubStats.byYear.set(year, {
              year,
              gold: 0,
              silver: 0,
              bronze: 0,
              total: 0,
            });
          }
          const clubYear = clubStats.byYear.get(year);
          clubYear.total += 1;
          if (rank === 1) clubYear.gold += 1;
          if (rank === 2) clubYear.silver += 1;
          if (rank === 3) clubYear.bronze += 1;

          if (!clubStats.ageCategories.has(ageCategory.key)) {
            clubStats.ageCategories.set(ageCategory.key, {
              key: ageCategory.key,
              label: ageCategory.label,
              gold: 0,
              silver: 0,
              bronze: 0,
              totalMedals: 0,
              byYear: new Map(),
            });
          }
          const ageStats = clubStats.ageCategories.get(ageCategory.key);
          ageStats.totalMedals += 1;
          if (rank === 1) ageStats.gold += 1;
          if (rank === 2) ageStats.silver += 1;
          if (rank === 3) ageStats.bronze += 1;

          if (!ageStats.byYear.has(year)) {
            ageStats.byYear.set(year, {
              year,
              gold: 0,
              silver: 0,
              bronze: 0,
              total: 0,
            });
          }
          const ageYear = ageStats.byYear.get(year);
          ageYear.total += 1;
          if (rank === 1) ageYear.gold += 1;
          if (rank === 2) ageYear.silver += 1;
          if (rank === 3) ageYear.bronze += 1;
        }
      }
    }
  }

  const athletes = Array.from(athleteMap.values())
    .map((athlete) => ({
      ...athlete,
      clubs: [...athlete.clubs],
      categories: [...athlete.categories.values()].map((category) => ({
        ...category,
        progress: category.progress.sort((a, b) =>
          `${a.date}-${a.matchId}`.localeCompare(`${b.date}-${b.matchId}`)
        ),
      })),
    }))
    .sort(
      (a, b) =>
        b.totalMedals - a.totalMedals ||
        b.gold - a.gold ||
        b.silver - a.silver ||
        b.bronze - a.bronze ||
        b.appearances - a.appearances ||
        a.name.localeCompare(b.name, "el-GR")
    );

  const clubs = Array.from(clubMap.values())
    .map((club) => ({
      ...club,
      byYear: [...club.byYear.values()].sort((a, b) =>
        String(a.year).localeCompare(String(b.year))
      ),
      ageCategories: Array.from(club.ageCategories.values())
        .map((ageCat) => ({
          ...ageCat,
          byYear: Array.from(ageCat.byYear.values()).sort((a, b) =>
            String(a.year).localeCompare(String(b.year))
          ),
        }))
        .sort((a, b) => a.label.localeCompare(b.label, "el-GR")),
    }))
    .sort(
      (a, b) =>
        b.totalMedals - a.totalMedals ||
        b.gold - a.gold ||
        a.name.localeCompare(b.name, "el-GR")
    );

  const byYear = Array.from(years.values())
    .sort((a, b) => String(b.year).localeCompare(String(a.year)))
    .map(({ athleteKeys, clubKeys, ...rest }) => ({
      ...rest,
      athletes: athleteKeys.size,
      clubs: clubKeys.size,
    }));

  return {
    meta: {
      matches: matches.filter((m) => m?.data).length,
      registrations,
      athletes: athletes.length,
      clubs: clubs.length,
      years: byYear.map((y) => y.year),
    },
    byYear,
    athletes,
    clubs,
  };
}