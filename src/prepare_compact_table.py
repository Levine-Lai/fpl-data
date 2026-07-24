from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path

import numpy as np
import pandas as pd


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "outputs" / "2026_27_fpl_pricing"
DATA = ROOT / "data"


def output_source(name: str) -> Path:
    candidates = [OUTPUT / name, OUTPUT / "archive" / "tables" / name]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    raise FileNotFoundError(f"Could not find output source {name}")


def tokens(value: object) -> list[str]:
    text = unicodedata.normalize("NFKD", str(value))
    text = "".join(char for char in text if not unicodedata.combining(char)).lower()
    return re.findall(r"[a-z0-9]+", text)


def fpl_style_price(value: float) -> float:
    price = round(float(value) + 1e-12, 2)
    integer = np.floor(price)
    fraction = round(price - integer, 2)
    if fraction <= 0.29:
        return float(integer)
    if fraction <= 0.75:
        return float(integer + 0.5)
    return float(integer + 1.0)


def main() -> None:
    current = pd.read_csv(output_source("current_feature_audit.csv"))
    corrected = pd.read_csv(output_source("confidence_low_alias_counterfactual.csv"))
    raw = pd.read_csv(DATA / "cache" / "vaastav_2025-26_players_raw.csv", low_memory=False)
    merged_gw = pd.read_csv(DATA / "cache" / "vaastav_2025-26_merged_gw.csv", low_memory=False)

    raw["full_name"] = (
        raw["first_name"].fillna("").astype(str).str.strip()
        + " "
        + raw["second_name"].fillna("").astype(str).str.strip()
    ).str.strip()
    raw["code"] = pd.to_numeric(raw["code"], errors="coerce")
    raw["id"] = pd.to_numeric(raw["id"], errors="coerce")

    # Reconstruct the 32 high-confidence aliases found in the name-match audit.
    corrected_names = set(corrected["player"])
    alias_code: dict[str, int] = {}
    for name in sorted(corrected_names):
        name_tokens = tokens(name)
        name_set = set(name_tokens)
        candidate_codes: set[int] = set()
        for row in raw.itertuples():
            raw_tokens = tokens(row.full_name)
            raw_set = set(raw_tokens)
            same_ends = bool(
                name_tokens
                and raw_tokens
                and name_tokens[0] == raw_tokens[0]
                and name_tokens[-1] == raw_tokens[-1]
            )
            subset = len(name_set) >= 2 and (
                name_set.issubset(raw_set) or raw_set.issubset(name_set)
            )
            if (same_ends or subset) and pd.notna(row.code):
                candidate_codes.add(int(row.code))
        if len(candidate_codes) == 1:
            alias_code[name] = next(iter(candidate_codes))

    manual = {
        "Dan Ballard": ("Daniel", "Ballard"),
        "Dan Gore": ("Daniel", "Gore"),
        "Paddy McNair": ("Patrick", "McNair"),
        "Semi Ajayi": ("Oluwasemilogo Adesewo Ibidapo", "Ajayi"),
    }
    all_raw_files = sorted((DATA / "cache").glob("vaastav_*_players_raw.csv"))
    for current_name, (first_name, second_name) in manual.items():
        hits = []
        for path in all_raw_files:
            season_raw = pd.read_csv(path, low_memory=False)
            match = season_raw[
                season_raw["first_name"].fillna("").eq(first_name)
                & season_raw["second_name"].fillna("").eq(second_name)
            ]
            hits.extend(pd.to_numeric(match["code"], errors="coerce").dropna().astype(int).tolist())
        unique_codes = set(hits)
        if len(unique_codes) != 1:
            raise ValueError(f"Could not resolve audited alias {current_name}: {unique_codes}")
        alias_code[current_name] = next(iter(unique_codes))

    # Verified 2025/26 spelling variant missed by the original historical matcher.
    yarmolyuk = raw[
        raw["first_name"].fillna("").eq("Yehor")
        & raw["second_name"].fillna("").eq("Yarmoliuk")
    ]
    if len(yarmolyuk) != 1:
        raise ValueError("Could not uniquely resolve Yegor Yarmolyuk in 2025/26 FPL data")
    alias_code["Yegor Yarmolyuk"] = int(yarmolyuk.iloc[0]["code"])

    if set(alias_code) - {"Yegor Yarmolyuk"} != corrected_names:
        missing = sorted(corrected_names - set(alias_code))
        raise ValueError(f"Audited aliases without an FPL code: {missing}")

    current["resolved_code"] = pd.to_numeric(current["fpl_code"], errors="coerce")
    for name, code in alias_code.items():
        current.loc[current["player"].eq(name), "resolved_code"] = code

    corrected_price = corrected.set_index("player")["audited_expected_price"].to_dict()
    current["expected_price1"] = current["expected_price_gbp_m"]
    current.loc[current["player"].isin(corrected_price), "expected_price1"] = current.loc[
        current["player"].isin(corrected_price), "player"
    ].map(corrected_price)
    current["expected_price1"] = current["expected_price1"].round(2)
    current["expected_price2"] = current["expected_price1"].map(fpl_style_price)

    raw_by_code = raw.dropna(subset=["code"]).drop_duplicates("code").set_index("code")
    last_points_map = pd.to_numeric(raw_by_code["total_points"], errors="coerce").to_dict()

    # Use each player's first appearance in the merged GW snapshots. This covers
    # players added after GW1, who were absent from the season-opening price file.
    merged_gw["element"] = pd.to_numeric(merged_gw["element"], errors="coerce")
    merged_gw["GW"] = pd.to_numeric(merged_gw["GW"], errors="coerce")
    merged_gw["value"] = pd.to_numeric(merged_gw["value"], errors="coerce")
    first_gw_price = (
        merged_gw.dropna(subset=["element", "GW", "value"])
        .sort_values(["element", "GW", "kickoff_time"], na_position="last")
        .drop_duplicates("element")
        .set_index("element")["value"]
        .div(10)
        .to_dict()
    )
    raw_price = raw[["id", "code", "now_cost"]].copy()
    raw_price["first_price"] = raw_price["id"].map(first_gw_price)
    # A player with no GW snapshot never changed price; the final raw cost is a
    # safe fallback and avoids leaving a known 2025/26 FPL player blank.
    raw_price["first_price"] = raw_price["first_price"].fillna(
        pd.to_numeric(raw_price["now_cost"], errors="coerce").div(10)
    )
    last_price_map = (
        raw_price.dropna(subset=["code", "first_price"])
        .drop_duplicates("code")
        .set_index("code")["first_price"]
        .to_dict()
    )

    current["last_price"] = current["resolved_code"].map(last_price_map)
    current["last_points"] = current["resolved_code"].map(last_points_map)
    current["last_points"] = current["last_points"].round().astype("Int64")

    override_path = DATA / "compact_price_overrides_2026.csv"
    if override_path.exists():
        overrides = pd.read_csv(override_path)
        for row in overrides.itertuples():
            mask = current["team"].eq(row.team) & current["player"].eq(row.player)
            if mask.sum() != 1:
                raise ValueError(f"Compact price override did not match exactly once: {row.team} / {row.player}")
            current.loc[mask, "expected_price1"] = float(row.expected_price1)
            current.loc[mask, "expected_price2"] = float(row.expected_price2)
            current.loc[mask, "last_price"] = float(row.last_price)
            current.loc[mask, "last_points"] = int(row.last_points)

    compact = current[
        [
            "team",
            "player",
            "position",
            "expected_price1",
            "expected_price2",
            "last_price",
            "last_points",
        ]
    ].copy()
    if len(compact) != 590 or compact[["team", "player"]].duplicated().any():
        raise ValueError("Compact table row-count or duplicate-player check failed")
    if compact[["expected_price1", "expected_price2"]].isna().any().any():
        raise ValueError("Compact table contains missing predicted prices")

    records = compact.astype(object).where(pd.notna(compact), None).to_dict("records")
    target = DATA / "compact_prices_2026_27.json"
    target.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                "rows": len(records),
                "corrected_aliases": len(alias_code),
                "last_price_non_null": int(compact["last_price"].notna().sum()),
                "last_points_non_null": int(compact["last_points"].notna().sum()),
                "output": str(target),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
