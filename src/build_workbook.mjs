import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replaceAll("\\", "/");
const outDir = `${root}/outputs/2026_27_fpl_pricing`;
const payloadCandidates = [`${outDir}/workbook_data.json`, `${outDir}/archive/support/workbook_data.json`];
let payloadPath;
for (const candidate of payloadCandidates) {
  try { await fs.access(candidate); payloadPath = candidate; break; } catch {}
}
if (!payloadPath) throw new Error("workbook_data.json was not found");
const payload = JSON.parse(await fs.readFile(payloadPath, "utf8"));
const qaNoCharts = process.env.QA_NO_CHARTS === "1";

const COLORS = {
  purple: "#37003C",
  purple2: "#5B2A63",
  green: "#00FF87",
  cyan: "#05F0FF",
  pink: "#E90052",
  ink: "#1F2937",
  gray: "#6B7280",
  light: "#F5F3F7",
  paleGreen: "#E8FFF3",
  paleYellow: "#FFF7D6",
  white: "#FFFFFF",
  line: "#DED7E1",
};

const wb = Workbook.create();
wb.comments.setSelf({ displayName: "User" });

const sheets = {};
for (const name of ["Dashboard", "Predictions", "Feature Audit", "Backtest", "Roster Audit", "Price Changes", "Assumptions", "Method", "Sources"]) {
  sheets[name] = wb.worksheets.add(name);
  sheets[name].showGridLines = false;
}

function title(sheet, range, text, subtitle = null) {
  sheet.getRange(range).merge();
  const anchor = range.split(":")[0];
  sheet.getRange(anchor).values = [[text]];
  sheet.getRange(range).format = {
    fill: COLORS.purple,
    font: { bold: true, color: COLORS.white, size: 18 },
    verticalAlignment: "center",
    rowHeight: 34,
  };
  if (subtitle) {
    const [startCol, rowText] = anchor.match(/([A-Z]+)(\d+)/).slice(1);
    const nextRow = Number(rowText) + 2;
    const endCol = range.split(":")[1].match(/[A-Z]+/)[0];
    sheet.getRange(`${startCol}${nextRow}:${endCol}${nextRow}`).merge();
    sheet.getRange(`${startCol}${nextRow}`).values = [[subtitle]];
    sheet.getRange(`${startCol}${nextRow}:${endCol}${nextRow}`).format = {
      fill: COLORS.light,
      font: { color: COLORS.gray, italic: true, size: 10 },
      wrapText: true,
      rowHeight: 26,
    };
  }
}

function header(range) {
  range.format = {
    fill: COLORS.purple,
    font: { bold: true, color: COLORS.white },
    verticalAlignment: "center",
    wrapText: true,
    rowHeight: 30,
    borders: { bottom: { style: "medium", color: COLORS.green } },
  };
}

function section(range) {
  range.format = {
    fill: COLORS.green,
    font: { bold: true, color: COLORS.purple },
    borders: { bottom: { style: "thin", color: COLORS.purple } },
  };
}

function outline(range) {
  range.format.borders = {
    top: { style: "thin", color: COLORS.line },
    bottom: { style: "thin", color: COLORS.line },
    left: { style: "thin", color: COLORS.line },
    right: { style: "thin", color: COLORS.line },
    insideHorizontal: { style: "thin", color: "#EEE9F0" },
  };
}

function addTable(sheet, range, name) {
  const table = sheet.tables.add(range, true, name);
  table.style = "TableStyleMedium4";
  table.showBandedRows = true;
  table.showFilterButton = true;
  return table;
}

function setColumnWidths(sheet, specs) {
  for (const [column, width] of Object.entries(specs)) {
    sheet.getRange(`${column}:${column}`).format.columnWidth = width;
  }
}

function safeNumber(value, fallback = null) {
  if (value === null || value === undefined || value === "" || Number.isNaN(Number(value))) return fallback;
  return Number(value);
}

