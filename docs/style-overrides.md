# 人像 / 发型库的发型补标

上游 `portrait-zh.json` / `hairstyle-zh.json` 的 `style_zh` 有 755 / 149 条为空，筛选时只能落「全部」。
这里用「看图补标」补齐，并统一成一套粗分类，因为细分类（内扣 / 外翘 / 直发）在不同识别会话之间漂移严重。

## 分类

| 字段 | 取值 | 说明 |
|---|---|---|
| `bang` 刘海 | 齐刘海 / 空气刘海 / 碎刘海 / 斜分 / 侧分 / 中分 / 无刘海 | 视觉判断 |
| `form` 外形 | 直发（含内扣、外翘、一刀切、层次剪）/ 卷发（大波浪、螺旋烫）/ 扎发（盘发、马尾、丸子头）/ 狼尾 | 视觉判断 + 名称推断 |
| `up` 束发 | 扎发 / 散发 | 视觉判断 |
| `form_raw` | 细分原始值 | 只存在 overrides 里，便于以后改回细分 |

`st` = `bang·form`，例如「齐刘海·直发」。

## 数据来源

1. `data/style-overrides.json`：904 条视觉补标（人像 755 + 发型库 149），
   由 5 个并行子会话读图产出，枚举由 `scripts/merge-style-overrides.py` 校验后写入。
2. 名称推断：`scripts/lan-data.mjs` 的 `deriveStyle()` 从上游已有 `style_zh` 文本
   推出 `bang/form/up`（如「一刀切直波波（无刘海）」→ 无刘海 / 直发 / 散发），
   让另外 744 条也已命名记录进入同一套筛选。
3. overrides 优先于推断；两者都没有时字段为空（不会伪造）。

## 回归 / 重算

```bash
# 重新合并子会话产物（每份 partN.json）
python3 scripts/merge-style-overrides.py '/tmp/st904/part*.json' --coarse --write
systemctl --user restart posewear
```

回滚：删掉 `data/style-overrides.json` 并重启（推断层仍生效），或连 `deriveStyle` 一起去掉。

## 刘海补标（第二轮）

上游名称没提刘海的 1004 条（人像 502 + 发型库 502）用同一模型单独补了 `bang`，
产物 `/tmp/bang1004/bang{1..5}.json`，合并进 overrides 用：

```bash
python3 scripts/merge-bang.py '/tmp/bang1004/bang*.json' --write
systemctl --user restart posewear
```

合并后两个库 `bang` 覆盖率 100%：人像 1499/1499、发型库 893/893。

## 已知缺口

- 发色没有视觉补标：黑/深棕占绝大多数，靠上游 `kw` 颜色词已够用。
- `form` 原始细分（内扣/外翘/一刀切/层次剪）在 `form_raw` 里保留，但跨会话判定漂移大，
  默认只展示合并后的 4 类。
