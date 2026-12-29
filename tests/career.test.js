// 赛季（utils/season.js）和生涯成就（utils/career.js）：都从正式战绩计算，口径和排行榜一致
const assert = require('assert');
const SE = require('../utils/season');
const CA = require('../utils/career');
const PV = require('../utils/player');
const T = [];
const { computeRank } = require('../utils/rules');

const test = (name, fn) => T.push({ name, fn });

let n = 0;
// 一场比赛：A（ua）对 B（ub），w 是胜方
const mk = (date, w, extra) => Object.assign({
  _id: 'm' + ++n, createdAt: n, date, type: 'single', a: ['A'], b: ['B'], aKeys: ['ua'], bKeys: ['ub'], winner: w,
  sets: w === 'a' ? [{ a: 4, b: 2 }] : [{ a: 1, b: 4 }],
}, extra || {});

test('赛季：按比赛日期的自然年划分，当前赛季总在列表里；筛选后和排行榜同一个算法', () => {
  const ms = [mk('2024-12-31', 'a'), mk('2025-01-01', 'b'), mk('2025-06-01', 'a'), mk('', 'a')];
  assert.strictEqual(SE.seasonOf(ms[0]), '2024');
  assert.strictEqual(SE.seasonOf(ms[3]), '');
  const list = SE.seasonsIn(ms);
  assert.ok(list.indexOf(SE.current()) >= 0 && list.indexOf('2024') >= 0 && list.indexOf('2025') >= 0);
  assert.deepStrictEqual(list, list.slice().sort().reverse());
  assert.strictEqual(SE.inSeason(ms, SE.ALL).length, 4);
  const r = computeRank(SE.inSeason(ms, '2025'), 'all');
  const a = r.find((p) => p.key === 'ua');
  assert.deepStrictEqual([a.played, a.win, a.lose], [2, 1, 1]);
});

test('生涯：场数、连胜、冠军；弃权和中途退赛不算场数，但决赛弃权胜算夺冠', () => {
  const ms = [
    mk('2025-03-01', 'a'), mk('2025-03-02', 'a'), mk('2025-03-03', 'a'), mk('2025-03-04', 'b'),
    mk('2025-05-01', 'a', { drawId: 'd1', drawTitle: '春季赛', stage: '半决赛' }),
    mk('2025-05-02', 'a', { drawId: 'd1', drawTitle: '春季赛', stage: '决赛' }),
    mk('2026-05-02', 'b', { drawId: 'd2', drawTitle: '夏季赛', stage: '淘汰赛 · 决赛' }),
    mk('2026-06-01', 'a', { drawId: 'd3', drawTitle: '秋季赛', stage: '决赛', outcome: 'walkover', sets: [] }),
    mk('2026-06-02', 'a', { drawId: 'd4', stage: '1/4 决赛', outcome: 'retired' }),
    { _id: 'x', date: '2026-07-01', a: ['C'], b: ['D'], aKeys: ['uc'], bKeys: ['ud'], winner: 'a', sets: [{ a: 4, b: 0 }] }, // 别人的比赛
  ];
  const c = CA.career(ms, 'ua', 'A', [{ level: 2.6 }, { level: 2.9 }, { level: 2.7 }]);
  assert.deepStrictEqual([c.played, c.win, c.lose, c.rate], [7, 5, 2, 71]);
  assert.strictEqual(c.bestStreak, 3);
  assert.strictEqual(c.streak, 0); // 最后一场正常完赛的比赛输了
  assert.strictEqual(c.finals, 3);
  assert.deepStrictEqual(c.titles.map((t) => t.title), ['秋季赛', '春季赛']); // 最近的在前；弃权胜也算
  assert.strictEqual(c.events, 4);
  assert.strictEqual(c.peak, 2.9);
  // 对手 B 的角度：同一批比赛，胜负相反
  const b = CA.career(ms, 'ub', 'B', []);
  assert.deepStrictEqual([b.played, b.win, b.titles.length, b.finals], [7, 2, 1, 3]);
  // 和排行榜的场数、胜场一致（同一个口径）
  const rank = computeRank(ms, 'all').find((p) => p.key === 'ua');
  assert.deepStrictEqual([rank.played, rank.win], [c.played, c.win]);
});

