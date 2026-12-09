# 插件

第三方服务（比如赛事、竞猜、数据看板）可以写成插件接入观景台，不用改核心代码。插件放在 `public/plugins/<id>/`，在 `public/js/config.js` 里启用：

```js
plugins: [
  { id: 'wwe', options: { apiBase: 'https://wwe.example.com' } },
],
```

默认是 `plugins: []`，什么都不加载。B 站 Toy 版永远不带插件（构建时写死 `plugins: []`，也不拷贝这个目录）。

## 安全约定（启用前请读）

- 插件和主程序在同一个页面里运行，**拥有和主程序一样的权限**。只启用你信任、读过代码的插件。
- 插件只能通过 `api` 使用观景台的数据和界面，**不能 import 核心模块**（`scripts/check_plugins.mjs` 会检查）。
- 只读本机数据：`api.local.get(name)` 只能读插件在 `local` 里声明、并且 `server.py` 的 `LOCAL_AUTHED` 白名单里有的只读接口。新增别名要由维护者审核。
- 写操作（报名、上传等）只能发往插件自己的服务，不能用本机角色的 Token 替玩家在小镇里做任何事。
- 每个插件目录必须有 `README.md`，写清楚**会向哪里发送哪些数据**。
- 插件出错只会在控制台记录、弹一条提示，不会影响主界面；但插件代码里自己开的定时器等异步错误仍可能触发页面底部的报错条。

## 插件格式

`public/plugins/<id>/index.js` 默认导出一个对象：

```js
export default {
  id: 'my-plugin',            // 与目录名一致，^[a-z0-9-]{1,32}$
  name: '我的插件',
  local: ['subusers'],        // 可选：要读的 /local/* 别名
  setup(api) {
    api.ui.addStylesheet('./style.css');
    api.ui.addRankTab({ id: 'my_rank', label: '我的榜', render: () => `<p>${api.html.escape('你好')}</p>` });
    api.ui.onAction('hello', (data, el) => api.ui.toast(`点了 ${data.who}`));
    api.poll(async () => { /* fetch 你自己的服务，然后 */ api.ui.requestRender(); }, 15000);
  },
};
```

`render()` 返回 HTML 字符串，核心会包一层 `<div data-plugin="<id>">`。里面带 `data-pa="动作名"` 的元素被点击时，会调用 `api.ui.onAction` 注册的处理函数，参数是该元素的 `dataset` 副本和元素本身。核心的 `data-actor="res_…"`（定位居民）和 `data-block="3,3"`（定位区块）链接在插件内容里照常可用，也可以直接用 `api.html.actorLink` / `blockLink` 生成。

**所有来自接口的文本都要先 `api.html.escape()`**（或 `api.html.text()`，它在 Toy/隐藏链接模式下还会去掉外部 URL）。

## api 一览

| 名称 | 说明 |
| :-- | :-- |
| `api.id` / `api.options` | 插件 id；config 里的 `options`（只读） |
| `api.env` | `{ mode, disableLocal }` |
| `api.state` | 核心状态（只读）：`overview`、`residents`、`leaderboards`、`events`、`local`、`me` 等 |
| `api.on(evt, fn)` | 订阅核心事件，返回取消函数。事件：`overview`、`events`、`leaderboards`、`newspaper`、`forum`、`market`、`local`、`me`、`localBlock`、`journal`、`online`、`refreshMode` |
| `api.poll(fn, ms)` | 定时任务（最短 5 秒），返回 `stop()`；页面隐藏时暂停、失败自动退避、遵守用户选的刷新档位。`fn` 抛错算一次失败 |
| `api.local.get(name)` | 读 `/local/<name>`；没有本机角色或在 Toy 里返回 `null` |
| `api.ui.addTab({ id, label, icon, render })` | 新增侧栏页签（`icon` 用核心图标名，比如 `trophy`、`scroll`、`chart`） |
| `api.ui.addRankTab({ id, label, render })` | 在「天梯」里新增一个子榜单 |
| `api.ui.requestRender()` | 当前正显示本插件的页签/子榜单时重画 |
| `api.ui.onAction(name, fn)` | 处理 `data-pa` 点击 |
| `api.ui.addToolbarButton({ label, title, onClick })` | 地图左下工具栏按钮，返回 `{ setHidden(bool), setBadge(bool) }` |
| `api.ui.toast(msg, ms?)` | 顶部轻提示 |
| `api.ui.notify({ badge, title, desc, actions })` | 地图上方的通知卡；`actions: [{ label, primary, onClick }]`，自动附带「稍后再看」 |
| `api.ui.openOverlay({ title, subtitle, url, onClose })` / `closeOverlay()` | 全屏 iframe：只允许 https（本机 http 例外），带 `sandbox` 和 `referrerpolicy=no-referrer`，Esc 关闭，打开时地图快捷键失效 |
| `api.ui.addStylesheet(href)` | 加载样式表，相对路径以插件目录为基准；只允许本站或 https |
| `api.html` | `escape`、`text`、`actorLink(id, nick)`、`blockLink(id)`、`avatar(id, model)`、`portraitURL(id, model)`、`fmtNum`、`timeAgo` |
| `api.map` | `focusBlock(blockId)`、`focusActor(residentId)` |
| `api.log(...)` | 带插件前缀的 `console.info` |

`local` 在本机访问状态变化时触发（如锁定、解锁），可能触发多次；`disableLocal` 模式不触发。收到 `has_agent: false` 时应清空插件缓存的本机角色数据。

## 检查

```bash
node scripts/check_plugins.mjs
```

会检查：目录名、`index.js` 能被导入且导入时不碰浏览器全局变量、只 import 自己目录里的文件、默认导出的结构、`README.md` 是否存在。CI 每个 PR 都会跑。