// ---------------- Assumptions ----------------
{
  const s = sheets["Assumptions"];
  title(s, "A1:H2", "Model assumptions and visible calculation rules", "Blue-font cells are model/source inputs; black-font cells are formula outputs in Predictions.");
  s.getRange("A5:C5").values = [["FPL position", "Minimum £m", "Maximum £m"]];
  header(s.getRange("A5:C5"));
  s.getRange("A6:C9").values = [["GK", 4.0, 6.5], ["DEF", 4.0, 8.0], ["MID", 4.5, 15.0], ["FWD", 4.5, 15.0]];
  s.getRange("B6:C9").format.numberFormat = '"£"0.0';
  outline(s.getRange("A5:C9"));

  s.getRange("E5:F5").values = [["Model setting", "Value"]];
  header(s.getRange("E5:F5"));
  s.getRange("E6:F10").values = [
    ["Ridge ensemble weight", payload.metadata.backtest.ridge_weight],
    ["Random-tree ensemble weight", payload.metadata.backtest.trees_weight],
    ["Training sample yearly decay", payload.metadata.training_recency_decay],
    ["FPL-history gap decay", payload.metadata.gap_decay],
    ["DC price sustainability factor", 0.70],
  ];
  s.getRange("F6:F10").format.numberFormat = "0.000";
  s.getRange("F6:F10").format.font = { color: "#0057B8" };
  outline(s.getRange("E5:F10"));

  s.getRange("A12:C12").values = [["Lookback rank", "Raw season weight", "Meaning"]];
  header(s.getRange("A12:C12"));
  s.getRange("A13:C16").values = [
    [1, 1.00, "Most recent FPL season"],
    [2, 0.60, "Second most recent"],
    [3, 0.36, "Third most recent"],
    [4, 0.22, "Fourth most recent"],
  ];
  s.getRange("B13:B16").format.numberFormat = "0.00";
  outline(s.getRange("A12:C16"));

  s.getRange("E12:H12").values = [["DC role", "Default points/90", "Environment", "Factor"]];
  header(s.getRange("E12:H12"));
  s.getRange("E13:H22").values = [
    ["CB", 0.98, "Promoted CB/DM/CM", 1.10],
    ["FB/WB", 0.42, "Big 6 CB/DM/CM", 0.88],
    ["DEF other", 0.62, "Non-Big6 to Big6 defensive role", 0.84],
    ["DM", 1.10, "Actual/role blend: actual", 0.72],
    ["CM", 0.78, "Actual/role blend: prior", 0.28],
    ["AM", 0.30, "GK", 0.00],
    ["Winger", 0.20, "", null],
    ["Mid other", 0.48, "", null],
    ["Second striker", 0.18, "", null],
    ["Striker", 0.12, "", null],
  ];
  s.getRange("F13:F22").format.numberFormat = "0.00";
  s.getRange("H13:H22").format.numberFormat = "0.00";
  outline(s.getRange("E12:H22"));

  s.getRange("A19:C19").values = [["Expected-price fractional part", "FPL-style output", "Example"]];
  header(s.getRange("A19:C19"));
  s.getRange("A20:C22").values = [
    ["0.00–0.29", "Integer", "£7.29m → £7.0m"],
    ["0.30–0.75", ".5", "£7.30m → £7.5m"],
    ["0.76–0.99", "Next integer", "£7.76m → £8.0m"],
  ];
  outline(s.getRange("A19:C22"));

  s.getRange("A25:H25").merge();
  s.getRange("A25").values = [["Audit note"]];
  section(s.getRange("A25:H25"));
  s.getRange("A26:H29").merge();
  s.getRange("A26").values = [["Expected price in Predictions is a live worksheet formula: ROUND(clamp(model base + DC adjustment, position bounds), 2). The style price is calculated only after that rounding. Change an assumption above to trace the price impact. This remains a pre-release estimate, not an official FPL price."]];
  s.getRange("A26:H29").format = { fill: COLORS.paleYellow, wrapText: true, verticalAlignment: "top", font: { color: COLORS.ink } };
  wb.comments.addThread({ cell: s.getRange("F8") }, "Training rows from earlier target seasons receive 0.86 times the weight of the following season.");
  setColumnWidths(s, { A: 22, B: 16, C: 30, D: 3, E: 30, F: 18, G: 34, H: 14 });
  s.freezePanes.freezeRows(4);
}

