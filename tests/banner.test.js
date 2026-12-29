// 活动首页轮播照片（2026-12-27）：管理员上传 → 图片检测 → 首页显示；冠军按活动现在的对阵算
const assert = require('assert');
const path = require('path');
const createEnv = require('./mock-cloud');
const T = [];
const test = (name, fn) => T.push({ name, fn });
const ROOT = path.resolve(__dirname, '..');
const pf = (uid, n) => `cloud://env1.x/avatars/${uid}/${n}.jpg`;
const setup = () => { const env = createEnv(); env.load(); env.members([['alice', 'Alice'], ['bob', 'Bob']]); return env; };
const ok = (r) => { assert.ok(r.ok, r.error); return r; };
const no = (r, re) => { assert.ok(!r.ok); assert.match(r.error, re); };
async function asAdmin(env, action, data) {
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'alice';
  try { return await env.call('alice', action, data); } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
}
const pass = (env, n) => env.push({ trace_id: 'trace' + n, result: { suggest: 'pass', label: 100 }, errcode: 0 });

test('轮播照片：只有管理员能传、改、删；检测通过才给别人看；球友看不到状态', async () => {
  const env = setup();
  for (const a of ['bannerAdd', 'bannerSet', 'bannerMove', 'bannerRemove']) no(await env.call('bob', a, { id: 'x', fileID: pf('bob', 'a') }), /只有管理员/);
  no(await asAdmin(env, 'bannerAdd', { fileID: pf('bob', 'a') }), /位置不对/);
  const { id } = ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'a') }));
  assert.ok(env.deletedFiles.includes(pf('alice', 'a')), '客户端传的那份用完就删');
  no(await env.call('bob', 'bannerList', { manage: true }), /只有管理员/);
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list, [], '检测中别人看不到');
  assert.deepStrictEqual(ok(await asAdmin(env, 'bannerList', { manage: true })).list.map((b) => [b.status, b.url]), [['checking', '']], '检测中管理员也拿不到照片链接');
  await pass(env, 1);
  const seen = ok(await env.call('bob', 'bannerList')).list;
  assert.deepStrictEqual(Object.keys(seen[0]).sort(), ['drawId', 'id', 'url']);
  assert.ok(/\/banners\/alice\//.test(seen[0].url));
  ok(await asAdmin(env, 'bannerRemove', { id }));
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list, []);
  assert.ok(env.deletedFiles.some((f) => /\/banners\/alice\//.test(f)));
});

test('轮播照片：没通过的删文件、不公开；检测没提交成功不留记录；结果比记录先到也不丢；检测中删掉的晚到结果不复活', async () => {
  const env = setup();
  ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'a') }));
  await env.push({ trace_id: 'trace1', result: { suggest: 'risky', label: 20002 }, errcode: 0 });
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list, []);
  assert.deepStrictEqual(ok(await asAdmin(env, 'bannerList', { manage: true })).list.map((b) => [b.status, b.url]), [['reject', '']]);
  await pass(env, 1);
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list, [], '重复推送不改结果');
  env.checkMedia = () => ({ errCode: 1 });
  no(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'b') }), /安全检测/);
  assert.strictEqual(Object.keys(env.coll('banners')).length, 1);
  env.checkMedia = () => ({ errCode: 0, traceId: 'fast' });
  env.put('avatar_checks', { _id: 'early-fast', status: 'early', result: 'pass', label: 100, at: Date.now() });
  const { id } = ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'c') }));
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list.map((b) => b.id), [id]);
  env.checkMedia = () => ({ errCode: 0, traceId: 'late' });
  const gone = ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'd') })).id;
  ok(await asAdmin(env, 'bannerRemove', { id: gone }));
  await env.push({ trace_id: 'late', result: { suggest: 'pass', label: 100 }, errcode: 0 });
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list.map((b) => b.id), [id]);
});

