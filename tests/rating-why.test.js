// 「这场为什么涨分 / 掉分」：utils/rating.js 的 explain（这一场实际参与计算的数据）和 whyOf（解释文字），
// 以及比赛详情页只给本人看自己参加的正式比赛
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const R = require('../utils/rating');
const ID = require('../utils/ident');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));
const round2 = (x) => Math.round(x * 100) / 100;

// 单打 / 双打一场：aKeys / bKeys 是统计身份（这里直接用用户 ID）
let seq = 0;
const one = (a, b, winner, sets, o) => Object.assign({
  _id: 'm' + (++seq), date: '2026-11-' + String(10 + seq).padStart(2, '0'), createdAt: seq,
  a, b, aKeys: a, bKeys: b, winner, sets, outcome: 'normal',
}, o || {});
// 让每个人先打满 5 场（过了定级期）、水平分不变：和同水平的陪练打成 5:5（得局率 = 预期）。返回 { pre: 这些比赛, start: 起始水平（含陪练） }
function settled(levels) {
  const pre = [], start = Object.assign({}, levels);
  Object.keys(levels).forEach((k) => { for (let i = 0; i < 5; i++) { start['pad' + k + i] = levels[k]; pre.push(one([k], ['pad' + k + i], 'a', [{ a: 5, b: 5 }])); } });
  return { pre, start };
}
const why = (list, start, id, key) => { const r = R.computeRatings(list, start); return { r, w: R.whyOf(r, id, key), x: r.explain[id][key] }; };
const noNumbers = (w) => [w.reason].concat(w.notes).forEach((t) => assert.ok(!/[+-]\d/.test(t), '涨跌只给箭头，不写变化的数字：' + t));

test('输球涨分：输了但得局率高于赛前预期，水平分上升；比赛等级写两位小数「2.50 → 2.79」', () => {
  const m = one(['me'], ['op'], 'b', [{ a: 4, b: 6 }]);
  const { w, x } = why([m], { me: 2.5, op: 3.5 }, m._id, 'me');
  assert.strictEqual(x.share, 0.4);
  assert.ok(Math.abs(x.expected - R.expectedShare(2.5, 3.5)) < 1e-12);
  assert.ok(x.share > x.expected && x.delta > 0 && !x.won);
  assert.deepStrictEqual([w.dir, w.arrow, w.title], ['up', '↑', '水平分上升']);
  assert.strictEqual(w.reason, '这场输了，但你的得局率高于赛前预期，水平分上升了');
  assert.strictEqual(w.tierText, `比赛等级 2.50 → ${R.fmt(x.after)}`);
  assert.ok(/^\d\.\d\d$/.test(R.fmt(x.after)) && R.fmt(x.after) !== '2.50');
  assert.deepStrictEqual([w.shareText, w.expectedText], ['4/10 局 · 40%', `${Math.round(x.expected * 100)}%`]);
  assert.deepStrictEqual([w.mineLv, w.oppLv], ['2.50', '3.50']);
  noNumbers(w);
});

test('赢球掉分：赢了但局数低于赛前预期，水平分下降（分差不到 0.5，没有规则介入）', () => {
  const { pre, start } = settled({ me: 3.4, op: 3.0 });
  const m = one(['me'], ['op'], 'a', [{ a: 6, b: 5 }]);
  const { w, x } = why(pre.concat(m), start, m._id, 'me');
  assert.strictEqual(x.before, 3.4, '陪练场次没有改变水平分');
  assert.ok(x.won && x.share < x.expected && x.delta < 0 && !x.prov);
  assert.strictEqual(w.reason, '这场赢了，但你拿到的局数低于赛前预期，水平分下降了');
  assert.deepStrictEqual([w.dir, w.arrow, w.prov, w.provText], ['down', '↓', false, '']);
  assert.ok(!w.notes.some((t) => /0\.5/.test(t)), '分差规则没有生效就不提');
  noNumbers(w);
});

