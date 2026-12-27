// 成长档案 · 私人比赛记录：字段校验、统计口径，以及云函数的本人隔离（在内存数据库里跑真实代码）
const assert = require('assert');
const createEnv = require('./mock-cloud');
const G = require('../pkg-manage/utils/growth');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const no = (r, re) => { assert.strictEqual(r && r.ok, false, '应该被拒绝：' + JSON.stringify(r)); if (re) assert.match(r.error, re); return r; };

const rec = (o) => Object.assign({ date: '2026-10-03', type: 'single', kind: 'practice', setGames: 4, noAd: true, bestOf: 1, sets: [{ a: 4, b: 2 }], tags: [] }, o || {});

function setup() {
  const env = createEnv();
  env.load();
  env.members([['alice', 'Alice'], ['bob', 'Bob']]);
  return env;
}

test('校验：胜负由比分算出；日期、类型、局分、备注标签都按固定规则检查，多余字段丢掉', () => {
  const c = G.clean(rec({ result: 'win', sets: [{ a: 1, b: 4 }], owner: 'bob', note: '自由文字', opponent: '张三' }), '2026-11-17');
  assert.ok(c.ok);
  assert.strictEqual(c.rec.result, 'lose', '不认客户端传来的胜负');
  assert.deepStrictEqual(Object.keys(c.rec).sort(), ['bestOf', 'date', 'kind', 'noAd', 'result', 'setGames', 'sets', 'tags', 'type']);
  const tb = G.clean(rec({ sets: [{ a: 3, b: 3, tbA: 7, tbB: 5 }] }), '2026-11-17');
  assert.ok(tb.ok); assert.deepStrictEqual(tb.rec.sets, [{ a: 4, b: 3, tbA: 7, tbB: 5 }]); assert.strictEqual(G.scoreText(tb.rec), '4-3(7-5)');
  assert.ok(G.clean(rec({ bestOf: 3, sets: [{ a: 4, b: 1 }, { a: 2, b: 4 }, { a: 4, b: 0 }] }), '2026-11-17').ok);
  assert.ok(!G.clean(rec({ bestOf: 3, sets: [{ a: 4, b: 1 }, { a: 2, b: 4 }] }), '2026-11-17').ok, '没打完');
  assert.ok(!G.clean(rec({ sets: [{ a: 4, b: 4 }] }), '2026-11-17').ok);
  assert.ok(!G.clean(rec({ sets: [] }), '2026-11-17').ok);
  assert.ok(!G.clean(rec({ date: '2026-11-18' }), '2026-11-17').ok, '不能是未来');
  assert.ok(!G.clean(rec({ date: '2026-02-30' }), '2026-11-17').ok);
  assert.ok(!G.clean(rec({ type: 'mixed' }), '2026-11-17').ok);
  assert.ok(!G.clean(rec({ kind: 'league' }), '2026-11-17').ok);
  assert.ok(!G.clean(rec({ tags: ['今天被张三打爆'] }), '2026-11-17').ok, '备注只能选固定标签');
  assert.ok(!G.clean(rec({ tags: G.NOTE_TAGS.slice(0, G.MAX_TAGS + 1) }), '2026-11-17').ok);
  assert.deepStrictEqual(G.clean(rec({ tags: ['失误多', '状态好', '失误多'] }), '2026-11-17').rec.tags, ['状态好', '失误多']);
});

