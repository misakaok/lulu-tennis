// 红蓝对抗（2026-12-28 用户要求，代替四人轮转双打）：每人单独报名，分红队、蓝队，单打双打混着排，按分值累计总比分。
//   规则在 utils/event.js（前后端同一套），这里在内存数据库里跑真实云函数代码，再跑创建页、活动详情、首页和长图
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const { slotKitOn } = require('./async-require');
const createEnv = require('./mock-cloud');
const E = require('../utils/event');
const C = require('../utils/cup');
const R = require('../utils/rating');
const AS = require('../pkg-manage/utils/auto-slot');
const SC = require('../pkg-manage/utils/slot-conflict');
const DP = require('../pkg-tools/utils/draw-poster');
const TPL = require('../pkg-manage/utils/templates');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const no = (r, re) => { assert.strictEqual(r && r.ok, false, '应该被拒绝：' + JSON.stringify(r)); if (re) assert.match(r.error, re); return r; };
const read = (f) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));
const tap = (dataset) => ({ currentTarget: { dataset } });

const NAMES = ['Alice', 'Bob', 'Carl', 'Dora'];
const RED = ['Alice', 'Bob'], BLUE = ['Carl', 'Dora'];
const RULES = { group: { setGames: 4, noAd: true, bestOf: 1 } };
const bout = (a, b) => ({ a, b });
const BOUTS = [bout(RED, BLUE), bout(['Alice'], ['Carl']), bout(['Bob'], ['Dora'])];
const uidMap = (names) => names.reduce((m, n) => { m[n] = n.toLowerCase(); return m; }, {});

function setup() {
  const env = createEnv();
  env.load();
  env.members([['admin', '管理员'], ['boss', '管理员二']].concat(NAMES.concat(['Eve', 'Finn']).map((n) => [n.toLowerCase(), n])));
  return env;
}
async function by(env, uid, action, data) { // 以管理员身份调用
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin,boss';
  try { return await env.call(uid, action, data); }
  finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
}
const asAdmin = (env, action, data) => by(env, 'admin', action, data);
const drawOf = (env, id) => Object.assign({ _id: id }, env.coll('draws')[id]);
const recsOf = (env, id) => Object.values(env.coll('matches')).filter((m) => m.drawId === id);
const payload = (extra) => Object.assign({ entrants: NAMES, sides: { red: RED, blue: BLUE }, bouts: BOUTS, uidOf: uidMap(NAMES) }, extra);
async function made(env, extra) {
  const id = ok(await asAdmin(env, 'createDraw', { draw: Object.assign({ title: '周末红蓝', mode: 'redblue', date: '2026-12-20', rules: RULES }, extra) })).id;
  for (const n of NAMES) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  ok(await asAdmin(env, 'generateDraw', { drawId: id, draw: payload() }));
  return id;
}

test('分队：按水平蛇形、男女先各自分开排，两队人数最多差 1 人、平均水平接近；随机分队人数也均衡', () => {
  const p = (name, level, g) => ({ name, level, g });
  const eight = [p('a', 4, 'm'), p('b', 3.8, 'm'), p('c', 3.5, 'm'), p('d', 3.3, 'm'), p('e', 3.4, 'f'), p('f', 3, 'f'), p('g', 2.8, 'f'), p('h', 2.4, 'f')];
  const s = E.splitSides(eight, 'level');
  const men = (l) => l.filter((n) => 'abcd'.includes(n)).length;
  assert.deepStrictEqual([s.red.length, s.blue.length, men(s.red), men(s.blue)], [4, 4, 2, 2]);
  const avg = (l) => l.reduce((t, n) => t + eight.find((x) => x.name === n).level, 0) / l.length;
  assert.ok(Math.abs(avg(s.red) - avg(s.blue)) < 0.15, `${avg(s.red)} / ${avg(s.blue)}`);
  for (let n = 4; n <= 13; n++) {
    const people = Array.from({ length: n }, (_, i) => p('p' + i, 2 + (i * 7 % 10) / 5, ['m', 'f', ''][i % 3])), names = people.map((x) => x.name);
    ['level', 'random'].forEach((how) => {
      const sides = E.splitSides(people, how);
      assert.strictEqual(E.sidesError(names, sides), '', `${n} 人 ${how}`);
      ['double', 'single', 'mixed'].forEach((kind) => E.BOUT_TIMES.forEach((times) => {
        const list = E.autoBouts(sides, kind, (x) => people.find((y) => y.name === x).level, times), tag = `${n} 人 ${how} ${kind} ${times}`;
        assert.strictEqual(E.redblueError(names, sides, list), '', tag);
        const cnt = (l) => l.map((x) => list.filter((b) => b.a.concat(b.b).includes(x)).length);
        const want = kind === 'mixed' ? Math.max(2, times) : times;
        [sides.red, sides.blue].forEach((l) => { const c = cnt(l); assert.ok(Math.min(...c) >= want && Math.max(...c) - Math.min(...c) <= 1, tag + ' 每人 ' + c); });
        const sizes = new Set(list.map((b) => b.a.length));
        assert.deepStrictEqual([...sizes].sort(), kind === 'mixed' ? [1, 2] : [kind === 'double' ? 2 : 1]);
      }));
    });
  }
});

