// 小程序端 utils/db.js → utils/cloud.js → 云函数（内存数据库）的端到端测试
const assert = require('assert');
const path = require('path');
const createEnv = require('./mock-cloud');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ROOT = path.resolve(__dirname, '..');

// 准备一个小程序端运行环境：wx.cloud.callFunction 直接调内存里的云函数；返回新加载的 utils/db.js
// opts.storage：沿用这份本机存储（模拟冷启动：内存清空、本机存储还在）；opts.release：发布版版本号（不传是开发版）；
// opts.spy(data, result)：每次调用云函数后看一眼请求和结果
function client(env, uid, opts) {
  opts = opts || {};
  const storage = opts.storage || {};
  let calls = 0;
  global.wx = {
    getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)); },
    // 异步写：和真机一样晚一点才落盘（下一轮事件循环），落盘时走 setStorageSync（方便统计写入次数）
    // 写进发起这次写入的那个客户端（不是之后测试换上的 global.wx）
    setStorage({ key, data, success }) { const w = this; setTimeout(() => { w.setStorageSync(key, data); if (success) success(); }, 0); },
    removeStorageSync: (k) => { delete storage[k]; }, getStorageInfoSync: () => ({ keys: Object.keys(storage) }),
    cloud: {
      callFunction: async ({ data }) => {
        calls++;
        if (opts.oldCloud && data.action === 'dataset') return { result: { ok: false, error: '未知操作' } };
        const result = await env.call(uid, data.action, data);
        if (opts.spy) opts.spy(data, result);
        return { result };
      },
    },
  };
  if (opts.release) global.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release', version: opts.release } });
  global.getCurrentPages = () => [];
  storage.member_ok_at = Date.now();
  storage.my_openid = uid;
  Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
  const db = require(path.join(ROOT, 'utils/db.js'));
  return { db, calls: () => calls, storage };
}

const tick = () => new Promise((r) => setTimeout(r, 0)); // 等异步写落盘

function seed(env) {
  env.members([['alice', 'Alice'], ['bob', 'Bob'], ['carl', 'Carl']]);
  env.put('players', { _id: 'legacy', name: 'OldTimer', createdAt: 0 }); // 只有名字的历史球员
  env.put('draws', { _id: 'd1', _openid: 'alice', title: 'T', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }] });
  for (let i = 0; i < 25; i++) {
    env.put('matches', { _id: 'dm' + i, _openid: i % 2 ? 'alice' : 'bob', a: [i % 2 ? 'Alice' : 'Bob'], b: [i % 2 ? 'Bob' : 'Carl'], aIds: [i % 2 ? 'alice' : 'bob'], bIds: [i % 2 ? 'bob' : 'carl'], winner: 'a', sets: [{ a: 4, b: i % 4 }], date: '2026-10-' + String(1 + (i % 28)).padStart(2, '0'), createdAt: i });
  }
  // 一部分有旧的战绩快照，一部分没有：日常比赛录入即生效，都算正式
  const OF = require('../utils/official');
  for (let i = 0; i < 25; i += 2) env.put('verified', { _id: 'dm' + i, snap: OF.snapOf(env.coll('matches')['dm' + i]) });
  env.put('matches', { _id: 'ev1', drawId: 'd1', drawKey: '0-0', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'b', sets: [{ a: 2, b: 4 }], outcome: 'normal', date: '2026-11-01', createdAt: 100 });
  env.put('matches', { _id: 'fake', _openid: 'carl', drawId: 'd1', drawKey: '0-0', a: ['Alice'], b: ['Carl'], winner: 'b', sets: [{ a: 0, b: 4 }], date: '2026-11-02', createdAt: 101 }); // 绕过签表写的活动比分：不认可
}