test('统计：场次、单双打胜率、本月上月、6 个月走势、连胜都由记录实时算出', () => {
  const list = [
    { date: '2026-11-10', type: 'single', kind: 'practice', result: 'win' },
    { date: '2026-11-02', type: 'double', kind: 'formal', result: 'win' },
    { date: '2026-10-20', type: 'single', kind: 'formal', result: 'lose' },
    { date: '2026-06-01', type: 'single', kind: 'practice', result: 'win' },
    { date: '2026-05-31', type: 'single', kind: 'practice', result: 'win' }, // 超出 6 个月，只算总数
  ];
  const s = G.summary(list, '2026-11-17');
  assert.strictEqual(s.played, 5); assert.strictEqual(s.win, 4); assert.strictEqual(s.rate, 80);
  assert.deepStrictEqual([s.single.played, s.single.win, s.double.played, s.double.rate], [4, 3, 1, 100]);
  assert.deepStrictEqual([s.thisMonth.played, s.lastMonth.played], [2, 1]);
  assert.deepStrictEqual(s.trend.map((t) => t.ym), ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
  assert.deepStrictEqual(s.trend.map((t) => t.played), [1, 0, 0, 0, 1, 2]);
  assert.deepStrictEqual(s.streak, { n: 2, win: true });
  assert.strictEqual(s.bestStreak, 2);
  assert.deepStrictEqual(G.lastMonths('2026-02-10', 3), ['2025-12', '2026-01', '2026-02']);
  const e = G.summary([], '2026-11-17');
  assert.deepStrictEqual([e.played, e.rate, e.streak.n], [0, 0, 0]);
});

test('云函数：记录只属于本人；别人不能读、改、删，客户端传的 owner 无效；清除只清本人', async () => {
  const env = setup();
  const id = ok(await env.call('alice', 'growthSave', { record: rec(), owner: 'bob', openid: 'bob' })).id;
  assert.strictEqual(env.coll('growth_matches')[id].owner, 'alice');
  assert.strictEqual(env.coll('growth_matches')[id]._openid, undefined);
  ok(await env.call('bob', 'growthSave', { record: rec({ sets: [{ a: 0, b: 4 }] }) }));
  const mine = ok(await env.call('alice', 'growthList', { owner: 'bob' })).list;
  assert.strictEqual(mine.length, 1); assert.strictEqual(mine[0].id, id); assert.strictEqual(mine[0].owner, undefined);
  const before = JSON.stringify(env.coll('growth_matches')[id]);
  no(await env.call('bob', 'growthSave', { id, record: rec({ sets: [{ a: 0, b: 4 }] }) }), /不存在/);
  no(await env.call('bob', 'growthRemove', { id }), /不存在/);
  assert.strictEqual(JSON.stringify(env.coll('growth_matches')[id]), before);
  // 网关读不到私人记录
  no(await env.call('bob', 'data', { op: 'get', coll: 'growth_matches', where: { owner: 'alice' } }));
  no(await env.call('bob', 'data', { op: 'doc', coll: 'growth_matches', id }));
  // 本人修改：胜负按新比分重算
  ok(await env.call('alice', 'growthSave', { id, record: rec({ sets: [{ a: 2, b: 4 }], result: 'win' }) }));
  assert.strictEqual(env.coll('growth_matches')[id].result, 'lose');
  assert.strictEqual(env.coll('growth_matches')[id].owner, 'alice');
  no(await env.call('alice', 'growthSave', { record: rec({ tags: ['自由文字'] }) }), /选项/);
  no(await env.call('alice', 'growthSave', { record: rec({ date: '2999-01-01' }) }), /晚于今天/);
  no(await env.call('alice', 'growthClear', {}), /确认/);
  ok(await env.call('alice', 'growthSave', { record: rec() }));
  assert.strictEqual(ok(await env.call('alice', 'growthClear', { confirm: true })).removed, 2);
  assert.strictEqual(ok(await env.call('alice', 'growthList')).list.length, 0);
  assert.strictEqual(ok(await env.call('bob', 'growthList')).list.length, 1, '别人的记录不受影响');
  ok(await env.call('bob', 'growthRemove', { id: ok(await env.call('bob', 'growthList')).list[0].id }));
  assert.strictEqual(Object.keys(env.coll('growth_matches')).length, 0);
});

test('云函数：谁打开都能用成长档案（12-17），只看得到自己的；私人记录不进正式战绩', async () => {
  const env = setup();
  ok(await env.call('stranger', 'growthSave', { record: rec() }));
  assert.strictEqual(ok(await env.call('stranger', 'growthList')).list.length, 1);
  ok(await env.call('stranger', 'growthClear', { confirm: true }));
  ok(await env.call('alice', 'growthSave', { record: rec() }));
  const ds = ok(await env.call('alice', 'dataset'));
  assert.strictEqual((ds.matches || []).length, 0);
  assert.strictEqual(Object.keys(env.coll('matches')).length, 0);
});

test('抢11分练习赛（先到 11 分直接赢）：校验完赛比分、保存读取、改记按局时清除旧的计分标记', async () => {
  const env = setup();
  const record = rec({ type: 'double', points11: true, sets: [{ a: 11, b: 9 }] });
  const id = ok(await env.call('alice', 'growthSave', { record })).id;
  let saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual([saved.id, saved.points11, saved.type, saved.result, G.scoreText(saved)], [id, true, 'double', 'win', '11-9']);
  for (const sets of [[{ a: 11, b: 11 }], [{ a: 12, b: 10 }], [{ a: 13, b: 11 }], [{ a: 12, b: 9 }], [{ a: 9, b: 7 }], [{ a: '11', b: 8 }], [{ a: 11, b: 8 }, { a: 11, b: 9 }]]) {
    no(await env.call('alice', 'growthSave', { id, record: { ...record, sets } }));
  }
  no(await env.call('alice', 'growthSave', { id, record: { ...record, kind: 'formal' } }), /只用于练习赛/);
  ok(await env.call('alice', 'growthSave', { id, record: { ...record, sets: [{ a: 11, b: 10 }] } }));
  saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual([saved.result, G.scoreText(saved)], ['win', '11-10']);
  ok(await env.call('alice', 'growthSave', { id, record: { ...record, sets: [{ a: 10, b: 11 }] } }));
  saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual([saved.result, G.scoreText(saved)], ['lose', '10-11']);
  ok(await env.call('alice', 'growthSave', { id, record: rec() }));
  saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual([saved.points11, saved.result, G.scoreText(saved)], [undefined, 'win', '4-2']);
});

/* ---------- 2026-12-04 计分方式、决胜盘、比赛状态 ---------- */
const TODAY = '2026-12-04';
const g = (o) => G.clean(rec(Object.assign({ date: '2026-12-01' }, o)), TODAY);
const okRec = (o) => { const c = g(o); assert.ok(c.ok, JSON.stringify(o) + ' → ' + c.msg); return c.rec; };
const bad = (o, re) => { const c = g(o); assert.ok(!c.ok, '应该被拒绝：' + JSON.stringify(o)); if (re) assert.match(c.msg, re); return c; };
// 保存的结果再校验一遍（云端会再 clean 一次）结果不变
const stable = (r) => { const c = G.clean(r, TODAY); assert.ok(c.ok, c.msg); assert.deepStrictEqual(c.rec, r); return r; };

test('抢分：抢7 / 抢10 / 抢11分，先到即赢或领先 2 分；只用于练习赛；旧的抢11分记录照旧', () => {
  for (const to of G.RACE_TO) {
    // 先到即赢：胜方正好到目标分，负方少于目标分
    let r = stable(okRec({ race: to, sets: [{ a: to, b: to - 1 }] }));
    assert.deepStrictEqual([r.race, r.by2, r.bestOf, r.result, G.scoreText(r)], [to, undefined, 1, 'win', `${to}-${to - 1}`]);
    assert.strictEqual(okRec({ race: to, sets: [{ a: 3, b: to }] }).result, 'lose');
    bad({ race: to, sets: [{ a: to + 1, b: to - 1 }] }, new RegExp(`抢${to}分`));
    bad({ race: to, sets: [{ a: to, b: to }] });
    bad({ race: to, sets: [{ a: to - 1, b: 2 }] }, /没打完请选「未打完」/);
    // 领先 2 分：到目标分领先 2 分即结束；平分后延长，最后差 2 分
    r = stable(okRec({ race: to, by2: true, sets: [{ a: to, b: to - 2 }] }));
    assert.deepStrictEqual([r.race, r.by2, r.result], [to, true, 'win']);
    assert.strictEqual(okRec({ race: to, by2: true, sets: [{ a: to + 3, b: to + 5 }] }).result, 'lose');
    bad({ race: to, by2: true, sets: [{ a: to, b: to - 1 }] }, /领先 2 分/);
    bad({ race: to, by2: true, sets: [{ a: to + 4, b: to }] }, /不是有效比分/);
    bad({ race: to, by2: true, sets: [{ a: to, b: to - 2 }], kind: 'formal' }, /只用于练习赛/);
  }
  // 抢11分先到即赢的新记录照样带 points11（旧版小程序认得）；领先 2 分的不带
  assert.strictEqual(okRec({ race: 11, sets: [{ a: 11, b: 4 }] }).points11, true);
  assert.strictEqual(okRec({ race: 11, by2: true, sets: [{ a: 13, b: 11 }] }).points11, undefined);
  // 旧记录 points11: true = 抢11分先到即赢
  const old = okRec({ points11: true, sets: [{ a: 11, b: 9 }] });
  assert.deepStrictEqual([old.race, old.points11, G.modeText(old)], [11, true, '抢11分']);
  assert.strictEqual(G.modeText({ race: 7, by2: true }), '抢7分 · 领先2分');
  bad({ race: 9, sets: [{ a: 9, b: 2 }] }, /计分方式不对/);
  bad({ race: '7', sets: [{ a: 7, b: 2 }] }, /计分方式不对/);
});

test('决胜盘：三盘两胜可选正常打盘 / 抢7决胜 / 抢10决胜，抢分决胜要领先 2 分；一盘定胜负不带决胜盘', () => {
  const two = [{ a: 4, b: 1 }, { a: 2, b: 4 }];
  // 正常打盘：第三盘照前两盘的局制
  let r = stable(okRec({ bestOf: 3, decider: 'set', sets: two.concat({ a: 4, b: 2 }) }));
  assert.deepStrictEqual([r.decider, r.result, G.modeText(r)], [undefined, 'win', ''], '正常打盘是默认，不存');
  bad({ bestOf: 3, decider: 'set', sets: two.concat({ a: 0, b: 0, tbA: 10, tbB: 8 }) });
  for (const [k, to] of [['tb10', 10], ['tb7', 7]]) {
    // 1:1 后第三盘只填小分；金球规则下也要领先 2 分
    r = stable(okRec({ bestOf: 3, decider: k, noAd: true, sets: two.concat({ a: 0, b: 0, tbA: String(to), tbB: String(to - 2) }) }));
    assert.deepStrictEqual(r.sets[2], { a: 1, b: 0, tbA: to, tbB: to - 2, mtb: true });
    assert.deepStrictEqual([r.decider, r.result, G.scoreText(r), G.modeText(r)], [k, 'win', `4-1 2-4 [${to}-${to - 2}]`, `抢${to}决胜`]);
    assert.strictEqual(okRec({ bestOf: 3, decider: k, sets: two.concat({ a: 0, b: 0, tbA: to + 2, tbB: to + 4 }) }).result, 'lose');
    bad({ bestOf: 3, decider: k, noAd: true, sets: two.concat({ a: 0, b: 0, tbA: to, tbB: to - 1 }) }, /领先 2 分/);
    bad({ bestOf: 3, decider: k, sets: two.concat({ a: 4, b: 2 }) }, /填写抢[七十]小分/);
  }
  // 抢7决胜和正式战绩的抢十分开：不认原来的 mtb 字段
  bad({ bestOf: 3, mtb: true, sets: two.concat({ a: 1, b: 0, tbA: 10, tbB: 8 }) }, /规则不对/);
  bad({ bestOf: 3, decider: 'tb5', sets: two.concat({ a: 4, b: 2 }) }, /决胜盘规则不对/);
  // 一盘定胜负、抢分：决胜盘不存
  assert.strictEqual(okRec({ bestOf: 1, decider: 'tb10', sets: [{ a: 4, b: 2 }] }).decider, undefined);
  assert.strictEqual(okRec({ race: 7, decider: 'tb10', sets: [{ a: 7, b: 2 }] }).decider, undefined);
  // 2:0 结束不能再有第三盘
  bad({ bestOf: 3, decider: 'tb10', sets: [{ a: 4, b: 1 }, { a: 4, b: 2 }, { a: 0, b: 0, tbA: 10, tbB: 8 }] });
});

test('比赛状态：未打完存当前比分、不算胜负；退赛存实际比分、按退赛方定胜负；比分已经打完只能选正常完赛', () => {
  // 未打完
  let r = stable(okRec({ bestOf: 3, finish: 'unfinished', sets: [{ a: 4, b: 1 }, { a: 2, b: 1 }] }));
  assert.deepStrictEqual([r.finish, r.result, G.scoreText(r), G.finishText(r)], ['unfinished', 'unfinished', '4-1 2-1', '未打完']);
  r = stable(okRec({ finish: 'unfinished', sets: [{ a: 3, b: 3, tbA: '4', tbB: '2' }] }));
  assert.deepStrictEqual(r.sets, [{ a: 3, b: 3, tbA: 4, tbB: 2 }], '抢七打到一半');
  r = stable(okRec({ race: 10, by2: true, finish: 'unfinished', sets: [{ a: 9, b: 9 }] }));
  assert.deepStrictEqual([r.result, G.scoreText(r)], ['unfinished', '9-9']);
  bad({ finish: 'unfinished', sets: [{ a: 0, b: 0 }] }, /打到哪儿/);
  // 退赛：比分照实际，胜负按退赛方（哪怕退赛的一方比分领先）
  r = stable(okRec({ bestOf: 3, finish: 'retiredMe', sets: [{ a: 4, b: 1 }, { a: 3, b: 1 }] }));
  assert.deepStrictEqual([r.finish, r.result, G.scoreText(r)], ['retiredMe', 'lose', '4-1 3-1']);
  r = stable(okRec({ bestOf: 3, decider: 'tb10', finish: 'retiredOpp', sets: [{ a: 1, b: 4 }, { a: 4, b: 2 }, { a: 0, b: 0, tbA: '3', tbB: '6' }] }));
  assert.deepStrictEqual([r.result, G.scoreText(r)], ['win', '1-4 4-2 [3-6]'], '抢十决胜打到一半退赛');
  assert.strictEqual(okRec({ race: 7, finish: 'retiredOpp', sets: [{ a: 0, b: 0 }] }).result, 'win', '没开打就退赛也能记');
  // 已经打完的比分不能选未打完 / 退赛；打到一半的不能选正常完赛
  for (const finish of ['unfinished', 'retiredMe', 'retiredOpp']) {
    bad({ finish, sets: [{ a: 4, b: 2 }] }, /正常完赛/);
    bad({ bestOf: 3, finish, sets: [{ a: 4, b: 1 }, { a: 4, b: 2 }] }, /正常完赛/);
    bad({ race: 11, finish, sets: [{ a: 11, b: 3 }] }, /正常完赛/);
  }
  bad({ bestOf: 3, sets: [{ a: 4, b: 1 }, { a: 2, b: 1 }] }, /第 2 盘.*；没打完请选「未打完」或退赛/);
  bad({ finish: 'unfinished', sets: [{ a: 6, b: 1 }] }, /比分不对/, '打不出来的比分');
  bad({ bestOf: 3, finish: 'unfinished', sets: [{ a: 2, b: 1 }, { a: 1, b: 0 }] }, /第 1 盘/, '只有最后一盘能打到一半');
  bad({ finish: 'walkover', sets: [{ a: 4, b: 2 }] }, /比赛状态/);
  // 打到一半的抢七 / 决胜抢分也要是打得出来的比分
  bad({ finish: 'unfinished', sets: [{ a: 3, b: 3, tbA: 12, tbB: 3 }] }, /比分不对/);
  bad({ bestOf: 3, decider: 'tb10', finish: 'retiredMe', sets: [{ a: 4, b: 1 }, { a: 1, b: 4 }, { a: 0, b: 0, tbA: 13, tbB: 5 }] }, /比分不对/);
  assert.strictEqual(okRec({ bestOf: 3, decider: 'tb7', finish: 'retiredMe', sets: [{ a: 4, b: 1 }, { a: 1, b: 4 }, { a: 0, b: 0, tbA: 7, tbB: 6 }] }).result, 'lose', '抢七决胜 7:6 还没结束');
  // 正常完赛不存 finish
  assert.strictEqual(okRec({ finish: 'normal' }).finish, undefined);
});

test('统计：未打完算进场次，不算胜负、胜率、连胜和最近几场；退赛按胜负算', () => {
  const list = [
    { date: '2026-11-30', type: 'single', kind: 'practice', result: 'unfinished', finish: 'unfinished' },
    { date: '2026-11-20', type: 'single', kind: 'practice', result: 'win', finish: 'retiredOpp' },
    { date: '2026-11-10', type: 'double', kind: 'formal', result: 'win' },
    { date: '2026-11-05', type: 'single', kind: 'formal', result: 'unfinished', finish: 'unfinished' },
    { date: '2026-11-01', type: 'single', kind: 'practice', result: 'lose', finish: 'retiredMe' },
  ];
  const s = G.summary(list, TODAY);
  assert.deepStrictEqual([s.played, s.win, s.lose, s.unfinished, s.decided, s.rate], [5, 2, 1, 2, 3, 67]);
  assert.deepStrictEqual([s.single.played, s.single.decided, s.single.rate], [4, 2, 50]);
  assert.deepStrictEqual(s.streak, { n: 2, win: true }, '最近一场未打完，不打断连胜');
  assert.deepStrictEqual(s.recent, ['W', 'W', 'L']);
  assert.deepStrictEqual([s.lastMonth.played, s.lastMonth.decided, s.lastMonth.rate], [5, 3, 67]);
  const only = G.summary([list[0]], TODAY);
  assert.deepStrictEqual([only.played, only.decided, only.rate, only.streak.n], [1, 0, 0, 0]);
});

test('云函数：新规则存取；改记成按局正常完赛时清掉旧的抢分、决胜盘、状态标记', async () => {
  const env = setup();
  const id = ok(await env.call('alice', 'growthSave', { record: rec({ race: 7, by2: true, finish: 'retiredOpp', sets: [{ a: 5, b: 6 }] }) })).id;
  let saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual([saved.race, saved.by2, saved.finish, saved.result, G.scoreText(saved)], [7, true, 'retiredOpp', 'win', '5-6']);
  no(await env.call('alice', 'growthSave', { id, v: 2, record: rec({ race: 7, by2: true, finish: 'retiredOpp', sets: [{ a: 9, b: 7 }] }) }), /正常完赛/);
  ok(await env.call('alice', 'growthSave', { id, v: 2, record: rec({ bestOf: 3, decider: 'tb7', finish: 'unfinished', sets: [{ a: 4, b: 2 }, { a: 1, b: 4 }, { a: 0, b: 0, tbA: 4, tbB: 4 }] }) }));
  saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual([saved.race, saved.by2, saved.decider, saved.finish, saved.result, G.scoreText(saved)], [undefined, undefined, 'tb7', 'unfinished', 'unfinished', '4-2 1-4 [4-4]']);
  ok(await env.call('alice', 'growthSave', { id, v: 2, record: rec() }));
  saved = ok(await env.call('alice', 'growthList')).list[0];
  assert.deepStrictEqual(Object.keys(saved).sort(), ['bestOf', 'createdAt', 'date', 'id', 'kind', 'noAd', 'result', 'setGames', 'sets', 'tags', 'type']);
});

test('旧版小程序（不带 v: 2）不能改用了新规则的记录：只改标签也会被当成按局正常完赛、改写胜负；旧格式记录照常能改', async () => {
  const env = setup();
  const list = async () => ok(await env.call('alice', 'growthList')).list[0];
  // 抢 7 分 4:1 时我方退赛 → 负
  const id = ok(await env.call('alice', 'growthSave', { v: 2, record: rec({ race: 7, finish: 'retiredMe', sets: [{ a: 4, b: 1 }] }) })).id;
  const before = await list();
  assert.deepStrictEqual([before.race, before.finish, before.result], [7, 'retiredMe', 'lose']);
  // 旧版编辑页把它当成按局 4:1 的一盘、加了个标签交上来
  no(await env.call('alice', 'growthSave', { id, record: rec({ sets: [{ a: 4, b: 1 }], tags: ['状态好'] }) }), /请更新小程序/);
  assert.deepStrictEqual(await list(), before, '记录没被改动');
  ok(await env.call('alice', 'growthSave', { id, v: 2, record: rec({ race: 7, finish: 'retiredMe', sets: [{ a: 4, b: 1 }], tags: ['状态好'] }) }));
  assert.deepStrictEqual([(await list()).result, (await list()).tags], ['lose', ['状态好']]);
  // 各种新规则都要新版；抢11分先到即赢、按局正常完赛旧版本来就认识
  const need = [{ race: 10 }, { race: 11, by2: true }, { decider: 'tb7' }, { decider: 'tb10' }, { finish: 'unfinished' }, { finish: 'retiredOpp' }];
  need.forEach((x) => assert.strictEqual(G.needsNewClient(x), true, JSON.stringify(x)));
  [{}, { points11: true }, { race: 11 }, { decider: 'set' }, { finish: 'normal' }, null].forEach((x) => assert.strictEqual(G.needsNewClient(x), false, JSON.stringify(x)));
  const oldId = ok(await env.call('alice', 'growthSave', { record: rec({ points11: true, sets: [{ a: 11, b: 5 }] }) })).id;
  ok(await env.call('alice', 'growthSave', { id: oldId, record: rec({ points11: true, sets: [{ a: 11, b: 5 }], tags: ['发球好'] }) }));
  // 新版的 utils/archive.js 保存时带的版本号就是 G.REC_VER
  const arch = require('fs').readFileSync(require('path').join(__dirname, '..', 'utils/archive.js'), 'utf8');
  assert.ok(new RegExp(`cloud\\.call\\('growthSave', \\{ id: id \\|\\| '', record, v: ${G.REC_VER} \\}\\)`).test(arch));
});

test('成长档案页：只有未打完的记录时「当前」写「—」，不写「0 连败」', () => {
  const xml = require('fs').readFileSync(require('path').join(__dirname, '..', 'pkg-manage/growth/growth.wxml'), 'utf8');
  assert.ok(/<text class="mi-v">\{\{s\.streak\.n \? s\.streak\.n \+ ' 连' \+ \(s\.streak\.win \? '胜' : '败'\) : '—'\}\}<\/text>/.test(xml));
  assert.deepStrictEqual(G.summary([{ date: '2026-11-30', type: 'single', kind: 'practice', result: 'unfinished' }], '2026-12-04').streak, { n: 0, win: false });
});

// 编辑页：按选择显示配置、实时提示、保存时交给 G.clean 的字段
function loadEdit(saved) {
  const vm = require('vm'), fs = require('fs'), path = require('path'), { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pkg-manage/growth-edit/growth-edit.js');
  const plain = (v) => JSON.parse(JSON.stringify(v));
  let def;
  const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, getStorageSync: () => '', setStorageSync() {}, showToast() {}, navigateBack() {} };
  const A = { peek: () => null, list: async () => [], save: async (id, r) => { saved.push(r); return {}; } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: (id) => (id === '../../utils/archive' ? A : createRequire(file)(id)), wx, Page: (d) => { def = d; }, console, setTimeout() {},
  });
  const page = Object.assign({}, def, { data: plain(def.data), setData(p) { Object.assign(this.data, plain(p)); } });
  page.onLoad({});
  return page;
}
const tapV = (v) => ({ currentTarget: { dataset: { v } } });

