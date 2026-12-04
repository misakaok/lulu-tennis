// 场边记分与日常比赛新增通用规则（2026-11-30）：
//   1. 局内平分（金球 / 占先，仅本机草稿 cfg.deuce）与抢七规则（noAd）分开选
//   2. 8 局一盘（8:8 抢七、可 9:7、只配一盘）
//   3. 决胜盘抢十（mtb，只在三盘两胜且非 8 局时有效；第三盘存 { a: 1, b: 0, tbA, tbB, mtb: true }）
//   以及显示（E.scoreText / E.formatText / E.ruleText / PV.matchRow / H.matchTags / 战绩卡 / 比赛详情 / 改分页 / score-sets 组件）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const R = require('../utils/rules');
const E = require('../utils/event');
const PV = require('../utils/player');
const H = require('../utils/highlight');
const S = require('../pkg-manage/utils/scorer');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));

const game = (w) => w.repeat(4);
const games = (seq) => seq.split('').map(game).join('');
const st = (c, pts, serve) => Object.assign(S.start(c, 1000, null, serve), { points: pts });

function mockWx(store) {
  return {
    getStorageSync: (k) => (k in store ? plain(store[k]) : ''),
    setStorageSync: (k, v) => { store[k] = plain(v); },
    removeStorageSync: (k) => { delete store[k]; },
    getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  };
}
function withWx(store, fn) {
  const saved = global.wx;
  global.wx = mockWx(store);
  return Promise.resolve().then(fn).finally(() => { global.wx = saved; });
}
function loadPage(file, wx, deps, globals) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => (deps && deps[id]) || createRequire(filename)(id),
    wx, Page: (d) => { def = d; }, console, setTimeout() {}, ...globals,
  });
  return Object.assign({}, def, {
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
function loadComp(file, props) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: createRequire(filename), Component: (d) => { def = d; }, console,
  });
  const data = Object.assign({}, plain(def.data || {}));
  Object.entries(def.properties || {}).forEach(([k, v]) => { data[k] = plain(v.value); });
  Object.assign(data, plain(props || {}));
  const events = [];
  const inst = {
    data, events,
    setData(p) { Object.assign(this.data, plain(p)); },
    triggerEvent(name, detail) { events.push({ name, detail: plain(detail) }); },
  };
  Object.entries(def.methods || {}).forEach(([k, fn]) => { inst[k] = fn.bind(inst); });
  if (def.lifetimes && def.lifetimes.attached) def.lifetimes.attached.call(inst);
  inst.setProp = (patch) => {
    const keys = Object.keys(patch);
    Object.assign(inst.data, plain(patch));
    Object.entries(def.observers || {}).forEach(([obsKey, fn]) => {
      const watched = obsKey.split(',').map((x) => x.trim());
      if (watched.some((w) => keys.includes(w))) fn.apply(inst, watched.map((w) => inst.data[w]));
    });
  };
  return inst;
}
const tap = (o) => ({ currentTarget: { dataset: o } });

/* ---------- rules.js：8 局制 & 决胜盘抢十 ---------- */
test('rules：8 局制 8:6、9:7、9:8(抢七) 有效；8:7、10:8、9:6 无效；8:8 整理成 9:8', () => {
  const g8Gold = { setGames: 8, noAd: true };
  const g8Ad = { setGames: 8, noAd: false };
  assert.deepStrictEqual([R.tbAt(g8Gold), R.maxGames(g8Gold)], [8, 9]);
  assert.strictEqual(R.normCfg({ setGames: 8, noAd: false }).setGames, 8);
  assert.strictEqual(R.normCfg({ setGames: 5 }).setGames, 4);
  assert.strictEqual(R.rulesText(g8Gold), '每盘 8 局 · 8:8 抢七 · 金球');

  assert.strictEqual(R.checkMatch([{ a: 8, b: 6 }], 1, g8Gold).ok, true);
  assert.strictEqual(R.checkMatch([{ a: 9, b: 7 }], 1, g8Gold).ok, true);
  assert.strictEqual(R.checkMatch([{ a: 8, b: 0 }], 1, g8Gold).ok, true);
  const tbOk = R.checkMatch([{ a: 9, b: 8, tbA: 7, tbB: 6 }], 1, g8Gold);
  assert.strictEqual(tbOk.ok, true);
  assert.deepStrictEqual(tbOk.sets, [{ a: 9, b: 8, tbA: 7, tbB: 6 }]);
  const from88 = R.checkMatch([{ a: 8, b: 8, tbA: 9, tbB: 7 }], 1, g8Ad);
  assert.strictEqual(from88.ok, true);
  assert.deepStrictEqual(from88.sets, [{ a: 9, b: 8, tbA: 9, tbB: 7 }]);

  // 无效比分
  assert.strictEqual(R.checkMatch([{ a: 8, b: 7 }], 1, g8Gold).ok, false);
  assert.strictEqual(R.checkMatch([{ a: 10, b: 8 }], 1, g8Gold).ok, false);
  assert.strictEqual(R.checkMatch([{ a: 9, b: 6 }], 1, g8Gold).ok, false);
  assert.strictEqual(R.checkMatch([{ a: 9, b: 8 }], 1, g8Gold).ok, false, '9:8 缺抢七小分');
});

