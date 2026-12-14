// 淘汰阶段三四名（2026-11-29 用户要求；2026-12-06 起新对阵不再生成，旧活动只有打过的才显示、计入，见 E.thirdOn）：D.bracketView、E.scheduleOf/ruleFor/progressOf/impactOf、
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

// 旧活动打过的第 3、4 名：2026-12-06 起录分入口没了（没打的不显示），测试直接放一条和 recordEventMatch 写的一样的比分
function legacyP3(env, id, a, b, sets, key) {
  key = key || 'p3';
  const d = env.coll('draws')[id];
  d.thirdPlace = true;
  const w = sets[0].a > sets[0].b ? 'a' : 'b';
  const _id = 'ev_' + key + '_' + id;
  env.put('matches', {
    _id, type: 'single', a: [a], b: [b], aIds: [uidOf(a)], bIds: [uidOf(b)], drawId: id, drawKey: key, ea: a, eb: b, drawTitle: d.title,
    stage: key === 'kp3' ? '单淘汰 · 第 3、4 名' : '第 3、4 名', date: DAY, bestOf: 1, setGames: 4, noAd: true, sets, winner: w,
    setsWon: { a: w === 'a' ? 1 : 0, b: w === 'b' ? 1 : 0 }, outcome: 'normal', recordedBy: ADMIN, rev: 1, createdAt: Date.now(),
  });
  return _id;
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

test('E.scheduleOf：旧活动带第 3、4 名的，没打不显示；打过的在 4 强后最后一轮前；循环＋淘汰的 kp3 一样；2 签不变', () => {
  const lines8 = NAMES.map((name) => ({ name }));
  const dNew = { _id: 'd1', mode: 'bracket', size: 8, status: 'drawn', thirdPlace: true, entrants: NAMES, lines: lines8 };
  assert.deepStrictEqual(E.scheduleOf(dNew, []).map((x) => x.key), ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1', '2-0'], '没打：不显示、不算待赛（2026-12-06）');
  const rec = (id, key) => ({ _id: 'r' + key, drawId: id, drawKey: key, ea: 'x', eb: 'y', winner: 'a', sets: [{ a: 4, b: 1 }], outcome: 'normal' });
  const sch = E.scheduleOf(dNew, [rec('d1', 'p3')]);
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
  assert.ok(!E.scheduleOf(dGk, []).some((x) => x.key === 'kp3'));
  const koKeys = E.scheduleOf(dGk, [rec('gk1', 'kp3')]).filter((x) => x.key[0] === 'k').map((x) => [x.key, x.stage]);
  assert.deepStrictEqual(koKeys, [
    ['k0-0', '单淘汰 · 4 强'],
    ['k0-1', '单淘汰 · 4 强'],
    ['kp3', '单淘汰 · 第 3、4 名'],
    ['k1-0', '单淘汰 · 最后一轮'],
  ]);

  // 淘汰签数只有 2（2 组各出 1 名）：不生成三四名
  const dGk2 = { _id: 'gk2', mode: 'groups_ko', groupCount: 2, advance: 1, status: 'drawn', thirdPlace: true, entrants: NAMES.slice(0, 6), groups: groups2 };
  assert.deepStrictEqual(E.scheduleOf(dGk2, [rec('gk2', 'kp3')]).filter((x) => x.key[0] === 'k').map((x) => x.key), ['k0-0']);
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

test('新对阵不再有第 3、4 名（2026-12-06）：generateDraw / createDraw 不写 thirdPlace，冠军决出就打完；旧活动打过的第 3、4 名照常计入正式战绩与水平分', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  assert.ok(!env.coll('draws')[id].thirdPlace);
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  assert.ok(!schOf(env, id).some((x) => x.key === 'p3'));
  const r = await asAdmin(env, 'recordEventMatch', { drawId: id, key: 'p3', date: DAY, sets: [{ a: 4, b: 1 }] });
  assert.strictEqual(r.ok, false, '没有这一场，不能录');
  // 「我的下一场」：4 强落败的 Carl 没有下一场
  assert.strictEqual(NX.nextMatch([drawDoc(env, id)], drawMatches(env, id), 'carl', [], DAY), null);
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '2-0', date: DAY, sets: [{ a: 4, b: 2 }] }));
  assert.deepStrictEqual(E.progressOf(drawDoc(env, id), drawMatches(env, id)), { done: 7, total: 7, champion: 'Alice', thirdPending: false });
  const directId = ok(await asAdmin(env, 'createDraw', {
    draw: { title: '直建四强', mode: 'bracket', size: 4, date: DAY, entrants: NAMES.slice(0, 4), lines: NAMES.slice(0, 4).map((name) => ({ name })) },
  })).id;
  assert.ok(!env.coll('draws')[directId].thirdPlace);

  // 旧活动打过的第 3、4 名（Carl 胜 Gus）：显示在 4 强后，计入战绩、水平分，不算最后一轮、不算冠军
  legacyP3(env, id, 'Carl', 'Gus', [{ a: 4, b: 2 }]);
  const p3 = schOf(env, id).find((x) => x.key === 'p3');
  assert.deepStrictEqual([p3.a, p3.b, p3.done, p3.stage], ['Carl', 'Gus', true, '第 3、4 名']);
  assert.deepStrictEqual(E.progressOf(drawDoc(env, id), drawMatches(env, id)), { done: 8, total: 8, champion: 'Alice', thirdPending: false });
  const players = Object.values(env.coll('players')).map((p) => ({ uid: p._openid, name: p.name, level: p.level, gender: p.gender, shown: true }));
  const ms = ID.normalizeMatches(drawMatches(env, id), players);
  const p3Rec = ms.find((m) => m.drawKey === 'p3');
  assert.strictEqual(CR.isFinal(p3Rec), false, '三四名不是最后一轮');
  assert.strictEqual(CR.isFinal({ drawId: id, stage: '单淘汰 · 三四名' }), false, '循环＋淘汰的三四名也不是最后一轮');
  assert.strictEqual(CR.isFinal(ms.find((m) => m.drawKey === '2-0')), true);
  const cCarl = CR.career(ms, 'carl', 'Carl');
  assert.deepStrictEqual([cCarl.titles.length, cCarl.finals, cCarl.played, cCarl.win], [0, 0, 3, 2], 'Carl：8 强胜 + 4 强负 + 三四名胜');
  const rank = RUL.computeRank(ms, 'all');
  assert.deepStrictEqual([rank.find((x) => x.key === 'carl').played, rank.find((x) => x.key === 'gus').win], [3, 1]);
  const rt = R.computeRatings(ms, R.startLevelsFrom(players));
  assert.ok(rt.explain[p3Rec._id] && rt.explain[p3Rec._id].carl && rt.explain[p3Rec._id].gus, '三四名参与水平分计算');
});