test('编辑页：计分方式四选一、抢分可选获胜条件；三盘两胜才有决胜盘；比赛状态四选一，提示和保存都按 G.scoreOf', async () => {
  const fs = require('fs'), path = require('path');
  const xml = fs.readFileSync(path.join(__dirname, '..', 'pkg-manage/growth-edit/growth-edit.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{kind === 'practice'\}\}"[\s\S]*?按局[\s\S]*?raceOpts/.test(xml), '计分方式只在练习赛出现');
  assert.ok(/wx:if="\{\{race\}\}" class="field">\s*<text class="label">获胜条件/.test(xml), '抢分才有获胜条件');
  assert.ok(/class="card" hidden="\{\{race\}\}">[\s\S]*?<rule-picker[\s\S]*?wx:if="\{\{rule\.bestOf === 3\}\}"[\s\S]*?决胜盘/.test(xml), '抢分藏起局制规则；一盘定胜负藏起决胜盘');
  assert.ok(/mtb="\{\{mtb\}\}" mtb-to="\{\{mtbTo\}\}" mtb-by2="\{\{true\}\}"/.test(xml));
  assert.deepStrictEqual(G.RACE_TO, [7, 10, 11]);
  assert.deepStrictEqual(Object.values(G.FINISHES), ['正常完赛', '未打完', '我方退赛', '对方退赛']);
  assert.deepStrictEqual(Object.values(G.DECIDERS), ['正常打盘', '抢7决胜', '抢10决胜']);

  const saved = [];
  const p = loadEdit(saved);
  // 抢10分、领先 2 分
  p.setRace(tapV(10)); p.setBy2(tapV('1'));
  p.onPoints({ currentTarget: { dataset: { side: 'a' } }, detail: { value: '10' } });
  p.onPoints({ currentTarget: { dataset: { side: 'b' } }, detail: { value: '9' } });
  assert.strictEqual(p.data.check.ok, false);
  assert.strictEqual(p.data.raceHint, '先到 10 分并领先 2 分的一方获胜');
  p.onPoints({ currentTarget: { dataset: { side: 'a' } }, detail: { value: '12' } });
  p.onPoints({ currentTarget: { dataset: { side: 'b' } }, detail: { value: '10' } });
  assert.deepStrictEqual([p.data.check.ok, p.data.check.tone, p.data.check.msg], [true, 'win', '我赢了']);
  // 未打完：提示不算胜负
  p.setFinish(tapV('unfinished'));
  assert.strictEqual(p.data.check.ok, false, '12:10 已经打完');
  p.onPoints({ currentTarget: { dataset: { side: 'a' } }, detail: { value: '9' } });
  assert.deepStrictEqual([p.data.check.ok, p.data.check.tone, p.data.check.msg], [true, '', '未打完']);
  await p.save();
  assert.deepStrictEqual([saved[0].race, saved[0].by2, saved[0].finish, saved[0].result, saved[0].sets], [10, true, 'unfinished', 'unfinished', [{ a: 9, b: 10 }]]);
  // 正式比赛没有抢分；三盘两胜 + 抢7决胜：记分组件的第三盘变成抢七
  p.setKind(tapV('formal'));
  assert.strictEqual(p.data.race, 0);
  p.onRule({ detail: { setGames: 4, noAd: true, bestOf: 3 } });
  p.setDecider(tapV('tb7'));
  assert.deepStrictEqual([p.data.mtb, p.data.mtbTo], [true, 7]);
  p.setFinish(tapV('retiredMe'));
  p.onSets({ detail: { raw: [{ a: 4, b: 1 }, { a: 1, b: 4 }, { a: 0, b: 0, tbA: '5', tbB: '3' }] } });
  assert.deepStrictEqual([p.data.check.ok, p.data.check.tone, p.data.check.msg], [true, 'lose', '我方退赛，记为我输了']);
  saved.length = 0;
  p.data.saving = false;
  await p.save();
  assert.deepStrictEqual([saved[0].decider, saved[0].finish, saved[0].result, G.scoreText(saved[0])], ['tb7', 'retiredMe', 'lose', '4-1 1-4 [5-3]']);
  // 一盘定胜负：决胜盘不再生效
  p.onRule({ detail: { setGames: 4, noAd: true, bestOf: 1 } });
  assert.strictEqual(p.data.mtb, false);
});

test('记分组件：决胜盘可以改成抢七、要领先 2 分（成长档案用）；不带这两个属性时和原来的抢十一样', () => {
  const vm = require('vm'), fs = require('fs'), path = require('path'), { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pkg-manage/components/score-sets/score-sets.js');
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const make = (props) => {
    let def;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: createRequire(file), Component: (d) => { def = d; }, console });
    const data = plain(def.data);
    Object.entries(def.properties).forEach(([k, v]) => { data[k] = plain(v.value); });
    Object.assign(data, props);
    const events = [];
    const c = { data, events, setData(p) { Object.assign(this.data, plain(p)); }, triggerEvent(n, d) { events.push(plain(d)); } };
    Object.entries(def.methods).forEach(([k, fn]) => { c[k] = fn.bind(c); });
    c.sets = [{ a: 4, b: 1, tbA: '', tbB: '' }, { a: 1, b: 4, tbA: '', tbB: '' }, { a: 0, b: 0, tbA: '7', tbB: '6' }];
    c.refresh();
    return c;
  };
  const seven = make({ bestOf: 3, mtb: true, mtbTo: 7, mtbBy2: true });
  assert.deepStrictEqual([seven.data.mtbTitle, seven.data.mtbHint], ['决胜盘抢七', '先到 7 分且领先 2 分']);
  const last = seven.events[seven.events.length - 1];
  assert.strictEqual(last.ok, false, '抢七决胜 7:6 还没结束');
  assert.deepStrictEqual(last.raw[2], { a: 0, b: 0, tbA: '7', tbB: '6' }, 'change 事件带原样的比分');
  const ten = make({ bestOf: 3, mtb: true, noAd: true });
  assert.deepStrictEqual([ten.data.mtbTitle, ten.data.mtbHint], ['决胜盘抢十', '先到 10 分即赢']);
});

test('页面：成长档案和编辑页不能分享、没有文字输入，只经 utils/archive.js 读写', () => {
  const fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '..');
  for (const p of ['pkg-manage/growth/growth', 'pkg-manage/growth-edit/growth-edit', 'pkg-manage/court-map/court-map', 'pkg-manage/training/training']) {
    const js = fs.readFileSync(path.join(root, p + '.js'), 'utf8');
    const xml = fs.readFileSync(path.join(root, p + '.wxml'), 'utf8');
    const cfg = JSON.parse(fs.readFileSync(path.join(root, p + '.json'), 'utf8'));
    assert.ok(!/onShareAppMessage|onShareTimeline/.test(js) && /wx\.hideShareMenu\(\)/.test(js), p);
    assert.strictEqual(cfg.enableShareAppMessage, false); assert.strictEqual(cfg.enableShareTimeline, false);
    const inputs = xml.match(/<input\b[^>]*>/g) || [];
    assert.ok(!/<textarea\b/.test(xml) && inputs.every((tag) => /\btype="number"/.test(tag)), p + ' 只允许数字输入');
    assert.ok(!/wx\.cloud\.database|getStorageSync\(['"]growth_list/.test(js), p);
  }
  const cloud = fs.readFileSync(path.join(root, 'utils/cloud.js'), 'utf8');
  assert.ok(/growthList: 1/.test(cloud), 'growthList 是只读操作');
  assert.ok(/courtList: 1/.test(cloud), 'courtList 是只读操作');
  // 球场地图只用地图选点，不用定位接口；app.json 只声明了 chooseLocation
  const cm = fs.readFileSync(path.join(root, 'pkg-manage/court-map/court-map.js'), 'utf8');
  assert.ok(/wx\.chooseLocation\(/.test(cm) && !/getLocation|getFuzzyLocation|startLocationUpdate|\.moveToLocation\(/.test(cm.replace(/\/\/.*$/gm, '')));
  assert.ok(!/show-location/.test(fs.readFileSync(path.join(root, 'pkg-manage/court-map/court-map.wxml'), 'utf8')), '地图不显示「我的位置」');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).requiredPrivateInfos, ['chooseLocation']);
});

/* ---------- 球场地图 ---------- */
const LOC = { latitude: 31.2, longitude: 121.5 };
const PLACE = { name: '某某网球中心', address: '某区某路 1 号' };
const visit = (o) => Object.assign({ date: '2026-11-01', location: LOC, place: PLACE }, o || {});

test('球场地图 · 云函数：打卡只属于本人；地点名称检测通过才保存；同一天同一个球场不重复；清除全部私人记录一起删', async () => {
  const env = setup();
  const a = ok(await env.call('alice', 'courtSave', { visit: Object.assign(visit(), { owner: 'bob', note: '自由文字' }) }));
  assert.strictEqual(a.placeDropped, undefined);
  const doc = env.coll('court_visits')[a.id];
  assert.strictEqual(doc.owner, 'alice', '不认客户端传来的 owner');
  assert.deepStrictEqual(Object.keys(doc).filter((k) => k !== '_id').sort(), ['createdAt', 'date', 'location', 'owner', 'place']);
  assert.ok(env.textChecks.some((x) => x.content === '某某网球中心 某区某路 1 号' && x.openid === 'alice'));
  // 同一天、相距不到 100 米：拒绝；换一天照常
  no(await env.call('alice', 'courtSave', { visit: visit({ location: { latitude: 31.2003, longitude: 121.5 } }) }), /已经在这里点亮过/);
  ok(await env.call('alice', 'courtSave', { visit: visit({ date: '2026-11-02' }) }));
  // 名称没通过检测（违规 / 接口出错）：只存坐标
  for (const bad of [{ errCode: 0, result: { suggest: 'risky' } }, { errCode: -1 }]) {
    env.checkText = () => bad;
    const r = ok(await env.call('alice', 'courtSave', { visit: visit({ date: '2026-11-0' + (bad.errCode ? 4 : 3) }) }));
    assert.strictEqual(r.placeDropped, true);
    assert.strictEqual(env.coll('court_visits')[r.id].place, undefined);
  }
  env.checkText = null;
  // 校验：日期、坐标
  no(await env.call('alice', 'courtSave', { visit: visit({ date: '2999-01-01' }) }), /日期/);
  no(await env.call('alice', 'courtSave', { visit: visit({ location: { latitude: 100, longitude: 0 } }) }), /选择球场/);
  no(await env.call('alice', 'courtSave', { visit: visit({ location: null }) }), /选择球场/);
  // 读取：只有本人的；别人删不了
  const mine = ok(await env.call('alice', 'courtList')).list;
  assert.strictEqual(mine.length, 4);
  assert.deepStrictEqual(Object.keys(mine.find((x) => x.id === a.id)).sort(), ['createdAt', 'date', 'id', 'location', 'place']);
  assert.deepStrictEqual(ok(await env.call('bob', 'courtList')).list, []);
  no(await env.call('bob', 'courtRemove', { id: a.id }), /不存在/);
  ok(await env.call('bob', 'courtSave', { visit: visit() }));
  ok(await env.call('alice', 'courtRemove', { id: a.id }));
  assert.strictEqual(ok(await env.call('alice', 'courtList')).list.length, 3);
  // 新用户也能用（12-17 起不看成员记录），只看得到自己的
  assert.strictEqual(ok(await env.call('stranger', 'courtList')).list.length, 0);
  // 清除全部私人记录：打卡一起删，别人的不受影响
  const c = ok(await env.call('alice', 'growthClear', { confirm: true }));
  assert.strictEqual(c.courts, 3);
  assert.strictEqual(ok(await env.call('alice', 'courtList')).list.length, 0);
  assert.strictEqual(ok(await env.call('bob', 'courtList')).list.length, 1);
});

test('云函数 · 训练打卡、赛季目标（2026-12-04 改存云端）：只按本人读写、全固定选项；手机上的旧记录传上来按本机编号去重；清除全部一起删', async () => {
  const env = setup();
  const Y = new Date().toISOString().slice(0, 4), D = new Date().toISOString().slice(0, 10);
  const log = (o) => Object.assign({ date: D, drill: 'serve', minutes: 60, score: 4, weakTags: ['失误多', '自由文字'] }, o || {});
  const a = ok(await env.call('alice', 'trainingSave', { log: Object.assign(log(), { owner: 'bob', note: '自由文字' }) }));
  const doc = env.coll('training_logs')[a.id];
  assert.deepStrictEqual([doc.owner, doc.note, doc.weakTags], ['alice', undefined, ['失误多']], 'owner 只由云端写；多余字段和不认识的标签丢掉');
  no(await env.call('alice', 'trainingSave', { log: log({ drill: 'x' }) }), /训练项目/);
  no(await env.call('alice', 'trainingSave', { log: log({ minutes: 1 }) }), /时长/);
  no(await env.call('alice', 'trainingSave', { log: log({ date: '2999-01-01' }) }), /日期/);
  // 赛季目标：一人一年一条，再存是覆盖；不认的档位当 0；明年、乱写的年份不收
  ok(await env.call('alice', 'goalSave', { year: Y, goals: { matches: 50, hours: 7, level: 3.5 } }));
  ok(await env.call('alice', 'goalSave', { year: Y, goals: { matches: 30, hours: 20, level: 3.5 } }));
  no(await env.call('alice', 'goalSave', { year: String(Number(Y) + 1), goals: { matches: 30 } }), /年份/);
  no(await env.call('alice', 'goalSave', { year: 'abc', goals: {} }), /年份/);
  ok(await env.call('alice', 'goalSave', { year: Y, goals: { matches: 50, hours: 7, level: 3.5 } }));
  let L = ok(await env.call('alice', 'trainingList'));
  assert.deepStrictEqual([L.logs.length, L.goals], [1, [{ year: Y, matches: 50, hours: 0, level: 3.5 }]]);
  // 别人看不到、删不掉
  const B = ok(await env.call('bob', 'trainingList'));
  assert.deepStrictEqual([B.logs, B.goals], [[], []]);
  no(await env.call('bob', 'trainingRemove', { id: a.id }), /不存在/);
  // 手机上的旧记录：按本机编号去重，重复传不多；云端已有的年份不覆盖；一次最多 20 条
  const old = [0, 1, 2].map((i) => Object.assign(log({ date: '2026-01-0' + (i + 1) }), { localId: 'tr_170000000000' + i + '_' + i, createdAt: 1700000000000 + i }));
  const r1 = ok(await env.call('alice', 'trainingImport', { logs: old.concat([log({ localId: 'bad id' })]), goals: [{ year: Y, matches: 100 }, { year: '2025', matches: 20 }] }));
  assert.deepStrictEqual([r1.added, r1.goals], [3, 1], '没编号的不收；今年云端已有不覆盖，只补 2025');
  assert.deepStrictEqual(ok(await env.call('alice', 'trainingImport', { logs: old, goals: [] })).added, 0, '重复传不多');
  no(await env.call('alice', 'trainingImport', { logs: Array.from({ length: 21 }, () => log()), goals: [] }), /太多/);
  L = ok(await env.call('alice', 'trainingList'));
  assert.deepStrictEqual([L.logs.length, L.goals.find((g) => g.year === Y).matches, L.goals.length], [4, 50, 2]);
  ok(await env.call('alice', 'trainingRemove', { id: a.id }));
  // 新用户也能用（12-17 起不看成员记录），只看得到自己的
  assert.strictEqual(ok(await env.call('stranger', 'trainingList')).logs.length, 0);
  // 清除全部私人记录：训练打卡、目标一起删，别人的不受影响
  ok(await env.call('bob', 'trainingSave', { log: log() }));
  const c = ok(await env.call('alice', 'growthClear', { confirm: true }));
  assert.deepStrictEqual([c.training, c.goals], [3, 2]);
  assert.deepStrictEqual(ok(await env.call('alice', 'trainingList')).logs.length + ok(await env.call('alice', 'trainingList')).goals.length, 0);
  assert.strictEqual(ok(await env.call('bob', 'trainingList')).logs.length, 1);
});

test('球场地图 · 合并：参加过的活动按地点自动点亮（弃权、没选地点、别人的不算）；相距不到 100 米算同一个球场', () => {
  const CT = require('../pkg-manage/utils/courts');
  const draws = [
    { _id: 'd1', title: '11月1日 内部赛', location: LOC, place: PLACE },
    { _id: 'd2', title: '没选地点' },
    { _id: 'd3', title: '弃权的', location: { latitude: 30, longitude: 120 } },
    { _id: 'd4', title: '别人的', location: { latitude: 29, longitude: 119 } },
  ];
  const m = (o) => Object.assign({ aKeys: ['me'], bKeys: ['x'], outcome: 'normal' }, o);
  const matches = [
    m({ drawId: 'd1', date: '2026-11-08' }), m({ drawId: 'd1', date: '2026-11-01', aKeys: ['y'], bKeys: ['me', 'z'] }),
    m({ drawId: 'd2', date: '2026-11-01' }), m({ drawId: 'd3', date: '2026-11-01', outcome: 'walkover' }),
    m({ drawId: 'd4', date: '2026-11-01', aKeys: ['x'], bKeys: ['y'] }), m({ date: '2026-11-01' }), // 日常比赛没有地点
  ];
  const dv = CT.drawVisits(draws, matches, 'me');
  assert.deepStrictEqual(dv.map((v) => [v.id, v.date, v.name, v.title]), [['d1', '2026-11-01', '某某网球中心', '11月1日 内部赛']]);
  assert.deepStrictEqual(CT.drawVisits(draws, matches, ''), []);
  // 手动打卡：50 米内并进同一个球场，名称取最近一次有名称的；远处的是新球场
  const marks = [
    { id: 'k1', date: '2026-11-20', location: { latitude: 31.2004, longitude: 121.5 }, place: null },
    { id: 'k2', date: '2026-10-01', location: { latitude: 30.5, longitude: 120.5 }, place: { name: '另一个球场', address: '' } },
    { id: 'bad', date: '2026-13-01', location: LOC },
  ];
  const courts = CT.courtsOf(draws, matches, 'me', marks);
  assert.deepStrictEqual(courts.map((c) => [c.name, c.first, c.last, c.count, c.fromDraw, c.fromMark]), [
    ['某某网球中心', '2026-11-01', '2026-11-20', 2, true, true],
    ['另一个球场', '2026-10-01', '2026-10-01', 1, false, true],
  ]);
  assert.deepStrictEqual(courts[0].visits.map((v) => v.id), ['k1', 'd1'], '最近的在前');
  assert.deepStrictEqual(CT.summary(courts, '2026-12-03'), { courts: 2, visits: 3, newThisYear: 2, latest: courts[0] });
  assert.strictEqual(CT.nearCourt(courts, { latitude: 30.5005, longitude: 120.5 }).name, '另一个球场');
  assert.strictEqual(CT.nearCourt(courts, { latitude: 10, longitude: 10 }), null);
  assert.strictEqual(CT.build(CT.markVisits([{ id: 'n', date: '2026-11-01', location: LOC }]))[0].name, CT.NAMELESS);
  // 球场的 key 按最早那次的记录定，不按序号：删掉一个更早的球场后，别的球场 key 不变（开着的弹层不会变成别的球场）
  const FAR = { latitude: LOC.latitude + 0.05, longitude: LOC.longitude };
  const two = CT.build(CT.markVisits([{ id: 'x', date: '2026-10-01', location: FAR }, { id: 'y', date: '2026-11-01', location: LOC }, { id: 'y2', date: '2026-11-08', location: LOC }]));
  const one = CT.build(CT.markVisits([{ id: 'y', date: '2026-11-01', location: LOC }, { id: 'y2', date: '2026-11-08', location: LOC }]));
  assert.deepStrictEqual(two.map((c) => c.key).sort(), ['m:x', 'm:y']);
  assert.strictEqual(one[0].key, two.find((c) => c.key === 'm:y').key, '删掉别的球场后 key 不变');
  // 不修改传进来的共享数据
  assert.deepStrictEqual(draws[0].location, LOC); assert.strictEqual(marks[0].place, null);
});

test('球场地图 · 页面：先用内存里的打卡和本机战绩画，云端一样不重画；点标记打开这个球场；点亮走地图选点、名称没过检测时说明只存了位置', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm'), { createRequire } = require('module');
  const file = path.resolve(__dirname, '../pkg-manage/court-map/court-map.js');
  const modals = [], toasts = [], saved = [], chosen = [];
  let def, picked = null;
  const wx = {
    hideShareMenu() {}, showModal: (o) => modals.push(o), showToast: (o) => toasts.push(o.title), showLoading() {}, hideLoading() {},
    createMapContext: () => ({ includePoints() {} }), // 不能用 moveToLocation（要定位权限）
    chooseLocation: (o) => { chosen.push(o.latitude); o.success(picked); }, vibrateShort() {},
  };
  const marks = [{ id: 'k1', date: '2026-11-20', location: LOC, place: PLACE }];
  const A = {
    peekCourts: () => marks, courts: async () => marks,
    saveCourt: async (v) => { saved.push(v); return { id: 'k2', placeDropped: true }; }, removeCourt: async () => ({}),
  };
  const db = { cachedOpenid: () => 'me', cachedDraws: () => [], cachedMatches: () => [], myOpenid: async () => 'me', drawsShared: async () => [], matchesShared: async () => [] };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: (id) => ({ '../../utils/archive': A, '../../utils/db': db }[id] || createRequire(file)(id)), wx, Page: (d) => { def = d; }, console, setTimeout,
  });
  let sets = 0;
  const pg = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { sets++; Object.keys(o).forEach((k) => { if (k.indexOf('.') > 0) { const [a, b] = k.split('.'); this.data[a][b] = o[k]; } else this.data[k] = o[k]; }); if (cb) cb(); } });
  pg.onLoad();
  assert.deepStrictEqual([pg.data.has, pg.data.ready, pg.data.sum.courts, pg.data.rows[0].name], [true, false, 1, '某某网球中心'], '第一帧就画');
  const n = sets;
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(pg.data.ready, true);
  assert.strictEqual(sets, n + 1, '云端一样：只把 ready 打开，不重画');
  pg.tapMarker({ detail: { markerId: 0 } });
  assert.deepStrictEqual([pg.data.focus, pg.data.sheet.name, pg.data.markers[0].width, pg.data.scale], ['m:k1', '某某网球中心', 40, 16]);
  assert.ok(Math.abs(pg.data.center.latitude - LOC.latitude) < 1e-6, '地图移到这个球场');
  assert.deepStrictEqual(pg.data.sheet.visits.map((v) => [v.src, v.what]), [['mark', '自己点亮']]);
  // 点亮：同一个球场附近 → 提示又来了一次；名称没过检测 → 说明只存了位置
  picked = { latitude: 31.2002, longitude: 121.5, name: '某某网球中心', address: '某区某路 1 号' };
  pg.pick();
  assert.strictEqual(pg.data.add.near, '某某网球中心');
  assert.deepStrictEqual([pg.data.add.unnamed, pg.data.add.loc, pg.data.add.markers.length], [false, { latitude: 31.2002, longitude: 121.5 }, 1], '确认弹层画出选中的位置');
  assert.deepStrictEqual(chosen, [undefined], '选点地图不打开在已点亮的球场（没选中新地点会记成旧位置）');
  pg.onAddDate({ detail: { value: '2026-11-25' } });
  pg.saveAdd();
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(saved, [{ date: '2026-11-25', location: { latitude: 31.2002, longitude: 121.5 }, place: PLACE }]);
  assert.ok(modals.some((m) => /只保存了位置/.test(m.content)));
  assert.strictEqual(pg.data.add, null);
});

