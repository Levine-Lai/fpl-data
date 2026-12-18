import base from './result-demo.json' with { type: 'json' };
import { collisionBarrierStart, scoreRound } from '../server/game.js';

const members = ['Taylor', 'Sam', 'Jamie', 'Alex', 'Morgan'].map(name => ({ id: name, name }));
const cases = [
  { title: '替补 9 分 · 未破结界', note: 'Rogers 替补 6 × 1.5 = 9。两位撞选者各得 0，两位独选者各加 9。',
    picks: ['Palmer', 'Rogers', 'Rogers', 'João Pedro'], lines: { Rogers: [6, true], Palmer: [3], 'João Pedro': [4] } },
  { title: '两笔撞选 · 合计封顶 10', note: '撞选分是 19 + 11 = 30，合计封顶后计 10。独选者自身得 8，单场记 18。两组撞选者仍分别按 19 和 11 平分。',
    picks: ['Muharemović', 'Longstaff', 'Longstaff', 'Gudmundsson', 'Gudmundsson'], lines: { Muharemović: [8], Longstaff: [19], Gudmundsson: [11] } },
  { title: '全员撞选 · 未破结界', note: '全员选中得 9 分的同一球员，所有人记 0。',
    picks: members.map(() => 'B.Fernandes'), lines: { 'B.Fernandes': [9] } },
  { title: '刚好 10 分 · 破结界', note: '两位撞选者各得 5。两位独选者分别以 10 + 10 和 14 + 10 达到单场 20 分。',
    picks: ['McGinn', 'N.Jackson', 'N.Jackson', 'Diop', 'Davis'], lines: { McGinn: [10], 'N.Jackson': [10], Diop: [0], Davis: [14] } },
  { title: '替补 10.5 分 · 破结界', note: 'Wirtz 的原始 7 分经替补倍率变成 10.5，三位撞选者各得 3.5，独选者拿到封顶后的 10。',
    picks: ['Isak', 'Wirtz', 'Wirtz', 'Wirtz'], lines: { Wirtz: [7, true], Isak: [2] } },
  { title: '负分撞选 · 先合计', note: '两笔撞选先合计为 12 − 2 = 10。独选者自身得 4，单场记 14。',
    picks: ['Hall', 'Groß', 'Groß', 'Verbruggen', 'Verbruggen'], lines: { Hall: [4], Groß: [12], Verbruggen: [-2] } },
  { title: '无独选 · 仍可破结界', note: '三人共同选择得 11 分的球员，各得 11 ÷ 3，显示为 3.7。未选的两人计 0。',
    picks: ['Ajayi', 'Ajayi', 'Ajayi'], lines: { Ajayi: [11] } },
  { title: '独选替补 · 撞选分为负', note: '替补独选者拿 3 × 1.5 = 4.5，再扣 2 分，单场记 2.5。自身得 −1 的独选者再扣 2 分，单场记 −3。',
    picks: ['Leno', 'Hill', 'Hill', 'Silva'], lines: { Leno: [3, true], Hill: [-2], Silva: [-1] } },
  { title: '待结算 · 已公布选人', note: '已经能看到独选和撞选，分数暂显示为 —。',
    picks: ['Dubravka', 'Kinsky', 'Kinsky'] },
  { title: '比赛延期 · 本场计 0', note: '本场暂不计分，积分榜仍可查看已保存的选人。',
    picks: ['Gabriel', 'Haaland', 'Haaland'], void: true },
];

const sealed = Object.fromEntries(members.map(({ id }) => [id, {}]));
const matchResults = {};
const demoCases = {};
base.snapshot.fixtures.forEach((fixture, index) => {
  const example = cases[index];
  const players = new Map(base.snapshot.players.filter(player => fixture.teams.includes(player.team)).map(player => [player.name, player.id]));
  example.picks.forEach((name, slot) => { sealed[members[slot].id][fixture.id] = players.get(name); });
  if (example.lines) {
    const points = Object.fromEntries(Object.entries(example.lines).map(([name, [base, sub]]) => [players.get(name), { base, sub }]));
    matchResults[fixture.id] = { status: 'finished', points };
  } else if (example.void) {
    matchResults[fixture.id] = { void: true };
  }
  demoCases[fixture.id] = { title: example.title, note: example.note };
});

const results = scoreRound(base.snapshot, members, sealed, matchResults, collisionBarrierStart);
results.totals = results.totals.map(row => ({
  ...row, slot: members.findIndex(member => member.id === row.id), isSelf: row.id === 'Taylor',
}));

export default { ...base, final: false, demoCases, results };
