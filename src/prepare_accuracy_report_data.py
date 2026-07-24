from __future__ import annotations

import json
import math
import re
import unicodedata
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np
import pandas as pd
from openpyxl import load_workbook


ROOT = Path(__file__).resolve().parents[1]
COMPARISON = ROOT / "comparison"
OUTPUT = ROOT / "data" / "model_accuracy_report_data.json"
FPL_URL = "https://fantasy.premierleague.com/api/bootstrap-static/"


def normalize(value: object) -> str:
    text = "".join(
        char
        for char in unicodedata.normalize("NFKD", str(value or ""))
        if not unicodedata.combining(char)
    ).lower()
    return " ".join(re.findall(r"[a-z0-9]+", text))


def name_tokens(value: object) -> list[str]:
    return normalize(value).split()


def normalize_team(value: object) -> str:
    name = normalize(value)
    aliases = {
        "afc bournemouth": "bournemouth",
        "brighton hove albion": "brighton",
        "manchester city": "man city",
        "manchester united": "man utd",
        "newcastle united": "newcastle",
        "nottingham forest": "nott m forest",
        "tottenham hotspur": "spurs",
        "leeds united": "leeds",
    }
    return aliases.get(name, name)


def read_first_sheet(path: Path) -> pd.DataFrame:
    workbook = load_workbook(path, read_only=True, data_only=True)
    worksheet = workbook[workbook.sheetnames[0]]
    rows = list(worksheet.iter_rows(values_only=True))
    headers: list[str] = []
    for index, header in enumerate(rows[0]):
        headers.append(str(header).strip() if header is not None else f"_blank_{index}")
    return pd.DataFrame(rows[1:], columns=headers)


def load_models() -> dict[str, pd.DataFrame]:
    models = {
        "ChatGPT": read_first_sheet(COMPARISON / "chatgpt work.xlsx"),
        "Codex": read_first_sheet(COMPARISON / "codex.xlsx"),
        "DeepSeek": pd.read_csv(COMPARISON / "deepseek.csv"),
    }
    required = ["team", "player", "position", "expected_price1", "expected_price2"]
    for model_name, frame in models.items():
        missing = [column for column in required if column not in frame.columns]
        if missing:
            raise ValueError(f"{model_name} missing columns: {missing}")
        frame = frame[required].copy()
        frame["key"] = frame["team"].map(normalize_team) + "|" + frame["player"].map(normalize)
        if frame["key"].duplicated().any():
            raise ValueError(f"{model_name} contains duplicate player keys")
        models[model_name] = frame
    return models


def load_official() -> tuple[pd.DataFrame, dict]:
    with urllib.request.urlopen(FPL_URL, timeout=30) as response:
        api = json.load(response)
    teams = {team["id"]: team["name"] for team in api["teams"]}
    positions = {1: "GK", 2: "DEF", 3: "MID", 4: "FWD"}
    records = []
    for player in api["elements"]:
        records.append(
            {
                "official_id": player["id"],
                "code": player.get("code"),
                "official_team": teams[player["team"]],
                "official_position": positions[player["element_type"]],
                "web_name": player["web_name"],
                "full_name": (
                    f"{player.get('first_name') or ''} {player.get('second_name') or ''}"
                ).strip(),
                "actual_price": player["now_cost"] / 10,
            }
        )
    return pd.DataFrame(records), api


