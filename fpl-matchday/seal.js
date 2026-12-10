import { Buffer, defaultChainInfo, roundAt, roundTime, timelockEncrypt } from 'tlock-js';

export const beaconInfo = defaultChainInfo;
export const releaseAfter = deadline => roundAt(deadline, beaconInfo) + 1;
export const picksRevealAt = (deadline, releaseRound) => Math.max(deadline, roundTime(beaconInfo, releaseRound));

export async function sealPicks(picks, round, userId) {
  const payload = JSON.stringify({ round: round.id, user: userId, ...(round.leagueId && { league: round.leagueId }), picks });
  const release = Number(round.releaseRound);
  if (payload.length > 1024 || !Number.isSafeInteger(release) || release < releaseAfter(round.deadline)) {
    throw new Error('封存时间校验失败');
  }
  const network = { chain: () => ({ info: async () => beaconInfo }) };
  return timelockEncrypt(release, Buffer.from(payload.padEnd(1024), 'utf8'), network);
}
