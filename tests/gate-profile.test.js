// 第一次打开、还没设置资料的先去资料页一次（昵称预填、性别必选，可以稍后再设置），完成后回到原来的页面；资料页的公开展示授权
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));
// 虚拟时间（tests/fake-clock.js）：保存后延时返回等不用真的等；页面上下文里的 setTimeout 也用它
const clock = require('./fake-clock')();
const { setTimeout, clearTimeout } = clock;
const tick = (ms) => clock.wait(ms || 0);

function load(file, wx, deps, globals) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), Object.assign({
    require: (id) => (deps && deps[id]) || createRequire(filename)(id), wx, Page: (d) => { def = d; }, setTimeout, clearTimeout, console,
  }, globals));
  return Object.assign({}, def, { data: plain(def.data), setData(p) { Object.keys(p).forEach((k) => { this.data[k] = p[k]; }); } });
}

// modal：{ titles: [] 记下弹过的标题, consent: 资料页「是否开启公开展示？」点哪个（true 开启 / false 暂不开启 / 'fail' 关掉） }
function wxStub(store, nav, modal) {
  modal = modal || { titles: [], consent: false };
  return {
    getStorageSync: (k) => store[k] || '', removeStorageSync: (k) => { delete store[k]; }, setStorageSync: (k, v) => { store[k] = v; },
    reLaunch: (o) => nav.push(o.url), switchTab: (o) => nav.push('tab:' + o.url), navigateBack: () => nav.push('back'),
    showToast() {},
    showModal(o) {
      modal.titles.push(o.title);
      if (o.title === '是否开启公开展示？') {
        assert.deepStrictEqual([o.confirmText, o.cancelText], ['开启展示', '暂不开启']);
        assert.ok([...o.confirmText].length <= 4 && [...o.cancelText].length <= 4, '按钮最多 4 个字');
        if (modal.consent === 'fail') { if (o.fail) o.fail({}); } else if (o.success) o.success({ confirm: modal.consent === true, cancel: modal.consent !== true });
        if (o.complete) o.complete({});
        return;
      }
      if (modal.cancel && modal.cancel.includes(o.title)) { (o.complete || o.success || (() => {}))({ confirm: false, cancel: true }); return; }
      (o.complete || o.success || (() => {}))({ confirm: true });
    },
    showLoading() {}, hideLoading() {}, showActionSheet() {}, hideShareMenu() {},
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }),
  };
}

function profile(store, nav, saved, modal, existing) {
  return load('pkg-manage/profile/profile.js', wxStub(store, nav, modal), {
    '../../utils/db': {
      cachedProfile: () => null, getMyProfile: async () => existing || null, myOpenid: async () => 'lin', setShown: async () => {},
      saveMyProfile: async (p) => { saved.push(plain(p)); },
    },
    '../../utils/cloud': { call: async () => ({}) },
    '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, subs: new Set() },
    '../../utils/member': { statusCached: async () => ({ name: '小林' }) },
  }, { getCurrentPages: () => (store.__pages || [{}]) });
}