test('rules：决胜盘抢十（noAd 金球 / 占先）；开了 mtb 第三盘不能填普通局分；2:0 不能有第三盘；旧比分照旧', () => {
  const mGold = { setGames: 4, noAd: true, mtb: true };
  const mAd = { setGames: 6, noAd: false, mtb: true };
  assert.strictEqual(R.rulesText(mGold), '每盘 4 局 · 3:3 抢七 · 金球 · 决胜盘抢十');
  assert.strictEqual(R.normCfg(mGold).mtb, true);
  assert.strictEqual(R.normCfg({ setGames: 4, noAd: true }).mtb, false);

  // noAd: true → 10:9 有效，11:9 / 9:8 / 10:10 无效
  const r1 = R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 0, tbA: '10', tbB: '9' }], 3, mGold);
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.winner, 'a');
  assert.deepStrictEqual(r1.sets[2], { a: 1, b: 0, tbA: 10, tbB: 9, mtb: true });
  assert.strictEqual(R.isMtbSet(r1.sets[2]), true);
  assert.strictEqual(R.isMtbSet(r1.sets[0]), false);

  const r1Bad = R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 0, tbA: 11, tbB: 9 }], 3, mGold);
  assert.strictEqual(r1Bad.ok, false);
  assert.match(r1Bad.msg, /抢十/);
  assert.strictEqual(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 0, tbA: 9, tbB: 8 }], 3, mGold).ok, false);
  assert.match(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 0, tbA: 9, tbB: 8 }], 3, mGold).msg, /抢十要先到 10 分/);
  assert.match(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 0, b: 0, tbA: 10, tbB: 10 }], 3, mGold).msg, /抢十小分不能打平/);

  // noAd: false → 12:10 / 10:8 有效；10:9 / 13:10 无效
  const r2 = R.checkMatch([{ a: 6, b: 4 }, { a: 4, b: 6 }, { a: 0, b: 0, tbA: 10, tbB: 12 }], 3, mAd);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.winner, 'b');
  assert.deepStrictEqual(r2.sets[2], { a: 0, b: 1, tbA: 10, tbB: 12, mtb: true });
  assert.strictEqual(R.checkMatch([{ a: 6, b: 4 }, { a: 4, b: 6 }, { a: 0, b: 0, tbA: 10, tbB: 8 }], 3, mAd).ok, true);
  assert.strictEqual(R.checkMatch([{ a: 6, b: 4 }, { a: 4, b: 6 }, { a: 0, b: 0, tbA: 10, tbB: 9 }], 3, mAd).ok, false);
  assert.strictEqual(R.checkMatch([{ a: 6, b: 4 }, { a: 4, b: 6 }, { a: 0, b: 0, tbA: 13, tbB: 10 }], 3, mAd).ok, false);

  // 开了 mtb 第三盘填普通局分无效
  assert.strictEqual(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 4, b: 2 }], 3, mGold).ok, false);
  assert.strictEqual(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 4, b: 3, tbA: 10, tbB: 8 }], 3, mAd).ok, false);

  // 2:0 直接结束，不能有第三盘
  assert.strictEqual(R.checkMatch([{ a: 4, b: 1 }, { a: 4, b: 2 }], 3, mGold).ok, true);
  assert.strictEqual(R.checkMatch([{ a: 4, b: 1 }, { a: 4, b: 2 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }], 3, mGold).ok, false);

  // 没开 mtb 的旧比分照旧，且不能塞抢十盘
  const old = { setGames: 4, noAd: true };
  assert.strictEqual(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 4, b: 3, tbA: 7, tbB: 5 }], 3, old).ok, true);
  assert.strictEqual(R.checkMatch([{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }], 3, old).ok, false);
});

/* ---------- 场边记分器：8 局制、局内平分与抢七分开选、决胜盘抢十 ---------- */
test('记分器：8 局制逐分打到 9:7 与 8:8 抢七（记成 9:8），且强制一盘', () => {
  const c = { setGames: 8, noAd: true, deuce: 'gold', bestOf: 3 }; // 传 bestOf: 3 也会被 norm 为 1
  assert.strictEqual(S.cfgOf(c).bestOf, 1);
  const to77 = games('ababababababab'); // 7:7
  assert.deepStrictEqual(S.replay(c, to77 + game('a')).games, { a: 8, b: 7 });
  assert.strictEqual(S.replay(c, to77 + game('a')).done, false);
  const r97 = S.resultOf(st(c, to77 + games('aa')));
  assert.deepStrictEqual(r97.sets, [{ a: 9, b: 7 }]);
  assert.ok(R.checkMatch(r97.sets, 1, r97).ok);

  const to88 = to77 + games('ab');
  assert.strictEqual(S.replay(c, to88).tb, true);
  const r98 = S.resultOf(st(c, to88 + 'ab'.repeat(6) + 'a'));
  assert.deepStrictEqual(r98.sets, [{ a: 9, b: 8, tbA: 7, tbB: 6 }]);
  assert.ok(R.checkMatch(r98.sets, 1, r98).ok);
});

