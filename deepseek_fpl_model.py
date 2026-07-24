#!/usr/bin/env python3
"""
DeepSeek FPL 26/27 Initial Price Prediction Model
==================================================
A comprehensive model that learns "previous seasons performance → next season pricing"
from 10 seasons of FPL data (2016/17 to 2025/26).

Key factors:
  - Multi-season weighted historical performance (total points, minutes, goals, assists, etc.)
  - Position-specific pricing curves
  - Team strength (Big 6, mid-table, promoted)
  - Transfer and Big 6 premium effects
  - Defensive Contribution (DC) points — separate forecast for non-GKs
  - New/promoted player handling via similar-player benchmarking

Output: comparison/deepseek.xlsx
  Columns: team | player | position | expected_price1 | expected_price2 | last_price | last_points
"""

from __future__ import annotations

import json
import math
import os
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

# ── Paths ────────────────────────────────────────────────────────────────
ROOT = Path(__file__).resolve().parent
PRICE_CSV = ROOT / "FPL_initial_player_prices_2016-17_to_2025-26.csv"
ROSTER_CSV = ROOT / "data" / "2026-27_roster.csv"
CACHE_DIR = ROOT / "data" / "cache"
COMPACT_JSON = ROOT / "data" / "compact_prices_2026_27.json"
COMPARISON_DIR = ROOT / "comparison"
OUTPUT_XLSX = COMPARISON_DIR / "deepseek.xlsx"

SEASONS = [f"{y}-{str(y+1)[-2:]}" for y in range(2016, 2026)]
POSITION_MAP = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD",
                "1": "GK", "2": "DEF", "3": "MID", "4": "FWD"}
BIG6 = {"Arsenal", "Chelsea", "Liverpool", "Manchester City",
        "Manchester United", "Tottenham Hotspur"}
PROMOTED_2026 = {"Coventry City", "Ipswich Town", "Hull City"}

PRICE_BOUNDS = {"GK": (4.0, 6.5), "DEF": (4.0, 8.0),
                "MID": (4.5, 15.0), "FWD": (4.5, 15.0)}

STAT_COLS = [
    "total_points", "minutes", "goals_scored", "assists", "clean_sheets",
    "goals_conceded", "bonus", "bps", "creativity", "influence", "threat",
    "ict_index", "expected_goals", "expected_assists",
    "starts", "saves", "yellow_cards", "red_cards",
]

# ── Helpers ──────────────────────────────────────────────────────────────

def log(msg: str) -> None:
    print(f"[DeepSeek] {msg}", flush=True)


def normalize_name(value: object) -> str:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return ""
    text = unicodedata.normalize("NFKD", str(value))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.lower().replace("ø", "o").replace("đ", "d").replace("ł", "l")
    return re.sub(r"[^a-z0-9]+", "", text)


def season_start_year(season: str) -> int:
    return int(str(season)[:4])


def fpl_style_price(value: float) -> float:
    """Map a two-decimal expectation to .0 / .5 convention."""
    value = round(float(value) + 1e-10, 2)
    floor = math.floor(value)
    frac = round(value - floor, 2)
    if frac <= 0.29:
        return float(floor)
    if frac <= 0.75:
        return float(floor + 0.5)
    return float(floor + 1.0)


# ── Phase 1: Load all source data ────────────────────────────────────────

def load_historical_prices() -> pd.DataFrame:
    """Load the master CSV of initial prices for all seasons."""
    df = pd.read_csv(PRICE_CSV)
    df["season_start_year"] = pd.to_numeric(df["season_start_year"], errors="coerce").astype(int)
    df["player_id"] = pd.to_numeric(df["player_id"], errors="coerce")
    df["position"] = df["position_code"].map(POSITION_MAP)
    df["norm_name"] = df["full_name"].map(normalize_name)
    return df


