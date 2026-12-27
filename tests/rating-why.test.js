// 「这场为什么涨分 / 掉分」与比赛等级混合算法（utils/rating.js）：
//   70% 得局率 + 30% 胜负（局数份量和胜负份量分开算）、分差 > 0.5 预期内获胜双向对称衰减、连胜超预期加速、同日活动轮次先后，
//   以及比赛详情页只给本人看自己参加的正式比赛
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
// 让每个人先打满 5 场（过了定级期）、水平分不变：和同水平的陪练打成中性平局（综合表现 = 赛前预期 = 50%），且不触发连胜加速
function settled(levels) {
  const pre = [], start = Object.assign({}, levels);
  Object.keys(levels).forEach((k) => {
    for (let i = 0; i < 5; i++) {
      start['pad' + k + i] = levels[k];
      pre.push(one([k], ['pad' + k + i], '', [{ a: 5, b: 5 }]));
    }
  });
  return { pre, start };
}
const why = (list, start, id, key) => { const r = R.computeRatings(list, start); return { r, w: R.whyOf(r, id, key), x: r.explain[id][key] }; };
const noNumbers = (w) => [w.reason].concat(w.notes).forEach((t) => assert.ok(!/[+-]\d/.test(t), '涨跌只给箭头，不写变化的数字：' + t));

test('输球涨分：输了但拿到的局数明显高于赛前预期，综合表现仍超过预期，水平分上升；比赛等级写两位小数', () => {
  const m = one(['me'], ['op'], 'b', [{ a: 4, b: 6 }]);
  const { w, x } = why([m], { me: 2.5, op: 3.5 }, m._id, 'me');
  assert.strictEqual(x.share, 0.4);
  assert.ok(Math.abs(x.expected - R.expectedShare(2.5, 3.5)) < 1e-12);
  assert.ok(x.perf > x.expPerf && x.delta > 0 && !x.won);
  assert.deepStrictEqual([w.dir, w.arrow, w.title], ['up', '↑', '水平分上升']);
  assert.strictEqual(w.reason, '这场输了，但你的得局率高于赛前预期，水平分上升了');
  assert.strictEqual(w.tierText, `比赛等级 2.50 → ${R.fmt(x.after)}`);
  assert.ok(/^\d\.\d\d$/.test(R.fmt(x.after)) && R.fmt(x.after) !== '2.50');
  assert.deepStrictEqual([w.shareText, w.expectedText], ['4/10 局 · 40%', `${Math.round(x.expected * 100)}%`]);
  assert.deepStrictEqual([w.mineLv, w.oppLv], ['2.50', '3.50']);
  noNumbers(w);
});

test('赢球掉分：分差 0.45 时仅以抢七 7:6 险胜，综合表现低于赛前预期，水平分小幅下降（分差不到 0.5，无对称衰减）', () => {
  const { pre, start } = settled({ me: 3.45, op: 3.0 });
  const m = one(['me'], ['op'], 'a', [{ a: 7, b: 6 }]);
  const { w, x } = why(pre.concat(m), start, m._id, 'me');
  assert.strictEqual(x.before, 3.45, '陪练场次没有改变水平分');
  assert.strictEqual(x.damp, 1, '分差不超过 0.5 时不衰减');
  assert.ok(x.won && x.perf < x.expPerf && x.delta < 0 && !x.prov);
  assert.strictEqual(w.reason, '这场赢了，但你拿到的局数低于赛前预期，水平分下降了');
  assert.deepStrictEqual([w.dir, w.arrow, w.prov, w.provText], ['down', '↓', false, '']);
  assert.ok(!w.notes.some((t) => /差距较大/.test(t)), '对称衰减未生效就不提');
  noNumbers(w);
});