test('报名时还没资料：活动详情带去资料页（from=signup）昵称预填、性别必选，存好回到活动详情；没有「稍后再设置」', async () => {
  const store = { __pages: [{ route: 'pages/draw-view/draw-view' }, { route: 'pkg-manage/profile/profile' }] }, nav = [], saved = [];
  const p = profile(store, nav, saved);
  p.onLoad({ from: 'signup' });
  await tick();
  assert.strictEqual(p.data.tip, '报名前请先填写昵称和性别');
  assert.strictEqual(p.data.name, '小林', '昵称预填');
  await p.save();
  assert.deepStrictEqual(saved, [], '没选性别不保存');
  p.pickGender({ currentTarget: { dataset: { v: 'f' } } });
  await p.save();
  assert.strictEqual(saved.length, 1); assert.strictEqual(saved[0].gender, 'f'); assert.strictEqual(saved[0].shown, false, '公开展示不默认勾选（问了一次，选了「暂不开启」）');
  await tick(650);
  assert.deepStrictEqual(nav, ['back'], '回到活动详情接着报名');

  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.js'), 'utf8');
  assert.ok(!/稍后再设置|fromGate/.test(xml + js) && !/after_gate|from === 'join'/.test(js), '第一次打开的自动跳转删掉了（12-17）');
  const view = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.js'), 'utf8');
  assert.ok(/title: '先设置昵称和性别'[^\n]*\n[^\n]*profile\?from=signup/.test(view), '点报名时没资料：提示先设置昵称和性别、去资料页');

  // 平时从「我的」进来编辑：保存后照旧返回
  const nav3 = [];
  const r = profile({}, nav3, []);
  r.onLoad({});
  await tick();
  r.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  await r.save();
  await tick(650);
  assert.deepStrictEqual(nav3, ['tab:/pages/me/me']);
});
test('资料页：第一次建资料没碰过公开展示勾选项，点「完成」温和问一次；开启 / 暂不开启 / 关掉弹窗都照常保存（不强制）', async () => {
  const C = require('../utils/consent');
  const run = async (consent) => {
    const saved = [], modal = { titles: [], consent };
    const p = profile({}, [], saved, modal);
    p.onLoad({});
    await tick();
    assert.strictEqual(p.data.isNew, true); assert.strictEqual(p.data.shown, false, '仍然不默认勾选');
    p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
    await p.save();
    return { p, saved, modal };
  };
  const yes = await run(true);
  assert.deepStrictEqual(yes.modal.titles.slice(0, 1), ['是否开启公开展示？']);
  assert.deepStrictEqual([yes.saved.length, yes.saved[0].shown, yes.p.data.shown], [1, true, true], '选「开启展示」：按同意保存');
  const no = await run(false);
  assert.deepStrictEqual([no.saved.length, no.saved[0].shown, no.p.data.shown], [1, false, false], '选「暂不开启」：照常保存，不拦住');
  const closed = await run('fail');
  assert.deepStrictEqual([closed.saved.length, closed.saved[0].shown], [1, false], '弹窗没弹出来 / 关掉：照常保存');
  assert.strictEqual(no.p.edited.shown, true, '问过了：记为已选择');
  // 说明文字就是完整的知情说明
  const src = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.js'), 'utf8');
  assert.ok(/title: '是否开启公开展示？', content: C\.TEXT, confirmText: '开启展示', cancelText: '暂不开启'/.test(src));
  assert.ok(C.TEXT.length > 20);
});

test('资料页：点《展示说明》只弹完整说明，不改勾选、不保存；没勾选的人点勾选框先弹说明，取消就不勾', async () => {
  const saved = [], modal = { titles: [], cancel: ['公开展示授权'] };
  const p = profile({}, [], saved, modal);
  p.onLoad({});
  await tick();
  p.readShown();
  assert.deepStrictEqual([modal.titles, p.data.shown, saved.length], [['公开展示授权'], false, 0]);
  await p.toggleShown();
  assert.deepStrictEqual([modal.titles.length, p.data.shown], [2, false]);
  modal.cancel = [];
  p.readShown();
  assert.strictEqual(p.data.shown, false, '「知道了」不算同意');
  await p.toggleShown();
  assert.strictEqual(p.data.shown, true);
});

test('资料页「常打时间」：可多选、再点取消；没碰过不带；云端资料晚到不盖掉刚选的；放在自评等级上面', async () => {
  const mk = (saved) => { const p = profile({}, [], saved, null, { name: '小林', gender: 'm', shown: false, freeAt: ['sat'] }); p.onLoad({}); return p; };
  const pick = (p, v) => p.pickFree({ currentTarget: { dataset: { v } } });
  const on = (p) => plain(p.data.frees.filter((x) => x.on).map((x) => x.v));
  const s1 = [], a = mk(s1);
  await tick();
  assert.deepStrictEqual(on(a), ['sat']);
  await a.save();
  assert.strictEqual(s1[0].freeAt, undefined);
  const s2 = [], b = mk(s2);
  pick(b, 'wd'); pick(b, 'sun'); pick(b, 'sun'); // 云端还没读完就点了
  await tick();
  assert.deepStrictEqual(on(b), ['wd']);
  await b.save();
  assert.deepStrictEqual(s2[0].freeAt, ['wd']);
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  assert.ok(/<view class="card-title">常打时间<\/view>/.test(xml), '标题旁不写「仅管理员可见」');
  assert.ok(xml.indexOf('bindtap="pickFree"') < xml.indexOf('bindtap="pickLevel"'));
});