test('记分器：局内平分与抢七分开选（deuce: ad + noAd: true 与 deuce: gold + noAd: false）', () => {
  // 1. 局内占先 + 抢七先到 7 分即赢
  const c1 = { setGames: 4, deuce: 'ad', noAd: true, bestOf: 1 };
  assert.strictEqual(S.view(st(c1, 'aaabbb')).callText, '平分');
  assert.strictEqual(S.view(st(c1, 'aaabbba')).callText, 'A 方占先');
  assert.deepStrictEqual(S.replay(c1, 'aaabbba').games, { a: 0, b: 0 }, '局内占先需赢 2 分');
  assert.deepStrictEqual(S.replay(c1, 'aaabbbaa').games, { a: 1, b: 0 });
  const r1 = S.resultOf(st(c1, games('ababab') + 'ab'.repeat(6) + 'a'));
  assert.deepStrictEqual(r1.sets, [{ a: 4, b: 3, tbA: 7, tbB: 6 }], '抢七 7:6 即结束');
  assert.strictEqual('deuce' in r1, false, 'deuce 不进录分数据');
  assert.match(S.view(st(c1, '')).rulesText, /局内占先 · 抢七先到 7 分/);

  // 2. 局内金球 + 抢七领先 2 分
  const c2 = { setGames: 4, deuce: 'gold', noAd: false, bestOf: 1 };
  assert.match(S.view(st(c2, 'aaabbb')).callText, /金球/);
  assert.deepStrictEqual(S.replay(c2, 'aaabbba').games, { a: 1, b: 0 }, '局内 40:40 下一分定局');
  const to33 = games('ababab');
  assert.strictEqual(S.replay(c2, to33 + 'ab'.repeat(6) + 'a').done, false, '抢七 7:6 不结束');
  const r2 = S.resultOf(st(c2, to33 + 'ab'.repeat(6) + 'abaa'));
  assert.deepStrictEqual(r2.sets, [{ a: 4, b: 3, tbA: 9, tbB: 7 }], '抢七 9:7 结束');
  assert.strictEqual('deuce' in r2, false);
  assert.match(S.view(st(c2, '')).rulesText, /局内金球 · 抢七领先 2 分/);
});

test('记分器：决胜盘抢十（1:1 进抢十、发球轮转、每 6 分换边、完赛存法、统计/大字板与带入日常录分）', () => withWx({}, () => {
  const c = { setGames: 4, deuce: 'gold', noAd: false, bestOf: 3, mtb: true };
  // 第一盘 A 4:1（5 局），第二盘 B 4:2（6 局），累计 11 局（奇数）：第三盘抢十应由 B 先发首球（A 先发第 1 局）
  const s1 = games('aaaba'); // A 4:1 (5 games)
  const s2 = games('babbab'); // B 4:2 (6 games) -> total 11 games
  const at11 = st(c, s1 + s2, 'a');
  const r11 = S.replay(c, s1 + s2);
  assert.deepStrictEqual([r11.won.a, r11.won.b, r11.tb, r11.mtb, r11.totalGames], [1, 1, true, true, 11]);
  const v11 = S.view(at11);
  assert.deepStrictEqual([v11.tb, v11.mtb, v11.callText, v11.callA, v11.callB], [true, true, '抢十', '0', '0']);
  assert.strictEqual(v11.cols.length, 2, '抢十进行中不额外显示 0:0 本盘列');
  assert.match(v11.rulesText, /决胜盘抢十/);
  assert.match(v11.tbText, /决胜盘抢十.*10 分且净胜 2 分/);

  // 发球 1-2-2-2 轮转：11 局后轮到 B 发首球，接着 A 发 2 球、B 发 2 球、A 发 2 球
  const srvs = [0, 1, 2, 3, 4, 5, 6].map((n) => S.view(st(c, s1 + s2 + 'a'.repeat(n), 'a')).server);
  assert.deepStrictEqual(srvs, ['b', 'a', 'a', 'b', 'b', 'a', 'a']);

  // 每 6 分换边
  const v6 = S.view(st(c, s1 + s2 + 'ababab', 'a'));
  assert.deepStrictEqual([v6.changeEnds, v6.changeText], [true, '抢十每 6 分换边']);

  // noAd: false 时 10:9 不结束，11:9 结束；9:8 时 A 赛点
  const p98 = s1 + s2 + 'ab'.repeat(8) + 'a'; // 9:8
  assert.strictEqual(S.view(st(c, p98, 'a')).pointA, '赛点');
  assert.strictEqual(S.replay(c, p98 + 'ba').done, false, '10:9 不结束');
  const fin = st(c, p98 + 'baa', 'a'); // 11:9
  const res = S.resultOf(fin);
  assert.strictEqual(res.mtb, true);
  assert.strictEqual(res.winner, 'a');
  assert.deepStrictEqual(res.sets, [{ a: 4, b: 1 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 11, tbB: 9, mtb: true }]);
  assert.ok(R.checkMatch(res.sets, 3, res).ok);

  // 显示与统计
  const vf = S.view(fin);
  assert.strictEqual(vf.done, true);
  assert.strictEqual(vf.setsText, '4-1  2-4  [11-9]');
  assert.deepStrictEqual([vf.cols[2].mtb, vf.cols[2].a, vf.cols[2].b], [true, 11, 9]);
  assert.ok(vf.stats && vf.stats.total === fin.points.length && vf.stats.bars.length > 0);
  // 撤销决胜分回到抢十 10:9
  const back = S.undo(fin);
  assert.deepStrictEqual([S.replay(c, back.points).done, S.replay(c, back.points).mtb, S.replay(c, back.points).pts], [false, true, { a: 10, b: 9 }]);

  // 带入日常录分（自己在 B 方对调）
  const ho = S.handoff(fin, 'b');
  assert.strictEqual(ho.mtb, true);
  assert.strictEqual(ho.winner, 'b');
  assert.deepStrictEqual(ho.sets[2], { a: 0, b: 1, tbA: 9, tbB: 11, mtb: true });
  assert.ok(R.checkMatch(ho.sets, 3, ho).ok);

  // 盘间换边（第二盘总局数为奇数，进入抢十 tp=0 时触发盘间换边）
  const s2Odd = games('babbb'); // B 4:1 (5 games)
  const vBreak = S.view(st(c, s1 + s2Odd, 'a'));
  assert.deepStrictEqual([vBreak.mtb, vBreak.changeEnds, vBreak.changeText], [true, true, '盘间换边']);
}));

