// 打开就有内容（2026-11-24 用户嫌活动详情、比赛详情、活动录分页打开慢）：
//   先用本机已有的数据画出来，云端读完再更正；本机没有的（报名名单、确认 / 改分、修改记录）和要靠最新数据的按钮等读完再显示
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const E = require('../utils/event');
const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));
const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function load(file, wx, deps) {
  const filename = path.join(ROOT, file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => (deps && deps[id]) || createRequire(filename)(id), wx, Page: (d) => { def = d; }, setTimeout, clearTimeout, console,
  });
  let sets = 0;
  return Object.assign({}, def, {
    data: plain(def.data),
    setData(p) { sets++; Object.keys(p).forEach((k) => { this.data[k] = p[k]; }); },
    sets: () => sets,
  });
}
const later = () => { let ok, bad; const p = new Promise((a, b) => { ok = a; bad = b; }); return { p, ok, bad }; };
const tick = () => new Promise((r) => setTimeout(r, 0));

const signupDraw = () => ({ _id: 'd1', title: '周六约球', mode: 'groups', groupCount: 1, type: 'single', status: 'signup', date: '2026-11-29', _openid: 'boss' });
const drawnDraw = () => ({
  _id: 'd2', title: '周六单打', mode: 'bracket', size: 4, status: 'drawn', date: '2026-11-29', _openid: 'boss',
  entrants: ['小明', '阿杰', '小周', '小林'], lines: [{ name: '小明' }, { name: '阿杰' }, { name: '小周' }, { name: '小林' }],
  uidOf: { 小明: 'me', 阿杰: 'jie', 小周: 'zhou', 小林: 'lin' },
});

test('活动详情：先用活动列表的本机缓存画出标题、规则、时间地点；报名名单和报名 / 删除 / 生成对阵按钮等云端读完', async () => {
  const detail = later();
  const db = {
    peekDrawDetail: () => null, cachedDrawSignups: () => null, playersShared: async () => [], profilesOf: () => ({}),
    cachedDraws: () => [signupDraw()], cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedProfile: () => ({ name: '小明' }), cachedOpenid: () => 'me', cachedPlayersFull: () => [],
    fetchDrawDetail: () => detail.p, matchesShared: async () => [], myOpenid: async () => 'me', fetchPlayersFull: async () => [],
  };
  const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, { '../../utils/db': db, '../../utils/member': { isAdminLocal: () => true } });
  v.makeCover = () => {};
  v.onLoad({ id: 'd1' });
  assert.strictEqual(v.data.draw.title, '周六约球', '不用等云端就有标题');
  assert.strictEqual(v.data.signing, true); assert.strictEqual(v.data.ready, false);
  assert.ok(v.data.info && v.data.rulesSum.length, '时间地点、规则先显示');
  const loading = v.load();
  detail.ok({ draw: signupDraw(), profile: { name: '小明' }, signups: [{ _id: 's1', name: '小明', _openid: 'me', createdAt: 1 }] });
  await loading;
  assert.strictEqual(v.data.ready, true); assert.strictEqual(v.data.joined, true, '读完才知道已经报名');
  assert.strictEqual(v.data.signups.length, 1);
  // 页面：完全没读过名单（!ready && !signupsKnown）时先空着；有本机名单缓存（含 0 人空名单）时首帧即出不延迟
  assert.strictEqual(v.data.btnReady, true, '云端读完后 btnReady 为真');
  const xml = read('pages/draw-view/draw-view.wxml');
  assert.ok(/wx:if="\{\{!ready && !signupsKnown && !signups.length\}\}" class="muted muted-ph"><\/view>/.test(xml), '没名单缓存时先空着并预留行高');
  assert.ok(/wx:elif="\{\{\(ready \|\| signupsKnown\) && !signups.length\}\}" class="muted">还没有人报名/.test(xml), '有缓存或读完后立即显示空名单提示');
  ['(ready || btnReady) && joined', '(ready || btnReady) && signing && !joined', 'canEdit && (ready || btnReady)', '(ready || btnReady) && canEdit', '(ready || btnReady) && canManage', '(ready || btnReady) && canEditMatchups']
    .forEach((c) => assert.ok(xml.indexOf(`wx:if="{{${c}}}"`) >= 0, c));
});

test('活动详情头卡「· 报名中」：报满了不写，第一帧就定好，不先写出来又去掉（2026-12-02 用户嫌闪一下）', async () => {
  const open = (draw, signups, detailSignups) => {
    const detail = later();
    const db = {
      peekDrawDetail: () => null, cachedDrawSignups: () => signups, playersShared: async () => [], profilesOf: () => ({}),
      cachedDraws: () => [draw], cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedProfile: () => ({ name: '小明' }), cachedOpenid: () => 'me', cachedPlayersFull: () => [],
      fetchDrawDetail: () => detail.p, matchesShared: async () => [], myOpenid: async () => 'me', fetchPlayersFull: async () => [],
    };
    const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, { '../../utils/db': db, '../../utils/member': { isAdminLocal: () => false } });
    v.makeCover = () => {};
    const seen = [];
    const set = v.setData;
    v.setData = function (p) { set.call(this, p); if (this.data.draw) seen.push(this.data.metaHide ? '' : this.data.metaSign); };
    v.onLoad({ id: 'd1' });
    const loading = v.load();
    detail.ok({ draw, profile: null, signups: detailSignups });
    return loading.then(() => seen);
  };
  const two = [{ _id: 's1', name: 'A', createdAt: 1 }, { _id: 's2', name: 'B', createdAt: 2 }];
  const capped = Object.assign(signupDraw(), { limit: 2 });
  // 只有活动列表带的 signBrief：满了第一帧就不写，读完照样不写
  let seen = await open(Object.assign({}, capped, { signBrief: { used: 2, cap: 2, waiting: 0, people: [] } }), null, two);
  assert.deepStrictEqual([...new Set(seen)], [''], '满了：从头到尾都不写报名中');
  seen = await open(Object.assign({}, capped, { signBrief: { used: 1, cap: 2, waiting: 0, people: [] } }), null, two.slice(0, 1));
  assert.deepStrictEqual([...new Set(seen)], [' · 报名中'], '没满：第一帧就写报名中');
  // 本机有上次的名单：按名单定
  seen = await open(capped, two, two);
  assert.deepStrictEqual([...new Set(seen)], ['']);
  // 什么都没有（旧云函数没 signBrief、没打开过）：先不写，读完没满再出现，不会先出来又消失
  seen = await open(capped, null, two.slice(0, 1));
  assert.strictEqual(seen[0], '', '还不知道满没满时先不写');
  assert.strictEqual(seen[seen.length - 1], ' · 报名中');
  seen = await open(capped, null, two);
  assert.deepStrictEqual([...new Set(seen)], ['']);
});

test('活动详情：本机缓存没有这个活动照常等云端；只画过缓存、云端读不到时不留着缓存的内容', async () => {
  const base = { peekDrawDetail: () => null, cachedDrawSignups: () => null, playersShared: async () => [], profilesOf: () => ({}), cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedProfile: () => null, cachedOpenid: () => '', cachedPlayersFull: () => [], matchesShared: async () => [], myOpenid: async () => '' };
  const none = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, { '../../utils/db': Object.assign({ cachedDraws: () => [] }, base), '../../utils/member': { isAdminLocal: () => false } });
  none.onLoad({ id: 'd1' });
  assert.strictEqual(none.data.draw, null);
  const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, {
    '../../utils/db': Object.assign({ cachedDraws: () => [signupDraw()], fetchDrawDetail: async () => { throw new Error('活动不存在'); } }, base),
    '../../utils/member': { isAdminLocal: () => false },
  });
  v.onLoad({ id: 'd1' });
  assert.ok(v.data.draw);
  await v.load();
  assert.strictEqual(v.data.draw, null); assert.match(v.data.error, /活动加载失败/);
});

test('活动详情：已生成对阵的活动先用本机战绩画出场次；「我的下一场」定位等找到这一场才算数', async () => {
  const detail = later();
  const db = {
    peekDrawDetail: () => null, cachedDrawSignups: () => null, playersShared: async () => [], profilesOf: () => ({}),
    cachedDraws: () => [drawnDraw()], cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedProfile: () => ({ name: '小明' }), cachedOpenid: () => 'me', cachedPlayersFull: () => [],
    fetchDrawDetail: () => detail.p, matchesShared: async () => [], myOpenid: async () => 'me',
  };
  const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {}, pageScrollTo() {} }, { '../../utils/db': db, '../../utils/member': { isAdminLocal: () => false } });
  v.makeCover = () => {}; v.loadRequests = () => {};
  v.onLoad({ id: 'd2', tab: 'schedule', key: '1-0' }); // 本机缓存里还没有第 2 轮（要等第一轮录分）
  assert.ok(v.data.schedule.length >= 2 && v.data.schedule.some((x) => x.key === '0-0' && x.mine), '场次先画出来');
  assert.strictEqual(v.data.cupBox, null); assert.strictEqual(v.data.ready, false);
  const loading = v.load();
  detail.ok({ draw: drawnDraw(), profile: { name: '小明' }, signups: [], requests: { list: [], owner: false, myEntrants: ['小明'], withdrawals: [] } });
  await loading;
  assert.strictEqual(v.data.ready, true);
  assert.strictEqual(v.data.focus, '1-0', '本机缓存时没找到不放弃，云端读完再定位');
  assert.strictEqual(v.data.canWithdraw, true, '退赛申请读完才显示');
});

test('比赛详情：只打一盘且打了抢七，不放只有一格的「第 1 盘」，抢七分数写在大比分下面；多盘照常列每盘', () => {
  const board = (sets, extra) => {
    const rec = { _id: 'm1', date: '2026-12-06', a: ['我'], b: ['对手'], aIds: ['me'], bIds: ['op'], aKeys: ['me'], bKeys: ['op'], winner: 'b', sets, type: 'single', status: 'official', ...extra };
    const p = load('pkg-manage/match/match.js', { navigateTo() {} }, {
      '../../utils/cloud': { call: () => new Promise(() => {}) },
      '../../utils/db': {
        cachedMatchesAll: () => [rec], cachedPlayersFull: () => [], fetchPlayersFull: async () => [], cachedMatches: () => [rec], cachedMatchesOrNull: () => [rec],
        cachedOpenid: () => 'me', myOpenid: () => new Promise(() => {}), matchesShared: () => new Promise(() => {}),
      },
      '../../utils/member': { knownActive: () => true, isAdminLocal: () => false },
    });
    p.onLoad({ id: 'm1' });
    return p.data.m;
  };
  const one = board([{ a: 3, b: 4, tbA: 4, tbB: 7 }]);
  // 遭遇赛轮次里已经写了单打 / 双打：下面一行不再重复；其他活动照旧写
  const dup = (stage) => board([{ a: 2, b: 4 }], { drawId: 'd1', drawTitle: '遭遇赛', stage }).dupType;
  assert.deepStrictEqual([dup('淘汰赛 · 决赛 · 双打'), dup('决赛')], [true, false]);
  assert.deepStrictEqual([one.bigA, one.bigB, one.bigLbl, one.showSets], [3, 4, '局分 · 抢七 4-7', false]);
  const plain = board([{ a: 6, b: 3 }]);
  assert.deepStrictEqual([plain.bigLbl, plain.showSets], ['', false], '普通一盘不写「局分」');
  assert.strictEqual(board([{ a: 6, b: 3 }], { outcome: 'retired' }).bigLbl, '中途退赛', '退赛照旧写明');
  const half = board([{ a: 3, b: 4, tbA: 4 }]);
  assert.deepStrictEqual([half.bigLbl, half.showSets], ['局分', true], '抢七只录了一边：照旧显示那一格');
  const two = board([{ a: 6, b: 7, tbA: 4, tbB: 7 }, { a: 3, b: 6 }]);
  assert.deepStrictEqual([two.bigLbl, two.showSets], ['盘分', true]);
});