test('去掉「高出 0.5 赢球不加分」（2026-12-04）：分差大也按得局率照常涨跌，强手和弱一些的人打不会只跌不涨', () => {
  const { pre, start } = settled({ me: 4.0, op: 3.0 });
  const big = one(['me'], ['op'], 'a', [{ a: 6, b: 0 }]);
  const { w, x } = why(pre.concat(big), start, big._id, 'me');
  assert.ok(x.share > x.expected && x.delta > 0 && x.after > x.before && x.rel === 1, '赢得比预期多：照常上升');
  assert.strictEqual(w.dir, 'up');
  assert.ok(!/0\.5 以上|不加分/.test([w.reason].concat(w.notes).join('')), '不再提这条规则');
  // 同样分差，赢得少（得局率低于预期）：照常下降
  const thin = one(['me'], ['op'], 'a', [{ a: 6, b: 4 }]);
  const t = why(pre.concat(thin), start, thin._id, 'me');
  assert.ok(t.x.delta < 0);
  assert.strictEqual(t.w.reason, '这场赢了，但你拿到的局数低于赛前预期，水平分下降了');
  // 涨跌对称：赢得多涨的幅度和赢得少跌的幅度都按同一个公式（以前赢得多被压成 0、赢得少照扣，长期只跌不涨）
  assert.ok(Math.abs(x.delta - 0.6 * (x.share - x.expected) * x.weight) < 1e-12 && Math.abs(t.x.delta - 0.6 * (t.x.share - t.x.expected) * t.x.weight) < 1e-12);
});

test('对手还在定级期（2026-12-04）：定级完成的一方按对手已打场数 / 5 打折，对手第 1 场时不变化；新人自己照常全额变化', () => {
  const { pre, start } = settled({ me: 3.0 });
  start.nb = 4.0; // 新人自评 4.0，实际打得很差
  const first = one(['me'], ['nb'], 'a', [{ a: 6, b: 1 }, { a: 6, b: 2 }]);
  const f = why(pre.concat(first), start, first._id, 'me');
  assert.deepStrictEqual([f.x.rel, f.x.delta, f.x.after], [0, 0, 3.0], '对手第 1 场：老球员的等级不被新人不准的自评抬高');
  assert.deepStrictEqual([f.w.dir, f.w.arrow], ['flat', '']);
  assert.match(f.w.reason, /对方这场是第一次正式比赛、还没有定级，这场不改变你的水平分/);
  const nb = R.whyOf(f.r, first._id, 'nb');
  assert.ok(f.r.explain[first._id].nb.rel === 1 && f.r.explain[first._id].nb.delta < -0.5, '新人自己（定级中）照常全额下调');
  assert.strictEqual(nb.dir, 'down');
  // 对手第 2 场（已打 1 场）：按 1/5 计入，说明里写出比例
  const second = one(['me'], ['nb'], 'a', [{ a: 6, b: 3 }]);
  const s2 = why(pre.concat(first, second), start, second._id, 'me');
  assert.ok(Math.abs(s2.x.rel - 0.2) < 1e-12 && s2.x.delta !== 0);
  assert.ok(Math.abs(s2.x.delta - 0.6 * (s2.x.share - s2.x.expected) * s2.x.weight * 0.2) < 1e-12);
  assert.ok(s2.w.notes.some((t) => /对方还在定级期.*20%/.test(t)));
  // 自己也在定级期：不打折
  const both = one(['nb2'], ['nb3'], 'a', [{ a: 6, b: 2 }]);
  const b = why([both], {}, both._id, 'nb2');
  assert.ok(b.x.rel === 1 && b.x.delta > 0);
  // 双打：搭档 nb 已打 2 场（没定级 0.6，按半个人 0.3）+ 两位对手第 1 场（各 0.5）→ 超过 1，不计入
  const dbl = one(['me', 'nb'], ['p1', 'p2'], 'a', [{ a: 6, b: 4 }]);
  const d = R.computeRatings(pre.concat(first, second, dbl), start).explain[dbl._id].me;
  assert.strictEqual(d.rel, 0);
  // 两位对手都是第 1 场（对方整队水平未知，和单打对手是新人一样）：不变化，说明原因
  const all3 = one(['me', 'q1'], ['q2', 'q3'], 'a', [{ a: 6, b: 4 }]);
  start.q1 = 3.0; pre.push(...[0, 1, 2, 3, 4].map((i) => one(['q1'], ['padq' + i], 'a', [{ a: 5, b: 5 }]))); [0, 1, 2, 3, 4].forEach((i) => { start['padq' + i] = 3.0; });
  const a3 = why(pre.concat(all3), start, all3._id, 'me');
  assert.deepStrictEqual([a3.x.rel, a3.w.dir], [0, 'flat']);
  assert.match(a3.w.reason, /搭档或对手里还没有定级的人太多，赛前预期不准，这场不改变你的水平分/);
});

