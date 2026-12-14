// 随机搭档和遭遇赛（2026-12-13 用户要求）：
//   随机搭档：双打每人单独报名，生成对阵时按水平分档（2.5～4.0），高低档互补随机配对（E.tierTeams）。
//   遭遇赛：三人一队（按档每档出 1 人），两队相遇打 1 场单打 + 1 场双打；各队私下交「谁打单打」，发起人或管理员统一公布后才能录分；
//     对抗先比赢几场，1:1 比总局数，局数一样看双打。在内存数据库里跑真实云函数代码
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const createEnv = require('./mock-cloud');
const E = require('../utils/event');
const C = require('../utils/cup');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const no = (r, re) => { assert.strictEqual(r && r.ok, false, '应该被拒绝：' + JSON.stringify(r)); if (re) assert.match(r.error, re); return r; };
const read = (f) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
const ADMIN = 'admin';
const NAMES = ['Alice', 'Bob', 'Carl', 'Dora', 'Eve', 'Finn', 'Gus', 'Hana', 'Ivy'];
const T1 = 'Alice / Bob / Carl', T2 = 'Dora / Eve / Finn', T3 = 'Gus / Hana / Ivy';
const TEAMS = { [T1]: ['Alice', 'Bob', 'Carl'], [T2]: ['Dora', 'Eve', 'Finn'], [T3]: ['Gus', 'Hana', 'Ivy'] };
const same = (x) => x; // 测试里不打乱，结果可预期

function setup() {
  const env = createEnv();
  env.load();
  env.members([[ADMIN, '管理员']].concat(NAMES.map((n) => [n.toLowerCase(), n])));
  return env;
}
async function asAdmin(env, action, data) {
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = ADMIN;
  try { return await env.call(ADMIN, action, data); }
  finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
}
const uidMap = (names) => { const m = {}; names.forEach((n) => { m[n] = n.toLowerCase(); }); return m; };
const drawOf = (env, id) => Object.assign({ _id: id }, env.coll('draws')[id]);
const recsOf = (env, id) => Object.values(env.coll('matches')).filter((m) => m.drawId === id);
const schOf = (env, id) => E.scheduleOf(drawOf(env, id), recsOf(env, id));
const tieOfTeams = (env, id, a, b) => E.tiesOf(drawOf(env, id), recsOf(env, id)).find((t) => [t.a, t.b].sort().join() === [a, b].sort().join());
// 3 队一组的遭遇赛：报名 9 人、按 T1～T3 分队生成对阵
async function teamDraw(env, extra) {
  const id = ok(await asAdmin(env, 'createDraw', { draw: Object.assign({ title: '周末遭遇赛', mode: 'groups', groupCount: 1, type: 'team', date: '2026-12-20', rules: { group: { setGames: 4, noAd: true, bestOf: 1 } } }, extra || {}) })).id;
  for (const n of NAMES) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: [T1, T2, T3], teams: TEAMS, uidOf: uidMap(NAMES), groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }] }] } }));
  return id;
}

test('按档配对：随机搭档第 i 个配倒数第 i 个（4 档 4.0＋2.5、3.5＋3.0；3 档时中间那档里两两配）；遭遇赛每档各出 1 人；混双强的男球员配弱的女球员', () => {
  const p = (name, tier) => ({ name, tier });
  const four = [p('a', 4), p('b', 4), p('c', 3.5), p('d', 3.5), p('e', 3), p('f', 3), p('g', 2.5), p('h', 2.5)];
  assert.deepStrictEqual(E.tierTeams(four, 2, same), [['a', 'h'], ['b', 'g'], ['c', 'f'], ['d', 'e']]);
  const three = [p('a', 4), p('b', 4), p('c', 3), p('d', 3), p('e', 2.5), p('f', 2.5)];
  assert.deepStrictEqual(E.tierTeams(three, 2, same), [['a', 'f'], ['b', 'e'], ['c', 'd']]);
  assert.deepStrictEqual(E.tierTeams([p('a', 2.5), p('b', 4), p('c', 2.5), p('d', 4)], 2, same), [['b', 'c'], ['d', 'a']], '按档排，不看报名顺序');
  const team = E.tierTeams([p('a', 4), p('b', 4), p('c', 3.5), p('d', 3.5), p('e', 3), p('f', 3)], 3, same);
  assert.deepStrictEqual(team, [['a', 'd', 'e'], ['b', 'c', 'f']]);
  team.forEach((t) => assert.deepStrictEqual(t.map((n) => ({ a: 4, b: 4, c: 3.5, d: 3.5, e: 3, f: 3 })[n]).sort(), [3, 3.5, 4], '每档各 1 人'));
  assert.throws(() => E.tierTeams([p('a', 4), p('b', 3)], 3, same), /3 的倍数/);
  // 真随机：档内打乱，但档的搭配不变
  for (let i = 0; i < 20; i++) {
    const r = E.tierTeams(four, 2, require('../utils/draw').shuffle);
    r.forEach(([x, y]) => assert.ok(['ah', 'bh', 'ag', 'bg', 'cf', 'df', 'ce', 'de'].indexOf(x + y) >= 0, '4.0 配 2.5、3.5 配 3.0'));
  }
  assert.deepStrictEqual(E.mixedPairs([p('m1', 4), p('m2', 3)], [p('w1', 3.5), p('w2', 2.5)], same), [['m1', 'w2'], ['m2', 'w1']]);
  assert.throws(() => E.mixedPairs([p('m1', 4)], [], same), /男女人数一样/);
  assert.deepStrictEqual([E.tierOf(2.1), E.tierOf(2.8), E.tierOf(3.2), E.tierOf(3.8), E.tierOf(5), E.tierOf(undefined)], [2.5, 3, 3, 4, 4, 3]);
});

