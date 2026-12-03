// 淘汰阶段三四名（2026-11-29 用户要求）：D.bracketView、E.scheduleOf/ruleFor/progressOf/impactOf、
// 真实云函数完整流程（单淘汰、循环＋淘汰、改 4 强比分影响、4 强负者退赛、LULU 积分）、对阵表组件、活动列表/详情与长图
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const createEnv = require('./mock-cloud');
const D = require('../utils/draw');
const E = require('../utils/event');
const C = require('../utils/cup');
const CR = require('../utils/career');
const S = require('../utils/stats');
const R = require('../utils/rating');
const RUL = require('../utils/rules');
const ID = require('../utils/ident');
const NX = require('../utils/next-match');
const WV = require('../utils/withdraw-view');
const DP = require('../pkg-tools/utils/draw-poster');
const Mask = require('../pkg-tools/utils/mask');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const plain = (v) => JSON.parse(JSON.stringify(v));

const ADMIN = 'admin';
const DAY = '2026-11-28';
const NAMES = ['Alice', 'Bob', 'Carl', 'Dora', 'Eve', 'Fay', 'Gus', 'Hal'];
const uidOf = (n) => n.toLowerCase();

function setup() {
  const env = createEnv();
  env.load();
  env.members([[ADMIN, '管理员']].concat(NAMES.map((n) => [uidOf(n), n])));
  NAMES.forEach((n, i) => { env.coll('players')['p_' + uidOf(n)].gender = i % 2 ? 'm' : 'f'; });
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

async function createAndGenerateBracket(env, extra) {
  const id = ok(await asAdmin(env, 'createDraw', {
    draw: Object.assign({ title: '周六八强单淘汰', mode: 'bracket', size: 8, date: DAY }, extra || {}),
  })).id;
  for (const n of NAMES) ok(await env.call(uidOf(n), 'signUp', { drawId: id }));
  const d = env.coll('draws')[id];
  const lines = NAMES.map((name) => ({ name }));
  const uidMap = {};
  NAMES.forEach((n) => { uidMap[n] = uidOf(n); });
  ok(await asAdmin(env, 'generateDraw', {
    drawId: id,
    draw: { entrants: NAMES, lines, uidOf: uidMap, settingsVersion: d.settingsVersion || 0, rosterVersion: d.rosterVersion || 0 },
  }));
  return id;
}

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

test('D.bracketView：8 人带 opts.third 时 rounds 不变，4 强打完生成 p3 对阵；有轮空、无 opts、无 4 强时 third 为 null', () => {
  const lines8 = NAMES.map((name) => ({ name }));
  const res = { '0-0': 'a', '0-1': 'a', '0-2': 'a', '0-3': 'a', '1-0': 'a', '1-1': 'b' };
  const vPlain = D.bracketView(lines8, res, null, '');
  const vThird = D.bracketView(lines8, res, null, '', { third: true });
  assert.strictEqual(vPlain.third, null, '不带 opts 时 third 为 null');
  assert.deepStrictEqual(vThird.rounds, vPlain.rounds, 'rounds 与不带 opts 完全一致');
  assert.strictEqual(vThird.champion, vPlain.champion);
  assert.ok(vThird.third);
  assert.strictEqual(vThird.third.key, 'p3');
  assert.strictEqual(vThird.third.name, '第 3、4 名');
  assert.strictEqual(vThird.third.hasBye, false);
  assert.strictEqual(vThird.third.auto, false);
  assert.strictEqual(vThird.third.ready, true);
  // 4 强两场：1-0 Alice vs Carl (a 胜 → 负者 Carl)；1-1 Eve vs Gus (b 胜 → 负者 Eve)
  assert.strictEqual(vThird.third.a.name, 'Carl');
  assert.strictEqual(vThird.third.b.name, 'Eve');
  assert.strictEqual(vThird.third.a.win, false);
  assert.strictEqual(vThird.third.b.win, false);

  // 4 强只打完一场：三四名一方待定
  const vHalf = D.bracketView(lines8, { '0-0': 'a', '0-1': 'a', '0-2': 'a', '0-3': 'a', '1-0': 'a' }, null, '', { third: true });
  assert.ok(vHalf.third);
  assert.strictEqual(vHalf.third.ready, false);
  assert.strictEqual(vHalf.third.a.name, 'Carl');
  assert.strictEqual(vHalf.third.b.tbd, true);

  // lookup 传入三四名结果（含 prefix = 'k'）
  const resK = {};
  Object.keys(res).forEach((k) => { resK['k' + k] = res[k]; });
  const hit = { winner: 'b', sets: [{ a: 2, b: 4 }], id: 'm-p3', outcome: 'normal' };
  const vDone = D.bracketView(lines8, resK, (key, a, b) => (key === 'kp3' && a.name === 'Carl' && b.name === 'Eve' ? hit : null), 'k', { third: true });
  assert.strictEqual(vDone.third.key, 'kp3');
  assert.strictEqual(vDone.third.recordId, 'm-p3');
  assert.strictEqual(vDone.third.a.lose, true);
  assert.strictEqual(vDone.third.b.win, true);

  // 4 强有轮空：4 签只有 3 人（含 1 个轮空），third 必须为 null
  const lines4Bye = [{ name: 'Alice' }, { bye: true }, { name: 'Bob' }, { name: 'Carl' }];
  assert.strictEqual(D.bracketView(lines4Bye, {}, null, '', { third: true }).third, null);
  // 8 签只有 3 人（首轮两场双轮空导致 4 强有轮空）：third 必须为 null
  const lines8Bye = [{ name: 'Alice' }, { bye: true }, { bye: true }, { bye: true }, { name: 'Bob' }, { bye: true }, { name: 'Carl' }, { bye: true }];
  assert.strictEqual(D.bracketView(lines8Bye, {}, null, '', { third: true }).third, null);
  // 2 签没有 4 强那一轮：third 为 null
  assert.strictEqual(D.bracketView([{ name: 'Alice' }, { name: 'Bob' }], {}, null, '', { third: true }).third, null);
});

test('E.scheduleOf：8 签单淘汰共 8 场、三四名在 4 强后最后一轮前；循环＋淘汰多 kp3；旧活动与 2 签不变', () => {
  const lines8 = NAMES.map((name) => ({ name }));
  const dNew = { _id: 'd1', mode: 'bracket', size: 8, status: 'drawn', thirdPlace: true, entrants: NAMES, lines: lines8 };
  const sch = E.scheduleOf(dNew, []);
  assert.strictEqual(sch.length, 8);
  assert.deepStrictEqual(sch.map((x) => x.key), ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1', 'p3', '2-0']);
  assert.strictEqual(sch[6].stage, '第 3、4 名');
  assert.strictEqual(sch[7].stage, '最后一轮');

  // 没有 thirdPlace 的旧活动场次数不变
  const dOld = { _id: 'd2', mode: 'bracket', size: 8, status: 'drawn', entrants: NAMES, lines: lines8 };
  assert.strictEqual(E.scheduleOf(dOld, []).length, 7);
  assert.ok(!E.scheduleOf(dOld, []).some((x) => x.key === 'p3'));

  // 循环＋淘汰（2 组各前 2 名 → 淘汰 4 签）：多一场 kp3，在 4 强后最后一轮前
  const groups2 = [
    { name: 'A 组', members: [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Carl' }] },
    { name: 'B 组', members: [{ name: 'Dora' }, { name: 'Eve' }, { name: 'Fay' }] },
  ];
  const dGk = { _id: 'gk1', mode: 'groups_ko', groupCount: 2, advance: 2, status: 'drawn', thirdPlace: true, entrants: NAMES.slice(0, 6), groups: groups2 };
  const koKeys = E.scheduleOf(dGk, []).filter((x) => x.key[0] === 'k').map((x) => [x.key, x.stage]);
  assert.deepStrictEqual(koKeys, [
    ['k0-0', '单淘汰 · 4 强'],
    ['k0-1', '单淘汰 · 4 强'],
    ['kp3', '单淘汰 · 第 3、4 名'],
    ['k1-0', '单淘汰 · 最后一轮'],
  ]);

  // 淘汰签数只有 2（2 组各出 1 名）：不生成三四名
  const dGk2 = { _id: 'gk2', mode: 'groups_ko', groupCount: 2, advance: 1, status: 'drawn', thirdPlace: true, entrants: NAMES.slice(0, 6), groups: groups2 };
  assert.deepStrictEqual(E.scheduleOf(dGk2, []).filter((x) => x.key[0] === 'k').map((x) => x.key), ['k0-0']);
});

test('E.ruleFor：p3 / kp3 沿用 4 强规则（含单独设置 rules.rounds[4]），stage 为「单淘汰 · 三四名」', () => {
  const base = { mode: 'bracket', size: 8, type: 'single', rules: { group: { setGames: 4, noAd: true, bestOf: 1 }, ko: { setGames: 4, noAd: true, bestOf: 1 }, rounds: { 2: { setGames: 6, noAd: false, bestOf: 3 } } } };
  const r1 = E.ruleFor(base, 'p3');
  assert.deepStrictEqual([r1.setGames, r1.noAd, r1.bestOf, r1.custom, r1.stage], [4, true, 1, false, '单淘汰 · 第 3、4 名']);

  // 单独设置 4 强规则：p3 / kp3 跟着走
  const custom4 = Object.assign({}, base, {
    mode: 'groups_ko', groupCount: 2, advance: 2,
    rules: {
      group: { setGames: 4, noAd: true, bestOf: 1 },
      ko: { setGames: 4, noAd: true, bestOf: 1 },
      rounds: { 4: { setGames: 6, noAd: false, bestOf: 1 }, 2: { setGames: 6, noAd: false, bestOf: 3 } },
    },
  });
  const r2 = E.ruleFor(custom4, 'kp3');
  const rSemi = E.ruleFor(custom4, 'k0-0');
  assert.deepStrictEqual([r2.setGames, r2.noAd, r2.bestOf, r2.custom, r2.stage], [rSemi.setGames, rSemi.noAd, rSemi.bestOf, true, '单淘汰 · 第 3、4 名']);
  assert.deepStrictEqual([r2.setGames, r2.noAd, r2.bestOf], [6, false, 1]);
});

test('云端完整流程（8 签单淘汰）：generateDraw 写 thirdPlace、全部录分、不算最后一轮、计入正式战绩与水平分', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  const rawDraw = env.coll('draws')[id];
  assert.strictEqual(rawDraw.thirdPlace, true);
  assert.strictEqual(E.publicDraw(rawDraw).thirdPlace, true);

  // 单场安排支持 p3
  const slotRes = ok(await asAdmin(env, 'setFixtureSlot', { drawId: id, key: 'p3', slot: { date: DAY, time: '16:30', court: '2 号场' } }));
  assert.strictEqual(slotRes.slot.court, '2 号场');

  // 打完 8 强和 4 强（每次 A 胜：0-0 Alice、0-1 Carl、0-2 Eve、0-3 Gus；1-0 Alice、1-1 Eve）
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  const p3 = schOf(env, id).find((x) => x.key === 'p3');
  assert.ok(p3 && p3.ready && !p3.done);
  assert.deepStrictEqual([p3.a, p3.b, p3.stage, p3.slot.court], ['Carl', 'Gus', '第 3、4 名', '2 号场']);

  // 「我的下一场」：4 强落败的 Carl 在三四名没打前，下一场指向 p3
  const nx = NX.nextMatch([drawDoc(env, id)], drawMatches(env, id), 'carl', [], DAY);
  assert.ok(nx && nx.key === 'p3' && nx.stage === '第 3、4 名' && nx.opponent === 'Gus' && nx.court === '2 号场');

  // 打完最后一轮（2-0 Alice 胜 Eve）和三四名（p3 Carl 胜 Gus，由参赛者 Carl 自己录分）
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '2-0', date: DAY, sets: [{ a: 4, b: 2 }] }));
  const p3Saved = ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: 'p3', date: DAY, sets: [{ a: 4, b: 2 }] }));

  // 管理员更正三四名比分与撤销后再重录同样生效（发起人撤销已锁定比分须带固定原因）
  ok(await asAdmin(env, 'adminFixScore', { matchId: p3Saved.matchId, sets: [{ a: 4, b: 1 }] }));
  assert.strictEqual(schOf(env, id).find((x) => x.key === 'p3').sets[0].b, 1);
  assert.strictEqual(ok(await asAdmin(env, 'revokeMatch', { matchId: p3Saved.matchId })).needReason, true);
  ok(await asAdmin(env, 'revokeMatch', { matchId: p3Saved.matchId, reason: '比分录错了' }));
  assert.strictEqual(schOf(env, id).find((x) => x.key === 'p3').done, false);
  ok(await env.call('carl', 'recordEventMatch', { drawId: id, key: 'p3', date: DAY, sets: [{ a: 4, b: 2 }] }));

  const prog = E.progressOf(drawDoc(env, id), drawMatches(env, id));
  assert.deepStrictEqual(prog, { done: 8, total: 8, champion: 'Alice', thirdPending: false });

  // 正式战绩、生涯冠军与水平分校验
  const players = Object.values(env.coll('players')).map((p) => ({ uid: p._openid, name: p.name, level: p.level, gender: p.gender, shown: true }));
  const ms = ID.normalizeMatches(drawMatches(env, id), players);
  const p3Rec = ms.find((m) => m.drawKey === 'p3');
  assert.ok(p3Rec);
  assert.strictEqual(p3Rec.stage, '第 3、4 名');
  assert.strictEqual(CR.isFinal(p3Rec), false, '三四名不是最后一轮');
  assert.strictEqual(CR.isFinal({ drawId: id, stage: '单淘汰 · 三四名' }), false, '循环＋淘汰的三四名也不是最后一轮');
  assert.strictEqual(CR.isFinal(ms.find((m) => m.drawKey === '2-0')), true);

  // Alice 拿冠军，Carl 赢了三四名不算冠军也不算闯到最后
  const cAlice = CR.career(ms, 'alice', 'Alice');
  const cCarl = CR.career(ms, 'carl', 'Carl');
  const cGus = CR.career(ms, 'gus', 'Gus');
  assert.deepStrictEqual([cAlice.titles.length, cAlice.finals, cAlice.played, cAlice.win], [1, 1, 3, 3]);
  assert.deepStrictEqual([cCarl.titles.length, cCarl.finals, cCarl.played, cCarl.win], [0, 0, 3, 2], 'Carl：8 强胜 + 4 强负 + 三四名胜 = 3 场 2 胜 0 冠');
  assert.deepStrictEqual([cGus.titles.length, cGus.finals, cGus.played, cGus.win], [0, 0, 3, 1], 'Gus：8 强胜 + 4 强负 + 三四名负 = 3 场 1 胜');

  // 排行榜统计和水平分同样计入三四名
  const rank = RUL.computeRank(ms, 'all');
  const rCarl = rank.find((x) => x.key === 'carl');
  const rGus = rank.find((x) => x.key === 'gus');
  assert.deepStrictEqual([rCarl.played, rCarl.win], [3, 2]);
  assert.deepStrictEqual([rGus.played, rGus.win], [3, 1]);
  const ps = S.playerStats(ms, players);
  assert.deepStrictEqual([ps.map.carl.played, ps.map.carl.win, ps.map.gus.played, ps.map.gus.win], [3, 2, 3, 1]);
  const rt = R.computeRatings(ms, R.startLevelsFrom(players));
  assert.strictEqual(rt.players.carl.played, 3);
  assert.strictEqual(rt.players.gus.played, 3);
  assert.ok(rt.explain[p3Rec._id] && rt.explain[p3Rec._id].carl && rt.explain[p3Rec._id].gus, '三四名参与水平分计算');

  // 直接选人创建的 4 签单淘汰也写 thirdPlace = true，分组循环写 false
  const directId = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '直建四强', mode: 'bracket', size: 4, date: DAY, entrants: NAMES.slice(0, 4), lines: NAMES.slice(0, 4).map((name) => ({ name })) },
  })).id;
  assert.strictEqual(env.coll('draws')[directId].thirdPlace, true);
  const groupId = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '直建循环', mode: 'groups', groupCount: 1, date: DAY, entrants: NAMES.slice(0, 4), groups: [{ name: 'A 组', members: NAMES.slice(0, 4).map((name) => ({ name })) }] },
  })).id;
  assert.strictEqual(env.coll('draws')[groupId].thirdPlace, false);
});