test('比赛详情：先用本机战绩里的这一场画记分牌；确认 / 改分 / 撤销、修改记录等云端读完（不让组件自己再调一次 matchState）', async () => {
  const clock = require('./fake-clock')(); // 虚拟时间
  await clock.run(async () => {
    const st = later();
    const rec = { _id: 'm1', date: '2026-11-20', a: ['我'], b: ['对手'], aIds: ['me'], bIds: ['op'], aKeys: ['me'], bKeys: ['op'], winner: 'a', sets: [{ a: 6, b: 3 }], type: 'single', status: 'official' };
    const p = load('pkg-manage/match/match.js', { navigateTo() {} }, {
      '../../utils/cloud': { call: () => st.p },
      '../../utils/db': {
        cachedMatchesAll: () => [rec], cachedPlayersFull: () => [], fetchPlayersFull: async () => [], cachedMatches: () => [rec], cachedMatchesOrNull: () => [rec],
        cachedOpenid: () => 'me', myOpenid: async () => 'me', matchesShared: async () => [rec],
      },
      '../../utils/member': { knownActive: () => true, isAdminLocal: () => false },
    });
    p.onLoad({ id: 'm1' });
    assert.strictEqual(p.data.loading, false, '不显示「加载中…」');
    assert.strictEqual(p.data.ready, false);
    assert.deepStrictEqual([p.data.m.bigA, p.data.m.bigB, p.data.m.bigLbl, p.data.m.a[0].name], [6, 3, '', '我']);
    assert.strictEqual(p.data.m.dupType, false);
    // 「这场的水平分」也先用本机战绩算好，云端读完不再插进一张卡片（不闪）
    assert.ok(p.data.why && !p.data.why.none, '水平分说明先显示');
    const why0 = JSON.stringify(p.data.why);
    assert.strictEqual(p.data.sheen, undefined, '记分牌已去掉高光扫过，不再有 sheen 字段');
    st.ok({ match: rec, status: 'official', matchId: 'm1', changes: [{ who: '我', how: 'edit', from: '6-4', to: '6-3', at: 1 }] });
    await tick(); await tick();
    assert.strictEqual(p.data.changes.length, 1, '修改记录马上更新');
    assert.strictEqual(p.data.ready, true, '「比分状态」马上换成正式状态（记分牌不做动画了，不用等，2026-12-06）');
    assert.strictEqual(JSON.stringify(p.data.why), why0, '云端读完水平分说明不变');
    assert.strictEqual(p.data.preset.matchId, 'm1');
    const xml = read('pkg-manage/match/match.wxml');
    assert.ok(/<view wx:if="\{\{ready \|\| preset\}\}"><match-social /.test(xml) && !/\blate\b|late-in/.test(xml + read('pkg-manage/match/match.wxss')), "match-social：普通日常比赛先画预览，其他等 ready；出来时都不淡入（2026-12-06 安卓卡）");
    assert.ok(!/正在读取/.test(xml), '比赛详情读云端期间不放「正在读取」占位文字');
    // 本机没有这一场：照旧等云端（页面先空着）
    const q = load('pkg-manage/match/match.js', { navigateTo() {} }, {
      '../../utils/cloud': { call: () => new Promise(() => {}) },
      '../../utils/db': { cachedMatchesAll: () => [], cachedPlayersFull: () => [], fetchPlayersFull: async () => [], myOpenid: async () => '', matchesShared: async () => [] },
      '../../utils/member': { knownActive: () => true, isAdminLocal: () => false },
    });
    q.onLoad({ id: 'm9' });
    assert.strictEqual(q.data.loading, true); assert.strictEqual(q.data.m, null);
    assert.strictEqual(q.data.sheen, undefined, '记分牌已去掉高光扫过');
  });
});

function scorePage(peek, fresh) {
  const deps = {
    '../../utils/db': {
      peekDrawDetail: () => peek, cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedProfile: () => ({ name: '小明' }), cachedOpenid: () => 'me',
      fetchDrawDetail: () => fresh.p, matchesShared: async () => [], myOpenid: async () => 'me',
    },
    '../../utils/member': { isAdminLocal: () => false },
  };
  return load('pkg-manage/score/score.js', { setNavigationBarTitle() {} }, deps);
}

test('活动录分页：从活动详情点进来先用刚读到的活动显示；云端结果一样就不重画（不冲掉正在填的局分），变了才按最新的重画', async () => {
  const key = E.scheduleOf(drawnDraw(), [])[0].key;
  const fresh = later();
  const p = scorePage({ draw: drawnDraw(), profile: { name: '小明' }, signups: [] }, fresh);
  p.onLoad({ drawId: 'd2', key });
  assert.strictEqual(p.data.loading, false); assert.strictEqual(p.data.editing, true); assert.strictEqual(p.data.canEdit, true);
  assert.deepStrictEqual([p.data.aLabel, p.data.bLabel], ['小明', '阿杰']);
  p.setData({ init: [{ a: 3, b: 1 }] }); // 正在填
  const n = p.sets();
  fresh.ok({ draw: drawnDraw(), profile: { name: '小明' }, signups: [] });
  await tick(); await tick();
  assert.strictEqual(p.sets(), n, '一样：不重画');
  assert.deepStrictEqual(plain(p.data.init), [{ a: 3, b: 1 }]);
  // 对阵版本变了：按最新的重画
  const f2 = later();
  const q = scorePage({ draw: drawnDraw(), profile: { name: '小明' }, signups: [] }, f2);
  q.onLoad({ drawId: 'd2', key });
  q.setData({ init: [{ a: 3, b: 1 }] });
  f2.ok({ draw: Object.assign(drawnDraw(), { drawVersion: 2 }), profile: { name: '小明' }, signups: [] });
  await tick(); await tick();
  assert.deepStrictEqual(plain(q.data.init), []); assert.strictEqual(q.drawVersion, 2);
  // 没有活动详情刚读到的数据（直接打开）：照旧等云端（页面先空着）
  const r = scorePage(null, later());
  r.onLoad({ drawId: 'd2', key });
  assert.strictEqual(r.data.loading, true);
  // 本机数据里找不到这一场：不显示错误，等云端
  const s = scorePage({ draw: drawnDraw(), profile: null, signups: [] }, later());
  s.onLoad({ drawId: 'd2', key: 'x-9' });
  assert.strictEqual(s.data.error, ''); assert.strictEqual(s.data.loading, true);
});

test('活动录分页：云端读完前已经点好比分，读完要重画也不清掉、还能提交；双方换了人要重新核对', async () => {
  const key = E.scheduleOf(drawnDraw(), [])[0].key;
  const run = async (next) => {
    const fresh = later(), p = scorePage({ draw: drawnDraw(), profile: { name: '小明' }, signups: [] }, fresh);
    p.onLoad({ drawId: 'd2', key });
    p.onSets({ detail: { ok: true, winner: 'a', won: { a: 1, b: 0 }, sets: [{ a: 4, b: 1 }] } });
    p.onDate({ detail: { value: '2026-11-20' } });
    fresh.ok({ draw: next, profile: { name: '小明' }, signups: [] });
    await tick(); await tick();
    return p;
  };
  const p = await run(Object.assign(drawnDraw(), { drawVersion: 2 }));
  assert.deepStrictEqual([p.drawVersion, p.res.ok, p.data.check.ok, p.data.date], [2, true, true, '2026-11-20']);
  const d = JSON.parse(JSON.stringify(drawnDraw()).replace(/阿杰/g, '老王'));
  const q = await run(d);
  assert.deepStrictEqual([q.data.bLabel, q.res.ok, q.data.check.ok], ['老王', false, false]);
  assert.match(q.data.check.msg, /重新核对/);
});

test('活动录分页：从管理员更正页回来重读比分；正在改分时不重读；网络不好保留画面只提示', async () => {
  const key = E.scheduleOf(drawnDraw(), [])[0].key;
  const recOf = (b) => ({ _id: 'm1', drawId: 'd2', drawKey: key, ea: '小明', eb: '阿杰', a: ['小明'], b: ['阿杰'], winner: 'a', sets: [{ a: 4, b }], date: '2026-11-29', createdAt: 1 });
  let ms = [recOf(1)], reads = 0, bad = false;
  const toasts = [];
  const p = load('pkg-manage/score/score.js', { setNavigationBarTitle() {}, showToast: (o) => toasts.push(o.title) }, {
    '../../utils/db': {
      peekDrawDetail: () => null, cachedProfile: () => ({ name: '小明' }), myOpenid: async () => 'me', matchesShared: async () => ms,
      fetchDrawDetail: async () => { reads++; if (bad) throw new Error('网络异常'); return { draw: drawnDraw(), profile: { name: '小明' }, signups: [] }; },
    },
    '../../utils/member': { isAdminLocal: () => false },
  });
  const wait = async () => { for (let i = 0; i < 6; i++) await tick(); };
  p.onLoad({ drawId: 'd2', key }); p.onShow();
  await wait();
  assert.deepStrictEqual([reads, p.data.done, p.data.resultSets[0].b], [1, true, 1], '第一次打开只读一次');
  ms = [recOf(2)];
  p.onShow(); await wait();
  assert.deepStrictEqual([reads, p.data.resultSets[0].b], [2, 2]);
  bad = true;
  p.onShow(); await wait();
  assert.deepStrictEqual([p.data.error, p.data.resultSets[0].b, toasts.length], ['', 2, 1]);
  p.startEdit(); p.onShow(); await wait();
  assert.strictEqual(reads, 3, '正在改分：不重读');
});