test('对抗胜负：先比赢几场，1:1 比两场总局数，局数一样看双打；弃权的一场按打满算局数', () => {
  const d = { _id: 'x', type: 'team', mode: 'groups', status: 'drawn', entrants: [T1, T2], teams: TEAMS, groups: [{ name: 'A 组', members: [{ name: T1 }, { name: T2 }] }], lineups: { 'g0-0-1': { teams: [T2, T1], singles: ['Dora', 'Alice'] } } };
  const rec = (k, ea, eb, a, b, extra) => Object.assign({ _id: k, drawId: 'x', drawKey: k, ea, eb, winner: a > b ? 'a' : 'b', sets: [{ a, b }], createdAt: 1 }, extra || {});
  const S = (a, b, x) => rec('g0-0-1s', 'Alice', 'Dora', a, b, x), Dbl = (a, b, x) => rec('g0-0-1d', 'Bob / Carl', 'Eve / Finn', a, b, x);
  const idx = (...ms) => E.indexFor(ms, 'x');
  assert.strictEqual(E.tieOf(d, idx(S(4, 2)), 'g0-0-1', T1, T2), null, '还差一场不算');
  const two = E.tieOf(d, idx(S(4, 2), Dbl(4, 1)), 'g0-0-1', T1, T2);
  assert.deepStrictEqual([two.winner, two.tie.wins, two.tie.games, E.tieText(two.tie)], ['a', [2, 0], [8, 3], '2:0']);
  const byGames = E.tieOf(d, idx(S(4, 0), Dbl(3, 4)), 'g0-0-1', T1, T2);
  assert.deepStrictEqual([byGames.winner, E.tieText(byGames.tie)], ['a', '1:1 · 局数 7:4']);
  const byDouble = E.tieOf(d, idx(S(4, 2), Dbl(2, 4)), 'g0-0-1', T1, T2);
  assert.deepStrictEqual([byDouble.winner, E.tieText(byDouble.tie)], ['b', '1:1 · 局数 6:6 · 看双打']);
  assert.strictEqual(E.tieOf(d, idx(S(4, 2), Dbl(2, 4)), 'g0-0-1', T2, T1).winner, 'a', '换个方向看也是 T2 赢');
  const wo = E.tieOf(d, idx(S(0, 0, { sets: [], winner: 'b', outcome: 'walkover' }), Dbl(4, 3)), 'g0-0-1', T1, T2);
  assert.deepStrictEqual([wo.tie.games, wo.winner], [[4, 7], 'b'], '弃权的一场按 4:0 算');
  // 阵容不对（单打不是本队的、对抗双方变了）当没公布
  assert.strictEqual(E.lineupOf(Object.assign({}, d, { lineups: { 'g0-0-1': { teams: [T1, T2], singles: ['Dora', 'Alice'] } } }), 'g0-0-1', T1, T2), null);
  assert.strictEqual(E.lineupOf(d, 'g0-0-1', T1, T3), null);
  // 规则：单打、双打按场次 key 认
  assert.deepStrictEqual([E.ruleFor(d, 'g0-0-1s').type, E.ruleFor(d, 'g0-0-1d').type, E.ruleFor(d, 'k1-0d').type, E.cfgOf(d).type], ['single', 'double', 'double', 'team']);
  assert.deepStrictEqual([E.capacityOf({ type: 'team', mode: 'groups', limit: 12 }), E.categoryOf({ type: 'team', mode: 'groups', category: 'mixed' }), E.typeText(d)], [36, '', '遭遇赛']);
  assert.ok(C.drawCupError({ type: 'team', mode: 'groups_ko' }, 'encounter'), '三人一队暂不在活动里结算积分');
});

test('随机搭档：只在双打存；每人单独报名（不能带搭档）；改规则保留搭档方式', async () => {
  const env = setup();
  const id = ok(await asAdmin(env, 'createDraw', { draw: { title: '随机搭档', mode: 'groups', groupCount: 1, type: 'double', pairing: 'random', limit: 8 } })).id;
  const single = ok(await asAdmin(env, 'createDraw', { draw: { title: '单打', mode: 'groups', groupCount: 1, type: 'single', pairing: 'random' } })).id;
  assert.deepStrictEqual([env.coll('draws')[id].pairing, 'pairing' in env.coll('draws')[single]], ['random', false]);
  assert.ok(E.soloSignup(drawOf(env, id)) && E.typeText(drawOf(env, id)) === '双打 · 随机搭档');
  no(await env.call('alice', 'signUp', { drawId: id, partnerId: 'bob' }), /单独报名/);
  ok(await env.call('alice', 'signUp', { drawId: id }));
  assert.strictEqual(E.signupStatus(drawOf(env, id), Object.values(env.coll('signups'))).text, '已报名 1/16 人 · 还差 15 人');
  ok(await asAdmin(env, 'updateDrawSettings', { drawId: id, settingsVersion: 0, settings: { mode: 'groups', groupCount: 1, type: 'single', limit: 6 } }));
  assert.deepStrictEqual([env.coll('draws')[id].pairing, env.coll('draws')[id].type, env.coll('draws')[id].limit], ['random', 'double', 6], '单双打和搭档方式建好就固定');
  // 生成：前端按档配好两人一队，云端和固定搭档一样校验
  for (const n of ['bob', 'carl', 'dora']) ok(await env.call(n, 'signUp', { drawId: id }));
  const g = { 'Alice / Dora': ['Alice', 'Dora'], 'Bob / Carl': ['Bob', 'Carl'] };
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: { settingsVersion: 1, entrants: Object.keys(g), teams: g, uidOf: uidMap(['Alice', 'Bob', 'Carl', 'Dora']), groups: [{ members: Object.keys(g).map((name) => ({ name })) }] } }));
  assert.deepStrictEqual(E.scheduleOf(drawOf(env, id), []).map((x) => [x.a, x.b, x.rule.type]), [['Alice / Dora', 'Bob / Carl', 'double']]);
});

test('遭遇赛 · 创建和生成：每人单独报名；每队正好 3 人；不能在活动里计积分；不登记整队退赛', async () => {
  const env = setup();
  no(await asAdmin(env, 'createDraw', { draw: { title: '遭遇赛', mode: 'groups_ko', groupCount: 4, type: 'team', cup: { kind: 'encounter' } } }), /补录/);
  const id = ok(await asAdmin(env, 'createDraw', { draw: { title: '周末遭遇赛', mode: 'groups', groupCount: 1, type: 'team', category: 'mixed' } })).id;
  assert.deepStrictEqual([env.coll('draws')[id].type, 'category' in env.coll('draws')[id]], ['team', false], '遭遇赛没有混双');
  no(await env.call('alice', 'signUp', { drawId: id, partnerId: 'bob' }), /单独报名/);
  for (const n of NAMES) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  const two = { 'Alice / Bob': ['Alice', 'Bob'], [T2]: TEAMS[T2], [T3]: TEAMS[T3] };
  no(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: ['Alice / Bob', T2, T3], teams: two, uidOf: uidMap(NAMES), groups: [{ members: [{ name: 'Alice / Bob' }, { name: T2 }, { name: T3 }] }] } }), /三人一队/);
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: [T1, T2, T3], teams: TEAMS, uidOf: uidMap(NAMES), groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }] }] } }));
  const sch = schOf(env, id);
  assert.strictEqual(sch.length, 6, '3 次对抗，每次单打、双打两场');
  assert.ok(sch.every((x) => !x.ready && x.labelA === '待公布' && !x.aMembers.length), '没公布阵容前谁都不能录分、看不到谁上');
  assert.deepStrictEqual(sch.slice(0, 2).map((x) => [x.stage.replace(/^A 组 · 第 1 轮 · /, ''), x.rule.type]), [['单打', 'single'], ['双打', 'double']]);
  no(await env.call('alice', 'requestWithdraw', { drawId: id, reason: '受伤' }), /整队退赛/);
  no(await asAdmin(env, 'handleWithdraw', { drawId: id, entrant: T1, approve: true, policy: 'walkover', reason: '受伤' }), /整队退赛/);
});

test('遭遇赛 · 阵容：只有这次对抗两队的人能交、单打要是本队的；公布前只有本队看得到，别人只知道交没交；网关读不到', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  no(await env.call('gus', 'submitLineup', { drawId: id, key: t.key, single: 'Gus' }), /两队的球员/);
  no(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Dora' }), /本队/);
  no(await env.call('alice', 'submitLineup', { drawId: id, key: 'g0-9-9', single: 'Alice' }), /找不到/);
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Bob' }));
  ok(await env.call('carl', 'submitLineup', { drawId: id, key: t.key, single: 'Alice' })); // 队友改了：以最后交的为准
  const mine = ok(await env.call('bob', 'drawDetail', { drawId: id })).lineup;
  assert.deepStrictEqual([mine.mine, mine.sent], [{ [t.key]: 'Alice' }, { [t.key]: [T1] }], '本队看得到自己交的');
  const opp = ok(await env.call('dora', 'drawDetail', { drawId: id })).lineup;
  assert.deepStrictEqual([opp.mine, opp.sent], [{}, { [t.key]: [T1] }], '对手只知道交了，不知道是谁');
  assert.ok(!/singles/.test(JSON.stringify(ok(await env.call('dora', 'drawDetail', { drawId: id })).draw)) && !('lineups' in env.coll('draws')[id]), '活动里没有没公布的阵容');
  no(await env.call('alice', 'data', { op: 'get', coll: 'lineups' }));
  no(await env.call('alice', 'data', { op: 'get', coll: 'lineups', where: { drawId: id } }));
});