test('双打搭档是新人（2026-12-04）：自评不准的新搭档会让队伍预期偏掉，定级完成的一方按没定级的人在赛前预期里占的比例少算；两人变化不同时不说「变化相同」', () => {
  const { pre, start } = settled({ me: 3.0, o1: 3.0, o2: 3.0 });
  start.nb = 4.0; // 新搭档自评 4.0：队伍平均 3.5，赛前预期偏高
  const m = one(['me', 'nb'], ['o1', 'o2'], 'b', [{ a: 2, b: 6 }], { type: 'double' });
  const { r, w, x } = why(pre.concat(m), start, m._id, 'me');
  assert.strictEqual(x.rel, 0.5, '搭档第 1 场：队伍平均里有一半是没定级的，按一半计');
  assert.ok(Math.abs(x.delta - 0.6 * (x.share - x.expected) * x.weight * 0.5) < 1e-12, '老球员这场的下调按一半计');
  assert.ok(w.notes.some((t) => /搭档或对手还在定级期，赛前预期不够准，这场对你的影响按 50% 计算/.test(t)));
  assert.ok(w.notes.some((t) => t === '双打按两人平均水平作为队伍水平'), '搭档（定级中、全额）和自己变化不同：不说「变化相同」');
  const nb = r.explain[m._id].nb;
  assert.ok(nb.rel === 1 && nb.delta < x.delta, '新搭档自己照常全额下调，比老球员多');
  // 对手：对面有一位新人，同样按一半计
  assert.strictEqual(r.explain[m._id].o1.rel, 0.5);
  // 四人都定级完成：两人变化相同，照常说明
  const m2 = one(['me', 'o1'], ['o2', 'nb'], 'a', [{ a: 6, b: 3 }], { type: 'double' });
  const plain4 = settled({ me: 3.0, o1: 3.0, o2: 3.0, nb: 3.0 });
  const w2 = R.whyOf(R.computeRatings(plain4.pre.concat(m2), plain4.start), m2._id, 'me');
  assert.ok(w2.notes.some((t) => t === '双打按两人平均水平作为队伍水平，同队两人这场的变化相同'));
});

test('到了下限：战绩列表的箭头（deltas）、走势（history）和「为什么」用同一个实际变化，不再出现列表 ↓、详情「没有变化」', () => {
  const { pre, start } = settled({ me: 1.0, op: 3.0 });
  const m = one(['me'], ['op'], 'b', [{ a: 0, b: 6 }]);
  const r = R.computeRatings(pre.concat(m), start);
  const x = r.explain[m._id].me;
  assert.ok(x.delta < 0 && x.after === 1.0 && x.clamped);
  assert.strictEqual(r.deltas[m._id].me, 0);
  assert.strictEqual(r.players.me.history.slice(-1)[0].delta, 0);
  assert.strictEqual(R.whyOf(r, m._id, 'me').dir, 'flat');
  assert.strictEqual(R.fmtDelta(r.deltas[m._id].me), '');
});

test('比赛等级两位小数：变了写「比赛等级 3.00 → 3.xx」，没变写「比赛等级仍为 3.00」', () => {
  const { pre, start } = settled({ me: 3.0, op: 3.0 });
  const m = one(['me'], ['op'], 'a', [{ a: 6, b: 4 }]);
  const { w, x } = why(pre.concat(m), start, m._id, 'me');
  assert.ok(x.after > x.before);
  assert.strictEqual(w.tierText, `比赛等级 3.00 → ${R.fmt(x.after)}`);
  assert.strictEqual(w.reason, '这场赢了，你的得局率也高于赛前预期，水平分上升了');
  // 得局率和预期一样：没有变化
  const even = one(['me'], ['op'], 'a', [{ a: 5, b: 5 }]);
  const e = why(pre.concat(even), start, even._id, 'me');
  assert.deepStrictEqual([e.w.dir, e.w.tierText], ['flat', '比赛等级仍为 3.00']);
  assert.strictEqual(e.w.reason, '你的得局率和赛前预期几乎一样，水平分基本没有变化');
});