test('记分器：旧草稿（无 deuce / mtb）行为不变；restore 拒绝非法组合', () => {
  const oldGold = S.restore({ v: 1, id: 'scold1', cfg: { setGames: 4, noAd: true, bestOf: 1 }, points: 'aaabbba' });
  assert.ok(oldGold);
  assert.strictEqual(oldGold.cfg.deuce, 'gold');
  assert.strictEqual(oldGold.cfg.mtb, false);
  assert.deepStrictEqual(S.replay(oldGold.cfg, oldGold.points).games, { a: 1, b: 0 });

  const oldAd = S.restore({ v: 1, id: 'scold2', cfg: { setGames: 4, noAd: false, bestOf: 1 }, points: 'aaabbba' });
  assert.ok(oldAd);
  assert.strictEqual(oldAd.cfg.deuce, 'ad');
  assert.deepStrictEqual(S.replay(oldAd.cfg, oldAd.points).games, { a: 0, b: 0 });

  // 合法新草稿（8 局一盘、抢十）
  assert.ok(S.restore({ v: 1, id: 'sc8', cfg: { setGames: 8, noAd: true, deuce: 'ad', bestOf: 1, mtb: false }, points: 'aa' }));
  assert.ok(S.restore({ v: 1, id: 'scmtb', cfg: { setGames: 6, noAd: false, deuce: 'gold', bestOf: 3, mtb: true }, points: '' }));

  // 非法组合一律拒绝
  assert.strictEqual(S.restore({ v: 1, id: 'scbad1', cfg: { setGames: 8, noAd: true, bestOf: 3 }, points: '' }), null, '8 局 + 三盘两胜');
  assert.strictEqual(S.restore({ v: 1, id: 'scbad2', cfg: { setGames: 4, noAd: true, bestOf: 1, mtb: true }, points: '' }), null, 'mtb + 一盘');
  assert.strictEqual(S.restore({ v: 1, id: 'scbad3', cfg: { setGames: 8, noAd: true, bestOf: 1, mtb: true }, points: '' }), null, 'mtb + 8 局');
  assert.strictEqual(S.restore({ v: 1, id: 'scbad4', cfg: { setGames: 4, noAd: true, bestOf: 1, deuce: 'x' }, points: '' }), null, '非法 deuce');
  assert.strictEqual(S.restore({ v: 1, id: 'scbad5', cfg: { setGames: 4, noAd: true, bestOf: 3, mtb: 1 }, points: '' }), null, '非布尔 mtb');
});

