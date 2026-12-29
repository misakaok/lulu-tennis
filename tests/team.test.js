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

test('遭遇赛 · 阵容：分组循环只交 1 套固定出战方案且提交后即锁定不可更改；公布前只有本队看得到，别人只知道交没交；网关读不到', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  no(await env.call('gus', 'submitLineup', { drawId: id, key: t.key, single: 'Gus' }), /两队的球员/);
  no(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Dora' }), /本队/);
  no(await env.call('alice', 'submitLineup', { drawId: id, key: 'g0-9-9', single: 'Alice' }), /找不到/);
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Alice' }));
  // 分组循环一经提交即锁定，队友或本人均不得再次更改
  no(await env.call('carl', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Bob' }), /不得更改/);
  no(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Bob' }), /不得更改/);
  const mine = ok(await env.call('bob', 'drawDetail', { drawId: id })).lineup;
  const t13 = tieOfTeams(env, id, T1, T3);
  assert.deepStrictEqual(mine.mine, { [t.key]: 'Alice', [t13.key]: 'Alice' }, '分组循环固定方案自动覆盖本队全部未公布分组对抗');
  assert.deepStrictEqual(mine.sent[t.key], [T1]);
  assert.deepStrictEqual([mine.group.locked, mine.group.mine, mine.group.submitted], [true, 'Alice', [T1]]);
  const opp = ok(await env.call('dora', 'drawDetail', { drawId: id })).lineup;
  assert.deepStrictEqual([opp.mine, opp.sent[t.key], opp.group.locked, opp.group.mine], [{}, [T1], false, ''], '对手只知道交了，不知道是谁');
  assert.ok(!/singles/.test(JSON.stringify(ok(await env.call('dora', 'drawDetail', { drawId: id })).draw)) && !('lineups' in env.coll('draws')[id]), '活动里没有没公布的阵容');
  no(await env.call('alice', 'data', { op: 'get', coll: 'lineups' }));
  no(await env.call('alice', 'data', { op: 'get', coll: 'lineups', where: { drawId: id } }));
});

test('遭遇赛 · 统一公布：只有发起人或管理员；两队都交了的才公布；公布后能录分、不能再改阵容，单打双打各记各的正式战绩；积分榜按单双打加总胜负场与总净胜局算', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Alice' }));
  no(await env.call('bob', 'revealLineups', { drawId: id }), /发起人或管理员/);
  no(await asAdmin(env, 'revealLineups', { drawId: id }), /两队都交了/);
  ok(await env.call('eve', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Eve' }));
  const r = ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.deepStrictEqual([r.revealed, r.waiting], [1, 2]);
  const d = env.coll('draws')[id];
  assert.deepStrictEqual(Object.keys(d.lineups), [t.key]);
  assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'revealLineups' && x.by === ADMIN), '公布留档');
  no(await env.call('alice', 'submitLineup', { drawId: id, key: t.key, single: 'Bob' }), /不得更改/);
  const subs = schOf(env, id).filter((x) => x.tie.key === t.key);
  const s = subs.find((x) => x.tie.sub === 's'), dbl = subs.find((x) => x.tie.sub === 'd');
  const flip = s.a !== 'Alice';
  assert.deepStrictEqual([s.ready, [s.a, s.b].sort(), [dbl.a, dbl.b].sort()], [true, ['Alice', 'Eve'], ['Bob / Carl', 'Dora / Finn']]);
  no(await env.call('alice', 'recordEventMatch', { drawId: id, key: dbl.key, sets: [{ a: 4, b: 1 }] }), /只有这场的球员/, '打单打的人不能录双打');
  ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: s.key, sets: [flip ? { a: 0, b: 4 } : { a: 4, b: 0 }] })); // Alice 4:0 Eve
  // 只打完单打时，积分榜即实时计入单打胜负场和净胜局
  const midTable = E.groupsFor(drawOf(env, id), recsOf(env, id))[0].table;
  assert.deepStrictEqual(midTable.find((x) => x.name === T1).win, 1);
  ok(await env.call('bob', 'recordEventMatch', { drawId: id, key: dbl.key, sets: [flip ? { a: 4, b: 2 } : { a: 2, b: 4 }] })); // Bob/Carl 2:4 Dora/Finn
  const recs = recsOf(env, id);
  assert.deepStrictEqual(recs.map((m) => [m.drawKey.slice(-1), m.type, m.a.length]).sort(), [['d', 'double', 2], ['s', 'single', 1]]);
  const tie = tieOfTeams(env, id, T1, T2);
  assert.deepStrictEqual([tie.done, tie.a === T1 ? tie.winner : tie.winner === 'a' ? 'b' : 'a', E.tieText(tie.tie).replace(/局数 (\d+):(\d+)/, (m, x, y) => (tie.a === T1 ? m : `局数 ${y}:${x}`))], [true, 'a', '1:1 · 局数 6:4'], 'T1 1:1 靠局数 6:4 赢');
  const table = E.groupsFor(drawOf(env, id), recsOf(env, id))[0].table;
  // T1：单打胜 4:0、双打负 2:4 → 加总 1 胜 1 负，总净胜局 +2，双打净胜局 -2；T2：加总 1 胜 1 负，总净胜局 -2，双打净胜局 +2
  assert.deepStrictEqual(table.map((x) => [x.name, x.win, x.lose, x.gameDiff, x.dblGameDiff]), [[T1, 1, 1, 2, -2], [T2, 1, 1, -2, 2], [T3, 0, 0, 0, 0]]);
  // 第三队随后交分组循环方案，发起人再次统一公布：T1/T2 沿用之前锁定的方案，一次性公布剩下 2 次对抗
  ok(await env.call('gus', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Gus' }));
  const r2 = ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.deepStrictEqual([r2.revealed, r2.waiting], [2, 0]);
  // 页面：对抗头、选单打、统一公布；积分榜表头为「净胜局 / 双净局」
  const w = read('pages/draw-view/draw-view.wxml');
  assert.ok(/bindtap="pickLineup"/.test(w) && /bindtap="revealLineups"/.test(w) && /item\.tieHead/.test(w));
  assert.ok(/isTeam \? '净胜局' : '净胜盘'/.test(read('pkg-manage/components/draw-board/draw-board.wxml')) && /isTeam \? '双净局' : '净胜局'/.test(read('pkg-manage/components/draw-board/draw-board.wxml')));
});

// 对阵表组件（积分榜、单淘汰对阵卡）
function boardOf() {
  const file = path.join(__dirname, '../pkg-manage/components/draw-board/draw-board.js');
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
  const xml = read('pkg-manage/components/draw-board/draw-board.wxml'), css = read('pkg-manage/components/draw-board/draw-board.wxss');
  assert.ok(/wx:if="\{\{isTeam\}\}" class="t-name t-mems"/.test(xml) && /\.t-row\.team \{ height: auto/.test(css) && /\.lu-chip\.own \{[^}]*dashed/.test(css));
  assert.ok(/picks="\{\{lineupPicks\}\}"/.test(read('pages/draw-view/draw-view.wxml')));
  // 三行的「单打 / 双打」上下对齐（12-13 用户要求）：名字占满剩下的宽度，种子号在标签前面
  // 三行的「单打 / 双打」上下对齐、离名字不远（12-13 用户要求）：三栏网格，名字栏取这一队最长的名字，种子号在名字栏里
  assert.ok(/\.t-mems \{ display: grid; justify-content: start;/.test(css) && /\.pl-mems \{[^}]*display: grid; justify-content: start;/.test(css));
  // 所有队对齐：名字栏宽度整张积分榜统一，按最长的名字（「Alice」第一行带种子号时加上种子号），最多 170rpx（头像 50rpx，再宽标签会碰到「胜」那一列）
  assert.ok(/class="t-name t-mems" style="grid-template-columns: auto \{\{memW\}\}rpx auto"/.test(xml) && (xml.match(/style="grid-template-columns: auto \{\{pmemW\}\}rpx auto"/g) || []).length === 2);
  const data = run(drawOf(env, id), recsOf(env, id));
  assert.strictEqual(data.memW, Math.ceil(5 * 0.6 * 26) + 4, '最长的是 5 个英文字母');
  const long = JSON.parse(JSON.stringify(drawOf(env, id)));
  long.teams[T1] = ['这个名字特别特别长的球友', 'Bob', 'Carl'];
  long.groups[0].members[0].name = T1;
  assert.strictEqual(run(long, []).memW, 170, '再长也不超过格子能放下的宽度');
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

test('淘汰赛对阵卡 · 遭遇赛（2026-12-28）：写单打、双打两场的局分（前单后双），底色给赢下的那场；弃权、没开打就退赛的写「胜 / 弃 / 退」，不编比分', () => {
  const d = { _id: 'k', type: 'team', mode: 'bracket', size: 2, status: 'drawn', lines: [{ name: T1 }, { name: T2 }], entrants: [T1, T2], teams: { [T1]: TEAMS[T1], [T2]: TEAMS[T2] } };
  const key = E.tiesOf(d, [])[0].key;
  d.lineups = { [key]: { teams: [T1, T2], singles: ['Alice', 'Dora'] } };
  const rec = (k, o) => Object.assign({ _id: k, drawId: 'k', drawKey: key + k, ea: k === 's' ? 'Alice' : 'Bob / Carl', eb: k === 's' ? 'Dora' : 'Eve / Finn', createdAt: 1 }, o);
  const cols = (...ms) => { const m = boardOf()(d, ms).rounds[0].matches[0]; return ['a', 'b'].map((k) => m[k].setCols.map((c) => c.v + (c.tb ? `(${c.tb})` : '') + (c.ret ? '退' : '') + (c.w ? '*' : '')).join(' ')).concat(m.a.win ? 'a' : m.b.win ? 'b' : ''); };
  const S1 = rec('s', { winner: 'a', sets: [{ a: 4, b: 1 }] });
  assert.deepStrictEqual(cols(S1, rec('d', { winner: 'b', sets: [{ a: 2, b: 4 }] })), ['4* 2', '1 4*', 'a'], '1:1 比总局数 6:5');
  assert.deepStrictEqual(cols(S1, rec('d', { winner: 'b', sets: [{ a: 3, b: 4, tbA: 5, tbB: 7 }] })), ['4* 3(5)', '1 4(7)*', 'a']);
  assert.deepStrictEqual(cols(rec('s', { ea: 'Dora', eb: 'Alice', winner: 'b', sets: [{ a: 1, b: 4 }] }), rec('d', { winner: 'a', sets: [{ a: 4, b: 0 }] })), ['4* 4*', '1 0', 'a'], '记录里两边写反了也对得上');
  assert.deepStrictEqual(cols(S1, rec('d', { winner: 'b', outcome: 'walkover', sets: [] })), ['4* 弃', '1 胜*', 'b']);
  assert.deepStrictEqual(cols(S1, rec('d', { winner: 'b', outcome: 'retired', sets: [{ a: 2, b: 1 }] })), ['4* 2退', '1 1*', 'a'], '退赛：写停下时的局分，退赛那方加「退」，底色给胜方');
  assert.deepStrictEqual(cols(S1), ['', '', ''], '还差一场：先不写');
  assert.ok(!/background/.test(read('pkg-manage/components/draw-board/draw-board.wxss').match(/\n\.gm-c \{[\s\S]*?\}/)[0]), '没赢下的格子不加底色');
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

test('创建页 · 遭遇赛：一队 3 人、按 ABC 三档配比（A+B+C / B+B+C / B+B+B）组队；支持手动互换队员与非法配比拦截；报名上限按队；没有混双；积分不能在活动里结算', () => {
  const p = newPage();
  p.setData({ category: 'mixed' });
  p.setType({ currentTarget: { dataset: { v: 'team' } } });
  assert.deepStrictEqual([p.data.type, p.data.category, p.unitN(), p.settings().type, p.data.limits.indexOf(8) >= 0], ['team', '', 3, 'team', true]);
  assert.match(p.data.heroSub, /遭遇赛/);
  p.selectAll();
  const tier = { Alice: 'A', Bob: 'A', Carl: 'A', Dora: 'B', Eve: 'B', Finn: 'B', Gus: 'C', Hana: 'C', Ivy: 'C' };
  Object.keys(tier).forEach((name) => p.setTier({ currentTarget: { dataset: { name, t: tier[name] } } }));
  assert.strictEqual(p.data.isTeamPool, true);
  assert.strictEqual(p.data.tierSum, 'A 档 3 人 · B 档 3 人 · C 档 3 人');
  assert.strictEqual(p.data.poolPlan, '可组：3 队 A+B+C');
  p.tierPairTap();
  assert.strictEqual(p.data.teamList.length, 3);
  p.data.teamList.forEach((t) => {
    assert.strictEqual(t.combo, 'A+B+C');
    assert.strictEqual(t.valid, true);
  });
  assert.ok(p.data.canDraw);
  // 手动互换队员造成双 A（A+A+B 与 B+C+C）：实时标红且拦截生成对阵；换回后恢复
  const m0 = p.data.teamList[0].members.find((m) => m.tier === 'A').name;
  const m1 = p.data.teamList[1].members.find((m) => m.tier === 'B').name;
  p.tapTeamMember({ currentTarget: { dataset: { name: m0 } } });
  assert.strictEqual(p.data.swapPick, m0);
  p.tapTeamMember({ currentTarget: { dataset: { name: m1 } } });
  assert.strictEqual(p.data.canDraw, false, '手动换出双 A 必须拦截');
  assert.ok(p.data.teamList.some((t) => !t.valid));
  p.tapTeamMember({ currentTarget: { dataset: { name: m0 } } });
  p.tapTeamMember({ currentTarget: { dataset: { name: m1 } } });
  assert.strictEqual(p.data.canDraw, true, '换回合法配比后恢复可生成');
  p.doDraw();
  assert.deepStrictEqual([p.data.preview.type, p.data.preview.entrants.length, Object.values(p.data.preview.teams).every((t) => t.length === 3)], ['team', 3, true]);
  p.setData({ cupOn: true, cupKind: 'encounter' });
  p.refresh();
  assert.match(p.data.cupErr, /补录/);
  const w = read('pkg-manage/draw-new/draw-new.wxml');
  assert.ok(/data-v="team" bindtap="setType">遭遇赛/.test(w) && /bindtap="setPairing">随机搭档/.test(w) && /bindtap="setTier"/.test(w) && /bindtap="tapTeamMember"/.test(w));
});

test('活动详情 · 遭遇赛：分组循环本队阵容合并为 1 行锁定方案（提交后显示已锁定、不可改）；对手看不到选了谁；发起人看到「统一公布」与分组循环定阵进度', async () => {
  const env = setup();
  const id = await teamDraw(env);
  const t = tieOfTeams(env, id, T1, T2);
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Carl' }));
  const def = loadDef('pages/draw-view/draw-view.js', { '../../utils/db': { cachedPlayersFull: () => [] }, '../../utils/cloud': {}, '../../utils/pick': {}, '../../utils/share-card': {} }, {});
  const d = E.publicDraw(drawOf(env, id));
  const view = async (who, manage) => {
    const lineup = ok(await env.call(who, 'drawDetail', { drawId: id })).lineup;
    const p = { id, d, lineup, uidOf: Object.assign({}, d.uidOf), data: { myId: who, isOwner: manage, canManage: manage, onlyMine: false, myName: '', matches: recsOf(env, id) }, setData(o) { Object.assign(this.data, plain(o)); }, focusFixture() {}, revealView: def.revealView, myLineupsOf: def.myLineupsOf, loadSlotKit: async () => {} };
    def.renderSchedule.call(p);
    return p.data;
  };
  const bob = await view('bob', false);
  const head = bob.schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead;
  assert.deepStrictEqual([head.lineup, head.pick, head.lockedNote, head.team], ['阵容 1/2 队已交', '', '本队已锁定：Carl 打单打（小组赛不可更改）', T1]);
  const dora = (await view('dora', false)).schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead;
  assert.deepStrictEqual([dora.lineup, dora.pick, dora.lockedNote], ['阵容 1/2 队已交', '排兵布阵 ›', ''], '对手看不到 T1 选了谁，且未交时可排兵布阵');
  // 本队阵容卡：分组循环合并为 1 行固定方案（已锁定，不能再改）
  assert.strictEqual(bob.myLineups.length, 1);
  assert.deepStrictEqual([bob.myLineups[0].key, bob.myLineups[0].isGroup, bob.myLineups[0].locked, bob.myLineups[0].picked], [E.GROUP_LINEUP_KEY, true, true, 'Carl']);
  assert.ok(/class="card my-lu"/.test(read('pages/draw-view/draw-view.wxml')) && /class="lu-lock">已锁定/.test(read('pages/draw-view/draw-view.wxml')));
  const gus = await view('gus', false);
  assert.strictEqual(gus.schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead.pick, '', '不在这次对抗的人没有按钮');
  assert.strictEqual(gus.reveal, null);
  assert.deepStrictEqual([gus.myLineups.length, gus.myLineups[0].locked], [1, false], '未提交的队看到 1 行待排兵布阵');
  ok(await env.call('dora', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Dora' }));
  const adm = await view(ADMIN, true);
  assert.deepStrictEqual([adm.reveal.go, adm.reveal.wait, adm.reveal.groupNote], [1, 2, '小组赛 2/3 队已定阵']);
  // 对抗头：公布前写两队；公布后场次卡里已经有全部名字，不再重复；两场都打完再写对抗比分（12-26）
  const headNow = async () => {
    Object.assign(d, E.publicDraw(drawOf(env, id)));
    return (await view('gus', false)).schedule.find((x) => x.tieHead && x.tieHead.key === t.key).tieHead;
  };
  { const h = await headNow(); assert.deepStrictEqual([h.show, h.names], [true, true]); }
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.strictEqual((await headNow()).show, false);
  for (const sub of ['s', 'd']) {
    const x = schOf(env, id).find((y) => y.tie.key === t.key && y.tie.sub === sub);
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, sets: [{ a: 4, b: 1 }] }));
  }
  const end = await headNow();
  assert.deepStrictEqual([end.show, end.names, end.lineup, /^2:0/.test(end.score)], [true, false, '对抗结果', true]);
  // 写哪队胜（打单打的那位代表），比分赢的那队在前；1:1 再写局数（12-28）
  const pick = (h) => [h.winName, h.winGap, h.score, h.games, h.byDouble];
  const sg = schOf(env, id).find((y) => y.key === t.key + 's'), db2 = schOf(env, id).find((y) => y.key === t.key + 'd');
  assert.deepStrictEqual(pick(end), [(sg.tie.winner === 'a' ? sg.aMembers : sg.bMembers)[0], true, '2:0', '', false]);
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: sg.key, sets: [{ a: 4, b: 2 }] }));
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: db2.key, sets: [{ a: 1, b: 4 }] }));
  assert.deepStrictEqual(pick(await headNow()), [sg.bMembers[0], true, '1:1', '6:5', false], '下面那队赢：局数也反过来写');
  const dw = read('pages/draw-view/draw-view.wxss');
  assert.ok(!/background/.test(dw.match(/\n\.sch-gm \{[^}]*\}/)[0]) && /\.sch-tb \{[^}]*line-height: 0;/.test(dw), '没赢下的格子不加底色；抢七小分不把数字压低');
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
  // 公布过之后前面改分换了对手、又改回来：两边都看过了，当时交的不能自动算「已交」，要重新交
  const shown = JSON.parse(JSON.stringify(env.coll('draws')[id]));
  await win('g0-0-1', T1);
  assert.ok(!(env.coll('draws')[id].lineups || {})['k0-0']);
  await win('g0-0-1', T2);
  assert.ok(tieOfTeams(env, id, T2, T3).ready);
  assert.deepStrictEqual(ok(await env.call('gus', 'drawDetail', { drawId: id })).lineup.sent, {});
  assert.ok(Object.values(env.coll('lineups')).some((x) => x.key === E.GROUP_LINEUP_KEY), '小组赛固定方案照留');
  env.coll('draws')[id] = shown; // 后面接着看公布时的样子
  assert.ok(boardOf()(drawOf(env, id), recsOf(env, id)).colH === 404 && /class="pl-mems"/.test(read('pkg-manage/components/draw-board/draw-board.wxml')), '格子变高、不叠头像');
  assert.ok(/fixtureVersion/.test(read('cloudfunctions/tennis/index.js').split('async function revealLineups')[1].split('async function drawDetail')[0]), '公布时核对期间没人改过比分');
});

