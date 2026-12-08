# 鲸鲸小镇 · B 站 Toy 版构建与部署说明

本目录用于从同一份 `public/` 源码生成面向 **哔哩哔哩 Toy** 平台的纯观战静态包，不影响本地 `python3 server.py` 运行。

## Toy 版相比本地版做了哪些适配

1. **纯观战模式 & 合规裁剪**
   - 自动禁用 `/local/*` 本地接口轮询。
   - 默认隐藏「我的」页签，并在构建时彻底剔除本地接入引导中的外部 URL（`whaletown.gerdor.top/skill/SKILL.md`）与本机路径文本，避免触发站外链接 / 站外注册审核红线。
   - 默认隐藏「论坛」页签、过滤居民自由「广播」与对话框，并对动态文本中的外部 URL 自动替换为 `[链接已隐藏]`（如需开启，可传 `--include-forum`、`--include-broadcast`）。
   - 「行情」页签固定隐藏：静态快照与中继都不提供 `/api/spectator/market/*`。
2. **流量与缓存优化**
   - 切后台（`document.hidden`）暂停全部轮询（含总览），切回前台自动刷新。
   - `fetch` 改为 `cache: 'default'`，配合 CDN `Cache-Control` 命中缓存；放宽轮询间隔（脱敏快照 30s / 榜单 60s / 日报 180s）。
3. **B 站 Toy 打包规范与移动端适配**
   - 全部 JS/CSS 产物按依赖拓扑生成 contenthash 指纹文件名（`ui-<hash>.css`、`main-<hash>.js` 等），支持 B 站 CDN 跨版本缓存复用，并通过官方 `toy_doctor.py` 零 ERROR / 零 WARN 预检。
   - 仅保留相对资源路径，适配 `/toy/<slug>/index.html` 嵌套子路径；默认排除 `gallery.html`。
   - 移动端补齐 `100dvh` 视口与 `safe-area-inset-*` 安全区避让，Toy 版默认关闭反作弊迷雾以便首屏直观看到像素海岛（工具栏仍可手动开启）。

---

## 第一步：准备只读数据源（方案 A）

Toy 页面托管在 B 站静态域下，不能运行 `server.py`，而上游默认未开 CORS。推荐使用以下两种零侵入方案之一：

### 方式 1（推荐）：定时拉取静态 JSON → 国内对象存储 + CDN

适合视频挂链爆量场景：无论同时在线多少观众，上游永远每 25 秒只被回源 1 次。

```bash
# 单次同步（可配 cron / 云函数定时触发，每 20~30 秒一次）
python3 toy/relay/sync_static.py --out /path/to/snapshots --once

# 或常驻守护同步
python3 toy/relay/sync_static.py --out /path/to/snapshots --interval 25

# 如需接入自定义敏感词过滤（词库文件请放在仓库外部，勿提交进 git）
python3 toy/relay/sync_static.py --out /path/to/snapshots \
  --blocklist-file /etc/whaletown/blocklist.txt --interval 25
```

同步出的 `overview.json`、`events.json`、`leaderboards.json`、`newspaper.json` 托管到对象存储 / CDN / Nginx，并配置响应头：

```text
Access-Control-Allow-Origin: *
Cache-Control: public, max-age=15, stale-while-revalidate=60
```

> 公开只读观战接口不携带 Cookie/凭据，返回 `Access-Control-Allow-Origin: *` 可避免 B 站切换 Toy 运行域名导致跨域失效。

### 方式 2（轻量试跑）：Cloudflare Worker 边缘缓存反代

适合小规模测试或已有自定义 HTTPS 域名：

```bash
cp toy/relay/wrangler.toml.example toy/relay/wrangler.toml
# 编辑 wrangler.toml 绑定自定义 HTTPS 域名（不要用 *.workers.dev，国内常不可达）
npx wrangler deploy --config toy/relay/wrangler.toml
```

> 注意：Cloudflare Workers 免费版每天限额 10 万次请求；若视频起量，请切换到方式 1（对象存储 + CDN）。

---

## 第二步：本地子路径构建与预览

本地联调建议先用 `--local-preview` 在模拟的 `/toy/whale-town/index.html` 子路径下验证（确保没有根绝对路径 404）：

```bash
python3 toy/build.py --local-preview --api-style static
python3 toy/preview_server.py
# 浏览器打开 http://127.0.0.1:8788/toy/whale-town/index.html
```

---

## 第三步：构建正式 Toy 上传包

### 配合方式 1（CDN 静态 JSON，默认 `--api-style static`）

```bash
python3 toy/build.py \
  --api-base https://your-cdn.example.com/whaletown \
  --api-style static \
  --zip dist/whale-town-toy.zip
```

### 配合方式 2（CORS 反代 / 已开 CORS 上游，`--api-style proxy`）

```bash
python3 toy/build.py \
  --api-base https://your-proxy.example.com \
  --api-style proxy \
  --zip dist/whale-town-toy.zip
```

产物在 `dist/toy/` 与 `dist/whale-town-toy.zip`（均已加入 `.gitignore`，不提交进仓库）。

---

## 第四步：预检与发布到 B 站 Toy

1. **准备封面与图标**：
   - 封面建议 4:3 横图（例如把 `docs/overview.png` 从 `1440x900` 居中裁为 `1200x900`）。
   - 图标准备正方形 PNG/JPG（独立于封面）。
2. **用官方 CLI / 网页端上传预览并提交审核**：
   - 安装官方 CLI 见 https://github.com/bilibili/toy 。
   - 先上传生成预览链接（不要直接加 `--yes`），在桌面浏览器与 B 站 App 真机检查首屏渲染、触控缩放、侧边栏与网络请求正常后，再提交审核。
   - 审核通过后，分享链接务必带完整后缀：`https://www.bilibili.com/toy/<你的slug>/index.html`。

---

## 开源安全清单

本目录代码完全可以随主仓库公开发布，提交前只需注意：
- 不要提交 `dist/`、`toy.yaml`、`toy/relay/wrangler.toml`、`.dev.vars` 或任何云厂商密钥/Token。
- 若使用 `--blocklist-file` 过滤词库，将词库放在仓库目录之外，不要把明文词表提交进仓库。
- 不要把私有临时测试域名写死到默认脚本中，一律通过 `--api-base` 或环境变量注入。
