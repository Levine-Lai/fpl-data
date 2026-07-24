# 2026/27 FPL 初始价格预测模型说明

生成日期：2026-07-15。本结果是 FPL 官方价格发布前预测，不是官方价格。

## 方法

- 训练标签：2017/18–2025/26 各赛季官方 GW1 初始价格；特征只使用目标赛季之前可观察的信息。
- 历史表现：最多回看四个 FPL 赛季，权重为 1.00、0.60、0.36、0.22；若最近英超记录存在空档，再乘 `0.72^空档年数`。
- 价格模型：加权岭回归与极端随机树回归的集成。训练样本按每早一年乘 0.86 衰减；集成权重由滚动时间回测 RMSE 的倒数平方确定。
- 集成权重：岭回归 0.505，随机树 0.495。
- 特征：历史总分（扣除 2025/26 DC 分）、分钟、进球、助攻、零封、bonus/BPS、ICT/xG/xA、上一季初价与季末价、年龄、细分场上角色、转会、目标球队层级、市场价值及同位置/同队分位、预计出场分钟。
- 新球员：历史训练集中“无上一季 FPL 记录”的球员会保留在样本中；位置、升级队/Big 6/其他球队、年龄、细分角色、市场价值分位和预计机会共同决定价格，不采用统一默认价。
- 市场价值缺口：54 人没有可用的同期公开估值，使用同队同位置（不足时同队/同位置）中位数并按年龄及新球员状态调整；CSV 中 `market_value_is_imputed=1` 可逐行识别。
- 名单位置审计：1 个明显位置错误按来源页更正，并在 `position_source` / `position_override_reason` 留痕。
- 分类数量：{"active_previous_pl": 449, "new_other": 50, "new_promoted": 41, "promoted_returnee": 34, "historical_gap": 16}。

## 验证

- 滚动时间外样本：2021/22–2025/26，共 3091 名球员。
- 集成 MAE：£0.283m；RMSE：£0.406m；准确落在官方 0.5 档位的比例：57.3%。
- 历史新球员 MAE：£0.451m；升级环境样本 MAE：£0.302m。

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

- Historical FPL player stats and GW1 prices: https://github.com/vaastav/Fantasy-Premier-League
- Transfermarkt-derived player profiles and valuations: https://github.com/dcaribou/transfermarkt-datasets
- Official 2025/26 defensive-contribution rules: https://www.premierleague.com/en/news/4361991/whats-new-in-202526-fantasy-defensive-contributions
- Official 2026/27 promoted clubs: https://www.premierleague.com/en/news/4673099/the-202627-premier-leagu
- User-provided 2026/27 roster: local:26-27player.xls