test('记分页与记一场页规则联动：选 8 局自动切一盘并禁三盘两胜；选三盘可开抢十，切一盘自动关抢十', async () => {
  const store = {};
  const wx = Object.assign(mockWx(store), { setKeepScreenOn() {}, vibrateShort() {}, showToast() {}, showModal() {} });
  const deps = {
    '../../utils/member': { statusCached: async () => ({ status: 'active' }) },
    '../../utils/db': { cachedPlayersFull: () => [], fetchPlayersFull: async () => [], cachedProfile: () => null, getMyProfile: async () => null, myOpenid: async () => 'me' },
  };
  await withWx(store, async () => {
    const sc = loadPage('pkg-manage/scorer/scorer.js', wx, deps);
    sc.onLoad();
    sc.setOpt(tap({ k: 'bestOf', v: '3' }));
    sc.setOpt(tap({ k: 'mtb', v: '1' }));
    assert.deepStrictEqual([sc.data.cfg.bestOf, sc.data.cfg.mtb], [3, true]);
    sc.setOpt(tap({ k: 'setGames', v: '8' }));
    assert.deepStrictEqual([sc.data.cfg.setGames, sc.data.cfg.bestOf, sc.data.cfg.mtb], [8, 1, false]);
    sc.setOpt(tap({ k: 'bestOf', v: '3' }));
    assert.strictEqual(sc.data.cfg.bestOf, 1, '8 局制点三盘两胜不生效');
    sc.setOpt(tap({ k: 'deuce', v: 'ad' }));
    assert.deepStrictEqual([sc.data.cfg.deuce, sc.data.cfg.noAd], ['ad', true]);

    const add = loadPage('pkg-manage/add/add.js', wx, deps);
    add.onLoad({});
    add.setGames(tap({ v: '6' }));
    add.setBestOf(tap({ v: '3' }));
    add.setMtb(tap({ v: '1' }));
    assert.deepStrictEqual([add.data.setGames, add.data.bestOf, add.data.mtb], [6, 3, true]);
    assert.strictEqual(store.last_rules.mtb, true);
    add.setGames(tap({ v: '8' }));
    assert.deepStrictEqual([add.data.setGames, add.data.bestOf, add.data.mtb], [8, 1, false]);
    add.setBestOf(tap({ v: '3' }));
    assert.strictEqual(add.data.bestOf, 1);
  });
});

/* ---------- score-sets 组件 & 改分页 ---------- */
test('score-sets 组件：8 局可加到 9；抢十第三盘产出 mtb:true 并正确回填', () => {
  const c8 = loadComp('pkg-manage/components/score-sets/score-sets.js', { setGames: 8, noAd: true, bestOf: 1, mtb: false });
  for (let i = 0; i < 12; i++) c8.step(tap({ i: 0, side: 'a', d: 1 }));
  assert.strictEqual(c8.sets[0].a, 9, '8 局制局数上限 9');
  for (let i = 0; i < 8; i++) c8.step(tap({ i: 0, side: 'b', d: 1 }));
  assert.strictEqual(c8.data.setsView[0].needTb, true, '9:8 需要填抢七小分');

  const init = [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }];
  const cm = loadComp('pkg-manage/components/score-sets/score-sets.js', { setGames: 4, noAd: true, bestOf: 3, mtb: true, init });
  assert.strictEqual(cm.data.setsView[2].isMtb, true);
  assert.deepStrictEqual([cm.data.setsView[2].tbA, cm.data.setsView[2].tbB], ['10', '8']);
  assert.strictEqual(cm.data.mtbHint, '先到 10 分即赢');
  const last = cm.events[cm.events.length - 1].detail;
  assert.strictEqual(last.ok, true);
  assert.deepStrictEqual(last.sets[2], { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true });
  // 修改抢十小分为 B 胜 10:7，a/b 自动翻成 0:1
  cm.onTb({ currentTarget: { dataset: { i: 2, side: 'a' } }, detail: { value: '7' } });
  cm.onTb({ currentTarget: { dataset: { i: 2, side: 'b' } }, detail: { value: '10' } });
  const after = cm.events[cm.events.length - 1].detail;
  assert.strictEqual(after.ok, true);
  assert.strictEqual(after.winner, 'b');
  assert.deepStrictEqual(after.sets[2], { a: 0, b: 1, tbA: 7, tbB: 10, mtb: true });
});

