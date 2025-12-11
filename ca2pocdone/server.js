
import express from "express";
import dotenv from "dotenv";
import axios from "axios";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json()); // for saving scout data

// -------------------------------------------------------------
// Helpers
// -------------------------------------------------------------
function num(x) {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

function simplePosition(raw) {
  const pos = (raw || "").toLowerCase();
  if (pos.includes("goalkeeper") || pos.startsWith("gk")) return "Goalkeeper";
  if (pos.includes("def")) return "Defender";
  if (pos.includes("mid")) return "Midfielder";
  if (pos.includes("att") || pos.includes("for")) return "Attacker";
  return "Unknown";
}


// Scout data (favourites + notes) stored in data/userData.json

const userDataPath = path.join(__dirname, "data", "userData.json");

function loadUserData() {
  try {
    if (!fs.existsSync(userDataPath)) return {};
    const raw = fs.readFileSync(userDataPath, "utf8");
    return JSON.parse(raw || "{}");
  } catch (err) {
    console.error("Error loading userData.json:", err.message);
    return {};
  }
}

function saveUserData(data) {
  try {
    fs.writeFileSync(userDataPath, JSON.stringify(data, null, 2), "utf8");
  } catch (err) {
    console.error("Error saving userData.json:", err.message);
  }
}

// simple login – PoC: only id="scout" and password="password" are accepted
app.post("/api/login", (req, res) => {
  const { id, password } = req.body || {};
  if (id === "scout" && password === "password") {
    return res.json({ ok: true, role: "scout" });
  }
  return res.json({ ok: false, message: "Invalid credentials" });
});

app.get("/api/user/:id", (req, res) => {
  const id = req.params.id;
  const all = loadUserData();
  const user = all[id] || { favourites: [], notes: {} };
  res.json(user);
});

app.put("/api/user/:id", (req, res) => {
  const id = req.params.id;
  const body = req.body || {};
  const all = loadUserData();
  all[id] = body;
  saveUserData(all);
  res.json({ ok: true });
});


// Football-Data.org – standings

async function fetchStandings() {
  const apiKey = process.env.FOOTBALL_DATA_API_KEY;
  if (!apiKey) {
    console.warn("FOOTBALL_DATA_API_KEY missing standings disabled.");
    return [];
  }

  try {
    const res = await axios.get(
      "https://api.football-data.org/v4/competitions/PL/standings",
      { headers: { "X-Auth-Token": apiKey } }
    );

    const table = res.data.standings?.[0]?.table || [];
    console.log(`Loaded PL standings for ${table.length} teams.`);

    return table.map((t) => ({
      position: t.position,
      team: t.team.name,
      played: t.playedGames,
      won: t.won,
      drawn: t.draw,
      lost: t.lost,
      goalsFor: t.goalsFor,
      goalsAgainst: t.goalsAgainst,
      points: t.points,
    }));
  } catch (err) {
    console.error("Error fetching standings:", err.message);
    return [];
  }
}


// API-Football players + stats


async function fetchPlayers() {
  const apiKey = process.env.API_FOOTBALL_KEY;
  const league = process.env.API_FOOTBALL_LEAGUE_ID || 39; // PL
  const season = process.env.API_FOOTBALL_SEASON || 2025;

  if (!apiKey) {
    console.error("API_FOOTBALL_KEY missing cannot fetch players.");
    return [];
  }

  console.log(`--- API-Football: league=${league}, season=${season} ---`);

  const all = [];
  let page = 1;

  while (true) {
    console.log(`Calling API-Football page ${page} (league=${league}, season=${season})...`);

    try {
      const res = await axios.get(
        "https://v3.football.api-sports.io/players",
        {
          headers: { "x-apisports-key": apiKey },
          params: { league, season, page },
        }
      );

      const response = res.data.response;
      if (!response || response.length === 0) {
        console.log("No more players from API (empty response).");
        break;
      }

      console.log(`API-Football page ${page} returned ${response.length} rows.`);

      for (const entry of response) {
        const player = entry.player;
        const stat = entry.statistics?.[0];
        if (!player || !stat) continue;

        const games = stat.games || {};
        const shots = stat.shots || {};
        const goals = stat.goals || {};
        const passes = stat.passes || {};
        const duels = stat.duels || {};
        const tackles = stat.tackles || {};

        const position = simplePosition(games.position);

        // Height parsing (real where possible) 
        let heightCm = null;
        if (player.height) {
          const cmMatch = player.height.match(/(\d+)\s*cm/i);
          if (cmMatch) {
            heightCm = parseInt(cmMatch[1], 10);
          } else {
            const anyDigits = player.height.match(/(\d+)/);
            if (anyDigits) heightCm = parseInt(anyDigits[1], 10);
          }
        }
        if (!heightCm || !Number.isFinite(heightCm)) {
          const defaults = {
            Goalkeeper: 190,
            Defender: 185,
            Midfielder: 178,
            Attacker: 182,
          };
          heightCm = defaults[position] || 180;
        }

        //  Passing 
        const totalPasses = num(passes.total);
        let passesAttempted = totalPasses;
        let passesCompleted = 0;

        // API often gives passes.accuracy as a % 
        if (
          passes.accuracy !== undefined &&
          passes.accuracy !== null &&
          passes.accuracy !== ""
        ) {
          const accNum = Number(passes.accuracy);
          if (Number.isFinite(accNum) && passesAttempted > 0) {
            const acc01 = accNum / 100;
            passesCompleted = Math.round(acc01 * passesAttempted);
          }
        }

        // This is a fallback so if accuracy not present but completed is rare
        if (!passesCompleted && num(passes.completed) > 0) {
          passesCompleted = num(passes.completed);
          if (!passesAttempted) passesAttempted = passesCompleted;
        }

        const aerialDuelsTotal = num(duels.total);
        const aerialDuelsWon = num(duels.won);
        const interceptions = num(tackles.interceptions);

        // Skip players with absolutely no activity 
        const appearances = num(games.appearances);
        if (
          appearances === 0 &&
          num(shots.total) === 0 &&
          passesAttempted === 0 &&
          aerialDuelsTotal === 0 &&
          interceptions === 0
        ) {
          continue;
        }

        all.push({
          id: player.id,
          name: player.name,
          team: stat.team?.name || "Unknown",
          position,
          heightCm,
          shots: num(shots.total),
          goals: num(goals.total),
          passesCompleted,
          passesAttempted,
          aerialDuelsWon,
          aerialDuelsTotal,
          interceptions,
        });
      }

      const totalPages = res.data.paging?.total || page;
      if (page >= totalPages) break;
      page += 1;
    } catch (err) {
      console.error("Error calling API-Football:", err.message);
      if (err.response?.data) {
        console.error(
          "API-Football error body:",
          JSON.stringify(err.response.data, null, 2)
        );
      }
      break;
    }
  }

  console.log(`Fetched ${all.length} players from API-Football in total.`);
  return all;
}


// Cache + routes

let cachedPlayers = [];
let standingsList = [];

app.get("/api/players", (req, res) => {
  res.json(cachedPlayers);
});

app.get("/api/standings", (req, res) => {
  res.json(standingsList);
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});


// Starting it up so it with fetch players and get standings, then merge

async function startup() {
  const players = await fetchPlayers();
  standingsList = await fetchStandings();

  // Build map for quick lookup by team
  const standingsMap = {};
  for (const t of standingsList) {
    standingsMap[t.team] = t;
  }

  cachedPlayers = players.map((p) => ({
    ...p,
    teamStanding: standingsMap[p.team]?.position ?? null,
  }));

  console.log("Players loaded:", cachedPlayers.length);
}

app.listen(PORT, async () => {
  await startup();
  console.log(`AI Football Scout – PoC running at http://localhost:${PORT}`);
});
