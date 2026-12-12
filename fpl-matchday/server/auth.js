import { isStableCredentialContext, normalizeUsername, validUsername } from '../auth-input.js';

const encoder = new TextEncoder();
const day = 86_400_000;
const sessionLifetime = 90 * day;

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

async function allowAuthAttempt(request, db) {
  const window = Math.floor(Date.now() / 600_000);
  const ip = await sha(request.headers.get('CF-Connecting-IP') ?? 'local');
  const attempt = await db.prepare(`INSERT INTO login_limits VALUES (?, ?, 1)
    ON CONFLICT(ip_hash, window) DO UPDATE SET count = count + 1 RETURNING count`).bind(ip, window).first();
  return attempt.count <= 15;
}

export async function account(request, env, input, signup) {
  if (!await allowAuthAttempt(request, env.DB)) return { status: 429, error: '尝试次数过多，请稍后再试。' };

  const name = normalizeUsername(input.username);
  const credential = /^[0-9a-f]{64}$/.test(input.credential ?? '') ? input.credential : '';
  const password = credential || (typeof input.password === 'string' ? input.password : '');
  if (!validUsername(name)) return { status: 400, error: '请填写 1–24 个可见字符作为账号。' };
  if (!password) return { status: 400, error: '请输入密码。' };
  const token = random(32);
  const tokenHash = await sha(token);
  const expires = Date.now() + sessionLifetime;
  let user;
  if (signup) {
    const context = input.credentialContext ?? null;
    if (context !== null && (!credential || !isStableCredentialContext(context))) return { status: 400, error: '注册资料无效，请重试。' };
    const salt = random(16);
    const passwordDigest = await passwordHash(password, salt);
    user = { id: crypto.randomUUID(), username: name };
    // The deployed schema still requires a unique value in the old invitation column.
    const [insert] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO users (id, username, password_hash, salt, invitation_hash, credential_context)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING`)
        .bind(user.id, name, credential ? `v2$${passwordDigest}` : passwordDigest, salt, user.id, context),
      env.DB.prepare('INSERT INTO sessions SELECT ?, id, ? FROM users WHERE id = ?').bind(tokenHash, expires, user.id),
    ]);
    if (!insert.meta.changes) return { status: 409, error: '这个账号已注册，请直接登录或换一个账号。' };
  } else {
    user = await env.DB.prepare(`SELECT id, username, salt, password_hash, wrapped_draft_key, credential_context
      FROM users WHERE username = ? AND deleted_at IS NULL`).bind(name).first();
    const modern = user?.password_hash.startsWith('v2$');
    const context = user?.credential_context;
    if (credential && context && input.credentialContext !== context) {
      if (input.supportsCredentialContext !== true) return { status: 409, error: '请刷新网页后重新登录。' };
      return { status: 412, credentialContext: context, legacy: !modern, error: '请继续登录。' };
    }
    if (user && !modern && credential && typeof input.legacyPassword !== 'string') return { status: 428, error: '账号需要更新，请继续登录。' };
    const legacyPassword = credential && !modern ? input.legacyPassword : password;
    const digest = await passwordHash(typeof legacyPassword === 'string' && legacyPassword ? legacyPassword : password, user?.salt ?? 'e5a2c404b48b4172a7944db5196f3f05');
    if (!user || (modern && !credential) || !equal(digest, modern ? user.password_hash.slice(3) : user.password_hash)) return { status: 401, error: '账号或密码错误。' };
    if (user.wrapped_draft_key && input.supportsWrappedKey !== true) return { status: 409, error: '请刷新网页后重新登录。' };
    let verifiedHash = user.password_hash;
    if (!modern && credential) {
      const upgraded = `v2$${await passwordHash(credential, user.salt)}`;
      const result = await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ? AND deleted_at IS NULL').bind(upgraded, user.id, user.password_hash).run();
      if (!result.meta.changes) return { status: 409, error: '账号刚刚更新，请再登录一次。' };
      verifiedHash = upgraded;
    }
    const login = await env.DB.prepare(`INSERT INTO sessions SELECT ?, id, ? FROM users
      WHERE id = ? AND username = ? COLLATE BINARY AND password_hash = ? AND deleted_at IS NULL`)
      .bind(tokenHash, expires, user.id, user.username, verifiedHash).run();
    if (!login.meta.changes) return { status: 401, error: '账号或密码错误。' };
  }
  return {
    status: 200, token, user: { id: user.id, name: user.username },
    ...(user.wrapped_draft_key ? { wrappedDraftKey: user.wrapped_draft_key } : {}),
    ...(!signup && credential && !isStableCredentialContext(user.credential_context) ? { upgradeCredentialContext: true } : {}),
  };
}

export async function resetAccountPassword(db, id, input) {
  const { credential, credentialContext } = input ?? {};
  if (typeof credential !== 'string' || !/^[0-9a-f]{64}$/.test(credential) || !isStableCredentialContext(credentialContext)) {
    return { status: 400, error: '新密码资料无效，请重试。' };
  }
  const salt = random(16);
  const hash = `v2$${await passwordHash(credential, salt)}`;
  const [updated] = await db.batch([
    db.prepare(`UPDATE users SET password_hash = ?, salt = ?, credential_context = ?, wrapped_draft_key = NULL
      WHERE id = ? AND deleted_at IS NULL`).bind(hash, salt, credentialContext, id),
    db.prepare(`DELETE FROM sessions WHERE user_id = ? AND EXISTS (
      SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL AND password_hash = ?
    )`).bind(id, id, hash),
  ]);
  return updated.meta.changes ? { status: 200, ok: true } : { status: 404, error: '这个账号已不存在。' };
}

export async function passwordChangeContext(db, user) {
  const current = await db.prepare(`SELECT COALESCE(credential_context, username) AS context, password_hash
    FROM users WHERE id = ? AND deleted_at IS NULL`).bind(user.id).first();
  if (!current?.password_hash.startsWith('v2$')) return { status: 409, error: '请先退出并重新登录，再更改密码。' };
  return { status: 200, credentialContext: current.context };
}

export async function changeAccountPassword(request, db, user, input) {
  const { credential, previousContext, newCredential, credentialContext, wrappedDraftKey } = input ?? {};
  if (typeof previousContext !== 'string' || typeof credential !== 'string' || !/^[0-9a-f]{64}$/.test(credential)
    || typeof newCredential !== 'string' || !/^[0-9a-f]{64}$/.test(newCredential)
    || !isStableCredentialContext(credentialContext) || typeof wrappedDraftKey !== 'string' || !/^[A-Za-z0-9+/]{80}$/.test(wrappedDraftKey)) {
    return { status: 400, error: '密码资料无效，请重试。' };
  }
  if (!await allowAuthAttempt(request, db)) return { status: 429, error: '尝试次数过多，请稍后再试。' };
  const current = await db.prepare(`SELECT username, salt, password_hash, credential_context
    FROM users WHERE id = ? AND deleted_at IS NULL`).bind(user.id).first();
  if (!current?.password_hash.startsWith('v2$')) return { status: 409, error: '请先退出并重新登录，再更改密码。' };
  if (previousContext !== (current.credential_context ?? current.username)) return { status: 409, error: '账号资料已更新，请再试一次。' };
  if (!equal(await passwordHash(credential, current.salt), current.password_hash.slice(3))) {
    return { status: 403, error: '当前密码不正确。' };
  }
  const salt = random(16);
  const hash = `v2$${await passwordHash(newCredential, salt)}`;
  const [updated] = await db.batch([
    db.prepare(`UPDATE users SET password_hash = ?, salt = ?, credential_context = ?, wrapped_draft_key = ?
      WHERE id = ? AND password_hash = ? AND COALESCE(credential_context, username) = ? COLLATE BINARY
        AND deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = users.id AND expires > ?
        )`).bind(hash, salt, credentialContext, wrappedDraftKey, user.id, current.password_hash, previousContext, user.hash, Date.now()),
    db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash <> ? AND EXISTS (
      SELECT 1 FROM users WHERE id = ? AND password_hash = ? AND deleted_at IS NULL
    )`).bind(user.id, user.hash, user.id, hash),
  ]);
  return updated.meta.changes ? { status: 200, ok: true } : { status: 409, error: '账号资料已更新，请重新登录后再试。' };
}