test('徽章：达成的标出来，没达成的给进度；送蛋、逆转、单双全能', () => {
  const ms = [
    mk('2026-01-01', 'a', { sets: [{ a: 4, b: 0 }] }),
    mk('2026-01-02', 'a', { sets: [{ a: 2, b: 4 }, { a: 4, b: 1 }, { a: 4, b: 2 }] }),
    mk('2026-01-03', 'a', { type: 'double', a: ['A', 'C'], aKeys: ['ua', 'uc'], b: ['B', 'D'], bKeys: ['ub', 'ud'] }),
  ];
  const c = CA.career(ms, 'ua', 'A', []);
  const got = (id) => c.badges.find((x) => x.id === id).got;
  assert.ok(got('debut') && got('win1') && got('s3') && got('bagel') && got('comeback') && got('both'));
  assert.ok(!got('p10') && !got('champ') && !got('s5'));
  assert.strictEqual(c.badges.find((x) => x.id === 'p10').progress, '3/10');
  assert.strictEqual(c.got, 6);
  // 输的一方：没有送蛋、逆转
  const b = CA.career(ms, 'ub', 'B', []);
  assert.ok(!b.badges.find((x) => x.id === 'bagel').got && !b.badges.find((x) => x.id === 'win1').got);
  // 没打过比赛：一个徽章都没有
  assert.strictEqual(CA.career(ms, 'nobody', 'N', []).got, 0);
});

test('球员主页：带出生涯（按用户 ID，同名的人不会算进来）', () => {
  const ms = [mk('2026-02-01', 'a'), { _id: 'y', date: '2026-02-02', a: ['A'], b: ['B'], aKeys: ['other'], bKeys: ['ub'], winner: 'a', sets: [{ a: 4, b: 0 }], type: 'single' }];
  const v = PV.playerView({ ua: { name: 'A' } }, [{ name: 'A', uid: 'ua' }], ms, 'ua');
  assert.strictEqual(v.career.has, true);
  assert.deepStrictEqual(v.career.cells.map((x) => x.l), ['参加活动', '最长连胜', '最高等级']);
  assert.strictEqual(v.career.cells.find((x) => x.l === '最高等级').n !== '暂无', true);
  const champView = PV.playerView({ ua: { name: 'A' } }, [{ name: 'A', uid: 'ua' }], [mk('2026-03-01', 'a', { drawId: 'd1', drawTitle: '春季活动', stage: '最后一轮' })], 'ua');
  assert.deepStrictEqual(champView.career.cells.map((x) => x.l), ['冠军', '最长连胜', '最高等级']);
  assert.strictEqual(champView.career.cells[0].cls, 'hot');
  assert.strictEqual(PV.playerView({}, [], ms, 'ua').profile, null);
});

// E 对 G、F 对 H 各打 6 场，互有胜负（等级基本不动）：打完后 E、F 都过了定级期
function settled() {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const w = i % 2 ? 'b' : 'a', sets = [w === 'a' ? { a: 4, b: 2 } : { a: 2, b: 4 }];
    out.push(mk('2026-02-0' + (i + 1), w, { a: ['E'], aKeys: ['ue'], b: ['G'], bKeys: ['ug'], sets }));
    out.push(mk('2026-02-0' + (i + 1), w, { a: ['F'], aKeys: ['uf'], b: ['H'], bKeys: ['uh'], sets }));
  }
  return out;
}

