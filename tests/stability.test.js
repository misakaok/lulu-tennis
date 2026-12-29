// 第二批稳定性（小程序端）：积分组件的管理员按钮、选人弹层的搜索词、dataset 退回分页的条件、缓存代际保护、
// 活动详情的乱序 / 连点、资料页的异步覆盖。页面 / 组件在 vm 里跑（假的 wx）；utils 用真实代码 + 可控的云函数
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

function loadDef(file, deps, wx, extra) {
  const filename = path.join(ROOT, file);
  let def;
  vm.runInNewContext(read(file), Object.assign({
    require: (id) => (deps && deps[id]) || createRequire(filename)(id), wx, console, setTimeout: () => 0, clearTimeout() {},
    Page: (d) => { def = d; }, Component: (d) => { def = d; }, getCurrentPages: () => [],
  }, extra));
  return def;
}
const setPath = function (o) {
  Object.keys(o).forEach((k) => {
    const ks = k.split('.'); let t = this.data;
    ks.slice(0, -1).forEach((x) => { if (!t[x] || typeof t[x] !== 'object') t[x] = {}; t = t[x]; });
    t[ks[ks.length - 1]] = o[k];
  });
};
const page = (def) => Object.assign({}, def, { data: plain(def.data), setData: setPath });
const comp = (def, data) => Object.assign({}, def.methods, { data: Object.assign(plain(def.data), data || {}), setData: setPath, triggerEvent() {} });

// 真实的 utils（db / memo / cloud / member），云函数由测试控制：handler(data) 返回 result（或抛错模拟网络异常）
function client(handler) {
  const storage = { member_ok_at: Date.now(), my_openid: 'me' };
  const calls = [];
  global.wx = {
    getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = plain(v); }, setStorage: ({ key, data }) => { storage[key] = plain(data); },
    removeStorageSync: (k) => { delete storage[k]; }, getStorageInfoSync: () => ({ keys: Object.keys(storage) }),
    reLaunch() {}, showToast() {},
    cloud: { callFunction: async ({ data }) => { calls.push(data.action); return { result: await handler(data) }; } },
  };
  global.getCurrentPages = () => [];
  Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
  const req = (m) => require(path.join(ROOT, 'utils', m + '.js'));
  return { db: req('db'), memo: req('memo'), cloud: req('cloud'), member: req('member'), storage, calls };
}

/* ---------- 积分组件：管理员按钮以云端为准 ---------- */
test('积分组件：云端明确返回 admin 时以云端为准（撤销管理员后按钮收起）；旧版云函数没带 admin 才看本机', async () => {
  const run = async (admin, local) => {
    const def = loadDef('pkg-manage/components/cup-board/cup-board.js', {
      '../../../utils/cloud': { cached: async () => Object.assign({ list: [] }, admin === undefined ? {} : { admin }) },
      '../../../utils/db': { playersShared: async () => [], profilesOf: () => ({}), myOpenid: async () => 'me' },
      '../../../utils/member': { isAdminLocal: () => local, knownActive: () => true },
    }, { pageScrollTo() {} });
    const c = comp(def, { admin: local });
    await c.load();
    return c.data.admin;
  };
  assert.strictEqual(await run(false, true), false, '本机还记着是管理员，云端说不是：收起');
  assert.strictEqual(await run(true, false), true);
  assert.strictEqual(await run(undefined, true), true, '旧版云函数：沿用本机');
  assert.strictEqual(await run(undefined, false), false);
});

/* ---------- 选人弹层：换场景清空搜索词 ---------- */
test('选人弹层：代报名选完第一位接着选搭档（同一个弹层换了一批人）、标题变了，都清空搜索词；多选只是勾选变了不清空', () => {
  const def = loadDef('pkg-manage/components/member-sheet/member-sheet.js', {}, {});
  const people = [{ uid: 'a', name: 'Alice' }, { uid: 'b', name: 'Bob' }, { uid: 'c', name: 'Carl' }];
  const sh = comp(def, { title: '添加报名', list: people });
  const set = (k, v) => { sh.data[k] = v; sh.filter(); }; // 属性变化时组件的 observer 调 filter
  def.lifetimes.attached.call(sh);
  sh.onQ({ detail: { value: 'b' } });
  assert.deepStrictEqual(sh.data.shown.map((x) => x.uid), ['b']);
  set('list', people.map((x) => Object.assign({}, x, { on: x.uid === 'b' }))); // 多选：同一批人，勾选变了
  assert.strictEqual(sh.data.q, 'b', '勾选不清空搜索词');
  assert.deepStrictEqual(sh.data.shown.map((x) => x.uid), ['b']);
  // 代报名：选了 Bob，弹层不关，换成「选择 Bob 的搭档」（标题和名单都变）
  sh.data.title = '选择 Bob 的搭档';
  set('list', people.filter((x) => x.uid !== 'b'));
  assert.strictEqual(sh.data.q, '', '换场景清空搜索词');
  assert.deepStrictEqual(sh.data.shown.map((x) => x.uid), ['a', 'c'], '搜索词清空后显示全部可选的人');
  // 只换标题
  sh.onQ({ detail: { value: 'a' } });
  set('title', '先加入的球友');
  assert.strictEqual(sh.data.q, '');
  assert.match(read('pkg-manage/components/member-sheet/member-sheet.js'), /'title, list': function \(\) \{ if \(this\._ready\) this\.filter\(\); \}/);
});

/* ---------- dataset 退回分页的条件 ---------- */
test('dataset：只有「未知操作」（旧版云函数）退回分页；网络异常、服务器出错不悄悄改成分页再读', async () => {
  // 网络异常
  let c = client(async (d) => { if (d.action === 'dataset') throw new Error('timeout'); return { ok: true, data: [] }; });
  await assert.rejects(() => c.db.fetchMatches(), /网络异常/);
  assert.ok(!c.calls.includes('data'), '没有退回分页读取：' + c.calls.join(','));
  // 别的错误（比如服务器出错）：照常报错，不再分页读
  c = client(async (d) => (d.action === 'dataset' ? { ok: false, error: '服务器出错，请稍后再试' } : { ok: true, data: [] }));
  await assert.rejects(() => c.db.fetchPlayersFull(), /服务器出错/);
  assert.ok(!c.calls.includes('data'));
  // 旧版云函数：退回分页
  c = client(async (d) => (d.action === 'dataset' ? { ok: false, error: '未知操作' } : { ok: true, data: [] }));
  assert.deepStrictEqual(await c.db.fetchMatches(), []);
  assert.ok(c.calls.includes('data'));
});

/* ---------- 缓存代际保护 ---------- */
test('缓存代际：读的过程中有写操作，晚到的 drawDetail、cloud.fresh 结果不写回缓存', async () => {
  let gate = null;
  const c = client(async (d) => {
    if (gate) await gate.p;
    if (d.action === 'drawDetail') return { ok: true, draw: { _id: 'd1', title: 'T', status: 'signup' }, profile: { name: 'Me' }, signups: [] };
    if (d.action === 'listMembers') return { ok: true, active: [{ uid: 'a' }] };
    return { ok: true };
  });
  // 没有写入：照常放进缓存并更新本机资料
  await c.db.fetchDrawDetail('d1');
  assert.ok(c.db.peekDrawDetail('d1'));
  assert.deepStrictEqual(c.storage.my_profile, { name: 'Me' });
  // 读的时候自己做了一次写操作（缓存作废，如刚改完资料）：结果照样返回给页面，但不放进缓存、也不拿旧资料盖掉本机 my_profile
  c.storage.my_profile = { name: 'NewMe' };
  c.memo.invalidate();
  gate = deferred();
  let task = c.db.fetchDrawDetail('d1');
  await flush(); c.memo.invalidate(); gate.resolve();
  assert.strictEqual((await task).draw.title, 'T');
  assert.strictEqual(c.db.peekDrawDetail('d1'), null, '旧结果没写回');
  assert.deepStrictEqual(c.storage.my_profile, { name: 'NewMe' }, '旧 drawDetail 没把新资料盖掉');
  gate = deferred();
  task = c.cloud.fresh('listMembers');
  await flush(); c.memo.invalidate(); gate.resolve();
  assert.strictEqual((await task).active.length, 1);
  assert.strictEqual(c.cloud.peek('listMembers'), undefined);
  gate = null;
  await c.cloud.fresh('listMembers');
  assert.ok(c.cloud.peek('listMembers'), '没有写入时照常留给别的页面');
  // memo.put 的 since
  assert.strictEqual(c.memo.put('k', c.memo.ANY, 1, c.memo.epoch() - 1), false);
  assert.strictEqual(c.memo.put('k', c.memo.ANY, 1, c.memo.epoch()), true);
});

