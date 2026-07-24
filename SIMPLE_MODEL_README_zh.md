# 轻量版 FPL 初始价格模型

这是一个方便自行运行和修改的教学版模型。它直接读取完整版流程已生成的历史与当前特征审计 CSV，因此无需再次下载、清洗和匹配十年球员数据。

## 安装依赖

```powershell
python -m pip install numpy pandas
```

## 运行

在 `D:\l\78\fpl` 中执行：

```powershell
python .\simple_fpl_price_model.py
```

默认生成：

```text
outputs\2026_27_fpl_pricing\archive\tables\simple_model_predictions.csv
```

运行时会先显示 2021/22–2025/26 的滚动时间回测，然后用全部历史样本训练并预测 2026/27。

## 可调参数

```powershell
python .\simple_fpl_price_model.py `
  --alpha 12 `
  --yearly-decay 0.86 `
  --dc-price-per-point 0.0042 `
  --output .\my_prices.csv
```

- `alpha`：岭回归正则强度。数值越大，模型越保守。
- `yearly-decay`：历史样本每早一年所乘的权重。
- `dc-price-per-point`：每个预计 DC 分对应的价格调整，单位为百万英镑。

## 模型内容

- 加权岭回归，公式直接用 NumPy 实现，不依赖 scikit-learn。
- 类别变量：FPL 位置、球队层级、历史状态和细分角色。
- 数值变量：历史得分与分钟、进球助攻、bonus/BPS/ICT、上一季价格、年龄、市场价值分位、预计分钟、转会及升级队标记等。
- 训练样本按年份衰减；验证采用按时间滚动切分，而不是随机拆分。
- 基础价格预测后单独加入可持续 DC 调整，再按位置限制价格范围。
- 数学期望先保留两位小数，再映射为 FPL `.0/.5` 档位。

这个轻量版适合学习、试参数和快速重跑。最终审计工作簿使用的是完整版“岭回归 + 极端随机树”集成，因此两者输出不会完全相同。
