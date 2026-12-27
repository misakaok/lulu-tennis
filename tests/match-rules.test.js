// 8 局制、决胜盘抢十 / 抢七（旧记录里有，活动规则不开放）：
//   1. 8 局一盘（8:8 抢七、可 9:7、只配一盘）
//   2. 决胜盘抢十（mtb，只在三盘两胜且非 8 局时有效；第三盘存 { a: 1, b: 0, tbA, tbB, mtb: true }）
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

const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));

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
  assert.deepStrictEqual(R.normCfg(gold), { setGames: 4, noAd: true, mtb: true });
  assert.deepStrictEqual(E.normRule({ setGames: 4, noAd: true, bestOf: 3, mtb: true, mtbTo: 7 }), { setGames: 4, noAd: true, bestOf: 3 });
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
