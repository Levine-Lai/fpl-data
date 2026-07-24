import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataPath = path.join(root, "data", "model_accuracy_report_data.json");
const outputPath = path.join(root, "data", "model_accuracy_report.html");
const data = JSON.parse(await fs.readFile(dataPath, "utf8"));

const modelOrder = ["ChatGPT", "Codex", "DeepSeek"];
const modelClass = { ChatGPT: "chatgpt", Codex: "codex", DeepSeek: "deepseek" };
const modelByName = Object.fromEntries(data.models.map((model) => [model.model, model]));
const models = modelOrder.map((name) => modelByName[name]);
const positions = [
  ["GK", "门将"],
  ["DEF", "后卫"],
  ["MID", "中场"],
  ["FWD", "前锋"],
];

const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;
const price = (value, digits = 3) => `£${Number(value).toFixed(digits)}m`;
const signedPrice = (value) => `${value >= 0 ? "+" : "−"}£${Math.abs(value).toFixed(3)}m`;

const metricExtrema = {
  mae: Math.min(...models.map((model) => model.mae_tier)),
  rmse: Math.min(...models.map((model) => model.rmse_tier)),
  bias: Math.min(...models.map((model) => Math.abs(model.bias_tier))),
  exact: Math.max(...models.map((model) => model.exact_rate)),
  half: Math.max(...models.map((model) => model.within_half_rate)),
  tail: Math.min(...models.map((model) => model.bins.more)),
};

const tableRows = models
  .map((model, index) => {
    const best = (condition) => (condition ? "best" : "");
    return `
      <tr>
        <td class="model-cell"><span class="rank">${index + 1}</span><span class="model-dot ${modelClass[model.model]}"></span>${model.model}</td>
        <td class="${best(model.mae_tier === metricExtrema.mae)}">${price(model.mae_tier)}</td>
        <td class="${best(model.rmse_tier === metricExtrema.rmse)}">${price(model.rmse_tier)}</td>
        <td class="${best(Math.abs(model.bias_tier) === metricExtrema.bias)}">${signedPrice(model.bias_tier)}</td>
        <td class="${best(model.exact_rate === metricExtrema.exact)}">${pct(model.exact_rate)}</td>
        <td class="${best(model.within_half_rate === metricExtrema.half)}">${pct(model.within_half_rate)}</td>
        <td class="${best(model.bins.more === metricExtrema.tail)}">${model.bins.more} 人</td>
      </tr>`;
  })
  .join("");

const bandConfig = [
  ["exact", "完全命中", "band-exact"],
  ["half", "误差 £0.5m", "band-half"],
  ["one", "误差 £1.0m", "band-one"],
  ["more", "误差 >£1.0m", "band-more"],
];

const distributionRows = models
  .map((model) => {
    const segments = bandConfig
      .map(([key, , className]) => {
        const count = model.bins[key];
        const share = count / model.n;
        const label = share >= 0.07 ? `${(share * 100).toFixed(0)}%` : "";
        return `<div class="segment ${className}" style="width:${(share * 100).toFixed(4)}%">${label}</div>`;
      })
      .join("");
    return `
      <div class="distribution-row">
        <div class="distribution-model"><span class="model-dot ${modelClass[model.model]}"></span>${model.model}</div>
        <div class="stacked-bar">${segments}</div>
        <div class="tail-count">${model.bins.more} 人 &gt;£1m</div>
      </div>`;
  })
  .join("");

const positionRows = positions
  .map(([position, label]) => {
    const bars = models
      .map((model) => {
        const value = model.positions[position].mae;
        return `
          <div class="position-bar-row">
            <div class="position-bar ${modelClass[model.model]}" style="width:${(value / 0.5 * 100).toFixed(2)}%"></div>
            <span>${value.toFixed(3)}</span>
          </div>`;
      })
      .join("");
    return `
      <div class="position-group">
        <div class="position-name">${label}</div>
        <div class="position-bars">${bars}</div>
      </div>`;
  })
  .join("");

