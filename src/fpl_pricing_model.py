#!/usr/bin/env python3
"""Reproducible 2026/27 FPL initial-price forecasting pipeline.

The script intentionally depends only on numpy/pandas/openpyxl from the bundled
workspace runtime.  It downloads public source data, builds rolling historical
features, runs time-ordered validation, fits a recency-weighted ensemble of a
weighted ridge model and a from-scratch extremely-randomised tree regressor,
forecasts defensive-contribution (DC) points, and writes audit-ready outputs.
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import math
import os
import re
import shutil
import unicodedata
import urllib.request
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from difflib import SequenceMatcher
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np
import pandas as pd


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "outputs" / "2026_27_fpl_pricing"
DATA_DIR = ROOT / "data"
CACHE_DIR = DATA_DIR / "cache"

PRICE_FILE = ROOT / "FPL_initial_player_prices_2016-17_to_2025-26.csv"
ROSTER_XLSX = ROOT / "26-27player_converted.xlsx"
ROSTER_CSV = DATA_DIR / "2026-27_roster.csv"
MV_OVERRIDES_FILE = DATA_DIR / "market_value_overrides_2026.csv"
POSITION_OVERRIDES_FILE = DATA_DIR / "roster_position_overrides_2026.csv"

VAASTAV_RAW = (
    "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
    "master/data/{season}/{file}"
)
TM_BASE = "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/data/{file}.csv.gz"

SEASONS = [f"{y}-{str(y + 1)[-2:]}" for y in range(2016, 2026)]
POSITION_MAP = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD", "1": "GK", "2": "DEF", "3": "MID", "4": "FWD"}
BIG6 = {"Arsenal", "Chelsea", "Liverpool", "Manchester City", "Manchester United", "Tottenham Hotspur"}
PROMOTED_2026 = {"Coventry City", "Ipswich Town", "Hull City"}

# Transfermarkt club IDs.  These cover every PL club in the modelling window.
CLUB_IDS = {
    "AFC Bournemouth": 989, "Bournemouth": 989, "Arsenal": 11,
    "Aston Villa": 405, "Brentford": 1148, "Brighton": 1237,
    "Brighton & Hove Albion": 1237, "Burnley": 1132, "Cardiff": 603,
    "Cardiff City": 603, "Chelsea": 631, "Coventry City": 990,
    "Crystal Palace": 873, "Everton": 29, "Fulham": 931,
    "Huddersfield": 1110, "Huddersfield Town": 1110, "Hull City": 3008,
    "Ipswich": 677, "Ipswich Town": 677, "Leeds": 399,
    "Leeds United": 399, "Leicester": 1003, "Leicester City": 1003,
    "Liverpool": 31, "Luton": 1031, "Luton Town": 1031,
    "Man City": 281, "Manchester City": 281, "Man Utd": 985,
    "Manchester United": 985, "Newcastle": 762, "Newcastle United": 762,
    "Norwich": 1123, "Norwich City": 1123, "Nott'm Forest": 703,
    "Nottingham Forest": 703, "Sheffield Utd": 350,
    "Sheffield United": 350, "Southampton": 180, "Stoke": 512,
    "Stoke City": 512, "Sunderland": 289, "Swansea": 2288,
    "Swansea City": 2288, "Spurs": 148, "Tottenham": 148,
    "Tottenham Hotspur": 148, "Watford": 1010, "West Brom": 984,
    "West Bromwich Albion": 984, "West Ham": 379, "West Ham United": 379,
    "Wolves": 543, "Wolverhampton Wanderers": 543,
}

PRICE_BOUNDS = {"GK": (4.0, 6.5), "DEF": (4.0, 8.0), "MID": (4.5, 15.0), "FWD": (4.5, 15.0)}

STAT_COLS = [
    "total_points", "minutes", "goals_scored", "assists", "clean_sheets",
    "goals_conceded", "bonus", "bps", "creativity", "influence", "threat",
    "ict_index", "expected_goals", "expected_assists", "expected_goals_conceded",
    "starts", "saves", "yellow_cards", "red_cards",
]

NUMERIC_FEATURES = [
    "lag_initial_price", "lag_end_price", "hist_total_points", "hist_minutes",
    "hist_goals_scored", "hist_assists", "hist_clean_sheets", "hist_bonus",
    "hist_bps", "hist_creativity", "hist_influence", "hist_threat", "hist_ict_index",
    "hist_expected_goals", "hist_expected_assists", "hist_expected_goals_conceded",
    "hist_starts", "hist_saves", "hist_yellow_cards", "hist_red_cards",
    "last_total_points", "last_minutes", "last_goals_scored", "last_assists",
    "last_clean_sheets", "last_bonus", "last_bps", "last_creativity",
    "last_influence", "last_threat", "last_ict_index", "points_per_90",
    "attacking_returns_per_90", "seasons_history", "gap_years", "recency_decay",
    "transfer_flag", "age", "age_sq", "market_value_log", "market_value_pos_percentile",
    "market_value_team_percentile", "expected_minutes_proxy",
]

CATEGORICAL_FEATURES = [
    "position", "team_tier", "previous_team_tier", "role_group", "history_status"
]


def log(message: str) -> None:
    print(message, flush=True)


def normalize_name(value: object) -> str:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return ""
    text = unicodedata.normalize("NFKD", str(value))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.lower().replace("ø", "o").replace("đ", "d").replace("ł", "l")
    return re.sub(r"[^a-z0-9]+", "", text)


def season_start(season: str) -> int:
    return int(str(season)[:4])


def season_label(year: int) -> str:
    return f"{year}-{str(year + 1)[-2:]}"


def download(url: str, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.stat().st_size > 20:
        return path
    log(f"Downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 FPL-price-research/1.0"})
    with urllib.request.urlopen(req, timeout=120) as response, open(path.with_suffix(path.suffix + ".part"), "wb") as out:
        shutil.copyfileobj(response, out)
    path.with_suffix(path.suffix + ".part").replace(path)
    return path


def prepare_roster() -> pd.DataFrame:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if ROSTER_CSV.exists():
        roster = pd.read_csv(ROSTER_CSV)
    elif ROSTER_XLSX.exists():
        roster = pd.read_excel(ROSTER_XLSX, sheet_name=0)
        roster = roster[["team", "player", "position"]].copy()
        roster.to_csv(ROSTER_CSV, index=False, encoding="utf-8-sig")
    else:
        raise FileNotFoundError(
            "Roster CSV/XLSX not found. Convert 26-27player.xls to 26-27player_converted.xlsx first."
        )
    roster.columns = [str(c).strip().lower() for c in roster.columns]
    roster = roster.rename(columns={"name": "player"})
    roster = roster[["team", "player", "position"]].dropna().copy()
    roster["team"] = roster["team"].astype(str).str.strip()
    roster["player"] = roster["player"].astype(str).str.strip()
    roster["position"] = roster["position"].astype(str).str.upper().str.strip()
    roster["position_source"] = "user_roster"
    roster["position_override_reason"] = ""
    if POSITION_OVERRIDES_FILE.exists():
        overrides = pd.read_csv(POSITION_OVERRIDES_FILE)
        for _, override in overrides.iterrows():
            mask = roster["team"].eq(override["team"]) & roster["player"].eq(override["player"])
            roster.loc[mask, "position"] = str(override["position"]).upper()
            roster.loc[mask, "position_source"] = override["source_url"]
            roster.loc[mask, "position_override_reason"] = override["reason"]
    roster["roster_id"] = np.arange(1, len(roster) + 1)
    return roster


def load_sources() -> Tuple[Dict[int, pd.DataFrame], pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    raw_by_year: Dict[int, pd.DataFrame] = {}
    prices_seed = pd.read_csv(PRICE_FILE)
    for season in SEASONS:
        year = season_start(season)
        raw_path = download(VAASTAV_RAW.format(season=season, file="players_raw.csv"), CACHE_DIR / f"vaastav_{season}_players_raw.csv")
        raw = pd.read_csv(raw_path, low_memory=False)
        season_prices = prices_seed[prices_seed["season_start_year"].eq(year)]
        team_map = dict(zip(pd.to_numeric(season_prices["team_id"], errors="coerce"), season_prices["team"].astype(str)))
        raw["team_name"] = pd.to_numeric(raw["team"], errors="coerce").map(team_map)
        raw["season"] = season
        raw["season_start_year"] = year
        raw["full_name"] = (raw["first_name"].fillna("").astype(str).str.strip() + " " + raw["second_name"].fillna("").astype(str).str.strip()).str.strip()
        raw["norm_full_name"] = raw["full_name"].map(normalize_name)
        raw["norm_web_name"] = raw.get("web_name", pd.Series("", index=raw.index)).map(normalize_name)
        raw["position"] = raw["element_type"].map(POSITION_MAP)
        for col in STAT_COLS + ["now_cost", "id", "code"]:
            if col not in raw.columns:
                raw[col] = np.nan if col in {"expected_goals", "expected_assists", "expected_goals_conceded"} else 0
            raw[col] = pd.to_numeric(raw[col], errors="coerce")
        raw["dc_points"] = 0.0
        raw_by_year[year] = raw

    # Reconstruct 2025/26 DC points from the official per-match thresholds.
    gw_path = download(VAASTAV_RAW.format(season="2025-26", file="gws/merged_gw.csv"), CACHE_DIR / "vaastav_2025-26_merged_gw.csv")
    gw = pd.read_csv(gw_path, low_memory=False)
    # The upstream merged file can contain repeated late-GW rows after refreshes.
    # Element + fixture is the stable match key; deduplication reconciles Elliot
    # Anderson to the official 52 DC points rather than an inflated 58.
    gw = gw.drop_duplicates(subset=["element", "fixture"], keep="first")
    gw["defensive_contribution"] = pd.to_numeric(gw.get("defensive_contribution", 0), errors="coerce").fillna(0)
    threshold = np.where(gw["position"].eq("DEF"), 10, 12)
    gw["dc_points_game"] = np.where(gw["position"].eq("GK"), 0, np.where(gw["defensive_contribution"] >= threshold, 2, 0))
    dc = gw.groupby("element", as_index=False)["dc_points_game"].sum().rename(columns={"element": "id", "dc_points_game": "dc_points"})
    r25 = raw_by_year[2025].drop(columns=["dc_points"]).merge(dc, on="id", how="left")
    r25["dc_points"] = r25["dc_points"].fillna(0.0)
    raw_by_year[2025] = r25

    prices = prices_seed.copy()
    prices["season_start_year"] = pd.to_numeric(prices["season_start_year"], errors="coerce").astype(int)
    prices["player_id"] = pd.to_numeric(prices["player_id"], errors="coerce")
    prices["norm_full_name"] = prices["full_name"].map(normalize_name)

    tm_players_path = download(TM_BASE.format(file="players"), CACHE_DIR / "tm_players.csv.gz")
    tm_vals_path = download(TM_BASE.format(file="player_valuations"), CACHE_DIR / "tm_player_valuations.csv.gz")
    tm_clubs_path = download(TM_BASE.format(file="clubs"), CACHE_DIR / "tm_clubs.csv.gz")
    tm_players = pd.read_csv(tm_players_path, compression="gzip", low_memory=False)
    tm_vals = pd.read_csv(tm_vals_path, compression="gzip", low_memory=False)
    tm_clubs = pd.read_csv(tm_clubs_path, compression="gzip", low_memory=False)
    return raw_by_year, prices, tm_players, tm_vals, tm_clubs


class TransfermarktMatcher:
    def __init__(self, players: pd.DataFrame, valuations: pd.DataFrame):
        self.players = players.copy()
        self.players["player_id"] = pd.to_numeric(self.players["player_id"], errors="coerce").astype("Int64")
        self.players["norm_name"] = self.players["name"].map(normalize_name)
        self.players["norm_first_last"] = (
            self.players["first_name"].fillna("").astype(str) + " " + self.players["last_name"].fillna("").astype(str)
        ).map(normalize_name)
        self.players["date_of_birth"] = pd.to_datetime(self.players["date_of_birth"], errors="coerce")
        self.players["current_club_id"] = pd.to_numeric(self.players["current_club_id"], errors="coerce").astype("Int64")
        self.players["market_value_in_eur"] = pd.to_numeric(self.players["market_value_in_eur"], errors="coerce")
        self.by_exact: Dict[str, List[int]] = defaultdict(list)
        self.by_last: Dict[str, List[int]] = defaultdict(list)
        for idx, row in self.players.iterrows():
            for key in {row["norm_name"], row["norm_first_last"]}:
                if key:
                    self.by_exact[key].append(idx)
            tokens = re.findall(r"[a-z0-9]+", unicodedata.normalize("NFKD", str(row["name"])).encode("ascii", "ignore").decode().lower())
            if tokens:
                self.by_last[normalize_name(tokens[-1])].append(idx)

        vals = valuations.copy()
        vals["player_id"] = pd.to_numeric(vals["player_id"], errors="coerce").astype("Int64")
        vals["current_club_id"] = pd.to_numeric(vals["current_club_id"], errors="coerce").astype("Int64")
        vals["market_value_in_eur"] = pd.to_numeric(vals["market_value_in_eur"], errors="coerce")
        vals["date"] = pd.to_datetime(vals["date"], errors="coerce")
        vals = vals.dropna(subset=["player_id", "date"]).sort_values(["player_id", "date"])
        self.val_by_pid = {int(pid): g.reset_index(drop=True) for pid, g in vals.groupby("player_id")}

    def valuation_at(self, pid: int, target_date: pd.Timestamp, club_id: Optional[int]) -> Tuple[float, Optional[pd.Timestamp], str]:
        group = self.val_by_pid.get(int(pid))
        if group is None or group.empty:
            row = self.players[self.players["player_id"].eq(pid)]
            value = float(row["market_value_in_eur"].iloc[0]) if len(row) and pd.notna(row["market_value_in_eur"].iloc[0]) else np.nan
            return value, None, "profile_current"
        eligible = group[group["date"] <= target_date + pd.Timedelta(days=75)].copy()
        if eligible.empty:
            eligible = group.copy()
        eligible["days"] = (eligible["date"] - target_date).abs().dt.days
        if club_id is not None:
            eligible["club_penalty"] = np.where(eligible["current_club_id"].eq(club_id), 0, 150)
        else:
            eligible["club_penalty"] = 0
        eligible["score"] = eligible["days"] + eligible["club_penalty"]
        best = eligible.sort_values(["score", "date"], ascending=[True, False]).iloc[0]
        if best["days"] > 550:
            # For the live 2026/27 forecast, the profile table is the current
            # weekly snapshot and is preferable to a stale historical point.
            # Do not use it for old training seasons, where that would leak.
            if target_date.year >= 2026:
                row = self.players[self.players["player_id"].eq(pid)]
                current_value = float(row["market_value_in_eur"].iloc[0]) if len(row) and pd.notna(row["market_value_in_eur"].iloc[0]) else np.nan
                return current_value, None, "profile_current_after_stale_history"
            return np.nan, best["date"], "valuation_too_distant"
        return float(best["market_value_in_eur"]), best["date"], "dated_valuation"

    def match(self, name: str, team: str, target_date: pd.Timestamp, birth_date: object = None) -> Dict[str, object]:
        key = normalize_name(name)
        club_id = CLUB_IDS.get(team)
        candidates = list(dict.fromkeys(self.by_exact.get(key, [])))
        method = "exact"
        if not candidates:
            # Current-club filtering makes fuzzy matching both faster and safer.
            if club_id is not None:
                club_candidates = self.players.index[self.players["current_club_id"].eq(club_id)].tolist()
            else:
                club_candidates = []
            last_token = normalize_name(str(name).split()[-1]) if str(name).split() else ""
            candidates = club_candidates or self.by_last.get(last_token, [])
            if len(candidates) > 600:
                candidates = candidates[:600]
            method = "fuzzy"
        if not candidates:
            return {"tm_player_id": np.nan, "tm_match_score": 0.0, "tm_match_method": "unmatched", "market_value_eur": np.nan,
                    "market_value_date": pd.NaT, "sub_position": None, "date_of_birth": pd.NaT, "tm_url": None}

        dob = pd.to_datetime(birth_date, errors="coerce")
        best_idx, best_score = None, -1.0
        for idx in candidates:
            row = self.players.loc[idx]
            score = SequenceMatcher(None, key, row["norm_name"]).ratio()
            score = max(score, SequenceMatcher(None, key, row["norm_first_last"]).ratio())
            if club_id is not None and pd.notna(row["current_club_id"]) and int(row["current_club_id"]) == club_id:
                score += 0.10
            if pd.notna(dob) and pd.notna(row["date_of_birth"]):
                if abs((dob - row["date_of_birth"]).days) <= 2:
                    score += 0.22
                elif abs((dob - row["date_of_birth"]).days) > 365:
                    score -= 0.10
            if score > best_score:
                best_idx, best_score = idx, score
        threshold = 0.78 if method == "exact" else 0.84
        if best_idx is None or best_score < threshold:
            return {"tm_player_id": np.nan, "tm_match_score": round(max(best_score, 0), 3), "tm_match_method": "unmatched", "market_value_eur": np.nan,
                    "market_value_date": pd.NaT, "sub_position": None, "date_of_birth": pd.NaT, "tm_url": None}
        row = self.players.loc[best_idx]
        pid = int(row["player_id"])
        value, value_date, value_method = self.valuation_at(pid, target_date, club_id)
        return {
            "tm_player_id": pid, "tm_match_score": round(min(best_score, 1.0), 3),
            "tm_match_method": f"{method}+{value_method}", "market_value_eur": value,
            "market_value_date": value_date, "sub_position": row.get("sub_position"),
            "date_of_birth": row.get("date_of_birth"), "tm_url": row.get("url"),
        }


def role_group(sub_position: object, position: str) -> str:
    text = str(sub_position or "").lower()
    if position == "GK" or "goalkeeper" in text:
        return "GK"
    if "centre-back" in text or "center-back" in text:
        return "CB"
    if any(x in text for x in ["left-back", "right-back", "wing-back"]):
        return "FB_WB"
    if "defensive midfield" in text:
        return "DM"
    if "central midfield" in text:
        return "CM"
    if "attacking midfield" in text:
        return "AM"
    if "winger" in text or "left midfield" in text or "right midfield" in text:
        return "WINGER"
    if "second striker" in text:
        return "SECOND_STRIKER"
    if "centre-forward" in text or "center-forward" in text:
        return "STRIKER"
    return {"DEF": "DEF_OTHER", "MID": "MID_OTHER", "FWD": "STRIKER"}.get(position, "UNKNOWN")


def tier(team: object, promoted: bool = False) -> str:
    if promoted:
        return "PROMOTED"
    if team in BIG6:
        return "BIG6"
    return "OTHER"


def make_raw_identity_indices(raw_by_year: Dict[int, pd.DataFrame]):
    full_index: Dict[str, List[Tuple[int, int]]] = defaultdict(list)
    alias_index: Dict[str, List[Tuple[int, int]]] = defaultdict(list)
    last_index: Dict[str, List[Tuple[int, int, str]]] = defaultdict(list)
    for year, raw in raw_by_year.items():
        for _, row in raw.iterrows():
            if pd.isna(row["code"]):
                continue
            code = int(row["code"])
            full = row["norm_full_name"]
            if full:
                full_index[full].append((year, code))
            for alias_col in ["norm_web_name"]:
                alias = row.get(alias_col, "")
                if alias:
                    alias_index[alias].append((year, code))
            last = normalize_name(str(row["full_name"]).split()[-1]) if str(row["full_name"]).split() else ""
            if last:
                last_index[last].append((year, code, row["full_name"]))
    return full_index, alias_index, last_index


def match_current_to_fpl(name: str, full_index, alias_index, last_index) -> Tuple[Optional[int], float, str]:
    key = normalize_name(name)
    exact = full_index.get(key, [])
    if exact:
        year, code = sorted(exact, reverse=True)[0]
        return code, 1.0, "exact_full_name"
    exact = alias_index.get(key, [])
    if exact:
        year, code = sorted(exact, reverse=True)[0]
        return code, 0.97, "exact_web_name"
    last = normalize_name(str(name).split()[-1]) if str(name).split() else ""
    best = (None, 0.0, "unmatched")
    for year, code, full_name in last_index.get(last, []):
        score = SequenceMatcher(None, key, normalize_name(full_name)).ratio()
        score += min(max(year - 2020, 0), 5) * 0.004
        if score > best[1]:
            best = (code, score, "fuzzy_full_name")
    return best if best[1] >= 0.89 else (None, best[1], "unmatched")


def attach_price_codes(prices: pd.DataFrame, raw_by_year: Dict[int, pd.DataFrame]) -> pd.DataFrame:
    pieces = []
    for year, grp in prices.groupby("season_start_year"):
        raw = raw_by_year[int(year)][["id", "code", "birth_date"]].copy() if "birth_date" in raw_by_year[int(year)].columns else raw_by_year[int(year)][["id", "code"]].copy()
        if "birth_date" not in raw.columns:
            raw["birth_date"] = pd.NaT
        merged = grp.merge(raw, left_on="player_id", right_on="id", how="left")
        pieces.append(merged)
    return pd.concat(pieces, ignore_index=True)


def history_for_code(code: Optional[int], target_year: int, raw_by_year: Dict[int, pd.DataFrame]) -> List[pd.Series]:
    if code is None or pd.isna(code):
        return []
    found = []
    for year in sorted([y for y in raw_by_year if y < target_year], reverse=True):
        rows = raw_by_year[year][raw_by_year[year]["code"].eq(int(code))]
        if len(rows):
            found.append(rows.iloc[0])
        if len(found) >= 4:
            break
    return found


def history_features(history: List[pd.Series], target_year: int, price_by_code_year: Dict[Tuple[int, int], float]) -> Dict[str, object]:
    if not history:
        result = {f"hist_{c}": 0.0 for c in STAT_COLS}
        result.update({f"last_{c}": 0.0 for c in ["total_points", "minutes", "goals_scored", "assists", "clean_sheets", "bonus", "bps", "creativity", "influence", "threat", "ict_index"]})
        result.update({"lag_initial_price": np.nan, "lag_end_price": np.nan, "points_per_90": 0.0,
                       "attacking_returns_per_90": 0.0, "seasons_history": 0, "gap_years": 10,
                       "recency_decay": 0.0, "last_history_year": np.nan, "previous_team": None,
                       "prior_dc_points": 0.0, "prior_dc_per90": 0.0})
        return result
    last = history[0]
    last_year = int(last["season_start_year"])
    gap = max((target_year - 1) - last_year, 0)
    decay = 0.72 ** gap
    base_weights = np.array([1.0, 0.60, 0.36, 0.22][: len(history)], dtype=float)
    base_weights = base_weights / base_weights.sum()
    result: Dict[str, object] = {}
    for col in STAT_COLS:
        values = np.array([float(pd.to_numeric(h.get(col, 0), errors="coerce") or 0) if pd.notna(pd.to_numeric(h.get(col, 0), errors="coerce")) else 0.0 for h in history])
        # 2025/26 total_points contains DC points.  Remove them here and price DC separately.
        if col == "total_points":
            values = values - np.array([float(h.get("dc_points", 0) or 0) for h in history])
        result[f"hist_{col}"] = float(np.dot(values, base_weights) * decay)
    last_total_base = float(last.get("total_points", 0) or 0) - float(last.get("dc_points", 0) or 0)
    for col in ["total_points", "minutes", "goals_scored", "assists", "clean_sheets", "bonus", "bps", "creativity", "influence", "threat", "ict_index"]:
        val = last_total_base if col == "total_points" else float(pd.to_numeric(last.get(col, 0), errors="coerce") or 0)
        result[f"last_{col}"] = val * decay
    minutes = max(float(last.get("minutes", 0) or 0), 1.0)
    result.update({
        "lag_initial_price": price_by_code_year.get((int(last["code"]), last_year), np.nan),
        "lag_end_price": float(last.get("now_cost", np.nan)) / 10.0 if pd.notna(last.get("now_cost", np.nan)) else np.nan,
        "points_per_90": last_total_base * 90.0 / minutes * decay,
        "attacking_returns_per_90": (float(last.get("goals_scored", 0) or 0) + float(last.get("assists", 0) or 0)) * 90.0 / minutes * decay,
        "seasons_history": len(history), "gap_years": gap, "recency_decay": decay,
        "last_history_year": last_year, "previous_team": last.get("team_name"),
        "prior_dc_points": float(last.get("dc_points", 0) or 0),
        "prior_dc_per90": float(last.get("dc_points", 0) or 0) * 90.0 / minutes,
    })
    return result


def build_feature_rows(
    target_rows: pd.DataFrame, target_year: int, raw_by_year: Dict[int, pd.DataFrame],
    price_by_code_year: Dict[Tuple[int, int], float], matcher: TransfermarktMatcher,
    is_current: bool = False, full_index=None, alias_index=None, last_index=None,
) -> pd.DataFrame:
    prev_teams = set(raw_by_year.get(target_year - 1, pd.DataFrame()).get("team_name", pd.Series(dtype=str)).dropna().astype(str))
    output = []
    for _, row in target_rows.iterrows():
        name = row["player"] if is_current else row["full_name"]
        team = row["team"]
        position = row["position"]
        if is_current:
            code, fpl_score, fpl_method = match_current_to_fpl(name, full_index, alias_index, last_index)
            birth_date = None
        else:
            code = int(row["code"]) if pd.notna(row.get("code")) else None
            fpl_score, fpl_method = (1.0, "seasonal_id") if code is not None else (0.0, "unmatched")
            birth_date = row.get("birth_date")
        history = history_for_code(code, target_year, raw_by_year)
        hf = history_features(history, target_year, price_by_code_year)
        promoted = team in PROMOTED_2026 if is_current else team not in prev_teams
        active_previous = bool(history and int(history[0]["season_start_year"]) == target_year - 1)
        if active_previous:
            status = "active_previous_pl"
        elif history and promoted:
            status = "promoted_returnee"
        elif history:
            status = "historical_gap"
        elif promoted:
            status = "new_promoted"
        else:
            status = "new_other"
        target_date = pd.Timestamp(year=target_year, month=7, day=15)
        tm = matcher.match(name, team, target_date, birth_date=birth_date)
        dob = tm["date_of_birth"] if pd.notna(tm["date_of_birth"]) else pd.to_datetime(birth_date, errors="coerce")
        age = (target_date - dob).days / 365.25 if pd.notna(dob) else np.nan
        prev_team = hf["previous_team"]
        transfer = int(bool(prev_team) and normalize_name(prev_team) != normalize_name(team))
        result = {
            "target_year": target_year, "target_season": season_label(target_year),
            "team": team, "player": name, "position": position, "fpl_code": code,
            "fpl_history_match_score": round(float(fpl_score), 3), "fpl_history_match_method": fpl_method,
            "is_promoted_team": int(promoted), "team_tier": tier(team, promoted),
            "previous_team": prev_team, "previous_team_tier": tier(prev_team, False) if prev_team else "NONE",
            "transfer_flag": transfer, "history_status": status,
            "age": age, "age_sq": age * age if pd.notna(age) else np.nan,
            "market_value_eur": tm["market_value_eur"], "market_value_date": tm["market_value_date"],
            "market_value_source_url": tm["tm_url"], "tm_player_id": tm["tm_player_id"],
            "tm_match_score": tm["tm_match_score"], "tm_match_method": tm["tm_match_method"],
            "detailed_position": tm["sub_position"] if tm["sub_position"] else position,
            "role_group": role_group(tm["sub_position"], position),
        }
        result.update(hf)
        if not is_current:
            result["target_price"] = float(row["initial_price_gbp_m"])
        else:
            result["roster_id"] = int(row["roster_id"])
            result["position_source"] = row.get("position_source", "user_roster")
            result["position_override_reason"] = row.get("position_override_reason", "")
        output.append(result)
    return pd.DataFrame(output)


def finalize_features(frame: pd.DataFrame) -> pd.DataFrame:
    frame = frame.copy()
    frame["market_value_eur"] = pd.to_numeric(frame["market_value_eur"], errors="coerce")
    frame["market_value_log"] = np.log1p(frame["market_value_eur"].clip(lower=0))
    frame["market_value_pos_percentile"] = frame.groupby(["target_year", "position"])["market_value_eur"].rank(pct=True, method="average")
    frame["market_value_team_percentile"] = frame.groupby(["target_year", "team"])["market_value_eur"].rank(pct=True, method="average")
    pos_pct = frame["market_value_pos_percentile"].fillna(0.42)
    team_pct = frame["market_value_team_percentile"].fillna(0.42)
    opportunity = 450 + 2850 * (0.48 * pos_pct + 0.52 * team_pct)
    returning = frame["last_minutes"].fillna(0) > 0
    opportunity = np.where(returning, 0.68 * frame["last_minutes"].fillna(0) + 0.32 * opportunity, opportunity)
    age = frame["age"].fillna(25)
    age_factor = np.where(age < 19, 0.68, np.where(age > 33, 0.82, 1.0))
    opportunity = opportunity * age_factor
    opportunity = np.where((frame["team_tier"] == "BIG6") & (team_pct < 0.55), opportunity * 0.88, opportunity)
    frame["expected_minutes_proxy"] = np.clip(opportunity, 0, 3420)
    return frame


def apply_current_market_overrides(frame: pd.DataFrame) -> pd.DataFrame:
    """Fill current-squad gaps not yet present in the weekly TM dataset dump."""
    if not MV_OVERRIDES_FILE.exists():
        return frame
    result = frame.copy()
    overrides = pd.read_csv(MV_OVERRIDES_FILE)
    target_date = pd.Timestamp(2026, 7, 15)
    for _, override in overrides.iterrows():
        mask = result["team"].eq(override["team"]) & result["player"].eq(override["player"])
        if not mask.any():
            continue
        result.loc[mask, "market_value_eur"] = float(override["market_value_eur"])
        result.loc[mask, "market_value_date"] = pd.Timestamp(override["market_value_date"])
        result.loc[mask, "market_value_source_url"] = override["source_url"]
        result.loc[mask, "detailed_position"] = override["detailed_position"]
        position = result.loc[mask, "position"].iloc[0]
        result.loc[mask, "role_group"] = role_group(override["detailed_position"], position)
        dob = pd.Timestamp(override["date_of_birth"])
        result.loc[mask, "age"] = (target_date - dob).days / 365.25
        result.loc[mask, "age_sq"] = ((target_date - dob).days / 365.25) ** 2
        result.loc[mask, "tm_match_score"] = 1.0
        result.loc[mask, "tm_match_method"] = override["override_method"]
    return result


def impute_remaining_current_market_values(frame: pd.DataFrame) -> pd.DataFrame:
    """Produce explicit, non-null modelling estimates where no value is published."""
    result = frame.copy()
    result["market_value_is_imputed"] = result["tm_match_method"].eq("model_imputed_no_published_transfermarkt_value").astype(int)
    missing_indices = result.index[result["market_value_eur"].isna()].tolist()
    for idx in missing_indices:
        row = result.loc[idx]
        known = result[result["market_value_eur"].notna()]
        peers = known[(known["team"] == row["team"]) & (known["position"] == row["position"])]
        basis = "team_position_median"
        if len(peers) < 2:
            peers = known[known["team"] == row["team"]]
            basis = "team_median"
        if len(peers) < 2:
            peers = known[known["position"] == row["position"]]
            basis = "position_median"
        estimate = float(peers["market_value_eur"].median()) if len(peers) else 2_000_000.0
        age = float(row["age"]) if pd.notna(row["age"]) else 24.0
        if age < 20:
            estimate *= 0.60
        elif age > 32:
            estimate *= 0.72
        if row["history_status"] in {"new_promoted", "new_other"}:
            estimate *= 0.82
        estimate = float(max(round(estimate / 50_000) * 50_000, 100_000))
        result.loc[idx, "market_value_eur"] = estimate
        result.loc[idx, "market_value_date"] = pd.Timestamp(2026, 7, 15)
        result.loc[idx, "market_value_is_imputed"] = 1
        result.loc[idx, "tm_match_method"] = f"model_imputed_{basis}_no_published_value"
        if pd.isna(result.loc[idx, "market_value_source_url"]):
            result.loc[idx, "market_value_source_url"] = "https://github.com/dcaribou/transfermarkt-datasets"
    return result


def matrix_for(train: pd.DataFrame, apply: pd.DataFrame) -> Tuple[np.ndarray, np.ndarray, List[str], np.ndarray, np.ndarray]:
    train_num = train[NUMERIC_FEATURES].apply(pd.to_numeric, errors="coerce")
    apply_num = apply[NUMERIC_FEATURES].apply(pd.to_numeric, errors="coerce")
    med = train_num.median().fillna(0.0)
    train_num = train_num.fillna(med)
    apply_num = apply_num.fillna(med)
    combined_cat = pd.concat([train[CATEGORICAL_FEATURES], apply[CATEGORICAL_FEATURES]], ignore_index=True).fillna("UNKNOWN").astype(str)
    dummies = pd.get_dummies(combined_cat, prefix=CATEGORICAL_FEATURES, dtype=float)
    tr_cat = dummies.iloc[: len(train)].reset_index(drop=True)
    ap_cat = dummies.iloc[len(train):].reset_index(drop=True)
    Xtr_df = pd.concat([train_num.reset_index(drop=True), tr_cat], axis=1)
    Xap_df = pd.concat([apply_num.reset_index(drop=True), ap_cat], axis=1)
    return Xtr_df.to_numpy(float), Xap_df.to_numpy(float), Xtr_df.columns.tolist(), med.to_numpy(float), np.arange(len(NUMERIC_FEATURES))


@dataclass
class WeightedRidge:
    alpha: float = 18.0
    coef_: Optional[np.ndarray] = None
    mean_: Optional[np.ndarray] = None
    scale_: Optional[np.ndarray] = None

    def fit(self, X: np.ndarray, y: np.ndarray, sample_weight: np.ndarray) -> "WeightedRidge":
        w = sample_weight / max(sample_weight.sum(), 1e-12)
        self.mean_ = np.sum(X * w[:, None], axis=0)
        var = np.sum(((X - self.mean_) ** 2) * w[:, None], axis=0)
        self.scale_ = np.sqrt(np.maximum(var, 1e-8))
        Z = (X - self.mean_) / self.scale_
        Z = np.column_stack([np.ones(len(Z)), Z])
        root_w = np.sqrt(sample_weight)[:, None]
        Zw = Z * root_w
        yw = y * root_w[:, 0]
        penalty = np.eye(Z.shape[1]) * self.alpha
        penalty[0, 0] = 0.0
        self.coef_ = np.linalg.solve(Zw.T @ Zw + penalty, Zw.T @ yw)
        return self

    def predict(self, X: np.ndarray) -> np.ndarray:
        Z = (X - self.mean_) / self.scale_
        return np.column_stack([np.ones(len(Z)), Z]) @ self.coef_


class ExtraTreesLite:
    """Small deterministic extremely-randomised regression forest."""

    def __init__(self, n_trees=120, max_depth=7, min_leaf=16, max_features=None, seed=202627):
        self.n_trees = n_trees
        self.max_depth = max_depth
        self.min_leaf = min_leaf
        self.max_features = max_features
        self.seed = seed
        self.trees: List[tuple] = []

    @staticmethod
    def _weighted_sse(y: np.ndarray, w: np.ndarray) -> float:
        sw = w.sum()
        if sw <= 0:
            return 0.0
        mean = np.sum(y * w) / sw
        return float(np.sum(w * (y - mean) ** 2))

    def _build(self, X, y, w, idx, depth, rng):
        local_w = w[idx]
        value = float(np.average(y[idx], weights=local_w)) if local_w.sum() > 0 else float(np.mean(y[idx]))
        if depth >= self.max_depth or len(idx) < self.min_leaf * 2 or np.var(y[idx]) < 1e-5:
            return (value,)
        d = X.shape[1]
        mtry = self.max_features or max(5, int(math.sqrt(d) * 1.5))
        features = rng.choice(d, size=min(mtry, d), replace=False)
        best = None
        best_loss = float("inf")
        for feature in features:
            vals = X[idx, feature]
            lo, hi = np.nanpercentile(vals, [8, 92])
            if not np.isfinite(lo) or not np.isfinite(hi) or hi - lo < 1e-10:
                continue
            for threshold in rng.uniform(lo, hi, size=4):
                mask = vals <= threshold
                nl, nr = int(mask.sum()), int((~mask).sum())
                if nl < self.min_leaf or nr < self.min_leaf:
                    continue
                li, ri = idx[mask], idx[~mask]
                loss = self._weighted_sse(y[li], w[li]) + self._weighted_sse(y[ri], w[ri])
                if loss < best_loss:
                    best_loss = loss
                    best = (feature, float(threshold), li, ri)
        if best is None:
            return (value,)
        feature, threshold, li, ri = best
        return (value, feature, threshold, self._build(X, y, w, li, depth + 1, rng), self._build(X, y, w, ri, depth + 1, rng))

    def fit(self, X: np.ndarray, y: np.ndarray, sample_weight: np.ndarray) -> "ExtraTreesLite":
        self.trees = []
        rng = np.random.default_rng(self.seed)
        probabilities = sample_weight / sample_weight.sum()
        n_sample = max(int(len(y) * 0.82), self.min_leaf * 4)
        for _ in range(self.n_trees):
            idx = rng.choice(len(y), size=n_sample, replace=True, p=probabilities)
            self.trees.append(self._build(X, y, np.ones(len(y)), idx, 0, rng))
        return self

    @staticmethod
    def _predict_tree(tree: tuple, row: np.ndarray) -> float:
        node = tree
        while len(node) > 1:
            _, feature, threshold, left, right = node
            node = left if row[feature] <= threshold else right
        return node[0]

    def predict(self, X: np.ndarray) -> np.ndarray:
        out = np.zeros(len(X), dtype=float)
        for tree in self.trees:
            out += np.fromiter((self._predict_tree(tree, row) for row in X), dtype=float, count=len(X))
        return out / max(len(self.trees), 1)


def recency_weights(frame: pd.DataFrame, max_year: int) -> np.ndarray:
    return np.power(0.86, max_year - frame["target_year"].to_numpy(float))


def fit_pair(train: pd.DataFrame, apply: pd.DataFrame, n_trees: int, seed: int):
    Xtr, Xap, feature_names, _, _ = matrix_for(train, apply)
    y = train["target_price"].to_numpy(float)
    weights = recency_weights(train, int(train["target_year"].max()))
    ridge = WeightedRidge(alpha=18.0).fit(Xtr, y, weights)
    trees = ExtraTreesLite(n_trees=n_trees, max_depth=7, min_leaf=15, seed=seed).fit(Xtr, y, weights)
    return ridge.predict(Xap), trees.predict(Xap), (ridge, trees, feature_names, Xtr, Xap)


def run_backtest(train: pd.DataFrame, output_dir: Path) -> Tuple[pd.DataFrame, pd.DataFrame, Dict[str, float]]:
    fold_rows, oof_rows = [], []
    for year in range(2021, 2026):
        tr = train[train["target_year"] < year].copy()
        te = train[train["target_year"] == year].copy()
        if tr.empty or te.empty:
            continue
        log(f"Backtest {season_label(year)}: train={len(tr)} test={len(te)}")
        pred_r, pred_t, _ = fit_pair(tr, te, n_trees=55, seed=year)
        actual = te["target_price"].to_numpy(float)
        for i, (_, row) in enumerate(te.iterrows()):
            oof_rows.append({"target_season": row["target_season"], "player": row["player"], "team": row["team"],
                             "position": row["position"], "history_status": row["history_status"], "actual_price": actual[i],
                             "ridge_prediction": pred_r[i], "trees_prediction": pred_t[i]})
        fold_rows.append({
            "target_season": season_label(year), "n": len(te),
            "ridge_mae": float(np.mean(np.abs(actual - pred_r))),
            "ridge_rmse": float(np.sqrt(np.mean((actual - pred_r) ** 2))),
            "trees_mae": float(np.mean(np.abs(actual - pred_t))),
            "trees_rmse": float(np.sqrt(np.mean((actual - pred_t) ** 2))),
        })
    oof = pd.DataFrame(oof_rows)
    rmse_r = float(np.sqrt(np.mean((oof["actual_price"] - oof["ridge_prediction"]) ** 2)))
    rmse_t = float(np.sqrt(np.mean((oof["actual_price"] - oof["trees_prediction"]) ** 2)))
    inv = np.array([1 / max(rmse_r, 1e-6) ** 2, 1 / max(rmse_t, 1e-6) ** 2])
    blend = inv / inv.sum()
    oof["ensemble_prediction"] = blend[0] * oof["ridge_prediction"] + blend[1] * oof["trees_prediction"]
    oof["abs_error"] = (oof["actual_price"] - oof["ensemble_prediction"]).abs()
    oof["predicted_fpl_style"] = oof["ensemble_prediction"].map(fpl_style_price)
    oof["exact_tier"] = (oof["predicted_fpl_style"] == oof["actual_price"]).astype(int)
    folds = pd.DataFrame(fold_rows)
    for idx, row in folds.iterrows():
        sub = oof[oof["target_season"] == row["target_season"]]
        folds.loc[idx, "ensemble_mae"] = sub["abs_error"].mean()
        folds.loc[idx, "ensemble_rmse"] = np.sqrt(np.mean((sub["actual_price"] - sub["ensemble_prediction"]) ** 2))
        folds.loc[idx, "exact_tier_accuracy"] = sub["exact_tier"].mean()
    summary = {
        "ridge_weight": float(blend[0]), "trees_weight": float(blend[1]),
        "oof_n": int(len(oof)), "oof_mae": float(oof["abs_error"].mean()),
        "oof_rmse": float(np.sqrt(np.mean((oof["actual_price"] - oof["ensemble_prediction"]) ** 2))),
        "oof_exact_tier_accuracy": float(oof["exact_tier"].mean()),
        "oof_new_player_mae": float(oof[oof["history_status"].isin(["new_promoted", "new_other"])]["abs_error"].mean()),
        "oof_promoted_mae": float(oof[oof["history_status"].isin(["new_promoted", "promoted_returnee"])]["abs_error"].mean()),
    }
    folds.to_csv(output_dir / "backtest_by_season.csv", index=False, encoding="utf-8-sig")
    oof.to_csv(output_dir / "backtest_oof_predictions.csv", index=False, encoding="utf-8-sig")
    return folds, oof, summary


def predict_with_models(train: pd.DataFrame, apply: pd.DataFrame, blend: Dict[str, float], n_trees=150):
    pred_r, pred_t, fitted = fit_pair(train, apply, n_trees=n_trees, seed=202627)
    pred = blend["ridge_weight"] * pred_r + blend["trees_weight"] * pred_t
    return pred, pred_r, pred_t, fitted


def dc_forecast(current: pd.DataFrame) -> pd.DataFrame:
    current = current.copy()
    default_rates = {
        "CB": 0.98, "FB_WB": 0.42, "DEF_OTHER": 0.62, "DM": 1.10,
        "CM": 0.78, "AM": 0.30, "WINGER": 0.20, "MID_OTHER": 0.48,
        "SECOND_STRIKER": 0.18, "STRIKER": 0.12, "UNKNOWN": 0.35,
    }
    observed = current[(current["prior_dc_points"] > 0) & (current["last_minutes"] >= 900) & (current["position"] != "GK")].copy()
    observed["observed_rate"] = observed["prior_dc_points"] * 90 / observed["last_minutes"].clip(lower=1)
    role_medians = observed.groupby("role_group")["observed_rate"].agg(["median", "count"])
    expected, methods, rates = [], [], []
    for _, row in current.iterrows():
        if row["position"] == "GK":
            expected.append(0.0); methods.append("GK forced to zero"); rates.append(0.0); continue
        role = row["role_group"]
        prior = default_rates.get(role, default_rates["UNKNOWN"])
        if role in role_medians.index and role_medians.loc[role, "count"] >= 4:
            prior = 0.55 * prior + 0.45 * float(role_medians.loc[role, "median"])
        if row["prior_dc_points"] > 0 and row["last_minutes"] >= 450:
            rate = 0.72 * float(row["prior_dc_per90"]) + 0.28 * prior
            method = "2025/26 actual DC rate blended with role prior"
        else:
            rate = prior
            method = "role/position prior"
        factor = 1.0
        if row["team_tier"] == "PROMOTED" and role in {"CB", "DM", "CM", "DEF_OTHER"}:
            factor *= 1.10
        if row["team_tier"] == "BIG6" and role in {"CB", "DM", "CM", "DEF_OTHER"}:
            factor *= 0.88
        if row["transfer_flag"] and row["team_tier"] == "BIG6" and row["previous_team_tier"] != "BIG6" and role in {"CB", "DM", "CM"}:
            factor *= 0.84
            method += "; Big 6 possession-volume adjustment"
        rate = float(np.clip(rate * factor, 0.05, 1.75))
        points = rate * float(row["expected_minutes_proxy"]) / 90.0
        expected.append(round(float(np.clip(points, 0, 70)), 2))
        methods.append(method)
        rates.append(round(rate, 4))
    current["expected_dc_points"] = expected
    current["dc_method"] = methods
    current["dc_points_per90_assumption"] = rates
    return current


def fpl_style_price(value: float) -> float:
    value = round(float(value) + 1e-10, 2)
    floor = math.floor(value)
    frac = round(value - floor, 2)
    if frac <= 0.29:
        return float(floor)
    if frac <= 0.75:
        return float(floor + 0.5)
    return float(floor + 1.0)


def model_readme(summary: Dict[str, float], predictions: pd.DataFrame, sources: pd.DataFrame, output_dir: Path) -> None:
    status_counts = predictions["history_status"].value_counts().to_dict()
    text = f"""# 2026/27 FPL 初始价格预测模型说明

