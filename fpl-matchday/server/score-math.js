export function addScore([a, b], [c, d]) {
  const numerator = a * d + b * c;
  const denominator = b * d;
  let x = numerator < 0n ? -numerator : numerator;
  let y = denominator;
  while (y !== 0n) [x, y] = [y, x % y];
  return [numerator / x, denominator / x];
}

export function compareScore([a, b], [c, d]) {
  const delta = a * d - b * c;
  return delta === 0n ? 0 : delta > 0n ? 1 : -1;
}

export const deserializeScore = row => row.exact ? row.exact.map(BigInt) : [BigInt(row.points), 1n];
export const serializeScore = ([n, d]) => ({ points: Number(n) / Number(d), exact: [String(n), String(d)] });