test('冠军已出但三四名没打：progressOf.thirdPending 为 true，活动列表 toView 和活动详情都不算已结束', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1', '2-0']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  const d = drawDoc(env, id);
  const ms = drawMatches(env, id);
  const prog = E.progressOf(d, ms);
  assert.deepStrictEqual(prog, { done: 7, total: 8, champion: 'Alice', thirdPending: true });

  // 加载真实的活动首页 pages/draw/draw.js 检查列表项状态
  let pageDef;
  loadScript('pages/draw/draw.js', {
    '../../utils/db': { cachedOpenid: () => 'carl', cachedMySignups: () => [], cachedDraws: () => [d], cachedMatches: () => ms, withoutRemoved: (x) => x, recentRemoved: () => null },
    '../../utils/alerts': { drawTagOf: () => null, version: () => 1, nextMoved: () => false, applyBadges() {} },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  }, null, { Page: (def) => { pageDef = def; } });
  const pg = Object.assign({}, pageDef, { data: plain(pageDef.data), setData(o) { Object.assign(this.data, o); } });
  pg.myId = 'carl'; pg.draws = [d]; pg.matches = ms; pg.signups = [];
  pg.render();
  assert.strictEqual(pg.data.shown[0].status.text, '进行中', '冠军已出、三四名未打时仍为进行中');
  assert.strictEqual(pg.data.shown[0].st, 'play');
  assert.strictEqual(pg.data.shown[0].sign.mine, '参加中'); // 2026-12-01 改版：「参加中」在底部头像行右边

  // 活动详情：三四名未打时 canClose 为 true、按钮为「生成对阵图」
  let dvDef;
  loadScript('pages/draw-view/draw-view.js', {
    '../../utils/db': { cachedPlayersFull: () => [] },
    '../../utils/cloud': {},
    '../../utils/pick': {},
    '../../utils/share-card': { cardInfo: () => ({}), render: async () => '' },
    '../../utils/member': { isAdminLocal: () => true },
  }, null, { Page: (def) => { dvDef = def; } });
  const dv = Object.assign({}, dvDef, { id, data: plain(dvDef.data), setData(o) { Object.assign(this.data, o); } });
  await dv.show(d, ms, { name: '管理员' }, ADMIN, null, null, { btnReady: true });
  assert.strictEqual(dv.data.canClose, true, '三四名未打完前还可以提前结束');
  assert.strictEqual(dv.data.posterBtnText, '生成对阵图');
  assert.match(dv.data.progress, /第 3、4 名待打/);

  // 打完三四名后：活动列表和详情都变为已结束
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'p3', date: DAY, sets: [{ a: 4, b: 1 }] }));
  const msDone = drawMatches(env, id);
  pg.matches = msDone;
  pg.render();
  assert.strictEqual(pg.data.shown[0].status.text, '已结束');
  assert.strictEqual(pg.data.shown[0].st, 'done');
  assert.strictEqual(pg.data.shown[0].sign.mine, '参加过');
  assert.ok(!('champion' in pg.data.shown[0]), '卡片不显示冠军（2026-12-01 用户要求）');

  await dv.show(d, msDone, { name: '管理员' }, ADMIN, null, null, { btnReady: true });
  assert.strictEqual(dv.data.canClose, false);
  assert.strictEqual(dv.data.posterBtnText, '生成战果图');
  assert.strictEqual(dv.data.progress, '冠军：Alice');
});
test('活动首页卡片：对阵已出、还没到开始时间、一场没录的写「未开始」；到点或录过一场写「进行中」；没填开始时间按当天零点（2026-12-03 用户要求）', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  let pageDef;
  loadScript('pages/draw/draw.js', {
    '../../utils/db': { cachedOpenid: () => 'carl', cachedMySignups: () => [], cachedDraws: () => [], cachedMatches: () => [], withoutRemoved: (x) => x, recentRemoved: () => null },
    '../../utils/alerts': { drawTagOf: () => null, version: () => 1, nextMoved: () => false, applyBadges() {} },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  }, null, { Page: (def) => { pageDef = def; } });
  const pg = Object.assign({}, pageDef, { data: plain(pageDef.data), setData(o) { Object.assign(this.data, o); } });
  const statusOf = (date, startTime, ms) => {
    pg.myId = 'carl'; pg.draws = [Object.assign({}, drawDoc(env, id), { date, startTime })]; pg.matches = ms; pg.signups = [];
    pg.render();
    return pg.data.shown[0].status;
  };
  const p2 = (n) => String(n).padStart(2, '0');
  const at = (ms) => { const t = new Date(Date.now() + ms); return [`${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`, `${p2(t.getHours())}:${p2(t.getMinutes())}`]; };
  { const s = statusOf('2099-12-31', '13:00', []); assert.deepStrictEqual([s.text, s.cls], ['未开始', '']); }
  assert.strictEqual(pg.data.shown[0].progressShort, '', '未开始不画「0/N 场」进度条');
  assert.strictEqual(pg.data.shown[0].st, 'play', '日期块色带照旧淡紫');
  assert.strictEqual(pg.flipAt, '2099-12-31 13:00', '记下几点变成进行中');
  assert.strictEqual(statusOf('2099-1-5', '9:30', []).text, '未开始', '月日、小时不补零的旧数据也认');
  assert.strictEqual(statusOf('2000-01-01', '13:00', []).text, '进行中', '已过开始时间');
  assert.ok(/^0\/\d+ 场$/.test(pg.data.shown[0].progressShort), '进行中照常画进度条（一场没录也画）');
  const later = at(2 * 3600e3), earlier = at(-2 * 3600e3);
  if (later[0] === earlier[0]) { // 跨零点前后跑测试时跳过同一天的两条
    assert.strictEqual(statusOf(later[0], later[1], []).text, '未开始', '当天还没到开始时间');
    assert.strictEqual(statusOf(earlier[0], earlier[1], []).text, '进行中', '当天过了开始时间');
    assert.strictEqual(pg.flipAt, '', '没有未开始的就不记');
  }
  assert.strictEqual(statusOf(at(0)[0], '', []).text, '进行中', '没填开始时间：当天就算进行中');
  assert.strictEqual(statusOf('2099-12-31', '', []).text, '未开始');
  assert.strictEqual(statusOf('', '13:00', []).text, '进行中', '没有日期的照旧');
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '0-0', date: DAY, sets: [{ a: 4, b: 1 }] }));
  assert.strictEqual(statusOf('2099-12-31', '13:00', drawMatches(env, id)).text, '进行中', '提前录了一场就算进行中');
  assert.ok(/^1\/\d+ 场$/.test(pg.data.shown[0].progressShort), '录了第一场：进度条出现');
  // 切回首页时过了开始时间就重画（数据没变也重画）
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'pages/draw/draw.js'), 'utf8');
  assert.ok(/this\.flipAt && nowKey\(\) >= this\.flipAt/.test(src));
});