生成日期：{date.today().isoformat()}。本结果是 FPL 官方价格发布前预测，不是官方价格。

## 方法

- 训练标签：2017/18–2025/26 各赛季官方 GW1 初始价格；特征只使用目标赛季之前可观察的信息。
- 历史表现：最多回看四个 FPL 赛季，权重为 1.00、0.60、0.36、0.22；若最近英超记录存在空档，再乘 `0.72^空档年数`。
- 价格模型：加权岭回归与极端随机树回归的集成。训练样本按每早一年乘 0.86 衰减；集成权重由滚动时间回测 RMSE 的倒数平方确定。
- 集成权重：岭回归 {summary['ridge_weight']:.3f}，随机树 {summary['trees_weight']:.3f}。
- 特征：历史总分（扣除 2025/26 DC 分）、分钟、进球、助攻、零封、bonus/BPS、ICT/xG/xA、上一季初价与季末价、年龄、细分场上角色、转会、目标球队层级、市场价值及同位置/同队分位、预计出场分钟。
- 新球员：历史训练集中“无上一季 FPL 记录”的球员会保留在样本中；位置、升级队/Big 6/其他球队、年龄、细分角色、市场价值分位和预计机会共同决定价格，不采用统一默认价。
- 市场价值缺口：{int(predictions['market_value_is_imputed'].sum())} 人没有可用的同期公开估值，使用同队同位置（不足时同队/同位置）中位数并按年龄及新球员状态调整；CSV 中 `market_value_is_imputed=1` 可逐行识别。
- 名单位置审计：{int(predictions['position_override_reason'].fillna('').ne('').sum())} 个明显位置错误按来源页更正，并在 `position_source` / `position_override_reason` 留痕。
- 分类数量：{json.dumps(status_counts, ensure_ascii=False)}。