test('活动详情 · 选搭档：选单开着时名单不换，选完按当时看到的那份取人；关掉后换上新名单', () => {
  const v = load('pages/draw-view/draw-view.js', {}, { '../../utils/db': {} });
  const pool = (...n) => n.map((name) => ({ uid: 'u' + name, name }));
  const joined = [];
  v.join = (x) => { joined.push(x && x.name); };
  v.data.partnerOpts = v.partnerOptsOf(pool('甲', '乙', '丙'));
  v.openPartner();
  assert.strictEqual(v.partnerOptsOf(pool('乙', '丙')), v.data.partnerOpts, '开着：选项不变');
  v.joinDouble({ detail: { value: '2' } });
  assert.deepStrictEqual([joined, plain(v.data.partnerOpts).slice(1)], [['乙'], ['乙', '丙']]);
  v.data.busy = true; v.openPartner(); assert.ok(!v.picking, '提交中选单打不开：不上锁'); v.data.busy = false;
  v.openPartner(); v.partnerOptsOf(pool('丙')); v.closePartner();
  v.joinDouble({ detail: { value: '1' } });
  v.joinDouble({ detail: { value: '0' } });
  assert.deepStrictEqual(joined, ['乙', '丙', null]);
  assert.ok(/disabled="\{\{busy\}\}" bindtap="openPartner" bindcancel="closePartner" bindchange="joinDouble"/.test(read('pages/draw-view/draw-view.wxml')));
});

test('内存缓存 peek / put：有效期内同步取到，过期、正在读、作废后取不到', async () => {
  const memo = require('../utils/memo');
  memo.invalidate();
  memo.put('k', memo.ANY, { a: 1 });
  assert.deepStrictEqual(memo.peek('k'), { a: 1 });
  assert.deepStrictEqual(await memo.raw('k', memo.ANY, () => { throw new Error('不该再读'); }), { a: 1 });
  memo.invalidate(['matches']);
  assert.strictEqual(memo.peek('k'), undefined, 'ANY：任何写操作都作废');
  const slow = later();
  const t = memo.raw('s', 'x', () => slow.p);
  assert.strictEqual(memo.peek('s'), undefined, '正在读');
  slow.ok(2); await t;
  assert.strictEqual(memo.peek('s'), 2);
  const real = Date.now;
  try { const t0 = real(); Date.now = () => t0 + memo.TTL_MS + 1; assert.strictEqual(memo.peek('s'), undefined, '过期'); } finally { Date.now = real; }
  memo.invalidate();
});

test('成员管理：60 秒内读到过成员列表（活动详情 / 创建页给管理员预读过）就先显示，再实时读一次更正', async () => {
  const fresh = later();
  const old = { active: [{ uid: 'a', nickname: 'Ann', gender: 'f' }], pending: [], others: [], candidates: [] };
  const v = load('pkg-manage/members/members.js', { showModal() {} }, { '../../utils/cloud': { peek: (a) => (a === 'listMembers' ? old : undefined), fresh: () => fresh.p } });
  const loading = v.load();
  assert.strictEqual(v.data.loading, false); assert.strictEqual(v.data.activeList.length, 1);
  fresh.ok({ active: old.active.concat([{ uid: 'b', nickname: 'Bob', gender: '' }]), pending: [], others: [], candidates: [] });
  await loading;
  assert.strictEqual(v.data.activeList.length, 2); assert.strictEqual(v.data.noGender, 1);
  // 没有读到过：照旧等
  const w = load('pkg-manage/members/members.js', { showModal() {} }, { '../../utils/cloud': { peek: () => undefined, fresh: () => new Promise(() => {}) } });
  w.load();
  assert.strictEqual(w.data.loading, true);
  // 显示着名单时刷新失败（审核、移除后重新读取时网络不好）：保留名单、只轻提示，不再整页退出（2026-12-07）
  const toasts = [], modals = [];
  const wxm = { showToast: (o) => toasts.push(o.title), showModal: (o) => modals.push(o.title), navigateBack() {} };
  const x = load('pkg-manage/members/members.js', wxm, { '../../utils/cloud': { peek: () => old, fresh: async () => { throw new Error('网络异常'); } } });
  await x.load();
  assert.deepStrictEqual([x.data.activeList.length, toasts, modals], [1, ['网络异常'], []]);
  // 从来没读到过（不是管理员、网络不通）：照旧提示打不开并返回
  const y = load('pkg-manage/members/members.js', wxm, { '../../utils/cloud': { peek: () => undefined, fresh: async () => { throw new Error('只有管理员可以查看'); } } });
  await y.load();
  assert.deepStrictEqual(modals, ['无法打开']);
  // 没读完就退出：读取失败也不在别的页面上弹框、多退一层
  const z = load('pkg-manage/members/members.js', wxm, { '../../utils/cloud': { peek: () => undefined, fresh: async () => { throw new Error('网络异常'); } } });
  const pending = z.load(); z.onUnload(); await pending;
  assert.deepStrictEqual(modals, ['无法打开']);
});

test('活动详情：管理员打开报名中的活动顺手预读成员列表（一次），「＋ 添加报名」直接用；读的时候按钮写「读取成员…」', async () => {
  const asked = [];
  const db = {
    peekDrawDetail: () => null, cachedDrawSignups: () => null, playersShared: async () => [], profilesOf: () => ({}),
    cachedDraws: () => [], fetchDrawDetail: async () => ({ draw: signupDraw(), profile: null, signups: [] }),
    matchesShared: async () => [], myOpenid: async () => 'me', fetchPlayersFull: async () => [], cachedMatches: () => [], cachedMatchesOrNull: () => [],
  };
  const cloud = { cached: async (a) => { asked.push(a); return { active: [] }; } };
  const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, { '../../utils/db': db, '../../utils/cloud': cloud, '../../utils/member': { isAdminLocal: () => true } });
  v.makeCover = () => {}; v.id = 'd1';
  await v.load(); await v.load();
  assert.deepStrictEqual(asked, ['listMembers', 'freeCounts'], '成员、那天方便的人各只预读一次');
  const u = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, { '../../utils/db': db, '../../utils/cloud': cloud, '../../utils/member': { isAdminLocal: () => false } });
  u.makeCover = () => {}; u.id = 'd1';
  await u.load();
  assert.strictEqual(asked.length, 2, '不是管理员不预读');
  assert.ok(read('pages/draw-view/draw-view.wxml').indexOf("{{adminBusy ? '读取成员…' : '＋ 添加报名'}}") >= 0);
  assert.ok(/cloud\.cached\('listMembers'\)/.test(read('pkg-manage/draw-new/draw-new.js')), '创建页也预读');
});

test('编辑活动信息：本机记得是管理员就先用活动详情刚读到的活动填好；云端一样不重填（不冲掉正在改的），不是管理员就收起', async () => {
  const mk = (known, member, draw) => {
    const st = later(), got = later();
    const p = load('pkg-manage/event-edit/event-edit.js', { setNavigationBarTitle() {} }, {
      '../../utils/db': { peekDrawDetail: () => ({ draw: signupDraw() }), cachedOpenid: () => 'boss', getDraw: () => got.p },
      '../../utils/member': { knownActive: () => known, isAdminLocal: () => known, status: () => st.p },
    });
    p.onLoad({ id: 'd1' });
    return { p, done: async () => { st.ok(member); got.ok(draw || signupDraw()); await tick(); await tick(); } };
  };
  const a = mk(true, { status: 'active', isAdmin: true, uid: 'boss' });
  assert.strictEqual(a.p.data.loading, false); assert.strictEqual(a.p.data.title, '周六约球');
  a.p.onTitle({ detail: { value: '周六约球（改）' } });
  await a.done();
  assert.strictEqual(a.p.data.title, '周六约球（改）', '一样：不重填');
  const b = mk(true, { status: 'active', isAdmin: false, uid: 'x' });
  await b.done();
  assert.match(b.p.data.error, /只有管理员/); assert.strictEqual(b.p.data.value, null);
  const c = mk(false, { status: 'active', isAdmin: true, uid: 'boss' });
  assert.strictEqual(c.p.data.loading, true, '本机不记得是管理员：照旧等');
  const d = mk(true, { status: 'active', isAdmin: true, uid: 'boss' }, Object.assign(signupDraw(), { title: '别人改过的名称' }));
  await d.done();
  assert.strictEqual(d.p.data.title, '别人改过的名称', '变了就按最新的重填');
});

test('修改活动规则：先用活动详情刚读到的活动填好；云端一样不重填，变了（规则版本不同）才按最新的重填', async () => {
  const mk = (fresh) => {
    const got = later();
    const draw = { _id: 'd1', title: '周六约球', mode: 'groups', groupCount: 2, type: 'single', status: 'signup', settingsVersion: 3, limit: 8 };
    const p = load('pkg-manage/draw-new/draw-new.js', { setNavigationBarTitle() {} }, { '../../utils/db': { peekDrawDetail: () => ({ draw }), getDraw: () => got.p } });
    p.drawId = 'd1'; p.selected = []; p.seeds = []; p.players = [];
    p.setData({ editingSettings: true, settingsLoading: true });
    const t = p.loadSettings();
    return { p, done: async () => { got.ok(Object.assign({}, draw, fresh)); await t; } };
  };
  const a = mk({});
  assert.deepStrictEqual([a.p.data.settingsLoading, a.p.data.mode, a.p.data.limit, a.p.settingsVersion], [false, 'groups', 8, 3]);
  a.p.setData({ limit: 12 }); // 正在改
  await a.done();
  assert.strictEqual(a.p.data.limit, 12);
  const b = mk({ settingsVersion: 4, limit: 6 });
  b.p.setData({ limit: 12 });
  await b.done();
  assert.deepStrictEqual([b.p.data.limit, b.p.settingsVersion], [6, 4]);
});

/* ---------- 活动详情秒开与去闪烁（2026-11-24） ---------- */
// 活动详情页：db 只给出用到的；cloud.call 可控
function viewPage(dbOver, opt) {
  opt = opt || {};
  const calls = [];
  const db = Object.assign({
    peekDrawDetail: () => null, cachedDrawSignups: () => null, cachedDraws: () => [], cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedPlayersFull: () => [],
    cachedProfile: () => ({ name: '小明' }), cachedOpenid: () => 'me', profilesOf: () => ({}),
    matchesShared: async () => [], playersShared: async () => [], myOpenid: async () => 'me',
  }, dbOver);
  const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {}, pageScrollTo() {}, showToast() {}, showActionSheet: (o) => o.success({ tapIndex: 0 }), showModal: (o) => o.success && o.success({ confirm: true }) }, {
    '../../utils/db': db,
    '../../utils/member': { isAdminLocal: () => opt.admin !== false },
    '../../utils/cloud': { call: (a, d) => { calls.push(a); return opt.call ? opt.call(a, d) : Promise.resolve({}); }, cached: async () => ({ active: [] }) },
  });
  const raw = v.setData;
  v.payloads = [];
  v.setData = function (p) { this.payloads.push(Object.keys(p)); return raw.call(this, p); };
  v.makeCover = () => {};
  v.calls = calls;
  return v;
}
const cupSignup = () => Object.assign(signupDraw(), { cup: { kind: 'weekly', pointGroup: 'open', scoreVersion: 2 } });
const cupDrawn = () => Object.assign(drawnDraw(), { cup: { kind: 'weekly', pointGroup: 'open', scoreVersion: 2 } });

