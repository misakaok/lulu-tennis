// 表单行为：手动名称不会被其他选项覆盖，地图返回的可编辑文字不进入表单数据。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const T = [];
const test = (name, fn) => T.push({ name, fn });
// 页面里 cloud.cached / fresh / peek（内存缓存）在测试里都直接走 call
const viaCall = (c) => Object.assign(c, { cached: (a, d) => c.call(a, d), fresh: (a, d) => c.call(a, d), peek: () => undefined });
const plain = (v) => JSON.parse(JSON.stringify(v));

function load(file, wx, kind, deps, globals) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => deps && deps[id] || createRequire(filename)(id), wx, [kind]: (d) => { def = d; }, ...globals,
  });
  return Object.assign({}, kind === 'Component' ? def.methods : def, {
    data: plain(def.data),
    setData(p) {
      Object.entries(p).forEach(([key, value]) => {
        const parts = key.split('.');
        let target = this.data;
        parts.slice(0, -1).forEach((part) => { target = target[part]; });
        target[parts[parts.length - 1]] = value;
      });
    },
  });
}

test('发布页面：普通成员直接进入创建和编辑页不会显示表单或提交，管理员可进入', async () => {
  let submitted = 0, loaded = 0;
  let member = { status: 'active', isAdmin: false, uid: 'alice' };
  const deps = {
    '../../utils/member': { status: async () => member, knownActive: () => false, isAdminLocal: () => false },
    '../../utils/db': {
      addDraw() { submitted++; }, generateDraw() { submitted++; },
      cachedPlayersFull: () => [], fetchPlayersFull: async () => { loaded++; return []; }, fetchMatches: async () => [],
      getDraw: async () => ({ _openid: 'alice', title: '历史活动' }),
      cachedDraws: () => [], drawsShared: async () => [],
    },
  };
  const wx = { getStorageSync: () => ({}), setNavigationBarTitle() {} };
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps);
  await p.onLoad({});
  assert.strictEqual(p.data.canPublish, false);
  assert.match(p.data.authError, /管理员/);
  await p.publishSignup(); await p.save();
  assert.strictEqual(submitted, 0); assert.strictEqual(loaded, 0);
  const e = load('pkg-manage/event-edit/event-edit.js', wx, 'Page', deps);
  e.id = 'legacy'; await e.load();
  assert.match(e.data.error, /管理员/); assert.strictEqual(e.data.value, null);
  member = { status: 'active', isAdmin: true, uid: 'admin' };
  const a = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps);
  await a.onLoad({});
  assert.strictEqual(a.data.canPublish, true); assert.strictEqual(a.data.authError, '');
});

test('活动列表：管理员入口随服务端身份（60 秒缓存）变化，普通成员不能通过处理函数进入创建页', async () => {
  let admin = false, navigations = 0;
  const deps = {
    // 列表页只用缓存版身份决定按钮显示，不每次切 tab 都实时调云函数
    '../../utils/member': { statusCached: async () => ({ status: 'active', isAdmin: admin }), status: async () => { throw new Error('列表页不应实时查身份'); } },
    '../../utils/db': { drawsShared: async () => [], matchesShared: async () => [], myOpenid: async () => 'alice', fetchMySignups: async () => [] },
  };
  const p = load('pages/draw/draw.js', { navigateTo() { navigations++; }, showToast() {} }, 'Page', deps);
  await p.load(); p.goNew();
  assert.strictEqual(p.data.canPublish, false); assert.strictEqual(navigations, 0);
  admin = true; await p.load(); p.goNew();
  assert.strictEqual(p.data.canPublish, true); assert.strictEqual(navigations, 1);
  admin = false; await p.load(); p.goNew();
  assert.strictEqual(p.data.canPublish, false); assert.strictEqual(navigations, 1);
});

test('活动页「新建活动」：本机记得身份就一打开就显示，不等云端；云端说不是再收起', async () => {
  let admin = true, active = true;
  const member = {
    knownActive: () => true, isAdminLocal: () => true, isGuest: () => false,
    statusCached: async () => ({ status: active ? 'active' : 'removed', isAdmin: admin }),
  };
  const never = () => new Promise(() => {}); // 数据一直没读完：按钮也不等它
  const d = load('pages/draw/draw.js', { showToast() {} }, 'Page', {
    '../../utils/member': member,
    '../../utils/db': { cachedDraws: () => [], cachedMatches: () => [], drawsShared: never, matchesShared: never, myOpenid: never, fetchMySignups: never },
  });
  d.render = () => {};
  d.onLoad();
  assert.strictEqual(d.data.canPublish, true, '活动页打开就显示');
  admin = false; d.load(); await new Promise((r) => setImmediate(r));
  assert.strictEqual(d.data.canPublish, false, '云端说不是管理员：收起（不等活动列表读完）');
});

test('「我的」页：球员卡和成员管理入口按本机记得的身份先显示；本机没记录时等云端', () => {
  const mk = (known, admin) => load('pages/me/me.js', { getStorageSync: (k) => (k === 'my_openid' ? 'alice' : ''), hideShareMenu() {} }, 'Page', {
    '../../utils/member': { knownActive: () => known, isAdminLocal: () => admin },
  });
  const a = mk(true, true); a.onLoad();
  assert.deepStrictEqual([a.data.myId, a.data.isAdmin], ['alice', true]);
  const b = mk(true, false); b.onLoad();
  assert.deepStrictEqual([b.data.myId, b.data.isAdmin], ['alice', false]);
  const c = mk(false, true); c.onLoad();
  assert.deepStrictEqual([c.data.myId, c.data.isAdmin], ['', false]);
});