test('成长档案改版（12-03）：三个入口格子；赛季目标设过先看进度、没设直接设定；训练打卡在自己的页面；不再显示正式战绩卡', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm'), { createRequire } = require('module');
  const root = path.resolve(__dirname, '..');
  const store = {};
  const wx = {
    hideShareMenu() {}, showToast() {}, showModal() {}, navigateTo: (o) => (wx.nav = o.url), vibrateShort() {},
    showLoading() {}, hideLoading() {},
    getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = v; }, removeStorageSync: (k) => { delete store[k]; },
  };
  const oldWx = global.wx; global.wx = wx; // pkg-manage/utils/training.js 用全局 wx 读手机上还没传上云端的旧记录
  try { await growthTiles(wx, store, root, fs, path, vm, createRequire); } finally { global.wx = oldWx; }
});
async function growthTiles(wx, store, root, fs, path, vm, createRequire) {
  const loadPage = (f, deps) => {
    let def;
    const file = path.join(root, f);
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (deps[id] || createRequire(file)(id)), wx, Page: (d) => { def = d; }, console, setTimeout });
    return Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { Object.keys(o).forEach((k) => { if (k.indexOf('.') > 0) { const [a, b] = k.split('.'); this.data[a][b] = o[k]; } else this.data[k] = o[k]; }); if (cb) cb(); } });
  };
  // 训练打卡和赛季目标存云端（2026-12-04）：这里用内存里的一份代替云函数
  const cloudTd = { logs: [], goals: [] };
  let seq = 0;
  const A = {
    peek: () => [], list: async () => [rec({ id: 'g1', result: 'win', tags: ['失误多'] })], peekCourts: () => null, courts: async () => [{ id: 'k1', date: '2026-11-01', location: LOC, place: PLACE }],
    peekTraining: () => null, training: async () => JSON.parse(JSON.stringify(cloudTd)), importTraining: async () => ({}),
    saveTraining: async (log) => { const c = G.cleanTraining(log, log.date); assert.ok(c.ok, c.msg); cloudTd.logs.push(Object.assign({ id: 't' + (++seq), createdAt: seq }, c.rec)); return {}; },
    saveGoals: async (year, goals) => { const c = G.cleanGoals(year, goals, year + '-12-31'); cloudTd.goals = cloudTd.goals.filter((x) => x.year !== c.rec.year).concat([c.rec]); return c.rec; },
  };
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  const db = { cachedOpenid: () => 'me', myOpenid: async () => 'me', playersShared: async () => [], matchesShared: async () => [], drawsShared: async () => [], profilesOf: () => ({}) };
  const g = loadPage('pkg-manage/growth/growth.js', { '../../utils/archive': A, '../../utils/db': db });
  g.onLoad(); g.onShow();
  await g.load();
  assert.deepStrictEqual([g.data.court.courts, g.data.tr.monthCount, g.data.goalTile.l], [1, 0, '未设定']);
  g.openGoals();
  assert.deepStrictEqual([g.data.goalPanel, g.data.goalSheet], [false, true], '没设目标：直接设定');
  g.setGoalField({ currentTarget: { dataset: { k: 'matches', v: String(require('../pkg-manage/utils/training').GOAL_MATCH_OPTS.filter(Boolean)[0]) } } });
  g.saveGoal();
  await flush();
  assert.deepStrictEqual(cloudTd.goals.length, 1, '目标存到云端');
  assert.deepStrictEqual([g.data.goalView.has, g.data.goalTile.n, g.data.goalTile.l], [true, '0/1', '项已达成']);
  g.openGoals();
  assert.deepStrictEqual([g.data.goalPanel, g.data.goalSheet], [true, false], '设过目标：先看进度');
  g.openGoalSheet();
  assert.deepStrictEqual([g.data.goalPanel, g.data.goalSheet], [false, true], '进度里点「调整目标」');
  g.goTraining();
  assert.strictEqual(wx.nav, '/pkg-manage/training/training');
  const xml = fs.readFileSync(path.join(root, 'pkg-manage/growth/growth.wxml'), 'utf8');
  assert.ok(!/正式战绩|trSheet|weak\./.test(xml), '成长档案不再铺开正式战绩、训练打卡、短板');
  // 训练打卡页：打卡后统计更新；短板合并私人比赛记录的标签
  const t = loadPage('pkg-manage/training/training.js', { '../../utils/archive': A, '../../utils/db': db });
  t.onLoad();
  await new Promise((r) => setTimeout(r, 0));
  t.openTrainSheet();
  t.toggleWeakTag({ currentTarget: { dataset: { t: '失误多' } } });
  t.saveTrain();
  await flush();
  assert.strictEqual(cloudTd.logs.length, 1, '打卡存到云端');
  assert.deepStrictEqual([t.data.trSheet, t.data.tr.monthCount, t.data.tr.recent.length], [false, 1, 1]);
  assert.strictEqual(t.data.weak.top3[0].tag, '失误多');
  // 回到成长档案：格子跟着更新
  g.onShow(); await g.load();
  assert.strictEqual(g.data.tr.monthCount, 1);
}