test('遭遇赛 · 统一公布：只有发起人或管理员；两队都交了的才公布；公布后能录分、不能再改阵容，单打双打各记各的正式战绩；积分榜按对抗算', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Alice' }));
  no(await env.call('bob', 'revealLineups', { drawId: id }), /发起人或管理员/);
  no(await asAdmin(env, 'revealLineups', { drawId: id }), /两队都交了/);
  ok(await env.call('eve', 'submitLineup', { drawId: id, key: t.key, single: 'Eve' }));
  const r = ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.deepStrictEqual([r.revealed, r.waiting], [1, 2]);
  const d = env.coll('draws')[id];
  assert.deepStrictEqual(Object.keys(d.lineups), [t.key]);
  assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'revealLineups' && x.by === ADMIN), '公布留档');
  no(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Bob' }), /已经公布/);
  const subs = schOf(env, id).filter((x) => x.tie.key === t.key);
  const s = subs.find((x) => x.tie.sub === 's'), dbl = subs.find((x) => x.tie.sub === 'd');
  const flip = s.a !== 'Alice';
  assert.deepStrictEqual([s.ready, [s.a, s.b].sort(), [dbl.a, dbl.b].sort()], [true, ['Alice', 'Eve'], ['Bob / Carl', 'Dora / Finn']]);
  no(await env.call('alice', 'recordEventMatch', { drawId: id, key: dbl.key, sets: [{ a: 4, b: 1 }] }), /只有这场的球员/, '打单打的人不能录双打');
  ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: s.key, sets: [flip ? { a: 0, b: 4 } : { a: 4, b: 0 }] })); // Alice 4:0 Eve
  ok(await env.call('bob', 'recordEventMatch', { drawId: id, key: dbl.key, sets: [flip ? { a: 4, b: 2 } : { a: 2, b: 4 }] })); // Bob/Carl 2:4 Dora/Finn
  const recs = recsOf(env, id);
  assert.deepStrictEqual(recs.map((m) => [m.drawKey.slice(-1), m.type, m.a.length]).sort(), [['d', 'double', 2], ['s', 'single', 1]]);
  const tie = tieOfTeams(env, id, T1, T2);
  assert.deepStrictEqual([tie.done, tie.a === T1 ? tie.winner : tie.winner === 'a' ? 'b' : 'a', E.tieText(tie.tie).replace(/局数 (\d+):(\d+)/, (m, x, y) => (tie.a === T1 ? m : `局数 ${y}:${x}`))], [true, 'a', '1:1 · 局数 6:4'], 'T1 1:1 靠局数 6:4 赢');
  const table = E.groupsFor(drawOf(env, id), recsOf(env, id))[0].table;
  assert.deepStrictEqual(table.map((x) => [x.name, x.win, x.lose, x.setDiff, x.gameDiff]), [[T1, 1, 0, 0, 2], [T3, 0, 0, 0, 0], [T2, 0, 1, 0, -2]]);
  // 页面：对抗头、选单打、统一公布；对阵表里点对抗跳到场次
  const w = read('pages/draw-view/draw-view.wxml');
  assert.ok(/bindtap="pickLineup"/.test(w) && /bindtap="revealLineups"/.test(w) && /item\.tieHead/.test(w));
  assert.ok(/isTeam \? '净胜场' : '净胜盘'/.test(read('components/draw-board/draw-board.wxml')));
});

// 对阵表组件（积分榜、单淘汰对阵卡）
function boardOf() {
  const file = path.join(__dirname, '../components/draw-board/draw-board.js');
  let def;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: Module.createRequire(file), Component: (x) => { def = x; }, console });
  const inst = Object.assign({ data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } }, def.methods);
  return (draw, matches, picks) => { def.observers['draw, matches, me, genders, picks'].call(inst, draw, matches, '', {}, picks || null); return inst.data; };
}
const memText = (mems) => mems.map((m) => m.name + (m.role ? ':' + m.role + ':' + m.chip : ''));

test('积分榜 · 遭遇赛：三人各占一行；正在打的这次对抗公布后打单打的排第一行标「单打」、另外两人「双打」，大家都看得到；没公布时只有本队看得到自己交的（虚线）；打完收起', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  const run = boardOf();
  const rows = (picks) => {
    const out = {};
    run(drawOf(env, id), recsOf(env, id), picks).groups[0].table.forEach((r) => { out[r.name] = memText(r.mems); });
    return out;
  };
  assert.deepStrictEqual(rows(null)[T1], ['Alice', 'Bob', 'Carl'], '没交阵容：三人照名单各一行');
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Bob' }));
  assert.deepStrictEqual(rows({ [t.key]: 'Bob' })[T1], ['Bob:单打:s own', 'Alice:双打:d own', 'Carl:双打:d own'], '本队看到自己交的（虚线）');
  assert.deepStrictEqual(rows(null)[T1], ['Alice', 'Bob', 'Carl'], '别人看不到');
  ok(await env.call('eve', 'submitLineup', { drawId: id, key: t.key, single: 'Finn' }));
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  const shown = rows(null);
  assert.deepStrictEqual([shown[T1], shown[T2], shown[T3]], [['Bob:单打:s on', 'Alice:双打:d on', 'Carl:双打:d on'], ['Finn:单打:s on', 'Dora:双打:d on', 'Eve:双打:d on'], ['Gus', 'Hana', 'Ivy']], '公布后大家都看得到');
  for (const x of schOf(env, id).filter((y) => y.tie.key === t.key)) ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, sets: [{ a: 4, b: 1 }] }));
  assert.deepStrictEqual(rows(null)[T1], ['Alice', 'Bob', 'Carl'], '打完收起');
  const xml = read('components/draw-board/draw-board.wxml'), css = read('components/draw-board/draw-board.wxss');
  assert.ok(/wx:if="\{\{isTeam\}\}" class="t-name t-mems"/.test(xml) && /\.t-row\.team \{ height: auto/.test(css) && /\.lu-chip\.own \{[^}]*dashed/.test(css));
  assert.ok(/picks="\{\{lineupPicks\}\}"/.test(read('pages/draw-view/draw-view.wxml')));
  // 三行的「单打 / 双打」上下对齐（12-13 用户要求）：名字占满剩下的宽度，种子号在标签前面
  // 三行的「单打 / 双打」上下对齐、离名字不远（12-13 用户要求）：三栏网格，名字栏取这一队最长的名字，种子号在名字栏里
  assert.ok(/\.t-mems \{ display: grid; justify-content: start;/.test(css) && /\.pl-mems \{[^}]*display: grid; justify-content: start;/.test(css));
  // 所有队对齐：名字栏宽度整张积分榜统一，按最长的名字（「Alice」第一行带种子号时加上种子号），最多 180rpx
  assert.ok(/class="t-name t-mems" style="grid-template-columns: auto \{\{memW\}\}rpx auto"/.test(xml) && (xml.match(/style="grid-template-columns: auto \{\{pmemW\}\}rpx auto"/g) || []).length === 2);
  const data = run(drawOf(env, id), recsOf(env, id));
  assert.strictEqual(data.memW, Math.ceil(5 * 0.6 * 26) + 4, '最长的是 5 个英文字母');
  const long = JSON.parse(JSON.stringify(drawOf(env, id)));
  long.teams[T1] = ['这个名字特别特别长的球友', 'Bob', 'Carl'];
  long.groups[0].members[0].name = T1;
  assert.strictEqual(run(long, []).memW, 180, '再长也不超过格子能放下的宽度');
  assert.ok((xml.match(/<view class="mem-n">[^\n]*seed[^\n]*<\/view>\n\s*<view class="mem-c">/g) || []).length === 3, '种子号在名字栏里，标签单独一栏');
});