const paired = data.paired_chatgpt_codex;
const pairedTotal = paired.chatgpt_wins + paired.ties + paired.codex_wins;
const pairedSegments = [
  ["ChatGPT 更准", paired.chatgpt_wins, "chatgpt"],
  ["误差相同", paired.ties, "pair-tie"],
  ["Codex 更准", paired.codex_wins, "codex"],
]
  .map(
    ([label, count, className]) =>
      `<div class="pair-segment ${className}" style="width:${(count / pairedTotal * 100).toFixed(3)}%"><span>${label}<b>${count}</b></span></div>`,
  )
  .join("");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=2400, initial-scale=1">
  <title>FPL 2026/27 定价模型准确度评估</title>
  <style>
    :root {
      --purple: #37003c;
      --purple-2: #61206a;
      --green: #00a86b;
      --green-soft: #e8fff4;
      --blue: #2878d0;
      --orange: #ef7d32;
      --teal: #22a699;
      --pink: #d85d9d;
      --violet: #8c72d8;
      --amber: #e7a83e;
      --red: #d95656;
      --ink: #18212f;
      --muted: #657084;
      --line: #dfe4eb;
      --page: #f3f5f8;
      --white: #ffffff;
    }
    * { box-sizing: border-box; }
    html, body {
      width: 2400px;
      height: 1350px;
      margin: 0;
      overflow: hidden;
      font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif;
      color: var(--ink);
      background: var(--page);
    }
    body { position: relative; }
    .report {
      width: 2400px;
      height: 1350px;
      padding: 42px 58px 34px;
      background:
        linear-gradient(120deg, rgba(55, 0, 60, 0.05), transparent 32%),
        var(--page);
    }
    header {
      height: 138px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 4px solid var(--purple);
      padding-bottom: 22px;
    }
    .eyebrow {
      color: var(--purple-2);
      font-size: 18px;
      font-weight: 700;
      letter-spacing: 0.08em;
      margin-bottom: 8px;
    }
    h1 {
      margin: 0;
      font-size: 46px;
      line-height: 1.15;
      letter-spacing: -0.02em;
    }
    .subtitle {
      margin-top: 10px;
      color: var(--muted);
      font-size: 20px;
    }
    .headline-result {
      margin-top: 4px;
      width: 730px;
      padding: 20px 24px;
      border-radius: 16px;
      background: var(--purple);
      color: var(--white);
    }
    .headline-result .label {
      font-size: 16px;
      opacity: 0.78;
      margin-bottom: 6px;
    }
    .headline-result .result {
      font-size: 24px;
      line-height: 1.35;
      font-weight: 700;
    }
    .dashboard {
      height: 1094px;
      padding-top: 24px;
      display: grid;
      grid-template-columns: 1.12fr 0.88fr;
      grid-template-rows: 522px 548px;
      gap: 24px;
    }
    .card {
      background: var(--white);
      border: 1px solid var(--line);
      border-radius: 18px;
      box-shadow: 0 8px 30px rgba(26, 33, 45, 0.06);
      padding: 26px 28px;
      overflow: hidden;
    }
    .card-title-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 18px;
      margin-bottom: 18px;
    }
    h2 {
      margin: 0;
      font-size: 25px;
      line-height: 1.2;
    }
    .card-note {
      color: var(--muted);
      font-size: 16px;
      white-space: nowrap;
    }
    table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 18px;
      font-variant-numeric: tabular-nums;
    }
    th {
      text-align: right;
      color: var(--muted);
      font-weight: 600;
      font-size: 15px;
      padding: 14px 12px;
      background: #f7f8fa;
      border-top: 1px solid var(--line);
      border-bottom: 1px solid var(--line);
    }
    th:first-child { text-align: left; border-radius: 10px 0 0 0; }
    th:last-child { border-radius: 0 10px 0 0; }
    td {
      text-align: right;
      padding: 20px 12px;
      border-bottom: 1px solid var(--line);
      font-weight: 600;
    }
    td.model-cell {
      text-align: left;
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 20px;
    }
    .rank {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: #eef1f5;
      color: var(--muted);
      font-size: 15px;
    }
    .model-dot {
      display: inline-block;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      flex: 0 0 auto;
    }
    .chatgpt { background: var(--blue); }
    .codex { background: var(--orange); }
    .deepseek { background: var(--teal); }
    td.best {
      background: var(--green-soft);
      color: #006b43;
    }
    .table-foot {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 18px;
      color: var(--muted);
      font-size: 15px;
    }
    .best-key {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .best-swatch {
      width: 18px;
      height: 18px;
      background: var(--green-soft);
      border: 1px solid #9bdfbf;
    }
    .band-legend,
    .model-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      color: var(--muted);
      font-size: 15px;
    }
    .band-legend span,
    .model-legend span {
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .legend-box {
      width: 14px;
      height: 14px;
      border-radius: 3px;
    }
    .band-exact { background: var(--pink); }
    .band-half { background: var(--violet); }
    .band-one { background: var(--amber); }
    .band-more { background: var(--red); }
    .distribution {
      margin-top: 30px;
    }
    .distribution-row {
      display: grid;
      grid-template-columns: 118px 1fr 108px;
      align-items: center;
      gap: 14px;
      margin-bottom: 30px;
    }
    .distribution-model {
      display: flex;
      align-items: center;
      gap: 9px;
      font-size: 18px;
      font-weight: 700;
    }
    .stacked-bar {
      height: 44px;
      display: flex;
      overflow: hidden;
      border-radius: 8px;
      background: #eef1f5;
    }
    .segment {
      height: 44px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--white);
      font-size: 15px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .tail-count {
      font-size: 15px;
      color: var(--muted);
      text-align: right;
    }
    .axis-100 {
      margin-left: 132px;
      margin-right: 122px;
      display: flex;
      justify-content: space-between;
      color: var(--muted);
      font-size: 13px;
      border-top: 1px solid var(--line);
      padding-top: 6px;
    }
    .distribution-insight {
      margin-top: 22px;
      padding: 14px 16px;
      border-left: 5px solid var(--orange);
      background: #fff6ee;
      font-size: 17px;
      line-height: 1.5;
    }
    .position-layout {
      display: grid;
      grid-template-columns: 1fr;
      margin-top: 10px;
    }
    .position-group {
      display: grid;
      grid-template-columns: 60px 1fr;
      align-items: center;
      margin: 5px 0;
    }
    .position-name {
      font-size: 18px;
      font-weight: 700;
      color: var(--ink);
    }
    .position-bars {
      display: grid;
      gap: 5px;
      border-left: 1px solid var(--line);
      background:
        repeating-linear-gradient(
          to right,
          transparent 0,
          transparent calc(20% - 1px),
          var(--line) calc(20% - 1px),
          var(--line) 20%
        );
    }
    .position-bar-row {
      height: 20px;
      position: relative;
      display: flex;
      align-items: center;
    }
    .position-bar {
      height: 14px;
      border-radius: 0 5px 5px 0;
      min-width: 2px;
    }
    .position-bar-row span {
      margin-left: 8px;
      font-size: 14px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .position-axis {
      margin: 7px 45px 0 60px;
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      color: var(--muted);
      font-size: 13px;
    }
    .position-axis span { text-align: right; transform: translateX(50%); }
    .position-axis span:first-child { text-align: left; transform: none; }
    .position-axis span:last-child { text-align: right; transform: none; }
    .position-foot {
      margin-top: 17px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .position-callout {
      border-radius: 10px;
      padding: 12px 14px;
      background: #f7f8fa;
      font-size: 16px;
      line-height: 1.45;
    }
    .position-callout b { color: var(--purple); }
    .pair-labels {
      display: flex;
      justify-content: space-between;
      margin-top: 16px;
      font-size: 14px;
      color: var(--muted);
    }
    .pair-bar {
      height: 62px;
      display: flex;
      overflow: hidden;
      border-radius: 10px;
      margin-top: 8px;
    }
    .pair-segment {
      height: 62px;
      color: var(--white);
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      font-size: 13px;
    }
    .pair-segment b {
      display: block;
      font-size: 22px;
      margin-top: 2px;
    }
    .pair-tie {
      background: #aab2bf;
      color: var(--ink);
    }
    .test-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
      margin-top: 20px;
    }
    .test-stat {
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 14px;
      background: #fafbfc;
    }
    .test-stat .label {
      color: var(--muted);
      font-size: 13px;
      margin-bottom: 4px;
    }
    .test-stat .value {
      font-size: 23px;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
    }
    .interpretation {
      margin-top: 18px;
      display: grid;
      gap: 10px;
    }
    .interpretation-row {
      display: grid;
      grid-template-columns: 28px 1fr;
      gap: 10px;
      align-items: start;
      font-size: 16px;
      line-height: 1.48;
    }
    .interpretation-row .num {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: var(--purple);
      color: var(--white);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      font-weight: 700;
    }
    footer {
      position: absolute;
      left: 58px;
      right: 58px;
      bottom: 11px;
      display: flex;
      justify-content: space-between;
      color: var(--muted);
      font-size: 12px;
    }
  </style>
</head>
<body>
  <main class="report">
    <header>
      <div>
        <div class="eyebrow">FANTASY PREMIER LEAGUE · MODEL VALIDATION</div>
        <h1>FPL 2026/27 定价模型准确度评估</h1>
        <div class="subtitle">官方初始价格 vs 发布前预测 · ${data.matched_players} 名共同球员 · 数据截至 ${data.generated_date}</div>
      </div>
      <div class="headline-result">
        <div class="label">综合结论</div>
        <div class="result">ChatGPT 平均误差与命中率领先；Codex 的极端误差更少、稳定性更强</div>
      </div>
    </header>

    <div class="dashboard">
      <section class="card">
        <div class="card-title-row">
          <h2>核心指标排名表</h2>
          <div class="card-note">主要判据：FPL 档位价格 MAE</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>模型</th>
              <th>MAE ↓</th>
              <th>RMSE ↓</th>
              <th>平均偏差</th>
              <th>精确命中 ↑</th>
              <th>误差≤£0.5m ↑</th>
              <th>误差&gt;£1m ↓</th>
            </tr>
          </thead>
          <tbody>${tableRows}</tbody>
        </table>
        <div class="table-foot">
          <span>MAE：平均绝对误差；RMSE 对少数大误差惩罚更重</span>
          <span class="best-key"><span class="best-swatch"></span>该列最佳</span>
        </div>
      </section>

      <section class="card">
        <div class="card-title-row">
          <h2>绝对误差分布</h2>
          <div class="card-note">每行合计 100%</div>
        </div>
        <div class="band-legend">
          ${bandConfig.map(([, label, className]) => `<span><i class="legend-box ${className}"></i>${label}</span>`).join("")}
        </div>
        <div class="distribution">${distributionRows}</div>
        <div class="axis-100"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div>
        <div class="distribution-insight"><b>稳健性差异：</b>Codex 只有 2 人误差超过 £1m；ChatGPT 为 6 人，DeepSeek 为 19 人。</div>
      </section>

      <section class="card">
        <div class="card-title-row">
          <h2>分位置 MAE</h2>
          <div class="model-legend">
            <span><i class="model-dot chatgpt"></i>ChatGPT</span>
            <span><i class="model-dot codex"></i>Codex</span>
            <span><i class="model-dot deepseek"></i>DeepSeek</span>
          </div>
        </div>
        <div class="position-layout">${positionRows}</div>
        <div class="position-axis"><span>0.0</span><span>0.1</span><span>0.2</span><span>0.3</span><span>0.4</span><span>0.5m</span></div>
        <div class="position-foot">
          <div class="position-callout"><b>ChatGPT 更强：</b>门将 £0.200m、后卫 £0.230m，基础价位识别更准确。</div>
          <div class="position-callout"><b>Codex 更强：</b>中场 £0.224m、前锋 £0.397m，对高价和角色差异更稳。</div>
        </div>
      </section>

      <section class="card">
        <div class="card-title-row">
          <h2>配对统计检验：ChatGPT vs Codex</h2>
          <div class="card-note">逐球员比较绝对误差</div>
        </div>
        <div class="pair-labels"><span>ChatGPT 更准</span><span>误差相同</span><span>Codex 更准</span></div>
        <div class="pair-bar">${pairedSegments}</div>
        <div class="test-grid">
          <div class="test-stat"><div class="label">MAE 差值</div><div class="value">${signedPrice(paired.mae_difference_chatgpt_minus_codex)}</div></div>
          <div class="test-stat"><div class="label">双侧符号检验 p 值</div><div class="value">${paired.sign_test_p_value.toFixed(3)}</div></div>
          <div class="test-stat"><div class="label">非平局样本</div><div class="value">${paired.non_ties}</div></div>
        </div>
        <div class="interpretation">
          <div class="interpretation-row"><span class="num">1</span><span><b>名义赢家是 ChatGPT：</b>MAE 低 £0.0048m、完全命中多 12 人。</span></div>
          <div class="interpretation-row"><span class="num">2</span><span><b>差异未达到统计显著：</b>p=${paired.sign_test_p_value.toFixed(3)} &gt; 0.05，不能认为 ChatGPT 稳定优于 Codex。</span></div>
          <div class="interpretation-row"><span class="num">3</span><span><b>汇报建议：</b>平均准确度用 ChatGPT，风险控制用 Codex；DeepSeek 需要重新校准价格尺度。</span></div>
        </div>
      </section>
    </div>

    <footer>
      <span>评估口径：expected_price2 与 FPL 官方 now_cost；预测名单外新增球员不计入误差</span>
      <span>官方覆盖率 ${pct(data.matched_players / data.official_players)}（${data.matched_players}/${data.official_players}） · Source: fantasy.premierleague.com/api/bootstrap-static/</span>
    </footer>
  </main>
</body>
</html>`;

await fs.writeFile(outputPath, html, "utf8");
console.log(JSON.stringify({ output: outputPath, width: 2400, height: 1350 }));
