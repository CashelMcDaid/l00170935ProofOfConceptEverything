
// DOM elements
const roleSelect = document.getElementById("roleSelect");
const defenceSlider = document.getElementById("defenceSlider");
const defenceValue = document.getElementById("defenceValue");
const tableBody = document.getElementById("playerTable");
const noDataMessage = document.getElementById("noDataMessage");
const table = document.getElementById("playersTable");

// login + view controls
const loginIdInput = document.getElementById("loginUsername");
const loginPasswordInput = document.getElementById("loginPassword");
const loginButton = document.getElementById("loginButton");
const loginStatus = document.getElementById("loginStatus");
const viewAllButton = document.getElementById("viewAllBtn");
const viewFavButton = document.getElementById("viewFavBtn");
const standingsButton = document.getElementById("viewStandBtn");

// STATE 
let rawPlayers = [];        // /api/players
let currentPlayers = [];    // after scoring + filters
let sortKey = "overallScore";
let sortDir = "desc";       // "asc"  "desc"

let currentScoutId = null;
let currentScoutData = { favourites: [], notes: {} };
let viewMode = "all";       // "all"  "favourites"
let showingStandings = false;
let cachedStandings = null;

// HELPERS 
function clamp01(x) {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

function pct(x) {
  return Math.round(clamp01(x) * 100);
}

function num(x) {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

// Map backend position role for UI filters / weighting
function mapPositionToRole(pos) {
  if (!pos) return "Unknown";
  const p = String(pos).toLowerCase();
  if (p.startsWith("gk") || p.includes("goalkeeper")) return "Goalkeeper";
  if (p.startsWith("d") || p.includes("def")) return "Defender";
  if (p.startsWith("m") || p.includes("mid")) return "Midfielder";
  if (p.startsWith("f") || p.startsWith("a") || p.includes("att")) return "Attacker";
  return "Unknown";
}

function isFavourite(playerId) {
  if (
    !currentScoutId ||
    !currentScoutData ||
    !Array.isArray(currentScoutData.favourites)
  ) {
    return false;
  }
  const pid = String(playerId);
  return currentScoutData.favourites.includes(pid);
}

// Sorting
if (table) {
  table.addEventListener("click", (evt) => {
    const th = evt.target.closest("th[data-sort]");
    if (!th || showingStandings) return;

    const key = th.getAttribute("data-sort");
    if (!key) return;

    if (sortKey === key) {
      sortDir = sortDir === "asc" ? "desc" : "asc";
    } else {
      sortKey = key;
      sortDir = "desc";
    }
    renderTable();
  });
}

// Scoring
// defensiveWeight: 0 (very attacking) .. 100 (very defensive)
function buildScoredPlayers(roleFilter, defensiveWeight) {
  const defFactor = defensiveWeight / 100; // 0..1
  const attFactor = 1 - defFactor;

  // Maxima for normalising league-wide context
  const maxInterceptions =
    rawPlayers.reduce((max, p) => Math.max(max, num(p.interceptions)), 0) || 1;

  const maxShots =
    rawPlayers.reduce((max, p) => Math.max(max, num(p.shots)), 0) || 1;

  const maxPasses =
    rawPlayers.reduce(
      (max, p) => Math.max(max, num(p.passesAttempted)),
      0
    ) || 1;

  const result = [];

  outer: for (const p of rawPlayers) {
    const id = String(p.id);  
    const position = mapPositionToRole(p.position);

    // Role filter
    if (roleFilter !== "Any" && position !== roleFilter) continue outer;

    // Favourites view
    if (viewMode === "favourites" && currentScoutId) {
      if (!isFavourite(id)) continue outer;
    }

    const shots = num(p.shots);
    const goals = num(p.goals);
    const passesCompleted = num(p.passesCompleted);
    const passesAttempted = num(p.passesAttempted);
    const aerialWon = num(p.aerialDuelsWon);
    const aerialTotal = num(p.aerialDuelsTotal);
    const interceptionsRaw = num(p.interceptions);

    //  core rates
    const finishingRate = shots > 0 ? goals / shots : 0;
    const passingAccuracy =
      passesAttempted > 0 ? passesCompleted / passesAttempted : 0;
    const aerialWinRate = aerialTotal > 0 ? aerialWon / aerialTotal : 0;
    const interceptionsRate = interceptionsRaw / maxInterceptions;

    //volume (0..1) 
    const shotVolume = shots / maxShots;
    const passVolume = passesAttempted / maxPasses;

    // Shooting threat combine finishing quality + volume
    const shootingThreat =
      0.6 * finishingRate + 0.4 * shotVolume;

    // Scores for display
    const finishingScore = pct(finishingRate);
    const passingScore = pct(passingAccuracy);
    const aerialScore = pct(aerialWinRate);
    const interceptionsScore = pct(interceptionsRate);

    const conversionDisplay =
      shots > 0 ? `${finishingScore}% (${goals}/${shots})` : "N/A";

    // role-sensitive weighting 
    let attackRaw;
    let defenceRaw;
    let attackMult = 1;
    let defenceMult = 1;
    let attRoleBias = 0; // extra boost/penalty when slider is attacking
    let defRoleBias = 0; // extra boost/penalty when slider is defensive

    if (position === "Goalkeeper") {
      attackRaw =
        0.55 * passingAccuracy +
        0.20 * aerialWinRate +
        0.25 * passVolume;
      defenceRaw =
        0.50 * aerialWinRate +
        0.35 * interceptionsRate +
        0.15 * passingAccuracy;

      attackMult = 0.25;
      defenceMult = 1.20;
      attRoleBias = -0.20;
      defRoleBias = +0.15;

    } else if (position === "Defender") {
      attackRaw =
        0.05 * shootingThreat +
        0.35 * passingAccuracy +
        0.30 * passVolume +
        0.30 * aerialWinRate;

      defenceRaw =
        0.45 * aerialWinRate +
        0.35 * interceptionsRate +
        0.20 * passingAccuracy;

      attackMult = 0.45;
      defenceMult = 1.10;
      attRoleBias = -0.12;
      defRoleBias = +0.10;

    } else if (position === "Midfielder") {
      attackRaw =
        0.45 * shootingThreat +
        0.40 * passingAccuracy +
        0.15 * aerialWinRate;

      defenceRaw =
        0.25 * aerialWinRate +
        0.40 * interceptionsRate +
        0.35 * passingAccuracy;

      attackMult = 0.95;
      defenceMult = 0.95;
      attRoleBias = 0;
      defRoleBias = 0;

    } else {
      // Attacker / Unknown
      attackRaw =
        0.80 * shootingThreat +
        0.12 * passingAccuracy +
        0.08 * aerialWinRate;

      defenceRaw =
        0.30 * passingAccuracy +
        0.35 * aerialWinRate +
        0.35 * interceptionsRate;

      attackMult = 1.25;
      defenceMult = 0.80;
      attRoleBias = +0.15;
      defRoleBias = -0.10;
    }

    const attackComponent = attackRaw * attackMult;
    const defenceComponent = defenceRaw * defenceMult;

    const combined =
      attFactor * (attackComponent + attRoleBias) +
      defFactor * (defenceComponent + defRoleBias);

    const overallScore = pct(combined);

    result.push({
      id,
      name: p.name || "Unknown",
      team: p.team || "Unknown",
      position,
      heightCm: p.heightCm ? `${p.heightCm} cm` : "N/A",
      finishingScore,
      conversionDisplay,
      passingScore,
      aerialScore,
      interceptionsScore,
      overallScore,
    });
  }

  return result;
}

// Rendering players table 
function renderTable() {
  if (showingStandings) return;

  tableBody.innerHTML = "";

  if (!currentPlayers.length) {
    noDataMessage.style.display = "block";
    return;
  }
  noDataMessage.style.display = "none";

  const players = [...currentPlayers];

  players.sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];

    if (typeof av === "number" && typeof bv === "number") {
      return sortDir === "asc" ? av - bv : bv - av;
    }

    const as = String(av).toLowerCase();
    const bs = String(bv).toLowerCase();
    if (as < bs) return sortDir === "asc" ? -1 : 1;
    if (as > bs) return sortDir === "asc" ? 1 : -1;
    return 0;
  });

  for (const p of players) {
    const fav = isFavourite(p.id);
    const noteValue =
      currentScoutData.notes && currentScoutData.notes[p.id]
        ? currentScoutData.notes[p.id]
        : "";

    const safeNote = noteValue.replace(/"/g, "&quot;");

    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${p.name}</td>
      <td>${p.team}</td>
      <td>${p.position}</td>
      <td>${p.heightCm}</td>
      <td>${p.finishingScore}%</td>
      <td>${p.conversionDisplay}</td>
      <td>${p.passingScore}%</td>
      <td>${p.aerialScore}%</td>
      <td>${p.interceptionsScore}%</td>
      <td><strong>${p.overallScore}%</strong></td>
      <td>
        <button class="fav-toggle ${fav ? "fav-on" : ""}" data-id="${p.id}">
          ${fav ? "★" : "☆"}
        </button>
      </td>
      <td>
        <input
          class="note-input"
          data-id="${p.id}"
          type="text"
          value="${safeNote}"
          placeholder="Add note"
        />
      </td>
    `;
    tableBody.appendChild(row);
  }
}

//  Rendering Standings 
function renderStandings() {
  if (!cachedStandings || !Array.isArray(cachedStandings)) {
    noDataMessage.textContent = "No standings data available.";
    noDataMessage.style.display = "block";
    return;
  }

  showingStandings = true;
  noDataMessage.style.display = "none";
  tableBody.innerHTML = "";

  for (const row of cachedStandings) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td colspan="2">${row.position}</td>
      <td colspan="3">${row.team}</td>
      <td>GP: ${row.played}</td>
      <td>W: ${row.won}</td>
      <td>D: ${row.drawn}</td>
      <td>L: ${row.lost}</td>
      <td>GF: ${row.goalsFor}</td>
      <td>GA: ${row.goalsAgainst}</td>
      <td>Pts: ${row.points}</td>
    `;
    tableBody.appendChild(tr);
  }
}

