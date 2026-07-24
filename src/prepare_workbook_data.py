#!/usr/bin/env python3
"""Collect model outputs into one JSON payload for artifact-tool authoring."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs" / "2026_27_fpl_pricing"


def source(name: str) -> Path:
    for path in [OUT / name, OUT / "archive" / "tables" / name, OUT / "archive" / "support" / name]:
        if path.exists():
            return path
    raise FileNotFoundError(name)


def records(path: Path):
    frame = pd.read_csv(path)
    frame = frame.replace({np.nan: None})
    return frame.to_dict(orient="records")


def main():
    payload = {
        "predictions": records(source("FPL_2026-27_initial_price_predictions.csv")),
        "features": records(source("current_feature_audit.csv")),
        "backtest": records(source("backtest_by_season.csv")),
        "oof": records(source("backtest_oof_predictions.csv")),
        "team_audit": records(source("roster_team_audit.csv")),
        "status_audit": records(source("history_status_audit.csv")),
        "price_changes": records(source("price_changes.csv")),
        "sources": records(source("sources.csv")),
        "quality_checks": json.loads(source("quality_checks.json").read_text(encoding="utf-8")),
        "metadata": json.loads(source("model_metadata.json").read_text(encoding="utf-8")),
    }
    (OUT / "workbook_data.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2, default=str), encoding="utf-8")


if __name__ == "__main__":
    main()
