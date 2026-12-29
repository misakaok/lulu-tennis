// 循环＋淘汰：单淘汰空位由最佳第 N 名补上（draws.fillByes，2026-12-06 用户要求）
// 3 组 × 前 2 名 = 6 人打 8 签：两个空位原来给 A1、B1 轮空；开了以后由成绩最好的两个第 3 名补上，分别对阵 A1、B1
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const createEnv = require('./mock-cloud');
const E = require('../utils/event');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const plain = (v) => JSON.parse(JSON.stringify(v));

const ADMIN = 'admin';
const DAY = '2026-12-06';
const NAMES = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4', 'c1', 'c2', 'c3', 'c4'];
const uidOf = (n) => 'u_' + n;
const groups3 = () => [0, 1, 2].map((g) => ({ name: 'ABC'[g] + ' 组', members: NAMES.slice(g * 4, g * 4 + 4).map((name) => ({ name })) }));
const base = (extra) => Object.assign({ _id: 'x', mode: 'groups_ko', groupCount: 3, advance: 2, status: 'drawn', type: 'single', thirdPlace: true, entrants: NAMES, groups: groups3() }, extra);

// 每组按名单顺序排名（排在前面的都赢）；third：各组第 3 名赢第 4 名的比分（用来分出第 3 名之间的高低）
function groupMatches(d, third) {
  const out = [];
  (d.groups || []).forEach((g, gi) => {
    const mem = g.members.map((x) => x.name);
    for (let i = 0; i < mem.length; i++) {
      for (let j = i + 1; j < mem.length; j++) {
        const s = (third && third[mem[i]]) || [6, 3];
        out.push({ _id: `m-${gi}-${i}-${j}`, drawId: d._id, drawKey: `g${gi}-${i}-${j}`, ea: mem[i], eb: mem[j], winner: 'a', sets: [{ a: s[0], b: s[1] }], outcome: 'normal' });
      }
    }
  });
  return out;
}
const firstRound = (v) => v.rounds[0].matches.map((m) => [m.a, m.b].map((x) => x.name || x.label || (x.bye ? '轮空' : '?')).join(' vs '));

test('E.koSpare / canFillByes / koFill：只有空位不超过组数时能补', () => {
  const t = (gc, adv) => ({ mode: 'groups_ko', groupCount: gc, advance: adv });
  assert.deepStrictEqual([[3, 2], [3, 1], [6, 2], [6, 1], [2, 2], [4, 2], [8, 2], [5, 2], [1, 2]].map(([g, a]) => [E.koSpare(t(g, a)), E.canFillByes(t(g, a))]),
    [[2, true], [1, true], [4, true], [2, true], [0, false], [0, false], [0, false], [6, false], [0, false]]);
  assert.strictEqual(E.koSpare({ mode: 'bracket', size: 6 }), 0, '单淘汰活动没有这一项');
  assert.strictEqual(E.koFill(t(3, 2)), 0, '没开就不补');
  assert.strictEqual(E.koFill(Object.assign(t(3, 2), { fillByes: true })), 2);
  assert.strictEqual(E.koFill(Object.assign(t(5, 2), { fillByes: true })), 0, '空位比组数多（第 3 名不够补）不生效');
});