test('改 4 强比分（换胜者）：三四名已录分时云端要求确认影响，清单包含 p3', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1', 'p3']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  // 改 1-0（原来 Alice 胜 Carl → 改成 Carl 胜 Alice），三四名对阵变成 Alice vs Gus
  const r1 = ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '1-0', date: DAY, sets: [{ a: 1, b: 4 }] }));
  assert.strictEqual(r1.needConfirm, true);
  assert.ok(r1.impact.some((x) => x.key === 'p3' && x.stage === '第 3、4 名'), JSON.stringify(r1.impact));

  // 确认影响后执行：旧 p3 被作废，新对阵 Alice vs Gus 可重新录分
  const r2 = ok(await asAdmin(env, 'recordEventMatch', {
    drawId: id, key: '1-0', date: DAY, sets: [{ a: 1, b: 4 }], confirmImpact: true, reason: '比分录反了',
  }));
  assert.ok(r2.voided.some((x) => x.drawKey === 'p3'));
  const p3New = schOf(env, id).find((x) => x.key === 'p3');
  assert.deepStrictEqual([p3New.a, p3New.b, p3New.done, p3New.ready], ['Alice', 'Gus', false, true]);
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'p3', date: DAY, sets: [{ a: 4, b: 2 }] }));
  assert.strictEqual(schOf(env, id).find((x) => x.key === 'p3').winner, 'a');
});