test('「我的」页：LULU 积分卡先显示本机记着的上一次结果（同一账号、今年），云端读完再更正并记下；入口格子只写名称；成长档案只预读私人记录，读不到不报错', async () => {
  const year = new Date().getFullYear();
  const cupOf = (single) => ({ year, any: true, single, double: '0', encounter: '', last: null });
  const mk = (stored, deps = {}) => {
    const saved = [];
    const wx = { getStorageSync: (k) => (k === 'my_openid' ? 'alice' : k === 'cache_cup_mine' ? stored : ''), setStorage: (o) => saved.push(o), hideShareMenu() {} };
    const p = load('pages/me/me.js', wx, 'Page', Object.assign({ '../../utils/member': { knownActive: () => true, isAdminLocal: () => false } }, deps));
    return { p, saved };
  };
  const a = mk({ uid: 'alice', cup: cupOf('20') }).p; a.onLoad();
  assert.deepStrictEqual(a.data.cup && a.data.cup.single, '20', '有本机结果：马上显示');
  const b = mk({ uid: 'bob', cup: cupOf('20') }).p; b.onLoad();
  assert.strictEqual(b.data.cup, null, '别的账号的不用');
  const c = mk({ uid: 'alice', cup: Object.assign(cupOf('20'), { year: year - 1 }) }).p; c.onLoad();
  assert.strictEqual(c.data.cup, null, '去年的不用');
  // 云端读完：更正并记下
  const list = [];
  const { p: d, saved } = mk({ uid: 'alice', cup: cupOf('20') }, {
    '../../utils/cloud': { cached: async () => ({ list }) }, '../../utils/db': { myOpenid: async () => 'alice' },
  });
  d.onLoad(); await d.loadCup();
  assert.strictEqual(d.data.cup.any, false, '今年其实没有积分：更正');
  assert.deepStrictEqual(plain(saved.pop()), { key: 'cache_cup_mine', data: { uid: 'alice', cup: plain(d.data.cup) } });
  // 成长档案：只预读私人记录（点进成长档案先画），读不到不报错、不改页面
  let reads = 0;
  const { p: g } = mk(null, { '../../utils/archive': { list: async () => { reads++; throw new Error('网络不好'); } } });
  await g.loadGrowth();
  assert.deepStrictEqual([reads, g.data.gw], [1, undefined]);
  // 入口格子只写名称（2026-12-04 用户要求去掉第二行说明），新申请只用右上角数字角标
  const xml = fs.readFileSync(path.join(__dirname, '../pages/me/me.wxml'), 'utf8');
  assert.ok(!/class="me-s|仅管理员|生成邀请码|成局率|解锁球风|gw\./.test(xml) && /<view class="me-ic me-ic-members"><\/view><text class="me-an">成员管理<\/text><text class="me-ago">›<\/text>/.test(xml));
});

test('活动列表置顶：置顶的排最前（越晚置顶越靠前），带「置顶」标签；其余保持原顺序；「我的活动」同样', () => {
  const p = load('pages/draw/draw.js', { showToast() {} }, 'Page', {
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
    '../../utils/db': { cachedDraws: () => [], cachedMatches: () => [] },
  });
  const base = { status: 'signup', type: 'single', mode: 'bracket', size: 4, date: '2026-11-30' };
  p.draws = [
    Object.assign({ _id: 'a', title: '新活动' }, base),
    Object.assign({ _id: 'b', title: '早置顶', pinnedAt: 100 }, base),
    Object.assign({ _id: 'c', title: '旧活动' }, base),
    Object.assign({ _id: 'd', title: '晚置顶', pinnedAt: 200 }, base),
  ];
  p.matches = []; p.myId = 'me'; p.signups = [];
  p.render();
  assert.deepStrictEqual(p.data.shown.map((x) => x._id), ['d', 'b', 'a', 'c']);
  assert.deepStrictEqual(p.data.shown.map((x) => !!x.pinnedAt), [true, true, false, false]);
  const xml = fs.readFileSync(path.resolve(__dirname, '../pages/draw/draw.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{item.pinnedAt\}\}" class="ui-tag d-pin">置顶</.test(xml));
});

test('创建活动：本机记得是管理员就先显示、不等云端校验；校验不通过再收起', async () => {
  let resolve, member;
  const wait = () => new Promise((r) => { resolve = r; });
  const deps = {
    '../../utils/member': { status: () => wait(), knownActive: () => true, isAdminLocal: () => true },
    '../../utils/db': {
      cachedPlayersFull: () => [], fetchPlayersFull: async () => [], fetchMatches: async () => [],
      cachedDraws: () => [], drawsShared: async () => [],
    },
  };
  const wx = { getStorageSync: () => ({}), setNavigationBarTitle() {} };
  // 创建活动：校验还没回来，表单已经显示；回来说不是管理员 → 收起
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps);
  const done = p.onLoad({});
  await Promise.resolve();
  assert.strictEqual(p.data.canPublish, true);
  member = { status: 'active', isAdmin: false }; resolve(member); await done; await new Promise((r) => setImmediate(r));
  assert.strictEqual(p.data.canPublish, false); assert.match(p.data.authError, /管理员/);
  // 本机不记得是管理员：照旧等校验
  deps['../../utils/member'].isAdminLocal = () => false;
  const q = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps);
  const done2 = q.onLoad({});
  await Promise.resolve();
  assert.strictEqual(q.data.canPublish, false);
  resolve({ status: 'active', isAdmin: true }); await done2;
  assert.strictEqual(q.data.canPublish, true);
});

test('创建活动顶部概要：形式、签位数 / 组数、参加方式，日期、时间、单双打、组别，选项一改就跟着变', () => {
  const p = load('pkg-manage/draw-new/draw-new.js', { setStorageSync() {} }, 'Page');
  p.selected = []; p.seeds = []; p.players = [];
  const pick = (v) => ({ currentTarget: { dataset: { v } } });
  p.onInfo({ detail: { date: '2026-11-22', startTime: '' } });
  assert.strictEqual(p.data.heroTop, '淘汰赛 · 8 签 · 公开报名');
  assert.strictEqual(p.data.heroSub, '11月22日 周日 · 时间待定 · 单打');
  p.setSize(pick('16')); p.setEntry(pick('pick'));
  assert.strictEqual(p.data.heroTop, '淘汰赛 · 16 签 · 邀请球友');
  p.setMode(pick('groups')); p.setGroups(pick('1')); p.setType(pick('double')); p.setCategory(pick('mixed'));
  p.onInfo({ detail: { date: '2026-11-22', startTime: '14:00' } });
  assert.strictEqual(p.data.heroTop, '小组赛 · 全员单循环 · 邀请球友');
  assert.strictEqual(p.data.heroSub, '11月22日 周日 · 14:00 · 双打 · 混双');
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/draw-new/draw-new.wxml'), 'utf8');
  assert.ok(/<image class="hero-art" src="\/images\/art-net\.png" mode="aspectFit" \/>/.test(xml) && /<view class="card-title">活动设置<\/view>/.test(xml));
  assert.ok(!/\.pill\.on \{[^}]*background: #6E6EA3/.test(fs.readFileSync(path.join(__dirname, '../pkg-manage/draw-new/draw-new.wxss'), 'utf8')), '签数等选中样式和分段选择一致，不用深紫实心块');
});

test('创建和编辑：名称手动输入，改日期、单双打、组别、赛制都不会覆盖', () => {
  const wx = { setStorageSync() {} };
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page');
  p.selected = []; p.seeds = []; p.players = []; p.date = '2026-11-14';
  assert.strictEqual(p.data.title, '');
  p.onTitle({ detail: { value: '周末球友赛' } });
  p.onInfo({ detail: { date: '2026-11-14' } });
  assert.strictEqual(p.data.title, '周末球友赛');
  const pick = (v) => ({ currentTarget: { dataset: { v } } });
  p.setCategory(pick('m'));
  assert.strictEqual(p.data.title, '周末球友赛');
  p.setType(pick('double')); p.setCategory(pick('mixed')); p.setMode(pick('groups_ko'));
  assert.strictEqual(p.data.title, '周末球友赛');
  p.onInfo({ detail: { date: '2026-11-15' } });
  assert.strictEqual(p.data.title, '周末球友赛');
  p.setType(pick('single'));
  assert.strictEqual(p.data.title, '周末球友赛');
  const e = load('pkg-manage/event-edit/event-edit.js', wx, 'Page');
  e.onTitle({ detail: { value: '女子双打友谊赛' } });
  e.onInfo({ detail: { date: '2026-11-16' } });
  assert.strictEqual(e.data.title, '女子双打友谊赛');
});

test('选人弹层多选纯逻辑（utils/sign-picks）：行格式、单人序号、双打队号、整条撤销、可选搭档和副标题', () => {
  const SP = require('../utils/sign-picks');
  const pool = [{ uid: 'a', name: 'Ann', g: '女' }, { uid: 'b', name: 'Bob', g: '男' }, { uid: 'c', name: 'Cat', g: '女' }];
  const r1 = SP.row(pool[0], pool[1]);
  const r2 = SP.row(pool[2], null);
  assert.deepStrictEqual(r1, { key: 'a', ids: ['a', 'b'], who: ['Ann', 'Bob'], playerId: 'a', partnerId: 'b', text: 'Ann / Bob', names: 'Ann、Bob' });
  assert.deepStrictEqual(r2, { key: 'c', ids: ['c'], who: ['Cat'], playerId: 'c', partnerId: '', text: 'Cat', names: 'Cat' });
  // 配对模式：带搭档和不带搭档都算一队
  assert.deepStrictEqual(SP.listOf(pool, [r1, r2], true).map((x) => [x.uid, x.on, x.tag]), [
    ['a', true, '第 1 队'], ['b', true, '第 1 队'], ['c', true, '第 2 队'],
  ]);
  // 单人模式：按条目顺序编号；有双打遗留的两人条目时两人共用同一顺序号
  assert.deepStrictEqual(SP.listOf(pool, [r1, r2], false).map((x) => [x.uid, x.on, x.tag]), [
    ['a', true, '1'], ['b', true, '1'], ['c', true, '2'],
  ]);
  // without：去掉含 uid 的整条；不含则返回原数组引用
  const rows = [r1, r2];
  assert.strictEqual(SP.without(rows, 'x'), rows);
  assert.deepStrictEqual(SP.without(rows, 'b').map((x) => x.key), ['c']);
  // free：排除已在队里的和当前第一位
  assert.deepStrictEqual(SP.free(pool, [r2], 'a').map((x) => x.uid), ['b']);
  // subOf
  assert.strictEqual(SP.subOf([], false, '提示'), '提示');
  assert.strictEqual(SP.subOf([r1, r2], false, '提示'), '已选 2 人');
  assert.strictEqual(SP.subOf([r1, r2], true, '提示'), '已选 2 队');
});

test('开放报名时先加入的球友：多选草稿确定才写入、取消丢弃；创建后按顺序逐条代报名，双打带搭档；改成单打拆成单人；没加进去的列出原因、活动照常创建', async () => {
  const calls = [], modals = [], toasts = [];
  let redirected = '';
  const members = [{ uid: 'c', nickname: 'Cat', gender: 'f' }, { uid: 'a', nickname: 'Ann', gender: 'f' }, { uid: 'b', nickname: 'Bob', gender: 'm' }, { uid: 'z', nickname: '' }];
  const cloud = { call: async (action, data) => {
    calls.push([action, plain(data || {})]);
    if (action === 'listMembers') return { active: members };
    if (action === 'adminAddSignup' && data.playerId === 'c') throw new Error('这是男子组活动，只有男球员可以报名');
    return { ok: true };
  } };
  const deps = { '../../utils/db': { addDraw: async () => ({ id: 'n1' }) }, '../../utils/cloud': viaCall(cloud) };
  const wx = { showToast: (t) => toasts.push(t.title), showModal: (o) => { modals.push(o.content); o.complete && o.complete(); }, redirectTo: (o) => { redirected = o.url; }, setStorageSync() {}, showLoading() {}, hideLoading() {} };
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps, { setTimeout: (f) => f(), clearTimeout() {}, console });
  p.selected = []; p.seeds = []; p.players = []; p.date = '2026-11-22';
  p.setData({ canPublish: true, title: '周日约球', entry: 'signup', type: 'double', mode: 'bracket' });
  p.onInfo({ detail: { date: '2026-11-30' } });
  await p.openPre();
  assert.strictEqual(p.data.preSheet.multi, true);
  assert.deepStrictEqual(p.data.preSheet.list.map((m) => m.name), ['Ann', 'Bob', 'Cat'], '没设置资料的不出现，按名字排');
  // 双打连选两队（中间在搭档界面点取消只退回主界面）
  p.prePick({ detail: { uid: 'a' } });
  assert.strictEqual(p.data.preSheet.multi, false);
  assert.deepStrictEqual(p.data.preSheet.list.map((m) => m.uid), ['b', 'c'], '搭档不能选自己');
  p.closePre();
  assert.strictEqual(p.data.preSheet.multi, true, '搭档界面取消只退回主界面');
  p.prePick({ detail: { uid: 'a' } });
  p.prePick({ detail: { uid: 'b' } });
  assert.strictEqual(p.data.preSheet.sub, '已选 1 队', '选完一队回到主界面、弹层不关');
  p.prePick({ detail: { uid: 'c' } });
  assert.deepStrictEqual(p.data.preSheet.list.map((m) => m.uid), [], '已在队里的不出现在搭档列表');
  p.preSolo();
  assert.strictEqual(p.data.preSheet.sub, '已选 2 队');
  assert.deepStrictEqual(p.data.pre, [], '未点确定前不写入 pre');
  p.confirmPre();
  assert.strictEqual(p.data.preSheet, null);
  assert.deepStrictEqual(p.data.pre.map((x) => x.text), ['Ann / Bob', 'Cat']);
  // 再次打开：已选的显示 on 和队号，可以点已选的人取消；点取消丢掉草稿
  await p.openPre();
  assert.deepStrictEqual(p.data.preSheet.list.map((m) => [m.uid, m.on, m.tag]), [
    ['a', true, '第 1 队'], ['b', true, '第 1 队'], ['c', true, '第 2 队'],
  ]);
  p.prePick({ detail: { uid: 'a' } }); // 撤掉整队 Ann / Bob
  assert.strictEqual(p.data.preSheet.sub, '已选 1 队');
  p.closePre(); // 取消丢掉草稿
  assert.deepStrictEqual(p.data.pre.map((x) => x.text), ['Ann / Bob', 'Cat'], '取消后原名单不变');
  await p.publishSignup();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'adminAddSignup').map((c) => c[1]), [
    { drawId: 'n1', playerId: 'a', partnerId: 'b' }, { drawId: 'n1', playerId: 'c', partnerId: '' },
  ]);
  assert.match(modals.pop(), /有 1 条没加进报名名单[\s\S]*Cat：这是男子组活动/);
  assert.match(redirected, /draw-view\?id=n1/, '活动照常创建、打开详情');
  // 改成单打：弹层里双打遗留的两人条目点其中一人撤掉整条；拆成各自单独报名；删掉一条
  calls.length = 0; redirected = '';
  p.setData({ type: 'single' });
  await p.openPre();
  assert.deepStrictEqual(p.data.preSheet.list.map((m) => [m.uid, m.on, m.tag]), [
    ['a', true, '1'], ['b', true, '1'], ['c', true, '2'],
  ]);
  p.prePick({ detail: { uid: 'b' } }); // 点 Bob 撤掉 Ann / Bob 整条
  assert.deepStrictEqual(p.data.preSheet.list.map((m) => [m.uid, m.on, m.tag]), [
    ['a', false, ''], ['b', false, ''], ['c', true, '1'],
  ]);
  p.closePre(); // 丢掉草稿
  p.removePre({ currentTarget: { dataset: { i: 1 } } });
  p.leaving = false; // 上一次建好后页面就跳走了：这里接着用同一页，当作重新打开
  await p.publishSignup();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'adminAddSignup').map((c) => [c[1].playerId, c[1].partnerId]), [['a', ''], ['b', '']]);
  assert.match(toasts.pop(), /先加入 1 条报名/);
  assert.ok(redirected);
  // 弹层里清空并确定（允许 0 条）
  await p.openPre();
  p.prePick({ detail: { uid: 'a' } });
  p.confirmPre();
  assert.deepStrictEqual(p.data.pre, []);
});

test('创建活动：建好后等着跳到详情的这段时间再点「发布」不会多建一个；这期间自己先返回了就不再跳（2026-12-07）', async () => {
  const sent = [], timers = [], redirects = [];
  const deps = { '../../utils/db': { addDraw: async (d) => { sent.push(d.title); return { id: 'n' + sent.length }; } } };
  const wx = { showToast() {}, showModal() {}, redirectTo: (o) => redirects.push(o.url), setStorageSync() {} };
  const open = (title) => {
    const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps, { setTimeout: (f) => timers.push(f), console });
    p.selected = []; p.seeds = []; p.players = []; p.date = '2026-11-22';
    p.setData({ canPublish: true, title });
    p.onInfo({ detail: { date: '2026-11-30' } });
    global.getCurrentPages = () => [p];
    return p;
  };
  try {
    const p = open('周日约球');
    await p.publishSignup();
    await p.publishSignup(); // 0.6 秒内又点了一次
    assert.deepStrictEqual(sent, ['周日约球'], '只建了一个活动');
    timers.splice(0).forEach((f) => f());
    assert.deepStrictEqual(redirects, ['/pages/draw-view/draw-view?id=n1']);
    const q = open('周六约球');
    await q.publishSignup();
    global.getCurrentPages = () => [{ route: 'pages/draw/draw' }]; // 等着跳的时候自己先返回了
    timers.splice(0).forEach((f) => f());
    assert.deepStrictEqual(redirects, ['/pages/draw-view/draw-view?id=n1'], '不再跳（不会把活动首页换掉）');
    assert.deepStrictEqual(sent, ['周日约球', '周六约球']);
  } finally { global.getCurrentPages = () => []; }
});

test('名称为空时创建和编辑都不提交', async () => {
  let submitted = 0;
  const deps = { '../../utils/db': { addDraw() { submitted++; }, updateDrawInfo() { submitted++; } } };
  const wx = { showToast() {}, showModal() {} };
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps);
  p.data.title = '   ';
  await p.publishSignup();
  const e = load('pkg-manage/event-edit/event-edit.js', wx, 'Page', deps);
  e.info = { date: '2026-11-14' };
  await e.save();
  assert.strictEqual(submitted, 0); assert.strictEqual(p.data.saving, false); assert.strictEqual(e.data.saving, false);
});

test('分享范围：球员主页没有分享回调并关闭分享配置；活动分享保留活动名称；赛季总结页、挑战书已删除', () => {
  const deps = { '../../utils/db': {}, '../../utils/cloud': {} };
  const wx = {};
  const pl = load('pages/player/player.js', wx, 'Page', deps);
  assert.strictEqual(pl.onShareAppMessage, undefined);
  const dv = load('pages/draw-view/draw-view.js', wx, 'Page', deps);
  dv.id = 'd1'; dv.data.draw = { title: '周末球友赛' }; dv.data.signing = true;
  assert.strictEqual(dv.onShareAppMessage().title, '周末球友赛 开始报名啦，点击报名');
  assert.ok(/open-type="share"/.test(fs.readFileSync(path.resolve(__dirname, '..', 'pages/draw-view/draw-view.wxml'), 'utf8')));
  for (const gone of ['summary', 'challenge']) {
    assert.ok(!fs.existsSync(path.resolve(__dirname, '..', 'pages', gone)) && JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'app.json'), 'utf8')).pages.indexOf(`pages/${gone}/${gone}`) < 0, gone + ' 已删除');
  }
  for (const p of ['player']) {
    const j = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'pages', p, p + '.json'), 'utf8'));
    assert.strictEqual(j.enableShareAppMessage, false, p); assert.strictEqual(j.enableShareTimeline, false, p);
  }
});