test('遭遇赛 · 循环＋淘汰：3 队一组 4 组、每组前 2 名进入 8 队单淘汰；淘汰阶段的对抗同样要交阵容、公布后再打', () => {
  const people = [];
  for (let i = 0; i < 36; i++) people.push({ name: 'p' + i, tier: E.TIERS[(i % 3) + 1] });
  const teams = E.tierTeams(people, 3, same), tm = {};
  teams.forEach((x) => { tm[E.teamLabel(x)] = x; });
  const ents = Object.keys(tm);
  const groups = [0, 1, 2, 3].map((g) => ({ name: String.fromCharCode(65 + g) + ' 组', members: ents.slice(g * 3, g * 3 + 3).map((name) => ({ name })) }));
  const d = { _id: 'k', type: 'team', mode: 'groups_ko', groupCount: 4, advance: 2, status: 'drawn', entrants: ents, teams: tm, groups, lineups: {} };
  assert.strictEqual(E.koSize(d), 8);
  E.tiesOf(d, []).filter((x) => x.ready).forEach((x) => { d.lineups[x.key] = { teams: [x.a, x.b], singles: [tm[x.a][0], tm[x.b][0]] }; });
  const ms = [];
  E.scheduleOf(d, []).filter((x) => x.ready).forEach((x, i) => ms.push({ _id: 'm' + i, drawId: 'k', drawKey: x.key, ea: x.a, eb: x.b, winner: 'a', sets: [{ a: 4, b: i % 4 }], createdAt: i }));
  const ko = E.knockoutFor(d, ms);
  assert.ok(ko.complete && ko.rounds[0].matches.every((m) => m.a.name && m.b.name), '分组循环打完，8 队都进了单淘汰');
  const kSubs = E.scheduleOf(d, ms).filter((x) => /^k0-/.test(x.key));
  assert.ok(kSubs.length === 8 && kSubs.every((x) => !x.ready && x.tie.ready), '单淘汰的对抗双方定了，但没公布阵容还不能打');
  assert.deepStrictEqual(E.progressOf(d, ms).total, 38, '12 次分组对抗 + 7 次单淘汰对抗，每次 2 场');
});

function loadDef(file, deps, wx) {
  const vm = require('vm');
  const { createRequire } = require('module');
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => deps[id] || createRequire(filename)(id), wx, console, setTimeout: () => {}, getApp: () => ({ globalData: {} }),
    Page: (x) => { def = x; }, Component: (x) => { def = x; },
  });
  return def;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
function newPage() {
  const toasts = [];
  const def = loadDef('pkg-manage/draw-new/draw-new.js', { '../../utils/db': {}, '../utils/places': {} }, { setStorageSync() {}, showToast: (o) => toasts.push(o.title), pageScrollTo() {} });
  const p = Object.assign({}, def, { data: plain(def.data), setData(o) { Object.assign(this.data, plain(o)); } });
  Object.assign(p, { players: NAMES.slice(), selected: [], seeds: [], tiers: {}, info: {}, date: '2026-12-13', toasts });
  p.setData({ entry: 'pick', type: 'single', mode: 'groups', groupCount: 1 });
  return p;
}

test('创建页 · 随机搭档：选双打后可选「随机搭档」；分档后按档配对，改了分档或名单要重新配才能排对阵；先加入的球友每人单独加', () => {
  const p = newPage();
  p.setType({ currentTarget: { dataset: { v: 'double' } } });
  p.setPairing({ currentTarget: { dataset: { v: 'random' } } });
  assert.deepStrictEqual([p.data.pairing, p.settings().pairing, p.prePair(), p.unitN()], ['random', 'random', false, 2]);
  assert.match(p.data.heroSub, /双打 · 随机搭档/);
  ['Alice', 'Bob', 'Carl', 'Dora'].forEach((name) => p.togglePlayer({ currentTarget: { dataset: { name } } }));
  assert.ok(p.data.tierOn && !p.data.canDraw && /按档随机配对/.test(p.data.info), '选了人先要按档配对');
  const tier = { Alice: 4, Bob: 3.5, Carl: 3, Dora: 2.5 };
  Object.keys(tier).forEach((name) => p.setTier({ currentTarget: { dataset: { name, t: tier[name] } } }));
  assert.strictEqual(p.data.tierSum, '4.0 档 1 人 · 3.5 档 1 人 · 3.0 档 1 人 · 2.5 档 1 人');
  p.tierPairTap();
  assert.deepStrictEqual([p.data.canDraw, p.data.teamList.map((x) => x.name)], [true, ['Alice / Dora', 'Bob / Carl']], '4.0＋2.5、3.5＋3.0');
  p.setTier({ currentTarget: { dataset: { name: 'Dora', t: 3 } } });
  assert.ok(!p.data.canDraw && !p.data.teamList.length, '改了分档要重新配');
  p.tierPairTap();
  assert.ok(p.data.canDraw);
  p.togglePlayer({ currentTarget: { dataset: { name: 'Eve' } } });
  assert.ok(!p.data.canDraw && /还差 1 人/.test(p.data.info));
  p.setPairing({ currentTarget: { dataset: { v: 'fixed' } } });
  assert.deepStrictEqual([p.settings().pairing, p.prePair(), p.data.tierOn], [undefined, true, false], '固定搭档照旧按点选顺序两两一队');
});

test('创建页 · 遭遇赛：一队 3 人、按档每档出 1 人组队；报名上限按队；没有混双；积分不能在活动里结算', () => {
  const p = newPage();
  p.setData({ category: 'mixed' });
  p.setType({ currentTarget: { dataset: { v: 'team' } } });
  assert.deepStrictEqual([p.data.type, p.data.category, p.unitN(), p.settings().type, p.data.limits.indexOf(12) >= 0], ['team', '', 3, 'team', true]);
  assert.match(p.data.heroSub, /遭遇赛/);
  p.selectAll();
  const tier = { Alice: 4, Bob: 4, Carl: 4, Dora: 3.5, Eve: 3.5, Finn: 3.5, Gus: 3, Hana: 3, Ivy: 3 };
  Object.keys(tier).forEach((name) => p.setTier({ currentTarget: { dataset: { name, t: tier[name] } } }));
  p.tierPairTap();
  assert.strictEqual(p.data.teamList.length, 3);
  p.data.teamList.forEach((t) => assert.deepStrictEqual(t.name.split(' / ').map((n) => tier[n]).sort(), [3, 3.5, 4], '每档各出 1 人'));
  assert.ok(p.data.canDraw);
  p.doDraw();
  assert.deepStrictEqual([p.data.preview.type, p.data.preview.entrants.length, Object.values(p.data.preview.teams).every((t) => t.length === 3)], ['team', 3, true]);
  p.setData({ cupOn: true, cupKind: 'encounter' });
  p.refresh();
  assert.match(p.data.cupErr, /补录/);
  const w = read('pkg-manage/draw-new/draw-new.wxml');
  assert.ok(/data-v="team" bindtap="setType">遭遇赛/.test(w) && /bindtap="setPairing">随机搭档/.test(w) && /bindtap="setTier"/.test(w));
});