def match_official_players(
    official: pd.DataFrame, prediction_roster: pd.DataFrame
) -> pd.DataFrame:
    audit = pd.read_csv(
        ROOT
        / "outputs"
        / "2026_27_fpl_pricing"
        / "archive"
        / "tables"
        / "current_feature_audit.csv"
    )
    audit["key"] = audit["team"].map(normalize_team) + "|" + audit["player"].map(normalize)
    code_map = pd.to_numeric(
        audit.drop_duplicates("key").set_index("key")["fpl_code"], errors="coerce"
    ).to_dict()
    roster = prediction_roster.copy()
    roster["fpl_code"] = roster["key"].map(code_map)

    matched: list[dict] = []
    used_indices: set[int] = set()

    for official_player in official.itertuples():
        candidates = roster[roster["fpl_code"].eq(official_player.code)]
        method = "code"
        score = 1.0

        if len(candidates) != 1:
            official_names = {
                normalize(official_player.web_name),
                normalize(official_player.full_name),
            }
            candidates = roster[roster["player"].map(normalize).isin(official_names)]
            method = "exact_name"

        if len(candidates) != 1:
            candidates = roster.iloc[0:0]
            selected: tuple[float, int, bool] | None = None
            for require_same_team in (True, False):
                pool = roster
                if require_same_team:
                    pool = pool[
                        pool["team"].map(normalize_team).eq(
                            normalize_team(official_player.official_team)
                        )
                    ]
                scored: list[tuple[float, int]] = []
                official_full_tokens = set(name_tokens(official_player.full_name))
                official_web_tokens = set(name_tokens(official_player.web_name))
                for index, predicted in pool.iterrows():
                    predicted_tokens = set(name_tokens(predicted["player"]))
                    subset_match = (
                        len(predicted_tokens) >= 2
                        and (
                            predicted_tokens.issubset(official_full_tokens)
                            or (
                                len(official_full_tokens) >= 2
                                and official_full_tokens.issubset(predicted_tokens)
                            )
                        )
                    ) or (
                        len(predicted_tokens) >= 1
                        and predicted_tokens == official_web_tokens
                    )
                    predicted_parts = name_tokens(predicted["player"])
                    official_parts = name_tokens(official_player.full_name)
                    same_ends = bool(
                        predicted_parts
                        and official_parts
                        and predicted_parts[0] == official_parts[0]
                        and predicted_parts[-1] == official_parts[-1]
                    )
                    if subset_match or same_ends:
                        similarity = max(
                            SequenceMatcher(
                                None,
                                normalize(predicted["player"]),
                                normalize(official_player.full_name),
                            ).ratio(),
                            SequenceMatcher(
                                None,
                                normalize(predicted["player"]),
                                normalize(official_player.web_name),
                            ).ratio(),
                        )
                        if predicted["position"] == official_player.official_position:
                            similarity += 0.03
                        scored.append((similarity, index))
                scored.sort(reverse=True)
                threshold = 0.45 if require_same_team else 0.70
                if (
                    scored
                    and scored[0][0] >= threshold
                    and (len(scored) == 1 or scored[0][0] - scored[1][0] >= 0.03)
                ):
                    selected = (scored[0][0], scored[0][1], require_same_team)
                    break
            if selected:
                score, index, same_team = selected
                candidates = roster.loc[[index]]
                method = "token_same_team" if same_team else "token_global"

        if len(candidates) != 1:
            fuzzy: list[tuple[float, int]] = []
            same_team_pool = roster[
                roster["team"].map(normalize_team).eq(
                    normalize_team(official_player.official_team)
                )
            ]
            for index, predicted in same_team_pool.iterrows():
                similarity = max(
                    SequenceMatcher(
                        None,
                        normalize(predicted["player"]),
                        normalize(official_player.full_name),
                    ).ratio(),
                    SequenceMatcher(
                        None,
                        normalize(predicted["player"]),
                        normalize(official_player.web_name),
                    ).ratio(),
                )
                if predicted["position"] == official_player.official_position:
                    similarity += 0.03
                fuzzy.append((similarity, index))
            fuzzy.sort(reverse=True)
            if (
                fuzzy
                and fuzzy[0][0] >= 0.76
                and (len(fuzzy) == 1 or fuzzy[0][0] - fuzzy[1][0] >= 0.08)
            ):
                score, index = fuzzy[0]
                candidates = roster.loc[[index]]
                method = "fuzzy_name"

        if len(candidates) != 1:
            continue

        index = int(candidates.index[0])
        if index in used_indices:
            continue
        used_indices.add(index)
        predicted = roster.loc[index]
        matched.append(
            {
                **official_player._asdict(),
                "prediction_key": predicted["key"],
                "predicted_team": predicted["team"],
                "predicted_player": predicted["player"],
                "predicted_position": predicted["position"],
                "match_method": method,
                "match_score": score,
            }
        )

    return pd.DataFrame(matched)