test('新徽章：抢七之王、铁人、全勤、社交达人、复仇、巨人杀手；弃权的比赛不算', () => {
  const tb = { sets: [{ a: 4, b: 3, tbA: 7, tbB: 5 }] };
  const ms = [
    // 连续 4 周（周一到周日算一周）：11-02、11-09、11-16、11-23 四个周一；第一天打 3 场
    mk('2026-11-02', 'a', tb), mk('2026-11-02', 'a', tb), mk('2026-11-02', 'a', tb),
    mk('2026-11-09', 'a', tb), mk('2026-11-16', 'a', tb), mk('2026-11-23', 'b', { sets: [{ a: 3, b: 4, tbA: 2, tbB: 7 }] }),
    mk('2026-11-23', 'a', { outcome: 'walkover', sets: [] }), // 弃权：不算铁人
  ];
  const c = CA.career(ms, 'ua', 'A', []);
  const got = (x, id) => x.badges.find((b) => b.id === id).got;
  assert.deepStrictEqual([c.tbWins, c.bestDay, c.bestWeeks], [5, 3, 4]);
  assert.ok(got(c, 'tb5') && got(c, 'iron') && got(c, 'weeks4'));
  assert.ok(!got(c, 'social') && !got(c, 'revenge') && !got(c, 'giant'));
  // 中间断一周：全勤从头数
  assert.strictEqual(CA.career([mk('2026-11-02', 'a'), mk('2026-11-08', 'a'), mk('2026-11-16', 'a'), mk('2026-11-17', 'a')], 'ua', 'A', []).bestWeeks, 1);
  assert.strictEqual(CA.career([mk('2026-12-28', 'a'), mk('2027-01-04', 'a')], 'ua', 'A', []).bestWeeks, 2); // 跨年也连着
  // 社交达人：10 位不同的搭档（同一位打多场只算一位）
  const dbl = [];
  for (let i = 0; i < 10; i++) dbl.push(mk('2026-10-01', 'a', { type: 'double', a: ['A', 'P' + i], aKeys: ['ua', 'p' + i], b: ['B', 'D'], bKeys: ['ub', 'ud'] }));
  dbl.push(mk('2026-10-02', 'a', { type: 'double', a: ['P0', 'A'], aKeys: ['p0', 'ua'], b: ['B', 'D'], bKeys: ['ub', 'ud'] }));
  const s = CA.career(dbl, 'ua', 'A', []);
  assert.strictEqual(s.partners, 10);
  assert.ok(got(s, 'social'));
  // 复仇：对同一位对手连输 3 场后赢回来（B 的角度不算）
  const rv = [mk('2026-09-01', 'b'), mk('2026-09-02', 'b'), mk('2026-09-03', 'b'), mk('2026-09-04', 'a')];
  assert.ok(got(CA.career(rv, 'ua', 'A', []), 'revenge'));
  assert.ok(!got(CA.career(rv, 'ub', 'B', []), 'revenge'));
  assert.ok(!got(CA.career(rv.slice(1), 'ua', 'A', []), 'revenge')); // 只连输 2 场
  // 巨人杀手：赛前等级比对手低 0.5 以上还赢了（等级由水平分算法带出）
  const R = require('../utils/rating');
  // 定级期（前 5 场）的比赛不算：等级还不准
  const first = [mk('2026-08-01', 'a')];
  const r0 = R.computeRatings(first, { ua: 2.5, ub: 3.0 });
  assert.deepStrictEqual(r0.pre[first[0]._id], { a: 2.5, b: 3, prov: true });
  assert.ok(!got(CA.career(first, 'ua', 'A', [], r0.pre), 'giant'));
  const up = settled().concat([mk('2026-08-01', 'a', { a: ['E'], aKeys: ['ue'], b: ['F'], bKeys: ['uf'] })]);
  const rt = R.computeRatings(up, { ue: 2.5, ug: 2.5, uf: 3.2, uh: 3.2 });
  assert.strictEqual(rt.pre[up[up.length - 1]._id].prov, false);
  assert.ok(got(CA.career(up, 'ue', 'E', [], rt.pre), 'giant'));
  assert.ok(!got(CA.career(up, 'uf', 'F', [], rt.pre), 'giant'));
  assert.ok(!got(CA.career(up, 'ue', 'E', [], R.computeRatings(up, { ue: 2.5, ug: 2.5, uf: 2.6, uh: 2.6 }).pre), 'giant')); // 差距不到 0.5
  const near = R.computeRatings(up, { ue: 2.5, ug: 2.5, uf: 2.9, uh: 2.9 }); // 差 0.4：超过旧门槛 0.3，现在不算
  const np = near.pre[up[up.length - 1]._id];
  assert.ok(np.b - np.a > 0.3 && np.b - np.a < 0.5, '差距在 0.3～0.5 之间');
  assert.ok(!got(CA.career(up, 'ue', 'E', [], near.pre), 'giant'));
  assert.strictEqual(require('../utils/highlight').matchTags(up, near)[up[up.length - 1]._id], undefined);
  const r5 = R.computeRatings(up, { ue: 2.5, ug: 2.5, uf: 3.0, uh: 3.0 }); // 正好差 0.5：算
  const p5 = r5.pre[up[up.length - 1]._id];
  assert.strictEqual(Math.round((p5.b - p5.a) * 100), 50);
  assert.ok(got(CA.career(up, 'ue', 'E', [], r5.pre), 'giant'));
});