test('读战绩、球员的时候换了轮播图 / 置顶活动：不相关，读到的照常留下、头像照常更新；录了分才算旧的', async () => {
  let gate = null, n = 0;
  const player = { _id: 'p1', _openid: 'u1', self: true, name: '小明', photo: 'cloud://a/1.jpg', shown: true };
  const c = client(async (d) => {
    if (d.action === 'dataset') { if (gate) await gate.p; return { ok: true, hash: 'h' + (++n), matches: [], players: [player] }; }
    return { ok: true };
  });
  const photo = require(path.join(ROOT, 'utils', 'photo.js')), got = [];
  photo.setPlayers = (arr) => got.push(arr.length);
  const during = async (colls) => {
    c.memo.invalidate(); gate = deferred(); got.length = 0;
    const task = c.db.playersShared();
    await flush(); c.memo.invalidate(colls); gate.resolve();
    await task; return got.length;
  };
  assert.strictEqual(await during(['banners']), 1);
  assert.strictEqual(await during(['draws', 'requests']), 1);
  assert.strictEqual(await during(['players']), 0, '球员改过：这份不用来更新头像');
  assert.strictEqual(await during(), 0, '全部作废：也不用');
  const [a, b] = [c.memo.epoch('draws'), c.memo.epoch(['matches', 'players'])];
  c.memo.invalidate(['draws']);
  assert.deepStrictEqual([c.memo.epoch('draws') - a, c.memo.epoch(['matches', 'players']) - b], [1, 0]);
});

/* ---------- 活动详情：身份晚到 ---------- */
test('从分享卡片直接进活动详情：本机还没记过管理员，云端查到是就再读一次、管理入口出来；身份没变不多读', async () => {
  const run = async (before, after) => {
    let admin = before, reads = 0;
    const v = Object.assign({ data: { draw: { _id: 'd1' }, canEdit: before }, load: async () => { reads++; } });
    const def = loadDef('pages/draw-view/draw-view.js', {
      '../../utils/db': {}, '../../utils/member': { statusCached: async () => { admin = after; }, isAdminLocal: () => admin },
    }, {});
    await def.checkAdmin.call(v, Promise.resolve());
    return reads;
  };
  assert.deepStrictEqual([await run(false, true), await run(false, false), await run(true, true), await run(true, false)], [1, 0, 0, 1]);
  assert.ok(/this\.checkAdmin\(this\.load\(\)\)/.test(require('fs').readFileSync(path.join(ROOT, 'pages/draw-view/draw-view.js'), 'utf8')));
});

/* ---------- 活动详情：乱序和连点 ---------- */
function drawView(over) {
  const db = Object.assign({ matchesShared: async () => [], cachedMatches: () => [], cachedMatchesOrNull: () => [], playersShared: async () => [], cachedPlayersFull: () => [], profilesOf: () => ({}), myOpenid: async () => 'me', cachedProfile: () => ({ name: 'Me' }), getMyProfile: async () => ({ name: 'Me' }) }, over.db || {});
  const wx = Object.assign({ showToast() {}, showModal() {}, setNavigationBarTitle() {}, stopPullDownRefresh() {} }, over.wx || {});
  const def = loadDef('pages/draw-view/draw-view.js', {
    '../../utils/db': db, '../../utils/cloud': over.cloud || { call: async () => ({}) }, '../../utils/pick': over.pick || {}, '../../utils/share-card': {},
  }, wx);
  const p = page(def);
  p.id = 'd1';
  return p;
}
test('活动详情 load 防乱序：先发的请求晚回来，不覆盖后发的结果；出错也只认最后一次', async () => {
  const reqs = [];
  const p = drawView({ db: { fetchDrawDetail: () => { const x = deferred(); reqs.push(x); return x.p; } } });
  const shown = [];
  p.show = async (d) => { shown.push(d.title); };
  const first = p.load(), second = p.load();
  await flush();
  reqs[1].resolve({ draw: { _id: 'd1', title: '新' }, profile: null, signups: [] });
  await second;
  reqs[0].resolve({ draw: { _id: 'd1', title: '旧' }, profile: null, signups: [] });
  await first;
  assert.deepStrictEqual(shown, ['新']);
  // 旧请求失败不把页面改成「加载失败」
  const third = p.load(), fourth = p.load();
  await flush();
  reqs[3].resolve({ draw: { _id: 'd1', title: '最新' }, profile: null, signups: [] }); await fourth;
  reqs[2].reject(new Error('网络异常')); await third;
  assert.deepStrictEqual(shown, ['新', '最新']);
  assert.ok(!p.data.error);
});
test('活动详情 loadSignups 防乱序：旧 load 已进入 loadSignups，后发的新 load 先完成时，旧名单晚到不覆盖新名单', async () => {
  const playerGates = [];
  let n = 0;
  const p = drawView({
    db: {
      fetchDrawDetail: async () => {
        const k = ++n;
        return {
          draw: { _id: 'd1', title: '报名赛', status: 'signup', type: 'single', mode: 'bracket', size: 4 },
          profile: { name: 'Me' },
          signups: k === 1 ? [{ _id: 's1', _openid: 'alice', name: 'Alice' }] : [{ _id: 's1', _openid: 'alice', name: 'Alice' }, { _id: 's2', _openid: 'bob', name: 'Bob' }],
        };
      },
      playersShared: () => { const g = deferred(); playerGates.push(g); return g.p; }, // 共享版球员在 load 里和 drawDetail 同时读
      cachedPlayersFull: () => [],
    },
  });
  p.makeCover = () => {};
  const first = p.load();
  await flush();
  assert.strictEqual(playerGates.length, 1, '第一次 load 在等球员列表（名单已先按本机球员画出）');
  const second = p.load();
  await flush();
  assert.strictEqual(playerGates.length, 2, '第二次 load 也在等球员列表');
  // 第二次先返回（2 人报名）
  playerGates[1].resolve([{ name: 'Alice', uid: 'alice', self: true }, { name: 'Bob', uid: 'bob', self: true }]);
  await second;
  assert.deepStrictEqual(p.data.signups.map((x) => x.name), ['Alice', 'Bob']);
  // 第一次晚返回（只有 1 人）：不得覆盖
  playerGates[0].resolve([{ name: 'Alice', uid: 'alice', self: true }]);
  await first;
  assert.deepStrictEqual(p.data.signups.map((x) => x.name), ['Alice', 'Bob']);
});
test('活动详情防连点：报名在第一个 await 前上锁；取消报名的确认框、退赛申请 / 处理整个过程只走一次', async () => {
  // 报名：读资料还没回来时又点了一次
  const prof = deferred(); let signs = 0;
  let p = drawView({ db: { getMyProfile: () => prof.p, signUp: async () => { signs++; return {}; } } });
  p.loadSignups = async () => {};
  const a = p.join(null), b = p.join(null);
  assert.strictEqual(b, undefined, '第二次直接忽略');
  prof.resolve({ name: 'Me' }); await a;
  assert.strictEqual(signs, 1);
  await p.join(null);
  assert.strictEqual(signs, 2, '上一次结束后可以再点');
  // 取消报名：确认框还开着时再点不弹第二个；确认后只取消一次
  const modals = []; let cancels = 0;
  p = drawView({ db: { mySignup: async () => ({ _id: 's' }), cancelSignup: async () => { cancels++; } }, wx: { showModal: (o) => modals.push(o) } });
  p.loadSignups = async () => {};
  const q1 = p.quit(); p.quit(); p.quit();
  await flush();
  assert.strictEqual(modals.length, 1);
  modals[0].success({ confirm: true }); await q1;
  assert.strictEqual(cancels, 1);
  assert.strictEqual(p.data.busy, false);
  const q2 = p.quit(); await flush(); modals[1].success({ confirm: false }); await q2;
  assert.strictEqual(cancels, 1, '点了「取消」不提交');
  assert.strictEqual(modals.length, 2, '关掉后可以再点');
  // 退赛申请：选原因的弹窗还开着时再点无效；提交只有一次
  const why = deferred(); const sent = [];
  p = drawView({ pick: { reason: () => why.p }, cloud: { call: async (action) => { sent.push(action); return { list: [], owner: false, myEntrants: [], withdrawals: [] }; } } });
  p.d = { _id: 'd1', entrants: [] };
  const w1 = p.requestWithdraw();
  assert.strictEqual(p.requestWithdraw(), undefined);
  why.resolve('受伤'); await w1;
  assert.deepStrictEqual(sent, ['requestWithdraw', 'drawRequests']);
  // 发起人处理（同意 / 拒绝）共用同一把锁
  const why2 = deferred(); const sent2 = [];
  p = drawView({ pick: { reason: () => why2.p }, cloud: { call: async (action, data) => { sent2.push(action + ':' + data.approve); return { list: [], owner: true, myEntrants: [], withdrawals: [] }; } } });
  p.d = { _id: 'd1', entrants: ['Alice'] };
  p.load = async () => {};
  p.data.wdPending = [{ id: 'r1', entrant: 'Alice' }];
  const ev = { currentTarget: { dataset: { i: 0 } } };
  const r1 = p.rejectWithdraw(ev);
  assert.strictEqual(p.approveWithdraw(ev), undefined, '拒绝还没完成时点同意无效');
  assert.strictEqual(p.rejectWithdraw(ev), undefined);
  why2.resolve('已经开赛，请打完'); await r1;
  assert.deepStrictEqual(sent2, ['handleWithdraw:false', 'drawRequests:undefined']);
});
test('同意退赛申请：之前已经登记过的不再问处理方式，写明仍按原来登记的；没登记过的小组赛退赛照常要选', async () => {
  const run = async (withdrawals, result) => {
    const sent = [], sheets = [], modals = [], toasts = [];
    const p = drawView({
      pick: { reason: async () => '受伤' }, cloud: { call: async (action, data) => { sent.push(plain(data)); return result; } },
      wx: { showActionSheet: (o) => { sheets.push(1); o.success({ tapIndex: 1 }); }, showModal: (o) => modals.push(o.content), showToast: (o) => toasts.push(o.title) },
    });
    p.d = { _id: 'd1', mode: 'groups', type: 'single', status: 'drawn', groupCount: 1, entrants: ['Alice', 'Bob'], groups: [{ name: 'A 组', members: [{ name: 'Alice' }, { name: 'Bob' }] }], withdrawals };
    p.items = [];
    p.load = async () => {};
    p.data.wdPending = [{ id: 'r1', entrant: 'Alice' }];
    await p.approveWithdraw({ currentTarget: { dataset: { i: 0 } } });
    return { policy: sent[0].policy, sheets: sheets.length, modals, toasts };
  };
  const done = { status: 'accepted', stage: 'group', policy: 'walkover' };
  const old = await run([{ entrant: 'Alice', stage: 'group', policy: 'walkover' }], Object.assign({ already: true }, done));
  assert.deepStrictEqual([old.policy, old.sheets, old.toasts], [undefined, 0, []]);
  assert.ok(/只结掉了申请.*未赛场次判对手弃权胜/.test(old.modals[0]), old.modals[0]);
  assert.deepStrictEqual(await run([], done), { policy: 'void', sheets: 1, modals: [], toasts: ['已处理退赛'] });
});