test('双打：用双方队伍水平（两人平均）解释，「你们」，同队两人变化相同', () => {
  const m = one(['me', 'pa'], ['o1', 'o2'], 'a', [{ a: 6, b: 4 }], { type: 'double' });
  const r = R.computeRatings([m], { me: 3.0, pa: 2.0, o1: 3.0, o2: 3.0 });
  const w = R.whyOf(r, m._id, 'me'), x = r.explain[m._id].me;
  assert.strictEqual(x.mine, 2.5); assert.strictEqual(x.opp, 3.0);
  assert.ok(Math.abs(x.expected - R.expectedShare(2.5, 3.0)) < 1e-12);
  assert.strictEqual(r.explain[m._id].pa.delta, x.delta, '同队两人变化相同');
  assert.ok(w.double);
  assert.deepStrictEqual([w.mineLv, w.oppLv], ['2.50', '3.00']);
  assert.strictEqual(w.reason, '这场赢了，你们的得局率也高于赛前预期，水平分上升了');
  assert.ok(w.notes.some((t) => /两人平均/.test(t)));
  // 对方队伍：输了且得局率低于预期
  assert.strictEqual(R.whyOf(r, m._id, 'o1').reason, '这场输了，你们的得局率低于赛前预期，水平分下降了');
});

test('定级中沿用「定级中 N/5」；局数少按比例、到了上下限才附说明', () => {
  const list = [];
  for (let i = 0; i < 6; i++) list.push(one(['me'], ['op' + i], i % 2 ? 'a' : 'b', [{ a: 6, b: 4 }]));
  const r = R.computeRatings(list, {});
  assert.deepStrictEqual(list.map((m) => R.whyOf(r, m._id, 'me').provText), ['定级中 1/5', '定级中 2/5', '定级中 3/5', '定级中 4/5', '定级中 5/5', '']);
  assert.match(R.whyOf(r, list[0]._id, 'me').provNote, /前 5 场是定级期/);
  const short = one(['me'], ['op'], 'a', [{ a: 4, b: 1 }]);
  assert.ok(why([short], {}, short._id, 'me').w.notes.indexOf('这场一共 5 局（不到 10 局），变化幅度按 5/10 计算') >= 0);
  assert.ok(!why([list[0]], {}, list[0]._id, 'me').w.notes.some((t) => /不到 10 局/.test(t)), '10 局及以上不提');
  // 上限：涨到 7.0 停住；已经在 7.0 就没有变化
  const top = one(['me'], ['op'], 'a', [{ a: 6, b: 0 }]);
  const near = why([top], { me: 6.95, op: 6.95 }, top._id, 'me');
  assert.ok(near.x.clamped && near.x.after === 7);
  assert.strictEqual(near.w.dir, 'up');
  assert.ok(near.w.notes.some((t) => /上限 7\.0/.test(t)));
  const at = why([top], { me: 7.0, op: 7.0 }, top._id, 'me');
  assert.deepStrictEqual([at.w.dir, at.w.reason], ['flat', '水平分已经到了上限 7.0，这场没有再变化']);
});

test('用的是这一场实际参与计算的数据：赛前水平是当时的（不按今天的等级倒推），和战绩列表的箭头、等级记录一致；不改变原来的计算结果', () => {
  const list = [one(['me'], ['op'], 'b', [{ a: 2, b: 6 }]), one(['me'], ['op'], 'a', [{ a: 6, b: 1 }]), one(['me'], ['op'], 'b', [{ a: 3, b: 6 }])];
  const r = R.computeRatings(list, { me: 3.0, op: 3.0 });
  const xs = list.map((m) => r.explain[m._id].me);
  assert.strictEqual(xs[0].before, 3.0, '第一场用起始水平，不是今天的等级');
  assert.strictEqual(xs[1].before, xs[0].after); assert.strictEqual(xs[2].before, xs[1].after);
  list.forEach((m, i) => {
    assert.strictEqual(r.deltas[m._id].me, round2(xs[i].delta));
    assert.strictEqual(R.whyOf(r, m._id, 'me').arrow, R.fmtDelta(r.deltas[m._id].me), '和战绩列表的 ↑ / ↓ 一样');
    assert.strictEqual(r.players.me.history[i].level, round2(xs[i].after));
    assert.ok(Math.abs(r.pre[m._id].a - round2(xs[i].mine)) < 1e-9);
  });
  assert.strictEqual(r.players.me.level, round2(xs[2].after));
  // 弃权、退赛、没有局分的场次不参与计算，也就没有解释
  const wo = one(['me'], ['op'], 'a', [], { outcome: 'walkover' });
  const rt = one(['me'], ['op'], 'a', [{ a: 3, b: 1 }], { outcome: 'retired' });
  const empty = one(['me'], ['op'], 'a', []);
  const r2 = R.computeRatings(list.concat([wo, rt, empty]), { me: 3.0, op: 3.0 });
  [wo, rt, empty].forEach((m) => { assert.strictEqual(R.whyOf(r2, m._id, 'me'), null); assert.strictEqual(r2.explain[m._id], undefined); });
  assert.strictEqual(r2.players.me.level, r.players.me.level, '不计分的场次不影响结果');
  assert.strictEqual(R.whyOf(r, 'nope', 'me'), null);
  assert.strictEqual(R.whyOf(r, list[0]._id, 'stranger'), null);
});