test('轮播照片：最多 6 张（没通过的不占）；新的在前、能上移；冠军只能选还在的活动', async () => {
  const env = setup();
  const now = Date.now; let t = now(); Date.now = () => (t += 5);
  try {
    const ids = [];
    for (let i = 0; i < 6; i++) { ids.push(ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'p' + i) })).id); await pass(env, i + 1); }
    no(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'p6') }), /最多放 6 张/);
    const order = async () => ok(await env.call('bob', 'bannerList')).list.map((b) => ids.indexOf(b.id));
    assert.deepStrictEqual(await order(), [5, 4, 3, 2, 1, 0]);
    ok(await asAdmin(env, 'bannerMove', { id: ids[4] }));
    assert.deepStrictEqual(await order(), [4, 5, 3, 2, 1, 0]);
    // 两位管理员同时上移相邻的两张：不会写成同一个顺序
    const both = env.call.bind(env); // asAdmin 会改环境变量，同时调两次要包在一层里
    await asAdmin({ call: () => Promise.all([both('alice', 'bannerMove', { id: ids[5] }), both('alice', 'bannerMove', { id: ids[3] })]) });
    const orders = Object.values(env.coll('banners')).map((b) => b.order);
    assert.strictEqual(new Set(orders).size, 6);
    assert.deepStrictEqual((await order()).slice().sort(), [0, 1, 2, 3, 4, 5]);
    while ((await order())[0] !== 4) ok(await asAdmin(env, 'bannerMove', { id: ids[4] }));
    env.coll('banners')[ids[0]].status = 'reject';
    no(await asAdmin(env, 'bannerSet', { id: ids[0], drawId: 'd1' }), /没通过检测/);
    env.put('draws', { _id: 'd1', title: 'T' }); env.put('draws', { _id: 'd2', title: 'T', deleted: true });
    ok(await asAdmin(env, 'bannerSet', { id: ids[4], drawId: 'd1' }));
    no(await asAdmin(env, 'bannerSet', { id: ids[4], drawId: 'd2' }), /不在了/);
    assert.strictEqual(ok(await env.call('bob', 'bannerList')).list[0].drawId, 'd1');
    ok(await asAdmin(env, 'bannerSet', { id: ids[4], drawId: '' }));
    assert.strictEqual(ok(await env.call('bob', 'bannerList')).list[0].drawId, '');
  } finally { Date.now = now; }
});

test('轮播照片：本机存文件，下次启动第一帧就用；撤下的删文件；读不到云端返回 null；冠军写全队员', async () => {
  const store = {}, files = new Set();
  let list = [{ id: 'b1', drawId: 'd1', url: 'https://tmp/1' }, { id: 'b2', drawId: '', url: 'https://tmp/2' }], fail = false;
  const boot = () => {
    global.wx = {
      env: { USER_DATA_PATH: 'u' }, getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); },
      getFileSystemManager: () => ({ mkdirSync() {}, unlinkSync: (f) => files.delete(f), saveFile: (o) => { files.add(o.filePath); o.success(); } }),
      downloadFile: (o) => o.success({ statusCode: 200, tempFilePath: 't' }),
      cloud: { callFunction: async () => { if (fail) throw new Error('x'); return { result: { ok: true, list } }; } },
    };
    Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
    return require('../utils/banner');
  };
  let B = boot();
  assert.deepStrictEqual(B.first(), []);
  assert.deepStrictEqual((await B.load()).map((b) => b.src), ['https://tmp/1', 'https://tmp/2']);
  assert.ok(!/https/.test(JSON.stringify(store)), '临时链接不存本机');
  B = boot();
  assert.deepStrictEqual(B.first(), [{ id: 'b1', drawId: 'd1', src: 'u/bn/b1.jpg' }, { id: 'b2', drawId: '', src: 'u/bn/b2.jpg' }]);
  const err = console.error, warn = console.warn; console.error = console.warn = () => {};
  fail = true;
  try { assert.strictEqual(await B.load(), null); } finally { console.error = err; console.warn = warn; }
  assert.strictEqual(files.size, 2);
  fail = false; list = [list[1]];
  await B.load(true);
  assert.deepStrictEqual([...files], ['u/bn/b2.jpg']);
  store.banner_files.at = Date.now() - 25 * 3600 * 1000;
  assert.deepStrictEqual(boot().first(), [], '超过 24 小时没确认过的不直接用');
  const d = { _id: 'd', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['甲', '乙'], lines: [{ name: '甲' }, { name: '乙' }], teams: { 甲: ['甲', '丙'] } };
  assert.strictEqual(B.champOf(d, []), '');
  const f = require('../utils/event').scheduleOf(d, [])[0];
  assert.strictEqual(B.champOf(d, [{ _id: 'm', drawId: 'd', drawKey: f.key, ea: '甲', eb: '乙', a: ['甲'], b: ['乙'], winner: 'a', sets: [{ a: 4, b: 1 }] }]), '甲 / 丙');
  assert.deepStrictEqual([B.isTeam('甲 / 丙'), B.isTeam('甲'), B.isTeam('')], [true, false, false]);
});