test('活动详情 · 遭遇赛：每次对抗前一行对抗头（阵容几队交了、对抗比分）；本队能选谁打单打，别的队看不到；发起人看到「统一公布」', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Carl' }));
  const def = loadDef('pages/draw-view/draw-view.js', { '../../utils/db': { cachedPlayersFull: () => [] }, '../../utils/cloud': {}, '../../utils/pick': {}, '../../utils/share-card': {} }, {});
  const d = E.publicDraw(drawOf(env, id));
  const view = async (who, manage) => {
    const lineup = ok(await env.call(who, 'drawDetail', { drawId: id })).lineup;
    const p = { id, d, lineup, uidOf: Object.assign({}, d.uidOf), data: { myId: who, isOwner: manage, canManage: manage, onlyMine: false, myName: '', matches: recsOf(env, id) }, setData(o) { Object.assign(this.data, plain(o)); }, focusFixture() {}, revealView: def.revealView, myLineupsOf: def.myLineupsOf };
    def.renderSchedule.call(p);
    return p.data;
  };
  const bob = await view('bob', false);
  const head = bob.schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead;
  assert.deepStrictEqual([head.lineup, head.pick, head.team], ['阵容 1/2 队已交', '本队已交：Carl 打单打 · 改', T1]);
  const dora = (await view('dora', false)).schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead;
  assert.deepStrictEqual([dora.lineup, dora.pick], ['阵容 1/2 队已交', '选谁打单打 ›'], '对手看不到 T1 选了谁');
  // 本队阵容卡（12-13 用户要求，对阵一出来就能选）：本队每次还没公布的对抗一行
  assert.deepStrictEqual(bob.myLineups.map((x) => [x.opp, x.picked]).sort(), [[T2, 'Carl'], [T3, '']]);
  assert.ok(bob.myLineups.every((x) => /^A 组 · 第 \d 轮$/.test(x.stage)));
  assert.ok(/class="card my-lu"/.test(read('pages/draw-view/draw-view.wxml')) && !/tab === 'board' && myLineups/.test(read('pages/draw-view/draw-view.wxml')), '积分榜和场次都看得到');
  const gus = await view('gus', false);
  assert.strictEqual(gus.schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead.pick, '', '不在这次对抗的人没有按钮');
  assert.strictEqual(gus.reveal, null);
  assert.deepStrictEqual(gus.myLineups.map((x) => x.opp).sort(), [T1, T2], '每队只看到自己的对抗');
  ok(await env.call('dora', 'submitLineup', { drawId: id, key: t.key, single: 'Dora' }));
  assert.deepStrictEqual((await view(ADMIN, true)).reveal, { go: 1, wait: 2 });
});

test('遭遇赛 · 换了对手要重新交：单淘汰前面改了比分、这次对抗换了对手，之前交的不算「已交」、不会被公布；没公布时录分提示阵容还没公布', async () => {
  const env = createEnv();
  env.load();
  const more = NAMES.concat(['Jack', 'Kate', 'Leo']), T4 = 'Jack / Kate / Leo';
  env.members([[ADMIN, '管理员']].concat(more.map((n) => [n.toLowerCase(), n])));
  const teams = Object.assign({ [T4]: ['Jack', 'Kate', 'Leo'] }, TEAMS);
  const id = ok(await asAdmin(env, 'createDraw', { draw: { title: '遭遇赛', mode: 'groups_ko', groupCount: 2, advance: 1, type: 'team', date: '2026-12-20' } })).id;
  for (const n of more) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: [T1, T2, T3, T4], teams, uidOf: uidMap(more), groups: [{ members: [{ name: T1 }, { name: T2 }] }, { members: [{ name: T3 }, { name: T4 }] }] } }));
  const lead = { [T1]: 'alice', [T2]: 'dora', [T3]: 'gus', [T4]: 'jack' };
  const submit = (team, key) => env.call(lead[team], 'submitLineup', { drawId: id, key, single: teams[team][0] });
  // 让 winner 这队赢下这次对抗的单打、双打（发起人录分）
  const win = async (key, winner) => {
    for (const x of schOf(env, id).filter((y) => y.tie.key === key)) {
      ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, sets: [x.tie.a === winner ? { a: 4, b: 1 } : { a: 1, b: 4 }] }));
    }
  };
  for (const [key, a, b] of [['g0-0-1', T1, T2], ['g1-0-1', T3, T4]]) { ok(await submit(a, key)); ok(await submit(b, key)); }
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  await win('g0-0-1', T1);
  await win('g1-0-1', T3);
  assert.deepStrictEqual([tieOfTeams(env, id, T1, T3).key, tieOfTeams(env, id, T1, T3).ready], ['k0-0', true]);
  ok(await submit(T3, 'k0-0'));
  no(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'k0-0s', sets: [{ a: 4, b: 1 }] }), /阵容还没公布/);
  no(await asAdmin(env, 'resolveFixture', { drawId: id, key: 'k0-0s', kind: 'walkover', loser: 'a', reason: '受伤' }), /阵容还没公布/);
  assert.deepStrictEqual(ok(await env.call('kate', 'drawDetail', { drawId: id })).lineup.sent, { 'k0-0': [T3] });
  await win('g0-0-1', T2); // A 组改了比分：单淘汰对手从 T1 换成 T2
  assert.ok(tieOfTeams(env, id, T2, T3) && tieOfTeams(env, id, T2, T3).key === 'k0-0');
  const st = ok(await env.call('gus', 'drawDetail', { drawId: id })).lineup;
  assert.deepStrictEqual([st.sent, st.mine], [{}, {}], 'T3 对 T1 交的不算，要重新交');
  ok(await submit(T2, 'k0-0'));
  no(await asAdmin(env, 'revealLineups', { drawId: id }), /两队都交了/, '不会把 T3 原来的安排公布出去');
  // 单淘汰对阵卡：一队三人各占一行；本队交了、没公布的只有本队看得到（虚线）
  const card = (picks) => { const m = boardOf()(drawOf(env, id), recsOf(env, id), picks).rounds[0].matches.find((x) => x.key === 'k0-0'); return { [m.a.name]: memText(m.a.mems), [m.b.name]: memText(m.b.mems) }; };
  assert.deepStrictEqual(card({ 'k0-0': 'Dora' })[T2], ['Dora:单打:s own', 'Eve:双打:d own', 'Finn:双打:d own']);
  assert.deepStrictEqual(card(null)[T3], ['Gus', 'Hana', 'Ivy']);
  ok(await env.call('hana', 'submitLineup', { drawId: id, key: 'k0-0', single: 'Hana' }));
  assert.deepStrictEqual(ok(await asAdmin(env, 'revealLineups', { drawId: id })).revealed, 1);
  const l = env.coll('draws')[id].lineups['k0-0'];
  assert.deepStrictEqual(l.teams.map((t, i) => [t, l.singles[i]]).sort(), [[T2, 'Dora'], [T3, 'Hana']]);
  assert.deepStrictEqual(card(null)[T3], ['Hana:单打:s on', 'Gus:双打:d on', 'Ivy:双打:d on'], '公布后大家都看得到');
  assert.ok(boardOf()(drawOf(env, id), recsOf(env, id)).colH === 300 && /class="pl-mems"/.test(read('components/draw-board/draw-board.wxml')), '格子变高、不叠头像');
  assert.ok(/fixtureVersion/.test(read('cloudfunctions/tennis/index.js').split('async function revealLineups')[1].split('async function drawDetail')[0]), '公布时核对期间没人改过比分');
});