test('积分标签不闪：报名中的积分活动第一帧（本机缓存）就能点；顶部内容一次 setData；已生成对阵的回到本页不先收起再出现', async () => {
  const detail = later();
  const v = viewPage({ cachedDraws: () => [cupSignup()], fetchDrawDetail: () => detail.p });
  const before = plain(v.data);
  v.onLoad({ id: 'd1' });
  assert.deepStrictEqual([v.data.cupTag, v.data.canEditCup, v.data.ready], ['LULU 积分 · 周赛', true, false], '本机缓存那一帧就定下来');
  const top = v.payloads.find((k) => k.includes('cupTag'));
  // 顶部内容只传和画着的不一样的字段（setChanged，2026-12-08）：没传的就是本来就对（比如 isOwner 一开始就是 false），不会晚一帧才改
  ['draw', 'canEditCup', 'isOwner', 'canEdit', 'canManage', 'info', 'rulesSum'].forEach((k) => assert.ok(top.includes(k) || JSON.stringify(before[k]) === JSON.stringify(v.data[k]), k + ' 和标签同一次 setData'));
  await v.editCupKind();
  assert.deepStrictEqual(v.calls, [], '没读完（ready 为假）点了不处理');
  detail.ok({ draw: cupSignup(), profile: { name: '小明' }, signups: [] });
  await tick(); await tick(); await tick();
  assert.strictEqual(v.data.ready, true);
  assert.ok(!v.payloads.some((k, i) => i > 0 && k.length === 1 && k[0] === 'canEditCup'), '没有单独改 canEditCup 的一帧');
  // 不是管理员：一直是不能点的标签
  const u = viewPage({ cachedDraws: () => [cupSignup()], fetchDrawDetail: () => new Promise(() => {}) }, { admin: false });
  u.onLoad({ id: 'd1' });
  assert.deepStrictEqual([u.data.cupTag, u.data.canEditCup], ['LULU 积分 · 周赛', false]);

  // 已生成对阵：canEditCup 由云端结算情况决定；回到本页（onShow → load）时保持原样，等 cupFromDraw 回来再更正
  let gate = null;
  const w = viewPage({ cachedDraws: () => [cupDrawn()], fetchDrawDetail: async () => ({ draw: cupDrawn(), profile: { name: '小明' }, signups: [], requests: { list: [], owner: false, myEntrants: [], withdrawals: [] } }) },
    { call: (a) => (a === 'cupFromDraw' ? (gate ? gate.p : Promise.resolve({ stop: null })) : Promise.resolve({})) });
  w.onLoad({ id: 'd2' });
  assert.strictEqual(w.data.canEditCup, false, '还不知道有没有结算：先按不能点');
  assert.deepStrictEqual(plain(w.data.cupBox), { note: '全部场次结束后结算', btn: '' }, '还没打完：结算卡第一帧就画出来，不等云端（12-14）');
  for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(w.data.canEditCup, true, '云端说还没结算：能点');
  gate = later();
  w.onShow(); // 紧接着 onLoad 的第一次 onShow：不重复读
  assert.strictEqual(w.calls.filter((a) => a === 'cupFromDraw').length, 1);
  w.onShow(); // 从子页面回来
  for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(w.data.canEditCup, true, '结算情况还在读：不先收起');
  gate.ok({ stop: { status: 'published' } });
  for (let i = 0; i < 4; i++) await tick();
  assert.strictEqual(w.data.canEditCup, false, '已经结算过：按云端收起');
  const css = read('pages/draw-view/draw-view.wxss');
  assert.ok(/\.h-cup \.ui-tag \{[^}]*min-height: 48rpx/.test(css), '能点、不能点的标签一样高');
});

test('报名中补选计入 LULU 积分：只开「更正类别」，不查结算、不画结算卡；已生成对阵的照常查', async () => {
  const run = async (signing) => {
    const v = viewPage({}, { call: (a) => Promise.resolve(a === 'setDrawCup' ? { cup: { kind: 'weekly', pointGroup: 'open', floorOnly: true, scoreVersion: 2 } } : { stop: null }) });
    const d = signing ? signupDraw() : drawnDraw();
    v.id = d._id; v.d = d; v.items = []; v.once = (k, fn) => fn();
    Object.assign(v.data, { ready: true, canAddCup: true, signing });
    await v.addCup();
    for (let i = 0; i < 4; i++) await tick();
    return [v.calls.filter((a) => a === 'cupFromDraw').length, v.data.canEditCup, !!v.data.cupBox];
  };
  assert.deepStrictEqual(await run(true), [0, true, false]);
  assert.deepStrictEqual(await run(false), [1, true, true]);
});

test('报名名单与报名按钮秒出：有本机名单、60 秒详情或我的报名缓存时首帧同步画出按钮（btnReady），无延迟跳动；云端读完再更正', async () => {
  const detail = later();
  const old = [{ _id: 's1', name: '小明', _openid: 'me', createdAt: 1 }, { _id: 's2', name: '阿杰', _openid: 'jie', createdAt: 2 }];
  const v = viewPage({ cachedDraws: () => [signupDraw()], cachedDrawSignups: (id) => (id === 'd1' ? old : null), fetchDrawDetail: () => detail.p });
  v.onLoad({ id: 'd1' });
  assert.deepStrictEqual([v.data.signups.length, v.data.ready, v.data.btnReady, v.data.joined], [2, false, true, true], '首帧同步出名单和按钮');
  assert.ok(/2/.test(v.data.signText), '报名情况文字也先显示');
  // 首次点进新活动（还没有名单缓存，但活动列表已缓存过我的报名）：同样首帧秒出「我要报名」等按钮
  const freshNew = viewPage({ cachedDraws: () => [signupDraw()], cachedMySignups: () => [], fetchDrawDetail: () => new Promise(() => {}) });
  freshNew.onLoad({ id: 'd1' });
  assert.deepStrictEqual([freshNew.data.ready, freshNew.data.btnReady, freshNew.data.joined], [false, true, false], '有我的报名缓存：首次打开新活动也首帧出按钮');
  // 云端读完按最新的更正（阿杰取消了）
  detail.ok({ draw: signupDraw(), profile: { name: '小明' }, signups: old.slice(0, 1) });
  for (let i = 0; i < 4; i++) await tick();
  assert.deepStrictEqual([v.data.signups.length, v.data.ready, v.data.joined], [1, true, true]);
  assert.ok(/1/.test(v.data.signText));
  // 60 秒内读过（内存里的详情）：优先用它
  const peek = { draw: signupDraw(), profile: { name: '小明' }, signups: old };
  const p = viewPage({ peekDrawDetail: () => peek, cachedDrawSignups: () => [], fetchDrawDetail: () => new Promise(() => {}) });
  p.onLoad({ id: 'd1' });
  assert.deepStrictEqual([p.data.draw.title, p.data.signups.length, p.data.ready, p.data.btnReady], ['周六约球', 2, false, true]);
  // 本机缓存记着上次就是 0 人空名单：首帧 signupsKnown 为真，空提示不延迟出现
  const z = viewPage({ cachedDraws: () => [signupDraw()], cachedDrawSignups: () => [], fetchDrawDetail: () => new Promise(() => {}) });
  z.onLoad({ id: 'd1' });
  assert.deepStrictEqual([z.data.signups.length, z.data.ready, z.data.signupsKnown, z.data.btnReady], [0, false, true, true]);
  // 本机什么报名缓存都没有：名单先空着、按钮等云端
  const q = viewPage({ cachedDraws: () => [signupDraw()], fetchDrawDetail: () => new Promise(() => {}) });
  q.onLoad({ id: 'd1' });
  assert.deepStrictEqual([q.data.signups.length, q.data.signText, q.data.signupsKnown, q.data.btnReady], [0, '', false, false]);
});

test('活动首页首帧不抖动：onLoad 用本机 cachedOpenid / cachedMySignups 立即算出「我发起 / 已报名」和我的活动数，不先画矮卡片再突然撑高', () => {
  const draws = [
    Object.assign(signupDraw(), { _id: 'd1', _openid: 'me' }),
    Object.assign(signupDraw(), { _id: 'd2', _openid: 'other' }),
  ];
  const p = load('pages/draw/draw.js', {}, {
    '../../utils/db': {
      cachedDraws: () => draws, cachedMatches: () => [], cachedMatchesOrNull: () => [],
      cachedOpenid: () => 'me', cachedMySignups: () => [{ drawId: 'd2' }],
    },
    '../../utils/member': { knownActive: () => true, isAdminLocal: () => true, isGuest: () => false },
    '../../utils/timeline': { isTimeline: () => false },
  });
  p.onLoad();
  assert.strictEqual(p.data.mineCount, 2, '首帧就算出「我的活动」数量');
  assert.deepStrictEqual(plain(p.data.shown[0].roleTags), ['我发起'], '首帧就显示「我发起」，卡片不再先矮后高');
  assert.deepStrictEqual(plain(p.data.shown[1].roleTags), ['已报名'], '首帧就显示「已报名」');
});

