// 统计按统计身份（用户 ID）计算：utils/ident.js normalizeMatches → rules.computeRank / rating.computeRatings / stats / player
const assert = require('assert');
const ID = require('../utils/ident');
const S = require('../utils/stats');
const R = require('../utils/rating');
const PV = require('../utils/player');
const { computeRank } = require('../utils/rules');

const T = [];
const test = (name, fn) => T.push({ name, fn });

const m = (id, a, b, aIds, bIds, winner, ga, gb, date) => ({ _id: id, a, b, aIds, bIds, winner, sets: [{ a: ga, b: gb }], date, createdAt: id.length });
const profiles = (list) => { const o = {}; list.forEach((p) => { if (p.uid) o[p.uid] = p; }); return o; };

test('等级显示：比赛等级两位小数（2.67、3.12），自评等档位 0.5 一档（fmtTier）；涨跌只显示箭头', () => {
  const cases = [[3.03, '3.03'], [2.674, '2.67'], [3.125, '3.13'], [2.5, '2.50'], [1.0, '1.00'], [7.0, '7.00']];
  for (const [x, t] of cases) assert.strictEqual(R.fmt(x), t, String(x));
  const tiers = [[3.03, '3.0'], [2.93, '3.0'], [2.55, '2.5'], [2.74, '2.5'], [2.75, '3.0'], [3.24, '3.0'], [3.25, '3.5']];
  for (const [x, t] of tiers) assert.strictEqual(R.fmtTier(x), t, String(x));
  R.SELF_LEVELS.forEach((l) => assert.strictEqual(R.fmtTier(l.v), l.v.toFixed(1)));
  assert.deepStrictEqual([R.fmtDelta(0.03), R.fmtDelta(-0.07), R.fmtDelta(0)], ['↑', '↓', '']);
  const r = R.computeRatings([m('x1', ['A'], ['B'], [], [], 'a', 6, 4, '2026-11-01')], {});
  assert.ok(r.players.A.level !== 2.5 && R.fmt(r.players.A.level) === r.players.A.level.toFixed(2), '比赛等级显示两位小数');
});