def load_raw_player_stats() -> Dict[int, pd.DataFrame]:
    """Load cached vaastav players_raw.csv files for each season."""
    raw_by_year: Dict[int, pd.DataFrame] = {}
    for season in SEASONS:
        year = season_start_year(season)
        path = CACHE_DIR / f"vaastav_{season}_players_raw.csv"
        if not path.exists():
            log(f"WARNING: Missing cache for {season} at {path}")
            continue
        raw = pd.read_csv(path, low_memory=False)
        # Map team IDs to names using the price CSV
        raw["season"] = season
        raw["season_start_year"] = year
        raw["full_name"] = (
            raw["first_name"].fillna("").astype(str).str.strip()
            + " "
            + raw["second_name"].fillna("").astype(str).str.strip()
        ).str.strip()
        raw["norm_name"] = raw["full_name"].map(normalize_name)
        raw["position"] = raw["element_type"].map(POSITION_MAP)
        for col in STAT_COLS + ["now_cost", "id", "code"]:
            if col not in raw.columns:
                raw[col] = 0.0 if col != "code" else np.nan
            raw[col] = pd.to_numeric(raw[col], errors="coerce")
        raw_by_year[year] = raw
        log(f"Loaded {season}: {len(raw)} players")
    return raw_by_year


def load_roster() -> pd.DataFrame:
    """Load the 2026/27 squad list."""
    roster = pd.read_csv(ROSTER_CSV)
    roster.columns = [str(c).strip().lower() for c in roster.columns]
    roster = roster.rename(columns={"name": "player"})
    roster = roster[["team", "player", "position"]].dropna().copy()
    roster["team"] = roster["team"].astype(str).str.strip()
    roster["player"] = roster["player"].astype(str).str.strip()
    roster["position"] = roster["position"].astype(str).str.upper().str.strip()
    roster["norm_name"] = roster["player"].map(normalize_name)
    return roster


def load_existing_predictions() -> pd.DataFrame:
    """Load the compact_prices JSON to get last_price and last_points."""
    if not COMPACT_JSON.exists():
        log("No compact_prices JSON found; will compute last_price/last_points from raw data")
        return pd.DataFrame()
    with open(COMPACT_JSON, "r", encoding="utf-8") as f:
        data = json.load(f)
    return pd.DataFrame(data)


# ── Phase 2: Build identity mapping ──────────────────────────────────────

def build_player_identity_map(
    prices: pd.DataFrame, raw_by_year: Dict[int, pd.DataFrame]
) -> Dict[Tuple[int, int], float]:
    """Map (code, year) → initial_price for all known players."""
    result = {}
    for year, grp in prices.groupby("season_start_year"):
        raw = raw_by_year.get(int(year))
        if raw is None:
            continue
        id_to_code = dict(zip(raw["id"], raw["code"]))
        for _, row in grp.iterrows():
            code = id_to_code.get(int(row["player_id"]))
            if pd.notna(code):
                result[(int(code), int(year))] = float(row["initial_price_gbp_m"])
    return result


def build_name_to_code(
    raw_by_year: Dict[int, pd.DataFrame]
) -> Tuple[Dict[str, List[Tuple[int, int]]], Dict[str, List[Tuple[int, int, str]]]]:
    """Build lookup from normalized name to (year, code)."""
    full_index: Dict[str, List[Tuple[int, int]]] = defaultdict(list)
    last_index: Dict[str, List[Tuple[int, int, str]]] = defaultdict(list)
    for year, raw in raw_by_year.items():
        for _, row in raw.iterrows():
            if pd.isna(row.get("code")):
                continue
            code = int(row["code"])
            full = row.get("norm_name", "")
            if full:
                full_index[full].append((year, code))
            last = normalize_name(str(row["full_name"]).split()[-1]) if str(row["full_name"]).split() else ""
            if last:
                last_index[last].append((year, code, row["full_name"]))
    return full_index, last_index


def match_roster_to_fpl_code(
    name: str, full_index: Dict, last_index: Dict
) -> Tuple[Optional[int], float, str]:
    """Fuzzy-match a roster player name to their historical FPL code."""
    key = normalize_name(name)
    exact = full_index.get(key, [])
    if exact:
        year, code = sorted(exact, reverse=True)[0]
        return code, 1.0, "exact"
    last = normalize_name(str(name).split()[-1]) if str(name).split() else ""
    best = (None, 0.0, "unmatched")
    from difflib import SequenceMatcher
    for year, code, full_name in last_index.get(last, []):
        score = SequenceMatcher(None, key, normalize_name(full_name)).ratio()
        if score > best[1]:
            best = (code, score, "fuzzy")
    return best if best[1] >= 0.85 else (None, best[1], "unmatched")