// ---------------- Predictions ----------------
{
  const s = sheets["Predictions"];
  const cols = [
    "roster_id", "team", "player", "position", "position_source", "position_override_reason",
    "detailed_position", "role_group", "history_status", "previous_team", "team_tier", "transfer_flag",
    "age", "market_value_eur", "market_value_is_imputed", "expected_minutes_proxy", "prior_dc_points",
    "expected_dc_points", "model_base_price", "dc_price_adjustment_gbp_m", "expected_price_formula",
    "fpl_style_formula", "lag_initial_price", "change_formula", "prediction_confidence",
    "fpl_history_match_method", "tm_match_method", "market_value_source_url", "dc_method",
    "is_pre_release_prediction", "as_of_date"
  ];
  const labels = [
    "Roster ID", "Team", "Player", "FPL Pos", "Position source", "Position override reason",
    "Detailed role", "Role group", "History status", "Previous PL team", "Team tier", "Transferred?",
    "Age", "Market value (€)", "MV imputed?", "Expected minutes", "Prior DC pts",
    "Expected DC pts", "Model base £m", "DC adjustment £m", "Expected price £m",
    "FPL-style £m", "Last initial £m", "Change £m", "Confidence",
    "FPL history match", "Market-value match", "Market-value source", "DC method",
    "Pre-release?", "As-of date"
  ];
  s.getRange("A1:AE1").values = [labels];
  header(s.getRange("A1:AE1"));
  const rows = payload.predictions.map((p) => [
    safeNumber(p.roster_id), p.team, p.player, p.position, p.position_source, p.position_override_reason,
    p.detailed_position, p.role_group, p.history_status, p.previous_team, p.team_tier, safeNumber(p.transfer_flag, 0),
    safeNumber(p.age), safeNumber(p.market_value_eur), safeNumber(p.market_value_is_imputed, 0), safeNumber(p.expected_minutes_proxy),
    safeNumber(p.prior_dc_points, 0), safeNumber(p.expected_dc_points, 0), safeNumber(p.model_base_price),
    safeNumber(p.dc_price_adjustment_gbp_m, 0), null, null, safeNumber(p.lag_initial_price), null,
    p.prediction_confidence, p.fpl_history_match_method, p.tm_match_method, p.market_value_source_url, p.dc_method,
    Boolean(p.is_pre_release_prediction), p.as_of_date
  ]);
  s.getRange(`A2:AE${rows.length + 1}`).values = rows;
  const end = rows.length + 1;
  s.getRange("U2").formulas = [["=ROUND(MAX(VLOOKUP(D2,'Assumptions'!$A$6:$C$9,2,FALSE),MIN(VLOOKUP(D2,'Assumptions'!$A$6:$C$9,3,FALSE),S2+T2)),2)"]];
  s.getRange(`U2:U${end}`).fillDown();
  s.getRange("V2").formulas = [["=IF(MOD(U2,1)<=0.29,INT(U2),IF(MOD(U2,1)<=0.75,INT(U2)+0.5,INT(U2)+1))"]];
  s.getRange(`V2:V${end}`).fillDown();
  s.getRange("X2").formulas = [["=IF(W2=\"\",\"\",U2-W2)"]];
  s.getRange(`X2:X${end}`).fillDown();
  s.getRange(`M2:M${end}`).format.numberFormat = "0.0";
  s.getRange(`N2:N${end}`).format.numberFormat = '€#,##0';
  s.getRange(`P2:R${end}`).format.numberFormat = "0.00";
  s.getRange(`S2:U${end}`).format.numberFormat = '"£"0.00';
  s.getRange(`V2:X${end}`).format.numberFormat = '"£"0.0';
  s.getRange(`A2:T${end}`).format.font = { color: "#0057B8" };
  s.getRange(`U2:V${end}`).format.font = { color: COLORS.ink, bold: true };
  s.getRange(`X2:X${end}`).format.font = { color: COLORS.ink };
  s.getRange(`U2:U${end}`).conditionalFormats.add("colorScale", { colors: ["#F4F1F5", "#B6F9D6", COLORS.green], thresholds: ["min", "50%", "max"] });
  s.getRange(`O2:O${end}`).conditionalFormats.add("cellIs", { operator: "equal", formula: 1, format: { fill: COLORS.paleYellow, font: { color: "#8A5A00" } } });
  s.getRange(`Y2:Y${end}`).conditionalFormats.add("containsText", { text: "high", format: { fill: COLORS.paleGreen, font: { color: "#006B3C", bold: true } } });
  s.getRange(`Y2:Y${end}`).conditionalFormats.add("containsText", { text: "low", format: { fill: "#FFE5EC", font: { color: COLORS.pink } } });
  addTable(s, `A1:AE${end}`, "PredictionsTable");
  s.freezePanes.freezeRows(1);
  s.freezePanes.freezeColumns(3);
  setColumnWidths(s, { A: 10, B: 22, C: 24, D: 9, E: 24, F: 34, G: 20, H: 16, I: 22, J: 20, K: 12, L: 12, M: 9, N: 17, O: 12, P: 17, Q: 13, R: 15, S: 15, T: 16, U: 17, V: 14, W: 14, X: 12, Y: 12, Z: 20, AA: 34, AB: 45, AC: 50, AD: 12, AE: 14 });
  wb.comments.addThread({ cell: s.getRange("U1") }, "Formula output: model base plus DC adjustment, clamped by position bounds on Assumptions and rounded to two decimals.");
  wb.comments.addThread({ cell: s.getRange("V1") }, "Formula output: mapping is applied only after U has been rounded to two decimals.");
  wb.comments.addThread({ cell: s.getRange("R1") }, "All non-goalkeepers receive a DC expectation; goalkeepers are forced to zero.");
}