test('活动首页转发和朋友圈：只分享首页，标题和封面固定，不带任何活动或成员内容', () => {
  const deps = { '../../utils/db': {}, '../../utils/event': {}, '../../utils/next-match': {}, '../../utils/timeline': { isTimeline: () => false } };
  const d = load('pages/draw/draw.js', {}, 'Page', deps);
  d.data.list = [{ title: '周末球友赛' }]; d.data.next = { title: '周末球友赛', opp: 'Bob' };
  assert.deepStrictEqual(plain(d.onShareAppMessage()), { title: 'LULU 网球 · 一起来打球', path: '/pages/draw/draw', imageUrl: '/images/share-home.jpg' });
  // 朋友圈：没有 query（不带任何参数），封面是 1:1 方图
  assert.deepStrictEqual(plain(d.onShareTimeline()), { title: 'LULU 网球 · 一起来打球', imageUrl: '/images/share-timeline.jpg' });
  for (const f of ['images/share-home.jpg', 'images/share-timeline.jpg']) {
    const img = path.resolve(__dirname, '..', f);
    assert.ok(fs.existsSync(img) && fs.statSync(img).size <= 80 * 1024, f + ' 在包里、不超过 80KB');
  }
  // 其他页面不开朋友圈
  const app = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'app.json'), 'utf8'));
  const allP = (app.pages || []).concat((app.subpackages || []).flatMap((s) => (s.pages || []).map((p) => `${s.root}/${p}`)));
  allP.filter((p) => p !== 'pages/draw/draw').forEach((p) => {
    assert.ok(!/onShareTimeline/.test(fs.readFileSync(path.resolve(__dirname, '..', p + '.js'), 'utf8')), p + ' 不开朋友圈');
  });
});

test('朋友圈单页模式（场景 1154）：活动首页只显示固定介绍，不读缓存、不调云函数；app 不校验成员（单页模式不能跳准入页）', () => {
  const boom = () => { throw new Error('单页模式不应读取数据'); };
  const deps = {
    '../../utils/db': new Proxy({}, { get: () => boom }),
    '../../utils/event': {}, '../../utils/next-match': new Proxy({}, { get: () => boom }),
    '../../utils/timeline': { isTimeline: () => true },
  };
  let stopped = 0;
  const d = load('pages/draw/draw.js', { stopPullDownRefresh() { stopped++; } }, 'Page', deps);
  d.onLoad(); d.onShow(); d.onPullDownRefresh();
  assert.strictEqual(d.data.timeline, true); assert.strictEqual(d.data.loading, false); assert.strictEqual(stopped, 1);
  const xml = fs.readFileSync(path.resolve(__dirname, '..', 'pages/draw/draw.wxml'), 'utf8');
  assert.ok(/<view wx:if="\{\{timeline\}\}" class="page">/.test(xml) && /<block wx:else>/.test(xml), '单页模式和正常页面分开');
  // utils/timeline.js：只认启动场景 1154
  const tl = (scene) => { const ctx = { module: { exports: {} }, wx: { getLaunchOptionsSync: () => ({ scene }) } };
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'utils/timeline.js'), 'utf8'), ctx); return ctx.module.exports.isTimeline(); };
  assert.strictEqual(tl(1154), true); assert.strictEqual(tl(1007), false); assert.strictEqual(tl(1001), false);
  // app.onShow：单页模式直接返回，不查隐私指引、不调 member.check（两者都在 return 之后）
  const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(/onShow\(\) \{\s*if \(require\('\.\/utils\/timeline'\)\.isTimeline\(\)\) return;[^\n]*\n\s*require\('\.\/utils\/privacy'\)\.ensure\(\);\n\s*require\('\.\/utils\/member'\)\.check\(\);/.test(appSrc));
});

test('打开的页面不存在（已删除的挑战书等旧分享卡片）：进活动首页，不停在微信的「页面不存在」', () => {
  let def;
  const tabs = [];
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'app.js'), 'utf8'), {
    App: (d) => { def = d; }, wx: { switchTab: (o) => tabs.push(o.url) }, console,
  });
  def.onPageNotFound({ path: 'pages/challenge/challenge', query: { from: '小明' }, isEntryPage: true });
  assert.deepStrictEqual(tabs, ['/pages/draw/draw']);
});

test('场地表单：旧的场地文字和 location 里的旧地图文字不回填；新选的地点名称和地址随表单提交（云端检测后才保存）', () => {
  const wx = { chooseLocation({ success }) { success({ latitude: 32, longitude: 122, name: '用户编辑的地图名', address: '用户编辑的地图地址' }); } };
  const c = load('pkg-manage/components/event-form/event-form.js', wx, 'Component');
  let value;
  c.triggerEvent = (_, v) => { value = plain(v); };
  c.init({ date: '2026-11-14', venue: '旧自定义球场', location: { latitude: 31, longitude: 121, name: '旧地图文字' } });
  assert.strictEqual(value.venue, '');
  assert.deepStrictEqual(value.location, { latitude: 31, longitude: 121 });
  assert.strictEqual(value.place, null);
  assert.strictEqual(c.data.locText, '已选择地图位置');
  c.pickLocation();
  assert.strictEqual(value.venue, '');
  assert.deepStrictEqual(value.location, { latitude: 32, longitude: 122 });
  assert.deepStrictEqual(value.place, { name: '用户编辑的地图名', address: '用户编辑的地图地址' });
  assert.strictEqual(c.data.locText, '用户编辑的地图名');
  c.onCourt({ detail: { value: '3' } });
  assert.strictEqual(value.venue, '3 号场');
  c.clearLocation();
  assert.strictEqual(value.location, null); assert.strictEqual(value.place, null); assert.strictEqual(value.venue, '3 号场');
  // 编辑已有活动：显示云端保存过的地点名称
  c.init({ date: '2026-11-14', location: { latitude: 31, longitude: 121 }, place: { name: '已保存的地点', address: '某路 1 号' } });
  assert.strictEqual(c.data.locText, '已保存的地点');
  assert.deepStrictEqual(value.place, { name: '已保存的地点', address: '某路 1 号' });
});