test('一次性读取（dataset）和分页读取的结果完全一致', async () => {
  const env = createEnv(); env.load(); seed(env);
  const a = client(env, 'alice');
  const [m1, all1, p1] = [await a.db.fetchMatches(), await a.db.matchesAllShared(), await a.db.fetchPlayersFull()];
  const used = a.calls();
  const b = client(env, 'alice', { oldCloud: true });
  const [m2, all2, p2] = [await b.db.fetchMatches(), await b.db.matchesAllShared(), await b.db.fetchPlayersFull()];
  assert.deepStrictEqual(m1, m2); assert.deepStrictEqual(all1, all2); assert.deepStrictEqual(p1, p2);
  assert.ok(!m1.some((m) => m._id === 'fake'), '不认可的记录不出现');
  assert.ok(!all1.some((m) => m.status === 'pending'), '日常比赛录入即生效，没有待确认');
  assert.ok(m1.some((m) => m._id === 'dm1') && m1.some((m) => m._id === 'dm0'), '有没有快照都计入');
  assert.ok(used <= 2, `dataset 方式应该只调用 1～2 次云函数，实际 ${used} 次`);
  assert.ok(b.calls() > used * 3, `分页方式调用次数 ${b.calls()}，应该明显更多`);
});
// 战绩多了分段下发（2026-11-29）：测试里用 DATASET_MAX_BYTES_TEST 把上限调小，不用造几 MB 的数据
const withMax = async (bytes, fn) => {
  process.env.DATASET_MAX_BYTES_TEST = String(bytes);
  try { return await fn(); } finally { delete process.env.DATASET_MAX_BYTES_TEST; }
};
const addMany = (env, n) => { for (let i = 0; i < n; i++) env.put('matches', { _id: 'many' + i, _openid: 'alice', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: i % 4 }], date: '2026-09-' + String(1 + (i % 28)).padStart(2, '0'), createdAt: 1000 + i }); };
test('dataset 分段：超过上限时按大小切段，拼起来和整包一样；旧版小程序（不带 chunked）照旧 tooLarge', async () => {
  const env = createEnv(); env.load(); seed(env); addMany(env, 60);
  const whole = await env.call('alice', 'dataset');
  assert.ok(whole.ok && whole.hash && !whole.parts, '没超上限：整包下发');
  await withMax(8000, async () => {
    assert.ok((await env.call('alice', 'dataset')).tooLarge, '旧版小程序不带 chunked：超过上限回 tooLarge');
    const p0 = await env.call('alice', 'dataset', { chunked: true });
    assert.ok(p0.ok && p0.part === 0 && p0.parts > 1 && p0.players.length, '第 0 段带球员');
    assert.strictEqual(p0.hash, whole.hash, '指纹和整包下发时一样');
    const rest = [];
    for (let i = 1; i < p0.parts; i++) {
      const r = await env.call('alice', 'dataset', { chunked: true, part: i, hash: p0.hash });
      assert.ok(r.ok && r.part === i && !r.players, '后面的段只有比赛');
      assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 8000, '每段不超过上限');
      rest.push(...r.matches);
    }
    assert.deepStrictEqual(p0.matches.concat(rest), whole.matches, '按顺序拼起来和整包一样');
    assert.ok((await env.call('alice', 'dataset', { chunked: true, have: p0.hash })).same, '内容没变只回 same');
    env.coll('matches').many0.sets = [{ a: 4, b: 3 }];
    const kept = await env.call('alice', 'dataset', { chunked: true, part: 1, hash: p0.hash });
    assert.ok(kept.ok && kept.part === 1 && kept.hash === p0.hash, '同一个实例：按第 0 段的指纹取到那一刻的同一份');
    env.load(); // 落到另一个实例上（没有留着的分段）：重新读库，内容变了回 changed
    assert.ok((await env.call('alice', 'dataset', { chunked: true, part: 1, hash: p0.hash })).changed, '取后面几段期间内容变了：回 changed');
  });
});
test('分段读取：结果和分页读取完全一致，只调几次云函数；取的期间有人录分就整体重取', async () => {
  const env = createEnv(); env.load(); seed(env); addMany(env, 60);
  await withMax(8000, async () => {
    const b = client(env, 'alice', { oldCloud: true });
    const paged = [await b.db.fetchMatches(), await b.db.matchesAllShared(), await b.db.fetchPlayersFull()];
    const a = client(env, 'alice');
    const parts = (await env.call('alice', 'dataset', { chunked: true })).parts;
    const got = [await a.db.fetchMatches(), await a.db.matchesAllShared(), await a.db.fetchPlayersFull()];
    assert.deepStrictEqual(got, paged);
    assert.ok(a.calls() <= parts + 1, `分段读取应该只调用 ${parts} 次左右，实际 ${a.calls()} 次`);
    // 取第 1 段之前有人改了比分：第一轮拼不起来，整体重取一次，拿到的是改过的
    const c = client(env, 'alice');
    let poked = false;
    const call0 = global.wx.cloud.callFunction;
    global.wx.cloud.callFunction = async (o) => {
      // 第 1 段落到另一个实例上（env.load：没有留着的分段），取之前有人改了比分
      if (!poked && o.data.action === 'dataset' && o.data.part === 1) { poked = true; env.load(); env.coll('matches').many0.sets = [{ a: 4, b: 3 }]; }
      return call0(o);
    };
    const ms = await c.db.matchesAllShared();
    assert.ok(poked && ms.find((m) => m._id === 'many0').sets[0].b === 3, '重取后拿到最新的比分');
  });
});
// 2026-12-04：后面几段直接用第 0 段切好的那份（同一个实例里留 60 秒），不再每段都把全部战绩重读一遍
test('dataset 分段：5,000 场默认上限，后面几段不再重读全部集合；比分修改、成员移除、撤回公开展示在下一次第 0 段生效', async () => {
  const env = createEnv(); env.load(); seed(env);
  env.put('players', Object.assign({}, env.coll('players').p_bob, { photo: 'cloud://x/player-photos/bob.jpg' }));
  for (let i = 0; i < 5000; i++) env.put('matches', { _id: 'big' + i, _openid: 'alice', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 6, b: i % 5 }, { a: 6, b: (i + 2) % 5 }], date: '2025-' + String(1 + (i % 12)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0'), createdAt: 2000 + i });
  const qs = [];
  const call = async (data) => { const r = await env.call('alice', 'dataset', data); qs.push(env.queries); return r; };
  const p0 = await call({ chunked: true });
  assert.ok(p0.ok && p0.parts >= 2, '5,000 场超过默认上限，分段');
  const full = qs[0];
  const rest = [];
  for (let i = 1; i < p0.parts; i++) rest.push(await call({ chunked: true, part: i, hash: p0.hash }));
  assert.ok(rest.every((r, i) => r.ok && r.part === i + 1 && r.hash === p0.hash));
  assert.ok(full >= 9, `第 0 段读全部集合（实际 ${full} 次查询）`);
  qs.slice(1).forEach((n) => assert.ok(n <= 1, `后面几段只剩成员校验，不重读集合（实际 ${n} 次查询，第 0 段 ${full} 次）`));
  const whole = await env.call('alice', 'dataset', { chunked: true, part: 0 });
  assert.strictEqual(whole.hash, p0.hash);
  // 改比分、移除成员、撤回公开展示：下一次第 0 段就是新内容，后面几段跟着新指纹取
  const fresh = async () => {
    const a = await call({ chunked: true, have: p0.hash });
    assert.ok(a.ok && !a.same && a.hash !== p0.hash, '内容变了：不回 same');
    const ms = a.matches.slice();
    for (let i = 1; i < a.parts; i++) {
      const r = await call({ chunked: true, part: i, hash: a.hash });
      assert.strictEqual(r.hash, a.hash);
      ms.push(...r.matches);
    }
    return { players: a.players, matches: ms, hash: a.hash };
  };
  env.coll('matches').big0.sets = [{ a: 0, b: 6 }, { a: 0, b: 6 }]; env.coll('matches').big0.winner = 'b';
  const v1 = await fresh();
  assert.strictEqual(v1.matches.find((m) => m._id === 'big0').winner, 'b', '比分修改生效');
  env.coll('members').carl.status = 'removed';
  const v2 = await fresh();
  assert.ok(v2.players.find((p) => p._openid === 'carl').left, '成员移除生效');
  assert.ok(v2.players.find((p) => p._openid === 'bob').photo, '同意公开展示：有照片');
  env.coll('players').p_bob.shown = false;
  const v3 = await fresh();
  assert.ok(!('photo' in v3.players.find((p) => p._openid === 'bob')), '撤回公开展示：照片不再下发');
  // 留着的分段超过 60 秒不用：重新读库，内容变了回 changed
  const clock = require('./fake-clock')();
  await clock.run(async () => {
    const a = await call({ chunked: true });
    env.coll('matches').big1.sets = [{ a: 0, b: 6 }, { a: 0, b: 6 }];
    assert.ok((await call({ chunked: true, part: 1, hash: a.hash })).hash === a.hash, '60 秒内：同一份');
    await clock.wait(61 * 1000);
    assert.ok((await call({ chunked: true, part: 1, hash: a.hash })).changed, '过了 60 秒：重新读库，回 changed');
    assert.ok(qs[qs.length - 1] >= 9);
  });
});
test('段数太多时自动改回分页读取', async () => {
  const env = createEnv(); env.load(); seed(env); addMany(env, 300);
  await withMax(3000, async () => {
    const r = await env.call('alice', 'dataset', { chunked: true });
    assert.ok(r.ok && r.tooLarge, '超过 8 段：tooLarge');
    const c = client(env, 'alice');
    const ms = await c.db.matchesAllShared();
    assert.ok(ms.length > 300);
  });
});
test('dataset：球员只返回前端要用的字段；带上次的指纹、内容没变时只回 same', async () => {
  const env = createEnv(); env.load(); seed(env);
  env.coll('players').p_alice.secretNote = 'x';
  const r = await env.call('alice', 'dataset');
  assert.ok(r.ok && r.hash && r.matches.length && r.players.length);
  assert.ok(r.players.every((p) => !('secretNote' in p)));
  const same = await env.call('alice', 'dataset', { have: r.hash });
  assert.ok(same.ok && same.same && same.hash === r.hash && !same.matches && !same.players);
  env.coll('players').p_bob.name = 'Bobby';
  const changed = await env.call('alice', 'dataset', { have: r.hash });
  assert.ok(changed.ok && !changed.same && changed.hash !== r.hash && changed.players.some((p) => p.name === 'Bobby'));
});
test('整理后的结果也缓存：缓存期内不重写本机存储；过期后内容没变就沿用，变了才重新整理', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  let writes = 0;
  const set = global.wx.setStorageSync;
  global.wx.setStorageSync = (k, v) => { writes++; set(k, v); };
  const first = [await c.db.fetchMatches(), await c.db.matchesAllShared(), await c.db.fetchPlayersFull()];
  await tick();
  const w1 = writes, n1 = c.calls();
  assert.ok(w1 > 0);
  first[0][0].a = ['改了也不影响缓存'];
  const again = [await c.db.fetchMatches(), await c.db.matchesAllShared(), await c.db.fetchPlayersFull()];
  await tick();
  assert.strictEqual(writes, w1); assert.strictEqual(c.calls(), n1);
  assert.notDeepStrictEqual(again[0][0].a, ['改了也不影响缓存']);
  // 过了缓存期：重新问云函数（1 次），内容没变 → 不重新整理、不写存储
  const memo = require(path.join(ROOT, 'utils/memo.js'));
  const realNow = Date.now; const t0 = realNow();
  try {
    Date.now = () => t0 + memo.TTL_MS + 1000;
    const third = [await c.db.fetchMatches(), await c.db.matchesAllShared(), await c.db.fetchPlayersFull()];
    await tick();
    assert.strictEqual(c.calls(), n1 + 1); assert.strictEqual(writes, w1);
    assert.deepStrictEqual(third, again);
    // 别人改了数据：指纹变了 → 拿到新数据
    env.coll('players').p_bob.name = 'Bobby';
    Date.now = () => t0 + 2 * memo.TTL_MS + 2000;
    const ps = await c.db.fetchPlayersFull();
    await tick();
    assert.ok(ps.some((p) => p.name === 'Bobby')); assert.ok(writes > w1);
    assert.ok((await c.db.fetchMatches()).some((m) => m.a.concat(m.b).indexOf('Bobby') >= 0), '战绩里的名字跟着账号走');
    // 本机缓存被清空后：即使内容没变也重新整理并写回
    const w2 = writes;
    require(path.join(ROOT, 'utils/member.js')).clearProtected();
    c.storage.member_ok_at = Date.now();
    await c.db.fetchMatches();
    await tick();
    assert.ok(writes > w2); assert.ok(c.db.cachedMatches().length > 0);
  } finally { Date.now = realNow; }
});
test('共享数据：数据没变时返回同一个数组（页面比较引用）；复制版和共享版内容一致、互不影响；内容变了才换新数组', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const [m1, a1, p1, d1] = [await c.db.matchesShared(), await c.db.matchesAllShared(), await c.db.playersShared(), await c.db.drawsShared()];
  assert.strictEqual(await c.db.matchesShared(), m1); assert.strictEqual(await c.db.matchesAllShared(), a1);
  assert.strictEqual(await c.db.playersShared(), p1); assert.strictEqual(await c.db.drawsShared(), d1);
  assert.deepStrictEqual(await c.db.fetchMatches(), m1); assert.deepStrictEqual(await c.db.matchesAllShared(), a1);
  assert.deepStrictEqual(await c.db.fetchPlayersFull(), p1); assert.deepStrictEqual(await c.db.drawsShared(), d1);
  // 正式战绩和战绩列表里的正式记录是同一批对象
  const inAll = new Set(a1);
  assert.ok(m1.every((m) => inAll.has(m)));
  const copy = await c.db.fetchMatches();
  copy[0].a = ['改了'];
  assert.notDeepStrictEqual(m1[0].a, ['改了'], '改复制版不影响共享数据');
  // 本人资料：跟着球员列表走，不读本机存储
  const pf = c.db.profilesOf(p1);
  assert.strictEqual(pf.alice.name, 'Alice'); assert.strictEqual(c.db.profilesOf(p1), pf);
  // 过了缓存期，内容没变：仍是同一个数组，也不重写本机缓存
  await tick();
  let writes = 0;
  const set = global.wx.setStorageSync;
  global.wx.setStorageSync = (k, v) => { writes++; set(k, v); };
  const memo = require(path.join(ROOT, 'utils/memo.js'));
  const realNow = Date.now; const t0 = realNow();
  try {
    Date.now = () => t0 + memo.TTL_MS + 1000;
    assert.strictEqual(await c.db.matchesShared(), m1); assert.strictEqual(await c.db.playersShared(), p1);
    assert.strictEqual(await c.db.drawsShared(), d1);
    for (let i = 0; i < 5; i++) await c.db.drawsShared();
    await tick();
    assert.strictEqual(writes, 0, '内容没变不写本机缓存（活动列表以前每次读取都重写）');
    // 内容变了：新数组
    env.coll('players').p_bob.name = 'Bobby';
    env.coll('draws').d1.title = '新名称';
    Date.now = () => t0 + 2 * memo.TTL_MS + 2000;
    assert.notStrictEqual(await c.db.matchesShared(), m1); assert.notStrictEqual(await c.db.playersShared(), p1);
    const d2 = await c.db.drawsShared();
    assert.notStrictEqual(d2, d1); assert.strictEqual(d2[0].title, '新名称');
  } finally { Date.now = realNow; global.wx.setStorageSync = set; }
});
test('本机缓存：比赛只存一份（cache_matches_all），异步写；cachedMatches 从里面去掉待确认的；清空后晚到的写入被删掉', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  c.storage.cache_matches = [{ _id: 'old' }]; // 以前版本留下的
  const official = await c.db.fetchMatches();
  assert.strictEqual(c.storage.cache_matches_all, undefined, '异步写：还没落盘');
  await tick();
  assert.strictEqual(c.storage.cache_matches, undefined, '旧的重复缓存删掉');
  assert.deepStrictEqual(c.db.cachedMatches().map((m) => m._id).sort(), official.map((m) => m._id).sort());
  assert.strictEqual(c.db.cachedMatchesAll().length, (await c.db.matchesAllShared()).length);
  // 写入还没落盘时缓存被清空（成员资格被取消）：落盘后删掉
  const c2 = client(env, 'alice');
  await c2.db.fetchMatches();
  require(path.join(ROOT, 'utils/member.js')).clearProtected();
  await tick();
  assert.strictEqual(c2.storage.cache_matches_all, undefined);
  assert.strictEqual(c2.storage.cache_players_full, undefined);
});
test('本机缓存分段：超上限拆段（头最后写、每段不超上限），拼回一致；缺段/stamp 不符当没缓存；回落变回数组并删旧段；超 6 段不缓存；老格式可读；清空与 forget 清理全部段', async () => {
  const flush = async () => { await tick(); await tick(); await tick(); };
  const partKeys = (st) => Object.keys(st).filter((k) => k === 'cache_matches_all' || k.startsWith('cache_matches_all@'));

  // 造一批带中文昵称的比赛，验证 UTF-8 字节数估算与分段
  const env = createEnv(); env.load(); seed(env);
  env.coll('players').p_alice.name = '网球小艾';
  env.coll('players').p_bob.name = '网球大博';
  addMany(env, 40);

  // 基准：上限足够大（不拆段）
  const whole = client(env, 'alice');
  await whole.db.matchesAllShared();
  await flush();
  assert.ok(Array.isArray(whole.storage.cache_matches_all), '未超上限时按老格式直接存数组');
  assert.deepStrictEqual(partKeys(whole.storage), ['cache_matches_all']);
  const expectedAll = whole.db.cachedMatchesAll();
  const expectedOfficial = whole.db.cachedMatches();

  // 1. 超过上限拆成多段（2～6 段）
  const limit = 4000;
  const c = client(env, 'alice');
  c.db._setCachePartBytes(limit);
  try {
    await c.db.matchesAllShared();
    // 异步写：还没落盘
    assert.strictEqual(c.storage.cache_matches_all, undefined);
    // 第 1 个 tick：分段 1..n-1 落盘，头还没写（头最后写）
    await tick();
    assert.ok(c.storage['cache_matches_all@1'], '分段先写入');
    assert.strictEqual(c.storage.cache_matches_all, undefined, '头最后写，分段未全完前没有头');
    // 第 2 个 tick：头落盘
    await tick();
    const head = c.storage.cache_matches_all;
    assert.ok(head && !Array.isArray(head) && head.v === 2 && head.parts > 1 && head.parts <= 6 && head.stamp, '头格式正确');
    assert.ok(Buffer.byteLength(JSON.stringify(head), 'utf8') <= limit, '头 JSON 字节数不超上限');
    for (let i = 1; i < head.parts; i++) {
      const seg = c.storage['cache_matches_all@' + i];
      assert.ok(seg && seg.stamp === head.stamp && Array.isArray(seg.list), `第 ${i} 段存在且 stamp 一致`);
      assert.ok(Buffer.byteLength(JSON.stringify(seg), 'utf8') <= limit, `第 ${i} 段 JSON 字节数不超上限`);
    }
    assert.deepStrictEqual(c.db.cachedMatchesAll(), expectedAll, '拼回来的全部比赛和不拆时完全一致');
    assert.deepStrictEqual(c.db.cachedMatches(), expectedOfficial, 'cachedMatches 一致');
    assert.deepStrictEqual(c.db.cachedMatchesOrNull(), expectedOfficial, 'cachedMatchesOrNull 一致');

    // cachedMatches 照旧去掉待确认（pending）的比赛
    const savedSeg1 = JSON.parse(JSON.stringify(c.storage['cache_matches_all@1']));
    const pendingId = c.storage['cache_matches_all@1'].list[0]._id;
    c.storage['cache_matches_all@1'].list[0].status = 'pending';
    assert.strictEqual(c.db.cachedMatchesAll().length, expectedAll.length);
    assert.strictEqual(c.db.cachedMatches().length, expectedOfficial.length - 1);
    assert.ok(!c.db.cachedMatches().some((m) => m._id === pendingId), 'cachedMatches 去掉 pending');
    assert.ok(!c.db.cachedMatchesOrNull().some((m) => m._id === pendingId), 'cachedMatchesOrNull 去掉 pending');
    c.storage['cache_matches_all@1'] = savedSeg1;

    // 2. 缺一段或 stamp 不一致：当没缓存
    delete c.storage['cache_matches_all@1'];
    assert.strictEqual(c.db.cachedMatchesOrNull(), null, '缺一段：cachedMatchesOrNull 返回 null');
    assert.deepStrictEqual(c.db.cachedMatches(), [], '缺一段：cachedMatches 返回空数组');
    assert.deepStrictEqual(c.db.cachedMatchesAll(), [], '缺一段：cachedMatchesAll 返回空数组');

    c.storage['cache_matches_all@1'] = Object.assign({}, savedSeg1, { stamp: 'wrong-stamp' });
    assert.strictEqual(c.db.cachedMatchesOrNull(), null, 'stamp 不一致：cachedMatchesOrNull 返回 null');
    assert.deepStrictEqual(c.db.cachedMatches(), [], 'stamp 不一致：cachedMatches 返回空数组');
    c.storage['cache_matches_all@1'] = savedSeg1;
    assert.deepStrictEqual(c.db.cachedMatchesAll(), expectedAll, '恢复后正常可读');

    // 3. 数据变少回到上限以内：变回普通数组，旧分段全部删掉
    const envSmall = createEnv(); envSmall.load();
    envSmall.members([['alice', 'Alice'], ['bob', 'Bob']]);
    envSmall.put('matches', { _id: 'one', _openid: 'alice', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 4, b: 1 }], date: '2026-11-28', createdAt: 1 });
    const oldCall = global.wx.cloud.callFunction;
    global.wx.cloud.callFunction = async ({ data }) => ({ result: await envSmall.call('alice', data.action, data) });
    require(path.join(ROOT, 'utils/memo.js')).invalidate();
    try {
      await c.db.matchesAllShared();
      await flush();
    } finally { global.wx.cloud.callFunction = oldCall; }
    assert.ok(Array.isArray(c.storage.cache_matches_all), '回到上限以内后变回普通数组');
    assert.deepStrictEqual(partKeys(c.storage), ['cache_matches_all'], '旧分段被全部删掉');
    assert.strictEqual(c.db.cachedMatchesAll().length, 1);

    // 4. 老格式（cache_matches_all 直接是数组）照样能读
    c.storage.cache_matches_all = [
      { _id: 'old1', a: ['Alice'], b: ['Bob'], status: 'official', sets: [{ a: 4, b: 2 }], date: '2026-10-01' },
      { _id: 'old2', a: ['Alice'], b: ['Bob'], status: 'pending', sets: [{ a: 4, b: 0 }], date: '2026-10-02' },
    ];
    assert.strictEqual(c.db.cachedMatchesAll().length, 2, '老格式全部比赛可读');
    assert.deepStrictEqual(c.db.cachedMatches().map((m) => m._id), ['old1'], '老格式去掉 pending');
    assert.deepStrictEqual(c.db.cachedMatchesOrNull().map((m) => m._id), ['old1'], '老格式 cachedMatchesOrNull 正常');

    // 5. 段数超过 6：不缓存（头和所有分段都清空）
    c.storage['cache_matches_all@1'] = { stamp: 'stale', list: [] };
    c.db._setCachePartBytes(1000); // 60+ 场比赛远超 6KB → 超过 6 段
    require(path.join(ROOT, 'utils/memo.js')).invalidate();
    await c.db.matchesAllShared();
    await flush();
    assert.deepStrictEqual(partKeys(c.storage), [], '超过 6 段不缓存，头和旧分段全部删掉');
    assert.strictEqual(c.db.cachedMatchesOrNull(), null);
  } finally { c.db._setCachePartBytes(); }

  // 6. 写的过程中 forget()：写完后头和分段都被删掉（测试分段写入中、头写入中两个时机）
  const c2 = client(env, 'alice');
  c2.db._setCachePartBytes(limit);
  try {
    await c2.db.matchesAllShared();
    c2.db.forget(); // 第 1～n-1 段还没落盘时清空
    await flush();
    assert.deepStrictEqual(partKeys(c2.storage), [], '分段未落盘时 forget：头和分段都删掉');

    await c2.db.matchesAllShared();
    await tick(); // 分段已落盘，头刚发出还没落盘
    assert.ok(c2.storage['cache_matches_all@1']);
    c2.db.forget();
    await flush();
    assert.deepStrictEqual(partKeys(c2.storage), [], '头未落盘时 forget：头和分段都删掉');
  } finally { c2.db._setCachePartBytes(); }

  // 7. 某一段写失败：删掉头和全部分段
  const c3 = client(env, 'alice');
  c3.db._setCachePartBytes(limit);
  const realWarn = console.warn;
  let warned = 0;
  console.warn = () => { warned++; };
  try {
    const origSet = global.wx.setStorage;
    global.wx.setStorage = function (o) {
      if (o.key === 'cache_matches_all@1') { setTimeout(() => { if (o.fail) o.fail({ errMsg: 'setStorage:fail exceed max size' }); }, 0); return; }
      return origSet.call(this, o);
    };
    await c3.db.matchesAllShared();
    await flush();
    assert.deepStrictEqual(partKeys(c3.storage), [], '某一段写失败：头和所有分段都删掉');
    assert.ok(warned > 0, '写失败时控制台有警告');
  } finally { console.warn = realWarn; c3.db._setCachePartBytes(); }

  // 8. clearProtected 之后头和分段都没有
  const c4 = client(env, 'alice');
  c4.db._setCachePartBytes(limit);
  try {
    await c4.db.matchesAllShared();
    await flush();
    assert.ok(partKeys(c4.storage).length > 1, '清空前有头和分段');
    require(path.join(ROOT, 'utils/member.js')).clearProtected();
    assert.deepStrictEqual(partKeys(c4.storage), [], 'clearProtected 后头和分段都没有');
  } finally { c4.db._setCachePartBytes(); }
});
test('共享数据只读：各页面用到的统计、等级、亮点、生涯、活动进度计算都不会改动它', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const [m, all, p, d] = [await c.db.matchesShared(), await c.db.matchesAllShared(), await c.db.playersShared(), await c.db.drawsShared()];
  const before = JSON.stringify([m, all, p, d, c.db.profilesOf(p)]);
  const R = require(path.join(ROOT, 'utils/rating.js')), S = require(path.join(ROOT, 'utils/stats.js'));
  const H = require(path.join(ROOT, 'utils/highlight.js')), PV = require(path.join(ROOT, 'utils/player.js'));
  const E = require(path.join(ROOT, 'utils/event.js')), SE = require(path.join(ROOT, 'utils/season.js'));
  const { computeRank } = require(path.join(ROOT, 'utils/rules.js'));
  const st = S.playerStats(m, p);
  H.matchTags(m, st.ratings); S.boards(m, st.ratings, 'all', '2026-10'); S.genderFinder(p);
  computeRank(SE.inSeason(m, '2026'), 'all'); R.computeRatings(m, R.startLevelsFrom(p));
  const v = PV.playerView(c.db.profilesOf(p), p, m, 'alice');
  PV.h2hView(m, 'alice', 'Alice', 'bob', 'Bob', v.tagsOf);
  d.forEach((x) => { E.progressOf(x, m); E.scheduleOf(x, m); });
  // 活动详情、活动录分页（2026-11-24 起用共享版）：对阵、场次冲突、退赛／弃权、找某一场
  const SC = require(path.join(ROOT, 'utils/slot-conflict.js')), WV = require(path.join(ROOT, 'utils/withdraw-view.js'));
  d.forEach((x) => {
    const items = E.scheduleOf(x, m);
    WV.withdrawView(x, items, () => true);
    items.forEach((it) => { E.findFixture(x, m, it.key); SC.slotConflicts(x, m, {}, it.key, { date: x.date || '2026-11-29', time: '09:00', court: '1 号场' }); });
  });
  assert.strictEqual(JSON.stringify([m, all, p, d, c.db.profilesOf(p)]), before);
});
test('cloud.fresh / peek：实时读一次并留给 cached / peek（60 秒内同步取到复制版）；只能用于只读操作', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const memo = require(path.join(ROOT, 'utils/memo.js')); memo.invalidate();
  const cloud = require(path.join(ROOT, 'utils/cloud.js'));
  assert.strictEqual(cloud.peek('memberStatus'), undefined);
  const n0 = c.calls();
  const r = await cloud.fresh('memberStatus');
  assert.strictEqual(c.calls(), n0 + 1);
  const pk = cloud.peek('memberStatus');
  assert.deepStrictEqual(pk, r); pk.status = '改了';
  assert.notStrictEqual(cloud.peek('memberStatus').status, '改了');
  await cloud.cached('memberStatus');
  assert.strictEqual(c.calls(), n0 + 1, 'cached 直接用 fresh 留下的');
  await cloud.fresh('memberStatus');
  assert.strictEqual(c.calls(), n0 + 2, 'fresh 每次都实时读');
  await assert.rejects(cloud.fresh('signUp', { drawId: 'd1' }), /只有只读操作/);
  memo.invalidate();
  assert.strictEqual(cloud.peek('memberStatus'), undefined);
});
test('活动详情一次取齐（drawDetail）：1 次调用', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const r = await c.db.fetchDrawDetail('d1');
  assert.strictEqual(c.calls(), 1);
  assert.strictEqual(r.draw._id, 'd1'); assert.strictEqual(r.profile.name, 'Alice');
  assert.strictEqual(c.db.cachedProfile().name, 'Alice');
  // 录分页先用它画出来：同步取到复制版，不再调用；改了不影响下一次；任何写操作、下拉刷新都作废
  const peek = c.db.peekDrawDetail('d1');
  assert.strictEqual(c.calls(), 1);
  assert.deepStrictEqual(peek, r);
  peek.draw.title = '改了'; r.draw.title = '也改了';
  assert.notStrictEqual(c.db.peekDrawDetail('d1').draw.title, '改了');
  assert.strictEqual(c.db.peekDrawDetail('other'), null);
  require(path.join(ROOT, 'utils/memo.js')).invalidate(['signups']);
  assert.strictEqual(c.db.peekDrawDetail('d1'), null);
});
test('旧云函数和本机缓存：保留手动活动名称、历史名称快照，场地只展示固定编号', async () => {
  const env = createEnv(); env.load(); seed(env);
  Object.assign(env.coll('draws').d1, { date: '2026-11-14', title: '旧自由活动名称', venue: '旧自由球场名称', location: { latitude: 31, longitude: 121, name: '旧地图名', address: '旧地址' } });
  env.coll('matches').ev1.drawTitle = '旧自由活动名称';
  const results = [];
  for (const oldCloud of [false, true]) {
    const c = client(env, 'alice', { oldCloud });
    // 模拟尚未部署新云函数时，下发的活动和比分仍带旧文字。
    const call = wx.cloud.callFunction;
    wx.cloud.callFunction = async (args) => {
      const r = await call(args), d = args.data, out = r.result;
      if (!out.ok) return r;
      if (d.action === 'drawDetail') out.draw = JSON.parse(JSON.stringify(env.coll('draws').d1));
      if (d.action === 'data' && d.coll === 'draws') out.data = d.op === 'doc' ? env.coll('draws').d1 : [env.coll('draws').d1];
      const list = d.action === 'dataset' ? out.matches : d.action === 'data' && d.coll === 'matches' ? (Array.isArray(out.data) ? out.data : [out.data]) : [];
      (list || []).forEach((m) => { if (m && m.drawId) m.drawTitle = '旧自由活动名称'; });
      return r;
    };
    c.storage.cache_draws = [env.coll('draws').d1];
    c.storage.cache_matches_all = [env.coll('matches').ev1];
    const before = JSON.stringify(c.storage.cache_draws);
    for (const d of [c.db.cachedDraws()[0], (await c.db.drawsShared())[0], await c.db.getDraw('d1'), (await c.db.fetchDrawDetail('d1')).draw]) {
      assert.strictEqual(d.title, '旧自由活动名称'); assert.strictEqual(d.venue, '');
      assert.deepStrictEqual(d.location, { latitude: 31, longitude: 121 });
    }
    assert.ok(before.includes('旧自由活动名称'));
    for (const m of [c.db.cachedMatches()[0], c.db.cachedMatchesAll()[0], await c.db.getMatch('ev1')]) {
      assert.strictEqual(m.drawTitle, '旧自由活动名称');
    }
    const all = await c.db.matchesAllShared();
    assert.strictEqual(all.find((m) => m._id === 'ev1').drawTitle, '旧自由活动名称');
    results.push(all);
  }
  assert.deepStrictEqual(results[0], results[1]);
});
test('写入后缓存作废：撤销的比赛马上看不到', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const before = (await c.db.matchesAllShared()).length;
  const n = c.calls();
  await c.db.matchesAllShared();
  assert.strictEqual(c.calls(), n, '缓存期内不重复调用');
  const old = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'alice';
  try {
  await c.db.removeMatch('dm1');
  } finally { if (old === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = old; }
  assert.strictEqual((await c.db.matchesAllShared()).length, before - 1);
});
test('分页读取不先查总数：不满一页的集合只调用 1 次，超过一页的也能读全', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  assert.strictEqual((await c.db.drawsShared()).length, 1);
  assert.strictEqual(c.calls(), 1);
  for (let i = 0; i < 230; i++) env.put('signups', { _id: 's' + i, _openid: 'u' + i, drawId: 'd1', name: 'N' + i, createdAt: i });
  const n = c.calls();
  const su = await c.db.fetchSignups('d1');
  assert.strictEqual(su.length, 230);
  assert.deepStrictEqual(su.map((s) => s._id), Array.from({ length: 230 }, (_, i) => 's' + i));
  assert.strictEqual(c.calls() - n, 3);
});
test('我的报名：1 次调用，旧版云函数时分开读，结果一致；只读操作的缓存在写入后作废', async () => {
  const env = createEnv(); env.load(); seed(env);
  env.coll('draws').d1.status = 'signup'; env.coll('draws').d1.size = 8;
  await env.call('alice', 'signUp', { drawId: 'd1' });
  const c = client(env, 'alice');
  const a = await c.db.fetchMySignups();
  assert.strictEqual(c.calls(), 1); assert.strictEqual(a.length, 1);
  await c.db.fetchMySignups(); assert.strictEqual(c.calls(), 1, '缓存期内不重复调用');
  const cloud = require(path.join(ROOT, 'utils/cloud.js'));
  await cloud.cached('memberStatus'); await cloud.cached('memberStatus');
  assert.strictEqual(c.calls(), 2);
  await c.db.cancelSignup('d1'); // 写操作：全部作废
  const n = c.calls();
  assert.strictEqual((await c.db.fetchMySignups()).length, 0);
  await cloud.cached('memberStatus');
  assert.strictEqual(c.calls(), n + 2);
  // 旧版云函数
  await env.call('alice', 'signUp', { drawId: 'd1' });
  const real = env.call;
  env.call = (uid, action, data) => (action === 'mySignups' ? Promise.resolve({ ok: false, error: '未知操作' }) : real(uid, action, data));
  const old = client(env, 'alice');
  const viaOld = await old.db.fetchMySignups();
  const viaNew = await (async () => { env.call = real; return client(env, 'alice').db.fetchMySignups(); })();
  // 新版多带 waiting（还在报名中的活动，1.3.0「不漏消息」用）；去掉它之后两种读法结果一致
  assert.ok(viaNew.length && viaNew.every((s) => typeof s.waiting === 'boolean'), '报名中的活动带 waiting');
  assert.ok(viaOld.every((s) => s.waiting === undefined), '旧版云函数没有 waiting');
  assert.deepStrictEqual(viaOld, viaNew.map((s) => { const x = Object.assign({}, s); delete x.waiting; return x; }));
});