// Scouts data / notes or favourites
async function loadScoutData(id) {
  try {
    const res = await fetch(`/api/user/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() || {};

    currentScoutData = {
      favourites: Array.isArray(data.favourites)
        ? data.favourites.map(String)   
        : [],
      notes: data.notes || {},
    };
  } catch (err) {
    console.error("Error loading scout data:", err);
    currentScoutData = { favourites: [], notes: {} };
  }
}
// save the scouts data
async function saveScoutData() {
  if (!currentScoutId) return;
  try {
    await fetch(`/api/user/${encodeURIComponent(currentScoutId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentScoutData),
    });
  } catch (err) {
    console.error("Error saving scout data:", err);
  }
}

// Click for favorites
tableBody.addEventListener("click", async (evt) => {
  const favBtn = evt.target.closest(".fav-toggle");
  if (favBtn && !showingStandings) {
    if (!currentScoutId) {
      alert("Log in as a scout to use favourites.");
      return;
    }
    const pid = String(favBtn.getAttribute("data-id"));
    const list = currentScoutData.favourites || [];

    const idx = list.indexOf(pid);
    if (idx === -1) list.push(pid);
    else list.splice(idx, 1);

    currentScoutData.favourites = list;
    await saveScoutData();

    const role = roleSelect.value;
    const defWeight = Number(defenceSlider.value);
    currentPlayers = buildScoredPlayers(role, defWeight);
    renderTable();
  }
});