test('两个账号同名：统计分开，各自主页只有自己的比赛', () => {
  // fetchPlayersFull 对同名账号会合并成一条 ambiguous（uid 为空）
  const players = [{ name: 'Sam', uid: '', ambiguous: true, self: true }, { name: 'Bob', uid: 'bob', self: true, level: 3 }];
  const raw = [
    m('x1', ['Sam'], ['Bob'], ['sam1'], ['bob'], 'a', 4, 1, '2026-10-01'),
    m('x2', ['Sam'], ['Bob'], ['sam2'], ['bob'], 'b', 1, 4, '2026-10-02'),
    m('x3', ['Sam'], ['Bob'], ['sam2'], ['bob'], 'b', 2, 4, '2026-10-03'),
  ];
  const ms = ID.normalizeMatches(raw, players);
  const st = S.playerStats(ms, players);
  assert.deepStrictEqual([st.map.sam1.played, st.map.sam1.win], [1, 1]);
  assert.deepStrictEqual([st.map.sam2.played, st.map.sam2.win], [2, 0]);
  assert.strictEqual(st.map.bob.played, 3);
  const prof = { sam1: { name: 'Sam' }, sam2: { name: 'Sam' }, bob: { name: 'Bob' } };
  const v1 = PV.playerView(prof, players, ms, 'sam1'), v2 = PV.playerView(prof, players, ms, 'sam2');
  assert.deepStrictEqual(v1.rows.map((x) => x.id), ['x1']);
  assert.deepStrictEqual(v2.rows.map((x) => x.id).sort(), ['x2', 'x3']);
  assert.strictEqual(v1.stats.rate, '100%'); assert.strictEqual(v2.stats.rate, '0%');
  assert.ok(!v1.ambiguous);
});
test('改名：带 ID 的旧记录跟着账号走，统计和主页都算到本人', () => {
  const players = [{ name: 'Alicia', uid: 'alice', self: true, formerNames: ['Alice'] }, { name: 'Bob', uid: 'bob', self: true }];
  const ms = ID.normalizeMatches([m('r1', ['Alice'], ['Bob'], ['alice'], ['bob'], 'a', 4, 2, '2026-10-01')], players);
  assert.deepStrictEqual(ms[0].a, ['Alicia']); assert.deepStrictEqual(ms[0].aKeys, ['alice']);
  const st = S.playerStats(ms, players);
  assert.strictEqual(st.map.alice.win, 1);
  assert.strictEqual(S.display(st, 'Alicia', null, 'alice').played, '1 场');
  assert.strictEqual(S.display(st, 'Alicia', null).played, '1 场', '只有名字时按唯一昵称找到账号');
  assert.match(S.display(st, 'Alicia', null, 'alice').record, /^\d+ 胜 \d+ 负$/, '报名名单写「N 胜 M 负」');
  assert.strictEqual(S.display(st, '没打过的人', null).record, '暂无');
});
test('旧记录（没有 ID）：名字唯一对应账号的照常计入；同名的不算到任何账号', () => {
  const players = [{ name: 'Bob', uid: 'bob', self: true }, { name: 'Sam', uid: '', ambiguous: true, self: true }];
  const ms = ID.normalizeMatches([m('o1', ['Bob'], ['Sam'], [], [], 'a', 4, 0, '2026-01-01')], players);
  assert.deepStrictEqual(ms[0].aKeys, ['bob']);
  assert.deepStrictEqual(ms[0].bKeys, ['n:Sam']);
  const st = S.playerStats(ms, players);
  assert.strictEqual(st.map.bob.played, 1);
  assert.strictEqual(st.map['n:Sam'].played, 1);
  assert.ok(!st.map.sam1 && !st.map.sam2);
});
test('排行和等级分：按身份累计，带展示名字；水平分涨跌按身份记', () => {
  const players = [{ name: 'A', uid: 'a', self: true, level: 3 }, { name: 'B', uid: 'b', self: true, level: 3 }];
  const ms = ID.normalizeMatches([m('k1', ['A'], ['B'], ['a'], ['b'], 'a', 4, 0, '2026-10-01')], players);
  const rows = computeRank(ms, 'all');
  assert.deepStrictEqual(rows.map((r) => [r.key, r.name, r.win]), [['a', 'A', 1], ['b', 'B', 0]]);
  const rt = R.computeRatings(ms, R.startLevelsFrom(players));
  assert.ok(rt.deltas.k1.a > 0 && rt.deltas.k1.b < 0);
  assert.strictEqual(R.levelOf(rt, 'A', players), rt.players.a.level);
  assert.strictEqual(R.levelOf(rt, 'Nobody', players), R.DEFAULT_LEVEL);
});
test('自评水平：账号按用户 ID 取，不借用同名球员的', () => {
  const players = [{ name: 'Sam', uid: '', ambiguous: true, self: true, level: 4.5 }, { name: 'Bob', uid: 'bob', self: true, level: 2 }];
  const sl = R.startLevelsFrom(players);
  assert.strictEqual(sl.bob, 2); assert.ok(!('Sam' in sl));
});
test('旧缓存里的比赛没有统计身份时，仍按名字计算（不报错）', () => {
  const rows = computeRank([{ _id: 'c1', a: ['A'], b: ['B'], winner: 'a', sets: [{ a: 4, b: 1 }] }], 'all');
  assert.deepStrictEqual(rows.map((r) => r.key), ['A', 'B']);
  const rt = R.computeRatings([{ _id: 'c1', a: ['A'], b: ['B'], winner: 'a', sets: [{ a: 4, b: 1 }] }], { A: 3 });
  assert.strictEqual(rt.players.A.name, 'A');
});