test('生成对阵页 · 遭遇赛：第一次打开按 ABC 选手池配好；名单再读到一次（内容一样）不重新随机；有新报名只把新来的排到后面、标成要重新配', () => {
  const p = newPage();
  const lv = { Alice: 3.5, Bob: 3.5, Carl: 3.5, Dora: 3.0, Eve: 3.0, Finn: 3.0, Gus: 2.5, Hana: 2.5, Ivy: 2.5, Jack: 3.0 };
  const full = NAMES.concat(['Jack']).map((name) => ({ name, uid: name.toLowerCase(), self: true, level: lv[name] }));
  const su = (names) => names.map((name, i) => ({ _id: 's' + i, drawId: 'x', name, _openid: name.toLowerCase(), createdAt: i + 1 }));
  const draw = { _id: 'x', status: 'signup', type: 'team', mode: 'groups', groupCount: 1, title: '遭遇赛' };
  p.drawId = 'x';
  p.setData({ fromSignup: true });
  p.applySignups(draw, su(NAMES), full, []);
  const first = p.selected.slice();
  assert.ok(p.data.canDraw && p.data.teamList.length === 3, '第一次打开先按 ABC 配好');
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
  const SC = require('../pkg-manage/utils/slot-conflict');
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
  // 6 局制 5:5、6:5 退赛要补到 7；三盘两胜打完一盘才退的，那一盘按打完算，不改写比分
  const ret = (sets, winner, setGames, bestOf) => E.gamesOf({ outcome: 'retired', winner, sets: sets.map(([a, b]) => ({ a, b })) }, { setGames, bestOf });
  assert.deepStrictEqual([ret([[5, 5]], 'a', 6, 1), ret([[5, 6]], 'a', 6, 1), ret([[6, 6]], 'b', 6, 1), ret([[2, 4]], 'a', 6, 1)], [[7, 5], [7, 6], [6, 7], [6, 4]]);
  assert.deepStrictEqual([ret([[3, 3]], 'a', 4, 1), ret([[1, 0]], 'a', 4, 1), ret([[0, 3]], 'a', 4, 1)], [[4, 3], [4, 0], [4, 3]], '4 局制照旧');
  assert.deepStrictEqual([ret([[2, 6]], 'a', 6, 3), ret([[6, 2]], 'a', 6, 3), ret([[2, 6], [3, 1]], 'a', 6, 3)], [[14, 6], [12, 2], [14, 7]]);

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
  assert.ok(!/赢下决赛/.test(wv.rows[0].impact) && /晋级/.test(wv.rows[0].impact), '半决赛弃权不能误报赢下决赛：' + wv.rows[0].impact);
  const bd = boardOf()(dKo, koMs, null);
  assert.strictEqual(bd.champion.finalScore, '1:1 · 局数 6:4', '冠军卡写出 1:1 局数说明');
  const pm = DP.buildModel(dKo, koMs);
  assert.strictEqual(pm.isTeam, true);
  assert.ok(pm.rounds[0].matches[0].slot.includes('10:00'), '长图带上子场次排期');
  assert.strictEqual(pm.rounds[1].matches[0].tieNote, '局数 6:4', '长图 1:1 对阵卡带局数说明');
  assert.strictEqual(pm.championMembers.length, 3);
  // 长图（2026-12-27）：遭遇赛三个名字写全——冠军三人并排、每次对抗占满一行，不再用半宽卡片截断；决赛 1:1 写明局数
  assert.deepStrictEqual([pm.summary.finalScore, pm.summary.finalNote], ['1-1', '局数 6:4']);
  for (const model of [pm, DP.buildModel(dKo, koMs, { mode: 'summary' })]) {
    const texts = [];
    const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : k === 'measureText' ? (t) => ({ width: Array.from(t).length * parseInt(/(\d+)px/.exec(o.font)[1], 10) * 0.55 }) : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : k === 'fillText' ? (t) => texts.push(String(t)) : /^(drawImage)$/.test(k) ? undefined : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    assert.strictEqual(DP.paint(ctx, model, ''), DP.measureHeight(model));
    assert.ok(['Alice', 'Bob', 'Carl'].every((n) => texts.includes(n)) && !texts.some((t) => /…/.test(t)), '冠军三人各写各的，没有省略');
    assert.ok(texts.some((t) => /1:1.*局数 6:4/.test(t)));
  }
  // 活动首页卡片：遭遇赛不计 LULU 积分也显示冠军队（2026-12-27 用户要求），决赛没打完不显示
  const homeDef = loadDef('pages/draw/draw.js', {
    '../../utils/db': { cachedOpenid: () => '', cachedMySignups: () => [], cachedDraws: () => [], cachedMatches: () => [], withoutRemoved: (x) => x, recentRemoved: () => null },
    '../../utils/alerts': { drawTagOf: () => null, version: () => 1, nextMoved: () => false, applyBadges() {} },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  }, {});
  const champOf = (list) => {
    const pg = Object.assign({}, homeDef, { data: JSON.parse(JSON.stringify(homeDef.data)), setData(o) { Object.assign(this.data, o); } });
    pg.myId = ''; pg.draws = [dKo]; pg.matches = list; pg.signups = [];
    pg.render();
    return plain(pg.data.shown[0].sign.champTeam || []).join(' / ');
  };
  assert.strictEqual(champOf(koMs), T1);
  assert.ok(!champOf(koMs.slice(0, 5)), '决赛没打完不显示冠军');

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

test('单淘汰交阵容 / 统一公布：期间别的场地录了分（只是 fixtureVersion 变了）自动重读再试，不让人刷新；一直在变才让刷新；对阵版本变了照旧让刷新', async () => {
  const env = setup();
  const T4 = 'Jack / Kate / Leo';
  const teams4 = Object.assign({ [T4]: ['Jack', 'Kate', 'Leo'] }, TEAMS);
  env.members([['jack', 'Jack'], ['kate', 'Kate'], ['leo', 'Leo']]);
  const id = ok(await asAdmin(env, 'createDraw', {
    draw: {
      title: '淘汰遭遇赛', mode: 'bracket', size: 4, type: 'team',
      entrants: [T1, T2, T3, T4], teams: teams4, uidOf: uidMap(NAMES.concat(['Jack', 'Kate', 'Leo'])),
      lines: [T1, T2, T3, T4].map((name) => ({ name })),
    },
  })).id;
  const bump = (field) => { const d = env.coll('draws')[id]; d[field] = (d[field] || 0) + 1; };
  // 读完比分紧接着别的场地录了一次分：交阵容照样成功
  let times = 1;
  env.afterQuery = async (coll) => { if (coll === 'matches' && times > 0) { times--; bump('fixtureVersion'); } };
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: '0-0', single: 'Alice' }));
  // 每次读完都有人录分：重试 3 次后才让刷新
  times = 99;
  no(await env.call('dora', 'submitLineup', { drawId: id, key: '0-0', single: 'Dora' }), /刷新/);
  times = 0;
  ok(await env.call('dora', 'submitLineup', { drawId: id, key: '0-0', single: 'Dora' }));
  // 统一公布同理
  times = 1;
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.ok(env.coll('draws')[id].lineups['0-0'], '重读后照常公布');
  // 对阵 / 单淘汰版本变了：不重试，直接让刷新
  env.afterQuery = async (coll) => { if (coll === 'matches') bump('koVersion'); };
  no(await env.call('gus', 'submitLineup', { drawId: id, key: '0-1', single: 'Gus' }), /刷新/);
  env.afterQuery = null;
});