// ---------------- Feature Audit ----------------
{
  const s = sheets["Feature Audit"];
  const keys = [
    "roster_id", "team", "player", "position", "role_group", "history_status", "previous_team", "fpl_code",
    "last_history_year", "gap_years", "seasons_history", "recency_decay", "lag_initial_price", "lag_end_price",
    "hist_total_points", "hist_minutes", "hist_goals_scored", "hist_assists", "hist_clean_sheets", "hist_bonus",
    "hist_bps", "hist_creativity", "hist_influence", "hist_threat", "hist_ict_index", "hist_expected_goals",
    "hist_expected_assists", "age", "market_value_eur", "market_value_pos_percentile", "market_value_team_percentile",
    "expected_minutes_proxy", "prior_dc_points", "prior_dc_per90", "expected_dc_points", "dc_points_per90_assumption",
    "tm_match_method", "fpl_history_match_method"
  ];
  s.getRange(`A1:AL1`).values = [keys];
  header(s.getRange("A1:AL1"));
  const rows = payload.features.map((r) => keys.map((k) => {
    const v = r[k];
    return typeof v === "number" ? v : (v ?? null);
  }));
  s.getRange(`A2:AL${rows.length + 1}`).values = rows;
  addTable(s, `A1:AL${rows.length + 1}`, "FeatureAuditTable");
  s.getRange(`M2:N${rows.length + 1}`).format.numberFormat = '"£"0.0';
  s.getRange(`AC2:AC${rows.length + 1}`).format.numberFormat = '€#,##0';
  s.getRange(`A2:AL${rows.length + 1}`).format.font = { color: "#0057B8" };
  s.freezePanes.freezeRows(1);
  s.freezePanes.freezeColumns(3);
  setColumnWidths(s, { A: 10, B: 22, C: 24, D: 9, E: 16, F: 22, G: 20, H: 12, I: 12, J: 10, K: 12, L: 12, M: 14, N: 14, O: 16, P: 14, Q: 14, R: 12, S: 14, T: 12, U: 12, V: 14, W: 14, X: 12, Y: 12, Z: 14, AA: 14, AB: 10, AC: 16, AD: 14, AE: 14, AF: 16, AG: 14, AH: 14, AI: 16, AJ: 16, AK: 34, AL: 24 });
}

// ---------------- Backtest ----------------
{
  const s = sheets["Backtest"];
  const bt = payload.metadata.backtest;
  title(s, "A1:Q2", "Rolling time-series validation", "Each target season is predicted only from earlier target seasons; no random train/test shuffle is used.");
  const cards = [
    ["OOF players", bt.oof_n], ["Ensemble MAE (£m)", bt.oof_mae], ["Ensemble RMSE (£m)", bt.oof_rmse],
    ["Exact 0.5 tier", bt.oof_exact_tier_accuracy], ["New-player MAE (£m)", bt.oof_new_player_mae], ["Promoted-context MAE (£m)", bt.oof_promoted_mae]
  ];
  for (let i = 0; i < cards.length; i++) {
    const col = 1 + i * 2;
    const cell = s.getCell(4, col);
    const valCell = s.getCell(5, col);
    cell.values = [[cards[i][0]]];
    valCell.values = [[cards[i][1]]];
    s.getRangeByIndexes(4, col, 1, 2).merge();
    s.getRangeByIndexes(5, col, 2, 2).merge();
    s.getRangeByIndexes(4, col, 3, 2).format = { fill: i % 2 ? COLORS.paleGreen : COLORS.light, font: { color: COLORS.purple, bold: true }, horizontalAlignment: "center", verticalAlignment: "center", wrapText: true, borders: { preset: "outline", style: "thin", color: COLORS.line } };
    s.getRangeByIndexes(4, col, 1, 2).format.font = { color: COLORS.purple, bold: true, size: 9 };
    s.getRangeByIndexes(5, col, 2, 2).format.font = { color: COLORS.purple, bold: true, size: 13 };
  }
  s.getRange("D6:D7").format.numberFormat = '"£"0.000';
  s.getRange("F6:F7").format.numberFormat = '"£"0.000';
  s.getRange("H6:H7").format.numberFormat = "0.0%";
  s.getRange("J6:J7").format.numberFormat = '"£"0.000';
  s.getRange("L6:L7").format.numberFormat = '"£"0.000';

  const labels = ["Target season", "N", "Ridge MAE", "Ridge RMSE", "Trees MAE", "Trees RMSE", "Ensemble MAE", "Ensemble RMSE", "Exact tier"];
  s.getRange("A10:I10").values = [labels];
  header(s.getRange("A10:I10"));
  const rows = payload.backtest.map((r) => [r.target_season, r.n, r.ridge_mae, r.ridge_rmse, r.trees_mae, r.trees_rmse, r.ensemble_mae, r.ensemble_rmse, r.exact_tier_accuracy]);
  s.getRange(`A11:I${10 + rows.length}`).values = rows;
  s.getRange(`C11:H${10 + rows.length}`).format.numberFormat = '"£"0.000';
  s.getRange(`I11:I${10 + rows.length}`).format.numberFormat = "0.0%";
  addTable(s, `A10:I${10 + rows.length}`, "BacktestSeasonTable");

  const byStatus = {};
  for (const row of payload.oof) {
    const key = row.history_status;
    if (!byStatus[key]) byStatus[key] = [];
    byStatus[key].push(Number(row.abs_error));
  }
  const statusRows = Object.entries(byStatus).sort((a, b) => b[1].length - a[1].length).map(([k, vals]) => [k, vals.length, vals.reduce((a, b) => a + b, 0) / vals.length]);
  s.getRange("A20:C20").values = [["History status", "OOF N", "OOF MAE £m"]];
  header(s.getRange("A20:C20"));
  s.getRange(`A21:C${20 + statusRows.length}`).values = statusRows;
  s.getRange(`C21:C${20 + statusRows.length}`).format.numberFormat = '"£"0.000';
  addTable(s, `A20:C${20 + statusRows.length}`, "BacktestStatusTable");

  s.getRange("K10:L10").values = [["Target season", "Ensemble MAE £m"]];
  header(s.getRange("K10:L10"));
  for (let i = 0; i < rows.length; i++) {
    const sourceRow = 11 + i;
    s.getRange(`K${sourceRow}:L${sourceRow}`).formulas = [[`=A${sourceRow}`, `=G${sourceRow}`]];
  }
  s.getRange(`L11:L${10 + rows.length}`).format.numberFormat = '"£"0.000';
  if (!qaNoCharts) {
    const chart = s.charts.add("line", s.getRange(`K10:L${10 + rows.length}`));
    chart.titleText = "Out-of-sample MAE by target season (£m)";
    chart.hasLegend = false;
    chart.setPosition("K17", "Q27");
    chart.yAxis = { numberFormatCode: '"£"0.00' };
  }
  setColumnWidths(s, { A: 23, B: 10, C: 15, D: 15, E: 15, F: 15, G: 16, H: 16, I: 14, J: 3, K: 14, L: 14, M: 14, N: 14, O: 14, P: 14, Q: 14 });
}