test('自动排场：单双打混排每人 3 场，两队人数不一样时同队也最多差 1 场（以前会排出 3,4,5,3）', () => {
  const lv = (x) => 2 + (Number(x.slice(1)) * 7 % 10) / 5;
  [
    { red: ['p0', 'p5', 'p6', 'p1', 'p3'], blue: ['p8', 'p2', 'p7', 'p4'] },
    { red: ['p2', 'p3', 'p6', 'p8', 'p4'], blue: ['p0', 'p1', 'p7', 'p5'] },
  ].forEach((sides) => {
    const list = E.autoBouts(sides, 'mixed', lv, 3);
    [sides.red, sides.blue].forEach((l) => {
      const c = l.map((x) => list.filter((b) => b.a.concat(b.b).includes(x)).length);
      assert.ok(Math.min(...c) >= 3 && Math.max(...c) - Math.min(...c) <= 1, '每人 ' + c);
    });
  });
});

test('自动排场换人：8 人每人 3 场双打，搭档不重复；一样的名单每次排出来一样；人很多时不超过总数上限', () => {
  const sides = { red: ['a', 'b', 'c', 'd'], blue: ['e', 'f', 'g', 'h'] }, lv = (n) => 3 + 'abcdefgh'.indexOf(n) % 4 / 4;
  const list = E.autoBouts(sides, 'double', lv, 3);
  assert.strictEqual(list.length, 6);
  const pairs = [].concat(...list.map((x) => [x.a, x.b])).map((u) => u.slice().sort().join());
  assert.strictEqual(new Set(pairs).size, 12, pairs.join(' '));
  assert.strictEqual(new Set(list.slice(0, 2).flatMap((x) => x.a.concat(x.b))).size, 8, '第一轮每人先上一次');
  assert.deepStrictEqual(E.autoBouts(sides, 'double', lv, 3), list);
  const singles = E.autoBouts(sides, 'single', lv, 3).map((x) => x.a + x.b);
  assert.strictEqual(new Set(singles).size, 12, '单打对手不重复');
  const many = (c) => Array.from({ length: 40 }, (_, i) => c + i);
  const big = E.autoBouts({ red: many('r'), blue: many('b') }, 'single', () => 3, 3);
  assert.deepStrictEqual([big.length, new Set(big.flatMap((x) => x.a)).size], [80, 40]);
});

test('校验：至少 4 人、每人正好在一队、人数差不超过 1、每场红对蓝且 1 对 1 或 2 对 2', () => {
  const sides = { red: RED, blue: BLUE };
  assert.strictEqual(E.redblueError(NAMES, sides, BOUTS), '');
  assert.match(E.redblueError(NAMES.slice(0, 3), { red: RED, blue: ['Carl'] }, BOUTS), /至少要 4 人/);
  assert.match(E.redblueError(NAMES, { red: ['Alice'], blue: ['Bob', 'Carl', 'Dora'] }, BOUTS), /最多差 1 人/);
  assert.match(E.redblueError(NAMES, { red: RED, blue: ['Carl', 'Alice'] }, BOUTS), /正好在红队或蓝队/);
  assert.match(E.redblueError(NAMES, sides, []), /至少排 1 场/);
  assert.match(E.boutError(sides, bout(['Alice'], BLUE)), /1 对 1/);
  assert.match(E.boutError(sides, bout(['Alice', 'Alice'], BLUE)), /出现两次/);
  assert.match(E.boutError(sides, bout(['Carl'], ['Alice'])), /红队对蓝队/);
});

test('总比分：每赢一场 1 分；总分一样比净胜局（弃权按打满算），还一样就是打平；没打完没有结果，提前结束按已打完的算；不出冠军', () => {
  const d = (bouts, extra) => Object.assign({ _id: 'x', mode: 'redblue', status: 'drawn', type: 'single', rules: RULES, entrants: NAMES, sides: { red: RED, blue: BLUE }, bouts: bouts.map((x, i) => Object.assign({ key: 'rb' + (i + 1) }, x)) }, extra);
  const rec = (k, a, b, winner, sets, extra) => Object.assign({ _id: k, drawId: 'x', drawKey: k, ea: E.teamLabel(a), eb: E.teamLabel(b), a, b, winner, sets, createdAt: 1 }, extra);
  const two = [bout(['Alice'], ['Carl']), bout(['Bob'], ['Dora'])];
  const r1 = rec('rb1', ['Alice'], ['Carl'], 'a', [{ a: 4, b: 1 }]);
  const half = E.redblueFor(d(two), [r1]);
  assert.deepStrictEqual([half.red.score, half.blue.score, half.done, half.total, half.over, half.winner, E.redblueText(half)], [1, 0, 1, 2, false, '', '']);
  const games = E.redblueFor(d(two), [r1, rec('rb2', ['Bob'], ['Dora'], 'b', [{ a: 2, b: 4 }])]);
  assert.deepStrictEqual([games.red.score, games.blue.score, games.red.games, games.blue.games, games.byGames, E.redblueText(games)], [1, 1, 6, 5, true, '红队胜']);
  const tie = E.redblueFor(d(two), [r1, rec('rb2', ['Bob'], ['Dora'], 'b', [{ a: 1, b: 4 }])]);
  assert.deepStrictEqual([tie.winner, E.redblueText(tie)], ['draw', '红蓝打平']);
  const wo = E.redblueFor(d(two), [r1, rec('rb2', ['Bob'], ['Dora'], 'b', [], { outcome: 'walkover' })]);
  assert.deepStrictEqual([wo.blue.games, E.redblueText(wo)], [5, '蓝队胜'], '弃权按 4:0 算局数');
  assert.strictEqual(E.redblueText(E.redblueFor(d(two, { endedAt: 1 }), [r1])), '红队胜');
  assert.strictEqual(E.redblueText(E.redblueFor(d(two, { endedAt: 1 }), [])), '', '一场没打就结束没有结果');
  assert.strictEqual(E.progressOf(d(two), [r1, rec('rb2', ['Bob'], ['Dora'], 'b', [{ a: 1, b: 4 }])]).champion, '', '不出冠军');
});

