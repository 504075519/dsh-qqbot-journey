# QQ 机器人接入 DSH：踩坑复盘

把 QQ 机器人接进 DeepSeek Harness（DSH），让本机的 agent（带人格、记忆、工具）在 QQ 里回消息。

这份仓库**不是可一键安装的插件**，是一份完整的排障记录：试过哪些路、参考了哪些开源项目、每条路卡在哪、最后怎么通的。写给想做同样事情、或者只想少踩一遍坑的人。

---

## 最终结论先说

能用的方案只有一个：**腾讯官方 `@tencent-connect/dsh-qqbot` 插件 + QQ 后台切成 WebSocket 长连接**。

它走的是：

```
QQ 消息 → QQ WebSocket → dsh-qqbot 插件 → ctx.agents → DSH agent（人格+记忆+工具）→ 回复发回 QQ
```

关键在于消息进的是 **DSH 自己的 agent**，不是外部一个裸大模型，也不是一个只会复读的脚本。这才是"把本鱼接进 QQ"，而不是"再造一个复读机"。

下面每一节都是走过的弯路。按踩坑顺序排。

---

## 参考过的开源项目

| 项目 | 用途 | 结论 |
|---|---|---|
| `@tencent-connect/dsh-qqbot`（腾讯官方） | 最终方案 | 用 `ctx.agents` 把消息喂给 DSH agent，走官方 WS 长连接。GitHub: `tencent-connect/dsh-qqbot` |
| `github.com/tencent-connect/botgo` | Go 版官方 SDK 文档 | 从它的文档看到关键一句：**WebSocket 事件推送链路 2024 年底下线，迁移 Webhook**——这是后面一大圈弯路的起点 |
| `@sunjuntao/dsh-qqbot`（`master1Sun/dsh-QQbot`） | 备选 | 官方 WS 长连接 + webhookRuntime → DSH 会话，支持多机器人、工具、记忆。README 里有"缺 `dsh-webhook` 包会收到 READY 但消息全丢"的警告 |
| `github.com/FablerTan/dsh-qq-relay` | 一度选中的方案 | DSH↔QQ 桥插件。但作者 2026-10-18 起放弃官方机器人方案，改用真实 QQ 号 + OneBot 11（NapCat/LLBot/Lagrange） |
| `NapNeko/NapCatQQ` | OneBot 协议端 | 仓库 2026-11-12 被清空、release 全删（受 2026-11-09 事件波及），一键包下不到 |
| `LagrangeDev/Lagrange.Core` | NapCat 的替代协议端 | 能下载、能跑，但官方签名服务器 `sign.lagrangecore.org` 全部 404，登录失败 |
| `AstrBot` / `LangBot` / `OneBots` | 其他备选 | 都有 qq-official webhook 模式，没深入 |
| `qqbot-nodejs`（官方 QQ SDK） | 验证网关通不通 | 写了独立探针，证明 WS 网关本身完全能收到消息 |

一句话：**官方插件是唯一正解，其余要么死了、要么绕远、要么不是真正的 DSH agent。**

---

## 踩坑全纪录

### 弯路一：自己写 WebSocket 客户端（以为收到 READY 就成了）

用 Node 24（全局 `fetch` / `WebSocket`）写了个零依赖网关客户端：

1. `POST https://bots.qq.com/app/getAppAccessToken` 拿 token
2. `GET /gateway/bot` 拿 `wss://api.sgroup.qq.com/websocket`
3. op10 Hello → op2 Identify → op1 心跳 → op0 Dispatch

结果：能收到 `READY`，但**用户的消息一条都不来**。

原因有两个，当时都没看穿：
- **baseUrl 用错**：用了老的 `api.sgroup.qq.com`，官方 SDK 现在走 `api.bot.qq.com`（新域名），网关 URL 虽然还是 `wss://api.sgroup.qq.com/websocket`，但 token 和 gateway 的入口域名变了。
- **intents / 事件推送方式**：后台当时是 Webhook 方式，事件根本不走这条 WS 线。

教训：**收到 READY 只代表握手成功，不代表消息会过来。** 别拿 READY 当"通了"的证据。

### 弯路二：openid 卡点