// ---------------- Roster Audit ----------------
{
  const s = sheets["Roster Audit"];
  title(s, "A1:Q2", "Roster, coverage, and quality audit", "Team counts and model outputs reconcile directly to the Predictions sheet.");
  s.getRange("A5:E5").values = [["Team", "Players", "Goalkeepers", "Avg expected £m", "Avg expected DC"]];
  header(s.getRange("A5:E5"));
  const teams = payload.team_audit.map((r) => r.team).sort();
  s.getRange(`A6:A${5 + teams.length}`).values = teams.map((x) => [x]);
  for (let i = 0; i < teams.length; i++) {
    const row = 6 + i;
    s.getRange(`B${row}:E${row}`).formulas = [[
      `=COUNTIF('Predictions'!$B$2:$B$591,A${row})`,
      `=COUNTIFS('Predictions'!$B$2:$B$591,A${row},'Predictions'!$D$2:$D$591,"GK")`,
      `=AVERAGEIF('Predictions'!$B$2:$B$591,A${row},'Predictions'!$U$2:$U$591)`,
      `=AVERAGEIF('Predictions'!$B$2:$B$591,A${row},'Predictions'!$R$2:$R$591)`,
    ]];
  }
  s.getRange(`D6:D${5 + teams.length}`).format.numberFormat = '"£"0.00';
  s.getRange(`E6:E${5 + teams.length}`).format.numberFormat = "0.00";
  addTable(s, `A5:E${5 + teams.length}`, "TeamAuditTable");

  s.getRange("H5:K5").values = [["History status", "Players", "Avg £m", "Avg DC"]];
  header(s.getRange("H5:K5"));
  const statuses = payload.status_audit.map((r) => r.history_status);
  s.getRange(`H6:H${5 + statuses.length}`).values = statuses.map((x) => [x]);
  for (let i = 0; i < statuses.length; i++) {
    const row = 6 + i;
    s.getRange(`I${row}:K${row}`).formulas = [[
      `=COUNTIF('Predictions'!$I$2:$I$591,H${row})`,
      `=AVERAGEIF('Predictions'!$I$2:$I$591,H${row},'Predictions'!$U$2:$U$591)`,
      `=AVERAGEIF('Predictions'!$I$2:$I$591,H${row},'Predictions'!$R$2:$R$591)`,
    ]];
  }
  s.getRange(`J6:J${5 + statuses.length}`).format.numberFormat = '"£"0.00';
  s.getRange(`K6:K${5 + statuses.length}`).format.numberFormat = "0.00";
  addTable(s, `H5:K${5 + statuses.length}`, "StatusAuditTable");

  const qcEntries = Object.entries(payload.quality_checks);
  s.getRange("A29:C29").values = [["Quality check", "Value", "Assessment"]];
  header(s.getRange("A29:C29"));
  const qcRows = qcEntries.map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v, k === "all_core_checks_pass" ? (v ? "PASS" : "FAIL") : "Reviewed"]);
  s.getRange(`A30:C${29 + qcRows.length}`).values = qcRows;
  s.getRange(`C30:C${29 + qcRows.length}`).conditionalFormats.add("containsText", { text: "PASS", format: { fill: COLORS.paleGreen, font: { color: "#006B3C", bold: true } } });
  s.getRange(`C30:C${29 + qcRows.length}`).conditionalFormats.add("containsText", { text: "FAIL", format: { fill: "#FFE5EC", font: { color: COLORS.pink, bold: true } } });
  addTable(s, `A29:C${29 + qcRows.length}`, "QualityChecksTable");

  const overrides = payload.predictions.filter((p) => p.position_override_reason);
  s.getRange("H14:L14").values = [["Team", "Player", "Corrected pos", "Source", "Reason"]];
  header(s.getRange("H14:L14"));
  if (overrides.length) {
    s.getRange(`H15:L${14 + overrides.length}`).values = overrides.map((p) => [p.team, p.player, p.position, p.position_source, p.position_override_reason]);
    addTable(s, `H14:L${14 + overrides.length}`, "PositionOverridesTable");
  }
  setColumnWidths(s, { A: 28, B: 12, C: 16, D: 18, E: 18, F: 3, G: 3, H: 24, I: 12, J: 14, K: 14, L: 48, M: 12, N: 12, O: 12, P: 12, Q: 12 });
  s.freezePanes.freezeRows(5);
}