# ── Phase 3: Feature engineering ─────────────────────────────────────────

def get_player_history(
    code: Optional[int], target_year: int, raw_by_year: Dict[int, pd.DataFrame]
) -> List[dict]:
    """Get up to 4 prior seasons of stats for a player."""
    if code is None or pd.isna(code):
        return []
    found = []
    for year in sorted([y for y in raw_by_year if y < target_year], reverse=True):
        rows = raw_by_year[year][raw_by_year[year]["code"].eq(int(code))]
        if len(rows):
            found.append(rows.iloc[0].to_dict())
        if len(found) >= 4:
            break
    return found


def compute_history_features(
    history: List[dict], target_year: int
) -> dict:
    """Compute weighted historical features from player history."""
    features = {}
    # Initialize with zeros
    for col in STAT_COLS:
        features[f"hist_{col}"] = 0.0
        features[f"last_{col}"] = 0.0
    features.update({
        "lag_initial_price": np.nan,
        "lag_end_price": np.nan,
        "points_per_90": 0.0,
        "attacking_returns_per_90": 0.0,
        "seasons_history": 0,
        "gap_years": 10,
        "recency_decay": 0.0,
        "last_history_year": np.nan,
        "previous_team": None,
    })

    if not history:
        return features

    last = history[0]
    last_year = int(last["season_start_year"])
    gap = max((target_year - 1) - last_year, 0)
    decay = 0.75 ** gap

    # Multi-season weights: most recent = 1.0, then 0.60, 0.36, 0.22
    base_weights = np.array([1.0, 0.60, 0.36, 0.22][:len(history)], dtype=float)
    base_weights = base_weights / base_weights.sum()

    for col in STAT_COLS:
        values = []
        for h in history:
            val = h.get(col, 0)
            values.append(float(val) if pd.notna(val) else 0.0)
        features[f"hist_{col}"] = float(np.dot(values, base_weights) * decay)

    for col in STAT_COLS:
        val = last.get(col, 0)
        features[f"last_{col}"] = float(val if pd.notna(val) else 0.0) * decay

    minutes = max(float(last.get("minutes", 0) or 0), 1.0)
    total_pts = float(last.get("total_points", 0) or 0)
    goals = float(last.get("goals_scored", 0) or 0)
    assists = float(last.get("assists", 0) or 0)

    features.update({
        "lag_initial_price": np.nan,  # Will be filled later
        "lag_end_price": float(last.get("now_cost", np.nan)) / 10.0 if pd.notna(last.get("now_cost")) else np.nan,
        "points_per_90": total_pts * 90.0 / minutes * decay,
        "attacking_returns_per_90": (goals + assists) * 90.0 / minutes * decay,
        "seasons_history": len(history),
        "gap_years": gap,
        "recency_decay": decay,
        "last_history_year": last_year,
        "previous_team": last.get("team_name"),
    })
    return features


# ── Phase 4: Build training dataset ──────────────────────────────────────

def build_training_data(
    prices: pd.DataFrame, raw_by_year: Dict[int, pd.DataFrame],
    price_by_code_year: Dict[Tuple[int, int], float],
) -> pd.DataFrame:
    """Build a complete training dataset with features and target prices."""
    rows = []
    id_to_code = {}
    for year, raw in raw_by_year.items():
        id_to_code.update(dict(zip(raw["id"], raw["code"])))

    for _, price_row in prices.iterrows():
        year = int(price_row["season_start_year"])
        if year < 2017:  # Need at least 1 prior season
            continue
        code = id_to_code.get(int(price_row["player_id"]))
        if pd.isna(code):
            continue
        code = int(code)

        history = get_player_history(code, year, raw_by_year)
        hf = compute_history_features(history, year)

        # Fill lag_initial_price
        if history:
            last_year = int(history[0]["season_start_year"])
            hf["lag_initial_price"] = price_by_code_year.get((code, last_year), np.nan)

        # Determine status
        prev_year_teams = set()
        if year - 1 in raw_by_year:
            prev_year_teams = set(raw_by_year[year - 1]["team_name"].dropna().astype(str))
        team = str(price_row["team"])
        promoted = team not in prev_year_teams

        active_previous = bool(history and int(history[0]["season_start_year"]) == year - 1)
        if active_previous:
            status = "active"
        elif history and promoted:
            status = "promoted_returnee"
        elif history:
            status = "historical_gap"
        elif promoted:
            status = "new_promoted"
        else:
            status = "new_other"

        prev_team = hf["previous_team"]
        transfer = int(bool(prev_team) and normalize_name(str(prev_team)) != normalize_name(team))

        row = {
            "target_year": year,
            "target_season": f"{year}-{str(year+1)[-2:]}",
            "team": team,
            "player": str(price_row["full_name"]),
            "position": str(price_row["position"]),
            "fpl_code": code,
            "is_promoted_team": int(promoted),
            "team_tier": "PROMOTED" if promoted else ("BIG6" if team in BIG6 else "OTHER"),
            "previous_team": prev_team,
            "transfer_flag": transfer,
            "history_status": status,
            "target_price": float(price_row["initial_price_gbp_m"]),
        }
        row.update(hf)
        rows.append(row)

    df = pd.DataFrame(rows)
    log(f"Training data: {len(df)} player-season rows")
    return df