/* ---------- 资料页 ---------- */
// 第一次建资料保存时的「是否开启公开展示？」按 consent 回答（默认「暂不开启」），其他弹窗一律点确定
function profilePage(db, consent) {
  const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {}, showModal: (o) => { if (o.complete) o.complete(); if (o.success) o.success({ confirm: o.title === '是否开启公开展示？' ? !!consent : true }); }, showLoading() {}, hideLoading() {}, navigateBack() {}, switchTab() {} };
  const def = loadDef('pkg-manage/profile/profile.js', {
    '../../utils/db': Object.assign({ cachedProfile: () => null, myOpenid: async () => 'me', setShown: async () => {}, fetchPlayersFull: async () => [] }, db),
    '../../utils/cloud': { call: async () => ({ url: '', state: '' }) },
    '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, setMine() {}, subs: new Set() },
    '../../utils/member': { statusCached: async () => ({ name: '' }) },
  }, wx);
  return page(def);
}
test('资料页：云端资料晚到时不覆盖用户已经改过的昵称 / 性别 / 水平 / 公开展示，没动过的照常填', async () => {
  const cloudProfile = deferred();
  const p = profilePage({ getMyProfile: () => cloudProfile.p });
  p.onLoad({});
  p.onName({ detail: { value: '新昵称' } });
  p.pickGender({ currentTarget: { dataset: { v: 'f' } } });
  cloudProfile.resolve({ name: '旧昵称', gender: 'm', level: 3.5, shown: true });
  await flush();
  assert.strictEqual(p.data.name, '新昵称');
  assert.strictEqual(p.data.gender, 'f');
  assert.strictEqual(p.data.level, 3.5, '没动过的水平按云端填');
  assert.strictEqual(p.data.shown, true);
  assert.strictEqual(p.data.isNew, false);
  // 都没动过：云端结果全部填上
  const q = profilePage({ getMyProfile: async () => ({ name: '旧昵称', gender: 'm', level: 3, shown: false }) });
  q.onLoad({}); await flush();
  assert.deepStrictEqual([q.data.name, q.data.gender, q.data.level, q.data.shown], ['旧昵称', 'm', 3, false]);
});
test('资料页：第一次保存资料成功、照片没传上去，之后按「已有资料」处理（再保存不再当第一次、不重带授权）', async () => {
  const saved = [];
  const p = profilePage({ getMyProfile: async () => null, saveMyProfile: async (x) => { saved.push(x); } });
  p.onLoad({}); await flush();
  assert.strictEqual(p.data.isNew, true);
  p.onName({ detail: { value: '小明' } });
  p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  p.photoTemp = '/tmp/x.jpg';
  p.uploadPhoto = async () => { throw new Error('网络异常'); };
  await p.save();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].shown, false, '第一次带上授权勾选结果（问了一次，选了「暂不开启」）');
  assert.strictEqual(p.data.isNew, false, '资料已经建好');
  assert.strictEqual(p.data.saving, false);
  await p.save();
  assert.strictEqual(saved[1].shown, undefined, '再保存是「已有资料」');
});
test('资料页：选了照片又取消公开展示，照片先撤下，点「完成」只存资料、不报照片失败', async () => {
  let ups = 0;
  const saved = [];
  const mk = async (prof) => {
    const p = profilePage({ getMyProfile: async () => prof, saveMyProfile: async (x) => { saved.push(x); } });
    p.onLoad({}); await flush();
    p.onName({ detail: { value: '小明' } });
    p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
    p.uploadPhoto = async () => { ups++; };
    p.setData({ shown: true });
    p.photoTemp = '/tmp/x.jpg';
    await p.toggleShown();
    assert.deepStrictEqual([p.data.shown, p.photoTemp], [false, '']);
    await p.save();
  };
  await mk(null); // 第一次建资料
  await mk({ name: '小明', gender: 'm', level: 3, shown: true }); // 已有资料、照片上次没传上去
  assert.deepStrictEqual([ups, saved.length, saved[0].shown], [0, 2, false]);
});
test('资料页：无缓存打开已有资料时，云端返回前提前勾选公开展示，点保存不会丢失；prefill 也不覆盖已编辑清空的昵称', async () => {
  const cloudProfile = deferred(), saved = [];
  let setShownCalls = 0;
  const p = profilePage({
    getMyProfile: () => cloudProfile.p,
    setShown: async () => { setShownCalls++; },
    saveMyProfile: async (x) => { saved.push(x); },
  });
  p.onLoad({});
  assert.strictEqual(p.data.isNew, true);
  // 云端资料还没回来就勾选了公开展示：此时 isNew 为真，没发 setShown
  await p.toggleShown();
  assert.strictEqual(setShownCalls, 0);
  assert.strictEqual(p.data.shown, true);
  // 随后云端资料返回（云端原本 shown: false）：isNew 变成 false，界面保持已勾选
  cloudProfile.resolve({ name: '老球友', gender: 'm', level: 3, shown: false });
  await flush();
  assert.strictEqual(p.data.isNew, false);
  assert.strictEqual(p.data.shown, true);
  // 点保存：仍要带上 shown: true，否则勾选会丢
  await p.save();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].shown, true);
  // 再点保存（当作返回后重新打开：保存成功后等着离开的那段时间再点不提交）：shownPending 已清，不再重复带 shown
  p.leaving = false;
  await p.save();
  assert.strictEqual(saved[1].shown, undefined);

  // prefill 晚到时不覆盖用户手动清空过的昵称
  const memStatus = deferred();
  const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {}, showModal() {}, showLoading() {}, hideLoading() {} };
  const def = loadDef('pkg-manage/profile/profile.js', {
    '../../utils/db': { cachedProfile: () => null, getMyProfile: async () => null, myOpenid: async () => 'me' },
    '../../utils/cloud': { call: async () => ({ url: '', state: '' }) },
    '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, setMine() {}, subs: new Set() },
    '../../utils/member': { statusCached: () => memStatus.p },
  }, wx);
  const q = page(def);
  q.onLoad({});
  await flush();
  q.onName({ detail: { value: '临时' } });
  q.onName({ detail: { value: '' } });
  memStatus.resolve({ name: '准入昵称' });
  await flush();
  assert.strictEqual(q.data.name, '', '用户改过又清空的昵称不被 prefill 填回去');

  // 云端资料还没到就点保存：先等它，不问「是否开启公开展示？」；原来就有资料的不问、不带授权，确实是第一次设置的才问，点「开启展示」带上 shown: true
  for (const had of [true, false]) {
  const late = deferred(), saved2 = [];
  let modalDone = null;
  const wx2 = {
    hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {}, showLoading() {}, hideLoading() {}, navigateBack() {}, switchTab() {},
    showModal(o) { if (o.title === '是否开启公开展示？') modalDone = (c) => o.success({ confirm: c }); else if (o.success) o.success({ confirm: true }); },
  };
  const def2 = loadDef('pkg-manage/profile/profile.js', {
    '../../utils/db': { cachedProfile: () => null, getMyProfile: () => late.p, myOpenid: async () => 'me', saveMyProfile: async (x) => { saved2.push(x); }, fetchPlayersFull: async () => [] },
    '../../utils/cloud': { call: async () => ({ url: '', state: '' }) },
    '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, setMine() {}, subs: new Set() },
    '../../utils/member': { statusCached: async () => ({ name: '' }) },
  }, wx2);
  const r = page(def2);
  r.onLoad({});
  r.onName({ detail: { value: '老球友' } });
  r.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  const saving = r.save();
  await flush();
  assert.deepStrictEqual([modalDone, saved2.length], [null, 0], '资料没读到：不问也不存');
  late.resolve(had ? { name: '老球友', gender: 'm', level: 3, shown: true } : null);
  await flush();
  assert.strictEqual(typeof modalDone === 'function', !had, '老成员不问，第一次设置的才问');
  if (modalDone) modalDone(true);
  await saving;
  assert.strictEqual(saved2.length, 1);
  assert.deepStrictEqual([saved2[0].shown, r.data.shown], [had ? undefined : true, true], '老成员的勾选和云端一致；点「开启展示」的授权不能丢');
  assert.strictEqual(r.data.saving, false);
  }
});

