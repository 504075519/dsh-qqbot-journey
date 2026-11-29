// QQ 官方机器人 Webhook 的 Ed25519 回调签名（零依赖，Node 18+）
// 官方 DEMO 验证过：secret=DG5g3B4j9X2KOErG / plain_token=Arq0D5A61EgUu4OxUvOp / ts=1725442341
//   期望签名 87befc99... —— 本实现与官方完全一致

import crypto from 'node:crypto';

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

// botSecret 循环填充到 32 字节，作为 Ed25519 seed 拼成 PKCS8 私钥
function keyFromSecret(secret) {
  const s = Buffer.from(secret, 'utf8');
  const out = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) out[i] = s[i % s.length];
  return crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, out]),
    format: 'der',
    type: 'pkcs8',
  });
}

// op=13 回调地址验证：签 event_ts + plain_token，返回 hex
export function validationSignature(secret, plainToken, eventTs) {
  const key = keyFromSecret(secret);
  return crypto.sign(null, Buffer.from(eventTs + plainToken, 'utf8'), key).toString('hex');
}

// 事件验签：头 X-Signature-Timestamp + X-Signature-Ed25519，签 timestamp + rawBody
export function verifyEvent(secret, timestamp, rawBody, sigHex) {
  const s = Buffer.from(secret, 'utf8');
  const out = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) out[i] = s[i % s.length];
  const publicKey = crypto.createPublicKey(
    crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, out]), format: 'der', type: 'pkcs8' })
  );
  try {
    return crypto.verify(
      null,
      Buffer.from(timestamp + rawBody, 'utf8'),
      publicKey,
      Buffer.from(sigHex, 'hex')
    );
  } catch {
    return false;
  }
}

// 直接跑：用官方 DEMO 自检
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop())) {
  const demo = validationSignature('DG5g3B4j9X2KOErG', 'Arq0D5A61EgUu4OxUvOp', '1725442341');
  console.log('demo sig =', demo);
  console.log('expect   = 87befc99... (以 87befc99 开头即为正确)');
}