test('分享封面：只画日期、时间、人数和活动形式（不画活动名称、昵称），报名人数和页面一致', () => {
  const Card = require('../utils/share-card');
  const d = { status: 'signup', date: '2026-11-21', startTime: '14:00', title: '用户填的名称', entrants: ['张三'] };
  const a = Card.cardInfo(d, { people: 10, cap: 8, wait: 2 });
  assert.deepStrictEqual(plain(a), { date: '11月21日', sub: '周六 14:00', tag: '报名中', label: '已报名', num: '8', unit: '/ 8 人', extra: '候补 2 人' });
  assert.deepStrictEqual(plain(Card.cardInfo({ status: 'signup' }, { people: 3 })), { date: '时间待定', sub: '', tag: '报名中', label: '已报名', num: '3', unit: '人', extra: '' });
  assert.deepStrictEqual(plain(Card.cardInfo({ status: 'playing', date: '2026-1-5' }, { entrants: 4, unit: '队' })), { date: '1月5日', sub: '周一', tag: '', label: '参加', num: '4', unit: '队', extra: '' });
  // 已出对阵：右边写活动形式（报名中右边留给候补人数）
  for (const [mode, t] of [['groups_ko', '小组赛＋淘汰赛'], ['groups', '小组赛'], ['bracket', '淘汰赛'], ['redblue', '红蓝对抗']]) {
    assert.strictEqual(Card.cardInfo({ status: 'drawn', mode }, { entrants: 8, unit: '队' }).extra, t);
    assert.strictEqual(Card.cardInfo({ status: 'signup', mode }, { people: 3 }).extra, '');
  }
  // 画的时候只出现这些固定格式的文字
  const texts = [];
  const noop = () => {};
  const ctx = new Proxy({}, { get: (o, k) => k === 'fillText' ? (t) => texts.push(t)
    : k === 'measureText' ? (t) => ({ width: String(t).length * 40 })
    : k === 'createLinearGradient' ? () => ({ addColorStop: noop }) : (k in o ? o[k] : noop), set: (o, k, v) => { o[k] = v; return true; } });
  Card.paint(ctx, a);
  assert.deepStrictEqual(texts, ['LULU 网球', '报名中', '11月21日', '周六 14:00', '已报名', '8', '/ 8 人', '候补 2 人']);
  assert.ok(!texts.some((t) => /用户填的名称|张三|小组赛|淘汰赛|圈/.test(t)));
  // 活动详情页：报名人数变了才重画，分享时没画好就等它（微信最多等 3 秒），否则用固定封面
  const view = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.js'), 'utf8');
  assert.ok(/imageUrl: this\.cover \|\| Card\.FALLBACK/.test(view) && /promise: this\.drawCover\(\)/.test(view));
  assert.ok(!/COVER_DELAY_MS|setTimeout\(r, COVER/.test(view), '进页面不在后台画封面（2026-12-06 安卓往上滑卡一下）');
  assert.ok(/<canvas wx:if="\{\{cvOn\}\}" type="2d" id="share-cv"/.test(fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.wxml'), 'utf8')), '画布要画时才放上去');
  assert.ok(fs.existsSync(path.join(__dirname, '..', Card.FALLBACK)));
  // 有底图（界面配图 share-bg）：先铺底图，不再画渐变和左上的小球，文字照旧
  assert.ok(fs.existsSync(path.join(__dirname, '..', Card.BG)) && fs.statSync(path.join(__dirname, '..', Card.BG)).size < 80 * 1024);
  const calls = [], texts2 = [];
  const ctx2 = new Proxy({}, { get: (o, k) => k === 'fillText' ? (t) => texts2.push(t)
    : k === 'measureText' ? (t) => ({ width: String(t).length * 40 })
    : ['drawImage', 'createLinearGradient', 'arc'].indexOf(k) >= 0 ? () => { calls.push(k); return { addColorStop: noop }; }
    : (k in o ? o[k] : noop), set: (o, k, v) => { o[k] = v; return true; } });
  const bg = {};
  Card.paint(ctx2, a, bg);
  assert.strictEqual(calls[0], 'drawImage');
  assert.ok(calls.indexOf('createLinearGradient') < 0 && calls.indexOf('arc') < 0, '有底图不画渐变和小球');
  assert.deepStrictEqual(texts2, texts);
});

test('分享封面底图：画布能加载就用，加载失败或超时（1.5 秒）、基础库没有 createImage 时返回空，照旧画渐变', async () => {
  const Card = require('../utils/share-card');
  assert.strictEqual(await Card.loadBg({}), null);
  const ok = await Card.loadBg({ createImage: () => { const img = {}; setTimeout(() => img.onload(), 0); return img; } });
  assert.ok(ok && ok.src === Card.BG);
  assert.strictEqual(await Card.loadBg({ createImage: () => { const img = {}; setTimeout(() => img.onerror(), 0); return img; } }), null);
});

/* ---------- 种子设置（原「分开排位」）：叫法改成种子，生成逻辑和数据结构不变 ---------- */
const tap = (dataset) => ({ currentTarget: { dataset } });
function seedPage(extraDeps) {
  const toasts = [];
  const fail = (t) => { throw new Error('不应出错：' + (t.content || t.title)); };
  const wx = { setStorageSync() {}, getStorageSync: () => ({}), setNavigationBarTitle() {}, showToast: (t) => toasts.push(t.title), showModal: fail, vibrateShort() {}, pageScrollTo() {}, redirectTo() {}, navigateBack() {} };
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', extraDeps, { setTimeout: () => {}, console });
  p.selected = []; p.seeds = []; p.players = []; p.date = '2026-11-22';
  p.setData({ canPublish: true, entry: 'pick' });
  return { p, toasts };
}
// 淘汰赛的位置：1 号种子在上半区第一个签位，2 号种子在下半区
const halves = (lines, seedNo) => { const i = lines.findIndex((x) => x && x.seed === seedNo); return i < lines.length / 2 ? 'top' : 'bottom'; };

test('种子选手（单打手选）：点选、取消、上移调整顺序，1、2 号种子分在上下半区', () => {
  const { p, toasts } = seedPage();
  p.players = ['A', 'B', 'C', 'D', 'E', 'F']; p.selected = p.players.slice();
  p.refresh();
  assert.strictEqual(p.data.seedChips.length, 6);
  p.toggleSeed(tap({ name: 'C' })); p.toggleSeed(tap({ name: 'A' })); p.toggleSeed(tap({ name: 'E' }));
  assert.deepStrictEqual(plain(p.data.seedList.map((x) => [x.seed, x.name])), [[1, 'C'], [2, 'A'], [3, 'E']]);
  p.seedUp(tap({ i: 1 }));
  assert.deepStrictEqual(plain(p.seeds), ['A', 'C', 'E']);
  p.toggleSeed(tap({ name: 'C' })); // 取消后后面的顺延
  assert.deepStrictEqual(plain(p.data.seedList.map((x) => [x.seed, x.name])), [[1, 'A'], [2, 'E']]);
  assert.strictEqual(p.data.seedChips.find((x) => x.name === 'E').seed, 2);
  assert.match(p.data.seedInfo, /^建议选 2 位，最多 4 位$/);
  assert.match(p.data.info, /首轮 2 个轮空（种子优先轮空）/);
  p.toggleSeed(tap({ name: 'B' })); p.toggleSeed(tap({ name: 'D' })); p.toggleSeed(tap({ name: 'F' })); // 8 签最多 4 个
  assert.strictEqual(p.seeds.length, 4); assert.strictEqual(toasts.pop(), '最多选 4 位种子选手');
  for (let k = 0; k < 20; k++) {
    const before = toasts.length;
    p.doDraw();
    assert.strictEqual(toasts.length, before, '生成预览不报错');
    const lines = p.data.preview.lines;
    assert.deepStrictEqual(plain(p.data.preview.seeds), ['A', 'E', 'B', 'D'], '保存的仍是 seeds 名单');
    assert.strictEqual(lines[0].name, 'A'); assert.strictEqual(lines[0].seed, 1);
    assert.strictEqual(halves(lines, 1), 'top'); assert.strictEqual(halves(lines, 2), 'bottom');
    assert.strictEqual(lines.find((x) => x && x.seed === 2).name, 'E');
    assert.strictEqual(lines[1].bye, true, '1 号种子优先轮空');
  }
  p.autoSeeds();
  assert.strictEqual(toasts.pop(), '已按水平推荐 2 位种子选手');
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/draw-new/draw-new.wxml'), 'utf8');
  assert.ok(/\{\{type === 'single' \? '种子选手' : '种子队伍'\}\}/.test(xml) && /\{\{item\.seed\}\} 号种子/.test(xml) && !/分开排位|号位/.test(xml));
});

test('补录活动：历史日期和手动调整后的签位原样保存，交换轮空不会丢掉球员', async () => {
  let saved;
  const { p } = seedPage({ '../../utils/db': { addDraw: async (draw) => { saved = draw; return { id: 'past' }; } } });
  p.players = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  p.selected = p.players.slice();
  p.seeds = ['A'];
  p.info = { date: '2026-11-21' };
  p.setData({ title: '上次活动' });
  p.refresh();
  p.doDraw(tap({ manual: 'yes' }));
  const names = () => plain(p.data.preview.lines.map((line) => line.name || '轮空'));
  assert.deepStrictEqual(names(), ['A', '轮空', 'B', 'C', 'D', 'E', 'F', 'G'], '起始：1 号种子优先轮空，其余按名单顺序');
  const place = (i, j) => p.setManualSlot({ ...tap({ i }), detail: { value: String(j) } });
  place(3, 0); // 把 A 放在第 4 个位置
  place(2, 7); // 轮空换到第 3 个位置
  await p.save();
  assert.strictEqual(saved.date, '2026-11-21');
  assert.deepStrictEqual(plain(saved.lines.map((line) => line.name || '轮空')), ['C', 'B', '轮空', 'A', 'D', 'E', 'F', 'G']);
  assert.strictEqual(saved.lines[3].seed, 1);
  assert.deepStrictEqual(plain(p.data.manualIndexes), [2, 1, 7, 0, 3, 4, 5, 6]);
});

test('手动排对阵的起始位置：轮空分散开（不会两个轮空碰在一起，也没有人连着两轮轮空直接进最后一轮），名字按名单顺序', () => {
  const { p } = seedPage();
  p.players = ['A', 'B', 'C', 'D', 'E'];
  p.selected = p.players.slice();
  p.seeds = [];
  p.refresh();
  p.doDraw(tap({ manual: 'yes' }));
  const lines = p.data.preview.lines;
  assert.strictEqual(lines.length, 8);
  for (let i = 0; i < 8; i += 2) assert.ok(!(lines[i].bye && lines[i + 1].bye), '第一轮没有轮空对轮空');
  assert.deepStrictEqual(plain(lines.filter((x) => x.name).map((x) => x.name)), ['A', 'B', 'C', 'D', 'E']);
});

test('种子队伍（双打按队设置）：按队伍点选和推荐，分组按蛇形分配', () => {
  const { p, toasts } = seedPage();
  p.setType(tap({ v: 'double' }));
  p.setMode(tap({ v: 'groups' })); p.setGroups(tap({ v: 2 }));
  p.players = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']; p.selected = p.players.slice();
  p.refresh();
  const teams = ['A / B', 'C / D', 'E / F', 'G / H'];
  assert.deepStrictEqual(plain(p.data.seedChips.map((x) => x.name)), teams, '种子按队伍选，不按个人');
  p.toggleSeed(tap({ name: 'G / H' })); p.toggleSeed(tap({ name: 'C / D' }));
  assert.deepStrictEqual(plain(p.data.seedList.map((x) => [x.seed, x.name])), [[1, 'G / H'], [2, 'C / D']]);
  assert.match(p.data.seedInfo, /^建议选 2 支，最多 4 支$/);
  p.toggleSeed(tap({ name: 'A / B' }));
  p.doDraw();
  const pv = p.data.preview;
  assert.deepStrictEqual(plain(pv.seeds), ['G / H', 'C / D', 'A / B']);
  assert.deepStrictEqual(plain(pv.teams['G / H']), ['G', 'H']);
  const groupOf = (name) => pv.groups.findIndex((g) => g.members.some((m) => m.name === name && m.seed));
  assert.deepStrictEqual([groupOf('G / H'), groupOf('C / D'), groupOf('A / B')], [0, 1, 1], '蛇形：1→A，2→B，3→B');
  p.autoSeeds();
  assert.strictEqual(toasts.pop(), '已按水平推荐 2 支种子队伍');
  p.setType(tap({ v: 'single' }));
  assert.deepStrictEqual(plain(p.seeds), [], '换单双打后清空种子');
});

test('报名后：按水平推荐种子，发起人可以取消、换人、调整顺序再生成，名单里去掉的人不再是种子', async () => {
  let sent = null;
  const players = ['Ann', 'Ben', 'Cat', 'Dan', 'Eve'].map((name, i) => ({ name, uid: 'u' + i, level: [3, 4.5, 2.5, 4, 3.5][i] }));
  const deps = {
    '../../utils/member': { status: async () => ({ status: 'active', isAdmin: true }), knownActive: () => false, isAdminLocal: () => false },
    '../../utils/db': {
      cachedPlayersFull: () => [], fetchPlayersFull: async () => players, fetchMatches: async () => [],
      getDraw: async () => ({ _id: 'd1', title: '周日内部赛', mode: 'bracket', size: 8, type: 'single', status: 'signup' }),
      fetchSignups: async () => players.map((x, i) => ({ _id: 's' + i, _openid: x.uid, name: x.name, createdAt: i })),
      generateDraw: async (id, draw) => { sent = { id, draw }; },
    },
  };
  const { p, toasts } = seedPage(deps);
  p.setData({ canPublish: false });
  await p.onLoad({ id: 'd1' });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(p.data.fromSignup, true);
  assert.deepStrictEqual(plain(p.seeds), ['Ben', 'Dan'], '按水平推荐 2 位');
  p.toggleSeed(tap({ name: 'Dan' })); p.toggleSeed(tap({ name: 'Eve' })); p.toggleSeed(tap({ name: 'Dan' }));
  p.seedUp(tap({ i: 1 }));
  assert.deepStrictEqual(plain(p.data.seedList.map((x) => x.seed + ' 号种子 ' + x.name)), ['1 号种子 Eve', '2 号种子 Ben', '3 号种子 Dan']);
  p.togglePlayer(tap({ name: 'Ben' })); // 发起人把 Ben 从名单里去掉
  assert.deepStrictEqual(plain(p.seeds), ['Eve', 'Dan']);
  p.doDraw();
  assert.strictEqual(p.data.preview.lines.find((x) => x && x.seed === 1).name, 'Eve');
  await p.save();
  assert.strictEqual(toasts.pop(), '已生成');
  assert.strictEqual(sent.id, 'd1');
  assert.deepStrictEqual(plain(sent.draw.seeds), ['Eve', 'Dan']);
  assert.ok(sent.draw.lines.some((x) => x && x.name === 'Dan' && x.seed === 2));
});

test('成员管理：顶部数出没填性别的球友（含还没设置资料、加入时留了昵称的），可以只看他们；设置性别走 setMemberGender，没资料的先确认', async () => {
  const calls = [];
  let sheet, modal;
  const active = [{ uid: 'a', nickname: 'Ann', gender: 'f' }, { uid: 'b', nickname: 'Bob', gender: '' }, { uid: 'c', nickname: '', name: '', gender: '' }, { uid: 'd', nickname: 'Dan' }, { uid: 'j', nickname: '', name: '杰娃儿' }];
  const cloud = viaCall({ call: async (action, data) => { calls.push([action, data]); return action === 'listMembers' ? { active, pending: [], others: [], candidates: [] } : { ok: true }; } });
  const v = load('pkg-manage/members/members.js', { showToast() {}, showActionSheet: (o) => { sheet = o; }, showModal: (o) => { modal = o; } }, 'Page', { '../../utils/cloud': cloud });
  await v.load();
  assert.deepStrictEqual([v.data.noGender, v.data.activeList.length], [3, 5], '加入时也没留昵称的不算');
  v.toggleNoGender();
  assert.deepStrictEqual(v.data.activeList.map((m) => m.uid), ['b', 'd', 'j']);
  await v.setGender({ currentTarget: { dataset: { uid: 'b', name: 'Bob' } } });
  sheet.success({ tapIndex: 1 });
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(plain(calls.find((c) => c[0] === 'setMemberGender')), ['setMemberGender', { uid: 'b', gender: 'f' }]);
  assert.strictEqual(v.data.onlyNoGender, true, '刷新后仍只看没填的');
  await v.setGender({ currentTarget: { dataset: { uid: 'a', name: 'Ann', gender: 'f' } } });
  assert.match(sheet.alertText, /现在是女/, '改已有的性别时写出现在是什么');
  // 还没设置资料的：先弹窗说明会替 TA 建资料，取消就不选
  sheet = null;
  const p1 = v.setGender({ currentTarget: { dataset: { uid: 'j', name: '杰娃儿', fresh: true } } });
  assert.match(modal.content, /杰娃儿/);
  modal.success({ confirm: false }); await p1;
  assert.strictEqual(sheet, null);
  const p2 = v.setGender({ currentTarget: { dataset: { uid: 'j', name: '杰娃儿', fresh: true } } });
  modal.success({ confirm: true }); await p2;
  sheet.success({ tapIndex: 0 });
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(plain(calls.filter((c) => c[0] === 'setMemberGender').pop()), ['setMemberGender', { uid: 'j', gender: 'm' }]);
  v.toggleNoGender();
  assert.strictEqual(v.data.activeList.length, 5);
});

test('成员管理：成员列表默认显示 10 人，上拉触底（onReachBottom）先出跳动的小点、0.6 秒后再加载 10 人；刷新保持已展开的人数，切「只看他们」回到 10 人（2026-12-03）', async () => {
  const clock = require('./fake-clock')();
  const active = [];
  for (let i = 1; i <= 23; i++) active.push({ uid: 'u' + i, nickname: '球友' + i, gender: i % 2 ? 'm' : '' });
  const cloud = viaCall({ call: async (action) => (action === 'listMembers' ? { active, pending: [], others: [], candidates: [] } : { ok: true }) });
  const wxm = { showToast() {}, showModal() {} };
  const v = load('pkg-manage/members/members.js', wxm, 'Page', { '../../utils/cloud': cloud }, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  const sd = v.setData; v.setData = function (p, cb) { sd.call(this, p); if (cb) cb(); }; // 和真机一样执行回调
  await v.load();
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeMore, v.data.d.active.length], [10, true, 23], '默认 10 人');
  v.onReachBottom();
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeMore], [10, true], '不在成员分页时触底不加载');
  v.setData({ tab: 'active' });
  v.onReachBottom();
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeLoading], [10, true], '触底：先出跳动的小点');
  v.onReachBottom(); // 正在加载时再触底不重复加
  await clock.wait(600);
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeMore, v.data.activeLoading], [20, true, false], '0.6 秒后再加载 10 人');
  await v.load();
  assert.strictEqual(v.data.activeList.length, 20, '刷新（审核、移除、设置性别后）保持已展开的人数');
  v.onReachBottom();
  await clock.wait(600);
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeMore], [23, false], '加载完其余 3 人');
  v.onReachBottom();
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeLoading], [23, false], '全部显示完：不再出小点');
  v.toggleNoGender();
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeMore, v.data.noGender], [10, true, 11], '只看没填性别的：回到 10 人');
  const mw = fs.readFileSync(path.join(__dirname, '../pkg-manage/members/members.wxml'), 'utf8');
  assert.ok(!/more-bar|加载更多/.test(mw) && /wx:if="\{\{activeLoading\}\}" class="load-dots"/.test(mw), '只靠上拉，不放「加载更多」条；加载中是跳动的小点');
  // 不满一屏（滚不动、触发不了上拉）时直接再加载，直到能滚动或全部显示完
  let pageH = 500;
  wxm.createSelectorQuery = () => ({ select: () => ({ boundingClientRect: (cb) => ({ exec: () => cb({ height: pageH }) }) }) });
  wxm.getWindowInfo = () => ({ windowHeight: 800 });
  v.toggleNoGender(); // 回到全部、10 人
  v.fillScreen();
  assert.deepStrictEqual([v.data.activeList.length, v.data.activeMore], [23, false], '页面一直不满一屏：加载到全部');
  pageH = 1200;
  v.toggleNoGender(); v.toggleNoGender();
  v.fillScreen();
  assert.strictEqual(v.data.activeList.length, 10, '满一屏：不动，等上拉');
});