test('创建和报名：只有管理员能建，不计 LULU 积分；每人单独报名、不能带搭档，满了进候补、有人取消自动递补；报名中不能改成别的形式', async () => {
  const env = setup();
  const draw = { title: '周末红蓝', mode: 'redblue', date: '2026-12-20', limit: 4, rules: RULES };
  no(await env.call('alice', 'createDraw', { draw }), /管理员/);
  no(await asAdmin(env, 'createDraw', { draw: Object.assign({ cup: { kind: 'weekly' } }, draw) }), /红蓝对抗不计 LULU 积分/);
  assert.match(C.drawCupError({ mode: 'redblue' }, 'weekly', true), /不计 LULU 积分/);
  const id = ok(await asAdmin(env, 'createDraw', { draw })).id;
  const d0 = drawOf(env, id);
  assert.deepStrictEqual([d0.mode, d0.limit, d0.groupCount, d0.size, d0.pairing], ['redblue', 4, undefined, undefined, undefined]);
  no(await env.call('alice', 'signUp', { drawId: id, partnerId: 'bob' }), /每人单独报名/);
  for (const n of NAMES) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  assert.strictEqual(ok(await asAdmin(env, 'adminAddSignup', { drawId: id, playerId: 'eve' })).waiting, true, '管理员代报名，满了进候补');
  const wait = () => Object.keys(E.waitingOf(Object.values(env.coll('signups')).filter((s) => s.drawId === id), E.capacityOf(drawOf(env, id)))).length;
  assert.strictEqual(wait(), 1);
  ok(await env.call('dora', 'cancelSignup', { drawId: id }));
  assert.strictEqual(wait(), 0, '候补自动递补');
  no(await asAdmin(env, 'updateDrawSettings', { drawId: id, settingsVersion: 0, settings: { mode: 'groups', groupCount: 1 } }), /不能和其他形式互换/);
  ok(await asAdmin(env, 'updateDrawSettings', { drawId: id, settingsVersion: 0, settings: { mode: 'redblue', limit: 12, rules: { group: { setGames: 6, noAd: false, bestOf: 3 } } } }));
  assert.deepStrictEqual([drawOf(env, id).limit, E.ruleFor(drawOf(env, id), 'rb1').setGames], [12, 6]);
});

test('生成对阵：云端重新校验分队和场次、自己发编号；邀请球友能直接建好；录分前能重新分队，期间有人加了场要重新打开', async () => {
  const env = setup();
  const id = ok(await asAdmin(env, 'createDraw', { draw: { title: '周末红蓝', mode: 'redblue', date: '2026-12-20', rules: RULES } })).id;
  for (const n of NAMES) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  const gen = (extra, manual) => asAdmin(env, 'generateDraw', { drawId: id, draw: payload(extra), manual });
  no(await env.call('alice', 'generateDraw', { drawId: id, draw: payload() }), /管理员/);
  no(await gen({ sides: { red: ['Alice'], blue: ['Bob', 'Carl', 'Dora'] } }), /最多差 1 人/);
  no(await gen({ bouts: [bout(['Alice'], ['Bob'])] }), /红队对蓝队/);
  ok(await gen({ bouts: BOUTS.map((x) => Object.assign({ key: 'rb9' }, x)) }));
  const d = drawOf(env, id);
  assert.deepStrictEqual([d.status, d.sides, d.bouts.map((x) => x.key), d.boutSeq], ['drawn', { red: RED, blue: BLUE }, ['rb1', 'rb2', 'rb3'], 3], '编号不信客户端的');
  assert.deepStrictEqual(E.publicDraw(d).bouts, d.bouts);
  assert.strictEqual(E.publicDraw(Object.assign({}, d, { mode: 'groups' })).bouts, undefined);
  // 重新分队：留下的场次沿用编号和时间场地，去掉的不复用编号
  ok(await asAdmin(env, 'setFixtureSlot', { drawId: id, key: 'rb2', slot: { date: '', time: '10:00', court: '1 号场' }, drawVersion: d.drawVersion || 0 }));
  const again = { boutSeq: 3, drawVersion: drawOf(env, id).drawVersion || 0, bouts: [Object.assign({ key: 'rb2' }, BOUTS[1]), bout(RED, BLUE)] };
  no(await gen(Object.assign({}, again, { boutSeq: 2 }), true), /已有更新/);
  ok(await gen(again, true));
  const d2 = drawOf(env, id);
  assert.deepStrictEqual([d2.bouts.map((x) => x.key), E.slotOf(d2, 'rb2').time], [['rb2', 'rb4'], '10:00']);
  // 邀请球友
  const direct = ok(await asAdmin(env, 'createDraw', { draw: Object.assign({ title: '直接建', mode: 'redblue', date: '2026-12-20', status: 'drawn', rules: RULES }, payload()) })).id;
  assert.deepStrictEqual([drawOf(env, direct).status, drawOf(env, direct).bouts.length], ['drawn', 3]);
});