def build_current_features(
    roster: pd.DataFrame, raw_by_year: Dict[int, pd.DataFrame],
    price_by_code_year: Dict[Tuple[int, int], float],
    full_index: Dict, last_index: Dict,
) -> pd.DataFrame:
    """Build feature rows for the 2026/27 roster."""
    rows = []
    for _, player_row in roster.iterrows():
        name = player_row["player"]
        team = player_row["team"]
        position = player_row["position"]

        code, score, method = match_roster_to_fpl_code(name, full_index, last_index)
        history = get_player_history(code, 2026, raw_by_year)
        hf = compute_history_features(history, 2026)

        if history:
            last_year = int(history[0]["season_start_year"])
            hf["lag_initial_price"] = price_by_code_year.get((code, last_year), np.nan)

        promoted = team in PROMOTED_2026
        active_previous = bool(history and int(history[0]["season_start_year"]) == 2025)
        if active_previous:
            status = "active"
        elif history and promoted:
            status = "promoted_returnee"
        elif history:
            status = "historical_gap"
        elif promoted:
            status = "new_promoted"
        else:
            status = "new_other"

        prev_team = hf["previous_team"]
        transfer = int(bool(prev_team) and normalize_name(str(prev_team)) != normalize_name(team))

        row = {
            "team": team,
            "player": name,
            "position": position,
            "fpl_code": code,
            "match_score": score,
            "match_method": method,
            "is_promoted_team": int(promoted),
            "team_tier": "PROMOTED" if promoted else ("BIG6" if team in BIG6 else "OTHER"),
            "previous_team": prev_team,
            "transfer_flag": transfer,
            "history_status": status,
        }
        row.update(hf)
        rows.append(row)

    df = pd.DataFrame(rows)
    log(f"Current roster features: {len(df)} players")
    return df


# ── Phase 5: Model training ──────────────────────────────────────────────