test('P1-9 & P1-10 · 创建页套模板/复刻重置 entry 与 preview；生成对阵页冷启动缺球员资料时云端回来后自动重按真实水平分档', async () => {
  // P1-9: 先在 pick 模式生成预览，再套用红蓝对抗模板或复刻上次，自动清 preview/seeds
  const p = newPage();
  p.setData({
    entry: 'pick', mode: 'bracket', size: 4, type: 'single',
    preview: { entrants: ['Alice', 'Bob'] }, manualOpts: ['a'], manualIndexes: [0],
    tplBuiltins: [{ id: 'rb', name: '红蓝对抗', mode: 'redblue', type: 'double', category: 'mixed', cupOn: true }],
  });
  p.seeds = ['Alice'];
  p.applyTemplate({ currentTarget: { dataset: { id: 'rb' } } });
  assert.deepStrictEqual([p.data.preview, p.seeds.length], [null, 0]);
  assert.deepStrictEqual([p.data.type, p.data.category, p.data.cupOn], ['single', '', false], '红蓝对抗不分单双打、没有混双、不计积分');
  p.setData({ entry: 'pick', preview: { entrants: ['Alice', 'Bob'] } });
  p.lastDrawRaw = { title: '上次红蓝', mode: 'redblue' };
  p.copyLastDraw();
  assert.deepStrictEqual([p.data.mode, p.data.type, p.data.preview], ['redblue', 'single', null]);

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

test('遭遇赛 ABC 选手池（2026-12-15）：自动按 LULU 水平/自评分档、管理员随时调档、24 人 8 队（4A+14B+6C）组队与 2 组均衡分配', async () => {
  // 1. 档位阈值与合法配比算法
  assert.deepStrictEqual([E.poolTierOf(4.2), E.poolTierOf(3.5), E.poolTierOf(3.49), E.poolTierOf(3.0), E.poolTierOf(2.99), E.poolTierOf(2.5), E.poolTierOf(undefined)], ['A', 'A', 'B', 'B', 'C', 'C', 'C']);
  assert.deepStrictEqual(E.teamComboOf(['C', 'A', 'B']), { combo: 'A+B+C', valid: true, hasA: true });
  assert.deepStrictEqual(E.teamComboOf(['B', 'C', 'B']), { combo: 'B+B+C', valid: true, hasA: false });
  assert.deepStrictEqual(E.teamComboOf(['B', 'B', 'B']), { combo: 'B+B+B', valid: true, hasA: false });
  assert.strictEqual(E.teamComboOf(['A', 'A', 'C']).valid, false, '禁止双 A');
  assert.strictEqual(E.teamComboOf(['B', 'C', 'C']).valid, false, '禁止双 C');
  assert.strictEqual(E.teamComboOf(['A', 'B', 'B']).valid, false, '禁止 A+B+B');

  // 24 人：4A + 14B + 6C → 唯一配比 4 队 A+B+C + 2 队 B+B+C + 2 队 B+B+B
  const p24 = [];
  for (let i = 0; i < 4; i++) p24.push({ name: 'A' + (i + 1), tier: 'A' });
  for (let i = 0; i < 14; i++) p24.push({ name: 'B' + (i + 1), tier: 'B' });
  for (let i = 0; i < 6; i++) p24.push({ name: 'C' + (i + 1), tier: 'C' });
  const chk24 = E.teamPoolCheck(p24);
  assert.deepStrictEqual([chk24.ok, chk24.abc, chk24.bbc, chk24.bbb, chk24.planText], [true, 4, 2, 2, '4 队 A+B+C · 2 队 B+B+C · 2 队 B+B+B']);
  const teams24 = E.tierTeamsABC(p24, same);
  assert.strictEqual(teams24.length, 8);
  const tierMap24 = Object.fromEntries(p24.map((x) => [x.name, x.tier]));
  const combos24 = teams24.map((t) => E.teamComboOf(t.map((n) => tierMap24[n])).combo);
  assert.deepStrictEqual(combos24, ['A+B+C', 'A+B+C', 'A+B+C', 'A+B+C', 'B+B+C', 'B+B+C', 'B+B+B', 'B+B+B']);
  // 非法三档人数明确拦截
  assert.match(E.teamPoolCheck([{ name: 'a', tier: 'A' }, { name: 'b', tier: 'A' }, { name: 'c', tier: 'B' }]).error, /C 档不能少于 A 档/);
  assert.match(E.teamPoolCheck([{ name: 'a', tier: 'B' }, { name: 'b', tier: 'C' }, { name: 'c', tier: 'C' }]).error, /B 档至少需要/);

  // 2. 创建页 / 生成对阵页：24 人 8 队 · 2 组 · 前 2 出线，4 支带 A 档队伍自动设为 1~4 号种子并均分到 A、B 两组（每组各 2 支带 A 档）
  const p = newPage();
  const full24 = p24.map((x) => ({
    name: x.name, uid: x.name.toLowerCase(), self: true,
    level: x.tier === 'A' ? 3.5 : x.tier === 'B' ? 3.0 : 2.5,
  }));
  const su24 = full24.map((x, i) => ({ _id: 's' + i, drawId: 'd24', name: x.name, _openid: x.uid, createdAt: i + 1 }));
  const draw24 = { _id: 'd24', status: 'signup', type: 'team', mode: 'groups_ko', groupCount: 2, advance: 2, title: 'LULU 遭遇赛' };
  p.drawId = 'd24';
  p.setData({ fromSignup: true });
  p.applySignups(draw24, su24, full24, []);
  assert.strictEqual(p.data.canDraw, true);
  assert.strictEqual(p.data.teamList.length, 8);
  assert.strictEqual(p.seeds.length, 4, '4 支带 A 档队伍自动推为 1~4 号种子');
  p.seeds.forEach((s) => assert.strictEqual(p.teamComboOfEnt(s).hasA, true));
  p.doDraw();
  const pv = p.data.preview;
  assert.strictEqual(pv.groups.length, 2);
  pv.groups.forEach((g) => {
    assert.strictEqual(g.members.length, 4, '每组 4 队');
    const aInGrp = g.members.filter((m) => p.teamComboOfEnt(m.name).hasA).length;
    assert.strictEqual(aInGrp, 2, `${g.name} 恰好分到 2 支带 A 档队伍`);
  });

  // 3. 云端 setPoolTier 调档权限与持久化 + cleanStructure 非法配比拦截 + 活动详情选手池展示
  const env = setup();
  const id = ok(await asAdmin(env, 'createDraw', { draw: { title: '遭遇赛选手池', mode: 'groups_ko', groupCount: 1, advance: 2, type: 'team', date: '2026-12-22' } })).id;
  for (const n of NAMES) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  no(await env.call('alice', 'setPoolTier', { drawId: id, targetUid: 'alice', tier: 'A' }), /只有管理员/);
  no(await asAdmin(env, 'setPoolTier', { drawId: id, targetUid: 'nobody', tier: 'A' }), /不在当前报名名单/);
  no(await asAdmin(env, 'setPoolTier', { drawId: id, targetUid: 'alice', tier: 'D' }), /A、B 或 C/);
  const rvBefore = drawOf(env, id).rosterVersion || 0;
  const tierRes = ok(await asAdmin(env, 'setPoolTier', { drawId: id, targetUid: 'alice', tier: 'A' }));
  assert.strictEqual(tierRes.rosterVersion, rvBefore + 1, 'setPoolTier 递增 rosterVersion 防多管理员并发覆盖分档');
  assert.strictEqual(drawOf(env, id).rosterVersion, rvBefore + 1);
  assert.deepStrictEqual(ok(await env.call('alice', 'drawDetail', { drawId: id })).draw.poolTiers, { alice: 'A' });
  // 活动详情 buildSignupPatch：按 A/B/C 分三池（alice 被调为 A，bob 有 3.6 战绩归 A，carl 新人自评 3.0 归 B，其余 2.5 归 C）
  const dvDef = loadDef('pages/draw-view/draw-view.js', { '../../utils/db': { cachedPlayersFull: () => [], cachedMatches: () => [] }, '../../utils/cloud': {}, '../../utils/pick': {}, '../../utils/share-card': {} }, {});
  const dv = Object.assign({ matchesKnown: true }, dvDef);
  const full9 = NAMES.map((n) => ({ name: n, uid: n.toLowerCase(), self: true, level: n === 'Carl' ? 3.0 : n === 'Bob' ? 3.5 : 2.5 }));
  const su9 = Object.values(env.coll('signups')).filter((s) => s.drawId === id);
  const patch = dv.buildSignupPatch(E.publicDraw(drawOf(env, id)), su9, su9[0], full9, false, [], 'alice');
  assert.strictEqual(patch.poolSummary, 'A 档 2 人 · B 档 1 人 · C 档 6 人');
  assert.deepStrictEqual(plain(patch.poolGroups.map((g) => g.label)), ['A 档', 'B 档', 'C 档'], '选手池只显示纯档位，不显示水平区间或强弱字样');
  assert.ok(patch.poolGroups.every((g) => !g.desc), '选手池分组不带水平区间 desc');
  assert.ok(!/pool-desc/.test(read('pages/draw-view/draw-view.wxml')), '选手池模板不渲染档位水平区间');
  assert.deepStrictEqual(plain(patch.poolGroups.find((g) => g.tier === 'A').list.map((x) => x.name).sort()), ['Alice', 'Bob']);
  assert.strictEqual(patch.poolGroups.find((g) => g.tier === 'A').list.find((x) => x.name === 'Alice').poolEdited, true);
  // 恢复自动档位
  const rvAfterReset = ok(await asAdmin(env, 'setPoolTier', { drawId: id, targetUid: 'alice', tier: '' })).rosterVersion;
  assert.strictEqual(rvAfterReset, rvBefore + 2);
  assert.strictEqual(ok(await env.call('alice', 'drawDetail', { drawId: id })).draw.poolTiers, undefined);
  // 携带调档前的旧 rosterVersion 生成对阵会被拦截，避免并发静默覆盖分档
  const okPT = { alice: 'A', bob: 'B', carl: 'C', dora: 'B', eve: 'B', finn: 'C', gus: 'B', hana: 'B', ivy: 'B' };
  no(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: [T1, T2, T3], teams: TEAMS, uidOf: uidMap(NAMES), rosterVersion: rvBefore, poolTiers: okPT, groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }] }] } }), /名单已有更新/);
  // 云端 generateDraw 带 poolTiers 时校验非法双 A 配比被拒，合法配比（带最新 rosterVersion）通过
  const badPT = { alice: 'A', bob: 'A', carl: 'C', dora: 'B', eve: 'B', finn: 'B', gus: 'B', hana: 'B', ivy: 'B' };
  no(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: [T1, T2, T3], teams: TEAMS, uidOf: uidMap(NAMES), rosterVersion: rvAfterReset, poolTiers: badPT, groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }] }] } }), /不符合 A\+B\+C/);
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: { entrants: [T1, T2, T3], teams: TEAMS, uidOf: uidMap(NAMES), rosterVersion: rvAfterReset, poolTiers: okPT, groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }] }] } }));
  assert.deepStrictEqual(env.coll('draws')[id].poolTiers, okPT);
  no(await asAdmin(env, 'setPoolTier', { drawId: id, targetUid: 'alice', tier: 'B' }), /对阵生成后不能/);
});

