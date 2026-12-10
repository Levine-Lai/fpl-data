export const normalizeUsername = username => typeof username === 'string' ? username.trim().normalize('NFKC').trim() : '';
export const isStableCredentialContext = value => typeof value === 'string' && /^v3:[0-9a-f]{32}$/.test(value);

export function validUsername(name) {
  return name.length > 0 && [...name].length <= 24 && !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(name);
}