test('资料页：自己点勾过又取消、已有资料的老成员保存，都不再问；连点「完成」只问一次', async () => {
  // 第一次建资料，自己点勾（弹授权说明，同意）又点掉
  const saved = [], modal = { titles: [], consent: true };
  const p = profile({}, [], saved, modal);
  p.onLoad({}); await tick();
  p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  await p.toggleShown(); await p.toggleShown();
  assert.strictEqual(p.data.shown, false);
  modal.titles.length = 0;
  await p.save();
  assert.deepStrictEqual(modal.titles.filter((t) => t === '是否开启公开展示？'), [], '主动选过不同意：不再问');
  assert.strictEqual(saved[0].shown, false);
  // 老成员改资料（云端已有资料、没同意）
  const saved2 = [], modal2 = { titles: [], consent: true };
  const q = profile({}, [], saved2, modal2, { name: '小林', gender: 'f', level: 3, shown: false });
  q.onLoad({}); await tick();
  assert.strictEqual(q.data.isNew, false);
  await q.save();
  assert.deepStrictEqual(modal2.titles.filter((t) => t === '是否开启公开展示？'), []);
  assert.deepStrictEqual([saved2.length, saved2[0].shown], [1, undefined], '老成员保存不带授权');
  // 连点「完成」：弹窗还开着时第二次点无效，只问一次、只保存一次
  let answer;
  const saved3 = [], titles3 = [];
  const w = wxStub({}, [], { titles: titles3 });
  w.showModal = (o) => { titles3.push(o.title); if (o.title === '是否开启公开展示？') answer = () => o.success({ confirm: false }); else (o.complete || o.success || (() => {}))({ confirm: true }); };
  const r = load('pkg-manage/profile/profile.js', w, {
    '../../utils/db': { cachedProfile: () => null, getMyProfile: async () => null, myOpenid: async () => 'lin', saveMyProfile: async (x) => { saved3.push(plain(x)); } },
    '../../utils/cloud': { call: async () => ({}) },
    '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, subs: new Set() },
    '../../utils/member': { statusCached: async () => ({ name: '小林' }) },
  }, { getCurrentPages: () => [{}] });
  r.onLoad({}); await tick();
  r.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  const first = r.save(), second = r.save();
  await second;
  assert.deepStrictEqual(titles3, ['是否开启公开展示？'], '只弹一个框');
  answer(); await first;
  assert.strictEqual(saved3.length, 1);
});

test('资料页：只同意过旧版说明的老成员显示「说明已更新 · 查看并确认」，确认后记新版、这一行消失；已同意新版、新成员都看不到', async () => {
  const mk = (existing, sets, opt) => {
    const modal = Object.assign({ titles: [] }, opt && opt.modal);
    const saved = (opt && opt.saved) || [];
    const p = load('pkg-manage/profile/profile.js', wxStub({}, [], modal), {
      '../../utils/db': {
        cachedProfile: () => null, getMyProfile: async () => existing, myOpenid: async () => 'lin',
        setShown: async (v) => { if (opt && opt.fail) throw new Error('网络异常'); sets.push(v); }, saveMyProfile: async (x) => { saved.push(plain(x)); }, fetchPlayersFull: async () => [],
      },
      '../../utils/cloud': { call: async () => ({}) },
      '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, subs: new Set() },
      '../../utils/member': { statusCached: async () => ({ name: '小林' }) },
    }, { getCurrentPages: () => [{}] });
    return { p, modal };
  };
  const sets = [];
  const { p, modal } = mk({ name: '小林', gender: 'm', shown: true }, sets);
  p.onLoad({});
  await tick();
  assert.deepStrictEqual([p.data.shown, p.data.shownOld], [true, true]);
  await p.confirmNew();
  assert.deepStrictEqual(modal.titles, ['公开展示说明更新']);
  assert.deepStrictEqual(sets, [true], '确认：按新版说明写入（db.setShown 带上版本）');
  assert.deepStrictEqual([p.data.shown, p.data.shownOld], [true, false]);
  for (const ex of [{ name: '小林', gender: 'm', shown: true, shownVer: 2 }, { name: '小林', gender: 'm', shown: false }, null]) {
    const r = mk(ex, []);
    r.p.onLoad({});
    await tick();
    assert.strictEqual(r.p.data.shownOld, false, JSON.stringify(ex));
  }
  // 点「取消」、网络失败：什么都不改，这一行还在（小程序里照常展示）
  const v1 = { name: '小林', gender: 'm', shown: true };
  for (const opt of [{ modal: { cancel: ['公开展示说明更新'] } }, { fail: true }]) {
    const s2 = [];
    const r = mk(v1, s2, opt);
    r.p.onLoad({});
    await tick();
    assert.strictEqual(await r.p.confirmNew(), false);
    assert.deepStrictEqual([s2, r.p.data.shown, r.p.data.shownOld], [[], true, true], JSON.stringify(opt));
  }
  // 老成员没点「查看并确认」、只改了昵称保存：不带授权（不会被悄悄记成新版）
  const saved = [];
  const e = mk(v1, [], { saved });
  e.p.onLoad({});
  await tick();
  e.p.setData({ name: '小林2' });
  await e.p.save();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].shown, undefined);
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{shown && shownOld\}\}" class="cs-new"/.test(xml) && /bindtap="confirmNew">查看并确认</.test(xml));
});