test('4 强负者淘汰阶段退赛：三四名自动判对手弃权胜（虚拟结果），活动可全部完赛，withdrawView 文案正确', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  // 打完 8 强和第一场 4 强（1-0 Alice 胜 Carl，Carl 进入三四名）
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  // 输掉 4 强的 Carl 申请退赛 → 发起人按 ko 阶段审批
  const req = ok(await env.call('carl', 'requestWithdraw', { drawId: id, reason: '身体不适' }));
  const wd = ok(await asAdmin(env, 'handleWithdraw', { drawId: id, requestId: req.requestId, approve: true, reason: '身体不适' }));
  assert.strictEqual(wd.stage, 'ko');

  // 另一场 4 强（1-1 Eve 胜 Gus）和最后一轮（2-0 Alice 胜 Eve）打完
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '1-1', date: DAY, sets: [{ a: 4, b: 1 }] }));
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '2-0', date: DAY, sets: [{ a: 4, b: 2 }] }));

  // 三四名对手确定后自动判 Gus 弃权胜（虚拟结果），活动全部完赛
  const d = drawDoc(env, id);
  const ms = drawMatches(env, id);
  const sch = E.scheduleOf(d, ms);
  const p3 = sch.find((x) => x.key === 'p3');
  assert.deepStrictEqual([p3.a, p3.b, p3.done, p3.winner, p3.outcome, p3.virtual], ['Carl', 'Gus', true, 'b', 'walkover', true]);
  assert.deepStrictEqual(E.progressOf(d, ms), { done: 8, total: 8, champion: 'Alice', thirdPending: false });

  // withdrawView 对三四名弃权的说明合理且不含禁用词
  const wv = WV.withdrawView(E.publicDraw(d), sch, () => false);
  const row = wv.rows.find((x) => x.key === 'p3');
  assert.ok(row);
  assert.strictEqual(row.status, 'Carl 退赛，判弃权');
  assert.strictEqual(row.impact, 'Carl 弃权，Gus 获得第 3 名');
  assert.ok(!/最后一轮|季军|决赛|半决赛/.test(row.impact));
});

