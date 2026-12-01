# 更新日志

本仓库记录 QQ 机器人接入 DSH 的排障与桥接插件改造历程。版本号按**改造阶段**编号，不是 npm 语义化版本。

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