test('遭遇赛分组循环排名优先级（2026-12-15）：单双打加总胜负场 > 单双打加总净胜局 > 双方双打胜负关系 > 双打净胜局；淘汰阶段每轮可更改出战方案', async () => {
  // 构造 4 队一组（A 组），测试全部 4 级排名优先级与同分打破
  const env = createEnv();
  env.load();
  const names12 = NAMES.concat(['Jack', 'Kate', 'Leo']);
  const T4 = 'Jack / Kate / Leo';
  const teams4 = Object.assign({ [T4]: ['Jack', 'Kate', 'Leo'] }, TEAMS);
  env.members([[ADMIN, '管理员']].concat(names12.map((n) => [n.toLowerCase(), n])));
  const id = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '遭遇赛排名测试', mode: 'groups_ko', groupCount: 1, advance: 2, type: 'team', date: '2026-12-23' },
  })).id;
  for (const n of names12) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  ok(await asAdmin(env, 'generateDraw', {
    drawId: id,
    draw: {
      entrants: [T1, T2, T3, T4], teams: teams4, uidOf: uidMap(names12),
      groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }, { name: T4 }] }],
    },
  }));
  // 4 队提交分组循环固定方案并统一公布
  const lead = { [T1]: 'alice', [T2]: 'dora', [T3]: 'gus', [T4]: 'jack' };
  for (const t of [T1, T2, T3, T4]) ok(await env.call(lead[t], 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: teams4[t][0] }));
  assert.strictEqual(ok(await asAdmin(env, 'revealLineups', { drawId: id })).revealed, 6, '一次统一公布 4 队全部 6 次分组对抗');

  // 辅助按 (tA, tB) 录单打与双打比分（按 tA 在前；4 局制 4:3 / 3:4 补抢七小分）
  const recordTie = async (ta, tb, sA, sB, dA, dB) => {
    const tie = tieOfTeams(env, id, ta, tb);
    const flip = tie.a !== ta;
    const score = (x, y) => {
      const a = flip ? y : x, b = flip ? x : y;
      const tb = (a === 4 && b === 3) ? { tbA: 7, tbB: 5 } : (a === 3 && b === 4) ? { tbA: 5, tbB: 7 } : {};
      return Object.assign({ a, b }, tb);
    };
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: tie.key + 's', sets: [score(sA, sB)] }));
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: tie.key + 'd', sets: [score(dA, dB)] }));
  };
  // 场景 A：构造 T1、T2、T3 三队都是 3 胜 3 负、总净胜局都是 +2，且彼此双打套圈（T1双胜T2、T2双胜T3、T3双胜T1）→ 靠第 4 级「双打净胜局」排：T2(+4) > T1(+2) > T3(0)
  //   同时验证：T4 是 3 胜 3 负但总净胜局 -6 排第 4（靠第 2 级总净胜局落后）
  //   具体场次（每队共 6 场）：
  //   T1 vs T2: 单 2:4 (T2胜, -2), 双 4:2 (T1胜, +2)
  //   T2 vs T3: 单 1:4 (T3胜, -3), 双 4:0 (T2胜, +4)
  //   T3 vs T1: 单 2:4 (T1胜, -2), 双 4:2 (T3胜, +2)
  //   T1 vs T4: 单 4:2 (T1胜, +2), 双 2:4 (T4胜, -2)   → T1: 3胜3负, 总净局 0? 调整 T1 vs T4 让总净局精确如下：
  //   精确配分：
  //     T1 vs T2: 单 2:4 (-2), 双 4:2 (+2)
  //     T2 vs T3: 单 0:4 (-4), 双 4:1 (+3)
  //     T3 vs T1: 单 1:4 (-3), 双 4:2 (+2)
  //     T1 vs T4: 单 4:1 (+3), 双 4:2 (+2) -> T1: 4胜2负? 不行要3胜3负！
  //   让 T4 对 T1/T2/T3 各赢 1 场输 1 场（即 T4 3胜3负）：
  //     T1 vs T2: 单 2:4, 双 4:2  (T1: 1-1, 总0, 双+2; T2: 1-1, 总0, 双-2)
  //     T2 vs T3: 单 0:4, 双 4:0  (T2: 1-1, 总0, 双+4; T3: 1-1, 总0, 双-4)
  //     T3 vs T1: 单 2:4, 双 4:2  (T3: 1-1, 总0, 双+2; T1: 1-1, 总0, 双-2)
  //     T1 vs T4: 单 4:0, 双 2:4  (T1: 1-1, 总+2, 双-2; T4: 1-1, 总-2, 双+2) -> T1 总+2, 双-2
  //     T2 vs T4: 单 4:0, 双 2:4  (T2: 1-1, 总+2, 双-2; T4: 1-1, 总-2, 双+2) -> T2 总+2, 双0
  //     T3 vs T4: 单 0:4, 双 4:2  ? 改为 单 4:1, 双 3:4 -> 总+2, 双-1 -> 汇总：
  //     T1: 3胜3负, 总净局 +2, 双打净局 (+2 -2 -2) = -2
  //     T2: 3胜3负, 总净局 +2, 双打净局 (-2 +4 -2) = 0
  //     T3: 3胜3负, 总净局 +2, 双打净局 (-4 +2 -1) = -3? 要套圈时 T3 双打净局最高：
  //     改成：
  //     T1 vs T4: 单 3:4 (-1), 双 4:1 (+3) -> T1 总+2, 双+3
  //     T2 vs T4: 单 4:1 (+3), 双 3:4 (-1) -> T2 总+2, 双+1
  //     T3 vs T4: 单 4:0 (+4), 双 2:4 (-2) -> T3 总+2, 双-4
  //     检查 T4: 3胜3负, 总净局 -6 (第 4 名！)
  //     检查 T1/T2/T3: 均 3 胜 3 负、总净局 +2；彼此双打 T1 胜 T2、T2 胜 T3、T3 胜 T1（各 1 胜 1 负套圈）→ 比双打净胜局：T1(+3) > T2(+1) > T3(-4)！
  await recordTie(T1, T2, 2, 4, 4, 2);
  await recordTie(T2, T3, 0, 4, 4, 0);
  await recordTie(T3, T1, 2, 4, 4, 2);
  await recordTie(T1, T4, 3, 4, 4, 1);
  await recordTie(T2, T4, 4, 1, 3, 4);
  await recordTie(T3, T4, 4, 0, 2, 4);

  const tbl1 = E.groupsFor(drawOf(env, id), recsOf(env, id))[0].table;
  assert.deepStrictEqual(
    tbl1.map((r) => [r.name, r.win, r.lose, r.gameDiff, r.dblGameDiff]),
    [[T1, 3, 3, 2, 3], [T2, 3, 3, 2, 1], [T3, 3, 3, 2, -4], [T4, 3, 3, -6, 0]],
    '三队同胜负且同总净胜局、双打套圈时，严格按双打净胜局排 T1 > T2 > T3，总净胜局低的 T4 排第 4'
  );

  // 场景 B：改 T3 vs T4 令 T3 变 4 胜 2 负（靠第 1 级独占第 1），留 T1 和 T2 两队同为 3 胜 3 负、总净局 +2，且把 T2 双打净局做高但彼此双打 T1 赢了 T2 → 验证第 3 级「双方双打胜负关系」优先于第 4 级「双打净胜局」！
  //   让 T2 vs T4 双打改 4:0、单打改 2:4 → T2 仍 3胜3负、总净局 +2、双打净局 (-2+4+4)=+6 > T1(+3)！但 T1 与 T2 交手双打是 T1 4:2 赢 → T1 必须仍排在 T2 前面！
  await recordTie(T3, T4, 4, 0, 4, 2); // T3 变 4 胜 2 负独占第 1
  await recordTie(T2, T4, 2, 4, 4, 0); // T2 仍 3 胜 3 负、总净局 +2，双打净局升到 +6（高于 T1 的 +3）
  const tbl2 = E.groupsFor(drawOf(env, id), recsOf(env, id))[0].table;
  assert.deepStrictEqual(
    tbl2.map((r) => [r.name, r.win, r.lose, r.gameDiff, r.dblGameDiff]),
    [[T3, 4, 2, 6, 0], [T1, 3, 3, 2, 3], [T2, 3, 3, 2, 6], [T4, 2, 4, -10, -9]],
    'T1 与 T2 同为 3 胜 3 负且总净胜局 +2，尽管 T2 双打净胜局 +6 > T1 的 +3，因双方交手双打 T1 胜 T2，T1 排第 2 进入单淘汰'
  );

  // 场景 C：单淘汰阶段（T3 vs T1 打最后一轮 k0-0）：出战方案可更改（不同于分组循环锁死），公布前可自由更换单打球员
  const finalTie = E.tiesOf(drawOf(env, id), recsOf(env, id)).find((t) => t.key === 'k0-0');
  assert.ok(finalTie && finalTie.ready && [finalTie.a, finalTie.b].sort().join() === [T1, T3].sort().join());
  ok(await env.call('alice', 'submitLineup', { drawId: id, key: 'k0-0', single: 'Bob' }));
  ok(await env.call('carl', 'submitLineup', { drawId: id, key: 'k0-0', single: 'Carl' })); // 公布前可修改！
  assert.strictEqual(ok(await env.call('bob', 'drawDetail', { drawId: id })).lineup.mine['k0-0'], 'Carl');
  ok(await env.call('gus', 'submitLineup', { drawId: id, key: 'k0-0', single: 'Hana' }));
  ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  const luFinal = E.lineupOf(drawOf(env, id), 'k0-0', finalTie.a, finalTie.b);
  assert.deepStrictEqual([luFinal.s[0][0], luFinal.s[1][0]].sort(), ['Carl', 'Hana'], '单淘汰采用修改后的新出战方案');
  no(await env.call('alice', 'submitLineup', { drawId: id, key: 'k0-0', single: 'Alice' }), /已经公布/);
  // 分组循环固定方案仍锁定不可更改
  no(await env.call('alice', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Bob' }), /不得更改/);
});