test('旧活动带第 3、4 名但没打（2026-12-06）：冠军决出就算结束，活动首页卡片、活动详情都不再写「第 3、4 名待打」', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  env.coll('draws')[id].thirdPlace = true; // 旧活动
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1', '2-0']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  const d = drawDoc(env, id);
  const ms = drawMatches(env, id);
  assert.deepStrictEqual(E.progressOf(d, ms), { done: 7, total: 7, champion: 'Alice', thirdPending: false });

  let pageDef;
  loadScript('pages/draw/draw.js', {
    '../../utils/db': { cachedOpenid: () => 'carl', cachedMySignups: () => [], cachedDraws: () => [d], cachedMatches: () => ms, withoutRemoved: (x) => x, recentRemoved: () => null },
    '../../utils/alerts': { drawTagOf: () => null, version: () => 1, nextMoved: () => false, applyBadges() {} },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  }, null, { Page: (def) => { pageDef = def; } });
  const pg = Object.assign({}, pageDef, { data: plain(pageDef.data), setData(o) { Object.assign(this.data, o); } });
  pg.myId = 'carl'; pg.draws = [d]; pg.matches = ms; pg.signups = [];
  pg.render();
  assert.deepStrictEqual([pg.data.shown[0].status.text, pg.data.shown[0].st, pg.data.shown[0].sign.mine], ['已结束', 'done', '参加过']);
  assert.ok(!('champion' in pg.data.shown[0]) && !pg.data.shown[0].sign.champ, '普通活动卡片不显示冠军（2026-12-01 用户要求）');
  // LULU 积分活动：底部一行最右边加「冠军 名字」（2026-12-06 用户要求：有仪式感），左边参加的人、「参加过」照旧
  pg.draws = [Object.assign({}, d, { cup: { kind: 'weekly' } })];
  pg.render();
  assert.strictEqual(pg.data.shown[0].sign.champ, 'Alice');
  assert.ok(pg.data.shown[0].sign.used > 0, '左边照旧是参加的人');
  const dcss = require('fs').readFileSync(require('path').join(__dirname, '../pages/draw/draw.wxss'), 'utf8');
  assert.ok(/\.d-cnt \{ flex: 1; min-width: 0;/.test(dcss) && /\n\.has-champ \.d-cnt \{ flex: 1 0 auto;/.test(dcss) && /\.d-champ \{ flex: 0 1 auto; min-width: 0; margin-left: 16rpx;/.test(dcss) && !/\.d-champ \{[^}]*max-width/.test(dcss), '有冠军小块的一行放不下时先缩冠军小块，人数不被挤没；其他行照旧');
  assert.ok(/class="d-sign \{\{item\.st\}\} \{\{item\.sign\.champ \? 'has-champ' : ''\}\}"/.test(require('fs').readFileSync(require('path').join(__dirname, '../pages/draw/draw.wxml'), 'utf8')));
  assert.strictEqual(pg.data.shown[0].sign.mine, '参加过');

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
  assert.deepStrictEqual([dv.data.canClose, dv.data.posterBtnText, dv.data.progress], [false, '生成战果图', '冠军：Alice']);
  assert.ok(!/去掉第 3、4 名|toggleThird/.test(read('pages/draw-view/draw-view.wxml')), '不放「去掉第 3、4 名」按钮');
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

test('旧活动改 4 强比分（换胜者）：第 3、4 名已录分时云端要求确认影响，清单包含 p3；作废后这一场不再显示', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  legacyP3(env, id, 'Carl', 'Gus', [{ a: 4, b: 1 }]);
  // 改 1-0（原来 Alice 胜 Carl → 改成 Carl 胜 Alice），三四名对阵变成 Alice vs Gus
  const r1 = ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '1-0', date: DAY, sets: [{ a: 1, b: 4 }] }));
  assert.strictEqual(r1.needConfirm, true);
  assert.ok(r1.impact.some((x) => x.key === 'p3' && x.stage === '第 3、4 名'), JSON.stringify(r1.impact));

  // 确认影响后执行：旧 p3 被作废，新对阵 Alice vs Gus 可重新录分
  const r2 = ok(await asAdmin(env, 'recordEventMatch', {
    drawId: id, key: '1-0', date: DAY, sets: [{ a: 1, b: 4 }], confirmImpact: true, reason: '比分录反了',
  }));
  assert.ok(r2.voided.some((x) => x.drawKey === 'p3'));
  assert.ok(!schOf(env, id).some((x) => x.key === 'p3'), '旧的第 3、4 名作废后没有比分：不再显示');
});