test('轮播照片：首页有照片就换掉内置图，切换记住上一张垫底；只有一张不转；冠军跟着对阵走，活动没了就不写', async () => {
  let def; global.Page = (o) => { def = o; };
  global.wx = { getStorageSync() {}, setStorageSync() {}, setStorage() {} };
  const f = require.resolve('../pages/draw/draw'); delete require.cache[f]; require(f);
  const pg = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), hidden: true, setData(p) { Object.assign(this.data, p); } });
  pg.draws = [{ _id: 'd1', title: '圣诞赛', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['甲', '乙'], lines: [{ name: '甲' }, { name: '乙' }] }];
  const key = require('../utils/event').scheduleOf(pg.draws[0], [])[0].key;
  const won = { d1: [{ _id: 'm', drawId: 'd1', drawKey: key, ea: '甲', eb: '乙', a: ['甲'], b: ['乙'], winner: 'b', sets: [{ a: 1, b: 4 }] }] };
  pg.drawBanners({});
  assert.deepStrictEqual([pg.data.banners.length, pg.data.dots.length], [0, 3]);
  pg.bannerSrc = [{ id: 'b1', drawId: 'd1', src: 's1' }, { id: 'b2', drawId: 'gone', src: 's2' }];
  pg.drawBanners(won);
  assert.deepStrictEqual(pg.data.banners.map((b) => [b.champ, b.title]), [['乙', '圣诞赛'], ['', '']]);
  assert.deepStrictEqual(pg.data.dots, [0, 1]);
  assert.deepStrictEqual(pg.data.banners.map((b) => b.many), [false, false], '单打冠军还是大字');
  pg.draws[0].teams = { 乙: ['乙', '丁', '戊'] }; pg.drawBanners(won);
  assert.deepStrictEqual([pg.data.banners[0].champ, pg.data.banners[0].many], ['乙 / 丁 / 戊', true], '两个人以上写小一号');
  delete pg.draws[0].teams; pg.drawBanners(won);
  pg.pickSlide({ currentTarget: { dataset: { i: 1 } } }); pg.heroStop();
  assert.deepStrictEqual([pg.data.slide, pg.data.prev], [1, 0]);
  pg.bannerSrc = [pg.bannerSrc[0]];
  pg.drawBanners({});
  assert.deepStrictEqual([pg.data.slide, pg.data.prev, pg.data.banners[0].champ], [0, -1, '']);
  pg.heroStart();
  assert.ok(!pg.heroTimer, '只有一张不转');
});

test('轮播照片：失败两次的不再放，别的照片重新取地址也不带回来；管理页打开时接着看检测结果', async () => {
  const B = require('../utils/banner');
  let def; global.Page = (o) => { def = o; };
  global.wx = { getStorageSync() {}, setStorageSync() {}, setStorage() {} };
  const f = require.resolve('../pages/draw/draw'); delete require.cache[f]; require(f);
  const load = B.load, drop = B.drop;
  try {
    B.drop = () => {}; B.load = async () => [{ id: 'a', drawId: '', src: 'a2' }, { id: 'b', drawId: '', src: 'b2' }];
    const pg = Object.assign({}, def, { data: Object.assign(JSON.parse(JSON.stringify(def.data)), { banners: [] }), setData(p) { Object.assign(this.data, p); }, render() {} });
    pg.bannerSrc = [{ id: 'a', src: 'a1' }, { id: 'b', src: 'b1' }];
    const fail = (id) => pg.bannerFail({ currentTarget: { dataset: { id } } });
    await fail('a'); await fail('a');
    assert.deepStrictEqual(pg.bannerSrc.map((b) => b.id), ['b']);
    await fail('b');
    assert.deepStrictEqual(pg.bannerSrc.map((b) => b.src), ['b2']);
  } finally { B.load = load; B.drop = drop; }
  assert.ok(/this\.load\(\)\.then\(\(\) => \{ if \(this\.checking\) this\.poll\(0\); \}\)/.test(require('fs').readFileSync(path.join(__dirname, '../pkg-manage/banners/banners.js'), 'utf8')));
});