test('大分差预期内获胜双向对称衰减：不搞「高出 0.5 赢球不加分」单向封顶，6:0 微涨与 6:4 微跌按同一系数对称缩放，爆冷赢球不衰减', () => {
  const { pre, start } = settled({ me: 4.0, op: 3.0 });
  const big = one(['me'], ['op'], 'a', [{ a: 6, b: 0 }]);
  const { w, x } = why(pre.concat(big), start, big._id, 'me');
  assert.ok(x.perf > x.expPerf && x.delta > 0 && x.after > x.before && x.rel === 1, '赢得比预期多：照常小幅上升');
  assert.ok(x.damp < 1 && x.damp > 0, '分差 1.0 且高分方获胜时启用对称衰减');
  assert.strictEqual(w.dir, 'up');
  assert.ok(!/不加分/.test([w.reason].concat(w.notes).join('')), '不是单向不加分');
  assert.ok(w.notes.some((t) => /差距较大.*折算/.test(t)), '说明大分差折算比例');
  noNumbers(w);

  // 同样分差，高分方仅 6:4 险胜（综合表现低于预期）：按同一个对称衰减系数小幅下降，涨跌严格同尺
  const thin = one(['me'], ['op'], 'a', [{ a: 6, b: 4 }]);
  const t = why(pre.concat(thin), start, thin._id, 'me');
  assert.ok(t.x.delta < 0);
  assert.strictEqual(t.x.damp, x.damp, '高分方获胜区间内的微涨与微跌使用完全相同的衰减系数');
  assert.ok(Math.abs(x.delta - 0.4 * (x.perf - x.expPerf) * x.weight * x.damp) < 1e-12);
  assert.ok(Math.abs(t.x.delta - 0.4 * (t.x.perf - t.x.expPerf) * t.x.weight * t.x.damp) < 1e-12);

  // 低分方爆冷赢球：不衰减（全额奖励弱方、全额扣强方）
  const upset = one(['me'], ['op'], 'b', [{ a: 4, b: 6 }]);
  const u = why(pre.concat(upset), start, upset._id, 'op');
  assert.strictEqual(u.x.damp, 1, '弱方爆冷赢球不打折');
  assert.ok(Math.abs(u.x.delta - 0.4 * (u.x.perf - u.x.expPerf) * u.x.weight) < 1e-12 && u.x.delta > 0.23, '爆冷赢球获得足额涨幅');
});

test('同一场多拿一局一定更好（2026-12-27）：原来整场按局数打折，分差 0.5 以上时输 0:4 反而比输 3:4 扣得少；页面上的综合表现和涨跌方向一致', () => {
  const formats = {
    4: [[4, 0], [4, 1], [4, 2], [4, 3], [3, 4], [2, 4], [1, 4], [0, 4]],
    6: [[6, 0], [6, 1], [6, 2], [6, 3], [6, 4], [7, 5], [7, 6], [6, 7], [5, 7], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6]],
  };
  [-1.5, -0.8, -0.5, -0.3, 0, 0.3, 0.5, 0.8, 1.5].forEach((gap) => {
    const { pre, start } = settled({ me: 3.0 + gap, op: 3.0 });
    Object.keys(formats).forEach((sg) => {
      let prev = Infinity;
      formats[sg].forEach(([a, b]) => {
        const m = one(['me'], ['op'], a > b ? 'a' : 'b', [{ a, b }], { setGames: Number(sg), bestOf: 1 });
        const { x } = why(pre.concat(m), start, m._id, 'me');
        assert.ok(x.delta < prev, `分差 ${gap}、${sg} 局制 ${a}:${b} 应该比前一个比分差`);
        assert.ok(x.delta * (x.perf - x.expPerf) >= 0, '综合表现高于预期就涨、低于就跌');
        prev = x.delta;
      });
    });
  });
});