def two_sided_sign_test(wins: int, losses: int) -> float:
    non_ties = wins + losses
    smaller = min(wins, losses)
    if non_ties == 0:
        return 1.0
    tail = sum(math.comb(non_ties, index) for index in range(smaller + 1))
    return min(1.0, 2 * tail / (2**non_ties))


def main() -> None:
    models = load_models()
    official, api = load_official()
    base = models["ChatGPT"][["team", "player", "position", "key"]].copy()
    matched = match_official_players(official, base)

    model_metrics: list[dict] = []
    error_series: dict[str, np.ndarray] = {}
    model_prices: dict[str, pd.Series] = {}

    for model_name, predictions in models.items():
        evaluated = matched.merge(
            predictions[["key", "expected_price1", "expected_price2"]],
            left_on="prediction_key",
            right_on="key",
            how="left",
            validate="one_to_one",
        )
        expected1 = pd.to_numeric(evaluated["expected_price1"], errors="raise")
        expected2 = pd.to_numeric(evaluated["expected_price2"], errors="raise")
        actual = evaluated["actual_price"]
        continuous_error = expected1 - actual
        tier_error = expected2 - actual
        absolute_tier_error = tier_error.abs()
        error_series[model_name] = absolute_tier_error.to_numpy()
        model_prices[model_name] = expected2

        bins = {
            "exact": int(np.isclose(absolute_tier_error, 0).sum()),
            "half": int(np.isclose(absolute_tier_error, 0.5).sum()),
            "one": int(np.isclose(absolute_tier_error, 1.0).sum()),
            "more": int((absolute_tier_error > 1.000001).sum()),
        }
        by_position = {}
        for position, group in evaluated.assign(
            absolute_error=absolute_tier_error
        ).groupby("official_position"):
            by_position[position] = {
                "n": int(len(group)),
                "mae": round(float(group["absolute_error"].mean()), 4),
                "exact_rate": round(
                    float(np.isclose(group["absolute_error"], 0).mean()), 4
                ),
            }

        model_metrics.append(
            {
                "model": model_name,
                "n": int(len(evaluated)),
                "mae_continuous": round(float(continuous_error.abs().mean()), 4),
                "rmse_continuous": round(
                    float(np.sqrt(np.mean(continuous_error**2))), 4
                ),
                "mae_tier": round(float(absolute_tier_error.mean()), 4),
                "rmse_tier": round(float(np.sqrt(np.mean(tier_error**2))), 4),
                "bias_tier": round(float(tier_error.mean()), 4),
                "exact_rate": round(
                    float(np.isclose(absolute_tier_error, 0).mean()), 4
                ),
                "within_half_rate": round(
                    float((absolute_tier_error <= 0.500001).mean()), 4
                ),
                "within_one_rate": round(
                    float((absolute_tier_error <= 1.000001).mean()), 4
                ),
                "bins": bins,
                "positions": by_position,
            }
        )

    chatgpt_error = error_series["ChatGPT"]
    codex_error = error_series["Codex"]
    wins = int((chatgpt_error < codex_error).sum())
    ties = int((chatgpt_error == codex_error).sum())
    losses = int((chatgpt_error > codex_error).sum())

    first_event = api["events"][0]
    payload = {
        "source_url": FPL_URL,
        "generated_date": "2026-07-24",
        "official_players": int(len(official)),
        "matched_players": int(len(matched)),
        "coverage_rate": round(float(len(matched) / len(official)), 4),
        "gw1_deadline": first_event["deadline_time"],
        "season_started": bool(first_event["finished"]),
        "models": sorted(model_metrics, key=lambda item: item["mae_tier"]),
        "paired_chatgpt_codex": {
            "chatgpt_wins": wins,
            "ties": ties,
            "codex_wins": losses,
            "non_ties": wins + losses,
            "sign_test_p_value": round(two_sided_sign_test(wins, losses), 4),
            "mae_difference_chatgpt_minus_codex": round(
                float(chatgpt_error.mean() - codex_error.mean()), 4
            ),
        },
    }
    OUTPUT.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