test('各组人数不够补：按实际分组算能补几个，创建页跟着变', () => {
  // 6 人分 3 组（每组 2 人）：没有第 3 名，开了也照样轮空
  const two = [0, 1, 2].map((g) => ({ name: 'ABC'[g] + ' 组', members: NAMES.slice(g * 4, g * 4 + 2).map((name) => ({ name })) }));
  const d6 = base({ fillByes: true, entrants: two.flatMap((g) => g.members.map((m) => m.name)), groups: two });
  assert.strictEqual(E.canFillByes(d6), false);
  assert.strictEqual(E.koFill(d6), 0);
  assert.deepStrictEqual(firstRound(E.knockoutFor(d6, [])).filter((x) => /轮空/.test(x)).length, 2);
  // 3 / 2 / 2：只有 A 组有第 3 名，补 1 个（对 B1），A1 照旧轮空
  const uneven = [{ name: 'A 组', members: ['a1', 'a2', 'a3'].map((name) => ({ name })) }].concat(two.slice(1));
  const d7 = base({ fillByes: true, groups: uneven });
  assert.strictEqual(E.koFill(d7), 1);
  assert.deepStrictEqual(firstRound(E.knockoutFor(d7, [])), ['A 组第 1 vs 轮空', 'B 组第 2 vs C 组第 2', 'C 组第 1 vs A 组第 2', '最佳第 3 名（非 B 组） vs B 组第 1']);
  // 2 / 3 / 2：只有 B 组有第 3 名，不能排 B1 vs B3（或把 C1 拆去打 B1），改由 A1 对 B3、B1 轮空
  const unevenB = [two[0], { name: 'B 组', members: ['b1', 'b2', 'b3'].map((name) => ({ name })) }, two[2]];
  const d7b = base({ fillByes: true, groups: unevenB });
  assert.deepStrictEqual(firstRound(E.knockoutFor(d7b, [])), ['A 组第 1 vs 最佳第 3 名（非 A 组）', 'B 组第 2 vs C 组第 2', 'C 组第 1 vs A 组第 2', '轮空 vs B 组第 1']);
  assert.deepStrictEqual(firstRound(E.knockoutFor(d7b, groupMatches(d7b))), ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', '轮空 vs b1']);
  // 退赛的不算人数
  assert.strictEqual(E.koFill(base({ fillByes: true, withdrawals: [{ entrant: 'a4', policy: 'walkover' }, { entrant: 'b4', policy: 'walkover' }] })), 2);
  assert.strictEqual(E.koFill(base({ fillByes: true, groups: uneven, withdrawals: [{ entrant: 'a3', policy: 'walkover' }] })), 0);
  // 还没分组：按人数平均分组估算（创建页已选好人时）；不知道人数按空位数
  const cfg = { mode: 'groups_ko', groupCount: 3, advance: 2, fillByes: true };
  assert.deepStrictEqual([0, 6, 7, 8, 9, 12].map((n) => E.koFill(cfg, n)), [2, 0, 1, 2, 2, 2]);
});

test('没开补位：对阵和原来完全一样（A1、B1 轮空）；开了、分组循环没打完：对着 A1、B1 写明避开同组', () => {
  const off = E.knockoutFor(base(), []);
  assert.deepStrictEqual(firstRound(off), ['A 组第 1 vs 轮空', 'B 组第 2 vs C 组第 2', 'C 组第 1 vs A 组第 2', '轮空 vs B 组第 1']);
  assert.deepStrictEqual(off.wild, []);
  const on = E.knockoutFor(base({ fillByes: true }), []);
  assert.deepStrictEqual(firstRound(on), ['A 组第 1 vs 最佳第 3 名（非 A 组）', 'B 组第 2 vs C 组第 2', 'C 组第 1 vs A 组第 2', '最佳第 3 名（非 B 组） vs B 组第 1']);
  assert.ok(on.rounds[0].matches.every((m) => !m.hasBye && !m.ready), '8 强四场都要打，等分组循环打完');
  // 场次里也多了这两场（轮空不算场次）
  const ko = E.scheduleOf(base({ fillByes: true }), []).filter((x) => /^k0-/.test(x.key));
  assert.strictEqual(ko.length, 4);
  assert.strictEqual(E.scheduleOf(base(), []).filter((x) => /^k0-/.test(x.key)).length, 2);
});

test('分组循环打完：取成绩最好的两个第 3 名，较差的对 A1，首轮不碰同组', () => {
  // 第 3 名都是 1 胜 2 负、净胜盘 -1，比净胜局：b3 赢 6:1 最好、c3 6:2 其次、a3 6:4 最差
  const d = base({ fillByes: true });
  const ms = groupMatches(d, { a3: [6, 4], b3: [6, 1], c3: [6, 2] });
  const v = E.knockoutFor(d, ms);
  assert.strictEqual(v.complete, true);
  assert.deepStrictEqual(v.wild.slice().sort(), ['b3', 'c3']);
  // 按成绩 c3 该对 A1、b3 对 B1，但 b3 不能首轮碰 B1：换成 A1 对 b3、B1 对 c3
  assert.deepStrictEqual(firstRound(v), ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', 'c3 vs b1']);

  // 全部 6 种第 3 名高低顺序：无论哪两组进、谁成绩更好，A1 首轮绝不碰 A3、B1 首轮绝不碰 B3
  [
    [{ a3: [6, 1], b3: [6, 2], c3: [6, 4] }, ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', 'a3 vs b1']],
    [{ a3: [6, 2], b3: [6, 1], c3: [6, 4] }, ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', 'a3 vs b1']],
    [{ a3: [6, 1], b3: [6, 4], c3: [6, 2] }, ['a1 vs c3', 'b2 vs c2', 'c1 vs a2', 'a3 vs b1']],
    [{ a3: [6, 2], b3: [6, 4], c3: [6, 1] }, ['a1 vs c3', 'b2 vs c2', 'c1 vs a2', 'a3 vs b1']],
    [{ a3: [6, 4], b3: [6, 1], c3: [6, 2] }, ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', 'c3 vs b1']],
    [{ a3: [6, 4], b3: [6, 2], c3: [6, 1] }, ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', 'c3 vs b1']],
  ].forEach(([scores, expect]) => {
    assert.deepStrictEqual(firstRound(E.knockoutFor(d, groupMatches(d, scores))), expect, JSON.stringify(scores));
  });
  // 全部一样：按小组顺序，a3、b3
  const v4 = E.knockoutFor(d, groupMatches(d));
  assert.deepStrictEqual(v4.wild.slice().sort(), ['a3', 'b3']);
  assert.deepStrictEqual(firstRound(v4), ['a1 vs b3', 'b2 vs c2', 'c1 vs a2', 'a3 vs b1']);
});

test('各组人数不一样按场均比；只取第 1 名时补的是最佳第 2 名', () => {
  // A 组 5 人：a3 赢 2 场（共 4 场，胜率 50%）；B、C 组 4 人：第 3 名赢 1 场（共 3 场，33%）→ a3 一定进
  const five = ['a1', 'a2', 'a3', 'a4', 'a5'];
  const d = base({ fillByes: true, entrants: NAMES.concat('a5'), groups: [{ name: 'A 组', members: five.map((name) => ({ name })) }].concat(groups3().slice(1)) });
  const v = E.knockoutFor(d, groupMatches(d, { b3: [6, 0], c3: [6, 0] }));
  assert.ok(v.wild.indexOf('a3') >= 0, JSON.stringify(v.wild));

  // 3 组各取第 1 名（4 签）：1 个空位，由最佳第 2 名补上，对阵 A1
  const d1 = base({ fillByes: true, advance: 1 });
  const v1 = E.knockoutFor(d1, groupMatches(d1, { a2: [6, 4], b2: [6, 0], c2: [6, 4] }));
  assert.deepStrictEqual(firstRound(v1), ['a1 vs b2', 'c1 vs b1']);
  // 最佳第 2 名是 a2：不能首轮再碰 a1，和别的位置对调
  const v1b = E.knockoutFor(d1, groupMatches(d1, { a2: [6, 0], b2: [6, 4], c2: [6, 4] }));
  assert.deepStrictEqual(v1b.wild, ['a2']);
  assert.deepStrictEqual(firstRound(v1b), ['a1 vs c1', 'a2 vs b1'], 'a2 成绩最好照样进，换到对 b1');
  assert.deepStrictEqual(firstRound(E.knockoutFor(base({ advance: 1 }), groupMatches(d1))), ['a1 vs 轮空', 'c1 vs b1']);
});

test('哪组先打完，哪组的名字先出来；两边都定了就能录分；开了补位的只有最佳第 3 名等全部小组打完', () => {
  const only = (d, gs) => groupMatches(d).filter((m) => gs.indexOf(m.drawKey.slice(0, 2)) >= 0);
  // 2 组：A 组打完先出 A 组的人，B 组还是占位，两场都不能录
  const d2 = base({ groupCount: 2, entrants: NAMES.slice(0, 8), groups: groups3().slice(0, 2) });
  const v = E.knockoutFor(d2, only(d2, ['g0']));
  assert.deepStrictEqual(firstRound(v), ['a1 vs B 组第 2', 'a2 vs B 组第 1']);
  assert.ok(!v.complete && v.rounds[0].matches.every((m) => !m.ready));
  // B 组只差一场也不先填
  assert.deepStrictEqual(firstRound(E.knockoutFor(d2, groupMatches(d2).slice(0, -1))), ['a1 vs B 组第 2', 'a2 vs B 组第 1']);
  assert.deepStrictEqual(firstRound(E.knockoutFor(d2, groupMatches(d2))), ['a1 vs b2', 'a2 vs b1']);
  // 4 组：A、B 组打完，这两组之间的场次先能打；C、D 组打完后，前面的对阵和已录的比分不变
  const d4 = base({
    groupCount: 4, entrants: NAMES.concat(['d1', 'd2', 'd3', 'd4']),
    groups: groups3().concat({ name: 'D 组', members: ['d1', 'd2', 'd3', 'd4'].map((name) => ({ name })) }),
  });
  const ab = only(d4, ['g0', 'g1']);
  const ready = (ms) => E.scheduleOf(d4, ms).filter((x) => /^k/.test(x.key) && x.ready);
  const first = ready(ab);
  assert.deepStrictEqual(first.map((x) => [x.a, x.b].sort().join()).sort(), ['a1,b2', 'a2,b1']);
  const f = first[0];
  const rec = { _id: 'k', drawId: 'x', drawKey: f.key, ea: f.a, eb: f.b, winner: 'a', sets: [{ a: 6, b: 2 }], outcome: 'normal' };
  const after = ready(groupMatches(d4).concat(rec));
  assert.strictEqual(after.filter((x) => /^k0-/.test(x.key)).length, 4);
  assert.deepStrictEqual(after.filter((x) => x.recordId === 'k').map((x) => [x.key, x.a, x.b]), [[f.key, f.a, f.b]]);
  // 3 组没开补位：A1 轮空，A 组打完就直接进下一轮；开了补位：小组前 2 名照样先填，只有最佳第 3 名等全部打完
  const three = E.knockoutFor(base(), only(base(), ['g0']));
  assert.deepStrictEqual(firstRound(three), ['a1 vs 轮空', 'B 组第 2 vs C 组第 2', 'C 组第 1 vs a2', '轮空 vs B 组第 1']);
  assert.strictEqual(three.rounds[1].matches[0].a.name, 'a1');
  const fb = base({ fillByes: true });
  const part = (gs) => firstRound(E.knockoutFor(fb, only(fb, gs)));
  assert.deepStrictEqual(part(['g0', 'g1']), ['a1 vs 最佳第 3 名（非 A 组）', 'b2 vs C 组第 2', 'C 组第 1 vs a2', '最佳第 3 名（非 B 组） vs b1']);
  // B、C 组打完：不涉及补位的 b2 vs c2 先能录，A 组打完后位置和比分都不变
  const bc = only(fb, ['g1', 'g2']);
  const open = E.scheduleOf(fb, bc).filter((x) => x.key[0] === 'k' && x.ready);
  assert.deepStrictEqual(open.map((x) => [x.a, x.b]), [['b2', 'c2']]);
  const kr = { _id: 'k2', drawId: 'x', drawKey: open[0].key, ea: 'b2', eb: 'c2', winner: 'a', sets: [{ a: 6, b: 2 }], outcome: 'normal' };
  assert.strictEqual(E.findFixture(fb, groupMatches(fb).concat(kr), open[0].key).recordId, 'k2');
  assert.ok(!E.scheduleOf(fb, groupMatches(fb)).some((x) => x.tbdA && /^k0/.test(x.key)));
  // 只取第 1 名、补 1 个最佳第 2 名：补上的人可能要和别的小组第一对调，仍然等全部打完
  const one = base({ fillByes: true, advance: 1 });
  assert.deepStrictEqual(firstRound(E.knockoutFor(one, only(one, ['g0', 'g1']))), firstRound(E.knockoutFor(one, [])));
  // 退赛：已经填进对阵的算淘汰赛阶段（名次、对阵不动），还在等补位的第 3 名算小组赛
  const items = E.scheduleOf(fb, bc);
  assert.deepStrictEqual(['b1', 'b2', 'b3', 'a1'].map((n) => E.withdrawStage(fb, items, n)), ['ko', 'ko', 'group', 'group']);
});

test('第 3 名退赛了不能补位：由同组下一名递补', () => {
  const d = base({ fillByes: true, withdrawals: [{ entrant: 'b3', stage: 'group', policy: 'walkover' }] });
  const v = E.knockoutFor(d, groupMatches(d, { a3: [6, 4], b3: [6, 0], c3: [6, 2] }));
  assert.ok(v.wild.indexOf('b3') < 0, '退赛的不能进入单淘汰');
});

/* ---------- 云函数 ---------- */
function setup() {
  const env = createEnv();
  env.load();
  env.members([[ADMIN, '管理员'], ['owner2', '发起人']].concat(NAMES.map((n) => [uidOf(n), n])));
  return env;
}
async function asAdmin(env, action, data, uid) {
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = uid || ADMIN;
  try { return await env.call(uid || ADMIN, action, data); }
  finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
}
const drawDoc = (env, id) => Object.assign({ _id: id }, env.coll('draws')[id]);
const drawMatches = (env, id) => Object.values(env.coll('matches')).filter((m) => m.drawId === id);
const schOf = (env, id) => E.scheduleOf(drawDoc(env, id), drawMatches(env, id));

async function makeEvent(env, extra) {
  const id = ok(await asAdmin(env, 'createDraw', { draw: Object.assign({ title: '第1站 周赛', mode: 'groups_ko', groupCount: 3, advance: 2, date: DAY }, extra) })).id;
  for (const n of NAMES) ok(await env.call(uidOf(n), 'signUp', { drawId: id }));
  const d = env.coll('draws')[id];
  const uidMap = {};
  NAMES.forEach((n) => { uidMap[n] = uidOf(n); });
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: NAMES, groups: groups3(), uidOf: uidMap, settingsVersion: d.settingsVersion || 0, rosterVersion: d.rosterVersion || 0 } }));
  return id;
}

test('云端：创建时选了补位才存 fillByes；没有空位的形式不存；报名中改规则可以关掉', async () => {
  const env = setup();
  const on = ok(await asAdmin(env, 'createDraw', { draw: { title: '补位', mode: 'groups_ko', groupCount: 3, advance: 2, fillByes: true, date: DAY } })).id;
  assert.strictEqual(env.coll('draws')[on].fillByes, true);
  const off = ok(await asAdmin(env, 'createDraw', { draw: { title: '不补', mode: 'groups_ko', groupCount: 3, advance: 2, date: DAY } })).id;
  assert.ok(!('fillByes' in env.coll('draws')[off]));
  const none = ok(await asAdmin(env, 'createDraw', { draw: { title: '没空位', mode: 'groups_ko', groupCount: 2, advance: 2, fillByes: true, date: DAY } })).id;
  assert.ok(!('fillByes' in env.coll('draws')[none]), '2 组 × 2 人正好 4 签，没有空位');
  const br = ok(await asAdmin(env, 'createDraw', { draw: { title: '单淘汰', mode: 'bracket', size: 8, fillByes: true, date: DAY } })).id;
  assert.ok(!('fillByes' in env.coll('draws')[br]));

  ok(await asAdmin(env, 'updateDrawSettings', { drawId: on, settingsVersion: 0, settings: { mode: 'groups_ko', groupCount: 3, advance: 2 } }));
  assert.strictEqual(env.coll('draws')[on].fillByes, true, '旧版小程序不带 fillByes：保留原来的选择');
  ok(await asAdmin(env, 'updateDrawSettings', { drawId: on, settingsVersion: 1, settings: { mode: 'groups_ko', groupCount: 3, advance: 2, fillByes: false } }));
  assert.ok(!('fillByes' in env.coll('draws')[on]), '改规则时选了轮空就去掉');
  ok(await asAdmin(env, 'updateDrawSettings', { drawId: on, settingsVersion: 2, settings: { mode: 'groups_ko', groupCount: 3, advance: 2, fillByes: true } }));
  assert.strictEqual(env.coll('draws')[on].fillByes, true);
  ok(await asAdmin(env, 'updateDrawSettings', { drawId: on, settingsVersion: 3, settings: { mode: 'groups_ko', groupCount: 2, advance: 2 } }));
  assert.ok(!('fillByes' in env.coll('draws')[on]), '改成没有空位的形式：不保留');
});

test('云端：已出对阵的活动管理员可以切换补位（留档、对阵版本加一），单淘汰录分后不能再改；补上的场次能正常录分', async () => {
  const env = setup();
  const id = await makeEvent(env);
  const v0 = env.coll('draws')[id].drawVersion || 0;

  // 普通成员不能改
  const denied = await env.call(uidOf('a1'), 'setFillByes', { drawId: id, on: true });
  assert.ok(!denied.ok && /管理员/.test(denied.error));

  ok(await asAdmin(env, 'setFillByes', { drawId: id, on: true }));
  assert.strictEqual(env.coll('draws')[id].fillByes, true);
  assert.strictEqual(env.coll('draws')[id].drawVersion, v0 + 1);
  const logs = Object.values(env.coll('requests')).filter((r) => r.type === 'fillByes' && r.drawId === id);
  assert.deepStrictEqual(logs.map((r) => [r.on, r.by, r.byAdmin]), [[true, ADMIN, true]]);
  ok(await asAdmin(env, 'setFillByes', { drawId: id, on: true })); // 没变化：不再留档、不加版本
  assert.strictEqual(env.coll('draws')[id].drawVersion, v0 + 1);

  // 每组排在前面的赢 4:1；a3 赢 a4 只是 4:2，第 3 名里 a3 最差，b3、c3 一样（按小组顺序 b3 在前）
  const setOf = (x) => (x.a === 'a3' && x.b === 'a4' ? { a: 4, b: 2 } : x.a < x.b ? { a: 4, b: 1 } : { a: 1, b: 4 });
  // 分组循环录分期间照样能改回去、再改回来
  for (const x of schOf(env, id).filter((y) => y.key[0] === 'g').slice(0, 3)) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, date: DAY, sets: [setOf(x)] }));
  }
  ok(await asAdmin(env, 'setFillByes', { drawId: id, on: false }));
  assert.ok(!('fillByes' in env.coll('draws')[id]));
  ok(await asAdmin(env, 'setFillByes', { drawId: id, on: true }));

  for (const x of schOf(env, id).filter((y) => y.key[0] === 'g' && !y.done)) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, date: DAY, sets: [setOf(x)] }));
  }
  // 成绩较差的 c3 本该对 A1、b3 对 B1；b3 不能首轮碰 B1，换过来
  const ko = schOf(env, id).filter((x) => /^k0-/.test(x.key));
  assert.deepStrictEqual(ko.map((x) => [x.key, x.a, x.b, x.ready]),
    [['k0-0', 'a1', 'b3', true], ['k0-1', 'b2', 'c2', true], ['k0-2', 'c1', 'a2', true], ['k0-3', 'c3', 'b1', true]]);

  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'k0-0', date: DAY, sets: [{ a: 2, b: 4 }] }));
  const after = schOf(env, id).find((x) => x.key === 'k0-0');
  assert.strictEqual(after.done, true);
  assert.strictEqual(after.winner, 'b', '第 3 名补位赢了 A1');
  const no = await asAdmin(env, 'setFillByes', { drawId: id, on: false });
  assert.ok(!no.ok && /已经开始录分/.test(no.error), JSON.stringify(no));
});

