// 比赛详情「双方数据」（utils/match-compare.js 的 compareOf，2026-12-02）：比赛等级、胜率、场数、近 5 场胜场的对比条 + 单打交手记录
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MC = require('../utils/match-compare');
const S = require('../utils/stats');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const read = (f) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
const m = (id, date, a, b, w, sets, extra) => Object.assign({ _id: id, date, type: a.length > 1 ? 'double' : 'single', a, b, aKeys: a, bKeys: b, winner: w, sets, outcome: 'normal', createdAt: 1 }, extra);
const players = ['u1', 'u2', 'u3', 'u4'].map((u) => ({ uid: u, name: u, shown: true }));

test('双方数据：等级、胜率、场数和排行榜同一套统计（S.playerStats）；近 5 场胜场只看最近 5 场正常完赛；占优的一方亮、一样不分；共享数据不改', () => {
  const ms = [];
  for (let i = 1; i <= 7; i++) ms.push(m('s' + i, '2026-10-' + String(10 + i), ['u1'], ['u2'], i <= 2 ? 'b' : 'a', [{ a: i <= 2 ? 1 : 4, b: i <= 2 ? 4 : 1 }]));
  ms.push(m('w', '2026-10-30', ['u1'], ['u2'], 'b', [], { outcome: 'walkover' }));
  const snap = JSON.stringify(ms);
  const r = MC.compareOf(ms, players, null, ms[0]);
  assert.strictEqual(JSON.stringify(ms), snap, '共享数据不改');
  const st = S.playerStats(ms, players, null).map;
  const row = (k) => r.rows.find((x) => x.k === k);
  assert.deepStrictEqual(r.rows.map((x) => x.l), ['比赛等级', '胜率', '场数', '近 5 场胜场']);
  assert.deepStrictEqual([row('rate').a, row('rate').b, row('rate').better], [st.u1.rate + '%', st.u2.rate + '%', 'a']);
  assert.deepStrictEqual([row('played').a, row('played').b, row('played').better, row('played').wa, row('played').wb], ['7', '7', '', 100, 100]);
  assert.deepStrictEqual([row('form').a, row('form').b, row('form').better, row('form').wb], ['5', '0', 'a', 0], '最近 5 场 u1 全胜（弃权不算）');
  assert.strictEqual(r.h2h.text, '两人交手 7 次 · u1 5 胜 2 负');
});

test('双方数据：显示一样（2.53 和 2.47 都是 2.5）两根条一样长；双打按两人平均、不写交手；单打只交手一次写「第一次交手」', () => {
  const d = [m('d1', '2026-11-20', ['u1', 'u2'], ['u3', 'u4'], 'a', [{ a: 6, b: 3 }]), m('d2', '2026-11-21', ['u1', 'u3'], ['u2', 'u4'], 'a', [{ a: 6, b: 4 }])];
  const rd = MC.compareOf(d, players, null, d[1]);
  const p = rd.rows.find((x) => x.k === 'played'), f = rd.rows.find((x) => x.k === 'form');
  assert.deepStrictEqual([p.a, p.b], ['2', '2']);
  assert.deepStrictEqual([f.a, f.b], ['1.5', '0.5'], 'u1 两胜、u3 一胜 → 1.5；u2 一胜、u4 零胜 → 0.5');
  assert.strictEqual(rd.h2h, null);
  const one = [m('1', '2026-11-01', ['u1'], ['u2'], 'a', [{ a: 4, b: 3 }])];
  const r1 = MC.compareOf(one, players, null, one[0]);
  assert.deepStrictEqual([r1.h2h.text, r1.h2h.first], ['两人第一次交手', true]);
  const lv = r1.rows.find((x) => x.k === 'lv');
  if (lv.a === lv.b) assert.deepStrictEqual([lv.wa, lv.wb, lv.better], [100, 100, '']);
});

test('双方数据：这一场是弃权 / 中途退赛时不算交手，以前正常打过 1 次写「交手 1 次」、不写「第一次交手」；从没正常打过不写交手', () => {
  const ms = [
    m('old', '2026-10-01', ['u1'], ['u2'], 'a', [{ a: 6, b: 3 }]),
    m('wo', '2026-11-01', ['u1'], ['u2'], 'b', [], { outcome: 'walkover' }),
    m('rt', '2026-11-02', ['u1'], ['u2'], 'a', [{ a: 3, b: 1 }], { outcome: 'retired' }),
  ];
  [1, 2].forEach((i) => {
    const h = MC.compareOf(ms, players, null, ms[i]).h2h;
    assert.deepStrictEqual([h.text, h.first], ['两人交手 1 次 · u1 1 胜 0 负', false], ms[i].outcome);
  });
  // 只有一场弃权：两人没真正打过，不写交手
  const only = [m('wo2', '2026-11-03', ['u3'], ['u4'], 'a', [], { outcome: 'walkover' })];
  assert.strictEqual(MC.compareOf(only, players, null, only[0]).h2h, null);
});

test('比赛详情用 compareOf；排行页没有「比分」分段（和战绩页重复，2026-12-02 用户同意去掉）；实时比分整个去掉了', () => {
  assert.ok(/MC\.compareOf\(/.test(read('pkg-manage/match/match.js')));
  assert.ok(/<view wx:if="\{\{cmp\}\}" class="card cd">/.test(read('pkg-manage/match/match.wxml')));
  const rank = read('pages/rank/rank.wxml') + read('pages/rank/rank.js');
  assert.ok(!/match-compare|match-center|Live\.|class="mf"|class="lc"/.test(rank), '排行页只有水平排行和 LULU 积分');
  assert.ok(!fs.existsSync(path.resolve(__dirname, '../utils/match-center.js')));
  // 实时比分 2026-12-02 做了又整个去掉（用户不要了）：页面、云函数、集合 live_scores 都不再有
  const all = ['pages/index/index.wxml', 'pages/index/index.js', 'pages/draw-view/draw-view.js', 'pages/draw-view/draw-view.wxml', 'pkg-manage/scorer/scorer.js', 'utils/cloud.js', 'cloudfunctions/tennis/index.js'].map(read).join('\n');
  assert.ok(!/live_scores|liveSync|liveList|liveStop|utils\/live|openLive|实时比分/.test(all), '实时比分已去掉');
  ['utils/live.js', 'utils/tally.js', 'pkg-manage/live', 'styles/live.wxss'].forEach((f) => assert.ok(!fs.existsSync(path.resolve(__dirname, '..', f)), f));
  assert.ok(!JSON.parse(read('app.json')).subpackages.some((p) => p.pages.includes('live/live')));
});

module.exports = T;