test('LULU 积分活动（现行周赛 8 签）：三四名未打时 fresh.done === false，打完后四强仍是两 4 强负者各得 6 分', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env, { cup: { kind: 'weekly', pointGroup: 'open', scoreVersion: C.SCORE_VERSION } });
  // 打完除 p3 外的全部 7 场（冠军 Alice、亚军 Eve）
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1', '2-0']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  const fBefore = ok(await asAdmin(env, 'cupFromDraw', { drawId: id })).fresh;
  assert.strictEqual(fBefore.done, false, '三四名没打完时不能结算');

  // 打完三四名（Carl 胜 Gus）
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'p3', date: DAY, sets: [{ a: 4, b: 2 }] }));
  const fAfter = ok(await asAdmin(env, 'cupFromDraw', { drawId: id })).fresh;
  assert.strictEqual(fAfter.done, true);
  assert.deepStrictEqual(fAfter.places.champion, ['alice']);
  assert.deepStrictEqual(fAfter.places.runnerUp, ['eve']);
  assert.deepStrictEqual(fAfter.places.semis.map((x) => x[0]).sort(), ['carl', 'gus']);

  const saved = ok(await asAdmin(env, 'cupSave', {
    key: 'cIgnored99', drawId: id, publish: true,
    stop: { date: fAfter.date, kind: fAfter.kind, format: fAfter.format, places: fAfter.places },
  }));
  const semis = saved.stop.results.filter((r) => r.tier === 'semi');
  assert.strictEqual(semis.length, 2);
  assert.deepStrictEqual(semis.map((r) => r.base), [6, 6], '第 3、4 名都是四强 6 分');
});