test('Review 回归（2026-12-15）：老活动分组循环公布回退不死锁、poolTiers 签名同步、弹窗防连点、无缓存首帧不误分档、候补分隔线、tierDirty 种子数稳定', async () => {
  // P1-1: 过渡期老活动已有 g0-0-1 公布进 draws.lineups（无 key='group' 文档），T1/T2 不可改且 T3 交完后仍可顺利公布剩余两场
  const env = setup();
  const id = await teamDraw(env);
  const t12 = tieOfTeams(env, id, T1, T2);
  env.coll('draws')[id].lineups = { [t12.key]: { teams: [T1, T2], singles: ['Alice', 'Dora'] } };
  no(await env.call('alice', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Bob' }), /不得更改/);
  ok(await env.call('gus', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'Hana' }));
  const st = ok(await env.call('gus', 'drawDetail', { drawId: id })).lineup;
  const t13 = tieOfTeams(env, id, T1, T3);
  assert.deepStrictEqual(st.sent[t13.key].slice().sort(), [T1, T3].sort(), '已公布过的 T1 自动识别为已定阵');
  const rev = ok(await asAdmin(env, 'revealLineups', { drawId: id }));
  assert.deepStrictEqual([rev.revealed, rev.waiting], [2, 0], '过渡期剩余分组对抗顺利公布，不死锁');
  assert.deepStrictEqual(E.lineupOf(drawOf(env, id), t13.key, T1, T3).s, [['Alice'], ['Hana']]);

  // P1-2: 生成对阵页 peekDrawDetail 带旧 poolTiers，云端拉回另一管理员刚改过的新 poolTiers 时不能被 sigOfSignups 误吞
  const full9 = NAMES.map((name) => ({ name, uid: name.toLowerCase(), self: true, level: 3.0 }));
  const su9 = NAMES.map((name, i) => ({ _id: 's' + i, drawId: 'pt1', name, _openid: name.toLowerCase(), createdAt: i + 1 }));
  const oldDraw = { _id: 'pt1', status: 'signup', type: 'team', mode: 'groups', groupCount: 1, title: '调档同步' };
  const newPT = { alice: 'A', bob: 'A', carl: 'A', dora: 'B', eve: 'B', finn: 'B', gus: 'C', hana: 'C', ivy: 'C' };
  const newDraw = Object.assign({}, oldDraw, { poolTiers: newPT });
  const dnDef = loadDef('pkg-manage/draw-new/draw-new.js', {
    '../../utils/db': {
      peekDrawDetail: () => ({ draw: oldDraw, signups: su9 }),
      sharedNow: () => ({ official: [], players: full9 }),
      getDraw: async () => newDraw,
      fetchSignups: async () => su9,
      playersShared: async () => full9,
      matchesShared: async () => [],
    },
    '../utils/places': {},
  }, { setStorageSync() {}, showToast() {}, pageScrollTo() {}, setNavigationBarTitle() {} });
  const dn = Object.assign({}, dnDef, { data: plain(dnDef.data), setData(o) { Object.assign(this.data, plain(o)); } });
  Object.assign(dn, { drawId: 'pt1', players: [], selected: [], seeds: [], tiers: {}, poolTiers: {}, drawPoolTiers: {}, info: {}, date: '2026-12-15' });
  dn.setData({ fromSignup: true });
  await dn.loadSignups();
  assert.strictEqual(dn.data.tierSum, 'A 档 3 人 · B 档 3 人 · C 档 3 人', '云端最新 poolTiers 同步生效');
  assert.ok(dn.data.teamList.every((t) => t.combo === 'A+B+C'), '自动按最新 poolTiers 重新组队为 3 队 A+B+C');

  // P2-3: tierDirty 为真时 recSeeds 不受未配对临时切片里的 A 档队数干扰
  dn.setData({ groupCount: 2 });
  dn.tierDirty = true;
  assert.strictEqual(dn.recSeeds(3), 2);
  dn.tierDirty = false;
  assert.strictEqual(dn.recSeeds(3), 3);

  // P1-3 & P2-1 & P2-2: draw-view 弹窗期防连点 + 无战绩缓存首帧不误分三档 + 候补分隔线样式
  let sheetCalls = 0, releaseSheet = null;
  const dvDef = loadDef('pages/draw-view/draw-view.js', {
    '../../utils/db': { cachedPlayersFull: () => [], cachedMatches: () => [] },
    '../../utils/cloud': { call: async () => ({}) },
    '../../utils/pick': {},
    '../../utils/share-card': {},
  }, {
    showActionSheet(opts) { sheetCalls++; releaseSheet = () => opts.fail && opts.fail(); },
    showToast() {},
    showModal(opts) { opts.fail && opts.fail(); },
  });
  const dv = Object.assign({}, dvDef, { id: 'pt1', d: newDraw, matchesKnown: false, data: Object.assign(plain(dvDef.data), { canEdit: true, signing: true, isTeam: true, ended: false, busy: false }), setData(o) { Object.assign(this.data, o); } });
  const coldPatch = dv.buildSignupPatch(newDraw, su9, su9[0], full9, false, [], 'alice');
  assert.deepStrictEqual([coldPatch.poolGroups.length, coldPatch.poolSummary], [0, ''], '无战绩缓存首帧不按默认值误分三档');
  dv.matchesKnown = true;
  const warmPatch = dv.buildSignupPatch(newDraw, su9, su9[0], full9, false, [], 'alice');
  assert.strictEqual(warmPatch.poolGroups.length, 3, '战绩就绪后立即精准分 A/B/C 三档');
  // 弹窗打开期间连点两次 pickPoolTier 和 pickLineup，各自只弹一次
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const p1 = dv.pickPoolTier({ currentTarget: { dataset: { uid: 'alice', name: 'Alice', tier: 'A', edited: 1 } } });
  const p2 = dv.pickPoolTier({ currentTarget: { dataset: { uid: 'alice', name: 'Alice', tier: 'A', edited: 1 } } });
  assert.strictEqual(p2, undefined, '第二次连点被 tierLock 拦截');
  await tick();
  assert.strictEqual(sheetCalls, 1);
  releaseSheet();
  await p1;
  dv.d = drawOf(env, id);
  dv.lineup = { sent: {}, mine: {}, group: { myTeam: T1, locked: false, submitted: [], total: 3, hasOpen: true } };
  dv.data.signing = false;
  sheetCalls = 0;
  const l1 = dv.pickLineup({ currentTarget: { dataset: { key: E.GROUP_LINEUP_KEY } } });
  const l2 = dv.pickLineup({ currentTarget: { dataset: { key: E.GROUP_LINEUP_KEY } } });
  assert.strictEqual(l2, undefined, '第二次连点被 lineupLock 拦截');
  await tick();
  assert.strictEqual(sheetCalls, 1);
  releaseSheet();
  await l1;
  assert.ok(/\.pool-sec \+ \.su-whead\s*\{[^}]*border-top:\s*1rpx solid #DCDCEA/.test(read('pages/draw-view/draw-view.wxss')), '遭遇赛候补段上方有分隔线');
  assert.ok(/wx:if="\{\{isTeam && poolGroups\.length && signups\.length\}\}"/.test(read('pages/draw-view/draw-view.wxml')));
});

test('P1-6 · 老遭遇赛（无 poolTiers、含旧非 ABC 组合）经 draw-new 调整分组与对阵不误传 poolTiers，调用真实云函数 generateDraw 保存成功', async () => {
  const env = createEnv();
  env.load();
  const names12 = NAMES.concat(['Jack', 'Kate', 'Leo']);
  const T4 = 'Jack / Kate / Leo';
  const teams4 = Object.assign({ [T4]: ['Jack', 'Kate', 'Leo'] }, TEAMS);
  env.members([[ADMIN, '管理员']].concat(names12.map((n) => [n.toLowerCase(), n])));
  // 构造旧非 ABC 队：T1 全是 A 档（4.0）、T4 全是 C 档（2.5），T2/T3 是 B 档（3.0）
  const lvMap = { Alice: 4.0, Bob: 4.0, Carl: 4.0, Dora: 3.0, Eve: 3.0, Finn: 3.0, Gus: 3.0, Hana: 3.0, Ivy: 3.0, Jack: 2.5, Kate: 2.5, Leo: 2.5 };
  const full12 = names12.map((name) => ({ name, uid: name.toLowerCase(), self: true, level: lvMap[name] }));
  const id = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '历史老遭遇赛', mode: 'groups', groupCount: 1, type: 'team', date: '2026-12-20', rules: { group: { setGames: 4, noAd: true, bestOf: 1 } } },
  })).id;
  for (const n of names12) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  ok(await asAdmin(env, 'generateDraw', {
    drawId: id,
    draw: {
      entrants: [T1, T2, T3, T4], teams: teams4, uidOf: uidMap(names12),
      groups: [{ members: [{ name: T1 }, { name: T2 }, { name: T3 }, { name: T4 }] }],
    },
  }));
  assert.strictEqual('poolTiers' in env.coll('draws')[id], false, '老遭遇赛不含 poolTiers');

  const modals = [];
  let backed = 0;
  const dnDef = loadDef('pkg-manage/draw-new/draw-new.js', {
    '../../utils/db': {
      peekDrawDetail: () => null,
      getDraw: async (drawId) => drawOf(env, drawId),
      fetchSignups: async (drawId) => Object.values(env.coll('signups')).filter((s) => s.drawId === drawId),
      playersShared: async () => full12,
      matchesShared: async () => [],
      generateDraw: async (drawId, payload, manual) => {
        const r = await asAdmin(env, 'generateDraw', { drawId, draw: payload, manual });
        if (!r.ok) throw new Error(r.error);
        return r;
      },
    },
    '../utils/places': {},
  }, {
    setStorageSync() {}, showToast() {}, pageScrollTo() {}, setNavigationBarTitle() {},
    showModal: (o) => modals.push(o),
    navigateBack: () => { backed++; },
  });
  const dn = Object.assign({}, dnDef, { data: plain(dnDef.data), setData(o) { Object.assign(this.data, plain(o)); } });
  Object.assign(dn, { drawId: id, players: [], selected: [], seeds: [], tiers: {}, poolTiers: {}, drawPoolTiers: {}, info: {}, date: '2026-12-20' });
  dn.setData({ canPublish: true, fromSignup: true, entry: 'pick', manualOnly: true });
  await dn.loadSignups();

  assert.strictEqual(dn.data.editingMatchups, true);
  assert.strictEqual(dn.strictPoolCombo(), false, '老遭遇赛未动分档时不启用严格配比');
  assert.strictEqual(dn.data.canDraw, true, '含 A+A+A / C+C+C 旧队仍放行调整对阵');
  assert.strictEqual('poolTiers' in dn.data.preview, false, '初始手动预览不附带 poolTiers');

  // 改成 2 组重新随机分组并调用真实云函数 generateDraw 保存
  dn.setGroups({ currentTarget: { dataset: { v: 2 } } });
  dn.doDraw();
  assert.strictEqual('poolTiers' in dn.data.preview, false, '重新随机分组也不附带 poolTiers');
  assert.strictEqual(dn.data.preview.groups.length, 2);
  await dn.save();

  assert.deepStrictEqual(modals, [], '云端不得拦截保存');
  assert.strictEqual(backed, 1);
  assert.strictEqual(env.coll('draws')[id].groupCount, 2);
  assert.strictEqual(env.coll('draws')[id].groups.length, 2);
  assert.strictEqual(env.coll('draws')[id].drawVersion, 2);
  assert.strictEqual('poolTiers' in env.coll('draws')[id], false);

  // 对照：一旦管理员主动动过分档，或原活动已带 poolTiers，strictPoolCombo 立即恢复严格模式
  dn.originalMatchups = Object.assign({}, drawOf(env, id), { poolTiers: { alice: 'A' } });
  assert.strictEqual(dn.strictPoolCombo(), true, '已有 poolTiers 的新遭遇赛保持严格校验');
  dn.originalMatchups = drawOf(env, id);
  dn.tierTouched = true;
  assert.strictEqual(dn.strictPoolCombo(), true, '主动调整分档/队员后启用严格校验');

  // 回归审计：冷启动无本机球员缓存（p0 = []）且命中 peekDrawDetail 进入已生成对阵的「调整对阵」时，云端 playersShared 返回后不得自动重随机打乱现有分队或清空 preview
  const savedBefore = JSON.parse(JSON.stringify(drawOf(env, id)));
  const signupsNow = Object.values(env.coll('signups')).filter((s) => s.drawId === id);
  const dnColdDef = loadDef('pkg-manage/draw-new/draw-new.js', {
    '../../utils/db': {
      peekDrawDetail: () => ({ draw: savedBefore, signups: signupsNow }),
      sharedNow: () => null,
      cachedMatches: () => [],
      cachedPlayersFull: () => [],
      getDraw: async () => savedBefore,
      fetchSignups: async () => signupsNow,
      playersShared: async () => full12,
      matchesShared: async () => [],
    },
    '../utils/places': {},
  }, {
    setStorageSync() {}, showToast() {}, pageScrollTo() {}, setNavigationBarTitle() {},
  });
  const dnCold = Object.assign({}, dnColdDef, { data: plain(dnColdDef.data), setData(o) { Object.assign(this.data, plain(o)); } });
  Object.assign(dnCold, { drawId: id, players: [], selected: [], seeds: [], tiers: {}, poolTiers: {}, drawPoolTiers: {}, info: {}, date: '2026-12-20' });
  dnCold.setData({ canPublish: true, fromSignup: true, entry: 'pick', manualOnly: true, editingMatchups: true });
  await dnCold.loadSignups();
  assert.ok(dnCold.data.preview && Array.isArray(dnCold.data.preview.groups), '冷启动云端球员返回后不清空已有对阵预览');
  assert.deepStrictEqual(dnCold.data.preview.entrants, savedBefore.entrants, '冷启动不静默打乱已生成的队伍');
});

module.exports = T;