/* ---------- 显示：scoreText / player / highlight / 战绩卡 / 比赛详情 / 改分页 ---------- */
test('显示：E.scoreText、player.matchRow、highlight、战绩卡、比赛详情、改分页正确展示 8 局与决胜盘抢十', () => {
  const sets = [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }];
  assert.strictEqual(E.scoreText(sets), '4:2  2:4  [10:8]');
  assert.strictEqual(E.scoreText([{ a: 9, b: 8, tbA: 7, tbB: 5 }]), '9:8(7:5)');

  const mMtb = { _id: 'm1', date: '2026-11-30', type: 'single', bestOf: 3, setGames: 6, noAd: false, mtb: true, a: ['Alice'], b: ['Bob'], aKeys: ['ua'], bKeys: ['ub'], winner: 'a', sets };
  const m8 = { _id: 'm2', date: '2026-11-30', type: 'single', bestOf: 1, setGames: 8, noAd: true, a: ['Alice'], b: ['Bob'], aKeys: ['ua'], bKeys: ['ub'], winner: 'a', sets: [{ a: 9, b: 7 }] };
  assert.strictEqual(E.formatText(E.cfgOf({ type: 'single', bestOf: 1, setGames: 4, noAd: true })), '一盘 · 4 局制 · 金球');
  assert.strictEqual(E.formatText(E.cfgOf(mMtb)), '三盘两胜 · 6 局制 · 占先 · 决胜盘抢十');
  assert.strictEqual(E.formatText(E.cfgOf(m8)), '一盘 · 8 局制 · 金球');
  assert.strictEqual(E.ruleText(E.cfgOf(mMtb)), '6 局制 · 6:6 抢七 · 占先 · 三盘两胜 · 决胜盘抢十');
  assert.strictEqual(E.ruleText(E.cfgOf(m8)), '8 局制 · 8:8 抢七 · 金球 · 一盘');
  // 活动 normRule 不受影响，绝不放开 8 局和抢十
  assert.deepStrictEqual(E.normRule({ setGames: 8, noAd: true, bestOf: 3, mtb: true }), { setGames: 4, noAd: true, bestOf: 3 });

  // player.matchRow：自己一方在前
  assert.strictEqual(PV.matchRow(mMtb, 'ua', 'Alice', {}).score, '4-2 2-4 [10-8]');
  assert.strictEqual(PV.matchRow(mMtb, 'ub', 'Bob', {}).score, '2-4 4-2 [8-10]');

  // highlight：只有抢十写「抢十」，含普通抢七写「抢七」，k 仍是 tb
  const mBoth = Object.assign({}, mMtb, { _id: 'm3', sets: [{ a: 4, b: 3, tbA: 7, tbB: 5 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }] });
  const tags = H.matchTags([mMtb, mBoth], {});
  assert.deepStrictEqual(tags.m1.find((t) => t.k === 'tb'), { k: 'tb', t: '抢十', cls: '' });
  assert.deepStrictEqual(tags.m3.find((t) => t.k === 'tb'), { k: 'tb', t: '抢七', cls: '' });
  assert.strictEqual(H.tbWins(mMtb, 'a'), 1);

  // 改分页 show：读出 8 局和 mtb
  const cor = loadPage('pkg-manage/correct/correct.js', { setNavigationBarTitle() {} });
  cor.show(mMtb, null);
  assert.deepStrictEqual([cor.data.setGames, cor.data.noAd, cor.data.bestOf, cor.data.mtb], [6, false, 3, true]);
  assert.match(cor.data.ruleText, /决胜盘抢十/);
  cor.show(m8, null);
  assert.deepStrictEqual([cor.data.setGames, cor.data.bestOf, cor.data.mtb], [8, 1, false]);
  assert.match(cor.data.ruleText, /8 局制/);

  // 战绩页卡片：抢十写 [10-8]，formatText 带决胜盘抢十和 8 局制
  const idxPage = loadPage('pages/index/index.js', { hideShareMenu() {}, getStorageSync: () => '' }, {
    '../../utils/db': { cachedMatchesAll: () => [], cachedPlayersFull: () => [], cachedProfile: () => null, cachedOpenid: () => '', profilesOf: () => ({}) },
  });
  idxPage.setSource([mMtb, m8], [], '', [mMtb, m8]);
  idxPage.render();
  const cards = idxPage.data.groups[0].items;
  assert.strictEqual(cards[0].setText, '4-2  2-4  [10-8]');
  assert.match(cards[0].formatText, /6局制.*占先.*决胜盘抢十/);
  assert.match(cards[1].formatText, /一盘 · 8局制 · 金球/);

  // 比赛详情记分牌：抢十盘带 mtb 标记，format 正确
  const matchPage = loadPage('pkg-manage/match/match.js', { getStorageSync: () => '' }, {
    '../../utils/db': { cachedMatchesAll: () => [mMtb], cachedPlayersFull: () => [], cachedOpenid: () => '' },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  });
  matchPage.id = 'm1';
  matchPage.preview();
  assert.strictEqual(matchPage.data.m.sets[2].mtb, true);
  assert.deepStrictEqual([matchPage.data.m.sets[2].tbA, matchPage.data.m.sets[2].tbB], [10, 8]);
  assert.match(matchPage.data.m.format, /6 局制.*决胜盘抢十/);
});