test('首页轮播管理页（2026-12-28 改版）：没有照片时大上传框 + 自带 3 张小图；有照片后上传框变一条跟在最后，放满不显示', () => {
  const read = (f) => require('fs').readFileSync(path.join(__dirname, '../pkg-manage/banners/banners.' + f), 'utf8');
  const xml = read('wxml');
  assert.ok(/wx:if="\{\{ready && !full\}\}" class="bn-up-box \{\{list\.length \? 'sm' : ''\}\}"[^>]*bindtap="add"/.test(xml) && xml.indexOf('bn-up-box') > xml.indexOf('wx:for="{{list}}"'));
  assert.ok(/wx:if="\{\{ready && !list\.length\}\}">[\s\S]*hero-court\.jpg[\s\S]*hero-2\.jpg[\s\S]*hero-3\.jpg/.test(xml) && !/btn-primary|art-ball/.test(xml));
  assert.ok(/max: r\.max, live, full: live >= r\.max/.test(read('js')));
});

test('轮播照片：两位管理员同时传第 6 张，不会存进 7 张；被撤的那张文件一起删', async () => {
  const env = setup();
  for (let i = 0; i < 5; i++) ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'p' + i) }));
  let hit = false, inner = null;
  env.afterQuery = async (c) => { // 第一位刚数完（5 张），第二位整个传完
    if (c !== 'banners' || hit) return;
    hit = true;
    inner = await env.call('alice', 'bannerAdd', { fileID: pf('alice', 'x') });
  };
  no(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'y') }), /最多放 6 张/);
  env.afterQuery = null;
  ok(inner);
  assert.strictEqual(Object.keys(env.coll('banners')).length, 6);
});

test('首页轮播管理页：一次选多张，只能选到放满；取消裁剪的跳过，一张没成功不影响其他；先选的排前面', async () => {
  const P = require('../utils/photo'), B = require('../utils/banner'), db = require('../utils/db');
  let def; global.Page = (o) => { def = o; };
  let files = ['a', 'b', 'c', 'd'], asked = 0, modal = null;
  const tips = [], sent = [];
  global.wx = {
    getStorageSync() {}, setStorageSync() {}, setStorage() {}, hideLoading() {}, pageScrollTo() {},
    showLoading: (o) => tips.push(o.title), showModal: (o) => { modal = o; },
    chooseMedia: (o) => { asked = o.count; if (files) o.success({ tempFiles: files.map((x) => ({ tempFilePath: x })) }); else o.fail({ errMsg: 'chooseMedia:fail cancel' }); },
    cropImage: (o) => (o.src === 'b' ? o.fail({ errMsg: 'cropImage:fail cancel' }) : o.success({ tempFilePath: o.src + '1' })),
  };
  const f = require.resolve('../pkg-manage/banners/banners'); delete require.cache[f]; require(f);
  const old = [P.toSize, B.upload, db.myOpenid, console.error];
  let loads = 0;
  const pg = Object.assign({}, def, { temp: {}, data: Object.assign({}, def.data, { ready: true, live: 2, max: 6 }), setData(p) { Object.assign(this.data, p); }, canvas: async () => ({}), load: async () => { loads++; } });
  try {
    console.error = () => {};
    P.toSize = async (c, src) => src;
    db.myOpenid = async () => 'alice';
    B.upload = async (x) => { sent.push(x); return 'id-' + x; };
    await pg.add();
    assert.strictEqual(asked, 4, '已有 2 张，最多再选 4 张');
    assert.deepStrictEqual(sent, ['d1', 'c1', 'a1'], '倒着传：先选的最后传、排最前');
    assert.deepStrictEqual(tips.slice(-3), ['上传 1 / 3', '上传 2 / 3', '上传 3 / 3']);
    assert.deepStrictEqual([modal, loads, pg.data.busy], [null, 1, false]);
    sent.length = 0;
    B.upload = async (x) => { if (x === 'c1') throw new Error('网络不好'); sent.push(x); return 'id-' + x; };
    await pg.add();
    assert.deepStrictEqual(sent, ['d1', 'a1']);
    assert.strictEqual(modal.content, '传好 2 张，1 张没成功：网络不好');
    assert.strictEqual(loads, 2, '有没成功的也刷新列表');
    files = null; modal = null; sent.length = 0;
    await pg.add();
    assert.deepStrictEqual([sent.length, modal, loads, pg.picking], [0, null, 2, false]);
  } finally { [P.toSize, B.upload, db.myOpenid, console.error] = old; }
});

