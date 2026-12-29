// 冷启动提速：首页第一帧只读几 KB 的首屏快照（db.cachedHome），不读全部活动、战绩和球员；该作废的时候不用它，用到全部数据时再读
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const T = [];
const test = (name, fn) => T.push({ name, fn });
const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));
const tick = () => new Promise((r) => setTimeout(r, 0));
const BIG = /^cache_(draws|matches_all|ds|players_full|profiles|my_signups)/;

// 一次启动：所有模块重新加载，本机存储 store 接着用上次的；cloud(action) 是假的云端
function boot(store, cloud) {
  const reads = [], calls = [], toasts = [], mods = {}, loaded = [];
  let page;
  const wx = {
    getStorageSync: (k) => { reads.push(k); return k in store ? plain(store[k]) : ''; },
    setStorageSync: (k, v) => { store[k] = plain(v); },
    removeStorageSync: (k) => { delete store[k]; },
    setStorage: (o) => { store[o.key] = plain(o.data); if (o.success) o.success(); },
    showToast: (o) => toasts.push(o.title), pageScrollTo() {}, env: { USER_DATA_PATH: '/u' },
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release', version: boot.version } }),
    cloud: { callFunction: async ({ data }) => { calls.push(data.action); return { result: await cloud(data) }; } },
  };
  const req = (file) => {
    if (!file.endsWith('.js')) file += '.js';
    if (mods[file]) return mods[file].exports;
    const m = mods[file] = { exports: {} };
    loaded.push(path.relative(ROOT, file));
    vm.runInNewContext(`(function (require, module, exports) {${fs.readFileSync(file, 'utf8')}\n})`, {
      wx, console: { log() {}, warn() {}, error() {} }, Page: (d) => { page = d; }, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, getCurrentPages: () => [],
    }, { filename: file })((id) => req(path.resolve(path.dirname(file), id)), m, m.exports);
    return m.exports;
  };
  req(path.join(ROOT, 'pages/draw/draw.js'));
  const sets = [];
  const p = Object.assign({}, page, { data: plain(page.data), setData(o, cb) { sets.push(o); Object.assign(this.data, o); if (cb) cb(); } });
  return { p, reads, sets, calls, toasts, loaded, db: req(path.join(ROOT, 'utils/db.js')), photo: req(path.join(ROOT, 'utils/photo.js')), cloud: req(path.join(ROOT, 'utils/cloud.js')), wx };
}
boot.version = '2.2';

const mk = (i, extra) => Object.assign({ _id: 'd' + i, title: '周赛 ' + i, mode: 'bracket', size: 2, type: 'single', status: 'drawn', date: '2026-01-0' + (i % 9 + 1), _openid: i === 1 ? 'me' : 'boss', createdAt: 100 - i,
  entrants: ['小明', '阿杰'], lines: [{ name: '小明' }, { name: '阿杰' }], uidOf: { 小明: 'me', 阿杰: 'jie' } }, extra);
const DRAWS = [1, 2, 3, 4, 5, 6, 7].map((i) => mk(i));
const PLAYERS = [{ _id: 'p1', name: '小明', _openid: 'me', self: true, shown: true, photo: 'cloud://a/avatars/me/x.jpg', createdAt: 1 }, { _id: 'p2', name: '阿杰', _openid: 'jie', self: true, shown: false, createdAt: 2 }];
function server(draws, fail) {
  return async (d) => {
    if (fail) throw new Error('网络异常');
    if (d.action === 'memberStatus') return { ok: true, uid: 'me', status: 'active', isAdmin: false };
    if (d.action === 'dataset') return { ok: true, hash: 'h1', matches: [], players: PLAYERS };
    if (d.action === 'data') return { ok: true, data: d.collection === 'draws' || d.name === 'draws' || /"draws"/.test(JSON.stringify(d)) ? draws : [] };
    if (d.action === 'photoUrls') return { ok: true, files: {}, shown: {} };
    return { ok: true, list: [] };
  };
}
const fresh = () => ({ my_openid: 'me', member_ok_at: Date.now() });
async function opened(store, draws) {
  const a = boot(store, server(draws || DRAWS));
  a.p.onLoad(); a.p.onShow();
  for (let i = 0; i < 20; i++) await tick();
  return a;
}