test('加场 / 改场 / 删场（setBout）：发起人和管理员都行，球友不行；录了分的不能动；加场不影响别人录分，改人和删场递增对阵版本；至少留 1 场', async () => {
  const env = setup();
  const id = await made(env);
  const ver = () => drawOf(env, id).drawVersion || 0, v0 = ver();
  no(await env.call('alice', 'setBout', { drawId: id, bout: bout(['Alice'], ['Dora']) }));
  assert.strictEqual(ok(await by(env, 'boss', 'setBout', { drawId: id, bout: bout(['Alice'], ['Dora']) })).key, 'rb4', '不是发起人的管理员也行');
  assert.strictEqual(ver(), v0, '加场不递增版本');
  no(await asAdmin(env, 'setBout', { drawId: id, bout: bout(['Alice'], ['Bob']) }), /红队对蓝队/);
  ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: 'rb1', sets: [{ a: 4, b: 2 }] }));
  no(await asAdmin(env, 'setBout', { drawId: id, key: 'rb1', bout: bout(['Alice'], ['Carl']) }), /已经录了比分/);
  no(await asAdmin(env, 'setBout', { drawId: id, key: 'rb1', remove: true }), /已经录了比分/);
  ok(await asAdmin(env, 'setBout', { drawId: id, key: 'rb2', bout: bout(['Bob'], ['Carl']) }));
  assert.strictEqual(ver(), v0 + 1);
  no(await asAdmin(env, 'setBout', { drawId: id, key: 'rb3', remove: true, drawVersion: v0 }), /已有更新/);
  for (const key of ['rb2', 'rb3', 'rb4']) ok(await asAdmin(env, 'setBout', { drawId: id, key, remove: true }));
  assert.deepStrictEqual(drawOf(env, id).bouts.map((x) => x.key), ['rb1']);
  assert.strictEqual(ok(await asAdmin(env, 'setBout', { drawId: id, bout: bout(['Bob'], ['Dora']) })).key, 'rb5', '编号不复用');
  ok(await asAdmin(env, 'setBout', { drawId: id, key: 'rb5', remove: true }));
  ok(await asAdmin(env, 'closeDraw', { drawId: id, closed: true, reason: '天气原因' }));
  no(await asAdmin(env, 'setBout', { drawId: id, bout: bout(['Bob'], ['Dora']) }), /提前结束/);
  assert.ok(Object.values(env.coll('requests')).filter((x) => x.type === 'setBout').length >= 6, '留档');
});

test('录分：按这场实际人数记单打 / 双打正式战绩；弃权对方得分；不登记退赛；没有冠军和 LULU 积分', async () => {
  const env = setup();
  const id = await made(env);
  ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: 'rb1', sets: [{ a: 4, b: 2 }] }));
  ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: 'rb2', sets: [{ a: 1, b: 4 }] }));
  const recs = recsOf(env, id);
  assert.deepStrictEqual(recs.map((m) => [m.drawKey, m.type, m.stage]).sort(), [['rb1', 'double', '红蓝对抗'], ['rb2', 'single', '红蓝对抗']]);
  no(await asAdmin(env, 'handleWithdraw', { drawId: id, entrant: 'Bob', approve: true, reason: '受伤' }), /不登记退赛/);
  no(await env.call('bob', 'requestWithdraw', { drawId: id, reason: '受伤' }), /不登记退赛/);
  ok(await asAdmin(env, 'resolveFixture', { drawId: id, key: 'rb3', kind: 'walkover', loser: 'a', reason: '未到场' }));
  const r = E.redblueFor(drawOf(env, id), recsOf(env, id));
  assert.deepStrictEqual([r.red.score, r.blue.score, E.redblueText(r)], [1, 2, '蓝队胜'], '弃权给对方 1 分');
  const ds = ok(await env.call('alice', 'dataset', {})), players = NAMES.map((name) => ({ name, uid: name.toLowerCase(), self: true, level: 3 }));
  assert.strictEqual(ds.matches.length, 3, '都算正式战绩，下发给前端');
  const ms = require('../utils/ident').normalizeMatches(ds.matches, players);
  assert.deepStrictEqual(['alice', 'bob'].map((u) => { const x = R.computeRatings(ms, {}).players[u]; return x && x.played; }), [2, 1], '两场单双打都算水平分，弃权不算');
  no(await asAdmin(env, 'setDrawCup', { drawId: id, cup: { kind: 'weekly', floorOnly: true } }), /红蓝对抗不计/);
});

