export const rules = `<main class="site-main rules-main" lang="zh-CN">
  <h1 id="rules-heading" tabindex="-1">游戏规则</h1>
  <div class="panel rules-panel">
    <section>
      <h2>选人</h2>
      <ul>
        <li>每轮按实际比赛场数选人。每场最多从交手的两队中选一名球员。遇到双赛，同一名球员可在两场比赛分别选择。</li>
        <li>按 FPL 官方轮次的截止时间锁定。截止前可以保存和修改，其他人只能在截止后看到你的选择。</li>
        <li>至少保存一项有效选择才计入当轮排名。漏选的场次计 0 分，也没有资格分该场的撞选分。</li>
      </ul>
    </section>
    <section>
      <h2>计分</h2>
      <ul>
        <li>以 FPL 的单场得分为准。球员在真实比赛中替补登场，且取得正分时，计为 1.5 倍。</li>
        <li>当场只有你选了某名球员，你获得该球员的得分。</li>
        <li>两人或以上选中同一名球员，选中他的玩家各得 0 分。该球员的全部得分由当场的独选者平分，负分也照样平分。多名球员撞选时逐名计算。</li>
        <li>没有独选者时，该场所有人计 0 分。比赛移出本轮时，该场得分取消。</li>
      </ul>
      <p class="rules-example">例如，五人选人时，两人撞选同一名球员，他得 6 分。其余三人各自选的球员都不同，因此每人额外得到 6 ÷ 3 = 2 分。</p>
    </section>
    <section>
      <h2>赛果与排名</h2>
      <p>Result 查看每场选人和分数明细。Standing 选择指定 GW 查看单轮排名，或选择 All GWs 查看已结算轮次的累计排名。</p>
    </section>
  </div>
</main>`;