test('资料页：公开展示授权在保存按钮上面，跟着底栏一直看得到（12-29 从卡片移下来）；没勾时勾选框是淡紫描边', () => {
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxss'), 'utf8');
  assert.ok(/\.name-in \{ width: 100%;/.test(css) && /\.nm-pen \{ position: absolute;[^}]*pointer-events: none/.test(css), '昵称右边的笔叠在输入框上：点笔也能改名字');
  const bar = xml.slice(xml.indexOf('class="pf-bar"'));
  assert.ok(/bindtap="toggleShown"/.test(bar) && bar.indexOf('同意向其他成员展示昵称和照片') < bar.indexOf('bindtap="save"'));
  assert.ok(/\.cbox \{[^}]*border: 3rpx solid #A3A3CB/.test(css));
});

test('资料页：保存后不再问要不要加照片；报名成功后不再弹加照片提示（催传照片已删除）', async () => {
  const saved = [], nav = [], modal = { titles: [], consent: true, cancel: [] };
  const p = profile({}, nav, saved, modal);
  p.onLoad({});
  await tick();
  p.pickGender({ currentTarget: { dataset: { v: 'f' } } });
  await p.save();
  await tick(650);
  assert.ok(!modal.titles.includes('资料已保存'), '保存后不问加照片');
  assert.deepStrictEqual([saved.length, nav], [1, ['tab:/pages/me/me']], '照常保存、照常返回');
  assert.ok(!fs.existsSync(path.join(__dirname, '../utils/photo-nudge.js')));
  assert.ok(!fs.existsSync(path.join(__dirname, '../components/photo-bar')));
  const files = ['app.json', 'app.js', 'utils/member.js', 'utils/photo.js', 'pages/draw-view/draw-view.js', 'pkg-manage/profile/profile.js',
    'pages/draw/draw.wxml', 'pages/draw-view/draw-view.wxml', 'pages/index/index.wxml', 'pages/rank/rank.wxml', 'components/player-home/player-home.wxml'];
  for (const x of files) {
    const t = fs.readFileSync(path.join(__dirname, '..', x), 'utf8');
    assert.ok(!/photo-nudge|photo-bar|Nudge|from=photo|添加照片', cancelText/.test(t), x);
  }
});

test('删照片：photo.clearOwn 立即清掉内存里本人已公开的照片，资料页删除后调用', () => {
  const pfile = path.resolve(__dirname, '../utils/photo.js');
  const pmod = { exports: {} };
  const pstore = {};
  vm.runInNewContext(fs.readFileSync(pfile, 'utf8'), {
    module: pmod, exports: pmod.exports, console, setTimeout, clearTimeout,
    wx: { getStorageSync: (k) => pstore[k] || '', setStorageSync: (k, v) => { pstore[k] = v; }, removeStorageSync: (k) => { delete pstore[k]; } },
    require: (id) => (id === './photo-cache' ? { prune: () => false, has: () => false, get: () => '', fresh: () => false } : createRequire(pfile)(id)),
  });
  const P = pmod.exports;
  P.setPlayers([{ uid: 'u1', name: '小林', photo: 'cloud://p1' }], { u1: { photo: 'cloud://p1' } }, false);
  assert.strictEqual(P.fileOf('u1', '小林'), 'cloud://p1');
  P.clearOwn('u1');
  assert.strictEqual(P.fileOf('u1', '小林'), '', 'clearOwn 立即清除内存里的已公开照片');
  assert.strictEqual(P.fileOf('', '小林'), '', '按名字找也清掉');
  const pf = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.js'), 'utf8');
  assert.ok(/call\('setPhoto', \{ fileID: '' \}\);[\s\S]{0,300}P\.clearOwn\(uid\)/.test(pf));
});

// 12-17 用户要求删掉准入页、球队口令、邀请和「不是成员」的访客模式：谁打开都是正式成员（云函数第一次调用时自动加入）
function memberModule(over) {
  const o = Object.assign({ st: 'active', hasProfile: true, pages: [] }, over);
  const nav = [], modals = [], calls = [], mstore = Object.assign({}, o.store);
  const mwx = {
    getStorageSync: (k) => mstore[k] || '', getStorageInfoSync: () => ({ keys: Object.keys(mstore) }), removeStorageSync: (k) => { delete mstore[k]; }, setStorageSync: (k, v) => { mstore[k] = v; },
    reLaunch: (x) => { nav.push('re:' + x.url); if (x.complete) x.complete(); }, navigateTo: (x) => nav.push('to:' + x.url), redirectTo: (x) => nav.push('rd:' + x.url),
    showModal: (x) => modals.push(x.title), hideTabBar: () => calls.push('hide'), showTabBar: () => calls.push('show'),
  };
  const mfile = path.resolve(__dirname, '..', 'utils/member.js');
  const mod = { exports: {} };
  const mdeps = {
    './memo': { invalidate() {}, get: (k, a, fn) => fn(), put() { return true; }, epoch: () => 0, ANY: '*' }, './alerts': { reset() {}, refresh() {} }, './db': { forget() {} }, './rackets': { refreshBadge() {} },
    './cloud': { call: async (action) => { calls.push(action); return { status: o.st, uid: 'x', hasProfile: o.hasProfile, joinedAt: 5 }; } },
    './consent': { checkOnLaunch() { calls.push('consent'); } },
    './tabbar': { hide: (v) => calls.push('tb:' + v) }, './timeline': { isTimeline: () => !!o.timeline },
  };
  vm.runInNewContext(fs.readFileSync(mfile, 'utf8'), { module: mod, exports: mod.exports, require: (id) => mdeps[id] || createRequire(mfile)(id), wx: mwx, getCurrentPages: () => o.pages, console });
  return { M: mod.exports, nav, modals, calls, mstore, o };
}

test('打开就直接用（12-17）：没有准入页、球队口令、邀请和访客工具首页；云函数不拦人，前端也不再有「被拦下」的处理', async () => {
  const root = path.resolve(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.ok(!fs.existsSync(path.join(root, 'pages/gate')), '准入页删掉了');
  const appJson = JSON.parse(read('app.json'));
  assert.ok(!appJson.pages.some((p) => /gate/.test(p)) && !Object.keys(appJson.preloadRule || {}).some((p) => /gate/.test(p)));
  // 小程序里不再有准入页、口令、邀请、访客模式的入口和文字
  const files = [];
  const walk = (d) => fs.readdirSync(path.join(root, d)).forEach((n) => {
    const rel = path.join(d, n);
    if (fs.statSync(path.join(root, rel)).isDirectory()) walk(rel); else if (/\.(js|wxml)$/.test(n)) files.push(rel);
  });
  ['pages', 'components', 'pkg-manage', 'pkg-tools', 'utils', 'custom-tab-bar'].forEach(walk);
  files.push('app.js');
  for (const f of files) {
    const src = read(f).replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, ''); // 只看代码和界面文字，不看注释
    assert.ok(!/pages\/gate|isGuest|enterGuest|refreshPending|pendingApply|after_gate|球队口令|球队成员登录|createInvite|revokeInvite|kickout|NOT_MEMBER|notMember/.test(src), f);
  }
  // 我的：没有「邀请球友」，成员管理没有数字角标；成员管理只剩「成员 / 运营统计」，不能分享
  const me = read('pages/me/me.wxml');
  assert.ok(/bindtap="openMembers"><view class="me-ic me-ic-members"><\/view><text class="me-an">成员管理<\/text><text class="me-ago">›<\/text>/.test(me));
  assert.ok(!/邀请球友|data-tab="invite"/.test(me.replace(/<!--[\s\S]*?-->/g, '')));
  const mx = read('pkg-manage/members/members.wxml'), mj = read('pkg-manage/members/members.js');
  assert.ok(/data-v="active"[^>]*>成员</.test(mx) && /data-v="ops"[^>]*>运营统计</.test(mx) && !/待审核|data-v="invite"|open-type="share"/.test(mx));
  assert.ok(!/onShareAppMessage/.test(mj) && /wx\.hideShareMenu/.test(mj));

  // utils/member：查状态只记下用户 ID、管理员、加入时间，问公开展示授权；不清本机数据、不跳转、不弹窗
  let t = memberModule({ store: { cache_ds: 1, scorer_draft: 1, my_openid: 'x' } });
  await t.M.check();
  assert.deepStrictEqual([t.nav.length, t.modals.length, !!t.mstore.cache_ds, t.calls.includes('consent'), t.mstore.joined_at], [0, 0, true, true, 5]);
  assert.ok(t.mstore.member_ok_at > 0);
  assert.ok(!('kickout' in t.M));
  // 标签栏：显示 / 隐藏只改自绘的状态，不调原生 showTabBar（会多出微信自带的一排，12-26）；原生 hideTabBar 只在朋友圈单页模式调
  t.M.showTabs();
  assert.ok(!t.calls.some((c) => c === 'show' || c === 'tb:false'), '没藏过就不调');
  t.M.hideTabs(); t.M.showTabs(); t.M.showTabs();
  assert.deepStrictEqual(t.calls.filter((c) => /^tb:|show|hide/.test(c)), ['tb:true', 'tb:false']);
  t = memberModule({ timeline: true });
  t.M.hideTabs(); t.M.showTabs();
  assert.deepStrictEqual(t.calls.filter((c) => /^tb:|show|hide/.test(c)), ['tb:true', 'hide'], '单页模式藏了不再露出来');
  for (const f of files) assert.ok(!/showTabBar/.test(read(f).replace(/\/\/[^\n]*/g, '')), f + ' 不能调原生 showTabBar');

  // 活动首页：直接是活动页，没有访客工具箱和冷启动等待；朋友圈单页模式照旧只显示介绍卡
  const xml = read('pages/draw/draw.wxml');
  assert.ok(/^<!--[^]*?-->\n<view wx:if="\{\{timeline\}\}" class="page">/.test(xml) && !/guest|authPending|openTool/.test(xml));
  const dj = read('pages/draw/draw.js');
  assert.ok(!/GUEST_TOOLS|AUTH_FALLBACK_MS|authPending|this\.guest/.test(dj));
  // 装备实验室：只有成员模式（不再有访客只开两个分页）
  assert.ok(!/PUBLIC_TABS|guest/.test(read('pkg-tools/racket-lab/racket-lab.js')));
  // 「我的」tab 不再有小红点（只给加入申请用过）
  assert.ok(!/ME_TAB|meDot/.test(read('utils/member.js') + read('utils/alerts.js')));
});

test('没设置资料：打开小程序不自动带去资料页（12-17 用户要求，先随便看，点报名时才提示）', async () => {
  for (const pages of [[{ route: 'pages/draw/draw' }], [{ route: 'pages/draw-view/draw-view' }], []]) {
    const t = memberModule({ hasProfile: false, pages });
    await t.M.check();
    await t.M.check();
    assert.deepStrictEqual([t.nav, t.modals], [[], []]);
  }
  assert.ok(!/askProfile|join_asked|from=join/.test(fs.readFileSync(path.resolve(__dirname, '..', 'utils/member.js'), 'utf8')));
});
module.exports = T;