test('一键排场：按每场上场的人防撞场、不连打，不分先后阶段；单打、双打能各用固定场地', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], sides = { red: names.slice(0, 4), blue: names.slice(4) };
  const list = E.autoBouts(sides, 'mixed', () => 3, 3).map((x, i) => Object.assign({ key: 'rb' + (i + 1) }, x));
  const d = { _id: 's', mode: 'redblue', type: 'single', status: 'drawn', date: '2026-12-26', startTime: '09:00', rules: RULES, entrants: names, sides, bouts: list, slots: {} };
  const r = AS.autoSchedule(d, [], {}, { startTime: '09:00', stepMins: 30, courts: ['1 号场', '2 号场', '3 号场'] });
  assert.deepStrictEqual([r.list.length, r.overflow, r.backToBack], [list.length, 0, 0]);
  const at = {};
  r.list.forEach((x) => { const b = list.find((y) => y.key === x.key); b.a.concat(b.b).forEach((n) => (at[n] = at[n] || []).push(x.time)); });
  Object.keys(at).forEach((n) => assert.strictEqual(new Set(at[n]).size, at[n].length, n + ' 同一时间排了两场'));
  const same = list.filter((x) => x.a.includes('a'));
  const hits = SC.slotConflicts(Object.assign({}, d, { slots: { [same[0].key]: { date: '', time: '09:00', court: '1 号场' } } }), [], {}, same[1].key, { date: '', time: '09:00', court: '2 号场' }, { stepMins: 30 });
  assert.ok(hits.length, '同一个人撞场要提示');
});

function load(file, deps, wx) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => deps[id] || createRequire(filename)(id), wx: wx || {}, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    getApp: () => ({ globalData: {} }), getCurrentPages: () => [], Page: (x) => { def = x; }, Component: (x) => { def = x; },
  });
  return def;
}
function newPage(db) {
  const toasts = [];
  const def = load('pkg-manage/draw-new/draw-new.js', { '../../utils/db': db || {}, '../utils/places': {} }, { setStorageSync() {}, showToast: (o) => toasts.push(o.title), showModal: (o) => toasts.push(o.content), setNavigationBarTitle() {}, navigateBack() {} });
  const p = Object.assign({}, def, { data: plain(def.data), setData(o) { Object.assign(this.data, plain(o)); } });
  Object.assign(p, { players: NAMES.concat(['Eve', 'Finn']), selected: [], seeds: [], tiers: {}, info: {}, date: '2026-12-13', toasts, rbSides: { red: [], blue: [] }, rbBouts: [], rbKind: 'double', rbTimes: 2, drawPoolTiers: {} });
  p.setData({ entry: 'pick', type: 'double', mode: 'groups', groupCount: 1, canPublish: true, title: '红蓝' });
  return p;
}

test('创建页：选红蓝对抗后不分单双打、不计积分，换回来还原；选满 4 人自动分队排场，点名字换队、加改删场次，换了队的场次要改好才能生成', async () => {
  let sent = null;
  const p = newPage({ addDraw: async (d) => { sent = d; return { id: 'n1' }; } });
  p.setData({ cupOn: true });
  p.setMode(tap({ v: 'redblue' }));
  assert.deepStrictEqual([p.data.mode, p.data.type, p.data.cupOn, p.prePair(), p.unitN()], ['redblue', 'single', false, false, 1]);
  p.setMode(tap({ v: 'groups' }));
  assert.deepStrictEqual([p.data.mode, p.data.type], ['groups', 'double']);
  p.setMode(tap({ v: 'redblue' }));
  assert.match(p.data.heroTop, /^红蓝对抗 · 邀请球友$/);
  NAMES.slice(0, 3).forEach((name) => p.togglePlayer(tap({ name })));
  assert.deepStrictEqual([p.data.canDraw, p.data.rb.show], [false, false]);
  p.togglePlayer(tap({ name: 'Dora' }));
  assert.deepStrictEqual([p.data.canDraw, p.data.rb.red.n, p.data.rb.blue.n, p.data.rb.bouts.length, p.data.rb.times], [true, 2, 2, 2, 2]);
  p.rbKindTap(tap({ times: 3 }));
  assert.deepStrictEqual([p.data.rb.bouts.length, p.data.rb.times], [3, 3]);
  p.rbKindTap(tap({ times: 1 }));
  assert.strictEqual(p.data.rb.bouts.length, 1);
  p.rbKindTap(tap({ v: 'mixed' }));
  assert.deepStrictEqual(p.data.rb.bouts.map((x) => x.type), ['双打', '单打', '单打']);
  assert.deepStrictEqual([p.data.rb.times, p.toasts.pop()], [2, '单双混合每人至少 2 场']);
  // 加一场单打
  p.rbOpen(tap({}));
  const red = p.data.rbSheet.red[0].name, blue = p.data.rbSheet.blue[0].name;
  p.rbSave({ detail: { a: [red], b: [blue] } });
  assert.deepStrictEqual([p.data.rb.bouts.length, p.data.rb.kind, p.data.rb.times], [4, '', 0]);
  // 换队：一人换过去 3 对 1 不行；再换一个回来，场次里的人对不上，标出来、不能生成
  p.rbSwap(tap({ n: red }));
  assert.ok(!p.data.canDraw && /最多差 1 人/.test(p.data.rb.info));
  p.rbSwap(tap({ n: blue }));
  assert.ok(!p.data.canDraw && /换了队/.test(p.data.rb.info) && p.data.rb.bouts[3].bad);
  p.rbOpen(tap({ i: 3 }));
  assert.deepStrictEqual([p.data.rbSheet.bout.a, p.data.rbSheet.bout.size], [[], 1]);
  p.rbRemove();
  assert.strictEqual(p.data.rb.bouts.length, 3);
  p.rbKindTap(tap({ v: 'double' }));
  assert.ok(p.data.canDraw, p.data.rb.info);
  await p.save();
  assert.deepStrictEqual([sent.mode, sent.status, sent.entrants.length, sent.bouts.length, sent.cup], ['redblue', 'drawn', 4, 2, undefined]);
  assert.strictEqual(E.redblueError(sent.entrants, sent.sides, sent.bouts), '');
});