test('4 强负者淘汰阶段退赛：没有第 3、4 名，不生成弃权场次，活动打完最后一轮就结束', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env);
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  const req = ok(await env.call('carl', 'requestWithdraw', { drawId: id, reason: '身体不适' }));
  const wd = ok(await asAdmin(env, 'handleWithdraw', { drawId: id, requestId: req.requestId, approve: true, reason: '身体不适' }));
  assert.strictEqual(wd.stage, 'ko');
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '1-1', date: DAY, sets: [{ a: 4, b: 1 }] }));
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '2-0', date: DAY, sets: [{ a: 4, b: 2 }] }));
  const d = drawDoc(env, id), ms = drawMatches(env, id), sch = E.scheduleOf(d, ms);
  assert.ok(!sch.some((x) => x.key === 'p3'));
  assert.deepStrictEqual(E.progressOf(d, ms), { done: 7, total: 7, champion: 'Alice', thirdPending: false });
  assert.ok(!WV.withdrawView(E.publicDraw(d), sch, () => false).rows.some((x) => x.key === 'p3'));
});

test('LULU 积分活动（周赛 8 签）：没有第 3、4 名，最后一轮打完就能结算，两位 4 强负者各得四强 6 分', async () => {
  const env = setup();
  const id = await createAndGenerateBracket(env, { cup: { kind: 'weekly', pointGroup: '3.0', scoreVersion: C.SCORE_VERSION } });
  for (const key of ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  assert.strictEqual(ok(await asAdmin(env, 'cupFromDraw', { drawId: id })).fresh.done, false, '最后一轮没打不能结算');
  ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: '2-0', date: DAY, sets: [{ a: 4, b: 1 }] }));
  const f = ok(await asAdmin(env, 'cupFromDraw', { drawId: id })).fresh;
  assert.deepStrictEqual([f.done, f.places.champion, f.places.runnerUp, f.places.semis.map((x) => x[0]).sort()], [true, ['alice'], ['eve'], ['carl', 'gus']]);
  const saved = ok(await asAdmin(env, 'cupSave', { key: 'cIgnored99', drawId: id, publish: true, stop: { date: f.date, kind: f.kind, format: f.format, places: f.places } }));
  assert.deepStrictEqual(saved.stop.results.filter((r) => r.tier === 'semi').map((r) => r.base), [6, 6]);
});

