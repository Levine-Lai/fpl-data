import base from './result-demo.json' with { type: 'json' };
import { proportionalScoringStart, scoreRound } from '../server/game.js';

const members = ['Taylor', 'Sam', 'Jamie', 'Alex', 'Morgan'].map(name => ({ id: name, name }));
const cases = [
  { title: '替补 9 分 · 未破结界', note: 'Rogers 替补 6 × 1.5 = 9。两位撞选者各得 0，两位独选者各加 9。',
    picks: ['Palmer', 'Rogers', 'Rogers', 'João Pedro'], lines: { Rogers: [6, true], Palmer: [3], 'João Pedro': [4] } },
  { title: '两笔撞选 · 比例可以大于 1', note: '本场只有 1 位独选。19 × 2 ÷ 1 + 11 × 2 ÷ 1 = 60，撞选加分全额计入后，独选总分由 68 封顶到 20。两组撞选者分别拿 9.5 和 5.5。',
    picks: ['Muharemović', 'Longstaff', 'Longstaff', 'Gudmundsson', 'Gudmundsson'], lines: { Muharemović: [8], Longstaff: [19], Gudmundsson: [11] } },
  { title: '全员撞选 · 未破结界', note: '全员选中得 9 分的同一球员，所有人记 0。',
    picks: members.map(() => 'B.Fernandes'), lines: { 'B.Fernandes': [9] } },
  { title: '刚好 10 分 · 分数保留精度', note: '两位撞选者各得 5。三位独选者各加 2 ÷ 3 × 10，最终显示 16.7、6.7、20.0，首尾两位达闪卡门槛。',
    picks: ['McGinn', 'N.Jackson', 'N.Jackson', 'Diop', 'Davis'], lines: { McGinn: [10], 'N.Jackson': [10], Diop: [0], Davis: [14] } },
  { title: '替补破结界 · 自身 0 分仍可拿卡', note: 'Wirtz 的 7 分经替补倍率变成 10.5，三位撞选者各得 3.5。Isak 自身 0 分也能靠 3 ÷ 1 × 10.5 拿到 20 分并达到闪卡门槛。',
    picks: ['Isak', 'Wirtz', 'Wirtz', 'Wirtz'], lines: { Wirtz: [7, true], Isak: [0] } },
  { title: '负分撞选 · 刚好 15 分', note: '本场只有 1 位独选。撞选分是 2 × 12 + 2 × (−2) = 20。独选者自身得 −5，单场正好 15，达到闪卡门槛。',
    picks: ['Hall', 'Groß', 'Groß', 'Verbruggen', 'Verbruggen'], lines: { Hall: [-5], Groß: [12], Verbruggen: [-2] } },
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

const results = scoreRound(base.snapshot, members, sealed, matchResults, proportionalScoringStart);
results.totals = results.totals.map(row => ({
  ...row, slot: members.findIndex(member => member.id === row.id), isSelf: row.id === 'Taylor',
}));

export default { ...base, final: false, demoCases, results };