test('重新分队：带出原来的分队、场次和编号；名单多了人补进人少的一队，手动排的场次不冲掉；模板有红蓝对抗预设', async () => {
  const sides = { red: RED, blue: BLUE }, bouts = BOUTS.map((x, i) => Object.assign({ key: 'rb' + (i + 1) }, x));
  const draw = { _id: 'r1', status: 'drawn', title: '红蓝', mode: 'redblue', type: 'single', rules: RULES, entrants: NAMES, sides, bouts, boutSeq: 5, drawVersion: 2, uidOf: uidMap(NAMES) };
  let sent = null;
  const p = newPage({ generateDraw: async (id, data, manual) => { sent = { id, data, manual }; } });
  p.drawId = 'r1';
  p.setData({ fromSignup: true, manualOnly: true });
  p.applySignups(draw, [], [], []);
  assert.deepStrictEqual([p.data.editingMatchups, p.data.canDraw, p.data.rb.bouts.length], [true, true, 3]);
  p.togglePlayer(tap({ name: 'Eve' }));
  assert.deepStrictEqual([p.data.rb.red.n, p.data.rb.blue.n, p.data.rb.bouts.length, p.data.rb.idle], [3, 2, 3, 'Eve 还没有场次']);
  p.togglePlayer(tap({ name: 'Eve' }));
  await p.save();
  assert.deepStrictEqual([sent.id, sent.manual, sent.data.boutSeq, sent.data.drawVersion, sent.data.bouts.map((x) => x.key)], ['r1', true, 5, 2, ['rb1', 'rb2', 'rb3']]);
  const t = TPL.BUILTINS.find((x) => x.mode === 'redblue');
  assert.match(TPL.describe(t), /^红蓝对抗 · 4 局制/);
  assert.deepStrictEqual([TPL.buildTemplate({ mode: 'redblue', type: 'double', cupOn: true, cupKind: 'weekly' })].map((x) => [x.type, x.cupOn]), [['single', false]]);
});

test('加一场弹层：选满人数再点别人换掉最早选的；换成单打只留 1 位；人数不够不保存；换了人没保存不去排时间', () => {
  const toasts = [], sent = [];
  const def = load('pkg-manage/components/bout-sheet/bout-sheet.js', {}, { showToast: (o) => toasts.push(o.title) });
  const side = (l) => l.map((name) => ({ name, lv: '' }));
  const c = Object.assign({ data: Object.assign(plain(def.data), { red: side(['Alice', 'Bob', 'Eve']), blue: side(BLUE), bout: null, busy: false }), setData(o) { Object.assign(this.data, plain(o)); }, triggerEvent: (n, d) => sent.push([n, d]) }, def.methods);
  def.lifetimes.attached.call(c);
  ['Alice', 'Bob', 'Eve'].forEach((n) => c.tap(tap({ side: 'a', n })));
  assert.deepStrictEqual(c.data.a, ['Bob', 'Eve']);
  c.save();
  assert.deepStrictEqual([toasts.pop(), sent.length], ['两队各选 2 位', 0]);
  c.setSize(tap({ v: 1 }));
  c.tap(tap({ side: 'b', n: 'Dora' }));
  c.save();
  assert.deepStrictEqual(plain(sent), [['save', { a: ['Bob'], b: ['Dora'] }]]);
  c.data.bout = { a: ['Alice'], b: ['Dora'] };
  c.openSlot();
  assert.deepStrictEqual([toasts.pop(), sent.length], ['换了人，请先保存', 1]);
  c.data.bout = { a: ['Bob'], b: ['Dora'] };
  c.openSlot();
  assert.strictEqual(sent.pop()[0], 'slot');
});