test('循环＋淘汰关键路径：2 组各前 2 名生成 kp3 并可录分；2 组各 1 名不生成三四名', async () => {
  const env = setup();
  const id = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '周日循环加淘汰', mode: 'groups_ko', groupCount: 2, advance: 2, date: DAY },
  })).id;
  for (const n of NAMES) ok(await env.call(uidOf(n), 'signUp', { drawId: id }));
  const d = env.coll('draws')[id];
  const groups = [
    { name: 'A 组', members: NAMES.slice(0, 4).map((name) => ({ name })) },
    { name: 'B 组', members: NAMES.slice(4, 8).map((name) => ({ name })) },
  ];
  const uidMap = {};
  NAMES.forEach((n) => { uidMap[n] = uidOf(n); });
  ok(await asAdmin(env, 'generateDraw', {
    drawId: id, draw: { entrants: NAMES, groups, uidOf: uidMap, settingsVersion: d.settingsVersion || 0, rosterVersion: d.rosterVersion || 0 },
  }));
  assert.strictEqual(env.coll('draws')[id].thirdPlace, true);

  // 打完所有小组赛
  for (const x of schOf(env, id).filter((y) => y.key[0] === 'g')) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, date: DAY, sets: [x.a < x.b ? { a: 4, b: 1 } : { a: 1, b: 4 }] }));
  }
  // 打完淘汰两场 4 强（k0-0、k0-1）
  for (const key of ['k0-0', 'k0-1']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  const kp3 = schOf(env, id).find((x) => x.key === 'kp3');
  assert.ok(kp3 && kp3.ready && !kp3.done);
  assert.strictEqual(kp3.stage, '单淘汰 · 第 3、4 名');
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'kp3', date: DAY, sets: [{ a: 4, b: 3, tbA: 7, tbB: 4 }] }));
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'k1-0', date: DAY, sets: [{ a: 4, b: 2 }] }));
  const prog = E.progressOf(drawDoc(env, id), drawMatches(env, id));
  assert.strictEqual(prog.done, prog.total);
  assert.strictEqual(prog.thirdPending, false);
  assert.ok(prog.champion);

  // 2 组各 1 名（淘汰签数 2）：thirdPlace 为 false，没有 kp3
  const id2 = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '两组前一名', mode: 'groups_ko', groupCount: 2, advance: 1, date: DAY },
  })).id;
  for (const n of NAMES.slice(0, 4)) ok(await env.call(uidOf(n), 'signUp', { drawId: id2 }));
  const d2 = env.coll('draws')[id2];
  ok(await asAdmin(env, 'generateDraw', {
    drawId: id2,
    draw: {
      entrants: NAMES.slice(0, 4),
      groups: [
        { name: 'A 组', members: [{ name: 'Alice' }, { name: 'Bob' }] },
        { name: 'B 组', members: [{ name: 'Carl' }, { name: 'Dora' }] },
      ],
      settingsVersion: d2.settingsVersion || 0, rosterVersion: d2.rosterVersion || 0,
    },
  }));
  assert.strictEqual(env.coll('draws')[id2].thirdPlace, false);
  assert.ok(!schOf(env, id2).some((x) => x.key === 'kp3'));
});

