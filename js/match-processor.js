// js/match-processor.js

export function formatArrowsPlainJS(rounds) {
  const lines = [];
  const sortedRounds = [...(rounds || [])].sort(
    (a, b) => (a.round || 0) - (b.round || 0)
  );

  for (const r of sortedRounds) {
    const rNum = r.round;
    const rScore = r.round_score || 0;
    const ends = [];

    for (let endIdx = 1; endIdx <= 12; endIdx++) {
      const arrows = [];
      for (let arrowIdx = 1; arrowIdx <= 3; arrowIdx++) {
        const key = `arrow_${endIdx}_${arrowIdx}`;
        const val = r[key];
        if (val !== undefined && val !== null) {
          arrows.push(String(val));
        }
      }
      if (arrows.length > 0) {
        ends.push(arrows.join("-"));
      }
    }

    const endsStr = ends.join(", ");
    lines.push(`Round ${rNum}: ${endsStr} (${rScore})`);
  }

  return lines;
}

export function formatArrowsString(rounds) {
  const parts = [];
  const sortedRounds = [...(rounds || [])].sort(
    (a, b) => (a.round || 0) - (b.round || 0)
  );

  for (const r of sortedRounds) {
    const rNum = r.round;
    const ends = [];

    for (let endIdx = 1; endIdx <= 12; endIdx++) {
      const arrows = [];
      for (let arrowIdx = 1; arrowIdx <= 3; arrowIdx++) {
        const key = `arrow_${endIdx}_${arrowIdx}`;
        const val = r[key];
        if (val !== undefined && val !== null) {
          arrows.push(String(val));
        }
      }
      if (arrows.length > 0) {
        ends.push(arrows.join("-"));
      }
    }

    if (ends.length > 0) {
      parts.push(`R${rNum}: ` + ends.join(", "));
    }
  }

  return parts.join(" | ");
}

export function processMatchData(rawData) {
  const matchData = rawData?.data || rawData || {};
  if (!matchData || typeof matchData !== "object" || Object.keys(matchData).length === 0) {
    return null;
  }

  const result = {
    match_name: matchData.match_name || "Archery Match Results",
    match_type: matchData.match_type || "",
    match_date: matchData.match_date || "",
    match_location: matchData.match_location || "",
    has_scores: typeof matchData.has_scores === "boolean" ? matchData.has_scores : false,
    leagues: [],
  };

  if (Array.isArray(matchData.leagues) && matchData.leagues.length > 0) {
    result.leagues = matchData.leagues;
    if (typeof matchData.has_scores !== "boolean") {
      result.has_scores = matchData.leagues.some((l) =>
        (l.players || []).some((p) => Number(p.score || 0) > 0)
      );
    }
    return result;
  }

  if (Array.isArray(matchData.matchPlayers)) {
    for (const p of matchData.matchPlayers) {
      if (Number(p.total_score || 0) > 0) {
        result.has_scores = true;
        break;
      }
    }
  }

  const leaguesMap = {};
  if (Array.isArray(matchData.matchLeagues)) {
    for (const item of matchData.matchLeagues) {
      const lid = item.league_id;
      const l = item.league || {};
      leaguesMap[lid] = l.league_name || "Unknown League";
    }
  }

  const playersByLeague = {};
  if (Array.isArray(matchData.matchPlayers)) {
    for (const p of matchData.matchPlayers) {
      const lid = p.league_id;
      if (!playersByLeague[lid]) {
        playersByLeague[lid] = [];
      }

      const rounds = p.rounds || [];
      let r1 = "-";
      let r2 = "-";
      const tens = p["10s"] || 0;
      const nines = p["9s"] || 0;

      for (const rObj of rounds) {
        if (rObj.round === 1) r1 = rObj.round_score || 0;
        else if (rObj.round === 2) r2 = rObj.round_score || 0;
      }

      playersByLeague[lid].push({
        name: p.player?.playerName || "Unknown",
        team: p.teamName || "-",
        target: p.target_name || "-",
        score: p.total_score || 0,
        rank: p.total_rank ?? null,
        r1,
        r2,
        tens,
        nines,
        arrows_list: formatArrowsPlainJS(rounds),
        arrows_csv: formatArrowsString(rounds),
      });
    }
  }

  const sortedLids = [];
  if (Array.isArray(matchData.matchLeagues)) {
    matchData.matchLeagues.forEach((item) => sortedLids.push(item.league_id));
  }
  Object.keys(playersByLeague).forEach((lid) => {
    if (!sortedLids.includes(lid) && !sortedLids.includes(Number(lid))) {
      sortedLids.push(lid);
    }
  });

  for (const lid of sortedLids) {
    if (!playersByLeague[lid]) continue;
    const plist = [...playersByLeague[lid]];

    if (result.has_scores) {
      plist.sort((a, b) => {
        const rankA = a.rank !== null && a.rank !== undefined ? Number(a.rank) : 9999;
        const rankB = b.rank !== null && b.rank !== undefined ? Number(b.rank) : 9999;
        if (rankA !== rankB) return rankA - rankB;
        return Number(b.score || 0) - Number(a.score || 0);
      });
    } else {
      plist.sort((a, b) => {
        const tA = a.target || "ZZZ";
        const tB = b.target || "ZZZ";
        return String(tA).localeCompare(String(tB));
      });
    }

    result.leagues.push({
      name: leaguesMap[lid] || `League ${lid}`,
      players: plist,
    });
  }

  return result;
}

export async function fetchLiveMatchById(matchId) {
  const cleanId = String(matchId || "").trim();
  if (!cleanId) {
    throw new Error("Εισάγετε έγκυρο κωδικό αγώνα.");
  }

  const url = `https://api.archery.org.gr/matches/${encodeURIComponent(cleanId)}/results`;
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`Δεν βρέθηκαν δεδομένα για τον κωδικό αγώνα ${cleanId} (HTTP ${response.status}).`);
  }

  const rawJson = await response.json();
  const processed = processMatchData(rawJson);
  if (!processed) {
    throw new Error(`Άκυρη ή κενή απάντηση για τον αγώνα ${cleanId}.`);
  }

  return processed;
}