test('循环＋淘汰关键路径：2 组各前 2 名不再生成 kp3（2026-12-06），打完最后一轮就结束；2 组各 1 名也没有', async () => {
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
  assert.ok(!env.coll('draws')[id].thirdPlace);

  // 打完所有小组赛
  for (const x of schOf(env, id).filter((y) => y.key[0] === 'g')) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key: x.key, date: DAY, sets: [x.a < x.b ? { a: 4, b: 1 } : { a: 1, b: 4 }] }));
  }
  // 打完淘汰两场 4 强（k0-0、k0-1）
  for (const key of ['k0-0', 'k0-1']) {
    ok(await asAdmin(env, 'recordEventMatch', { drawId: id, key, date: DAY, sets: [{ a: 4, b: 1 }] }));
  }
  assert.ok(!schOf(env, id).some((x) => x.key === 'kp3'));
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
  assert.ok(!env.coll('draws')[id2].thirdPlace);
  assert.ok(!schOf(env, id2).some((x) => x.key === 'kp3'));
});

test('对阵表组件与长图导出：旧活动第 3、4 名没打不显示，打过的显示第 3/4 名标签、授权换名、高度计算准确且不含「季军」', () => {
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
  const obs = compDef.observers['draw, matches, me, genders, picks'];
  obs.call(comp, d4, mSemi, '阿哲');
  assert.strictEqual(comp.data.third, null, '没打的第 3、4 名不显示（2026-12-06）');

  const mAll = mSemi.concat([{ _id: 'm4', drawId: 'bd1', drawKey: 'p3', ea: '阿哲', eb: '大维', winner: 'b', sets: [{ a: 2, b: 4 }], outcome: 'normal' }]);
  obs.call(comp, d4, mAll, '阿哲');
  assert.deepStrictEqual([comp.data.third.done, comp.data.third.a.name, comp.data.third.a.mine, comp.data.third.a.rankTag, comp.data.third.b.rankTag], [true, '阿哲', true, '第 4 名', '第 3 名']);
  comp.tapThird();
  assert.deepStrictEqual(plain(events), [{ name: 'open', detail: { key: 'p3', ready: true } }]);

  // 旧活动无 thirdPlace：comp.data.third 为 null
  obs.call(comp, Object.assign({}, d4, { thirdPlace: false }), mAll, '');
  assert.strictEqual(comp.data.third, null);

  // 2. 长图导出 draw-poster.js：状态、高度、授权换名、isFinal 不被干扰、绘制无报错
  const modPending = DP.buildModel(d4, mSemi);
  assert.deepStrictEqual([modPending.statusText, modPending.third], ['最终战果', null], '第 3、4 名没打：冠军决出就是最终战果');

  const profiles = { u1: { shown: true, shownVer: 2 }, u2: { shown: false, shownVer: 0 }, u3: { shown: true, shownVer: 2 }, u4: { shown: true, shownVer: 2 } };
  const mask = Mask.masker(d4.entrants.map((n) => ({ id: n, uid: d4.uidOf[n], name: n })), profiles, 'u1');
  const modDone = DP.buildModel(d4, mAll, { nameOf: mask });
  const modOld = DP.buildModel(d4, mSemi, { nameOf: mask });
  assert.deepStrictEqual([modDone.statusText, modDone.statusLime, modDone.rounds.length], ['最终战果', true, 2]);
  assert.deepStrictEqual(modDone.rounds.map((r) => r.matches.map((m) => m.label)), [['第 1 场', '第 2 场'], ['']], '最后一轮只有一场：卡片标题不重复写轮次名');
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
  assert.ok(a.every((x) => !x.hl), '没有默认规则那一行可对比，不突出');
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