test('克星 / 苦主 / 最佳拍档（2026-12-08 由苦主 / 福星改名）：克星负多于胜，苦主胜多于负，都至少 2 场；对方有账号才能点进主页', () => {
  const vs = (date, w, k, n) => mk(date, w, { b: [n], bKeys: [k] });
  const ms = [
    vs('2026-01-01', 'b', 'ub', 'B'), vs('2026-01-02', 'b', 'ub', 'B'), vs('2026-01-03', 'a', 'ub', 'B'), // 对 B：1 胜 2 负
    vs('2026-01-04', 'a', 'uc', 'C'), vs('2026-01-05', 'a', 'uc', 'C'), vs('2026-01-06', 'a', 'uc', 'C'), vs('2026-01-07', 'b', 'uc', 'C'), // 对 C：3 胜 1 负
    vs('2026-01-08', 'b', 'n:D', 'D'), // 对 D 只输 1 场：不够
    mk('2026-01-09', 'b', { outcome: 'walkover', sets: [] }), // 弃权不算
  ];
  const c = CA.career(ms, 'ua', 'A', []);
  assert.deepStrictEqual(c.nemesis, { key: 'ub', name: 'B', played: 3, win: 1, lose: 2 });
  assert.deepStrictEqual(c.prey, { key: 'uc', name: 'C', played: 4, win: 3, lose: 1 });
  // 只和一个人打、胜多于负：TA 是苦主，不会同时是克星
  const one = CA.career([mk('2026-01-01', 'a'), mk('2026-01-02', 'a'), mk('2026-01-03', 'b'), mk('2026-01-04', 'b'), mk('2026-01-05', 'a')], 'ua', 'A', []);
  assert.strictEqual(one.nemesis, null);
  assert.strictEqual(one.prey.name, 'B');
  const v = PV.playerView({ ua: { name: 'A' }, ub: { name: 'B' } }, [{ name: 'A', uid: 'ua' }, { name: 'B', uid: 'ub' }], ms, 'ua');
  assert.deepStrictEqual(v.relations.map((x) => [x.l, x.none ? '' : x.name, x.rec || '', x.uid || '']),
    [['克星', 'B', '1 胜 2 负', 'ub'], ['苦主', 'C', '3 胜 1 负', ''], ['最佳拍档', '', '', '']]);
  assert.strictEqual(PV.relationsView(null, null, null, {}), null);
});

test('球员主页不放「克星 · 苦主」卡（2026-12-29 用户去掉）', () => {
  const fs = require('fs'), path = require('path');
  const src = ['wxml', 'js', 'wxss'].map((x) => fs.readFileSync(path.join(__dirname, '../components/player-home/player-home.' + x), 'utf8')).join('');
  assert.ok(!/克星|苦主|rivals|openRival|\brv-/.test(src));
});

test('球友主页「单打 · 双打」卡（2026-12-29 用户选的方案 B）：没打过的那项不给，一场没打整张不显示；搭档取一起打得最多的、满 3 场才算，有账号才能点', () => {
  const pt = (n) => ({ list: [{ key: 'ub', name: 'B', played: n, win: 1 }, { key: 'uc', name: 'C', played: 1, win: 1 }] });
  const cr = (s, d) => ({ single: { played: s[0], win: s[1] }, double: { played: d[0], win: d[1] } });
  assert.deepStrictEqual(PV.sdView(cr([6, 4], [7, 5]), pt(3), { ub: { name: 'B' } }),
    { rows: [{ k: '单打', win: 4, lose: 2 }, { k: '双打', win: 5, lose: 2 }], mate: { name: 'B', uid: 'ub', win: 1, lose: 2 }, best: null });
  assert.deepStrictEqual(PV.sdView(cr([0, 0], [2, 0]), pt(2), {}), { rows: [{ k: '双打', win: 0, lose: 2 }], mate: null, best: null }, '只搭过 2 场不算常搭档');
  assert.strictEqual(PV.sdView(cr([0, 0], [3, 1]), pt(3), {}).mate.uid, '', '没有账号不能点');
  assert.deepStrictEqual(PV.sdView(cr([1, 1], [0, 0]), null, {}), { rows: [{ k: '单打', win: 1, lose: 0 }], mate: null, best: null });
  assert.strictEqual(PV.sdView(cr([0, 0], [0, 0]), null, {}), null);
  assert.strictEqual(PV.sdView(null, null, {}), null);
  const fs = require('fs'), path = require('path');
  const rd = (x) => fs.readFileSync(path.join(__dirname, '../components/player-home/player-home.' + x), 'utf8');
  assert.ok(/sd: !mine && v\.profile \? PV\.sdView\(/.test(rd('js')), '「我的」页不放');
  const xml = rd('wxml');
  assert.ok(/sd\.rows\.length === 1 \? 'sd-one'/.test(xml) && /\.sd-one \.sd-t \{[^}]*padding: 0;[^}]*background: none;/.test(rd('wxss')), '只打过一种：不带灰底的一行，和常搭档左右对齐');
  assert.ok(xml.indexOf('class="card sd"') > 0 && xml.indexOf('class="card sd"') < xml.indexOf('<text>近期比赛</text>'), '在近期比赛上面');
});

