import { normalizeUsername } from '../auth-input.js';

const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = text => Uint8Array.from(atob(text), character => character.charCodeAt(0));

export const newCredentialContext = () => `v3:${hex(crypto.getRandomValues(new Uint8Array(16)))}`;

export async function credentials(username, password) {
  const name = normalizeUsername(username).replace(/[A-Z]/g, letter => letter.toLowerCase());
  const input = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'PBKDF2', salt: encoder.encode(`fpl-matchday/v2/${name}`), iterations: 600_000, hash: 'SHA-256',
  }, input, 512));
  return { credential: hex(bits.slice(0, 32)), privateKey: base64(bits.slice(32)) };
}

async function draftKey(secret) {
  return crypto.subtle.importKey('raw', fromBase64(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptDraftData(clear, secret, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, await draftKey(secret), clear);
  return base64(new Uint8Array([...iv, ...new Uint8Array(encrypted)]));
}

async function decryptDraftData(value, secret, context) {
  const bytes = fromBase64(value);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(context) }, await draftKey(secret), bytes.slice(12));
}

export const protectDraft = (picks, secret, context) =>
  encryptDraftData(encoder.encode(JSON.stringify(picks).padEnd(1024)), secret, context);

export const restoreDraft = async (value, secret, context) =>
  JSON.parse(new TextDecoder().decode(await decryptDraftData(value, secret, context)));

const accountKeyContext = userId => `fpl-matchday/draft-key/v1/${userId}`;
export const wrapDraftKey = (key, secret, userId) => encryptDraftData(fromBase64(key), secret, accountKeyContext(userId));
export const unwrapDraftKey = async (value, secret, userId) =>
  base64(new Uint8Array(await decryptDraftData(value, secret, accountKeyContext(userId))));
