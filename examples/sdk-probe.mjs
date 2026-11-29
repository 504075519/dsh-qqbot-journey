// 用官方 SDK 直接连网关，验证 WS 到底通不通、能收到什么事件。
// 这是定位"官方插件收不到消息"的关键探针——它证明了网关本身没问题。
//
// 用法：
//   npm i @tencent-connect/qqbot-nodejs
//   APP_ID=xxx APP_SECRET=yyy node sdk-probe.mjs
//
// 会打印 POST getAppAccessToken → GET /gateway → WebSocket connected → READY，
// 以及后续每条 C2C_MESSAGE_CREATE 的 content/author/msgId。

const APP_ID = process.env.APP_ID || 'APP_ID';
const APP_SECRET = process.env.APP_SECRET || 'APP_SECRET';

const { QQBot } = await import('@tencent-connect/qqbot-nodejs');

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

const logger = {
  info: (...a) => log('INFO', ...a),
  warn: (...a) => log('WARN', ...a),
  error: (...a) => log('ERROR', ...a),
  debug: (...a) => log('DEBUG', ...a),
};

// 关键：baseUrl / tokenBaseUrl 用 api.bot.qq.com（新域名），不是老的 api.sgroup.qq.com
const bot = new QQBot({
  appId: APP_ID,
  appSecret: APP_SECRET,
  transport: 'websocket',
  baseUrl: 'https://api.bot.qq.com',
  tokenBaseUrl: 'https://api.bot.qq.com',
  logger,
});

bot.on('ready', d => log('READY', d));
bot.on('resumed', d => log('RESUMED', d));
bot.on('error', e => log('BOT-ERROR', e?.message ?? e));
bot.on('disconnected', e => log('DISCONNECTED', e));
bot.on('message', ctx => {
  log('MESSAGE', JSON.stringify({
    content: ctx.message?.content,
    author: ctx.message?.author,
    scope: ctx.replyTarget?.scope,
    targetId: ctx.replyTarget?.targetId,
    msgId: ctx.replyTarget?.msgId,
  }));
});

log('STARTING');
try {
  await bot.start();
  log('STARTED');
} catch (e) {
  log('START-FAIL', e?.stack ?? String(e));
}

// 跑 5 分钟后自动停，方便一次性验证
setTimeout(async () => {
  log('DONE, stopping');
  try { await bot.stop(); } catch {}
  process.exit(0);
}, 300000);