test('最佳胜场：赢过的对手里现在等级最高的那场，双打取两人平均，一样高取最近的；输的、弃权的不算，没赢过没有', () => {
  const rated = { ub: { level: 2.5 }, uc: { level: 3.5 }, ud: { level: 2.7 }, ue: { level: 4 } };
  const one = (date, w, k, extra) => mk(date, w, Object.assign({ b: [k.toUpperCase()], bKeys: ['u' + k] }, extra));
  const lost = one('2026-05-09', 'b', 'e'), wo = one('2026-05-08', 'a', 'e', { outcome: 'walkover', sets: [] });
  const b2 = one('2026-05-07', 'a', 'b'), b1 = one('2026-05-01', 'a', 'b');
  const dbl = mk('2026-05-06', 'a', { type: 'double', a: ['A', 'X'], aKeys: ['ua', 'ux'], b: ['C', 'D'], bKeys: ['uc', 'ud'] });
  assert.deepStrictEqual(PV.bestWinOf([lost, wo, b2, dbl, b1], 'ua', 'A', rated), { id: dbl._id, opp: 'C / D', score: '4-2' });
  assert.strictEqual(PV.bestWinOf([lost, wo, b2, b1], 'ua', 'A', rated).id, b2._id, '一样高取最近的');
  assert.strictEqual(PV.bestWinOf([lost, wo], 'ua', 'A', rated), null);
  assert.deepStrictEqual(PV.bestWinOf([lost], 'ue', 'E', { ua: { level: 2 } }), { id: lost._id, opp: 'A', score: '4-1' }, '在 b 方时比分按自己这边写');
  const bare = mk('2026-05-03', 'a', { a: ['A'], b: ['旧人'] });
  delete bare.aKeys; delete bare.bKeys;
  assert.strictEqual(PV.bestWinOf([bare], 'ua', 'A', { 旧人: { level: 3 } }).opp, '旧人', '没有统计身份的旧记录按名字找');
  const v = PV.playerView({ ua: { name: 'A' }, ub: { name: 'B' } }, [], [b1], 'ua');
  assert.strictEqual(v.bestWin.id, b1._id);
  const xml = require('fs').readFileSync(require('path').join(__dirname, '../components/player-home/player-home.wxml'), 'utf8');
  assert.ok(/data-id="\{\{sd\.best\.id\}\}" bindtap="openMatch"/.test(xml), '点了看那场比赛');
});

