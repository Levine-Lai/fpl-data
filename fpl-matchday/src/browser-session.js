const legacyTokenKey = 'matchday-v1';
const legacyKey = `${legacyTokenKey}:key`;
export const browserSessionKey = `${legacyTokenKey}:session`;

const stores = ['localStorage', 'sessionStorage'];
const complete = session => typeof session?.token === 'string' && session.token &&
  typeof session.privateKey === 'string' && session.privateKey;

function read(storage) {
  const session = JSON.parse(storage.getItem(browserSessionKey));
  return complete(session) ? session : null;
}

function clearTabBackup(keepSession) {
  try {
    const storage = globalThis.sessionStorage;
    if (!keepSession) storage.removeItem(browserSessionKey);
    storage.removeItem(legacyTokenKey);
    storage.removeItem(legacyKey);
  } catch { /* Tab storage may be disabled. */ }
}

export function rememberSession(session) {
  for (const name of stores) {
    try {
      globalThis[name].setItem(browserSessionKey, JSON.stringify(session));
      clearTabBackup(name === 'sessionStorage');
      return;
    } catch { /* Try tab storage when persistent storage is unavailable. */ }
  }
}

export function restoreSession() {
  for (const name of stores) {
    try {
      const session = read(globalThis[name]);
      if (session) {
        clearTabBackup(name === 'sessionStorage');
        return session;
      }
    } catch { /* Try the next browser store. */ }
  }
  try {
    const storage = globalThis.sessionStorage;
    const legacy = { token: storage.getItem(legacyTokenKey), privateKey: storage.getItem(legacyKey) };
    if (complete(legacy)) {
      rememberSession(legacy);
      return legacy;
    }
  } catch { /* The next login can still keep a session in memory. */ }
  return null;
}

export function forgetSession(token) {
  if (!token) return;
  for (const name of stores) {
    try {
      const storage = globalThis[name];
      if (read(storage)?.token === token) storage.removeItem(browserSessionKey);
    } catch { /* Browser storage may be disabled. */ }
  }
  try {
    const storage = globalThis.sessionStorage;
    if (storage.getItem(legacyTokenKey) === token) {
      storage.removeItem(legacyTokenKey);
      storage.removeItem(legacyKey);
    }
  } catch { /* Browser storage may be disabled. */ }
}