test('报名名单不等全部战绩：drawDetail 先回来就先用本机的比赛 / 球员画出人数和名单，共享数据回来后再更新排名', async () => {
  const ms = later(), ps = later();
  const su = [{ _id: 's1', name: '小明', _openid: 'me', createdAt: 1 }];
  const v = viewPage({
    cachedDraws: () => [], fetchDrawDetail: async () => ({ draw: signupDraw(), profile: { name: '小明' }, signups: su }),
    matchesShared: () => ms.p, playersShared: () => ps.p,
    cachedPlayersFull: () => [{ name: '小明', uid: 'me', self: true, shown: true }],
  });
  v.onLoad({ id: 'd1' });
  for (let i = 0; i < 4; i++) await tick();
  assert.deepStrictEqual([v.data.signups.length, v.data.ready, v.data.joined], [1, true, true], '全部战绩还在读，名单已经出来');
  assert.ok(/1/.test(v.data.signText));
  assert.strictEqual(v.data.signups[0].played, '暂无');
  // 全部战绩和球员回来：按最新的重算场数
  const rec = { _id: 'm1', date: '2026-11-01', a: ['小明'], b: ['阿杰'], aIds: ['me'], bIds: ['jie'], aKeys: ['me'], bKeys: ['jie'], winner: 'a', sets: [{ a: 6, b: 2 }], type: 'single' };
  ms.ok([rec]); ps.ok([{ name: '小明', uid: 'me', self: true, shown: true }, { name: '阿杰', uid: 'jie', self: true, shown: true }]);
  for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(v.data.signups[0].played, '1 场');
  assert.strictEqual(v.calls.length, 0, '没有多调云函数');
  // 本机没存过比赛（第一次打开）：名字下一行和等级先空着，不先写「还没有正式比赛」；全部战绩回来再填。
  // 全部战绩读失败时有本机缓存就照缓存写，连缓存都没有就一直空着（不把打过比赛的人写成新人）
  for (const [fail, cache, after] of [[false, null, false], [true, [], false], [true, null, true]]) {
    const ms3 = later();
    const u = viewPage({
      cachedDraws: () => [], fetchDrawDetail: async () => ({ draw: signupDraw(), profile: { name: '小明' }, signups: su }),
      matchesShared: () => ms3.p, cachedMatches: () => cache || [], cachedMatchesOrNull: () => cache,
      cachedPlayersFull: () => [{ name: '小明', uid: 'me', self: true, shown: true }],
    });
    u.onLoad({ id: 'd1' });
    for (let i = 0; i < 4; i++) await tick();
    const row = () => u.data.signups[0];
    assert.deepStrictEqual([row().meta, row().lvNum, row().statsWait], cache ? ['', '暂无', false] : ['', '', true], '战绩还在读');
    if (fail) ms3.bad(new Error('网络异常')); else ms3.ok([rec]);
    for (let i = 0; i < 6; i++) await tick();
    assert.strictEqual(row().statsWait, after, `战绩读${fail ? '失败' : '完'}、本机${cache ? '有' : '没有'}缓存`);
    if (!fail) assert.match(row().meta, / · 1 胜 0 负$/);
  }
  // 已生成对阵的活动：退赛申请随 drawDetail 回来，战绩还在读时就和 ready 一起出来；积分结算等战绩回来再查（只查一次）
  const ms2 = later();
  const w = viewPage({
    cachedDraws: () => [], matchesShared: () => ms2.p,
    fetchDrawDetail: async () => ({ draw: cupDrawn(), profile: { name: '小明' }, signups: [], requests: { list: [], owner: false, myEntrants: ['小明'], withdrawals: [] } }),
  }, { call: () => Promise.resolve({ stop: null }) });
  w.loadRequests = () => { throw new Error('不该单独读申请'); };
  w.onLoad({ id: 'd2' });
  for (let i = 0; i < 4; i++) await tick();
  assert.deepStrictEqual([w.data.ready, w.data.canWithdraw], [true, true], '战绩还在读，退赛申请已经出来');
  assert.strictEqual(w.calls.filter((a) => a === 'cupFromDraw').length, 0);
  ms2.ok([]);
  for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(w.calls.filter((a) => a === 'cupFromDraw').length, 1);
  assert.strictEqual(w.data.canWithdraw, true);
});

// 真实的 utils（db / memo / cloud / member），云函数由测试控制
function realClient(handler) {
  const storage = { member_ok_at: Date.now(), my_openid: 'me' };
  const calls = [];
  global.wx = {
    getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = plain(v); }, setStorage: ({ key, data, success }) => { storage[key] = plain(data); if (success) success(); },
    removeStorageSync: (k) => { delete storage[k]; }, getStorageInfoSync: () => ({ keys: Object.keys(storage) }), reLaunch() {}, showToast() {},
    cloud: { callFunction: async ({ data }) => { calls.push(data.action); return { result: await handler(data) }; } },
  };
  global.getCurrentPages = () => [];
  Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
  const req = (m) => require(path.join(ROOT, 'utils', m + '.js'));
  return { db: req('db'), memo: req('memo'), storage, calls };
}
test('点卡片预取活动详情：详情页第一次读取接过这个请求（只调 1 次云函数），只接一次；期间有写操作就不用', async () => {
  let n = 0;
  const c = realClient(async (d) => (d.action === 'drawDetail' ? { ok: true, draw: { _id: d.drawId, title: 'T' + (++n), status: 'signup' }, profile: null, signups: [{ _id: 's' + n }] } : { ok: true }));
  c.db.prefetchDrawDetail('d1');
  const r = await c.db.fetchDrawDetail('d1');
  assert.deepStrictEqual([r.draw.title, c.calls.filter((a) => a === 'drawDetail').length], ['T1', 1], '接过预取的请求');
  assert.strictEqual((await c.db.fetchDrawDetail('d1')).draw.title, 'T2', '只接一次：刷新照常发新请求');
  // 预取之后有写操作（缓存作废）：不用旧的
  c.db.prefetchDrawDetail('d1');
  await new Promise((res) => setTimeout(res, 0));
  c.memo.invalidate();
  assert.strictEqual((await c.db.fetchDrawDetail('d1')).draw.title, 'T4');
  // 双击卡片：同一个活动只发一次
  const before = c.calls.filter((a) => a === 'drawDetail').length;
  c.db.prefetchDrawDetail('d1'); c.db.prefetchDrawDetail('d1');
  assert.strictEqual(c.calls.filter((a) => a === 'drawDetail').length, before + 1, '连点两次只发一次');
  assert.strictEqual((await c.db.fetchDrawDetail('d1')).draw.title, 'T5');
  // 别的活动的预取不影响
  c.db.prefetchDrawDetail('d9');
  assert.strictEqual((await c.db.fetchDrawDetail('d1')).draw.title, 'T7');
  // 报名名单记在本机，最多 10 个活动
  assert.deepStrictEqual(c.db.cachedDrawSignups('d1'), [{ _id: 's7' }]);
  for (let i = 0; i < 12; i++) await c.db.fetchDrawDetail('x' + i);
  assert.strictEqual(Object.keys(c.storage.cache_draw_signups).length, 10);
  assert.ok(c.db.cachedDrawSignups('x11') && !c.db.cachedDrawSignups('x0'));
  delete global.wx;
});

// 比赛详情的「比分状态」秒出（2026-11-25 用户嫌从战绩点进日常比赛时下面那块晚出来）
function matchPage(rec, opts) {
  opts = opts || {};
  const calls = [], used = [];
  const st = later();
  const p = load('pkg-manage/match/match.js', { navigateTo() {} }, {
    '../../utils/cloud': { call: (a) => { calls.push(a); return st.p; } },
    '../../utils/db': {
      cachedMatchesAll: () => [rec], cachedPlayersFull: () => [], cachedMatches: () => [rec], cachedMatchesOrNull: () => [rec], cachedOpenid: () => opts.me || 'me',
      myOpenid: async () => opts.me || 'me', matchesShared: async () => [rec],
      playersShared: async () => { used.push('playersShared'); return []; }, fetchPlayersFull: async () => { used.push('fetchPlayersFull'); return []; },
      fetchMatchState: (id) => { calls.push('fetchMatchState:' + id); return st.p; },
    },
    '../../utils/member': { knownActive: () => true, isAdminLocal: () => !!opts.admin },
  });
  return { p, st, calls, used };
}
const dailyRec = (x) => Object.assign({ _id: 'm1', date: '2026-11-20', a: ['我'], b: ['对手'], aIds: ['me'], bIds: ['op'], aKeys: ['me'], bKeys: ['op'], winner: 'a', sets: [{ a: 6, b: 3 }], type: 'single', status: 'official', _openid: 'op' }, x || {});
const cloudState = (x) => Object.assign({ matchId: 'm1', match: dailyRec(), status: 'official', changes: [], finished: true, daily: true, confirmed: false, drawId: '', drawKey: '', outcome: 'normal', sides: { a: '', b: '录入' }, mySide: 'a', canConfirm: false, unbound: false, request: null, canRequestChange: false, canAdminFix: false }, x || {});

test('比赛详情：「比分状态」等云端读完再出来（以前的日常比赛也不按本机身份猜）；只有活动比赛的录入人有撤销提示', async () => {
  const clock = require('./fake-clock')(); // 虚拟时间
  await clock.run(async () => {
    const a = matchPage(dailyRec(), { admin: true });
    a.p.onLoad({ id: 'm1' });
    assert.ok(a.p.data.m, '记分牌照样先画');
    assert.deepStrictEqual([a.p.data.ready, a.p.data.preset, a.p.data.revocable], [false, null, false]);
    assert.deepStrictEqual(a.calls, ['fetchMatchState:m1'], '接过点卡片时预读的 matchState，不另发');
    a.st.ok(cloudState({ canAdminFix: true, canAdminRevoke: true }));
    for (let i = 0; i < 4; i++) await tick();
    assert.strictEqual(a.p.data.ready, true, '云端回来马上换（记分牌不做动画了，不用等，2026-12-06）');
    assert.deepStrictEqual([a.p.data.preset.canAdminFix, a.p.data.preset.canAdminRevoke, 'match' in a.p.data.preset], [true, true, false]);
    assert.strictEqual(a.p.data.revocable, false, '以前的日常比赛：参加者、录入人都不能撤销（只有管理员）');
    assert.deepStrictEqual(a.used, ['playersShared'], '球员用共享版（不复制）');
    // 云端读完只传变了的字段：记分牌和本机缓存画的一样就不再整块传（2026-12-05 安卓上「胜」弹出会被拖住）
    const m0 = a.p.data.m;
    a.p.onShow(); a.p.onShow();
    for (let i = 0; i < 6; i++) await tick();
    assert.strictEqual(a.p.data.m, m0, '记分牌没变：不重传');
    // 活动比赛的录入人：有撤销提示（能不能撤销由云端再校验）
    const ev = dailyRec({ drawId: 'd1', drawKey: '0-0', _openid: '', recordedBy: 'me' });
    const b = matchPage(ev);
    b.p.onLoad({ id: 'm1' });
    b.st.ok(cloudState({ match: ev, daily: false, drawId: 'd1', drawKey: '0-0' }));
    for (let i = 0; i < 4; i++) await tick();
    assert.strictEqual(b.p.data.revocable, true);
  });
});

test('比赛详情：日常、活动、待确认、弃权 / 退赛、管理员更正过的都不猜「比分状态」，等云端 ready 再出来（不淡入）', () => {
  [{}, { drawId: 'd1', drawKey: '0-0' }, { status: 'pending' }, { outcome: 'walkover' }, { outcome: 'retired' }, { walkover: true }, { lastChange: { how: 'admin' } }].forEach((x) => {
    const a = matchPage(dailyRec(x), { admin: true });
    a.p.onLoad({ id: 'm1' });
    assert.ok(a.p.data.m, '记分牌照样先画');
    assert.strictEqual(a.p.data.preset, null, JSON.stringify(x));
  });
  const xml = read('pkg-manage/match/match.wxml');
  const expr = xml.match(/<view wx:if="\{\{([^"]+)\}\}"><match-social /)[1];
  const show = new Function('ready', 'preset', 'return !!(' + expr + ')');
  assert.deepStrictEqual([show(false, null), show(true, null), show(false, { matchId: 'm1' })], [false, true, true]);
});

