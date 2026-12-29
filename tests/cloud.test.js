// 云函数 tennis 的权限与业务规则测试（在内存数据库里跑真实代码）
const assert = require('assert');
const createEnv = require('./mock-cloud');
const D = require('../utils/draw');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const no = (r, re) => { assert.strictEqual(r && r.ok, false, '应该被拒绝：' + JSON.stringify(r)); if (re) assert.match(r.error, re); return r; };

// 既有创建／发布用例明确授予本次调用管理员身份，不改变其他成员权限测试。
async function adminCall(env, uid, action, data) {
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = [old || '', uid].join(',');
  try { return await env.call(uid, action, data); }
  finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
}

function setup() {
  const env = createEnv();
  env.load();
  env.members([['alice', 'Alice'], ['bob', 'Bob'], ['eve', 'Eve'], ['owner', 'Owner'], ['carl', 'Carl']]);
  env.put('draws', { _id: 'd1', _openid: 'owner', title: 'T', status: 'signup', type: 'single', mode: 'bracket', size: 8 });
  env.put('draws', { _id: 'd2', _openid: 'owner', title: 'D', status: 'signup', type: 'double', mode: 'bracket', size: 4 });
  return env;
}

test('活动发布：只有云端配置的管理员可创建；伪造身份和旧活动所有者都不能绕过', async () => {
  const env = setup();
  const before = JSON.stringify(env.coll('draws'));
  const checks = env.textChecks.length;
  for (const uid of ['alice', 'owner']) {
    no(await env.call(uid, 'createDraw', { draw: { title: '越权发布', mode: 'bracket', size: 8 }, isAdmin: true, ownerId: 'admin', openid: 'admin' }), /管理员/);
    no(await env.call(uid, 'createDraw', { draw: { title: '直接生成', entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }] } }), /管理员/);
    no(await env.call(uid, 'generateDraw', { drawId: 'd1', draw: {} }), /管理员/);
    no(await env.call(uid, 'updateDrawInfo', { drawId: 'd1', info: { title: '修改公开名称' } }), /管理员/);
    no(await env.call(uid, 'data', { op: 'add', coll: 'draws', data: { title: '绕过网关' } }));
    no(await env.call(uid, 'data', { op: 'update', coll: 'draws', id: 'd1', data: { title: '绕过网关' } }));
  }
  assert.strictEqual(JSON.stringify(env.coll('draws')), before);
  assert.strictEqual(env.textChecks.length, checks, '在内容检测和任何写入之前拒绝越权发布');
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    const id = ok(await env.call('admin', 'createDraw', { draw: { title: '管理员活动', mode: 'bracket', size: 8 } })).id;
    assert.strictEqual(env.coll('draws')[id]._openid, 'admin');
    ok(await env.call('alice', 'drawDetail', { drawId: id }));
    ok(await env.call('alice', 'signUp', { drawId: id }));
    assert.strictEqual(ok(await env.call('alice', 'cancelSignup', { drawId: id })).removed, 1);
    // 权限撤销立即生效，不依赖前端缓存或以前创建过活动。
    delete process.env.ADMIN_OPENIDS;
    no(await env.call('admin', 'createDraw', { draw: { title: '已撤销管理员' } }));
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('报名中改规则：保留报名和搭档，扩大名额后候补递补，生成对阵后锁定', async () => {
  const env = setup();
  env.coll('draws').d2.size = 2;
  env.put('signups', { _id: 's1', drawId: 'd2', _openid: 'alice', name: 'Alice', partner: 'Bob', partnerId: 'bob' });
  env.put('signups', { _id: 's2', drawId: 'd2', _openid: 'carl', name: 'Carl', partner: 'Eve', partnerId: 'eve' });
  env.put('signups', { _id: 's3', drawId: 'd2', _openid: 'owner', name: 'Owner' });
  const E = require('../utils/event');
  const signups = Object.values(env.coll('signups'));
  assert.deepStrictEqual(E.waitingOf(signups, E.capacityOf(env.coll('draws').d2)), { s3: 1 });
  const before = JSON.stringify(signups);
  const args = { drawId: 'd2', settingsVersion: 0, settings: { mode: 'groups', groupCount: 1, limit: 6, type: 'single' } };
  no(await env.call('owner', 'updateDrawSettings', args), /管理员/);
  ok(await adminCall(env, 'carl', 'updateDrawSettings', args));
  const d = env.coll('draws').d2;
  assert.deepStrictEqual([d.mode, d.type, d.limit, d.settingsVersion], ['groups', 'double', 6, 1]);
  assert.deepStrictEqual(E.waitingOf(signups, E.capacityOf(d)), {});
  assert.strictEqual(JSON.stringify(Object.values(env.coll('signups'))), before);
  no(await adminCall(env, 'carl', 'updateDrawSettings', args), /已有更新/);
  const teams = { 'Alice / Bob': ['Alice', 'Bob'], 'Carl / Eve': ['Carl', 'Eve'] };
  const entrants = Object.keys(teams);
  const draw = { teams, entrants, groups: [{ members: entrants.map((name) => ({ name })) }] };
  no(await adminCall(env, 'owner', 'generateDraw', { drawId: 'd2', draw }), /已有更新/);
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: 'd2', draw: { ...draw, settingsVersion: 1 } }));
  assert.strictEqual(env.coll('draws').d2.status, 'drawn');
  no(await adminCall(env, 'carl', 'updateDrawSettings', { ...args, settingsVersion: 1 }), /对阵生成后/);

  env.coll('draws').d1.cup = { kind: 'weekly' };
  // 报名中改规则：周赛也能改成单淘汰 16 签或循环＋淘汰（和创建同一套校验），改成分组循环不行
  no(await adminCall(env, 'carl', 'updateDrawSettings', { drawId: 'd1', settingsVersion: 0, settings: { mode: 'groups', groupCount: 2 } }), /周赛要有决赛/);
  ok(await adminCall(env, 'carl', 'updateDrawSettings', { drawId: 'd1', settingsVersion: 0, settings: { mode: 'bracket', size: 16 } }));
  assert.deepStrictEqual([env.coll('draws').d1.size, env.coll('draws').d1.cup], [16, { kind: 'weekly' }]);
  ok(await adminCall(env, 'carl', 'updateDrawSettings', { drawId: 'd1', settingsVersion: 1, settings: { mode: 'groups_ko', groupCount: 2, advance: 2 } }));
  assert.strictEqual(env.coll('draws').d1.mode, 'groups_ko');
});

test('活动列表带报名行（signBrief）：只给报名中、没提前结束的活动，人数 / 名额 / 候补和详情同一套，前 4 位按报名先后、搭档跟在后面', async () => {
  const env = setup();
  env.coll('draws').d1.size = 1;
  ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
  ok(await env.call('bob', 'signUp', { drawId: 'd1' }));
  ok(await env.call('alice', 'signUp', { drawId: 'd2', partnerId: 'bob' }));
  ok(await env.call('carl', 'signUp', { drawId: 'd2', partnerId: 'eve' }));
  ok(await env.call('owner', 'signUp', { drawId: 'd2' }));
  env.put('draws', { _id: 'd3', _openid: 'owner', title: 'E', status: 'drawn', type: 'single', mode: 'bracket', size: 8 });
  env.put('draws', { _id: 'd4', _openid: 'owner', title: 'F', status: 'signup', type: 'single', mode: 'bracket', size: 8, endedAt: 1 });
  const by = Object.fromEntries(ok(await env.call('eve', 'data', { op: 'get', coll: 'draws' })).data.map((d) => [d._id, d.signBrief]));
  assert.deepStrictEqual(by.d1, { used: 1, cap: 1, waiting: 1, people: [{ u: 'alice', n: 'Alice' }, { u: 'bob', n: 'Bob' }] });
  assert.deepStrictEqual([by.d2.used, by.d2.cap, by.d2.waiting], [5, 8, 0]);
  assert.deepStrictEqual(by.d2.people.map((x) => x.u), ['alice', 'bob', 'carl', 'eve'], '最多 4 位，搭档跟在报名人后面');
  assert.strictEqual(by.d3, undefined, '已出对阵的不带');
  assert.strictEqual(by.d4, undefined, '提前结束的不带');
  assert.ok(!Object.keys(by.d2).some((k) => /signups|list|_id/.test(k)), '不下发报名记录本身');
});

test('管理员取消别人的报名：只在报名中，整条删（连同搭档）、递增名单版本、候补递补、留档', async () => {
  const env = setup();
  const drawId = 'd2';
  env.coll('draws').d2.size = 2;
  ok(await adminCall(env, 'admin', 'adminAddSignup', { drawId, playerId: 'alice', partnerId: 'bob' }));
  ok(await adminCall(env, 'admin', 'adminAddSignup', { drawId, playerId: 'carl', partnerId: 'eve' }));
  const [ab, ce] = Object.values(env.coll('signups')).map((s) => s._id);
  no(await env.call('eve', 'adminRemoveSignup', { drawId, signupIds: [ab] }), /管理员/);
  no(await adminCall(env, 'admin', 'adminRemoveSignup', { drawId, signupIds: [] }), /选择/);
  const v = env.coll('draws').d2.rosterVersion || 0;
  assert.strictEqual(ok(await adminCall(env, 'admin', 'adminRemoveSignup', { drawId, signupIds: [ab, 'nope'] })).removed, 1);
  assert.deepStrictEqual(Object.values(env.coll('signups')).map((s) => s._id), [ce]);
  assert.strictEqual(env.coll('draws').d2.rosterVersion, v + 1);
  const log = Object.values(env.coll('requests')).find((r) => r.type === 'adminRemoveSignup');
  assert.deepStrictEqual([log.by, log.byAdmin, log.removed.map((x) => [x.playerId, x.partnerId])], ['admin', true, [['alice', 'bob']]]);
  assert.strictEqual(ok(await adminCall(env, 'admin', 'adminRemoveSignup', { drawId, signupIds: [ab] })).removed, 0, '已删掉的跳过');
  ok(await adminCall(env, 'admin', 'adminAddSignup', { drawId, playerId: 'alice', partnerId: 'bob' })); // 删掉后可以重新报名
  env.coll('draws').d2.status = 'drawn';
  no(await adminCall(env, 'admin', 'adminRemoveSignup', { drawId, signupIds: [ce] }), /对阵表已经生成/);
});

test('管理员补录外部双打：代报名、调整对阵、为实际球员录分并计入水平分', async () => {
  const env = setup();
  env.coll('draws').d2.size = 2;
  const drawId = 'd2';
  const signup = { drawId, playerId: 'alice', partnerId: 'bob' };
  no(await env.call('eve', 'adminAddSignup', { ...signup, isAdmin: true }), /管理员/);
  no(await adminCall(env, 'admin', 'adminAddSignup', { ...signup, playerId: 'stranger' }), /正式成员/);
  ok(await adminCall(env, 'admin', 'adminAddSignup', signup));
  assert.strictEqual(ok(await adminCall(env, 'admin', 'adminAddSignup', signup)).already, true);
  no(await adminCall(env, 'admin', 'adminAddSignup', { ...signup, playerId: 'bob', partnerId: '' }), /已经/);
  ok(await adminCall(env, 'admin', 'adminAddSignup', { drawId, playerId: 'carl', partnerId: 'eve' }));
  assert.deepStrictEqual(Object.values(env.coll('signups')).map((s) => [s._openid, s.partnerId]), [['alice', 'bob'], ['carl', 'eve']]);
  const teams = { 'Alice / Bob': ['Alice', 'Bob'], 'Carl / Eve': ['Carl', 'Eve'] };
  const entrants = Object.keys(teams);
  const draw = { entrants, teams, lines: entrants.map((name) => ({ name })), rosterVersion: 2,
    uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' } };
  no(await env.call('eve', 'generateDraw', { drawId, draw, manual: true }), /管理员/);
  no(await adminCall(env, 'admin', 'generateDraw', { drawId, draw }), /发起人/);
  no(await adminCall(env, 'admin', 'generateDraw', { drawId, draw: { ...draw, rosterVersion: 1 }, manual: true }), /名单已有更新/);
  ok(await adminCall(env, 'admin', 'generateDraw', { drawId, draw, manual: true }));
  const key = require('../utils/event').scheduleOf(env.coll('draws').d2, []).find((f) => f.ready).key;
  env.coll('draws').d2.slots = { [key]: { date: '2026-11-22', time: '10:00' } };
  no(await adminCall(env, 'admin', 'adminAddSignup', { drawId, playerId: 'owner' }), /报名已截止/);
  const reordered = { ...draw, drawVersion: 1, lines: draw.lines.slice().reverse() };
  ok(await adminCall(env, 'admin', 'generateDraw', { drawId, draw: reordered, manual: true }));
  assert.deepStrictEqual(env.coll('draws').d2.lines, reordered.lines);
  assert.strictEqual(env.coll('draws').d2.slots[key].time, '10:00');
  const score = { drawId, key, date: '2026-11-22', sets: [{ a: 4, b: 2 }], drawVersion: 2 };
  no(await adminCall(env, 'admin', 'recordEventMatch', { ...score, drawVersion: 1 }), /对阵已更新/);
  const { matchId } = ok(await adminCall(env, 'admin', 'recordEventMatch', score));
  const record = env.coll('matches')[matchId];
  assert.deepStrictEqual([record.aIds, record.bIds, record.recordedBy, record.date], [['carl', 'eve'], ['alice', 'bob'], 'admin', score.date]);
  const { matches } = ok(await env.call('alice', 'dataset'));
  const ratings = require('../utils/rating').computeRatings(matches);
  assert.strictEqual(Object.keys(ratings.deltas[matchId]).length, 4);
  assert.ok(Object.values(ratings.deltas[matchId]).some((n) => n !== 0));
  no(await adminCall(env, 'admin', 'generateDraw', { drawId, draw: { ...reordered, drawVersion: 2 }, manual: true }), /录分/);
  assert.deepStrictEqual(Object.values(env.coll('requests')).map((r) => r.type),
    ['adminAddSignup', 'adminAddSignup', 'manualDraw', 'manualDraw', 'adminRecordEventMatch']);
});

test('已生成对阵未开打前重新分组与改签数（2026-12-14 方案 A）：4 组×3 人改 3 组×4 人、同步单淘汰空位并清空旧单场安排，拒绝非法结构与开打后改动', async () => {
  const env = setup();
  env.put('members', { _id: 'admin', status: 'active' });
  const names = Array.from({ length: 12 }, (_, i) => `P${i + 1}`);
  const uidOf = {};
  names.forEach((n, i) => {
    const uid = `u${i + 1}`;
    uidOf[n] = uid;
    env.put('members', { _id: uid, status: 'active' });
    env.put('players', { _id: `p_${uid}`, _openid: uid, name: n, self: true, gender: 'm', shown: true });
  });
  const baseRule = { setGames: 4, noAd: true, bestOf: 1 };
  const groups4 = D.makeGroups(names, names.slice(0, 4), 4);
  const drawId = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '混单周赛', date: '2026-12-19', mode: 'groups_ko', type: 'single', groupCount: 4, advance: 2,
      rules: { group: baseRule, ko: baseRule, rounds: {} }, cup: { kind: 'weekly', pointGroup: 'open' },
      entrants: names, seeds: names.slice(0, 4), groups: groups4, uidOf,
    },
  })).id;
  env.coll('draws')[drawId].slots = { 'g3-0-1': { date: '2026-12-19', time: '14:00' } };

  // 校验拒绝：组数和 groups 长度不一致、存在不足 2 人的组、非管理员
  const groups3 = D.makeGroups(names, names.slice(0, 3), 3);
  no(await env.call('u1', 'generateDraw', { drawId, draw: { entrants: names, groupCount: 3, advance: 2, groups: groups3, uidOf, drawVersion: 0 }, manual: true }), /管理员/);
  no(await adminCall(env, 'admin', 'generateDraw', { drawId, draw: { entrants: names, groupCount: 4, advance: 2, groups: groups3, uidOf, drawVersion: 0 }, manual: true }), /不一致/);
  no(await adminCall(env, 'admin', 'generateDraw', {
    drawId,
    draw: { entrants: names, groupCount: 3, advance: 2, groups: [{ members: [{ name: 'P1' }] }, { members: names.slice(1, 7).map((name) => ({ name })) }, { members: names.slice(7).map((name) => ({ name })) }], uidOf, drawVersion: 0 },
    manual: true,
  }), /至少需要 2/);

  // 非发起人管理员把 4 组×3 人改成 3 组×4 人并开启最佳第 3 名补上；尝试偷改 mode / rules 不会生效
  ok(await adminCall(env, 'admin', 'generateDraw', {
    drawId,
    draw: {
      entrants: names, seeds: names.slice(0, 3), groups: groups3, uidOf, drawVersion: 0,
      groupCount: 3, advance: 2, fillByes: true, mode: 'groups', rules: { group: { setGames: 6, noAd: false, bestOf: 3 } },
    },
    manual: true,
  }));
  const d1 = env.coll('draws')[drawId];
  assert.strictEqual(d1.groupCount, 3);
  assert.strictEqual(d1.groups.length, 3);
  assert.deepStrictEqual(d1.groups.map((g) => g.members.length), [4, 4, 4]);
  assert.strictEqual(d1.fillByes, true);
  assert.strictEqual(d1.mode, 'groups_ko', '活动形式保持锁定');
  assert.strictEqual(d1.rules.group.setGames, 4, '计分规则保持锁定');
  assert.deepStrictEqual(d1.slots, {}, '组数变化后旧单场时间安排清空');
  assert.strictEqual(d1.drawVersion, 1);
  const log = Object.values(env.coll('requests')).find((r) => r.type === 'manualDraw' && r.drawId === drawId);
  assert.deepStrictEqual(log.before, { groupCount: 4, advance: 2, fillByes: false });
  assert.deepStrictEqual(log.after, { groupCount: 3, advance: 2, fillByes: true });

  // 改回 4 组×3 人（单淘汰无空位）：fillByes 自动清除
  ok(await adminCall(env, 'admin', 'generateDraw', {
    drawId,
    draw: { entrants: names, seeds: names.slice(0, 4), groups: groups4, uidOf, drawVersion: 1, groupCount: 4, advance: 2, fillByes: true },
    manual: true,
  }));
  assert.strictEqual(env.coll('draws')[drawId].groupCount, 4);
  assert.ok(!('fillByes' in env.coll('draws')[drawId]), '无空位时 fillByes 自动移除');

  // 单淘汰活动：8 签扩容成 16 签（新增 2 人变 10 人），校验签数与 lines 一致，清空旧 slots
  const brId = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '单淘汰', date: '2026-12-19', mode: 'bracket', type: 'single', size: 8,
      rules: { ko: baseRule, rounds: {} }, entrants: names.slice(0, 8), seeds: [], lines: D.makeBracket(names.slice(0, 8), [], 8), uidOf,
    },
  })).id;
  env.coll('draws')[brId].slots = { '0-0': { date: '2026-12-19', time: '10:00' } };
  const ten = names.slice(0, 10);
  no(await adminCall(env, 'admin', 'generateDraw', { drawId: brId, draw: { entrants: ten, size: 8, lines: D.makeBracket(ten, [], 16), uidOf, drawVersion: 0 }, manual: true }), /超过了 8 签/);
  no(await adminCall(env, 'admin', 'generateDraw', { drawId: brId, draw: { entrants: names.slice(0, 8), size: 16, lines: D.makeBracket(names.slice(0, 8), [], 8), uidOf, drawVersion: 0 }, manual: true }), /不一致/);
  ok(await adminCall(env, 'admin', 'generateDraw', { drawId: brId, draw: { entrants: ten, size: 16, lines: D.makeBracket(ten, [], 16), uidOf, drawVersion: 0 }, manual: true }));
  assert.strictEqual(env.coll('draws')[brId].size, 16);
  assert.strictEqual(env.coll('draws')[brId].lines.length, 16);
  assert.deepStrictEqual(env.coll('draws')[brId].slots, {});
});

test('日常比赛录入已停用（2026-12-08）：网关不能新增（管理员也不行）；以前录的照常计入；参加者不能改、不能撤销、不能申请修改，只有管理员能更正、撤销', async () => {
  const env = setup();
  env.put('members', { _id: 'admin', status: 'active' });
  const payload = { op: 'add', coll: 'matches', data: { type: 'single', date: '2026-11-01', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], sets: [{ a: 4, b: 2 }] } };
  no(await env.call('alice', 'data', payload), /停用/);
  no(await adminCall(env, 'alice', 'data', payload), /停用/);
  no(await env.call('stranger', 'data', payload));
  assert.strictEqual(Object.keys(env.coll('matches')).length, 0);
  assert.strictEqual((await env.call('alice', 'editMatchScore', { matchId: 'x', sets: [{ a: 1, b: 4 }] })).error, '未知操作');
  // 以前录的：照常计入；参加者只能看
  const id = ok(await daily(env, 'alice', 'bob'))._id;
  assert.ok(ok(await env.call('bob', 'dataset')).matches.some((m) => m._id === id));
  for (const uid of ['alice', 'bob']) {
    const st = ok(await env.call(uid, 'matchState', { matchId: id }));
    assert.deepStrictEqual([st.daily, 'canEdit' in st, st.canRequestChange, st.canAdminFix, !!st.canAdminRevoke], [true, false, false, false, false]);
    no(await env.call(uid, 'revokeMatch', { matchId: id }), /管理员/);
    no(await env.call(uid, 'requestScoreChange', { matchId: id, sets: [{ a: 1, b: 4 }], reason: '比分录反了' }), /管理员更正/);
  }
  ok(await env.call('bob', 'confirmResult', { matchId: id })); // 以前确认过（锁定）的也一样
  assert.strictEqual(ok(await env.call('bob', 'matchState', { matchId: id })).canRequestChange, false);
  no(await env.call('bob', 'requestScoreChange', { matchId: id, sets: [{ a: 1, b: 4 }], reason: '比分录反了' }), /管理员更正/);
  // 管理员：能更正、能撤销，都留档
  ok(await adminCall(env, 'admin', 'adminFixScore', { matchId: id, sets: [{ a: 1, b: 4 }] }));
  assert.strictEqual(env.coll('matches')[id].winner, 'b');
  assert.strictEqual(ok(await adminCall(env, 'admin', 'revokeMatch', { matchId: id })).removed, 1);
  assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'revoke' && x.matchId === id && x.byAdmin && x.by === 'admin'));
  assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'adminScore' && x.matchId === id));
});

test('被移除的成员：照样能用，但球员资料带 left（选人的地方不列出），选人建活动拒绝；历史名字照常', async () => {
  const env = setup();
  const D = require('../utils/draw');
  ok(await daily(env, 'alice', 'bob', { a: ['Alice'], b: ['Bob'] })); // 以前录的比赛
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    ok(await env.call('admin', 'removeMember', { uid: 'bob', reason: '长期不参加活动' }));
    const ds = ok(await env.call('alice', 'dataset', {}));
    assert.strictEqual(ds.players.find((p) => p.name === 'Bob').left, true);
    assert.ok(!ds.players.find((p) => p.name === 'Carl').left);
    assert.ok(ds.matches.some((m) => m.b[0] === 'Bob')); // 历史比赛照常
    // 分页读取（网关）和 dataset 一样带 left
    const page = ok(await env.call('alice', 'data', { op: 'get', coll: 'players', limit: 100 })).data;
    assert.strictEqual(page.find((p) => p.name === 'Bob').left, true);
    assert.ok(!page.find((p) => p.name === 'Carl').left);
    // 选人建活动：带上 TA 拒绝，去掉就行
    const make = (ents) => env.call('admin', 'createDraw', { draw: { title: '选人', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4), uidOf: Object.fromEntries(ents.map((n) => [n, n.toLowerCase()])) } });
    no(await make(['Alice', 'Bob', 'Carl', 'Eve']), /「Bob」已不是正式成员/);
    ok(await make(['Alice', 'Carl', 'Eve', 'Owner']));
    // 被移除的人照样能打开小程序、查状态（12-17 起不拦人），但不会自己登记回名单；
    //   管理员「恢复为成员」后标记消失，原来的资料和战绩接上，又能选、能记
    assert.strictEqual(ok(await env.call('bob', 'memberStatus')).status, 'active');
    assert.strictEqual(env.coll('members').bob.status, 'removed');
    assert.strictEqual(ok(await env.call('alice', 'dataset', {})).players.find((p) => p.name === 'Bob').left, true);
    ok(await env.call('admin', 'reviewMember', { uid: 'bob', approve: true }));
    const back = ok(await env.call('alice', 'dataset', {}));
    assert.ok(!back.players.find((p) => p.name === 'Bob').left);
    assert.strictEqual(back.players.filter((p) => p.name === 'Bob').length, 1);
    ok(await make(['Alice', 'Bob', 'Carl', 'Eve']));
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('报名：网关不能直接写 signups', async () => {
  const env = setup();
  no(await env.call('eve', 'data', { op: 'add', coll: 'signups', data: { drawId: 'd1', name: 'Alice' } }));
});
test('报名：参赛名取本人资料，重复提交只有一条', async () => {
  const env = setup();
  ok(await env.call('alice', 'signUp', { drawId: 'd1', name: 'Hacker' }));
  const r = ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
  assert.ok(r.already);
  const su = Object.values(env.coll('signups'));
  assert.strictEqual(su.length, 1);
  assert.strictEqual(su[0].name, 'Alice');
  assert.strictEqual(su[0]._openid, 'alice');
});
test('报名：昵称和别人重复时拒绝（即使资料被绕过前端改过）', async () => {
  const env = setup();
  ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
  env.coll('players').p_eve.name = 'Alice';
  no(await env.call('eve', 'signUp', { drawId: 'd1' }), /重复/);
});
test('报名：搭档按 ID 校验（名字取搭档资料、非成员 / 已报名拒绝）', async () => {
  const env = setup();
  ok(await env.call('eve', 'signUp', { drawId: 'd2', partnerId: 'bob' }));
  assert.strictEqual(Object.values(env.coll('signups')).find((s) => s.drawId === 'd2').partner, 'Bob');
  no(await env.call('alice', 'signUp', { drawId: 'd2', partnerId: 'nobody' }), /正式成员/);
  no(await env.call('alice', 'signUp', { drawId: 'd2', partnerId: 'bob' }), /已经报名/);
  no(await env.call('bob', 'cancelSignup', { drawId: 'd2' }), /搭档/);
  assert.strictEqual(ok(await env.call('eve', 'cancelSignup', { drawId: 'd2' })).removed, 1);
});
test('报名：签表生成后不能报名也不能直接取消', async () => {
  const env = setup();
  ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
  env.coll('draws').d1.status = 'drawn';
  no(await env.call('alice', 'cancelSignup', { drawId: 'd1' }), /退赛/);
  no(await env.call('bob', 'signUp', { drawId: 'd1' }), /截止/);
});

/* ---------- 撤销 ---------- */
// 以前录的日常比赛（录入已停用，2026-12-08）：直接放进内存库，字段和当时网关写入的一样
let dailySeq = 0;
const daily = async (env, uid, opp, extra) => {
  const _id = 'dm' + (++dailySeq);
  env.put('matches', Object.assign({ _id, _openid: uid, type: 'single', date: '2026-11-01', bestOf: 1, setGames: 4, noAd: true, a: ['N'], b: ['M'], aIds: [uid], bIds: [opp], winner: 'a', setsWon: { a: 1, b: 0 }, sets: [{ a: 4, b: 2 }], createdAt: Date.now() }, extra));
  return { ok: true, _id };
};
// 以前提交、还没处理的日常比赛改分申请（现在不能新提交了）
const legacyRequest = (env, id, extra) => env.put('requests', Object.assign({ _id: 'sc_' + id, type: 'score', matchId: id, status: 'pending', requesterId: 'bob', requesterSide: 'b', reason: '比分录反了',
  from: { sets: [{ a: 4, b: 2 }], winner: 'a' }, to: { sets: [{ a: 4, b: 1 }], winner: 'a', setsWon: { a: 1, b: 0 } }, createdAt: 1 }, extra));
test('撤销：网关不能直接改 / 删比赛', async () => {
  const env = setup();
  const id = ok(await daily(env, 'alice', 'bob'))._id;
  no(await env.call('alice', 'data', { op: 'remove', coll: 'matches', id }));
  no(await env.call('alice', 'data', { op: 'update', coll: 'matches', id, data: { winner: 'b' } }));
});
test('撤销：活动已删除时只有管理员能撤销它的比赛（管理员能撤销任何一场），发起人、录入人不行', async () => {
  const env = setup();
  env.coll('draws').d1.status = 'drawn';
  env.put('signups', { _id: 'sa', _openid: 'alice', drawId: 'd1', name: 'Alice' });
  env.put('signups', { _id: 'sb', _openid: 'bob', drawId: 'd1', name: 'Bob' });
  env.put('matches', { _id: 'ev1', drawId: 'd1', drawKey: 'k1-0', a: ['Alice'], b: ['Bob'], winner: 'a', sets: [{ a: 4, b: 2 }], outcome: 'normal', recordedBy: 'alice', createdAt: 1 });
  ok(await adminCall(env, 'admin', 'removeDraw', { drawId: 'd1', reason: '活动取消' }));
  no(await env.call('alice', 'revokeMatch', { matchId: 'ev1' }), /已删除/);
  no(await env.call('owner', 'revokeMatch', { matchId: 'ev1' }), /已删除/);
  assert.ok(env.coll('matches').ev1);
  assert.strictEqual(ok(await adminCall(env, 'admin', 'revokeMatch', { matchId: 'ev1' })).removed, 1);
  assert.ok(!env.coll('matches').ev1, '管理员撤销成功');
  assert.ok(env.coll('draws').d1.deleted, '活动仍是删除状态');
});
test('撤销：已确认的活动比分只有发起人能撤销，必须填原因', async () => {
  const env = setup();
  env.coll('draws').d1.status = 'drawn';
  env.put('signups', { _id: 'sa', _openid: 'alice', drawId: 'd1', name: 'Alice' });
  env.put('signups', { _id: 'sb', _openid: 'bob', drawId: 'd1', name: 'Bob' });
  env.put('matches', { _id: 'ev1', drawId: 'd1', drawKey: 'k1-0', a: ['Alice'], b: ['Bob'], winner: 'a', sets: [{ a: 4, b: 2 }], outcome: 'normal', recordedBy: 'alice', createdAt: 1 });
  assert.ok(ok(await env.call('bob', 'confirmResult', { matchId: 'ev1' })).confirmed);
  no(await env.call('alice', 'revokeMatch', { matchId: 'ev1' }), /申请修改比分/);
  assert.ok(ok(await env.call('owner', 'revokeMatch', { matchId: 'ev1' })).needReason);
  assert.ok(env.coll('matches').ev1);
  ok(await env.call('owner', 'revokeMatch', { matchId: 'ev1', reason: '录错了场次', confirmImpact: true }));
  assert.ok(!env.coll('matches').ev1);
  assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'revoke' && x.reason === '录错了场次'));
});

test('发起人 / 管理员录的分（不是这场的球员）录完直接锁定：两方显示「发起人录入 / 管理员录入」，球员不能再确认或直接改，只能申请修改；发起人自己还能直接改；球员录的照旧等对方确认（2026-12-09）', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
    env.put('draws', { _id: 'd6', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) });
    ents.forEach((n) => env.put('signups', { _id: 's6_' + n, _openid: n.toLowerCase(), drawId: 'd6', name: n }));
    const E = require('../utils/event');
    const sch = () => E.scheduleOf(Object.assign({}, env.coll('draws').d6), Object.values(env.coll('matches')).filter((x) => x.drawId === 'd6'));
    const [s1, s2] = sch().filter((x) => x.ready);
    const uidOf = (n) => n.toLowerCase();
    // 发起人录第一场半决赛
    const id1 = ok(await env.call('owner', 'recordEventMatch', { drawId: 'd6', key: s1.key, sets: [{ a: 4, b: 1 }] })).matchId;
    const pa = uidOf(s1.aMembers[0]), pb = uidOf(s1.bMembers[0]);
    const st1 = ok(await env.call(pb, 'matchState', { matchId: id1 }));
    assert.ok(st1.confirmed && !st1.canConfirm && st1.canRequestChange, '直接锁定：没有确认按钮，可以申请修改');
    assert.deepStrictEqual([st1.sides.a, st1.sides.b], ['发起人录入', '发起人录入']);
    no(await env.call(pb, 'confirmResult', { matchId: id1 }));
    no(await env.call(pa, 'recordEventMatch', { drawId: 'd6', key: s1.key, sets: [{ a: 4, b: 2 }] }), /申请修改比分/);
    // 发起人自己录的、只因为是发起人录入才锁定：发起人还能直接改，改完照样锁定
    const id1b = ok(await env.call('owner', 'recordEventMatch', { drawId: 'd6', key: s1.key, sets: [{ a: 4, b: 2 }] })).matchId;
    assert.ok(ok(await env.call(pa, 'matchState', { matchId: id1b })).confirmed);
    ok(await env.call(pa, 'requestScoreChange', { matchId: id1b, sets: [{ a: 4, b: 3, tbA: 7, tbB: 5 }], reason: E.REASONS.score[0] }));
    // 管理员（不是发起人、也不在这场）代录第二场半决赛：一样直接锁定
    const id2 = ok(await env.call('admin', 'recordEventMatch', { drawId: 'd6', key: s2.key, sets: [{ a: 1, b: 4 }] })).matchId;
    const st2 = ok(await env.call(uidOf(s2.aMembers[0]), 'matchState', { matchId: id2 }));
    assert.ok(st2.confirmed && !st2.canConfirm);
    assert.deepStrictEqual([st2.sides.a, st2.sides.b], ['管理员录入', '管理员录入']);
    // 球员自己录的最后一轮：照旧录入方算确认，等对方确认才锁定
    const fin = sch().find((x) => x.ready && !x.done);
    const fa = uidOf(fin.aMembers[0]), fb = uidOf(fin.bMembers[0]);
    const id3 = ok(await env.call(fa, 'recordEventMatch', { drawId: 'd6', key: fin.key, sets: [{ a: 4, b: 0 }] })).matchId;
    const st3 = ok(await env.call(fb, 'matchState', { matchId: id3 }));
    assert.ok(!st3.confirmed && st3.canConfirm);
    assert.deepStrictEqual([st3.sides.a, st3.sides.b], ['录入', '']);
    assert.ok(ok(await env.call(fb, 'confirmResult', { matchId: id3 })).confirmed);
  } finally { process.env.ADMIN_OPENIDS = old; }
});

test('管理员更正比分：日常和活动比赛都能改，不用填原因，直接生效并留档；非管理员拒绝', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    const id = ok(await daily(env, 'alice', 'bob'))._id;
    assert.ok(ok(await env.call('bob', 'confirmResult', { matchId: id })).confirmed);
    legacyRequest(env, id);
    const fix = { matchId: id, sets: [{ a: 2, b: 4 }] };
    no(await env.call('alice', 'adminFixScore', fix), /管理员/);
    no(await env.call('admin', 'adminFixScore', { matchId: id, sets: [{ a: 4, b: 2 }] }), /一样/);
    no(await env.call('admin', 'adminFixScore', { matchId: id, sets: [{ a: 9, b: 9 }] }));
    assert.ok(ok(await env.call('admin', 'matchState', { matchId: id })).canAdminFix);
    assert.ok(!ok(await env.call('alice', 'matchState', { matchId: id })).canAdminFix);
    ok(await env.call('admin', 'adminFixScore', fix)); // 不填原因
    const m = env.coll('matches')[id];
    assert.strictEqual(m.winner, 'b');
    assert.deepStrictEqual([m.sets[0].a, m.sets[0].b], [2, 4]);
    // 直接生效：双方都算确认（锁定）；原来的改分申请失效；留档
    const st = ok(await env.call('alice', 'matchState', { matchId: id, detail: true }));
    assert.ok(st.confirmed && st.status === 'official' && !st.canEdit && !st.request);
    assert.strictEqual(st.sides.b, '管理员更正');
    assert.strictEqual(env.coll('requests')['sc_' + id].status, 'stale');
    const log = Object.values(env.coll('requests')).find((x) => x.type === 'adminScore');
    assert.ok(log.byAdmin && log.by === 'admin' && log.from.winner === 'a' && log.to.winner === 'b');
    no(await env.call('alice', 'revokeMatch', { matchId: id }), /管理员/);
    // 比赛记录里伪造 lastChange 不算锁定（只认 verified 里云函数写的标记）
    const id2 = ok(await daily(env, 'alice', 'bob', { sets: [{ a: 4, b: 0 }], lastChange: { how: 'admin' } }))._id;
    assert.ok(!ok(await env.call('bob', 'matchState', { matchId: id2 })).confirmed);

    // 活动比赛：4 人签表，半决赛和决赛都录了；更正半决赛会推翻决赛
    const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
    env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) });
    ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
    const E = require('../utils/event');
    const sch = () => E.scheduleOf(Object.assign({}, env.coll('draws').d5), Object.values(env.coll('matches')).filter((x) => x.drawId === 'd5'));
    const semi = sch().find((x) => x.ready && x.aMembers.concat(x.bMembers).indexOf('Alice') >= 0);
    const other = sch().find((x) => x.ready && x.key !== semi.key);
    const aSide = semi.aMembers[0] === 'Alice';
    const sid = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd5', key: semi.key, sets: [aSide ? { a: 4, b: 1 } : { a: 1, b: 4 }] })).matchId; // Alice 胜
    assert.ok(ok(await env.call('admin', 'matchState', { matchId: sid })).canAdminFix);
    no(await env.call('alice', 'adminFixScore', { matchId: sid, sets: [{ a: 4, b: 2 }] }), /管理员/);
    // 不改变胜者：直接生效
    ok(await env.call('admin', 'adminFixScore', { matchId: sid, sets: [aSide ? { a: 4, b: 2 } : { a: 2, b: 4 }] }));
    const es = ok(await env.call('alice', 'matchState', { matchId: sid }));
    assert.ok(es.confirmed && es.sides[aSide ? 'b' : 'a'] === '管理员更正'); // 录入的一方仍显示录入方
    no(await env.call('alice', 'recordEventMatch', { drawId: 'd5', key: semi.key, sets: [{ a: 4, b: 0 }] }), /申请修改比分/);
    // 录完另一场半决赛和决赛后，改变半决赛胜者：先返回影响，确认后决赛作废
    ok(await env.call(other.aMembers[0].toLowerCase(), 'recordEventMatch', { drawId: 'd5', key: other.key, sets: [{ a: 4, b: 0 }] }));
    const fin = sch().find((x) => x.ready && x.key !== semi.key && x.key !== other.key);
    const fid = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd5', key: fin.key, sets: [{ a: 4, b: 3, tbA: 7, tbB: 5 }] })).matchId;
    const flip = { matchId: sid, sets: [aSide ? { a: 1, b: 4 } : { a: 4, b: 1 }] };
    const need = ok(await env.call('admin', 'adminFixScore', flip));
    assert.ok(need.needConfirm && need.impact.length === 1 && env.coll('matches')[fid]);
    const done = ok(await env.call('admin', 'adminFixScore', Object.assign({ confirmImpact: true }, flip)));
    assert.strictEqual(done.voided.length, 1);
    assert.ok(!env.coll('matches')[fid]);
    assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'adminScore' && x.drawId === 'd5' && x.voided.length === 1));
    // 其他活动权限不变：管理员不能判弃权
    no(await env.call('admin', 'resolveFixture', { drawId: 'd5', key: other.key, kind: 'walkover', loser: 'a', reason: '受伤' }), /发起人/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('管理员更正比分：拒绝冒充身份、弃权退赛和无效活动旧记录', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    const id = ok(await daily(env, 'alice', 'bob'))._id;
    const fix = { matchId: id, sets: [{ a: 1, b: 4 }] };
    no(await env.call('eve', 'adminFixScore', Object.assign({}, fix, { uid: 'admin', openid: 'admin', userInfo: { openId: 'admin' } })), /管理员/);
    no(await env.call('outsider', 'adminFixScore', fix), /管理员/);
    for (const outcome of ['walkover', 'retired', 'cancelled']) {
      env.coll('matches')[id].outcome = outcome;
      no(await env.call('admin', 'adminFixScore', fix), /弃权|退赛|取消/);
      assert.strictEqual(env.coll('matches')[id].winner, 'a');
    }
    env.put('matches', { _id: 'fakeEvent', _openid: 'alice', drawId: 'd1', drawKey: 'k1-0', a: ['Alice'], b: ['Bob'], winner: 'a', sets: [{ a: 4, b: 2 }] });
    no(await env.call('admin', 'adminFixScore', { matchId: 'fakeEvent', sets: [{ a: 1, b: 4 }] }), /不予认可/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('管理员撤销：任何一场都能撤销，不用填原因，留档；活动比赛影响后续场次时先确认', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    // 已锁定、带待处理改分申请的以前的日常比赛
    const id = ok(await daily(env, 'alice', 'bob'))._id;
    ok(await env.call('bob', 'confirmResult', { matchId: id }));
    legacyRequest(env, id);
    no(await env.call('eve', 'revokeMatch', { matchId: id }));
    assert.ok(ok(await env.call('admin', 'matchState', { matchId: id })).canAdminRevoke);
    assert.ok(!ok(await env.call('alice', 'matchState', { matchId: id })).canAdminRevoke);
    assert.strictEqual(ok(await env.call('admin', 'revokeMatch', { matchId: id })).removed, 1);
    assert.ok(!env.coll('matches')[id]);
    assert.strictEqual(env.coll('requests')['sc_' + id].status, 'stale');
    assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'revoke' && x.matchId === id && x.byAdmin && x.by === 'admin'));
    // 活动比赛：撤销半决赛会推翻决赛
    const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
    env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) });
    ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
    const E = require('../utils/event');
    const sch = () => E.scheduleOf(Object.assign({}, env.coll('draws').d5), Object.values(env.coll('matches')).filter((x) => x.drawId === 'd5'));
    const [s1, s2] = sch().filter((x) => x.ready);
    const sid = ok(await env.call(s1.aMembers[0].toLowerCase(), 'recordEventMatch', { drawId: 'd5', key: s1.key, sets: [{ a: 4, b: 1 }] })).matchId;
    ok(await env.call(s2.aMembers[0].toLowerCase(), 'recordEventMatch', { drawId: 'd5', key: s2.key, sets: [{ a: 4, b: 0 }] }));
    const fin = sch().find((x) => x.ready && x.key !== s1.key && x.key !== s2.key);
    const fid = ok(await env.call(fin.aMembers[0].toLowerCase(), 'recordEventMatch', { drawId: 'd5', key: fin.key, sets: [{ a: 4, b: 2 }] })).matchId;
    const need = ok(await env.call('admin', 'revokeMatch', { matchId: sid }));
    assert.ok(need.needConfirm && need.impact.length === 1 && env.coll('matches')[sid] && env.coll('matches')[fid]);
    const done = ok(await env.call('admin', 'revokeMatch', { matchId: sid, confirmImpact: true }));
    assert.strictEqual(done.voided.length, 1);
    assert.ok(!env.coll('matches')[sid] && !env.coll('matches')[fid]);
    // 发起人判的弃权也能撤销（没有后续影响：直接撤销）
    const wid = ok(await env.call('owner', 'resolveFixture', { drawId: 'd5', key: s1.key, kind: 'walkover', loser: 'a', reason: '未到场' })).matchId;
    assert.ok(ok(await env.call('admin', 'matchState', { matchId: wid })).canAdminRevoke);
    ok(await env.call('admin', 'revokeMatch', { matchId: wid }));
    assert.ok(!env.coll('matches')[wid]);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('成员管理：一键清空「已移除」只是收起（不删记录、仍不在名单里）；恢复为成员后再被移除重新显示', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('members', { _id: 'r1', status: 'removed', name: '移除的', reason: '长期不参加活动' });
    env.put('members', { _id: 'bob2', status: 'removed', name: '走了' });
    env.put('players', { _id: 'p_r1', _openid: 'r1', self: true, name: '移除的' }); // 有本人资料
    no(await env.call('alice', 'clearMemberHistory', {}), /管理员/);
    assert.strictEqual(ok(await env.call('admin', 'listMembers')).others.length, 2);
    assert.strictEqual(ok(await env.call('admin', 'clearMemberHistory', {})).cleared, 2);
    const d = ok(await env.call('admin', 'listMembers'));
    assert.strictEqual(d.others.length, 0, '收起后不显示');
    assert.strictEqual(env.coll('members').r1.status, 'removed', '记录还在、仍然不是成员');
    ok(await env.call('r1', 'memberStatus'));
    assert.strictEqual(env.coll('members').r1.status, 'removed', '打开小程序也不会自己登记回名单');
    assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'adminClearMembers' && x.count === 2));
    assert.strictEqual(ok(await env.call('admin', 'clearMemberHistory', {})).cleared, 0, '再点一次没有可清的');
    // 恢复为成员后再移除：重新显示
    ok(await env.call('admin', 'reviewMember', { uid: 'r1', approve: true }));
    assert.ok(ok(await env.call('admin', 'listMembers')).active.some((x) => x.uid === 'r1'));
    ok(await env.call('admin', 'removeMember', { uid: 'r1', reason: '长期不参加活动' }));
    assert.deepStrictEqual(ok(await env.call('admin', 'listMembers')).others.map((x) => x.uid), ['r1']);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});
test('成员管理：还没设置资料的正式成员，管理员选性别时用 TA 加入时的昵称替 TA 建好资料（不替 TA 选公开展示），留档；TA 之后改的是同一份', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('members', { _id: 'jie', status: 'active', name: '杰娃儿', source: 'apply' });
    env.put('members', { _id: 'dup', status: 'active', name: 'Alice' }); // 加入时的昵称和别人重复
    env.put('members', { _id: 'gone', status: 'removed', name: '走了' });
    no(await env.call('admin', 'setMemberGender', { uid: 'dup', gender: 'f' }), /已经被其他球友使用/);
    no(await env.call('admin', 'setMemberGender', { uid: 'gone', gender: 'f' }), /正式成员/);
    const r = ok(await env.call('admin', 'setMemberGender', { uid: 'jie', gender: 'm' }));
    assert.strictEqual(r.created, true);
    const mine = Object.values(env.coll('players')).filter((p) => p._openid === 'jie' && p.self);
    assert.strictEqual(mine.length, 1);
    assert.deepStrictEqual([mine[0].name, mine[0].gender, mine[0].shown, mine[0].level], ['杰娃儿', 'm', undefined, null], '不替 TA 选公开展示授权');
    assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'adminProfile' && x.target === 'jie' && x.by === 'admin' && x.gender === 'm'));
    const row = ok(await env.call('admin', 'listMembers')).active.find((x) => x.uid === 'jie');
    assert.deepStrictEqual([row.nickname, row.gender], ['杰娃儿', 'm']);
    const st = ok(await env.call('jie', 'memberStatus'));
    assert.deepStrictEqual([st.hasProfile, st.shown], [true, null], 'TA 下次打开照常询问公开展示');
    // 加入时间：成为正式成员的时间，没有就用申请时间，再没有用建资料的时间（管理员没有成员记录）
    assert.strictEqual(st.joinedAt, Object.values(env.coll('players')).find((p) => p._openid === 'jie').createdAt);
    env.put('members', { _id: 'jie', status: 'active', name: '杰娃儿', appliedAt: 5, decidedAt: 9 });
    assert.strictEqual(ok(await env.call('jie', 'memberStatus')).joinedAt, 9);
    // 再点一次 / 改性别：改的是这一份，不会多建
    ok(await env.call('admin', 'setMemberGender', { uid: 'jie', gender: 'f' }));
    ok(await env.call('jie', 'saveProfile', { name: '杰娃', gender: 'm' }));
    const after = Object.values(env.coll('players')).filter((p) => p._openid === 'jie' && p.self);
    assert.deepStrictEqual(after.map((p) => [p.name, p.gender]), [['杰娃', 'm']]);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('成员管理：管理员可以替成员补选性别（只改性别、留档）；成员列表带性别', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('members', { _id: 'ghost', status: 'active' }); // 还没设置资料，加入时也没留下昵称
    no(await env.call('alice', 'setMemberGender', { uid: 'bob', gender: 'm' }), /管理员/);
    no(await env.call('admin', 'setMemberGender', { uid: 'bob', gender: '' }), /男或女/);
    no(await env.call('admin', 'setMemberGender', { uid: 'ghost', gender: 'm' }), /没有留下可用的昵称/);
    ok(await env.call('admin', 'setMemberGender', { uid: 'bob', gender: 'm' }));
    assert.strictEqual(env.coll('players').p_bob.gender, 'm');
    assert.strictEqual(env.coll('players').p_bob.name, 'Bob');
    const row = ok(await env.call('admin', 'listMembers')).active.find((x) => x.uid === 'bob');
    assert.strictEqual(row.gender, 'm');
    ok(await env.call('admin', 'setMemberGender', { uid: 'bob', gender: 'f' })); // 选错了可以更正
    const logs = Object.values(env.coll('requests')).filter((x) => x.type === 'adminGender');
    assert.strictEqual(logs.length, 2);
    assert.ok(logs.some((x) => x.target === 'bob' && x.from === 'm' && x.to === 'f' && x.by === 'admin'));
    // 下发给前端的球员资料里也带上了
    assert.strictEqual(ok(await env.call('alice', 'dataset', {})).players.find((p) => p.name === 'Bob').gender, 'f');
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('活动比赛：重新录分（改分）留档，第一次录分不记', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) });
  ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
  const E = require('../utils/event');
  const f = E.scheduleOf(Object.assign({}, env.coll('draws').d5), []).find((x) => x.ready);
  const [ua, ub] = [f.aMembers[0].toLowerCase(), f.bMembers[0].toLowerCase()];
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  assert.ok(!Object.values(env.coll('requests')).some((x) => x.type === 'edit'));
  ok(await env.call(ub, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 2, b: 4 }] }));
  const log = Object.values(env.coll('requests')).filter((x) => x.type === 'edit');
  assert.strictEqual(log.length, 1);
  assert.ok(log[0].by === ub && log[0].drawId === 'd5' && log[0].drawKey === f.key && log[0].from.winner === 'a' && log[0].to.winner === 'b');
});
test('活动录分并发（2026-12-04）：两人都读到「还没录分」再各自提交，只有先提交的算第一次录分，后提交的收到冲突提示；不同场次同时录分各自成功', async () => {
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const lines = D.makeBracket(ents, [], 4);
  const make = () => {
    const env = setup();
    env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: JSON.parse(JSON.stringify(lines)) });
    ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
    return env;
  };
  const E = require('../utils/event');
  const [f, g] = E.scheduleOf(Object.assign({}, make().coll('draws').d5), []).filter((x) => x.ready);
  const [ua, ub, uc] = [f.aMembers[0], f.bMembers[0], g.aMembers[0]].map((n) => n.toLowerCase());
  // 第一个请求第 2 次读活动时（已经读过场次和比分，还没进事务），第二个请求完整跑完
  const interleave = async (env, first, second) => {
    let reads = 0, inner = null;
    env.beforeDocGet = async (c, id) => {
      if (c !== 'draws' || id !== 'd5' || ++reads !== 2) return;
      env.beforeDocGet = null;
      const who = env.openid;
      inner = await env.call(...second);
      env.openid = who;
    };
    const outer = await env.call(...first);
    env.beforeDocGet = null;
    assert.ok(inner, '第二个请求没有插进去');
    return [outer, inner];
  };
  const recs = (env, key) => Object.values(env.coll('matches')).filter((m) => m.drawId === 'd5' && m.drawKey === key);
  const edits = (env) => Object.values(env.coll('requests')).filter((x) => x.type === 'edit');

  // 同一场：后提交的 A 被拒，比分是先提交的 B 的，没有被当成第一次录分覆盖，也没有改分留档
  let env = make();
  let [outer, inner] = await interleave(env, [ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }], [ub, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 2, b: 4 }] }]);
  ok(inner);
  no(outer, /刚有人录了比分/);
  assert.deepStrictEqual(recs(env, f.key).map((m) => [m.winner, m.sets[0].a, m.sets[0].b, m.recordedBy]), [['b', 2, 4, ub]]);
  assert.strictEqual(edits(env).length, 0);
  // A 刷新后再提交：按改分处理，照常留档
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  assert.deepStrictEqual(edits(env).map((x) => [x.by, x.from.winner, x.to.winner]), [[ua, 'b', 'a']]);

  // 发起人判弃权时参加者刚录了分：同样拒绝，不悄悄改成弃权
  env = make();
  [outer, inner] = await interleave(env, ['owner', 'resolveFixture', { drawId: 'd5', key: f.key, kind: 'walkover', loser: 'a', reason: '未到场' }], [ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }]);
  ok(inner);
  no(outer, /刚有人录了比分/);
  assert.deepStrictEqual(recs(env, f.key).map((m) => [m.outcome, m.winner]), [['normal', 'a']]);

  // 不同场次：插进来的、同时提交的都各自成功
  env = make();
  [outer, inner] = await interleave(env, [ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }], [uc, 'recordEventMatch', { drawId: 'd5', key: g.key, sets: [{ a: 4, b: 2 }] }]);
  ok(outer); ok(inner);
  assert.deepStrictEqual([recs(env, f.key).length, recs(env, g.key).length], [1, 1]);
  env = make();
  (await Promise.all([
    env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }),
    env.call(uc, 'recordEventMatch', { drawId: 'd5', key: g.key, sets: [{ a: 4, b: 2 }] }),
  ])).forEach(ok);
  assert.deepStrictEqual([recs(env, f.key).length, recs(env, g.key).length], [1, 1]);
});

test('谁打开都直接用（12-17）：云函数入口不看成员记录、不拦人；启动查状态时登记进成员名单（以前待审核 / 没通过的也登记）；被移除的照样能用、不登记回来；不再有待审核数', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    // 没有成员记录：任何操作都能直接用，入口不读成员记录
    let reads = 0;
    env.beforeDocGet = env.beforeQuery = (c) => { if (c === 'members') reads++; };
    ok(await env.call('newbie', 'mySignups'));
    assert.strictEqual(reads, 0, '入口不看成员记录');
    env.beforeDocGet = env.beforeQuery = null;
    ok(await env.call('newbie', 'dataset', {}));
    assert.ok(!env.coll('members').newbie, '普通操作不写成员记录');
    // 查状态：status 一律 active，顺手登记进名单（来源 open），加入时间从这一刻算
    const st = ok(await env.call('newbie', 'memberStatus'));
    assert.deepStrictEqual([st.status, st.hasProfile, st.joinedAt > 0], ['active', false, true]);
    assert.ok(!('reason' in st) && !('pendingApply' in st));
    assert.deepStrictEqual([env.coll('members').newbie.status, env.coll('members').newbie.source, env.coll('members').newbie.name], ['active', 'open', '']);
    // 以前申请了还没确认、申请没通过的：查状态时登记进名单，原来的称呼留着，旧状态记进 history
    env.put('members', { _id: 'wait', status: 'pending', name: '等审核', appliedAt: 5 });
    env.put('members', { _id: 'no', status: 'rejected', name: '没通过', reason: '不认识这位球友', archived: true });
    ok(await env.call('wait', 'memberStatus'));
    ok(await env.call('no', 'memberStatus'));
    assert.deepStrictEqual([env.coll('members').wait.status, env.coll('members').wait.name, env.coll('members').wait.history[0].status], ['active', '等审核', 'pending']);
    assert.deepStrictEqual([env.coll('members').no.status, env.coll('members').no.reason, env.coll('members').no.archived], ['active', '', false]);
    // 已经在名单里的不重写记录（加入时间不变）
    const before = JSON.stringify(env.coll('members').alice);
    ok(await env.call('alice', 'memberStatus'));
    assert.strictEqual(JSON.stringify(env.coll('members').alice), before);
    // 被移除的：照样能用，查状态也回 active，但不登记回名单
    ok(await env.call('admin', 'removeMember', { uid: 'newbie', reason: '本人要求退出' }));
    assert.strictEqual(ok(await env.call('newbie', 'memberStatus')).status, 'active');
    ok(await env.call('newbie', 'mySignups'));
    assert.strictEqual(env.coll('members').newbie.status, 'removed');
    // 管理员操作照旧只认环境变量
    no(await env.call('newbie', 'listMembers'), /管理员/);
    const list = ok(await env.call('admin', 'listMembers'));
    assert.ok(!('pending' in list) && !('invites' in list));
    for (const action of ['createInvite', 'revokeInvite']) no(await env.call('admin', action, { code: 'x' }), /未知操作/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});
test('比分修改记录：比赛详情带回谁、从多少改成多少；不下发原因；不带 detail 不返回', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    const id = ok(await daily(env, 'alice', 'bob'))._id; // 4:2
    assert.deepStrictEqual(ok(await env.call('bob', 'matchState', { matchId: id, detail: true })).changes, []);
    // 以前留下的：Bob 直接改成 4:1
    const sc = (a, b) => ({ sets: [{ a, b }], winner: a > b ? 'a' : 'b' });
    env.coll('matches')[id].sets = [{ a: 4, b: 1 }];
    env.put('requests', { _id: 'e1', type: 'edit', matchId: id, by: 'bob', from: sc(4, 2), to: sc(4, 1), createdAt: 1000 });
    ok(await env.call('admin', 'adminFixScore', { matchId: id, sets: [{ a: 4, b: 0 }] }));
    // 以前的改分申请：对方同意了一条（带原因，不下发），另一条还没处理（不算修改）
    const later = Date.now() + 60000;
    env.put('requests', { _id: 'q1', type: 'score', status: 'accepted', matchId: id, requesterId: 'bob', reason: '其实是我赢了', from: sc(4, 0), to: sc(1, 4), createdAt: later, handledAt: later + 1000 });
    legacyRequest(env, id, { reason: '局数录错了', createdAt: later + 2000 });
    const st = ok(await env.call('eve', 'matchState', { matchId: id, detail: true }));
    assert.deepStrictEqual(st.changes.map((c) => [c.how, c.who, c.from, c.to]), [
      ['edit', 'Bob', '4:2', '4:1'], ['admin', '管理员', '4:1', '4:0'], ['request', 'Bob', '4:0', '1:4'],
    ]);
    assert.ok(st.changes.every((c) => c.at > 0) && !JSON.stringify(st.changes).includes('其实是我赢了'));
    assert.ok(!('changes' in ok(await env.call('eve', 'matchState', { matchId: id }))));
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('活动组别：男子 / 女子组只收对应性别；混双搭档必须一男一女；没选性别不能报', async () => {
  const env = setup();
  const g = { alice: 'f', bob: 'm', carl: 'm', eve: 'f' };
  Object.keys(g).forEach((u) => { env.coll('players')['p_' + u].gender = g[u]; });
  const mk = async (draw) => ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ title: '周末赛', mode: 'groups', groupCount: 2 }, draw) })).id;
  // 单打不能设混双；设了也不生效
  const s0 = await mk({ type: 'single', category: 'mixed' });
  assert.ok(!('category' in env.coll('draws')[s0]));
  // 女子单打
  const f1 = await mk({ type: 'single', category: 'f' });
  assert.strictEqual(env.coll('draws')[f1].category, 'f');
  no(await env.call('bob', 'signUp', { drawId: f1 }), /女子组/);
  ok(await env.call('alice', 'signUp', { drawId: f1 }));
  no(await env.call('owner', 'signUp', { drawId: f1 }), /选择性别/); // 资料里没选性别
  // 混双
  const mx = await mk({ type: 'double', category: 'mixed' });
  no(await env.call('alice', 'signUp', { drawId: mx, partnerId: 'eve' }), /一男一女/);
  no(await env.call('bob', 'signUp', { drawId: mx, partnerId: 'owner' }), /还没有选择性别/);
  ok(await env.call('alice', 'signUp', { drawId: mx, partnerId: 'bob' }));
  ok(await env.call('carl', 'signUp', { drawId: mx })); // 没搭档也能报，由发起人配对
  // 男子双打：搭档也要是男的
  const md = await mk({ type: 'double', category: 'm' });
  no(await env.call('bob', 'signUp', { drawId: md, partnerId: 'eve' }), /搭档也要是男/);
  ok(await env.call('bob', 'signUp', { drawId: md, partnerId: 'carl' }));
  // 不限组别：照旧
  const any = await mk({ type: 'single' });
  ok(await env.call('owner', 'signUp', { drawId: any }));
});

test('报名上限和候补：满了还能报，排进候补；前面有人取消自动递补', async () => {
  const env = setup();
  const E = require('../utils/event');
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末赛', mode: 'groups', groupCount: 1, type: 'single', limit: 2 } })).id;
  assert.strictEqual(env.coll('draws')[id].limit, 2);
  const waitIds = () => Object.keys(E.waitingOf(Object.values(env.coll('signups')).filter((s) => s.drawId === id), E.capacityOf(env.coll('draws')[id]))).map((k) => env.coll('signups')[k]._openid).sort();
  assert.ok(!ok(await env.call('alice', 'signUp', { drawId: id })).waiting);
  assert.ok(!ok(await env.call('bob', 'signUp', { drawId: id })).waiting);
  // 给报名排个先后（内存数据库里同一毫秒写入的时间可能一样）
  const su = Object.values(env.coll('signups')).filter((s) => s.drawId === id);
  su.find((s) => s._openid === 'alice').createdAt = 1; su.find((s) => s._openid === 'bob').createdAt = 2;
  assert.ok(ok(await env.call('carl', 'signUp', { drawId: id })).waiting);
  assert.deepStrictEqual(waitIds(), ['carl']);
  ok(await env.call('alice', 'cancelSignup', { drawId: id }));
  assert.deepStrictEqual(waitIds(), []); // carl 自动递补
  // 淘汰赛：名额是签数，满了也是候补而不是拒绝
  env.coll('draws').d1.size = 2;
  ok(await env.call('alice', 'signUp', { drawId: 'd1' })); ok(await env.call('bob', 'signUp', { drawId: 'd1' }));
  assert.ok(ok(await env.call('eve', 'signUp', { drawId: 'd1' })).waiting);
  // 淘汰赛不收 limit；不合法的 limit 不保存
  const b = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末赛', mode: 'bracket', size: 8, type: 'single', limit: 4 } })).id;
  assert.ok(!('limit' in env.coll('draws')[b]));
  const z = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末赛', mode: 'groups', groupCount: 2, type: 'single', limit: 1 } })).id;
  assert.ok(!('limit' in env.coll('draws')[z]));
});

/* ---------- 成员内约球：建议水平、剩余名额、四人双打 ---------- */
// 内存数据库里同一毫秒写入的报名时间可能一样：每次报名后给最新的一条排上先后
const signInOrder = async (env, uid, data) => {
  const before = new Set(Object.keys(env.coll('signups')));
  const r = ok(await env.call(uid, 'signUp', data));
  const fresh = Object.keys(env.coll('signups')).find((k) => !before.has(k));
  env.coll('signups')[fresh].createdAt = (env.signSeq = (env.signSeq || 0) + 1);
  return r;
};
const statusOf = (env, id) => {
  const E = require('../utils/event');
  return E.signupStatus(env.coll('draws')[id], Object.values(env.coll('signups')).filter((s) => s.drawId === id));
};
const waitingUids = (env, id) => {
  const st = statusOf(env, id);
  return Object.keys(st.wait).map((k) => env.coll('signups')[k]._openid).sort();
};

test('建议水平：选项和自评等级一致；创建、修改、清空都由云端校验，不合法的拒绝且不写入', async () => {
  const E = require('../utils/event'), R = require('../utils/rating');
  assert.deepStrictEqual(E.LEVELS, R.SELF_LEVELS.map((x) => x.v), 'E.LEVELS 要和 SELF_LEVELS 一致');
  const env = setup();
  const base = { title: '周末约球', mode: 'groups', groupCount: 1, type: 'single' };
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ level: { min: 2.5, max: 3 } }, base) })).id;
  assert.deepStrictEqual(env.coll('draws')[id].level, { min: 2.5, max: 3 });
  const view = ok(await env.call('alice', 'drawDetail', { drawId: id })).draw;
  assert.deepStrictEqual(view.level, { min: 2.5, max: 3 });
  assert.strictEqual(E.levelRangeText(view), '2.5–3.0');
  // 上下限相同：只建议 3.0
  const one = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ level: { min: 3, max: 3 } }, base) })).id;
  assert.strictEqual(E.levelRangeText(env.coll('draws')[one]), '3.0');
  // 不设置 / 明确不设置：没有这个字段
  for (const level of [undefined, null, '']) {
    const x = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ level }, base) })).id;
    assert.ok(!('level' in env.coll('draws')[x]), String(level));
  }
  // 不合法：最低高于最高、不是选项里的值、字符串、数组，都拒绝，不写入、也不做内容检测
  const count = Object.keys(env.coll('draws')).length, checks = env.textChecks.length;
  no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ level: { min: 3.5, max: 3 } }, base) }), /最低不能高于最高/);
  for (const level of [{ min: 2.2, max: 3 }, { min: '2.5', max: '3.0' }, { min: 5, max: 5 }, { min: 2.5 }, '3.0', [2.5, 3]]) {
    no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ level }, base) }), /选项/);
  }
  assert.strictEqual(Object.keys(env.coll('draws')).length, count);
  assert.strictEqual(env.textChecks.length, checks);

  // 修改：旧客户端不带 level，原值保留；新值替换；null 清空；不合法拒绝且原值不变
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '周末约球', date: '2026-11-29' } }));
  assert.deepStrictEqual(env.coll('draws')[id].level, { min: 2.5, max: 3 }, '没传就保留');
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '周末约球', level: { min: 3, max: 3.5 } } }));
  assert.deepStrictEqual(env.coll('draws')[id].level, { min: 3, max: 3.5 });
  no(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '周末约球', level: { min: 4, max: 3.5 } } }), /最低不能高于最高/);
  no(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '改了名称', level: { min: 1, max: 3.5 } } }), /选项/);
  assert.deepStrictEqual(env.coll('draws')[id].level, { min: 3, max: 3.5 });
  assert.strictEqual(env.coll('draws')[id].title, '周末约球', '校验不过整次都不写');
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '周末约球', level: null } }));
  assert.ok(!('level' in env.coll('draws')[id]), 'null = 清空');
  assert.ok(!('level' in ok(await env.call('alice', 'drawDetail', { drawId: id })).draw));
  // 管理员编辑别人的活动：留档里有改前改后的建议水平
  ok(await adminCall(env, 'alice', 'updateDrawInfo', { drawId: one, info: { title: '周末约球', level: { min: 2, max: 2.5 } } }));
  const log = Object.values(env.coll('requests')).find((x) => x.type === 'adminEditDraw' && x.drawId === one);
  assert.strictEqual(log.before.level, '3.0'); assert.strictEqual(log.after.level, '2.0–2.5');
  ok(await adminCall(env, 'alice', 'updateDrawInfo', { drawId: one, info: { title: '周末约球' } }));
  const log2 = Object.values(env.coll('requests')).filter((x) => x.type === 'adminEditDraw' && x.drawId === one)[1];
  assert.strictEqual(log2.after.level, '2.0–2.5', '没传的留档按保留的原值记');
  // 生成对阵不动建议水平
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '周末约球', level: { min: 3, max: 3 } } }));
  ok(await env.call('alice', 'signUp', { drawId: id })); ok(await env.call('bob', 'signUp', { drawId: id }));
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw: { entrants: ['Alice', 'Bob'], groups: [{ members: [{ name: 'Alice' }, { name: 'Bob' }] }] } }));
  assert.deepStrictEqual(env.coll('draws')[id].level, { min: 3, max: 3 });
});

test('建议水平只作参考：旧活动按没设置；没有等级、低于或高于区间的成员，单打双打都照常报名', async () => {
  const E = require('../utils/event');
  const env = setup();
  // 旧活动：没有字段、或者存着不合法的值，都按没设置，不下发
  assert.ok(!('level' in ok(await env.call('alice', 'drawDetail', { drawId: 'd1' })).draw));
  env.coll('draws').d1.level = { min: 4.5, max: 1.5 };
  assert.ok(!('level' in ok(await env.call('alice', 'drawDetail', { drawId: 'd1' })).draw));
  assert.strictEqual(E.levelRangeText(env.coll('draws').d1), '');
  // 区间 4.0–4.5：alice 自评 2.0（低于）、bob 自评 4.5（区间内）、carl 没有自评等级、eve 4.5 以上的比赛等级也一样
  const pl = env.coll('players');
  Object.values(pl).forEach((p) => { if (p._openid === 'alice') p.level = 2; if (p._openid === 'bob') p.level = 4.5; if (p._openid === 'carl') delete p.level; });
  const single = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '高水平约球', mode: 'groups', groupCount: 1, type: 'single', level: { min: 4, max: 4.5 } } })).id;
  for (const uid of ['alice', 'bob', 'carl']) assert.ok(!ok(await env.call(uid, 'signUp', { drawId: single })).waiting, uid);
  const dbl = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '双打约球', mode: 'groups', groupCount: 1, type: 'double', level: { min: 1.5, max: 2 } } })).id;
  ok(await env.call('bob', 'signUp', { drawId: dbl, partnerId: 'carl' })); // 高于区间 + 没有等级
  ok(await env.call('alice', 'signUp', { drawId: dbl }));
  assert.strictEqual(Object.values(env.coll('signups')).filter((s) => s.drawId === dbl).length, 2);
});

test('四人双打：报名上限 2 队 = 4 人；3 人已报名，第 4 人补位，第 5 人候补；取消一名正式报名后候补递补', async () => {
  const env = setup();
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '四人双打', mode: 'groups', groupCount: 1, type: 'double', limit: 2 } })).id;
  assert.strictEqual(env.coll('draws')[id].limit, 2);
  assert.strictEqual(require('../utils/event').capacityOf(env.coll('draws')[id]), 4);
  assert.strictEqual(statusOf(env, id).text, '已报名 0/4 人 · 还差 4 人');
  // 3 人：一对带搭档（占 2 个名额）+ 一个单人
  assert.ok(!(await signInOrder(env, 'alice', { drawId: id, partnerId: 'bob' })).waiting);
  assert.ok(!(await signInOrder(env, 'carl', { drawId: id })).waiting);
  let st = statusOf(env, id);
  assert.strictEqual(st.text, '已报名 3/4 人 · 还差 1 人');
  assert.match(st.note, /单人报名可以直接报上，带搭档报名会进候补/);
  assert.strictEqual(st.full, false);
  // 第 4 人补位
  assert.ok(!(await signInOrder(env, 'eve', { drawId: id })).waiting);
  st = statusOf(env, id);
  assert.strictEqual(st.text, '已报名 4/4 人 · 已满'); assert.strictEqual(st.full, true);
  // 第 5 人进候补
  assert.ok((await signInOrder(env, 'owner', { drawId: id })).waiting);
  assert.strictEqual(statusOf(env, id).text, '已满 · 候补 1 人');
  assert.deepStrictEqual(waitingUids(env, id), ['owner']);
  // 取消一名正式报名：候补自动递补
  ok(await env.call('carl', 'cancelSignup', { drawId: id }));
  assert.deepStrictEqual(waitingUids(env, id), []);
  assert.strictEqual(statusOf(env, id).text, '已报名 4/4 人 · 已满');
});

test('剩 1 个名额、排在最前面的候补是两人一组：不算空位，后面的单人也排队；有人取消后按报名先后递补', async () => {
  const env = setup();
  env.members([['dan', 'Dan']]);
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '四人双打', mode: 'groups', groupCount: 1, type: 'double', limit: 2 } })).id;
  for (const uid of ['carl', 'eve', 'owner']) assert.ok(!(await signInOrder(env, uid, { drawId: id })).waiting);
  assert.strictEqual(statusOf(env, id).text, '已报名 3/4 人 · 还差 1 人');
  // 带搭档的两人组：只剩 1 个名额，进候补
  assert.ok((await signInOrder(env, 'alice', { drawId: id, partnerId: 'bob' })).waiting);
  let st = statusOf(env, id);
  assert.strictEqual(st.text, '已报名 3/4 人 · 候补 2 人');
  assert.ok(!/还差/.test(st.text), '剩下的 1 位不写成可以马上报名的空位');
  assert.match(st.note, /新报名也排在候补后面/);
  assert.strictEqual(st.full, true);
  // 后面来的单人：虽然剩 1 个名额，也排在两人组后面
  assert.strictEqual((await signInOrder(env, 'dan', { drawId: id })).waiting, true);
  assert.deepStrictEqual(waitingUids(env, id), ['alice', 'dan']);
  assert.strictEqual(statusOf(env, id).text, '已报名 3/4 人 · 候补 3 人');
  // 取消一位单人：两人组按顺序递补（正好 4 人），dan 继续候补
  ok(await env.call('eve', 'cancelSignup', { drawId: id }));
  assert.deepStrictEqual(waitingUids(env, id), ['dan']);
  assert.strictEqual(statusOf(env, id).text, '已满 · 候补 1 人');
  // 两人组取消（由报名人取消，连同搭档；搭档本人不能替 TA 取消）：dan 递补
  no(await env.call('bob', 'cancelSignup', { drawId: id }), /搭档/);
  ok(await env.call('alice', 'cancelSignup', { drawId: id }));
  assert.deepStrictEqual(waitingUids(env, id), []);
  assert.strictEqual(statusOf(env, id).text, '已报名 3/4 人 · 还差 1 人');
});

test('报名情况文字：不设上限只显示人数；单打满员和候补', () => {
  const E = require('../utils/event');
  const su = (n, pairs) => Array.from({ length: n }, (_, i) => Object.assign({ _id: 's' + i, createdAt: i + 1 }, pairs && pairs.indexOf(i) >= 0 ? { partner: 'P' + i } : {}));
  const open = E.signupStatus({ mode: 'groups', groupCount: 1, type: 'double' }, su(3, [0]));
  assert.strictEqual(open.text, '已报名 4 人'); assert.strictEqual(open.full, false); assert.strictEqual(open.note, '');
  assert.strictEqual(E.signupStatus({ mode: 'groups', groupCount: 1 }, []).text, '已报名 0 人');
  const single = { mode: 'groups', groupCount: 1, type: 'single', limit: 4 };
  assert.strictEqual(E.signupStatus(single, su(3)).text, '已报名 3/4 人 · 还差 1 人');
  assert.strictEqual(E.signupStatus(single, su(3)).note, '', '单打没有「带搭档」的提示');
  assert.strictEqual(E.signupStatus(single, su(6)).text, '已满 · 候补 2 人');
  // 淘汰赛：名额是签数
  assert.strictEqual(E.signupStatus({ mode: 'bracket', size: 8, type: 'single' }, su(5)).text, '已报名 5/8 人 · 还差 3 人');
});

/* ---------- 个人资料 ---------- */
test('资料：网关不能改资料，也不能新增本人资料', async () => {
  const env = setup();
  no(await env.call('eve', 'data', { op: 'update', coll: 'players', id: 'p_eve', data: { name: 'Alice' } }));
  no(await env.call('eve', 'data', { op: 'add', coll: 'players', data: { name: 'Zed', self: true, formerNames: ['x'] } }), /停用/);
  const added = Object.values(env.coll('players')).find((p) => p.name === 'Zed');
  assert.strictEqual(added, undefined, '不创建任何手写球员');
});
test('资料：服务端检查重名、旧昵称，改名记录旧昵称', async () => {
  const env = setup();
  no(await env.call('eve', 'saveProfile', { gender: 'm', name: 'Alice' }), /已经被其他球友使用/);
  ok(await env.call('alice', 'saveProfile', { name: 'Alicia', level: 3, gender: 'f' }));
  assert.deepStrictEqual(env.coll('players').p_alice.formerNames, ['Alice']);
  no(await env.call('eve', 'saveProfile', { gender: 'm', name: 'Alice' }), /以前用过/);
  ok(await env.call('alice', 'saveProfile', { gender: 'm', name: 'Alice' })); // 自己的旧昵称可以改回来
  no(await env.call('eve', 'saveProfile', { gender: 'm', name: '12345678901' }), /最多/);
});
test('资料：saveProfile 不能换照片（照片走 setPhoto），保存昵称不修改旧头像', async () => {
  const env = setup();
  for (const avatar of ['cloud://env1.x/avatars/alice/a.jpg', 'cloud://env1.x/avatars/eve/1.jpg']) {
    no(await env.call('eve', 'saveProfile', { gender: 'm', name: 'Eve', avatar }), /升级/);
  }
  env.coll('players').p_eve.avatar = 'cloud://env1.x/avatars/unknown/old.jpg';
  ok(await env.call('eve', 'saveProfile', { gender: 'm', name: 'Eve', avatar: '' }));
  assert.strictEqual(env.coll('players').p_eve.avatar, 'cloud://env1.x/avatars/unknown/old.jpg');
});


test('资料：新用户第一次保存会创建本人资料', async () => {
  const env = setup();
  env.put('members', { _id: 'new', status: 'active' });
  no(await env.call('new', 'saveProfile', { name: 'Newbie', level: 2.5 }), /性别/); // 性别必填
  no(await env.call('new', 'saveProfile', { name: 'Newbie', level: 2.5, gender: '' }), /性别/);
  ok(await env.call('new', 'saveProfile', { gender: 'm', name: 'Newbie', level: 2.5, shown: true }));
  const p = Object.values(env.coll('players')).find((x) => x._openid === 'new');
  assert.ok(p.self && p.name === 'Newbie' && p.level === 2.5 && p.shown === true && p.shownAt);
});

test('公开展示授权不强制：不同意也能设置资料、报名；旧版没带授权的算「还没选」', async () => {
  const env = setup();
  env.put('members', { _id: 'n1', status: 'active' });
  env.put('members', { _id: 'n2', status: 'active' });
  ok(await env.call('n1', 'saveProfile', { gender: 'f', name: 'NoShow', shown: false }));
  const p1 = Object.values(env.coll('players')).find((x) => x._openid === 'n1');
  assert.strictEqual(p1.shown, false);
  assert.strictEqual(ok(await env.call('n1', 'memberStatus')).shown, false, '选过不同意：启动时不再问');
  ok(await env.call('n1', 'signUp', { drawId: 'd1' }));
  no(await env.call('n1', 'setPhoto', { fileID: pf('n1', 'a') }), /同意公开展示/);
  ok(await env.call('n2', 'saveProfile', { gender: 'm', name: 'OldClient' })); // 旧版小程序没有勾选项
  assert.strictEqual(Object.values(env.coll('players')).find((x) => x._openid === 'n2').shown, undefined);
  assert.strictEqual(ok(await env.call('n2', 'memberStatus')).shown, null, '还没选：启动时弹窗问');
});

test('公开展示说明版本（shownVer，2026-11-26）：同意时带第 2 版才记 2，旧版小程序记 1、不会把 2 降回 1；不同意记 0；memberStatus / dataset 带出；只改本人的', async () => {
  const env = setup();
  // 老成员（fixture 里的 alice 同意过、没有版本）：memberStatus 记 1
  assert.strictEqual(ok(await env.call('alice', 'memberStatus')).shownVer, 1);
  // 旧版小程序（不带版本）再点同意：仍是 1；新版带 ver: 2：升到 2
  assert.strictEqual(ok(await env.call('alice', 'setShown', { on: true })).shownVer, 1);
  assert.strictEqual(env.coll('players').p_alice.shownVer, undefined, '没变化不写');
  assert.strictEqual(ok(await env.call('alice', 'setShown', { on: true, ver: 3 })).shownVer, 1, '只认 2，乱传的版本按旧版');
  assert.strictEqual(ok(await env.call('alice', 'setShown', { on: true, ver: 2 })).shownVer, 2);
  assert.strictEqual(env.coll('players').p_alice.shownVer, 2);
  assert.strictEqual(ok(await env.call('alice', 'memberStatus')).shownVer, 2);
  // 同意过新版后，旧版小程序再点同意 / 保存资料：不降回 1
  ok(await env.call('alice', 'setShown', { on: true }));
  ok(await env.call('alice', 'saveProfile', { name: env.coll('players').p_alice.name, gender: 'f', shown: true }));
  assert.strictEqual(env.coll('players').p_alice.shownVer, 2);
  // dataset 带出（别人看得到版本，用来决定存出去的图里露不露名字）
  const ds = ok(await env.call('bob', 'dataset', {}));
  assert.strictEqual(ds.players.find((x) => x._openid === 'alice').shownVer, 2);
  // 不同意：记 0；之后再同意按带的版本
  assert.strictEqual(ok(await env.call('alice', 'setShown', { on: false, ver: 2 })).shownVer, 0);
  assert.deepStrictEqual([env.coll('players').p_alice.shown, env.coll('players').p_alice.shownVer], [false, 0]);
  assert.strictEqual(ok(await env.call('alice', 'memberStatus')).shownVer, 0);
  // 第一次设置资料：带第 2 版同意记 2；旧版小程序同意记 1
  env.put('members', { _id: 'nv', status: 'active' });
  env.put('members', { _id: 'ov', status: 'active' });
  ok(await env.call('nv', 'saveProfile', { gender: 'm', name: 'NewVer', shown: true, shownVer: 2 }));
  ok(await env.call('ov', 'saveProfile', { gender: 'm', name: 'OldVer', shown: true }));
  const pl = Object.values(env.coll('players'));
  assert.deepStrictEqual([pl.find((x) => x._openid === 'nv').shownVer, pl.find((x) => x._openid === 'ov').shownVer], [2, 1]);
  // 只能改本人的：bob 调 setShown 只动 bob 自己
  const before = env.coll('players').p_alice.shownVer;
  ok(await env.call('bob', 'setShown', { on: true, ver: 2, uid: 'alice' }));
  assert.strictEqual(env.coll('players').p_alice.shownVer, before);
  assert.strictEqual(env.coll('players').p_bob.shownVer, 2);
});

test('公开展示授权：没同意的不能传照片、照片不下发；可以随时开关；只能改本人的', async () => {
  const env = setup();
  // 已经通过检测的照片，之后关闭了公开展示
  const photo = 'cloud://env1.x/player-photos/alice/r1.jpg';
  Object.assign(env.coll('players').p_alice, { photo });
  assert.strictEqual(ok(await env.call('alice', 'memberStatus')).shown, true);
  assert.strictEqual(ok(await env.call('alice', 'setShown', { on: false })).shown, false);
  assert.strictEqual(env.coll('players').p_alice.shown, false);
  assert.strictEqual(env.coll('players').p_alice.photo, photo, '关闭后照片保留，只是不下发');
  const ds = ok(await env.call('bob', 'dataset', {}));
  const a = ds.players.find((x) => x._openid === 'alice');
  assert.strictEqual(a.shown, false);
  assert.strictEqual(a.photo, undefined, 'dataset 不下发没同意的人的照片');
  const gw = ok(await env.call('bob', 'data', { op: 'get', coll: 'players', where: { _openid: 'alice' } }));
  assert.ok(gw.data.length && gw.data.every((x) => x.photo === undefined), '网关也不下发');
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [photo] })).files, {}, '拿不到链接');
  no(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'n1') }), /同意公开展示/);
  assert.strictEqual(env.mediaChecks.length, 0);
  ok(await env.call('alice', 'setPhoto', { fileID: '' })); // 删除照片不需要授权
  // 保存资料时可以一起改；不传就不动
  ok(await env.call('bob', 'saveProfile', { name: 'Bob', gender: 'm' }));
  assert.strictEqual(env.coll('players').p_bob.shown, true);
  ok(await env.call('bob', 'saveProfile', { name: 'Bob', gender: 'm', shown: false }));
  assert.strictEqual(env.coll('players').p_bob.shown, false);
  // 老成员还没选：memberStatus 返回 null，启动时弹窗询问
  delete env.coll('players').p_eve.shown;
  const st = ok(await env.call('eve', 'memberStatus'));
  assert.strictEqual(st.hasProfile, true);
  assert.strictEqual(st.shown, null);
  ok(await env.call('eve', 'setShown', { on: true }));
  assert.strictEqual(env.coll('players').p_eve.shown, true);
  no(await env.call('eve', 'setShown', { on: 'yes' }));
  no(await env.call('eve', 'data', { op: 'update', coll: 'players', id: 'p_alice', data: { shown: true } })); // 不能经网关改别人的
  assert.strictEqual(env.coll('players').p_alice.shown, false);
  env.put('members', { _id: 'new', status: 'active' });
  no(await env.call('new', 'setShown', { on: true }), /先设置/);
  assert.strictEqual(ok(await env.call('new', 'memberStatus')).hasProfile, false);
});

/* ---------- 活动 ---------- */
const settings = { mode: 'bracket', type: 'single', size: 4, setGames: 4, noAd: true, bestOf: 1, rules: { ko: { setGames: 4, noAd: true, bestOf: 1 }, rounds: {} } };
test('活动：网关不能直接写 draws', async () => {
  const env = setup();
  no(await env.call('owner', 'data', { op: 'update', coll: 'draws', id: 'd1', data: { withdrawals: [] } }));
  no(await env.call('owner', 'data', { op: 'add', coll: 'draws', data: { title: 'x' } }));
  no(await env.call('owner', 'data', { op: 'remove', coll: 'draws', id: 'd1' }));
});
test('活动：创建 → 报名 → 生成签表（用真实的抽签结果），uidOf 只认能证明的对应', async () => {
  const env = setup();
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ title: '周末赛', date: '2026-11-20', withdrawals: [{ x: 1 }] }, settings) })).id;
  const d = env.coll('draws')[id];
  assert.strictEqual(d.status, 'signup'); assert.strictEqual(d._openid, 'owner'); assert.ok(!d.withdrawals);
  ok(await env.call('alice', 'signUp', { drawId: id }));
  ok(await env.call('bob', 'signUp', { drawId: id }));
  const ents = ['Alice', 'Bob', 'Carl'];
  const draw = { entrants: ents, seeds: [], teams: {}, lines: D.makeBracket(ents, [], 4), uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl' }, avatars: {} };
  no(await env.call('alice', 'generateDraw', { drawId: id, draw }), /发起人|管理员/);
  // 伪造：把 Carl 指向 eve 的账号 → 不绑定
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw: Object.assign({}, draw, { uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'eve' } }) }));
  assert.deepStrictEqual(env.coll('draws')[id].uidOf, { Alice: 'alice', Bob: 'bob' });
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw }));
  const g = env.coll('draws')[id];
  assert.strictEqual(g.status, 'drawn'); assert.strictEqual(g.lines.length, 4); assert.strictEqual(g.uidOf.Carl, 'carl');
  // 有比分后不能重新生成
  env.put('matches', { _id: 'ev_x', drawId: id, drawKey: 'k1-0', a: ['Alice'], b: ['Bob'], winner: 'a', sets: [{ a: 4, b: 1 }], outcome: 'normal', createdAt: 1 });
  no(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw }), /录分/);
});
test('活动：小组赛签表用真实分组结果；名单不一致时拒绝', async () => {
  const env = setup();
  const s = Object.assign({}, settings, { mode: 'groups', groupCount: 2, advance: 1 });
  const ents = ['A1', 'A2', 'A3', 'A4'];
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ title: '练习赛', entrants: ents, seeds: [], teams: {}, groups: D.makeGroups(ents, [], 2), uidOf: {} }, s) })).id;
  assert.strictEqual(env.coll('draws')[id].status, 'drawn');
  no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ title: '练习赛', entrants: ents, groups: D.makeGroups(['A1', 'A2', 'A3', 'X'], [], 2) }, s) }), /签位|小组/);
});
test('活动：编辑信息只改允许的字段', async () => {
  const env = setup();
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: 'd1', info: { title: '月度赛', date: '2026-12-01', venue: '球场', status: 'drawn', location: { latitude: 1, longitude: 2, name: 'n' } } }));
  const d = env.coll('draws').d1;
  assert.strictEqual(d.title, '月度赛'); assert.strictEqual(d.status, 'signup');
  assert.strictEqual(d.venue, ''); assert.deepStrictEqual(d.location, { latitude: 1, longitude: 2 });
  no(await env.call('alice', 'updateDrawInfo', { drawId: 'd1', info: { title: '周末赛' } }), /发起人|管理员/);
});
test('活动名称和场地：名称保留手动输入且先检测，场地只选编号、地图只存合法坐标', async () => {
  const env = setup();
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: {
    mode: 'groups_ko', groupCount: 2, type: 'double', category: 'mixed', date: '2026-11-14',
    title: '自定义活动文字', venue: '自定义球场文字', address: '自定义地址',
    location: { latitude: 31.2, longitude: 121.5, name: '地图中编辑的名称', address: '地图中编辑的地址' },
  } })).id;
  const d = env.coll('draws')[id];
  assert.strictEqual(d.title, '自定义活动文字');
  assert.ok(env.textChecks.some((c) => c.content === d.title && c.openid === 'owner' && c.version === 2));
  assert.strictEqual(d.venue, ''); assert.ok(!('address' in d));
  assert.deepStrictEqual(d.location, { latitude: 31.2, longitude: 121.5 });
  // 手动改名；只接受固定场地编号，编辑时不能改赛制。
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { date: '2026-11-15', title: '再次自定义', venue: ' 30 号场 ', type: 'single', location: { latitude: 91, longitude: 121 } } }));
  assert.strictEqual(d.title, '再次自定义'); assert.strictEqual(d.type, 'double');
  assert.strictEqual(d.venue, '30 号场'); assert.strictEqual(d.location, null);
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: d.title, date: d.date, venue: '31 号场', location: { latitude: 31, longitude: Infinity } } }));
  assert.strictEqual(d.venue, ''); assert.strictEqual(d.location, null);
});
test('地图地点名称：内容检测明确通过才保存并下发；没通过只存坐标；没改不重复检测；旧的 location 文字不下发', async () => {
  const env = setup();
  const loc = { latitude: 31.2, longitude: 121.5 };
  const place = { name: '某某网球中心', address: '某区某路 1 号' };
  const r = ok(await adminCall(env, 'owner', 'createDraw', { draw: { mode: 'bracket', size: 8, date: '2026-11-21', title: '内部赛', location: loc, place } }));
  assert.strictEqual(r.placeDropped, false);
  assert.ok(env.textChecks.some((x) => x.content === '某某网球中心 某区某路 1 号' && x.openid === 'owner'));
  const d = env.coll('draws')[r.id];
  assert.deepStrictEqual(d.place, place); assert.deepStrictEqual(d.location, loc);
  const seen = [
    ok(await env.call('alice', 'drawDetail', { drawId: r.id })).draw,
    ok(await env.call('alice', 'data', { op: 'doc', coll: 'draws', id: r.id })).data,
  ].map((x) => require('../utils/event').publicDraw(x));
  seen.forEach((x) => assert.deepStrictEqual(x.place, place));
  // 没改地点：不再检测
  const n = env.textChecks.length;
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: r.id, info: { title: '内部赛', date: '2026-11-21', location: loc, place } }));
  assert.strictEqual(env.textChecks.filter((x) => /网球中心/.test(x.content)).length, 1);
  assert.ok(env.textChecks.length >= n);
  // 换了地点但没通过检测（违规 / 异常）：活动照常保存，只存坐标
  for (const bad of [{ errCode: 0, result: { suggest: 'risky' } }, { errCode: -1 }]) {
    env.checkText = (p) => (/新地点/.test(p.content) ? bad : { errCode: 0, result: { suggest: 'pass' } });
    const u = ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: r.id, info: { title: '内部赛', date: '2026-11-21', location: { latitude: 30, longitude: 120 }, place: { name: '新地点' } } }));
    assert.strictEqual(u.placeDropped, true);
    assert.strictEqual(d.place, null); assert.deepStrictEqual(d.location, { latitude: 30, longitude: 120 });
  }
  env.checkText = null;
  // 清除地图位置：地点名称一起清掉；没有坐标时给了名称也不保存
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: r.id, info: { title: '内部赛', date: '2026-11-21', location: null, place } }));
  assert.strictEqual(d.location, null); assert.strictEqual(d.place, null);
  // 以前版本存在 location 里的名称和地址（没检测过）：不下发
  Object.assign(d, { location: { latitude: 31, longitude: 121, name: '旧地图名', address: '旧地图地址' }, place: undefined });
  const old = require('../utils/event').publicDraw(ok(await env.call('alice', 'drawDetail', { drawId: r.id })).draw);
  assert.deepStrictEqual(old.location, { latitude: 31, longitude: 121 }); assert.strictEqual(old.place, null);
});
test('比赛名称：必填、限长；违规、人工复核、异常结果和接口报错都不写入', async () => {
  const env = setup();
  for (const title of ['', '   ', '名'.repeat(21), '赛\n事']) {
    no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({}, settings, { title }) }), /名称/);
  }
  assert.strictEqual(env.textChecks.length, 0, '无效字段直接拒绝，不调用检测接口');
  const before = JSON.stringify(env.coll('draws').d1);
  const failed = [
    () => ({ errCode: 0, result: { suggest: 'risky' } }),
    () => ({ errCode: 0, result: { suggest: 'review' } }),
    () => ({ errCode: 87014 }),
    () => ({ errCode: 48001, result: { suggest: 'pass' } }),
    () => ({}),
    () => { throw new Error('接口不可用'); },
  ];
  for (const check of failed) {
    env.checkText = check;
    no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({}, settings, { title: '待检测的名称' }), openid: 'evil' }), /内容|检测/);
    no(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: 'd1', info: { title: '待检测的名称', date: '2026-11-22' } }), /内容|检测/);
    assert.strictEqual(Object.keys(env.coll('draws')).length, 2);
    assert.strictEqual(JSON.stringify(env.coll('draws').d1), before);
    assert.strictEqual(Object.keys(env.coll('requests')).length, 0);
  }
  assert.ok(env.textChecks.every((c) => c.openid === 'owner'), '检测身份只能来自云端调用上下文');
  env.checkText = null;
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({}, settings, { title: '  周末手动名称  ' }) })).id;
  assert.strictEqual(env.coll('draws')[id].title, '周末手动名称');
  ok(await adminCall(env, 'owner', 'updateDrawInfo', { drawId: id, info: { title: '周末手动名称', date: '2026-12-01' } }));
  assert.strictEqual(env.coll('draws')[id].title, '周末手动名称', '改日期不会自动改名');
});
test('比赛名称：检测超时不创建活动', async () => {
  const env = setup();
  env.checkText = () => new Promise(() => {});
  // 检测一直不返回：用虚拟时间走完 4 秒超时，不用真的等
  const clock = require('./fake-clock')();
  no(await clock.run(() => adminCall(env, 'owner', 'createDraw', { draw: Object.assign({}, settings, { title: '检测超时测试' }) })), /检测/);
  assert.strictEqual(Object.keys(env.coll('draws')).length, 2);
});
test('球员名字和签表：昵称、手动球员、直接提交名单都需检测；小组名固定生成', async () => {
  const env = setup();
  env.checkText = () => ({ result: { suggest: 'risky' } });
  no(await env.call('alice', 'saveProfile', { name: '新昵称', gender: 'm' }), /昵称.*内容/);
  assert.strictEqual(env.coll('players').p_alice.name, 'Alice');
  no(await env.call('owner', 'data', { op: 'add', coll: 'players', data: { name: '新球员' } }), /停用/);
  assert.ok(!Object.values(env.coll('players')).some((p) => p.name === '新球员'));
  const ents = ['A1', 'A2', 'A3', 'A4'];
  const draw = Object.assign({}, settings, { title: '正常名称', mode: 'groups', groupCount: 2, entrants: ents, groups: D.makeGroups(ents, [], 2) });
  env.checkText = (p) => ({ result: { suggest: p.content === '正常名称' ? 'pass' : 'risky' } });
  no(await adminCall(env, 'owner', 'createDraw', { draw }), /参加名单.*内容/);
  assert.strictEqual(Object.keys(env.coll('draws')).length, 2);
  env.checkText = null;
  draw.groups.forEach((g) => { g.name = '不应接受的自定义组名'; });
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw })).id;
  assert.deepStrictEqual(env.coll('draws')[id].groups.map((g) => g.name), ['A 组', 'B 组']);
  assert.ok(env.textChecks.some((p) => p.content.includes('A1') && p.openid === 'owner'));
  no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({}, settings, { title: '双打赛', type: 'double', size: 2,
    entrants: ['任意自定义队名', 'Carl / Eve'], teams: { '任意自定义队名': ['Alice', 'Bob'], 'Carl / Eve': ['Carl', 'Eve'] },
    lines: [{ name: '任意自定义队名' }, { name: 'Carl / Eve' }],
  }) }), /队伍名必须/);
});
test('原因只能从固定选项里选：手写文字一律拒绝；改分原因只给参赛者和发起人；旧的手写原因不再下发', async () => {
  const env = setup();
  Object.assign(env.coll('draws').d1, { status: 'drawn', size: 2, entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }] });
  env.put('signups', { _id: 'sa', _openid: 'alice', drawId: 'd1', name: 'Alice' });
  env.put('signups', { _id: 'sb', _openid: 'bob', drawId: 'd1', name: 'Bob' });
  const r = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd1', key: '0-0', sets: [{ a: 4, b: 2 }] }));
  assert.strictEqual(env.coll('matches')[r.matchId].drawTitle, 'T', '活动比分保存手动名称快照');
  ok(await env.call('bob', 'confirmResult', { matchId: r.matchId }));
  no(await env.call('alice', 'requestScoreChange', { matchId: r.matchId, sets: [{ a: 4, b: 1 }], reason: '手写的修改原因' }), /固定选项/);
  no(await env.call('alice', 'requestScoreChange', { matchId: r.matchId, sets: [{ a: 4, b: 1 }], reason: '' }), /选择原因/);
  assert.ok(!env.coll('requests')['sc_' + r.matchId]);
  const q = ok(await env.call('alice', 'requestScoreChange', { matchId: r.matchId, sets: [{ a: 4, b: 1 }], reason: '比分录反了' }));
  for (const uid of ['alice', 'bob', 'owner']) assert.strictEqual(ok(await env.call(uid, 'matchState', { matchId: r.matchId })).request.reason, '比分录反了');
  assert.strictEqual(ok(await env.call('eve', 'matchState', { matchId: r.matchId })).request.reason, '');
  no(await env.call('bob', 'respondScoreChange', { requestId: q.requestId, accept: false, note: '手写的处理说明' }), /固定选项/);
  no(await env.call('owner', 'ruleScoreChange', { requestId: q.requestId, accept: false, reason: '手写的裁定说明' }), /固定选项/);
  assert.strictEqual(env.coll('requests')[q.requestId].status, 'pending');
  no(await env.call('alice', 'requestWithdraw', { drawId: 'd1', reason: '手写的退赛原因' }), /固定选项/);
  assert.ok(!Object.values(env.coll('requests')).some((x) => x.type === 'withdraw'));
  no(await env.call('owner', 'resolveFixture', { drawId: 'd1', key: '0-0', kind: 'walkover', loser: 'a', reason: '手写的弃权原因' }), /固定选项/);
  no(await adminCall(env, 'owner', 'removeDraw', { drawId: 'd1', reason: '手写的删除原因' }), /固定选项/);
  no(await adminCall(env, 'owner', 'removeDraw', { drawId: 'd1', reason: '受伤' }), /固定选项/);
  assert.ok(!env.coll('draws').d1.deleted);
  assert.strictEqual(env.textChecks.length, 0, '固定选项的原因不需要内容检测');
  // 旧版本留下的手写原因：留在数据库里，但不再下发给任何人
  env.coll('requests')[q.requestId].reason = '旧的手写原因';
  for (const uid of ['alice', 'bob', 'owner']) assert.strictEqual(ok(await env.call(uid, 'matchState', { matchId: r.matchId })).request.reason, '');
  ok(await env.call('bob', 'respondScoreChange', { requestId: q.requestId, accept: false, note: '原比分没有问题' }));
  ok(await env.call('alice', 'requestWithdraw', { drawId: 'd1', reason: '受伤' }));
  const wd = Object.values(env.coll('requests')).find((x) => x.type === 'withdraw');
  assert.strictEqual(ok(await env.call('owner', 'drawRequests', { drawId: 'd1' })).list.find((x) => x.type === 'withdraw').reason, '受伤');
  wd.reason = '旧的手写退赛原因';
  assert.strictEqual(ok(await env.call('owner', 'drawRequests', { drawId: 'd1' })).list.find((x) => x.type === 'withdraw').reason, '');
});
test('成员管理：不再接收「拒绝」；移除原因只能是固定选项；被移除的不登记回名单，手写的旧原因不下发', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    ok(await env.call('n1', 'memberStatus'));
    no(await env.call('admin', 'reviewMember', { uid: 'n1', approve: false, reason: '不认识这位球友' }), /没有要审核的申请/);
    assert.strictEqual(env.coll('members').n1.status, 'active');
    no(await env.call('admin', 'removeMember', { uid: 'alice', reason: '手写的移除原因' }), /固定选项/);
    ok(await env.call('admin', 'removeMember', { uid: 'alice', reason: '本人要求退出' }));
    ok(await env.call('alice', 'memberStatus'));
    assert.strictEqual(env.coll('members').alice.status, 'removed', '不登记回名单');
    Object.assign(env.coll('members').alice, { reason: '旧的手写移除原因' });
    assert.ok(!JSON.stringify(ok(await env.call('alice', 'memberStatus'))).includes('旧的手写移除原因'));
    const list = JSON.stringify(ok(await env.call('admin', 'listMembers')));
    assert.ok(!list.includes('旧的手写移除原因'));
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});
test('旧活动和比分：各读取接口保留手动名称，隐藏场地文字和处理原因，不修改原始战绩', async () => {
  const env = setup();
  Object.assign(env.coll('draws').d1, { title: '旧自定义活动', date: '2026-11-14', status: 'drawn', venue: '旧自定义球场', address: '旧地址',
    location: { latitude: 31, longitude: 121, name: '旧地图名', address: '旧地图地址' },
    slots: { '0-0': { date: '2026-11-14', time: '09:00', court: '旧场地文字' }, '0-1': { court: '2 号场' } },
    withdrawals: [{ entrant: 'Carl', stage: 'group', policy: 'walkover', reason: '旧私人退赛原因' }] });
  env.put('matches', { _id: 'legacy_title', drawId: 'd1', drawKey: '0-0', drawTitle: '旧自定义活动', date: '2026-11-14', type: 'single', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], sets: [{ a: 4, b: 1 }], winner: 'a', recordedBy: 'alice', resolution: { type: 'withdraw', reason: '旧私人处理原因' } });
  const draws = [
    ok(await env.call('alice', 'data', { op: 'get', coll: 'draws' })).data.find((d) => d._id === 'd1'),
    ok(await env.call('alice', 'data', { op: 'doc', coll: 'draws', id: 'd1' })).data,
    ok(await env.call('alice', 'drawDetail', { drawId: 'd1' })).draw,
  ];
  draws.forEach((d) => {
    assert.strictEqual(d.title, '旧自定义活动'); assert.strictEqual(d.venue, ''); assert.ok(!('address' in d));
    assert.strictEqual(d.withdrawals[0].reason, undefined);
    assert.deepStrictEqual(d.location, { latitude: 31, longitude: 121 });
    assert.strictEqual(d.slots['0-0'].court, ''); assert.strictEqual(d.slots['0-1'].court, '2 号场');
  });
  const matches = [
    ok(await env.call('alice', 'dataset')).matches.find((m) => m._id === 'legacy_title'),
    ok(await env.call('alice', 'data', { op: 'get', coll: 'matches' })).data.find((m) => m._id === 'legacy_title'),
    ok(await env.call('alice', 'data', { op: 'doc', coll: 'matches', id: 'legacy_title' })).data,
    ok(await env.call('alice', 'matchState', { matchId: 'legacy_title', detail: true })).match,
  ];
  matches.forEach((m) => { assert.strictEqual(m.drawTitle, '旧自定义活动'); assert.deepStrictEqual(m.sets, [{ a: 4, b: 1 }]); assert.strictEqual(m.resolution.reason, undefined); });
  assert.strictEqual(ok(await env.call('eve', 'drawRequests', { drawId: 'd1' })).withdrawals[0].reason, undefined);
  assert.strictEqual(env.coll('draws').d1.title, '旧自定义活动');
  assert.strictEqual(env.coll('matches').legacy_title.drawTitle, '旧自定义活动');
  assert.strictEqual(env.coll('matches').legacy_title.resolution.reason, '旧私人处理原因');
  assert.strictEqual(env.coll('draws').d1.withdrawals[0].reason, '旧私人退赛原因');
});
test('集合：云函数只访问项目进度里登记的集合（真实数据库里集合不存在会直接报错，内存数据库测不出来）；已删除的 5 个旧集合不再出现', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../cloudfunctions/tennis/index.js'), 'utf8');
  const consts = {};
  (src.match(/\b[A-Z_]+ = '[a-z_]+'/g) || []).forEach((x) => { const [k, v] = x.split(" = '"); consts[k] = v.slice(0, -1); });
  const used = new Set();
  (src.match(/\b(?:collection|getDoc|byIds|allDocs|cget)\((?:cache, )?(?:'[a-z_]+'|[A-Z_]+)(?=[),])/g) || []).forEach((x) => {
    const m = x.match(/'([a-z_]+)'$|\(([A-Z_]+)$|, ([A-Z_]+)$/); m[2] = m[2] || m[3]; used.add(m[1] || consts[m[2]]);
  });
  Object.keys({ matches: 1, players: 1, draws: 1, signups: 1, verified: 1 }).forEach((c) => used.add(c)); // 网关按 GW_READ 白名单读
  const doc = require('fs').readFileSync(require('path').join(__dirname, '../docs/项目进度.md'), 'utf8');
  const listed = new Set((doc.match(/^\| ([a-z_]+) \| /gm) || []).map((x) => x.slice(2, -3)));
  const missing = [...used].filter((c) => !listed.has(c));
  assert.deepStrictEqual(missing, [], '云函数用到了没登记的集合（要在控制台新建，并登记到项目进度的集合表）');
  ['reviews', 'bios', 'follows', 'event_contacts', 'event_photos'].forEach((c) => {
    assert.ok(!used.has(c) && !listed.has(c) && !new RegExp("'" + c + "'").test(src), c + ' 已经在控制台删除，代码不能再访问');
  });
  assert.ok(used.size >= 14, [...used].join(','));
});

test('活动：删除是软删除（仅管理员且必选删除原因），列表不再返回，申请作废；不再访问已删除的联系人 / 相册集合', async () => {
  const env = setup();
  env.put('requests', { _id: 'wd_1', type: 'withdraw', drawId: 'd1', status: 'pending' });
  no(await env.call('alice', 'removeDraw', { drawId: 'd1', reason: '活动取消' }), /管理员/);
  no(await env.call('owner', 'removeDraw', { drawId: 'd1', reason: '活动取消' }), /管理员/);
  no(await adminCall(env, 'owner', 'removeDraw', { drawId: 'd1' }), /原因/);
  ok(await adminCall(env, 'owner', 'removeDraw', { drawId: 'd1', reason: '活动取消' }));
  assert.ok(env.coll('draws').d1.deleted);
  assert.strictEqual(env.coll('requests').wd_1.status, 'cancelled');
  assert.ok(!('event_contacts' in env.store) && !('event_photos' in env.store), '集合已经删掉了：查不到也不会建');
  assert.deepStrictEqual(env.deletedFiles || [], []);
  assert.ok(Object.values(env.coll('requests')).some((x) => x.type === 'deleteDraw' && x.reason === '活动取消'), '留档');
  const list = ok(await env.call('alice', 'data', { op: 'get', coll: 'draws' })).data;
  assert.ok(list.every((x) => x._id !== 'd1'));
  assert.strictEqual(ok(await env.call('alice', 'data', { op: 'count', coll: 'draws' })).total, 1);
  no(await env.call('alice', 'data', { op: 'doc', coll: 'draws', id: 'd1' }));
  no(await env.call('alice', 'signUp', { drawId: 'd1' }), /删除/);
});

test('删除活动后它的比赛不再计入战绩（dataset 不下发），比分记录不删；5 分钟内管理员撤回删除后照常计入', async () => {
  const env = setup();
  // 云函数写的活动比分（没有 _openid）和一场日常比赛
  env.put('matches', { _id: 'em1', drawId: 'd1', drawKey: 'k0-0', type: 'single', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 6, b: 0 }], date: '2026-12-01', createdAt: 1 });
  env.put('matches', { _id: 'dm1', _openid: 'alice', type: 'single', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'b', sets: [{ a: 2, b: 6 }], date: '2026-12-02', createdAt: 2 });
  const ids = async () => ok(await env.call('alice', 'dataset', {})).matches.map((m) => m._id).sort();
  assert.deepStrictEqual(await ids(), ['dm1', 'em1']);
  ok(await adminCall(env, 'owner', 'removeDraw', { drawId: 'd1', reason: '活动取消' }));
  assert.deepStrictEqual(await ids(), ['dm1'], '删掉的活动的比赛不下发，日常比赛照常');
  assert.ok(env.coll('matches').em1, '比分记录还在');
  ok(await adminCall(env, 'owner', 'restoreDraw', { drawId: 'd1' }));
  assert.deepStrictEqual(await ids(), ['dm1', 'em1'], '撤回删除后照常计入');
});

/* ---------- 成员管理 ---------- */
test('成员管理：环境变量里的管理员总在「成员」里（即使以前申请过 / 被移除过）', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'boss,veg,ghost';
  try {
    env.put('players', { _id: 'p_veg', _openid: 'veg', self: true, name: '花椰菜', createdAt: 9 });
    env.put('members', { _id: 'veg', status: 'pending', name: '花椰菜', appliedAt: 1 }); // 先申请过，后来被设成管理员
    env.put('members', { _id: 'boss', status: 'removed', reason: 'x' });
    const d = ok(await env.call('boss', 'listMembers'));
    const act = d.active.filter((x) => x.admin).map((x) => x.uid).sort();
    assert.deepStrictEqual(act, ['boss', 'ghost', 'veg']);
    assert.strictEqual(d.active.find((x) => x.uid === 'veg').nickname, '花椰菜');
    assert.ok(!d.others.some((x) => x.uid === 'boss'));
    assert.strictEqual(d.active.find((x) => x.uid === 'ghost').uidTail, 'ghost'); // 没有资料的显示 ID 尾号
    assert.ok(!Object.prototype.hasOwnProperty.call(d, 'adminConfig'), '不再返回管理员配置诊断数据');
    // 同一账号有重复资料时，取最早的那条（和其他页面一致），与数据库返回顺序无关
    env.put('players', { _id: 'a_dup', _openid: 'veg', self: true, name: '旧的重复资料', createdAt: 99 });
    const keys = Object.keys(env.coll('players'));
    const reordered = {}; ['a_dup'].concat(keys.filter((k) => k !== 'a_dup')).forEach((k) => { reordered[k] = env.coll('players')[k]; });
    env.store.players = reordered;
    const d3 = ok(await env.call('boss', 'listMembers'));
    assert.strictEqual(d3.active.find((x) => x.uid === 'veg').nickname, '花椰菜');
    no(await env.call('alice', 'listMembers'), /管理员/);
    // 中文逗号、引号也能识别
    process.env.ADMIN_OPENIDS = '"boss"，veg；ghost';
    const d2 = ok(await env.call('boss', 'listMembers'));
    assert.deepStrictEqual(d2.active.filter((x) => x.admin).map((x) => x.uid).sort(), ['boss', 'ghost', 'veg']);
    assert.ok(!Object.prototype.hasOwnProperty.call(d2, 'adminConfig'));
    assert.ok(ok(await env.call('veg', 'memberStatus')).isAdmin);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('活动申请列表：活动的审计留档再多，也不会把退赛申请挤掉（drawRequests / drawDetail 一致）', async () => {
  const env = setup();
  env.coll('draws').d1.status = 'drawn';
  for (let i = 0; i < 300; i++) env.put('requests', { _id: 'log' + i, type: i % 2 ? 'edit' : 'manualDraw', drawId: 'd1', by: 'owner', status: 'done', createdAt: 1000 + i });
  env.put('requests', { _id: 'wdA', type: 'withdraw', drawId: 'd1', requesterId: 'alice', entrant: 'Alice', status: 'pending', reason: '受伤', createdAt: 5 });
  env.put('requests', { _id: 'wdB', type: 'withdraw', drawId: 'd1', requesterId: 'bob', entrant: 'Bob', status: 'rejected', reason: '受伤', createdAt: 6 });
  env.put('requests', { _id: 'wdX', type: 'withdraw', drawId: 'd2', requesterId: 'alice', status: 'pending', createdAt: 7 });
  const o = ok(await env.call('owner', 'drawRequests', { drawId: 'd1' }));
  assert.deepStrictEqual(o.list.map((x) => x.id), ['wdB', 'wdA'], '发起人看到全部退赛申请（新的在前），不含审计留档、不含别的活动');
  assert.deepStrictEqual(ok(await env.call('alice', 'drawRequests', { drawId: 'd1' })).list.map((x) => x.id), ['wdA']);
  assert.deepStrictEqual(ok(await env.call('eve', 'drawRequests', { drawId: 'd1' })).list, []);
  const b = ok(await env.call('owner', 'drawDetail', { drawId: 'd1' }));
  assert.deepStrictEqual(b.requests.list.map((x) => x.id), ['wdB', 'wdA']);
});
test('活动申请列表：申请人昵称批量取，只看自己的（发起人看全部）', async () => {
  const env = setup();
  env.coll('draws').d1.status = 'drawn';
  env.put('requests', { _id: 'r1', type: 'withdraw', drawId: 'd1', requesterId: 'alice', status: 'pending', createdAt: 1 });
  env.put('requests', { _id: 'r2', type: 'withdraw', drawId: 'd1', requesterId: 'bob', status: 'pending', createdAt: 2 });
  const o = ok(await env.call('owner', 'drawRequests', { drawId: 'd1' }));
  assert.deepStrictEqual(o.list.map((x) => x.requester), ['Bob', 'Alice']);
  const a = ok(await env.call('alice', 'drawRequests', { drawId: 'd1' }));
  assert.deepStrictEqual(a.list.map((x) => x.id), ['r1']);
});
test('相册已停用：不能读取照片数量；检测推送只处理球员照片，不会发布旧相册图片', async () => {
  const env = setup();
  env.put('event_photos', { _id: 'ph1', drawId: 'd1', status: 'checking', traceId: 'trace1' });
  const before = JSON.stringify(env.store);
  no(await env.call('alice', 'eventPhotoCount', { drawId: 'd1' }), /未知操作/);
  assert.strictEqual(await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } }), 'success');
  delete env.store.avatar_checks; // 查不存在的记录时 mock 会建一个空集合
  assert.strictEqual(JSON.stringify(env.store), before);
});


test('已移除的操作：调用一律按未知操作拒绝（清空战绩、旧准入页、数据核对、清除全部球拍）', async () => {
  const env = setup();
  for (const a of ['ping', 'applyMember', 'acceptInvite', 'auditSignups', 'racketClear']) no(await adminCall(env, 'owner', a, { confirm: true }), /未知操作/);
  no(await adminCall(env, 'owner', 'resetScores', { confirm: '清空全部战绩' }), /未知操作/);
});

/* ---------- 邀请码、日期 ---------- */
test('成员记录读取超时（2026-12-04）：入口不看成员记录，普通操作照常；查状态读不到回服务器出错，不改写成员记录、不把被移除的登记回来', async () => {
  const env = setup();
  env.coll('members').bob.status = 'removed';
  const before = JSON.stringify(env.coll('members'));
  const down = (c) => { if (c === 'members') throw new Error('timeout'); }; // 按编号读、按条件查都读不到成员记录
  env.beforeDocGet = env.beforeQuery = down;
  ok(await env.call('alice', 'mySignups'));
  ok(await env.call('newbie', 'mySignups'));
  for (const uid of ['alice', 'bob', 'newbie']) {
    const r = await env.call(uid, 'memberStatus');
    assert.ok(r.ok === false && !('status' in r), `${uid}：${JSON.stringify(r)}`);
    assert.match(r.error, /服务器出错/);
  }
  assert.strictEqual(JSON.stringify(env.coll('members')), before, '读不到时不登记、不把被移除的改回、不覆盖');
  env.beforeDocGet = env.beforeQuery = null;
  ok(await env.call('newbie', 'memberStatus'));
  assert.strictEqual(env.coll('members').newbie.status, 'active');
  ok(await env.call('bob', 'memberStatus'));
  assert.strictEqual(env.coll('members').bob.status, 'removed');
});
test('第一次打开：成员记录没写进去（超时）查状态回服务器出错、别的操作照常，下次查状态照常登记；同一人几个请求同时到只有一条记录', async () => {
  const env = setup();
  env.beforeDocWrite = (c) => { if (c === 'members') throw new Error('timeout'); };
  no(await env.call('z1', 'memberStatus'), /服务器出错/);
  ok(await env.call('z1', 'mySignups'));
  assert.ok(!env.coll('members').z1);
  env.beforeDocWrite = null;
  ok(await env.call('z1', 'memberStatus'));
  assert.deepStrictEqual([env.coll('members').z1.status, env.coll('members').z1.source], ['active', 'open']);
  const many = await Promise.all([1, 2, 3].map(() => env.call('z4', 'memberStatus')));
  many.forEach(ok);
  assert.strictEqual(env.coll('members').z4.status, 'active');
});
test('第一次打开后在资料页设置昵称：最多 10 个字；保存资料昵称后成员名单里的昵称跟着改', async () => {
  const env = setup();
  ok(await env.call('y1', 'memberStatus')); // 启动时查状态：登记进名单
  assert.strictEqual(env.coll('members').y1.name, '');
  no(await env.call('y1', 'saveProfile', { name: '一二三四五六七八九十一', gender: 'm' }), /最多 10 个字/);
  ok(await env.call('y1', 'saveProfile', { name: '网球小王', gender: 'm' }));
  assert.strictEqual(env.coll('members').y1.name, '网球小王');
  assert.strictEqual(env.coll('members').y1.status, 'active', '只改昵称，不动成员状态');
  ok(await env.call('y1', 'saveProfile', { name: '网球大王', gender: 'm' }));
  assert.strictEqual(env.coll('members').y1.name, '网球大王');
});
test('日期：默认日期按北京时间（UTC 早上也不会变成前一天）', async () => {
  const env = setup();
  env.coll('draws').d1.status = 'drawn';
  env.coll('draws').d1.entrants = ['Alice', 'Bob'];
  env.coll('draws').d1.lines = [{ name: 'Alice' }, { name: 'Bob' }];
  env.coll('draws').d1.size = 2;
  env.put('signups', { _id: 'sa', _openid: 'alice', drawId: 'd1', name: 'Alice' });
  env.put('signups', { _id: 'sb', _openid: 'bob', drawId: 'd1', name: 'Bob' });
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 10, 9, 23, 30); // 北京时间 11 月 10 日 07:30
  try {
    const r = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd1', key: '0-0', sets: [{ a: 4, b: 2 }] }));
    assert.strictEqual(env.coll('matches')[r.matchId].date, '2026-11-10');
  } finally { Date.now = realNow; }
});

/* ---------- 活动详情一次取齐 ---------- */
test('drawDetail：各部分和原来分开调用的结果一致；不再返回联系人；已删除的活动拿不到', async () => {
  const env = setup();
  ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
  ok(await env.call('bob', 'signUp', { drawId: 'd1' }));
  // 联系人功能已删除：旧数据不返回，保存是空操作（旧版小程序还会调用）
  env.put('event_contacts', { _id: 'd1', name: '王教练', phone: '13800000000', wechat: 'wx1', visibility: 'all' });
  no(await env.call('owner', 'saveContact', { drawId: 'd1', contact: { name: '李四', phone: '13900000000' } }), /未知操作/);
  assert.strictEqual(env.coll('event_contacts').d1.phone, '13800000000', '不再写入');
  env.put('event_photos', { _id: 'ph1', drawId: 'd1', status: 'pass' });
  env.put('event_photos', { _id: 'ph2', drawId: 'd1', status: 'checking' });
  for (const u of ['alice', 'eve', 'owner']) {
    const r = ok(await env.call(u, 'drawDetail', { drawId: 'd1' }));
    assert.strictEqual(r.draw._id, 'd1');
    assert.deepStrictEqual(r.signups.map((s) => s._openid), ['alice', 'bob']);
    assert.strictEqual(r.profile._openid, u);
    assert.strictEqual(r.contact, undefined);
    no(await env.call(u, 'getContact', { drawId: 'd1' }), /未知操作/);
    assert.ok(!/13800000000|wx1|王教练/.test(JSON.stringify(r)));
    assert.strictEqual(r.photoCount, undefined);
    assert.strictEqual(r.requests, null, '报名阶段没有退赛申请');
  }
  // 签表生成后带上退赛申请（和 drawRequests 一致）；积分活动仅管理员随 drawDetail 带上 cup 结算信息
  env.coll('draws').d1.status = 'drawn';
  const rq = ok(await env.call('alice', 'drawRequests', { drawId: 'd1' }));
  delete rq.ok;
  assert.deepStrictEqual(ok(await env.call('alice', 'drawDetail', { drawId: 'd1' })).requests, rq);
  env.coll('draws').d1.cup = { kind: 'weekly', pointGroup: 'open', scoreVersion: 2 };
  env.coll('draws').d1.mode = 'bracket';
  env.coll('draws').d1.size = 4;
  env.coll('draws').d1.entrants = ['Alice', 'Bob'];
  env.coll('draws').d1.lines = D.makeBracket(['Alice', 'Bob'], [], 4);
  assert.strictEqual(ok(await env.call('alice', 'drawDetail', { drawId: 'd1' })).cup, null, '普通成员 drawDetail 不带 cup');
  assert.strictEqual(ok(await env.call('owner', 'drawDetail', { drawId: 'd1' })).cup, null, '非管理员发起人 drawDetail 不带 cup');
  const cf = ok(await adminCall(env, 'owner', 'cupFromDraw', { drawId: 'd1' }));
  delete cf.ok;
  assert.deepStrictEqual(ok(await adminCall(env, 'owner', 'drawDetail', { drawId: 'd1' })).cup, cf, '管理员 drawDetail 一次带回积分结算状态且与 cupFromDraw 一致');
  // 新用户也能看（12-17 起不看成员记录）；已删除、不存在的拿不到
  ok(await env.call('stranger', 'drawDetail', { drawId: 'd1' }));
  env.coll('draws').d1.deleted = true;
  no(await env.call('alice', 'drawDetail', { drawId: 'd1' }), /不存在/);
  no(await env.call('alice', 'drawDetail', { drawId: 'nope' }), /不存在/);
});

test('mySignups：返回自己报的和被搭档带上的，不含别人的', async () => {
  const env = setup();
  ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
  ok(await env.call('bob', 'signUp', { drawId: 'd2', partnerId: 'alice' }));
  ok(await env.call('eve', 'signUp', { drawId: 'd1' }));
  const r = ok(await env.call('alice', 'mySignups'));
  assert.deepStrictEqual(r.list.map((s) => s.drawId).sort(), ['d1', 'd2']);
  assert.ok(r.list.every((s) => s._openid === 'alice' || s.partnerId === 'alice'));
  assert.deepStrictEqual(ok(await env.call('stranger', 'mySignups')).list, [], '新用户也能调，只有自己的（没有）');
});
test('mySignups 带 waiting（1.3.0 不漏消息）：和活动详情的候补算法一致；取消后递补；不设上限没有候补；已生成对阵 / 已结束的不带', async () => {
  const E = require('../utils/event');
  const env = setup();
  env.put('draws', { _id: 'd9', _openid: 'owner', title: '两签', status: 'signup', type: 'single', mode: 'bracket', size: 2 });
  for (const u of ['alice', 'bob', 'eve']) ok(await env.call(u, 'signUp', { drawId: 'd9' }));
  const w = async (u) => ok(await env.call(u, 'mySignups')).list.find((x) => x.drawId === 'd9').waiting;
  assert.deepStrictEqual([await w('alice'), await w('bob'), await w('eve')], [false, false, true]);
  // 和活动详情（drawDetail 的完整名单 + E.signupStatus）一致
  const det = ok(await env.call('alice', 'drawDetail', { drawId: 'd9' }));
  const st = E.signupStatus(det.draw, det.signups);
  const eve = det.signups.find((x) => x._openid === 'eve');
  assert.ok(st.wait[eve._id]);
  // bob 取消：eve 递补
  ok(await env.call('bob', 'cancelSignup', { drawId: 'd9' }));
  assert.strictEqual(await w('eve'), false);
  // 被搭档带上的也带（双打 4 人名额，第 3 队候补）
  for (const [u, p] of [['alice', 'bob'], ['eve', 'carl'], ['owner', '']]) ok(await env.call(u, 'signUp', p ? { drawId: 'd2', partnerId: p } : { drawId: 'd2' }));
  const asPartner = ok(await env.call('carl', 'mySignups')).list.find((x) => x.drawId === 'd2');
  assert.strictEqual(asPartner.waiting, false);
  // 不设上限：没有候补
  env.put('draws', { _id: 'd10', _openid: 'owner', title: '不限', status: 'signup', type: 'single', mode: 'groups', groupCount: 2, limit: 0 });
  ok(await env.call('alice', 'signUp', { drawId: 'd10' }));
  assert.strictEqual(ok(await env.call('alice', 'mySignups')).list.find((x) => x.drawId === 'd10').waiting, false);
  // 已生成对阵 / 已提前结束：不带 waiting
  Object.assign(env.coll('draws').d10, { endedAt: 5 });
  Object.assign(env.coll('draws').d9, { status: 'drawn' });
  const list = ok(await env.call('alice', 'mySignups')).list;
  assert.ok(list.filter((x) => x.drawId === 'd9' || x.drawId === 'd10').every((x) => x.waiting === undefined));
  // 报名中就被删除的活动：不带 waiting（不读它的名单）
  env.put('draws', { _id: 'd11', _openid: 'owner', title: '删了', status: 'signup', type: 'single', mode: 'groups', groupCount: 2, limit: 4 });
  ok(await env.call('alice', 'signUp', { drawId: 'd11' }));
  assert.strictEqual(ok(await env.call('alice', 'mySignups')).list.find((x) => x.drawId === 'd11').waiting, false);
  Object.assign(env.coll('draws').d11, { deleted: true });
  assert.strictEqual(ok(await env.call('alice', 'mySignups')).list.find((x) => x.drawId === 'd11').waiting, undefined);
});
test('matchState（detail）：顺带返回比赛记录和状态；不带 detail 时不返回', async () => {
  const env = setup();
  env.put('matches', { _id: 'm1', _openid: 'alice', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: 1 }], date: '2026-11-01', createdAt: 5 });
  const plain = ok(await env.call('bob', 'matchState', { matchId: 'm1' }));
  assert.ok(!('match' in plain) && !('status' in plain));
  const d = ok(await env.call('bob', 'matchState', { matchId: 'm1', detail: true }));
  assert.strictEqual(d.match._id, 'm1'); assert.strictEqual(d.status, 'official'); // 日常比赛录入即生效
  ['match', 'status', 'changes'].forEach((k) => delete d[k]);
  assert.deepStrictEqual(d, plain);
  ok(await env.call('bob', 'confirmResult', { matchId: 'm1' }));
  assert.strictEqual(ok(await env.call('bob', 'matchState', { matchId: 'm1', detail: true })).status, 'official');
  delete env.coll('verified').m1; // 两方已确认，但快照因旧数据等原因缺失：本次查询会补齐
  assert.strictEqual(ok(await env.call('bob', 'matchState', { matchId: 'm1', detail: true })).status, 'official');
  const gone = ok(await env.call('bob', 'matchState', { matchId: 'nope', detail: true }));
  assert.strictEqual(gone.match, null); assert.strictEqual(gone.status, '');
});

test('drawDetail：超过 1000 条报名也读全；退赛申请严格保持原有可见范围', async () => {
  const env = setup();
  for (let i = 1004; i >= 0; i--) env.put('signups', { _id: 's' + i, drawId: 'd1', _openid: 'u' + i, createdAt: i });
  const r = ok(await env.call('owner', 'drawDetail', { drawId: 'd1' }));
  assert.strictEqual(r.signups.length, 1005);
  assert.strictEqual(r.signups[0]._id, 's0');
  assert.strictEqual(r.signups[1004]._id, 's1004');
  env.coll('draws').d1.status = 'drawn';
  for (const uid of ['alice', 'bob']) env.put('requests', { _id: uid, drawId: 'd1', requesterId: uid, type: 'withdraw', status: 'pending', reason: uid, createdAt: 1 });
  for (const uid of ['owner', 'alice', 'eve']) {
    const b = ok(await env.call(uid, 'drawDetail', { drawId: 'd1' }));
    const old = ok(await env.call(uid, 'drawRequests', { drawId: 'd1' })); delete old.ok;
    assert.deepStrictEqual(b.requests, old);
    assert.strictEqual(b.requests.list.length, uid === 'owner' ? 2 : uid === 'alice' ? 1 : 0);
  }
});
test('matchState：弃权退赛也返回发起人身份；新用户也能看、不是发起人', async () => {
  const env = setup();
  for (const outcome of ['walkover', 'retired']) {
    env.put('matches', { _id: 'special', drawId: 'd1', drawKey: '0-0', outcome, recordedBy: 'alice', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: 0 }] });
    assert.strictEqual(ok(await env.call('owner', 'matchState', { matchId: 'special', detail: true })).isOwner, true);
    assert.strictEqual(ok(await env.call('alice', 'matchState', { matchId: 'special', detail: true })).isOwner, false);
  }
  // 新用户也能看（12-17 起不看成员记录），不是发起人
  assert.strictEqual(ok(await env.call('stranger', 'matchState', { matchId: 'special', detail: true })).isOwner, false);
});

test('管理员可以编辑 / 删除别人的活动：留档；删除必须填原因；其他活动操作仍然不行', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('draws', { _id: 'd9', _openid: 'owner', title: '周末赛', status: 'signup', type: 'single', mode: 'bracket', size: 4 });
    env.put('event_contacts', { _id: 'd9', name: '张三', phone: '13800000000', visibility: 'participants' });
    // 普通成员不行
    no(await env.call('alice', 'updateDrawInfo', { drawId: 'd9', info: { title: '周末赛' } }));
    no(await env.call('alice', 'removeDraw', { drawId: 'd9', reason: '活动取消' }));
    // 管理员编辑：成功、留档；手填的地址不再保存
    ok(await env.call('admin', 'updateDrawInfo', { drawId: 'd9', info: { title: '月度赛', date: '2026-11-22', venue: '新球场', address: '某某路 1 号' } }));
    assert.strictEqual(env.coll('draws').d9.title, '月度赛');
    assert.strictEqual(env.coll('draws').d9.address, undefined);
    const log = Object.values(env.coll('requests')).find((x) => x.type === 'adminEditDraw');
    assert.strictEqual(log.before.title, '周末赛'); assert.strictEqual(log.after.title, '月度赛'); assert.strictEqual(log.after.venue, '');
    // 管理员不能生成签表、处理退赛
    no(await env.call('admin', 'generateDraw', { drawId: 'd9', draw: {} }), /发起人|管理员/);
    no(await env.call('admin', 'handleWithdraw', { drawId: 'd9', entrant: 'x', approve: true, reason: '受伤' }), /发起人/);
    // 管理员删除：无论是否是发起人都必须选 E.REASONS.drop 原因；非管理员旧活动发起人不能删
    no(await env.call('admin', 'removeDraw', { drawId: 'd9' }), /原因/);
    no(await env.call('admin', 'removeDraw', { drawId: 'd9', reason: '受伤' }), /固定选项/);
    ok(await env.call('admin', 'removeDraw', { drawId: 'd9', reason: '重复创建' }));
    assert.ok(env.coll('draws').d9.deleted && env.coll('draws').d9.deletedByAdmin);
    const dl = Object.values(env.coll('requests')).find((x) => x.type === 'deleteDraw');
    assert.ok(dl.byAdmin && dl.reason === '重复创建');
    env.put('draws', { _id: 'd8', _openid: 'owner', title: 'T', status: 'signup', type: 'single', mode: 'bracket', size: 4 });
    no(await env.call('owner', 'removeDraw', { drawId: 'd8', reason: '活动取消' }), /管理员/);
    // 管理员删除自己发起的活动也必须选删除原因
    env.put('draws', { _id: 'd7', _openid: 'admin', title: 'Own', status: 'signup', type: 'single', mode: 'bracket', size: 4 });
    no(await env.call('admin', 'removeDraw', { drawId: 'd7' }), /原因/);
    ok(await env.call('admin', 'removeDraw', { drawId: 'd7', reason: '创建错了' }));
    assert.strictEqual(env.coll('draws').d7.deleteReason, '创建错了');
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('撤回删除：仅管理员在 5 分钟内可撤回；活动恢复，删除时作废的申请恢复成待处理；留档；重复撤回不改动；超时与卸任管理员拒绝', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('draws', { _id: 'd9', _openid: 'owner', title: '周末赛', status: 'signup', type: 'single', mode: 'bracket', size: 4 });
    env.put('requests', { _id: 'r1', drawId: 'd9', type: 'withdraw', status: 'pending', by: 'alice' });
    env.put('requests', { _id: 'r2', drawId: 'd9', type: 'withdraw', status: 'rejected', by: 'bob' });
    // 管理员误删
    ok(await env.call('admin', 'removeDraw', { drawId: 'd9', reason: '重复创建' }));
    assert.strictEqual(env.coll('requests').r1.status, 'cancelled');
    // 非管理员（含旧活动发起人）不能撤回
    no(await env.call('alice', 'restoreDraw', { drawId: 'd9' }), /管理员/);
    no(await env.call('owner', 'restoreDraw', { drawId: 'd9' }), /管理员/);
    assert.ok(env.coll('draws').d9.deleted);
    // 管理员 5 分钟内撤回：活动恢复、作废的申请恢复，别的申请不动
    ok(await env.call('admin', 'restoreDraw', { drawId: 'd9' }));
    const d = env.coll('draws').d9;
    assert.ok(!d.deleted && d.deleteReason === undefined && d.deletedBy === undefined);
    assert.strictEqual(env.coll('requests').r1.status, 'pending');
    assert.strictEqual(env.coll('requests').r2.status, 'rejected');
    const log = Object.values(env.coll('requests')).find((x) => x.type === 'restoreDraw');
    assert.ok(log && log.by === 'admin' && log.byAdmin && log.deleteReason === '重复创建');
    // 已恢复后：非管理员仍被权限拦截；管理员再撤回返回 same 且不重复留档
    no(await env.call('alice', 'restoreDraw', { drawId: 'd9' }), /管理员/);
    assert.strictEqual(ok(await env.call('admin', 'restoreDraw', { drawId: 'd9' })).same, true);
    assert.strictEqual(Object.values(env.coll('requests')).filter((x) => x.type === 'restoreDraw').length, 1);
    // 超过 5 分钟撤回窗口：管理员也被拒绝
    ok(await env.call('admin', 'removeDraw', { drawId: 'd9', reason: '活动取消' }));
    env.coll('draws').d9.deletedAt = Date.now() - (5 * 60 * 1000 + 1000);
    no(await env.call('admin', 'restoreDraw', { drawId: 'd9' }), /5 分钟/);
    assert.ok(env.coll('draws').d9.deleted);
    // 卸任管理员即使在 5 分钟内、且是原删除人，也不能撤回
    env.coll('draws').d9.deletedAt = Date.now();
    process.env.ADMIN_OPENIDS = 'other_admin';
    no(await env.call('admin', 'restoreDraw', { drawId: 'd9' }), /管理员/);
    process.env.ADMIN_OPENIDS = 'admin';
    no(await env.call('admin', 'restoreDraw', { drawId: 'nope' }), /不存在/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('置顶活动：只有管理员；置顶写 pinnedAt、取消去掉；留档；重复操作不改动；已删除的不能置顶', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('draws', { _id: 'd9', _openid: 'owner', title: '周末赛', status: 'signup', type: 'single', mode: 'bracket', size: 4 });
    no(await env.call('alice', 'pinDraw', { drawId: 'd9', pinned: true }));
    no(await env.call('owner', 'pinDraw', { drawId: 'd9', pinned: true }), /管理员/);
    ok(await env.call('admin', 'pinDraw', { drawId: 'd9', pinned: true }));
    assert.ok(env.coll('draws').d9.pinnedAt > 0);
    assert.strictEqual(ok(await env.call('admin', 'pinDraw', { drawId: 'd9', pinned: true })).same, true);
    // 成员读活动列表能看到置顶标记
    const list = ok(await adminCall(env, 'alice', 'data', { op: 'get', coll: 'draws' }));
    assert.ok((list.data || list).find((d) => d._id === 'd9').pinnedAt > 0);
    ok(await env.call('admin', 'pinDraw', { drawId: 'd9', pinned: false }));
    assert.strictEqual(env.coll('draws').d9.pinnedAt, undefined);
    assert.strictEqual(Object.values(env.coll('requests')).filter((x) => x.type === 'pinDraw').length, 2);
    ok(await env.call('admin', 'removeDraw', { drawId: 'd9', reason: '重复创建' }));
    no(await env.call('admin', 'pinDraw', { drawId: 'd9', pinned: true }), /已删除/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('提前结束 / 恢复活动：发起人或管理员可按固定原因提前结束，保留已录比分、拦截未打场次录分并从「我的下一场」移出，可随时恢复', async () => {
  const env = setup();
  const NX = require('../utils/next-match');
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    env.put('members', { _id: 'admin', status: 'active' });
    env.put('draws', {
      _id: 'd10', _openid: 'owner', title: '雨天周赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4,
      date: '2026-11-25', entrants: ents, lines: ents.map((n) => ({ name: n })),
      uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' },
    });
    // 先打完一场半决赛（0-0）
    const m1 = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd10', key: '0-0', sets: [{ a: 4, b: 1 }], date: '2026-11-25' }));
    // Carl 提交了一条待处理的退赛申请
    const wr = ok(await env.call('carl', 'requestWithdraw', { drawId: 'd10', reason: '天气原因' }));
    // 结束前：Carl 在「我的下一场」能看到 0-1
    assert.ok(NX.nextMatch([Object.assign({}, env.coll('draws').d10)], Object.values(env.coll('matches')), 'carl', [], '2026-11-25'));

    // 普通成员不能提前结束；手写原因不能通过
    no(await env.call('alice', 'closeDraw', { drawId: 'd10', closed: true, reason: '天气原因' }), /发起人或管理员/);
    no(await env.call('owner', 'closeDraw', { drawId: 'd10', closed: true, reason: '随便手写' }), /固定选项/);

    // 管理员先置顶该活动
    ok(await env.call('admin', 'pinDraw', { drawId: 'd10', pinned: true }));
    assert.ok(env.coll('draws').d10.pinnedAt > 0);

    // 发起人按「天气原因」提前结束：自动取消置顶
    const r1 = ok(await env.call('owner', 'closeDraw', { drawId: 'd10', closed: true, reason: '天气原因' }));
    assert.strictEqual(r1.ended, true);
    assert.strictEqual(r1.endReason, '天气原因');
    assert.strictEqual(r1.unpinned, true);
    assert.ok(env.coll('draws').d10.endedAt > 0);
    assert.strictEqual(env.coll('draws').d10.pinnedAt, undefined, '提前结束应自动取消置顶');
    assert.strictEqual(env.coll('requests')[wr.requestId].status, 'cancelled');
    assert.strictEqual(ok(await env.call('owner', 'closeDraw', { drawId: 'd10', closed: true, reason: '天气原因' })).same, true);

    // 已录比分完整保留，未打场次（0-1）不能录分 / 排场 / 退赛，也不再出现在「我的下一场」
    assert.ok(env.coll('matches')[m1.matchId], '已录比分照常保留');
    no(await env.call('carl', 'recordEventMatch', { drawId: 'd10', key: '0-1', sets: [{ a: 4, b: 2 }] }), /已提前结束/);
    no(await env.call('owner', 'resolveFixture', { drawId: 'd10', key: '0-1', kind: 'walkover', loser: 'a', reason: '天气原因' }), /已提前结束/);
    no(await env.call('owner', 'setFixtureSlot', { drawId: 'd10', key: '0-1', slot: { time: '10:00' } }), /已提前结束/);
    no(await env.call('eve', 'requestWithdraw', { drawId: 'd10', reason: '天气原因' }), /已提前结束/);
    assert.strictEqual(NX.nextMatch([Object.assign({}, env.coll('draws').d10)], Object.values(env.coll('matches')), 'carl', [], '2026-11-25'), null);

    // 管理员恢复活动：去掉 endedAt，挂起退赛申请恢复，不自动恢复置顶，未打场次重新可录分
    ok(await env.call('admin', 'closeDraw', { drawId: 'd10', closed: false }));
    assert.strictEqual(env.coll('draws').d10.endedAt, undefined);
    assert.strictEqual(env.coll('draws').d10.endReason, undefined);
    assert.strictEqual(env.coll('draws').d10.pinnedAt, undefined, '恢复活动不自动恢复置顶');
    assert.strictEqual(env.coll('requests')[wr.requestId].status, 'pending');
    ok(await env.call('carl', 'recordEventMatch', { drawId: 'd10', key: '0-1', sets: [{ a: 4, b: 2 }], date: '2026-11-25' }));
    const closeLogs = Object.values(env.coll('requests')).filter((x) => x.type === 'closeDraw');
    assert.strictEqual(closeLogs.length, 2);
    assert.strictEqual(closeLogs.find((x) => x.closed === true).unpinned, true);

    // 报名中提前结束（未置顶）：不能再报名，也不能取消报名
    env.coll('draws').d11 = { _id: 'd11', _openid: 'owner', title: '报名中活动', date: '2026-11-26', mode: 'bracket', size: 4, status: 'signup', rules: { group: { bestOf: 1, setGames: 4, noAd: true, tb: 7 } } };
    ok(await env.call('alice', 'signUp', { drawId: 'd11' }));
    const r2 = ok(await env.call('owner', 'closeDraw', { drawId: 'd11', closed: true, reason: '天气原因' }));
    assert.strictEqual(r2.unpinned, false);
    no(await env.call('bob', 'signUp', { drawId: 'd11' }), /已提前结束/);
    no(await env.call('alice', 'cancelSignup', { drawId: 'd11' }), /已提前结束/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});
// 某次读取发生时（第一次满足 match），另一个请求紧接着完整跑完；hook 是 mock-cloud 的 afterDocGet / beforeQuery / afterQuery。
// box.result 是插进去那次的结果；check 有的话当场核对
function runOn(env, hook, match, call, check) {
  const box = { result: null };
  let done = false;
  env[hook] = async (c, x) => {
    if (done || !match(c, x)) return;
    done = true;
    const who = env.openid;
    box.result = await env.call(...call);
    env.openid = who;
    if (check) check(box.result);
  };
  return box;
}
// 某次读取发生时，发起人紧接着提前结束活动
const closeOn = (env, drawId, hook, match) => runOn(env, hook, match, ['owner', 'closeDraw', { drawId, closed: true, reason: '天气原因' }], ok);
// 这次操作第一次读到活动之后（读到的还没结束），发起人紧接着提前结束
const closeRightAfterRead = (env, drawId) => closeOn(env, drawId, 'afterDocGet', (c, id) => c === 'draws' && id === drawId);
test('提前结束和报名 / 取消报名 / 生成对阵同时发生（2026-12-04）：读完活动之后、提交之前被提前结束，三个操作都拒绝，名单和对阵不变；恢复后照常', async () => {
  const env = setup();
  env.coll('draws').d1.size = 4;
  for (const u of ['alice', 'bob', 'carl', 'eve']) ok(await env.call(u, 'signUp', { drawId: 'd1' }));
  const state = () => {
    const d = env.coll('draws').d1;
    return JSON.stringify([env.coll('signups'), d.status, d.entrants, d.lines, d.drawVersion, d.rosterVersion]);
  };
  const bracket = (names) => ({ entrants: names, seeds: [], teams: {}, lines: D.makeBracket(names, [], 4), uidOf: {}, avatars: {} });
  const attempts = [
    () => env.call('owner', 'signUp', { drawId: 'd1' }),
    () => env.call('alice', 'cancelSignup', { drawId: 'd1' }),
    () => adminCall(env, 'owner', 'generateDraw', { drawId: 'd1', draw: bracket(['Alice', 'Bob', 'Carl', 'Eve']) }),
  ];
  for (const run of attempts) {
    const before = state();
    closeRightAfterRead(env, 'd1');
    no(await run(), /已提前结束/);
    env.afterDocGet = null;
    assert.ok(env.coll('draws').d1.endedAt > 0, '确实是在操作中途结束的');
    assert.strictEqual(state(), before, '报名名单和对阵保持原状');
    ok(await env.call('owner', 'closeDraw', { drawId: 'd1', closed: false }));
  }
  // 恢复后三个操作照常
  ok(await env.call('alice', 'cancelSignup', { drawId: 'd1' }));
  ok(await env.call('owner', 'signUp', { drawId: 'd1' }));
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: 'd1', draw: bracket(['Bob', 'Carl', 'Eve', 'Owner']) }));
  assert.strictEqual(env.coll('draws').d1.status, 'drawn');
});
test('提前结束和录分 / 判弃权同时发生（2026-12-04）：读完活动之后、提交之前被提前结束，没打的场次不写入比分或弃权；已打的场次照常能改；恢复后照常', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) });
  ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
  const E = require('../utils/event');
  const [f, g] = E.scheduleOf(Object.assign({}, env.coll('draws').d5), []).filter((x) => x.ready);
  const [ua, uc] = [f.aMembers[0], g.aMembers[0]].map((n) => n.toLowerCase());
  ok(await env.call(uc, 'recordEventMatch', { drawId: 'd5', key: g.key, sets: [{ a: 4, b: 2 }] })); // g 已经打完，f 还没打
  const matches = () => JSON.stringify(env.coll('matches'));
  const attempts = [
    [() => env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }), /已提前结束，未打场次不再录分/],
    [() => env.call('owner', 'resolveFixture', { drawId: 'd5', key: f.key, kind: 'walkover', loser: 'b', reason: '未到场' }), /已提前结束，未打场次不再处理/],
  ];
  for (const [run, re] of attempts) {
    const before = matches();
    closeRightAfterRead(env, 'd5');
    no(await run(), re);
    env.afterDocGet = null;
    assert.ok(env.coll('draws').d5.endedAt > 0, '确实是在操作中途结束的');
    assert.strictEqual(matches(), before, '没打的场次没有写入');
    ok(await env.call('owner', 'closeDraw', { drawId: 'd5', closed: false }));
  }
  // 已打的场次：中途被提前结束也照常能改（和结束之后的规则一致：只拦没打的）
  closeRightAfterRead(env, 'd5');
  ok(await env.call(uc, 'recordEventMatch', { drawId: 'd5', key: g.key, sets: [{ a: 4, b: 0 }] }));
  env.afterDocGet = null;
  assert.ok(env.coll('draws').d5.endedAt > 0);
  assert.deepStrictEqual(Object.values(env.coll('matches')).filter((m) => m.drawKey === g.key).map((m) => [m.sets[0].a, m.sets[0].b]), [[4, 0]]);
  ok(await env.call('owner', 'closeDraw', { drawId: 'd5', closed: false }));
  // 恢复后没打的场次照常录分
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  assert.ok(Object.values(env.coll('matches')).some((m) => m.drawKey === f.key && m.winner === 'a'));
});
test('发起人没点申请、直接登记退赛：TA 待处理的退赛申请一起结掉；以前留下的「已登记、申请还挂着」点同意就能结掉，不重复登记', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const mk = (id) => {
    env.put('draws', { _id: id, _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: plainCopy(D.makeBracket(ents, [], 4)), rules: { setGames: 4, noAd: true, bestOf: 1 } });
    ents.forEach((n) => env.put('signups', { _id: id + n, _openid: n.toLowerCase(), drawId: id, name: n }));
  };
  mk('w1');
  const mine = ok(await env.call('alice', 'requestWithdraw', { drawId: 'w1', reason: '受伤' })).requestId;
  const other = ok(await env.call('bob', 'requestWithdraw', { drawId: 'w1', reason: '受伤' })).requestId;
  ok(await env.call('owner', 'handleWithdraw', { drawId: 'w1', entrant: 'Alice', approve: true, reason: '受伤' }));
  const req = (id) => env.coll('requests')[id];
  assert.deepStrictEqual([req(mine).status, req(mine).handledBy, req(mine).stage], ['accepted', 'owner', 'ko']);
  assert.strictEqual(req(other).status, 'pending', '别人的申请不动');
  const seen = async (who) => ok(await env.call(who, 'drawRequests', { drawId: 'w1' })).list.filter((x) => x.type === 'withdraw' && x.status === 'pending').map((x) => x.entrant);
  assert.deepStrictEqual([await seen('owner'), await seen('alice')], [['Bob'], []]);
  no(await env.call('owner', 'handleWithdraw', { drawId: 'w1', requestId: mine, approve: true, reason: '受伤' }), /已经处理过/);
  no(await env.call('owner', 'handleWithdraw', { drawId: 'w1', entrant: 'Alice', approve: true, reason: '受伤' }), /已经登记过退赛/);

  // 修好之前留下的：退赛登记了，申请还是待处理
  env.put('requests', Object.assign({}, req(mine), { _id: mine, status: 'pending' }));
  const before = JSON.stringify(env.coll('draws').w1.withdrawals);
  const closed = ok(await env.call('owner', 'handleWithdraw', { drawId: 'w1', requestId: mine, approve: true, policy: 'void', reason: '受伤' }));
  assert.deepStrictEqual([closed.status, closed.already, closed.stage, closed.policy], ['accepted', true, 'ko', 'walkover'], '回的是原来登记的处理方式，不是这次选的');
  assert.deepStrictEqual([req(mine).status, JSON.stringify(env.coll('draws').w1.withdrawals)], ['accepted', before]);
});
test('提前结束和登记退赛同时发生（2026-12-04）：登记之前被结束就不登记、不写弃权，申请和提前结束时一样作废、恢复后能再处理；登记之后才结束的照常把弃权写完，不会只写一半', async () => {
  const env = setup();
  const E = require('../utils/event');
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末小组赛', mode: 'groups', groupCount: 1, type: 'single', date: '2026-11-22', rules: { group: { setGames: 4, noAd: true, bestOf: 1 } } } })).id;
  for (const n of ents) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
  const uidOf = {};
  ents.forEach((n) => { uidOf[n] = n.toLowerCase(); });
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw: { entrants: ents, uidOf, groups: [{ members: ents.map((name) => ({ name })) }] } }));
  const recs = () => Object.values(env.coll('matches')).filter((m) => m.drawId === id);
  const eves = () => E.scheduleOf(Object.assign({ _id: id }, env.coll('draws')[id]), recs()).filter((x) => x.a === 'Eve' || x.b === 'Eve');
  ok(await env.call('eve', 'recordEventMatch', { drawId: id, key: eves()[0].key, sets: [{ a: 4, b: 2 }] })); // Eve 的 3 场打了 1 场
  const state = () => JSON.stringify([env.coll('draws')[id].withdrawals || [], recs()]);
  const reopen = async () => { env.afterDocGet = env.beforeQuery = null; ok(await env.call('owner', 'closeDraw', { drawId: id, closed: false })); };

  // 1) 发起人直接登记 Eve 退赛，读完活动之后被提前结束：不登记、不写弃权、不留档
  let before = state();
  closeRightAfterRead(env, id);
  no(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Eve', approve: true, policy: 'walkover', reason: '受伤' }), /已提前结束/);
  assert.ok(env.coll('draws')[id].endedAt > 0, '确实是在中途结束的');
  assert.strictEqual(state(), before);
  assert.ok(!Object.values(env.coll('requests')).some((x) => x.type === 'withdraw'));
  await reopen();

  // 2) Eve 申请退赛，发起人批准时已经领取了申请、还没登记就被提前结束：不登记；申请和提前结束时一样作废，恢复活动后回到待处理
  const { requestId } = ok(await env.call('eve', 'requestWithdraw', { drawId: id, reason: '受伤' }));
  before = state();
  closeOn(env, id, 'beforeQuery', (c) => c === 'matches'); // 第 1 次读比赛：领取申请之后、登记之前
  no(await env.call('owner', 'handleWithdraw', { drawId: id, requestId, approve: true, policy: 'walkover', reason: '受伤' }), /已提前结束/);
  assert.ok(env.coll('draws')[id].endedAt > 0);
  assert.strictEqual(state(), before);
  const req = () => env.coll('requests')[requestId];
  assert.deepStrictEqual([req().status, req().handleNote], ['cancelled', '活动已提前结束']);
  await reopen();
  assert.strictEqual(req().status, 'pending');

  // 3) 登记写进去之后才被提前结束：弃权照常写完，申请记为已同意
  let n = 0;
  closeOn(env, id, 'beforeQuery', (c) => c === 'matches' && ++n === 2); // 第 2 次读比赛：登记退赛（连同弃权）写进去之后
  const r = ok(await env.call('owner', 'handleWithdraw', { drawId: id, requestId, approve: true, policy: 'walkover', reason: '受伤' }));
  env.beforeQuery = null;
  assert.ok(env.coll('draws')[id].endedAt > 0, '确实是在中途结束的');
  assert.deepStrictEqual([r.walkovers, env.coll('draws')[id].withdrawals.map((w) => w.entrant), req().status], [2, ['Eve'], 'accepted']);
  assert.deepStrictEqual(eves().map((x) => x.outcome), ['normal', 'walkover', 'walkover']);
});

// 4 人单淘汰 d5（Alice / Bob / Carl / Eve 都报了名）。f、g 是第一轮两场，ua / ub 是 f 的双方
function bracketD5() {
  const E = require('../utils/event');
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const lines = D.makeBracket(ents, [], 4);
  const make = () => {
    const env = setup();
    env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: JSON.parse(JSON.stringify(lines)) });
    ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
    return env;
  };
  const [f, g] = E.scheduleOf(Object.assign({}, make().coll('draws').d5), []).filter((x) => x.ready);
  const rec = (env) => Object.values(env.coll('matches')).find((m) => m.drawId === 'd5' && m.drawKey === f.key) || null;
  return { make, f, g, rec, ua: f.aMembers[0].toLowerCase(), ub: f.bMembers[0].toLowerCase() };
}
test('球员录的活动比分：录完 3 天没人改，对方没确认也自动锁定（2026-12-13）；中间改过从改的时候重新算，不满 3 天照旧能改、能撤销', async () => {
  const { make, f, rec, ua, ub } = bracketD5();
  const DAY = 24 * 3600 * 1000;
  const env = make();
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  const id = rec(env)._id;
  assert.ok(typeof rec(env).recordedAt === 'number' && Math.abs(rec(env).recordedAt - Date.now()) < 5000, '录分时记下录入时间');
  // 不满 3 天：照旧没锁，对方那一格空着（显示「未锁定」），录的人能改
  rec(env).recordedAt = Date.now() - 2 * DAY;
  let st = ok(await env.call(ua, 'matchState', { matchId: id }));
  assert.deepStrictEqual([st.confirmed, st.sides.b], [false, '']);
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 2 }] }));
  // 改过之后从改的时候重新算：原来的录入时间作废
  assert.ok(Date.now() - rec(env).recordedAt < 5000, '改分后重新计时');
  st = ok(await env.call(ua, 'matchState', { matchId: id }));
  assert.strictEqual(st.confirmed, false);
  // 满 3 天没人改：自动锁定，对方那一格写「3 天自动锁定」，对方不再有确认按钮，双方都能申请修改
  rec(env).recordedAt = Date.now() - 3 * DAY - 1000;
  st = ok(await env.call(ua, 'matchState', { matchId: id }));
  assert.deepStrictEqual([st.confirmed, st.sides.a, st.sides.b, st.canRequestChange], [true, '录入', '3 天自动锁定', true]);
  const sb = ok(await env.call(ub, 'matchState', { matchId: id }));
  assert.deepStrictEqual([sb.confirmed, sb.canConfirm, sb.canRequestChange], [true, false, true]);
  // 对方页面还停在锁定前、点了确认：说清楚是自动锁定了，不写「你这一方已经确认过了」
  no(await env.call(ub, 'confirmResult', { matchId: id }), /自动锁定/);
  no(await env.call(ua, 'confirmResult', { matchId: id }), /自动锁定/);
  // 锁了：录的人不能直接改、不能撤销，要申请；比分不变
  no(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 1, b: 4 }] }), /申请修改比分/);
  no(await env.call(ua, 'revokeMatch', { matchId: id }), /申请修改比分/);
  assert.deepStrictEqual([rec(env).sets[0].a, rec(env).sets[0].b], [4, 2]);
  // 和对方确认一样是真的锁：发起人也要撤销后重新录
  no(await env.call('owner', 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 1, b: 4 }] }), /撤销赛果后重新录分/);
  // 录入时间不下发
  const dm = ok(await env.call(ub, 'matchState', { matchId: id, detail: true })).match;
  assert.ok(dm && dm.sets && !('recordedAt' in dm));
});

test('确认和改分交错（2026-12-04）：对方确认成功之后，已经读过「还没确认」的在途改分提交时被拒，不能翻转胜方；改分先提交的，确认旧比分被拒', async () => {
  const { make, f, rec, ua, ub } = bracketD5();
  const edits = (env) => Object.values(env.coll('requests')).filter((x) => x.type === 'edit');
  // 1) A 录了 4:1 又想改成 1:4：A 读完「还没确认」之后 B 确认成功；A 提交时被拒，比分还是 B 确认的 4:1，仍然锁定
  let env = make();
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  const id = rec(env)._id;
  let box = runOn(env, 'afterQuery', (c) => c === 'confirms', [ub, 'confirmResult', { matchId: id }]);
  no(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 1, b: 4 }] }), /刚被确认/);
  env.afterQuery = null;
  assert.strictEqual(ok(box.result).confirmed, true, 'B 的确认照常成功');
  assert.deepStrictEqual([rec(env).winner, rec(env).sets[0].a, rec(env).sets[0].b, edits(env).length], ['a', 4, 1, 0]);
  assert.strictEqual(ok(await env.call(ua, 'matchState', { matchId: id })).confirmed, true);
  no(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 1, b: 4 }] }), /申请修改比分/);

  // 2) 反过来：B 读完 4:1 准备确认时，A 先改成了 1:4：B 确认的是旧比分，被拒、不留确认；比分是 A 改的，还没确认；刷新后能确认新比分
  env = make();
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  box = runOn(env, 'afterQuery', (c) => c === 'confirms', [ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 1, b: 4 }] }]);
  no(await env.call(ub, 'confirmResult', { matchId: id }), /比分刚有变动/);
  env.afterQuery = null;
  ok(box.result);
  assert.deepStrictEqual([rec(env).winner, Object.keys(env.coll('confirms')).length], ['b', 0]);
  assert.strictEqual(ok(await env.call(ub, 'matchState', { matchId: id })).confirmed, false);
  assert.strictEqual(ok(await env.call(ub, 'confirmResult', { matchId: id })).confirmed, true);

  // 下发的比赛记录不带内部版本号
  assert.ok(rec(env).rev > 0);
  assert.ok(ok(await env.call(ua, 'dataset')).matches.every((m) => !('rev' in m)));
  assert.ok(!('rev' in ok(await env.call(ua, 'matchState', { matchId: id, detail: true })).match));
});
test('旧录分页不盖掉新比分（2026-12-04）：两人都打开空白录分页，A 先保存，B 不刷新再提交（先后到达），B 收到冲突提示、保留 A 的比分；打开后比分被改过 / 撤销过同样拒绝；刷新后照常改分并留档', async () => {
  const E = require('../utils/event');
  const { make, f, rec, ua, ub } = bracketD5();
  const env = make();
  const edits = () => Object.values(env.coll('requests')).filter((x) => x.type === 'edit');
  // 录分页打开时看到的这一场（和 pkg-manage/score 的 seenOf 一样：还没结果是 null）
  const seenNow = () => {
    const x = E.findFixture(Object.assign({ _id: 'd5' }, env.coll('draws').d5), Object.values(env.coll('matches')).filter((m) => m.drawId === 'd5'), f.key);
    return x.done ? { sets: x.sets, winner: x.winner, outcome: x.outcome || 'normal' } : null;
  };
  const blank = seenNow();
  assert.strictEqual(blank, null);
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }], seen: blank }));
  no(await env.call(ub, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 2, b: 4 }], seen: blank }), /刚有人录了比分/);
  assert.deepStrictEqual([rec(env).winner, rec(env).sets[0].a, rec(env).sets[0].b, rec(env).recordedBy, edits().length], ['a', 4, 1, ua, 0]);
  // 发起人在空白页上判弃权：一样拒绝
  no(await env.call('owner', 'resolveFixture', { drawId: 'd5', key: f.key, kind: 'walkover', loser: 'a', reason: '未到场', seen: blank }), /刚有人录了比分/);
  assert.deepStrictEqual([rec(env).outcome, rec(env).winner], ['normal', 'a']);
  // B 刷新后（看到 A 的 4:1）再改：照常改分，留档
  const seenA = seenNow();
  ok(await env.call(ub, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 2, b: 4 }], seen: seenA }));
  assert.deepStrictEqual(edits().map((x) => [x.by, x.from.winner, x.to.winner]), [[ub, 'a', 'b']]);
  // A 的页面还停在 4:1：比分刚被别人改过，拒绝
  no(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 0 }], seen: seenA }), /刚被别人改过/);
  // 撤销之后，拿着撤销前的页面提交：拒绝；刷新后（空白）照常录
  const seenB = seenNow();
  ok(await env.call(ub, 'revokeMatch', { matchId: rec(env)._id }));
  no(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 0 }], seen: seenB }), /刚被撤销/);
  assert.strictEqual(rec(env), null);
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 0 }], seen: seenNow() }));
  assert.deepStrictEqual([rec(env).winner, rec(env).sets[0].b], ['a', 0]);
});
test('两人退赛登记交错（2026-12-04）：同一活动两名球员的退赛同时处理，后提交的提示刷新后重试、申请回到待处理，重试后名单保留两人；两边都成功时两人都在名单里；每场只判一次弃权', async () => {
  const E = require('../utils/event');
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const make = async () => {
    const env = setup();
    const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末赛', mode: 'groups', groupCount: 1, type: 'single', limit: 4 } })).id;
    for (const n of ents) ok(await env.call(n.toLowerCase(), 'signUp', { drawId: id }));
    const uidOf = {};
    ents.forEach((n) => { uidOf[n] = n.toLowerCase(); });
    ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw: { entrants: ents, uidOf, groups: [{ members: ents.map((name) => ({ name })) }] } }));
    return { env, id };
  };
  const wds = (env, id) => (env.coll('draws')[id].withdrawals || []).map((w) => w.entrant);
  const recs = (env, id) => Object.values(env.coll('matches')).filter((m) => m.drawId === id);
  // Carl、Eve 参加的 5 场都判了弃权，每场一条、只写过一次（版本 1）；Carl 对 Eve 那场判先退赛的一方负
  const settled = (env, id, firstOut) => {
    const sch = E.scheduleOf(Object.assign({ _id: id }, env.coll('draws')[id]), recs(env, id));
    const theirs = sch.filter((x) => ['Carl', 'Eve'].some((n) => x.a === n || x.b === n));
    assert.deepStrictEqual(theirs.map((x) => [x.done, x.outcome]), theirs.map(() => [true, 'walkover']));
    assert.deepStrictEqual([recs(env, id).length, recs(env, id).map((m) => m.rev)], [5, [1, 1, 1, 1, 1]]);
    const ce = theirs.find((x) => [x.a, x.b].sort().join() === 'Carl,Eve');
    assert.strictEqual(ce.winner === 'a' ? ce.b : ce.a, firstOut, '先退赛的一方判负');
  };
  const approve = (id, requestId) => ['owner', 'handleWithdraw', { drawId: id, requestId, approve: true, policy: 'walkover', reason: '受伤' }];

  // 1) Carl、Eve 都申请退赛。发起人同意 Carl 时（已经读过活动和比分、还没登记）又同意了 Eve：Eve 的先写进去；
  //    Carl 的被拒、提示刷新后重试，申请回到待处理（不是成功却丢掉）；重试后两人都在名单里
  let { env, id } = await make();
  const rc = ok(await env.call('carl', 'requestWithdraw', { drawId: id, reason: '受伤' })).requestId;
  const re = ok(await env.call('eve', 'requestWithdraw', { drawId: id, reason: '受伤' })).requestId;
  let box = runOn(env, 'afterQuery', (c, w) => c === 'matches' && w.drawId === id, approve(id, re));
  no(await env.call(...approve(id, rc)), /刚登记了另一条退赛.*请刷新后重试/);
  env.afterQuery = null;
  assert.strictEqual(ok(box.result).walkovers, 3);
  assert.deepStrictEqual([wds(env, id), env.coll('requests')[rc].status, env.coll('requests')[re].status], [['Eve'], 'pending', 'accepted']);
  assert.strictEqual(ok(await env.call(...approve(id, rc))).walkovers, 2, 'Carl 对 Eve 那场已经判过，不再判第二次');
  assert.deepStrictEqual([wds(env, id), env.coll('requests')[rc].status], [['Eve', 'Carl'], 'accepted']);
  settled(env, id, 'Eve');

  // 2) 发起人直接登记两人退赛，两个请求同时到：返回成功的都在名单里；没成功的提示重试，重试后两人都在
  ({ env, id } = await make());
  const direct = (n) => env.call('owner', 'handleWithdraw', { drawId: id, entrant: n, approve: true, policy: 'walkover', reason: '受伤' });
  const both = await Promise.all([direct('Carl'), direct('Eve')]);
  const passed = ['Carl', 'Eve'].filter((n, i) => both[i].ok);
  assert.ok(passed.length >= 1);
  both.forEach((x) => { if (!x.ok) assert.match(x.error, /请刷新后重试/); });
  assert.deepStrictEqual(wds(env, id).slice().sort(), passed, '返回成功的都在名单里');
  for (const n of ['Carl', 'Eve']) if (passed.indexOf(n) < 0) ok(await direct(n));
  assert.deepStrictEqual(wds(env, id).slice().sort(), ['Carl', 'Eve']);
  settled(env, id, wds(env, id)[0]);

  // 3) Carl 的登记连同弃权一起写进去之后，紧接着登记 Eve：两次都成功，名单两人都在，Carl 对 Eve 那场不重复判
  ({ env, id } = await make());
  let n = 0;
  box = runOn(env, 'beforeQuery', (c, w) => c === 'matches' && w.drawId === id && ++n === 2, ['owner', 'handleWithdraw', { drawId: id, entrant: 'Eve', approve: true, policy: 'walkover', reason: '受伤' }]);
  const first = ok(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Carl', approve: true, policy: 'walkover', reason: '受伤' }));
  env.beforeQuery = null;
  assert.deepStrictEqual([first.walkovers, ok(box.result).walkovers, wds(env, id)], [3, 2, ['Carl', 'Eve']]);
  settled(env, id, 'Carl');

  // 4) 读完之后别的场次刚录了分（阶段、影响可能要重算）：不登记，提示刷新后重试；重试照常
  ({ env, id } = await make());
  const ab = E.scheduleOf(Object.assign({ _id: id }, env.coll('draws')[id]), []).find((x) => [x.a, x.b].sort().join() === 'Alice,Bob');
  box = runOn(env, 'afterQuery', (c, w) => c === 'matches' && w.drawId === id, ['alice', 'recordEventMatch', { drawId: id, key: ab.key, sets: [{ a: 4, b: 1 }] }]);
  no(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Carl', approve: true, policy: 'walkover', reason: '受伤' }), /比分刚有变动.*请刷新后重试/);
  env.afterQuery = null;
  ok(box.result);
  assert.deepStrictEqual([wds(env, id), recs(env, id).length], [[], 1]);
  assert.strictEqual(ok(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Carl', approve: true, policy: 'walkover', reason: '受伤' })).walkovers, 3);
});

test('订阅消息已移除：没有 notifyTemplates 操作；录分、申请照常', async () => {
  const env = setup();
  assert.strictEqual((await env.call('alice', 'notifyTemplates')).error, '未知操作');
  const { reqId } = await lockedWithRequest(env);
  ok(await env.call('alice', 'respondScoreChange', { requestId: reqId, accept: true }));
});

/* ---------- 单场安排 ---------- */
test('单场安排：只有发起人能排；待定场次也能排；清空即取消；重新生成签表后作废', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, date: '2026-11-21', entrants: ents, lines: ents.map((n) => ({ name: n })) });
  no(await env.call('alice', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot: { time: '09:00' } }), /发起人/);
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '9-9', slot: { time: '09:00' } }), /找不到/);
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd1', key: '0-0', slot: { time: '09:00' } }), /对阵表生成后/);
  // 只收合法的日期、时间和固定场地编号；别的字段不收
  const r = ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot: { date: '2026-11-22', time: '9点', court: ' 3 号场 ', hack: 1 } }));
  assert.deepStrictEqual(r.slot, { date: '2026-11-22', time: '', court: '3 号场' });
  const free = ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-1', slot: { time: '10:00', court: '自定义球场' } }));
  assert.deepStrictEqual(free.slot, { date: '', time: '10:00', court: '' });
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-1', slot: {} }));
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '1-0', slot: { time: '15:30' } })); // 决赛对阵还没定，也能先排
  assert.deepStrictEqual(Object.keys(env.coll('draws').d5.slots).sort(), ['0-0', '1-0']);
  // 赛程里带出安排（前端和云函数共用 utils/event.js）
  const E = require('../utils/event');
  const sch = E.scheduleOf(Object.assign({}, env.coll('draws').d5), []);
  assert.strictEqual(sch.find((x) => x.key === '0-0').slotText, '11月22日 周日 · 3 号场');
  assert.strictEqual(sch.find((x) => x.key === '1-0').slotText, '15:30');
  assert.strictEqual(sch.find((x) => x.key === '0-1').slot, null);
  // 三项都空：取消这一场的安排
  assert.strictEqual(ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot: {} })).slot, null);
  assert.deepStrictEqual(Object.keys(env.coll('draws').d5.slots), ['1-0']);
  // 批量排场（一键智能排场）：只有发起人可调用，校验所有 key 合法性，点路径合并保留其他未改场次
  no(await env.call('alice', 'setFixtureSlot', { drawId: 'd5', slots: { '0-0': { time: '09:00', court: '1 号场' } } }), /发起人/);
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: {} }), /没有可安排/);
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: { '9-9': { time: '09:00', court: '1 号场' } } }), /找不到/);
  const tooMany = {}; // 场数不设固定上限，但每一场都要在对阵表里：乱塞的编号一场都不写
  for (let i = 0; i < 129; i++) tooMany['k' + i] = { time: '09:00' };
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: Object.assign({ '0-0': { time: '09:00' } }, tooMany) }), /找不到/);
  const batch = ok(await env.call('owner', 'setFixtureSlot', {
    drawId: 'd5',
    slots: {
      '0-0': { date: '2026-11-21', time: '09:00', court: '1 号场', bad: 1 },
      '0-1': { date: '', time: '09:00', court: '2 号场' },
    },
  }));
  assert.strictEqual(batch.count, 2);
  assert.deepStrictEqual(env.coll('draws').d5.slots['0-0'], { date: '2026-11-21', time: '09:00', court: '1 号场' });
  assert.deepStrictEqual(env.coll('draws').d5.slots['0-1'], { date: '', time: '09:00', court: '2 号场' });
  assert.deepStrictEqual(env.coll('draws').d5.slots['1-0'], { date: '', time: '15:30', court: '' }, '未在本次批次里的场次原样保留');
  // 非法时间（如 25:99）不会入库；批量提交带 drawVersion 校验，版本不一致时拒绝覆盖
  const badTime = ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot: { date: '2026-11-21', time: '25:99', court: '1 号场' } }));
  assert.strictEqual(badTime.slot.time, '', '非法时间 25:99 应被过滤');
  const curVer = env.coll('draws').d5.drawVersion || 0;
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', drawVersion: curVer + 99, slots: { '0-0': { time: '10:00', court: '1 号场' } } }), /刷新/);
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', drawVersion: curVer, slots: { '0-0': { time: '10:00', court: '1 号场' } } }));

  // 一键排场的设置跟活动一起存：只收合法的时长、间隔和场地类型；不带的（旧版、改单场）保留原来的，不合法的整份不存
  const slots1 = { '0-0': { time: '10:00', court: '1 号场' } };
  const withCfg = ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: slots1, cfg: { stepMins: 25, gapMins: 5, courtTypes: { '1 号场': 's', '2 号场': 'x', 自定义: 'd', '': 's' }, hack: 1 } }));
  const cfg = { stepMins: 25, gapMins: 5, courtTypes: { '1 号场': 's' } };
  assert.deepStrictEqual([withCfg.cfg, env.coll('draws').d5.slotCfg], [cfg, cfg]);
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: slots1 }));
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot: { time: '10:00' } }));
  for (const bad of ['x', [], { stepMins: 5, gapMins: 0 }, { stepMins: '25', gapMins: 0 }, { stepMins: 25, gapMins: 999 }]) {
    assert.strictEqual(ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: slots1, cfg: bad })).cfg, undefined);
  }
  assert.deepStrictEqual(env.coll('draws').d5.slotCfg, cfg);
  // 「允许紧凑」一起存，只收布尔值
  for (const [v, want] of [[false, { strictNoBackToBack: false }], [true, { strictNoBackToBack: true }], ['0', {}]]) {
    ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', slots: slots1, cfg: Object.assign({ strictNoBackToBack: v }, cfg) }));
    assert.deepStrictEqual(env.coll('draws').d5.slotCfg, Object.assign({}, cfg, want));
  }
  assert.deepStrictEqual(ok(await env.call('owner', 'drawDetail', { id: 'd5', drawId: 'd5' })).draw.slotCfg, cfg);

  // 重新生成签表：原来的安排作废，排场设置一起清
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: 'd5', draw: { entrants: ents, seeds: [], teams: {}, lines: D.makeBracket(ents, [], 4), uidOf: {}, avatars: {} } }));
  assert.deepStrictEqual(env.coll('draws').d5.slots, {});
  assert.strictEqual(env.coll('draws').d5.slotCfg, undefined);
});

/* ---------- 关注 ---------- */
test('遗留内容接口已删除：旧名称一律未知操作，不访问或修改历史内容', async () => {
  const env = setup();
  env.put('reviews', { _id: 'old-review', text: '旧评价' });
  env.put('bios', { _id: 'alice', bio: '旧简介' });
  env.put('follows', { _id: 'old-follow', followerId: 'alice', targetId: 'bob' });
  const before = JSON.stringify(env.store);
  const queriesBefore = env.queries;
  const actions = 'submitReview reviewSummary pendingReviews reviewableWith saveBio getBios setFollow followInfo addEventPhotos listEventPhotos eventPhotoCount deleteEventPhoto retryPhotoCheck avatarUrls getContact saveContact'.split(' ');
  for (const action of actions) {
    no(await env.call('alice', action, { text: '新内容', drawId: 'd1', targetId: 'bob' }), /未知操作/);
    no(await adminCall(env, 'owner', action, { text: '新内容', drawId: 'd1' }), /未知操作/);
  }
  assert.strictEqual(JSON.stringify(env.store), before);
  assert.strictEqual(env.queries, queriesBefore, '被删除的操作不查询数据库');
});


test('小组赛只分 1 组（大循环）：小组赛＋淘汰赛固定前 2 名打决赛', async () => {
  const env = setup();
  const E = require('../utils/event');
  const g1 = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末赛', mode: 'groups', groupCount: 1 } })).id;
  assert.strictEqual(env.coll('draws')[g1].groupCount, 1);
  const k1 = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '周末赛', mode: 'groups_ko', groupCount: 1, advance: 1 } })).id;
  const d = env.coll('draws')[k1];
  assert.strictEqual(d.advance, 2); // 只出线第 1 名就没有淘汰赛，服务端改成前 2 名
  assert.strictEqual(E.koSize(d), 2);
  const groups = [{ name: 'A 组', fixtures: [], done: 0, table: [{ name: 'x' }, { name: 'y' }, { name: 'z' }] }];
  const { lines } = E.koLines(d, groups);
  assert.deepStrictEqual(lines.map((l) => l.label), ['A 组第 1', 'A 组第 2']); // 决赛：A1 对 A2
});


/* ---------- 球员照片 ---------- */
const frozen = (env, source) => Object.values(env.coll('avatar_checks')).find((c) => c.sourceID === source).fileID;
const pf = (uid, n) => `cloud://env1.x/avatars/${uid}/${n}.jpg`;
test('照片：提交后先检测，明确 pass 才公开；检测中只有本人能看到预览', async () => {
  const env = setup();
  const r = ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'a1') }));
  assert.strictEqual(r.state, 'checking');
  assert.ok(/^cloud:\/\/env1\.[^/]+\/player-photos\/alice\//.test(r.pending), '返回通过后会公开的那份，前端用来认出本人刚传的照片');
  assert.strictEqual(r.traceId, undefined, 'trace_id 不下发');
  assert.deepStrictEqual(env.mediaChecks[0], { mediaUrl: 'https://tmp/' + frozen(env, pf('alice', 'a1')), mediaType: 2, version: 2, scene: 1, openid: 'alice' });
  assert.ok(!env.coll('players').p_alice.photo, '检测中不公开');
  const mine = ok(await env.call('alice', 'myPhoto'));
  assert.strictEqual(mine.state, 'checking');
  assert.ok(mine.pendingUrl);
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [pf('alice', 'a1')] })).files, {}, '别人拿不到检测中的照片');
  assert.strictEqual(await env.push({ trace_id: 'trace1', result: { suggest: 'pass', label: 100 }, errcode: 0 }), 'success');
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'a1')));
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [frozen(env, pf('alice', 'a1')), pf('alice', 'x'), 'cloud://env1.x/event-photos/d1/a.jpg'] })).files, { [frozen(env, pf('alice', 'a1'))]: 'https://tmp/' + frozen(env, pf('alice', 'a1')) });
  const after = ok(await env.call('alice', 'myPhoto'));
  assert.strictEqual(after.state, '');
  assert.ok(after.url);
  // 重复推送：不再处理
  await env.push({ trace_id: 'trace1', result: { suggest: 'risky' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'a1')));
  // dataset 带上已通过的照片
  const ds = ok(await env.call('bob', 'dataset', {}));
  assert.strictEqual(ds.players.find((p) => p._openid === 'alice').photo, frozen(env, pf('alice', 'a1')));
});
test('照片：risky / review / 检测出错都不公开，删掉文件，保留原来的照片', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'ok') }));
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  const cases = [[{ result: { suggest: 'risky', label: 20002 } }, 'reject'], [{ result: { suggest: 'review' } }, 'reject'], [{ errcode: 1, result: {} }, 'error']];
  for (let i = 0; i < cases.length; i++) {
    const f = pf('alice', 'bad' + i);
    ok(await env.call('alice', 'setPhoto', { fileID: f }));
    await env.push(Object.assign({ trace_id: 'trace' + (i + 2) }, cases[i][0]));
    assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'ok')));
    assert.ok(env.deletedFiles.includes(f));
    assert.strictEqual(ok(await env.call('alice', 'myPhoto')).state, cases[i][1]);
  }
});
test('照片：换新照片通过后删旧照片；检测中又换一张，旧的作废、晚到的 pass 不生效', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'v1') }));
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'v2') }));
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'v3') }));
  assert.ok(env.deletedFiles.includes(frozen(env, pf('alice', 'v2'))), '被取代的检测中照片删掉');
  await env.push({ trace_id: 'trace2', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'v1')));
  await env.push({ trace_id: 'trace3', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'v3')));
  assert.ok(env.deletedFiles.includes(frozen(env, pf('alice', 'v1'))), '旧照片删掉');
  // 删除照片：改回首字圆
  ok(await env.call('alice', 'setPhoto', { fileID: '' }));
  assert.strictEqual(env.coll('players').p_alice.photo, '');
  assert.ok(env.deletedFiles.includes(frozen(env, pf('alice', 'v3'))));
});
test('照片：检测结果比检测记录先到也不会丢——pass 照常公开，risky 照常不公开', async () => {
  const env = setup();
  // 推送先到：先存成 early-<trace_id>，setPhoto 写完记录后接着处理
  assert.strictEqual(await env.push({ trace_id: 'trace1', result: { suggest: 'pass', label: 100 } }), 'success');
  assert.strictEqual(env.coll('avatar_checks')['early-trace1'].result, 'pass');
  const r = ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'e1') }));
  assert.strictEqual(r.state, '');
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'e1')));
  assert.strictEqual(env.coll('avatar_checks').trace1.status, 'pass');
  assert.ok(!env.coll('avatar_checks')['early-trace1'], '暂存的结果处理完就删掉');
  assert.strictEqual(ok(await env.call('bob', 'dataset', {})).players.find((p) => p._openid === 'alice').photo, frozen(env, pf('alice', 'e1')), '其他球友看得到');
  assert.strictEqual(ok(await env.call('alice', 'myPhoto')).state, '');
  // 不通过的结果先到：不公开，删掉检测副本，保留原来的照片
  await env.push({ trace_id: 'trace2', result: { suggest: 'risky', label: 20002 } });
  const r2 = ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'e2') }));
  assert.strictEqual(r2.state, 'reject');
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'e1')));
  assert.ok(env.deletedFiles.includes(frozen(env, pf('alice', 'e2'))));
  assert.strictEqual(ok(await env.call('alice', 'myPhoto')).state, 'reject');
  // 伪造的 early- 前缀不处理
  assert.strictEqual(await env.push({ trace_id: 'early-trace9', result: { suggest: 'pass' } }), 'success');
  assert.ok(!env.coll('avatar_checks')['early-early-trace9']);
});
test('照片：检测超过 1 小时没结果判为出错，删掉检测副本；晚到的 pass 不再公开，可以重新上传', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'old') }));
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'lost') }));
  const snap = frozen(env, pf('alice', 'lost'));
  assert.strictEqual(ok(await env.call('alice', 'myPhoto')).state, 'checking', '1 小时内仍是检测中');
  env.coll('avatar_checks').trace2.at = Date.now() - 61 * 60 * 1000;
  const m = ok(await env.call('alice', 'myPhoto'));
  assert.strictEqual(m.state, 'error');
  assert.strictEqual(m.pendingUrl, '', '不再给本人显示检测中的照片');
  assert.ok(m.url, '原来通过的照片照常显示');
  assert.ok(env.deletedFiles.includes(snap));
  assert.strictEqual(env.coll('players').p_alice.photoTrace, '');
  await env.push({ trace_id: 'trace2', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'old')), '晚到的结果不生效');
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'again') }));
  await env.push({ trace_id: 'trace3', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'again')));
});
test('照片：只认本人 avatars/ 目录、当前环境；检测提交失败不保存；没资料不能传；每天有次数上限', async () => {
  const env = setup();
  for (const f of [pf('bob', 'a'), 'cloud://env2.x/avatars/alice/a.jpg', 'cloud://env1.x/event-photos/alice/a.jpg', 'cloud://env1.x/avatars/alice/../bob/a.jpg', pf('alice', 'a').replace('.jpg', '.png'), 'https://x/a.jpg', 123]) {
    no(await env.call('alice', 'setPhoto', { fileID: f }), /位置不对/);
  }
  env.checkMedia = () => ({ errCode: 45009, errMsg: 'limit' });
  no(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'f') }), /安全检测/);
  assert.ok(env.deletedFiles.includes(pf('alice', 'f')));
  assert.strictEqual(Object.keys(env.coll('avatar_checks')).length, 0);
  env.checkMedia = () => { throw Object.assign(new Error('no permission'), { errCode: -604101 }); };
  no(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'g') }), /安全检测/);
  env.checkMedia = null;
  env.put('members', { _id: 'newbie', status: 'active' });
  no(await env.call('newbie', 'setPhoto', { fileID: pf('newbie', 'a') }), /先设置/);
  for (let i = 0; i < 10; i++) ok(await env.call('bob', 'setPhoto', { fileID: pf('bob', 'n' + i) }));
  no(await env.call('bob', 'setPhoto', { fileID: pf('bob', 'n10') }), /太多/);
  no(await env.call('bob', 'setPhoto', { fileID: pf('bob', 'n9') }), /提交过/);
});
test('照片：小程序端不能冒充检测推送，网关不能写照片字段', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'a') }));
  env.openid = 'alice';
  no(await env.fn.main({ Event: 'wxa_media_check', trace_id: 'trace1', result: { suggest: 'pass' }, userInfo: { openId: 'alice' } }), /未知操作/);
  assert.ok(!env.coll('players').p_alice.photo);
  no(await env.call('alice', 'data', { op: 'update', coll: 'players', id: 'p_alice', data: { photo: pf('alice', 'a') } }));
  no(await env.call('alice', 'data', { op: 'add', coll: 'players', data: { name: 'X', photo: pf('alice', 'a'), self: true } }));
  assert.ok(!env.coll('players').p_alice.photo);
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  assert.ok(ok(await env.call('stranger', 'photoUrls', { fileIDs: [pf('alice', 'a')] })).files, '新用户也能看公开的照片（12-17 起不看成员记录）');
});
test('常打时间（players.freeAt）：只收固定选项，不带就不动、空的能清掉；只有本人读得到；管理员看得到人数和是谁，不算已移除的', async () => {
  const env = setup();
  const save = async (who, freeAt) => ok(await env.call(who, 'saveProfile', Object.assign({ name: env.coll('players')['p_' + who].name, gender: 'f' }, freeAt === undefined ? {} : { freeAt })));
  const kept = () => env.coll('players').p_alice.freeAt;
  await save('alice', ['sun', '<b>', 'wd', 'wd']);
  assert.deepStrictEqual(kept(), ['wd', 'sun']);
  await save('alice', undefined); await save('alice', '乱传');
  assert.deepStrictEqual(kept(), ['wd', 'sun']);
  ok(await env.call('alice', 'setShown', { on: true })); // 同意公开展示也不给别人看
  const seen = async (who) => ok(await env.call(who, 'data', { op: 'get', coll: 'players', where: { _openid: 'alice', self: true } })).data[0].freeAt;
  assert.deepStrictEqual([await seen('alice'), await seen('bob')], [['wd', 'sun'], undefined]);
  assert.ok(!/freeAt/.test(JSON.stringify(ok(await env.call('alice', 'dataset')))));
  await save('bob', ['sun', 'sat']);
  no(await env.call('alice', 'freeCounts'), /管理员/);
  const counts = async () => ok(await adminCall(env, 'boss', 'freeCounts'));
  assert.deepStrictEqual(await counts(), { ok: true, counts: { wd: 1, sat: 1, sun: 2 }, who: { wd: ['alice'], sat: ['bob'], sun: ['alice', 'bob'] } });
  env.coll('members').bob.status = 'removed';
  assert.deepStrictEqual((await counts()).counts, { wd: 1, sat: 0, sun: 1 });
  await save('alice', []);
  assert.deepStrictEqual([kept(), (await counts()).counts], [[], { wd: 0, sat: 0, sun: 0 }]);
});
test('运营统计：因「报名人数不够」删除的活动只给管理员、只回日期时间水平；别的原因和撤回的不算', async () => {
  const env = setup();
  env.coll('draws').d1.date = '2026-11-20';
  env.coll('draws').d1.startTime = '09:00';
  env.coll('draws').d1.level = { min: 3, max: 3.5 };
  ok(await adminCall(env, 'boss', 'removeDraw', { drawId: 'd1', reason: '报名人数不够' }));
  ok(await adminCall(env, 'boss', 'removeDraw', { drawId: 'd2', reason: '重复创建' }));
  no(await env.call('alice', 'opsDroppedDraws'), /管理员/);
  const r = ok(await adminCall(env, 'boss', 'opsDroppedDraws'));
  assert.deepStrictEqual(r.list, [{ date: '2026-11-20', startTime: '09:00', level: { min: 3, max: 3.5 } }]);
  ok(await adminCall(env, 'boss', 'restoreDraw', { drawId: 'd1' }));
  assert.deepStrictEqual(ok(await adminCall(env, 'boss', 'opsDroppedDraws')).list, []);
});
test('照片：管理员可以移除成员的照片（留档），普通成员不能', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'a') }));
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  no(await env.call('bob', 'adminClearPhoto', { uid: 'alice' }), /管理员/);
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'a')));
  let a = ok(await adminCall(env, 'boss', 'listMembers')).active.find((x) => x.uid === 'alice');
  assert.ok(a.hasPhoto && !a.photoHidden);
  // 关了公开展示：照片不下发，成员列表标出「有照片但没公开」，管理员照样能移除
  ok(await env.call('alice', 'setShown', { on: false }));
  a = ok(await adminCall(env, 'boss', 'listMembers')).active.find((x) => x.uid === 'alice');
  assert.ok(a.hasPhoto && a.photoHidden);
  ok(await adminCall(env, 'boss', 'adminClearPhoto', { uid: 'alice' }));
  assert.strictEqual(env.coll('players').p_alice.photo, '');
  assert.ok(env.deletedFiles.includes(frozen(env, pf('alice', 'a'))));
  const log = Object.values(env.coll('requests')).find((x) => x.type === 'adminPhoto');
  assert.ok(log && log.by === 'boss' && log.target === 'alice' && log.byAdmin);
});

test('照片：审核对象是不可变快照；内部字段不能经本人资料、网关或 dataset 泄露', async () => {
  const env = setup();
  const source = pf('alice', 'immutable');
  env.fileContents = { [source]: 'checked bytes' };
  ok(await env.call('alice', 'setPhoto', { fileID: source }));
  const f = frozen(env, source);
  env.fileContents[source] = 'unmoderated overwrite';
  assert.strictEqual(String(env.fileContents[f]), 'checked bytes');
  assert.ok(env.mediaChecks[0].mediaUrl.endsWith(f));
  for (const response of [
    ok(await env.call('bob', 'data', { op: 'doc', coll: 'players', id: 'p_alice' })),
    ok(await env.call('bob', 'data', { op: 'get', coll: 'players' })),
    ok(await env.call('alice', 'saveProfile', { name: 'Alice', gender: 'f' })),
    ok(await env.call('bob', 'dataset')),
  ]) assert.ok(!/photoTrace|photoRequest|photoAttempts|trace1/.test(JSON.stringify(response)));
  no(await env.call('bob', 'data', { op: 'count', coll: 'players', where: { photoTrace: 'trace1' } }));
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, f);
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [source] })).files, {});
});
test('照片：检测提交等待期间清除或换图，晚完成的提交不能恢复旧照片或覆盖新状态', async () => {
  const env = setup();
  let release, started;
  const entered = new Promise((r) => { started = r; });
  env.checkMedia = () => { started(); return new Promise((r) => { release = r; }); };
  const first = env.call('alice', 'setPhoto', { fileID: pf('alice', 'slow') });
  await entered;
  ok(await adminCall(env, 'boss', 'adminClearPhoto', { uid: 'alice' }));
  env.checkMedia = null;
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'new') }));
  release({ errCode: 0, traceId: 'slow-trace' });
  ok(await first);
  assert.strictEqual(ok(await env.call('alice', 'myPhoto')).state, 'checking');
  await env.push({ trace_id: 'slow-trace', result: { suggest: 'pass' } });
  assert.ok(!env.coll('players').p_alice.photo);
  await env.push({ trace_id: 'trace2', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'new')));
});
test('照片：回调与清除同时发生不复活照片；仅待检测时的管理员清除也留档', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'race') }));
  await Promise.all([
    env.push({ trace_id: 'trace1', result: { suggest: 'pass' } }),
    adminCall(env, 'boss', 'adminClearPhoto', { uid: 'alice' }),
  ]);
  assert.strictEqual(env.coll('players').p_alice.photo, '');
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, '');
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'pending') }));
  ok(await adminCall(env, 'boss', 'adminClearPhoto', { uid: 'alice' }));
  assert.strictEqual(Object.values(env.coll('requests')).filter((x) => x.type === 'adminPhoto').length, 2);
});
test('照片：并发重复提交只检测一次；客户端来源或 userInfo 空值不能冒充推送', async () => {
  const env = setup();
  const results = await Promise.all(Array.from({ length: 15 }, () => env.call('alice', 'setPhoto', { fileID: pf('alice', 'same') })));
  assert.strictEqual(results.filter((r) => r.ok).length, 1);
  assert.strictEqual(env.mediaChecks.length, 1);
  for (const userInfo of [null, false, {}]) no(await env.fn.main({ Event: 'wxa_media_check', trace_id: 'trace1', userInfo, result: { suggest: 'pass' } }));
  env.source = 'wx_client';
  no(await env.fn.main({ Event: 'wxa_media_check', trace_id: 'trace1', result: { suggest: 'pass' } }));
  env.source = 'wx_client,wx_callback';
  no(await env.fn.main({ Event: 'wxa_media_check', trace_id: 'trace1', result: { suggest: 'pass' } }));
  env.source = '';
  no(await env.fn.main({ Event: 'wxa_media_check', trace_id: 'trace1', result: { suggest: 'pass' } }));
  assert.ok(!env.coll('players').p_alice.photo);
});
test('照片：线上真实推送（SOURCE = wx_callback，带 userInfo）能发布照片', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'real') }));
  env.source = 'wx_callback';
  env.openid = '';
  assert.strictEqual(await env.fn.main({ Event: 'wxa_media_check', MsgType: 'event', trace_id: 'trace1', userInfo: { appId: 'wxapp', openId: '' }, result: { suggest: 'pass', label: 100 } }), 'success');
  assert.ok(/player-photos\/alice\//.test(env.coll('players').p_alice.photo));
  assert.strictEqual(env.coll('avatar_checks').trace1.status, 'pass');
});
test('照片：推送的上下文里没有环境 ID 时，通过的照片照样发布（不会当成路径不对删掉）', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'noenv') }));
  env.env = '';
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass', label: 100 } });
  env.env = undefined;
  assert.ok(/player-photos\/alice\//.test(env.coll('players').p_alice.photo));
  assert.strictEqual(env.coll('avatar_checks').trace1.status, 'pass');
  assert.ok(!env.removed || !env.removed.some((f) => f === env.coll('players').p_alice.photo));
});

test('照片：回调数据库故障向上传递以便重试；重试后仍能发布', async () => {
  const env = setup();
  ok(await env.call('alice', 'setPhoto', { fileID: pf('alice', 'db-failure') }));
  env.beforeDocGet = (coll) => { if (coll === 'avatar_checks') throw new Error('database temporarily unavailable'); };
  await assert.rejects(env.push({ trace_id: 'trace1', result: { suggest: 'pass' } }), /temporarily unavailable/);
  assert.strictEqual(env.coll('avatar_checks').trace1.status, 'checking');
  env.beforeDocGet = null;
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, frozen(env, pf('alice', 'db-failure')));
});
test('照片：不同文件并发提交仍受十次上限约束；没有当前环境时拒绝上传', async () => {
  const env = setup();
  const results = await Promise.all(Array.from({ length: 15 }, (_, i) => env.call('alice', 'setPhoto', { fileID: pf('alice', 'parallel' + i) })));
  assert.strictEqual(results.filter((r) => r.ok).length, 10);
  assert.strictEqual(env.mediaChecks.length, 10);
  assert.strictEqual(env.coll('players').p_alice.photoAttempts.length, 10);
  assert.ok(env.deletedFiles.includes(pf('alice', 'parallel14')));
  env.env = '';
  no(await env.call('bob', 'setPhoto', { fileID: pf('bob', 'envless') }), /位置不对/);
});

/* ---------- 球员照片缩略图（320×320，跟着检测结果走） ---------- */
const J = require('../cloudfunctions/tennis/vendor/jpeg-js');
// 生成测试用 JPG：左半边红、右半边蓝
function jpg(w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(x < w / 2 ? [220, 30, 30, 255] : [30, 30, 220, 255], (y * w + x) * 4);
  return J.encode({ data, width: w, height: h }, 90).data;
}
const urlsOf = (r) => ({ files: r.files, thumbs: r.thumbs });
const thumbOf = (env, source) => Object.values(env.coll('avatar_checks')).find((c) => c.sourceID === source).thumb;
test('照片缩略图：从检测快照缩成 320×320，跟着检测结果公开；photoUrls 默认发缩略图、full 发原图；缩略图编号不下发', async () => {
  const env = setup();
  const source = pf('alice', 't1');
  env.fileContents = { [source]: jpg(1080, 1080) };
  ok(await env.call('alice', 'setPhoto', { fileID: source }));
  const f = frozen(env, source), t = thumbOf(env, source);
  assert.strictEqual(t, f.replace(/\.jpg$/, '-s.jpg'), '放在快照旁边（客户端不可读写的目录）');
  assert.ok(env.mediaChecks[0].mediaUrl.endsWith(f), '检测的仍是原图快照');
  const img = J.decode(env.fileContents[t], { useTArray: true });
  assert.deepStrictEqual([img.width, img.height], [320, 320]);
  const px = (x, y) => Array.from(img.data.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 3));
  assert.ok(px(40, 160)[0] > 180 && px(40, 160)[2] < 80, '左半边红');
  assert.ok(px(280, 160)[2] > 180 && px(280, 160)[0] < 80, '右半边蓝');
  assert.ok(env.fileContents[t].length < env.fileContents[f].length / 4, '体积小得多');
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [f] })).files, {}, '检测中不发');
  assert.ok(!env.coll('players').p_alice.photoThumb);
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, f);
  assert.strictEqual(env.coll('players').p_alice.photoThumb, t);
  assert.deepStrictEqual(urlsOf(ok(await env.call('bob', 'photoUrls', { fileIDs: [f] }))), { files: { [f]: 'https://tmp/' + t }, thumbs: { [f]: 1 } });
  assert.deepStrictEqual(urlsOf(ok(await env.call('bob', 'photoUrls', { fileIDs: [f], full: true }))), { files: { [f]: 'https://tmp/' + f }, thumbs: {} });
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [t] })).files, {}, '直接拿缩略图编号换不到链接');
  for (const response of [
    ok(await env.call('bob', 'data', { op: 'doc', coll: 'players', id: 'p_alice' })),
    ok(await env.call('bob', 'data', { op: 'get', coll: 'players' })),
    ok(await env.call('alice', 'saveProfile', { name: 'Alice', gender: 'f' })),
    ok(await env.call('bob', 'dataset')),
  ]) assert.ok(!/photoThumb|-s\.jpg/.test(JSON.stringify(response)));
  no(await env.call('bob', 'data', { op: 'count', coll: 'players', where: { photoThumb: t } }));
  // 关闭公开展示：缩略图也拿不到
  ok(await env.call('alice', 'setShown', { on: false }));
  assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [f] })).files, {});
});
test('照片缩略图：不是正方形的居中取方；换新照片删旧缩略图；没通过、被取代、清除都连同缩略图删掉', async () => {
  const env = setup();
  env.fileContents = {};
  const src = (n, w = 400, h = 400) => { const s = pf('alice', n); env.fileContents[s] = jpg(w, h); return s; };
  const a = src('a', 1200, 600);
  ok(await env.call('alice', 'setPhoto', { fileID: a }));
  const ta = thumbOf(env, a);
  const img = J.decode(env.fileContents[ta], { useTArray: true });
  assert.deepStrictEqual([img.width, img.height], [320, 320]);
  await env.push({ trace_id: 'trace1', result: { suggest: 'pass' } });
  const b = src('b');
  ok(await env.call('alice', 'setPhoto', { fileID: b }));
  await env.push({ trace_id: 'trace2', result: { suggest: 'risky' } });
  assert.ok(env.deletedFiles.includes(frozen(env, b)) && env.deletedFiles.includes(thumbOf(env, b)), '没通过：快照和缩略图都删');
  assert.strictEqual(env.coll('players').p_alice.photoThumb, ta, '原来的照片不受影响');
  const c = src('c'), d = src('d');
  ok(await env.call('alice', 'setPhoto', { fileID: c }));
  ok(await env.call('alice', 'setPhoto', { fileID: d }));
  assert.ok(env.deletedFiles.includes(thumbOf(env, c)), '检测中被取代：缩略图删');
  await env.push({ trace_id: 'trace4', result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photoThumb, thumbOf(env, d));
  assert.ok(env.deletedFiles.includes(frozen(env, a)) && env.deletedFiles.includes(ta), '换新照片：旧照片和旧缩略图都删');
  assert.ok(!env.deletedFiles.includes(thumbOf(env, d)));
  ok(await adminCall(env, 'boss', 'adminClearPhoto', { uid: 'alice' }));
  assert.ok(env.deletedFiles.includes(thumbOf(env, d)), '管理员移除：缩略图一起删');
  assert.strictEqual(env.coll('players').p_alice.photoThumb, '');
});
test('photoUrls check（2026-12-04 冷启动头像）：只回还公开的照片，不换临时链接、不补做缩略图；关掉公开展示、检测中、缩略图编号、别的目录都不算', async () => {
  const env = setup();
  const sdk = require.cache['wx-server-sdk'].exports, orig = { t: sdk.getTempFileURL, d: sdk.downloadFile };
  let temp = 0, down = 0;
  sdk.getTempFileURL = (o) => { temp++; return orig.t(o); };
  sdk.downloadFile = (o) => { down++; return orig.d(o); };
  try {
    const legacy = 'cloud://env1.x/player-photos/alice/old1.jpg';
    env.fileContents = { [legacy]: jpg(1080, 1080) };
    Object.assign(env.coll('players').p_alice, { photo: legacy }); // 没有缩略图的旧照片
    const hidden = 'cloud://env1.x/player-photos/eve/e1.jpg';
    Object.assign(env.coll('players').p_eve, { photo: hidden, shown: false });
    const wrongDir = pf('carl', 'c1');
    Object.assign(env.coll('players').p_carl, { photo: wrongDir });
    const r = ok(await env.call('bob', 'photoUrls', { fileIDs: [legacy, hidden, wrongDir, legacy.replace(/\.jpg$/, '-s.jpg'), 'cloud://env1.x/player-photos/nobody/x.jpg'], check: true }));
    assert.deepStrictEqual([r.shown, r.files, r.thumbs], [{ [legacy]: 1 }, undefined, undefined]);
    assert.deepStrictEqual([temp, down], [0, 0], '不换链接、不下载原图补缩略图');
    assert.ok(!env.coll('players').p_alice.photoThumb);
    assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [], check: true })).shown, {});
    ok(await env.call('alice', 'setShown', { on: false }));
    assert.deepStrictEqual(ok(await env.call('bob', 'photoUrls', { fileIDs: [legacy], check: true })).shown, {}, '关掉公开展示：不算公开');
    assert.deepStrictEqual(ok(await env.call('stranger', 'photoUrls', { fileIDs: [legacy], check: true })).shown, {}, '新用户照样按公开展示算');
  } finally { sdk.getTempFileURL = orig.t; sdk.downloadFile = orig.d; }
});
test('照片缩略图：以前没有缩略图的照片在 photoUrls 里补做一次；做不出来照常发原图；补做期间换了照片就删掉', async () => {
  const env = setup();
  const photo = 'cloud://env1.x/player-photos/alice/old1.jpg', t = 'cloud://env1.x/player-photos/alice/old1-s.jpg';
  env.fileContents = { [photo]: jpg(1080, 1080) };
  Object.assign(env.coll('players').p_alice, { photo });
  assert.deepStrictEqual(urlsOf(ok(await env.call('bob', 'photoUrls', { fileIDs: [photo] }))), { files: { [photo]: 'https://tmp/' + t }, thumbs: { [photo]: 1 } });
  assert.strictEqual(env.coll('players').p_alice.photoThumb, t);
  delete env.fileContents[t];
  ok(await env.call('bob', 'photoUrls', { fileIDs: [photo] }));
  assert.ok(!env.fileContents[t], '已经有缩略图：不再重做');
  // 解码不了：发原图，不标缩略图
  const bad = 'cloud://env1.x/player-photos/bob/old2.jpg';
  Object.assign(env.coll('players').p_bob, { photo: bad });
  assert.deepStrictEqual(urlsOf(ok(await env.call('alice', 'photoUrls', { fileIDs: [bad] }))), { files: { [bad]: 'https://tmp/' + bad }, thumbs: {} });
  assert.ok(!env.coll('players').p_bob.photoThumb);
  // 没同意公开展示：不补、不发
  const hidden = 'cloud://env1.x/player-photos/eve/old3.jpg';
  env.fileContents[hidden] = jpg(400, 400);
  Object.assign(env.coll('players').p_eve, { photo: hidden, shown: false });
  assert.deepStrictEqual(urlsOf(ok(await env.call('alice', 'photoUrls', { fileIDs: [hidden] }))), { files: {}, thumbs: {} });
  assert.ok(!env.fileContents['cloud://env1.x/player-photos/eve/old3-s.jpg']);
  // 补做期间照片被清除：刚做的缩略图删掉，不记上
  const race = 'cloud://env1.x/player-photos/carl/old4.jpg', raceT = 'cloud://env1.x/player-photos/carl/old4-s.jpg';
  const bytes = jpg(400, 400);
  Object.defineProperty(env.fileContents, race, { enumerable: true, get() { env.coll('players').p_carl.photo = ''; return bytes; } });
  Object.assign(env.coll('players').p_carl, { photo: race });
  ok(await env.call('alice', 'photoUrls', { fileIDs: [race] }));
  assert.ok(env.deletedFiles.includes(raceT));
  assert.ok(!env.coll('players').p_carl.photoThumb);
});

/* ---------- 第二批稳定性：申请领取超时、freeLock 事务、事务里文档缺失、单场安排、抢七小分、积分更正 ---------- */
// 锁定的日常比赛 + 一条待处理的改分申请（bob 提出，alice 处理）
// 两人活动里 Alice 4:2 胜、Bob 确认（锁定）后申请改成 1:4
async function lockedWithRequest(env) {
  env.put('draws', { _id: 'dl', _openid: 'owner', title: 'T', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }] });
  env.put('signups', { _id: 'sla', _openid: 'alice', drawId: 'dl', name: 'Alice' });
  env.put('signups', { _id: 'slb', _openid: 'bob', drawId: 'dl', name: 'Bob' });
  const E = require('../utils/event');
  const f = E.scheduleOf(Object.assign({}, env.coll('draws').dl), []).find((x) => x.ready);
  assert.strictEqual(f.aMembers[0], 'Alice');
  const id = ok(await env.call('alice', 'recordEventMatch', { drawId: 'dl', key: f.key, sets: [{ a: 4, b: 2 }] })).matchId;
  ok(await env.call('bob', 'confirmResult', { matchId: id }));
  const req = ok(await env.call('bob', 'requestScoreChange', { matchId: id, sets: [{ a: 1, b: 4 }], reason: '比分录反了' }));
  return { id, reqId: req.requestId };
}
test('申请领取：处理中（未超时）不能重复处理；上次执行中断（领取超过 60 秒、或旧版没有领取时间）可以重新领取，两人同时回收只有一个成功', async () => {
  const env = setup();
  const { id, reqId } = await lockedWithRequest(env);
  const r = env.coll('requests')[reqId];
  Object.assign(r, { status: 'processing', claimedBy: 'alice', claimedMs: Date.now() - 5000 }); // 刚领取，云函数还在跑
  no(await env.call('alice', 'respondScoreChange', { requestId: reqId, accept: true }), /处理中/);
  no(await env.call('bob', 'cancelScoreChange', { requestId: reqId }), /处理中/);
  assert.strictEqual(env.coll('matches')[id].winner, 'a');
  // 领取 61 秒还没结束：上次执行已中断（云函数最长 60 秒），可以重新处理
  r.claimedMs = Date.now() - 61000;
  assert.strictEqual(ok(await env.call('alice', 'respondScoreChange', { requestId: reqId, accept: true })).status, 'accepted');
  assert.strictEqual(env.coll('matches')[id].winner, 'b');
  assert.strictEqual(env.coll('requests')[reqId].status, 'accepted');
  // 旧版领取的（没有 claimedMs）当作已中断；两人同时回收：只有一个成功
  const env2 = setup();
  const { reqId: q2 } = await lockedWithRequest(env2);
  Object.assign(env2.coll('requests')[q2], { status: 'processing', claimedBy: 'alice', claimedAt: 5 });
  const both = await Promise.all([env2.call('alice', 'respondScoreChange', { requestId: q2, accept: false }), env2.call('bob', 'cancelScoreChange', { requestId: q2 })]);
  assert.strictEqual(both.filter((x) => x.ok).length, 1, JSON.stringify(both));
  assert.ok(['rejected', 'cancelled'].includes(env2.coll('requests')[q2].status));
  // 管理员撤销：处理中（未超时）拒绝，中断的可以继续
  const env3 = setup();
  const { id: id3, reqId: q3 } = await lockedWithRequest(env3);
  Object.assign(env3.coll('requests')[q3], { status: 'processing', claimedBy: 'alice', claimedMs: Date.now() });
  no(await adminCall(env3, 'admin', 'revokeMatch', { matchId: id3 }), /处理中/);
  env3.coll('requests')[q3].claimedMs = Date.now() - 120000;
  ok(await adminCall(env3, 'admin', 'revokeMatch', { matchId: id3 }));
  assert.ok(!env3.coll('matches')[id3]);
  assert.strictEqual(env3.coll('requests')[q3].status, 'stale');
});
test('退赛申请领取中断：发起人可以重新处理；release 后领取时间清掉', async () => {
  const env = setup();
  env.put('draws', { _id: 'dw', _openid: 'owner', title: 'T', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }] });
  env.put('signups', { _id: 'sa', _openid: 'alice', drawId: 'dw', name: 'Alice' });
  env.put('signups', { _id: 'sb', _openid: 'bob', drawId: 'dw', name: 'Bob' });
  const { requestId } = ok(await env.call('alice', 'requestWithdraw', { drawId: 'dw', reason: '受伤' }));
  Object.assign(env.coll('requests')[requestId], { status: 'processing', claimedBy: 'owner', claimedMs: Date.now() });
  no(await env.call('owner', 'handleWithdraw', { drawId: 'dw', requestId, approve: false, reason: '已经开赛，请打完' }), /处理中/);
  no(await env.call('alice', 'requestWithdraw', { drawId: 'dw', reason: '受伤' }), /待处理/);
  env.coll('requests')[requestId].claimedMs = Date.now() - 61000;
  assert.strictEqual(ok(await env.call('owner', 'handleWithdraw', { drawId: 'dw', requestId, approve: false, reason: '已经开赛，请打完' })).status, 'rejected');
});
test('freeLock：被拒后再次申请，归档和删除在同一事务里；同时提交两次只归档一份、只留一条待处理', async () => {
  const env = setup();
  const { id, reqId } = await lockedWithRequest(env);
  ok(await env.call('alice', 'respondScoreChange', { requestId: reqId, accept: false, note: '原比分没有问题' }));
  const ask = () => env.call('bob', 'requestScoreChange', { matchId: id, sets: [{ a: 1, b: 4 }], reason: '局数录错了' });
  const both = await Promise.all([ask(), ask()]);
  assert.strictEqual(both.filter((x) => x.ok).length, 1, JSON.stringify(both));
  const rs = Object.values(env.coll('requests')).filter((x) => x.type === 'score');
  assert.strictEqual(rs.filter((x) => x.archivedFrom === reqId).length, 1, '只归档一份');
  assert.strictEqual(rs.filter((x) => x.archivedFrom === reqId)[0].status, 'rejected');
  assert.strictEqual(env.coll('requests')[reqId].status, 'pending');
  assert.strictEqual(env.coll('requests')[reqId].reason, '局数录错了');
  // 有待处理的申请时不归档、不删除
  const before = JSON.stringify(env.coll('requests'));
  no(await ask(), /待处理/);
  assert.strictEqual(JSON.stringify(env.coll('requests')), before);
});

// 文档在事务里读的那一刻不在了（被删除 / 并发移除）：先空跑一次数出这份文档被读了几次，再在最后一次读之前删掉
const plainCopy = (v) => JSON.parse(JSON.stringify(v));
async function vanishAtLast(make, coll, id, run) {
  const e1 = make(); let n = 0;
  e1.beforeDocGet = (c, i) => { if (c === coll && i === id) n++; };
  await run(e1);
  const e2 = make(); let k = 0;
  e2.beforeDocGet = (c, i) => { if (c === coll && i === id && ++k === n) delete e2.coll(c)[i]; };
  assert.ok(n > 0, `${coll}/${id} 没被读过`);
  return run(e2);
}
test('事务里文档缺失：报名、取消报名、改规则、生成对阵、录分、照片的事务都按业务提示拒绝，不报服务器出错', async () => {
  const server = /服务器出错/;
  const bad = (r, what) => { if (r.ok === false) assert.ok(!server.test(r.error), `${what}：${r.error}`); };
  const withSignups = () => { const env = setup(); env.coll('draws').d1.size = 4; ['alice', 'bob', 'carl', 'eve'].forEach((u) => env.put('signups', { _id: 's_' + u, _openid: u, drawId: 'd1', name: u[0].toUpperCase() + u.slice(1), createdAt: 1 })); return env; };
  let r = await vanishAtLast(setup, 'draws', 'd1', (env) => env.call('alice', 'signUp', { drawId: 'd1' }));
  no(r, /截止/);
  r = await vanishAtLast(withSignups, 'draws', 'd1', (env) => env.call('alice', 'cancelSignup', { drawId: 'd1' }));
  no(r, /不能直接取消/);
  r = await vanishAtLast(setup, 'draws', 'd1', (env) => adminCall(env, 'owner', 'updateDrawSettings', { drawId: 'd1', settingsVersion: 0, settings: { mode: 'bracket', size: 4, rules: {} } }));
  no(r, /不能修改/);
  const D2 = require('../utils/draw');
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  r = await vanishAtLast(withSignups, 'draws', 'd1', (env) => adminCall(env, 'owner', 'generateDraw', { drawId: 'd1', draw: { entrants: ents, lines: D2.makeBracket(ents, [], 4), size: 4 } }));
  no(r, /已有更新/);
  const fixedLines = D2.makeBracket(ents, [], 4); // 抽签是随机的：几个环境共用同一份
  const drawn = () => { const env = setup(); env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: plainCopy(fixedLines) }); ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n })); return env; };
  const E2 = require('../utils/event');
  const semi = E2.scheduleOf(Object.assign({}, drawn().coll('draws').d5), []).find((x) => x.ready);
  r = await vanishAtLast(drawn, 'draws', 'd5', (env) => env.call(semi.aMembers[0].toLowerCase(), 'recordEventMatch', { drawId: 'd5', key: semi.key, sets: [{ a: 4, b: 1 }] }));
  no(r, /对阵已更新/);
  // 照片：上传、清除时本人资料刚被删掉
  r = await vanishAtLast(setup, 'players', 'p_alice', (env) => env.call('alice', 'setPhoto', { fileID: pf('alice', 'v1') }));
  bad(r, 'setPhoto');
  const withPhoto = () => { const env = setup(); Object.assign(env.coll('players').p_alice, { photo: 'cloud://env1.x/player-photos/alice/old.jpg' }); return env; };
  r = await vanishAtLast(withPhoto, 'players', 'p_alice', (env) => env.call('alice', 'setPhoto', { fileID: '' }));
  bad(r, 'clearPhoto');
  // 检测结果回来时检测记录指向的资料已经不在：照常处理完，不公开、删掉检测副本
  const env = setup();
  env.put('avatar_checks', { _id: 'tz', uid: 'zed', playerId: 'p_zed', request: 'rq', status: 'checking', fileID: 'cloud://env1.x/player-photos/zed/rq.jpg', thumb: '', at: Date.now() });
  assert.strictEqual(await env.push({ trace_id: 'tz', result: { suggest: 'pass' } }), 'success');
  assert.strictEqual(env.coll('avatar_checks').tz.status, 'replaced');
  assert.ok(env.deletedFiles.includes('cloud://env1.x/player-photos/zed/rq.jpg'));
  // 检测超时（expireCheck）时资料不在：照样判为出错
  env.put('avatar_checks', { _id: 'tx', uid: 'alice', playerId: 'p_gone', request: '', status: 'checking', fileID: 'cloud://env1.x/player-photos/alice/x.jpg', at: Date.now() - 2 * 3600 * 1000 });
  ok(await env.call('alice', 'myPhoto'));
  assert.strictEqual(env.coll('avatar_checks').tx.status, 'error');
});
test('单场安排：只改这一场（slots.<key>），不覆盖别的场次；清空只去掉这一场', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, date: '2026-11-21', entrants: ents, lines: D.makeBracket(ents, [], 4), slots: {} });
  const E2 = require('../utils/event');
  const [k1, k2] = E2.scheduleOf(Object.assign({}, env.coll('draws').d5), []).filter((x) => x.ready).map((x) => x.key);
  // 两个页面都基于「没有安排」的旧数据各排一场：后保存的不会把先保存的冲掉
  const both = await Promise.all([
    env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: k1, slot: { time: '09:00', court: '3 号场' } }),
    env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: k2, slot: { time: '10:00' } }),
  ]);
  both.forEach(ok);
  assert.deepStrictEqual(Object.keys(env.coll('draws').d5.slots).sort(), [k1, k2].sort());
  assert.strictEqual(env.coll('draws').d5.slots[k1].time, '09:00');
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: k1, slot: {} }));
  assert.deepStrictEqual(Object.keys(env.coll('draws').d5.slots), [k2]);
  // 很老的活动没有 slots 字段：同时排两场也走 slots.<key>，不会互相冲掉
  delete env.coll('draws').d5.slots;
  const bothOld = await Promise.all([
    env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: k1, slot: { time: '08:30' } }),
    env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: k2, slot: { time: '09:30' } }),
  ]);
  bothOld.forEach(ok);
  assert.deepStrictEqual(Object.keys(env.coll('draws').d5.slots).sort(), [k1, k2].sort());
  assert.strictEqual(env.coll('draws').d5.slots[k1].time, '08:30');
  assert.strictEqual(env.coll('draws').d5.slots[k2].time, '09:30');
  // 直接带名单创建的活动：初始就有 slots 对象
  const directId = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: { title: '直接签表', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) },
  })).id;
  assert.deepStrictEqual(env.coll('draws')[directId].slots, {});
});
test('中途退赛：抢七小分必须是两边都填的合法整数；没填照常', async () => {
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const fixedLines = D.makeBracket(ents, [], 4);
  const mk = () => { const env = setup(); env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: plainCopy(fixedLines), rules: { ko: { setGames: 6, noAd: true, bestOf: 3 } } }); ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n })); return env; };
  const E2 = require('../utils/event');
  const key = E2.scheduleOf(Object.assign({}, mk().coll('draws').d5), []).find((x) => x.ready).key;
  const go = (env, sets) => env.call('owner', 'resolveFixture', { drawId: 'd5', key, kind: 'retired', loser: 'a', reason: '受伤', sets });
  for (const tb of [['x', '5'], ['7.5', '5'], ['-1', '5'], ['7', ''], ['', '3'], [7, 'abc'], ['100', '5']]) {
    const env = mk();
    no(await go(env, [{ a: 7, b: 6, tbA: tb[0], tbB: tb[1] }]), /抢七/);
    assert.ok(!Object.values(env.coll('matches')).length, JSON.stringify(tb));
  }
  let env = mk();
  ok(await go(env, [{ a: 7, b: 6, tbA: 7, tbB: '5' }, { a: 2, b: 1 }]));
  const m = Object.values(env.coll('matches'))[0];
  assert.deepStrictEqual([m.sets[0].tbA, m.sets[0].tbB], [7, 5]);
  assert.ok(!('tbA' in m.sets[1]));
  env = mk();
  ok(await go(env, [{ a: 3, b: 2, tbA: null, tbB: null }]));
  assert.ok(!('tbA' in Object.values(env.coll('matches'))[0].sets[0]), 'null 当作没填');
});

/* ---------- 2026-11-25 云函数提速（并行查库）：返回内容不变 ---------- */
test('matchState 并行查库后返回不变：日常（参加者 / 旁人 / detail）、有待处理改分申请、活动（发起人 / 对方待确认）、被取代的旧记录不补快照', async () => {
  const env = setup();
  const id = ok(await daily(env, 'alice', 'bob'))._id;
  const d0 = ok(await env.call('alice', 'matchState', { matchId: id, detail: true }));
  assert.deepStrictEqual([d0.finished, d0.reason, d0.daily, d0.confirmed, 'canEdit' in d0, d0.canConfirm, d0.canRequestChange, d0.status, d0.changes, d0.sides, d0.request],
    [true, '', true, false, false, false, false, 'official', [], { a: '录入', b: '' }, null]);
  assert.strictEqual(d0.match._id, id);
  const e0 = ok(await env.call('eve', 'matchState', { matchId: id }));
  assert.deepStrictEqual([e0.mySide, e0.reason, 'match' in e0, 'status' in e0], ['', '你不是这场比赛的参加者（按账号判断，不看昵称）', false, false]);
  // 锁定 + 以前提交的改分申请：参加者看得到原因，旁人看不到；改分申请的申请人名字、确认方名字都对
  ok(await env.call('bob', 'confirmResult', { matchId: id }));
  legacyRequest(env, id);
  const a1 = ok(await env.call('alice', 'matchState', { matchId: id, detail: true }));
  assert.deepStrictEqual([a1.confirmed, a1.sides, a1.canRequestChange, a1.request.requester, a1.request.reason, a1.request.canRespond, a1.request.mine],
    [true, { a: '录入', b: 'Bob' }, false, 'Bob', '比分录反了', true, false]);
  const e1 = ok(await env.call('eve', 'matchState', { matchId: id }));
  assert.deepStrictEqual([e1.request.reason, e1.request.canRespond, e1.request.requester], ['', false, 'Bob']);
  // 活动比赛：发起人 isOwner，对方待确认
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  env.put('draws', { _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, entrants: ents, lines: D.makeBracket(ents, [], 4) });
  ents.forEach((n) => env.put('signups', { _id: 's_' + n, _openid: n.toLowerCase(), drawId: 'd5', name: n }));
  const E = require('../utils/event');
  const semi = E.scheduleOf(Object.assign({}, env.coll('draws').d5), []).find((x) => x.ready && x.aMembers.concat(x.bMembers).indexOf('Alice') >= 0);
  const aSide = semi.aMembers[0] === 'Alice';
  const opp = (aSide ? semi.bMembers[0] : semi.aMembers[0]).toLowerCase();
  const sid = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd5', key: semi.key, sets: [aSide ? { a: 4, b: 1 } : { a: 1, b: 4 }] })).matchId;
  const o = ok(await env.call('owner', 'matchState', { matchId: sid, detail: true }));
  assert.deepStrictEqual([o.isOwner, o.daily, o.confirmed, o.status, o.drawId, o.drawKey], [true, false, false, 'official', 'd5', semi.key]);
  const op = ok(await env.call(opp, 'matchState', { matchId: sid }));
  assert.deepStrictEqual([op.isOwner, op.canConfirm, op.reason], [false, true, '请先确认比分']);
  // 被取代：同一场两条云端写入的记录，旧的那条返回 supersededBy，不带确认情况，也不补 verified 快照
  const base = { type: 'single', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], drawId: 'd5', drawKey: 'zz', winner: 'a', sets: [{ a: 4, b: 1 }], date: '2026-11-02', recordedBy: 'alice', rulingSig: '' };
  env.put('matches', Object.assign({ _id: 'old1', createdAt: 1 }, base));
  env.put('matches', Object.assign({ _id: 'new1', createdAt: 2 }, base, { sets: [{ a: 4, b: 2 }] }));
  const sup = ok(await env.call('alice', 'matchState', { matchId: 'old1', detail: true }));
  assert.deepStrictEqual([sup.finished, sup.reason, sup.supersededBy, 'confirmed' in sup, 'request' in sup, sup.match._id, sup.status], [false, '这条比分已被新的记录取代', 'new1', false, false, 'old1', 'official']);
  assert.ok(!env.coll('verified').old1);
  // 不存在的比赛：照旧按原来的提示拒绝
  const gone = ok(await env.call('alice', 'matchState', { matchId: 'nope' }));
  assert.deepStrictEqual([gone.finished, gone.reason, gone.drawId, gone.outcome], [false, '比赛记录不存在（可能已被撤销）', '', '']);
  no(await env.call('alice', 'matchState', {}), /缺少比赛/);
});

test('listMembers 两个集合一起查后返回不变：成员 / 已移除（收起的不显示，手写旧原因不下发）；取最早那条资料；超过 1000 条照样读全；待审核、球队口令、「历史球友」导入已删除', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'boss';
  try {
    env.put('members', { _id: 'p1', status: 'pending', name: 'P1' }); // 以前的申请：不再单独列出，下次打开自动加入
    env.put('members', { _id: 'r1', status: 'removed', name: 'R1', reason: '长期不参加活动' });
    env.put('members', { _id: 'r2', status: 'removed', name: 'R2', reason: '自己写的原因' });
    env.put('members', { _id: 'x1', status: 'removed', name: 'X1', archived: true });
    env.put('players', { _id: 'ghost', _openid: 'ghost', self: true, name: 'Ghost', createdAt: 0 });
    env.put('players', { _id: 'dup', _openid: 'alice', self: true, name: 'AliceNew', createdAt: 99, gender: 'f' });
    env.put('invites', { _id: 'INV1', usedBy: '', revoked: false, expiresAt: Date.now() + 86400000, note: '' });
    for (let i = 0; i < 1005; i++) env.put('members', { _id: 'm' + i, status: 'active', name: 'M' + i });
    const d = ok(await env.call('boss', 'listMembers'));
    assert.deepStrictEqual(Object.keys(d).filter((k) => k !== 'ok').sort(), ['active', 'others']);
    assert.deepStrictEqual(d.others.map((x) => [x.uid, x.reason]), [['r1', '长期不参加活动'], ['r2', '']], '手写的旧原因不下发');
    assert.strictEqual(d.active.length, 5 + 1005 + 1, '超过 1000 位成员照样读全；不在成员表里的管理员也列出来');
    assert.ok(d.active.some((x) => x.uid === 'boss' && x.admin));
    assert.strictEqual(d.active.find((x) => x.uid === 'alice').nickname, 'Alice', '有重复资料时取最早那条');
    no(await env.call('boss', 'importMembers', { uids: ['ghost'] }), /未知操作/);
    assert.ok(!env.coll('members').ghost, '没有成员记录的旧账号不会被导入');
    no(await env.call('alice', 'listMembers'), /管理员/);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});
test('以前的日常比赛：管理员更正写入前被撤销或先撤销再更正都拒绝、不留档，更正失败时释放改分申请', async () => {
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    const mk = () => {
      const env = setup();
      env.put('members', { _id: 'admin', status: 'active' });
      env.put('matches', { _id: 'm1', _openid: 'alice', type: 'single', date: '2026-11-01', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: 2 }], setGames: 4, bestOf: 1, noAd: true });
      return env;
    };
    let envRef;
    // 事务重读前记录被撤销：adminFixScore 返回「这场比赛已被撤销」、不留档，且待处理改分申请释放回 pending
    const mkWithReq = () => {
      const env = mk();
      env.put('requests', { _id: 'sc_m1', type: 'score', matchId: 'm1', status: 'pending', requesterId: 'bob', requesterSide: 'b', from: { sets: [{ a: 4, b: 2 }], winner: 'a' }, to: { sets: [{ a: 1, b: 4 }], winner: 'b', setsWon: { a: 0, b: 1 } } });
      return env;
    };
    const rAdmin = await vanishAtLast(mkWithReq, 'matches', 'm1', (env) => { envRef = env; return env.call('admin', 'adminFixScore', { matchId: 'm1', sets: [{ a: 2, b: 4 }] }); });
    no(rAdmin, /这场比赛已被撤销/);
    assert.strictEqual(Object.values(envRef.coll('requests')).filter((x) => x.type === 'adminScore').length, 0);
    assert.strictEqual(envRef.coll('requests').sc_m1.status, 'pending');

    // 先撤销再更正：同样被拒、不留档
    const envSeq = mk();
    ok(await envSeq.call('admin', 'revokeMatch', { matchId: 'm1' }));
    no(await envSeq.call('admin', 'adminFixScore', { matchId: 'm1', sets: [{ a: 2, b: 4 }] }), /不存在|撤销/);
    assert.strictEqual(Object.values(envSeq.coll('requests')).filter((x) => x.type === 'adminScore').length, 0);
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
});

test('以前的日常比赛决胜盘抢七：管理员更正按这场的抢七校验（占先要领先 2 分），mtbTo 保留；活动不放开', async () => {
  const env = setup();
  env.put('members', { _id: 'admin', status: 'active' });
  const two = [{ a: 4, b: 2 }, { a: 2, b: 4 }];
  const id = ok(await daily(env, 'alice', 'bob', { bestOf: 3, setGames: 4, noAd: false, mtb: true, mtbTo: 7, sets: two.concat({ a: 1, b: 0, tbA: 8, tbB: 6, mtb: true }), setsWon: { a: 2, b: 1 } }))._id;
  const fix = (sets) => adminCall(env, 'admin', 'adminFixScore', { matchId: id, sets });
  no(await fix(two.concat({ a: 0, b: 1, tbA: 9, tbB: 10 })), /抢七/);
  ok(await fix(two.concat({ a: 0, b: 1, tbA: 7, tbB: 9 })));
  assert.deepStrictEqual([env.coll('matches')[id].winner, env.coll('matches')[id].mtbTo], ['b', 7]);
  // 活动规则不放开
  const dId = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '规则测试活动', mode: 'bracket', size: 4, setGames: 4, bestOf: 3, noAd: true, mtb: true, mtbTo: 7 } })).id;
  assert.deepStrictEqual([env.coll('draws')[dId].mtb, env.coll('draws')[dId].mtbTo], [undefined, undefined]);
});

/* ---------- 以前的日常比赛 8 局一盘与决胜盘抢十；活动规则与成长档案不开放 ---------- */
test('以前的日常比赛 8 局一盘与决胜盘抢十：管理员更正按原规则校验；活动与成长档案不开放', async () => {
  const env = setup();
  env.put('members', { _id: 'admin', status: 'active' });
  const fix = (matchId, sets) => adminCall(env, 'admin', 'adminFixScore', { matchId, sets });
  const mtbId = ok(await daily(env, 'alice', 'bob', { bestOf: 3, setGames: 4, noAd: false, mtb: true, sets: [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 12, tbB: 10, mtb: true }], setsWon: { a: 2, b: 1 } }))._id;
  const g8Id = ok(await daily(env, 'alice', 'bob', { bestOf: 1, setGames: 8, noAd: true, sets: [{ a: 9, b: 8, tbA: 7, tbB: 5 }] }))._id;
  no(await fix(mtbId, [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 4, b: 2 }]), /抢十/);
  no(await fix(mtbId, [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 1, tbA: 9, tbB: 10 }]), /领先 2 分/);
  ok(await fix(mtbId, [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 1, tbA: 8, tbB: 10 }]));
  assert.strictEqual(env.coll('matches')[mtbId].winner, 'b');
  assert.deepStrictEqual(env.coll('matches')[mtbId].sets[2], { a: 0, b: 1, tbA: 8, tbB: 10, mtb: true });
  no(await fix(g8Id, [{ a: 8, b: 7 }]), /有效比分/);
  ok(await fix(g8Id, [{ a: 9, b: 7 }]));
  assert.deepStrictEqual(env.coll('matches')[g8Id].sets, [{ a: 9, b: 7 }]);

  // 5. 活动规则不放开 8 局和抢十（createDraw 与 updateDrawSettings 都清理回 4/6、无 mtb）
  const E = require('../utils/event');
  const dId = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '规则测试活动', mode: 'bracket', size: 4,
      setGames: 8, bestOf: 3, noAd: true, mtb: true,
      rules: { ko: { setGames: 8, bestOf: 3, noAd: true, mtb: true }, rounds: { '2': { setGames: 8, bestOf: 3, mtb: true } } },
    },
  })).id;
  const dr = env.coll('draws')[dId];
  assert.strictEqual(dr.setGames, 4);
  assert.strictEqual(dr.mtb, undefined);
  assert.strictEqual(dr.rules.ko.setGames, 4);
  assert.strictEqual(dr.rules.ko.mtb, undefined);
  assert.strictEqual(dr.rules.rounds['2'].setGames, 4);
  assert.strictEqual(dr.rules.rounds['2'].mtb, undefined);
  assert.strictEqual(E.ruleFor(Object.assign({ _id: dId }, dr), '1-0').setGames, 4);
  assert.strictEqual(E.ruleFor(Object.assign({ _id: dId }, dr), '1-0').mtb, undefined);

  // 6. 成长档案收到 setGames: 8 或 mtb: true 直接拒绝「规则不对」
  const G = require('../pkg-manage/utils/growth');
  assert.strictEqual(G.clean({ date: '2026-11-30', type: 'single', kind: 'formal', setGames: 8, noAd: true, bestOf: 1, sets: [{ a: 8, b: 6 }], tags: [] }, '2026-11-30').msg, '规则不对');
  assert.strictEqual(G.clean({ date: '2026-11-30', type: 'single', kind: 'formal', setGames: 4, noAd: true, bestOf: 3, mtb: true, sets: [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 10, tbB: 8 }], tags: [] }, '2026-11-30').msg, '规则不对');
  no(await env.call('alice', 'growthSave', { record: { date: '2026-11-30', type: 'single', kind: 'formal', setGames: 8, noAd: true, bestOf: 1, sets: [{ a: 8, b: 6 }], tags: [] } }), /规则不对/);
  no(await env.call('alice', 'growthSave', { record: { date: '2026-11-30', type: 'single', kind: 'formal', setGames: 4, noAd: true, bestOf: 3, mtb: true, sets: [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 10, tbB: 8 }], tags: [] } }), /规则不对/);
});

/* ---------- P0 / P1 代码审查回归测试 ---------- */
test('P0-1 · 昵称禁止「.」「$」开头和「 / 」；已有带「.」老昵称可保留并安全生成对阵（不写非法 MongoDB 键名）', async () => {
  const env = setup();
  // 新建资料 / 改名都拒绝含「.」、「$」开头和「 / 」（准入页 12-17 删掉了，旧版带来的昵称不存）
  for (const bad of ['3.5老王', '$vip', 'A / B', 'Mr.Li']) {
    no(await env.call('alice', 'saveProfile', { name: bad, gender: 'f' }), /昵称不能包含/);
    no(await env.call('new1', 'saveProfile', { name: bad, gender: 'm' }), /昵称不能包含/);
  }
  // 库里已有带「.」的老昵称：只改性别 / 等级不强制改名；报名、建对阵、读详情、录分全链路通过（mock-cloud 严格校验 BSON 键名）
  env.put('members', { _id: 'old1', status: 'active', name: '3.5老王' });
  env.put('players', { _id: 'p_old1', _openid: 'old1', self: true, name: '3.5老王', gender: 'm', level: 3.5, createdAt: 1 });
  ok(await env.call('old1', 'saveProfile', { name: '3.5老王', gender: 'm', level: 4 }));
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '老昵称双打', mode: 'groups', groupCount: 1, type: 'double' } })).id;
  ok(await env.call('old1', 'signUp', { drawId: id, partnerId: 'alice' }));
  ok(await env.call('bob', 'signUp', { drawId: id, partnerId: 'carl' }));
  const t1 = '3.5老王 / Alice', t2 = 'Bob / Carl';
  ok(await adminCall(env, 'owner', 'generateDraw', {
    drawId: id,
    draw: {
      entrants: [t1, t2],
      teams: { [t1]: ['3.5老王', 'Alice'], [t2]: ['Bob', 'Carl'] },
      uidOf: { '3.5老王': 'old1', Alice: 'alice', Bob: 'bob', Carl: 'carl' },
      groups: [{ members: [{ name: t1 }, { name: t2 }] }],
    },
  }));
  // 底层存储里没有含「.」的对象键；通过 drawDetail / dataGateway 返回时自动还原为标准对象
  const raw = env.coll('draws')[id];
  assert.ok(!('3.5老王' in raw.uidOf) && Array.isArray(raw.uidEntries) && Array.isArray(raw.teamEntries));
  const pub = ok(await env.call('old1', 'drawDetail', { drawId: id })).draw;
  assert.strictEqual(pub.uidOf['3.5老王'], 'old1');
  assert.deepStrictEqual(pub.teams[t1], ['3.5老王', 'Alice']);
  assert.strictEqual('uidEntries' in pub, false);
  // 老昵称成员本人可正常录分
  ok(await env.call('old1', 'recordEventMatch', { drawId: id, key: 'g0-0-1', sets: [{ a: 4, b: 2 }] }));
  assert.strictEqual(Object.values(env.coll('matches')).length, 1);
});

test('P0-2 · 分组循环退赛选「取消全部小组成绩（policy: void）」时，已打完的小组赛记录被作废删除、不再进入 dataset 战绩', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl'];
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '循环退赛测试', mode: 'groups', groupCount: 1, type: 'single',
      entrants: ents, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl' },
      groups: [{ members: ents.map((name) => ({ name })) }],
    },
  })).id;
  // 先打完 Alice vs Bob、Bob vs Carl 两场
  ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: 'g0-0-1', sets: [{ a: 4, b: 1 }] }));
  ok(await env.call('bob', 'recordEventMatch', { drawId: id, key: 'g0-1-2', sets: [{ a: 4, b: 2 }] }));
  assert.strictEqual(Object.keys(env.coll('matches')).length, 2);
  const v0 = env.coll('draws')[id].fixtureVersion || 0;
  // 登记 Alice 退赛并取消全部小组成绩：先返回影响清单（含 g0-0-1），确认后删除该条记录
  const ask = ok(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Alice', approve: true, policy: 'void', reason: '受伤' }));
  assert.strictEqual(ask.needConfirm, true);
  assert.deepStrictEqual(ask.impact.map((x) => x.key), ['g0-0-1']);
  const done = ok(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Alice', approve: true, policy: 'void', reason: '受伤', confirmImpact: true }));
  assert.strictEqual(done.voided.length, 1);
  assert.strictEqual(done.voided[0].drawKey, 'g0-0-1');
  assert.ok((env.coll('draws')[id].fixtureVersion || 0) > v0, '作废记录后递增 fixtureVersion');
  // 剩余只有 Bob vs Carl 一场，dataset 不再下发被取消的 g0-0-1
  const ds = ok(await env.call('bob', 'dataset', {}));
  assert.deepStrictEqual(ds.matches.map((m) => m.drawKey), ['g0-1-2']);
});

test('小组赛＋淘汰赛：进了淘汰赛再退赛，对阵和已录比分不动，只判下一场对手弃权胜；没进之前由同组下一名顶上；旧退赛记录照旧算法（2026-12-22）', async () => {
  const E = require('../utils/event');
  const NM = [0, 1, 2, 3].map((g) => [1, 2, 3].map((i) => 'ABCD'[g] + i));
  const make = async (G, played) => {
    const env = setup(), names = [].concat(...NM.slice(0, G)), uidOf = {};
    names.forEach((n) => { uidOf[n] = 'u' + n; });
    const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: {
      title: '退赛测试', mode: 'groups_ko', groupCount: G, advance: 2, type: 'single', entrants: names, uidOf,
      groups: NM.slice(0, G).map((g) => ({ members: g.map((name) => ({ name })) })),
    } })).id;
    const rec = async (key) => ok(await env.call('owner', 'recordEventMatch', { drawId: id, key, sets: [{ a: 4, b: 1 }] }));
    for (let g = 0; g < played; g++) for (const p of ['0-1', '0-2', '1-2']) await rec(`g${g}-${p}`);
    const doc = () => Object.assign({ _id: id }, env.coll('draws')[id]);
    const ms = () => Object.values(env.coll('matches')).filter((m) => m.drawId === id);
    const ko = () => E.scheduleOf(doc(), ms()).filter((x) => x.key[0] === 'k').map((x) => [x.key, x.a, x.b, x.winner, x.outcome].join(' ').trim());
    const wd = (entrant, extra) => env.call('owner', 'handleWithdraw', Object.assign({ drawId: id, entrant, approve: true, reason: '受伤' }, extra));
    return { rec, doc, ms, ko, wd };
  };

  // 1) A1 赢了半决赛再退赛：不用选处理方式、没有要确认的影响，半决赛比分还在，决赛对手一出来就判弃权胜
  let t = await make(2, 2);
  await t.rec('k0-0');
  const n = t.ms().length;
  const r = ok(await t.wd('A1'));
  assert.deepStrictEqual([r.stage, r.needConfirm, r.voided, t.ms().length], ['ko', undefined, [], n]);
  assert.deepStrictEqual(t.ko(), ['k0-0 A1 B2 a normal', 'k0-1 A2 B1', 'k1-0 A1']);
  assert.deepStrictEqual(E.groupsFor(t.doc(), t.ms())[0].table.map((x) => [x.name, x.rank]), [['A1', 1], ['A2', 2], ['A3', 3]]);
  await t.rec('k0-1');
  assert.strictEqual(t.ko()[2], 'k1-0 A1 A2 b walkover');
  assert.strictEqual(E.progressOf(t.doc(), t.ms()).champion, 'A2');

  // 2) 小组赛都打完、淘汰赛还没打就退赛：下一名不顶上，半决赛对手直接晋级
  t = await make(2, 2);
  assert.strictEqual(ok(await t.wd('A1')).stage, 'ko');
  assert.deepStrictEqual(t.ko(), ['k0-0 A1 B2 b walkover', 'k0-1 A2 B1', 'k1-0 B2']);

  // 3) 4 组只打完 A 组：A1 已进对阵算淘汰赛阶段；B1 本组没打完，必须选处理方式，由下一名顶上
  t = await make(4, 1);
  assert.strictEqual(ok(await t.wd('A1')).stage, 'ko');
  no(await t.wd('B1'), /请选择处理方式/);
  assert.strictEqual(ok(await t.wd('B1', { policy: 'walkover' })).stage, 'group');
  await t.rec('g1-1-2');
  assert.ok(t.ko().some((x) => / A1 B3 b walkover$/.test(x)) && t.ko().some((x) => /A2 B2|B2 A2/.test(x)), t.ko().join('；'));

  // 4) 以前登记的退赛（没有 keepSeat）：照旧由下一名顶上，按那时对阵录的比分不会丢
  const d = Object.assign(t.doc(), { withdrawals: [{ entrant: 'A1', stage: 'ko', policy: 'walkover' }] });
  assert.deepStrictEqual(E.groupsFor(d, t.ms())[0].table.map((x) => x.name), ['A2', 'A3', 'A1']);

  // 5) 开了空位补人：名字填进对阵才算进淘汰赛，没进的等全部小组打完；进了以后退赛不改变补位
  const f = { mode: 'groups_ko', groupCount: 3, advance: 2, fillByes: true, groups: NM.slice(0, 3).map((g) => ({ members: g.map((name) => ({ name })) })) };
  const left = [{ key: 'g0-0-1', done: true }, { key: 'g1-0-1', done: false }];
  assert.deepStrictEqual([E.withdrawStage(f, left, 'A1'), E.withdrawStage(Object.assign({}, f, { fillByes: false }), left, 'A1')], ['group', 'ko']);
  const three = ['A3', 'B3'].map((entrant) => ({ entrant, stage: 'ko', policy: 'walkover', keepSeat: true }));
  assert.strictEqual(E.koFill(Object.assign({}, f, { withdrawals: three })), 2);
});

test('P1-5 · setPhoto 与事务读不存在文档：识别 TCB 多种 not-found 错误（不误删照片），非 not-found 错误照旧抛出', async () => {
  const env = setup();
  env.put('players', { _id: 'p_alice', _openid: 'alice', self: true, name: 'Alice', gender: 'f', shown: true, createdAt: 1 });
  // 模拟真实 TCB 返回 `cannot find document with _id ...`（EARLY = 'early-' 不存在）
  let hits = 0;
  env.beforeDocGet = (coll, id) => {
    if (coll === 'avatar_checks' && String(id).indexOf('early-') === 0) {
      hits++;
      throw Object.assign(new Error('cannot find document with _id ' + id + ', please make sure that the document exists'), { errCode: -502005 });
    }
  };
  const r = ok(await env.call('alice', 'setPhoto', { fileID: 'cloud://env1.x/avatars/alice/a.jpg' }));
  assert.strictEqual(r.state, 'checking');
  assert.ok(hits > 0, '钩子必须实际命中 early- 文档读取');
  assert.ok(r.pending && !env.deletedFiles.includes(r.pending), '不能误删刚上传的照片快照');

  // 检测记录已经写好、再查提前到的结果时数据库超时：重读一次还不行就照常等推送；照片文件不能删，不然通过后头像是坏的
  let errHits = 0;
  env.beforeDocGet = (coll, id) => {
    if (coll === 'avatar_checks' && String(id).indexOf('early-') === 0) {
      errHits++;
      throw Object.assign(new Error('database timeout'), { errCode: -501001 });
    }
  };
  const b = ok(await env.call('alice', 'setPhoto', { fileID: 'cloud://env1.x/avatars/alice/b.jpg' }));
  assert.strictEqual(errHits, 2, '读出错再读一次');
  assert.ok(b.state === 'checking' && b.pending && !env.deletedFiles.includes(b.pending));
  env.beforeDocGet = null;
  const trace = Object.values(env.coll('avatar_checks')).find((c) => c.fileID === b.pending)._id;
  await env.push({ trace_id: trace, result: { suggest: 'pass' } });
  assert.strictEqual(env.coll('players').p_alice.photo, b.pending, '推送到了照常公开');
  assert.ok(!env.deletedFiles.includes(b.pending));
  // 只超时一次：重读就好，提前到的结果照常处理
  let once = 0;
  env.beforeDocGet = (coll, id) => { if (coll === 'avatar_checks' && String(id).indexOf('early-') === 0 && !once++) throw new Error('database timeout'); };
  assert.strictEqual(ok(await env.call('alice', 'setPhoto', { fileID: 'cloud://env1.x/avatars/alice/c.jpg' })).state, 'checking');
  env.beforeDocGet = null;
});

test('dataset：快照集合读出错就整次报错（前端保留原来的），不能把不认可的活动记录当正式战绩发下去；集合还没建才按全部计入', async () => {
  const env = setup();
  env.put('matches', { _id: 'fake', _openid: 'x', drawId: 'd1', drawKey: '0-0', a: ['Alice'], b: ['Bob'], ea: 'Alice', eb: 'Bob', winner: 'a', sets: [{ a: 4, b: 1 }], date: '2026-12-01', createdAt: 1 });
  const ids = (r) => ok(r).matches.map((m) => m._id);
  assert.deepStrictEqual(ids(await env.call('alice', 'dataset', {})), []);
  let err = new Error('database timeout');
  env.beforeQuery = (coll) => { if (coll === 'verified') throw err; };
  const r = await env.call('alice', 'dataset', {}).catch((e) => ({ ok: false, error: e.message }));
  assert.ok(!r.ok && !r.matches);
  err = Object.assign(new Error('collection not exists'), { errCode: -502005 });
  assert.deepStrictEqual(ids(await env.call('alice', 'dataset', {})), ['fake']);
  env.beforeQuery = null;
});

test('P1-6 · 级联作废场次（voidRecords）与判弃权（resolveFixture）自动关闭待处理改分申请，新场次不被死锁也不窜场', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '单淘汰级联', mode: 'bracket', size: 4, type: 'single',
      entrants: ents, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' },
      lines: ents.map((name) => ({ name })),
    },
  })).id;
  // 半决赛 Alice 胜 Bob、Carl 胜 Eve；决赛 Alice 胜 Carl，双方确认后提交改分申请
  ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] }));
  ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: '0-1', sets: [{ a: 4, b: 2 }] }));
  const finId = ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '1-0', sets: [{ a: 4, b: 1 }] })).matchId;
  ok(await env.call('carl', 'confirmResult', { matchId: finId }));
  ok(await env.call('alice', 'requestScoreChange', { matchId: finId, sets: [{ a: 4, b: 2 }], reason: '局数录错了' }));
  assert.strictEqual(env.coll('requests')['sc_' + finId].status, 'pending');
  // 发起人改判半决赛 0-0 为 Bob 胜（级联作废原决赛 1-0）
  ok(await env.call('owner', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 1, b: 4 }], confirmImpact: true, reason: '比分录反了' }));
  assert.strictEqual(env.coll('requests')['sc_' + finId].status, 'stale', '级联作废后旧改分申请必须置 stale');
  // 新决赛 Bob vs Carl 录分（复用同一个 ev_ matchId），修改比分与详情均不被旧申请卡死或串场
  const fin2 = ok(await env.call('bob', 'recordEventMatch', { drawId: id, key: '1-0', sets: [{ a: 4, b: 3, tbA: 7, tbB: 5 }] })).matchId;
  assert.strictEqual(fin2, finId);
  const st = ok(await env.call('bob', 'matchState', { matchId: fin2 }));
  assert.strictEqual(st.request, null);
  ok(await env.call('bob', 'recordEventMatch', { drawId: id, key: '1-0', sets: [{ a: 4, b: 2 }] }));
  // 确认后提交新申请，再由发起人直接判弃权（resolveFixture）：旧申请一并置 stale
  ok(await env.call('carl', 'confirmResult', { matchId: fin2 }));
  ok(await env.call('bob', 'requestScoreChange', { matchId: fin2, sets: [{ a: 4, b: 1 }], reason: '局数录错了' }));
  ok(await env.call('owner', 'resolveFixture', { drawId: id, key: '1-0', kind: 'walkover', loser: 'b', reason: '受伤' }));
  assert.strictEqual(env.coll('requests')['sc_' + fin2].status, 'stale');
});

test('P1-7 · 发起人代录比分后经双方球员申请改分并同意，不再算 organizer 锁，发起人不能无理由直接覆盖或撤销', async () => {
  const env = setup();
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '锁定测试', mode: 'bracket', size: 2, type: 'single',
      entrants: ['Alice', 'Bob'], uidOf: { Alice: 'alice', Bob: 'bob' },
      lines: [{ name: 'Alice' }, { name: 'Bob' }],
    },
  })).id;
  // 非参赛发起人先录分（organizer 锁：发起人自己还能直接改）
  const mid = ok(await env.call('owner', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
  ok(await env.call('owner', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 2 }] }));
  // Alice 申请改分，Bob 同意 → 双方球员确认的新比分
  const reqId = ok(await env.call('alice', 'requestScoreChange', { matchId: mid, sets: [{ a: 4, b: 3, tbA: 7, tbB: 4 }], reason: '局数录错了' })).requestId;
  ok(await env.call('bob', 'respondScoreChange', { requestId: reqId, accept: true }));
  // 此时发起人不能再直接改分，撤销也必须走需要原因的流程
  no(await env.call('owner', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 0 }] }), /比分已经锁定/);
  const rev = ok(await env.call('owner', 'revokeMatch', { matchId: mid }));
  assert.strictEqual(rev.needReason, true);
  assert.strictEqual(rev.confirmed, true);
});

test('P1-8 & P1-12 · 软删除活动的比赛在 dataGateway 分页与 loadMatch 均被过滤；clearMemberHistory 突破 1000 条截断', async () => {
  const env = setup();
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '即将删除', mode: 'bracket', size: 2, type: 'single',
      entrants: ['Alice', 'Bob'], uidOf: { Alice: 'alice', Bob: 'bob' },
      lines: [{ name: 'Alice' }, { name: 'Bob' }],
    },
  })).id;
  const mid = ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
  ok(await adminCall(env, 'owner', 'removeDraw', { drawId: id, reason: '活动取消' }));
  // dataGateway 分页回退和 count 均不返回已软删除活动的比赛
  assert.strictEqual(ok(await env.call('alice', 'data', { op: 'get', coll: 'matches', limit: 100 })).data.length, 0);
  assert.strictEqual(ok(await env.call('alice', 'data', { op: 'count', coll: 'matches' })).total, 0);
  assert.strictEqual(ok(await env.call('alice', 'data', { op: 'get', coll: 'matches', where: { drawId: id }, limit: 100 })).data.length, 0);
  // 按编号单独读也不下发比分和修改记录（以前只挡了列表）
  no(await env.call('alice', 'data', { op: 'doc', coll: 'matches', id: mid }), /不存在/);
  const gone = ok(await env.call('alice', 'matchState', { matchId: mid, detail: true }));
  assert.deepStrictEqual([gone.match, gone.changes, gone.finished, gone.reason], [null, [], false, '所属活动已删除']);
  // 确认 / 改分申请 / 管理员更正均拒绝已删活动的比赛
  no(await env.call('bob', 'confirmResult', { matchId: mid }), /所属活动已删除/);
  no(await env.call('alice', 'requestScoreChange', { matchId: mid, sets: [{ a: 4, b: 2 }], reason: '局数录错了' }), /所属活动已删除/);
  no(await adminCall(env, 'owner', 'adminFixScore', { matchId: mid, sets: [{ a: 4, b: 2 }] }), /所属活动已删除/);
  // clearMemberHistory：超过 1000 条正式成员时仍能清空新增的 removed 记录（以前的 rejected 下次打开就自动加入，不再收起）
  for (let i = 0; i < 1005; i++) env.put('members', { _id: 'act_' + String(i).padStart(4, '0'), status: 'active' });
  env.put('members', { _id: 'z_rem0', status: 'removed', archived: false });
  env.put('members', { _id: 'z_rem1', status: 'removed', archived: false });
  const cleared = ok(await adminCall(env, 'owner', 'clearMemberHistory', {}));
  assert.strictEqual(cleared.cleared, 2);
  assert.strictEqual(env.coll('members').z_rem0.archived, true);
  assert.strictEqual(env.coll('members').z_rem1.archived, true);
});

test('P2 · 首次 saveProfile 使用确定性 ID 防并发重复建档；stillSame 遇数据库临时故障不把有效改分申请误标 stale', async () => {
  const env = setup();
  env.put('members', { _id: 'fresh1', status: 'active', name: '新球友' });
  const [r1, r2] = await Promise.all([
    env.call('fresh1', 'saveProfile', { name: '新球友', gender: 'm', level: 3 }),
    env.call('fresh1', 'saveProfile', { name: '新球友', gender: 'm', level: 3.5 }),
  ]);
  ok(r1); ok(r2);
  const profs = Object.values(env.coll('players')).filter((p) => p._openid === 'fresh1' && p.self);
  assert.strictEqual(profs.length, 1, '并发首次保存只生成唯一一条 pf_ 资料');
  assert.match(profs[0]._id, /^pf_/);

  // stillSame：处理改分申请时若读 matches 遇临时超时，申请应回退到 pending，不能被误判为已删而永久置 stale
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '防误标测试', mode: 'bracket', size: 2, type: 'single',
      entrants: ['Alice', 'Bob'], uidOf: { Alice: 'alice', Bob: 'bob' },
      lines: [{ name: 'Alice' }, { name: 'Bob' }],
    },
  })).id;
  const mid = ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
  ok(await env.call('bob', 'confirmResult', { matchId: mid }));
  const reqId = ok(await env.call('alice', 'requestScoreChange', { matchId: mid, sets: [{ a: 4, b: 2 }], reason: '局数录错了' })).requestId;
  let reads = 0;
  env.beforeDocGet = (coll, docId) => {
    if (coll === 'matches' && docId === mid && ++reads === 2) throw new Error('database timeout');
  };
  no(await env.call('bob', 'respondScoreChange', { requestId: reqId, accept: true }), /服务器出错/);
  env.beforeDocGet = null;
  assert.strictEqual(env.coll('requests')[reqId].status, 'pending', '临时故障后申请保持 pending 可重试');
  ok(await env.call('bob', 'respondScoreChange', { requestId: reqId, accept: true }));
  assert.strictEqual(env.coll('requests')[reqId].status, 'accepted');
});

test('水平分起点快照锁定与改分保留原录入顺序：参赛前改自评直接更新起点；已有正式比赛后再改自评锁定 startLevel 不回溯篡改历史等级', async () => {
  const env = setup();
  const R = require('../utils/rating');
  const ID = require('../utils/ident');
  // 1. 参赛前改自评（3.0 → 3.5）：没有正式比赛，不锁 startLevel，起点跟着新自评走
  ok(await env.call('alice', 'saveProfile', { name: 'Alice', gender: 'f', level: 3.0, shown: true }));
  ok(await env.call('alice', 'saveProfile', { name: 'Alice', gender: 'f', level: 3.5, shown: true }));
  ok(await env.call('bob', 'saveProfile', { name: 'Bob', gender: 'm', level: 2.5, shown: true }));
  const profBefore = Object.values(env.coll('players')).find((p) => p._openid === 'alice');
  assert.strictEqual(profBefore.startLevel, undefined, '参赛前改自评不锁定快照');

  // 2. 打完一场正式比赛后，Alice 把资料页自评从 3.5 改成 1.5（试图反向炸鱼）：startLevel 被锁定为 3.5，历史与当前比赛等级完全不变
  const drawId = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '起点锁定赛', mode: 'bracket', size: 2, type: 'single',
      entrants: ['Alice', 'Bob'], uidOf: { Alice: 'alice', Bob: 'bob' },
      lines: [{ name: 'Alice' }, { name: 'Bob' }],
    },
  })).id;
  const mid = ok(await env.call('alice', 'recordEventMatch', { drawId, key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
  const firstCreated = env.coll('matches')[mid].createdAt;

  const ds1 = ok(await env.call('alice', 'dataset', { chunked: true }));
  const normP = (list) => list.map((p) => Object.assign({ uid: p._openid }, p));
  const lvBeforeEdit = R.computeRatings(ID.normalizeMatches(ds1.matches, normP(ds1.players)), R.startLevelsFrom(normP(ds1.players))).players.alice.level;

  ok(await env.call('alice', 'saveProfile', { name: 'Alice', gender: 'f', level: 1.5, shown: true }));
  const profAfter = Object.values(env.coll('players')).find((p) => p._openid === 'alice');
  assert.strictEqual(profAfter.level, 1.5, '自评展示档位照常更新');
  assert.strictEqual(profAfter.startLevel, 3.5, '首次参赛时的起始等级被锁定为 3.5');

  const ds2 = ok(await env.call('alice', 'dataset', { chunked: true }));
  const lvAfterEdit = R.computeRatings(ID.normalizeMatches(ds2.matches, normP(ds2.players)), R.startLevelsFrom(normP(ds2.players))).players.alice.level;
  assert.strictEqual(lvAfterEdit, lvBeforeEdit, '事后改资料自评不会回溯篡改比赛等级');

  // 3. 改分保留首次录入顺序时间戳 createdAt，同时刷新 recordedAt
  ok(await env.call('alice', 'recordEventMatch', { drawId, key: '0-0', sets: [{ a: 4, b: 2 }] }));
  assert.strictEqual(env.coll('matches')[mid].createdAt, firstCreated, '改分不篡改该场的首次录入顺序 createdAt');
});

/* ---------- 体检报告 P1 安全与并发修复回归测试 ---------- */
test('P1-1 · dataGateway 严格 where/orders 白名单（禁点路径/$/畸形 orders）与 publicPlayer 白名单剔除旧 avatar', async () => {
  const env = setup();
  env.put('players', {
    _id: 'p_hidden', _openid: 'hidden', self: true, name: 'Hidden', gender: 'm', shown: false,
    photo: 'cloud://env1.x/player-photos/hidden/1.jpg', photoThumb: 'cloud://env1.x/player-photos/hidden/1-s.jpg',
    avatar: 'cloud://env1.x/avatars/hidden/legacy.jpg', photoTrace: 'tr_x', photoRequest: 'req_x', photoAttempts: [{ fileID: 'x', at: 1 }],
    extraSecret: 'leak', createdAt: 10,
  });
  env.put('players', {
    _id: 'p_pub', _openid: 'pub', self: true, name: 'Pub', gender: 'f', shown: true, shownVer: 2,
    photo: 'cloud://env1.x/player-photos/pub/1.jpg', photoThumb: 'cloud://env1.x/player-photos/pub/1-s.jpg',
    avatar: 'cloud://env1.x/avatars/pub/legacy.jpg', extraSecret: 'leak', createdAt: 11,
  });
  env.put('members', { _id: 'hidden', status: 'active' });
  env.put('members', { _id: 'pub', status: 'active' });
  env.put('matches', {
    _id: 'm_res', drawId: 'd1', drawKey: '0-0', date: '2026-12-10', type: 'single',
    a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [], outcome: 'walkover',
    resolution: { type: 'walkover', reason: '受伤' }, createdAt: 20,
  });
  env.coll('draws').d1.withdrawals = [{ entrant: 'Alice', stage: 'ko', policy: 'walkover', reason: '身体不适' }];

  // 1. 拒绝嵌套点路径、$ 键、非白名单字段与原型链属性（防侧信道 count/get 枚举）
  for (const [coll, where] of [
    ['matches', { 'resolution.reason': '受伤' }],
    ['matches', { rulingSig: 'abc' }],
    ['matches', { $or: 'x' }],
    ['draws', { 'withdrawals.reason': '身体不适' }],
    ['draws', { deleted: true }],
    ['draws', { deleteReason: '活动取消' }],
    ['players', { photo: 'cloud://env1.x/player-photos/hidden/1.jpg' }],
    ['players', { avatar: 'cloud://env1.x/avatars/hidden/legacy.jpg' }],
    ['players', { shown: false }],
    ['players', { photoTrace: 'tr_x' }],
    ['players', { photoThumb: 'cloud://env1.x/player-photos/hidden/1-s.jpg' }],
    ['players', { toString: 'x' }],
    ['signups', { name: 'Alice' }],
    ['verified', { snap: 'x' }],
  ]) {
    no(await env.call('alice', 'data', { op: 'count', coll, where }), /查询条件不支持/);
    no(await env.call('alice', 'data', { op: 'get', coll, where }), /查询条件不支持/);
  }
  no(await env.call('alice', 'data', { op: 'get', coll: 'draws', where: [] }), /查询条件不支持/);
  no(await env.call('alice', 'data', { op: 'get', coll: 'toString' }), /没有权限/);

  // 2. 畸形 orders 与非白名单排序字段均温和拒绝（不抛 500）
  for (const badOrders of [
    'bad', null, 123, [null], [['date']], [['date', 'desc', 'extra']], [['date', 'up']],
    [['resolution.reason', 'asc']], [['$gt', 'asc']], [['photo', 'asc']],
    [['date', 'desc'], ['createdAt', 'desc'], ['_id', 'asc'], ['date', 'asc']],
  ]) {
    no(await env.call('alice', 'data', { op: 'get', coll: 'matches', orders: badOrders }), /查询条件不支持/);
  }
  no(await env.call('alice', 'data', { op: 'get', coll: 'players', orders: 'bad' }), /查询条件不支持/);

  // 3. utils/db.js 所有合法查询全部放行
  ok(await env.call('alice', 'data', { op: 'get', coll: 'matches', orders: [['date', 'desc'], ['createdAt', 'desc']] }));
  ok(await env.call('alice', 'data', { op: 'get', coll: 'players', where: { _openid: 'alice', self: true }, orders: [['createdAt', 'asc']] }));
  ok(await env.call('alice', 'data', { op: 'get', coll: 'draws', orders: [['createdAt', 'desc']] }));
  ok(await env.call('alice', 'data', { op: 'get', coll: 'signups', where: { drawId: 'd1', _openid: 'alice' }, orders: [['createdAt', 'asc']], limit: 1 }));
  ok(await env.call('alice', 'data', { op: 'get', coll: 'signups', where: { partnerId: 'bob' } }));
  ok(await env.call('alice', 'data', { op: 'get', coll: 'verified', orders: [] }));

  // 4. publicPlayer 白名单：剔除旧 avatar、内部照片审核字段与多余字段，按 shown 控制 photo 下发
  const pHidden = ok(await env.call('alice', 'data', { op: 'doc', coll: 'players', id: 'p_hidden' })).data;
  assert.strictEqual(pHidden.avatar, undefined);
  assert.strictEqual(pHidden.photo, undefined, 'shown:false 不下发 photo');
  assert.strictEqual(pHidden.photoThumb, undefined);
  assert.strictEqual(pHidden.photoTrace, undefined);
  assert.strictEqual(pHidden.extraSecret, undefined);
  const pPub = ok(await env.call('alice', 'data', { op: 'doc', coll: 'players', id: 'p_pub' })).data;
  assert.strictEqual(pPub.avatar, undefined, 'shown:true 同样剔除旧 avatar');
  assert.strictEqual(pPub.photo, 'cloud://env1.x/player-photos/pub/1.jpg');
  assert.strictEqual(pPub.photoThumb, undefined);
  const dd = ok(await env.call('pub', 'drawDetail', { drawId: 'd1' })).profile;
  assert.strictEqual(dd.avatar, undefined);
  assert.strictEqual(dd.photo, 'cloud://env1.x/player-photos/pub/1.jpg');
});

test('P1-3 · revokeMatch 事务化与乐观锁：防与 confirmResult、下游录分、改分申请并发冲突，失败释放已领取申请', async () => {
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const mk = async () => {
    const env = setup();
    const id = ok(await adminCall(env, 'owner', 'createDraw', {
      draw: {
        title: '撤销并发测试', mode: 'bracket', size: 4, type: 'single',
        entrants: ents, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' },
        lines: ents.map((name) => ({ name })),
      },
    })).id;
    const m00 = ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
    ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: '0-1', sets: [{ a: 4, b: 2 }] }));
    return { env, id, m00 };
  };

  // 1. 录入人撤销与对手 confirmResult 并发：confirmResult 先提交后，revokeMatch 事务内因 rev 变动被拒
  {
    const { env, id, m00 } = await mk();
    let conf = null;
    env.afterQuery = async (c, w) => {
      if (c !== 'matches' || !w || w.drawId !== id || w.drawKey) return;
      env.afterQuery = null;
      const who = env.openid;
      conf = await env.call('bob', 'confirmResult', { matchId: m00 });
      env.openid = who;
    };
    const rev = await env.call('alice', 'revokeMatch', { matchId: m00 });
    env.afterQuery = null;
    ok(conf);
    no(rev, /变动|确认/);
    assert.ok(env.coll('matches')[m00], '已确认比分不能被并发撤销删掉');
  }

  // 2. 撤销半决赛与下游决赛录分并发：下游先录分递增 fixtureVersion 后，revokeMatch 被拒，不留孤儿决赛
  {
    const { env, id, m00 } = await mk();
    let fin = null;
    env.afterQuery = async (c, w) => {
      if (c !== 'matches' || !w || w.drawId !== id || w.drawKey) return;
      env.afterQuery = null;
      const who = env.openid;
      fin = await env.call('carl', 'recordEventMatch', { drawId: id, key: '1-0', sets: [{ a: 4, b: 2 }] });
      env.openid = who;
    };
    const rev = await env.call('alice', 'revokeMatch', { matchId: m00 });
    env.afterQuery = null;
    ok(fin);
    no(rev, /变动/);
    assert.ok(env.coll('matches')[m00] && env.coll('matches')[fin.matchId], '两场均保留，不遗留孤儿决赛');
  }

  // 3. 管理员撤销时已有待处理改分申请，若事务内冲突失败须释放申请回 pending
  {
    const { env, id, m00 } = await mk();
    ok(await env.call('bob', 'confirmResult', { matchId: m00 }));
    const reqId = ok(await env.call('alice', 'requestScoreChange', { matchId: m00, sets: [{ a: 4, b: 2 }], reason: '局数录错了' })).requestId;
    let bumped = false;
    env.afterQuery = (c, w) => {
      if (c !== 'matches' || !w || w.drawId !== id || w.drawKey) return;
      env.afterQuery = null;
      env.coll('draws')[id].fixtureVersion = (env.coll('draws')[id].fixtureVersion || 0) + 1;
      bumped = true;
    };
    no(await adminCall(env, 'owner', 'revokeMatch', { matchId: m00, reason: '比分录错了' }), /变动/);
    env.afterQuery = null;
    assert.strictEqual(bumped, true, '并发版本推进钩子必须命中');
    assert.ok(env.coll('matches')[m00]);
    assert.strictEqual(env.coll('requests')[reqId].status, 'pending', '事务失败必须释放已领取的改分申请');
  }

  // 4. 撤销期间并发收到新的改分申请：事务内复核 requests/sc_<id> 并拒绝
  {
    const { env, id, m00 } = await mk();
    ok(await env.call('bob', 'confirmResult', { matchId: m00 }));
    let reqRes = null;
    env.afterQuery = async (c, w) => {
      if (c !== 'matches' || !w || w.drawId !== id || w.drawKey) return;
      env.afterQuery = null;
      const who = env.openid;
      reqRes = await env.call('alice', 'requestScoreChange', { matchId: m00, sets: [{ a: 4, b: 2 }], reason: '局数录错了' });
      env.openid = who;
    };
    const rev = await env.call('owner', 'revokeMatch', { matchId: m00, reason: '比分录错了' });
    env.afterQuery = null;
    ok(reqRes);
    no(rev, /改分申请/);
    assert.ok(env.coll('matches')[m00], '并发新改分申请到达后不能直接撤销比赛');
  }
});

test('P1-4 · writeFixture 改已有比分核对 fixtureVersion 防孤儿下游；rulingSig/confirms 同事务原子写入', async () => {
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  const mk = async () => {
    const env = setup();
    const id = ok(await adminCall(env, 'owner', 'createDraw', {
      draw: {
        title: '改分并发测试', mode: 'bracket', size: 4, type: 'single',
        entrants: ents, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' },
        lines: ents.map((name) => ({ name })),
      },
    })).id;
    const m00 = ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
    ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: '0-1', sets: [{ a: 4, b: 2 }] }));
    return { env, id, m00 };
  };

  // 1. 改已有半决赛比分翻转胜负，与下游决赛录分并发：writeFixture 事务内因 fixtureVersion 变化拒绝，避免孤儿决赛
  {
    const { env, id, m00 } = await mk();
    let reads = 0, fin = null;
    env.afterDocGet = async (c, docId) => {
      if (c !== 'draws' || docId !== id || ++reads !== 4) return;
      env.afterDocGet = null;
      const who = env.openid;
      fin = await env.call('carl', 'recordEventMatch', { drawId: id, key: '1-0', sets: [{ a: 4, b: 1 }] });
      env.openid = who;
    };
    const edit = await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 1, b: 4 }] });
    env.afterDocGet = null;
    ok(fin);
    no(edit, /变动/);
    assert.strictEqual(env.coll('matches')[m00].winner, 'a', '并发改分被拦，原胜者与决赛一致');
  }

  // 2. adminFixScore 在 writeFixture 同事务内单次写入即含 rulingSig / ruledBy（无二次 update 窗口）
  {
    const { env, m00 } = await mk();
    let matchWrites = 0;
    env.beforeDocWrite = (c, docId) => { if (c === 'matches' && docId === m00) matchWrites++; };
    ok(await adminCall(env, 'owner', 'adminFixScore', { matchId: m00, sets: [{ a: 4, b: 2 }] }));
    env.beforeDocWrite = null;
    assert.strictEqual(matchWrites, 1, 'adminFixScore 仅写入一次 matches 文档，无二次无锁 update');
    assert.ok(env.coll('matches')[m00].rulingSig && env.coll('matches')[m00].ruledBy === 'owner');
    assert.strictEqual(ok(await env.call('alice', 'matchState', { matchId: m00 })).confirmed, true);
  }

  // 3. respondScoreChange(accept: true) 写入新比分与双方 confirms 在同一事务：任一 confirms 写入失败整笔回滚
  {
    const { env, m00 } = await mk();
    ok(await env.call('bob', 'confirmResult', { matchId: m00 }));
    const reqId = ok(await env.call('alice', 'requestScoreChange', { matchId: m00, sets: [{ a: 4, b: 3, tbA: 7, tbB: 4 }], reason: '局数录错了' })).requestId;
    let cWrites = 0;
    env.beforeDocWrite = (c) => {
      if (c === 'confirms' && ++cWrites === 2) throw new Error('mock confirm fail');
    };
    no(await env.call('bob', 'respondScoreChange', { requestId: reqId, accept: true }), /稍后再试|出错/);
    env.beforeDocWrite = null;
    assert.deepStrictEqual(env.coll('matches')[m00].sets, [{ a: 4, b: 1 }], 'confirms 失败时 matches 整笔事务回滚，无失锁窗口');
    assert.strictEqual(env.coll('requests')[reqId].status, 'pending', '申请释放回 pending');
    // 正常重试一次成功，matches 与双方 confirms 原子落库
    ok(await env.call('bob', 'respondScoreChange', { requestId: reqId, accept: true }));
    assert.deepStrictEqual(env.coll('matches')[m00].sets, [{ a: 4, b: 3, tbA: 7, tbB: 4 }]);
    assert.strictEqual(ok(await env.call('alice', 'matchState', { matchId: m00 })).confirmed, true);
  }

  // 4. ruleScoreChange(accept: true) 同样在单次事务写入 rulingSig / ruledBy
  {
    const { env, m00 } = await mk();
    ok(await env.call('bob', 'confirmResult', { matchId: m00 }));
    const reqId = ok(await env.call('alice', 'requestScoreChange', { matchId: m00, sets: [{ a: 4, b: 2 }], reason: '局数录错了' })).requestId;
    let matchWrites = 0;
    env.beforeDocWrite = (c, docId) => { if (c === 'matches' && docId === m00) matchWrites++; };
    ok(await env.call('owner', 'ruleScoreChange', { requestId: reqId, accept: true, reason: '核对后采用新比分' }));
    env.beforeDocWrite = null;
    assert.strictEqual(matchWrites, 1, 'ruleScoreChange 仅写入一次 matches 文档');
    assert.ok(env.coll('matches')[m00].rulingSig && env.coll('matches')[m00].ruledBy === 'owner');
  }
});

test('P1-5 · 遭遇赛单淘汰阵容并发：submitLineup 事务校验已公布态、revealLineups 事务内防重复覆盖并递增 lineupVersion、generateDraw 事务内清 lineups', async () => {
  const mkTeam = async () => {
    const env = createEnv();
    env.load();
    const names = ['Alice', 'Bob', 'Carl', 'Dora', 'Eve', 'Finn'];
    env.members([['owner', 'Owner']].concat(names.map((n) => [n.toLowerCase(), n])));
    const T1 = 'Alice / Bob / Carl', T2 = 'Dora / Eve / Finn';
    const uidOf = Object.fromEntries(names.map((n) => [n, n.toLowerCase()]));
    const teams = { [T1]: ['Alice', 'Bob', 'Carl'], [T2]: ['Dora', 'Eve', 'Finn'] };
    const id = ok(await adminCall(env, 'owner', 'createDraw', {
      draw: { title: '遭遇赛并发', mode: 'bracket', size: 2, type: 'team', entrants: [T1, T2], teams, uidOf, lines: [{ name: T1 }, { name: T2 }] },
    })).id;
    return { env, id, T1, T2, teams, uidOf };
  };

  // 1. 单淘汰 submitLineup 改阵与 revealLineups 并发：公布先落库后，submitLineup 事务内因已公布被拒
  {
    const { env, id } = await mkTeam();
    ok(await env.call('alice', 'submitLineup', { drawId: id, key: '0-0', single: 'Alice' }));
    ok(await env.call('dora', 'submitLineup', { drawId: id, key: '0-0', single: 'Dora' }));
    let reads = 0, rev = null;
    env.afterDocGet = async (c, docId) => {
      if (c !== 'draws' || docId !== id || ++reads !== 2) return;
      env.afterDocGet = null;
      const who = env.openid;
      rev = await adminCall(env, 'owner', 'revealLineups', { drawId: id });
      env.openid = who;
    };
    const late = await env.call('alice', 'submitLineup', { drawId: id, key: '0-0', single: 'Bob' });
    env.afterDocGet = null;
    ok(rev);
    no(late, /已经公布/);
    assert.strictEqual(env.coll('draws')[id].lineupVersion, 1);
    assert.deepStrictEqual(env.coll('draws')[id].lineups['0-0'].singles, ['Alice', 'Dora']);
  }

  // 2. 双 revealLineups 并发（夹杂一次合法改阵）：后提交的不会把已锁定的新阵容回写成旧人选，且不写重复日志
  {
    const { env, id } = await mkTeam();
    ok(await env.call('alice', 'submitLineup', { drawId: id, key: '0-0', single: 'Alice' }));
    ok(await env.call('dora', 'submitLineup', { drawId: id, key: '0-0', single: 'Dora' }));
    let rev2 = null;
    env.afterQuery = async (c, w) => {
      if (c !== 'lineups' || !w || w.drawId !== id) return;
      env.afterQuery = null;
      const who = env.openid;
      ok(await env.call('alice', 'submitLineup', { drawId: id, key: '0-0', single: 'Bob' }));
      rev2 = await adminCall(env, 'owner', 'revealLineups', { drawId: id });
      env.openid = who;
    };
    const rev1 = await adminCall(env, 'owner', 'revealLineups', { drawId: id });
    env.afterQuery = null;
    ok(rev2);
    no(rev1, /已经公布/);
    assert.deepStrictEqual(env.coll('draws')[id].lineups['0-0'].singles, ['Bob', 'Dora'], '保持首次公布的最新阵容，不被旧请求覆写');
    assert.strictEqual(Object.values(env.coll('requests')).filter((r) => r.type === 'revealLineups').length, 1);
  }

  // 3. generateDraw 与 revealLineups 并发：generateDraw 事务外读到无 lineups，事务内按 current.lineups 清理干净
  {
    const { env, id, T1, T2, teams, uidOf } = await mkTeam();
    ok(await env.call('alice', 'submitLineup', { drawId: id, key: '0-0', single: 'Alice' }));
    ok(await env.call('dora', 'submitLineup', { drawId: id, key: '0-0', single: 'Dora' }));
    let rev = null;
    env.afterQuery = async (c, w) => {
      if (c !== 'signups' || !w || w.drawId !== id) return;
      env.afterQuery = null;
      const who = env.openid;
      rev = await adminCall(env, 'owner', 'revealLineups', { drawId: id });
      env.openid = who;
    };
    const gen = await adminCall(env, 'owner', 'generateDraw', {
      drawId: id, manual: true,
      draw: { entrants: [T1, T2], teams, uidOf, lines: [{ name: T2 }, { name: T1 }], drawVersion: 0 },
    });
    env.afterQuery = null;
    ok(rev);
    ok(gen);
    assert.strictEqual(env.coll('draws')[id].lineups, undefined, '重排对阵后绝不残留并发公布的旧 lineups');
  }
});

test('P1-7 · 遭遇赛循环＋淘汰切换 setFillByes 不破坏分组循环已锁定的出战方案，并清理失效的单淘汰阵容', async () => {
  const E = require('../utils/event');
  const env = createEnv();
  env.load();
  const names = [];
  const teams = {}, uidOf = {}, entrants = [];
  for (let i = 0; i < 9; i++) {
    const trio = [0, 1, 2].map((j) => `P${i}_${j}`);
    trio.forEach((n) => { names.push(n); uidOf[n] = n.toLowerCase(); });
    const tn = trio.join(' / ');
    entrants.push(tn);
    teams[tn] = trio;
  }
  env.members([['owner', 'Owner']].concat(names.map((n) => [n.toLowerCase(), n])));
  const groups = [0, 1, 2].map((g) => ({ members: entrants.slice(g * 3, g * 3 + 3).map((name) => ({ name })) }));
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: { title: '遭遇赛补位测试', mode: 'groups_ko', groupCount: 3, advance: 2, type: 'team', entrants, teams, uidOf, groups },
  })).id;

  // 1. 分组循环阶段：T0 提交固定出战方案并锁定
  ok(await env.call('p0_0', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'P0_0' }));
  no(await env.call('p0_1', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'P0_1' }), /不得更改/);

  // 2. 管理员切换 setFillByes(true) 再切回 false 再切回 true：T0 的分组锁阵必须完好保留且继续锁定
  const dv0 = env.coll('draws')[id].drawVersion || 0;
  ok(await adminCall(env, 'owner', 'setFillByes', { drawId: id, on: true }));
  assert.strictEqual(env.coll('draws')[id].drawVersion, dv0 + 1);
  assert.strictEqual(env.coll('draws')[id].koVersion, 1);
  assert.strictEqual(env.coll('draws')[id].groupVersion, dv0);

  const st1 = ok(await env.call('p0_0', 'drawDetail', { drawId: id })).lineup;
  assert.deepStrictEqual(st1.group.submitted, [entrants[0]], '切换补位后已锁定的分组出战方案不丢失');
  assert.strictEqual(st1.group.mine, 'P0_0');
  assert.strictEqual(st1.group.locked, true);
  no(await env.call('p0_1', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'P0_1' }), /不得更改/, '切换补位不能意外解锁分组循环出战方案');

  // 3. T1 在切换补位后提交分组方案：两队均能一起公布
  ok(await env.call('p1_0', 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: 'P1_0' }));
  ok(await adminCall(env, 'owner', 'setFillByes', { drawId: id, on: false }));
  const st2 = ok(await env.call('p1_0', 'drawDetail', { drawId: id })).lineup;
  assert.deepStrictEqual(st2.group.submitted.sort(), [entrants[0], entrants[1]].sort());
  ok(await adminCall(env, 'owner', 'revealLineups', { drawId: id }));
  assert.ok(env.coll('draws')[id].lineups['g0-0-1'], '切换补位前后提交的两队分组锁阵都能正常公布');

  // 4. 所有其余队提交分组方案并打完所有分组循环，进入单淘汰（当前 fillByes=false）
  for (let i = 2; i < 9; i++) ok(await env.call(`p${i}_0`, 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: `P${i}_0` }));
  ok(await adminCall(env, 'owner', 'revealLineups', { drawId: id }));
  const sch = () => E.scheduleOf(Object.assign({ _id: id }, env.coll('draws')[id]), Object.values(env.coll('matches')).filter((m) => m.drawId === id));
  for (const f of sch().filter((x) => /^g/.test(x.key))) {
    ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: f.key, sets: [{ a: 4, b: 1 }] }));
  }
  // 切到 fillByes=true，给补位新出现的对抗 k0-0 交阵容并公布，再切回 fillByes=false：k0-0 已变轮空，旧单淘汰阵容被清，分组阵容仍在
  ok(await adminCall(env, 'owner', 'setFillByes', { drawId: id, on: true }));
  const koTies = E.tiesOf(Object.assign({ _id: id }, env.coll('draws')[id]), Object.values(env.coll('matches')).filter((m) => m.drawId === id)).filter((t) => /^k0-/.test(t.key) && t.ready);
  const k00 = koTies.find((t) => t.key === 'k0-0');
  assert.ok(k00 && k00.a && k00.b);
  const aMem = teams[k00.a][0], bMem = teams[k00.b][0];
  ok(await env.call(aMem.toLowerCase(), 'submitLineup', { drawId: id, key: 'k0-0', single: aMem }));
  ok(await env.call(bMem.toLowerCase(), 'submitLineup', { drawId: id, key: 'k0-0', single: bMem }));
  ok(await adminCall(env, 'owner', 'revealLineups', { drawId: id }));
  assert.ok(env.coll('draws')[id].lineups['k0-0']);
  // 顺手再给另一场 k0-3 只交一队未公布阵容，切换 fillByes=false 后应同步失效
  const k03 = koTies.find((t) => t.key === 'k0-3');
  const cMem = teams[k03.a][0];
  ok(await env.call(cMem.toLowerCase(), 'submitLineup', { drawId: id, key: 'k0-3', single: cMem }));
  ok(await adminCall(env, 'owner', 'setFillByes', { drawId: id, on: false }));
  assert.strictEqual(env.coll('draws')[id].lineups['k0-0'], undefined, '切回轮空后不再匹配的单淘汰已公布阵容被清理');
  assert.ok(env.coll('draws')[id].lineups['g0-0-1'], '分组循环已公布阵容不受影响');
  assert.deepStrictEqual(ok(await env.call(cMem.toLowerCase(), 'drawDetail', { drawId: id })).lineup.sent, {}, '切换补位后旧单淘汰未公布阵容失效');
});

test('P1-8 · LULU 积分活动结算：含缺 uid 已打球参加者时，cupSave 允许补选最多 unboundPlayed 位正式成员，超额或重复仍拒绝', async () => {
  const env = setup();
  // 构造 8 签单淘汰积分活动（6 人：2 轮空），其中未进四强的两位里 GuestA 实际打过球但无 uid，NoShow 未上场（弃权）且无 uid
  env.members([['u1', 'P1'], ['u2', 'P2'], ['u3', 'P3'], ['u4', 'P4'], ['u5', 'P5'], ['u6', 'P6']]);
  const lines = [
    { name: 'P1' }, { bye: true },
    { name: 'P3' }, { name: 'GuestA' },
    { name: 'P2' }, { bye: true },
    { name: 'P4' }, { name: 'NoShow' },
  ];
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '周赛补选测试', date: '2026-12-12', mode: 'bracket', size: 8, type: 'single',
      cup: { kind: 'weekly' },
      entrants: ['P1', 'P2', 'P3', 'P4', 'GuestA', 'NoShow'],
      uidOf: { P1: 'u1', P2: 'u2', P3: 'u3', P4: 'u4' },
      lines,
    },
  })).id;
  // R1: P3 4:2 胜 GuestA（实际打球）；P4 对 NoShow 判弃权（未打球）
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '0-1', date: '2026-12-12', sets: [{ a: 4, b: 2 }] }));
  ok(await adminCall(env, 'owner', 'resolveFixture', { drawId: id, key: '0-3', kind: 'walkover', loser: 'b', reason: '未到场', date: '2026-12-12' }));
  // SF: P1 胜 P3，P2 胜 P4；Final: P1 胜 P2
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '1-0', date: '2026-12-12', sets: [{ a: 4, b: 1 }] }));
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '1-1', date: '2026-12-12', sets: [{ a: 4, b: 1 }] }));
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '2-0', date: '2026-12-12', sets: [{ a: 4, b: 2 }] }));

  const pre = ok(await adminCall(env, 'owner', 'cupFromDraw', { drawId: id })).fresh;
  assert.strictEqual(pre.done, true);
  assert.strictEqual(pre.unboundPlayed, 1, '只有实际打过球的 GuestA 计入 unboundPlayed，弃权未打球的 NoShow 不计');
  const baseStop = { date: '2026-12-12', kind: 'weekly', format: 'single', places: { champion: ['u1'], runnerUp: ['u2'], semis: [['u3'], ['u4']], floor: [] } };

  // 超额补选 2 位非 playedKeys 成员 → 拒绝
  no(await adminCall(env, 'owner', 'cupSave', {
    drawId: id, publish: true,
    stop: Object.assign({}, baseStop, { places: Object.assign({}, baseStop.places, { floor: [['u5'], ['u6']] }) }),
  }), /实际打球记录/);

  // 补选非正式成员 → 拒绝
  no(await adminCall(env, 'owner', 'cupSave', {
    drawId: id, publish: true,
    stop: Object.assign({}, baseStop, { places: Object.assign({}, baseStop.places, { floor: [['stranger']] }) }),
  }), /正式成员/);

  // 补选 1 位正式成员（u5）顶替 GuestA 的空槽 → 结算发布成功
  const saved = ok(await adminCall(env, 'owner', 'cupSave', {
    drawId: id, publish: true,
    stop: Object.assign({}, baseStop, { places: Object.assign({}, baseStop.places, { floor: [['u5']] }) }),
  }));
  assert.strictEqual(saved.status, 'published');
  assert.deepStrictEqual(saved.stop.places.floor, [['u5']]);
});

test('LULU 积分活动结算：缺账号的空位只能补给不在这个活动里的成员；活动里有账号、没打球的人不能借空位拿保底', async () => {
  const env = setup();
  // 和上面一样的 8 签单淘汰，但 NoShow 有账号（u6）：弃权没打球；GuestA 打过球、没有账号，留 1 个空位
  env.members([['u1', 'P1'], ['u2', 'P2'], ['u3', 'P3'], ['u4', 'P4'], ['u5', 'P5'], ['u6', 'NoShow']]);
  const lines = [{ name: 'P1' }, { bye: true }, { name: 'P3' }, { name: 'GuestA' }, { name: 'P2' }, { bye: true }, { name: 'P4' }, { name: 'NoShow' }];
  const id = ok(await adminCall(env, 'owner', 'createDraw', {
    draw: {
      title: '空位核对', date: '2026-12-12', mode: 'bracket', size: 8, type: 'single', cup: { kind: 'weekly' },
      entrants: ['P1', 'P2', 'P3', 'P4', 'GuestA', 'NoShow'], uidOf: { P1: 'u1', P2: 'u2', P3: 'u3', P4: 'u4', NoShow: 'u6' }, lines,
    },
  })).id;
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '0-1', date: '2026-12-12', sets: [{ a: 4, b: 2 }] }));
  ok(await adminCall(env, 'owner', 'resolveFixture', { drawId: id, key: '0-3', kind: 'walkover', loser: 'b', reason: '未到场', date: '2026-12-12' }));
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '1-0', date: '2026-12-12', sets: [{ a: 4, b: 1 }] }));
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '1-1', date: '2026-12-12', sets: [{ a: 4, b: 1 }] }));
  ok(await adminCall(env, 'owner', 'recordEventMatch', { drawId: id, key: '2-0', date: '2026-12-12', sets: [{ a: 4, b: 2 }] }));
  const pre = ok(await adminCall(env, 'owner', 'cupFromDraw', { drawId: id })).fresh;
  assert.deepStrictEqual([pre.unboundPlayed, pre.unboundSlots], [1, [['']]]);
  const stop = (floor) => ({ date: '2026-12-12', kind: 'weekly', format: 'single', places: { champion: ['u1'], runnerUp: ['u2'], semis: [['u3'], ['u4']], floor } });
  no(await adminCall(env, 'owner', 'cupSave', { drawId: id, publish: true, stop: stop([['u6']]) }), /实际打球记录/, '没打球的 NoShow（有账号）不能填进 GuestA 的空位');
  const saved = ok(await adminCall(env, 'owner', 'cupSave', { drawId: id, publish: true, stop: stop([['u5']]) }));
  assert.deepStrictEqual(saved.stop.places.floor, [['u5']], '不在活动里的成员可以补 GuestA 的空位');
});

/* ---------- 12-22 项目审查修复 ---------- */
// 4 人淘汰赛 d5：Alice–Bob（0-0）、Carl–Eve（0-1）
function koDraw(env, o) {
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  env.put('draws', Object.assign({ _id: 'd5', _openid: 'owner', title: '周末赛', status: 'drawn', type: 'single', mode: 'bracket', size: 4, setGames: 4, date: '2026-12-20', entrants: ents, lines: ents.map((name) => ({ name })), uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' }, slots: {} }, o || {}));
  return ents;
}
const fixtureOf = (env, key) => require('../utils/event').findFixture(Object.assign({}, env.coll('draws').d5), Object.values(env.coll('matches') || {}), key);

test('退赛自动判胜的场次：退赛的人和对手都不能再录成正常比分（不然退赛的人又晋级），发起人可以改', async () => {
  const env = setup();
  koDraw(env, { withdrawals: [{ entrant: 'Alice', stage: 'ko', policy: 'walkover', reason: '受伤', by: 'owner', at: 1 }] });
  const f = fixtureOf(env, '0-0');
  assert.deepStrictEqual([f.done, f.winner, f.virtual, f.recordId], [true, 'b', true, '']);
  for (const uid of ['alice', 'bob']) no(await env.call(uid, 'recordEventMatch', { drawId: 'd5', key: '0-0', sets: [{ a: 4, b: 1 }] }), /有人退赛，已自动判胜/);
  no(await adminCall(env, 'carl', 'recordEventMatch', { drawId: 'd5', key: '0-0', sets: [{ a: 4, b: 1 }] }), /只有这场的球员或活动发起人/);
  assert.deepStrictEqual(Object.keys(env.coll('matches') || {}), []);
  assert.strictEqual(fixtureOf(env, '1-0').a, 'Bob', '晋级的还是没退赛的 Bob');
  // 没退赛的那一场照常录
  ok(await env.call('carl', 'recordEventMatch', { drawId: 'd5', key: '0-1', sets: [{ a: 4, b: 1 }] }));
  ok(await env.call('owner', 'recordEventMatch', { drawId: 'd5', key: '0-0', sets: [{ a: 1, b: 4 }] }));
  assert.strictEqual(fixtureOf(env, '0-0').outcome, 'normal');
});

test('数据库读取超时不当成「不存在」：锁定的比分、待处理的改分申请照样挡住；放回申请失败不盖掉原来的错误', async () => {
  const E = require('../utils/event');
  const env = setup();
  koDraw(env);
  const id = ok(await env.call('alice', 'recordEventMatch', { drawId: 'd5', key: '0-0', sets: [{ a: 4, b: 1 }] })).matchId;
  const failOnce = (coll) => { let n = 0; env.beforeDocGet = async (c) => { if (c === coll && n++ === 0) throw new Error('timeout'); }; return () => { env.beforeDocGet = null; return n; }; };
  const score = () => env.coll('matches')[id].sets.map((s) => [s.a, s.b]);
  const redo = () => env.call('alice', 'recordEventMatch', { drawId: 'd5', key: '0-0', sets: [{ a: 4, b: 3, tbA: 7, tbB: 2 }] });
  // 对方确认后已锁定：读这条比分超时一次，不能绕过锁定直接覆盖
  ok(await env.call('bob', 'confirmResult', { matchId: id }));
  no(await redo(), /已经锁定/);
  let stop = failOnce('matches');
  no(await redo(), /服务器出错/);
  assert.ok(stop() > 0);
  assert.deepStrictEqual(score(), [[4, 1]]);
  // 有待处理的改分申请：读申请超时一次，发起人撤销也不能绕过
  const req = ok(await env.call('alice', 'requestScoreChange', { matchId: id, sets: [{ a: 4, b: 2 }], reason: E.REASONS.score[0] })).requestId;
  no(await env.call('owner', 'revokeMatch', { matchId: id }), /待处理的改分申请/);
  stop = failOnce('requests');
  no(await env.call('owner', 'revokeMatch', { matchId: id }), /服务器出错/);
  assert.ok(stop() > 0 && env.coll('matches')[id], '比分还在');
  // 同意时比分已经变了：给的还是原来的原因，不是放回申请时的读取错误
  env.coll('matches')[id].sets = [{ a: 4, b: 0 }];
  let claimed = false;
  env.beforeDocGet = async (c, k) => { if (c === 'matches' && k === id && env.coll('requests')[req].status === 'processing') claimed = true; if (claimed && c === 'requests') throw new Error('timeout'); };
  const r = no(await env.call('bob', 'respondScoreChange', { requestId: req, accept: true }), /比分已经变动/);
  env.beforeDocGet = null;
  assert.ok(claimed, r.error);
  // 不存在的照旧按「不存在」处理
  no(await env.call('alice', 'signUp', { drawId: 'nope' }), /活动不存在/);
});

test('排场和重新分组撞在一起：读完活动后对阵刚重排、提前结束、删除的，旧安排不写到新对阵上（单场、批量都一样）', async () => {
  const slot = { time: '09:00', court: '1 号场' };
  const forms = [{ key: '0-0', slot }, { slots: { '0-0': slot, '0-1': slot } }];
  const changes = [
    [(d) => { d.drawVersion = 2; d.slots = {}; }, /刚被调整过/],
    [(d) => { d.status = 'signup'; }, /刚被调整过/],
    [(d) => { d.endedAt = Date.now(); }, /已提前结束/],
    [(d) => { d.deleted = true; }, /已被删除/],
  ];
  for (const form of forms) {
    for (const [change, re] of changes) {
      const env = setup();
      koDraw(env, { drawVersion: 1 });
      let hit = false;
      env.afterDocGet = async (c, id) => { if (hit || c !== 'draws' || id !== 'd5') return; hit = true; change(env.coll('draws').d5); };
      no(await env.call('owner', 'setFixtureSlot', Object.assign({ drawId: 'd5', drawVersion: 1 }, form)), re);
      assert.ok(hit);
      assert.deepStrictEqual(env.coll('draws').d5.slots, {});
    }
  }
  // 页面开着旧对阵再存单场：带上版本号，云端直接拒绝
  const env = setup();
  koDraw(env, { drawVersion: 2 });
  no(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot, drawVersion: 1 }), /刷新/);
  ok(await env.call('owner', 'setFixtureSlot', { drawId: 'd5', key: '0-0', slot, drawVersion: 2 }));
  assert.match(require('fs').readFileSync(require('path').resolve(__dirname, '../pages/draw-view/draw-view.js'), 'utf8'), /db\.setFixtureSlot\(this\.id, key, slot, this\.d\.drawVersion \|\| 0\)/);
});

test('一键智能排场：32 人分 2 组循环加淘汰有两百多场，一次全部保存', async () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const env = setup();
  const names = Array.from({ length: 32 }, (_, i) => 'P' + i);
  const draw = { _id: 'big', _openid: 'owner', title: '大组循环', status: 'drawn', type: 'single', mode: 'groups_ko', groupCount: 2, advance: 2, size: 4, setGames: 4, date: '2026-12-20', startTime: '08:00', entrants: names, uidOf: {}, slots: {}, drawVersion: 1,
    groups: [0, 1].map((g) => ({ name: 'AB'[g] + ' 组', members: names.filter((_, i) => i % 2 === g).map((name) => ({ name })) })) };
  env.put('draws', draw);
  const plan = AS.autoSchedule(draw, [], {}, { startTime: '08:00', stepMins: 25, courts: AS.COURT_OPTS.slice(0, 8) });
  assert.ok(plan.count > 200, String(plan.count));
  assert.strictEqual(ok(await env.call('owner', 'setFixtureSlot', { drawId: 'big', slots: plan.slots, drawVersion: 1 })).count, plan.count);
  assert.strictEqual(Object.keys(env.coll('draws').big.slots).length, plan.count);
});

test('回归审计 · saveProfile 自评档位严格限定 1.5~4.5 且改名/多场弃权/混合 ID 不绕过 startLevel 锁定', async () => {
  const env = setup();
  // 1. 越界自评（7.0 / 5.0 / 1.0）一律不落库（记 null），合法 1.5~4.5 正常保存
  ok(await env.call('new1', 'saveProfile', { name: '越界甲', gender: 'm', level: 7 }));
  assert.strictEqual(env.coll('players').pf_bc123210b97e29a2eb9f21f9
    ? env.coll('players').pf_bc123210b97e29a2eb9f21f9.level
    : Object.values(env.coll('players')).find((p) => p._openid === 'new1').level, null);
  ok(await env.call('new1', 'saveProfile', { name: '越界甲', gender: 'm', level: 1.0 }));
  assert.strictEqual(Object.values(env.coll('players')).find((p) => p._openid === 'new1').level, null);
  ok(await env.call('new1', 'saveProfile', { name: '越界甲', gender: 'm', level: 3.5 }));
  assert.strictEqual(Object.values(env.coll('players')).find((p) => p._openid === 'new1').level, 3.5);

  // 2. 老记录仅本人槽位无 ID（对手有 ID）+ 先改名再改自评，startLevel 仍在改名时锁定原起点 3.0
  ok(await env.call('vet', 'saveProfile', { name: '老将原名', gender: 'm', level: 3.0 }));
  env.put('draws', { _id: 'dv_old', _openid: 'owner', title: '历史赛', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['老将原名', 'Bob'], lines: [{ name: '老将原名' }, { name: 'Bob' }] });
  for (let i = 0; i < 25; i++) {
    env.put('matches', { _id: 'wo_' + i, drawId: 'dv_old', drawKey: 'w' + i, type: 'single', a: ['老将原名'], b: ['Bob'], aIds: ['vet'], bIds: ['bob'], winner: 'b', sets: [], outcome: 'walkover', date: '2026-10-01', createdAt: i + 1 });
  }
  env.put('matches', { _id: 'real_26', drawId: 'dv_old', drawKey: '0-0', type: 'single', a: ['老将原名'], b: ['Bob'], aIds: [''], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: 2 }], outcome: 'normal', date: '2026-10-02', createdAt: 30 });
  ok(await env.call('vet', 'saveProfile', { name: '老将新名', gender: 'm', level: 3.0 }));
  ok(await env.call('vet', 'saveProfile', { name: '老将新名', gender: 'm', level: 4.5 }));
  const vetDoc = Object.values(env.coll('players')).find((p) => p._openid === 'vet');
  assert.strictEqual(vetDoc.startLevel, 3.0, '超过 20 条弃权 + 部分无 ID + 改名后仍锁定初始 3.0');
  assert.strictEqual(vetDoc.level, 4.5);
});

test('回归审计 · 积分活动参赛者被移出名单或未登记时仍可正常结算，手动补录仍限制正式成员', async () => {
  const env = setup();
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'admin';
  try {
    ok(await env.call('n_none', 'saveProfile', { name: '未登记新人', gender: 'm', level: 3.0 }));
    assert.ok(!env.coll('members').n_none, '未调 memberStatus 无成员记录');
    const id = ok(await env.call('admin', 'createDraw', {
      draw: { title: '积分周赛', mode: 'bracket', size: 2, type: 'single', date: '2026-11-20', cup: { kind: 'weekly' } },
    })).id;
    ok(await env.call('alice', 'signUp', { drawId: id }));
    ok(await env.call('n_none', 'signUp', { drawId: id }));
    ok(await env.call('admin', 'generateDraw', {
      drawId: id,
      draw: { entrants: ['Alice', '未登记新人'], uidOf: { Alice: 'alice', 未登记新人: 'n_none' }, lines: [{ name: 'Alice' }, { name: '未登记新人' }], settingsVersion: 0, rosterVersion: 2 },
    }));
    ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 2 }] }));
    // 完赛后结算前 Alice 被移出成员名单，且另一人从未写过 members 记录
    ok(await env.call('admin', 'removeMember', { uid: 'alice', reason: '本人要求退出' }));
    const pre = ok(await env.call('admin', 'cupFromDraw', { drawId: id }));
    assert.strictEqual(pre.fresh.done, true);
    const saved = ok(await env.call('admin', 'cupSave', {
      drawId: id, publish: true,
      stop: { date: '2026-11-20', kind: 'weekly', format: 'single', places: pre.fresh.places },
    }));
    assert.strictEqual(saved.status, 'published', '活动关联结算不被 removed / none 卡死');
    // 对照：手动补录站依然严禁选入已移除或未登记的非正式成员
    no(await env.call('admin', 'cupSave', {
      key: 'manual_stop_01', publish: true,
      stop: { date: '2026-11-19', kind: 'weekly', format: 'single', places: { champion: ['alice'], runnerUp: ['bob'], semis: [], floor: [] } },
    }), /不是正式成员/);
  } finally {
    if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old;
  }
});

test('淘汰赛几块场地同时录分：自动重新读一遍再存，不让人重新提交；对手换了、这场刚有结果的不会记错', async () => {
  const names = ['Alice', 'P5', 'Bob', 'P6', 'Carl', 'P7', 'Eve', 'P8'];
  // 8 人淘汰赛打完第一轮：Alice–Bob（1-0）、Carl–Eve（1-1）。during(n)：提交过程中、写入之前别人做的事，n 是第几次尝试
  const start = async () => {
    const env = setup();
    const id = ok(await adminCall(env, 'owner', 'createDraw', {
      draw: { title: '同时录分', mode: 'bracket', size: 8, type: 'single', entrants: names, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' }, lines: names.map((name) => ({ name })) },
    })).id;
    const rec = (who, key, a, b) => env.call(who, 'recordEventMatch', { drawId: id, key, sets: [{ a, b }] });
    for (const k of ['0-0', '0-1', '0-2', '0-3']) ok(await rec('owner', k, 4, 1));
    const at = (key) => Object.values(env.coll('matches')).filter((m) => m.drawId === id && m.drawKey === key);
    const race = async (during, submit, reads = 2) => {
      let q = 0, n = 0, busy = false;
      env.afterQuery = async (c, w) => {
        if (busy || c !== 'signups' || !w || w.drawId !== id || ++q % reads) return; // 每次尝试读 reads 遍名单（录分两遍、判弃权一遍），最后一遍读完就进事务
        busy = true;
        const who = env.openid;
        await during(++n);
        env.openid = who; busy = false;
      };
      const r = await submit();
      env.afterQuery = null;
      return { r, n };
    };
    return { env, id, rec, at, race };
  };
  // 1) 另一块场地刚录了分：两场都存上，各一条
  let t = await start();
  let x = await t.race(async (n) => { if (n === 1) ok(await t.rec('carl', '1-1', 4, 2)); }, () => t.rec('alice', '1-0', 4, 0));
  ok(x.r);
  assert.strictEqual(x.n, 2, '重试了一次');
  assert.deepStrictEqual([t.at('1-0').length, t.at('1-1').length], [1, 1]);
  assert.strictEqual(t.at('1-0')[0].recordedBy, 'alice');
  // 2) 上一轮改分、晋级的换了人：不把比分记到新对手头上
  t = await start();
  x = await t.race(async (n) => { if (n === 1) ok(await t.rec('owner', '0-1', 1, 4)); }, () => t.rec('alice', '1-0', 4, 0));
  no(x.r, /对手或比分刚有变动/);
  assert.strictEqual(t.at('1-0').length, 0);
  // 3) 上一轮只改了局分、对手没变：照样存上
  t = await start();
  x = await t.race(async (n) => { if (n === 1) ok(await t.rec('owner', '0-1', 4, 2)); }, () => t.rec('alice', '1-0', 4, 0));
  ok(x.r);
  assert.strictEqual(t.at('1-0').length, 1);
  // 4) 对方刚录了同一场：不盖掉（旧版小程序不带 seen 也一样）
  t = await start();
  x = await t.race(async (n) => { if (n === 1) ok(await t.rec('bob', '1-0', 2, 4)); }, () => t.rec('alice', '1-0', 4, 0));
  no(x.r, /变动|录了/);
  assert.deepStrictEqual([t.at('1-0').length, t.at('1-0')[0].winner], [1, 'b']);
  // 发起人判弃权时撞上别的场地录分：一样自动重试
  t = await start();
  x = await t.race(async (n) => { if (n === 1) ok(await t.rec('carl', '1-1', 4, 2)); },
    () => t.env.call('owner', 'resolveFixture', { drawId: t.id, key: '1-0', kind: 'walkover', loser: 'a', reason: '受伤' }), 1);
  ok(x.r);
  assert.strictEqual(x.n, 2);
  assert.deepStrictEqual([t.at('1-0').length, t.at('1-0')[0].outcome, t.at('1-1').length], [1, 'walkover', 1]);
  // 5) 一直有变动：试 3 次后才提示，不会没完没了
  t = await start();
  x = await t.race(async (n) => { ok(await t.rec('owner', '0-2', 4, n % 2 ? 2 : 0)); }, () => t.rec('alice', '1-0', 4, 0));
  no(x.r, /请再提交一次/);
  assert.strictEqual(x.n, 3);
  assert.strictEqual(t.at('1-0').length, 0);
});

test('回归审计 · 上游改分/淘汰赛退赛与下游首次录分并发不留孤儿战绩、不让退赛者复活；网关与结构边界严密', async () => {
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'];
  // 1. 半决赛改分先提交，决赛首次录分后提交 → 事务内因 fixtureVersion 变动拒绝，不留孤儿战绩
  {
    const env = setup();
    const id = ok(await adminCall(env, 'owner', 'createDraw', {
      draw: { title: '并发防孤儿', mode: 'bracket', size: 4, type: 'single', entrants: ents, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' }, lines: ents.map((name) => ({ name })) },
    })).id;
    ok(await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 1 }] }));
    ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: '0-1', sets: [{ a: 4, b: 2 }] }));
    let hooked = false;
    env.afterDocGet = async (c, docId) => {
      if (hooked || c !== 'draws' || docId !== id) return;
      // 等决赛 loadFixture 读完，进入 writeFixture 事务前让上游 0-0 改分为 Bob 胜
    };
    let qCount = 0;
    env.afterQuery = async (c, w) => {
      if (hooked || c !== 'signups' || !w || w.drawId !== id) return;
      if (++qCount < 2) return; // writeFixture 的 drawUidMap 读完后、进事务前触发上游改分
      hooked = true;
      const who = env.openid;
      ok(await env.call('owner', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 1, b: 4 }] }));
      env.openid = who;
    };
    const finRes = await env.call('carl', 'recordEventMatch', { drawId: id, key: '1-0', sets: [{ a: 4, b: 0 }] });
    env.afterQuery = null; env.afterDocGet = null;
    no(finRes, /变动|刷新/);
    assert.ok(!Object.values(env.coll('matches')).some((m) => m.drawId === id && m.drawKey === '1-0'), '不产生决赛孤儿战绩');
  }

  // 2. 淘汰赛登记退赛与该场首次录分并发 → 首次录分在事务内发现 withdrawals 变化被拒，退赛者不会复活晋级
  {
    const env = setup();
    const id = ok(await adminCall(env, 'owner', 'createDraw', {
      draw: { title: '退赛并发', mode: 'bracket', size: 4, type: 'single', entrants: ents, uidOf: { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' }, lines: ents.map((name) => ({ name })) },
    })).id;
    let hooked = false, qCount = 0;
    env.afterQuery = async (c, w) => {
      if (hooked || c !== 'signups' || !w || w.drawId !== id) return;
      if (++qCount < 2) return;
      hooked = true;
      const who = env.openid;
      ok(await env.call('owner', 'handleWithdraw', { drawId: id, entrant: 'Alice', approve: true, reason: '受伤' }));
      env.openid = who;
    };
    const r00 = await env.call('alice', 'recordEventMatch', { drawId: id, key: '0-0', sets: [{ a: 4, b: 0 }] });
    env.afterQuery = null;
    no(r00, /退赛|变动|刷新/);
    assert.ok(!Object.values(env.coll('matches')).some((m) => m.drawId === id && m.drawKey === '0-0'));
  }

  // 3. 网关与结构边界：小数 skip/limit 拒绝、已删活动 signups doc 拦截、signups 剔除旧 avatar、cleanStructure 拒绝 null 签位、原型链 action 拒绝
  {
    const env = setup();
    env.coll('players').p_alice.avatar = 'cloud://env1.x/avatars/alice/legacy.jpg';
    ok(await env.call('alice', 'signUp', { drawId: 'd1' }));
    const dd = ok(await env.call('alice', 'drawDetail', { drawId: 'd1' }));
    assert.strictEqual(dd.signups[0].avatar, undefined);
    assert.strictEqual(dd.signups[0].partnerAvatar, undefined);
    const suDocId = dd.signups[0]._id;
    no(await env.call('alice', 'data', { op: 'get', coll: 'draws', skip: 1.5 }), /查询条件不支持/);
    no(await env.call('alice', 'data', { op: 'get', coll: 'draws', limit: 2.5 }), /查询条件不支持/);
    ok(await adminCall(env, 'owner', 'removeDraw', { drawId: 'd1', reason: '活动取消' }));
    no(await env.call('alice', 'data', { op: 'doc', coll: 'signups', id: suDocId }), /不存在|已删除/);
    assert.strictEqual(ok(await env.call('alice', 'data', { op: 'get', coll: 'signups', where: { drawId: 'd1' } })).data.length, 0);
    no(await adminCall(env, 'owner', 'createDraw', {
      draw: { title: '空签位测试', mode: 'groups', groupCount: 1, type: 'single', entrants: ['Alice', 'Bob'], groups: [{ members: [{ name: 'Alice' }, null] }] },
    }), /签位不对/);
    no(await adminCall(env, 'owner', 'createDraw', {
      draw: { title: '空淘汰签位', mode: 'bracket', size: 4, type: 'single', entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }, null, null] },
    }), /签位不对/);
    no(await adminCall(env, 'owner', 'toString', {}), /未知操作/);
  }
});

test('低优修复：1 个人的小组 / 组数对不上不给生成；连点取消报名不报错、名单版本只加一次；加入时的昵称不合规不能补建资料', async () => {
  const env = setup();
  const names = ['Alice', 'Bob', 'Carl'], uidOf = { Alice: 'alice', Bob: 'bob', Carl: 'carl' };
  const g = (...a) => ({ members: a.map((name) => ({ name })) });
  const base = { title: '小组', mode: 'groups_ko', groupCount: 2, advance: 1, type: 'single' };
  no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ entrants: names, uidOf, groups: [g('Alice', 'Bob'), g('Carl')] }, base) }), /每组至少需要 2/);
  no(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ entrants: names, uidOf, groups: [g(...names)] }, base) }), /分组数量/);
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: base })).id;
  for (const u of ['alice', 'bob', 'carl']) ok(await env.call(u, 'signUp', { drawId: id }));
  no(await adminCall(env, 'owner', 'generateDraw', { drawId: id, draw: { entrants: names, uidOf, groups: [g('Alice', 'Bob'), g('Carl')] } }), /每组至少需要 2/);
  // 第一次点的已经取消完，第二次点的才进事务
  const v0 = env.coll('draws')[id].rosterVersion;
  let hit = false, inner = null;
  env.afterQuery = async (c) => { if (c !== 'signups' || hit) return; hit = true; inner = await env.call('alice', 'cancelSignup', { drawId: id }); env.openid = 'alice'; };
  const outer = ok(await env.call('alice', 'cancelSignup', { drawId: id }));
  env.afterQuery = null;
  assert.deepStrictEqual([ok(inner).removed, outer.removed, env.coll('draws')[id].rosterVersion], [1, 0, v0 + 1]);
  env.put('members', { _id: 'dot', status: 'active', name: 'a.b' });
  no(await adminCall(env, 'owner', 'setMemberGender', { uid: 'dot', gender: 'm' }), /不能用/);
  assert.ok(!Object.values(env.coll('players')).some((p) => p._openid === 'dot'));
});

test('退赛申请还没处理就重新排对阵：原来那队不在了，申请自动作废；以前留下的能拒绝，点同意会结掉并说明', async () => {
  const env = setup();
  const T = (a, b) => `${a} / ${b}`, teamsOf = (...ts) => Object.fromEntries(ts.map((t) => [t, t.split(' / ')]));
  const uidOf = { Alice: 'alice', Bob: 'bob', Carl: 'carl', Eve: 'eve' };
  const plan = (x, y) => ({ entrants: [x, y], teams: teamsOf(x, y), uidOf, lines: [{ name: x }, { name: y }] });
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ title: '双打', mode: 'bracket', size: 2, type: 'double', pairing: 'random' }, plan(T('Alice', 'Bob'), T('Carl', 'Eve'))) })).id;
  const ask = async (u) => ok(await env.call(u, 'requestWithdraw', { drawId: id, reason: '受伤' })).requestId;
  const r1 = await ask('alice');
  const redo = async (x, y) => ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, manual: true, draw: Object.assign({ size: 2, drawVersion: env.coll('draws')[id].drawVersion || 0 }, plan(x, y)) }));
  await redo(T('Carl', 'Eve'), T('Alice', 'Bob'));
  assert.strictEqual(env.coll('requests')[r1].status, 'pending', '队伍还在的申请照留');
  await redo(T('Alice', 'Carl'), T('Bob', 'Eve'));
  assert.strictEqual(env.coll('requests')[r1].status, 'stale');
  // 以前留下的：直接造一条队伍已不在的待处理申请
  const old = (n) => env.put('requests', { _id: n, type: 'withdraw', drawId: id, entrant: T('Alice', 'Bob'), requesterId: 'alice', reason: '受伤', status: 'pending', createdAt: 1 });
  old('wdx1'); old('wdx2');
  ok(await env.call('owner', 'handleWithdraw', { drawId: id, requestId: 'wdx1', approve: false, reason: '受伤' }));
  assert.strictEqual(env.coll('requests').wdx1.status, 'rejected');
  no(await env.call('owner', 'handleWithdraw', { drawId: id, requestId: 'wdx2', approve: true, reason: '受伤' }), /对阵已经调整过/);
  assert.strictEqual(env.coll('requests').wdx2.status, 'stale');
  assert.ok(!(env.coll('draws')[id].withdrawals || []).length);
  await ask('alice'); // 按新的队伍可以重新申请
});
test('淘汰赛：建活动必须有签数；人数超过签数、签位数对不上不给生成；轮次名按实际签位算', async () => {
  const env = setup();
  const E = require('../utils/event');
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'], lines = ents.map((name) => ({ name }));
  no(await adminCall(env, 'owner', 'createDraw', { draw: { title: 'x', mode: 'bracket' } }), /请选择签数/);
  no(await adminCall(env, 'owner', 'createDraw', { draw: { title: 'x', mode: 'groups', groupCount: 4, limit: 6 } }), /每组至少/);
  no(await adminCall(env, 'owner', 'createDraw', { draw: { title: 'x', mode: 'bracket', size: 8, entrants: ents, lines } }), /签位数/);
  no(await adminCall(env, 'owner', 'createDraw', { draw: { title: 'x', mode: 'bracket', size: 2, entrants: ents, lines } }), /超过了 2 签/);
  ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: 'x', mode: 'bracket', size: 4, entrants: ents, lines } }));
  assert.match(E.ruleFor({ mode: 'bracket', size: 8, lines }, '1-0').stage, / 决赛$/);
});

// allDocs / byIds：一次最多读 1000 条，超过的并行翻页
const bigId = (i) => 'd' + String(i).padStart(6, '0');
const fillBig = (env, n, extra) => { for (let i = 0; i < n; i++) env.put('big', Object.assign({ _id: bigId((i * 7919) % n * 10), n: i }, extra && extra(i))); }; // 打乱写入顺序；编号隔 10 个，中间留给测试插入
const ascUnique = (rows) => rows.every((d, i) => !i || rows[i - 1]._id < d._id);
// 记下每次查询和同时在读的最多有几个
const watchReads = (env) => {
  const w = { reads: 0, now: 0, max: 0 };
  env.beforeQuery = async () => { w.reads++; w.now++; w.max = Math.max(w.max, w.now); await new Promise((r) => setImmediate(r)); };
  env.afterQuery = async () => { w.now--; };
  return w;
};
test('allDocs：不到 1000 条只查 1 次、不数条数；刚好 1000 条数一次就停；1001～2000 条接着读一页；更多的几页同时读', async () => {
  // [条数, 读几次, 一共几次（含数条数）, 同时读几页]；2000 条最后一页是满的，要再读一次才知道后面没有了
  for (const [n, reads, all, max] of [[0, 1, 1, 1], [999, 1, 1, 1], [1000, 1, 2, 1], [1001, 2, 3, 1], [2000, 3, 4, 1], [2600, 4, 5, 2], [4300, 8, 9, 4]]) {
    const env = createEnv(), { allDocs } = env.inner('allDocs');
    fillBig(env, n);
    const w = watchReads(env); env.queries = 0;
    const rows = await allDocs('big');
    assert.deepStrictEqual([rows.length, w.reads, env.queries, w.max], [n, reads, all, max], `${n} 条`);
    assert.deepStrictEqual(rows, Object.values(env.coll('big')).sort((a, b) => (a._id < b._id ? -1 : 1)), '内容完整、按 _id 从小到大');
  }
});
// 第一页读完、几页同时在读的时候，前面、中间、后面都有人写入和删除：一直都在的一条不漏，都不重复，顺序不变
async function churn(edit) {
  const env = createEnv(), { allDocs } = env.inner('allDocs', edit);
  fillBig(env, 3600);
  const before = Object.keys(env.coll('big')), gone = new Set();
  let reads = 0;
  env.afterQuery = async () => {
    const k = ++reads;
    if (k === 1) for (let i = 0; i < 30; i++) env.put('big', { _id: bigId(12000 + i * 10 + 5), late: true }); // 数条数之前
    if (k > 1 && k < 9) {
      for (let i = 0; i < 40; i++) { env.put('big', { _id: bigId(10000 + k * 100 + i * 10 + 3), late: true }); env.put('big', { _id: bigId(36000 + k * 100 + i), late: true }); }
      if (k % 2) for (let i = 0; i < 25; i++) { const id = bigId((1100 + k * 30 + i) * 10); if (env.coll('big')[id]) { delete env.coll('big')[id]; gone.add(id); } }
    }
  };
  const rows = await allDocs('big');
  const got = new Set(rows.map((d) => d._id));
  return { rows, missed: before.filter((id) => !gone.has(id) && !got.has(id)).length };
}
test('allDocs：并行翻页的中途有人写入、删除，一直都在的不漏、不重复，照样按 _id 排；直接用 skip 并行翻页会漏', async () => {
  const { rows, missed } = await churn();
  assert.strictEqual(missed, 0);
  assert.ok(ascUnique(rows), '不重复、顺序不变');
  assert.ok(rows.some((d) => d.late), '确实在中途写入过');
  // 对照：同样的写入，几页直接用 skip 读就出错，说明上面真的测到了
  const bySkip = await churn((s) => s.replace('const cuts = await Promise.all(', `const parts0 = await Promise.all(Array.from({ length: Math.ceil(total / PAGE_MAX) }, (x, i) => query(start).orderBy('_id', 'asc').skip(i * PAGE_MAX).limit(PAGE_MAX).get()));
  if (total) return first.concat(...parts0.map((r) => r.data));
  const cuts = await Promise.all(`));
  assert.ok(bySkip.missed > 0 || !ascUnique(bySkip.rows));
});
test('allDocs：取好分界之后，某一段里一下写进 1500 条、最后面又写进 1200 条，都接着读完', async () => {
  const env = createEnv(), { allDocs } = env.inner('allDocs');
  fillBig(env, 2600);
  let reads = 0;
  env.beforeQuery = async () => {
    if (++reads !== 3) return; // 第 1 页、1 个分界之后，正要读剩下的
    for (let i = 0; i < 1500; i++) env.put('big', { _id: bigId(12000) + 'x' + String(i).padStart(4, '0') });
    for (let i = 0; i < 1200; i++) env.put('big', { _id: bigId(26000 + i) });
  };
  const rows = await allDocs('big');
  assert.strictEqual(rows.length, 2600 + 1500 + 1200);
  assert.ok(ascUnique(rows));
});
test('allDocs：条件里原来就有 _id 的，翻页后照样只读这些；byIds 每批超过 1000 条也读全', async () => {
  const env = createEnv(), { allDocs, byIds, _ } = env.inner('allDocs, byIds, _');
  fillBig(env, 6000, (i) => ({ status: i % 10 ? 'on' : 'off', matchId: 'm' + (i % 150) }));
  const want = Object.keys(env.coll('big')).filter((id, i) => i % 2);
  const where = { _id: _.in(want), status: 'on' };
  const rows = await allDocs('big', where);
  const expect = want.filter((id) => env.coll('big')[id].status === 'on').sort();
  assert.ok(expect.length > 2500);
  assert.deepStrictEqual(rows.map((d) => d._id), expect);
  assert.deepStrictEqual(Object.keys(where), ['_id', 'status'], '不改传进来的条件');
  // 150 个值分两批：第一批 4000 条、第二批 2000 条
  const ms = Array.from({ length: 150 }, (x, i) => 'm' + i);
  const got = await byIds('big', ms.concat(ms, ['', null]), 'matchId');
  assert.strictEqual(got.length, 6000);
  assert.strictEqual(new Set(got.map((d) => d._id)).size, 6000);
  assert.ok(ascUnique(got.slice(0, 4000)) && ascUnique(got.slice(4000)), '批次按传入的先后，每批里按 _id');
});

/* ---------- 全仓检查后补的用例 ---------- */
test('补缩略图：两个请求同时补同一张，后一个事务失败时不删前一个刚记上的文件；下次照常不重做', async () => {
  const env = setup();
  const photo = 'cloud://env1.x/player-photos/alice/old9.jpg', t = 'cloud://env1.x/player-photos/alice/old9-s.jpg';
  env.fileContents = { [photo]: jpg(400, 400) };
  Object.assign(env.coll('players').p_alice, { photo });
  // 事务里读球员资料时：另一个请求已经补好并记上，这一个事务失败
  env.beforeDocGet = async (c, id) => {
    if (c !== 'players' || id !== 'p_alice') return;
    env.beforeDocGet = null;
    env.fileContents[t] = jpg(320, 320);
    throw new Error('transaction conflict');
  };
  const r = ok(await env.call('bob', 'photoUrls', { fileIDs: [photo] }));
  env.beforeDocGet = null;
  assert.deepStrictEqual(urlsOf(r), { files: { [photo]: 'https://tmp/' + photo }, thumbs: {} }, '这一次先发原图');
  assert.ok(!env.deletedFiles.includes(t), '不删同一路径的缩略图');
});

test('改写比分后旧确认作废：确认过的比分被改掉、再由发起人录回原样，算发起人录入锁定，不混进以前的确认', async () => {
  const { make, f, rec, ua, ub } = bracketD5();
  const env = make();
  const X = [{ a: 4, b: 1 }];
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: X }));
  const id = rec(env)._id;
  assert.ok(ok(await env.call(ub, 'confirmResult', { matchId: id })).confirmed);
  assert.strictEqual(Object.values(env.coll('confirms')).length, 1);
  ok(await env.call('owner', 'resolveFixture', { drawId: 'd5', key: f.key, kind: 'retired', loser: 'b', reason: '受伤', sets: [{ a: 2, b: 1 }] }));
  assert.strictEqual(Object.values(env.coll('confirms')).length, 0, '改写后原来的确认清掉');
  ok(await env.call('owner', 'recordEventMatch', { drawId: 'd5', key: f.key, sets: X }));
  const st = ok(await env.call(ua, 'matchState', { matchId: id }));
  assert.deepStrictEqual([st.confirmed, st.sides.a, st.sides.b], [true, '发起人录入', '发起人录入']);
  // 改分申请通过：双方的新确认照常写进去
  ok(await env.call(ua, 'requestScoreChange', { matchId: id, sets: [{ a: 4, b: 2 }], reason: require('../utils/event').REASONS.score[0] }));
  ok(await env.call(ub, 'respondScoreChange', { requestId: 'sc_' + id, accept: true }));
  assert.strictEqual(Object.values(env.coll('confirms')).length, 2);
  assert.ok(ok(await env.call(ua, 'matchState', { matchId: id })).confirmed);
});

test('中途退赛：局分盘数不能超过这场的赛制', async () => {
  const { make, f, rec } = bracketD5();
  const env = make(); // 默认 1 盘
  const go = (sets) => env.call('owner', 'resolveFixture', { drawId: 'd5', key: f.key, kind: 'retired', loser: 'a', reason: '受伤', sets });
  no(await go([{ a: 4, b: 1 }, { a: 1, b: 0 }]), /最多打 1 盘/);
  assert.strictEqual(rec(env), null);
  ok(await go([{ a: 2, b: 1 }]));
});

test('撤销：同一场有更新的记录时，不能从旧的重复记录撤销，最新的（已锁定）一条都不删', async () => {
  const { make, f, rec, ua, ub } = bracketD5();
  const env = make();
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  const id = rec(env)._id;
  ok(await env.call(ub, 'confirmResult', { matchId: id }));
  env.put('matches', Object.assign({}, JSON.parse(JSON.stringify(rec(env))), { _id: 'olddup', createdAt: 1, sets: [{ a: 4, b: 3, tbA: 7, tbB: 1 }] }));
  no(await env.call(ua, 'revokeMatch', { matchId: 'olddup' }), /取代/);
  no(await env.call('owner', 'revokeMatch', { matchId: 'olddup', reason: '比赛没有打', confirmImpact: true }), /取代/);
  no(await adminCall(env, 'admin', 'revokeMatch', { matchId: 'olddup' }), /取代/);
  assert.ok(env.coll('matches')[id] && env.coll('matches').olddup);
  assert.strictEqual(Object.values(env.coll('confirms')).length, 1);
  // 从最新那条撤销：连同旧的一起删
  assert.strictEqual(ok(await adminCall(env, 'admin', 'revokeMatch', { matchId: id })).removed, 2);
});

test('遭遇赛小组赛首次录分期间，另一组打完并公布了淘汰赛阵容：录分照常成功，刚公布的阵容不被清掉', async () => {
  const E = require('../utils/event');
  const env = createEnv();
  env.load();
  const names = [], teams = {}, uidOf = {}, entrants = [];
  for (let i = 0; i < 8; i++) {
    const trio = [0, 1, 2].map((j) => `P${i}_${j}`);
    trio.forEach((n) => { names.push(n); uidOf[n] = n.toLowerCase(); });
    entrants.push(trio.join(' / '));
    teams[trio.join(' / ')] = trio;
  }
  env.members([['owner', 'Owner']].concat(names.map((n) => [n.toLowerCase(), n])));
  const groups = [0, 1, 2, 3].map((g) => ({ members: entrants.slice(g * 2, g * 2 + 2).map((name) => ({ name })) }));
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: { title: '遭遇赛并发录分', mode: 'groups_ko', groupCount: 4, advance: 1, type: 'team', entrants, teams, uidOf, groups } })).id;
  for (let i = 0; i < 8; i++) ok(await env.call(`p${i}_0`, 'submitLineup', { drawId: id, key: E.GROUP_LINEUP_KEY, single: `P${i}_0` }));
  ok(await adminCall(env, 'owner', 'revealLineups', { drawId: id }));
  const args = () => [Object.assign({ _id: id }, env.coll('draws')[id]), Object.values(env.coll('matches')).filter((m) => m.drawId === id)];
  const rec = (key) => env.call('owner', 'recordEventMatch', { drawId: id, key, sets: [{ a: 4, b: 1 }] });
  const subs = E.scheduleOf(...args()).filter((x) => /^g/.test(x.key)).map((x) => x.key);
  // 先试着打完全部小组赛，看第一场淘汰赛对抗是哪两组；再各留一场重来
  const semi = E.tiesOf(...args()).find((t) => /^k0-/.test(t.key));
  const all = JSON.stringify(env.store);
  for (const k of subs) ok(await rec(k));
  const t0 = E.tiesOf(...args()).find((t) => t.key === semi.key);
  const gi = [t0.a, t0.b].map((t) => Math.floor(entrants.indexOf(t) / 2));
  env.store = JSON.parse(all);
  const last = subs.filter((k) => k.indexOf(`g${gi[0]}-`) === 0).pop();
  const other = subs.find((k) => gi.indexOf(Number(k[1])) < 0);
  for (const k of subs) if (k !== last && gi.indexOf(Number(k[1])) >= 0) ok(await rec(k));
  env.afterQuery = async (c, w) => { // other 这场已经读了比分：这时另一组打完、交了阵容并公布
    if (c !== 'matches' || !w || w.drawId !== id) return;
    env.afterQuery = null;
    ok(await rec(last));
    for (const t of [t0.a, t0.b]) ok(await env.call(teams[t][0].toLowerCase(), 'submitLineup', { drawId: id, key: semi.key, single: teams[t][0] }));
    ok(await adminCall(env, 'owner', 'revealLineups', { drawId: id }));
    env.openid = 'owner';
  };
  ok(await rec(other));
  assert.strictEqual(env.afterQuery, null);
  assert.deepStrictEqual(env.coll('draws')[id].lineups[semi.key].teams, [t0.a, t0.b], '刚公布的淘汰赛阵容还在');
  assert.strictEqual(Object.values(env.coll('lineups')).filter((x) => x.key === semi.key).length, 2, '当时交的那两份也还在');
});

test('活动里以前存的照片（avatars）：新建、排对阵不再收，读取不下发，重新排对阵时清掉', async () => {
  const env = setup();
  const ents = ['Alice', 'Bob', 'Carl', 'Eve'], pic = 'cloud://env1.x/avatars/alice/1.jpg';
  const body = { entrants: ents, seeds: [], teams: {}, lines: D.makeBracket(ents, [], 4), avatars: { Alice: pic } };
  const id = ok(await adminCall(env, 'owner', 'createDraw', { draw: Object.assign({ title: '照片', mode: 'bracket', size: 4 }, body) })).id;
  assert.strictEqual(env.coll('draws')[id].avatars, undefined);
  Object.assign(env.coll('draws')[id], { avatars: { Alice: pic }, avatarEntries: [['a.b', pic]] });
  for (const r of [ok(await env.call('bob', 'drawDetail', { drawId: id })), ok(await env.call('bob', 'data', { op: 'get', coll: 'draws' }))]) assert.ok(!/avatars/.test(JSON.stringify(r)));
  ok(await adminCall(env, 'owner', 'generateDraw', { drawId: id, manual: true, draw: Object.assign({ drawVersion: 0 }, body) }));
  assert.ok(!('avatars' in env.coll('draws')[id]) && !('avatarEntries' in env.coll('draws')[id]));
});

test('管理员代录的比分：以后不再是管理员了，照样是锁定的；标记不下发', async () => {
  const { make, f, rec, ua } = bracketD5();
  const env = make();
  ok(await adminCall(env, 'admin', 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  const id = rec(env)._id;
  const st = ok(await env.call(ua, 'matchState', { matchId: id, detail: true }));
  assert.deepStrictEqual([st.confirmed, st.sides.a, st.sides.b], [true, '管理员录入', '管理员录入']);
  assert.ok(!('adminEntry' in st.match));
  assert.ok(!/adminEntry/.test(JSON.stringify(ok(await env.call(ua, 'dataset')))));
  no(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 1, b: 4 }] }), /锁定/);
});

test('比分修改记录：改过的人名字一次查齐（不逐条查库），按当前昵称写、没有资料的写「球友」', async () => {
  const { make, f, rec, ua, ub } = bracketD5();
  const env = make();
  ok(await env.call(ua, 'recordEventMatch', { drawId: 'd5', key: f.key, sets: [{ a: 4, b: 1 }] }));
  const id = rec(env)._id;
  const S = { sets: [{ a: 4, b: 1 }], winner: 'a' }, S2 = { sets: [{ a: 4, b: 2 }], winner: 'a' };
  [ua, ub, 'nobody', ua].forEach((by, i) => env.put('requests', { _id: 'e' + i, type: 'edit', matchId: id, by, from: S, to: S2, createdAt: i + 1 }));
  let n = 0;
  env.beforeQuery = (c) => { if (c === 'players') n++; };
  const st = ok(await env.call(ua, 'matchState', { matchId: id, detail: true }));
  env.beforeQuery = null;
  const nm = (u) => env.coll('players')['p_' + u].name;
  assert.deepStrictEqual(st.changes.map((x) => x.who), [nm(ua), nm(ub), '球友', nm(ua)]);
  assert.ok(st.changes.every((x) => !('by' in x)), '不下发用户 ID');
  assert.ok(n <= 2, '修改记录的名字只查一次：' + n);
});

test('保存资料返回的本人资料带常打时间', async () => {
  const env = setup();
  const v = require('../utils/event').FREE_TIMES[0].v;
  assert.deepStrictEqual(ok(await env.call('alice', 'saveProfile', { name: 'Alice', gender: 'f', freeAt: [v] })).profile.freeAt, [v]);
});

test('dataset 分段：球员资料已经快占满第 0 段时，比赛放到下一段，每段都不超过上限', async () => {
  const env = setup();
  const old = process.env.DATASET_MAX_BYTES_TEST;
  for (let i = 0; i < 5; i++) env.put('matches', { _id: 'm' + i, date: '2026-01-' + String(i + 10), type: 'single', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: 1 }], pad: 'x'.repeat(2500), createdAt: i });
  for (let i = 0; i < 30; i++) env.put('players', { _id: 'q' + i, _openid: 'q' + i, self: true, name: '球员' + i, shown: true, createdAt: 100 + i });
  const whole = ok(await env.call('alice', 'dataset'));
  const max = Buffer.byteLength(JSON.stringify(whole.players)) + 1024 + 10; // 球员正好放得下，多一场就超
  process.env.DATASET_MAX_BYTES_TEST = String(max);
  try {
    const r0 = ok(await env.call('alice', 'dataset', { chunked: true }));
    const parts = [r0];
    for (let i = 1; i < r0.parts; i++) parts.push(ok(await env.call('alice', 'dataset', { chunked: true, part: i, hash: r0.hash })));
    parts.forEach((x) => assert.ok(Buffer.byteLength(JSON.stringify(x)) <= Number(process.env.DATASET_MAX_BYTES_TEST), '第 ' + x.part + ' 段超过上限'));
    assert.deepStrictEqual([].concat(...parts.map((x) => x.matches)), whole.matches);
  } finally { if (old === undefined) delete process.env.DATASET_MAX_BYTES_TEST; else process.env.DATASET_MAX_BYTES_TEST = old; }
});

test('冷启动：和比赛无关的只读操作不先查旧记录迁移；读指定活动的比分、报名只查那一个活动删没删，删掉的照样不下发', async () => {
  const env = setup();
  env.load(); // 新实例：还没确认过迁移
  const cols = [];
  env.beforeQuery = async (n, w) => { cols.push([n, w]); };
  let docs = 0; env.afterDocGet = async (n) => { if (n === 'verified') docs++; };
  ok(await env.call('alice', 'racketList'));
  assert.deepStrictEqual([docs, cols.some(([n]) => n === 'verified')], [0, false]);
  env.put('draws', { _id: 'on', status: 'drawn' }); env.put('draws', { _id: 'off', status: 'drawn', deleted: true });
  ['on', 'off'].forEach((d) => { env.put('signups', { _id: 's_' + d, drawId: d, name: 'Alice', _openid: 'alice' }); });
  const read = async (drawId) => ok(await env.call('alice', 'data', { op: 'get', coll: 'signups', where: drawId ? { drawId } : {} })).data.map((x) => x._id);
  cols.length = 0;
  assert.deepStrictEqual([await read('on'), await read('off'), await read('')], [['s_on'], [], ['s_on']]);
  assert.deepStrictEqual(cols.filter(([n]) => n === 'draws').map(([, w]) => w._id), ['on', 'off', undefined]);
});

module.exports = T;