test('轮播照片：检测记录写好后查提前到的结果超时，照片不撤、推送到了照常公开；只超时一次就重读', async () => {
  const env = setup();
  let hits = 0, max = 2;
  env.beforeDocGet = (c, id) => { if (c === 'avatar_checks' && String(id).indexOf('early-') === 0 && hits < max) { hits++; throw Object.assign(new Error('database timeout'), { errCode: -501001 }); } };
  const { id } = ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'a') }));
  assert.strictEqual(hits, 2);
  const file = env.coll('banners')[id].fileID;
  assert.ok(file && !env.deletedFiles.includes(file));
  await pass(env, 1);
  assert.deepStrictEqual(ok(await env.call('bob', 'bannerList')).list.map((b) => b.id), [id]);
  hits = 0; max = 1;
  env.checkMedia = () => ({ errCode: 0, traceId: 'fast' });
  env.put('avatar_checks', { _id: 'early-fast', status: 'early', result: 'pass', label: 100, at: Date.now() });
  const b = ok(await asAdmin(env, 'bannerAdd', { fileID: pf('alice', 'b') }));
  assert.deepStrictEqual([hits, env.coll('banners')[b.id].status], [1, 'pass']);
});

test('下拉刷新：写了 onPullDownRefresh 的页面，json 里都要打开', () => {
  const fs = require('fs'), app = require('../app.json');
  const pages = app.pages.concat(...(app.subpackages || app.subPackages || []).map((s) => s.pages.map((x) => s.root.replace(/\/$/, '') + '/' + x)));
  const has = pages.filter((x) => /onPullDownRefresh/.test(fs.readFileSync(path.join(ROOT, x + '.js'), 'utf8')));
  assert.ok(has.includes('pkg-manage/banners/banners'));
  assert.deepStrictEqual(has.filter((x) => JSON.parse(fs.readFileSync(path.join(ROOT, x + '.json'), 'utf8')).enablePullDownRefresh !== true), []);
});

// 管理页 + 假的选图、裁剪、上传；hook 里可以改
async function withPage(files, fn) {
  const P = require('../utils/photo'), B = require('../utils/banner'), db = require('../utils/db'), cloud = require('../utils/cloud');
  const old = [P.toSize, B.upload, db.myOpenid, console.error, cloud.call, global.setTimeout];
  const h = { sent: [], modals: [], calls: [], waits: [], scrolls: 0, loading: 0, crop: (o) => o.success({ tempFilePath: o.src + '1' }), upload: async () => {} };
  let def; global.Page = (o) => { def = o; };
  global.wx = {
    getStorageSync() {}, setStorageSync() {}, setStorage() {}, showLoading() { h.loading = 1; }, hideLoading() { h.loading = 0; }, pageScrollTo() { h.scrolls++; }, showModal: (o) => h.modals.push(o.content),
    chooseMedia: (o) => o.success({ tempFiles: files.map((x) => ({ tempFilePath: x })) }), cropImage: (o) => h.crop(o),
  };
  const f = require.resolve('../pkg-manage/banners/banners'); delete require.cache[f]; require(f);
  h.pg = Object.assign({}, def, { temp: {}, data: Object.assign({}, def.data, { ready: true, live: 0, max: 6, opts: [{ id: '' }] }), setData(p) { Object.assign(this.data, p); }, canvas: async () => ({}), load: async () => {} });
  try {
    console.error = () => {};
    P.toSize = async (c, src) => src;
    db.myOpenid = async () => 'alice';
    cloud.call = async (a) => { h.calls.push(a); return {}; };
    B.upload = async (x) => { await h.upload(x); h.sent.push(x); return 'id-' + x; };
    global.setTimeout = (cb, ms) => { h.waits.push(ms); return old[5](cb, 0); };
    await fn(h);
  } finally { [P.toSize, B.upload, db.myOpenid, console.error, cloud.call, global.setTimeout] = old; }
}

