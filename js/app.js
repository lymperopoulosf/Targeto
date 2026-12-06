// js/app.js
import { buildStatisticsForMatches } from "./stats-engine.js";
import { fetchLiveMatchById, processMatchData } from "./match-processor.js";

// Ρύθμιση ενιαίου Responsive Banner (χωρίς admin panel)
// Βάλε την εικόνα σου π.χ. στο assets/banners/banner-1.jpg και όρισε το URL προορισμού
const BANNER_CONFIG = {
  id: "banner-1",
  imageUrl: "",
  targetUrl: "", // π.χ. "https://example.com"
  alt: "Targeto",
  placeholderText: "Targeto — Τοξοβολία για Όλους",
};

const TOP10_MIN_APPEARANCES = 25;

// Συντελεστές κατάταξης Top 10 (ποσοστό επιτυχίας, χρυσά μετάλλια, φθίνουσα αξία συνολικών μεταλλίων)
const TOP10_SCORE_WEIGHTS = {
  successRate: 0.65,
  gold: 1.2,
  totalMedalsSqrt: 2.5,
};

const LIVE_MATCH_REFRESH_MS = 2 * 60 * 1000; // Αυτόματη ανανέωση επιλεγμένου αγώνα κάθε 2 λεπτά
const COMPACT_TD_STYLE = "padding: 0.34rem 0.35rem; font-size: 0.78rem;";
const COMPACT_TH_STYLE = "padding: 0.38rem 0.35rem; font-size: 0.78rem;";

let activeLiveMatchCode = "";
let liveMatchRefreshTimerId = null;
let liveMatchRefreshInFlight = false;

let storedMatches = [];
let activeFilteredMatches = [];
let datasetMeta = {
  lastCheck: null,
  checkIntervalHours: 6,
};

let currentAthletesList = [];
let selectedAthleteKey = ""; // Ξεκινάει κενό ώστε η αναζήτηση να είναι καθαρή στην είσοδο
let dropdownActiveIndex = -1;
let searchUiInitialized = false;
let athleteProgressChart = null;