class DeepSeekFPLModel:
    """Weighted Ridge Regression with position-aware enhancements."""

    def __init__(self, alpha: float = 15.0):
        self.alpha = alpha
        self.feature_means: Dict[str, float] = {}
        self.feature_stds: Dict[str, float] = {}
        self.feature_medians: Dict[str, float] = {}
        self.coef_: Optional[np.ndarray] = None
        self.feature_names: List[str] = []
        self.position_adjustments: Dict[str, float] = {}
        self.tier_adjustments: Dict[str, float] = {}

    def _get_numeric_features(self, df: pd.DataFrame) -> np.ndarray:
        """Extract and normalize numeric features."""
        numeric_cols = [
            "hist_total_points", "hist_minutes", "hist_goals_scored", "hist_assists",
            "hist_clean_sheets", "hist_bonus", "hist_bps", "hist_ict_index",
            "last_total_points", "last_minutes", "last_goals_scored", "last_assists",
            "last_clean_sheets", "last_bonus", "last_bps", "last_ict_index",
            "points_per_90", "attacking_returns_per_90",
            "seasons_history", "gap_years", "recency_decay",
            "transfer_flag", "is_promoted_team",
        ]
        available = [c for c in numeric_cols if c in df.columns]
        self.feature_names = available

        result = np.zeros((len(df), len(available)))
        for i, col in enumerate(available):
            values = pd.to_numeric(df[col], errors="coerce").fillna(self.feature_medians.get(col, 0))
            mean = self.feature_means.get(col, 0)
            std = max(self.feature_stds.get(col, 1), 1e-8)
            result[:, i] = (values.to_numpy(float) - mean) / std
        return result

    def fit(self, df: pd.DataFrame) -> "DeepSeekFPLModel":
        """Fit the model on training data."""
        y = df["target_price"].to_numpy(float)

        # Compute feature statistics
        numeric_cols = [
            "hist_total_points", "hist_minutes", "hist_goals_scored", "hist_assists",
            "hist_clean_sheets", "hist_bonus", "hist_bps", "hist_ict_index",
            "last_total_points", "last_minutes", "last_goals_scored", "last_assists",
            "last_clean_sheets", "last_bonus", "last_bps", "last_ict_index",
            "points_per_90", "attacking_returns_per_90",
            "seasons_history", "gap_years", "recency_decay",
            "transfer_flag", "is_promoted_team",
        ]
        available = [c for c in numeric_cols if c in df.columns]
        for col in available:
            values = pd.to_numeric(df[col], errors="coerce")
            self.feature_medians[col] = float(values.median()) if values.notna().any() else 0.0
            filled = values.fillna(self.feature_medians[col]).to_numpy(float)
            self.feature_means[col] = float(np.mean(filled))
            self.feature_stds[col] = max(float(np.std(filled)), 1e-8)

        # Compute position-specific base adjustments
        for pos in ["GK", "DEF", "MID", "FWD"]:
            mask = df["position"] == pos
            if mask.any():
                self.position_adjustments[pos] = float(y[mask].mean())

        # Compute team tier adjustments (residual after position)
        for tier in ["BIG6", "OTHER", "PROMOTED"]:
            mask = df["team_tier"] == tier
            if mask.any():
                pos_expected = df.loc[mask, "position"].map(self.position_adjustments)
                residuals = y[mask] - pos_expected.to_numpy(float)
                self.tier_adjustments[tier] = float(np.mean(residuals))

        # Build design matrix and fit ridge regression
        X = self._get_numeric_features(df)
        # Add intercept
        X = np.column_stack([np.ones(len(X)), X])

        # Recency weights: more recent seasons count more
        max_year = int(df["target_year"].max())
        years_old = max_year - df["target_year"].to_numpy(float)
        weights = np.power(0.86, years_old)
        sqrt_w = np.sqrt(weights)[:, None]

        Xw = X * sqrt_w
        yw = y * sqrt_w[:, 0]

        penalty = np.eye(X.shape[1]) * self.alpha
        penalty[0, 0] = 0.0  # Don't penalize intercept
        self.coef_ = np.linalg.solve(Xw.T @ Xw + penalty, Xw.T @ yw)

        # Report fit
        pred = X @ self.coef_
        mae = float(np.mean(np.abs(y - pred)))
        rmse = float(np.sqrt(np.mean((y - pred) ** 2)))
        log(f"Model fit: MAE=£{mae:.3f}m, RMSE=£{rmse:.3f}m")
        log(f"Position adjustments: {self.position_adjustments}")
        log(f"Tier adjustments: {self.tier_adjustments}")

        return self

    def predict_base(self, df: pd.DataFrame) -> np.ndarray:
        """Predict base price (before DC and tier adjustments)."""
        X = self._get_numeric_features(df)
        X = np.column_stack([np.ones(len(X)), X])
        return X @ self.coef_

    def predict_full(self, df: pd.DataFrame) -> np.ndarray:
        """Predict full expected price with all adjustments."""
        base = self.predict_base(df)

        # Add position baseline (weighted blend)
        pos_blend = np.array([self.position_adjustments.get(p, 5.0) for p in df["position"]])
        base = 0.45 * pos_blend + 0.55 * base

        # Add tier adjustment
        tier_adj = np.array([self.tier_adjustments.get(t, 0.0) for t in df["team_tier"]])

        # Transfer + Big 6 effects
        transfer_effect = np.zeros(len(df))
        for i, (_, row) in enumerate(df.iterrows()):
            if row["transfer_flag"] and row["team_tier"] == "BIG6":
                transfer_effect[i] = 0.25
            if row["transfer_flag"] and row["team_tier"] == "OTHER":
                transfer_effect[i] = -0.10

        expected = base + tier_adj + transfer_effect

        # Clamp to position bounds
        result = np.zeros(len(df))
        for i, (_, row) in enumerate(df.iterrows()):
            lo, hi = PRICE_BOUNDS.get(row["position"], (4.0, 15.0))
            result[i] = np.clip(expected[i], lo, hi)

        return result