test('冷启动第一帧：只读首屏快照，一次 setData 画出第 1 页；不读全部活动、战绩、球员缓存，也不加载「我的下一场」和水平分', async () => {
  const store = fresh();
  const a = await opened(store);
  assert.strictEqual(a.p.data.shown.length, 5);
  assert.ok(store.cache_draw_home && JSON.stringify(store.cache_draw_home).length < 8 * 1024, '快照只有几 KB');
  const b = boot(store, server(DRAWS));
  b.p.onLoad();
  assert.deepStrictEqual(b.reads.filter((k) => BIG.test(k)), []);
  assert.strictEqual(b.sets.length, 1, '一次画完');
  ['shown', 'mineCount', 'page', 'totalPages', 'totalCount', 'pageOpts'].forEach((k) => assert.deepStrictEqual(plain(b.p.data[k]), plain(a.p.data[k]), k));
  assert.deepStrictEqual([b.p.data.mineCount, b.p.data.totalPages, b.p.data.totalCount], [7, 2, 7]);
  assert.ok(!b.loaded.some((f) => /next-match|rating|racket\.js|cup\.js/.test(f)), b.loaded.join());
  // 这一页的头像也不用读球员缓存；没同意公开的照旧没有照片
  assert.deepStrictEqual([b.photo.fileOf('me', '小明'), b.photo.fileOf('jie', '阿杰')], [PLAYERS[0].photo, '']);
  assert.deepStrictEqual(b.reads.filter((k) => BIG.test(k)), []);
  // 云端读完：内容一样，卡片不重画
  const n = b.sets.length;
  b.p.onShow();
  for (let i = 0; i < 20; i++) await tick();
  assert.ok(!b.sets.slice(n).some((s) => 'shown' in s), '内容没变不重画卡片');
  assert.strictEqual(b.p.list.length, 7);
});

test('冷启动时轮播照片先到：只换照片，不为它去读全部活动和战绩；冠军字样先用快照里的', async () => {
  const store = fresh();
  await opened(store);
  store.cache_draw_home.home.champs = { b1: { champ: '小明', title: '周赛 1' } };
  const b = boot(store, server(DRAWS));
  b.p.onLoad();
  b.p.useBanners([{ id: 'b1', drawId: 'd1', src: 'x' }]);
  assert.deepStrictEqual(b.reads.filter((k) => BIG.test(k)), []);
  assert.deepStrictEqual([b.p.data.banners[0].champ, b.p.data.shown.length], ['小明', 5]);
  // 云端读完之后换照片：冠军按活动现在的对阵算，活动列表不重算
  b.p.onShow();
  for (let i = 0; i < 20; i++) await tick();
  const list = b.p.list;
  b.p.useBanners([{ id: 'b2', drawId: 'd2', src: 'y' }]);
  assert.deepStrictEqual([b.p.data.banners[0].title, b.p.list === list], ['周赛 2', true]);
});

test('首屏快照：换了账号、换了发布版、超过 24 小时、有活动到点开始了，都不用它，照旧读本机全部缓存', async () => {
  const store = fresh();
  await opened(store);
  const usesFull = (change) => {
    const s = plain(store);
    change(s);
    const b = boot(s, server(DRAWS));
    b.p.onLoad();
    assert.ok(!b.p.snap);
    return b.reads.includes('cache_draws');
  };
  assert.ok(usesFull((s) => { s.my_openid = 'other'; }));
  assert.ok(usesFull((s) => { s.cache_draw_home.at = Date.now() - 25 * 3600e3; }));
  assert.ok(usesFull((s) => { s.cache_draw_home.home.flipAt = '2026-01-01 00:00'; }));
  assert.ok(usesFull((s) => { delete s.cache_draw_home; }));
  boot.version = '2.3';
  try { assert.ok(usesFull(() => {})); } finally { boot.version = '2.2'; }
});