test('云端：各组人数不够补时不能打开，已经打开的照样能关掉', async () => {
  const env = setup();
  const id = await makeEvent(env);
  ok(await asAdmin(env, 'setFillByes', { drawId: id, on: true }));
  // 假装每组只剩 2 人（第 3、4 名都退赛了）
  env.coll('draws')[id].withdrawals = ['a3', 'a4', 'b3', 'b4', 'c3', 'c4'].map((entrant) => ({ entrant, stage: 'group', policy: 'walkover' }));
  ok(await asAdmin(env, 'setFillByes', { drawId: id, on: false }));
  const r = await asAdmin(env, 'setFillByes', { drawId: id, on: true });
  assert.ok(!r.ok && /人数不够/.test(r.error), JSON.stringify(r));
});

test('云端：报名中、单淘汰活动、没有空位的不能切换', async () => {
  const env = setup();
  const signing = ok(await asAdmin(env, 'createDraw', { draw: { title: '报名中', mode: 'groups_ko', groupCount: 3, advance: 2, date: DAY } })).id;
  const r1 = await asAdmin(env, 'setFillByes', { drawId: signing, on: true });
  assert.ok(!r1.ok && /报名中/.test(r1.error));
  const env2 = setup();
  const id = await makeEvent(env2, { groupCount: 3 });
  env2.coll('draws')[id].groupCount = 2; // 假装成没有空位的形式
  const r2 = await asAdmin(env2, 'setFillByes', { drawId: id, on: true });
  assert.ok(!r2.ok && /没有空位/.test(r2.error));
});