test('资料页：本机没缓存、云端还没回来就点「完成」：等读到已有资料再存，不盖掉已有的公开展示和水平；读不到就不存', async () => {
  const got = deferred(), saved = [];
  const p = profilePage({ getMyProfile: () => got.p, saveMyProfile: async (x) => { saved.push(x); } });
  p.onLoad({});
  p.onName({ detail: { value: '老球友' } });
  p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  const saving = p.save();
  await flush();
  assert.strictEqual(saved.length, 0);
  got.resolve({ name: '老球友', gender: 'm', level: 4, shown: true });
  await saving;
  assert.deepStrictEqual([saved.length, saved[0].shown, saved[0].level], [1, undefined, 4]);
  // 一直读不到：不存
  let reads = 0;
  const q = profilePage({ getMyProfile: async () => { reads++; throw new Error('网络异常'); }, saveMyProfile: async (x) => { saved.push(x); } });
  q.onLoad({}); await flush();
  q.onName({ detail: { value: '老球友' } });
  q.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  await q.save();
  assert.deepStrictEqual([reads, saved.length, q.data.saving], [2, 1, false], '再读一次还不行就不存');
});
test('资料页：云端还没回来就同意公开展示并选了照片：资料到了先存同意再传照片', async () => {
  const got = deferred(), log = [];
  const P = { pick: async () => '/tmp/x.jpg' };
  const real = loadDef('pkg-manage/profile/profile.js', {
    '../../utils/db': { cachedProfile: () => null, myOpenid: async () => 'me', getMyProfile: () => got.p, setShown: async (on) => { log.push('shown:' + on); }, fetchPlayersFull: async () => [] },
    '../../utils/cloud': { call: async () => ({ url: '', state: '' }) },
    '../../utils/photo': Object.assign({ peek: () => '', fileOf: () => '', applyMine() {}, setMine() {}, subs: new Set() }, P),
    '../../utils/member': { statusCached: async () => ({ name: '' }) },
  }, { hideShareMenu() {}, showToast() {}, showLoading() {}, hideLoading() {}, showModal: (o) => o.success({ confirm: true }) });
  const q = page(real);
  q.uploadPhoto = async () => { log.push('upload'); };
  q.onLoad({});
  const picking = q.pick('album');
  await flush();
  assert.deepStrictEqual(log, []);
  got.resolve({ name: '老球友', gender: 'm', level: 3, shown: false });
  await picking; await flush();
  assert.deepStrictEqual(log, ['shown:true', 'upload']);
});
test('编辑活动：用户已经动过的不被晚到的云端内容盖掉，没动过的照常按最新的填', async () => {
  const got = deferred();
  const draw = { _id: 'd1', title: '周六约球', date: '2026-12-30', venue: '1 号', _openid: 'boss' };
  const e = page(loadDef('pkg-manage/event-edit/event-edit.js', {
    '../../utils/db': { peekDrawDetail: () => ({ draw }), cachedOpenid: () => 'boss', getDraw: () => got.p },
    '../../utils/member': { knownActive: () => true, isAdminLocal: () => true, status: async () => ({ status: 'active', isAdmin: true, uid: 'boss' }) },
  }, { setNavigationBarTitle() {}, hideShareMenu() {} }));
  e.onLoad({ id: 'd1' });
  e.onInfo({ detail: { date: '2026-12-30' } }); // 表单填好先报一次原样的
  e.onInfo({ detail: { date: '2026-12-31' } }); // 用户改了日期
  got.resolve(Object.assign({}, draw, { title: '别人改的名称', date: '2027-01-01' }));
  await flush();
  assert.deepStrictEqual([e.data.title, e.data.value.date, e.info.date], ['别人改的名称', '2026-12-30', '2026-12-31']);
});
test('分段切换：同一页两个分段各记各的序号，先后点两个分段内容都换；同一个连点只换最后一次', () => {
  const { segSwitch } = require('../utils/seg');
  const cbs = [], done = [], ctx = { setData: (_o, cb) => cbs.push(cb) };
  segSwitch(ctx, { viewSeg: 'a' }, () => done.push('view'));
  segSwitch(ctx, { filterSeg: 'x' }, () => done.push('x'));
  segSwitch(ctx, { filterSeg: 'y' }, () => done.push('y'));
  cbs.forEach((f) => f());
  assert.deepStrictEqual(done, ['view', 'y']);
});

/* ---------- 防乱序 + 刷新失败保留画面（2026-11-25） ---------- */
test('球拍详情 / 成长档案：onShow 和下拉刷新同时读时只认最后一次；画过以后刷新失败保留画面只轻提示，从没画过才整页报错', async () => {
  const toasts = [];
  const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, showToast: (o) => toasts.push(o.title), stopPullDownRefresh() {} };
  const racket = (no) => ({ rackets: [{ id: 'r1', no, brand: 'wilson', model: 'Blade', status: 'active', remind: {} }], logs: [] });
  // 球拍详情
  let queue = [];
  const api = { cachedList: () => null, load: () => { const d = deferred(); queue.push(d); return d.p; } };
  const v = page(loadDef('pkg-tools/racket-view/racket-view.js', { '../../utils/rackets': api }, wx));
  v.onLoad({ id: 'r1' });
  const a = v.load(), b = v.load();
  queue[1].resolve(racket(2)); await b;
  queue[0].resolve(racket(1)); await a;
  assert.strictEqual(v.data.r.no, 2, '先发后到的旧结果不覆盖');
  const c = v.load();
  queue[2].reject(new Error('网络异常')); await c;
  assert.deepStrictEqual([v.data.error, v.data.r.no, toasts.length], ['', 2, 1], '画过：保留画面，只轻提示');
  const w = page(loadDef('pkg-tools/racket-view/racket-view.js', { '../../utils/rackets': { cachedList: () => null, load: async () => { throw new Error('网络异常'); } } }, wx));
  w.onLoad({ id: 'r1' });
  await w.load();
  assert.strictEqual(w.data.error, '网络异常', '从没画过：整页显示读取失败');
  // 成长档案
  queue = [];
  const rec = (id) => ({ id, date: '2026-11-20', type: 'single', kind: 'practice', result: 'win', setGames: 4, noAd: true, bestOf: 1, sets: [{ a: 4, b: 2 }], tags: [], createdAt: 1 });
  const A = { peek: () => null, list: () => { const d = deferred(); queue.push(d); return d.p; } };
  const db = { cachedOpenid: () => '', myOpenid: async () => '', playersShared: async () => [], matchesShared: async () => [], profilesOf: () => ({}) };
  const g = page(loadDef('pkg-manage/growth/growth.js', { '../../utils/archive': A, '../../utils/db': db }, wx));
  g.onLoad();
  const g1 = g.load(), g2 = g.load();
  queue[1].resolve([rec('new1'), rec('new2')]); await flush();
  queue[0].resolve([rec('old')]); await flush();
  assert.strictEqual(g.data.groups[0].rows.length, 2, '旧结果不覆盖新结果');
  const g3 = g.load();
  queue[2].reject(new Error('网络异常')); await Promise.all([g1, g2, g3]);
  assert.deepStrictEqual([g.data.error, g.data.groups[0].rows.length], ['', 2], '画过：保留画面');
  const h = page(loadDef('pkg-manage/growth/growth.js', { '../../utils/archive': { peek: () => null, list: async () => { throw new Error('网络异常'); } }, '../../utils/db': db }, wx));
  h.onLoad();
  await h.load();
  assert.strictEqual(h.data.error, '网络异常', '从没画过：整页显示读取失败');
  // 成长档案清除全部后读不到：不留着已清除的记录（球拍页已去掉「清除全部」按钮，改在单支球拍详情里删）
  assert.ok(/this\.drawn = false;[^\n]*\n?\s*return this\.load\(\)/.test(read('pkg-manage/growth/growth.js')), 'pkg-manage/growth/growth.js');
  for (const f of ['pages/racket/racket.js', 'pkg-manage/history/history.js']) assert.ok(/const seq = this\.loadSeq = \(this\.loadSeq \|\| 0\) \+ 1;/.test(read(f)) && /seq !== this\.loadSeq/.test(read(f)), f + ' 防乱序');
});

test('资料页：删照片、开关公开展示后的预热只读共享版球员（不复制全部球员）', () => {
  const js = read('pkg-manage/profile/profile.js');
  assert.strictEqual((js.match(/\(db\.playersShared \|\| db\.fetchPlayersFull\)\(\)\.catch\(\(\) => \{\}\)/g) || []).length, 2);
  assert.ok(!/db\.fetchPlayersFull\(\)\.catch\(\(\) => \{\}\)/.test(js));
});