test('比赛详情：画过记分牌后刷新失败（网络不好）保留画面、只轻提示；比赛已被撤销才整页显示读取失败', async () => {
  const rec = dailyRec(), toasts = [];
  let state = null;
  const mk = () => load('pkg-manage/match/match.js', { navigateTo() {}, showToast: (o) => toasts.push(o.title) }, {
    '../../utils/cloud': { call: async () => { throw new Error('网络异常'); } },
    '../../utils/db': {
      cachedMatchesAll: () => [rec], cachedPlayersFull: () => [], cachedMatches: () => [rec], cachedMatchesOrNull: () => [rec], cachedOpenid: () => 'me',
      myOpenid: async () => 'me', matchesShared: async () => [rec], playersShared: async () => [],
      fetchMatchState: () => state(), getMatch: async () => { throw new Error('网络异常'); }, getVerified: async () => null,
    },
    '../../utils/member': { knownActive: () => true, isAdminLocal: () => false },
  });
  state = () => Promise.reject(new Error('网络异常')); // matchState 和分开读都失败
  const p = mk();
  p.onLoad({ id: 'm1' });
  const m0 = p.data.m;
  assert.ok(m0, '本机预览先画了记分牌');
  for (let i = 0; i < 10; i++) await tick();
  assert.deepStrictEqual([p.data.m, p.data.error, toasts], [m0, '', ['网络异常，显示的是之前读到的比分']], '保留画面，只轻提示');
  state = () => Promise.resolve(cloudState({ match: null, status: '' })); // 云端：这一场已经没有了
  const q = mk();
  q.onLoad({ id: 'm1' });
  for (let i = 0; i < 10; i++) await tick();
  assert.strictEqual(q.data.m, null);
  assert.match(q.data.error, /比赛记录不存在/);
});

test('比赛详情：从改分页回来连读两次，先发的后回来不覆盖', async () => {
  const st1 = later(), st2 = later();
  const queue = [st1.p, st2.p];
  const rec = dailyRec();
  const p = load('pkg-manage/match/match.js', { navigateTo() {} }, {
    '../../utils/cloud': { call: () => new Promise(() => {}) },
    '../../utils/db': {
      cachedMatchesAll: () => [rec], cachedPlayersFull: () => [], cachedMatches: () => [rec], cachedMatchesOrNull: () => [rec], cachedOpenid: () => 'me',
      myOpenid: async () => 'me', matchesShared: async () => [rec], playersShared: async () => [], fetchMatchState: () => queue.shift(),
    },
    '../../utils/member': { knownActive: () => true, isAdminLocal: () => false },
  });
  p.onLoad({ id: 'm1' }); p.onShow(); p.onShow();
  st2.ok(cloudState({ changes: [{ who: '我', how: 'edit', from: '6-4', to: '6-3', at: 1 }, { who: '我', how: 'edit', from: '6-3', to: '6-2', at: 2 }] }));
  for (let i = 0; i < 4; i++) await tick();
  assert.strictEqual(p.data.changes.length, 2);
  st1.ok(cloudState());
  for (let i = 0; i < 4; i++) await tick();
  assert.strictEqual(p.data.changes.length, 2, '旧结果不覆盖新结果');
});

function socialComp(call) {
  let def;
  const nav = [], modal = [];
  vm.runInNewContext(read('pkg-manage/components/match-social/match-social.js'), {
    Component: (d) => { def = d; }, require: (id) => (/cloud$/.test(id) ? { call } : {}), console,
    wx: { navigateTo: (o) => nav.push(o.url), showModal: (o) => modal.push(o.title), showToast() {} },
  });
  const c = Object.assign({ data: Object.assign({ matchId: '', preset: null, revocable: false }, plain(def.data)), setData(p) { Object.assign(this.data, p); } }, def.methods);
  c.update = (p) => { Object.assign(c.data, p); return def.observers['matchId, preset'].call(c); };
  c.show = () => def.pageLifetimes.show.call(c);
  return { c, nav, modal };
}
test('match-social：页面传进来的云端状态直接用、不再读；以前的日常比赛参加者没有「修改比分」；从改分页回来照常刷新', async () => {
  let n = 0;
  const { c, nav } = socialComp(async () => { n++; return cloudState(); });
  c.update({ matchId: 'm1', preset: cloudState({ canAdminFix: true }) });
  assert.strictEqual(n, 0, '有 preset 不再读');
  assert.strictEqual(c.data.st.canAdminFix, true);
  c.edit();
  assert.deepStrictEqual(nav, [], '日常比赛：不跳改分页');
  c.adminFix();
  assert.deepStrictEqual(nav, ['/pkg-manage/correct/correct?matchId=m1&mode=admin']);
  c.update({ preset: cloudState({ daily: false, drawId: 'd1', drawKey: '0-0' }) });
  c.edit();
  assert.strictEqual(nav[1], '/pkg-manage/score/score?drawId=d1&key=0-0', '活动比赛：到这一场的录分页改');
  c.show(); await tick();
  assert.strictEqual(n, 1, '从改分页回来照常刷新');
  const xml = read('pkg-manage/components/match-social/match-social.wxml');
  assert.ok(!/canEdit/.test(xml) && !/mode=edit/.test(read('pkg-manage/components/match-social/match-social.js')));
});

