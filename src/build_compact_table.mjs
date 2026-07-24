import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replaceAll("\\", "/");
const outputDir = `${root}/outputs/2026_27_fpl_pricing`;
const dataPath = (process.env.COMPACT_DATA_PATH ?? `${root}/data/compact_prices_2026_27.json`).replaceAll("\\", "/");
const outputPath = (process.env.COMPACT_OUTPUT_PATH ?? `${outputDir}/FPL_2026-27_compact_prices.xlsx`).replaceAll("\\", "/");
const rows = JSON.parse(await fs.readFile(dataPath, "utf8"));

const headers = [
  "team",
  "player",
  "position",
  "expected_price1",
  "expected_price2",
  "last_price",
  "last_points",
];
const values = rows.map((row) => headers.map((header) => row[header] ?? null));

const workbook = Workbook.create();
const sheet = workbook.worksheets.add("Prices");
sheet.showGridLines = false;
sheet.getRange("A1:G1").values = [headers];
sheet.getRange(`A2:G${rows.length + 1}`).values = values;

sheet.getRange("A1:G1").format = {
  fill: "#37003C",
  font: { bold: true, color: "#FFFFFF", size: 11 },
  horizontalAlignment: "center",
  verticalAlignment: "center",
  borders: { bottom: { style: "medium", color: "#00FF87" } },
  rowHeight: 25,
};
sheet.getRange(`A2:C${rows.length + 1}`).format.horizontalAlignment = "left";
sheet.getRange(`D2:F${rows.length + 1}`).format.horizontalAlignment = "right";
sheet.getRange(`G2:G${rows.length + 1}`).format.horizontalAlignment = "right";
sheet.getRange(`D2:D${rows.length + 1}`).format.numberFormat = "0.00";
sheet.getRange(`E2:F${rows.length + 1}`).format.numberFormat = "0.0";
sheet.getRange(`G2:G${rows.length + 1}`).format.numberFormat = "0";
sheet.getRange(`A2:G${rows.length + 1}`).format.borders = {
  insideHorizontal: { style: "thin", color: "#E5E7EB" },
};

sheet.getRange("A:A").format.columnWidth = 23;
sheet.getRange("B:B").format.columnWidth = 25;
sheet.getRange("C:C").format.columnWidth = 11;
sheet.getRange("D:E").format.columnWidth = 18;
sheet.getRange("F:G").format.columnWidth = 14;
sheet.freezePanes.freezeRows(1);
const table = sheet.tables.add(`A1:G${rows.length + 1}`, true, "CompactPricesTable");
table.style = "TableStyleMedium4";
table.showFilterButton = true;

console.log((await workbook.inspect({
  kind: "table",
  range: "Prices!A1:G10",
  include: "values,formulas",
  tableMaxRows: 10,
  tableMaxCols: 7,
})).ndjson);
console.log((await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A",
  options: { useRegex: true, maxResults: 100 },
  summary: "compact table formula error scan",
})).ndjson);

const output = await SpreadsheetFile.exportXlsx(workbook);
await fs.mkdir(path.dirname(outputPath), { recursive: true });
await output.save(outputPath);
console.log(JSON.stringify({ output: outputPath, rows: rows.length }));
