# 更新日志

本仓库记录 QQ 机器人接入 DSH 的排障与桥接插件改造历程。版本号按**改造阶段**编号，不是 npm 语义化版本。

---

## v5 — 心跳只发不收：半死连接收不到消息（2026-12-04）

**症状**：QQ 那边发消息，AI 这边毫无反应；但 AI 没崩、进程都在、凭据正常、日志里也没有任何报错。等一段时间（这次 45 分钟）又自己好了。会话日志里能定位到断点：某轮正常 `turn/end` 之后，下一条用户消息**从来没有进入过会话**——不是被拒绝，是根本没送到。

**根因**：WebSocket 连上了、心跳也在发，但**收到 `HEARTBEAT_ACK` 是空 `break`**。整个客户端没有任何"发了心跳没回音"的计时器，唯一的看门狗只管"连上之后等 HELLO"那一下。于是连接一旦半死（TCP 还在 Established、对端不再推事件），本地收不到 close 事件，`scheduleReconnect()` 永远不触发，插件一直以为自己活着。

**修法**（`dist/qq/client.js`，三处）：

- 加字段 `lastAckAt = 0`。
- `case QqOpCode.HEARTBEAT_ACK:` 里记 `this.lastAckAt = Date.now()`（原来是空 `break`）。
- `startHeartbeat(intervalMs)`：定时器里先算 `silent = Date.now() - this.lastAckAt`，超过 `intervalMs * 2 + 5000` 就判定半死——`clearHeartbeat()`、`ws.terminate()`（硬断，不走关闭握手）、`this.ws = null`、`scheduleReconnect()`。没超时就照常发心跳。

**验证**：`node --check` 通过；插件重载后连接数正常，QQ 入站恢复。

**教训**：心跳不是"发出去就算活着"。只发不收的心跳等于没有心跳——对端静默时，本地认为一切正常。凡是长连接，ACK 必须有一个超时兜底，否则 `close` 就是唯一的重连入口，而半死连接永远不给 `close`。

**另一个坑**：这个插件包只有 `dist`，没有源码。改的是编译产物，上游升一次版本就冲掉。改前必须备份（`client.js.bak-<时间戳>-heartbeat`），改后要在 `node --check` 上过一遍——用脚本按行号 splice 拼接，比字符串 replace 安全，因为 `dist` 里的模板字面量很容易被转义吃掉。

---

## v4 — 插件卸载不干净：四类"关不掉"（2026-12-02 ~ 12-03）

v3 解决了消息投递，这一轮解决"插件反复重载后越来越糟"。四个症状看着无关，根因是一类：DSH 的插件生命周期有两套写法，用错一套就静默失效——不报错、不崩溃，只是清理永远不执行。

**症状一：WebSocket 连接只增不减。** 每次 `set_plugin enabled:false→true`，到 QQ 网关的 TCP 连接就多一条；消息越来越慢，QQ 那头像同时开了好几个客户端。

根因：`ctx.on('dispose', ...)` 在 cordis 里**不是事件名**。翻安装目录 618 个官方插件，0 处用 `on('dispose')`，618 处用 `ctx.effect()`，43 处 `return { dispose }`。我们的清理钩子从来没被调用过，`client.stop()` 一次都没跑到。

修法：
- `eventCtx.on('dispose', () => rootDispose())` → `eventCtx.effect(() => rootDispose)`。effect 回调返回函数时，cordis 在 fiber dispose 时收集并执行（`cordis/lib/index.js` 的 `_execute`）。
- WS 客户端三层保险：own-connection 守卫（过期连接的 close 不再处理）、`isClosing` 守卫（卸载后不重连、不处理 open/message）、npm `ws` 替代 Node 内置 WebSocket 以便 `terminate()` 硬断——内置 undici WebSocket 没有 terminate、不暴露底层 socket，`close()` 之后 TCP 还挂着。

验证：enable→disable→enable 两轮，连接数稳定不增长。改动前泄漏的那条只能重启清。

**症状二：配置路由 disable 之后还在。** 插件 disabled 状态 `GET /plugins/dsh-qqbot-bridge/config` 仍返回 200，重新 enable 直接报 `webserver: duplicate exact route` 激活失败。

根因：路由注册写在 `createWiring()` 之前，wiring 一抛错，注销钩子还没挂上，路由就永久留在 webServer 的 exact Map 里。

修法：`apply` 注册前先探测 `ctx.get('webServer').exact.has(path)`（公开 Map，不碰内部方法），已存在就跳过注册。桩测试 7/7 通过。

**症状三：整个插件激活失败，报 `unit 'qqbot_control_target': file is not valid JSON`，文件肉眼看着合法。**

根因：文件开头有 3 字节 UTF-8 BOM（某次 PowerShell `Set-Content -Encoding UTF8` 写进去的），storage 层 `JSON.parse` 读整份就炸。扫了 storages 下全部 JSON，只有这一个带 BOM。