test('成员管理：运营统计「出勤活跃」的成员明细也是先显示 10 人、上拉触底再加载 10 人；切筛选回到 10 人，别的分页触底不动（2026-12-04）', async () => {
  const clock = require('./fake-clock')();
  const active = [];
  for (let i = 1; i <= 23; i++) active.push({ uid: 'u' + i, nickname: '球友' + i, gender: 'm' });
  const cloud = viaCall({ call: async (action) => (action === 'listMembers' ? { active, pending: [], others: [], candidates: [] } : { ok: true }) });
  const wxm = { showToast() {}, showModal() {} };
  const v = load('pkg-manage/members/members.js', wxm, 'Page', { '../../utils/cloud': cloud }, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
  const sd = v.setData; v.setData = function (p, cb) { sd.call(this, p); if (cb) cb(); };
  await v.load();
  v.opsRaw = { draws: [], matches: [], players: [], stops: [], dropped: [] };
  v.setData({ tab: 'ops' });
  v.computeOps(v.data.opsYear);
  assert.deepStrictEqual([v.data.opsMembers.length, v.data.opsMore, v.data.opsCount], [10, true, 23], '默认 10 人，标题写全部人数');
  assert.deepStrictEqual([v.data.opsTab, v.data.opsTabs.map((x) => x.label)], ['members', ['出勤活跃', '活动人数', '年度导出']], '打开先看出勤活跃');
  v.setOpsTab({ currentTarget: { dataset: { v: 'draws' } } });
  v.onReachBottom();
  assert.strictEqual(v.data.opsLoading, false, '在「活动人数」时触底不加载');
  v.setOpsTab({ currentTarget: { dataset: { v: 'members' } } });
  v.onReachBottom();
  assert.deepStrictEqual([v.data.opsMembers.length, v.data.opsLoading], [10, true], '触底：先出跳动的小点');
  await clock.wait(600);
  assert.deepStrictEqual([v.data.opsMembers.length, v.data.opsMore, v.data.opsLoading, v.data.activeList.length], [20, true, false, 10], '0.6 秒后再加载 10 人，成员分页不受影响');
  v.computeOps(v.data.opsYear);
  assert.strictEqual(v.data.opsMembers.length, 20, '刷新保持已展开的人数');
  v.setOpsFilter({ currentTarget: { dataset: { v: 'cold' } } });
  assert.deepStrictEqual([v.data.opsMembers.length, v.data.opsMore, v.data.opsCount], [10, true, 23], '切筛选回到 10 人');
  v.onReachBottom();
  v.setOpsTab({ currentTarget: { dataset: { v: 'export' } } });
  await clock.wait(600);
  assert.deepStrictEqual([v.data.opsMembers.length, v.data.opsLoading], [10, false], '加载中切走：不再加载、小点收起');
  const mw = fs.readFileSync(path.join(__dirname, '../pkg-manage/members/members.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{opsLoading\}\}" class="load-dots"/.test(mw) && /\{\{opsCount\}\} 人/.test(mw));
});

test('成员管理：运营统计「活动人数」按平均人数画横条，没成局的另外写，不再显示成局率', () => {
  const v = load('pkg-manage/members/members.js', { showToast() {} }, 'Page', { '../../utils/cloud': viaCall({ call: async () => ({}) }) });
  const sd = v.setData; v.setData = function (p, cb) { sd.call(this, p); if (cb) cb(); };
  const names = (n) => Array.from({ length: n }, (_, i) => '球友' + i);
  v.opsRaw = { matches: [], players: [], stops: [], dropped: [{ date: '2026-11-15', startTime: '15:00', level: null }, { date: '2026-11-18', startTime: '19:30', level: null }],
    draws: [{ _id: 'a', date: '2026-11-14', startTime: '09:00', status: 'drawn', entrants: names(8) }, { _id: 'b', date: '2026-11-14', startTime: '15:00', status: 'drawn', entrants: names(16) }] };
  v.computeOps(2026);
  const row = (l) => { const r = v.data.opsSlots.find((x) => x.label === l); return [r.note, r.people, r.w]; };
  assert.deepStrictEqual(row('周末上午'), ['1 场', '8 人', 50]);
  assert.deepStrictEqual(row('周末下午'), ['1 场 · 另有 1 场没成局', '16 人', 100]);
  const none = v.data.opsSlots.find((x) => x.people === '—');
  assert.deepStrictEqual([none.note, none.w], ['1 场没成局', 0]);
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/members/members.wxml'), 'utf8');
  assert.ok(!/成局率|正式成员|item\.rate|formRate/.test(xml) && /overview\.formedTotal\}\}<\/view><view class="ohg-l">活动场数/.test(xml));
});

test('管理员代报名：选人弹层多选（单打多人、双打连选多队、搭档界面取消退回、点已选撤整队），确定后逐条调用 adminAddSignup 并只刷新一次名单', async () => {
  const calls = [], modals = [], toasts = [];
  let loadingCount = 0, nextRes = () => ({ ok: true });
  const wx = {
    showToast: (t) => toasts.push(t.title),
    showLoading() { loadingCount++; },
    hideLoading() { loadingCount = Math.max(0, loadingCount - 1); },
    showModal: (o) => { modals.push({ title: o.title, content: o.content }); if (o.success) o.success({ confirm: true }); },
  };
  const members = [
    { uid: 'dan', nickname: 'Dan', gender: 'm' },
    { uid: 'carl', nickname: 'Carl', gender: 'm' },
    { uid: 'ann', nickname: 'Ann', gender: 'f' },
    { uid: 'bob', nickname: 'Bob', gender: 'm' },
    { uid: 'x', nickname: '' },
  ];
  const cloud = viaCall({
    call: async (action, data) => {
      calls.push([action, plain(data || {})]);
      if (action === 'listMembers') return { active: members };
      return nextRes(data);
    },
  });
  const v = load('pages/draw-view/draw-view.js', wx, 'Page', { '../../utils/cloud': cloud });
  let reloaded = 0;
  Object.assign(v, { id: 'd1', signupRows: [{ _openid: 'bob', partnerId: '' }], loadSignups: async () => { reloaded++; } });
  v.setData({ canEdit: true, signing: true, isDouble: false });

  // 1) 单打多选两人 → 确定 → 确认框含两人 → 按顺序两次 adminAddSignup、只刷新一次名单
  await v.openAdminSignup();
  assert.strictEqual(v.data.adminSheet.multi, true);
  assert.deepStrictEqual(v.data.adminSheet.list.map((m) => [m.name, m.g]), [['Ann', '女'], ['Carl', '男'], ['Dan', '男']], '已报名的、没设置资料的不出现，按名字排');
  // 没选人点确定：轻提示、弹层不关、不调用
  v.confirmAdminSignup();
  assert.strictEqual(toasts.pop(), '还没有选球友');
  assert.ok(v.data.adminSheet, '没选人弹层不关');
  assert.ok(!calls.some((c) => c[0] === 'adminAddSignup'));
  v.adminPick({ detail: { uid: 'carl' } });
  v.adminPick({ detail: { uid: 'ann' } });
  assert.strictEqual(v.data.adminSheet.sub, '已选 2 人');
  assert.deepStrictEqual(v.data.adminSheet.list.map((m) => [m.uid, m.on, m.tag]), [
    ['ann', true, '2'], ['carl', true, '1'], ['dan', false, ''],
  ]);
  nextRes = (d) => (d.playerId === 'ann' ? { ok: true, waiting: true } : { ok: true });
  v.confirmAdminSignup();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(v.data.adminSheet, null);
  assert.match(modals.pop().content, /Carl、Ann/);
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'adminAddSignup').map((c) => c[1]), [
    { drawId: 'd1', playerId: 'carl', partnerId: '' },
    { drawId: 'd1', playerId: 'ann', partnerId: '' },
  ]);
  assert.strictEqual(reloaded, 1, '只刷新一次名单');
  assert.strictEqual(toasts.pop(), '已添加 2 条，其中 1 条进候补');
  assert.strictEqual(v.data.adminBusy, false);

  // 2) 双打连选两队（一队带搭档、一队不带搭档），中间搭档界面 close 退回主界面、已选保留；点已选的人撤掉整队
  calls.length = 0; reloaded = 0; nextRes = () => ({ ok: true });
  v.setData({ isDouble: true });
  await v.openAdminSignup();
  v.adminPick({ detail: { uid: 'ann' } });
  assert.deepStrictEqual([v.data.adminSheet.title, v.data.adminSheet.extra, v.data.adminSheet.multi], ['选择 Ann 的搭档', '不带搭档', false]);
  assert.deepStrictEqual(v.data.adminSheet.list.map((m) => m.uid), ['carl', 'dan'], '搭档不能选自己');
  v.adminPick({ detail: { uid: 'carl' } });
  assert.strictEqual(v.data.adminSheet.sub, '已选 1 队');
  // 选 Dan 进搭档界面，点取消只退回主界面、第一队保留
  v.adminPick({ detail: { uid: 'dan' } });
  assert.strictEqual(v.data.adminSheet.multi, false);
  v.closeAdminSheet();
  assert.strictEqual(v.data.adminSheet.multi, true, '搭档界面取消退回主界面');
  assert.strictEqual(v.data.adminSheet.sub, '已选 1 队', '已选保留');
  // 再选 Dan 点「不带搭档」→ 第二队
  v.adminPick({ detail: { uid: 'dan' } });
  v.adminSolo();
  assert.strictEqual(v.data.adminSheet.sub, '已选 2 队');
  assert.deepStrictEqual(v.data.adminSheet.list.map((m) => [m.uid, m.on, m.tag]), [
    ['ann', true, '第 1 队'], ['carl', true, '第 1 队'], ['dan', true, '第 2 队'],
  ]);
  // 点已选的 Carl 撤掉第一队（Ann / Carl 一起取消），Dan 变成第 1 队
  v.adminPick({ detail: { uid: 'carl' } });
  assert.strictEqual(v.data.adminSheet.sub, '已选 1 队');
  assert.deepStrictEqual(v.data.adminSheet.list.map((m) => [m.uid, m.on, m.tag]), [
    ['ann', false, ''], ['carl', false, ''], ['dan', true, '第 1 队'],
  ]);
  // 重新把 Ann / Carl 加上，确认提交两队
  v.adminPick({ detail: { uid: 'ann' } });
  v.adminPick({ detail: { uid: 'carl' } });
  v.confirmAdminSignup();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.match(modals.pop().content, /Dan、Ann \/ Carl/);
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'adminAddSignup').map((c) => c[1]), [
    { drawId: 'd1', playerId: 'dan', partnerId: '' },
    { drawId: 'd1', playerId: 'ann', partnerId: 'carl' },
  ]);
  assert.strictEqual(reloaded, 1);

  // 3) 其中一条抛错：弹窗列出「名字：原因」和「其余已添加」，其余照常添加
  calls.length = 0; reloaded = 0; modals.length = 0;
  nextRes = (d) => { if (d.playerId === 'ann') throw new Error('只有男球员可以报名'); return { ok: true }; };
  v.setData({ isDouble: false });
  await v.openAdminSignup();
  v.adminPick({ detail: { uid: 'ann' } });
  v.adminPick({ detail: { uid: 'carl' } });
  v.confirmAdminSignup();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(reloaded, 1);
  const errModal = modals.pop();
  assert.strictEqual(errModal.title, '有 1 条没加进报名名单');
  assert.match(errModal.content, /Ann：只有男球员可以报名\n其余已添加/);
  assert.strictEqual(calls.filter((c) => c[0] === 'adminAddSignup').length, 2, '一条失败后继续添加下一条');

  // 4) 全是 already 的轻提示
  calls.length = 0; nextRes = () => ({ ok: true, already: true });
  await v.openAdminSignup();
  v.adminPick({ detail: { uid: 'carl' } });
  v.confirmAdminSignup();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(toasts.pop(), '选的球友已在名单里');

  // 5) 关掉弹层不调用；不是管理员打不开
  calls.length = 0;
  await v.openAdminSignup(); v.adminPick({ detail: { uid: 'ann' } }); v.closeAdminSheet();
  assert.strictEqual(v.data.adminSheet, null);
  assert.ok(!calls.some((c) => c[0] === 'adminAddSignup'), '关掉弹层不添加');
  v.setData({ canEdit: false }); calls.length = 0;
  await v.openAdminSignup();
  assert.deepStrictEqual(calls, []);
});

