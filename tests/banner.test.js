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
  assert.strictEqual(ok(await asAdmin(env, 'bannerList', { manage: true })).list[0].status, 'checking');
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

module.exports = T;