test('比赛亮点标签：爆冷、逆转、终结连胜、抢七、送蛋；弃权没有标签；和生涯徽章同一组判断', () => {
  const H = require('../utils/highlight');
  const R = require('../utils/rating');
  const ms = [
    mk('2026-03-01', 'a'), mk('2026-03-02', 'a'), mk('2026-03-03', 'a'), // A 三连胜
    mk('2026-03-04', 'b', { sets: [{ a: 4, b: 2 }, { a: 3, b: 4, tbA: 3, tbB: 7 }, { a: 0, b: 4 }] }), // B 逆转、抢七、送蛋，终结 A 的 3 连胜
    mk('2026-03-05', 'a', { outcome: 'walkover', sets: [] }),
  ].concat(settled(), [mk('2026-03-06', 'a', { a: ['E'], aKeys: ['ue'], b: ['F'], bKeys: ['uf'] })]); // E（约 2.5）赢 F（约 3.2）：爆冷
  const last = ms[ms.length - 1];
  const rt = R.computeRatings(ms, { ue: 2.5, ug: 2.5, uf: 3.2, uh: 3.2 });
  const tags = H.matchTags(ms, rt);
  assert.deepStrictEqual(Object.keys(tags).sort(), [ms[3]._id, last._id].sort());
  assert.deepStrictEqual(tags[ms[3]._id].map((t) => t.t), ['逆转', '终结 3 连胜', '抢七', '送蛋']);
  assert.deepStrictEqual(tags[last._id].map((t) => [t.k, t.t, t.cls]), [['upset', '爆冷', 'solid']]);
  // 徽章数的是同样的事
  const b = CA.career(ms, 'ub', 'B', [], rt.pre);
  assert.deepStrictEqual([b.comebacks, b.tbWins, b.bagels, b.upsets], [1, 1, 1, 0]);
  assert.strictEqual(CA.career(ms, 'ue', 'E', [], rt.pre).upsets, 1);
  // 球员主页的比赛行带上标签
  const prof = { ua: { name: 'A' }, ub: { name: 'B' } }, players = [{ name: 'A', uid: 'ua' }, { name: 'B', uid: 'ub' }];
  const v = PV.playerView(prof, players, ms, 'ua');
  assert.deepStrictEqual(v.rows.find((r) => r.id === ms[3]._id).tags.map((t) => t.k), ['comeback', 'stop', 'tb', 'bagel']);
  assert.deepStrictEqual(v.rows.find((r) => r.id === ms[0]._id).tags, []);
});


test('阶段名：叫「决赛 / 半决赛 / 1/4 决赛 / N 强」（12-17 放开）；11-15～12-17 记录里存的「最后一轮 / 4 强 / 8 强 / 单淘汰 / 分组循环」只在展示时换叫法，冠军照常认定', () => {
  const D = require('../utils/draw'), EV = require('../utils/event');
  assert.deepStrictEqual([2, 4, 8, 16].map(D.roundName), ['决赛', '半决赛', '1/4 决赛', '16 强']);
  assert.deepStrictEqual(['最后一轮', '单淘汰 · 4 强', '单淘汰 · 8 强', '分组循环', 'A 组 · 第 1 轮', '16 强', '单淘汰 · 64 强', '单淘汰 · 最后一轮 · 单打'].map(EV.stageText),
    ['决赛', '淘汰赛 · 半决赛', '淘汰赛 · 1/4 决赛', '小组赛', 'A 组 · 第 1 轮', '16 强', '淘汰赛 · 64 强', '淘汰赛 · 决赛 · 单打']);
  assert.deepStrictEqual(['决赛', '淘汰赛 · 半决赛', '淘汰赛 · 1/4 决赛', '小组赛'].map(EV.stageText), ['决赛', '淘汰赛 · 半决赛', '淘汰赛 · 1/4 决赛', '小组赛'], '更早的记录本来就是这套');
  const old = { _id: 'm', drawId: 'd', drawTitle: '春季赛', stage: '单淘汰 · 最后一轮', a: ['A'], b: ['B'] };
  assert.strictEqual(EV.publicMatch(old).stage, '淘汰赛 · 决赛');
  assert.strictEqual(old.stage, '单淘汰 · 最后一轮', '原记录不动');
  const mk = (stage) => ({ _id: 'x' + stage, drawId: 'd1', drawTitle: '春季赛', stage, date: '2026-05-01', type: 'single', a: ['甲'], b: ['乙'], aIds: ['u1'], bIds: ['u2'], winner: 'a', sets: [{ a: 4, b: 1 }] });
  for (const stage of ['决赛', '淘汰赛 · 决赛', '最后一轮', '单淘汰 · 最后一轮']) assert.strictEqual(CA.career([mk(stage)], 'u1', '甲').titles.length, 1, stage);
  for (const stage of ['半决赛', '4 强', '单淘汰 · 4 强']) assert.strictEqual(CA.career([mk(stage)], 'u1', '甲').titles.length, 0, stage);
});