/* ---------- P1-10：4 个主 Tab 页与 player-home 防乱序、弱网保 myId、访客态守卫 ---------- */
test('P1-10 · 活动/战绩/排行/我的/player-home 补齐 loadSeq 防乱序，player-home 弱网不清空 myId，draw.js 访客态已删除', async () => {
  const mkMatch = (id, a, b, date = '2026-12-10') => ({
    _id: id, type: 'single', date, createdAt: 1, outcome: 'normal', winner: 'a',
    a: [a], b: [b], aIds: [a.toLowerCase()], bIds: [b.toLowerCase()],
    aKeys: [a.toLowerCase()], bKeys: [b.toLowerCase()], sets: [{ a: 4, b: 1 }],
  });

  // 1) pages/draw/draw.js：并发 load 乱序丢弃旧包 + 旧请求报错不弹窗 + showNew 访客态守卫
  {
    const drawReqs = [], statusReqs = [], toasts = [];
    const def = loadDef('pages/draw/draw.js', {
      '../../utils/db': {
        drawsShared: () => { const d = deferred(); drawReqs.push(d); return d.p; },
        matchesShared: async () => [],
        cachedMatches: () => [],
        myOpenid: async () => 'me',
        fetchMySignups: async () => [],
      },
      '../../utils/member': {
        statusCached: () => { const d = deferred(); statusReqs.push(d); return d.p; },
        hideTabs() {},
      },
      '../../utils/alerts': { updateMatches() {}, updateDraws() {}, drawTagOf: () => '', nextMoved: () => false, version: () => 0 },
    }, { showToast: (o) => toasts.push(o.title) });
    const p = page(def);
    const l1 = p.load(), l2 = p.load();
    await flush();
    statusReqs[0].resolve({ status: 'active', isAdmin: false });
    statusReqs[1].resolve({ status: 'active', isAdmin: true });
    drawReqs[1].resolve([{ _id: 'd2', title: '新活动', mode: 'bracket', size: 4, status: 'signup', date: '2026-12-20' }]);
    await l2;
    assert.deepStrictEqual(p.data.shown.map((x) => x.title), ['新活动']);
    assert.strictEqual(p.data.canPublish, true);
    // 先发的旧请求晚回来：不覆盖新活动
    drawReqs[0].resolve([{ _id: 'd1', title: '旧活动', mode: 'bracket', size: 4, status: 'signup', date: '2026-12-19' }]);
    await l1;
    assert.deepStrictEqual(p.data.shown.map((x) => x.title), ['新活动'], '旧包不得覆盖新活动');
    // 旧请求报错不弹网络异常提示、不置 nextStale
    const l3 = p.load(), l4 = p.load();
    await flush();
    statusReqs[2].resolve({ status: 'active', isAdmin: true });
    statusReqs[3].resolve({ status: 'active', isAdmin: true });
    drawReqs[3].resolve([{ _id: 'd3', title: '最新活动', mode: 'bracket', size: 4, status: 'signup', date: '2026-12-21' }]);
    await l4;
    drawReqs[2].reject(new Error('timeout'));
    await l3;
    assert.deepStrictEqual([p.data.shown.map((x) => x.title), p.data.nextStale, toasts.length], [['最新活动'], false, 0]);
    // 访客态（12-17 删掉了：谁打开都是正式成员）不再有守卫要测
  }

  // 2) pages/index/index.js：并发 load 乱序丢弃旧包 + 旧失败不弹 toast
  {
    const reqs = [], toasts = [];
    const def = loadDef('pages/index/index.js', {
      '../../utils/db': {
        matchesAllShared: () => { const d = deferred(); reqs.push(d); return d.p; },
        matchesShared: async () => [],
        playersShared: async () => [],
        profilesOf: () => ({}),
        myOpenid: async () => 'alice',
      },
      '../../utils/alerts': { updateMatches() {}, matchTags: () => ({}), seeMatches() {}, viewMatches() {}, applyBadges() {}, uid: () => '' },
    }, { showToast: (o) => toasts.push(o.title) });
    const p = page(def);
    const l1 = p.load(), l2 = p.load();
    await flush();
    reqs[1].resolve([mkMatch('m1', 'Alice', 'Bob'), mkMatch('m2', 'Alice', 'Carl')]);
    await l2;
    assert.strictEqual(p.data.totalCount, 2);
    reqs[0].resolve([mkMatch('m0', 'Alice', 'Dora')]);
    await l1;
    assert.strictEqual(p.data.totalCount, 2, '旧战绩回包不得覆盖新战绩');
    const l3 = p.load(), l4 = p.load();
    await flush();
    reqs[3].resolve([mkMatch('m1', 'Alice', 'Bob'), mkMatch('m2', 'Alice', 'Carl'), mkMatch('m3', 'Alice', 'Eve')]);
    await l4;
    reqs[2].reject(new Error('net'));
    await l3;
    assert.deepStrictEqual([p.data.totalCount, toasts.length], [3, 0]);
  }

  // 3) pages/rank/rank.js：并发 load 乱序丢弃旧包 + 旧失败不弹 toast
  {
    const reqs = [], toasts = [];
    const pls = [
      { uid: 'alice', name: 'Alice', self: true, shown: true, level: 3 },
      { uid: 'bob', name: 'Bob', self: true, shown: true, level: 3 },
    ];
    const pf = { alice: pls[0], bob: pls[1] };
    const def = loadDef('pages/rank/rank.js', {
      '../../utils/db': {
        matchesShared: () => { const d = deferred(); reqs.push(d); return d.p; },
        playersShared: async () => pls,
        profilesOf: () => pf,
        myOpenid: async () => 'alice',
      },
    }, { showToast: (o) => toasts.push(o.title) });
    const p = page(def);
    const l1 = p.load(), l2 = p.load();
    await flush();
    reqs[1].resolve([mkMatch('m2', 'Bob', 'Alice')]); // Bob 胜 → Bob 排第 1
    await l2;
    assert.strictEqual(p.data.lead && p.data.lead.name, 'Bob');
    reqs[0].resolve([mkMatch('m1', 'Alice', 'Bob')]); // 旧包 Alice 排第 1，不得覆盖
    await l1;
    assert.strictEqual(p.data.lead && p.data.lead.name, 'Bob', '旧排行回包不得覆盖新排行');
    const l3 = p.load(), l4 = p.load();
    await flush();
    reqs[3].resolve([mkMatch('m3', 'Bob', 'Alice')]);
    await l4;
    reqs[2].reject(new Error('net'));
    await l3;
    assert.deepStrictEqual([p.data.lead && p.data.lead.name, toasts.length], ['Bob', 0]);
  }

  // 4) pages/me/me.js：load() 的 loadSeq 与 refreshAll() 的 refreshSeq 防并发覆盖
  {
    const memberReqs = [], equipReqs = [], cupReqs = [];
    const def = loadDef('pages/me/me.js', {
      '../../utils/member': {
        statusCached: () => { const d = deferred(); memberReqs.push(d); return d.p; },
      },
      '../../utils/archive': { list: async () => [], training: async () => ({ goals: [], logs: [] }) },
      '../../utils/cloud': { cached: () => { const d = deferred(); cupReqs.push(d); return d.p; } },
      '../../utils/db': { myOpenid: async () => 'alice' },
      '../../utils/rackets': { load: () => { const d = deferred(); equipReqs.push(d); return d.p; } },
    }, { setStorage() {} });
    const p = page(def);
    // 4a) 直接并发 load()
    const a1 = p.load(), a2 = p.load();
    await flush();
    memberReqs[1].resolve({ uid: 'new_u', isAdmin: true, joinedAt: 200 });
    await a2;
    assert.deepStrictEqual([p.data.myId, p.data.isAdmin, p.data.joinedAt], ['new_u', true, 200]);
    memberReqs[0].resolve({ uid: 'old_u', isAdmin: false, joinedAt: 100 });
    await a1;
    assert.deepStrictEqual([p.data.myId, p.data.isAdmin, p.data.joinedAt], ['new_u', true, 200], '旧 load 不得覆盖新身份');
    // 4b) 并发 refreshAll()：第 1 次 cup 先回来写入 patch1，但 equip 卡住；第 2 次全部先完成，第 1 次晚结束不得把旧 patch1 刷回界面
    const yr = new Date().getFullYear();
    const stop = (id, tier, pts) => ({
      _id: id, status: 'published', year: yr, date: `${yr}-05-01`, kind: 'weekly', format: 'single',
      results: [{ key: 'alice', ids: ['alice'], tier, base: pts, bonus: 0, total: pts }],
    });
    const r1 = p.refreshAll();
    await flush();
    cupReqs[0].resolve({ list: [stop('s1', 'runnerUp', 8)] }); // 8 分（旧）
    memberReqs[2].resolve({ uid: 'alice', isAdmin: false, joinedAt: 100, pendingApply: 0 });
    await flush();
    const r2 = p.refreshAll();
    await flush();
    cupReqs[1].resolve({ list: [stop('s2', 'champion', 10)] }); // 10 分（新）
    memberReqs[3].resolve({ uid: 'alice', isAdmin: true, joinedAt: 100, pendingApply: 2 });
    equipReqs[1].resolve({ rackets: [], logs: [] });
    await r2;
    assert.deepStrictEqual([p.data.cup && p.data.cup.single, p.data.isAdmin], ['10', true]);
    equipReqs[0].resolve({ rackets: [], logs: [] }); // 解阻塞 r1
    await r1;
    assert.deepStrictEqual([p.data.cup && p.data.cup.single, p.data.isAdmin], ['10', true], '旧 refreshAll 不得把旧 patch 盖回界面');
  }

  // 4c) 目标先读到、比赛数据后到、球拍最后才到：年度目标卡写最新场次，不被先算好的 0 场盖回去
  {
    const equip = deferred(), yr = String(new Date().getFullYear());
    const def = loadDef('pages/me/me.js', {
      '../../utils/member': { statusCached: async () => ({ uid: 'alice', isAdmin: false, joinedAt: 1 }) },
      '../../utils/archive': { list: async () => [], training: async () => ({ goals: [{ year: yr, matches: 50 }], logs: [] }) },
      '../../utils/cloud': { cached: async () => ({ list: [] }) },
      '../../utils/db': { myOpenid: async () => 'alice' },
      '../../utils/rackets': { load: () => equip.p },
    }, { setStorage() {} });
    const p = page(def);
    const all = p.refreshAll();
    await flush();
    p.onHomeSummary({ detail: { report: { curLevel: 3.2, yearPlayed: 14 } } });
    assert.deepStrictEqual([p.data.goalCard.big, p.data.goalCard.unit], ['14', '/ 50 场']);
    equip.resolve({ rackets: [], logs: [] });
    await all;
    assert.deepStrictEqual([p.data.goalCard.big, p.data.goalCard.unit], ['14', '/ 50 场'], '几路都读完后不得变回 0 场');
  }

  // 5) components/player-home/player-home.js：loadSeq 防乱序 + 弱网 myOpenid() 失败不清空已缓存 this.myId
  {
    const pReqs = [];
    let failId = false, nextId = 'u1';
    const def = loadDef('components/player-home/player-home.js', {
      '../../utils/db': {
        cachedOpenid: () => 'u1',
        cachedProfiles: () => ({ u1: { uid: 'u1', name: '缓存名', shown: true, level: 3 } }),
        cachedPlayersFull: () => [{ uid: 'u1', name: '缓存名', self: true, shown: true, level: 3 }],
        cachedMatchesOrNull: () => [],
        profilesOf: (ps) => Object.fromEntries(ps.map((x) => [x.uid, x])),
        playersShared: () => { const d = deferred(); pReqs.push(d); return d.p; },
        matchesShared: async () => [],
        myOpenid: async () => { if (failId) throw new Error('network'); return nextId; },
      },
    }, { nextTick: (f) => f() });
    const c = comp(def, { uid: 'u1', mine: true });
    const l1 = c.load(), l2 = c.load();
    await flush();
    pReqs[1].resolve([{ uid: 'u1', name: '新昵称', self: true, shown: true, level: 3 }]);
    await l2;
    assert.strictEqual(c.data.view.profile.name, '新昵称');
    assert.strictEqual(c.data.isSelf, true);
    pReqs[0].resolve([{ uid: 'u1', name: '旧昵称', self: true, shown: true, level: 3 }]);
    await l1;
    assert.strictEqual(c.data.view.profile.name, '新昵称', '旧 player-home 回包不得覆盖新资料');
    // 弱网 myOpenid 失败返回空串：必须保留已缓存的 this.myId，isSelf 保持 true
    failId = true;
    const l3 = c.load();
    await flush();
    pReqs[2].resolve([{ uid: 'u1', name: '新昵称2', self: true, shown: true, level: 3 }]);
    await l3;
    assert.deepStrictEqual([c.myId, c.data.isSelf, c.data.view.profile.name], ['u1', true, '新昵称2'], '弱网 myOpenid 失败不得清空 this.myId');
  }
});