function renderBanners() {
  const el = document.getElementById(BANNER_CONFIG.id);
  if (!el) return;

  if (BANNER_CONFIG.targetUrl) {
    el.setAttribute("href", BANNER_CONFIG.targetUrl);
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
  } else {
    el.setAttribute("href", "#live-section");
    el.removeAttribute("target");
    el.removeAttribute("rel");
  }

  if (BANNER_CONFIG.imageUrl) {
    el.innerHTML = `<img src="${escapeHtml(BANNER_CONFIG.imageUrl)}" alt="${escapeHtml(BANNER_CONFIG.alt)}" loading="lazy" />`;
  } else {
    el.innerHTML = `<div class="banner-placeholder">${escapeHtml(BANNER_CONFIG.placeholderText)}</div>`;
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeSearchText(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("el-GR")
    .trim();
}

function getAthleteMedals(athlete) {
  const gold = Number(athlete?.gold ?? 0);
  const silver = Number(athlete?.silver ?? 0);
  const bronze = Number(athlete?.bronze ?? 0);
  const totalMedals =
    athlete?.totalMedals !== undefined && athlete?.totalMedals !== null
      ? Number(athlete.totalMedals)
      : gold + silver + bronze;

  return { gold, silver, bronze, totalMedals };
}

function isChampionshipOrCupMatch(match) {
  const searchable = [
    match?.data?.match_type,
    match?.match_type,
    match?.data?.match_name,
    match?.match_name,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return /(πρωταθλημ|κυπελλ|championship|cup)/i.test(searchable);
}

function getEligibleAthleteAppearances(athlete, matchesPool = activeFilteredMatches) {
  const eligibleMatchIds = new Set(
    (matchesPool || [])
      .filter((m) => m?.data && !isChampionshipOrCupMatch(m))
      .map((m) => String(m?.matchId ?? m?.id ?? "").trim())
      .filter(Boolean)
  );

  const progressEntries = [];
  for (const cat of athlete?.categories || []) {
    for (const ev of cat?.progress || []) {
      progressEntries.push(ev);
    }
  }

  if (progressEntries.length > 0 && eligibleMatchIds.size > 0) {
    const matchedIds = new Set();
    let fallbackCount = 0;

    for (const ev of progressEntries) {
      const mId = String(ev?.matchId ?? "").trim();
      if (mId) {
        if (eligibleMatchIds.has(mId)) {
          matchedIds.add(mId);
        }
      } else {
        const evText = `${ev?.matchName || ""} ${ev?.category || ""}`.toLowerCase();
        if (!/(πρωταθλημ|κυπελλ|championship|cup)/i.test(evText)) {
          fallbackCount += 1;
        }
      }
    }

    return matchedIds.size + fallbackCount;
  }

  return Number(athlete?.appearances ?? 0);
}

function isDivisionAMatchOrCategory(ev, cat) {
  const divCode = String(ev?.division || cat?.division || "")
    .trim()
    .toUpperCase();
  if (divCode === "A" || divCode === "Α") return true;
  if (divCode === "B" || divCode === "Β") return false;

  const text = `${ev?.category || ""} ${cat?.name || ""} ${ev?.divisionLabel || ""} ${cat?.divisionLabel || ""}`
    .toLowerCase()
    .trim();

  if (/\bβ['\s.]*|\bβ\s*κατ/i.test(text) && !/\bα['\s.]*|\bα\s*κατ/i.test(text)) {
    return false;
  }

  return /\bα['\s.]*|\bα\s*κατ|open|ανδρ|γυναικ/i.test(text);
}

function hasMedalInDivisionA(athlete) {
  const eligibleMatchIds = new Set(
    (activeFilteredMatches || [])
      .filter((m) => m?.data && !isChampionshipOrCupMatch(m))
      .map((m) => String(m?.matchId ?? m?.id ?? "").trim())
      .filter(Boolean)
  );

  for (const cat of athlete?.categories || []) {
    for (const ev of cat?.progress || []) {
      const mId = String(ev?.matchId ?? "").trim();
      if (eligibleMatchIds.size > 0 && mId && !eligibleMatchIds.has(mId)) {
        continue;
      }

      if (!isDivisionAMatchOrCategory(ev, cat)) {
        continue;
      }

      const rankNum = Number(ev?.rank);
      const isMedal =
        Boolean(ev?.medal) ||
        Boolean(ev?.isMedal) ||
        (Number.isFinite(rankNum) && rankNum >= 1 && rankNum <= 3);

      if (isMedal) {
        return true;
      }
    }
  }

  return false;
}

function computeTop10CompositeScore({ exactSuccessRate, gold, totalMedals }) {
  const safeGold = Math.max(0, Number(gold) || 0);
  const safeTotal = Math.max(0, Number(totalMedals) || 0);
  const safeRate = Math.max(0, Number(exactSuccessRate) || 0);

  return (
    TOP10_SCORE_WEIGHTS.successRate * safeRate +
    TOP10_SCORE_WEIGHTS.gold * safeGold +
    TOP10_SCORE_WEIGHTS.totalMedalsSqrt * Math.sqrt(safeTotal)
  );
}

function getFilteredMatchesByVenue() {
  const venueSelect = document.getElementById("venue-filter");
  const selectedVenue = venueSelect?.value || "all";

  return storedMatches.filter((m) => {
    if (!m?.data) return false;
    if (selectedVenue === "all") return true;
    const matchType = String(m.data.match_type || "").toLowerCase();
    const searchable = `${matchType} ${m.data.match_name || ""} ${m.data.match_location || ""}`.toLowerCase();
    if (selectedVenue === "indoor") {
      return (
        matchType.includes("indoor") ||
        matchType.includes("κλειστ") ||
        /(κ\s*\.\s*χ|indoor|κλειστ|γυμναστ)/i.test(searchable)
      );
    }
    if (selectedVenue === "outdoor") {
      return (
        matchType.includes("outdoor") ||
        matchType.includes("ανοιχτ") ||
        /(α\s*\.\s*χ|outdoor|ανοιχτ|field)/i.test(searchable)
      );
    }
    return true;
  });
}

function detectMatchKind(match) {
  const rawType = String(match?.data?.match_type || match?.match_type || "").trim();
  const searchable = [
    rawType,
    match?.data?.match_name,
    match?.match_name,
    match?.data?.match_location,
    match?.match_location,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (/(κ\s*\.\s*χ|indoor|κλειστ|γυμναστ|18\s*m|18\s*μ)/i.test(searchable)) {
    return "Indoor";
  }
  if (/(α\s*\.\s*χ|outdoor|ανοιχτ|field|70\s*m|70\s*μ|50\s*m|50\s*μ)/i.test(searchable)) {
    return "Outdoor";
  }
  return rawType || "—";
}

function getLatestMatchRecord(matches) {
  if (!Array.isArray(matches) || matches.length === 0) return null;

  let best = null;
  let bestNum = -Infinity;

  for (const m of matches) {
    const idStr = String(m?.matchId ?? m?.id ?? "").trim();
    const num = Number(idStr);
    if (Number.isFinite(num)) {
      if (num >= bestNum) {
        bestNum = num;
        best = m;
      }
    } else if (!best) {
      best = m;
    }
  }

  return best || matches[matches.length - 1];
}

function renderNewMatchCheckStatus() {
  const targetEl = document.getElementById("new-match-check-info");
  if (!targetEl) return;

  const latest = getLatestMatchRecord(storedMatches);
  if (!latest) {
    targetEl.textContent = "Τελευταίος αγώνας: — Περιοχή: — Είδος: —";
    return;
  }

  const matchId = String(latest?.matchId ?? latest?.id ?? "—").trim() || "—";
  const location =
    String(latest?.data?.match_location || latest?.match_location || "").trim() || "—";
  const kind = detectMatchKind(latest);

  targetEl.innerHTML =
    `Τελευταίος αγώνας: <strong class="mono">${escapeHtml(matchId)}</strong> ` +
    `Περιοχή: <strong>${escapeHtml(location)}</strong> ` +
    `Είδος: <strong>${escapeHtml(kind)}</strong>`;
}

function stopLiveMatchAutoRefresh() {
  if (liveMatchRefreshTimerId !== null) {
    window.clearInterval(liveMatchRefreshTimerId);
    liveMatchRefreshTimerId = null;
  }
}

function formatGreekTime(dateObj = new Date()) {
  try {
    return dateObj.toLocaleTimeString("el-GR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch (_err) {
    return dateObj.toTimeString().slice(0, 8);
  }
}

async function resolveMatchDataByCode(code) {
  const cleanCode = String(code || "").trim();
  if (!cleanCode) return { data: null, source: "none" };

  try {
    const liveData = await fetchLiveMatchById(cleanCode);
    if (liveData) {
      return { data: liveData, source: "live" };
    }
  } catch (_liveError) {
    // Εφεδρική αναζήτηση στα τοπικά αποθηκευμένα δεδομένα αγώνων
  }

  const localMatch = storedMatches.find(
    (m) => String(m.matchId || m.id || "").trim() === cleanCode
  );
  if (localMatch?.data) {
    const processedLocal = processMatchData(localMatch.data) || localMatch.data;
    return { data: processedLocal, source: "local" };
  }

  return { data: null, source: "none" };
}

async function pollActiveLiveMatch() {
  if (!activeLiveMatchCode || liveMatchRefreshInFlight) return;
  if (document.visibilityState === "hidden") return;

  liveMatchRefreshInFlight = true;
  try {
    const { data } = await resolveMatchDataByCode(activeLiveMatchCode);
    if (data && activeLiveMatchCode) {
      await renderMatchResult(activeLiveMatchCode, data, {
        updatedAt: formatGreekTime(new Date()),
        autoRefreshActive: true,
      });
    }
  } catch (err) {
    console.warn("Αποτυχία αυτόματης ανανέωσης αγώνα:", err);
  } finally {
    liveMatchRefreshInFlight = false;
  }
}

function startLiveMatchAutoRefresh(code) {
  stopLiveMatchAutoRefresh();
  activeLiveMatchCode = String(code || "").trim();
  if (!activeLiveMatchCode) return;

  liveMatchRefreshTimerId = window.setInterval(() => {
    void pollActiveLiveMatch();
  }, LIVE_MATCH_REFRESH_MS);
}

function sortLeaguePlayersByScore(players) {
  if (!Array.isArray(players)) return [];

  const sorted = [...players].sort((a, b) => {
    const scoreA = Number(a?.score ?? 0) || 0;
    const scoreB = Number(b?.score ?? 0) || 0;
    if (scoreB !== scoreA) return scoreB - scoreA;

    const tensA = Number(a?.tens ?? 0) || 0;
    const tensB = Number(b?.tens ?? 0) || 0;
    if (tensB !== tensA) return tensB - tensA;

    const ninesA = Number(a?.nines ?? 0) || 0;
    const ninesB = Number(b?.nines ?? 0) || 0;
    if (ninesB !== ninesA) return ninesB - ninesA;

    return String(a?.name || "").localeCompare(String(b?.name || ""), "el-GR");
  });

  let lastKey = null;
  let currentRank = 0;

  return sorted.map((player, index) => {
    const score = Number(player?.score ?? 0) || 0;
    const tens = Number(player?.tens ?? 0) || 0;
    const nines = Number(player?.nines ?? 0) || 0;

    if (score <= 0) {
      return {
        ...player,
        liveRank: player?.rank && String(player.rank).trim() !== "-" ? player.rank : "-",
      };
    }

    const tieKey = `${score}|${tens}|${nines}`;
    if (tieKey !== lastKey) {
      currentRank = index + 1;
      lastKey = tieKey;
    }

    return {
      ...player,
      liveRank: currentRank,
    };
  });
}

// --- Ανωνυμοποίηση Αθλητών (SHA-256 Hashes για Public Repo & Live Score) ---
let anonymizedHashMap = new Map();

async function loadAnonymizedHashes() {
  try {
    const res = await fetch("./config/anonymized_hashes.json", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data && typeof data === "object") {
      anonymizedHashMap = new Map(Object.entries(data));
    }
  } catch (_) {
    // Εφεδρική συνέχιση χωρίς ανωνυμοποίηση αν δεν υπάρχει το αρχείο
  }
}

function normalizeAthleteHashName(name) {
  if (!name) return "";
  return String(name)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("el-GR");
}

async function computeSha256Hex16(text) {
  const buf = new TextEncoder().encode(text);
  const hashBuffer = await crypto.subtle.digest("SHA-256", buf);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

async function resolveAnonymizedName(rawName) {
  if (!rawName || anonymizedHashMap.size === 0) return rawName;

  const norm = normalizeAthleteHashName(rawName);
  if (!norm) return rawName;

  const candidates = [norm];
  const parts = norm.split(" ");
  if (parts.length === 2) {
    candidates.push(`${parts[1]} ${parts[0]}`);
  }

  for (const candidate of candidates) {
    const digest = await computeSha256Hex16(candidate);
    if (anonymizedHashMap.has(digest)) {
      return anonymizedHashMap.get(digest);
    }
  }

  return rawName;
}

async function anonymizeLeaguePlayersList(players) {
  if (!Array.isArray(players) || anonymizedHashMap.size === 0) {
    return Array.isArray(players) ? players : [];
  }

  return Promise.all(
    players.map(async (player) => {
      const resolvedName = await resolveAnonymizedName(player?.name);
      return resolvedName === player?.name
        ? player
        : { ...player, name: resolvedName };
    })
  );
}

async function renderMatchResult(matchId, data, options = {}) {
  const container = document.getElementById("live-match-output");
  if (!container) return;

  if (!data) {
    container.innerHTML = `<div class="check-status">Δεν βρέθηκαν δεδομένα αγώνα.</div>`;
    return;
  }

  const updatedAtText = options?.updatedAt ? ` · Ενημέρωση: <span class="mono">${escapeHtml(options.updatedAt)}</span>` : "";
  const refreshNoteText = options?.autoRefreshActive
    ? ` · Αυτόματη ανανέωση & κατάταξη ανά 2 λεπτά`
    : "";

  const leaguesHtml = (
    await Promise.all(
      (data.leagues || []).map(async (league) => {
        const sortedPlayers = sortLeaguePlayersByScore(league.players || []);
        const displayPlayers = await anonymizeLeaguePlayersList(sortedPlayers);
        const rowsHtml = displayPlayers
          .map(
            (p) => `
          <tr>
            <td class="mono" style="${COMPACT_TD_STYLE}">${escapeHtml(p.liveRank ?? p.rank ?? "-")}</td>
            <td style="${COMPACT_TD_STYLE} overflow-wrap:anywhere;"><strong>${escapeHtml(p.name)}</strong></td>
            <td style="${COMPACT_TD_STYLE} overflow-wrap:anywhere;">${escapeHtml(p.team || "-")}</td>
            <td class="mono" style="${COMPACT_TD_STYLE}">${escapeHtml(p.target || "-")}</td>
            <td class="mono" style="${COMPACT_TD_STYLE}"><strong>${escapeHtml(p.score ?? 0)}</strong></td>
            <td class="mono" style="${COMPACT_TD_STYLE}">${escapeHtml(p.tens ?? 0)}</td>
            <td class="mono" style="${COMPACT_TD_STYLE}">${escapeHtml(p.nines ?? 0)}</td>
          </tr>
        `
          )
          .join("");

        return `
          <div style="margin-top:1rem;">
            <h4 style="margin-bottom:0.4rem;">${escapeHtml(league.name)}</h4>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style="${COMPACT_TH_STYLE}">Θέση</th>
                    <th style="${COMPACT_TH_STYLE}">Αθλητής</th>
                    <th style="${COMPACT_TH_STYLE}">Σύλλογος</th>
                    <th style="${COMPACT_TH_STYLE}">Στόχος</th>
                    <th style="${COMPACT_TH_STYLE}">Σκορ</th>
                    <th style="${COMPACT_TH_STYLE}">10s</th>
                    <th style="${COMPACT_TH_STYLE}">9s</th>
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
          </div>
        `;
      })
    )
  ).join("");

  container.innerHTML = `
    <div class="card" style="margin-top:0.75rem; margin-bottom:0; background: var(--surface);">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5rem; align-items:baseline;">
        <div>
          <h3 style="margin-bottom:0.2rem;">${escapeHtml(data.match_name || `Αγώνας ${matchId}`)}</h3>
          <div class="check-status" style="margin-top:0;">
            Κωδικός: <span class="mono">${escapeHtml(matchId)}</span>
            ${data.match_date ? ` · Ημερομηνία: ${escapeHtml(data.match_date)}` : ""}
            ${data.match_location ? ` · Τοποθεσία: ${escapeHtml(data.match_location)}` : ""}
            ${updatedAtText}
            ${refreshNoteText}
          </div>
        </div>
      </div>
      ${leaguesHtml || `<p class="check-status">Δεν υπάρχουν καταχωρημένες κατηγορίες/σκορ για αυτόν τον αγώνα.</p>`}
    </div>
  `;
}

async function handleMatchSearch(event) {
  event.preventDefault();
  const input = document.getElementById("match-code-input");
  const output = document.getElementById("live-match-output");
  const code = String(input?.value || "").trim();

  if (!code) return;
  stopLiveMatchAutoRefresh();

  if (output) {
    output.innerHTML = `<div class="check-status">Αναζήτηση αγώνα με κωδικό <strong class="mono">${escapeHtml(code)}</strong>...</div>`;
  }

  const { data } = await resolveMatchDataByCode(code);
  if (data) {
    await renderMatchResult(code, data, {
      updatedAt: formatGreekTime(new Date()),
      autoRefreshActive: true,
    });
    startLiveMatchAutoRefresh(code);
    return;
  }

  activeLiveMatchCode = "";
  if (output) {
    output.innerHTML = `
      <div class="check-status">
        Δεν ήταν δυνατή η ζωντανή ανάκτηση του αγώνα <strong class="mono">${escapeHtml(code)}</strong> από τον browser.
        Μπορείς να ελέγξεις απευθείας στο
        <a href="https://velos.archery.org.gr/results" target="_blank" rel="noopener noreferrer">velos.archery.org.gr/results</a>
        (<span class="mono">data/</span>).
      </div>
    `;
  }
}

function renderAthleteSearchDropdown(query = "") {
  const resultsList = document.getElementById("athlete-search-results");
  if (!resultsList) return;

  const q = normalizeSearchText(query);
  const matches = currentAthletesList
    .map((athlete, idx) => ({ athlete, idx }))
    .filter(({ athlete }) => !q || normalizeSearchText(athlete.name).includes(q))
    .slice(0, 40);

  dropdownActiveIndex = -1;

  if (!matches.length) {
    resultsList.innerHTML = `<li class="athlete-search-empty">Δεν βρέθηκε αθλητής</li>`;
    resultsList.classList.remove("hidden");
    return;
  }

  resultsList.innerHTML = matches
    .map(({ athlete, idx }) => {
      const { gold, silver, bronze, totalMedals } = getAthleteMedals(athlete);
      const eligibleAppearances = getEligibleAthleteAppearances(athlete);
      const badgeText =
        totalMedals > 0
          ? `🥇${gold} 🥈${silver} 🥉${bronze} (${totalMedals})`
          : `${eligibleAppearances} εμφ.`;

      return `
        <li data-idx="${idx}">
          <span>${escapeHtml(athlete.name)}</span>
          <span class="athlete-search-meta">${escapeHtml(badgeText)}</span>
        </li>
      `;
    })
    .join("");

  resultsList.classList.remove("hidden");
}

function selectAthleteByIndex(idx, syncInputText = true) {
  const selectEl = document.getElementById("athlete-select");
  const searchInput = document.getElementById("athlete-search-input");
  const resultsList = document.getElementById("athlete-search-results");

  if (!selectEl || idx < 0 || idx >= currentAthletesList.length) return;

  const athlete = currentAthletesList[idx];
  selectedAthleteKey = normalizeSearchText(athlete.name);
  selectEl.value = String(idx);

  if (syncInputText && searchInput) {
    searchInput.value = athlete.name;
  }
  resultsList?.classList.add("hidden");
  renderSelectedAthlete(currentAthletesList);
}

function clearAthleteSelection(focusInput = false) {
  const selectEl = document.getElementById("athlete-select");
  const searchInput = document.getElementById("athlete-search-input");
  const resultsList = document.getElementById("athlete-search-results");

  selectedAthleteKey = "";
  if (selectEl) selectEl.value = "";
  if (searchInput) {
    searchInput.value = "";
    if (focusInput) searchInput.focus();
  }
  resultsList?.classList.add("hidden");
  renderSelectedAthlete(currentAthletesList);
}

function setupAthleteSearchUI() {
  if (searchUiInitialized) return;
  searchUiInitialized = true;

  const searchInput = document.getElementById("athlete-search-input");
  const clearBtn = document.getElementById("athlete-search-clear");
  const resultsList = document.getElementById("athlete-search-results");
  const top10Body = document.getElementById("top10-athletes-medals-body");

  searchInput?.addEventListener("focus", () => {
    renderAthleteSearchDropdown(searchInput.value);
  });

  searchInput?.addEventListener("input", () => {
    renderAthleteSearchDropdown(searchInput.value);
  });

  searchInput?.addEventListener("keydown", (e) => {
    if (!resultsList || resultsList.classList.contains("hidden")) return;
    const items = Array.from(resultsList.querySelectorAll("li[data-idx]"));
    if (!items.length) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      dropdownActiveIndex = (dropdownActiveIndex + 1) % items.length;
      items.forEach((el, i) => el.classList.toggle("active", i === dropdownActiveIndex));
      items[dropdownActiveIndex].scrollIntoView({ block: "nearest" });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      dropdownActiveIndex = (dropdownActiveIndex - 1 + items.length) % items.length;
      items.forEach((el, i) => el.classList.toggle("active", i === dropdownActiveIndex));
      items[dropdownActiveIndex].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && dropdownActiveIndex >= 0) {
      e.preventDefault();
      const idx = Number(items[dropdownActiveIndex].dataset.idx);
      selectAthleteByIndex(idx, true);
    } else if (e.key === "Escape") {
      resultsList.classList.add("hidden");
    }
  });

  resultsList?.addEventListener("click", (e) => {
    const li = e.target.closest("li[data-idx]");
    if (!li) return;
    selectAthleteByIndex(Number(li.dataset.idx), true);
  });

  clearBtn?.addEventListener("click", () => {
    clearAthleteSelection(true);
  });

  top10Body?.addEventListener("click", (e) => {
    const row = e.target.closest("tr[data-idx]");
    if (!row) return;
    selectAthleteByIndex(Number(row.dataset.idx), true);
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#athlete-search-box")) {
      resultsList?.classList.add("hidden");
    }
  });
}

function renderTop10AthletesByMedals(athletesList) {
  const top10Body = document.getElementById("top10-athletes-medals-body");
  if (!top10Body) return;

  if (!Array.isArray(athletesList) || athletesList.length === 0) {
    top10Body.innerHTML = `<tr><td colspan="7" class="check-status">Δεν υπάρχουν δεδομένα μεταλλίων αθλητών.</td></tr>`;
    return;
  }

  const ranked = athletesList
    .map((athlete, idx) => {
      const medals = getAthleteMedals(athlete);
      const eligibleAppearances = getEligibleAthleteAppearances(athlete);
      const successRate =
        eligibleAppearances > 0
          ? Math.round((medals.totalMedals / eligibleAppearances) * 100)
          : 0;
      const exactSuccessRate =
        eligibleAppearances > 0 ? (medals.totalMedals / eligibleAppearances) * 100 : 0;
      const compositeScore = computeTop10CompositeScore({
        exactSuccessRate,
        gold: medals.gold,
        totalMedals: medals.totalMedals,
      });

      return {
        athlete,
        idx,
        ...medals,
        eligibleAppearances,
        successRate,
        exactSuccessRate,
        compositeScore,
        hasDivisionAMedal: hasMedalInDivisionA(athlete),
      };
    })
    .filter(
      (entry) =>
        entry.eligibleAppearances >= TOP10_MIN_APPEARANCES && entry.hasDivisionAMedal
    )
    .sort(
      (a, b) =>
        b.compositeScore - a.compositeScore ||
        b.exactSuccessRate - a.exactSuccessRate ||
        b.totalMedals - a.totalMedals ||
        b.gold - a.gold ||
        b.silver - a.silver ||
        b.bronze - a.bronze ||
        String(a.athlete.name || "").localeCompare(String(b.athlete.name || ""), "el-GR")
    )
    .slice(0, 10);

  if (ranked.length === 0) {
    top10Body.innerHTML = `<tr><td colspan="7" class="check-status">Δεν υπάρχουν αθλητές που πληρούν τα κριτήρια κατάταξης.</td></tr>`;
    return;
  }

  top10Body.innerHTML = ranked
    .map(
      ({ athlete, idx, gold, silver, bronze, totalMedals, successRate }, rankPos) => `
      <tr class="clickable-row" data-idx="${idx}" title="Κλικ για προβολή αθλητή">
        <td class="mono" style="${COMPACT_TD_STYLE}">${rankPos + 1}</td>
        <td style="${COMPACT_TD_STYLE} overflow-wrap:anywhere;"><strong>${escapeHtml(athlete.name)}</strong></td>
        <td class="mono" style="${COMPACT_TD_STYLE}">${gold}</td>
        <td class="mono" style="${COMPACT_TD_STYLE}">${silver}</td>
        <td class="mono" style="${COMPACT_TD_STYLE}">${bronze}</td>
        <td class="mono" style="${COMPACT_TD_STYLE}"><strong>${totalMedals}</strong></td>
        <td class="mono" style="${COMPACT_TD_STYLE}"><strong>${successRate}%</strong></td>
      </tr>
    `
    )
    .join("");
}

function getAllAthleteEvents(athlete) {
  const events = [];
  for (const cat of athlete?.categories || []) {
    for (const ev of cat?.progress || []) {
      events.push({
        ...ev,
        category: ev.category || cat.name,
        bowType: ev.bowType || cat.bowType || "other",
        bowLabel: ev.bowLabel || cat.bowLabel || "Άλλο",
        division: ev.division || cat.division || "A",
        divisionLabel: ev.divisionLabel || cat.divisionLabel || "Α' Κατ.",
      });
    }
  }
  return events.sort((a, b) =>
    `${a.date}-${a.matchId}`.localeCompare(`${b.date}-${b.matchId}`)
  );
}

function updateAthleteProgressChart(athlete) {
  const canvas = document.getElementById("athlete-progress-canvas");
  const emptyMsg = document.getElementById("athlete-chart-empty");
  const venueFilter = document.getElementById("chart-venue-filter")?.value || "all";
  const bowFilter = document.getElementById("chart-bow-filter")?.value || "all";
  const divisionFilter = document.getElementById("chart-division-filter")?.value || "all";

  if (!canvas || typeof window.Chart === "undefined") return;

  if (athleteProgressChart) {
    athleteProgressChart.destroy();
    athleteProgressChart = null;
  }

  const allEvents = getAllAthleteEvents(athlete);
  const filtered = allEvents.filter((ev) => {
    if (venueFilter !== "all" && ev.venueType !== venueFilter) return false;
    if (bowFilter !== "all" && ev.bowType !== bowFilter) return false;
    if (divisionFilter !== "all" && ev.division !== divisionFilter) return false;
    return true;
  });

  if (!filtered.length) {
    canvas.classList.add("hidden");
    emptyMsg?.classList.remove("hidden");
    return;
  }

  canvas.classList.remove("hidden");
  emptyMsg?.classList.add("hidden");

  const seriesMap = new Map();
  const palette = [
    "#10b981", // Emerald
    "#3b82f6", // Blue
    "#f59e0b", // Amber
    "#8b5cf6", // Violet
    "#ef4444", // Red
    "#06b6d4", // Cyan
  ];

  const xLabels = filtered.map((ev) => ev.date);

  for (let i = 0; i < filtered.length; i += 1) {
    const ev = filtered[i];
    const venueLabel =
      ev.venueType === "indoor"
        ? "Indoor"
        : ev.venueType === "outdoor"
          ? "Outdoor"
          : "Άγνωστος χώρος";
    const seriesKey = `${ev.venueType}|${ev.bowType}|${ev.division}`;
    const seriesLabel = `${venueLabel} · ${ev.bowLabel} · ${ev.divisionLabel}`;

    if (!seriesMap.has(seriesKey)) {
      seriesMap.set(seriesKey, {
        label: seriesLabel,
        data: new Array(filtered.length).fill(null),
        meta: new Array(filtered.length).fill(null),
      });
    }

    const entry = seriesMap.get(seriesKey);
    entry.data[i] = ev.score;
    entry.meta[i] = ev;
  }

  const datasets = Array.from(seriesMap.values()).map((series, idx) => {
    const color = palette[idx % palette.length];
    return {
      label: series.label,
      data: series.data,
      metaEvents: series.meta,
      borderColor: color,
      backgroundColor: color,
      borderWidth: 2.5,
      pointRadius: 4.5,
      pointHoverRadius: 6.5,
      tension: 0.22,
      spanGaps: true,
    };
  });

  athleteProgressChart = new window.Chart(canvas, {
    type: "line",
    data: {
      labels: xLabels,
      datasets,
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: "nearest",
        intersect: true,
      },
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            boxWidth: 12,
            font: { size: 11 },
          },
        },
        tooltip: {
          callbacks: {
            title(items) {
              const first = items?.[0];
              if (!first) return "";
              const ev = first.dataset?.metaEvents?.[first.dataIndex];
              return ev ? `${ev.date} — ${ev.matchName}` : first.label;
            },
            label(ctx) {
              const ev = ctx.dataset?.metaEvents?.[ctx.dataIndex];
              if (!ev) return `${ctx.dataset.label}: ${ctx.parsed.y}`;
              const rankText = ev.rank ? ` | Θέση: ${ev.rank}η` : "";
              return `${ctx.dataset.label}: ${ev.score} πόντοι${rankText}`;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: {
            maxRotation: 45,
            minRotation: 0,
            font: { size: 11 },
          },
          grid: {
            display: false,
          },
        },
        y: {
          beginAtZero: false,
          ticks: {
            font: { size: 11 },
          },
        },
      },
    },
  });
}

function renderStatistics() {
  const filteredMatches = getFilteredMatchesByVenue();
  activeFilteredMatches = filteredMatches;

  const stats = buildStatisticsForMatches(filteredMatches, {
    excludeChampionshipsOrCups: true,
  });

  currentAthletesList = stats.athletes || [];

  // KPIs
  const kpiContainer = document.getElementById("summary-kpis");
  if (kpiContainer) {
    kpiContainer.innerHTML = `
      <div class="kpi">
        <div class="kpi-label">Αγώνες</div>
        <div class="kpi-value mono">${stats.meta.matches}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Αθλητές</div>
        <div class="kpi-value mono">${stats.meta.athletes}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Σύλλογοι</div>
        <div class="kpi-value mono">${stats.meta.clubs}</div>
      </div>
    `;
  }

  // Κρυφό select αθλητών — ξεκινάει χωρίς προεπιλογή αν δεν έχει επιλεγεί αθλητής
  const athleteSelect = document.getElementById("athlete-select");
  const searchInput = document.getElementById("athlete-search-input");

  if (athleteSelect) {
    if (currentAthletesList.length === 0) {
      athleteSelect.innerHTML = `<option value="">Δεν υπάρχουν δεδομένα αθλητών</option>`;
      athleteSelect.value = "";
      if (searchInput && !searchInput.matches(":focus")) {
        searchInput.value = "";
      }
    } else {
      athleteSelect.innerHTML =
        `<option value="">-- Επιλέξτε αθλητή --</option>` +
        currentAthletesList
          .map((a, idx) => {
            const { totalMedals } = getAthleteMedals(a);
            return `<option value="${idx}">${escapeHtml(a.name)} (${escapeHtml(totalMedals)} μετάλλια)</option>`;
          })
          .join("");

      const matchedIdx = selectedAthleteKey
        ? currentAthletesList.findIndex(
            (a) => normalizeSearchText(a.name) === selectedAthleteKey
          )
        : -1;

      if (matchedIdx >= 0) {
        athleteSelect.value = String(matchedIdx);
        if (searchInput && !searchInput.matches(":focus")) {
          searchInput.value = currentAthletesList[matchedIdx].name;
        }
      } else {
        selectedAthleteKey = "";
        athleteSelect.value = "";
        if (searchInput && !searchInput.matches(":focus")) {
          searchInput.value = "";
        }
      }
    }

    renderSelectedAthlete(currentAthletesList);
  }

  // Top 10 αθλητών βάσει σύνθετου συντελεστή στα αριστερά
  renderTop10AthletesByMedals(currentAthletesList);

  // Πίνακας μεταλλίων συλλόγων (εμφάνιση μόνο των 60 πρώτων, χωρίς αλλαγή υπολογισμών)
  const clubsTableBody = document.getElementById("clubs-table-body");
  if (clubsTableBody) {
    const displayedClubs = (stats.clubs || []).slice(0, 60);
    if (displayedClubs.length === 0) {
      clubsTableBody.innerHTML = `<tr><td colspan="5" class="check-status">Δεν υπάρχουν μετάλλια συλλόγων (εκτός πρωταθλημάτων/κυπέλλων) στα τρέχοντα δεδομένα.</td></tr>`;
    } else {
      clubsTableBody.innerHTML = displayedClubs
        .map(
          (c) => `
          <tr>
            <td style="${COMPACT_TD_STYLE} overflow-wrap:anywhere;"><strong>${escapeHtml(c.name)}</strong></td>
            <td class="mono" style="${COMPACT_TD_STYLE}">${c.gold}</td>
            <td class="mono" style="${COMPACT_TD_STYLE}">${c.silver}</td>
            <td class="mono" style="${COMPACT_TD_STYLE}">${c.bronze}</td>
            <td class="mono" style="${COMPACT_TD_STYLE}"><strong>${c.totalMedals}</strong></td>
          </tr>
        `
        )
        .join("");
    }
  }
}

function renderSelectedAthlete(athletesList) {
  const selectEl = document.getElementById("athlete-select");
  const detailsEl = document.getElementById("selected-athlete-details");
  const chartPanelEl = document.getElementById("athlete-chart-panel");
  if (!selectEl || !detailsEl || !chartPanelEl) return;

  if (athleteProgressChart) {
    athleteProgressChart.destroy();
    athleteProgressChart = null;
  }

  const rawVal = selectEl.value;
  const idx = rawVal === "" ? -1 : Number(rawVal);
  const athlete = idx >= 0 ? athletesList?.[idx] : null;

  // Όταν δεν έχει επιλεγεί ακόμα αθλητής (καθαρή αρχική κατάσταση)
  if (!athlete) {
    detailsEl.innerHTML = `
      <div class="athlete-empty-hint">
        Αναζητήστε έναν αθλητή παραπάνω ή επιλέξτε κάποιον από το <strong>Top 10</strong> για να δείτε τα στατιστικά και την πορεία του.
      </div>
    `;

    chartPanelEl.innerHTML = `
      <h3 style="font-size:1rem;">Πορεία Επιδόσεων Αθλητή</h3>
      <div class="athlete-chart-card athlete-chart-placeholder">
        <p class="check-status" style="margin:0; text-align:center;">
          Επιλέξτε αθλητή από την αναζήτηση ή το Top 10 αριστερά για να εμφανιστεί το γράφημα πορείας σε κλειστό/ανοιχτό χώρο, ανά κατηγορία τόξου και Α' ή Β' κατηγορία.
        </p>
      </div>
    `;
    return;
  }

  const { gold, totalMedals } = getAthleteMedals(athlete);
  const eligibleAppearances = getEligibleAthleteAppearances(athlete);
  const goldCount = gold || Number(athlete.wins ?? 0);
  const successRateInt =
    eligibleAppearances > 0
      ? Math.round((totalMedals / eligibleAppearances) * 100)
      : 0;
  const allEvents = getAllAthleteEvents(athlete);

  // Αριστερά: KPIs & προσωπικά ρεκόρ ανά κατηγορία
  const categoriesHtml = (athlete.categories || [])
    .map(
      (cat) => `
      <div style="padding:0.65rem 0.8rem; border:1px solid var(--border); border-radius:10px; margin-bottom:0.55rem;">
        <div style="display:flex; justify-content:space-between; gap:0.5rem; flex-wrap:wrap;">
          <strong>${escapeHtml(cat.name)}</strong>
          <span class="mono">PB: <strong>${escapeHtml(cat.personalBest)}</strong></span>
        </div>
        <div class="check-status" style="margin-top:0.2rem;">
          Συμμετοχές: <span class="mono">${(cat.progress || []).length}</span>
          ${cat.bestMatch ? ` · Καλύτερος αγώνας: ${escapeHtml(cat.bestMatch.matchName)} (${escapeHtml(cat.bestMatch.date)})` : ""}
        </div>
      </div>
    `
    )
    .join("");

  detailsEl.innerHTML = `
    <div class="kpi-row">
      <div class="kpi">
        <div class="kpi-label">Μετάλλια</div>
        <div class="kpi-value mono">${totalMedals}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Εμφανίσεις</div>
        <div class="kpi-value mono">${eligibleAppearances}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Χρυσά</div>
        <div class="kpi-value mono">${goldCount}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">% Επιτυχιών</div>
        <div class="kpi-value mono">${successRateInt}%</div>
      </div>
    </div>

    <div class="check-status" style="margin-bottom:0.75rem;">
      Σύλλογοι: <strong>${escapeHtml((athlete.clubs || []).join(", ") || "-")}</strong>
    </div>

    ${categoriesHtml}
  `;

  // Δεξιά: Γράφημα Πορείας Επιλεγμένου Αθλητή
  const availableBows = new Map();
  const availableDivisions = new Set();
  for (const ev of allEvents) {
    availableBows.set(ev.bowType, ev.bowLabel);
    availableDivisions.add(ev.division);
  }

  const bowOptionsHtml = [
    `<option value="all">Όλα τα τόξα</option>`,
    ...Array.from(availableBows.entries()).map(
      ([val, label]) => `<option value="${escapeHtml(val)}">${escapeHtml(label)}</option>`
    ),
  ].join("");

  const divisionOptionsHtml = [
    `<option value="all">Α' & Β' Κατ.</option>`,
    ...(availableDivisions.has("A") ? [`<option value="A">Α' Κατηγορία</option>`] : []),
    ...(availableDivisions.has("B") ? [`<option value="B">Β' Κατηγορία</option>`] : []),
  ].join("");

  chartPanelEl.innerHTML = `
    <h3 style="font-size:1rem;">Πορεία Επιδόσεων: ${escapeHtml(athlete.name)}</h3>
    <div class="athlete-chart-card">
      <div class="athlete-chart-header">
        <span class="check-status" style="margin:0;">Φίλτρα διαγράμματος:</span>
        <div class="athlete-chart-filters">
          <select id="chart-venue-filter" class="select select-sm" aria-label="Χώρος αγώνων">
            <option value="all">Indoor & Outdoor</option>
            <option value="indoor">Κλειστός (Indoor)</option>
            <option value="outdoor">Ανοιχτός (Outdoor)</option>
          </select>
          <select id="chart-bow-filter" class="select select-sm" aria-label="Είδος τόξου">
            ${bowOptionsHtml}
          </select>
          <select id="chart-division-filter" class="select select-sm" aria-label="Α ή Β κατηγορία">
            ${divisionOptionsHtml}
          </select>
        </div>
      </div>
      <div class="athlete-chart-wrap">
        <canvas id="athlete-progress-canvas"></canvas>
        <div id="athlete-chart-empty" class="check-status hidden" style="text-align:center; padding:2rem 0.5rem;">
          Δεν υπάρχουν καταγραφές για τον επιλεγμένο συνδυασμό φίλτρων.
        </div>
      </div>
    </div>
  `;

  const bowSelect = document.getElementById("chart-bow-filter");
  if (bowSelect && availableBows.size === 1) {
    const [onlyBow] = availableBows.keys();
    bowSelect.value = onlyBow;
  }

  for (const filterId of ["chart-venue-filter", "chart-bow-filter", "chart-division-filter"]) {
    document.getElementById(filterId)?.addEventListener("change", () => {
      updateAthleteProgressChart(athlete);
    });
  }

  updateAthleteProgressChart(athlete);
}

function setupTabs() {
  const buttons = document.querySelectorAll(".tab-btn");
  const athletesTab = document.getElementById("tab-athletes");
  const clubsTab = document.getElementById("tab-clubs");

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      buttons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");

      const tab = btn.getAttribute("data-tab");
      if (tab === "clubs") {
        athletesTab?.classList.add("hidden");
        clubsTab?.classList.remove("hidden");
      } else {
        clubsTab?.classList.add("hidden");
        athletesTab?.classList.remove("hidden");
      }
    });
  });
}