// Event changes notes
tableBody.addEventListener("change", async (evt) => {
  const noteInput = evt.target.closest(".note-input");
  if (!noteInput || showingStandings) return;

  if (!currentScoutId) {
    alert("Log in as a scout to add notes.");
    noteInput.value = "";
    return;
  }

  const pid = noteInput.getAttribute("data-id");
  const text = noteInput.value;

  if (!currentScoutData.notes) currentScoutData.notes = {};
  currentScoutData.notes[pid] = text;
  await saveScoutData();
});

// Login and View
async function handleLogin() {
  const id = (loginIdInput.value || "").trim();
  if (!id) {
    alert("Enter a scout ID.");
    return;
  }

  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, password: loginPasswordInput.value || "" }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) {
      alert("Login failed.");
      return;
    }

    currentScoutId = id;
    await loadScoutData(id);

    loginStatus.textContent = `Logged in as scout (${id})`;

    const role = roleSelect.value;
    const defWeight = Number(defenceSlider.value);
    currentPlayers = buildScoredPlayers(role, defWeight);
    renderTable();
  } catch (err) {
    console.error("Login error:", err);
    alert("Login error (check server console).");
  }
}

if (loginButton) {
  loginButton.addEventListener("click", (e) => {
    e.preventDefault();
    handleLogin();
  });
}