test('对阵表组件与长图导出：显示三四名、第 3/4 名标签、授权换名、高度计算准确且不含「季军」', () => {
  // 1. draw-board 组件
  let compDef;
  loadScript('components/draw-board/draw-board.js', {}, null, { Component: (def) => { compDef = def; } });
  const events = [];
  const comp = Object.assign({
    data: Object.assign(plain(compDef.data), { editable: true }),
    setData(o) { Object.assign(this.data, o); },
    triggerEvent(name, detail) { events.push({ name, detail }); },
  }, compDef.methods);

  const d4 = {
    _id: 'bd1', title: '四强对阵', mode: 'bracket', size: 4, status: 'drawn', thirdPlace: true, date: DAY,
    entrants: ['小雨', '阿哲', '林晨', '大维'],
    lines: [{ name: '小雨' }, { name: '阿哲' }, { name: '林晨' }, { name: '大维' }],
    uidOf: { 小雨: 'u1', 阿哲: 'u2', 林晨: 'u3', 大维: 'u4' },
  };
  const mSemi = [
    { _id: 'm1', drawId: 'bd1', drawKey: '0-0', ea: '小雨', eb: '阿哲', winner: 'a', sets: [{ a: 4, b: 1 }], outcome: 'normal' },
    { _id: 'm2', drawId: 'bd1', drawKey: '0-1', ea: '林晨', eb: '大维', winner: 'a', sets: [{ a: 4, b: 2 }], outcome: 'normal' },
    { _id: 'm3', drawId: 'bd1', drawKey: '1-0', ea: '小雨', eb: '林晨', winner: 'a', sets: [{ a: 4, b: 1 }], outcome: 'normal' },
  ];
  const obs = compDef.observers['draw, matches, me, genders'];
  obs.call(comp, d4, mSemi, '阿哲');
  assert.ok(comp.data.third && comp.data.third.key === 'p3' && comp.data.third.ready && !comp.data.third.done);
  assert.deepStrictEqual([comp.data.third.a.name, comp.data.third.b.name, comp.data.third.a.mine], ['阿哲', '大维', true]);
  comp.tapThird();
  assert.deepStrictEqual(plain(events), [{ name: 'open', detail: { key: 'p3', ready: true } }]);

  const mAll = mSemi.concat([{ _id: 'm4', drawId: 'bd1', drawKey: 'p3', ea: '阿哲', eb: '大维', winner: 'b', sets: [{ a: 2, b: 4 }], outcome: 'normal' }]);
  obs.call(comp, d4, mAll, '阿哲');
  assert.deepStrictEqual([comp.data.third.done, comp.data.third.a.rankTag, comp.data.third.b.rankTag], [true, '第 4 名', '第 3 名']);

  // 旧活动无 thirdPlace：comp.data.third 为 null
  obs.call(comp, Object.assign({}, d4, { thirdPlace: false }), mAll, '');
  assert.strictEqual(comp.data.third, null);

  // 2. 长图导出 draw-poster.js：状态、高度、授权换名、isFinal 不被干扰、绘制无报错
  const modPending = DP.buildModel(d4, mSemi);
  assert.strictEqual(modPending.statusText, '进行中 · 3/4 场', '冠军已出但三四名没打完不算最终战果');
  assert.strictEqual(modPending.statusLime, false);

  const profiles = { u1: { shown: true, shownVer: 2 }, u2: { shown: false, shownVer: 0 }, u3: { shown: true, shownVer: 2 }, u4: { shown: true, shownVer: 2 } };
  const mask = Mask.masker(d4.entrants.map((n) => ({ id: n, uid: d4.uidOf[n], name: n })), profiles, 'u1');
  const modDone = DP.buildModel(d4, mAll, { nameOf: mask });
  const modOld = DP.buildModel(Object.assign({}, d4, { thirdPlace: false }), mSemi, { nameOf: mask });
  assert.deepStrictEqual([modDone.statusText, modDone.statusLime, modDone.rounds.length], ['最终战果', true, 2]);
  assert.strictEqual(modDone.third.aName, '球友', '没同意授权的人在三四名里同样换成「球友」');
  assert.strictEqual(modDone.third.bName, '大维');
  assert.deepStrictEqual([modDone.third.rankA, modDone.third.rankB], ['第 4 名', '第 3 名']);
  assert.ok(DP.measureHeight(modDone) > DP.measureHeight(modOld) + 150, '带三四名时画布高度计入三四名');

  const texts = [];
  const noop = () => {};
  const ctx = {
    createLinearGradient: () => ({ addColorStop: noop }),
    fillRect: noop, strokeRect: noop, clearRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop,
    fill: noop, stroke: noop, save: noop, restore: noop, clip: noop,
    measureText: (s) => ({ width: String(s || '').length * 14 }),
    fillText: (s) => texts.push(String(s || '')),
  };
  DP.paint(ctx, modDone, DAY);
  assert.ok(texts.includes('第 3、4 名') && texts.includes('第 3 名') && texts.includes('第 4 名') && texts.includes('球友'));
  assert.ok(!texts.includes('阿哲'), '没授权的真名不出现在画布文字里');
  assert.ok(!texts.some((t) => /季军|决赛|半决赛|淘汰赛|小组赛|赛事/.test(t)), '海报无禁词');

  // 界面代码检查：不得出现「季军」
  for (const f of ['utils/draw.js', 'utils/event.js', 'utils/withdraw-view.js', 'components/draw-board/draw-board.js', 'components/draw-board/draw-board.wxml', 'pkg-tools/utils/draw-poster.js', 'pages/draw/draw.js', 'pages/draw-view/draw-view.js']) {
    assert.ok(!/季军/.test(read(f)), f + ' 不能出现「季军」');
  }
});