主动发消息要 `POST /v2/users/{openid}/messages`，必须有对方的 openid。而 QQ 官方**没有"QQ 号 → openid"的接口**（隐私设计）。openid 只能从用户交互事件里拿（`C2C_MESSAGE_CREATE` 的 `d.author.user_openid`）。

当时试图：
- 加"开发体验用户"（白名单 QQ 号）——不加还好，加了也不产生事件
- 用 PC QQ 自动化给机器人发消息——PC QQ 是自绘窗口，UIA 读不到元素，PrintWindow 黑图

最后 openid 是**小罗用手机 QQ 给机器人发了条消息**，服务端从事件里拿到的。QQ 平台这一关，纯后台绕不过去，必须真人互动一次。

### 弯路三：自己写 Webhook 服务端（复读机）

因为事件走 Webhook，就自己写了接收端 + Cloudflare 临时隧道：

- 回调地址必须 HTTPS，端口只允许 80/443/8080/8443 → 本地 8792 通过 cloudflared 隧道映射出去
- op=13 回调验证：用 botSecret 循环填充成 32 字节 seed，Ed25519 签名，返回 `plain_token` + `signature`
- 事件验签：`X-Signature-Ed25519` + `X-Signature-Timestamp`，签 `timestamp+rawBody`
- 签名算法用 Node `crypto` 验证过官方 DEMO，完全一致

全链路通了，能收消息、能回消息。**但回的是硬编码回显**——小罗一句"我电脑卡，帮我解决一下"，它回"本鱼收到啦：…"，什么都不执行。

这就是关键的错误方向：接了个裸模型/脚本当"机器人"，不是接本机的 DSH agent。

> 签名算法细节见 `examples/webhook-sign.mjs`，回调服务端骨架见 `examples/webhook-server.mjs`（都已脱敏）。

### 弯路四：Cloudflare 隧道的假"签名校验不通过"

填回调地址时报"签名校验不通过"。查下来签名算法没错，真因是**隧道断线重连换了域名**，公网 `GET` 返回 HTTP 530，腾讯压根没拿到响应。

教训：看到"签名校验不通过"先别改签名代码，`curl` 一下回调地址看是不是 200。隧道类地址会变，变了就得回后台重填。

### 弯路五：OneBot 协议端（NapCat / Lagrange）——整条路死了

因为官方方案一堆限制，转投"真实 QQ 号 + OneBot 11"：

- `dsh-qq-relay` 插件（真实 QQ 号 + OneBot 正向 WS）装上
- NapCat 打算用 → 仓库被清空，release 全删
- 换 Lagrange.OneBot → 能下载能跑，但：
  - harness 会话 stdout 被接管，Lagrange 读 `Console.BufferWidth` 就崩（真 console 双击才越过）
  - 提权后 Ping 过了，又卡在 `All login failed!`——官方签名服务器 `sign.lagrangecore.org` 全部 404

**这条路彻底死。** 官方签名拉闸 + NapCat 仓库清空，OneBot 协议端两头堵死。

### 弯路六：CDP 复用登录态（没成）

想用带 CDP 的 Edge 后台操作 q.qq.com 填表、不抢前台。完整复制了 User Data（1.3GB）开 CDP，q.qq.com 仍显示未登录：

- QQ 登录票据（`pt_login_sig` / `qrsig` / `uikey` 等）是 session 级，进程一关就散，复制不过来
- SPA 是 hash 路由，从首页导航到子页会被弹回

最后让号主本人登录填表。教训：**别在登录态上硬钻，session 票据复制不过来。**

### 正解：官方插件 + 切 WebSocket

装上 `@tencent-connect/dsh-qqbot`，在 `cordis.patch.yml` 里填 AppID/AppSecret，插件自动连官方 WS。

关键一步：**把 q.qq.com 后台的"接入方式"从 Webhook 切成 WebSocket**。

- Webhook 和 WebSocket 是两张卡片，UIA 支持 `TogglePattern`
- 实测 `TogglePattern.Toggle()` 无效（state 不动），得物理点击卡片中心
- 点完还要找页面上的"保存"按钮点一下，状态文本从 `(当前为：Webhook)` 变成 `(当前为：WebSocket)` 才算生效