/* ---------- 比赛详情页 ---------- */
function loadPage(deps) {
  const filename = path.resolve(__dirname, '../pkg-manage/match/match.js');
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => deps[id] || createRequire(filename)(id), wx: { navigateTo() {} }, Page: (d) => { def = d; }, console, setTimeout() {},
  });
  return Object.assign({}, def, { data: plain(def.data), setData(p) { Object.assign(this.data, p); } });
}

test('比赛详情页：只给本人看自己参加的正式比赛；弃权、退赛、没有局分只说明能确认的状态；不是自己的、不在正式战绩里的不显示', async () => {
  const players = [{ name: '我', uid: 'me', self: true, level: 2.5 }, { name: '对手', uid: 'op', self: true, level: 3.5 }, { name: '路人', uid: 'x', self: true }];
  const raw = (id, o) => Object.assign({ _id: id, date: '2026-11-20', createdAt: 1, a: ['我'], b: ['对手'], aIds: ['me'], bIds: ['op'], winner: 'b', sets: [{ a: 4, b: 6 }], outcome: 'normal' }, o || {});
  const rows = {
    up: raw('up'),
    wo: raw('wo', { outcome: 'walkover', sets: [] }),
    rt: raw('rt', { outcome: 'retired', sets: [{ a: 2, b: 1 }] }),
    empty: raw('empty', { sets: [] }),
    pending: raw('pending'),
    legacy: raw('legacy', { aIds: [], a: ['老名字'] }),
  };
  const official = ID.normalizeMatches(['up', 'wo', 'rt', 'empty', 'legacy'].map((k) => rows[k]), players);
  const open = async (id, me) => {
    const p = loadPage({
      '../../utils/cloud': { call: async () => ({ match: rows[id], status: id === 'pending' ? 'pending' : 'official' }) },
      '../../utils/db': {
        fetchPlayersFull: async () => players, cachedPlayersFull: () => players, myOpenid: async () => me,
        matchesShared: async () => official, cachedMatches: () => official, cachedMatchesAll: () => [],
      },
    });
    p.id = id;
    await p.load();
    assert.strictEqual(p.data.error, '', p.data.error);
    return p;
  };
  const p = await open('up', 'me');
  assert.strictEqual(p.data.why.reason, '这场输了，但你的得局率高于赛前预期，水平分上升了');
  assert.strictEqual(p.data.why.arrow, '↑');
  assert.strictEqual(p.data.whyOpen, false);
  p.toggleWhy();
  assert.strictEqual(p.data.whyOpen, true);
  assert.strictEqual((await open('up', 'op')).data.why.reason, '这场赢了，但你拿到的局数低于赛前预期，水平分下降了');
  assert.strictEqual((await open('up', 'x')).data.why, null, '没参加的人看不到');
  assert.strictEqual((await open('up', '')).data.why, null);
  const wo = (await open('wo', 'me')).data.why, rt = (await open('rt', 'me')).data.why, em = (await open('empty', 'me')).data.why;
  assert.strictEqual(wo.noneTitle, '本场未计入水平分'); assert.match(wo.none, /^弃权：.*不计入水平分/);
  assert.strictEqual(rt.noneTitle, '本场未计入水平分'); assert.match(rt.none, /^中途退赛：.*不计入水平分/);
  assert.strictEqual(em.noneTitle, '本场未计入水平分'); assert.match(em.none, /没有可用的局分记录/);
  assert.ok(/why\.noneTitle/.test(fs.readFileSync(path.resolve(__dirname, '../pkg-manage/match/match.wxml'), 'utf8')), '页面显示「本场未计入水平分」标题');
  assert.strictEqual((await open('pending', 'me')).data.why, null, '不在正式战绩里不显示');
  assert.strictEqual((await open('legacy', 'op')).data.why.dir !== undefined, true, '对方有账号照常显示');
  // 页面上等级只经 R.fmt，涨跌只有箭头；展开按钮用 .btn-line mini
  const xml = fs.readFileSync(path.resolve(__dirname, '../pkg-manage/match/match.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{why\}\}"[\s\S]*这场的水平分/.test(xml));
  assert.ok(/class="btn-line mini"[^>]*bindtap="toggleWhy"/.test(xml));
  const js = fs.readFileSync(path.resolve(__dirname, '../pkg-manage/match/match.js'), 'utf8') + fs.readFileSync(path.resolve(__dirname, '../utils/rating.js'), 'utf8');
  assert.ok(!/delta\.toFixed|level\.toFixed|after\.toFixed|before\.toFixed/.test(js));
});

test('水平分模拟（simulateMatch）与赛前交手预览（matchupPreview）：与正式计算同公式、等级两位小数、涨跌只给箭头', () => {
  const { pre, start } = settled({ me: 2.5, op: 3.5, hi: 4.0 });
  const players = [
    { name: '我', uid: 'me', self: true, level: 2.5 },
    { name: '强手', uid: 'op', self: true, level: 3.5 },
    { name: '高手', uid: 'hi', self: true, level: 4.0 },
  ];
  const ratings = R.computeRatings(pre, start);
  // 输成 4:6 但高于预期 → 水平分上升
  const simUp = R.simulateMatch(ratings, players, { aKeys: ['me'], bKeys: ['op'], aNames: ['我'], bNames: ['强手'], mySide: 'a', myKey: 'me', gamesA: 4, gamesB: 6 });
  assert.deepStrictEqual([simUp.dir, simUp.arrow, simUp.beforeTier, simUp.tierUp], ['up', '↑', '2.50', true]);
  assert.match(simUp.summary, /虽败犹荣/);
  assert.strictEqual(simUp.tierText, `比赛等级 2.50 → ${simUp.afterTier}`);
  assert.ok(!/[+-]\d/.test(simUp.summary + simUp.tierText), '不写涨跌数字');
  // 分差大赢 6:0：照常小幅上升（2026-12-04 去掉「高出 0.5 不加分」）
  const simBig = R.simulateMatch(ratings, players, { aKeys: ['hi'], bKeys: ['me'], aNames: ['高手'], bNames: ['我'], mySide: 'a', myKey: 'hi', gamesA: 6, gamesB: 0 });
  assert.deepStrictEqual([simBig.dir, simBig.arrow], ['up', '↑']);
  // 对方还没有正式比赛：不变化，说明原因
  const simNew = R.simulateMatch(ratings, players.concat([{ name: '新人', uid: 'nb', self: true, level: 4.0 }]), { aKeys: ['hi'], bKeys: ['nb'], aNames: ['高手'], bNames: ['新人'], mySide: 'a', myKey: 'hi', gamesA: 6, gamesB: 1 });
  assert.deepStrictEqual([simNew.dir, simNew.summary], ['flat', '对方还没有正式比赛记录，这场不改变你的水平分']);
  // 赛前预览：历史交手、近 5 场状态、预期得局之和 100%
  const hist = pre.concat([
    one(['me'], ['op'], 'a', [{ a: 6, b: 4 }]),
    one(['op'], ['me'], 'a', [{ a: 6, b: 2 }]),
  ]);
  const r2 = R.computeRatings(hist, start);
  const pv = R.matchupPreview(r2, players, hist, { aKeys: ['me'], bKeys: ['op'], aNames: ['我'], bNames: ['强手'], setGames: 6 });
  assert.strictEqual(pv.aSharePct + pv.bSharePct, 100);
  assert.deepStrictEqual([pv.h2h.played, pv.h2h.aWin, pv.h2h.bWin], [2, 1, 1]);
  assert.strictEqual(pv.formA.length, 5);
  assert.strictEqual(pv.presets.length, 8);
  assert.strictEqual(pv.presets[0].label, '6:0');
  // 活动录分页未开打时有赛前预览与模拟文案
  const sxml = fs.readFileSync(path.resolve(__dirname, '../pkg-manage/score/score.wxml'), 'utf8');
  assert.ok(/赛前交手预览/.test(sxml) && /bindtap="toggleSim"/.test(sxml));
});

module.exports = T;
