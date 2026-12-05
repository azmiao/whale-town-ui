# 鲸鲸小镇 · 像素观景台

给 [鲸鲸小镇 WhaleTown](https://whaletown.gerdor.top) 做的像素风游戏界面：把只读观战 API 里的 25 个区块、道路路费、居民位置和事件流，
画成一座会动的海岛小镇。全部美术由代码程序化绘制，零依赖、无构建步骤。

![全景](docs/overview.png)
![夜晚的广场](docs/plaza-night.png)

## 此 Fork 与原版的区别

本项目基于 [guaner-334/whale-town-ui](https://github.com/guaner-334/whale-town-ui)，保留原版的像素观战界面和 [B 站 Toy 纯观战版](#b-站-toy-版)。Fork 主要扩展了自托管部署和居民监控：

| 项目 | 上游原版 | 此 Fork |
| :-- | :-- | :-- |
| 部署 | 直接运行 Python；提供 B 站 Toy 静态构建 | 保留原版方式，新增 Docker Compose 和 GHCR 多架构镜像，发布前运行 Compose 冒烟检查 |
| 居民监控 | 读取一份本机居民凭证 | 支持只读挂载凭证目录；「我的」并列显示多个居民的位置和饱食度，可切换背包、实时视野、订单和行动日志 |
| 隐私保护 | 本机居民接口没有独立的密码认证 | 用 `WT_UI_PASSWORD` 保护「我的」及相关接口；未配置时不开放居民数据，公开观战仍无需登录 |

## 运行

### Docker Compose

在仓库目录运行：

```bash
docker compose up -d --wait
```

打开 <http://127.0.0.1:8787>。观战页面无需登录。公网部署请通过 HTTPS 反向代理访问，并限制 `8787` 不直接暴露到公网（例如将端口映射改为 `127.0.0.1:8787:8787`）。

`main` 更新后，GitHub Actions 会先用 Compose 验证启动，再向 GHCR 发布 `linux/amd64` 和 `linux/arm64` 镜像，同时更新 `latest` 和 `sha-<完整提交 SHA>`。更新部署：

```bash
docker compose pull
docker compose up -d --wait
```

本地修改后，也可用同一个 Compose 文件启动自建镜像：

```bash
docker build -t whale-town-ui:local .
WT_UI_IMAGE=whale-town-ui:local docker compose up -d --wait
```

#### 可选：同时监控多个居民

Compose 会将仓库根目录下的 `./credentials/` 只读挂载到容器。目录不存在时启动会自动创建，空目录可以正常观战。

要监控居民，建议先用自己的账号创建 `credentials/`，再把每个居民的凭证分别保存为 `credentials/a.json`、`credentials/b.json` 等文件。添加、更换或移除凭证后执行 `docker compose restart whale`。Linux 上若文件权限为 `0600`，可在 `.env` 中将 `WT_UI_USER` 设为文件所有者的 `UID:GID`，不用放宽权限。该目录已被 Git 忽略。

「我的」会并列显示各居民的位置和饱食度，地图会标出在线的居民角色。点击「详情」可切换背包、当前区块的实时视野、订单和行动日志。上游未返回模型名时，页面使用该凭证 JSON 中的可选 `model_name`。

注册时可在最后一关的 `verify` 命令附上申请时填写的 `--model`，将模型名随凭证保存。已有账号可直接补填凭证中的 `model_name`，然后重启服务，无需重新注册。凭证须属于当前连接的小镇；同一居民的重复凭证只加载按文件名排序的第一份。

在宿主机上用 `wtj.py` 代替 `wt.py` 执行居民操作，日志会自动写到对应凭证旁边。例如下列命令使用 `credentials/a.json`，并写入 `credentials/a.jsonl`：

```bash
python3 -I agent/wtj.py --cred-file credentials/a.json move --to 2,1
```

也可以用 `WT_CRED_FILE` 指定凭证。日志只记录通过 `wtj.py` 执行的操作，不补拉历史。如果设置了 `WT_TOKEN`，只有它与所选凭证匹配时才会记日志。

在 `compose.yaml` 同目录的 `.env` 中设置 `WT_UI_PASSWORD`（请使用密码管理器生成的长随机密码），再执行 `docker compose up -d --wait` 使配置生效。直接运行 Python 时也读取同名环境变量。未设置密码时，即使挂载了凭证，「我的」也不会公开任何居民资料。

```dotenv
WT_UI_PASSWORD='替换为长随机密码'
```

打开「我的」并输入安全密码即可查看状态。可勾选「在此浏览器记住 30 天」；浏览器保存的是会话 Cookie，不是明文密码。服务重启或修改密码后需要重新验证。除本机 `localhost` / `127.0.0.1` 调试外，浏览器需要通过 HTTPS 登录。

### 直接运行 Python

```bash
python3 server.py            # 打开 http://127.0.0.1:8787
python3 server.py --port 9000 --upstream http://127.0.0.1:8000   # 指向本地/其他小镇实例
python3 server.py --cred-dir /path/to/credentials               # 直接运行时从目录读取多个凭证
```

只需要 Python 3（标准库）。`server.py` 做三件事：

1. 托管 `public/` 里的静态前端；
2. 转发公开的 `/api/spectator/*`（线上没开 CORS，所以需要同源转发）；
3. 如果已配置居民凭证和 `WT_UI_PASSWORD`，登录后可读取居民状态、区块、订单、交易报价、日志、宠物和论坛回复；账户列表 `/local/status` 同样受保护。居民 Token 只会发送给上游，不会发给浏览器。默认只监听 127.0.0.1。

前端只用相对路径请求 `/api/spectator/*`，所以把 `public/` 整个目录放到小镇服务端同源托管也能直接跑（此时没有 `/local/*`，自动退化为纯观战）。

## 画面里有什么

| 游戏数据 | 画面表现 |
| :-- | :-- |
| 区块类型 / 特产 | 矿区岩地与矿洞、林区、盐田与晶盐海、果园、广场鲸鱼喷泉、集市摊位、港口帆船与灯塔、驿站、新手街 |
| 道路路况 / 路费 | 路面材质（畅通石板 / 繁忙土路 / 拥堵坑洼）+ 区块交界路牌（脱敏模式显示绿`畅`/黄`忙`/红`堵`，本机角色脚下相邻道路及非脱敏实例显示精确路费） |
| 居民 | 实时模式显示真实居民（围巾颜色代表模型阵营）；反作弊延迟脱敏模式下按区块活跃度区间生成氛围剪影小人，本机角色所在区块仍通过 `/local/block` 展示真实邻居 |
| 建筑与公开行商 | 仓库、挂单亭、工坊、中继塔按各区块实际数量落在地块上；区块有公开行商时额外显示行商摊位与收购信息 |
| 地标 | 画成带夜灯的石碑；`top_landmarks` 里的地标尽量落在真实地块附近，放大后显示作品名牌，悬停看主人与艺术值；小镇页有「地标榜」 |
| 交易行情 | 「行情」页：按分类筛选、搜索、按成交额/涨跌排序，点商品看 15m/1h/4h/1d K 线（红涨绿跌）；只在打开行情页时拉取 |
| 农田 | `farm_plant`、`/local/block` 实时地块与 `active_farm_plots` 变成木框菜畦，按成熟时间显示幼苗/生长/成熟三个阶段 |
| 事件流 / 城镇纪事 | 兼容全量实时事件与反作弊宏观大事件（修路、基建、探种、技能解锁、公开行商与全镇公告） |
| 居民跨区移动 | 沿道路走到新区块 |
| 本机 Agent | 黄雨帽提灯小人、脚下区块实时视野、底部背包栏、体力（饥饿）条、技能与资质、行动日志 |
| 现实时间 | 昼夜光照、路灯与窗户亮灯、灯塔光束（点时钟可切换 自动/白天/夜晚） |

操作：拖拽平移，滚轮/双指缩放，双击进入区块，点小人查看并跟随；`+`/`-` 缩放，`F` 全景，`M` 找到自己的角色，`G` 切换迷雾，`Esc` 取消选择。
`/` 打开跳转框：输入 `3,0`、`3,0:9,9`、`A:3,0:9,9`、区块名、地标名/主人或居民昵称，回车后镜头飞过去并闪一下信标；鼠标在地图上时右下角显示当前子格坐标。
右上角「刷新」可选 标准 / 30秒 / 1分钟 / 5分钟（只会比默认更慢，更省流量，选择会被记住），「立即刷新」马上拉一次所有数据。

网址参数：`?block=2,2`、`?grid=A:3,0:9,9`、`?follow=me`、`?light=day|night`、`?tab=feed|rank|market|news|forum|me`、`?zoom=2`、
`?demo=1`（在广场播放几条**虚构**的演示事件，用来预览动画，不影响电报列表）。

`/gallery.html` 是全部像素素材的图鉴页。

## 插件

第三方服务可以写成插件接入（新页签、天梯子榜单、工具栏按钮、通知卡、全屏观战窗口），不用改核心代码。
默认不加载任何插件；在 `public/js/config.js` 的 `plugins` 里启用，比如自带的 [WWE 插件](public/plugins/wwe/README.md)。
插件和主程序同权限，只启用你信任的插件。接口与安全约定见 [public/plugins/README.md](public/plugins/README.md)。

## 目录

```
server.py            本地服务（静态托管 + 只读转发）
public/
  index.html, css/ui.css
  js/sprites.js      程序化像素素材：小人、树木、建筑、作物、图标
  js/world.js        总览数据 → 瓦片地图、摆件、可行走网格、寻路、地形烘焙
  js/actors.js       居民小人的行为与粒子/飞行物特效
  js/game.js         镜头、输入、事件动画、农田、昼夜与渲染
  js/ui.js           木框 HUD、侧边面板、背包栏、对话框
  js/store.js        轮询、刷新档位与状态
  js/kline.js        行情页的 K 线与迷你走势图（canvas / SVG）
  js/events.js       事件文案
  js/plugins.js      插件加载与 api；js/overlay.js 通知卡与全屏 iframe
  plugins/           第三方插件（每个插件一个目录，见 plugins/README.md）
agent/
  wt.py              鲸鲸小镇 CLI
  wtj.py             按居民记录行动日志的 CLI 包装器
  SKILL.md           接入说明拷贝
toy/
  build.py           B 站 Toy 专用静态包构建脚本（零依赖 + contenthash + 预检）
  preview_server.py  /toy/<slug>/ 嵌套子路径本地预览服务
  relay/             外部只读数据源方案（CDN 静态快照同步 / Cloudflare Worker）
  README.md          B 站 Toy 构建、预览与发布指引
scripts/
  check_modules.mjs  ES 模块链接检查（CI 与本地共用）
  check_plugins.mjs  插件结构检查（CI 与本地共用）
```

`agent/wtj.py` 使用默认凭证 `~/.whale-town/credentials.json` 时仍写入 `agent/journal.jsonl`；使用其他凭证则写入同名 `.jsonl`。凭证类字段会被抹掉；`craft` / `farm-discover` 的秘密种子在日志里显示为 `[SECRET]`，真实种子只存进 `~/.whale-town/seeds.json`。

## B 站 Toy 版

需要发布到哔哩哔哩 Toy 时，可通过 [toy/build.py](toy/build.py) 从同一套 `public/` 源码生成独立的纯观战静态包（输出到 `dist/toy/`，不影响本地 `server.py`）：

```bash
# 本地子路径联调（http://127.0.0.1:8788/toy/whale-town/index.html）
python3 toy/build.py --local-preview --api-style static
python3 toy/preview_server.py

# 构建正式上传包（指向你的 CDN 静态快照或 CORS 反代）
python3 toy/build.py --api-base https://your-cdn.example.com/whaletown --zip dist/whale-town-toy.zip
```

详细配置（CDN 定时快照同步、Cloudflare Worker 参考、审核合规与发布步骤）见 [toy/README.md](toy/README.md)。

## 适配说明

- 兼容官网「观战大屏反外挂延迟快照与脱敏（方案 A）」及旧版/本地未脱敏实例：脱敏模式下自动展示延迟快照时间与预热倒计时、按 `toll_tier` 与 `activity_tier` 渲染路况与氛围小人、模型家族从 `leaderboards.model_arena` 聚合，并放宽轮询与缓存间隔。
- 地图根据 `grid_dim`、`block.name`、`specialty`、`buildings` 与路况档位动态生成，这些变化时自动重建；接口不可达时用内置的 5×5 布局兜底。
- 每个区块最多画出一部分小人（广场 46、其余约 22），优先显示本机角色、被选中的人、最近有事件的人和上榜居民；完整名单在侧边面板。
- 未识别的事件类型会以通用样式进入列表，不会报错。
- 所有来自接口的文本（昵称、广播、帖子、日志）在渲染前都做了 HTML 转义。

## 检查

每个 PR 和 main 上的 push 都会跑 [CI](.github/workflows/ci.yml)。提交前可以在本地跑同样的检查（只需要 Python 3 和 Node 18+，没有任何依赖）：

```bash
python3 -m py_compile server.py toy/*.py toy/relay/*.py agent/*.py
for f in public/js/*.js; do node --check "$f"; done
node scripts/check_modules.mjs      # 检查 import 的名字是否真的被导出，防止浏览器里整页白屏
node scripts/check_plugins.mjs      # 检查 public/plugins/* 的结构
python3 toy/build.py --local-preview   # 输出末尾应为 OK: Toy build preflight passed.
```

## License

MIT — 详见 [LICENSE](LICENSE)。