// ---------------- Price Changes ----------------
{
  const s = sheets["Price Changes"];
  title(s, "A1:U2", "Projected price changes versus last FPL initial price", "Only players with a prior FPL initial price are included. Expected price and change are live links to Predictions.");
  const labels = ["Roster ID", "Team", "Player", "Pos", "Last initial £m", "Expected £m", "Change £m", "Prior DC", "Expected DC"];
  s.getRange("A5:I5").values = [labels];
  header(s.getRange("A5:I5"));
  const changes = payload.price_changes;
  s.getRange(`A6:E${5 + changes.length}`).values = changes.map((r) => [safeNumber(r.roster_id), r.team, r.player, r.position, safeNumber(r.lag_initial_price)]);
  s.getRange(`H6:I${5 + changes.length}`).values = changes.map((r) => [safeNumber(r.prior_dc_points, 0), safeNumber(r.expected_dc_points, 0)]);
  for (let i = 0; i < changes.length; i++) {
    const row = 6 + i;
    s.getRange(`F${row}:G${row}`).formulas = [[
      `=INDEX('Predictions'!$U$2:$U$591,MATCH(A${row},'Predictions'!$A$2:$A$591,0))`,
      `=F${row}-E${row}`,
    ]];
  }
  s.getRange(`E6:G${5 + changes.length}`).format.numberFormat = '"£"0.00';
  s.getRange(`H6:I${5 + changes.length}`).format.numberFormat = "0.00";
  s.getRange(`G6:G${5 + changes.length}`).conditionalFormats.add("colorScale", { colors: [COLORS.pink, COLORS.white, COLORS.green], thresholds: ["min", 0, "max"] });
  addTable(s, `A5:I${5 + changes.length}`, "PriceChangesTable");

  s.getRange("K5:L5").values = [["Player (team)", "Change £m"]];
  header(s.getRange("K5:L5"));
  for (let i = 0; i < Math.min(20, changes.length); i++) {
    const sourceRow = 6 + i;
    const row = 6 + i;
    s.getRange(`K${row}:L${row}`).formulas = [[`=C${sourceRow}&" ("&B${sourceRow}&")"`, `=G${sourceRow}`]];
  }
  s.getRange("L6:L25").format.numberFormat = '"£"0.00';
  if (!qaNoCharts) {
    const chart = s.charts.add("bar", s.getRange("K5:L25"));
    chart.title = "Largest projected increases (£m)";
    chart.hasLegend = false;
    chart.setPosition("N5", "U25");
    chart.yAxis = { numberFormatCode: '"£"0.0' };
  }
  setColumnWidths(s, { A: 10, B: 22, C: 24, D: 9, E: 15, F: 15, G: 14, H: 12, I: 14, J: 3, K: 34, L: 14, M: 3, N: 12, O: 12, P: 12, Q: 12, R: 12, S: 12, T: 12, U: 12 });
  s.freezePanes.freezeRows(5);
}

// ---------------- Method ----------------
{
  const s = sheets["Method"];
  title(s, "A1:H2", "Model method, interpretation, and limitations", "The workbook is an audit companion to the reproducible Python pipeline.");
  const sections = [
    ["A5:H5", "1. Target and validation"],
    ["A11:H11", "2. Historical weighting and features"],
    ["A18:H18", "3. New players and promoted teams"],
    ["A25:H25", "4. Defensive contributions"],
    ["A33:H33", "5. Important limitations"],
  ];
  for (const [range, text] of sections) {
    s.getRange(range).merge(); s.getRange(range.split(":")[0]).values = [[text]]; section(s.getRange(range));
  }
  const blocks = [
    ["A6:H9", "Labels are official GW1 initial prices for 2017/18–2025/26. Rolling validation predicts 2021/22–2025/26 using only earlier target seasons. The conditional-mean model blends recency-weighted ridge regression and an extremely-randomised regression-tree ensemble; weights are set from rolling OOF RMSE."],
    ["A12:H16", "Up to four prior FPL seasons are combined with raw weights 1.00, 0.60, 0.36 and 0.22. An additional 0.72^gap decay handles old Premier League history. Inputs cover price history, minutes, scoring composition, bonus/BPS, ICT/xG/xA, age, role, transfer, club tier, market-value percentiles and an expected-minutes proxy. Training samples decay 0.86 per earlier target year."],
    ["A19:H23", "Historical entrants without an immediately prior FPL season remain in training. Current new players are differentiated by FPL position, detailed role, Big 6 / promoted / other environment, age, market value within position and team, and expected playing opportunity. Published market values are used where available; explicit model imputations are flagged rather than silently treated as observed values."],
    ["A26:H31", "2025/26 per-match DC points are reconstructed after deduplicating element+fixture rows: defenders earn two points at 10 CBIT; midfielders/forwards at 12 CBIRT; goalkeepers earn zero. Returning players blend 72% observed DC/90 with 28% role prior. Promoted defensive roles receive a volume uplift; Big 6 defensive roles receive a possession-volume reduction. Prior total points are stripped of actual DC, then sustainable expected DC is priced back separately."],
    ["A34:H40", "This is a pre-release forecast, not an official FPL list. The transfer window, injuries, official FPL position decisions and squad registration can change. Market value is not a transfer fee. Role and minutes for entrants are priors, so their uncertainty is materially higher. FPL may deliberately depart from historical conditional means for game balance. One obvious roster position error (Emersonn) is corrected with source and reason in Predictions and Roster Audit."],
  ];
  for (const [range, text] of blocks) {
    s.getRange(range).merge(); s.getRange(range.split(":")[0]).values = [[text]];
    s.getRange(range).format = { fill: COLORS.light, wrapText: true, verticalAlignment: "top", font: { color: COLORS.ink }, borders: { preset: "outline", style: "thin", color: COLORS.line } };
  }
  setColumnWidths(s, { A: 18, B: 18, C: 18, D: 18, E: 18, F: 18, G: 18, H: 18 });
}