/* ---------- 2026-12-04 日常比赛决胜盘抢七（mtbTo: 7）：金球 / 占先照抢七那一项 ---------- */
test('rules：决胜盘抢七（mtbTo: 7）金球 7:6 结束、占先要领先 2 分；不带 mtbTo 还是抢十；normCfg 不带出 mtbTo（活动不放开）', () => {
  const two = [{ a: 4, b: 1 }, { a: 2, b: 4 }];
  const gold = { setGames: 4, noAd: true, mtb: true, mtbTo: 7 }, adv = { setGames: 4, noAd: false, mtb: true, mtbTo: 7 };
  const r = R.checkMatch(two.concat({ a: 0, b: 0, tbA: '7', tbB: '6' }), 3, gold);
  assert.ok(r.ok, r.msg);
  assert.deepStrictEqual(r.sets[2], { a: 1, b: 0, tbA: 7, tbB: 6, mtb: true });
  assert.match(R.checkMatch(two.concat({ a: 0, b: 0, tbA: 8, tbB: 6 }), 3, gold).msg, /金球制抢七到 7 分就结束/);
  assert.match(R.checkMatch(two.concat({ a: 0, b: 0, tbA: 7, tbB: 6 }), 3, adv).msg, /占先制抢七需要领先 2 分/);
  assert.ok(R.checkMatch(two.concat({ a: 0, b: 0, tbA: 9, tbB: 7 }), 3, adv).ok);
  assert.match(R.checkMatch(two.concat({ a: 4, b: 2 }), 3, gold).msg, /决胜盘为抢七，请填写抢七小分/);
  assert.match(R.checkMatch(two.concat({ a: 0, b: 0, tbA: 7, tbB: 6 }), 3, { setGames: 4, noAd: true, mtb: true }).msg, /抢十/, '不带 mtbTo 仍是抢十');
  assert.strictEqual(R.rulesText(adv), '每盘 4 局 · 3:3 抢七 · 占先 · 决胜盘抢七');
  assert.deepStrictEqual(R.normCfg(gold), { setGames: 4, noAd: true, mtb: true });
  assert.deepStrictEqual(E.normRule({ setGames: 4, noAd: true, bestOf: 3, mtb: true, mtbTo: 7 }), { setGames: 4, noAd: true, bestOf: 3 });
});

test('记分器：决胜盘抢七 1:1 后抢到 7 分；叫法、换边、规则文字写抢七；完赛带 mtbTo 并能带入日常录分；草稿校验 mtbTo', () => withWx({}, () => {
  const c = { setGames: 4, deuce: 'gold', noAd: true, bestOf: 3, mtb: true, mtbTo: 7 };
  assert.deepStrictEqual(S.cfgOf(c), { setGames: 4, noAd: true, deuce: 'gold', bestOf: 3, mtb: true, mtbTo: 7 });
  assert.strictEqual(S.cfgOf(Object.assign({}, c, { mtb: false })).mtbTo, undefined, '不抢决胜盘就不带 mtbTo');
  const pre = games('aaaba') + games('babbab');
  const v = S.view(st(c, pre, 'a'));
  assert.deepStrictEqual([v.mtb, v.callText, v.mtbName], [true, '抢七', '抢七']);
  assert.match(v.rulesText, /决胜盘抢七/);
  assert.match(v.tbText, /决胜盘抢七 · 先到 7 分/);
  assert.strictEqual(S.view(st(c, pre + 'ababab', 'a')).changeText, '抢七每 6 分换边');
  const p66 = pre + 'ab'.repeat(6);
  assert.strictEqual(S.replay(c, p66).done, false);
  const fin = st(c, p66 + 'a', 'a'); // 7:6 金球结束
  const res = S.resultOf(fin);
  assert.deepStrictEqual([res.mtb, res.mtbTo, res.winner], [true, 7, 'a']);
  assert.deepStrictEqual(res.sets[2], { a: 1, b: 0, tbA: 7, tbB: 6, mtb: true });
  assert.deepStrictEqual(S.highlightsOf(res, null).find((x) => x.k === 'tb').t, '抢七');
  const ho = S.handoff(fin, 'b');
  assert.deepStrictEqual([ho.mtbTo, ho.winner, ho.sets[2]], [7, 'b', { a: 0, b: 1, tbA: 6, tbB: 7, mtb: true }]);
  assert.ok(R.checkMatch(ho.sets, 3, ho).ok);
  // 草稿：mtbTo 只能是 7 且要开 mtb；抢十的旧草稿照旧
  const draft = (cfg) => ({ v: fin.v, id: 'scabc', cfg, points: '', createdAt: 1, updatedAt: 1 });
  assert.strictEqual(S.restore(draft(Object.assign({}, c))).cfg.mtbTo, 7);
  assert.strictEqual(S.restore(draft(Object.assign({}, c, { mtbTo: 5 }))), null);
  assert.strictEqual(S.restore(draft(Object.assign({}, c, { mtb: false }))), null);
  assert.strictEqual(S.restore(draft(Object.assign({}, c, { mtbTo: undefined }))).cfg.mtbTo, undefined);
}));