/* ---------- P1-11：高危写操作弹窗前防连点锁 + fail 防死锁 ---------- */
test('P1-11 · match-social / 活动详情弹窗期防连点且 fail 正确释放锁', async () => {
  // 1) match-social：revoke / respond / rule / cancelRequest 均走 actLock，弹窗与选原因期间拒绝重入，fail 不死锁
  {
    const modals = [], calls = [];
    let reasonGate = null;
    const def = loadDef('pkg-manage/components/match-social/match-social.js', {
      '../../../utils/cloud': { call: async (action, data) => { calls.push([action, data]); return { ok: true, matchId: 'm1', finished: true }; } },
      '../../../utils/pick': { reason: () => { reasonGate = deferred(); return reasonGate.p; } },
    }, {
      showModal: (o) => modals.push(o),
      showToast() {},
    });
    const c = comp(def, { matchId: 'm1', st: { finished: true, canAdminRevoke: true, request: { id: 'req1', canRespond: true, canRule: true, canCancel: true } } });
    c.load = async () => {};
    // revoke 连点：只弹 1 个确认框，fail 后解锁可再点
    const r1 = c.revoke();
    assert.strictEqual(c.revoke(), undefined, 'revoke 弹窗期拒绝连点');
    assert.strictEqual(c.confirm(), undefined, '弹窗期同卡 confirm 也拒绝重入');
    await flush();
    assert.strictEqual(modals.length, 1);
    modals[0].fail();
    await r1;
    assert.strictEqual(calls.length, 0);
    // 解锁后点 revoke 确认并提交
    const r2 = c.revoke();
    await flush();
    assert.strictEqual(modals.length, 2, 'fail 释放锁后可再次打开');
    modals[1].success({ confirm: true });
    await r2;
    assert.deepStrictEqual(calls.map((x) => x[0]), ['revokeMatch']);
    assert.strictEqual(c.data.busy, false);
    // respond 拒绝：pick.reason 期间连点被拦截
    calls.length = 0;
    const p1 = c.respond({ currentTarget: { dataset: { v: '0' } } });
    assert.strictEqual(c.respond({ currentTarget: { dataset: { v: '0' } } }), undefined);
    await flush();
    reasonGate.resolve('记错比分');
    await p1;
    assert.deepStrictEqual(calls.map((x) => x[0]), ['respondScoreChange']);
    // rule：需要 confirmImpact 时，二次确认弹窗 fail 必须释放锁（不死锁）
    let ruleCalls = 0;
    const def2 = loadDef('pkg-manage/components/match-social/match-social.js', {
      '../../../utils/cloud': { call: async (action) => { ruleCalls++; return action === 'ruleScoreChange' ? { needConfirm: true, impact: [{ stage: '最后一轮', a: 'A', b: 'B', score: '4-1' }] } : { ok: true }; } },
      '../../../utils/pick': { reason: async () => '按实际比分裁定' },
    }, { showModal: (o) => modals.push(o), showToast() {} });
    modals.length = 0;
    const c2 = comp(def2, { matchId: 'm1', st: { finished: true, request: { id: 'req1', canRule: true } } });
    c2.load = async () => {};
    const rl1 = c2.rule({ currentTarget: { dataset: { v: '1' } } });
    assert.strictEqual(c2.cancelRequest(), undefined, 'rule 进行中 cancelRequest 不重入');
    await flush();
    assert.strictEqual(modals.length, 1);
    modals[0].fail(); // 模拟二次确认弹窗 fail
    await rl1;
    assert.strictEqual(ruleCalls, 1);
    // 锁必须已释放，能继续发起下一次操作
    const cr = c2.cancelRequest();
    assert.ok(cr, 'rule 二次弹窗 fail 后锁已释放');
    await cr;
    assert.strictEqual(ruleCalls, 2);
  }

  // 2) pages/draw-view/draw-view.js：toggleFill / closeDraw / reopenDraw / revealLineups / remove 弹窗期全链防连点 + fail 解锁
  {
    const modals = [];
    let fillCalls = 0, closeCalls = 0, revealCalls = 0, pickGate = null;
    const p = drawView({
      db: {
        setFillByes: async () => { fillCalls++; },
        closeDraw: async () => { closeCalls++; },
      },
      cloud: { call: async (action) => { if (action === 'revealLineups') revealCalls++; return { revealed: 1 }; } },
      pick: { reason: () => { pickGate = deferred(); return pickGate.p; } },
      wx: { showModal: (o) => modals.push(o), showToast() {} },
    });
    p.d = { _id: 'd1', mode: 'groups_ko', groupCount: 3, advance: 2, entrants: Array.from({ length: 9 }, (_, i) => 'P' + i) };
    p.load = async () => {};

    // toggleFill
    p.setData({ canFill: true, fillOn: false });
    const f1 = p.toggleFill();
    const f2 = p.toggleFill();
    await flush();
    assert.strictEqual(modals.length, 1, 'toggleFill 弹窗期间连点只弹一次');
    modals[0].fail();
    await Promise.all([f1, f2]);
    assert.strictEqual(fillCalls, 0);
    const f3 = p.toggleFill();
    await flush();
    assert.strictEqual(modals.length, 2, 'toggleFill fail 后锁已释放');
    modals[1].success({ confirm: true });
    await f3;
    assert.strictEqual(fillCalls, 1);

    // closeDraw & reopenDraw 共用 closeLock
    modals.length = 0;
    p.setData({ canClose: true, canReopen: true, closeBusy: false });
    const c1 = p.closeDraw();
    assert.strictEqual(p.closeDraw(), undefined, 'closeDraw 选原因期间防连点');
    assert.strictEqual(p.reopenDraw(), undefined, 'closeDraw 期间 reopenDraw 不重入');
    await flush();
    pickGate.resolve('下雨');
    await flush();
    assert.strictEqual(modals.length, 1);
    modals[0].fail();
    await c1;
    assert.strictEqual(closeCalls, 0);
    const ro1 = p.reopenDraw();
    assert.strictEqual(p.reopenDraw(), undefined, 'reopenDraw 弹窗期间防连点');
    await flush();
    assert.strictEqual(modals.length, 2);
    modals[1].success({ confirm: true });
    await ro1;
    assert.strictEqual(closeCalls, 1);

    // revealLineups
    modals.length = 0;
    p.setData({ reveal: { go: 2, wait: 0 }, busy: false });
    const rv1 = p.revealLineups();
    assert.strictEqual(p.revealLineups(), undefined, 'revealLineups 弹窗期间防连点');
    await flush();
    assert.strictEqual(modals.length, 1);
    modals[0].fail();
    await rv1;
    assert.strictEqual(revealCalls, 0);
    const rv2 = p.revealLineups();
    await flush();
    assert.strictEqual(modals.length, 2);
    modals[1].success({ confirm: true });
    await rv2;
    assert.strictEqual(revealCalls, 1);
  }
});

