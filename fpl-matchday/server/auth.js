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
  if (attempt.count > 15) return { status: 429, error: 'Too many attempts. Try again later.' };

  const name = typeof input.username === 'string' ? input.username.trim().normalize('NFKC') : '';
  const credential = /^[0-9a-f]{64}$/.test(input.credential ?? '') ? input.credential : '';
  const password = credential || (typeof input.password === 'string' ? input.password : '');
  if (!/^[\p{L}\p{N}_.-]{2,24}$/u.test(name) || password.length < 10 || password.length > 128) {
    return { status: 400, error: 'Username: 2–24 characters. Password: 10–128 characters.' };
  }
  let user;
  if (signup) {
    const invitation = typeof input.invitation === 'string' ? input.invitation.trim() : '';
    const inviteHash = await sha(invitation);
    const allowed = (env.INVITE_HASHES ?? '').split(',');
    if (!allowed.includes(inviteHash)) return { status: 403, error: 'Invalid invite code' };
    const salt = random(16);
    const passwordDigest = await passwordHash(password, salt);
    user = { id: crypto.randomUUID(), username: name };
    const insert = await env.DB.prepare(`INSERT INTO users (id, username, password_hash, salt, invitation_hash)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM users) < 3
      ON CONFLICT DO NOTHING`).bind(user.id, name, credential ? `v2$${passwordDigest}` : passwordDigest, salt, inviteHash).run();
    if (!insert.meta.changes) return { status: 409, error: 'Username or invite already used, or group full' };
    const { results: members } = await env.DB.prepare('SELECT id, username AS name FROM users ORDER BY id').all();
    if (members.length === 3) {
      await env.DB.prepare(`UPDATE rounds SET members = ? WHERE members IS NULL AND deadline > unixepoch('subsec') * 1000`)
        .bind(JSON.stringify(members)).run();
    }
  } else {
    user = await env.DB.prepare('SELECT id, username, salt, password_hash FROM users WHERE username = ?').bind(name).first();
    const modern = user?.password_hash.startsWith('v2$');
    if (user && !modern && credential && typeof input.legacyPassword !== 'string') return { status: 428, error: 'Account upgrade required' };
    const legacyPassword = credential && !modern ? input.legacyPassword : password;
    const digest = await passwordHash(typeof legacyPassword === 'string' && legacyPassword.length <= 128 ? legacyPassword : '', user?.salt ?? 'e5a2c404b48b4172a7944db5196f3f05');
    if (!user || (modern && !credential) || !equal(digest, modern ? user.password_hash.slice(3) : user.password_hash)) return { status: 401, error: 'Invalid username or password' };
    if (!modern && credential) {
      const upgraded = `v2$${await passwordHash(credential, user.salt)}`;
      const result = await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?').bind(upgraded, user.id, user.password_hash).run();
      if (!result.meta.changes) return { status: 409, error: 'Please sign in again' };
    }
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