test('管理员移除报名：按报名记录多选（双打一队一项、候补标出），确认后一次调用 adminRemoveSignup 并刷新名单；不是管理员、没读完不打开', async () => {
  const calls = [], modals = [], toasts = [];
  let confirmIt = true;
  const wx = {
    showToast: (t) => toasts.push(t.title), showLoading() {}, hideLoading() {},
    showModal: (o) => { modals.push({ title: o.title, content: o.content }); if (o.success) o.success({ confirm: confirmIt }); },
  };
  const cloud = viaCall({ call: async (action, data) => { calls.push([action, plain(data || {})]); return { removed: (data.signupIds || []).length }; } });
  const v = load('pages/draw-view/draw-view.js', wx, 'Page', { '../../utils/cloud': cloud });
  let reloaded = 0;
  Object.assign(v, { id: 'd1', loadSignups: async () => { reloaded++; } });
  const team = (id, ps, waiting) => ({ _id: id, waiting, members: ps.map(([uid, name, gender]) => ({ uid, name, gender })) });
  v.setData({ canEdit: true, signing: true, ready: true, isDouble: true, signups: [
    team('s1', [['ann', 'Ann', '女'], ['bob', 'Bob', '男']], false),
    team('s2', [['carl', 'Carl', '男']], false),
    team('s3', [['dan', 'Dan', '男'], ['eve', 'Eve', '女']], true),
  ] });
  await v.openAdminRemove();
  assert.deepStrictEqual(v.data.rmSheet.list.map((m) => [m.uid, m.av, m.name, m.g, m.tag]), [
    ['s1', 'ann', 'Ann / Bob', '', ''], ['s2', 'carl', 'Carl', '男', ''], ['s3', 'dan', 'Dan / Eve', '', '候补'],
  ]);
  v.confirmAdminRemove();
  assert.strictEqual(toasts.pop(), '还没有选球友');
  assert.ok(v.data.rmSheet, '没选人弹层不关');
  v.rmPick({ detail: { uid: 's3' } });
  v.rmPick({ detail: { uid: 's1' } });
  v.rmPick({ detail: { uid: 's2' } });
  v.rmPick({ detail: { uid: 's2' } }); // 再点一次取消
  assert.strictEqual(v.data.rmSheet.sub, '已选 2 队');
  assert.deepStrictEqual(v.data.rmSheet.list.map((m) => [m.on, m.tag]), [[true, '2'], [false, ''], [true, '1']]);
  v.confirmAdminRemove();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(v.data.rmSheet, null);
  assert.match(modals.pop().content, /Dan \/ Eve、Ann \/ Bob.*连同搭档/);
  assert.deepStrictEqual(calls, [['adminRemoveSignup', { drawId: 'd1', signupIds: ['s3', 's1'] }]]);
  assert.strictEqual(reloaded, 1);
  assert.strictEqual(toasts.pop(), '已移除 2 条');
  assert.strictEqual(v.data.adminBusy, false);
  // 确认框点取消：不调用
  calls.length = 0; confirmIt = false;
  await v.openAdminRemove(); v.rmPick({ detail: { uid: 's2' } }); v.confirmAdminRemove();
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(calls, []);
  // 关掉弹层清空已选；不是管理员、报名已截止都打不开
  v.closeRmSheet();
  assert.strictEqual(v.data.rmSheet, null);
  v.setData({ canEdit: false }); await v.openAdminRemove();
  assert.strictEqual(v.data.rmSheet, null);
  v.setData({ canEdit: true, signing: false }); await v.openAdminRemove();
  assert.strictEqual(v.data.rmSheet, null);
});

test('调整活动对阵：保留现有签位和双打搭档，手动交换后保存实际位置和对阵版本', async () => {
  const draw = {
    _id: 'd1', status: 'drawn', mode: 'bracket', type: 'double', size: 4, drawVersion: 3, rosterVersion: 2,
    title: '双打活动', entrants: ['Ann / Ben', 'Cat / Dan'], teams: { 'Ann / Ben': ['Ann', 'Ben'], 'Cat / Dan': ['Cat', 'Dan'] },
    lines: [{ bye: true }, { name: 'Cat / Dan' }, { name: 'Ann / Ben' }, { bye: true }],
  };
  let saved;
  const { p } = seedPage({
    '../../utils/db': {
      getDraw: async () => draw, fetchPlayersFull: async () => [], fetchSignups: async () => [], fetchMatches: async () => [],
      generateDraw: async (id, data, manual) => { saved = { id, data, manual }; },
    },
  });
  p.drawId = 'd1';
  p.setData({ fromSignup: true, manualOnly: true });
  await p.loadSignups();
  assert.deepStrictEqual(plain(p.data.preview.lines), draw.lines);
  p.setManualSlot({ ...tap({ i: 1 }), detail: { value: '0' } });
  await p.save();
  assert.deepStrictEqual([saved.id, saved.data.drawVersion, saved.data.rosterVersion, saved.manual], ['d1', 3, 2, true]);
  assert.deepStrictEqual(plain(saved.data.teams), draw.teams);
  assert.deepStrictEqual(plain(saved.data.lines), [{ bye: true }, { name: 'Ann / Ben' }, { name: 'Cat / Dan' }, { bye: true }]);
});

test('已生成对阵重新分组（2026-12-14 方案 A）：4 组×3 人改成 3 组×4 人，支持随机分组后手动微调，锁定项点不乱改种子', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `球友${i + 1}`);
  const draw = {
    _id: 'd12', status: 'drawn', mode: 'groups_ko', type: 'single', groupCount: 4, advance: 2, drawVersion: 2, rosterVersion: 5,
    title: '第3站 混单 周赛', entrants: names, seeds: ['球友1', '球友2', '球友3', '球友4'],
    groups: [0, 1, 2, 3].map((g) => ({ name: String.fromCharCode(65 + g) + ' 组', members: names.slice(g * 3, g * 3 + 3).map((name) => ({ name })) })),
  };
  let saved;
  const { p } = seedPage({
    '../../utils/db': {
      getDraw: async () => draw, fetchPlayersFull: async () => [], fetchSignups: async () => [], fetchMatches: async () => [],
      generateDraw: async (id, data, manual) => { saved = { id, data, manual }; },
    },
  });
  p.drawId = 'd12';
  p.setData({ fromSignup: true, manualOnly: true });
  await p.loadSignups();
  assert.strictEqual(p.data.editingMatchups, true);
  assert.strictEqual(p.data.preview.groups.length, 4, '刚进来先显示原 4 组手动预览');

  // 点锁定的活动形式 / 单双打不会生效，也不会清空已选种子
  p.setMode(tap({ v: 'redblue' }));
  p.setType(tap({ v: 'double' }));
  assert.strictEqual(p.data.mode, 'groups_ko');
  assert.strictEqual(p.data.type, 'single');
  assert.strictEqual(p.seeds.length, 4, '点锁定选项不能清空种子');

  // 改成 3 组并打开单淘汰空位补人：清空旧 4 组预览、出现空位开关、支持随机分组
  p.setGroups(tap({ v: 3 }));
  assert.strictEqual(p.data.groupCount, 3);
  assert.strictEqual(p.data.preview, null, '改组数后清空旧 4 组预览');
  assert.strictEqual(p.data.canFill, true, '3 组×4 人进入 8 签有 2 个空位可补');
  p.setFill(tap({ v: '1' }));
  assert.strictEqual(p.data.fillByes, true);
  p.doDraw(); // 随机分组
  assert.strictEqual(p.data.manualOpts.length, 0);
  assert.strictEqual(p.data.preview.groups.length, 3);
  assert.deepStrictEqual(p.data.preview.groups.map((g) => g.members.length), [4, 4, 4]);
  const seedGroups = ['球友1', '球友2', '球友3'].map((s) => p.data.preview.groups.findIndex((g) => g.members.some((m) => m.name === s)));
  assert.deepStrictEqual(seedGroups, [0, 1, 2], '1/2/3 号种子分散到 A/B/C 三组');

  // 随机分组后切手动分组：直接沿用刚刚随机出来的 3 组，方便微调
  const beforeManual = plain(p.data.preview.groups);
  p.doDraw(tap({ manual: 'yes' }));
  assert.deepStrictEqual(plain(p.data.preview.groups), beforeManual, '切手动分组沿用刚才随机出的 3 组');
  assert.strictEqual(p.data.manualOpts.length, 12);
  p.doDraw(); // 再切回随机分组保存，仍走 manual=true（非发起人管理员可用）
  await p.save();
  assert.deepStrictEqual([saved.id, saved.data.groupCount, saved.data.fillByes, saved.data.drawVersion, saved.manual], ['d12', 3, true, 2, true]);
  assert.strictEqual(saved.data.groups.length, 3);

  // 活动详情按钮文案与模板放行检查
  const nw = fs.readFileSync(path.resolve(__dirname, '..', 'pkg-manage/draw-new/draw-new.wxml'), 'utf8');
  assert.ok(/fromSignup && !editingMatchups \? 'locked'/.test(nw));
  assert.ok(/wx:if="\{\{mode !== 'redblue' && \(!manualOnly \|\| editingMatchups\)\}\}"/.test(nw));
  const dv = fs.readFileSync(path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js'), 'utf8');
  assert.ok(/editMatchupsText: E\.isRedblue\(d\) \? '重新分队 \/ 调整对阵' : E\.hasGroups\(d\) \? '重新分组 \/ 调整对阵' : '调整对阵'/.test(dv));
});

test('活动详情分享封面（2026-12-06 安卓往上滑卡一下）：进页面不画，点分享时才放上画布现画；同一份内容只画一次，人数变了重画', async () => {
  let drawn = 0, queried = 0;
  const wx = {
    setNavigationBarTitle() {},
    createSelectorQuery: () => { const q = { in: () => q, select: () => q, fields: () => q, exec: (cb) => { queried++; cb([{ node: { id: 'cv' } }]); } }; return q; },
  };
  const v = load('pages/draw-view/draw-view.js', wx, 'Page', {
    '../../utils/share-card': { FALLBACK: '/fb.jpg', cardInfo: (d, c) => ({ n: (c || {}).entrants || 0 }), render: async (cv, info) => { drawn++; assert.strictEqual(cv.id, 'cv'); return '/tmp/cover-' + info.n + '.jpg'; } },
  });
  v.setData = function (o, cb) { Object.assign(this.data, o); if (cb) cb(); };
  v.d = { status: 'playing' }; v.id = 'd1'; v.data.draw = { title: '周赛' };
  v.shareCounts = { entrants: 8 };
  v.makeCover();
  await Promise.resolve();
  assert.deepStrictEqual([drawn, !!v.data.cvOn], [0, false], '进页面不画、不放画布');
  const r = v.onShareAppMessage();
  assert.strictEqual(r.imageUrl, '/fb.jpg');
  assert.strictEqual((await r.promise).imageUrl, '/tmp/cover-8.jpg');
  assert.deepStrictEqual([drawn, v.data.cvOn], [1, true]);
  assert.strictEqual(v.onShareAppMessage().imageUrl, '/tmp/cover-8.jpg', '画过就直接用');
  v.makeCover(); // 内容没变
  assert.strictEqual(v.onShareAppMessage().imageUrl, '/tmp/cover-8.jpg');
  v.shareCounts = { entrants: 9 }; v.makeCover();
  assert.strictEqual((await v.onShareAppMessage().promise).imageUrl, '/tmp/cover-9.jpg', '人数变了重画');
  assert.deepStrictEqual([drawn, queried], [2, 1], '画布只取一次');
});

test('分享封面（审查修复）：画失败下次分享重画；画到一半人数变了，新的一张排在后面画，不会两次同时用一块画布', async () => {
  let fail = true, active = 0, maxActive = 0, gate;
  const wx = {
    setNavigationBarTitle() {},
    createSelectorQuery: () => { const q = { in: () => q, select: () => q, fields: () => q, exec: (cb) => cb([{ node: { id: 'cv' } }]) }; return q; },
  };
  const v = load('pages/draw-view/draw-view.js', wx, 'Page', {
    '../../utils/share-card': {
      FALLBACK: '/fb.jpg', cardInfo: (d, c) => ({ n: (c || {}).entrants || 0 }),
      render: async (cv, info) => {
        active++; maxActive = Math.max(maxActive, active);
        try {
          if (gate) await gate.p;
          if (fail) throw new Error('画布还没好');
          return '/tmp/cover-' + info.n + '.jpg';
        } finally { active--; }
      },
    },
  });
  v.setData = function (o, cb) { Object.assign(this.data, o); if (cb) cb(); };
  v.d = { status: 'playing' }; v.id = 'd1'; v.data.draw = { title: '周赛' };
  v.shareCounts = { entrants: 8 }; v.makeCover();
  assert.strictEqual((await v.onShareAppMessage().promise).imageUrl, '/fb.jpg', '画失败：这次用固定封面');
  fail = false;
  assert.strictEqual((await v.onShareAppMessage().promise).imageUrl, '/tmp/cover-8.jpg', '下次分享重画');
  // 画到一半人数变了
  v.shareCounts = { entrants: 9 }; v.makeCover();
  let release; gate = { p: new Promise((r) => { release = r; }) };
  const first = v.onShareAppMessage().promise;
  v.shareCounts = { entrants: 10 }; v.makeCover();
  const second = v.onShareAppMessage().promise;
  release(); gate = null;
  await first;
  assert.strictEqual((await second).imageUrl, '/tmp/cover-10.jpg', '新内容的封面');
  assert.strictEqual(maxActive, 1, '同一时间只在画布上画一张');
});