// ---------------- Sources ----------------
{
  const s = sheets["Sources"];
  title(s, "A1:C2", "Data sources and as-of dates", "Plain-text URLs are retained so every source can be audited outside the workbook.");
  s.getRange("A5:C5").values = [["Source", "URL", "As of"]];
  header(s.getRange("A5:C5"));
  const rows = payload.sources.map((r) => [r.source_name, r.source_url, r.as_of]);
  s.getRange(`A6:C${5 + rows.length}`).values = rows;
  s.getRange(`B6:B${5 + rows.length}`).format.font = { color: "#0057B8", underline: true };
  addTable(s, `A5:C${5 + rows.length}`, "SourcesTable");
  s.getRange("A13:C16").merge();
  s.getRange("A13").values = [["Local roster source: 26-27player.xls supplied by the user. The normalized roster and manual current-value/identity overrides remain alongside the reproducible code. Data retrieved on 2026-07-15; future reruns may change as repositories update."]];
  s.getRange("A13:C16").format = { fill: COLORS.paleYellow, wrapText: true, verticalAlignment: "top" };
  setColumnWidths(s, { A: 40, B: 88, C: 16 });
}

// ---------------- Dashboard ----------------
{
  const s = sheets["Dashboard"];
  title(s, "A1:N2", "2026/27 FPL initial-price forecast", "590-player pre-release forecast | mathematical expectation + FPL-style tier | generated 2026-07-15");
  const kpis = [
    ["Players", "=COUNTA('Predictions'!$C$2:$C$591)", "0"],
    ["Teams", "=COUNTA('Roster Audit'!$A$6:$A$25)", "0"],
    ["OOF MAE", payload.metadata.backtest.oof_mae, '"£"0.000'],
    ["Exact tier", payload.metadata.backtest.oof_exact_tier_accuracy, "0.0%"],
    ["New-player MAE", payload.metadata.backtest.oof_new_player_mae, '"£"0.000'],
    ["MV imputed", payload.quality_checks.market_value_model_imputed, "0"],
  ];
  const starts = ["A4", "C4", "E4", "G4", "I4", "K4"];
  for (let i = 0; i < kpis.length; i++) {
    const col = starts[i].match(/[A-Z]+/)[0];
    const colIdx = starts[i].charCodeAt(0) - 65;
    const endCol = String.fromCharCode(65 + colIdx + 1);
    s.getRange(`${col}4:${endCol}4`).merge();
    s.getRange(`${col}5:${endCol}7`).merge();
    s.getRange(`${col}4`).values = [[kpis[i][0]]];
    if (typeof kpis[i][1] === "string" && kpis[i][1].startsWith("=")) s.getRange(`${col}5`).formulas = [[kpis[i][1]]];
    else s.getRange(`${col}5`).values = [[kpis[i][1]]];
    s.getRange(`${col}5`).format.numberFormat = kpis[i][2];
    s.getRange(`${col}4:${endCol}7`).format = { fill: i % 2 ? COLORS.paleGreen : COLORS.light, horizontalAlignment: "center", verticalAlignment: "center", font: { color: COLORS.purple, bold: true }, borders: { preset: "outline", style: "thin", color: COLORS.line } };
    s.getRange(`${col}5:${endCol}7`).format.font = { color: COLORS.purple, bold: true, size: 17 };
  }

  s.getRange("A10:C10").values = [["Position", "Players", "Avg expected £m"]];
  header(s.getRange("A10:C10"));
  s.getRange("A11:A14").values = [["GK"], ["DEF"], ["MID"], ["FWD"]];
  for (let row = 11; row <= 14; row++) {
    s.getRange(`B${row}:C${row}`).formulas = [[
      `=COUNTIF('Predictions'!$D$2:$D$591,A${row})`,
      `=AVERAGEIF('Predictions'!$D$2:$D$591,A${row},'Predictions'!$U$2:$U$591)`,
    ]];
  }
  s.getRange("C11:C14").format.numberFormat = '"£"0.00';
  outline(s.getRange("A10:C14"));
  s.getRange("E10:F10").values = [["Position", "Avg expected £m"]];
  header(s.getRange("E10:F10"));
  for (let row = 11; row <= 14; row++) {
    s.getRange(`E${row}:F${row}`).formulas = [[`=A${row}`, `=C${row}`]];
  }
  s.getRange("F11:F14").format.numberFormat = '"£"0.00';
  if (!qaNoCharts) {
    const posChart = s.charts.add("bar", s.getRange("E10:F14"));
    posChart.titleText = "Average expected price by FPL position (£m)";
    posChart.hasLegend = false;
    posChart.yAxis = { numberFormatCode: '"£"0.0' };
    posChart.setPosition("H10", "N20");
  }

  s.getRange("A18:C18").values = [["Player", "Team", "Projected change £m"]];
  header(s.getRange("A18:C18"));
  for (let i = 0; i < 10; i++) {
    const row = 19 + i;
    const sourceRow = 6 + i;
    s.getRange(`A${row}:C${row}`).formulas = [[`='Price Changes'!C${sourceRow}`, `='Price Changes'!B${sourceRow}`, `='Price Changes'!G${sourceRow}`]];
  }
  s.getRange("C19:C28").format.numberFormat = '"£"0.00';
  outline(s.getRange("A18:C28"));

  s.getRange("A31:N31").merge();
  s.getRange("A31").values = [["Important: this is a model forecast before official FPL price release. Use Predictions for row-level results, Feature Audit for inputs, Backtest for validation, and Roster Audit for coverage checks."]];
  s.getRange("A31:N31").format = { fill: COLORS.paleYellow, font: { color: "#7A4B00", italic: true }, wrapText: true, rowHeight: 28 };
  setColumnWidths(s, { A: 24, B: 22, C: 18, D: 3, E: 13, F: 13, G: 13, H: 13, I: 13, J: 13, K: 13, L: 13, M: 13, N: 13 });
}

