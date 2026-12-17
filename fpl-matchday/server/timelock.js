import { HttpCachingChain, HttpChainClient, defaultChainUrl, timelockDecrypt } from 'tlock-js';
import { fetchBeacon, defaultChainOptions } from 'drand-client';
import armor from 'tlock-js/age/armor.js';
import reader from 'tlock-js/age/age-reader-writer.js';
import { beaconInfo } from '../seal.js';

export function validCiphertext(ciphertext, round) {
  if (typeof ciphertext !== 'string' || ciphertext.length > 2400 || !armor.isProbablyArmored(ciphertext)) return false;
  try {
    const age = reader.readAge(armor.decodeArmor(ciphertext));
    const [stanza] = age.header.recipients;
    return age.header.version === 'age-encryption.org/v1' && age.header.recipients.length === 1 &&
      stanza.type === 'tlock' && stanza.args.length === 2 && stanza.args[0] === String(round) &&
      stanza.args[1] === beaconInfo.hash && stanza.body.length === 128 && age.body.length === 1056;
  } catch {
    return false;
  }
}

export async function openSubmissions(rows, round) {
  if (!rows.length) return {};
  const options = { ...defaultChainOptions, chainVerificationParams: { chainHash: beaconInfo.hash, publicKey: beaconInfo.public_key } };
  const chain = new HttpCachingChain(defaultChainUrl, options);
  const client = new HttpChainClient(chain, options);
  const beacon = await fetchBeacon(client, round.release_round);
  const network = { ...options, options, chain: () => ({ info: async () => beaconInfo }), get: async () => beacon };
  const entries = await Promise.all(rows.map(async row => {
    try {
      const decoded = await timelockDecrypt(row.ciphertext, network);
      const payload = JSON.parse(decoded.toString('utf8'));
      const league = row.legacy ? null : row.origin_league_id ?? round.league_id ?? null;
      if (payload.round === round.id && payload.user === row.user_id && (payload.league ?? null) === league) return [row.user_id, payload.picks];
    } catch {
      // A malformed envelope is equivalent to leaving the fixtures empty.
    }
    return [row.user_id, {}];
  }));
  return Object.fromEntries(entries);
}