修法：去掉 BOM 重写。**教训：改 storage 文件一律写无 BOM 的 UTF-8。**

**症状四：profile patch 里的 `disabled: true` 完全无效。** plugin_manager 自己会往 patch 写这个键，但 patch 实现只认 `enabled`；配置卡片里的 `enabled: false` 也只是插件配置、不是开关。

修法：条目级写 `enabled: true/false`，并记住 patch 后写覆盖先写。

**顺带两个小问题：**
- i18n 键名写错：`commands.sessions.footerSelectSessions` 字典里没有，正确的是 `commands.paging.footerSelectSessions`。脚本比对全部 194 个硬编码 `t()` 键 vs 233 个字典键，只此一处缺失。
- 多会话选不了：机器人列出"当前有 N 个运行中会话，回序号选择"后，用户回 `1` 或 `1. 标题` 仍重复弹列表——入站只认 `/会话 1`。加了 5 分钟有效的 `pickPending` 拦截，纯数字和"数字. 标题"都接受，写回绑定目标并回一句"接到正在运行的会话「…」"。

**重载批处理**：host 端代码改动 HMR 不重建模块，必须 `set_plugin enabled:false→true`；但这一轮修的就是卸载不干净，所以每次验证都要同时盯连接数和路由表，不能只看 `enabled` 状态。

---

## v3 — 死绑定检测与自动重新接管（2026-12-01）

**问题**：v2 的默认落点会在首次接管后把会话号写进控制目标表（`qqbot_control_target.json`）。之后每条消息走到 `resolveSessionId` 时，只要绑定表里有 `sessionId` 就直接返回，不再判断那个会话是否还在运行。一旦目标会话被归档或停掉（隔天、换会话、开新对话），所有 QQ 消息都会继续投进这个死会话，永远到不了当前正在用的窗口。表现是"手机发了消息，AI 没反应"，但网关其实收到了。

**修法**（`dist/inbound/pipeline.js` 的 `resolveSessionId`）：
- 取出绑定目标后，先 `control.isLive(current.sessionId)` 判活。
- 仍活跃：尊重绑定，照旧返回。
- 已失效：`clearTarget` 清掉死绑定，再落到 `adoptLiveSession` 按"正在运行且最近对话"重新接管。
- 一个候选直接进；多个候选列出来让用户选；一个都没有才按旧逻辑新建。

**验证**：清掉旧绑定、重载插件后，从手机 QQ 发一条普通消息，消息直接出现在当前运行的会话窗口，无需 `/切换`。用户确认收到，修复生效。

**重载坑**（这次卡了很久）：
- 改 `node_modules` 里的文件不生效，必须改工作区 link 源 `dsh-qqbot-bridge-local`（`~/.dsh/profiles/desktop/node_modules/dsh-qqbot-bridge` 是指向它的 junction）。
- DSH 的 HMR 只重载配置、不重建模块，host 端代码改动要走一次 `set_plugin enabled:false→true` 才加载新代码。
- `set_plugin enabled=false` 曾返回"调用被中断、结果未知"，照工具语义不敢盲重试；查状态发现其实已 disable，再 enable 才恢复。**结果未知时先查外部状态，别急着重试。**

---

## v2 — 默认落点：消息进"正在运行"的会话（2026-11-30 深夜）

**问题**：上游行为下，QQ 消息和本机 WebUI 是两个入口、两个会话，QQ 发的消息进不了当前正在聊的窗口；每次都得 `/切换` 或 `/会话` 手动选。

**做法**：
- `control.js` 新增 `isLive(sessionId)`（判 agent 是否还在、`ownedHandles` 是否持有）与 `listLiveSessions(workspaceId)`（列未归档、非 subagent、仍 live 的会话，按最近活动倒序）。
- `pipeline.js` 新增 `adoptLiveSession`：未选中态时，只有一个活跃会话直接接管并写回绑定；多个则发卡片让用户选；零个才新建。
- `i18n` 加 `adoptLiveDone` / `pickRunningHeader` 两条提示。
- 首次接管后绑定表 `sessionId` 自动落到当前会话，默认落点生效。

**埋下的坑**：接管时用 `setTarget` 把会话号固化进绑定表，之后 `resolveSessionId` 见到 `sessionId` 就直接返回，不再判活——这正是 v3 要修的死绑定问题。

---

## v1 — 上游原始行为（绑定写死，2026-11-30 之前）

- 来源：`Jiangsubei/dsh-qqbot-bridge` 0.1.5，`node_modules` 安装版。
- 未选中会话时，普通消息走 `allow_create_session` 在默认工作区新建空白会话并转发；或用 `/切换` `/会话` 手动指定。
- 绑定表一旦写了 `sessionId` 就永久返回它，不判活、不接管当前窗口。
- 两个入口 ≠ 两个 AI：QQ 一个会话、本机一个会话，共享记忆但不共享逐句对话流。