const doneDraw = () => ({
  _id: 'rb', title: '周末红蓝', mode: 'redblue', type: 'single', status: 'drawn', date: '2026-11-22', rules: RULES, entrants: NAMES, uidOf: uidMap(NAMES),
  sides: { red: RED, blue: BLUE }, bouts: BOUTS.map((x, i) => Object.assign({ key: 'rb' + (i + 1) }, x)), boutSeq: 3,
});
const rec = (key, a, b, winner, sets) => ({ _id: key, drawId: 'rb', drawKey: key, type: a.length === 2 ? 'double' : 'single', ea: E.teamLabel(a), eb: E.teamLabel(b), a, b, winner, sets, date: '2026-11-22', createdAt: 1 });
const RECS = [rec('rb1', RED, BLUE, 'a', [{ a: 4, b: 2 }]), rec('rb2', ['Alice'], ['Carl'], 'b', [{ a: 3, b: 4, tbA: 4, tbB: 7 }]), rec('rb3', ['Bob'], ['Dora'], 'b', [{ a: 0, b: 4 }])];

test('活动首页卡片：标签写「红蓝对抗」；打完写「红队胜 / 蓝队胜 / 红蓝打平」，不列全队名字，不写冠军', () => {
  const def = load('pages/draw/draw.js', { '../../utils/db': {} });
  const card = (matches) => {
    const p = Object.assign({}, def, { data: plain(def.data), setData(o) { Object.assign(this.data, o); } });
    Object.assign(p, { draws: [doneDraw()], matches, signups: [], myId: 'alice' });
    p.render();
    return p.list[0];
  };
  const c = card(RECS);
  assert.deepStrictEqual([plain(c.tags), c.sign.rb, !!c.sign.rbDraw, !!c.sign.champ], [['红蓝对抗'], '蓝队胜', false, false]);
  assert.strictEqual(card(RECS.slice(0, 2)).sign.rb, undefined, '没打完不写');
  assert.ok(/wx:elif="\{\{item\.sign\.rb\}\}"/.test(read('pages/draw/draw.wxml')));
});

test('活动详情：总比分卡（比分条、名单里本人高亮）；没有对阵表和「弃权」标签；每张场次卡只有一个「修改」，时间场地从弹层里进；加场改场只给发起人和管理员，录了分的不能改；不给登记退赛、补选积分', async () => {
  const calls = [];
  const def = load('pages/draw-view/draw-view.js', { '../../utils/db': { setBout: async (id, x) => { calls.push([id, x]); } }, '../../utils/cloud': {}, '../../utils/pick': {}, '../../utils/share-card': {} }, { showToast() {}, showModal: (o) => { if (o.success) o.success({ confirm: true }); } });
  const p = Object.assign({}, def, { data: Object.assign(plain(def.data), { myId: 'alice', matches: RECS.slice(0, 2), ready: true, canAddBout: true, genders: {} }), setData(o) { Object.assign(this.data, plain(o)); }, focusFixture() {}, load: async () => {} });
  Object.assign(slotKitOn(p, {}), { id: 'rb', d: doneDraw(), uidOf: uidMap(NAMES), gPlayers: [], allMatches: [] });
  p.renderSchedule();
  const rb = p.data.rb;
  assert.deepStrictEqual([rb.a, rb.b, rb.aw, rb.bw, rb.text], [1, 1, 33.3, 33.3, '还有 1 场']);
  assert.deepStrictEqual(rb.red.filter((x) => x.me).map((x) => x.name), ['Alice']);
  assert.strictEqual(p.data.tab, 'schedule');
  assert.deepStrictEqual(p.data.schedule.map((x) => x.stage).sort(), ['第 1 场 · 双打', '第 2 场 · 单打', '第 3 场 · 单打']);
  p.openBout(tap({ key: 'rb3' }));
  assert.deepStrictEqual([p.data.boutEdit.key, p.data.boutEdit.slot, p.data.boutEdit.red.length], ['rb3', '', 2], '不是发起人不能排时间');
  p.setData({ isOwner: true });
  p.openBout(tap({ key: 'rb3' }));
  assert.strictEqual(p.data.boutEdit.slot, '去安排');
  p.slotBout();
  assert.deepStrictEqual([p.data.boutEdit, p.data.slotEdit.key], [null, 'rb3']);
  p.setData({ slotEdit: null });
  p.openBout(tap({ key: 'rb3' }));
  await p.saveBout({ detail: bout(['Alice'], ['Dora']) });
  p.openBout(tap({}));
  await p.saveBout({ detail: bout(['Alice'], ['Dora']) });
  assert.deepStrictEqual(plain(calls), [['rb', { bout: bout(['Alice'], ['Dora']), key: 'rb3', drawVersion: 0 }], ['rb', { bout: bout(['Alice'], ['Dora']) }]]);
  p.setData({ canAddBout: false, boutEdit: null });
  p.openBout(tap({}));
  assert.strictEqual(p.data.boutEdit, null);
  const xml = read('pages/draw-view/draw-view.wxml'), js = read('pages/draw-view/draw-view.js');
  assert.ok(/wx:if="\{\{ready && canAddBout && !item\.done\}\}"[^>]*data-key="\{\{item\.key\}\}"/.test(xml));
  assert.ok(/wx:if="\{\{!isRb\}\}" class="seg sch-seg/.test(xml) && /!item\.done && !ended && !isRb\}\}"[^>]*planSlot/.test(xml));
  assert.ok(/canAddBout: canManage && !signing && !ended && E\.isRedblue\(d\)/.test(js));
  assert.ok(/const noWd = E\.isTeam\(this\.d\) \|\| E\.isRedblue\(this\.d\)/.test(js));
});

