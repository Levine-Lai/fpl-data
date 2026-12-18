export function roundOrder(id) {
  const [season, gameweek] = id.split('-').map(Number);
  return season * 1000 + gameweek;
}