test('成长档案格子（12-04 用户嫌真机上出来慢）：本机记着上次的三个数，同一账号同一个月第一帧就画；云端读完更正并记下；正式战绩没到时目标格子不先闪 0', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm'), { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pkg-manage/growth/growth.js');
  const ym = new Date().toISOString().slice(0, 7);
  const run = async (stored, opts) => {
    const store = { cache_growth_tiles: stored }, saved = [];
    const wx = {
      hideShareMenu() {}, showToast() {}, vibrateShort() {},
      getStorageSync: (k) => store[k], setStorage: (o) => saved.push(o.data), removeStorageSync: (k) => { delete store[k]; },
    };
    let def;
    const official = opts.official || (async () => []);
    const A = {
      peek: () => null, list: async () => [], peekCourts: () => null, courts: async () => [{ id: 'k1', date: '2026-11-01', location: LOC, place: PLACE }],
      peekTraining: () => null, training: async () => ({ logs: [], goals: [{ year: ym.slice(0, 4), matches: 20, hours: 0, level: 0 }] }), importTraining: async () => ({}),
    };
    const db = { cachedOpenid: () => 'me', myOpenid: async () => 'me', playersShared: official, matchesShared: async () => [], drawsShared: async () => [], profilesOf: () => ({}) };
    const oldWx = global.wx; global.wx = wx;
    try {
      vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => ({ '../../utils/archive': A, '../../utils/db': db }[id] || createRequire(file)(id)), wx, Page: (d) => { def = d; }, console, setTimeout });
      const g = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); } });
      g.onLoad();
      const first = JSON.parse(JSON.stringify([g.data.court, g.data.tr, g.data.goalTile]));
      g.onShow();
      if (opts.mid) await opts.mid(g);
      await g.load();
      return { g, first, saved };
    } finally { global.wx = oldWx; }
  };
  const tiles = { uid: 'me', ym, court: { courts: 3 }, tr: { monthCount: 5 }, goalTile: { n: '1/1', l: '项已达成' } };
  const a = await run(tiles, {});
  assert.deepStrictEqual(a.first, [{ courts: 3 }, { monthCount: 5 }, { n: '1/1', l: '项已达成' }], '第一帧就有数');
  assert.deepStrictEqual([a.g.data.court.courts, a.g.data.tr.monthCount, a.g.data.goalTile.n], [1, 0, '0/1'], '云端读完更正');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(a.saved.pop())), { uid: 'me', ym, court: { courts: 1 }, tr: { monthCount: 0 }, goalTile: { n: '0/1', l: '项已达成' } }, '只记这几个数');
  assert.deepStrictEqual((await run(Object.assign({}, tiles, { uid: 'other' }), {})).first, [null, null, null], '别的账号记的不用');
  assert.deepStrictEqual((await run(Object.assign({}, tiles, { ym: '2000-01' }), {})).first, [null, null, null], '上个月记的不用（「本月」次数不对了）');
  // 训练打卡先到、正式战绩还没到：目标格子留着记的数，不先闪成 0
  let release;
  const slow = new Promise((r) => { release = r; });
  const seen = [];
  await run(tiles, {
    official: () => slow.then(() => []),
    mid: async (g) => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); seen.push(g.data.goalTile.n); release(); },
  });
  assert.deepStrictEqual(seen, ['1/1']);
});