function setViewMode(mode) {
  viewMode = mode;
  showingStandings = false;

  if (viewAllButton) {
    viewAllButton.classList.toggle("active", mode === "all");
  }
  if (viewFavButton) {
    viewFavButton.classList.toggle("active", mode === "favourites");
  }

  const role = roleSelect.value;
  const defWeight = Number(defenceSlider.value);
  currentPlayers = buildScoredPlayers(role, defWeight);
  renderTable();
}

if (viewAllButton) {
  viewAllButton.addEventListener("click", () => setViewMode("all"));
}
if (viewFavButton) {
  viewFavButton.addEventListener("click", () => setViewMode("favourites"));
}

if (standingsButton) {
  standingsButton.addEventListener("click", async () => {
    if (showingStandings) {
      showingStandings = false;
      const role = roleSelect.value;
      const defWeight = Number(defenceSlider.value);
      currentPlayers = buildScoredPlayers(role, defWeight);
      renderTable();
      return;
    }

    try {
      if (!cachedStandings) {
        const res = await fetch("/api/standings");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        cachedStandings = await res.json();
      }
      renderStandings();
    } catch (err) {
      console.error("Error loading standings:", err);
      alert("Error loading standings (check server console).");
    }
  });
}

// Slider and the role filter 
roleSelect.addEventListener("change", () => {
  showingStandings = false;
  const role = roleSelect.value;
  const defWeight = Number(defenceSlider.value);
  currentPlayers = buildScoredPlayers(role, defWeight);
  renderTable();
});

defenceSlider.addEventListener("input", () => {
  defenceValue.textContent = `${defenceSlider.value}%`;
});

defenceSlider.addEventListener("change", () => {
  showingStandings = false;
  const role = roleSelect.value;
  const defWeight = Number(defenceSlider.value);
  currentPlayers = buildScoredPlayers(role, defWeight);
  renderTable();
});

// Initailise everything
async function init() {
  defenceValue.textContent = `${defenceSlider.value}%`;

  try {
    const res = await fetch("/api/players");
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    rawPlayers = await res.json();

    if (!Array.isArray(rawPlayers) || rawPlayers.length === 0) {
      noDataMessage.textContent = "No player data available.";
      noDataMessage.style.display = "block";
      return;
    }

    const role = roleSelect.value;
    const defWeight = Number(defenceSlider.value);
    currentPlayers = buildScoredPlayers(role, defWeight);
    renderTable();
  } catch (err) {
    console.error("Error fetching players:", err);
    noDataMessage.textContent = "Error loading data from server.";
    noDataMessage.style.display = "block";
  }
}

init();