/* ---------- P1-2（前端）+ P1-12：删除活动仅管理员、必选 drop 原因、分享直达删除回退首页 ---------- */
test('P1-2 & P1-12 · 删除按钮仅管理员可见，发起人/管理员删除均必选 drop 原因，navigateBack 失败回退活动首页', async () => {
  const xml = read('pages/draw-view/draw-view.wxml');
  assert.ok(/<view wx:if="\{\{canEdit\}\}" class="act-cell"><view class="btn-danger act-btn"[^>]*bindtap="remove">/.test(xml), '删除按钮仅管理员可见');

  const modals = [], picks = [], removed = [], tabs = [];
  let backShouldFail = true;
  const p = drawView({
    db: { removeDraw: async (id, reason, title) => { removed.push({ id, reason, title }); } },
    pick: { reason: async (kind, title) => { picks.push({ kind, title }); return '活动取消'; } },
    wx: {
      showModal: (o) => { modals.push(o); o.success({ confirm: true }); },
      showLoading() {}, hideLoading() {}, showToast() {},
      navigateBack: (o) => { if (backShouldFail && o && o.fail) o.fail(); },
      switchTab: (o) => tabs.push(o.url),
    },
  });
  p.d = { _id: 'd1', title: '周日活动' };

  // 1) 非管理员发起人：无法触发删除
  p.setData({ isOwner: true, canManage: true, canEdit: false });
  assert.strictEqual(p.remove(), undefined);
  assert.deepStrictEqual([modals.length, picks.length, removed.length], [0, 0, 0]);

  // 2) 管理员兼发起人：一样要选 E.REASONS.drop 原因，且分享直达 navigateBack 失败时回退首页
  p.setData({ isOwner: true, canManage: true, canEdit: true });
  await p.remove();
  assert.deepStrictEqual(picks, [{ kind: 'drop', title: '删除原因' }], '发起人删除也必选 drop 原因');
  assert.deepStrictEqual(removed, [{ id: 'd1', reason: '活动取消', title: '周日活动' }]);
  assert.deepStrictEqual(tabs, ['/pages/draw/draw'], '分享直达无上一页时回退活动首页');

  // 3) 删除弹窗期间连点拒绝重入，fail 释放锁
  const heldModals = [];
  const p2 = drawView({
    db: { removeDraw: async () => { throw new Error('不应提交'); } },
    pick: { reason: async () => '活动取消' },
    wx: { showModal: (o) => heldModals.push(o), showLoading() {}, hideLoading() {}, showToast() {} },
  });
  p2.d = { _id: 'd1', title: '周日活动' };
  p2.setData({ isOwner: false, canManage: true, canEdit: true });
  const rm1 = p2.remove();
  assert.strictEqual(p2.remove(), undefined, 'remove 弹窗期拒绝连点');
  await flush();
  assert.strictEqual(heldModals.length, 1);
  heldModals[0].fail();
  await rm1;
  const rm2 = p2.remove();
  assert.ok(rm2, 'remove fail 后锁已释放');
  await flush();
  assert.strictEqual(heldModals.length, 2);
  heldModals[1].success({ confirm: false });
  await rm2;
});

/* ---------- 晚到的旧数据、写盘先后、切页面时的小毛病 ---------- */
test('资料页：云端资料还没读完就点「完成」，自己没改昵称的存云端最新的，改过的存自己改的', async () => {
  const run = async (typed) => {
    const wait = deferred(), saved = [];
    const p = page(loadDef('pkg-manage/profile/profile.js', {
      '../../utils/db': { cachedProfile: () => ({ name: '旧名', gender: 'm', level: 3 }), getMyProfile: () => wait.p, myOpenid: async () => 'me', saveMyProfile: async (x) => { saved.push(plain(x)); } },
      '../../utils/cloud': { call: async () => ({}) },
      '../../utils/photo': { peek: () => '', fileOf: () => '', applyMine() {}, subs: new Set() },
    }, { hideShareMenu() {}, showLoading() {}, hideLoading() {}, showToast() {}, showModal() {}, setNavigationBarTitle() {} }));
    p.onLoad({});
    if (typed) p.onName({ detail: { value: typed } });
    const job = p.save();
    await flush();
    wait.resolve({ name: '新名', gender: 'm', level: 3, shown: true });
    await job;
    return saved.map((x) => x.name);
  };
  assert.deepStrictEqual(await run(''), ['新名']);
  assert.deepStrictEqual(await run('自己改'), ['自己改']);
});

test('本机资料：改资料、开关公开展示之前发出的读取晚到了，不把旧资料写回本机', async () => {
  const waits = [];
  const c = client(async (d) => {
    if (d.action === 'data') { const w = deferred(); waits.push(w); return w.p; }
    return { ok: true, shown: true, shownVer: 2 };
  });
  const doc = (name, shown) => ({ ok: true, data: [{ _id: 'p', _openid: 'me', self: true, name, shown }] });
  const old = c.db.getMyProfile();
  await flush();
  const now = c.db.saveMyProfile({ name: '新名', level: 3, gender: 'm' });
  await flush();
  assert.strictEqual(waits.length, 2);
  waits[1].resolve(doc('新名', false)); await now;
  waits[0].resolve(doc('旧名', false)); await old;
  assert.strictEqual(c.storage.my_profile.name, '新名');
  const late = c.db.getMyProfile();
  await flush();
  await c.db.setShown(true);
  waits[2].resolve(doc('新名', false)); await late;
  assert.strictEqual(c.storage.my_profile.shown, true, '刚打开的公开展示没被旧结果关掉');
});

test('我的报名：读的期间刚报名 / 取消过，这份旧名单不存进本机', async () => {
  const wait = deferred();
  const c = client(async (d) => (d.action === 'mySignups' ? wait.p : { ok: true }));
  const job = c.db.fetchMySignups();
  await flush();
  c.memo.invalidate(['signups']);
  wait.resolve({ ok: true, list: [{ _id: 's1' }] });
  assert.strictEqual((await job).length, 1, '照常返回');
  assert.strictEqual(c.storage.cache_my_signups, undefined);
});

test('球拍本机缓存：写不进去就删掉上次的，不留着旧列表；先写的失败不删后写的', async () => {
  let n = 0;
  const c = client(async () => ({ ok: true, rackets: [{ id: 'r' + n++ }], logs: [] }));
  const RK = require(path.join(ROOT, 'utils/rackets.js')), jobs = [];
  global.wx.setStorage = (o) => jobs.push(o);
  c.storage[RK.KEY] = { uid: 'me', rackets: [{ id: 'old' }], logs: [] };
  await RK.load();
  jobs[0].fail({ errMsg: 'exceed' });
  assert.strictEqual(c.storage[RK.KEY], undefined);
  c.memo.invalidate(); await RK.load();
  c.memo.invalidate(); await RK.load();
  c.storage[RK.KEY] = plain(jobs[2].data); jobs[2].success();
  jobs[1].fail({ errMsg: 'exceed' });
  assert.strictEqual(c.storage[RK.KEY].rackets[0].id, 'r2');
});