## 验证

- 滚动时间外样本：2021/22–2025/26，共 {summary['oof_n']} 名球员。
- 集成 MAE：£{summary['oof_mae']:.3f}m；RMSE：£{summary['oof_rmse']:.3f}m；准确落在官方 0.5 档位的比例：{summary['oof_exact_tier_accuracy']:.1%}。
- 历史新球员 MAE：£{summary['oof_new_player_mae']:.3f}m；升级环境样本 MAE：£{summary['oof_promoted_mae']:.3f}m。

## DC 计算

- 2025/26 逐场 `defensive_contribution` 按官方规则还原：后卫单场达到 10 次 CBIT 得 2 分；中场/前锋达到 12 次 CBIRT 得 2 分；单场最多 2 分。
- 2026/27 DC 数学期望 = 角色 DC/90 × 预计分钟 ÷ 90。已有 2025/26 数据者用 72% 实际率 + 28% 角色先验；其余使用角色先验。
- 升级队的中卫/后腰提高防守事件量假设；Big 6 控球环境及从非 Big 6 转入 Big 6 的防守型角色降低事件量假设。门将 DC 强制为 0。
- 历史价格模型使用“剔除 DC 后的分数”，再按模型估计的每点价格敏感度将预计 DC 计回，避免把 Elliot Anderson 一类后腰的 DC 分误当成进攻产量。