export async function renameAccount(db, user, input) {
  const name = normalizeUsername(input?.username);
  if (!validUsername(name)) return { status: 400, error: '请填写 1–24 个可见字符作为用户名。' };
  if (name === user.name) return { status: 200, name };
  if (input.previousName !== user.name) return { status: 409, error: '用户名刚刚发生变化，请刷新后重试。' };
  const saved = await db.prepare(`UPDATE users SET username = ?1, credential_context = COALESCE(credential_context, username)
    WHERE id = ?2 AND username = ?3 COLLATE BINARY AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM users AS other WHERE other.username = ?1 AND other.id <> ?2)
    RETURNING username AS name`).bind(name, user.id, user.name).first();
  if (saved) return { status: 200, name: saved.name };
  const latest = await db.prepare('SELECT username FROM users WHERE id = ? AND deleted_at IS NULL').bind(user.id).first();
  return { status: 409, error: latest?.username === user.name ? '这个用户名已被使用。' : '用户名刚刚发生变化，请刷新后重试。' };
}

export async function updateCredentialContext(request, db, user, input) {
  const { credential, newCredential, credentialContext, wrappedDraftKey } = input ?? {};
  if (!/^[0-9a-f]{64}$/.test(credential ?? '') || !/^[0-9a-f]{64}$/.test(newCredential ?? '')
    || !isStableCredentialContext(credentialContext) || !/^[A-Za-z0-9+/]{80}$/.test(wrappedDraftKey ?? '')) {
    return { status: 400, error: '登录资料无效。' };
  }
  if (!await allowAuthAttempt(request, db)) return { status: 429, error: '尝试次数过多，请稍后再试。' };
  const current = await db.prepare('SELECT salt, password_hash, credential_context FROM users WHERE id = ? AND deleted_at IS NULL').bind(user.id).first();
  if (!current?.password_hash.startsWith('v2$')) return { status: 409, error: '请重新登录。' };
  if (isStableCredentialContext(current.credential_context)) return { status: 200, ok: true };
  if (!equal(await passwordHash(credential, current.salt), current.password_hash.slice(3))) return { status: 400, error: '登录凭据无效。' };
  const salt = random(16);
  const hash = await passwordHash(newCredential, salt);
  const updated = await db.prepare(`UPDATE users SET credential_context = ?, password_hash = ?, salt = ?, wrapped_draft_key = ?
    WHERE id = ? AND password_hash = ? AND credential_context IS ? AND deleted_at IS NULL`)
    .bind(credentialContext, `v2$${hash}`, salt, wrappedDraftKey, user.id, current.password_hash, current.credential_context).run();
  return updated.meta.changes ? { status: 200, ok: true } : { status: 409, error: '登录资料已更新。' };
}

export async function session(request, db, renew = true) {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') ?? '');
  if (!match) return null;
  const hash = await sha(match[1]);
  const now = Date.now();
  const user = await db.prepare(`SELECT users.id, users.username AS name, sessions.expires FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE token_hash = ? AND expires > ? AND users.deleted_at IS NULL`).bind(hash, now).first();
  if (!user) return null;
  const { id, name, expires } = user;
  const nextExpiry = now + sessionLifetime;
  if (renew && expires <= nextExpiry - day) {
    await db.prepare('UPDATE sessions SET expires = ? WHERE token_hash = ? AND expires > ? AND expires <= ?')
      .bind(nextExpiry, hash, now, nextExpiry - day).run();
  }
  return { id, name, hash };
}