test('原始 dataset 冻结后仍能整理；修改返回的嵌套数组不污染指纹复用的数据', async () => {
  const env = createEnv(); env.load(); seed(env);
  env.coll('players').p_bob.formerNames = ['Robert'];
  const c = client(env, 'alice');
  const memo = require('../utils/memo');
  const raw = memo.raw;
  let dataset;
  const freeze = (v) => { if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
  memo.raw = (...args) => raw(...args).then((v) => { if (args[0] === 'dataset') { dataset = v; freeze(v); } return v; });
  const ms = await c.db.fetchMatches();
  const ps = await c.db.fetchPlayersFull();
  const original = JSON.stringify(dataset);
  ms[0].sets[0].a = 999; ms[0].aRaw.push('污染');
  ps.find((p) => p.uid === 'bob').formerNames.push('污染');
  memo.invalidate();
  const again = await c.db.fetchMatches();
  assert.notStrictEqual(again[0].sets[0].a, 999);
  assert.strictEqual(JSON.stringify(dataset), original);
  assert.ok(!(await c.db.fetchPlayersFull()).find((p) => p.uid === 'bob').formerNames.includes('污染'));
});
test('forget：未完成的数据集请求不能恢复已清空的整理结果和本机缓存', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const original = wx.cloud.callFunction;
  let release, started;
  const ready = new Promise((r) => { started = r; });
  wx.cloud.callFunction = async (args) => {
    const result = await original(args);
    if (args.data.action === 'dataset') { started(); await new Promise((r) => { release = r; }); }
    return result;
  };
  const pending = c.db.fetchMatches();
  await ready;
  c.db.forget(); release();
  await assert.rejects(pending, /缓存已清除/);
  await tick(); // 等异步写落盘
  assert.strictEqual(c.storage.cache_matches_all, undefined);
  assert.strictEqual(c.storage.cache_players_full, undefined);
  wx.cloud.callFunction = original;
  assert.ok((await c.db.fetchMatches()).length);
  await tick();
  assert.ok(c.storage.cache_matches_all.length);
});
// 冷启动带本机存的指纹（2026-12-08）：原来指纹只在内存里，每次冷启动都整包下载
const flush = async () => { for (let i = 0; i < 4; i++) await tick(); }; // 等异步写（含分段写完再写头）全部落盘
function dsSpy() {
  const seen = [];
  const spy = (data, res) => { if (data.action === 'dataset') seen.push({ have: data.have || '', part: data.part || 0, same: !!res.same, bytes: JSON.stringify(res).length }); };
  return { seen, spy };
}
test('冷启动带本机存的指纹：内容没变云端只回 same、用本机那份，整理出来和整包下载一模一样，发布版本机缓存一项都不重写；换了发布版、开发版照样重写整理结果；内容变了整包下载并换掉本机那份', async () => {
  const env = createEnv(); env.load(); seed(env);
  const { seen, spy } = dsSpy();
  const open = async (o) => {
    seen.length = 0;
    const c = client(env, 'alice', Object.assign({ spy }, o));
    const writes = [];
    const set = global.wx.setStorageSync;
    global.wx.setStorageSync = (k, v) => { writes.push(k); set(k, v); };
    const got = { m: await c.db.fetchMatches(), all: await c.db.matchesAllShared(), p: await c.db.fetchPlayersFull() };
    got.pf = c.db.profilesOf(await c.db.playersShared());
    await flush();
    return Object.assign(c, { got, writes, seen: seen.slice() });
  };
  // 第一次打开：整包下载，存一份原始数据和指纹；整理结果记着来源
  const a = await open({ release: '1.6.0' });
  assert.ok(a.seen.length === 1 && !a.seen[0].have && !a.seen[0].same && a.seen[0].bytes > 3000);
  const head = a.storage.cache_ds;
  assert.ok(head && head.hash && head.parts === 1 && a.storage['cache_ds@0'].stamp === head.stamp && Array.isArray(a.storage['cache_ds@0'].players));
  ['cache_matches_all', 'cache_players_full', 'cache_profiles'].forEach((k) => assert.strictEqual(a.storage[k + '#of'], head.hash + '|1.6.0', k + ' 记着来源'));
  // 冷启动（同一份本机存储、内存清空）：带上指纹，云端只回 same；整理出来的和整包下载一模一样，本机缓存一项都不重写
  const b = await open({ release: '1.6.0', storage: a.storage });
  assert.ok(b.seen.length === 1 && b.seen[0].have === head.hash && b.seen[0].same && b.seen[0].bytes < 200, '只回 same');
  assert.deepStrictEqual(b.got, a.got);
  assert.deepStrictEqual(b.writes, [], '本机缓存不重写');
  assert.deepStrictEqual(b.db.cachedMatchesAll(), a.got.all);
  // 换了发布版（整理代码可能变了）：照样只回 same，整理结果重写一次、记上新版本
  const c = await open({ release: '1.6.1', storage: a.storage });
  assert.ok(c.seen.length === 1 && c.seen[0].same);
  assert.ok(c.writes.includes('cache_matches_all') && c.writes.includes('cache_players_full') && c.writes.includes('cache_profiles'));
  assert.ok(!c.writes.some((k) => k.startsWith('cache_ds')), '原始数据没变不重写');
  assert.strictEqual(c.storage['cache_matches_all#of'], head.hash + '|1.6.1');
  // 开发版、体验版（没有版本号）：照样只回 same；整理结果照旧每次重写，不记来源
  const d = await open({ storage: a.storage });
  assert.ok(d.seen[0].same && d.writes.includes('cache_matches_all') && !('cache_matches_all#of' in d.storage));
  assert.deepStrictEqual(d.got, a.got);
  // 别人改了数据：带着旧指纹问，整包下载，本机那份换成新的
  env.coll('players').p_bob.name = 'Bobby';
  const e = await open({ release: '1.6.1', storage: a.storage });
  assert.ok(e.seen.length === 1 && e.seen[0].have === head.hash && !e.seen[0].same);
  assert.ok(e.got.m.some((m) => m.a.concat(m.b).includes('Bobby')), '战绩里的名字跟着账号走');
  const head2 = e.storage.cache_ds;
  assert.ok(head2.hash !== head.hash && e.storage['cache_ds@0'].stamp === head2.stamp);
  // 再冷启动：用新的那份，不重写
  const f = await open({ release: '1.6.1', storage: a.storage });
  assert.ok(f.seen[0].same && f.seen[0].have === head2.hash);
  assert.deepStrictEqual(f.got, e.got); assert.deepStrictEqual(f.writes, []);
});
test('本机存的数据集：按云端分段存、拼回一致；缺段或 stamp 不符就去掉、不带指纹整包重取；超过 4 段不存；超过 24 小时没确认身份不带指纹；写到一半退出成员身份，晚到的写入删掉', async () => {
  const env = createEnv(); env.load(); seed(env); addMany(env, 120);
  const { seen, spy } = dsSpy();
  const dsKeys = (st) => Object.keys(st).filter((k) => k === 'cache_ds' || k.startsWith('cache_ds@')).sort();
  await withMax(12000, async () => {
    const a = client(env, 'alice', { spy });
    const ref = await a.db.matchesAllShared();
    const refP = await a.db.fetchPlayersFull();
    await flush();
    const head = a.storage.cache_ds;
    assert.ok(head.parts >= 2 && head.parts <= 4, '分段存：' + head.parts);
    assert.deepStrictEqual(dsKeys(a.storage), ['cache_ds'].concat(Array.from({ length: head.parts }, (_, i) => 'cache_ds@' + i)).sort());
    for (let i = 0; i < head.parts; i++) assert.strictEqual(a.storage['cache_ds@' + i].stamp, head.stamp);
    assert.ok(Array.isArray(a.storage['cache_ds@0'].players) && !('players' in a.storage['cache_ds@1']), '球员只在第 0 段');
    // 冷启动：只回 same，拼回来和整包下载一样
    seen.length = 0;
    const b = client(env, 'alice', { spy, storage: a.storage });
    assert.deepStrictEqual(await b.db.matchesAllShared(), ref);
    assert.deepStrictEqual(await b.db.fetchPlayersFull(), refP);
    assert.ok(seen.length === 1 && seen[0].same, '只问 1 次');
    // 缺一段：去掉本机那份，不带指纹整包重取，结果照样对；重取完又存好一份
    delete a.storage['cache_ds@1'];
    seen.length = 0;
    const c = client(env, 'alice', { spy, storage: a.storage });
    assert.deepStrictEqual(await c.db.matchesAllShared(), ref);
    assert.ok(seen[0].same && !seen[1].have && !seen[1].same, '先回 same、本机读不全：不带指纹整包重取');
    await flush();
    const head2 = a.storage.cache_ds;
    assert.ok(head2 && head2.stamp !== head.stamp && a.storage['cache_ds@1'].stamp === head2.stamp);
    // stamp 不符（混进了别的一次写入）：同样整包重取
    a.storage['cache_ds@1'] = Object.assign({}, a.storage['cache_ds@1'], { stamp: 'other' });
    seen.length = 0;
    const d = client(env, 'alice', { spy, storage: a.storage });
    assert.deepStrictEqual(await d.db.matchesAllShared(), ref);
    assert.ok(seen[0].same && !seen[1].have);
    await flush();
    // 超过 24 小时没确认身份：受保护的缓存不读，不带指纹
    seen.length = 0;
    const e = client(env, 'alice', { spy, storage: a.storage });
    a.storage.member_ok_at = Date.now() - 25 * 3600 * 1000;
    assert.deepStrictEqual(await e.db.matchesAllShared(), ref);
    assert.ok(seen.length && !seen[0].have, '不带指纹');
    await flush();
    // 整包下载完、本机那份还没写完时退出成员身份（clearProtected）：晚到的写入删掉，不留半份
    const f = client(env, 'alice');
    await f.db.matchesAllShared();
    require(path.join(ROOT, 'utils/member.js')).clearProtected();
    await flush();
    assert.deepStrictEqual(dsKeys(f.storage), []);
  });
  // 超过 4 段：不存，原来存的也去掉（给其他缓存留空间）
  await withMax(6000, async () => {
    const g = client(env, 'alice');
    g.storage.cache_ds = { v: 1, hash: 'old', parts: 1, stamp: 's' };
    g.storage['cache_ds@0'] = { stamp: 's', matches: [], players: [] };
    assert.ok((await g.db.matchesAllShared()).length > 100);
    await flush();
    assert.deepStrictEqual(dsKeys(g.storage), []);
  });
});
test('draw-view：报名中和已出签表的 bundle / 旧路径渲染一致（包括被搭档带上）', async () => {
  for (const status of ['signup', 'drawn']) {
    const env = createEnv(); env.load(); seed(env);
    env.coll('draws').d1.status = status;
    env.put('signups', { _id: 's1', drawId: 'd1', _openid: 'bob', name: 'Bob', partner: 'Alice', partnerId: 'alice', createdAt: 1 });
    const render = async (old) => {
      client(env, 'alice');
      const call = wx.cloud.callFunction;
      if (old) wx.cloud.callFunction = (args) => args.data.action === 'drawDetail' ? Promise.resolve({ result: { ok: false, error: '未知操作' } }) : call(args);
      wx.setNavigationBarTitle = () => {};
      let definition;
      const previous = global.Page;
      global.Page = (d) => { definition = d; };
      const file = require.resolve('../pages/draw-view/draw-view'); delete require.cache[file];
      try { require(file); } finally { global.Page = previous; }
      const page = Object.assign({}, definition, { id: 'd1', data: JSON.parse(JSON.stringify(definition.data)), setData(p) { Object.assign(this.data, p); } });
      await page.load();
      await new Promise((r) => setImmediate(r)); // 旧路径的申请异步加载
      assert.strictEqual(page.data.error, '');
      return JSON.parse(JSON.stringify(page.data));
    };
    const bundle = await render(false), old = await render(true);
    assert.deepStrictEqual(bundle, old);
    if (status === 'signup') assert.strictEqual(bundle.joined, true);
  }
});
test('活动列表本机缓存分段：超上限拆段、冷启动拼回一致；删除活动后分段里也去掉；老格式照样能读', async () => {
  const flush = async () => { await tick(); await tick(); await tick(); };
  const env = createEnv(); env.load(); seed(env);
  for (let i = 0; i < 12; i++) env.put('draws', { _id: 'x' + i, _openid: 'alice', title: '内部赛' + i, status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['网球小艾', '网球大博'], lines: [{ name: '网球小艾' }, { name: '网球大博' }], createdAt: i });
  const keys = (st) => Object.keys(st).filter((k) => /^cache_draws(@|$)/.test(k));
  const oldAdmin = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'alice';
  const LIMIT = 1500;
  let c = client(env, 'alice');
  try {
    c.db._setCachePartBytes(LIMIT);
    const list = await c.db.drawsShared();
    await flush();
    assert.ok(c.storage.cache_draws.parts > 1 && keys(c.storage).length === c.storage.cache_draws.parts, '拆成多段');
    keys(c.storage).forEach((k) => assert.ok(Buffer.byteLength(JSON.stringify(c.storage[k])) <= LIMIT, k + ' 不超过上限'));
    assert.deepStrictEqual(c.db.cachedDraws(), JSON.parse(JSON.stringify(list)), '内容和顺序都一样');
    c = client(env, 'alice', { storage: c.storage }); // 冷启动：第一帧就能用
    c.db._setCachePartBytes(LIMIT);
    assert.strictEqual(c.db.firstDraws().length, 13);
    await c.db.removeDraw('x3', '活动取消');
    await flush();
    assert.deepStrictEqual(c.db.cachedDraws().map((d) => d._id), list.map((d) => d._id).filter((id) => id !== 'x3'));
    c.storage.cache_draws = [env.coll('draws').d1]; // 以前版本存的普通数组
    assert.deepStrictEqual(c.db.cachedDraws().map((d) => d._id), ['d1']);
  } finally {
    c.db._setCachePartBytes();
    if (oldAdmin === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = oldAdmin;
  }
});
test('删除活动：返回列表先去掉刚删的活动；活动、报名和战绩重新读（删掉的活动不再计入战绩）', async () => {
  const env = createEnv(); env.load(); seed(env);
  const oldAdmin = process.env.ADMIN_OPENIDS;
  process.env.ADMIN_OPENIDS = 'alice';
  try {
    const c = client(env, 'alice');
    const draws = await c.db.drawsShared();
    await c.db.matchesShared(); await c.db.playersShared();
    await tick();
    assert.ok(draws.some((d) => d._id === 'd1') && c.storage.cache_draws.some((d) => d._id === 'd1'));
    const other = draws.filter((d) => d._id !== 'd1');
    assert.strictEqual(c.db.withoutRemoved(other), other, '没有要去掉的，原样返回同一个数组');
    await c.db.removeDraw('d1', '活动取消');
    const kept = c.db.withoutRemoved(draws);
    assert.ok(kept !== draws && !kept.some((d) => d._id === 'd1'));
    await tick();
    assert.ok(!c.storage.cache_draws.some((d) => d._id === 'd1'), '本机缓存也去掉');
    const n = c.calls();
    const ms = await c.db.matchesShared(); await c.db.playersShared();
    assert.ok(c.calls() > n, '战绩重新拉');
    assert.ok(!ms.some((m) => m.drawId === 'd1'), '删掉的活动的比赛不再计入');
    const n2 = c.calls();
    assert.ok(!(await c.db.drawsShared()).some((d) => d._id === 'd1'), '活动列表重新读取');
    assert.ok(c.calls() > n2);
    // 撤回删除：5 分钟内可撤回，首页提示条的数据、撤回后列表重新出现、提示条消失
    assert.strictEqual(c.db.recentRemoved().id, 'd1');
    await c.db.restoreDraw('d1');
    assert.strictEqual(c.db.recentRemoved(), null);
    assert.ok((await c.db.matchesShared()).some((m) => m._id === 'ev1'), '撤回后这场比赛重新计入');
    assert.strictEqual(c.db.withoutRemoved(draws), draws, '撤回后不再从列表里去掉');
    assert.ok((await c.db.drawsShared()).some((d) => d._id === 'd1'), '撤回后活动列表重新读到');
    // 删除超过 5 分钟不能撤回
    await c.db.removeDraw('d1', '活动取消');
    env.coll('draws').d1.deletedAt = Date.now() - (5 * 60 * 1000 + 1000);
    await assert.rejects(() => c.db.restoreDraw('d1'), /5 分钟/);
  } finally {
    if (oldAdmin === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = oldAdmin;
  }
});
test('新增只读接口不清缓存；cached 拒绝写操作，避免把写入结果缓存', async () => {
  const env = createEnv(); env.load(); seed(env);
  const c = client(env, 'alice');
  const memo = require('../utils/memo'), cloud = require('../utils/cloud');
  let calls = 0;
  const probe = () => memo.get('probe', memo.ANY, () => ++calls);
  await probe();
  for (const [action, data] of [['drawDetail', { drawId: 'd1' }], ['mySignups', {}], ['dataset', {}], ['matchState', { matchId: 'dm0', detail: true }]]) {
    await cloud.call(action, data); await probe(); assert.strictEqual(calls, 1, action);
  }
  const n = c.calls();
  assert.throws(() => cloud.cached('cancelSignup', { drawId: 'd1' }), /只读/);
  assert.strictEqual(c.calls(), n);
});
test('成员记录读取超时（2026-12-04）：本机记分草稿、没传上云端的训练打卡都还在；没有成员记录的、被移除的都照常用，什么都不清', async () => {
  const env = createEnv(); env.load(); seed(env);
  const local = { scorer_draft: { rule: { setGames: 4 }, points: 'abba' }, growth_training_logs_v1: { u: [{ id: 't1' }] } };
  const boot = (uid) => { // 真实的 utils/member.js、utils/cloud.js 直连内存云函数
    const c = client(env, uid);
    const nav = [];
    Object.assign(global.wx, {
      reLaunch: (o) => { nav.push(o.url); if (o.complete) o.complete(); }, navigateTo: (o) => nav.push('to:' + o.url), showModal: (o) => nav.push('modal:' + o.title),
      setTabBarBadge() {}, removeTabBarBadge() {}, showTabBarRedDot() {}, hideTabBarRedDot() {}, hideTabBar() {}, showTabBar() {},
    });
    global.getCurrentPages = () => [{ route: 'pages/match/match', options: {}, data: {} }];
    Object.assign(c.storage, JSON.parse(JSON.stringify(local)));
    return { c, nav, M: require('../utils/member'), cloud: require('../utils/cloud') };
  };
  const a = boot('alice');
  env.beforeDocGet = env.beforeQuery = (coll) => { if (coll === 'members') throw new Error('timeout'); };
  try {
    assert.strictEqual(await a.M.check(), null, '查状态读不到：当成网络问题，不处理');
    await a.cloud.call('mySignups'); // 入口不看成员记录：别的操作照常
  } finally { env.beforeDocGet = env.beforeQuery = null; }
  assert.deepStrictEqual(a.nav, [], '不跳转、不提示');
  Object.keys(local).forEach((k) => assert.deepStrictEqual(a.c.storage[k], local[k], k + ' 还在'));
  // 没有成员记录（12-17 起谁打开都是成员）：直接加入，本机数据都在
  delete env.coll('members').carl;
  const cx = boot('carl');
  assert.strictEqual((await cx.M.check()).status, 'active');
  assert.strictEqual(env.coll('members').carl.status, 'active');
  assert.deepStrictEqual(cx.nav.filter((x) => !/公开展示/.test(x)), [], '不跳转（测试数据里同意的是旧版说明：照常问一次新版）');
  Object.keys(local).forEach((k) => assert.deepStrictEqual(cx.c.storage[k], local[k], 'carl：' + k + ' 还在'));
  // 被移除（只是移出名单）：照常用，本机数据都在
  env.coll('members').bob.status = 'removed';
  const x = boot('bob');
  assert.strictEqual((await x.M.check()).status, 'active');
  await x.cloud.call('mySignups');
  assert.deepStrictEqual(x.nav.filter((v) => !/公开展示/.test(v)), []);
  Object.keys(local).forEach((k) => assert.deepStrictEqual(x.c.storage[k], local[k], 'bob：' + k + ' 还在'));
  global.getCurrentPages = () => []; // 换回空页面栈：后面的测试里页面保存后延时返回要看「这一页还在最上面」（utils/nav.js stillHere）
});

module.exports = T;