test('战果长图：大比分、两队名单、各场比分；没同意公开展示的写「球友」；单站战报也有总比分', () => {
  const nameOf = (n) => (n === 'Bob' || n === 'Dora' ? '球友' : n);
  const draw = (m) => {
    const texts = [], noop = () => {};
    const ctx = new Proxy({ measureText: (s) => ({ width: String(s || '').length * 14 }), fillText: (s) => texts.push(String(s)), createLinearGradient: () => ({ addColorStop: noop }) }, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
    return { h: DP.paint(ctx, m, '2026-11-22'), texts };
  };
  const full = DP.buildModel(doneDraw(), RECS, { nameOf }), sum = DP.buildModel(doneDraw(), RECS, { nameOf, mode: 'summary' });
  assert.deepStrictEqual([full.statusText, full.champion, full.rb.red.score, full.rb.blue.score, full.rb.text, full.rb.byGames], ['最终战果', '', 1, 2, '蓝队胜', false]);
  assert.deepStrictEqual(full.rb.matches.map((x) => x.label), ['第 1 场 · 双打', '第 2 场 · 单打', '第 3 场 · 单打']);
  assert.ok(!/Bob|Dora/.test(JSON.stringify([full, sum])), '名字都换掉了');
  const a = draw(full), b = draw(sum);
  assert.ok(['红队', '蓝队', '蓝队胜', '第 1 场 · 双打'].every((t) => a.texts.includes(t)), a.texts.join('|'));
  assert.ok(b.texts.includes('蓝队胜') && !b.texts.includes('第 1 场 · 双打'));
  assert.ok(a.h > b.h - 400 && a.h === DP.measureHeight(full));
  // 总分一样时写的是两队各赢了几局，叫「局数」，不叫「净胜局」
  Object.assign(full.rb, { byGames: true });
  assert.ok(draw(full).texts.includes(`蓝队胜 · 局数 ${full.rb.red.games}:${full.rb.blue.games}`));
  assert.ok(/`局数 \$\{r\.red\.games\}/.test(read('pages/draw-view/draw-view.js')));
});

test('加场、换人、删场只作废活动缓存，战绩和球员不用重新拉', async () => {
  const saved = global.wx, keep = {};
  const files = ['cloud', 'memo'].map((n) => require.resolve(path.join(__dirname, '../utils', n + '.js')));
  files.forEach((f) => { keep[f] = require.cache[f]; delete require.cache[f]; });
  global.wx = { cloud: { callFunction: async () => ({ result: { ok: true } }) } };
  try {
    const memo = require('../utils/memo'), cloud = require('../utils/cloud');
    memo.put('m', 'matches', [1], memo.epoch()); memo.put('d', 'draws', [2], memo.epoch());
    assert.deepStrictEqual([memo.peek('m'), memo.peek('d')], [[1], [2]]);
    await cloud.call('setBout', { drawId: 'd1' });
    assert.deepStrictEqual([memo.peek('m'), memo.peek('d')], [[1], undefined]);
  } finally {
    files.forEach((f) => { if (keep[f]) require.cache[f] = keep[f]; else delete require.cache[f]; });
    if (saved === undefined) delete global.wx; else global.wx = saved;
  }
});

test('四人轮转已删除：代码里没有残留', () => {
  ['utils/event.js', 'pkg-manage/utils/auto-slot.js', 'pages/draw/draw.js', 'pages/draw-view/draw-view.js', 'pages/draw-view/draw-view.wxml', 'pages/draw-view/draw-view.wxss', 'pkg-manage/draw-new/draw-new.js', 'pkg-manage/draw-new/draw-new.wxml',
    'pkg-manage/draw-new/draw-new.wxss', 'pkg-manage/utils/templates.js', 'pkg-tools/utils/draw-poster.js', 'cloudfunctions/tennis/index.js']
    .forEach((f) => assert.ok(!/isRot|rotation|\.rot-|四人轮换/.test(read(f)), f));
  assert.deepStrictEqual(Object.values(E.MODES), ['淘汰赛', '小组赛', '小组赛＋淘汰赛', '红蓝对抗']);
});

module.exports = T;