test('照片缩略图：正在存的那张（写好了、还没记进索引）不会被启动时的清理误删', () => {
  const old = global.wx, files = {}, store = {};
  let saving;
  global.wx = {
    env: { USER_DATA_PATH: '/u' }, getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = v; },
    downloadFile: (o) => o.success({ statusCode: 200, tempFilePath: 't' }),
    getFileSystemManager: () => ({
      mkdirSync() {}, statSync: () => ({ size: 1 }), unlinkSync: (f) => { delete files[f]; }, readdirSync: () => Object.keys(files).map((f) => f.split('/').pop()),
      saveFile: (o) => { files[o.filePath] = 1; saving = o; },
    }),
  };
  const file = path.join(ROOT, 'utils/photo-cache.js');
  delete require.cache[file];
  try {
    const L = require(file), id = 'cloud://e/player-photos/u1/a.jpg';
    files['/u/pl/stray.jpg'] = 1;
    L.save(id, 'https://x', () => true);
    L.prune(new Set([id]));
    assert.deepStrictEqual(Object.keys(files), ['/u/pl/u1_a.jpg'], '多余的照样清掉，正在存的留着');
    saving.success();
    assert.strictEqual(L.get(id), '/u/pl/u1_a.jpg');
    L._restart();
  } finally { delete require.cache[file]; global.wx = old; }
});

test('战绩页：选日期时日期和当日摘要一次传；过了零点回来重算「今天 / 昨天」', () => {
  const RealDate = Date;
  let now = new RealDate(2026, 10, 25, 23, 50).getTime();
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
  const p = page(loadDef('pages/index/index.js', {
    '../../utils/db': { profilesOf: () => ({}) }, '../../utils/tabbar': { sync() {} },
    '../../utils/alerts': { applyBadges() {}, viewMatches() {}, uid: () => '' },
  }, {}, { Date: FakeDate }));
  p.load = () => {};
  const m = { _id: 'm1', date: '2026-11-25', type: 'single', a: ['甲'], b: ['乙'], aKeys: ['u1'], bKeys: ['u2'], winner: 'a', sets: [{ a: 4, b: 1 }] };
  p.setSource([m], [], '', [m]); p.render(); p.onShow();
  assert.strictEqual(p.data.groups[0].label, '今天');
  now += 20 * 60000;
  p.onShow();
  assert.strictEqual(p.data.groups[0].label, '昨天');
  const sets = [];
  p.setData = function (o) { sets.push(Object.keys(o)); setPath.call(this, o); };
  p.onPickDate({ detail: { value: '2026-11-20' } });
  assert.ok(sets.length === 1 && sets[0].includes('pickDate') && sets[0].includes('daySummary'), JSON.stringify(sets));
  p.clearDate();
  assert.deepStrictEqual([p.data.pickDate, p.data.daySummary], ['', null]);
});

test('成长档案：赛季目标没读到时点格子有提示并重新读一次', () => {
  const toasts = [];
  let loads = 0;
  const p = page(loadDef('pkg-manage/growth/growth.js', { '../../utils/db': {} }, { showToast: (o) => toasts.push(o.title) }));
  p.load = () => { loads++; };
  p.openGoals();
  p.tdFailed = true; p.openGoals();
  assert.deepStrictEqual([toasts.length, loads, p.data.goalSheet], [2, 1, false], '还在读只提示；读失败过才重读；都不打开空表单');
});

test('发活动：已删掉的赛制不出现在模板和「复用上次」里；切换积分组别不清掉排好的对阵', () => {
  const old = global.wx;
  global.wx = { getStorageSync: () => [{ id: 'a', mode: 'ladder', name: '旧' }, { id: 'b', mode: 'groups', name: '新', rules: {} }] };
  try { assert.deepStrictEqual(require('../pkg-manage/utils/templates').listTemplates().saved.map((x) => x.id), ['b']); } finally { global.wx = old; }
  const p = page(loadDef('pkg-manage/draw-new/draw-new.js', { '../../utils/db': {}, '../../utils/cloud': {} }, { getStorageSync: () => '', setStorageSync() {} }));
  p.refresh = () => {};
  assert.strictEqual(p.pickLastDraw([{ _id: 'd', mode: 'round4', title: '旧', date: '2026-01-01' }]), null);
  p.data.preview = { groups: [] }; p.data.cupKind = 'weekly';
  p.setCupPointGroup({ currentTarget: { dataset: { v: '3.5' } } });
  assert.deepStrictEqual([p.data.cupPointGroup, p.data.preview], ['3.5', { groups: [] }]);
});

test('排行页：开着筛选切到别的 tab，回来是收起的；提前结束的报名活动，分享封面不写「报名中」', () => {
  const p = page(loadDef('pages/rank/rank.js', { '../../utils/db': {} }, {}));
  p.openFlt(); p.onHide();
  assert.strictEqual(p.data.fltOpen, false);
  const { cardInfo } = require('../utils/share-card');
  assert.strictEqual(cardInfo({ status: 'signup' }, {}).tag, '报名中');
  assert.strictEqual(cardInfo({ status: 'signup', endedAt: 1 }, {}).tag, '');
});

/* ---------- 少做白工 ---------- */
test('私人记录（球拍、成长档案、球场、目标）写过之后：活动、战绩的内存缓存和首屏快照都留着，私人列表照样重读；报名这类照旧作废', async () => {
  const c = client(async () => ({ ok: true, list: [] }));
  let reads = 0;
  const draws = () => c.memo.raw('d', 'draws', async () => ++reads);
  await draws();
  c.storage.cache_draw_home = { v: 1 };
  for (const a of ['racketSave', 'racketRemove', 'racketLogSave', 'racketLogRemove', 'growthSave', 'growthRemove', 'growthClear', 'courtSave', 'courtRemove', 'goalSave', 'trainingImport']) {
    await c.cloud.cached('racketList');
    const n = c.calls.length;
    await c.cloud.call(a, {});
    await draws(); await c.cloud.cached('racketList');
    assert.deepStrictEqual([reads, c.calls.length - n, !!c.storage.cache_draw_home], [1, 2, true], a);
  }
  await c.cloud.call('signUp', {});
  await draws();
  assert.deepStrictEqual([reads, c.storage.cache_draw_home], [2, undefined]);
});

test('保存资料：云端已经带回存好的资料，不再多读一次；旧版云函数没带就照旧读', async () => {
  const run = async (back) => {
    const c = client(async (d) => (d.action === 'saveProfile' ? Object.assign({ ok: true }, back) : { ok: true, data: [{ _id: 'p', _openid: 'me', self: true, name: '读到的' }] }));
    await c.db.saveMyProfile({ name: '新名', level: 3, gender: 'm' });
    return [c.calls, c.storage.my_profile.name];
  };
  assert.deepStrictEqual(await run({ profile: { _id: 'p', _openid: 'me', self: true, name: '新名' } }), [['saveProfile'], '新名']);
  assert.deepStrictEqual(await run({}), [['saveProfile', 'data'], '读到的']);
});

test('运营统计：出勤明细和三份导出不整包传给页面，复制、筛选照常；看 LULU 积分时不在后台算水平榜', () => {
  const copied = [];
  const p = page(loadDef('pkg-manage/members/members.js', { '../../utils/db': {}, '../../utils/cloud': {} }, { setClipboardData: (o) => copied.push(o.data), showToast() {} }));
  p.fillScreen = () => {};
  p.opsRaw = { draws: [], matches: [], players: [], stops: [], dropped: [] };
  p.d = { active: [{ uid: 'u1', name: '甲', nickname: '甲' }] };
  p.computeOps(2026);
  assert.deepStrictEqual(Object.keys(p.data.opsReport).sort(), ['overview', 'years']);
  assert.strictEqual(p.data.opsMembers.length, 1);
  p.setOpsExpKind({ currentTarget: { dataset: { v: 'members' } } }); p.copyOpsExport();
  assert.ok(copied[0] && copied[0] === p.opsReport.exports.membersCsv && p.data.opsExpText === copied[0]);
  p.setOpsFilter({ currentTarget: { dataset: { v: 'active30' } } });
  assert.strictEqual(p.data.opsMembers.length, 0);

  const r = page(loadDef('pages/rank/rank.js', { '../../utils/db': { profilesOf: () => ({}) } }, {}));
  let applied = 0; r.apply = () => { applied++; };
  r.setSource([], [], ''); r.data.view = 'cup'; r.render();
  assert.strictEqual(applied, 0);
  r.data.view = 'level'; r.render();
  assert.strictEqual(applied, 1);
});

test('比赛详情：回到页面时由页面重读、经 preset 传给「比分状态」，它不再自己调一次；没拿到状态时照旧自己读', async () => {
  let n = 0;
  const def = loadDef('pkg-manage/components/match-social/match-social.js', { '../../../utils/cloud': { call: async () => { n++; return {}; } } }, {});
  const c = comp(def, { matchId: 'm1', pageLoads: true, preset: { matchId: 'm1' }, board: null, revocable: false });
  await c.load(true);
  def.pageLifetimes.show.call(c); await flush();
  assert.strictEqual(n, 0);
  c.data.preset = null;
  def.pageLifetimes.show.call(c); await flush();
  assert.strictEqual(n, 1);
  assert.ok(/<match-social[^>]* page-loads /.test(read('pkg-manage/match/match.wxml')));
});

module.exports = T;