test('成长档案 2,000 条记录：首屏只传 20 行，统计仍按全部；内存里的和云端读到的一样不再重画；上拉跨月不重复不漏；改了比分马上刷新', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm'), { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pkg-manage/growth/growth.js');
  const day = (n) => new Date(Date.UTC(2026, 10, 30) - n * 86400000).toISOString().slice(0, 10);
  // 前 60 条稀疏（每月十几条，一屏 20 条会跨月），后面密集；同一天有好几条（按录入时间排）
  let raw = Array.from({ length: G.MAX_RECORDS }, (_, i) => rec({
    id: 'r' + i, date: day(i < 60 ? i * 2 : 120 + Math.floor((i - 60) * 0.3)), createdAt: 100000 - i,
    result: i % 7 === 0 ? 'unfinished' : i % 3 ? 'win' : 'lose', sets: [{ a: 4, b: i % 3 ? 2 : 4 }],
  }));
  const copy = () => JSON.parse(JSON.stringify(raw));
  const setPath = function (o) {
    Object.keys(o).forEach((k) => {
      const ks = k.replace(/\[(\d+)\]/g, '.$1').split('.'); let t = this.data;
      ks.slice(0, -1).forEach((x) => { t = t[x]; });
      t[ks[ks.length - 1]] = JSON.parse(JSON.stringify(o[k]));
    });
  };
  const sets = [];
  const wx = { hideShareMenu() {}, showToast() {}, navigateTo() {}, getStorageSync() {}, setStorage() {}, setStorageSync() {}, removeStorageSync() {} };
  const A = {
    peek: () => copy(), list: async () => copy(), peekCourts: () => null, courts: async () => [],
    peekTraining: () => null, training: async () => ({ logs: [], goals: [] }), importTraining: async () => ({}),
  };
  const db = { cachedOpenid: () => 'me', myOpenid: async () => 'me', playersShared: async () => [], matchesShared: async () => [], drawsShared: async () => [], profilesOf: () => ({}) };
  const oldWx = global.wx; global.wx = wx;
  try {
    let def;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => ({ '../../utils/archive': A, '../../utils/db': db }[id] || createRequire(file)(id)), wx, Page: (d) => { def = d; }, console, setTimeout });
    const g = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { sets.push(o); setPath.call(this, o); if (cb) cb(); } });
    const rowsIn = (o) => Object.keys(o).reduce((n, k) => n + (k === 'groups' ? o[k].reduce((m, x) => m + x.rows.length, 0) : /^groups\[\d+\]$/.test(k) ? o[k].rows.length : /\.rows\[\d+\]$/.test(k) ? 1 : 0), 0);
    const listSets = () => sets.filter((o) => Object.keys(o).some((k) => /^groups/.test(k)));
    g.onLoad();
    g.onShow();
    await g.load();
    assert.strictEqual(listSets().length, 1, '内存里的和云端读到的一样：列表只传一次');
    assert.strictEqual(rowsIn(listSets()[0]), 20, '首屏最多 20 行');
    assert.ok(Buffer.byteLength(JSON.stringify(listSets()[0])) < 20 * 1024, '首屏数据量小');
    assert.strictEqual(g.data.s.played, G.MAX_RECORDS, '总场次仍是全部记录');
    // 月份标题按这个月的全部记录算，不按已经画出来的几行
    const sorted = raw.slice().sort((x, y) => y.date.localeCompare(x.date) || y.createdAt - x.createdAt);
    const monthN = (ym) => sorted.filter((r) => r.date.slice(0, 7) === ym).length;
    assert.ok(g.data.groups.length > 1, '首屏跨月');
    g.data.groups.forEach((x) => assert.ok(x.sum.startsWith(monthN(x.ym) + ' 场'), x.ym + ' ' + x.sum));
    // 上拉到底：每次最多 20 行，拼起来和全部记录一样（不重复、不漏、顺序不变）
    let n = sets.length;
    for (let i = 0; i < 200 && g.data.groups.reduce((m, x) => m + x.rows.length, 0) < G.MAX_RECORDS; i++) {
      g.onReachBottom();
      assert.ok(rowsIn(sets[sets.length - 1]) <= 20 && sets.length === n + 1, '每次上拉只传新加的行');
      n = sets.length;
    }
    const ids = [].concat(...g.data.groups.map((x) => x.rows.map((r) => r.id)));
    assert.deepStrictEqual(ids, sorted.map((r) => r.id), '不重复、不漏');
    assert.deepStrictEqual(g.data.groups.map((x) => x.ym), Array.from(new Set(sorted.map((r) => r.date.slice(0, 7)))), '每个月只有一组');
    g.data.groups.forEach((x) => assert.strictEqual(x.rows.length, monthN(x.ym)));
    g.onReachBottom();
    assert.strictEqual(sets.length, n, '到底了不再传');
    // 改了一场的比分：回到页面马上刷新，翻到的位置不收回去
    raw = copy(); raw[5].sets = [{ a: 2, b: 4 }]; raw[5].result = 'lose';
    g.onShow(); await g.load();
    const row = [].concat(...g.data.groups.map((x) => x.rows)).find((r) => r.id === 'r5');
    assert.deepStrictEqual([row.score, row.res], [G.scoreText(raw[5]), '负']);
    assert.strictEqual([].concat(...g.data.groups.map((x) => x.rows)).length, G.MAX_RECORDS);
  } finally { global.wx = oldWx; }
});

