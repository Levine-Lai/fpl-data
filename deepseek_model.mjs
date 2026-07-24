#!/usr/bin/env node
/**
 * DeepSeek FPL 26/27 Initial Price Prediction Model v4
 * ======================================================
 * Fixed CSV parsing with correct vaastav column mapping.
 * Direct percentile-mapping approach with position-aware curves.
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

const log = (msg) => process.stdout.write(`[DeepSeek] ${msg}\n`);

const normalizeName = (name) => {
  if (!name) return "";
  return String(name).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/ø/g, "o").replace(/đ/g, "d").replace(/ł/g, "l").replace(/[^a-z0-9]/g, "");
};

const POSITION_MAP = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
const BIG6 = new Set(["Arsenal", "Chelsea", "Liverpool", "Manchester City", "Manchester United", "Tottenham Hotspur"]);
const PROMOTED_2026 = new Set(["Coventry City", "Ipswich Town", "Hull City"]);
const PRICE_BOUNDS = { GK: [4.0, 6.5], DEF: [4.0, 8.0], MID: [4.5, 15.0], FWD: [4.5, 15.0] };

const fplStyle = (v) => {
  const val = Math.round((v + 1e-10) * 100) / 100;
  const floor = Math.floor(val), frac = Math.round((val - floor) * 100) / 100;
  if (frac <= 0.29) return floor;
  if (frac <= 0.75) return floor + 0.5;
  return floor + 1.0;
};

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }
function median(arr) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

// ── Proper CSV parsing for vaastav format ──────────────────────────────

function parseCSVLine(line) {
  const fields = [];
  let current = "", inQuote = false;
  for (const ch of line) {
    if (ch === '"') { inQuote = !inQuote; continue; }
    if (ch === ',' && !inQuote) { fields.push(current.trim()); current = ""; continue; }
    current += ch;
  }
  fields.push(current.trim());
  return fields;
}

function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = parseCSVLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const fields = parseCSVLine(lines[i]);
    const row = {};
    headers.forEach((h, j) => { row[h] = fields[j] !== undefined ? fields[j] : ""; });
    rows.push(row);
  }
  return rows;
}

// ── Load data ──────────────────────────────────────────────────────────

function loadHistoricalPrices() {
  log("Loading historical prices...");
  const text = readFileSync(`${ROOT}/FPL_initial_player_prices_2016-17_to_2025-26.csv`, "utf8");
  return parseCSV(text).map(r => ({
    ...r,
    season_start_year: parseInt(r.season_start_year),
    player_id: parseInt(r.player_id),
    position: POSITION_MAP[r.position_code] || r.position,
    initial_price_gbp_m: parseFloat(r.initial_price_gbp_m),
    norm_name: normalizeName(r.full_name),
  }));
}

function loadRawPlayerStats() {
  log("Loading cached vaastav player stats...");
  const dir = `${ROOT}/data/cache`;
  const files = readdirSync(dir).filter(f => f.match(/^vaastav_20\d\d-\d\d_players_raw\.csv$/));
  const rawByYear = {};
  for (const file of files) {
    const match = file.match(/^vaastav_(\d{4})-/);
    if (!match) continue;
    const year = parseInt(match[1]);
    const text = readFileSync(`${dir}/${file}`, "utf8");
    const parsed = parseCSV(text);

    const processed = [];
    for (const r of parsed) {
      const elemType = parseInt(r.element_type);
      const fullName = `${r.first_name || ""} ${r.second_name || ""}`.trim();
      processed.push({
        id: parseInt(r.id),
        code: r.code && r.code !== "" ? parseInt(r.code) : null,
        season_start_year: year,
        full_name: fullName,
        norm_name: normalizeName(fullName),
        web_name: r.web_name || "",
        norm_web_name: normalizeName(r.web_name || ""),
        position: POSITION_MAP[elemType] || "UNK",
        // Stats - using correct vaastav column names
        total_points: parseFloat(r.total_points) || 0,
        minutes: parseFloat(r.minutes) || 0,
        goals_scored: parseFloat(r.goals_scored) || 0,
        assists: parseFloat(r.assists) || 0,
        clean_sheets: parseFloat(r.clean_sheets) || 0,
        goals_conceded: parseFloat(r.goals_conceded) || 0,
        bonus: parseFloat(r.bonus) || 0,
        bps: parseFloat(r.bps) || 0,
        creativity: parseFloat(r.creativity) || 0,
        influence: parseFloat(r.influence) || 0,
        threat: parseFloat(r.threat) || 0,
        ict_index: parseFloat(r.ict_index) || 0,
        now_cost: parseFloat(r.now_cost) || 0,
        team_id: parseInt(r.team) || 0,
        team_name: "", // Will be filled in by teamIdToName
        starts: parseFloat(r.starts) || 0,
        saves: parseFloat(r.saves) || 0,
        yellow_cards: parseFloat(r.yellow_cards) || 0,
        red_cards: parseFloat(r.red_cards) || 0,
        expected_goals: parseFloat(r.expected_goals) || 0,
        expected_assists: parseFloat(r.expected_assists) || 0,
        expected_goals_conceded: parseFloat(r.expected_goals_conceded) || 0,
      });
    }
    rawByYear[year] = processed;
    log(`  ${year}-${String(year+1).slice(-2)}: ${processed.length} players`);
  }
  return rawByYear;
}

function mapTeamIdsToNames(rawByYear, prices) {
  // Build team_id → team_name mapping from the price CSV
  const teamMap = {};
  for (const p of prices) {
    if (p.team_id && p.team) teamMap[parseInt(p.team_id)] = p.team;
  }
  // Apply to all raw data
  for (const [year, raw] of Object.entries(rawByYear)) {
    for (const r of raw) {
      r.team_name = teamMap[r.team_id] || `Team_${r.team_id}`;
    }
  }
  log(`  Team mapping: ${Object.keys(teamMap).length} team IDs mapped`);
}

function loadRoster() {
  log("Loading roster...");
  const text = readFileSync(`${ROOT}/data/2026-27_roster.csv`, "utf8");
  return text.trim().split(/\r?\n/).slice(1).map(line => {
    const [team, player, position] = line.split(",");
    return { team: team?.trim(), player: player?.trim(), position: position?.trim()?.toUpperCase() };
  }).filter(r => r.team && r.player);
}

function loadCompactPrices() {
  const path = `${ROOT}/data/compact_prices_2026_27.json`;
  if (!existsSync(path)) return [];
  log("Loading compact prices for reference...");
  return JSON.parse(readFileSync(path, "utf8"));
}

// ── Build identity maps ────────────────────────────────────────────────

function buildIdentityMaps(rawByYear) {
  log("Building identity maps...");
  const fullIndex = {}, lastIndex = {}, webIndex = {};
  for (const [year, raw] of Object.entries(rawByYear)) {
    for (const r of raw) {
      if (!r.code) continue;
      const y = parseInt(year);
      if (r.norm_name) {
        if (!fullIndex[r.norm_name]) fullIndex[r.norm_name] = [];
        fullIndex[r.norm_name].push([y, r.code]);
      }
      if (r.norm_web_name && r.norm_web_name.length > 1) {
        if (!webIndex[r.norm_web_name]) webIndex[r.norm_web_name] = [];
        webIndex[r.norm_web_name].push([y, r.code]);
      }
      const parts = (r.full_name || "").split(" ");
      const last = normalizeName(parts[parts.length - 1]);
      if (last && last.length > 1) {
        if (!lastIndex[last]) lastIndex[last] = [];
        lastIndex[last].push([y, r.code, r.full_name]);
      }
    }
  }
  log(`  ${Object.keys(fullIndex).length} full names, ${Object.keys(webIndex).length} web names, ${Object.keys(lastIndex).length} last names`);
  return { fullIndex, lastIndex, webIndex };
}

// ── Build training pairs ────────────────────────────────────────────────

function getHistory(code, targetYear, rawByYear) {
  if (!code) return [];
  const found = [];
  const years = Object.keys(rawByYear).map(Number).filter(y => y < targetYear).sort((a, b) => b - a);
  for (const year of years) {
    const m = rawByYear[year].filter(r => r.code === code);
    if (m.length) { found.push(m[0]); if (found.length >= 3) break; }
  }
  return found;
}

function buildPointsToPriceData(prices, rawByYear) {
  log("Building points→price training pairs...");
  // Map player_id to code
  const idToCode = {};
  for (const [year, raw] of Object.entries(rawByYear))
    for (const r of raw) if (r.id && r.code) idToCode[r.id] = r.code;

  const pairs = [];
  for (const p of prices) {
    const year = p.season_start_year;
    if (year < 2017) continue;
    const code = idToCode[p.player_id];
    if (!code) continue;

    // Get prior season stats
    const priorYear = year - 1;
    const priorRaw = rawByYear[priorYear];
    if (!priorRaw) continue;
    const priorStats = priorRaw.filter(r => r.code === code);
    if (!priorStats.length) continue;

    const prior = priorStats[0];
    const priorPts = parseFloat(prior.total_points) || 0;

    // Also get 2-seasons-ago for weighting
    const prior2Raw = rawByYear[priorYear - 1];
    let prior2Pts = 0;
    if (prior2Raw) {
      const p2 = prior2Raw.filter(r => r.code === code);
      if (p2.length) prior2Pts = parseFloat(p2[0].total_points) || 0;
    }

    const weightedPts = prior2Pts > 0 ? 0.7 * priorPts + 0.3 * prior2Pts : priorPts;
    const team = p.team;

    pairs.push({
      position: p.position,
      prior_points: weightedPts,
      prior_single_pts: priorPts,
      prior2_pts: prior2Pts,
      target_price: p.initial_price_gbp_m,
      team_tier: BIG6.has(team) ? "BIG6" : "OTHER",
      target_year: year,
    });
  }
  log(`  ${pairs.length} training pairs`);
  return pairs;
}

// ── Build percentile tables ─────────────────────────────────────────────

function buildPercentileTables(pairs) {
  log("Building percentile lookup tables...");
  const tables = {};
  for (const pos of ["GK", "DEF", "MID", "FWD"]) {
    const posPairs = pairs.filter(p => p.position === pos).sort((a, b) => a.prior_points - b.prior_points);
    if (!posPairs.length) continue;

    const pointsArr = posPairs.map(p => p.prior_points);
    const pricesArr = posPairs.map(p => p.target_price);

    // Smoothed curve with smaller window
    const curve = [];
    const nSteps = 100;
    for (let i = 0; i <= nSteps; i++) {
      const pct = i / nSteps;
      const idx = Math.min(Math.floor(pct * (pointsArr.length - 1)), pointsArr.length - 1);
      const window = Math.max(5, Math.floor(posPairs.length * 0.05));
      const start = Math.max(0, idx - window);
      const end = Math.min(pointsArr.length, idx + window + 1);
      const winPrices = pricesArr.slice(start, end);
      curve.push({ percentile: pct, points: pointsArr[idx], price: median(winPrices) });
    }

    const allPrices = posPairs.map(p => p.target_price).sort((a, b) => a - b);
    tables[pos] = {
      curve, pairs: posPairs, priceDist: allPrices, pointDist: pointsArr,
      minPrice: allPrices[0] || 4.0,
      p10: allPrices[Math.floor(allPrices.length * 0.10)] || 4.5,
      p25: allPrices[Math.floor(allPrices.length * 0.25)] || 4.5,
      p50: allPrices[Math.floor(allPrices.length * 0.50)] || 5.0,
      p75: allPrices[Math.floor(allPrices.length * 0.75)] || 5.5,
      p90: allPrices[Math.floor(allPrices.length * 0.90)] || 6.5,
      p95: allPrices[Math.floor(allPrices.length * 0.95)] || 7.5,
      p99: allPrices[Math.floor(allPrices.length * 0.99)] || 10.0,
    };
  }
  return tables;
}

// ── Match player to FPL code ────────────────────────────────────────────

function matchPlayer(name, fullIndex, webIndex, lastIndex) {
  const key = normalizeName(name);
  // 1. Exact full name match
  if (fullIndex[key]?.length) {
    const best = fullIndex[key].sort((a, b) => b[0] - a[0])[0];
    return { code: best[1], score: 1.0, method: "exact_full" };
  }
  // 2. Web name match
  if (webIndex[key]?.length) {
    const best = webIndex[key].sort((a, b) => b[0] - a[0])[0];
    return { code: best[1], score: 0.95, method: "web_name" };
  }
  // 3. Last name fuzzy match
  const parts = name.split(" ");
  const last = normalizeName(parts[parts.length - 1]);
  const cands = lastIndex[last] || [];
  let bestCode = null, bestScore = 0;
  for (const [yr, cd, fn] of cands) {
    const nk = normalizeName(fn);
    let matches = 0, total = Math.max(key.length, nk.length);
    for (let i = 0; i < Math.min(key.length, nk.length); i++)
      if (key[i] === nk[i]) matches++;
    // Bonus for recent years
    const yrBonus = Math.max(0, (yr - 2020) * 0.005);
    const score = matches / total + yrBonus;
    if (score > bestScore) { bestScore = score; bestCode = cd; }
  }
  if (bestScore >= 0.75) return { code: bestCode, score: bestScore, method: "fuzzy_last" };
  return { code: null, score: bestScore, method: "unmatched" };
}

// ── Predict price ───────────────────────────────────────────────────────

function predictPrice(player, tables, rawByYear, priceByCodeYear,
                      fullIndex, webIndex, lastIndex, fallbackIndex) {
  const { team, player: name, position } = player;

  // Match to FPL code
  let { code, score, method } = matchPlayer(name, fullIndex, webIndex, lastIndex);

  // Fallback: try direct text-index lookup for unmatched players
  if (!code && fallbackIndex) {
    const normName = normalizeName(name);
    // Try exact match
    let fbCode = fallbackIndex[normName];
    if (fbCode) {
      code = fbCode; score = 0.85; method = "fallback_exact";
    }
    // Try by splitting name and matching last name + first initial
    if (!code) {
      const tokens = name.toLowerCase().split(/\s+/).filter(t => t.length > 1);
      if (tokens.length >= 2) {
        const firstName = tokens[0];
        const lastName = tokens[tokens.length - 1];
        // Look for entries matching: firstInitial+lastName or firstName+lastName
        const partialKeys = [
          normalizeName(firstName[0] + lastName),
          normalizeName(firstName + lastName),
          normalizeName(lastName),
        ];
        for (const pk of partialKeys) {
          if (fallbackIndex[pk]) { fbCode = fallbackIndex[pk]; break; }
        }
        if (fbCode) {
          code = fbCode; score = 0.75; method = "fallback_partial";
        }
      }
    }
  }

  const history = getHistory(code, 2026, rawByYear);

  const table = tables[position];
  if (!table) return { price: PRICE_BOUNDS[position]?.[0] || 4.5, code, history, weightedPts: 0, lastPts: 0, lastMins: 0, gap: 10, seasonsHist: 0, tier: "OTHER", isNew: true };

  // Compute weighted historical points
  let weightedPts = 0, totalW = 0, lastPts = 0, lastMins = 0, lastYear = 0;
  let bestPts = 0;
  if (history.length > 0) {
    const wts = [1.0, 0.55, 0.30];
    for (let i = 0; i < Math.min(history.length, 3); i++) {
      const pts = parseFloat(history[i].total_points) || 0;
      weightedPts += pts * wts[i];
      totalW += wts[i];
      if (i === 0) {
        lastPts = pts;
        lastMins = parseFloat(history[i].minutes) || 0;
        lastYear = history[i].season_start_year;
      }
      bestPts = Math.max(bestPts, pts);
    }
    weightedPts /= totalW;
  }

  const gap = history.length > 0 ? (2025 - lastYear) : 10;
  const seasonsHist = history.length;
  const promoted = PROMOTED_2026.has(team);
  const tier = promoted ? "PROMOTED" : (BIG6.has(team) ? "BIG6" : "OTHER");
  const isNew = seasonsHist === 0;
  const prevTeam = history.length > 0 ? history[0].team_name : null;

  // ── Core pricing ──
  let price;

  if (isNew) {
    const refs = {
      GK_BIG6: 5.0, GK_OTHER: 4.5, GK_PROMOTED: 4.0,
      DEF_BIG6: 5.0, DEF_OTHER: 4.5, DEF_PROMOTED: 4.0,
      MID_BIG6: 5.5, MID_OTHER: 5.0, MID_PROMOTED: 4.5,
      FWD_BIG6: 5.5, FWD_OTHER: 5.0, FWD_PROMOTED: 4.5,
    };
    price = refs[`${position}_${tier}`] || 5.0;
  } else if (seasonsHist >= 1 && gap <= 1) {
    // Points percentile → price from curve
    const pd = table.pointDist;
    let below = 0;
    for (const v of pd) if (v < weightedPts) below++;
    const pct = pd.length > 0 ? below / pd.length : 0.5;

    // Look up price from smoothed curve
    const curve = table.curve;
    let curvePrice = table.p50;
    for (let i = 0; i < curve.length - 1; i++) {
      if (curve[i].percentile <= pct && curve[i + 1].percentile >= pct) {
        const t = (pct - curve[i].percentile) / (curve[i + 1].percentile - curve[i].percentile);
        curvePrice = curve[i].price + t * (curve[i + 1].price - curve[i].price);
        break;
      }
    }

    // Blend with lag initial price if available
    const lagPrice = priceByCodeYear[`${code}_${lastYear}`];
    if (lagPrice && lastYear >= 2024) {
      price = 0.55 * curvePrice + 0.45 * lagPrice;
    } else if (lagPrice) {
      price = 0.65 * curvePrice + 0.35 * lagPrice * Math.pow(0.85, 2025 - lastYear);
    } else {
      price = curvePrice;
    }

    // Trajectory adjustment
    if (history.length >= 2) {
      const recent = parseFloat(history[0].total_points) || 0;
      const prev = parseFloat(history[1].total_points) || 1;
      if (recent > prev * 1.3 && recent > 50) price += 0.5;
      if (recent < prev * 0.5 && prev > 50) price -= 0.5;
    }

    // Low minutes adjustment
    if (lastMins > 0 && lastMins < 500) price -= 0.5 * (1 - lastMins / 500);

  } else if (seasonsHist >= 1 && gap <= 3) {
    // Historical gap: baseline with discount
    const pd = table.pointDist;
    let below = 0;
    for (const v of pd) if (v < weightedPts * Math.pow(0.8, gap)) below++;
    const pct = pd.length > 0 ? below / pd.length : 0.3;
    const curve = table.curve;
    let curvePrice = table.p25;
    for (let i = 0; i < curve.length - 1; i++) {
      if (curve[i].percentile <= pct && curve[i + 1].percentile >= pct) {
        const t = (pct - curve[i].percentile) / (curve[i + 1].percentile - curve[i].percentile);
        curvePrice = curve[i].price + t * (curve[i + 1].price - curve[i].price);
        break;
      }
    }
    const baseline = position === "GK" ? 4.5 : (position === "DEF" ? 4.5 : 5.0);
    price = 0.5 * curvePrice + 0.5 * baseline;
    price -= 0.5 * Math.min(gap - 1, 3);
  } else {
    price = position === "GK" ? 4.5 : (position === "DEF" ? 4.5 : 5.0);
  }

  // ── Adjustments ──

  // Big 6 premium for established players
  if (tier === "BIG6" && !isNew) {
    price += 0.5;
    if (weightedPts > 150) price += 0.5;
    if (weightedPts > 200) price += 0.5;
  }

  // Promoted team discount
  if (tier === "PROMOTED" && !isNew) price -= 0.3;

  // Transfer premium: moving to Big 6
  if (prevTeam && !BIG6.has(prevTeam) && BIG6.has(team) && !isNew) price += 0.30;

  // Transfer: leaving Big 6
  if (prevTeam && BIG6.has(prevTeam) && !BIG6.has(team) && !isNew) price -= 0.30;

  // Clamp
  const [lo, hi] = PRICE_BOUNDS[position] || [4.0, 15.0];
  price = Math.max(lo, Math.min(hi, price));

  return { price, code, history, weightedPts, lastPts, lastMins, gap, seasonsHist, tier, isNew, prevTeam, method, matchScore: score };
}

// ── DC prediction ──────────────────────────────────────────────────────

function predictDC(player, code, rawByYear) {
  if (player.position === "GK") return 0;

  const r25 = rawByYear[2025];
  let lastMins = 0;
  if (r25 && code) {
    const m = r25.filter(r => r.code === code);
    if (m.length) lastMins = parseFloat(m[0].minutes) || 0;
  }

  // Also check history for minutes
  if (lastMins === 0 && code) {
    const hist = getHistory(code, 2026, rawByYear);
    if (hist.length > 0) lastMins = parseFloat(hist[0].minutes) || 0;
  }

  let estMins;
  if (lastMins > 1500) estMins = lastMins * 0.85;
  else if (lastMins > 500) estMins = lastMins * 0.6 + 800;
  else if (PROMOTED_2026.has(player.team)) estMins = 2200;
  else if (BIG6.has(player.team)) estMins = 1200;
  else estMins = 1500;
  estMins = Math.min(estMins, 3420);

  let rate;
  if (player.position === "DEF") rate = 0.42;
  else if (player.position === "MID") rate = 0.28;
  else rate = 0.10;

  if (PROMOTED_2026.has(player.team)) rate *= 1.15;
  else if (BIG6.has(player.team)) rate *= 0.85;

  return Math.min(Math.round(rate * estMins / 90.0 * 100) / 100, 70);
}

// ── Main ────────────────────────────────────────────────────────────────

function main() {
  log("=".repeat(60));
  log("DeepSeek FPL 26/27 Price Prediction Model v4");
  log("Fixed parsing + Direct percentile mapping");
  log("=".repeat(60));

  const prices = loadHistoricalPrices();
  const rawByYear = loadRawPlayerStats();
  const roster = loadRoster();
  const compactPrices = loadCompactPrices();

  // Map team IDs to names
  mapTeamIdsToNames(rawByYear, prices);

  // Build identity maps
  const { fullIndex, lastIndex, webIndex } = buildIdentityMaps(rawByYear);

  // Build priceByCodeYear map
  const idToCode = {};
  for (const [year, raw] of Object.entries(rawByYear))
    for (const r of raw) if (r.id && r.code) idToCode[r.id] = r.code;
  const priceByCodeYear = {};
  for (const p of prices) {
    const code = idToCode[p.player_id];
    if (code) priceByCodeYear[`${code}_${p.season_start_year}`] = p.initial_price_gbp_m;
  }

  // Build percentile tables
  const pairs = buildPointsToPriceData(prices, rawByYear);
  const tables = buildPercentileTables(pairs);

  // Print calibration
  log("\nCalibration (points→price percentiles):");
  for (const pos of ["FWD", "MID", "DEF", "GK"]) {
    const t = tables[pos];
    if (!t) continue;
    log(`  ${pos}: p25=£${t.p25.toFixed(1)} p50=£${t.p50.toFixed(1)} p75=£${t.p75.toFixed(1)} p90=£${t.p90.toFixed(1)} p95=£${t.p95.toFixed(1)} p99=£${t.p99.toFixed(1)}`);
  }

  // Build last_price/last_points maps
  const lastPriceMap = {}, lastPointsMap = {};
  for (const cp of compactPrices) {
    const key = `${cp.team}|||${cp.player}`;
    if (cp.last_price != null && cp.last_price !== "") lastPriceMap[key] = cp.last_price;
    if (cp.last_points != null && cp.last_points !== "") lastPointsMap[key] = cp.last_points;
  }
  // Supplement from raw 25/26
  const r25 = rawByYear[2025];
  if (r25) {
    for (const r of r25) {
      const key = `${r.team_name}|||${r.full_name}`;
      if (!(key in lastPriceMap) && r.now_cost) lastPriceMap[key] = parseFloat(r.now_cost) / 10.0;
      if (!(key in lastPointsMap)) lastPointsMap[key] = parseFloat(r.total_points) || 0;
    }
  }

  // Also try matching via normalize
  const r25ByName = {};
  if (r25) for (const r of r25) r25ByName[r.norm_name] = r;

  // ── Build brute-force fallback index for unmatched players ──
  // Scans raw CSV text directly (bypasses CSV parser issues)
  log("Building fallback name index...");
  const fallbackIndex = {}; // norm_name → code
  for (const [year, raw] of Object.entries(rawByYear)) {
    const csvPath = `${ROOT}/data/cache/vaastav_${year}-${String(parseInt(year)+1).slice(-2)}_players_raw.csv`;
    if (!existsSync(csvPath)) continue;
    const rawText = readFileSync(csvPath, "utf8");
    const rawLines = rawText.split(/\r?\n/);
    for (let i = 1; i < rawLines.length; i++) {
      // Extract web_name and code directly from the raw line
      // web_name is the last meaningful field; code is at known position
      const line = rawLines[i];
      if (!line || line.length < 10) continue;
      // Find code: field 12 (0-indexed), skipping quoted fields
      // Simpler: extract web_name (last non-empty field before end)
      const fields = [];
      let cur = "", inQ = false;
      for (const ch of line) {
        if (ch === '"') { inQ = !inQ; continue; }
        if (ch === ',' && !inQ) { fields.push(cur); cur = ""; continue; }
        cur += ch;
      }
      fields.push(cur);
      if (fields.length < 105) continue;
      const webName = (fields[103] || "").replace(/^"|"$/g, "").trim();
      const firstName = (fields[38] || "").replace(/^"|"$/g, "").trim();
      const secondName = (fields[80] || "").replace(/^"|"$/g, "").trim();
      const fullName = `${firstName} ${secondName}`.trim();
      const codeStr = (fields[11] || "").replace(/^"|"$/g, "").trim();
      const code = codeStr ? parseInt(codeStr) : null;
      if (code && code > 0) {
        if (webName) {
          const nw = normalizeName(webName);
          fallbackIndex[nw] = code;
          // Also index by last name alone (from web_name)
          const webTokens = webName.toLowerCase().split(/\s+/);
          if (webTokens.length >= 2) {
            fallbackIndex[normalizeName(webTokens[webTokens.length - 1])] = code;
          }
        }
        if (fullName) {
          const nf = normalizeName(fullName);
          fallbackIndex[nf] = code;
          // Index by first initial + last name
          const tokens = fullName.toLowerCase().split(/\s+/).filter(t => t.length > 1);
          if (tokens.length >= 2) {
            fallbackIndex[normalizeName(tokens[0][0] + tokens[tokens.length - 1])] = code;
            fallbackIndex[normalizeName(tokens[tokens.length - 1])] = code;
          }
        }
      }
    }
  }
  log(`  Fallback index: ${Object.keys(fallbackIndex).length} entries`);

  // Predict all
  log("\nPredicting 26/27 prices...");
  const results = [];
  let matchedCount = 0;

  for (const player of roster) {
    const pred = predictPrice(player, tables, rawByYear, priceByCodeYear,
                              fullIndex, webIndex, lastIndex, fallbackIndex);
    const dcPoints = predictDC(player, pred.code, rawByYear);
    const dcAdj = player.position === "GK" ? 0 : dcPoints * 0.0040;
    let finalPrice = pred.price + dcAdj;
    const [lo, hi] = PRICE_BOUNDS[player.position] || [4.0, 15.0];
    finalPrice = Math.max(lo, Math.min(hi, finalPrice));
    finalPrice = Math.round(finalPrice * 100) / 100;

    if (pred.code) matchedCount++;

    // Find last_price/last_points - try multiple match strategies
    const key1 = `${player.team}|||${player.player}`;
    let lp = lastPriceMap[key1], lpts = lastPointsMap[key1];

    // Try matching via normalize + raw data
    if (lp === undefined && r25) {
      const normName = normalizeName(player.player);
      // Try direct name match in raw data
      for (const r of r25) {
        if (r.norm_name === normName || r.norm_web_name === normName) {
          const rk = `${r.team_name}|||${r.full_name}`;
          if (lastPriceMap[rk] !== undefined) { lp = lastPriceMap[rk]; lpts = lastPointsMap[rk]; break; }
        }
      }
    }

    results.push({
      team: player.team, player: player.player, position: player.position,
      expected_price1: finalPrice, expected_price2: fplStyle(finalPrice),
      last_price: lp !== undefined ? lp : null,
      last_points: lpts !== undefined ? Math.round(lpts) : null,
      history_status: pred.isNew ? (PROMOTED_2026.has(player.team) ? "new_promoted" : "new_other") :
                     (pred.gap <= 1 ? "active" : "historical_gap"),
      dc_points: Math.round(dcPoints * 10) / 10,
      weighted_points: Math.round(pred.weightedPts),
      seasons_history: pred.seasonsHist,
      team_tier: pred.tier,
      match_method: pred.method || "unmatched",
    });
  }

  log(`  ${matchedCount}/${roster.length} players matched to FPL history`);

  // Sort
  const posOrder = { FWD: 0, MID: 1, DEF: 2, GK: 3 };
  results.sort((a, b) => {
    const pa = posOrder[a.position] ?? 99, pb = posOrder[b.position] ?? 99;
    if (pa !== pb) return pa - pb;
    if (b.expected_price1 !== a.expected_price1) return b.expected_price1 - a.expected_price1;
    return a.team.localeCompare(b.team) || a.player.localeCompare(b.player);
  });

  // Write JSON
  const jsonPath = `${ROOT}/comparison/deepseek_predictions.json`;
  writeFileSync(jsonPath, JSON.stringify(results, null, 2), "utf8");

  // Write CSV
  const csvHdr = "team,player,position,expected_price1,expected_price2,last_price,last_points";
  const csvLines = [csvHdr];
  for (const r of results) {
    csvLines.push([
      r.team, r.player, r.position,
      r.expected_price1.toFixed(2), r.expected_price2.toFixed(1),
      r.last_price != null ? r.last_price : "",
      r.last_points != null ? r.last_points : "",
    ].join(","));
  }
  writeFileSync(`${ROOT}/comparison/deepseek.csv`, "﻿" + csvLines.join("\n"), "utf8");

  // Preview
  log("\n" + "=".repeat(60));
  log("Top 30 Predictions:");
  log("=".repeat(60));
  for (const r of results.slice(0, 30)) {
    const lp = r.last_price != null ? `£${r.last_price}m` : "NEW";
    const pts = r.last_points != null ? `${r.last_points}pts` : "N/A";
    process.stdout.write(
      `  ${r.team.padEnd(22)} ${r.player.padEnd(22)} ${r.position}  ` +
      `£${r.expected_price1.toFixed(2)}m → ${r.expected_price2.toFixed(1)}m  ` +
      `(was ${lp}, ${pts}) [wp=${r.weighted_points}, ${r.match_method}]\n`
    );
  }

  log("\nPrice Distribution:");
  for (const pos of ["FWD", "MID", "DEF", "GK"]) {
    const sub = results.filter(r => r.position === pos);
    const pr = sub.map(r => r.expected_price1);
    log(`  ${pos}: ${sub.length} players, £${Math.min(...pr).toFixed(1)}m–£${Math.max(...pr).toFixed(1)}m, mean £${mean(pr).toFixed(2)}m`);
  }

  log("\nMatch quality:");
  const methods = {};
  for (const r of results) methods[r.match_method] = (methods[r.match_method] || 0) + 1;
  for (const [m, c] of Object.entries(methods).sort((a, b) => b[1] - a[1]))
    log(`  ${m}: ${c} players`);

  log("\nDone! Ready for Excel conversion.");
}

main();
