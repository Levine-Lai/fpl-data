import { proportionalScoringStart, scoreRound } from '../server/game.js';

export const exampleTeams = [
  { id: 1, code: 3, name: 'Arsenal', short: 'ARS' },
  { id: 2, code: 43, name: 'Man City', short: 'MCI' },
];

const lines = [
  [223094, 2, 'Haaland', 'Erling Haaland', 11, false, 3],
  [223340, 1, 'Saka', 'Bukayo Saka', 9, false, 2],
  [466052, 2, 'Cherki', 'Rayan Cherki', 1, false, 1],
  [465351, 2, 'Nunes', 'Matheus Nunes', 1, true, 1],
  [204480, 1, 'Rice', 'Declan Rice', 14, false, 1],
  [226597, 1, 'Gabriel', 'Gabriel Magalhães', 0, false, 1],
  [209244, 2, 'Foden', 'Phil Foden', 3, false, 1],
];

export const examplePlayers = lines.map(([code, team, name, fullName]) => ({ id: code, code, team, name, fullName, didNotPlay: name === 'Gabriel' }));
const fixture = { id: 1, teams: exampleTeams.map(team => team.id) };
const members = [];
const picks = {};
const points = {};
for (const [code, , , , base, sub, count] of lines) {
  points[code] = { base, sub };
  for (let index = 0; index < count; index++) {
    const id = members.length + 1;
    members.push({ id, name: `玩家 ${id}` });
    picks[id] = { [fixture.id]: code };
  }
}
export const exampleMatch = scoreRound({ players: examplePlayers, fixtures: [fixture] }, members, picks,
  { [fixture.id]: { points } }, proportionalScoringStart).matches[0];