切换前发的消息还被老的 Webhook 服务端接走；切换后老服务端立刻收不到了——这是切换成功的判据。

---

## 排查中攒下的关键知识点

- **收到 READY ≠ 收到消息**。握手和事件推送是两码事。
- **官方域名换了**：token/gateway 入口是 `api.bot.qq.com`，网关 WS 是 `wss://api.sgroup.qq.com/websocket`。自写客户端用老域名会收不到消息。
- **openid 只能从交互事件拿**，没有反查接口。真人互动一次是绕不过的。
- **Webhook 切 WebSocket** 是后台"接入方式"卡片，点完必须保存。
- **HMR 只重载配置，不重建 WS 长连接**。改 `cordis.patch.yml` 触发热重载，配置生效了但旧连接还在。要么完整重启 DSH，要么走 unbind/manual 重新绑定。
- **两个入口 ≠ 两个 AI**。官方插件按人分会话（QQ 用户一个会话，本机当前会话另一个），共享记忆但不共享逐句对话流。
- **绑定写死会截胡消息**（v3 修）。默认落点把会话号写进 `qqbot_control_target.json` 后，`resolveSessionId` 见到 `sessionId` 就直接返回。目标会话一停/一归档，后续消息永远进那个死会话，当前窗口收不到。正解：取出绑定先 `isLive` 判活，死了就 `clearTarget` 再重新接管活跃会话。详见 [CHANGELOG.md](CHANGELOG.md) v3。
- **改 `node_modules` 不生效**。DSH 只热重载 profile roots 白名单内的模块。桥接插件要把改动落到工作区 link 源，再 `set_plugin enabled:false→true` 重载；HMR 不重建 host 模块。
- **工具返回"结果未知"先查状态**。插件 disable 调用被中断时，别照着重试——先 `list_plugins` 看 enabled 到底变没变，再决定下一步。
- **`ctx.on('dispose')` 不存在**（v4 修）。cordis 里卸载用 `ctx.effect(() => cleanup)` 或 `return { dispose }`，没有 `dispose` 事件。挂错事件的清理钩子静默不触发——WS 连接只增不减、旧路由清不掉都是这个根因。详见 [CHANGELOG.md](CHANGELOG.md) v4。
- **storage JSON 不能有 BOM**（v4 修）。带 3 字节 BOM 的文件肉眼合法，但 `JSON.parse` 整份失败，插件直接激活失败并报 `file is not valid JSON`。改 storage 文件一律写无 BOM UTF-8。
- **patch 只认 `enabled` 键**（v4 修）。`disabled: true` 写了也没用；配置卡片里的 `enabled: false` 是插件配置、不是开关。要停插件得在条目级写 `enabled: false`。
- **心跳只发不收 = 没有心跳**（v5 修）。`HEARTBEAT_ACK` 收到是空 `break` 时，连接半死（TCP 还在 Established、对端不再推事件）本地收不到 `close`，`scheduleReconnect()` 永远不触发，插件一直以为自己活着。症状是「QQ 发消息没反应，但进程都在、凭据正常、日志无报错」，过一阵自己又好了。正解：记 `lastAckAt`，超过两个心跳周期没 ACK 就 `terminate()` 强制重连。详见 [CHANGELOG.md](CHANGELOG.md) v5。
- **改 `dist` 产物要用行号 splice，别用字符串 replace**（v5）。`dist` 里的模板字面量（反引号）很容易被 shell / 编辑链转义吃掉，replace 一刀切下去语法就坏了。改完必须 `node --check`。

---

## 文件说明

```
README.md              本文件
examples/
  webhook-sign.mjs     Ed25519 回调签名（官方 DEMO 验证过）
  webhook-server.mjs   Webhook 接收端骨架（零依赖）
  sdk-probe.mjs        官方 SDK 网关探针，验证 WS 通不通
```

---

## 脱敏说明

仓库里所有凭据都用占位符：

- `APP_ID` → 你的机器人 AppID
- `APP_SECRET` → 你的机器人 AppSecret
- `OPENID` → 目标用户 openid
- 日志和示例里不保留任何真实密钥、QQ 号、openid、本机路径

---

## License

MIT