test('同一天同一活动先录第 5 场再补第 1 场：水平分、亮点、连胜、生涯、战绩列表都按场次先后，第一行就是最近一次涨跌', () => {
  const R = require('../utils/rating'), S = require('../utils/stats'), PV = require('../utils/player'), CA = require('../utils/career');
  const mk = (n, winner, at) => ({ _id: 'm' + n, drawId: 'd', drawKey: 'rb' + n, date: '2026-12-20', type: 'single', a: ['甲'], b: ['乙'], aKeys: ['u1'], bKeys: ['u2'], winner, sets: [winner === 'a' ? { a: 4, b: 2 } : { a: 2, b: 4 }], outcome: 'normal', createdAt: at });
  // 实际顺序：乙先赢 1 场，甲再连赢 4 场；第 1 场最后才补录
  const ms = [mk(1, 'b', 99), mk(2, 'a', 2), mk(3, 'a', 3), mk(4, 'a', 4), mk(5, 'a', 1)];
  assert.strictEqual(S.boards(ms, null, 'all', '2026-12').streak.u1, 4);
  assert.strictEqual(CA.career(ms, 'u1', '甲', [], {}).streak, 4);
  assert.deepStrictEqual(R.ordered(ms).map((m) => m._id), ['m1', 'm2', 'm3', 'm4', 'm5']);
  const prof = { u1: { uid: 'u1', name: '甲', shown: true } };
  const v = PV.playerView(prof, [Object.assign({ self: true }, prof.u1)], ms, 'u1');
  const hist = R.computeRatings(ms, {}).players.u1.history;
  assert.deepStrictEqual([v.rows[0].id, hist[hist.length - 1].id], ['m5', 'm5']);
});

test('同一天两个活动交错录分：每个活动内仍按轮次，水平分、连胜、主页第一行、近 5 场都一致，和传进来的顺序无关', () => {
  const R = require('../utils/rating'), S = require('../utils/stats'), PV = require('../utils/player'), CA = require('../utils/career'), MC = require('../pkg-manage/utils/match-compare');
  const mk = (id, drawId, drawKey, at, a, b, winner) => ({ _id: id, drawId, drawKey, date: '2026-12-20', type: 'single', a: [a], b: [b], aKeys: [a], bKeys: [b], winner, sets: [winner === 'a' ? { a: 4, b: 2 } : { a: 2, b: 4 }], outcome: 'normal', createdAt: at });
  // d1：淘汰赛先录、小组赛最后补录；d2 夹在中间；d1 里别人的一场最早（只看甲自己的比赛会以为 d2 更早）
  const ms = [mk('A', 'd1', 'g0-0-1', 3000, '甲', '乙', 'b'), mk('B', 'd2', '0-0', 2000, '甲', '丙', 'a'), mk('C', 'd1', 'k0-0', 2500, '甲', '丁', 'a'), mk('D', 'd1', 'g1-0-1', 1000, '戊', '己', 'a')];
  const want = ['D', 'A', 'C', 'B'];
  const perms = (xs) => (xs.length < 2 ? [xs] : [].concat(...xs.map((x, i) => perms(xs.filter((_, j) => j !== i)).map((r) => [x].concat(r)))));
  const base = JSON.stringify(R.computeRatings(ms, {}).players);
  perms(ms).forEach((list) => {
    assert.deepStrictEqual(R.ordered(list).map((m) => m._id), want);
    assert.strictEqual(JSON.stringify(R.computeRatings(list, {}).players['甲']), JSON.stringify(JSON.parse(base)['甲']));
    assert.strictEqual(S.boards(list, null, 'all', '2026-12').streak['甲'], 2);
    assert.strictEqual(CA.career(list, '甲', '甲', [], {}).streak, 2);
    const v = PV.playerView({ 甲: { uid: '甲', name: '甲' } }, [], list, '甲');
    assert.deepStrictEqual(v.rows.map((r) => r.id), ['B', 'C', 'A']);
  });
  assert.strictEqual(typeof MC.compareOf, 'function');
  const fs = require('fs'), rd = (f) => fs.readFileSync(require('path').join(__dirname, '..', f), 'utf8');
  assert.ok(/R\.newestFirst\(arr\)/.test(rd('pkg-manage/utils/match-compare.js')) && /R\.newestFirst\(all\)\.filter/.test(rd('pages/index/index.js')) && /const official = newestFirst\(/.test(rd('utils/db.js')));
});

module.exports = T;