test('生成对阵页 · 遭遇赛：第一次打开按档配好；名单再读到一次（内容一样）不重新随机；有新报名只把新来的排到后面、标成要重新配', () => {
  const p = newPage();
  const full = NAMES.concat(['Jack']).map((name) => ({ name, uid: name.toLowerCase(), self: true }));
  const su = (names) => names.map((name, i) => ({ _id: 's' + i, drawId: 'x', name, _openid: name.toLowerCase(), createdAt: i + 1 }));
  const draw = { _id: 'x', status: 'signup', type: 'team', mode: 'groups', groupCount: 1, title: '遭遇赛' };
  p.drawId = 'x';
  p.setData({ fromSignup: true });
  p.applySignups(draw, su(NAMES), full, []);
  const first = p.selected.slice();
  assert.ok(p.data.canDraw && p.data.teamList.length === 3, '第一次打开先配好');
  for (let i = 0; i < 5; i++) {
    p.applySignups(draw, su(NAMES), full, []);
    assert.deepStrictEqual(p.selected, first, '配好的不再悄悄变');
  }
  p.applySignups(draw, su(NAMES.concat(['Jack'])), full, []);
  assert.deepStrictEqual(p.selected, first.concat(['Jack']));
  assert.ok(!p.data.canDraw && !p.data.teamList.length, '名单变了要重新配');
  assert.ok(!/每档各出|高档配低档/.test(read('pkg-manage/draw-new/draw-new.wxml')), '分队卡不放说明小字');
});

test('P0-3 · 遭遇赛决出冠军后，生涯成就与排行榜冠军榜按整场对抗胜负给夺冠全队 3 人计冠军与最后一轮', () => {
  const CR = require('../utils/career');
  const S = require('../utils/stats');
  // 最后一轮 1:1，T1 单打 Alice 2:4 输给 Dora，但双打 Bob/Carl 4:0 赢 Eve/Finn → T1 总局数 6:4 夺冠
  const ms = [
    { _id: 'm1', drawId: 'd1', drawKey: '1-0s', drawTitle: '周末遭遇赛', stage: '最后一轮 · 单打', type: 'single', date: '2026-12-20', setGames: 4, bestOf: 1, a: ['Alice'], b: ['Dora'], aKeys: ['alice'], bKeys: ['dora'], sets: [{ a: 2, b: 4 }], winner: 'b', outcome: 'normal', createdAt: 1 },
    { _id: 'm2', drawId: 'd1', drawKey: '1-0d', drawTitle: '周末遭遇赛', stage: '最后一轮 · 双打', type: 'double', date: '2026-12-20', setGames: 4, bestOf: 1, a: ['Bob', 'Carl'], b: ['Eve', 'Finn'], aKeys: ['bob', 'carl'], bKeys: ['eve', 'finn'], sets: [{ a: 4, b: 0 }], winner: 'a', outcome: 'normal', createdAt: 2 },
  ];
  // 只有单打打完时不算夺冠
  assert.strictEqual(CR.career([ms[0]], 'dora', 'Dora').titles.length, 0);
  // 两场都打完：T1 全员（含单打输球的 Alice）拿 1 冠 1 最后一轮；T2 全员 0 冠 1 最后一轮
  for (const [k, n] of [['alice', 'Alice'], ['bob', 'Bob'], ['carl', 'Carl']]) {
    const c = CR.career(ms, k, n);
    assert.deepStrictEqual([c.finals, c.titles.length, c.badges.find((b) => b.id === 'champ').got], [1, 1, true], n + ' 应计 1 冠');
  }
  for (const [k, n] of [['dora', 'Dora'], ['eve', 'Eve'], ['finn', 'Finn']]) {
    const c = CR.career(ms, k, n);
    assert.deepStrictEqual([c.finals, c.titles.length], [1, 0], n + ' 应为亚军');
  }
  const t = S.tally(ms, 'all');
  assert.deepStrictEqual(t.champ, { alice: 1, bob: 1, carl: 1 });
  // 1:1 局数相同看双打赢的那队（T2 双打 4:2 赢，单打 2:4 输 → 局数 6:6 看双打，T2 夺冠）
  const ms2 = [
    { _id: 'm3', drawId: 'd2', drawKey: 'k1-0s', drawTitle: '第二站', stage: '单淘汰 · 最后一轮 · 单打', type: 'single', date: '2026-12-21', setGames: 4, bestOf: 1, a: ['Alice'], b: ['Dora'], aKeys: ['alice'], bKeys: ['dora'], sets: [{ a: 4, b: 2 }], winner: 'a', outcome: 'normal', createdAt: 3 },
    { _id: 'm4', drawId: 'd2', drawKey: 'k1-0d', drawTitle: '第二站', stage: '单淘汰 · 最后一轮 · 双打', type: 'double', date: '2026-12-21', setGames: 4, bestOf: 1, a: ['Bob', 'Carl'], b: ['Eve', 'Finn'], aKeys: ['bob', 'carl'], bKeys: ['eve', 'finn'], sets: [{ a: 2, b: 4 }], winner: 'b', outcome: 'normal', createdAt: 4 },
  ];
  assert.deepStrictEqual(S.tally(ms2, 'all').champ, { dora: 1, eve: 1, finn: 1 });
});