test('成长档案：比赛记录没有备注（2026-12-27 用户要求删）：列表不显示、编辑页不能选；改旧记录时原来的备注原样带回去', async () => {
  const read = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8');
  assert.ok(!/tags|备注/.test(read('pkg-manage/growth/growth.wxml') + read('pkg-manage/growth/growth.js') + read('pkg-manage/growth-edit/growth-edit.wxml')));
  assert.ok(/this\.oldTags = r\.tags \|\| \[\]/.test(read('pkg-manage/growth-edit/growth-edit.js')) && /tags: this\.oldTags \|\| \[\]/.test(read('pkg-manage/growth-edit/growth-edit.js')));
});

module.exports = T;

test('成长档案排版（2026-12-03）：训练打卡格子写「N 次 · 本月」；图表没比赛的月份不写「—」（胜率行固定高度，柱子底部对齐）；0 场不带「· —」', () => {
  const fs = require('fs'), path = require('path');
  const xml = fs.readFileSync(path.join(__dirname, '..', 'pkg-manage/growth/growth.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'pkg-manage/growth/growth.wxss'), 'utf8');
  assert.ok(/class="tl-u">次 · 本月</.test(xml) && !/本月次数/.test(xml));
  assert.ok(/class="bar-r">\{\{item\.decided \? item\.rate \+ '%' : ''\}\}</.test(xml) && /\.bar-r \{ height: 32rpx;/.test(css));
  assert.ok(!/ · \{\{s\.\w+\.played \?/.test(xml) && !/: '—'\}\}<\/view><\/view>/.test(xml), '单打 / 双打 / 练习赛 / 正式比赛 0 场时不写「· —」');
});
