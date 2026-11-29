// QQ 官方机器人 Webhook 接收端骨架（零依赖，Node 18+）
// 这是走过弯路那版的脱敏骨架——它能收消息、能回消息，但回的是裸模型/回显，
// 不是真正的 DSH agent。放在这里是为了记路，正解请用官方 @tencent-connect/dsh-qqbot 插件。
//
// 用法：
//   APP_ID=xxx APP_SECRET=yyy PORT=8792 node webhook-server.mjs
//   回调地址必须 HTTPS、端口 80/443/8080/8443，本地端口靠隧道映射出去。

import http from 'node:http';
import crypto from 'node:crypto';

const APPID = process.env.APP_ID || 'APP_ID';
const SECRET = process.env.APP_SECRET || 'APP_SECRET';
const PORT = Number(process.env.PORT || 8792);
const API = process.env.QQ_API || 'https://api.sgroup.qq.com';
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';

// ---- Ed25519 签名（见 webhook-sign.mjs）----
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
function keys(secret) {
  const s = Buffer.from(secret, 'utf8');
  const out = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) out[i] = s[i % s.length];
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, out]), format: 'der', type: 'pkcs8' });
  return { priv, pub: crypto.createPublicKey(priv) };
}
const { priv, pub } = keys(SECRET);
const sign = msg => crypto.sign(null, Buffer.from(msg, 'utf8'), priv).toString('hex');
const verify = (msg, sigHex) => {
  try { return crypto.verify(null, Buffer.from(msg, 'utf8'), pub, Buffer.from(sigHex, 'hex')); }
  catch { return false; }
};

// ---- Access Token（提前 60s 刷新）----
let token = { value: '', expireAt: 0 };
async function getToken() {
  if (token.value && Date.now() < token.expireAt - 60000) return token.value;
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appId: APPID, clientSecret: SECRET }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('getAppAccessToken failed: ' + JSON.stringify(j));
  token = { value: j.access_token, expireAt: Date.now() + (Number(j.expires_in) || 7200) * 1000 };
  return token.value;
}

// ---- 主动发消息 ----
let msgSeq = 0;
async function sendMessage(openid, content, msgId, isGroup = false) {
  const t = await getToken();
  const url = isGroup
    ? `${API}/v2/groups/${openid}/messages`
    : `${API}/v2/users/${openid}/messages`;
  const body = { msg_type: 0, content };
  if (msgId) { body.msg_id = msgId; body.msg_seq = ++msgSeq; }
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `QQBot ${t}` },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.text() };
}

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');

  if (req.method === 'GET' && (req.url === '/' || req.url === '/ping')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, service: 'qq-webhook' }));
  }
  if (req.method !== 'POST') { res.writeHead(404); return res.end('not found'); }
  log('POST', req.url, 'len', raw.length, 'ua', req.headers['user-agent'] || '');

  // 事件验签
  const sig = req.headers['x-signature-ed25519'];
  const ts = req.headers['x-signature-timestamp'];
  if (sig && ts) {
    if (!verify(ts + raw, sig)) {
      res.writeHead(401); return res.end('{"error":"bad signature"}');
    }
  }

  let payload;
  try { payload = JSON.parse(raw); }
  catch { res.writeHead(400); return res.end('bad json'); }

  // op=13 回调地址验证
  if (payload.op === 13) {
    const pt = payload.d?.plain_token || '';
    const ets = payload.d?.event_ts || '';
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ plain_token: pt, signature: sign(ets + pt) }));
  }

  // op=0 事件分发
  if (payload.op === 0) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    const t = payload.t;
    const d = payload.d || {};
    log('event', t);
    if (t === 'C2C_MESSAGE_CREATE') {
      const openid = d.author?.user_openid;
      const content = String(d.content || '').trim();
      // ⚠️ 这里就是弯路所在：要接真正的 agent，而不是回显或裸模型。
      // 正解是把 content 交给 ctx.agents（DSH agent），拿回复再 sendMessage。
      // if (openid) await sendMessage(openid, await agentReply(content), d.id);
    }
    return;
  }

  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, op: payload.op }));
});

server.listen(PORT, '0.0.0.0', () => log(`webhook listening 0.0.0.0:${PORT}`));