test('点比赛卡片预读 matchState：比赛详情第一次读取接过去（只调 1 次），只接一次；连点只发一次；写操作 / 超过 10 秒不用', async () => {
  let n = 0;
  const c = realClient(async (d) => (d.action === 'matchState' ? { ok: true, matchId: d.matchId, detail: d.detail, n: ++n } : { ok: true }));
  const cnt = () => c.calls.filter((a) => a === 'matchState').length;
  c.db.prefetchMatchState('m1');
  const r = await c.db.fetchMatchState('m1');
  assert.deepStrictEqual([r.n, r.detail, cnt()], [1, true, 1], '接过预读的请求，带 detail');
  assert.strictEqual((await c.db.fetchMatchState('m1')).n, 2, '只接一次：之后照常发新请求');
  c.db.prefetchMatchState('m1'); c.db.prefetchMatchState('m1');
  assert.strictEqual(cnt(), 3, '连点两次只发一次');
  assert.strictEqual((await c.db.fetchMatchState('m1')).n, 3);
  // 预读之后有写操作：不用
  c.db.prefetchMatchState('m1');
  c.memo.invalidate();
  assert.strictEqual((await c.db.fetchMatchState('m1')).n, 5);
  // 超过 10 秒没被接走：不用
  const now = Date.now, t0 = now();
  c.db.prefetchMatchState('m1');
  Date.now = () => t0 + 10001;
  try { assert.strictEqual((await c.db.fetchMatchState('m1')).n, 7); } finally { Date.now = now; }
  // 别的比赛的预读不影响
  c.db.prefetchMatchState('m9');
  assert.strictEqual((await c.db.fetchMatchState('m1')).n, 9);
  delete global.wx;
  // 三个入口都在跳转前预读
  [['pages/index/index.js', '  openMatch(e)'], ['pkg-manage/history/history.js', '  openMatch(e)'], ['components/player-home/player-home.js', '    openMatch(e)']].forEach(([f, head]) => {
    const src = read(f);
    const body = src.slice(src.indexOf(head), src.indexOf('},', src.indexOf(head)));
    // 会循环的入口（球员主页、全部比赛）经 nav.go 打开（页面栈快满时替换当前页），战绩页是 tab 页照旧 navigateTo
    assert.ok(/db\.prefetchMatchState\(id\);\s*(wx\.navigateTo\(\{ url: |nav\.go\()'\/pkg-manage\/match\/match\?id=' \+ id/.test(body), f);
  });
});

/* ---------- 二级页秒开（2026-11-25）：先用本机 / 内存里已有的画，云端读完再更正；权限照样以云端为准 ---------- */
test('球员主页：本机记得自己的用户 ID 就同步判断，别人的主页第一帧就把 uid 交给 player-home；本机不记得时后台确认是自己再跳「我的」', async () => {
  const nav = [], titles = [];
  const wx = { hideShareMenu() {}, switchTab: (o) => nav.push(o.url), setNavigationBarTitle: (o) => titles.push(o.title) };
  const me = later();
  const mk = (cached) => load('pages/player/player.js', wx, { '../../utils/db': { cachedOpenid: () => cached, cachedProfiles: () => ({ bob: { name: 'Bob' } }), myOpenid: () => me.p } });
  const a = mk('me');
  a.onLoad({ uid: 'bob' });
  assert.deepStrictEqual([a.data.uid, titles, nav], ['bob', ['Bob 的主页'], []], '不等 myOpenid，第一帧就有 uid 和标题');
  const b = mk('me');
  b.onLoad({ uid: 'me' });
  assert.deepStrictEqual([b.data.uid, nav], ['', ['/pages/me/me']], '自己的主页直接去「我的」');
  nav.length = 0;
  const c = mk('');
  c.onLoad({ uid: 'me' });
  assert.strictEqual(c.data.uid, 'me', '本机不记得：先照常显示');
  me.ok('me'); await tick(); await tick();
  assert.deepStrictEqual(nav, ['/pages/me/me'], '后台确认是自己再跳');
});

function correctPage(rec, over) {
  const got = later(), calls = [];
  const db = Object.assign({
    cachedMatchesAll: () => [rec], cachedPlayersFull: () => [], cachedDraws: () => [],
    getMatch: () => { calls.push('getMatch'); return got.p; }, playersShared: async () => { calls.push('playersShared'); return []; },
    fetchPlayersFull: async () => { calls.push('fetchPlayersFull'); return []; },
    getDraw: async () => { calls.push('getDraw'); return null; }, peekDrawDetail: () => null,
  }, over || {});
  const p = load('pkg-manage/correct/correct.js', { setNavigationBarTitle() {} }, { '../../utils/db': db, '../../utils/cloud': {} });
  return { p, got, calls };
}
test('改分页：先用本机战绩这一场画出表单；云端一样不重画（不冲掉正在改的局分），变了才重画；活动规则先用活动详情刚读到的', async () => {
  const rec = dailyRec({ setGames: 6, noAd: false, bestOf: 3, sets: [{ a: 6, b: 3 }, { a: 6, b: 4 }] });
  const { p, got, calls } = correctPage(rec);
  p.onLoad({ matchId: 'm1', mode: 'admin' });
  assert.deepStrictEqual([p.data.loading, p.data.aLabel, p.data.bLabel, p.data.current, p.data.setGames, p.data.noAd, p.data.bestOf], [false, '我', '对手', '6:3  6:4', 6, false, 3]);
  const init0 = p.data.init, n0 = p.sets();
  got.ok(rec); await tick(); await tick();
  assert.strictEqual(p.data.init, init0, '内容一样：不重画（局分组件不会被重置）');
  assert.strictEqual(p.sets(), n0);
  assert.ok(calls.includes('playersShared') && !calls.includes('fetchPlayersFull'), '球员用共享版');
  // 别人刚改过比分：按最新的重画
  const b = correctPage(rec);
  b.p.onLoad({ matchId: 'm1', mode: 'admin' });
  b.got.ok(Object.assign({}, rec, { sets: [{ a: 6, b: 3 }, { a: 7, b: 5 }] })); await tick(); await tick();
  assert.deepStrictEqual([b.p.data.current, plain(b.p.data.init)], ['6:3  7:5', [{ a: 6, b: 3 }, { a: 7, b: 5 }]]);
  // 活动比赛：活动详情 60 秒内读过就直接用它的规则，不另读活动
  const draw = { _id: 'd1', title: 'T', mode: 'bracket', size: 2, rules: { ko: { setGames: 6, noAd: true, bestOf: 1 } } };
  const ev = dailyRec({ drawId: 'd1', drawKey: '0-0', setGames: 4, sets: [{ a: 6, b: 2 }] });
  const c = correctPage(ev, { peekDrawDetail: () => ({ draw }) });
  c.p.onLoad({ matchId: 'm1', mode: 'admin' });
  assert.strictEqual(c.p.data.setGames, 6, '第一帧就是活动这一场的规则');
  c.got.ok(ev); await tick(); await tick();
  assert.ok(!c.calls.includes('getDraw'));
  // 本机没有这一场：照旧等云端
  const d = correctPage(dailyRec({ _id: 'zz' }));
  d.p.onLoad({ matchId: 'm1', mode: 'admin' });
  assert.strictEqual(d.p.data.loading, true);
});

test('我的积分：60 秒内读过的 cupList 或积分榜存在本机的上次结果（只认同一账号）第一帧就画；云端读不到时保留画面、只轻提示', async () => {
  const toasts = [];
  const mk = (peek, stored, cached) => load('pkg-manage/cup-mine/cup-mine.js', { hideShareMenu() {}, getStorageSync: (k) => (k === 'cache_cup_board' ? stored : undefined), showToast: (o) => toasts.push(o.title) }, {
    '../../utils/cloud': { peek: (a) => (a === 'cupList' ? peek : undefined), cached: () => cached.p },
    '../../utils/db': { cachedOpenid: () => 'me', cachedPlayersFull: () => [], profilesOf: () => ({}), playersShared: async () => [], myOpenid: async () => 'me' },
  });
  const c1 = later();
  const a = mk({ list: [] }, null, c1);
  a.onLoad({ year: '2026', which: 'single' });
  assert.deepStrictEqual([a.data.loading, a.data.error, a.data.sum.total], [false, '', '0'], '内存里的结果：第一帧就画');
  c1.bad(new Error('网络异常')); await tick(); await tick();
  assert.deepStrictEqual([a.data.error, a.data.loading, toasts.length], ['', false, 1], '读不到：保留画面，只轻提示');
  const b = mk(undefined, { uid: 'me', r: { list: [] } }, later());
  b.onLoad({});
  assert.strictEqual(b.data.loading, false, '本机上次的结果（同一账号）');
  const c = mk(undefined, { uid: 'other', r: { list: [] } }, later());
  c.onLoad({});
  assert.strictEqual(c.data.loading, true, '别的账号存的不用');
});

test('成长档案：从「我的」进来用 60 秒内存里的私人记录第一帧就画（A.peek 只读内存、不碰本机存储）；编辑记录也先填好', async () => {
  // utils/archive.js 的 peek 只看 cloud.peek；整个档案的读写不出现本机存储
  const arch = read('utils/archive.js');
  assert.ok(/cloud\.peek\('growthList'\)/.test(arch) && !/Storage/.test(arch.replace(/\/\/.*$/gm, '')), 'archive 不读写本机存储');
  // 本机只记「上次用的局制」（growth_rules，输入习惯）和成长档案三个格子上的数（cache_growth_tiles，12-04），不存任何记录
  ['pkg-manage/growth/growth.js', 'pkg-manage/growth-edit/growth-edit.js'].forEach((f) => {
    const calls = read(f).match(/(?:[sg]et|remove)Storage(Sync)?\([^)]*\)/g) || [];
    assert.ok(calls.every((c) => /\((?:\{ key: )?(?:CFG_KEY|TILE_KEY)/.test(c)), f + '：' + calls.join(' '));
  });
  assert.ok(/const TILE_KEY = 'cache_growth_tiles'/.test(read('pkg-manage/growth/growth.js')));
  assert.ok(/const CFG_KEY = 'growth_rules'/.test(read('pkg-manage/growth-edit/growth-edit.js')));
  const rec = { id: 'g1', date: '2026-11-20', type: 'single', kind: 'practice', result: 'win', setGames: 4, noAd: true, bestOf: 1, sets: [{ a: 4, b: 2 }], tags: [], createdAt: 1 };
  const listed = later();
  let lists = 0;
  const A = { peek: () => [rec], list: () => { lists++; return listed.p; } };
  const g = load('pkg-manage/growth/growth.js', { hideShareMenu() {} }, {
    '../../utils/archive': A,
    '../../utils/db': { cachedOpenid: () => '', myOpenid: () => new Promise(() => {}), playersShared: async () => [], matchesShared: async () => [] },
  });
  g.onLoad(); g.onShow();
  assert.deepStrictEqual([g.data.loading, g.data.has, g.data.groups.length], [false, true, 1], '第一帧就有记录');
  assert.strictEqual(lists, 1, '照常读云端静默更正');
  const e = load('pkg-manage/growth-edit/growth-edit.js', { hideShareMenu() {}, setNavigationBarTitle() {} }, { '../../utils/archive': A });
  e.onLoad({ id: 'g1' });
  assert.deepStrictEqual([e.data.ready, e.data.date, lists], [true, '2026-11-20', 1], '编辑：内存里有这条直接填好，不再读');
  const f = load('pkg-manage/growth-edit/growth-edit.js', { hideShareMenu() {}, setNavigationBarTitle() {} }, { '../../utils/archive': { peek: () => null, list: () => { lists++; return new Promise(() => {}); } } });
  f.onLoad({ id: 'g1' });
  assert.deepStrictEqual([f.data.ready, lists], [false, 2], '内存里没有：照旧读');
});

test('编辑球拍 / 记穿线维护：只用 60 秒内存里刚读过的列表先填表单（peekList 不读本机存的上次结果）；没有照旧读云端', () => {
  // peekList：内存没有时不看本机的 cache_rackets（可能是旧的，不拿旧数据填表单）
  const peekOnly = { rackets: [{ id: 'r1', no: 1, brand: 'wilson', model: 'Blade' }], logs: [{ id: 'l1', racketId: 'r1', kind: 'maint', date: '2026-11-20', item: '换手胶', tags: [] }] };
  let mem;
  global.wx = { getStorageSync: (k) => (k === 'cache_rackets' ? { uid: 'me', rackets: peekOnly.rackets, logs: [] } : k === 'my_openid' ? 'me' : undefined) };
  Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
  const cloudMod = require(path.join(ROOT, 'utils', 'cloud.js'));
  const realPeek = cloudMod.peek;
  cloudMod.peek = (a) => (a === 'racketList' ? mem : undefined);
  const API = require(path.join(ROOT, 'utils', 'rackets.js'));
  try {
    mem = undefined;
    assert.strictEqual(API.peekList(), null, '内存没有：不读本机存的');
    assert.ok(API.cachedList(), '（列表页的 cachedList 照旧可以用本机的先显示）');
    mem = peekOnly;
    assert.strictEqual(API.peekList().rackets[0].id, 'r1');
  } finally { cloudMod.peek = realPeek; delete global.wx; }
  let loads = 0;
  const api = (pre) => ({ peekList: () => pre, load: () => { loads++; return new Promise(() => {}); } });
  const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {} };
  const e = load('pkg-tools/racket-edit/racket-edit.js', wx, { '../../utils/rackets': api(peekOnly) });
  e.onLoad({ id: 'r1' });
  assert.deepStrictEqual([e.data.ready, !!e.data.look, loads], [true, true, 0], '编辑球拍：直接填好（示意图按这支拍画）');
  const l = load('pkg-tools/racket-log/racket-log.js', wx, { '../../utils/rackets': api(peekOnly) });
  l.onLoad({ id: 'l1' });
  assert.deepStrictEqual([l.data.ready, l.data.kind, l.data.mitem, loads], [true, 'maint', '换手胶', 0], '编辑维护记录：直接填好');
  const n = load('pkg-tools/racket-log/racket-log.js', wx, { '../../utils/rackets': api(peekOnly) });
  n.onLoad({ racket: 'r1', kind: 'string' });
  assert.deepStrictEqual([n.data.ready, loads], [true, 0], '新记穿线：直接填好');
  const o = load('pkg-tools/racket-log/racket-log.js', wx, { '../../utils/rackets': api(peekOnly) });
  o.onLoad({ racket: 'r1', kind: 'maint', item: 'overgrip' });
  assert.deepStrictEqual([o.data.ready, o.data.kind, o.data.mitem], [true, 'maint', 'overgrip'], '从到期提醒点进来：先选好那一项');
  const m = load('pkg-tools/racket-edit/racket-edit.js', wx, { '../../utils/rackets': api(null) });
  m.onLoad({ id: 'r1' });
  assert.deepStrictEqual([m.data.ready, loads], [false, 1], '内存里没有：照旧读云端');
});

function cupEditPage(o) {
  const status = later(), mem = later();
  const people = [{ uid: 'alice', nickname: 'Alice', gender: 'f' }, { uid: 'bob', nickname: 'Bob', gender: 'm' }];
  const calls = [];
  const p = load('pkg-manage/cup-edit/cup-edit.js', { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {} }, {
    '../../utils/member': { status: () => status.p, knownActive: () => o.known !== false, isAdminLocal: () => o.admin !== false },
    '../../utils/cloud': {
      peek: (a) => (a === 'listMembers' ? (o.peekMem === undefined ? { active: people } : o.peekMem) : a === 'cupList' ? o.peekList : undefined),
      cached: (a) => { calls.push('cached:' + a); return a === 'listMembers' ? mem.p : Promise.resolve(o.peekList || { list: [] }); },
      call: (a) => { calls.push('call:' + a); return new Promise(() => {}); },
    },
  });
  return { p, status, mem, people, calls };
}
test('补录积分：本机记得是管理员、内存里有成员名单就先画表单，云端校验在后台；不是管理员马上收起；云端名单一样不冲掉已选的名次', async () => {
  const a = cupEditPage({});
  const done = a.p.onLoad({});
  assert.strictEqual(a.p.data.ok, true, '不等身份校验，表单已经出来');
  a.p.openPick({ currentTarget: { dataset: { slot: 'champion', i: 0, j: 0 } } });
  a.p.tapPick({ detail: { uid: 'alice' } });
  a.status.ok({ status: 'active', isAdmin: true }); a.mem.ok({ active: a.people });
  await done;
  assert.deepStrictEqual(plain(a.p.places.champion), ['alice'], '云端一样：已选的名次保留');
  // 云端名单多了一个人：换上最新名单，已选的照样保留
  const b = cupEditPage({});
  const done2 = b.p.onLoad({});
  b.p.places.champion = ['bob'];
  b.status.ok({ status: 'active', isAdmin: true }); b.mem.ok({ active: b.people.concat([{ uid: 'carl', nickname: 'Carl' }]) });
  await done2;
  assert.deepStrictEqual([plain(b.p.places.champion), !!b.p.byUid.carl], [['bob'], true]);
  // 云端说不是管理员：收起
  const c = cupEditPage({});
  const done3 = c.p.onLoad({});
  assert.strictEqual(c.p.data.ok, true);
  c.status.ok({ status: 'active', isAdmin: false });
  await done3;
  assert.deepStrictEqual([c.p.data.ok, c.p.data.authError], [false, '只有管理员可以补录积分']);
  // 本机不记得是管理员 / 内存里没有名单 / 从活动结算：照旧等
  for (const [o, opt] of [[{ admin: false }, {}], [{ peekMem: null }, {}], [{}, { drawId: 'd1' }]]) {
    const d = cupEditPage(o);
    d.p.onLoad(opt);
    assert.strictEqual(d.p.data.ok, false, JSON.stringify([o, opt]));
  }
  // 更正一站（不是活动结算的）：内存里有这一站就先画；积分列表用 cached，不绕过内存缓存
  const stop = { id: 's1', status: 'published', date: '2026-11-20', kind: 'weekly', format: 'single', pointGroup: 'open', scoreVersion: 2, fixes: 0, places: { champion: ['alice'], runnerUp: ['bob'], semis: [], floor: [] } };
  const e = cupEditPage({ peekList: { list: [stop] } });
  const done4 = e.p.onLoad({ id: 's1' });
  assert.deepStrictEqual([e.p.data.ok, e.p.data.editing, plain(e.p.places.champion)], [true, true, ['alice']]);
  assert.ok(e.calls.includes('cached:cupList') && !e.calls.includes('call:cupList'));
  e.p.places.champion = ['bob']; e.p.places.runnerUp = ['alice']; // 正在更正
  e.status.ok({ status: 'active', isAdmin: true }); e.mem.ok({ active: e.people });
  await done4;
  assert.deepStrictEqual(plain([e.p.places.champion, e.p.places.runnerUp]), [['bob'], ['alice']], '云端这一站没变：不冲掉正在改的名次');
  const f = cupEditPage({ peekList: { list: [Object.assign({}, stop, { drawId: 'd1' })] } });
  f.p.onLoad({ id: 's1' });
  assert.strictEqual(f.p.data.ok, false, '活动结算的站要读活动：等云端');
});

function drawNewPage(pre) {
  const got = later(), sg = later(), calls = [];
  const players = [{ name: '小明', uid: 'me' }, { name: '阿杰', uid: 'jie' }, { name: '小周', uid: 'zhou' }, { name: '小林', uid: 'lin' }];
  const p = load('pkg-manage/draw-new/draw-new.js', { getStorageSync: () => ({}), setNavigationBarTitle() {}, showToast() {}, pageScrollTo() {}, vibrateShort() {} }, {
    '../../utils/member': { status: () => new Promise(() => {}), knownActive: () => true, isAdminLocal: () => true },
    '../../utils/db': {
      peekDrawDetail: () => pre, cachedPlayersFull: () => players, cachedMatches: () => [], cachedMatchesOrNull: () => [],
      getDraw: () => got.p, fetchSignups: () => sg.p,
      playersShared: async () => { calls.push('playersShared'); return players; }, matchesShared: async () => { calls.push('matchesShared'); return []; },
      fetchPlayersFull: async () => { calls.push('fetchPlayersFull'); return players; }, fetchMatches: async () => { calls.push('fetchMatches'); return []; },
    },
  });
  return { p, got, sg, calls };
}
test('截止报名 · 生成对阵：活动详情刚读过就第一帧画出这个活动的规则和报名名单（不闪上次的默认）；云端版本和名单没变不冲掉已调整的勾选', async () => {
  const draw = Object.assign(signupDraw(), { groupCount: 1, limit: 0, settingsVersion: 2 });
  const signups = ['小明', '阿杰', '小周', '小林'].map((n, i) => ({ _id: 's' + i, name: n, _openid: ['me', 'jie', 'zhou', 'lin'][i] }));
  const a = drawNewPage({ draw, signups });
  a.p.onLoad({ id: 'd1' });
  assert.deepStrictEqual([a.p.data.title, a.p.data.mode, a.p.data.fromSignup, plain(a.p.selected)], ['周六约球', 'groups', true, ['小明', '阿杰', '小周', '小林']], '第一帧就是这个活动');
  a.p.togglePlayer({ currentTarget: { dataset: { name: '小林' } } }); // 管理员去掉一个人
  a.got.ok(draw); a.sg.ok(signups);
  for (let i = 0; i < 6; i++) await tick();
  assert.deepStrictEqual(plain(a.p.selected), ['小明', '阿杰', '小周'], '云端一样：不冲掉调整');
  assert.ok(a.calls.includes('playersShared') && a.calls.includes('matchesShared') && !a.calls.includes('fetchPlayersFull') && !a.calls.includes('fetchMatches'), '用共享版');
  assert.strictEqual(a.p.settingsVersion, 2);
  // 期间有人新报名：按最新的重画
  const b = drawNewPage({ draw, signups });
  b.p.onLoad({ id: 'd1' });
  b.p.togglePlayer({ currentTarget: { dataset: { name: '小林' } } });
  b.got.ok(Object.assign({}, draw, { rosterVersion: 1 })); b.sg.ok(signups.concat([{ _id: 's9', name: '阿强', _openid: 'q' }]));
  for (let i = 0; i < 6; i++) await tick();
  assert.deepStrictEqual(plain(b.p.selected), ['小明', '阿杰', '小周', '小林', '阿强']);
  assert.strictEqual(b.p.rosterVersion, 1, '生成时带最新版本');
  // 活动详情没读过：照旧等云端
  const c = drawNewPage(null);
  c.p.onLoad({ id: 'd1' });
  assert.deepStrictEqual(plain(c.p.selected), []);
});

test('成员管理：在「我的」点入口先发出成员列表的实时读取，成员管理页接过去（只发一次）；只接一次，写操作 / 超过 10 秒不用', async () => {
  let n = 0;
  const c = realClient(async (d) => (d.action === 'listMembers' ? { ok: true, active: [], n: ++n } : { ok: true }));
  const cloud = require(path.join(ROOT, 'utils', 'cloud.js'));
  const cnt = () => c.calls.filter((a) => a === 'listMembers').length;
  cloud.prefetch('listMembers'); cloud.prefetch('listMembers');
  assert.strictEqual(cnt(), 1, '连点两次只发一次');
  assert.strictEqual((await cloud.fresh('listMembers')).n, 1, '成员管理页接过预读');
  assert.strictEqual(cnt(), 1);
  assert.strictEqual(cloud.peek('listMembers').n, 1, '结果照样留给 peek / cached');
  assert.strictEqual((await cloud.fresh('listMembers')).n, 2, '只接一次：下拉刷新照常实时读');
  cloud.prefetch('listMembers');
  c.memo.invalidate();
  assert.strictEqual((await cloud.fresh('listMembers')).n, 4, '期间有写操作：不用');
  const now = Date.now, t0 = now();
  cloud.prefetch('listMembers');
  Date.now = () => t0 + 10001;
  try { assert.strictEqual((await cloud.fresh('listMembers')).n, 6, '超过 10 秒：不用'); } finally { Date.now = now; }
  assert.throws(() => cloud.prefetch('cupSave'), /只读/);
  delete global.wx;
  const me = read('pages/me/me.js');
  const body = me.slice(me.indexOf('openMembers(e)'), me.indexOf('openGrowth()'));
  assert.ok(/cloud\.prefetch\('listMembers'\);[\s\S]*wx\.navigateTo\(\{ url: '\/pkg-manage\/members\/members' \+/.test(body) && body.indexOf('prefetch') < body.indexOf('navigateTo'), '跳转前先发（12-03 起邀请球友、运营统计格子也走这里，带 tab）');
  assert.ok(/cloud\.fresh\('listMembers'\)/.test(read('pkg-manage/members/members.js')), '成员管理页照旧 fresh（接过预读）');
  // 「我的」页的邀请球友 / 运营统计格子带 tab 打开对应分页；别的值不认
  assert.ok(/tab === 'active' \|\| tab === 'ops'/.test(read('pkg-manage/members/members.js')) && !/data-tab="invite"/.test(read('pages/me/me.wxml')) && /data-tab="ops"/.test(read('pages/me/me.wxml')));
});

test('活动详情积分结算卡片：drawDetail 已带 cup 时首帧即出、不再二次调 cupFromDraw；内存 peek 有 cup 时预览即出', async () => {
  const cupDraw = () => ({ _id: 'dc1', title: '周赛积分', status: 'drawn', mode: 'bracket', size: 2, type: 'single', cup: { kind: 'weekly', pointGroup: 'open', scoreVersion: 2 }, entrants: ['小明', '阿杰'], lines: [[{ a: '小明', b: '阿杰', done: true }]] });
  const cupData = { key: 'draw_dc1', fresh: { done: true }, stop: null, removed: false, stale: false };
  const ms = later();
  const v = viewPage({
    cachedDraws: () => [cupDraw()], matchesShared: () => ms.p,
    fetchDrawDetail: async () => ({ draw: cupDraw(), profile: { name: '小明' }, signups: [], requests: { list: [], owner: false, myEntrants: [], withdrawals: [] }, cup: cupData }),
  }, { call: () => { throw new Error('drawDetail 已带 cup，不应再调 cupFromDraw'); } });
  v.onLoad({ id: 'dc1' });
  for (let i = 0; i < 4; i++) await tick();
  assert.deepStrictEqual([v.data.ready, v.data.cupBox.btn, v.data.canEditCup], [true, '结算 LULU 积分', true], '战绩还在读时，积分结算卡片已随 drawDetail 一起出现');
  ms.ok([]);
  for (let i = 0; i < 4; i++) await tick();
  assert.strictEqual(v.calls.filter((a) => a === 'cupFromDraw').length, 0);

  // 内存 peek 里已有 cup（60 秒内刚看过或预取已落盘）：preview 第一帧直接画出来
  const p = viewPage({
    peekDrawDetail: () => ({ draw: cupDraw(), profile: { name: '小明' }, signups: [], cup: cupData }),
    fetchDrawDetail: () => new Promise(() => {}),
  });
  p.onLoad({ id: 'dc1' });
  assert.deepStrictEqual([p.data.cupBox.btn, p.data.canEditCup, p.data.ready], ['结算 LULU 积分', true, false], '有缓存 cup 时第一帧直接出现，不延迟跳出来');
});

test('活动录分页：对手退赛自动判的弃权胜，球员看不到录分入口、写明原因；发起人照常能改', async () => {
  const draw = Object.assign(drawnDraw(), { withdrawals: [{ entrant: '阿杰', stage: 'ko', policy: 'walkover', reason: '受伤', by: 'boss', at: 1 }] });
  const key = E.scheduleOf(drawnDraw(), [])[0].key;
  const open = (d) => { const p = scorePage({ draw: d, profile: { name: '小明' }, signups: [] }, later()); p.onLoad({ drawId: 'd2', key }); return p.data; };
  const mine = open(draw);
  assert.deepStrictEqual([mine.canEdit, mine.editing, mine.reason], [false, false, '这场有人退赛，已自动判胜，如有异议请联系发起人']);
  assert.strictEqual(open(Object.assign({}, draw, { _openid: 'me' })).canEdit, true);
});

module.exports = T;