/* ---------- 界面 ---------- */
function loadScript(relPath, mocks, wxMock, hook) {
  const file = path.join(root, relPath);
  const req = createRequire(file);
  const ctx = {
    require: (id) => (mocks && Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : req(id)),
    wx: wxMock || { hideShareMenu() {}, showToast() {}, setNavigationBarTitle() {}, showModal() {} },
    console, Date, setTimeout, clearTimeout,
  };
  Object.assign(ctx, hook);
  vm.runInNewContext(read(relPath), ctx);
}

test('对阵表组件：分组循环与单淘汰标题都不加副标题提示，补上的第 3 名在积分榜上标进入下一轮', () => {
  let def;
  loadScript('pkg-manage/components/draw-board/draw-board.js', {}, null, { Component: (x) => { def = x; } });
  const comp = Object.assign({ data: plain(def.data), setData(o) { Object.assign(this.data, o); } }, def.methods);
  const obs = def.observers['draw, matches, me, genders, picks'];
  const d = base({ fillByes: true });
  obs.call(comp, d, groupMatches(d, { a3: [6, 4], b3: [6, 1], c3: [6, 2] }), '');
  const q = {};
  comp.data.groups.forEach((g) => g.table.forEach((r) => { if (r.q) q[r.name] = 1; }));
  assert.deepStrictEqual(Object.keys(q).sort(), ['a1', 'a2', 'b1', 'b2', 'b3', 'c1', 'c2', 'c3']);
  obs.call(comp, base(), groupMatches(d), '');
  const wxml = read('pkg-manage/components/draw-board/draw-board.wxml');
  assert.ok(wxml.indexOf('entryText') < 0 && wxml.indexOf('koSub') < 0 && wxml.indexOf('stage-sub') < 0);
});