async function loadInitialData() {
  await loadAnonymizedHashes();
  try {
    const indexRes = await fetch("./data/index.json", { cache: "no-store" });
    if (indexRes.ok) {
      const indexJson = await indexRes.json();
      datasetMeta.lastCheck = indexJson.lastCheck || null;
      datasetMeta.checkIntervalHours = Number(indexJson.checkIntervalHours || 6);

      const chunkFiles = Array.isArray(indexJson.chunks)
        ? indexJson.chunks.map((c) => c.file).filter(Boolean)
        : ["./data/matches-2014-2024.json", "./data/matches-2025-2035.json"];

      const chunkResults = await Promise.all(
        chunkFiles.map(async (fileUrl) => {
          try {
            const res = await fetch(fileUrl, { cache: "no-store" });
            if (!res.ok) return [];
            const data = await res.json();
            return Array.isArray(data) ? data : Array.isArray(data?.matches) ? data.matches : [];
          } catch (chunkErr) {
            console.warn(`Αποτυχία φόρτωσης πακέτου ${fileUrl}:`, chunkErr);
            return [];
          }
        })
      );

      storedMatches = chunkResults.flat();
    } else {
      // Fallback σε περίπτωση που υπάρχει μόνο το ενιαίο data/matches.json
      const response = await fetch("./data/matches.json", { cache: "no-store" });
      if (response.ok) {
        const json = await response.json();
        datasetMeta.lastCheck = json.lastCheck || null;
        datasetMeta.checkIntervalHours = Number(json.checkIntervalHours || 6);
        storedMatches = Array.isArray(json.matches) ? json.matches : [];
      }
    }
  } catch (err) {
    console.warn("Δεν ήταν δυνατή η φόρτωση των δεδομένων αγώνων:", err);
  }

  renderNewMatchCheckStatus();
  renderStatistics();
}

document.addEventListener("DOMContentLoaded", () => {
  renderBanners();
  renderNewMatchCheckStatus();
  setupTabs();
  setupAthleteSearchUI();

  const searchForm = document.getElementById("match-search-form");
  searchForm?.addEventListener("submit", handleMatchSearch);

  const venueFilter = document.getElementById("venue-filter");
  venueFilter?.addEventListener("change", renderStatistics);

  const athleteSelect = document.getElementById("athlete-select");
  athleteSelect?.addEventListener("change", () => {
    renderSelectedAthlete(currentAthletesList);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && activeLiveMatchCode) {
      void pollActiveLiveMatch();
    }
  });

  window.addEventListener("pagehide", stopLiveMatchAutoRefresh);
  window.addEventListener("beforeunload", stopLiveMatchAutoRefresh);

  void loadInitialData();
});