test('P1-11 · 遭遇赛周边全链路：未公布阵容时的下一场 / 排期冲突 / 改期提醒 / 场地表，退赛筛选结论，中途退赛补局防反抢，长图与冠军卡，撤销清旧阵容', async () => {
  const NX = require('../utils/next-match');
  const SC = require('../utils/slot-conflict');
  const CP = require('../utils/court-plan');
  const WV = require('../utils/withdraw-view');
  const DP = require('../pkg-tools/utils/draw-poster');
  const A = require('../utils/alerts');

  // 11c: 中途退赛按赢下所需盘局补齐局数，落后方 0:1 退赛不能反抢 1:1 胜利
  const dRet = { _id: 'r', type: 'team', mode: 'groups', status: 'drawn', entrants: [T1, T2], teams: TEAMS, groups: [{ name: 'A 组', members: [{ name: T1 }, { name: T2 }] }], lineups: { 'g0-0-1': { teams: [T1, T2], singles: ['Alice', 'Dora'] } } };
  const retRes = E.tieOf(dRet, E.indexFor([
    { _id: 'rs', drawId: 'r', drawKey: 'g0-0-1s', ea: 'Alice', eb: 'Dora', sets: [{ a: 1, b: 0 }], winner: 'a', outcome: 'retired', createdAt: 1 },
    { _id: 'rd', drawId: 'r', drawKey: 'g0-0-1d', ea: 'Bob / Carl', eb: 'Eve / Finn', sets: [{ a: 2, b: 4 }], winner: 'b', outcome: 'normal', createdAt: 2 },
  ], 'r'), 'g0-0-1', T1, T2);
  assert.deepStrictEqual([retRes.winner, retRes.tie.games], ['a', [6, 4]], 'Dora 0:1 退赛按 Alice 4:0 计，T1 总局数 6:4 胜');

  // 11a: 阵容公布前，下一场、排期冲突、改期提醒、场地表均可识别队伍成员
  const d1 = {
    _id: 'tm1', type: 'team', mode: 'groups', status: 'drawn', title: '周末遭遇赛', date: '2026-12-25', startTime: '14:00', venue: '1 号场',
    entrants: [T1, T2, T3], teams: TEAMS, uidOf: uidMap(NAMES),
    groups: [{ name: 'A 组', members: [{ name: T1 }, { name: T2 }, { name: T3 }] }],
    slots: { 'g0-0-1s': { date: '2026-12-25', time: '14:00', court: '1 号场' } },
  };
  const next = NX.nextMatch([d1], [], 'alice', [], '2026-12-20');
  assert.ok(next && next.drawId === 'tm1' && next.opponent === T2 && /阵容待公布/.test(next.stage));
  // 同一次对抗的单打与双打排同一时间不同场地：不误报球员冲突；排同一片场地报场地冲突
  assert.strictEqual(SC.slotConflicts(d1, [], d1.uidOf, 'g0-0-1d', { date: '2026-12-25', time: '14:00', court: '2 号场' }).length, 0);
  assert.strictEqual(SC.slotConflicts(d1, [], d1.uidOf, 'g0-0-1d', { date: '2026-12-25', time: '14:00', court: '1 号场' })[0].court, true);
  // 不同对抗（T1 vs T3）排同一时间：按整队识别球员冲突且显示队名而非「待公布」
  const hit = SC.slotConflicts(d1, [], d1.uidOf, 'g0-0-2s', { date: '2026-12-25', time: '14:00', court: '2 号场' });
  assert.strictEqual(hit.length, 1);
  assert.deepStrictEqual([hit[0].a, hit[0].b, hit[0].players.length], [T1, T2, 3]);
  // 场地表显示队名而非「待公布 vs 待公布」
  const plan = CP.courtPlan(d1, E.scheduleOf(d1, []), '2026-12-25', '2026-12-25');
  assert.deepStrictEqual([plan.rows[0].cells[0].list[0].a, plan.rows[0].cells[0].list[0].b], [T1, T2]);
  // 改期提醒：未公布阵容前修改 slot 也能在 drawSig 里追踪到
  const sig1 = A.drawSig(d1, 'alice', [], [], null);
  const d1b = Object.assign({}, d1, { slots: { 'g0-0-1s': { date: '2026-12-25', time: '15:00', court: '2 号场' } } });
  const sig2 = A.drawSig(d1b, 'alice', [], [], null);
  assert.strictEqual(A.drawTag(sig1, sig2), 'moved');

  // 11b & 11d: 4 队单淘汰遭遇赛：半决赛弃权不误报「赢下最后一轮」，决赛 1:1 冠军卡与长图含局数说明、排期和 3 人头像
  const T4 = 'Jack / Kate / Leo';
  const teams4 = Object.assign({ [T4]: ['Jack', 'Kate', 'Leo'] }, TEAMS);
  const dKo = {
    _id: 'ko1', type: 'team', mode: 'bracket', size: 4, status: 'drawn', title: '淘汰遭遇赛', date: '2026-12-26',
    entrants: [T1, T2, T3, T4], teams: teams4, uidOf: uidMap(NAMES.concat(['Jack', 'Kate', 'Leo'])),
    lines: [T1, T2, T3, T4].map((name) => ({ name })),
    slots: { '0-0s': { date: '2026-12-26', time: '10:00', court: '1 号场' } },
    lineups: {
      '0-0': { teams: [T1, T2], singles: ['Alice', 'Dora'] },
      '0-1': { teams: [T3, T4], singles: ['Gus', 'Jack'] },
      '1-0': { teams: [T1, T3], singles: ['Alice', 'Gus'] },
    },
  };
  const koMs = [
    { _id: 'k1', drawId: 'ko1', drawKey: '0-0s', ea: 'Alice', eb: 'Dora', sets: [], winner: 'a', outcome: 'walkover', createdAt: 1 },
    { _id: 'k2', drawId: 'ko1', drawKey: '0-0d', ea: 'Bob / Carl', eb: 'Eve / Finn', sets: [{ a: 4, b: 1 }], winner: 'a', outcome: 'normal', createdAt: 2 },
    { _id: 'k3', drawId: 'ko1', drawKey: '0-1s', ea: 'Gus', eb: 'Jack', sets: [{ a: 4, b: 1 }], winner: 'a', outcome: 'normal', createdAt: 3 },
    { _id: 'k4', drawId: 'ko1', drawKey: '0-1d', ea: 'Hana / Ivy', eb: 'Kate / Leo', sets: [{ a: 4, b: 1 }], winner: 'a', outcome: 'normal', createdAt: 4 },
    { _id: 'k5', drawId: 'ko1', drawKey: '1-0s', ea: 'Alice', eb: 'Gus', sets: [{ a: 2, b: 4 }], winner: 'b', outcome: 'normal', createdAt: 5 },
    { _id: 'k6', drawId: 'ko1', drawKey: '1-0d', ea: 'Bob / Carl', eb: 'Hana / Ivy', sets: [{ a: 4, b: 0 }], winner: 'a', outcome: 'normal', createdAt: 6 },
  ];
  const wv = WV.withdrawView(dKo, E.scheduleOf(dKo, koMs), () => false);
  assert.strictEqual(wv.rows.length, 1);
  assert.ok(!/赢下最后一轮/.test(wv.rows[0].impact) && /进入下一轮/.test(wv.rows[0].impact), '半决赛弃权不能误报赢下最后一轮：' + wv.rows[0].impact);
  const bd = boardOf()(dKo, koMs, null);
  assert.strictEqual(bd.champion.finalScore, '1:1 · 局数 6:4', '冠军卡写出 1:1 局数说明');
  const pm = DP.buildModel(dKo, koMs);
  assert.strictEqual(pm.isTeam, true);
  assert.ok(pm.rounds[0].matches[0].slot.includes('10:00'), '长图带上子场次排期');
  assert.strictEqual(pm.rounds[1].matches[0].tieNote, '局数 6:4', '长图 1:1 对阵卡带局数说明');
  assert.strictEqual(pm.championMembers.length, 3);

  // 11e: 撤销遭遇赛半决赛比分时，递增 fixtureVersion 且清理失效的后续已公布阵容
  const env = setup();
  env.members([['jack', 'Jack'], ['kate', 'Kate'], ['leo', 'Leo']]);
  const id = ok(await asAdmin(env, 'createDraw', {
    draw: {
      title: '淘汰遭遇赛', mode: 'bracket', size: 4, type: 'team',
      entrants: [T1, T2, T3, T4], teams: teams4, uidOf: uidMap(NAMES.concat(['Jack', 'Kate', 'Leo'])),
      lines: [T1, T2, T3, T4].map((name) => ({ name })),
    },
  })).id;
  for (const [key, a, b, sa, sb] of [['0-0', 'alice', 'dora', 'Alice', 'Dora'], ['0-1', 'gus', 'jack', 'Gus', 'Jack']]) {
    ok(await env.call(a, 'submitLineup', { drawId: id, key, single: sa }));
    ok(await env.call(b, 'submitLineup', { drawId: id, key, single: sb }));
  }
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  const m00s = ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '0-0s', sets: [{ a: 4, b: 1 }] })).matchId;
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '0-0d', sets: [{ a: 4, b: 1 }] }));
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '0-1s', sets: [{ a: 4, b: 1 }] }));
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '0-1d', sets: [{ a: 4, b: 1 }] }));
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: '1-0', single: 'Alice' }));
  ok(await env.call('gus', 'submitLineup', { drawId: id, key: '1-0', single: 'Gus' }));
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.ok(env.coll('draws')[id].lineups['1-0']);
  const fvBefore = env.coll('draws')[id].fixtureVersion || 0;
  ok(await asAdmin(env, 'revokeMatch', { matchId: m00s, reason: '比分录错了' }));
  assert.ok((env.coll('draws')[id].fixtureVersion || 0) > fvBefore, '撤销比分后递增 fixtureVersion');
  assert.strictEqual(env.coll('draws')[id].lineups['1-0'], undefined, '撤销半决赛后失效的决赛已公布阵容被清理');
  assert.ok(env.coll('draws')[id].lineups['0-0'], '本场半决赛已公布阵容保留');
});