test('管理员入口：活动详情有切换按钮、创建页有「单淘汰空位」选项，都在共享函数上判断', () => {
  const view = read('pages/draw-view/draw-view.js');
  assert.ok(/canFill = isAdmin && !signing && !ended && d\.mode === 'groups_ko' && \(E\.canFillByes\(d\) \|\| d\.fillByes === true\) && !koStarted/.test(view));
  assert.ok(/db\.setFillByes\(this\.id, on\)/.test(view));
  // 改好之后刷新失败不能说成「修改失败」：两步分开处理
  const tf = view.slice(view.indexOf('async toggleFill()'), view.indexOf('editDrawMatchups()'));
  assert.ok(tf.indexOf("try {\n      await db.setFillByes(this.id, on);\n    } catch") >= 0, '设置失败单独处理');
  assert.ok(/try \{ await this\.load\(\); \} catch \(e\) \{ wx\.showToast/.test(tf), '刷新失败只轻提示');
  // 创建页：总是带上 true / false（旧版不带时云端保留原值）
  assert.ok(/extra\.fillByes = E\.koFill\(d, this\.knownCount\(\)\) > 0/.test(read('pkg-manage/draw-new/draw-new.js')));
  assert.ok(/bindtap="toggleFill"/.test(read('pages/draw-view/draw-view.wxml')));
  const nw = read('pkg-manage/draw-new/draw-new.wxml');
  assert.ok(/淘汰赛空位/.test(nw) && /bindtap="setFill"/.test(nw));
  assert.ok(/setFillByes: 1/.test(read('cloudfunctions/tennis/index.js').match(/const ADMIN_ONLY = \{[^}]*\}/)[0]), '只给管理员');
});

module.exports = T;