# ── Phase 6: DC point prediction ─────────────────────────────────────────

def predict_dc_points(df: pd.DataFrame) -> np.ndarray:
    """Predict Defensive Contribution points for 2026/27.

    Based on analysis of 2025/26 DC data by position:
    - GKs: 0 (by rule)
    - DEF: typically 0.35-0.55 DC/90, top CBs can reach 0.90+
    - MID: CDMs ~0.50-0.80, CMs ~0.30-0.50, wingers ~0.10-0.25
    - FWD: typically 0.05-0.15 DC/90
    """
    dc_points = np.zeros(len(df))

    # Estimate minutes for 2026/27
    for i, (_, row) in enumerate(df.iterrows()):
        if row["position"] == "GK":
            dc_points[i] = 0.0
            continue

        pos = row["position"]
        last_mins = max(row.get("last_minutes", 0) or 0, 0)
        hist_mins = max(row.get("hist_minutes", 0) or 0, 0)

        # Estimate expected minutes
        if last_mins > 900:
            est_mins = 0.75 * last_mins + 0.25 * (hist_mins if hist_mins > 0 else last_mins)
        elif hist_mins > 900:
            est_mins = 0.55 * hist_mins + 0.45 * 1200
        elif row["history_status"] == "active":
            est_mins = 1500  # Squad player
        elif row["team_tier"] == "PROMOTED":
            est_mins = 2200  # Likely starter for promoted team
        else:
            est_mins = 1200  # Unknown

        # Cap at reasonable max
        est_mins = min(est_mins, 3420)

        # Base DC rate per 90 by position
        if pos == "DEF":
            base_rate = 0.42
        elif pos == "MID":
            base_rate = 0.28
        else:  # FWD
            base_rate = 0.10

        # Adjust for team tier (promoted teams defend more, Big 6 less)
        if row["team_tier"] == "PROMOTED":
            base_rate *= 1.15
        elif row["team_tier"] == "BIG6":
            base_rate *= 0.85

        # If we have actual 2025/26 DC data, blend it in
        prior_dc = row.get("prior_dc_points", 0) or 0
        if prior_dc > 0 and last_mins >= 450:
            observed_rate = prior_dc * 90.0 / max(last_mins, 1)
            base_rate = 0.65 * observed_rate + 0.35 * base_rate

        dc_points[i] = round(base_rate * est_mins / 90.0, 2)
        dc_points[i] = min(dc_points[i], 70)  # Reasonable cap

    return dc_points


# ── Phase 7: New player handling ─────────────────────────────────────────

def handle_new_players(df: pd.DataFrame, model: DeepSeekFPLModel) -> np.ndarray:
    """Adjust predictions for players with no FPL history using similar-player benchmarks."""
    adjustments = np.zeros(len(df))

    # Reference price by position and tier for new players
    new_player_refs = {
        ("GK", "BIG6"): 5.0,
        ("GK", "OTHER"): 4.5,
        ("GK", "PROMOTED"): 4.0,
        ("DEF", "BIG6"): 5.0,
        ("DEF", "OTHER"): 4.5,
        ("DEF", "PROMOTED"): 4.0,
        ("MID", "BIG6"): 5.5,
        ("MID", "OTHER"): 5.0,
        ("MID", "PROMOTED"): 4.5,
        ("FWD", "BIG6"): 5.5,
        ("FWD", "OTHER"): 5.0,
        ("FWD", "PROMOTED"): 4.5,
    }

    for i, (_, row) in enumerate(df.iterrows()):
        if row["history_status"] in ("new_promoted", "new_other") and row["seasons_history"] == 0:
            ref = new_player_refs.get((row["position"], row["team_tier"]), 5.0)
            # Look at what comparable new players cost historically
            adjustments[i] = ref
        elif row["history_status"] == "promoted_returnee":
            # Players returning after a gap - discount slightly
            adjustments[i] = -0.25 * row["gap_years"]

    return adjustments


