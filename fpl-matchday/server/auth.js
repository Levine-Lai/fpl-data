const encoder = new TextEncoder();
const day = 86_400_000;

const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
export const sha = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const random = length => hex(crypto.getRandomValues(new Uint8Array(length)));

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100_000, hash: 'SHA-256' }, key, 256));
}

function equal(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function account(request, env, input, signup) {
  const window = Math.floor(Date.now() / 600_000);
  const ip = await sha(request.headers.get('CF-Connecting-IP') ?? 'local');
  const attempt = await env.DB.prepare(`INSERT INTO login_limits VALUES (?, ?, 1)
    ON CONFLICT(ip_hash, window) DO UPDATE SET count = count + 1 RETURNING count`).bind(ip, window).first();
  if (attempt.count > 15) return { status: 429, error: '尝试次数过多，请稍后再试' };

  const name = typeof input.username === 'string' ? input.username.trim().normalize('NFKC') : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!/^[\p{L}\p{N}_.-]{2,24}$/u.test(name) || password.length < 10 || password.length > 128) {
    return { status: 400, error: '账号须为 2–24 个字，密码须为 10–128 个字符' };
  }
  let user;
  if (signup) {
    const invitation = typeof input.invitation === 'string' ? input.invitation.trim() : '';
    const inviteHash = await sha(invitation);
    const allowed = (env.INVITE_HASHES ?? '').split(',');
    if (!allowed.includes(inviteHash)) return { status: 403, error: '邀请码无效' };
    const salt = random(16);
    const passwordDigest = await passwordHash(password, salt);
    user = { id: crypto.randomUUID(), username: name };
    const insert = await env.DB.prepare(`INSERT INTO users (id, username, password_hash, salt, invitation_hash)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM users) < 3
      ON CONFLICT DO NOTHING`).bind(user.id, name, passwordDigest, salt, inviteHash).run();
    if (!insert.meta.changes) return { status: 409, error: '账号或邀请码已使用，或测试名额已满' };
    const { results: members } = await env.DB.prepare('SELECT id, username AS name FROM users ORDER BY id').all();
    if (members.length === 3) {
      await env.DB.prepare(`UPDATE rounds SET members = ? WHERE members IS NULL AND deadline > unixepoch('subsec') * 1000`)
        .bind(JSON.stringify(members)).run();
    }
  } else {
    user = await env.DB.prepare('SELECT id, username, salt, password_hash FROM users WHERE username = ?').bind(name).first();
    const digest = await passwordHash(password, user?.salt ?? 'e5a2c404b48b4172a7944db5196f3f05');
    if (!user || !equal(digest, user.password_hash)) return { status: 401, error: '账号或密码错误' };
  }
  const token = random(32);
  await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await sha(token), user.id, Date.now() + day * 7).run();
  return { status: 200, token, user: { id: user.id, name: user.username } };
}

export async function session(request, db) {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') ?? '');
  if (!match) return null;
  const hash = await sha(match[1]);
  const user = await db.prepare(`SELECT users.id, users.username AS name FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires > ?`).bind(hash, Date.now()).first();
  return user ? { ...user, hash } : null;
}
