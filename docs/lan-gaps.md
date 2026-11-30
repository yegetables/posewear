# 本地库覆盖情况 / 待补清单

更新时间：2026-11-28　服务：`http://<host>:8787/`

## 已经在本地（自己的 AList `/comfyui/...`）

| 库 | 条数 | 源目录 | 数据文件 |
|---|---|---|---|
| 服装 costume | 1407 | `comfyui-costume-gallery-main/library` | `data/costume-zh.json` |
| 人像 portrait | 1499 | `comfyui-portrait-gallery-main/library` | `data/portrait-zh.json` |
| 发型 hair | 893 | `comfyui-hairstyle-gallery-main/library` | `data/hairstyle-zh.json` |
| 姿势 pose | 288 组（1439 张角度图） | `comfyui-pose-gallery-main/library` | `data/pose-zh.json` |
| 摄影 cinematic | 110 条 / 10 类 | `comfyui-cinematic-gallery-main/library` | `catalog.json` + `images/*.jpg` |
| 服装集 outfit | 39 套 / 126 张 | `Outfit-DB-20261126/Outfit-DB-20261126` | `manifest.csv` + 每套 `prompt_zh.txt` |

## 仍然走官方 CDN（`posewear.pages.dev` + `pwimg.0vo.pro`）——**待补**

| 库 | 条数 | 官方数据文件 | 图片路径前缀 | 可替代来源 |
|---|---|---|---|---|
| 动画服装 anime | 1760 | `/assets/anime.<hash>.json` | `pwimg.0vo.pro/a/{t,i,m}/…`、原图 `o/a/` | `Deeyu/ai-costume-gallery-zh`（写实 1407 + 动画 1320 + 脸型 1499 + 姿势 1439 + 二次元 843） |
| 深度姿势 depth | 288 | `/assets/depths.<hash>.json` | `pwimg.0vo.pro/d/…` | `wangweihong/comfyui-pose-gallery`（深度图由其工作流现生成，库里不含） |
| 表情 expressions | 95 | `/assets/expressions.<hash>.json` | `pwimg.0vo.pro/e/t|i/…` | `wangweihong/comfyui-expression-gallery`（自有 17 类 taxonomy，素材不在 本仓库作者那份里） |
| 场景 scenes | 64 | `/assets/scenes.<hash>.json` | `pwimg.0vo.pro/s/…` | 暂无 |
| 光影 lights | 50 | `/assets/lights.<hash>.json` | `pwimg.0vo.pro/l/…` | `wangweihong/comfyui-cinematic-gallery`（110 摄影图 / 74 风格 / 40 运镜，但不是打光方案） |
| 道具 props | 32 | `/assets/props.<hash>.json` | `pwimg.0vo.pro/t/…` | 暂无 |
| 家具 furniture | 41 | `/assets/furniture.<hash>.json` | `pwimg.0vo.pro/f/…` | 暂无 |
| 历代服饰 dynasties | 57 | `/assets/dynasties.<hash>.json` | `pwimg.0vo.pro/y/…` | 暂无 |

> 官方 catalog 的实际带 hash 文件名会变，服务启动时自己抓首页 + `app.js` 解析，无需手工维护。

## 补一个库要什么（自备素材时按这个放）

1. 目录放到 fnos：`/comfyui/<仓库名>/library/`
2. 数据：`library/data/<名字>-zh.json`，条目里至少有 `id`、名称字段、`缩略图`/`预览图`/`原图`（相对 `library/` 的路径）
3. 图片：`library/thumbs/*`、`library/img/*`
4. 在 `scripts/lan-data.mjs` 的 `SOURCES` 加一行（`repo/lib/file`）并写对应转换器
5. 在 `posewear.service` 的 `POSEWEAR_LAN_COLLECTIONS` 里加上该键，`systemctl --user restart posewear`
6. 验证：`curl -s http://127.0.0.1:8787/<复数名>.json | head -c 200`，再抽一张 `/lan/<键>/…` 看 200

## 补充说明

- 已接入：`comfyui-cinematic-gallery-main`（新增第 13 个页签「摄影」，含取景/角度/焦距/照明/调色/风格/导演等 10 类，110 条）
- 还不能接：`comfyui-expression-gallery-main` 只有 `data/taxonomy.json` 和节点代码，**没有图片素材**（内置素材在 ComfyUI 运行时目录里，仓库不带）