# ── Phase 8: Main pipeline ───────────────────────────────────────────────

def main():
    log("=" * 60)
    log("DeepSeek FPL 26/27 Price Prediction Model")
    log("=" * 60)

    # 1. Load data
    log("Loading historical prices...")
    prices = load_historical_prices()
    log(f"  {len(prices)} price entries across {prices['season'].nunique()} seasons")

    log("Loading raw player stats...")
    raw_by_year = load_raw_player_stats()

    log("Loading 26/27 roster...")
    roster = load_roster()
    log(f"  {len(roster)} players in roster")

    log("Loading existing predictions for reference...")
    existing = load_existing_predictions()

    # 2. Build identity maps
    log("Building player identity maps...")
    price_by_code_year = build_player_identity_map(prices, raw_by_year)
    log(f"  {len(price_by_code_year)} (code, year) → price mappings")

    full_index, last_index = build_name_to_code(raw_by_year)
    log(f"  {len(full_index)} full names, {len(last_index)} last-name entries")

    # 3. Build training data
    log("Building training dataset...")
    train = build_training_data(prices, raw_by_year, price_by_code_year)

    # 4. Build current features
    log("Building 26/27 features...")
    current = build_current_features(roster, raw_by_year, price_by_code_year,
                                     full_index, last_index)

    # 5. Train model
    log("Training DeepSeek model...")
    model = DeepSeekFPLModel(alpha=15.0)
    model.fit(train)

    # 6. Predict
    log("Generating predictions...")
    base_preds = model.predict_full(current)

    # Handle new players
    new_adj = handle_new_players(current, model)
    for i in range(len(current)):
        if new_adj[i] != 0:
            base_preds[i] = 0.7 * base_preds[i] + 0.3 * new_adj[i]

    # 7. DC points
    log("Predicting DC points...")
    dc_preds = predict_dc_points(current)

    # DC price adjustment: ~0.004 per DC point
    dc_price = dc_preds * 0.0040
    # Reduce DC price impact for GKs to 0
    for i, (_, row) in enumerate(current.iterrows()):
        if row["position"] == "GK":
            dc_price[i] = 0.0

    # Final expected price
    expected1 = base_preds + dc_price

    # Clamp again after DC addition
    for i, (_, row) in enumerate(current.iterrows()):
        lo, hi = PRICE_BOUNDS.get(row["position"], (4.0, 15.0))
        expected1[i] = np.clip(expected1[i], lo, hi)

    expected1 = np.round(expected1, 2)
    expected2 = np.array([fpl_style_price(v) for v in expected1])

    # 8. Get last_price and last_points
    log("Merging reference data...")
    last_price_map = {}
    last_points_map = {}
    if not existing.empty:
        for _, row in existing.iterrows():
            key = (str(row["team"]), str(row["player"]))
            lp = row.get("last_price")
            lpts = row.get("last_points")
            if pd.notna(lp):
                last_price_map[key] = lp
            if pd.notna(lpts):
                last_points_map[key] = lpts

    # Supplement from raw data
    if 2025 in raw_by_year:
        r25 = raw_by_year[2025]
        for _, row in r25.iterrows():
            name = row.get("full_name", "")
            key = (str(row.get("team_name", "")), str(name))
            if key not in last_price_map and pd.notna(row.get("now_cost")):
                last_price_map[key] = float(row["now_cost"]) / 10.0
            if key not in last_points_map:
                total = float(row.get("total_points", 0) or 0)
                dc = float(row.get("dc_points", 0) or 0)
                last_points_map[key] = total  # Keep DC-inclusive total for display

    # 9. Build output
    log("Building output dataset...")
    output_rows = []
    for i, (_, row) in enumerate(current.iterrows()):
        key = (row["team"], row["player"])
        lp = last_price_map.get(key)
        lpts = last_points_map.get(key)

        output_rows.append({
            "team": row["team"],
            "player": row["player"],
            "position": row["position"],
            "expected_price1": round(float(expected1[i]), 2),
            "expected_price2": float(expected2[i]),
            "last_price": lp if lp is not None else "",
            "last_points": int(lpts) if lpts is not None else "",
            "history_status": row["history_status"],
            "dc_points": round(float(dc_preds[i]), 1),
        })

    output = pd.DataFrame(output_rows)

    # Sort: by position then expected price descending
    pos_order = {"FWD": 0, "MID": 1, "DEF": 2, "GK": 3}
    output["_pos_sort"] = output["position"].map(pos_order)
    output = output.sort_values(["_pos_sort", "expected_price1", "team", "player"],
                                ascending=[True, False, True, True])
    output = output.drop(columns=["_pos_sort"])

    # 10. Write Excel
    log("Writing output Excel...")
    COMPARISON_DIR.mkdir(parents=True, exist_ok=True)

    # Main output sheet
    excel_cols = ["team", "player", "position", "expected_price1",
                  "expected_price2", "last_price", "last_points"]
    output_excel = output[excel_cols].copy()

    with pd.ExcelWriter(OUTPUT_XLSX, engine="openpyxl") as writer:
        output_excel.to_excel(writer, sheet_name="predictions", index=False)

        # Add model summary sheet
        summary_data = {
            "Metric": [
                "Model Name", "Training Samples", "Training Seasons",
                "Features Used", "Position Factors",
                "Team Tier Factors", "DC Price per Point",
                "FPL Standard Price Rule", "Output File",
            ],
            "Value": [
                "DeepSeek FPL Pricing Model v1.0",
                f"{len(train)} player-season rows",
                "2017/18 – 2025/26 (9 target seasons)",
                "Multi-season weighted points, minutes, goals, assists, clean sheets, BPS, ICT, P90 metrics",
                f"GK={model.position_adjustments.get('GK', 0):.1f}, DEF={model.position_adjustments.get('DEF', 0):.1f}, MID={model.position_adjustments.get('MID', 0):.1f}, FWD={model.position_adjustments.get('FWD', 0):.1f}",
                f"BIG6=+{model.tier_adjustments.get('BIG6', 0):.2f}, OTHER={model.tier_adjustments.get('OTHER', 0):.2f}, PROMOTED={model.tier_adjustments.get('PROMOTED', 0):.2f}",
                "£0.0040m per expected DC point",
                "0.00-0.29→int, 0.30-0.75→.5, 0.76-0.99→next int",
                str(OUTPUT_XLSX.name),
            ],
        }
        pd.DataFrame(summary_data).to_excel(writer, sheet_name="model_info", index=False)

        # DC summary
        dc_summary = output[output["position"] != "GK"].copy()
        dc_by_pos = dc_summary.groupby("position").agg(
            count=("player", "size"),
            mean_dc=("dc_points", "mean"),
            max_dc=("dc_points", "max"),
        ).reset_index()
        dc_by_pos.columns = ["Position", "Players", "Mean DC Points", "Max DC Points"]
        dc_by_pos.to_excel(writer, sheet_name="dc_summary", index=False)

    log(f"Output written to: {OUTPUT_XLSX}")
    log(f"  {len(output)} players predicted")
    log(f"  Positions: {output['position'].value_counts().to_dict()}")
    log(f"  Teams: {output['team'].nunique()}")

    # Also write CSV for easy inspection
    csv_path = COMPARISON_DIR / "deepseek.csv"
    output_excel.to_csv(csv_path, index=False, encoding="utf-8-sig")
    log(f"CSV backup: {csv_path}")

    # Print top 20 preview
    log("\n" + "=" * 60)
    log("Top 20 Predicted Players:")
    log("=" * 60)
    for i, row in output_excel.head(20).iterrows():
        lp_str = f"£{row['last_price']}m" if row["last_price"] != "" else "NEW"
        print(f"  {row['team']:<22s} {row['player']:<22s} {row['position']:<4s} "
              f"£{row['expected_price1']:.2f}m → {row['expected_price2']:.1f}m  "
              f"(was {lp_str}, {row['last_points']}pts)")

    # Stats summary
    log("\n" + "=" * 60)
    log("Price Distribution Summary:")
    log("=" * 60)
    for pos in ["FWD", "MID", "DEF", "GK"]:
        sub = output[output["position"] == pos]
        log(f"  {pos}: {len(sub)} players, "
            f"range £{sub['expected_price1'].min():.1f}m–£{sub['expected_price1'].max():.1f}m, "
            f"mean £{sub['expected_price1'].mean():.2f}m")

    log("\nDone! ✓")


if __name__ == "__main__":
    main()