test('只画过快照时：翻页、切分段、云端读不到，都改读本机全部缓存接着用', async () => {
  const store = fresh();
  await opened(store);
  const at = (v) => ({ currentTarget: { dataset: { v } } });
  const b = boot(plain(store), server(DRAWS));
  b.p.onLoad(); b.p.nextPage();
  assert.deepStrictEqual([b.p.data.page, plain(b.p.data.shown).map((x) => x._id)], [2, ['d6', 'd7']]);
  const c = boot(plain(store), server(DRAWS));
  c.p.onLoad(); c.p.setTab(at('mine'));
  assert.deepStrictEqual([c.p.data.tab, c.p.data.totalCount], ['mine', 7]);
  const d = boot(plain(store), server(DRAWS, true));
  d.p.onLoad(); d.p.onShow();
  for (let i = 0; i < 20; i++) await tick();
  assert.deepStrictEqual([d.toasts, d.p.list.length, d.p.data.shown.length, d.p.data.loading], [['网络异常，显示的是缓存数据'], 7, 5, false]);
});

test('网络差、只有「我的报名」没读到：用本机存的，「已报名」和「我的活动」不消失，照旧提示网络异常', async () => {
  const day = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
  const draws = [mk(1, { status: 'signup', date: day, time: '14:00', limit: 8, entrants: [], lines: [], uidOf: {}, _openid: 'boss' })].concat(DRAWS.slice(1));
  let down = false;
  const cloud = async (d) => {
    if (d.action !== 'mySignups') return server(draws)(d);
    if (down) throw new Error('timeout');
    return { ok: true, list: [{ _id: 's1', drawId: 'd1', _openid: 'me', name: '小明' }] };
  };
  const store = fresh();
  const open = async () => {
    const x = boot(store, cloud);
    x.p.onLoad(); x.p.onShow();
    for (let i = 0; i < 20; i++) await tick();
    return [x.p.data.mineCount, x.p.data.signed.length, x.p.data.nextStale];
  };
  assert.deepStrictEqual(await open(), [7, 1, false]);
  down = true;
  assert.deepStrictEqual(await open(), [7, 1, true]);
});

test('首屏快照：不存「新活动」这类标签；删除活动时一起去掉，回到首页那张卡片马上没了', async () => {
  const store = fresh();
  const a = await opened(store);
  a.p.list[0].alert = { text: '新活动', cls: 'lime' };
  a.p.keepSnap();
  assert.ok(store.cache_draw_home.home.list.every((x) => x.alert === null));
  assert.strictEqual(a.p.list[0].alert.text, '新活动', '页面上的照旧');
  const b = boot(store, server(DRAWS));
  b.p.onLoad();
  assert.ok(b.p.snap);
  await b.db.removeDraw('d1', '', '周赛 1');
  assert.ok(!store.cache_draw_home);
  b.p.onShow();
  assert.ok(!b.p.data.shown.some((x) => x._id === 'd1'));
});

test('首屏快照：本人改资料、开关公开展示、删照片时马上去掉，直接退出后下次打开也不会先画旧头像', async () => {
  const run = async (fn) => {
    const store = fresh();
    const a = await opened(store);
    assert.strictEqual(store.cache_draw_home.home.photos.me, PLAYERS[0].photo);
    await fn(a);
    return !store.cache_draw_home;
  };
  assert.ok(await run((a) => a.db.setShown(false)));
  assert.ok(await run((a) => a.db.saveMyProfile({ name: '小明2', shown: true })));
  assert.ok(await run((a) => a.photo.clearOwn('me')));
});

test('水平分以外的地方只要排序：utils/db.js 不再带上 utils/rating.js，排序仍是同一套', () => {
  assert.ok(!/require\('\.\/rating'\)/.test(read('utils/db.js')));
  assert.strictEqual(require('../utils/rating').newestFirst, require('../utils/match-order').newestFirst);
});

test('分包预下载：首页只在 Wi-Fi 下预下载；活动详情、排行页不限网络下载 pkg-manage（对阵图、积分榜、选人弹层在里面）', () => {
  const rule = JSON.parse(read('app.json')).preloadRule;
  assert.strictEqual(rule['pages/draw/draw'].network, 'wifi');
  ['pages/draw-view/draw-view', 'pages/rank/rank'].forEach((p) => assert.ok(rule[p].network === 'all' && rule[p].packages.includes('pkg-manage'), p));
});