// Re-apply title font sizes after all sheet content is in place.
for (const [name, endCol] of [["Dashboard", "N"], ["Backtest", "Q"], ["Roster Audit", "Q"], ["Price Changes", "U"], ["Assumptions", "H"], ["Method", "H"], ["Sources", "C"]]) {
  sheets[name].getRange(`A1:${endCol}2`).format.font = { name: "Aptos Display", bold: true, color: COLORS.white, size: 18 };
}
header(sheets["Predictions"].getRange("A1:AE1"));
header(sheets["Feature Audit"].getRange("A1:AL1"));

// Compact verification data is printed for the caller.
console.log((await wb.inspect({ kind: "table", range: "Dashboard!A1:N31", include: "values,formulas", tableMaxRows: 31, tableMaxCols: 14 })).ndjson);
console.log((await wb.inspect({ kind: "table", range: "Predictions!A1:X8", include: "values,formulas", tableMaxRows: 8, tableMaxCols: 24 })).ndjson);
console.log((await wb.inspect({ kind: "match", searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A", options: { useRegex: true, maxResults: 300 }, summary: "final formula error scan" })).ndjson);

console.log("checkpoint export start");
const checkpoint = await SpreadsheetFile.exportXlsx(wb);
await checkpoint.save(`${outDir}/workbook_checkpoint.xlsx`);
console.log("checkpoint export complete");

if (!qaNoCharts) {
  const output = await SpreadsheetFile.exportXlsx(wb);
  await output.save(`${outDir}/FPL_2026-27_pricing_model_audit.xlsx`);
  console.log("final export complete");
  console.log(JSON.stringify({ workbook: `${outDir}/FPL_2026-27_pricing_model_audit.xlsx`, sheets: Object.keys(sheets) }));
  process.exit(0);
}

await fs.mkdir(`${outDir}/qa_previews`, { recursive: true });
const renders = [
  ["Dashboard", "A1:F8", "dashboard"],
  ["Predictions", "A1:AE22", "predictions"],
  ["Feature Audit", "A1:AL18", "feature_audit"],
  ["Backtest", "A1:Q27", "backtest"],
  ["Roster Audit", "A1:Q45", "roster_audit"],
  ["Price Changes", "A1:U27", "price_changes"],
  ["Assumptions", "A1:H29", "assumptions"],
  ["Method", "A1:H40", "method"],
  ["Sources", "A1:C16", "sources"],
];
for (const [sheetName, range, file] of renders) {
  console.log(`render start ${sheetName}`);
  const blob = await wb.render({ sheetName, range, scale: 1.25, format: "png" });
  await fs.writeFile(`${outDir}/qa_previews/${file}.png`, new Uint8Array(await blob.arrayBuffer()));
  console.log(`render complete ${sheetName}`);
}
console.log(JSON.stringify({ workbook: `${outDir}/FPL_2026-27_pricing_model_audit.xlsx`, sheets: renders.map((r) => r[0]) }));