test('首页轮播管理页：裁剪失败的隔一会儿再试一次，还不行才算没成功；取消的不重试', () => withPage(['a', 'b', 'c'], async (h) => {
  const tried = [];
  h.crop = (o) => {
    tried.push(o.src);
    if (o.src === 'a') return o.fail({ errMsg: 'cropImage:fail cancel' });
    if (o.src === 'c' || tried.filter((x) => x === 'b').length === 1) return o.fail({ errMsg: 'cropImage:fail' });
    o.success({ tempFilePath: o.src + '1' });
  };
  await h.pg.add();
  assert.deepStrictEqual([tried, h.waits, h.sent], [['a', 'b', 'b', 'c', 'c'], [350, 350], ['b1']]);
  assert.deepStrictEqual(h.modals, ['传好 1 张，1 张没成功：裁剪失败，请重试']);
}));

test('首页轮播管理页：裁剪间隙误点卡片按钮不起作用，裁好的照片照样上传', () => withPage(['a', 'b'], async (h) => {
  const ev = { currentTarget: { dataset: { id: 'x' } }, detail: { value: 0 } };
  h.crop = (o) => { h.pg.moveUp(ev); h.pg.setChamp(ev); o.success({ tempFilePath: o.src + '1' }); };
  await h.pg.add();
  assert.deepStrictEqual([h.calls, h.sent, h.modals], [[], ['b1', 'a1'], []]);
  await h.pg.run('保存中', async () => { h.calls.push('after'); });
  assert.deepStrictEqual(h.calls, ['after'], '传完按钮照常能用');
}));

test('首页轮播管理页：中途退出就停，不在别的页面弹窗、滚动，「上传中」要收掉', async () => {
  await withPage(['a', 'b'], async (h) => {
    h.crop = (o) => { h.pg.onUnload(); o.success({ tempFilePath: o.src + '1' }); };
    await h.pg.add();
    assert.deepStrictEqual([h.sent, h.modals, h.scrolls, h.loading], [[], [], 0, 0]);
  });
  for (const bad of [false, true]) await withPage(['a', 'b', 'c'], async (h) => {
    h.upload = async () => { h.pg.onUnload(); if (bad) throw new Error('网络不好'); };
    await h.pg.add();
    assert.deepStrictEqual([h.sent, h.modals, h.scrolls, h.loading], [bad ? [] : ['c1'], [], 0, 0]);
  });
});