test('首屏快照：报名、录分这些写操作之后都不再用旧的；只读操作不影响；写之前发出、写之后才回来的旧结果也不存', async () => {
  const store = fresh();
  const a = await opened(store);
  await a.cloud.call('cupList');
  assert.ok(store.cache_draw_home, '只读操作不影响');
  await a.db.signUp('d1');
  assert.ok(!store.cache_draw_home);
  await a.p.load();
  assert.ok(store.cache_draw_home, '回首页读完再存');
  // 首页还在读的时候写了东西：这次读到的可能是旧的
  a.cloud.call('bannerSet');
  await tick();
  const reading = a.p.load();
  await a.cloud.call('recordEventMatch');
  await reading;
  assert.ok(!store.cache_draw_home);
  a.p.keepSnap();
  assert.ok(!store.cache_draw_home, '轮播照片晚到时也不拿旧列表存');
});

test('首屏快照：异步写还没写完就作废了，写完再删掉', async () => {
  const store = fresh();
  const a = await opened(store);
  const wait = [];
  a.wx.setStorage = (o) => wait.push(o);
  a.db.dropHome();
  a.p.keepSnap();
  a.db.dropHome();
  wait.filter((o) => o.key === 'cache_draw_home').forEach((o) => { store[o.key] = o.data; o.success(); });
  assert.ok(wait.length && !store.cache_draw_home);
});

test('首屏快照：旧的一份比新的更晚写完，最后留下的还是新的', async () => {
  const a = await opened(fresh());
  const store = {}, wait = [];
  a.wx.setStorage = (o) => wait.push(o);
  const write = (o) => { store[o.key] = o.data; o.success(); };
  a.db.dropHome();
  a.db.keepHome('alice', { list: ['旧'] });
  a.db.dropHome();
  a.db.keepHome('alice', { list: ['新'] });
  const [old, now] = wait.splice(0);
  write(now); write(old);
  while (wait.length) write(wait.shift());
  assert.deepStrictEqual(Array.from(store.cache_draw_home.home.list), ['新']);
});

test('撤回删除：期间首页没重新读过，读到的活动和删除前一样，本机缓存也要把它写回去', async () => {
  const store = fresh();
  const a = await opened(store);
  await a.db.removeDraw('d1', '', '周赛 1');
  assert.ok(!store.cache_draws.some((d) => d._id === 'd1'));
  await a.db.restoreDraw('d1');
  await a.p.load();
  assert.ok(store.cache_draws.some((d) => d._id === 'd1'));
});

test('读球员、战绩、活动的过程中删了照片：晚到的旧结果不写进本机，也不把旧照片换回来', async () => {
  const store = fresh();
  let hold = null;
  const cloud = async (d) => { const r = await server(DRAWS)(d); if (d.action === 'dataset' && hold) await hold; return r; };
  const a = boot(store, cloud);
  await a.db.playersShared();
  assert.strictEqual(a.photo.fileOf('me', '小明'), PLAYERS[0].photo);
  let go;
  hold = new Promise((r) => { go = r; });
  a.cloud.call('bannerSet');
  await tick();
  await a.cloud.call('saveX'); // 作废缓存，下面重新读
  delete store.cache_matches_all;
  const reading = a.db.matchesShared();
  await tick();
  await a.cloud.call('setPhoto');
  a.photo.clearOwn('me');
  go();
  await reading;
  assert.strictEqual(a.photo.fileOf('me', '小明'), '');
  assert.ok(!store.cache_matches_all);
});

test('首屏快照：没有账号的参赛人也记上，第一帧画首字不用读整份球员缓存', async () => {
  const store = fresh();
  const draws = [mk(1, { uidOf: { 小明: 'me' } })];
  await opened(store, draws);
  const b = boot(store, server(draws));
  b.p.onLoad();
  assert.ok(b.p.snap);
  assert.strictEqual(b.photo.fileOf('', '阿杰'), '');
  assert.deepStrictEqual(b.reads.filter((k) => BIG.test(k)), []);
});

module.exports = T;