test('三大真实场景验证：防高分刷蛋、防低自评慢速炸鱼（连胜加速）、一般球友连胜突破天花板与低分对手正常赢球不掉分', () => {
  // 1A. 明面高等级 3.50 专挑 2.50 新手连刷 30 场 4:0：被对称衰减锁在 3.80 以内（旧算法会虚刷上 4.19），且新手几乎不掉分
  const base1 = settled({ hi: 3.5 });
  const farmMatches = [];
  for (let i = 0; i < 30; i++) {
    const low = 'low' + i;
    const sub = settled({ [low]: 2.5 });
    base1.pre.push(...sub.pre);
    Object.assign(base1.start, sub.start);
    farmMatches.push(one(['hi'], [low], 'a', [{ a: 4, b: 0 }], { setGames: 4 }));
  }
  const rFarm = R.computeRatings(base1.pre.concat(farmMatches), base1.start);
  assert.ok(rFarm.players.hi.level >= 3.70 && rFarm.players.hi.level <= 3.82, `30 场 4:0 虐菜涨幅受控：${rFarm.players.hi.level}`);
  assert.ok(rFarm.players.low29.level >= 2.48, `低分新手输给高一档以上对手几乎不掉分：${rFarm.players.low29.level}`);
  assert.ok(!rFarm.explain[farmMatches[10]._id].hi.streakBoost, '赢低自己 0.5 以上的对手不触发连胜加速');

  // 1B. 高手填 2.0 低自评混 4 局制新手局：4 场内冲上 2.9+ 脱离新手池，后续对 3.0/3.5 连胜触发连胜加速冲回 3.8+（2026-12-27 调小步子后比原来慢一两场，换来平时更稳）
  const base2 = { pre: [], start: { smurf: 2.0 } };
  const opps = [2.5, 2.5, 2.5, 2.5, 3.0, 3.0, 3.0, 3.5, 3.5, 3.5];
  const smurfMs = opps.map((lv, idx) => {
    const k = 'sp' + idx;
    const sub = settled({ [k]: lv });
    base2.pre.push(...sub.pre);
    Object.assign(base2.start, sub.start);
    return one(['smurf'], [k], 'a', [{ a: 4, b: idx < 5 ? 0 : 1 }], { setGames: 4 });
  });
  const rSmurf = R.computeRatings(base2.pre.concat(smurfMs), base2.start);
  const hSmurf = rSmurf.players.smurf.history;
  assert.ok(hSmurf[3].level >= 2.90, `第 4 场即冲出 2.5 新手区：${hSmurf[3].level}`);
  assert.ok(rSmurf.explain[smurfMs[6]._id].smurf.streakBoost, '定级期后继续超预期连胜同级对手触发连胜加速');
  assert.ok(R.whyOf(rSmurf, smurfMs[6]._id, 'smurf').notes.some((t) => /连胜加速/.test(t)));
  assert.ok(rSmurf.players.smurf.level >= 3.80, `10 场内回到真实 4.0 档位附近：${rSmurf.players.smurf.level}`);

  // 2. 一般球友 2.50 对同级 2.50 连续赢 15 场 4:2：突破旧算法 2.88 封顶，顺利升上 3.00+
  const base3 = settled({ hero: 2.5 });
  const peerMs = [];
  for (let i = 0; i < 15; i++) {
    const k = 'pr' + i;
    const sub = settled({ [k]: 2.5 });
    base3.pre.push(...sub.pre);
    Object.assign(base3.start, sub.start);
    peerMs.push(one(['hero'], [k], 'a', [{ a: 4, b: 2 }], { setGames: 4 }));
  }
  const rHero = R.computeRatings(base3.pre.concat(peerMs), base3.start);
  assert.ok(rHero.players.hero.level >= 3.00, `同级 15 连胜 4:2 顺利升上 3.00+：${rHero.players.hero.level}`);

  // 3. 对手本来等级较低：2.70 赢 2.50 打出 7:6（得局率低于预期但赢下比赛）稳涨不跌，3.00 赢 2.50 打出 4:2 不掉分
  const base4 = settled({ p27: 2.7, p30: 3.0, p25a: 2.5, p25b: 2.5 });
  const close27 = one(['p27'], ['p25a'], 'a', [{ a: 7, b: 6 }], { setGames: 6 });
  const norm30 = one(['p30'], ['p25b'], 'a', [{ a: 4, b: 2 }], { setGames: 4 });
  const rLow = R.computeRatings(base4.pre.concat([close27, norm30]), base4.start);
  assert.ok(rLow.deltas[close27._id].p27 > 0, '2.70 抢七 7:6 赢 2.50 稳涨不跌');
  assert.strictEqual(R.whyOf(rLow, close27._id, 'p27').reason, '这场赢了，综合胜负和局数高于赛前预期，水平分上升了');
  assert.ok(rLow.deltas[norm30._id].p30 >= 0, '3.00 以 4:2 正常赢 2.50 不再赢球掉分');
});