test('轮播照片底边过渡到标题栏的淡紫，只占最下面一点（盖高了发朦），首页和管理页预览同一套；底边是直的，高度不是整数像素时也不露照片的线', () => {
  const read = (f) => require('fs').readFileSync(path.join(ROOT, f), 'utf8');
  const nav = JSON.parse(read('app.json')).window.navigationBarBackgroundColor;
  const rgb = [1, 3, 5].map((i) => parseInt(nav.slice(i, i + 2), 16)).join(', ');
  const css = { home: read('pages/draw/draw.wxss'), mg: read('pkg-manage/banners/banners.wxss') };
  const rule = (s, k) => s.match(new RegExp(`\\.${k} \\{[^}]*\\}`))[0];
  const bg = (r) => r.match(/background: .*;/)[0];
  assert.ok(read('pages/draw/draw.wxml').includes('class="hero-fade"') && read('pkg-manage/banners/banners.wxml').includes('class="bn-fade"'));
  const fade = bg(rule(css.home, 'hero-fade'));
  assert.strictEqual(fade, bg(rule(css.mg, 'bn-fade')));
  assert.deepStrictEqual([...new Set(fade.match(/rgba\((\d+, \d+, \d+)/g))], ['rgba(' + rgb]);
  // 不露线：渐变不平铺、最底下全盖住，外框是同一个淡紫，照片停在全盖住的那段里
  assert.ok(fade.startsWith(`background: no-repeat linear-gradient(to top, rgba(${rgb}, 1) 0%, rgba(${rgb}, 1) 8%`));
  [rule(css.home, 'hero-fade'), rule(css.mg, 'bn-fade')].forEach((r) => assert.ok(Number(r.match(/height: (\d+)%/)[1]) <= 30));
  assert.ok(rule(css.home, 'hero\\.photo').includes('background: ' + nav) && rule(css.mg, 'bn-pic').includes('background: ' + nav));
  assert.ok(css.home.includes('.hero.photo .bg-img, .hero.photo .hero-slide { height: calc(100% - 6rpx); }') && rule(css.mg, 'bn-img').includes('height: calc(100% - 6rpx)'));
  assert.ok(!/border-radius/.test(rule(css.home, 'hero')));
});

test('轮播照片：管理页换完照片，后台的首页马上换好（刚传的用本机文件），切回去不闪旧照片；之前没回来的旧读取不用；离开首页后不再更新', async () => {
  const B = require('../utils/banner'), cloud = require('../utils/cloud'), db = require('../utils/db');
  const downloads = [];
  global.wx = {
    env: { USER_DATA_PATH: 'u' }, getStorageSync() {}, setStorageSync() {}, setStorage() {}, hideShareMenu() {}, showToast() {},
    getFileSystemManager: () => ({ mkdirSync() {}, unlinkSync() {}, saveFile() {} }), downloadFile: (o) => downloads.push(o.url),
  };
  const pages = {};
  const mk = (name, extra) => {
    let def; global.Page = (o) => { def = o; };
    const f = require.resolve('../' + name); delete require.cache[f]; require(f);
    return pages[name] = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } }, extra);
  };
  const old = [cloud.cached, cloud.fresh, db.drawsShared, db.matchesShared];
  const ids = () => home.data.banners.map((b) => [b.id, b.src]);
  const home = mk('pages/draw/draw', { hidden: true, bannerSrc: [{ id: 'old', drawId: '', src: 'u/bn/old.jpg' }] });
  try {
    B.subs.add(home.onBanners = (l) => home.useBanners(l));
    home.render();
    assert.deepStrictEqual(ids(), [['old', 'u/bn/old.jpg']]);
    let release; cloud.cached = () => new Promise((r) => { release = r; });
    const late = home.loadBanners();
    [db.drawsShared, db.matchesShared] = [async () => [], async () => []];
    cloud.fresh = async () => ({ max: 6, list: [
      { id: 'n1', drawId: '', url: 'https://t/n1', status: 'pass' }, { id: 'n2', drawId: '', url: 'https://t/n2', status: 'checking' }, { id: 'n3', drawId: '', url: 'https://t/n3', status: 'pass' }] });
    const mg = mk('pkg-manage/banners/banners', { temp: { n1: 'tmp/n1.jpg' } });
    await mg.load();
    const now = [['n1', 'tmp/n1.jpg'], ['n3', 'https://t/n3']];
    assert.deepStrictEqual(ids(), now, '检测中的不给首页');
    assert.deepStrictEqual(mg.data.list.map((b) => [b.src, b.live, b.state]), [['tmp/n1.jpg', true, ''], ['', true, '检测中'], ['https://t/n3', true, '']], '检测中的只写状态，照样能选冠军、上移');
    assert.deepStrictEqual(downloads, ['https://t/n1', 'https://t/n3'], '照常存到本机');
    release({ list: [{ id: 'old', drawId: '', url: 'https://t/old' }] }); await late;
    assert.deepStrictEqual(ids(), now, '晚回来的旧名单不用');
    cloud.cached = async () => ({ list: [{ id: 'old', drawId: '', url: 'https://t/old' }] }); // 60 秒缓存里还是旧的
    cloud.fresh = async () => ({ list: [{ id: 'n1', drawId: '', url: 'https://t/x1' }, { id: 'n3', drawId: '', url: 'https://t/x3' }] });
    await home.loadBanners();
    assert.deepStrictEqual(ids(), now, '切回首页直接问云端，不用旧缓存；同一张照片不换地址');
    mg.gone = true; cloud.fresh = async () => ({ max: 6, list: [] });
    await mg.load();
    assert.deepStrictEqual([ids(), home.data.dots.length], [[], 3], '全删了：回到自带的 3 张');
    home.onUnload();
    assert.strictEqual(B.subs.has(home.onBanners), false);
  } finally { [cloud.cached, cloud.fresh, db.drawsShared, db.matchesShared] = old; B.subs.clear(); }
  assert.ok(/BN\.subs\.add\(this\.onBanners/.test(require('fs').readFileSync(path.join(ROOT, 'pages/draw/draw.js'), 'utf8')));
});

module.exports = T;
