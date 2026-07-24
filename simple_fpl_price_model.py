#!/usr/bin/env python3
"""A small, runnable FPL initial-price model using only pandas and NumPy.

The expensive data cleaning is intentionally separated from this script.  It
trains on ``training_feature_audit.csv`` and predicts
``current_feature_audit.csv``, both produced by the full audit pipeline.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys

import numpy as np
import pandas as pd


if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


ROOT = Path(__file__).resolve().parent
DEFAULT_DATA = ROOT / "outputs" / "2026_27_fpl_pricing"
DEFAULT_TABLES = DEFAULT_DATA / "archive" / "tables"


def default_input(name: str) -> Path:
    current = DEFAULT_DATA / name
    return current if current.exists() else DEFAULT_TABLES / name

CATEGORICAL_FEATURES = [
    "position",
    "team_tier",
    "history_status",
    "role_group",
]

NUMERIC_FEATURES = [
    "is_promoted_team",
    "transfer_flag",
    "age",
    "market_value_log",
    "market_value_pos_percentile",
    "market_value_team_percentile",
    "expected_minutes_proxy",
    "hist_total_points",
    "hist_minutes",
    "hist_goals_scored",
    "hist_assists",
    "hist_bonus",
    "hist_bps",
    "hist_ict_index",
    "last_total_points",
    "last_minutes",
    "lag_initial_price",
    "lag_end_price",
    "points_per_90",
    "attacking_returns_per_90",
    "seasons_history",
    "gap_years",
    "prior_dc_points",
]

PRICE_BOUNDS = {
    "GK": (4.0, 6.5),
    "DEF": (4.0, 8.0),
    "MID": (4.5, 15.0),
    "FWD": (4.5, 15.0),
}


class SmallWeightedRidge:
    """Weighted ridge regression with preprocessing kept visible and auditable."""

    def __init__(self, alpha: float = 12.0) -> None:
        self.alpha = float(alpha)
        self.numeric_medians: dict[str, float] = {}
        self.numeric_means: dict[str, float] = {}
        self.numeric_stds: dict[str, float] = {}
        self.categories: dict[str, list[str]] = {}
        self.coef_: np.ndarray | None = None

    def _fit_schema(self, frame: pd.DataFrame, weights: np.ndarray) -> None:
        for col in NUMERIC_FEATURES:
            values = pd.to_numeric(frame[col], errors="coerce")
            median = float(values.median()) if values.notna().any() else 0.0
            filled = values.fillna(median).to_numpy(float)
            mean = float(np.average(filled, weights=weights))
            variance = float(np.average((filled - mean) ** 2, weights=weights))
            self.numeric_medians[col] = median
            self.numeric_means[col] = mean
            self.numeric_stds[col] = max(variance**0.5, 1e-8)

        for col in CATEGORICAL_FEATURES:
            values = frame[col].fillna("MISSING").astype(str)
            self.categories[col] = sorted(values.unique().tolist())

    def _matrix(self, frame: pd.DataFrame) -> np.ndarray:
        parts = [np.ones((len(frame), 1), dtype=float)]

        numeric = []
        for col in NUMERIC_FEATURES:
            values = pd.to_numeric(frame[col], errors="coerce").fillna(
                self.numeric_medians[col]
            )
            numeric.append(
                ((values.to_numpy(float) - self.numeric_means[col]) / self.numeric_stds[col])[:, None]
            )
        parts.append(np.hstack(numeric))

        for col in CATEGORICAL_FEATURES:
            values = frame[col].fillna("MISSING").astype(str).to_numpy()
            categories = self.categories[col]
            parts.append(
                np.column_stack([(values == category).astype(float) for category in categories])
            )
        return np.hstack(parts)

    def fit(
        self, frame: pd.DataFrame, target: np.ndarray, sample_weight: np.ndarray
    ) -> "SmallWeightedRidge":
        weights = np.asarray(sample_weight, dtype=float)
        self._fit_schema(frame, weights)
        matrix = self._matrix(frame)
        sqrt_w = np.sqrt(weights)[:, None]
        weighted_x = matrix * sqrt_w
        weighted_y = np.asarray(target, dtype=float) * sqrt_w[:, 0]

        penalty = np.eye(matrix.shape[1]) * self.alpha
        penalty[0, 0] = 0.0  # Do not shrink the intercept.
        self.coef_ = np.linalg.solve(
            weighted_x.T @ weighted_x + penalty,
            weighted_x.T @ weighted_y,
        )
        return self

    def predict(self, frame: pd.DataFrame) -> np.ndarray:
        if self.coef_ is None:
            raise RuntimeError("The model must be fitted before prediction.")
        return self._matrix(frame) @ self.coef_


def sample_weights(frame: pd.DataFrame, latest_year: int, decay: float) -> np.ndarray:
    years_old = latest_year - pd.to_numeric(frame["target_year"]).to_numpy(int)
    return np.power(decay, years_old).astype(float)


def clamp_by_position(values: np.ndarray, positions: pd.Series) -> np.ndarray:
    result = np.asarray(values, dtype=float).copy()
    for index, position in enumerate(positions.astype(str)):
        floor, ceiling = PRICE_BOUNDS.get(position, (4.0, 15.0))
        result[index] = np.clip(result[index], floor, ceiling)
    return result


def fpl_style_price(expected_price: float) -> float:
    """Map a two-decimal expectation to the requested FPL .0/.5 convention."""
    price = round(float(expected_price) + 1e-12, 2)
    integer = np.floor(price)
    fraction = round(price - integer, 2)
    if fraction <= 0.29:
        return float(integer)
    if fraction <= 0.75:
        return float(integer + 0.5)
    return float(integer + 1.0)


def make_price_predictions(
    model: SmallWeightedRidge,
    frame: pd.DataFrame,
    dc_price_per_point: float,
) -> pd.DataFrame:
    base = model.predict(frame)
    dc_points = pd.to_numeric(frame.get("expected_dc_points", 0.0), errors="coerce").fillna(0.0)
    dc_adjustment = dc_points.to_numpy(float) * float(dc_price_per_point)
    expected = clamp_by_position(base + dc_adjustment, frame["position"])
    expected = np.round(expected, 2)
    style = np.array([fpl_style_price(value) for value in expected])

    return pd.DataFrame(
        {
            "ridge_base_price_gbp_m": np.round(base, 4),
            "dc_adjustment_gbp_m": np.round(dc_adjustment, 4),
            "expected_price_gbp_m": expected,
            "fpl_style_price_gbp_m": style,
        },
        index=frame.index,
    )


def rolling_backtest(
    training: pd.DataFrame,
    alpha: float,
    yearly_decay: float,
) -> pd.DataFrame:
    rows = []
    years = sorted(int(year) for year in training["target_year"].unique() if int(year) >= 2021)
    for target_year in years:
        train_fold = training[training["target_year"] < target_year].copy()
        test_fold = training[training["target_year"] == target_year].copy()
        if train_fold.empty or test_fold.empty:
            continue

        model = SmallWeightedRidge(alpha=alpha).fit(
            train_fold,
            train_fold["target_price"].to_numpy(float),
            sample_weights(train_fold, target_year - 1, yearly_decay),
        )
        prediction = clamp_by_position(model.predict(test_fold), test_fold["position"])
        prediction = np.round(prediction, 2)
        actual = test_fold["target_price"].to_numpy(float)
        errors = prediction - actual
        style = np.array([fpl_style_price(value) for value in prediction])
        rows.append(
            {
                "target_season": test_fold["target_season"].iloc[0],
                "n": len(test_fold),
                "mae_gbp_m": float(np.mean(np.abs(errors))),
                "rmse_gbp_m": float(np.sqrt(np.mean(errors**2))),
                "exact_fpl_tier": float(np.mean(style == actual)),
            }
        )
    return pd.DataFrame(rows)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--training",
        type=Path,
        default=default_input("training_feature_audit.csv"),
        help="Historical feature audit CSV.",
    )
    parser.add_argument(
        "--current",
        type=Path,
        default=default_input("current_feature_audit.csv"),
        help="Current-player feature audit CSV.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_TABLES / "simple_model_predictions.csv",
        help="Prediction CSV to create.",
    )
    parser.add_argument("--alpha", type=float, default=12.0, help="Ridge penalty strength.")
    parser.add_argument(
        "--yearly-decay",
        type=float,
        default=0.86,
        help="Weight applied for each year a training sample is older.",
    )
    parser.add_argument(
        "--dc-price-per-point",
        type=float,
        default=0.0042,
        help="Price adjustment in £m for one expected DC point.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    training = pd.read_csv(args.training)
    current = pd.read_csv(args.current)

    required = set(NUMERIC_FEATURES + CATEGORICAL_FEATURES + ["target_year", "target_price"])
    missing = sorted(required - set(training.columns))
    if missing:
        raise ValueError(f"Training CSV is missing columns: {missing}")
    missing = sorted(set(NUMERIC_FEATURES + CATEGORICAL_FEATURES) - set(current.columns))
    if missing:
        raise ValueError(f"Current CSV is missing columns: {missing}")

    backtest = rolling_backtest(training, args.alpha, args.yearly_decay)
    print("\nRolling time-series backtest")
    print(backtest.to_string(index=False, formatters={
        "mae_gbp_m": "{:.3f}".format,
        "rmse_gbp_m": "{:.3f}".format,
        "exact_fpl_tier": "{:.1%}".format,
    }))
    print(
        "\nWeighted mean: "
        f"MAE £{np.average(backtest.mae_gbp_m, weights=backtest.n):.3f}m, "
        f"RMSE £{np.sqrt(np.average(backtest.rmse_gbp_m**2, weights=backtest.n)):.3f}m"
    )

    latest_year = int(training["target_year"].max())
    model = SmallWeightedRidge(alpha=args.alpha).fit(
        training,
        training["target_price"].to_numpy(float),
        sample_weights(training, latest_year, args.yearly_decay),
    )
    prices = make_price_predictions(model, current, args.dc_price_per_point)

    identity_columns = [
        "roster_id",
        "team",
        "player",
        "position",
        "history_status",
        "role_group",
        "market_value_eur",
        "market_value_is_imputed",
        "expected_minutes_proxy",
        "expected_dc_points",
    ]
    output = pd.concat(
        [current[identity_columns].reset_index(drop=True), prices.reset_index(drop=True)],
        axis=1,
    )
    output["expected_price_gbp_m"] = output["expected_price_gbp_m"].map(lambda x: f"{x:.2f}")
    output["fpl_style_price_gbp_m"] = output["fpl_style_price_gbp_m"].map(lambda x: f"{x:.1f}")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    output.to_csv(args.output, index=False, encoding="utf-8-sig")
    print(f"\nCreated {args.output.resolve()} with {len(output)} players.")


if __name__ == "__main__":
    main()