test('P1-9 & P1-10 · 创建页套模板/复刻重置 entry 与 preview；生成对阵页冷启动缺球员资料时云端回来后自动重按真实水平分档', async () => {
  // P1-9: 先在 pick 模式生成预览，再套用四人轮转模板或复刻上次，自动清 preview/seeds 并把轮转切回 signup
  const p = newPage();
  p.setData({
    entry: 'pick', mode: 'bracket', size: 4, type: 'single',
    preview: { entrants: ['Alice', 'Bob'] }, manualOpts: ['a'], manualIndexes: [0],
    tplBuiltins: [{ id: 'rot', name: '四人轮转', mode: 'rotation', type: 'double' }],
  });
  p.seeds = ['Alice'];
  p.applyTemplate({ currentTarget: { dataset: { id: 'rot' } } });
  assert.deepStrictEqual([p.data.entry, p.data.preview, p.seeds.length], ['signup', null, 0]);
  p.setData({ entry: 'pick', preview: { entrants: ['Alice', 'Bob'] } });
  p.lastDrawRaw = { title: '上次轮转', mode: 'rotation', type: 'double' };
  p.copyLastDraw();
  assert.deepStrictEqual([p.data.entry, p.data.preview], ['signup', null]);

  // P1-10: 冷启动 peekDrawDetail 命中但本机无球员资料（混双随机搭档首帧报缺性别、canDraw=false），云端真实球员返回后自动重配解锁
  const draw = { _id: 'mx1', status: 'signup', type: 'double', pairing: 'random', category: 'mixed', mode: 'groups', groupCount: 1, title: '混双随机' };
  const signups = ['Alice', 'Bob', 'Carl', 'Dora'].map((name, i) => ({ _id: 's' + i, drawId: 'mx1', name, _openid: name.toLowerCase(), createdAt: i + 1 }));
  const realPlayers = [
    { name: 'Alice', uid: 'alice', self: true, gender: 'f', level: 4 },
    { name: 'Bob', uid: 'bob', self: true, gender: 'm', level: 4 },
    { name: 'Carl', uid: 'carl', self: true, gender: 'm', level: 2.5 },
    { name: 'Dora', uid: 'dora', self: true, gender: 'f', level: 2.5 },
  ];
  const def = loadDef('pkg-manage/draw-new/draw-new.js', {
    '../../utils/db': {
      peekDrawDetail: () => ({ draw, signups }),
      sharedNow: () => null,
      cachedMatches: () => [],
      cachedPlayersFull: () => [],
      getDraw: async () => draw,
      fetchSignups: async () => signups,
      playersShared: async () => realPlayers,
      matchesShared: async () => [],
    },
    '../utils/places': {},
  }, { setStorageSync() {}, showToast() {}, pageScrollTo() {}, setNavigationBarTitle() {} });
  const p2 = Object.assign({}, def, { data: plain(def.data), setData(o) { Object.assign(this.data, plain(o)); } });
  Object.assign(p2, { drawId: 'mx1', players: [], selected: [], seeds: [], tiers: {}, info: {}, date: '2026-12-13' });
  p2.setData({ fromSignup: true });
  await p2.loadSignups();
  assert.strictEqual(p2.data.canDraw, true, '云端真实资料回来后自动重分档配对成功');
  assert.strictEqual(p2.data.teamList.length, 2);
});

test('P2 · 创建与生成对阵页：报名后改名仍按 uid 取到真实等级、0 场自评显示 3.0 档位、固定搭档切单人报名自动拆开成对预填项', () => {
  const R = require('../utils/rating');
  const SP = require('../utils/sign-picks');
  const p = newPage();
  const full = [
    { uid: 'alice', name: 'Alice新名', formerNames: ['Alice'], level: 3.0, gender: 'f', self: true },
    { uid: 'bob', name: 'Bob', level: 3.5, gender: 'm', self: true },
  ];
  const ms = [
    { _id: 'm1', date: '2026-12-01', type: 'single', a: ['Alice新名'], b: ['路人'], aKeys: ['alice'], bKeys: ['n:路人'], sets: [{ a: 4, b: 0 }], winner: 'a', outcome: 'normal', createdAt: 1 },
  ];
  // 报名记录里还是改名前的旧昵称 Alice，signUid 能把 Alice 关联到 uid='alice'
  const su = [
    { _id: 's1', drawId: 'x', name: 'Alice', _openid: 'alice', createdAt: 1 },
    { _id: 's2', drawId: 'x', name: 'Bob', _openid: 'bob', createdAt: 2 },
  ];
  p.drawId = 'x';
  p.setData({ fromSignup: true });
  p.applySignups({ _id: 'x', status: 'signup', type: 'single', mode: 'bracket', size: 4, title: '改名测试' }, su, full, ms);
  const chipA = p.data.chips.find((c) => c.name === 'Alice');
  const chipB = p.data.chips.find((c) => c.name === 'Bob');
  assert.strictEqual(chipA.level, R.fmt(p.ratings.players.alice.level), '改名后仍按 uid 拿到两位小数比赛等级');
  assert.strictEqual(chipB.level, '3.5', '0 场正式比赛的自评档位显示 3.5 而非 3.50');

  // 固定搭档双打选了成对的「先加入的球友」，切到随机搭档 / 遭遇赛 / 单打时自动拆成单人一条
  const pCreate = newPage();
  pCreate.setData({
    entry: 'signup', type: 'double', pairing: 'fixed',
    pre: [SP.row({ uid: 'alice', name: 'Alice' }, { uid: 'bob', name: 'Bob' })],
  });
  assert.strictEqual(pCreate.data.pre.length, 1);
  pCreate.setPairing({ currentTarget: { dataset: { v: 'random' } } });
  assert.strictEqual(pCreate.data.pre.length, 2, '切随机搭档后拆成 2 条单人预填');
  assert.deepStrictEqual(pCreate.data.pre.map((x) => [x.playerId, x.partnerId]), [['alice', ''], ['bob', '']]);
});

module.exports = T;
