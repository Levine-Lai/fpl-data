import { normalizeUsername } from '../auth-input.js';

const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = text => Uint8Array.from(atob(text), character => character.charCodeAt(0));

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

export async function protectDraft(picks, secret, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = JSON.stringify(picks).padEnd(1024);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, await draftKey(secret), encoder.encode(clear));
  return base64(new Uint8Array([...iv, ...new Uint8Array(encrypted)]));
}

export async function restoreDraft(value, secret, context) {
  const bytes = fromBase64(value);
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(context) }, await draftKey(secret), bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(clear));
}
