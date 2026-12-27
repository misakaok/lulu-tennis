// 活动录分页：提交时带上打开时这一场的样子；场边记分、排班与冲场已删除
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const R = require('../utils/rules');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const cfg = (setGames, noAd, bestOf) => ({ setGames, noAd, bestOf });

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

function load(file, wx, deps, globals) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: (id) => (deps && deps[id]) || createRequire(filename)(id), wx, Page: (d) => { def = d; }, console, setTimeout() {}, ...globals,
  });
  return Object.assign({}, def, {
    data: plain(def.data),
    setData(p, cb) {
      Object.entries(p).forEach(([key, value]) => {
        const parts = key.split('.');
        let target = this.data;
        parts.slice(0, -1).forEach((part) => { target = target[part]; });
        target[parts[parts.length - 1]] = value;
      });
      if (cb) cb();
    },
  });
}

function scorePage(store, over) {
  const calls = [], navs = [], toasts = [], modals = [];
  let confirm = true;
  const wx = Object.assign(mockWx(store), {
    showToast: (o) => toasts.push(o.title), showModal: (o) => { modals.push(o); if (o.success) o.success({ confirm }); },
    navigateTo: (o) => navs.push(o.url), navigateBack() { navs.push('back'); }, setNavigationBarTitle() {},
  });
  const deps = {
    '../../utils/db': {},
    '../../utils/cloud': { call: async (action, data) => { calls.push({ action, data }); return { ok: true }; } },
    '../../utils/pick': { reason: async () => '' },
  };
  const p = load('pkg-manage/score/score.js', wx, deps);
  p.drawId = 'd1'; p.key = 'g0-1';
  p.cfg = { setGames: 4, noAd: true, bestOf: 1, stage: '分组循环' };
  p.f = { a: 'Alice', b: 'Bob', stage: '分组循环 · 第 1 轮', done: false, sets: [] };
  p.data.canEdit = true;
  Object.assign(p, over || {});
  return { p, calls, navs, toasts, modals, setConfirm: (v) => { confirm = v; } };
}

test('活动录分页（2026-12-04）：提交时带上打开时这一场的样子（seen：还没结果是 null），云端据此拒绝「打开之后别人刚录了 / 改了」的旧页面', async () => {
  const store = {};
  await withWx(store, async () => {
    const c = cfg(4, true, 1);
    // 空白录分页：seen 是 null（别人先录了，云端会提示冲突，不会当成改分盖掉）
    const blank = scorePage(store);
    blank.p.res = R.checkMatch([{ a: 4, b: 1 }], 1, c);
    await blank.p.submit();
    assert.deepStrictEqual(blank.calls.map((x) => [x.action, x.data.seen]), [['recordEventMatch', null]]);
    // 已有比分（改分）：带上看到的局分、胜方和结果
    const f = { a: 'Alice', b: 'Bob', stage: '分组循环 · 第 1 轮', done: true, winner: 'a', sets: [{ a: 4, b: 2, tbA: '', tbB: '' }], outcome: '' };
    const seen = { sets: [{ a: 4, b: 2, tbA: '', tbB: '' }], winner: 'a', outcome: 'normal' };
    const edit = scorePage(store, { f });
    edit.p.res = R.checkMatch([{ a: 2, b: 4 }], 1, c);
    await edit.p.submit();
    assert.deepStrictEqual(plain(edit.calls.map((x) => [x.action, x.data.seen])), [['recordEventMatch', seen]]);
    // 发起人记中途退赛：同样带上
    const retire = scorePage(store, { f });
    retire.p.data.retire = { side: 'b', name: 'Bob', sets: [{ a: '2', b: '1' }], reason: '受伤' };
    await retire.p.retireSubmit();
    assert.deepStrictEqual(plain(retire.calls.map((x) => [x.action, x.data.seen])), [['resolveFixture', seen]]);
  });
});

test('战绩页右下角不放按钮，记一场页已删除；场边记分、排班与冲场（2026-12-27 用户要求删除，没人用）页面和入口都没有了', () => {
  const xml = read('pages/index/index.wxml').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/class="fabs?"|记一场|goAdd/.test(xml));
  ['pkg-manage/add', 'pkg-manage/scorer', 'pkg-manage/utils/scorer.js', 'pkg-tools/mixer', 'pkg-tools/utils/mixer.js', 'pkg-tools/utils/ladder.js'].forEach((f) => assert.ok(!fs.existsSync(path.join(__dirname, '..', f)), f));
  const all = ['app.json', 'pages/index/index.js', 'pages/index/index.wxml', 'pages/draw-view/draw-view.js', 'pages/draw-view/draw-view.wxml', 'pages/draw/draw.wxml', 'pages/me/me.js', 'pages/me/me.wxml', 'pkg-manage/score/score.js', 'pkg-manage/score/score.wxml'].map(read).join('\n');
  assert.ok(!/scorer|mixer|openTools|场边|排班与冲场|双打排班/i.test(all));
});

module.exports = T;