test('旧活动的种子名单：活动详情按「N 号种子」显示，单打叫种子选手、双打叫种子队伍；活动列表卡片精简不再显示种子数', async () => {
  const show = async (d) => {
    const deps = {
      '../../utils/db': { fetchDrawDetail: async () => ({ draw: d, profile: null, signups: [] }), matchesShared: async () => [], playersShared: async () => [], myOpenid: async () => 'x' },
      '../../utils/member': { isAdminLocal: () => false },
    };
    const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, 'Page', deps);
    v.id = d._id; v.makeCover = () => {}; v.renderSchedule = () => {};
    await v.load();
    assert.strictEqual(v.data.error, '');
    return v.data;
  };
  // 旧版本创建的活动：没有 type 字段（按单打）、seeds 只是名字数组
  const single = await show({ _id: 'old1', title: '老活动', mode: 'bracket', size: 8, status: 'drawn', entrants: ['老张', '老李', '小王'], seeds: ['老张', '老李'], lines: [] });
  assert.strictEqual(single.seedLabel, '种子选手');
  assert.deepStrictEqual(plain(single.seedRows), [{ no: 1, name: '老张' }, { no: 2, name: '老李' }]);
  const dbl = await show({ _id: 'old2', title: '老双打', mode: 'groups', groupCount: 2, type: 'double', status: 'drawn', entrants: ['A / B', 'C / D'], seeds: ['C / D'], groups: [] });
  assert.strictEqual(dbl.seedLabel, '种子队伍');
  assert.deepStrictEqual(plain(dbl.seedRows), [{ no: 1, name: 'C / D' }]);
  const none = await show({ _id: 'old3', title: '没种子', mode: 'bracket', size: 8, status: 'drawn', entrants: ['A', 'B'], lines: [] });
  assert.deepStrictEqual(plain(none.seedRows), []);
  const xml = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{seedRows\.length\}\}"/.test(xml) && /\{\{item\.no\}\} 号种子 \{\{item\.name\}\}/.test(xml) && !/分开排位/.test(xml));

  const list = load('pages/draw/draw.js', { showToast() {} }, 'Page', {
    '../../utils/member': { statusCached: async () => ({ status: 'active', isAdmin: false }) },
    '../../utils/db': {
      drawsShared: async () => [
        { _id: 'old1', title: '老活动', mode: 'bracket', size: 8, status: 'drawn', entrants: ['老张', '老李', '小王'], seeds: ['老张', '老李'] },
        { _id: 'old2', title: '老双打', mode: 'groups', groupCount: 2, type: 'double', status: 'drawn', entrants: ['A / B', 'C / D'], seeds: ['C / D'] },
        { _id: 'old3', title: '没种子', mode: 'bracket', size: 8, status: 'drawn', entrants: ['A', 'B'] },
      ],
      matchesShared: async () => [], myOpenid: async () => 'x', fetchMySignups: async () => [],
    },
  });
  await list.load();
  const meta = Object.fromEntries(list.data.shown.map((x) => [x._id, x.tags.join(' · ')]));
  assert.strictEqual(meta.old1, '单打 · 淘汰赛');
  assert.strictEqual(meta.old2, '双打 · 小组赛');
  assert.strictEqual(meta.old3, '单打 · 淘汰赛');
  assert.ok(!/种子/.test(meta.old1) && !/种子/.test(meta.old2) && !/种子/.test(meta.old3), '活动列表卡片不再显示种子数');
});

/* ---------- 成员内约球：建议水平、剩余名额、四人双打 ---------- */
test('活动表单：选了日期显示那天几个人方便（常打时间）；工作日白天、没人选、以前的日期不显示', () => {
  const E = require('../utils/event');
  assert.deepStrictEqual([['2027-01-09'], ['2027-01-10', '09:00'], ['2027-01-08'], ['2027-01-08', '19:00'], ['2027-01-08', '09:00'], ['']].map((a) => (E.freeSlotOf(...a) || {}).v),
    ['sat', 'sun', 'wd', 'wd', undefined, undefined]);
  const c = load('pkg-manage/components/event-form/event-form.js', {}, 'Component');
  c.triggerEvent = () => {};
  c.free = { wd: 3, sat: 12, sun: 0 };
  const at = (date, startTime) => { c.init({ date, startTime }); return c.data.freeText; };
  assert.deepStrictEqual([at('2099-01-03'), at('2099-01-04'), at('2099-01-05', '19:00'), at('2099-01-05', '09:00'), at('2020-01-04')], ['周六 12 人方便', '', '工作日晚上 3 人方便', '', '']);
  c.free = null; // 旧版云函数读不到
  assert.strictEqual(at('2099-01-03'), '');
});
test('挑人时那天方便的（常打时间）单独分一组、排前面，名字后面不加标签；三处入口都有；换日期跟着换，旧版云函数读不到就照旧', async () => {
  const E = require('../utils/event'), SP = require('../utils/sign-picks');
  const pool = [{ uid: 'a', name: 'Ann' }, { uid: 'b', name: 'Bob' }, { uid: 'c', name: 'Cat' }], who = { wd: [], sat: ['c'], sun: ['b', 'c'] };
  const tags = (l) => plain(l.map((m) => [m.name, m.free]));
  const sat = E.freeSlotOf('2099-01-03'), marked = SP.markFree(pool, who, sat);
  assert.deepStrictEqual(tags(marked), [['Cat', '周六方便'], ['Ann', ''], ['Bob', '']]);
  assert.deepStrictEqual(tags(SP.markFree(marked, who, E.freeSlotOf('2099-01-04'))), [['Bob', '周日方便'], ['Cat', '周日方便'], ['Ann', '']], '换了日期重新标');
  assert.deepStrictEqual(tags(SP.markFree(marked, null, sat)), [['Ann', ''], ['Bob', ''], ['Cat', '']]);
  const heads = (l) => plain(l.map((m) => (m.head ? `${m.head.t} ${m.head.n}` : '')));
  const picked = SP.grouped(SP.listOf(marked, [SP.row(pool[2], null)], false));
  assert.deepStrictEqual([heads(picked), picked.map((m) => m.tag)], [['周六方便 1', '其他球友 2', ''], ['1', '', '']], '选中的顺序号照旧');
  assert.deepStrictEqual(heads(SP.grouped(SP.markFree(pool, null, sat))), ['', '', ''], '没有人方便就不分组');
  const ms = load('pkg-manage/components/member-sheet/member-sheet.js', {}, 'Component');
  ms.data.list = SP.listOf(marked, [], false); ms.data.title = 'T';
  ms.filter();
  assert.deepStrictEqual(heads(ms.data.shown), ['周六方便 1', '其他球友 2', '']);
  ms.filter('an');
  assert.deepStrictEqual(heads(ms.data.shown), [''], '搜索后只剩其他人：不写组名');
  const active = pool.map((m) => ({ uid: m.uid, nickname: m.name, gender: 'm' }));
  const cloud = (old) => viaCall({ call: async (a) => { if (a === 'listMembers') return { active }; if (old) throw new Error('未知操作'); return { counts: {}, who }; } });
  // 活动详情「＋ 添加报名」
  for (const [old, want] of [[false, ['Cat', 'Ann', 'Bob']], [true, ['Ann', 'Bob', 'Cat']]]) {
    const v = load('pages/draw-view/draw-view.js', { showToast() {} }, 'Page', { '../../utils/cloud': cloud(old) });
    Object.assign(v, { id: 'd1', signupRows: [], d: { date: '2099-01-03' } });
    v.setData({ canEdit: true, signing: true, isDouble: false });
    await v.openAdminSignup();
    assert.deepStrictEqual(plain(v.data.adminSheet.list.map((m) => m.name)), want);
  }
  // 新建活动：「邀请球友」的名单、「先加入的球友」
  const p = load('pkg-manage/draw-new/draw-new.js', { showToast() {}, setStorageSync() {}, showLoading() {}, hideLoading() {} }, 'Page', { '../../utils/cloud': cloud(false) }, { setTimeout: () => 0, clearTimeout() {}, console });
  p.selected = []; p.seeds = []; p.players = ['Ann', 'Bob', 'Cat']; p.nameUid = { Ann: 'a', Bob: 'b', Cat: 'c' }; p.date = '2098-12-01'; p.tiers = {}; p.poolTiers = {};
  p.setData({ canPublish: true, title: 'T', entry: 'pick', type: 'single', mode: 'bracket' });
  p.onInfo({ detail: { date: '2099-01-03' } });
  await p.loadFree();
  const chips = () => plain(p.data.chips.map((x) => [x.name, x.free]));
  assert.deepStrictEqual(chips(), [['Cat', '周六方便'], ['Ann', ''], ['Bob', '']]);
  p.onInfo({ detail: { date: '2099-01-04' } });
  assert.deepStrictEqual(chips(), [['Bob', '周日方便'], ['Cat', '周日方便'], ['Ann', '']]);
  assert.deepStrictEqual(heads(p.data.chips), ['周日方便 2', '', '其他球友 1']);
  assert.deepStrictEqual(p.players, ['Ann', 'Bob', 'Cat'], '只改显示顺序');
  await p.openPre();
  assert.deepStrictEqual(tags(p.data.preSheet.list), [['Bob', '周日方便'], ['Cat', '周日方便'], ['Ann', '']]);
});

test('建议水平表单：选项沿用自评等级；只选一头时另一头取同一档，始终最低 ≤ 最高；可以清除；旧活动按没设置', () => {
  const R = require('../utils/rating');
  const c = load('pkg-manage/components/event-form/event-form.js', {}, 'Component');
  let value;
  c.triggerEvent = (_, v) => { value = plain(v); };
  assert.deepStrictEqual(plain(c.data.levelOpts), R.SELF_LEVELS.map((x) => x.t));
  const at = (v) => ({ detail: { value: String(R.SELF_LEVELS.findIndex((x) => x.v === v)) } });
  c.init({ date: '2026-11-29' });
  assert.strictEqual(value.level, null); assert.strictEqual(c.data.levelView, null);
  c.onLevelMin(at(2.5));
  assert.deepStrictEqual(value.level, { min: 2.5, max: 2.5 });
  c.onLevelMax(at(3));
  assert.deepStrictEqual(value.level, { min: 2.5, max: 3 });
  assert.deepStrictEqual(plain(c.data.levelView), { min: '2.5', max: '3.0', minIndex: 2, maxIndex: 3 });
  c.onLevelMin(at(3.5)); // 最低选得比最高高：最高跟过去
  assert.deepStrictEqual(value.level, { min: 3.5, max: 3.5 });
  c.onLevelMax(at(3)); // 最高选得比最低低：最低跟过去
  assert.deepStrictEqual(value.level, { min: 3, max: 3 });
  c.clearLevel();
  assert.strictEqual(value.level, null); assert.strictEqual(c.data.levelView, null);
  c.onLevelMax(at(4)); // 只选最高
  assert.deepStrictEqual(value.level, { min: 4, max: 4 });
  // 编辑已有活动：回填；旧活动没有或存着不合法的值，按没设置
  c.init({ date: '2026-11-29', level: { min: 2, max: 3.5 } });
  assert.deepStrictEqual(value.level, { min: 2, max: 3.5 });
  c.init({ date: '2026-11-29', level: { min: 4, max: 2 } });
  assert.strictEqual(value.level, null);
  c.init({ date: '2026-11-29' });
  assert.strictEqual(value.level, null);
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/event-form/event-form.wxml'), 'utf8');
  assert.ok(/建议水平/.test(xml) && /bindchange="onLevelMin"/.test(xml) && /bindchange="onLevelMax"/.test(xml) && /bindtap="clearLevel"/.test(xml));
});