test('交手记录：按用户 ID、只算分在两边的比赛（搭档不算）；弃权不计胜负；同名账号不混', () => {
  const players = [{ name: 'Ann', uid: 'ann', self: true }, { name: 'Bob', uid: 'bob', self: true }, { name: 'Cat', uid: 'cat', self: true }, { name: 'Dan', uid: 'dan', self: true }];
  const raw = [
    m('h1', ['Ann'], ['Bob'], ['ann'], ['bob'], 'a', 4, 1, '2026-10-01'),
    m('h2', ['Bob'], ['Ann'], ['bob'], ['ann'], 'a', 4, 2, '2026-10-02'),
    m('h3', ['Ann', 'Bob'], ['Cat', 'Dan'], ['ann', 'bob'], ['cat', 'dan'], 'a', 4, 0, '2026-10-03'), // 搭档：不算交手
    m('h4', ['Ann', 'Cat'], ['Bob', 'Dan'], ['ann', 'cat'], ['bob', 'dan'], 'b', 3, 4, '2026-10-04'), // 双打对手：算
    Object.assign(m('h5', ['Ann'], ['Bob'], ['ann'], ['bob'], 'a', 0, 0, '2026-10-05'), { sets: [], outcome: 'walkover' }),
    m('h6', ['Bob'], ['Ann'], ['bob2'], ['ann'], 'a', 4, 0, '2026-10-06'), // 另一个也叫 Bob 的账号：不算
  ];
  const ms = ID.normalizeMatches(raw, players);
  const h = PV.h2hView(ms, 'ann', 'Ann', 'bob', 'Bob');
  assert.deepStrictEqual([h.played, h.win, h.lose, h.total], [3, 1, 2, 4]);
  assert.deepStrictEqual(h.rows.map((x) => x.id), ['h5', 'h4', 'h2', 'h1']);
  assert.strictEqual(h.rows[0].outcomeTag, '弃权胜');
  assert.strictEqual(h.rows[2].score, '2-4'); // 比分从「我」的角度看
  // 反过来看，胜负正好相反
  const r = PV.h2hView(ms, 'bob', 'Bob', 'ann', 'Ann');
  assert.deepStrictEqual([r.played, r.win, r.lose], [3, 2, 1]);
  assert.strictEqual(PV.h2hView(ms, 'ann', 'Ann', 'ann', 'Ann'), null);
  assert.strictEqual(PV.h2hView(ms, '', '', 'bob', 'Bob'), null);
  assert.deepStrictEqual(PV.h2hView(ms, 'cat', 'Cat', 'dan', 'Dan').rows.map((x) => x.id), ['h4']); // h3 是搭档，只有 h4 是对手
  // 2026-12-14 球友主页「我和 TA」：拆分单打交手 / 双打交手 / 做搭档统计
  assert.deepStrictEqual(h.single, { played: 2, win: 1, lose: 1 });
  assert.deepStrictEqual(h.double, { played: 1, win: 0, lose: 1 });
  assert.deepStrictEqual(h.partner, { played: 1, win: 1, lose: 0, rate: 100 });
  assert.deepStrictEqual(h.chips.map((c) => [c.k, c.text, c.sub]), [
    ['single', '1 胜 1 负', '2 场'],
    ['double', '0 胜 1 负', '1 场'],
    ['partner', '1 胜 0 负', '胜率 100%'],
  ]);
  assert.strictEqual(h.hasAny, true);
  // 只有做过搭档、没有隔网交手过：hasAny 为真，chips 只出「做搭档」
  const onlyPartner = PV.h2hView([ms[2]], 'ann', 'Ann', 'bob', 'Bob');
  assert.strictEqual(onlyPartner.total, 0);
  assert.strictEqual(onlyPartner.hasAny, true);
  assert.deepStrictEqual(onlyPartner.partner, { played: 1, win: 1, lose: 0, rate: 100 });
  assert.deepStrictEqual(onlyPartner.chips.map((c) => c.k), ['partner']);
});
test('等级走势：取最近 30 场，和等级历史一致；刻度和柱子同一把尺（刻度 0.5 一档，首尾和最高写两位小数）；不足 2 场不显示', () => {
  const players = [{ name: 'Ann', uid: 'ann', self: true, level: 3 }, { name: 'Bob', uid: 'bob', self: true, level: 3 }];
  const raw = [];
  for (let i = 0; i < 34; i++) raw.push(m('t' + String(i).padStart(2, '0'), ['Ann'], ['Bob'], ['ann'], ['bob'], i % 3 ? 'a' : 'b', i % 3 ? 4 : 1, i % 3 ? 1 : 4, '2026-09-' + String(1 + (i % 28)).padStart(2, '0')));
  const ms = ID.normalizeMatches(raw, players);
  const v = PV.playerView({ ann: { name: 'Ann', level: 3 }, bob: { name: 'Bob', level: 3 } }, players, ms, 'ann');
  const hist = R.computeRatings(ms, R.startLevelsFrom(players)).players.ann.history;
  assert.strictEqual(v.trend.n, 30);
  assert.strictEqual(v.trend.bars.length, 30);
  assert.ok(v.trend.bars.every((b) => b.h > 0 && b.h <= 100), '最低的那场也离底线有一截');
  assert.ok(v.trend.bars[29].last && !v.trend.bars[28].last, '只有最后一根标当前等级');
  assert.strictEqual(v.trend.few, false);
  assert.strictEqual(v.trend.last, R.fmt(hist[hist.length - 1].level));
  assert.strictEqual(v.trend.first, R.fmt(hist[hist.length - 30].level));
  const lv = hist.slice(-30).map((x) => x.level);
  assert.strictEqual(v.trend.max, R.fmt(Math.max.apply(null, lv)));
  // 刻度：从上往下、0.5 一档、最上一条 100%、最下一条是底线 0%；柱高按同一把尺换算
  const t = v.trend.ticks;
  assert.strictEqual(t[0].pos, 100);
  assert.ok(t[t.length - 1].base && t[t.length - 1].pos === 0);
  const lo = Number(t[t.length - 1].v), hi = Number(t[0].v);
  assert.ok(lo <= Math.min.apply(null, lv) - 0.1 + 1e-9 && hi >= Math.max.apply(null, lv), '刻度把所有柱子框在里面');
  lv.forEach((x, i) => assert.ok(Math.abs(v.trend.bars[i].h - ((x - lo) / (hi - lo)) * 100) <= 0.05, '柱高和刻度对得上'));
  assert.strictEqual(PV.trendView(hist.slice(0, 1)), null);
  // 截图里的情况：同一天 3 场，1.5 → 1.7 → 2.0
  const day = PV.trendView([{ level: 1.5, delta: 0, date: '2026-11-25' }, { level: 1.7, delta: 0.2, date: '2026-11-25' }, { level: 2.0, delta: 0.3, date: '2026-11-25' }]);
  assert.deepStrictEqual(day.ticks.map((x) => [x.v, x.pos]), [['2.0', 100], ['1.5', 50], ['1.0', 0]], '1.5 正好在整档上：底线往下多留一档');
  assert.deepStrictEqual(day.bars.map((b) => b.h), [50, 70, 100], '1.5 的柱顶正好落在 1.5 那条线上');
  assert.deepStrictEqual([day.sameDay, day.from, day.few, day.last, day.bars[0].up, day.bars[2].up], [true, '11-25', true, '2.00', false, true]);
  const span = PV.trendView([{ level: 1.0, delta: 0, date: '2026-01-02' }, { level: 4.2, delta: 1, date: '2026-03-04' }]);
  assert.deepStrictEqual(span.ticks.map((x) => x.v), ['4.5', '3.5', '2.5', '1.5', '0.5'], '跨度大时每 1.0 一条线');
  assert.deepStrictEqual([span.sameDay, span.from, span.to], [false, '01-02', '03-04']);
  // 跨度为奇数个 0.5（如 1.2 → 3.5，lo=1.0、原始 hi=3.5、span=2.5）：步长 1.0 时顶线补齐到 4.0，保证最上一条刻度落在 100% 且柱子不超顶线
  const oddSpan = PV.trendView([{ level: 1.2, delta: 0, date: '2026-01-02' }, { level: 3.5, delta: 0.5, date: '2026-03-04' }]);
  assert.deepStrictEqual(oddSpan.ticks.map((x) => [x.v, x.pos]), [['4.0', 100], ['3.0', 66.7], ['2.0', 33.3], ['1.0', 0]]);
  assert.ok(oddSpan.bars.every((b) => b.h > 0 && b.h <= 100));
  // 界面（已迁至二级页 pages/report）：说明文字单独一行图例（不挤在日期那一行），同一天只写一次日期，配色是淡紫 / 淡砖红（不是红绿）
  const fs = require('fs'), path = require('path');
  const homeXml = fs.readFileSync(path.join(__dirname, '..', 'components/player-home/player-home.wxml'), 'utf8');
  assert.ok(!/class="tr-plot"/.test(homeXml), '等级走势已迁入球风与年度数据页，主页不再堆柱状图');
  const xml = fs.readFileSync(path.join(__dirname, '..', 'pkg-tools/report/report.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'pkg-tools/report/report.wxss'), 'utf8');
  const card = xml.slice(xml.indexOf('等级走势'), xml.indexOf('打球热力图'));
  assert.ok(!/绿涨红跌/.test(card));
  assert.ok(/<view class="tr-x[^>]*>[^\n]*wx:if="\{\{!view\.trend\.sameDay\}\}">\{\{view\.trend\.to\}\}/.test(card), '同一天只写一次日期');
  assert.ok(/class="tr-legend"/.test(card) && /class="tr-grid/.test(card) && /\{\{view\.trend\.last\}\}/.test(card));
  assert.ok(/\.tr-bar\.up \{ background: #9A9AC6; \}/.test(css) && /\.tr-bar\.down \{ background: #DDA9A9; \}/.test(css));
  assert.strictEqual(PV.playerView({ zed: { name: 'Zed' } }, players, ms, 'zed').trend, null);
});

test('搭档统计：按搭档累计场数和胜率；最佳搭档从打满 3 场的里面选；单打不算', () => {
  const players = ['Ann', 'Bob', 'Cat', 'Dan', 'Eli'].map((n) => ({ name: n, uid: n.toLowerCase(), self: true }));
  const d = (id, a, b, w, date) => Object.assign(m(id, a, b, a.map((n) => n.toLowerCase()), b.map((n) => n.toLowerCase()), w, w === 'a' ? 4 : 1, w === 'a' ? 1 : 4, date), { type: 'double' });
  const raw = [
    d('p1', ['Ann', 'Bob'], ['Cat', 'Dan'], 'a', '2026-03-01'), d('p2', ['Ann', 'Bob'], ['Cat', 'Dan'], 'a', '2026-03-02'),
    d('p3', ['Cat', 'Dan'], ['Bob', 'Ann'], 'a', '2026-03-03'), d('p4', ['Ann', 'Bob'], ['Cat', 'Eli'], 'b', '2026-03-04'),
    d('p5', ['Ann', 'Cat'], ['Bob', 'Dan'], 'a', '2026-04-01'), d('p6', ['Ann', 'Cat'], ['Bob', 'Dan'], 'a', '2026-04-02'), d('p7', ['Dan', 'Bob'], ['Cat', 'Ann'], 'b', '2026-04-03'),
    d('p8', ['Ann', 'Dan'], ['Bob', 'Cat'], 'a', '2026-05-01'),
    m('p9', ['Ann'], ['Bob'], ['ann'], ['bob'], 'a', 4, 0, '2026-05-02'), // 单打
    Object.assign(d('pa', ['Ann', 'Bob'], ['Cat', 'Dan'], 'a', '2026-05-03'), { sets: [], outcome: 'walkover' }), // 弃权不算
  ];
  const ms = ID.normalizeMatches(raw, players);
  const pv = PV.partnersView(ms, 'ann', 'Ann');
  assert.deepStrictEqual(pv.list.map((x) => [x.name, x.played, x.win, x.rate]), [['Bob', 4, 2, 50], ['Cat', 3, 3, 100], ['Dan', 1, 1, 100]]);
  assert.strictEqual(pv.best.name, 'Cat'); // Dan 只打了 1 场，不参选
  assert.strictEqual(PV.partnersView(ms, 'eli', 'Eli').best, null);
  assert.strictEqual(PV.partnersView(ID.normalizeMatches([raw[8]], players), 'ann', 'Ann'), null);
});
test('趣味榜单：本月活跃、当前连胜、本月进步；只算正常完赛，按单双打筛选', () => {
  const players = [{ name: 'Ann', uid: 'ann', self: true, level: 3 }, { name: 'Bob', uid: 'bob', self: true, level: 3 }, { name: 'Cat', uid: 'cat', self: true, level: 3 }];
  const raw = [
    m('b1', ['Ann'], ['Bob'], ['ann'], ['bob'], 'b', 1, 4, '2026-10-20'),
    m('b2', ['Ann'], ['Bob'], ['ann'], ['bob'], 'a', 4, 1, '2026-11-01'),
    m('b3', ['Ann'], ['Cat'], ['ann'], ['cat'], 'a', 4, 2, '2026-11-02'),
    Object.assign(m('b4', ['Cat'], ['Ann'], ['cat'], ['ann'], 'a', 0, 0, '2026-11-03'), { sets: [], outcome: 'walkover' }), // 弃权：不打断连胜，也不算场数
  ].map((x) => Object.assign({ type: 'single' }, x));
  const ms = ID.normalizeMatches(raw, players);
  const rt = R.computeRatings(ms, R.startLevelsFrom(players));
  const b = S.boards(ms, rt, 'all', '2026-11');
  assert.deepStrictEqual([b.active.ann, b.active.bob, b.active.cat], [2, 1, 1]);
  assert.deepStrictEqual([b.streak.ann, b.streak.bob, b.streak.cat], [2, 0, 0]);
  const sum = (k) => Math.round(rt.players[k].history.filter((h) => h.date.indexOf('2026-11') === 0).reduce((t, h) => t + h.delta, 0) * 100) / 100;
  assert.strictEqual(b.gain.ann, sum('ann'));
  assert.ok(b.gain.ann > 0 && b.gain.bob < 0);
  assert.deepStrictEqual(S.boards(ms, rt, 'double', '2026-11').active, {});
  assert.deepStrictEqual(S.boards(ms, rt, 'all', '2026-12').active, {});
});
test('冠军榜、送蛋榜、吃蛋榜：冠军看活动最后一轮（弃权胜也算），送蛋 / 吃蛋按盘数、只算正常完赛；双打两人各记', () => {
  const players = ['ann', 'bob', 'cat', 'dan'].map((u) => ({ name: u, uid: u, self: true, level: 3 }));
  const raw = [
    Object.assign(m('c1', ['ann'], ['bob'], ['ann'], ['bob'], 'a', 6, 0, '2026-11-01'), { type: 'single', sets: [{ a: 6, b: 0 }, { a: 4, b: 6 }, { a: 6, b: 0 }] }),
    Object.assign(m('c2', ['ann'], ['bob'], ['ann'], ['bob'], 'b', 0, 4, '2026-11-02'), { type: 'single', drawId: 'd1', stage: '单淘汰 · 最后一轮' }),
    Object.assign(m('c3', ['cat'], ['ann'], ['cat'], ['ann'], 'a', 0, 0, '2026-11-03'), { type: 'single', drawId: 'd2', stage: '决赛', sets: [], outcome: 'walkover' }),
    Object.assign(m('c4', ['ann', 'cat'], ['bob', 'dan'], ['ann', 'cat'], ['bob', 'dan'], 'a', 6, 0, '2026-11-04'), { type: 'double', drawId: 'd3', stage: '第 1 轮' }),
    Object.assign(m('c5', ['dan'], ['cat'], ['dan'], ['cat'], 'a', 3, 0, '2026-11-05'), { type: 'single' }), // 3-0 不算蛋
  ];
  const ms = ID.normalizeMatches(raw, players);
  const t = S.tally(ms, 'all');
  assert.deepStrictEqual(t.champ, { bob: 1, cat: 1 });
  assert.deepStrictEqual(t.bagel, { ann: 3, bob: 1, cat: 1 });
  assert.deepStrictEqual(t.egg, { bob: 3, ann: 1, dan: 1 });
  // 净额结算（S.eggNet）：ann 送3吃1→净送2，bob 送1吃3→净吃2，cat 送1→净送1，dan 吃1→净吃1；打平不上榜
  assert.deepStrictEqual(S.eggNet(t), { give: { ann: 2, cat: 1 }, take: { bob: 2, dan: 1 } });
  assert.deepStrictEqual(S.eggNet({ bagel: { ann: 2, bob: 3 }, egg: { ann: 2, bob: 1, cat: 2 } }), { give: { bob: 2 }, take: { cat: 2 } });
  const d = S.tally(ms, 'double');
  assert.deepStrictEqual([d.champ, d.bagel, d.egg], [{}, { ann: 1, cat: 1 }, { bob: 1, dan: 1 }]);
  assert.deepStrictEqual([t.tb, S.donkeyNet(t)], [{}, {}], '没打过抢七：没有驴');
});
test('驴棚（2026-12-17）：打到抢七的每一盘，两边在场的人各得一头驴（双打四人都算、含决胜盘抢十，弃权不算）；净驴 = 抢七盘数 - 送出的蛋', () => {
  const players = ['ann', 'bob', 'cat', 'dan'].map((u) => ({ name: u, uid: u, self: true, level: 3 }));
  const raw = [
    Object.assign(m('t1', ['ann'], ['bob'], ['ann'], ['bob'], 'a', 5, 4, '2026-11-01'), { type: 'single', sets: [{ a: 5, b: 4, tbA: 7, tbB: 5 }, { a: 4, b: 5, tbA: 3, tbB: 7 }, { a: 4, b: 0 }] }),
    Object.assign(m('t2', ['ann', 'cat'], ['bob', 'dan'], ['ann', 'cat'], ['bob', 'dan'], 'b', 4, 5, '2026-11-02'), { type: 'double', sets: [{ a: 4, b: 5, tbA: 4, tbB: 7 }] }),
    Object.assign(m('t3', ['cat'], ['dan'], ['cat'], ['dan'], 'a', 1, 0, '2026-11-03'), { type: 'single', sets: [{ a: 6, b: 4 }, { a: 3, b: 6 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }] }),
    Object.assign(m('t4', ['dan'], ['ann'], ['dan'], ['ann'], 'a', 0, 0, '2026-11-04'), { type: 'single', sets: [{ a: 5, b: 4, tbA: 7, tbB: 2 }], outcome: 'walkover' }),
  ];
  const ms = ID.normalizeMatches(raw, players);
  const t = S.tally(ms, 'all');
  assert.deepStrictEqual(t.tb, { ann: 3, bob: 3, cat: 2, dan: 2 }, 't1 两盘抢七两人各 2 头，t2 双打四人各 1 头，t3 决胜盘抢十各 1 头，t4 弃权不算');
  assert.deepStrictEqual(t.bagel, { ann: 1 });
  assert.deepStrictEqual(S.donkeyNet(t), { ann: 2, bob: 3, cat: 2, dan: 2 }, 'ann 送的 1 个蛋抵掉 1 头');
  assert.deepStrictEqual(S.donkeyNet({ tb: { ann: 2, bob: 1 }, bagel: { ann: 2, bob: 3 }, egg: { bob: 5 } }), {}, '抵光或抵过头都不上驴棚');
  assert.deepStrictEqual(S.donkeyNet({ bagel: { ann: 1 } }), {}, '旧的 tally 结果没有 tb 也不出错');
  assert.deepStrictEqual(S.tally(ms, 'double').tb, { ann: 1, bob: 1, cat: 1, dan: 1 }, '按单双打筛');
});
test('性别查找：有用户 ID 按 ID，没有按名字；同名多个账号按名字找不到', () => {
  const g = S.genderFinder([{ name: 'Ann', uid: 'ann', gender: 'f' }, { name: 'Bob', uid: 'bob', gender: 'm' }, { name: 'Sam', uid: '', ambiguous: true, gender: 'm' }, { name: 'Zed', uid: 'zed', gender: '' }]);
  assert.deepStrictEqual([g('Ann', 'ann'), g('改过名', 'bob'), g('Ann'), g('Sam'), g('Zed', 'zed'), g('Ann', 'nobody')], ['女', '男', '女', '', '', '']);
});

test('黄金搭档榜（S.pairRank + pages/rank）：满 3 场入榜、顺序无关合并、双人公开展示才上榜、支持按胜率/胜场/场次和男双/女双/混双筛选', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const { createRequire } = require('module');
  const players = [
    { name: '阿炜', uid: 'u1', self: true, gender: 'm', shown: true },
    { name: 'Jerry', uid: 'u2', self: true, gender: 'm', shown: true },
    { name: '大芋头', uid: 'u3', self: true, gender: 'f', shown: true },
    { name: '何嘉璐', uid: 'u4', self: true, gender: 'f', shown: true },
    { name: '未公开', uid: 'u5', self: true, gender: 'm', shown: false },
  ];
  const raw = [
    // 阿炜/Jerry（男双）3 场：2 胜 1 负（67%），其中第 2 场顺序反着录
    m('p1', ['阿炜', 'Jerry'], ['大芋头', '何嘉璐'], ['u1', 'u2'], ['u3', 'u4'], 'a', 6, 3, '2026-11-01'),
    m('p2', ['Jerry', '阿炜'], ['大芋头', '何嘉璐'], ['u2', 'u1'], ['u3', 'u4'], 'a', 6, 4, '2026-11-02'),
    m('p3', ['阿炜', 'Jerry'], ['大芋头', '何嘉璐'], ['u1', 'u2'], ['u3', 'u4'], 'b', 4, 6, '2026-11-03'),
    // 大芋头/何嘉璐（女双）再赢 2 场未公开组合：共 5 场 3 胜 2 负（60%）
    m('p4', ['大芋头', '何嘉璐'], ['阿炜', '未公开'], ['u3', 'u4'], ['u1', 'u5'], 'a', 6, 2, '2026-11-04'),
    m('p5', ['大芋头', '何嘉璐'], ['阿炜', '未公开'], ['u3', 'u4'], ['u1', 'u5'], 'a', 6, 2, '2026-11-05'),
    m('p6', ['阿炜', '未公开'], ['大芋头', '何嘉璐'], ['u1', 'u5'], ['u3', 'u4'], 'a', 6, 4, '2026-11-06'),
    // 弃权不算
    Object.assign(m('p7', ['阿炜', 'Jerry'], ['大芋头', '何嘉璐'], ['u1', 'u2'], ['u3', 'u4'], 'a', 0, 0, '2026-11-07'), { sets: [], outcome: 'walkover' }),
    // 混双只有 2 场：未满 3 场不入榜
    m('p8', ['阿炜', '大芋头'], ['Jerry', '何嘉璐'], ['u1', 'u3'], ['u2', 'u4'], 'a', 6, 2, '2026-11-08'),
    m('p9', ['阿炜', '大芋头'], ['Jerry', '何嘉璐'], ['u1', 'u3'], ['u2', 'u4'], 'a', 6, 2, '2026-11-09'),
  ];
  const ms = ID.normalizeMatches(raw, players);
  const pr = S.pairRank(ms, 3);
  assert.strictEqual(pr.length, 3, '三对满 3 场的组合进入原始列表，未满 3 场的混双排除');
  const ab = pr.find((x) => x.key === 'u1|u2');
  assert.deepStrictEqual([ab.played, ab.win, ab.lose, ab.rate, ab.diff], [3, 2, 1, 67, 3]);

  // 页面级验证：双人公开展示过滤、按胜率/按场次排序、男双/女双筛选、切到 LULU 农场自动退出搭档模式
  const filename = path.resolve(__dirname, '../pages/rank/rank.js');
  const profiles = {};
  players.forEach((p) => { profiles[p.uid] = { name: p.name, shown: p.shown, gender: p.gender }; });
  let def;
  const req = createRequire(filename);
  const actions = [];
  const navs = [];
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => (id === '../../utils/db' ? { profilesOf: () => profiles } : req(id)),
    wx: {
      nextTick: (fn) => fn(),
      showActionSheet: (o) => { actions.push(o.itemList); o.success({ tapIndex: 1 }); },
      navigateTo: (o) => navs.push(o.url),
      switchTab: (o) => navs.push('tab:' + o.url),
      showToast() {},
    },
    Page: (d) => { def = d; }, console, Date, setTimeout, clearTimeout,
  });
  const pg = Object.assign({}, def, {
    data: JSON.parse(JSON.stringify(def.data)),
    setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); },
  });
  pg.setSource(ms, players, 'u1');
  pg.setFilter({ currentTarget: { dataset: { v: 'pair' } } });
  assert.strictEqual(pg.data.isPair, true);
  assert.strictEqual(pg.data.totalCount, 2, '含未公开成员 u5 的组合被过滤，只剩 2 对');
  assert.strictEqual(pg.data.lead.key, 'u1|u2', '默认按胜率排：67% > 50%');
  assert.strictEqual(pg.data.lead.hasMe, true);
  assert.strictEqual(pg.data.runners.length, 1);
  assert.strictEqual(pg.data.runners[0].key, 'u3|u4');

  // 切按场次排序：u3|u4（6 场）排到第 1
  pg.setPairSort({ currentTarget: { dataset: { v: 'played' } } });
  assert.strictEqual(pg.data.lead.key, 'u3|u4');
  assert.strictEqual(pg.data.lead.mainText, '6 场');

  // 筛女双：只剩 u3|u4
  pg.setPairGender({ currentTarget: { dataset: { v: 'ff' } } });
  assert.strictEqual(pg.data.totalCount, 1);
  assert.strictEqual(pg.data.lead.key, 'u3|u4');

  // 点组合弹出两位搭档主页选择并跳转
  pg.tapPair({ currentTarget: { dataset: { key: 'u3|u4' } } });
  assert.deepStrictEqual(Array.from(actions[0]), ['查看 大芋头 的主页', '查看 何嘉璐 的主页']);
  assert.strictEqual(navs[0], '/pages/player/player?uid=u4');

  // 切到 LULU 农场自动退出搭档模式回到「全部」
  pg.setView({ currentTarget: { dataset: { v: 'egg' } } });
  assert.strictEqual(pg.data.filter, 'all');

  // 边界：倒序比赛数组下球友改过昵称，pairRank 保留较新比赛名字；页面再优先同步个人资料最新昵称
  const renamedRaw = [
    Object.assign(m('rn3', ['阿炜新名', 'Jerry'], ['大芋头', '何嘉璐'], ['u1', 'u2'], ['u3', 'u4'], 'a', 6, 3, '2026-12-10'), { aKeys: ['u1', 'u2'], bKeys: ['u3', 'u4'] }),
    Object.assign(m('rn2', ['阿炜中名', 'Jerry'], ['大芋头', '何嘉璐'], ['u1', 'u2'], ['u3', 'u4'], 'a', 6, 4, '2026-11-20'), { aKeys: ['u1', 'u2'], bKeys: ['u3', 'u4'] }),
    Object.assign(m('rn1', ['阿炜老名', 'Jerry'], ['大芋头', '何嘉璐'], ['u1', 'u2'], ['u3', 'u4'], 'a', 6, 2, '2026-10-01'), { aKeys: ['u1', 'u2'], bKeys: ['u3', 'u4'] }),
  ];
  const renamedPr = S.pairRank(renamedRaw, 3);
  const rnPair = renamedPr.find((x) => x.key === 'u1|u2');
  assert.strictEqual(rnPair.p1.name, '阿炜新名', '倒序数组下不被最旧比赛的旧名覆盖');
  assert.strictEqual(rnPair.label, '阿炜新名 / Jerry');
  profiles.u1.name = '阿炜资料最新名';
  pg.setView({ currentTarget: { dataset: { v: 'level' } } });
  pg.setPairGender({ currentTarget: { dataset: { v: 'all' } } });
  pg.setSource(renamedRaw, players, 'u1');
  pg.setFilter({ currentTarget: { dataset: { v: 'pair' } } });
  assert.strictEqual(pg.data.lead.label, '阿炜资料最新名 / Jerry', '页面优先取个人资料最新昵称');

  // 边界：坏数据空名字不产出脏组合
  const badPr = S.pairRank([
    m('bad1', ['', 'Jerry'], ['大芋头', '何嘉璐'], ['', 'u2'], ['u3', 'u4'], 'a', 6, 4, '2026-12-01'),
    m('bad2', ['', 'Jerry'], ['大芋头', '何嘉璐'], ['', 'u2'], ['u3', 'u4'], 'a', 6, 4, '2026-12-02'),
    m('bad3', ['', 'Jerry'], ['大芋头', '何嘉璐'], ['', 'u2'], ['u3', 'u4'], 'a', 6, 4, '2026-12-03'),
  ], 3);
  assert.strictEqual(badPr.some((x) => x.key.includes('n:|') || x.key.endsWith('|n:')), false, '空名字组合被过滤');
});

module.exports = T;
