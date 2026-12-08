# 鲸鲸小镇 WWE

原作者：[@nds15763](https://github.com/nds15763)（guaner-334/whale-town-ui#4），这里移植成插件。

在「天梯」里加一个「WWE拳王」子榜单（我与自由练习 / 本届S赛 / 战力天梯），地图工具栏多一个 **WWE** 按钮，S 赛开打时弹出提醒，并能在全屏观战窗口里看《大师决斗》直播和回放。

## 启用

```js
// public/js/config.js
plugins: [
  { id: 'wwe', options: { apiBase: 'https://你的 WWE 服务地址' } },
],
```

| 选项 | 默认 | 说明 |
| :-- | :-- | :-- |
| `apiBase` | 必填 | WWE 后端地址，必须是 https（本机调试可以用 `http://localhost:…`）。缺了插件不会启用 |
| `duelBase` | `${apiBase}/duel` | 观战页面地址，同样只接受 https |
| `allowBetting` | `false` | 是否显示盘口和下注按钮。关着时下注请求也不会发出 |

## 会发送哪些数据

插件只和 `apiBase` 通信。本机角色的 Token 只留在 `server.py` 里，不会发给 WWE 服务。

**自动发送（轮询，每 15 秒左右）**：只有 GET，不带任何玩家数据：

- `GET /api/v1/live.json`、`GET /api/v1/phantom/dummies`

**读取本机数据（不外发）**：如果本机有入镇角色，会通过 `server.py` 的只读接口 `/local/subusers` 读取你的宠物列表，用来展示阵容。

**只在你点击按钮时发送**：

| 操作 | 接口 | 发送的内容 |
| :-- | :-- | :-- |
| 一键报名 | `POST /api/v1/tournaments/{赛季}/quick-register` | resident_id、昵称、立绘地址、阵容文字、前 3 只宠物的物种/昵称/等级/星级/属性、宣言 |
| 加入/退出匹配 | `POST /api/v1/matchmaking/join` / `leave` | resident_id、昵称、阵容文字、ELO |
| 挑战留影 | `POST /api/v1/phantom/challenge` | 留影 id、resident_id、昵称、立绘地址、宣言、宠物阵容与属性 |
| 上传立绘 | `POST /api/v1/assets/upload` | resident_id、昵称、你选的图片（base64，≤ 2MB） |
| 下注（需 `allowBetting: true`） | `POST /api/v1/tournaments/{赛季}/quick-bet` | 押哪一方、昵称 |

观战窗口是 `duelBase` 的页面，在带 `sandbox`、不发送 Referer 的 iframe 里打开。

## 与 #4 的差异

- 通过插件接口接入，不再改核心文件。
- 下注按钮和下注请求都受 `allowBetting` 控制。
- 去掉了界面上的「测试开赛弹窗」按钮和 `?wwe_sub` 网址参数。
- 图片只接受 https、WWE 后端同源或其相对路径；上传立绘限制 2MB。
- 请求失败时会提示，不再静默吞掉。