test('创建和编辑：建议水平随表单提交；编辑时明确带上（清空 = null），不合法的不提交', async () => {
  const sent = [];
  const deps = { '../../utils/db': {
    addDraw: async (d) => { sent.push(['add', plain(d)]); return { id: 'n1' }; },
    updateDrawInfo: async (id, info) => { sent.push(['edit', plain(info)]); return {}; },
  } };
  const toasts = [];
  const wx = { showToast: (t) => toasts.push(t.title), showModal() {}, redirectTo() {}, navigateBack() {}, setStorageSync() {} };
  const p = load('pkg-manage/draw-new/draw-new.js', wx, 'Page', deps, { setTimeout: () => {}, console });
  p.selected = []; p.seeds = []; p.players = []; p.date = '2026-11-22';
  p.setData({ canPublish: true, title: '周日约球' });
  p.onInfo({ detail: { date: '2026-11-30', level: { min: 2.5, max: 3 } } });
  await p.publishSignup();
  assert.deepStrictEqual(sent.pop()[1].level, { min: 2.5, max: 3 });
  p.leaving = false; // 建好后页面就跳走了：这里接着用同一页，当作重新打开
  p.onInfo({ detail: { date: '2026-11-30', level: null } });
  await p.publishSignup();
  assert.strictEqual(sent.pop()[1].level, null);
  p.leaving = false;
  p.onInfo({ detail: { date: '2026-11-30', level: { min: 3.5, max: 3 } } });
  await p.publishSignup();
  assert.strictEqual(sent.length, 0); assert.match(toasts.pop(), /最低不能高于最高/);

  const e = load('pkg-manage/event-edit/event-edit.js', wx, 'Page', deps, { setTimeout: () => {}, console });
  e.id = 'd1'; e.setData({ title: '周日约球' });
  e.info = { date: '2026-11-30', level: { min: 3, max: 3 } };
  await e.save();
  assert.deepStrictEqual(sent.pop()[1].level, { min: 3, max: 3 });
  e.leaving = false; // 保存后页面就返回了：这里接着用同一页，当作重新打开
  e.info = { date: '2026-11-30', level: null };
  await e.save();
  const cleared = sent.pop()[1];
  assert.ok('level' in cleared && cleared.level === null, '清空时明确传 null，云端才会移除');
  e.leaving = false;
  e.info = { date: '2026-11-30', level: { min: 2.2, max: 3 } };
  await e.save();
  assert.strictEqual(sent.length, 0); assert.match(toasts.pop(), /选项/);
});

test('双打报名上限：多一个「2 队」（4 人），组数跟着减到放得下；单打没有「2 队」', () => {
  const { p, toasts } = seedPage();
  p.setData({ entry: 'signup' });
  const pick = (v) => tap({ v });
  assert.ok(p.data.limits.indexOf(2) < 0, '单打没有 2');
  p.setMode(pick('groups')); p.setType(pick('double'));
  assert.deepStrictEqual(plain(p.data.limits), [0, 2, 6, 8, 12, 16, 24, 32]);
  assert.strictEqual(p.data.groupCount, 4);
  p.setLimit(pick(2));
  assert.strictEqual(p.data.limit, 2); assert.strictEqual(p.data.groupCount, 1, '2 队只能分 1 组');
  assert.match(toasts.pop(), /最多分 1 组/);
  p.setGroups(pick(2)); // 放不下：不改
  assert.strictEqual(p.data.groupCount, 1); assert.match(toasts.pop(), /最多分 1 组/);
  const s = p.settings();
  assert.strictEqual(s.limit, 2); assert.strictEqual(s.type, 'double'); assert.strictEqual(s.groupCount, 1);
  assert.strictEqual(require('../utils/event').capacityOf(s), 4);
  p.setType(pick('single'));
  assert.ok(p.data.limits.indexOf(2) < 0); assert.strictEqual(p.data.limit, 0, '切回单打，2 队的上限作废');
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/draw-new/draw-new.wxml'), 'utf8');
  assert.ok(!/满了之后还能报名/.test(xml), '报名上限下面不放解释文字（2026-12-06）');
});

test('活动详情和列表：显示建议水平和报名情况（还差 / 已满 / 候补），没设置建议水平整行不显示', async () => {
  const show = async (d, signups) => {
    const deps = {
      '../../utils/db': {
        fetchDrawDetail: async () => ({ draw: d, profile: null, signups }), matchesShared: async () => [], myOpenid: async () => 'x',
        fetchPlayersFull: async () => [], playersShared: async () => [], cachedPlayersFull: () => [], cachedMatches: () => [], profilesOf: () => ({}),
      },
      '../../utils/member': { isAdminLocal: () => false },
    };
    const v = load('pages/draw-view/draw-view.js', { setNavigationBarTitle() {} }, 'Page', deps);
    v.id = d._id; v.makeCover = () => {}; v.renderSchedule = () => {};
    await v.load();
    assert.strictEqual(v.data.error, '');
    return v.data;
  };
  const su = (rows) => rows.map((r, i) => Object.assign({ _id: 's' + i, createdAt: i + 1, drawId: 'x1' }, r));
  const dbl = { _id: 'x1', title: '四人双打', status: 'signup', mode: 'groups', groupCount: 1, type: 'double', limit: 2, level: { min: 2.5, max: 3 } };
  let v = await show(dbl, su([{ name: 'A', partner: 'B' }, { name: 'C' }]));
  assert.strictEqual(v.levelText, '2.5–3.0');
  assert.strictEqual(v.signText, '已报名 3/4 人 · 还差 1 人'); assert.strictEqual(v.full, false);
  assert.strictEqual(v.metaSign, ' · 报名中'); assert.strictEqual(v.metaHide, false);
  assert.ok(/<view class="h-meta">\{\{meta\}\}\{\{metaHide \? '' : metaSign\}\}<\/view>/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'pages/draw-view/draw-view.wxml'), 'utf8')));
  assert.match(v.signNote, /带搭档报名会进候补/);
  v = await show(dbl, su([{ name: 'A', partner: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }, { name: 'F' }]));
  assert.strictEqual(v.signText, '已满 · 候补 2 人'); assert.strictEqual(v.full, true);
  assert.strictEqual(v.metaHide, true, '名额占满：头卡说明行不再写「报名中」（2026-12-02 用户要求）');
  assert.deepStrictEqual(v.signups.map((x) => x.waiting), [false, false, false, true, true]);
  // 剩 1 个名额、最前面的候补是两人一组：不写「还差」，报名按钮是排队候补
  v = await show(dbl, su([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D', partner: 'E' }]));
  assert.strictEqual(v.signText, '已报名 3/4 人 · 候补 2 人'); assert.strictEqual(v.full, true);
  assert.strictEqual(v.metaHide, false, '还剩 1 个名额（候补是两人一组）：照旧写报名中，和活动首页一致');
  assert.match(v.signNote, /新报名也排在候补后面/);
  // 不设上限、没设建议水平（旧活动）
  v = await show({ _id: 'x2', title: '老活动', status: 'signup', mode: 'groups', groupCount: 2, type: 'single' }, su([{ name: 'A' }, { name: 'B' }]));
  assert.strictEqual(v.levelText, ''); assert.strictEqual(v.signText, '已报名 2 人'); assert.strictEqual(v.signNote, '');
  const xml = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{levelText\}\}"[^>]*>建议水平 \{\{levelText\}\}/.test(xml));
  assert.ok(/\{\{signText\}\}/.test(xml) && /wx:if="\{\{signing && signNote\}\}"/.test(xml));

  const list = load('pages/draw/draw.js', { showToast() {} }, 'Page', {
    '../../utils/member': { statusCached: async () => ({ status: 'active', isAdmin: false }) },
    '../../utils/db': {
      drawsShared: async () => [
        { _id: 'a', title: '约球', mode: 'groups', groupCount: 1, type: 'double', status: 'signup', level: { min: 2.5, max: 3 } },
        { _id: 'b', title: '只建议 3.0', mode: 'groups', groupCount: 1, type: 'single', status: 'signup', level: { min: 3, max: 3 } },
        { _id: 'c', title: '老活动', mode: 'bracket', size: 8, status: 'signup' },
        { _id: 'd', title: '已出对阵不显示建议水平', mode: 'groups_ko', groupCount: 2, type: 'single', status: 'drawn', entrants: ['A', 'B', 'C', 'D'], level: { min: 2.5, max: 3 } },
      ],
      matchesShared: async () => [], myOpenid: async () => 'x', fetchMySignups: async () => [],
    },
  });
  await list.load();
  const meta = Object.fromEntries(list.data.shown.map((x) => [x._id, x.tags.join(' · ')]));
  // 2026-12-01 卡片改版：建议水平只在活动详情里看，列表卡片不再写
  assert.strictEqual(meta.a, '双打 · 小组赛');
  assert.strictEqual(meta.b, '单打 · 小组赛');
  assert.strictEqual(meta.c, '单打 · 淘汰赛');
  assert.strictEqual(meta.d, '单打 · 小组赛＋淘汰赛');
  assert.ok(!Object.values(meta).some((t) => /建议/.test(t)));
});

test('活动首页报名行（2026-12-01 改版）：叠放前 4 位头像 + 「已报名/名额」，满了右上角写「已满」，右边只放一样（我已报名 / 候补中 / 候补 N 人）；旧版云函数没有 signBrief 照旧显示「已报名」小标签', async () => {
  const brief = (used, cap, waiting, n) => ({ used, cap, waiting, people: ['a', 'b', 'c', 'd', 'e'].slice(0, n).map((u) => ({ u, n: u.toUpperCase() })) });
  const list = load('pages/draw/draw.js', { showToast() {} }, 'Page', {
    '../../utils/member': { statusCached: async () => ({ status: 'active', isAdmin: false }) },
    '../../utils/db': {
      drawsShared: async () => [
        { _id: 'm', title: '我报了', mode: 'bracket', size: 8, status: 'signup', startTime: '09:00', place: { name: '麓湖网球中心' }, signBrief: brief(6, 8, 0, 5) },
        { _id: 'w', title: '我在候补', mode: 'bracket', size: 2, status: 'signup', signBrief: brief(2, 2, 1, 3) },
        { _id: 'f', title: '满了', mode: 'bracket', size: 2, status: 'signup', signBrief: brief(2, 2, 2, 4) },
        { _id: 'g', title: '刚好满', mode: 'bracket', size: 4, status: 'signup', signBrief: brief(4, 4, 0, 4) },
        { _id: 'e', title: '没人', mode: 'groups', groupCount: 1, status: 'signup', signBrief: brief(0, 0, 0, 0) },
        { _id: 'o', title: '旧云函数', mode: 'bracket', size: 8, status: 'signup' },
        { _id: 'x', title: '提前结束', mode: 'bracket', size: 8, status: 'signup', endedAt: 1, signBrief: brief(1, 8, 0, 1) },
      ],
      matchesShared: async () => [], myOpenid: async () => 'me',
      fetchMySignups: async () => [{ drawId: 'm' }, { drawId: 'w', waiting: true }, { drawId: 'o' }],
    },
  });
  await list.load();
  const by = Object.fromEntries(list.list.map((x) => [x._id, x])); // 全部活动（页面一页只显示 5 个）
  assert.deepStrictEqual(by.m.sign.avs.map((a) => a.uid), ['a', 'b', 'c', 'd'], '最多 4 个头像');
  assert.deepStrictEqual([by.m.sign.used, by.m.sign.cap, by.m.sign.mine, by.m.sign.wait], [6, '/8', '✓ 已报名', '']);
  assert.strictEqual(JSON.stringify(by.m.roleTags), '[]', '有报名行就不再另起一行「已报名」');
  assert.strictEqual(by.m.where, '09:00 · 麓湖网球中心');
  assert.deepStrictEqual([by.w.sign.mine, by.w.sign.wait], ['候补中', '']);
  assert.deepStrictEqual([by.f.sign.mine, by.f.sign.wait, by.f.status.text], ['', '候补 2 人', '已满'], '满了有候补：右上角已满，右边写候补人数');
  assert.deepStrictEqual([by.g.sign.used, by.g.sign.cap, by.g.status.text, by.g.status.cls], [4, '/4', '已满', ''], '刚好报满：右上角写「已满」、不是黄绿的报名中，人数照旧（2026-12-02 用户要求）');
  assert.deepStrictEqual([by.m.status.text, by.e.status.text], ['报名中', '报名中'], '没满 / 不限人数照旧报名中');
  assert.ok(!/d-full/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'pages/draw/draw.wxml'), 'utf8')), '人数那里不再写已满（右上角写了）');
  assert.deepStrictEqual([by.e.sign.empty, by.e.sign.cap, by.e.where], [true, '', ''], '不限人数只写人数，没有时间地点不显示那一行');
  assert.strictEqual(by.o.sign, null);
  assert.strictEqual(JSON.stringify(by.o.roleTags), '["已报名"]');
  assert.strictEqual(by.x.sign, null, '提前结束的不画报名行');
  const xml = require('fs').readFileSync(require('path').join(__dirname, '..', 'pages/draw/draw.wxml'), 'utf8');
  assert.ok(/<pl-av [^>]*class="d-av"/.test(xml) && /class="d-sign \{\{item\.st\}\} /.test(xml) && !/item\.meta/.test(xml) && !/item\.progress\}/.test(xml));
  assert.strictEqual(by.m.sign.unit, '\u00a0人', '数字和「人」之间用不换行空格（普通空格会被吞掉）');
  assert.strictEqual(by.x.status.text, '提前结束', '提前结束写在右上角状态里，不再另起一行');;
});

module.exports = T;