module.exports = T;

test('E.rulesSummary：单独设置过、规则一样的相邻轮次合成一行；每一轮都单独设过时不加粗（2026-12-03 排版）', () => {
  const g = { setGames: 4, noAd: true, bestOf: 1 }, ko = { setGames: 6, noAd: true, bestOf: 1 };
  const same = { setGames: 4, noAd: false, bestOf: 1 }, fin = { setGames: 6, noAd: false, bestOf: 1 };
  const all = { mode: 'bracket', size: 8, type: 'single', rules: { group: g, ko, rounds: { 8: same, 4: same, 2: fin } } };
  const a = E.rulesSummary(all);
  assert.deepStrictEqual(a.map((x) => x.stage), ['8 强、4 强', '最后一轮']);
  assert.ok(a.every((x) => !x.hl), '没有默认规则那一行可对比，不加粗');
  const part = { mode: 'bracket', size: 8, type: 'single', rules: { group: g, ko, rounds: { 2: fin } } };
  const b = E.rulesSummary(part);
  assert.deepStrictEqual(b.map((x) => [x.stage, !!x.hl]), [['单淘汰（8 强、4 强）', false], ['最后一轮', true]]);
  const gap = { mode: 'bracket', size: 8, type: 'single', rules: { group: g, ko, rounds: { 8: same, 2: same } } };
  assert.deepStrictEqual(E.rulesSummary(gap).map((x) => x.stage), ['单淘汰（4 强）', '8 强、最后一轮'], '不相邻但一样的也合成一行（中间那轮在上面默认规则里）');
});

test('界面写「第 3、4 名」不写「三四名」（2026-12-03 用户要求）：旧记录存的阶段名经 E.stageText 换掉', () => {
  assert.strictEqual(E.stageText('单淘汰 · 三四名'), '单淘汰 · 第 3、4 名');
  assert.strictEqual(E.stageText('淘汰赛 · 三四名'), '单淘汰 · 第 3、4 名');
  const fs = require('fs'), path = require('path');
  const strip = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ['components/draw-board/draw-board.wxml', 'pages/draw-view/draw-view.js', 'pkg-tools/utils/draw-poster.js', 'utils/draw.js'].forEach((f) => {
    assert.ok(!/三四名/.test(strip(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))), f);
  });
  const ev = strip(fs.readFileSync(path.join(__dirname, '..', 'utils/event.js'), 'utf8'));
  assert.deepStrictEqual(ev.match(/三四名/g), ['三四名'], 'event.js 只在 stageText 的替换规则里出现');
});