test('记一场 / 场边记分页：决胜盘三选一（打满第三盘 / 抢七 / 抢十），记住上次的选择，提交带 mtbTo: 7；旧的 data-v="1" 还是抢十', async () => {
  const store = {};
  const wx = Object.assign(mockWx(store), { setKeepScreenOn() {}, vibrateShort() {}, showToast() {}, showModal() {} });
  const deps = {
    '../../utils/member': { statusCached: async () => ({ status: 'active' }) },
    '../../utils/db': { cachedPlayersFull: () => [], fetchPlayersFull: async () => [], cachedProfile: () => null, getMyProfile: async () => null, myOpenid: async () => 'me' },
  };
  for (const f of ['pkg-manage/add/add.wxml', 'pkg-manage/scorer/scorer.wxml']) {
    const xml = fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
    assert.ok(/<text class="label">决胜盘<\/text>[\s\S]*?打满第三盘[\s\S]*?data-v="7"[^>]*>抢七<[\s\S]*?data-v="10"[^>]*>抢十</.test(xml), f);
  }
  await withWx(store, async () => {
    const add = loadPage('pkg-manage/add/add.js', wx, deps);
    add.onLoad({});
    add.setBestOf(tap({ v: '3' }));
    add.setMtb(tap({ v: '7' }));
    assert.deepStrictEqual([add.data.mtb, add.data.mtbTo], [true, 7]);
    assert.deepStrictEqual(plain(add.cfg()), { setGames: 4, noAd: true, mtb: true, mtbTo: 7 });
    assert.deepStrictEqual([store.last_rules.mtb, store.last_rules.mtbTo], [true, 7]);
    const again = loadPage('pkg-manage/add/add.js', wx, deps);
    again.onLoad({});
    assert.deepStrictEqual([again.data.mtb, again.data.mtbTo], [true, 7], '下次打开记得抢七');
    add.setMtb(tap({ v: '1' }));
    assert.deepStrictEqual([add.data.mtb, add.data.mtbTo, add.cfg().mtbTo], [true, 10, undefined]);
    add.setMtb(tap({ v: '0' }));
    assert.strictEqual(add.data.mtb, false);
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'pkg-manage/add/add.js'), 'utf8');
    assert.ok(/if \(payload\.mtb && this\.data\.mtbTo === R\.TB_TO\) payload\.mtbTo = R\.TB_TO;/.test(src), '提交带 mtbTo');

    const sc = loadPage('pkg-manage/scorer/scorer.js', wx, deps);
    sc.onLoad();
    sc.setOpt(tap({ k: 'bestOf', v: '3' }));
    sc.setOpt(tap({ k: 'mtb', v: '7' }));
    assert.deepStrictEqual([sc.data.cfg.mtb, sc.data.cfg.mtbTo], [true, 7]);
    sc.setOpt(tap({ k: 'mtb', v: '10' }));
    assert.deepStrictEqual([sc.data.cfg.mtb, sc.data.cfg.mtbTo], [true, undefined]);
  });
});

test('显示：决胜盘抢七在战绩卡、比赛详情、改分页、亮点标签都写「抢七」，比分照样 [7-5]', () => {
  const sets = [{ a: 4, b: 2 }, { a: 2, b: 4 }, { a: 1, b: 0, tbA: 7, tbB: 5, mtb: true }];
  const m = { _id: 'm7', date: '2026-12-04', type: 'single', bestOf: 3, setGames: 4, noAd: false, mtb: true, mtbTo: 7, a: ['Alice'], b: ['Bob'], aKeys: ['ua'], bKeys: ['ub'], winner: 'a', sets };
  assert.strictEqual(E.formatText(E.cfgOf(m)), '三盘两胜 · 4 局制 · 占先 · 决胜盘抢七');
  assert.strictEqual(E.ruleText(E.cfgOf(m)), '4 局制 · 3:3 抢七 · 占先 · 三盘两胜 · 决胜盘抢七');
  assert.strictEqual(E.cfgOf(Object.assign({}, m, { bestOf: 1 })).mtbTo, undefined);
  assert.strictEqual(PV.matchRow(m, 'ua', 'Alice', {}).score, '4-2 2-4 [7-5]');
  assert.deepStrictEqual(H.matchTags([m], {}).m7.find((t) => t.k === 'tb'), { k: 'tb', t: '抢七', cls: '' });

  const cor = loadPage('pkg-manage/correct/correct.js', { setNavigationBarTitle() {} });
  cor.show(m, null);
  assert.deepStrictEqual([cor.data.mtb, cor.data.mtbTo], [true, 7]);
  assert.match(cor.data.ruleText, /决胜盘抢七/);
  assert.ok(/mtb-to="\{\{mtbTo\}\}"/.test(fs.readFileSync(path.resolve(__dirname, '..', 'pkg-manage/correct/correct.wxml'), 'utf8')));

  const idxPage = loadPage('pages/index/index.js', { hideShareMenu() {}, getStorageSync: () => '' }, {
    '../../utils/db': { cachedMatchesAll: () => [], cachedPlayersFull: () => [], cachedProfile: () => null, cachedOpenid: () => '', profilesOf: () => ({}) },
  });
  idxPage.setSource([m], [], '', [m]);
  idxPage.render();
  assert.match(idxPage.data.groups[0].items[0].formatText, /决胜盘抢七/);

  const matchPage = loadPage('pkg-manage/match/match.js', { getStorageSync: () => '' }, {
    '../../utils/db': { cachedMatchesAll: () => [m], cachedPlayersFull: () => [], cachedOpenid: () => '' },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  });
  matchPage.id = 'm7';
  matchPage.preview();
  assert.strictEqual(matchPage.data.m.mtbLbl, '决胜盘抢七');
  assert.ok(/\{\{s\.mtb \? m\.mtbLbl :/.test(fs.readFileSync(path.resolve(__dirname, '..', 'pkg-manage/match/match.wxml'), 'utf8')));
});

module.exports = T;