## 价格档位规则

先将数学期望保留两位小数，再映射：小数部分 0.00–0.29 → 整数；0.30–0.75 → `.5`；0.76–0.99 → 下一整数。按位置限制在 GK £4.0–6.5m、DEF £4.0–8.0m、MID/FWD £4.5–15.0m。

## 重要限制

- 名单以用户提供的 2026/27 文件为准；转会窗尚未关闭，后续离队、租借、位置重分类和伤病会改变结果。
- 市场价值是外部估值，不等于转会费；无公开值时的模型插补亦不是“当前市场价值”。历史姓名匹配、角色标签、估值日期和插补标记均在审计字段中保留。
- 新援和升级队球员缺少同口径英超事件数据时，DC 与出场时间更多依赖角色/市场价值先验，置信度较低。
- 模型预测的是条件均值，FPL 官方可能为游戏平衡、阵容结构或营销目的作离散调整。

## 数据来源

"""
    for _, row in sources.iterrows():
        text += f"- {row['source_name']}: {row['source_url']}\n"
    (output_dir / "MODEL_README_zh.md").write_text(text, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    output_dir = args.output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    roster = prepare_roster()
    raw_by_year, prices, tm_players, tm_vals, _ = load_sources()
    matcher = TransfermarktMatcher(tm_players, tm_vals)
    prices = attach_price_codes(prices, raw_by_year)
    price_by_code_year = {
        (int(r.code), int(r.season_start_year)): float(r.initial_price_gbp_m)
        for r in prices.itertuples() if pd.notna(r.code)
    }
    full_index, alias_index, last_index = make_raw_identity_indices(raw_by_year)

    training_pieces = []
    for year in range(2017, 2026):
        target = prices[prices["season_start_year"] == year].copy()
        log(f"Feature build {season_label(year)}: {len(target)} prices")
        training_pieces.append(build_feature_rows(target, year, raw_by_year, price_by_code_year, matcher))
    train = finalize_features(pd.concat(training_pieces, ignore_index=True))

    log(f"Feature build 2026-27 roster: {len(roster)} players")
    current = build_feature_rows(roster, 2026, raw_by_year, price_by_code_year, matcher, is_current=True,
                                 full_index=full_index, alias_index=alias_index, last_index=last_index)
    current = apply_current_market_overrides(current)
    current = impute_remaining_current_market_values(current)
    current = finalize_features(current)
    current = dc_forecast(current)

    folds, oof, summary = run_backtest(train, output_dir)
    base, pred_r, pred_t, fitted = predict_with_models(train, current, summary, n_trees=150)
    current["ridge_base_price"] = pred_r
    current["trees_base_price"] = pred_t
    current["model_base_price"] = base

    # Counterfactual per-point sensitivity converts expected DC points into price.
    perturbed = current.copy()
    perturbed["hist_total_points"] = perturbed["hist_total_points"] + 10
    perturbed["last_total_points"] = perturbed["last_total_points"] + 10
    up, _, _, _ = predict_with_models(train, perturbed, summary, n_trees=150)
    sensitivity = np.clip((up - base) / 10.0, 0.006, 0.018)
    current["model_price_per_point_sensitivity"] = sensitivity
    current["dc_price_adjustment_gbp_m"] = np.where(
        current["position"].eq("GK"), 0.0,
        np.minimum(current["expected_dc_points"] * sensitivity * 0.70, 0.75),
    )

    # Counterfactual environment effect is reported for audit, not double-added.
    neutral = current.copy()
    neutral["team_tier"] = "OTHER"
    neutral["transfer_flag"] = 0
    neutral_pred, _, _, _ = predict_with_models(train, neutral, summary, n_trees=150)
    current["team_environment_effect_gbp_m"] = base - neutral_pred

    expected = []
    for _, row in current.iterrows():
        lo, hi = PRICE_BOUNDS[row["position"]]
        expected.append(round(float(np.clip(row["model_base_price"] + row["dc_price_adjustment_gbp_m"], lo, hi)), 2))
    current["expected_price_gbp_m"] = expected
    current["fpl_style_price_gbp_m"] = current["expected_price_gbp_m"].map(fpl_style_price)
    current["price_floor_gbp_m"] = current["position"].map(lambda p: PRICE_BOUNDS[p][0])
    current["price_ceiling_gbp_m"] = current["position"].map(lambda p: PRICE_BOUNDS[p][1])
    current["prediction_confidence"] = np.select(
        [
            (current["history_status"] == "active_previous_pl") & (current["tm_match_score"] >= 0.9),
            current["history_status"].isin(["promoted_returnee", "historical_gap"]),
        ], ["high", "medium"], default="low"
    )
    current["is_pre_release_prediction"] = True
    current["as_of_date"] = date.today().isoformat()

    output_cols = [
        "roster_id", "team", "player", "position", "position_source", "position_override_reason", "detailed_position", "role_group",
        "history_status", "previous_team", "transfer_flag", "is_promoted_team", "team_tier",
        "age", "market_value_eur", "market_value_pos_percentile", "market_value_team_percentile",
        "market_value_is_imputed",
        "expected_minutes_proxy", "prior_dc_points", "expected_dc_points", "dc_method",
        "model_base_price", "dc_price_adjustment_gbp_m", "team_environment_effect_gbp_m",
        "expected_price_gbp_m", "fpl_style_price_gbp_m", "prediction_confidence",
        "lag_initial_price", "lag_end_price", "last_total_points", "last_minutes",
        "last_goals_scored", "last_assists", "last_clean_sheets", "last_bonus", "last_bps",
        "last_creativity", "last_influence", "last_threat", "last_ict_index",
        "fpl_code", "fpl_history_match_score", "fpl_history_match_method", "tm_player_id",
        "tm_match_score", "tm_match_method", "market_value_date", "market_value_source_url",
        "is_pre_release_prediction", "as_of_date",
    ]
    predictions = current[output_cols].sort_values(["team", "position", "expected_price_gbp_m", "player"], ascending=[True, True, False, True])
    csv_predictions = predictions.copy()
    csv_predictions["expected_price_gbp_m"] = csv_predictions["expected_price_gbp_m"].map(lambda x: f"{x:.2f}")
    csv_predictions["fpl_style_price_gbp_m"] = csv_predictions["fpl_style_price_gbp_m"].map(lambda x: f"{x:.1f}")
    csv_predictions.to_csv(output_dir / "FPL_2026-27_initial_price_predictions.csv", index=False, encoding="utf-8-sig")

    # Feature audit preserves every model input for reproducibility.
    train.to_csv(output_dir / "training_feature_audit.csv", index=False, encoding="utf-8-sig")
    current.to_csv(output_dir / "current_feature_audit.csv", index=False, encoding="utf-8-sig")

    team_audit = predictions.groupby("team", as_index=False).agg(
        player_count=("player", "size"), goalkeeper_count=("position", lambda s: int((s == "GK").sum())),
        mean_expected_price=("expected_price_gbp_m", "mean"), mean_dc=("expected_dc_points", "mean")
    )
    team_audit.to_csv(output_dir / "roster_team_audit.csv", index=False, encoding="utf-8-sig")
    status_audit = predictions.groupby("history_status", as_index=False).agg(
        player_count=("player", "size"), mean_expected_price=("expected_price_gbp_m", "mean"),
        mean_market_value=("market_value_eur", "mean"), mean_dc=("expected_dc_points", "mean")
    )
    status_audit.to_csv(output_dir / "history_status_audit.csv", index=False, encoding="utf-8-sig")

    price_changes = predictions[predictions["lag_initial_price"].notna()].copy()
    price_changes["change_vs_last_initial_gbp_m"] = price_changes["expected_price_gbp_m"] - price_changes["lag_initial_price"]
    price_changes = price_changes.sort_values("change_vs_last_initial_gbp_m", ascending=False)
    price_changes.to_csv(output_dir / "price_changes.csv", index=False, encoding="utf-8-sig")

    sources = pd.DataFrame([
        {"source_name": "Historical FPL player stats and GW1 prices", "source_url": "https://github.com/vaastav/Fantasy-Premier-League", "as_of": date.today().isoformat()},
        {"source_name": "Transfermarkt-derived player profiles and valuations", "source_url": "https://github.com/dcaribou/transfermarkt-datasets", "as_of": date.today().isoformat()},
        {"source_name": "Official 2025/26 defensive-contribution rules", "source_url": "https://www.premierleague.com/en/news/4361991/whats-new-in-202526-fantasy-defensive-contributions", "as_of": "2025-07-18"},
        {"source_name": "Official 2026/27 promoted clubs", "source_url": "https://www.premierleague.com/en/news/4673099/the-202627-premier-leagu", "as_of": "2026-06-05"},
        {"source_name": "User-provided 2026/27 roster", "source_url": "local:26-27player.xls", "as_of": date.today().isoformat()},
    ])
    sources.to_csv(output_dir / "sources.csv", index=False, encoding="utf-8-sig")

    qc = {
        "row_count": int(len(predictions)), "team_count": int(predictions["team"].nunique()),
        "duplicate_team_player": int(predictions.duplicated(["team", "player"]).sum()),
        "missing_expected_price": int(predictions["expected_price_gbp_m"].isna().sum()),
        "missing_style_price": int(predictions["fpl_style_price_gbp_m"].isna().sum()),
        "non_gk_missing_dc": int(predictions.loc[predictions["position"] != "GK", "expected_dc_points"].isna().sum()),
        "gk_nonzero_dc": int((predictions.loc[predictions["position"] == "GK", "expected_dc_points"] != 0).sum()),
        "mapping_errors": int(sum(fpl_style_price(v) != s for v, s in zip(predictions["expected_price_gbp_m"], predictions["fpl_style_price_gbp_m"]))),
        "out_of_range": int(sum(not (PRICE_BOUNDS[p][0] <= v <= PRICE_BOUNDS[p][1]) for p, v in zip(predictions["position"], predictions["expected_price_gbp_m"]))),
        "missing_market_value": int(predictions["market_value_eur"].isna().sum()),
        "market_value_model_imputed": int(predictions["market_value_is_imputed"].sum()),
        "fpl_history_unmatched_or_new": int(predictions["fpl_code"].isna().sum()),
        "promoted_non_gk_missing_dc": int(predictions.loc[(predictions["is_promoted_team"] == 1) & (predictions["position"] != "GK"), "expected_dc_points"].isna().sum()),
        "position_overrides": int(predictions["position_override_reason"].fillna("").ne("").sum()),
    }
    qc["all_core_checks_pass"] = all(qc[k] == 0 for k in ["duplicate_team_player", "missing_expected_price", "missing_style_price", "non_gk_missing_dc", "gk_nonzero_dc", "mapping_errors", "out_of_range", "promoted_non_gk_missing_dc", "missing_market_value"]) and qc["team_count"] == 20
    (output_dir / "quality_checks.json").write_text(json.dumps(qc, ensure_ascii=False, indent=2), encoding="utf-8")

    metadata = {"generated_on": date.today().isoformat(), "training_rows": int(len(train)), "features": NUMERIC_FEATURES + CATEGORICAL_FEATURES,
                "historical_weights": [1.0, 0.60, 0.36, 0.22], "gap_decay": 0.72, "training_recency_decay": 0.86,
                "backtest": summary, "quality_checks": qc}
    (output_dir / "model_metadata.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    model_readme(summary, predictions, sources, output_dir)
    log(json.dumps({"output_dir": str(output_dir), "backtest": summary, "quality_checks": qc}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