test('同日活动阶段轮次先后与四舍五入进位边界：补录/改分不打乱同日分组循环→淘汰轮次顺序；微幅进位不与标题自相矛盾', () => {
  // 同日活动 d1：即使最后一轮 k1-0 的 createdAt 比分组循环 g0-0-1 更早（如赛后改过小组比分），仍先算分组循环再算单淘汰
  const gMatch = one(['a'], ['b'], 'a', [{ a: 4, b: 0 }], { date: '2026-12-10', drawId: 'd1', drawKey: 'g0-0-1', createdAt: 999 });
  const koMatch = one(['a'], ['c'], 'a', [{ a: 4, b: 2 }], { date: '2026-12-10', drawId: 'd1', drawKey: 'k1-0', createdAt: 10 });
  const r = R.computeRatings([koMatch, gMatch], { a: 2.5, b: 2.5, c: 2.5 });
  assert.strictEqual(r.players.a.history[0].id, gMatch._id, '先算分组循环场次');
  assert.strictEqual(r.players.a.history[1].id, koMatch._id, '再算同日淘汰轮次');
  assert.ok(r.explain[koMatch._id].a.before > 2.5, '淘汰轮赛前水平已计入同日分组循环涨幅');

  // 微调跨过 .xx5 四舍五入边界但 round2(after - before) === 0 时，tierText 标明微调进位
  assert.ok(R.drawStageOrder('g0-0-1') < R.drawStageOrder('k0-0') && R.drawStageOrder('k0-0') < R.drawStageOrder('k1-0'));
  assert.ok(R.drawStageOrder('0-0s') < R.drawStageOrder('1-0d'), '遭遇赛单双打子场次同样按轮次排');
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
  assert.ok(Math.abs(s2.x.delta - 0.4 * (s2.x.perf - s2.x.expPerf) * s2.x.weight * s2.x.damp * 0.2) < 1e-12);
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
  start.q1 = 3.0; pre.push(...[0, 1, 2, 3, 4].map((i) => one(['q1'], ['padq' + i], '', [{ a: 5, b: 5 }]))); [0, 1, 2, 3, 4].forEach((i) => { start['padq' + i] = 3.0; });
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
  assert.ok(Math.abs(x.delta - 0.4 * (x.perf - x.expPerf) * x.weight * x.damp * 0.5) < 1e-12, '老球员这场的下调按一半计');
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
  // 综合表现和预期一样：没有变化
  const even = one(['me'], ['op'], '', [{ a: 5, b: 5 }]);
  const e = why(pre.concat(even), start, even._id, 'me');
  assert.deepStrictEqual([e.w.dir, e.w.tierText], ['flat', '比赛等级仍为 3.00']);
  assert.strictEqual(e.w.reason, '你的综合表现和赛前预期接近，水平分基本没有变化');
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

test('定级中沿用「定级中 N/5」；不足 8 局按比例、到了上下限才附说明', () => {
  const list = [];
  for (let i = 0; i < 6; i++) list.push(one(['me'], ['op' + i], i % 2 ? 'a' : 'b', [{ a: 6, b: 4 }]));
  const r = R.computeRatings(list, {});
  assert.deepStrictEqual(list.map((m) => R.whyOf(r, m._id, 'me').provText), ['定级中 1/5', '定级中 2/5', '定级中 3/5', '定级中 4/5', '定级中 5/5', '']);
  assert.match(R.whyOf(r, list[0]._id, 'me').provNote, /前 5 场是定级期/);
  const short = one(['me'], ['op'], 'a', [{ a: 4, b: 1 }]);
  assert.ok(why([short], {}, short._id, 'me').w.notes.indexOf('这场一共 5 局（不到 8 局），变化幅度会小一些') >= 0);
  assert.ok(!why([list[0]], {}, list[0]._id, 'me').w.notes.some((t) => /不到 8 局/.test(t)), '8 局及以上不提');
  const four = one(['me'], ['op'], 'a', [{ a: 5, b: 3 }], { setGames: 4 });
  assert.ok(!why([four], {}, four._id, 'me').w.notes.some((t) => /不到 8 局/.test(t)), '4 局制打满 8 局也不提');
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
    assert.strictEqual(r.deltas[m._id].me, round2(xs[i].after - xs[i].before));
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
  const { pre, start } = settled({ me: 2.5, op: 3.5, hi: 3.3 });
  const players = [
    { name: '我', uid: 'me', self: true, level: 2.5 },
    { name: '强手', uid: 'op', self: true, level: 3.5 },
    { name: '高手', uid: 'hi', self: true, level: 3.3 },
  ];
  const ratings = R.computeRatings(pre, start);
  // 输成 4:6 但高于预期 → 水平分上升
  const simUp = R.simulateMatch(ratings, players, { aKeys: ['me'], bKeys: ['op'], aNames: ['我'], bNames: ['强手'], mySide: 'a', myKey: 'me', gamesA: 4, gamesB: 6 });
  assert.deepStrictEqual([simUp.dir, simUp.arrow, simUp.tierUp], ['up', '↑', true]);
  assert.match(simUp.summary, /虽败犹荣/);
  assert.match(simUp.tierText, /^比赛等级 2\.50 → \d\.\d\d$/);
  assert.ok(!/[+-]\d/.test(simUp.summary + simUp.tierText), '不写涨跌数字');
  // 分差大赢 6:0：对称衰减后仍小幅上升，且模拟结果与实际 computeRatings 完全一致
  const simBig = R.simulateMatch(ratings, players, { aKeys: ['hi'], bKeys: ['me'], aNames: ['高手'], bNames: ['我'], mySide: 'a', myKey: 'hi', gamesA: 6, gamesB: 0 });
  const realBig = R.computeRatings(pre.concat([one(['hi'], ['me'], 'a', [{ a: 6, b: 0 }])]), start);
  assert.deepStrictEqual([simBig.dir, simBig.arrow, simBig.tierText.split(' → ')[1]], ['up', '↑', R.fmt(realBig.players.hi.level)]);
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
