// 实用工具与数据闭环测试：一键复刻上次活动、五维球风与关键分统计、球拍贴铅片配重计算、战绩按日期筛选
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const PV = require('../utils/player');
const ID = require('../utils/ident');
const K = require('../utils/racket');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('一键复刻上次活动（pages/draw-new）：复用形式、规则、场地、地图和建议水平；日期保持今天且不自动勾选 LULU 积分', () => {
  const filename = path.join(root, 'pkg-manage/draw-new/draw-new.js');
  let def;
  const toasts = [];
  vm.runInNewContext(read('pkg-manage/draw-new/draw-new.js'), {
    require: (id) => (id === '../../utils/db' ? { cachedDraws: () => [], drawsShared: async () => [] } : id === '../../utils/cloud' ? { cached: async () => ({}) } : createRequire(filename)(id)),
    wx: { showToast: (o) => toasts.push(o.title), getStorageSync: () => ({}) },
    Page: (d) => { def = d; }, console, Date,
  });
  const p = Object.assign({}, def, {
    data: JSON.parse(JSON.stringify(def.data)),
    setData(o) { Object.assign(this.data, o); },
    refresh() { this.refreshed = true; },
  });
  p.date = '2026-11-28';
  const prevDraw = {
    _id: 'd1', title: '上周周赛', mode: 'groups_ko', groupCount: 2, advance: 2, type: 'double',
    category: 'mixed', limit: 8, date: '2026-11-21', startTime: '19:00', venue: '3号场',
    location: { latitude: 31.2, longitude: 121.4 }, place: { name: '中央球场', address: '网球路 1 号' },
    level: { min: 2.5, max: 3.5 },
    rules: { group: { setGames: 4, noAd: true, bestOf: 1 }, ko: { setGames: 6, noAd: false, bestOf: 1 }, rounds: {} },
    cup: { kind: 'weekly', pointGroup: 'open', scoreVersion: 2 }, createdAt: 999,
  };
  // 云端下发的 createdAt 是时间字符串：按创建时间取最近一次，不是按活动日期（提前建好的下个月活动不算「上次」）
  const early = Object.assign({}, prevDraw, { _id: 'd0', title: '下月活动（先建）', date: '2026-12-26', createdAt: '2026-11-01T02:00:00.000Z' });
  const later = Object.assign({}, prevDraw, { createdAt: '2026-11-20T02:00:00.000Z' });
  [[early, later], [later, early]].forEach((l) => assert.strictEqual(p.pickLastDraw(l).title, '上周周赛'));
  const info = p.pickLastDraw([prevDraw]);
  assert.strictEqual(info.title, '上周周赛');
  p.copyLastDraw();
  assert.deepStrictEqual([p.data.mode, p.data.groupCount, p.data.type, p.data.category, p.data.limit], ['groups_ko', 2, 'double', 'mixed', 8]);
  assert.strictEqual(p.data.cupOn, false, '绝不自动勾选 LULU 积分');
  assert.strictEqual(p.data.formInit.date, '2026-11-28', '日期保持今天');
  assert.strictEqual(p.data.formInit.startTime, '19:00');
  assert.strictEqual(p.data.formInit.venue, '3号场');
  assert.deepStrictEqual(p.data.formInit.level, { min: 2.5, max: 3.5 });
  assert.strictEqual(p.refreshed, true);
  assert.ok(toasts.some((t) => /复用/.test(t)));
});

test('球风数据热力图：画布晚一会儿才拿得到也画出来，离开页面就停（2026-12-28 有时空白）', async () => {
  const clock = require('./fake-clock')();
  await clock.run(async () => {
    const vm = require('vm'), file = path.join(__dirname, '../pkg-tools/report/report.js');
    let def, asks = 0, readyAt = 10;
    const node = { getContext: () => ({ scale() {} }) };
    const wx = { getWindowInfo: () => ({ windowWidth: 375, pixelRatio: 2 }), createSelectorQuery: () => ({ in() { return this; }, select() { return this; }, fields() { return this; }, exec(cb) { asks++; cb([asks > readyAt ? { node, width: 300, height: 89 } : null]); } }) };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: require('module').createRequire(file), wx, Page: (d) => { def = d; }, setTimeout, clearTimeout, console });
    let painted = 0;
    const mk = () => Object.assign({}, def, { data: {}, hmWeeks: [{ cells: [] }], paintHeatmap() { painted++; } });
    mk().drawHeatmap(0);
    await clock.wait(2000);
    assert.strictEqual(painted, 1, '晚 1 秒才有也画');
    readyAt = Infinity; asks = 0;
    const p = mk();
    p.drawHeatmap(0); await clock.wait(250); p.onUnload(); const n = asks; await clock.wait(1000);
    assert.strictEqual(asks, n);
  });
});

test('关键分统计（PV.clutchView）与五维球风（PV.styleView）：满 5 场解锁五维雷达与正向标签；二级页 pages/report 承接深度统计', () => {
  const players = [
    { name: '我', uid: 'me', self: true, level: 3 },
    { name: '搭', uid: 'pa', self: true, level: 3 },
    { name: '对1', uid: 'o1', self: true, level: 3 },
    { name: '对2', uid: 'o2', self: true, level: 3 },
  ];
  const raw = [
    // 单打：抢七赢 + 7:5 胶着盘赢（先丢首盘逆转）
    { _id: 'c1', date: '2026-11-01', type: 'single', a: ['我'], b: ['对1'], aIds: ['me'], bIds: ['o1'], winner: 'a', sets: [{ a: 2, b: 6 }, { a: 7, b: 6, tbA: 7, tbB: 5 }, { a: 7, b: 5 }] },
    // 单打：抢七输
    { _id: 'c2', date: '2026-11-02', type: 'single', a: ['我'], b: ['对1'], aIds: ['me'], bIds: ['o1'], winner: 'b', sets: [{ a: 3, b: 4, tbA: 4, tbB: 7 }] },
    // 双打：赢（6:2 非胶着）
    { _id: 'c3', date: '2026-11-03', type: 'double', a: ['我', '搭'], b: ['对1', '对2'], aIds: ['me', 'pa'], bIds: ['o1', 'o2'], winner: 'a', sets: [{ a: 6, b: 2 }] },
  ];
  const ms = ID.normalizeMatches(raw, players);
  const cl = PV.clutchView(ms, 'me', '我');
  assert.strictEqual(cl.played, 3);
  assert.deepStrictEqual([cl.tb.win, cl.tb.played, cl.tb.rate], [1, 2, '50%']);
  assert.deepStrictEqual([cl.tight.win, cl.tight.played, cl.tight.rate], [2, 3, '67%']); // 7:6 赢、7:5 赢、3:4 输
  assert.deepStrictEqual([cl.comeback.win, cl.comeback.played, cl.comeback.rate], [1, 1, '100%']);
  assert.deepStrictEqual([cl.single.win, cl.single.played, cl.single.rate], [1, 2, 50]);
  assert.deepStrictEqual([cl.double.win, cl.double.played, cl.double.rate], [1, 1, 100]);
  assert.strictEqual(PV.clutchView(ms.slice(0, 1), 'me', '我'), null, '不足 2 场不显示');
  // 五维球风：不足 5 场未解锁；满 5 场解锁并生成合法 SVG 雷达图
  const locked = PV.styleView(ms, 'me', '我', null, cl, null);
  assert.deepStrictEqual([locked.unlocked, locked.played, locked.left], [false, 3, 2]);
  assert.ok(locked.radarUri.startsWith('data:image/svg+xml;base64,'));
  const more = raw.concat([
    { _id: 'c4', date: '2026-11-04', type: 'single', a: ['我'], b: ['对1'], aIds: ['me'], bIds: ['o1'], winner: 'a', sets: [{ a: 6, b: 2 }] },
    { _id: 'c5', date: '2026-11-05', type: 'single', a: ['我'], b: ['对1'], aIds: ['me'], bIds: ['o1'], winner: 'a', sets: [{ a: 6, b: 3 }] },
  ]);
  const ms5 = ID.normalizeMatches(more, players);
  const st5 = PV.styleView(ms5, 'me', '我', require('../utils/rating').ratingsOf(ms5, players), PV.clutchView(ms5, 'me', '我'));
  assert.strictEqual(st5.unlocked, true);
  assert.strictEqual(st5.axes.length, 5);
  assert.ok(st5.axes.every((a) => a.v >= 18 && a.v <= 99));
  assert.ok(st5.tags.length >= 1 && st5.tags.length <= 3);
  // 12-27 调整：没打过胶着盘的关键分是 null、不当最强项；稳定发挥看起伏不看胜率；出勤按第一次参加后的比赛日算
  const mk = (id, day, me, op, a, b) => ({ _id: id, date: '2026-11-' + day, type: 'single', a: [me], b: ['对1'], aIds: [op], bIds: ['o1'], winner: a > b ? 'a' : 'b', sets: [{ a, b }] });
  const sv = (scores, extra) => { const x = ID.normalizeMatches(scores.map(([a, b], i) => mk('s' + i, '0' + (i + 1), '我', 'me', a, b)).concat(extra || []), players); return PV.styleView(x, 'me', '我', null, PV.clutchView(x, 'me', '我')); };
  const val = (s, k) => s.axes.find((a) => a.k === k).v;
  const even = sv([[2, 4], [2, 4], [2, 4], [2, 4], [2, 4]]), wild = sv([[4, 0], [0, 4], [4, 0], [0, 4], [4, 0]]);
  assert.strictEqual(val(even, 'cl'), null);
  assert.ok(!even.tags.some((t) => /关键分/.test(t)));
  assert.strictEqual((Buffer.from(even.radarUri.split(',')[1], 'base64').toString('utf8').match(/stroke-width="1\.8"/g) || []).length, 4, '没数据的那一维不画点');
  assert.ok(val(even, 'stb') > 90 && val(wild, 'stb') < 25, '全输但每场差不多的算稳定，大胜大败的不算');
  const later = ['11', '12', '13', '14', '15'].map((d) => mk('x' + d, d, '搭', 'pa', 4, 1));
  assert.ok(val(even, 'act') > 80 && val(sv([[2, 4], [2, 4], [2, 4], [2, 4], [2, 4]], later), 'act') === 50, '后来 5 个比赛日没来：来了一半');
  const decoded = Buffer.from(st5.radarUri.split(',')[1], 'base64').toString('utf8');
  assert.ok(decoded.startsWith('<svg ') && decoded.endsWith('</svg>'));
  // 二级页存在且不出现「用户画像」，不可分享
  const rptXml = read('pkg-tools/report/report.wxml');
  const rptCfg = JSON.parse(read('pkg-tools/report/report.json'));
  assert.ok(/五维球风/.test(rptXml) && !/关键分统计|class="cl-|按 .*场完赛/.test(rptXml) && !/用户画像|关键分画像/.test(rptXml));
  assert.strictEqual(rptCfg.enableShareAppMessage, false);
  assert.strictEqual(rptCfg.enableShareTimeline, false);
});

test('球拍贴铅片配重计算（K.tuneRacket）：按标准 27 英寸力学公式算新总重、新平衡点、HL/HH 点数与挥重增量', () => {
  const base = K.tuneRacket({ weight: 300, balance: 320 });
  assert.deepStrictEqual([base.newWeight, base.newBalance, base.added, base.swDelta], [300, 320, 0, 0]);
  assert.match(base.balTag, /头轻/);
  // 12 点加 2g：平衡点上移（头重方向），每 1g 约 +3.2 挥重 → 2g 约 +6.4
  const top = K.tuneRacket({ weight: 300, balance: 320, top: 2 });
  assert.strictEqual(top.newWeight, 302);
  assert.ok(top.newBalance > 322 && top.balDiff > 2);
  assert.ok(top.swDelta >= 6.2 && top.swDelta <= 6.6);
  // 手柄加 10g：明显变头轻，挥重几乎不变（< 0.3）
  const tail = K.tuneRacket({ weight: 300, balance: 320, handle: 10 });
  assert.strictEqual(tail.newWeight, 310);
  assert.ok(tail.balDiff < -8);
  assert.ok(tail.swDelta < 0.3);
  // 入口与合规：球拍页有配重计算入口；活动详情没有「场边工具」和双打排班（12-27 删除，没人用）
  assert.ok(/bindtap="openTune"/.test(read('pages/racket/racket.wxml')));
  // 示意图画本人的球拍（球拍页同一套画法），圆点按这支拍的拍面大小算；没有球拍画通用的（2026-12-28）
  const txml = read('pkg-tools/racket-tune/racket-tune.wxml');
  assert.ok(/<rk-art class="dg-rk"[^>]*look="\{\{rk\.look\}\}" upright \/>/.test(txml) && /'\?id=' \+ encodeURIComponent\(c\.id\)/.test(read('pages/racket/racket.js')));
  {
    const file = require.resolve('../pkg-tools/racket-tune/racket-tune.js'), saved = global.wx, savedPage = global.Page, RK = require('../utils/rackets'), list = RK.cachedList;
    const open = (rackets, q) => {
      let g;
      global.Page = (d) => { g = d; };
      global.wx = { hideShareMenu() {} };
      RK.cachedList = () => (rackets ? { rackets, logs: [] } : null);
      delete require.cache[file];
      require(file);
      g.setData = function (o) { Object.assign(this.data, o); };
      g.onLoad(q);
      return g.data;
    };
    try {
      const rs = [{ id: 'r0', brand: 'head', model: 'Speed', status: 'retired' }, { id: 'r1', brand: 'wilson', model: 'Clash', status: 'active' }, { id: 'r2', brand: 'tecnifibre', model: 'TF40', status: 'spare' }];
      assert.strictEqual(open(rs, { id: 'r2' }).rk.brand, 'tecnifibre', '画点进来的那支');
      assert.strictEqual(open(rs, undefined).rk.brand, 'wilson', '没带就画第一支没退役的');
      const none = open(null, undefined);
      assert.deepStrictEqual([none.rk.name, none.rk.brand, none.r.newWeight], ['', 'other', 300]);
      Object.keys(none.pos).forEach((k) => assert.ok(/^left:\d+rpx;top:\d+rpx$/.test(none.pos[k]), k));
    } finally { global.wx = saved; global.Page = savedPage; RK.cachedList = list; delete require.cache[file]; }
  }
  assert.ok(!/openTools|场边工具/.test(read('pages/draw-view/draw-view.wxml') + read('pages/draw-view/draw-view.js')));
  assert.ok(!fs.existsSync(path.join(root, 'pkg-tools/mixer')) && !/mixer/.test(read('app.json')));
  const noComments = (t) => t.replace(/<!--[\s\S]*?-->|\/\/.*$/gm, '');
  assert.ok(!/openAA|AA 算账|aa\/aa/.test(noComments(read('pages/draw-view/draw-view.wxml') + read('pages/draw-view/draw-view.js')) + read('app.json')), 'AA 算账已删除');
  assert.ok(!fs.existsSync(path.join(root, 'pkg-tools/aa')) && !fs.existsSync(path.join(root, 'pkg-tools/utils/aa.js')));
  const meXml = read('pages/me/me.wxml').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/openScorer|openAA|openMixer|场边工具/.test(meXml));
});

test('战绩页按日期筛选（pages/index）：选择日期查看当日比赛、单双打/本人胜负统计、相邻比赛日切换与一键清除', () => {
  const filename = path.join(root, 'pages/index/index.js');
  const req = createRequire(filename);
  const players = [
    { _openid: 'u1', uid: 'u1', name: '小雨', level: 3, shown: true },
    { _openid: 'u2', uid: 'u2', name: '阿哲', level: 3, shown: true },
    { _openid: 'u3', uid: 'u3', name: '林晨', level: 3, shown: true },
    { _openid: 'u4', uid: 'u4', name: '大维', level: 3, shown: true },
  ];
  const pf = {}; players.forEach((p) => { pf[p.uid] = p; });
  let def;
  vm.runInNewContext(read('pages/index/index.js'), {
    require: (id) => (id === '../../utils/db' ? { profilesOf: () => pf } : req(id)),
    wx: { getStorageSync: () => '' },
    Page: (d) => { def = d; },
    console, Date, setTimeout: () => 0, clearTimeout() {},
  });
  const p = Object.assign({}, def, {
    data: JSON.parse(JSON.stringify(def.data)),
    setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); },
  });
  const ms = ID.normalizeMatches([
    { _id: 'm1', date: '2026-11-25', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'], winner: 'a', sets: [{ a: 6, b: 3 }] },
    { _id: 'm2', date: '2026-11-21', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'], winner: 'a', sets: [{ a: 6, b: 4 }] },
    { _id: 'm3', date: '2026-11-21', type: 'double', a: ['小雨', '林晨'], b: ['阿哲', '大维'], aIds: ['u1', 'u3'], bIds: ['u2', 'u4'], winner: 'b', sets: [{ a: 4, b: 6 }] },
    { _id: 'm4', date: '2026-11-18', type: 'single', a: ['林晨'], b: ['大维'], aIds: ['u3'], bIds: ['u4'], winner: 'a', sets: [{ a: 6, b: 2 }] },
  ], players);
  p.setSource(ms, players, 'u1', ms);
  p.render();
  assert.strictEqual(p.data.groups.length, 3);
  assert.strictEqual(p.data.daySummary, null);

  // 选中 2026-11-21：只看当天 2 场，单打 1 双打 1，4 位球友，本人 1 胜 1 负，上下相邻比赛日准确
  p.onPickDate({ detail: { value: '2026-11-21' } });
  assert.strictEqual(p.data.pickDate, '2026-11-21');
  assert.strictEqual(p.data.groups.length, 1);
  assert.strictEqual(p.data.groups[0].items.length, 2);
  assert.deepStrictEqual([p.data.daySummary.total, p.data.daySummary.single, p.data.daySummary.double, p.data.daySummary.players], [2, 1, 1, 4]);
  assert.deepStrictEqual([p.data.daySummary.myWin, p.data.daySummary.myLose], [1, 1]);
  assert.deepStrictEqual([p.data.daySummary.prev, p.data.daySummary.next], ['2026-11-18', '2026-11-25']);

  // 叠加单打筛选：当日汇总保留当天全貌并标出当前显示 1 场
  p.setFilter({ currentTarget: { dataset: { v: 'single' } } });
  assert.strictEqual(p.data.groups[0].items.length, 1);
  assert.strictEqual(p.data.daySummary.hasFilter, true);
  assert.strictEqual(p.data.daySummary.shown, 1);

  // 选一个没有比赛的日期：空列表 + 提示最近比赛日
  p.setFilter({ currentTarget: { dataset: { v: 'all' } } });
  p.onPickDate({ detail: { value: '2026-11-23' } });
  assert.strictEqual(p.data.groups.length, 0);
  assert.strictEqual(p.data.daySummary.total, 0);
  assert.strictEqual(p.data.daySummary.nearest, '2026-11-21');

  // 跳到最近比赛日 & 清除日期恢复全部
  p.jumpDate({ currentTarget: { dataset: { d: p.data.daySummary.nearest } } });
  assert.strictEqual(p.data.pickDate, '2026-11-21');
  assert.strictEqual(p.data.groups[0].items.length, 2);
  p.clearDate();
  assert.strictEqual(p.data.pickDate, '');
  assert.strictEqual(p.data.daySummary, null);
  assert.strictEqual(p.data.groups.length, 3);

  // 翻页：12 场分成 3 页（每页 5 场），支持上一页 / 下一页 / 指定页直达，切换筛选后自动回第 1 页
  const many = [];
  for (let i = 1; i <= 12; i++) {
    many.push({ _id: 'p' + i, date: `2026-11-${String(26 - Math.ceil(i / 2)).padStart(2, '0')}`, type: i % 2 ? 'single' : 'double', a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'], winner: 'a', sets: [{ a: 6, b: 4 }] });
  }
  const normMany = ID.normalizeMatches(many, players);
  const countItems = () => p.data.groups.reduce((s, g) => s + g.items.length, 0);
  p.setSource(normMany, players, 'u1', normMany);
  p.render();
  assert.deepStrictEqual([p.data.page, p.data.totalPages, p.data.totalCount, countItems()], [1, 3, 12, 5]);
  p.nextPage();
  assert.deepStrictEqual([p.data.page, countItems()], [2, 5]);
  p.nextPage();
  assert.deepStrictEqual([p.data.page, countItems()], [3, 2]);
  p.nextPage(); // 尾页不动
  assert.strictEqual(p.data.page, 3);
  p.prevPage();
  assert.deepStrictEqual([p.data.page, countItems()], [2, 5]);
  p.pickPage({ detail: { value: 2 } }); // 下标 2 → 第 3 页
  assert.strictEqual(p.data.page, 3);
  p.setFilter({ currentTarget: { dataset: { v: 'single' } } }); // 切筛选回到第 1 页（6 场单打 → 2 页）
  assert.deepStrictEqual([p.data.page, p.data.totalPages, p.data.totalCount, countItems()], [1, 2, 6, 5]);

  // 比赛卡标题行（2026-12-14）：去掉「单打 / 双打」胶囊与「单淘汰 · 」前缀；右边不放亮点标签，只放未读提醒
  p.setFilter({ currentTarget: { dataset: { v: 'all' } } });
  const rich = ID.normalizeMatches([
    { _id: 'r1', date: '2026-11-26', drawId: 'd1', drawTitle: '第2站 3.0组周赛', stage: '淘汰赛 · 半决赛', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'], winner: 'b', sets: [{ a: 0, b: 4 }], createdAt: 4 },
    { _id: 'r2', date: '2026-11-26', drawId: 'd1', drawTitle: '第2站 3.0组周赛', stage: 'A 组', type: 'single', a: ['小雨'], b: ['林晨'], aIds: ['u1'], bIds: ['u3'], winner: 'a', sets: [{ a: 4, b: 1 }], createdAt: 3 },
    { _id: 'r3', date: '2026-11-25', drawId: 'd1', drawTitle: '第2站 3.0组周赛', stage: 'A 组', type: 'single', a: ['小雨'], b: ['大维'], aIds: ['u1'], bIds: ['u4'], winner: 'a', sets: [{ a: 4, b: 1 }], createdAt: 2 },
    { _id: 'r4', date: '2026-11-24', drawId: 'd1', drawTitle: '第2站 3.0组周赛', stage: 'A 组', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'], winner: 'a', sets: [{ a: 4, b: 1 }], createdAt: 1 },
  ], players);
  p.setSource(rich, players, 'u1', rich);
  p.render();
  const topItem = p.data.groups[0].items.find((x) => x._id === 'r1');
  const grpItem = p.data.groups[0].items.find((x) => x._id === 'r2');
  assert.strictEqual(topItem.eventTitle, '第2站 3.0组周赛');
  assert.strictEqual(topItem.eventStage, '半决赛', '去掉冗余的「淘汰赛 · 」前缀');
  assert.strictEqual(grpItem.eventStage, 'A 组', '小组赛阶段照常保留');
  assert.deepStrictEqual(Array.from(topItem.eventStageParts), ['半决赛']); // 页面跑在隔离环境里，数组先换成本环境的再比
  assert.deepStrictEqual(Array.from(grpItem.eventStageParts), ['A 组']);
  assert.ok(/wx:for="\{\{item\.eventStageParts\}\}"[\s\S]*?class="mc-ev-dot"/.test(read('pages/index/index.wxml')), '轮次里的「·」拆开画，和活动名后面的分隔点一样淡');
  assert.ok(!('tags' in topItem) && !('tag' in topItem), '战绩卡不放亮点标签（连胜、抢七、爆冷…，2026-12-14 取消），也不再算');
  const idxXml = read('pages/index/index.wxml'), idxCss = read('pages/index/index.wxss');
  assert.ok(!/row-reverse/.test(idxCss), '右边那队的头像和名字同一个顺序（2026-12-27 倒着排，头像和名字对不上）');
  assert.ok(idxXml.indexOf('mc-type') < 0 && !/item\.tags?\b/.test(idxXml), '不放单双打胶囊，不放亮点标签');
  assert.ok(/wx:if="\{\{item\.alert\}\}" class="ui-tag mc-hl /.test(idxXml), '右边只在有未读提醒时放「新 / 比分有改动」');
  assert.ok(idxXml.indexOf('mc-dot') < 0 && !/\.mc-meta \{[^}]*background/.test(idxCss)
    && /\.mc-ev-s \{[^}]*font-weight:\s*600/.test(idxCss) && !/\.mc-ev-s \{[^}]*border/.test(idxCss), '方案 A：不铺顶带，活动名淡字 · 轮次紫色加粗字（不加框）');
});

test('录完比赛顺手记球拍时长（K.estimateMatchMins / K.liveRackets + pages/score）：仅有在役球拍且本人首次录分时弹出', async () => {
  assert.strictEqual(K.estimateMatchMins([{ a: 4, b: 2 }]), 25);
  assert.strictEqual(K.estimateMatchMins([{ a: 4, b: 3 }]), 30);
  assert.strictEqual(K.estimateMatchMins([{ a: 6, b: 4 }]), 45);
  assert.strictEqual(K.estimateMatchMins([{ a: 6, b: 4 }, { a: 6, b: 3 }]), 85);
  assert.strictEqual(K.estimateMatchMins([]), 60);
  const rks = [
    { id: 'r2', no: 2, brand: 'Head', model: 'Speed', status: 'active' },
    { id: 'r3', no: 3, brand: 'Babolat', model: 'Pure', status: 'retired' },
    { id: 'r1', no: 1, brand: 'Wilson', model: 'Blade', status: 'active' },
  ];
  const live = K.liveRackets(rks);
  assert.deepStrictEqual(live.map((x) => x.id), ['r1', 'r2'], '只含在役球拍并按编号升序');

  const savedLogs = [];
  const rkMock = {
    cachedList: () => ({ rackets: rks, logs: [] }),
    load: async () => ({ rackets: rks, logs: [] }),
    saveLog: async (id, rid, rec) => { savedLogs.push({ rid, rec }); return 'log1'; },
    refreshBadge: () => Promise.resolve(0),
  };
  // pages/score：非本人参赛或修改已有比分不弹；本人首次录分且有在役球拍才弹
  let scDef;
  const scFile = path.join(root, 'pkg-manage/score/score.js');
  const scReq = createRequire(scFile);
  let backs = 0;
  vm.runInNewContext(read('pkg-manage/score/score.js'), {
    require: (id) => {
      if (id === '../../utils/rackets') return rkMock;
      if (id === '../../utils/db') return {};
      if (id === '../../utils/cloud') return { call: async () => ({ ok: true }) };
      if (id === '../../utils/pick') return { reason: async () => '' };
      return scReq(id);
    },
    wx: { getStorageSync: () => '', showToast() {}, showModal() {}, navigateBack: () => { backs++; } },
    Page: (d) => { scDef = d; }, console, Date, setTimeout: (fn) => fn(),
  });
  const mkSc = () => Object.assign({}, scDef, {
    data: JSON.parse(JSON.stringify(scDef.data)),
    setData(o) { Object.assign(this.data, o); },
    drawId: 'd1', key: 'k1', d: {}, cfg: { setGames: 4, noAd: true, bestOf: 1 },
    f: { done: false, a: '我', b: '对手' }, res: { ok: true, sets: [{ a: 4, b: 2 }] },
  });
  const sOther = mkSc(); sOther.data.canEdit = true; sOther.inMatch = false;
  await sOther.submit();
  assert.strictEqual(sOther.data.rkOpen, false, '代别人录分不弹球拍时长');
  assert.strictEqual(backs, 1);
  const sSelf = mkSc(); sSelf.data.canEdit = true; sSelf.data.date = '2026-11-25'; sSelf.inMatch = true;
  await sSelf.submit();
  assert.strictEqual(sSelf.data.rkOpen, true);
  assert.strictEqual(sSelf.data.rkMin, '25');
  sSelf.skipRkLog();
  assert.strictEqual(sSelf.data.rkOpen, false);
  assert.strictEqual(backs, 2);
});

test('个人全部比赛页（pages/history）：单双打、胜负、日期多维筛选与每页 15 场翻页（没有「活动 / 日常比赛」分段）；亮点标签在轮次那一行', () => {
  const filename = path.join(root, 'pkg-manage/history/history.js');
  const req = createRequire(filename);
  let def;
  vm.runInNewContext(read('pkg-manage/history/history.js'), {
    require: (id) => (id === '../../utils/db' ? { cachedProfiles: () => ({}), cachedPlayersFull: () => [], cachedMatches: () => [] } : req(id)),
    wx: { setNavigationBarTitle() {}, getStorageSync: () => '' },
    Page: (d) => { def = d; }, console, Date,
  });
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } });
  const players = [
    { _openid: 'u1', uid: 'u1', name: '小雨', level: 3, shown: true },
    { _openid: 'u2', uid: 'u2', name: '阿哲', level: 3, shown: true },
    { _openid: 'u3', uid: 'u3', name: '林晨', level: 3, shown: true },
    { _openid: 'u4', uid: 'u4', name: '大维', level: 3, shown: true },
  ];
  const pf = {}; players.forEach((x) => { pf[x.uid] = x; });
  const raw = [];
  for (let i = 1; i <= 17; i++) {
    if (i > 7) { raw.push({ _id: 'h' + i, date: '2026-11-10', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'], winner: 'b', sets: [{ a: 3, b: 6 }] }); continue; }
    raw.push({
      _id: 'h' + i, date: i <= 2 ? '2026-11-25' : '2026-11-20',
      drawId: i <= 3 ? 'd1' : '', drawTitle: i <= 3 ? '周六约球' : '',
      type: i % 2 ? 'single' : 'double',
      a: i % 2 ? ['小雨'] : ['小雨', '林晨'], b: i % 2 ? ['阿哲'] : ['阿哲', '大维'],
      aIds: i % 2 ? ['u1'] : ['u1', 'u3'], bIds: i % 2 ? ['u2'] : ['u2', 'u4'],
      winner: i <= 5 ? 'a' : 'b', sets: [{ a: i <= 5 ? 6 : 3, b: i <= 5 ? 3 : 6 }],
    });
  }
  const ms = ID.normalizeMatches(raw, players);
  p.data.uid = 'u1';
  p.render(pf, players, ms);
  assert.deepStrictEqual([p.data.shown.length, p.data.page, p.data.totalPages, p.data.totalCount], [15, 1, 2, 17]);
  p.nextPage();
  assert.deepStrictEqual([p.data.page, p.data.shown.length], [2, 2]);
  // 筛双打 → 3 场，回第 1 页
  p.toggleType({ currentTarget: { dataset: { v: 'double' } } });
  assert.deepStrictEqual([p.data.page, p.data.totalCount, p.data.hasFilter], [1, 3, true]);
  // 叠加只看胜 → 2 场
  p.toggleRes({ currentTarget: { dataset: { v: 'win' } } });
  assert.deepStrictEqual([p.data.totalCount, p.data.fltWin, p.data.fltLose], [2, 2, 0]);
  // 按日期 2026-11-25 筛选 → 1 场（h2）
  p.onPickDate({ detail: { value: '2026-11-25' } });
  assert.strictEqual(p.data.totalCount, 1);
  // 重置筛选 → 回到全部 17 场
  p.resetFilters();
  assert.deepStrictEqual([p.data.totalCount, p.data.hasFilter, p.data.page], [17, false, 1]);
  // 页面：亮点标签在对手那一行（不另起一行），翻页条写「条记录」（弃权、轮空在列表里但不算场数）
  const wxml = read('pkg-manage/history/history.wxml');
  // 比赛都在活动里（日常比赛录入停用、旧记录已删，12-08）：界面上不再出现「日常比赛」标签和筛选
  const noComments = (t) => t.replace(/<!--[\s\S]*?-->|\/\/.*$/gm, '');
  ['pkg-manage/history/history.wxml', 'pkg-manage/history/history.js', 'pages/index/index.wxml', 'pages/index/index.js', 'pkg-manage/match/match.wxml', 'pkg-manage/match/match.js',
    'pkg-manage/components/match-social/match-social.wxml', 'components/player-home/player-home.wxml', 'utils/player.js'].forEach((f) => {
    assert.ok(!/日常比赛|'daily'|st\.daily/.test(noComments(read(f))), f);
  });
  assert.ok(!/bindtap="setFilter"/.test(wxml));
  // 全部比赛、球员主页的近期比赛和交手记录（2026-12-27 改版）：活动名只在一组的第一场上面写一次，标签在轮次 / 搭档那行后面，最多 2 个
  for (const f of ['pkg-manage/history/history.wxml', 'components/player-home/player-home.wxml']) {
    const x = read(f), n = f.indexOf('history') >= 0 ? 1 : 2;
    assert.strictEqual((x.match(/<view wx:if="\{\{item\.head\}\}" class="mr-hd">/g) || []).length, n, f);
    assert.strictEqual((x.match(/<text wx:if="\{\{item\.sub\}\}" class="mr-st">\{\{item\.sub\}\}<\/text>\s*<text wx:for="\{\{item\.tags\}\}"[^>]*class="mr-tag"/g) || []).length, n, f);
    // 2026-12-28 改版：活动名放浅底条，不写「vs」，比分大数字靠右
    assert.ok(!/mr-vs|>vs</.test(x), f);
    assert.strictEqual((x.match(/class="mr-sc num /g) || []).length, n, f);
    const css = read(f.replace('.wxml', '.wxss'));
    assert.ok(/\.mr-hd \{[^}]*background: #F6F6FB/.test(css) && /\.mr-sc \{[^}]*text-align: right/.test(css), f);
    // 打几盘的长比分小一档，标签放不下就截住、不盖到比分上
    assert.strictEqual((x.match(/item\.score\.length > 5 \? 'long' : ''/g) || []).length, n, f);
    assert.ok(/\.mr-sc\.long \{ font-size: 28rpx; \}/.test(css) && /\.mr-sub \{[^}]*overflow: hidden/.test(css), f);
  }
  const mk = (id, drawId, stage, mate) => PV.matchRow({ _id: id, date: '2026-12-26', drawId, drawTitle: '圣诞赛', stage, a: mate ? ['我', mate] : ['我'], b: ['甲'], winner: 'a', sets: [{ a: 4, b: 1 }] }, 'x', '我', {});
  const heads = PV.inlineTags([mk('1', 'd1', '单淘汰 · 最后一轮 · 双打', '乙'), mk('2', 'd1', '单淘汰 · 4 强 · 单打'), mk('3', 'd2', 'A 组 · 第 2 轮')]);
  assert.deepStrictEqual(heads.map((r) => [r.head, r.event, r.sub]), [[true, '圣诞赛', '决赛 · 搭档 乙'], [false, '圣诞赛', '半决赛'], [true, '圣诞赛', 'A 组 第 2 轮']]);
  const five = [{ tags: [1, 2, 3, 4, 5] }, { tags: [1] }];
  assert.deepStrictEqual(PV.inlineTags(five).map((r) => r.tags.length), [2, 1]);
  assert.strictEqual(five[0].tags.length, 5, '不改共享数据');
  // 只打一盘的抢七：小分挪进「抢七」标签，标签多了也留着；没有标签的、打几盘的照旧写在比分里
  const T = (k, t) => ({ k, t, cls: '' }), tb = T('tb', '抢七');
  const tbRows = [{ score: '7-6(7-5)', tags: [tb] }, { score: '6-7(5-7)', tags: [T('upset', '爆冷'), T('stop', '终结 4 连胜'), tb] }, { score: '3-4(1-7)', tags: [] }, { score: '7-6(7-5) 4-2', tags: [tb] }, { score: '', tags: [] }];
  assert.deepStrictEqual(PV.inlineTags(tbRows).map((r) => [r.score, r.tags.map((t) => t.t).join()]),
    [['7-6', '抢七 7-5'], ['6-7', '爆冷,抢七 5-7'], ['3-4(1-7)', ''], ['7-6(7-5) 4-2', '抢七'], ['', '']]);
  assert.strictEqual(tb.t, '抢七', '标签是共享数据，不能改');
  assert.ok(/共 \{\{totalCount\}\} 条记录/.test(wxml) && !/\{\{totalCount\}\} 场/.test(wxml));
});

test('年度球场战报与纯本机海报绘制（PV.annualView + utils/poster.js）：客观汇总年度战绩（战报页、战报图不显示年度装备），Canvas 2D 零报错绘制', () => {
  const Poster = require('../pkg-tools/utils/poster');
  const players = [
    { _openid: 'u1', uid: 'u1', name: '小雨', level: 3.5, shown: true },
    { _openid: 'u2', uid: 'u2', name: '阿哲', level: 3.0, shown: true },
  ];
  const pf = {}; players.forEach((x) => { pf[x.uid] = x; });
  const raw = [];
  for (let i = 1; i <= 5; i++) {
    raw.push({
      _id: 'y' + i, date: `2026-11-0${i}`, type: 'single',
      a: ['小雨'], b: ['阿哲'], aIds: ['u1'], bIds: ['u2'],
      winner: i <= 4 ? 'a' : 'b', sets: [{ a: i <= 4 ? 6 : 4, b: i <= 4 ? 3 : 6 }],
    });
  }
  const ms = ID.normalizeMatches(raw, players);
  const v = PV.playerView(pf, players, ms, 'u1');
  const rkStats = K.yearlyStats(
    [{ id: 'r1', no: 1, brand: 'Wilson', model: 'Blade', status: 'active' }],
    [{ id: 'l1', racketId: 'r1', kind: 'string', date: '2026-11-01', cost: 120, brand: 'Luxilon', model: 'Alu' },
      { id: 'l2', racketId: 'r1', kind: 'play', date: '2026-11-02', minutes: 90 }],
    '2026-11-25',
  );
  const ann = PV.annualView(v, ms, 'u1', '小雨', '2026', rkStats);
  assert.deepStrictEqual([ann.year, ann.played, ann.win, ann.lose, ann.rate, ann.days, ann.bestStreak], ['2026', 5, 4, 1, '80%', 5, 4]);
  assert.strictEqual(ann.mostOpp.name, '阿哲');

  // 模拟 Canvas 2D context 走完整个海报绘制流程（含五维雷达、装备条、无头像回退首字圆 & 有真实头像居中裁圆）
  const texts = [], draws = [];
  const noop = () => {};
  const ctx = {
    createLinearGradient: () => ({ addColorStop: noop }),
    fillRect: noop, strokeRect: noop, clearRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop,
    fill: noop, stroke: noop, save: noop, restore: noop, clip: noop, setLineDash: noop,
    measureText: (s) => ({ width: String(s || '').length * 16 }),
    fillText: (s) => texts.push(String(s || '')),
    drawImage: (...args) => draws.push(args),
  };
  Poster.paint(ctx, ann, '2026-11-25');
  assert.ok(texts.some((t) => /LULU 网球/.test(t)));
  assert.ok(texts.some((t) => /2026 年度球场战报/.test(t)));
  assert.ok(texts.some((t) => /五维球风/.test(t)));
  assert.ok(!texts.some((t) => /年度装备|¥120/.test(t)), '战报图不画年度装备（2026-12-03 用户要求）');
  assert.ok(!texts.some((t) => /用户画像|赛事/.test(t)));
  assert.strictEqual(draws.length, 0, '无真实头像时不调 drawImage，显示首字圆');
  assert.ok(texts.includes('小'), '无真实头像时绘制首字圆');
  const rp = require('fs').readFileSync(require('path').join(__dirname, '..', 'pkg-tools/report/report.wxml'), 'utf8') + require('fs').readFileSync(require('path').join(__dirname, '..', 'pkg-tools/report/report.js'), 'utf8');
  assert.ok(!/年度装备|yearlyStats|utils\/rackets/.test(rp.replace(/\/\/.*$/gm, '')), '战报页不读球拍、不显示年度装备');

  texts.length = 0;
  const fakeImg = { width: 400, height: 200 };
  Poster.paint(ctx, ann, '2026-11-25', fakeImg);
  assert.strictEqual(draws.length, 1, '有真实头像时调用 drawImage');
  assert.deepStrictEqual(draws[0].slice(1, 5), [100, 0, 200, 200], '非正方形照片居中裁成正方形');
  assert.ok(!texts.includes('小'), '有真实头像时不叠加首字');
  // 页面合规：pages/report 仍禁用分享，无动态 <image src="{{...}}">，使用 canvas id="poster-cv"
  const rptXml = read('pkg-tools/report/report.wxml');
  assert.ok(/id="poster-cv"/.test(rptXml) && /生成战报图/.test(rptXml));
  // 紫卡铺内置场地图（2026-12-28），除此之外没有图片；年度 4 项不套半透明框
  assert.strictEqual((rptXml.match(/<image\b[^>]*>/g) || []).join(), '<image class="bg-img" src="/images/bg-card.jpg" mode="aspectFill" />');
  assert.ok(/\.h-stats \{ display: flex;[^}]*border-top[^}]*\}/.test(read('pkg-tools/report/report.wxss')) && !/\.h-stats \{[^}]*background/.test(read('pkg-tools/report/report.wxss')));
  assert.ok(!/自动汇总|仅供球友参考|rad-note/.test(rptXml + read('pkg-tools/report/report.wxss')), '球风雷达下面不放得分来源说明（2026-12-03 用户要求删掉）');
});

test('年度战报只算当年：抢七写「N 胜 N 负」不出现 undefined；最佳拍档、抢七不混进往年的；对手赛前弃权那天不算出勤，和热力图对得上', () => {
  const Poster = require('../pkg-tools/utils/poster');
  const players = ['我', '新搭档', '老搭档', '甲', '乙'].map((name, i) => ({ _openid: 'u' + i, uid: 'u' + i, name, level: 3, shown: true }));
  const pf = {}; players.forEach((x) => { pf[x.uid] = x; });
  const id = (n) => players.find((x) => x.name === n).uid;
  const g = (_id, date, mate, winner, set, extra) => {
    const a = mate ? ['我', mate] : ['我'], b = mate ? ['甲', '乙'] : ['甲'];
    return Object.assign({ _id, date, type: mate ? 'double' : 'single', a, b, aIds: a.map(id), bIds: b.map(id), winner, sets: set ? [set] : [] }, extra);
  };
  const tbWin = { a: 4, b: 3, tbA: 7, tbB: 5 }, tbLose = { a: 3, b: 4, tbA: 2, tbB: 7 };
  const lastYear = [1, 2, 3, 4].map((i) => g('p' + i, `2025-06-0${i}`, '老搭档', 'a', tbWin));
  const view = (raw, year) => {
    const ms = ID.normalizeMatches(raw, players);
    return [PV.annualView(PV.playerView(pf, players, ms, 'u0'), ms, 'u0', '我', year, null), ms];
  };
  const texts = [];
  const noop = () => {};
  const ctx = {
    createLinearGradient: () => ({ addColorStop: noop }), fillRect: noop, strokeRect: noop, clearRect: noop, beginPath: noop, closePath: noop,
    moveTo: noop, lineTo: noop, arc: noop, arcTo: noop, fill: noop, stroke: noop, save: noop, restore: noop, clip: noop, setLineDash: noop,
    measureText: (s) => ({ width: String(s || '').length * 16 }), fillText: (s) => texts.push(String(s)), drawImage: noop,
  };

  const [ann, ms] = view(lastYear.concat([
    g('n1', '2026-03-01', '新搭档', 'a', tbWin), g('n2', '2026-03-02', '新搭档', 'a', tbWin), g('n3', '2026-03-03', '新搭档', 'b', tbLose),
    g('n4', '2026-03-09', '', 'a', null, { outcome: 'walkover' }), // 对手赛前弃权，没上场
  ]), '2026');
  assert.deepStrictEqual([ann.tbRate, ann.tbSub, ann.bestMate && ann.bestMate.name], ['67%', '2 胜 1 负', '新搭档']);
  assert.deepStrictEqual([ann.played, ann.days, ann.bestMonth], [3, 3, '3月 · 3 场']);
  const hm = PV.heatmapView(ms, 'u0', '我', '2026-12-23');
  assert.deepStrictEqual([ann.days, ann.bestMonth], [hm.days, hm.bestMonth], '和同一页的热力图一致');
  Poster.paint(ctx, ann, '2026-12-23');
  assert.ok(texts.includes('2 胜 1 负'));
  assert.ok(!texts.some((t) => /undefined|NaN/.test(t)), texts.filter((t) => /undefined|NaN/.test(t)).join());

  // 今年没打抢七、没和谁搭满 3 场：不拿去年的顶上
  const [none] = view(lastYear.concat([g('n1', '2026-03-01', '', 'a', { a: 4, b: 1 })]), '2026');
  assert.deepStrictEqual([none.played, none.tbRate, none.tbSub, none.bestMate], [1, '', '', null]);
  // 今年只打了一场，但打了抢七：照样算
  assert.strictEqual(view(lastYear.concat([g('n1', '2026-03-01', '', 'b', tbLose)]), '2026')[0].tbSub, '0 胜 1 负');
});

test('录分页 · 记录中途退赛：只填了一边局分不提交、提示补上，不当 0 存；没赢局明确填 0 照常；整盘没填的跳过', async () => {
  let def; const sent = [], toasts = [];
  const file = path.join(root, 'pkg-manage/score/score.js'), req = createRequire(file);
  vm.runInNewContext(read('pkg-manage/score/score.js'), {
    require: (id) => (id === '../../utils/cloud' ? { call: async (a, d) => { sent.push(JSON.parse(JSON.stringify(d.sets))); return {}; } } : req(id)),
    wx: { showToast: (o) => toasts.push(o.title), showModal: (o) => { throw new Error(o.content); }, getStorageSync: () => '' },
    Page: (d) => { def = d; }, console, Date, setTimeout: () => 0,
  });
  const go = async (sets) => {
    const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); }, drawId: 'd1', key: '0-0', seenOf: () => null, backLater() {} });
    p.data.retire = { side: 'a', name: '甲', sets, reason: require('../utils/event').REASONS.withdraw[0] };
    sent.length = toasts.length = 0;
    await p.retireSubmit();
  };
  await go([{ a: '3', b: '' }]);
  assert.deepStrictEqual([sent.length, toasts], [0, ['第 1 盘两边都要填，没赢局就填 0']]);
  await go([{ a: '4', b: '2' }, { a: '', b: '1' }]);
  assert.deepStrictEqual([sent.length, toasts], [0, ['第 2 盘两边都要填，没赢局就填 0']]);
  await go([{ a: '', b: '' }]);
  assert.deepStrictEqual([sent.length, toasts], [0, ['请填写实际已打的局分']]);
  await go([{ a: '3', b: '0' }, { a: '', b: '' }]);
  assert.deepStrictEqual(sent, [[{ a: 3, b: 0 }]]);
});

test('年度战报图排版：没解锁球风不画「解锁」胶囊、头像名字等级整体下移；「待定级」用小号字；胜负写「3 胜 2 负」，常打对手不写交手场数；雷达分数和标签同一行', () => {
  const Poster = require('../pkg-tools/utils/poster');
  const drawn = [];
  const noop = () => {};
  const ctx = {
    font: '', fillStyle: '', strokeStyle: '', textAlign: 'left', textBaseline: 'alphabetic', lineWidth: 1,
    createLinearGradient: () => ({ addColorStop: noop }),
    fillRect: noop, strokeRect: noop, clearRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop,
    fill: noop, stroke: noop, save: noop, restore: noop, clip: noop, setLineDash: noop,
    measureText: (s) => ({ width: String(s || '').length * 16 }),
    fillText: (s, x, y) => drawn.push({ t: String(s || ''), font: ctx.font, x, y }),
    drawImage: noop,
  };
  const at = (t) => drawn.find((d) => d.t === t);
  const base = { year: '2026', name: '小雨', initial: '小', color: '#A3A3CB', tier: '初级球员', rate: '100%', days: 1, gamesWon: 6, gamesLost: 3, bestStreak: 1, bestMonth: '11月 · 1 场' };

  // 没解锁球风、还没比赛等级
  Poster.paint(ctx, Object.assign({}, base, { level: '待定级', played: 1, win: 1, lose: 0, style: PV.styleView([], 'u1') }), '2026-12-03');
  assert.ok(!drawn.some((d) => /解锁/.test(d.t)), '没解锁不画「正式完赛 N/5 场解锁球风」胶囊（下面五维球风卡写了已打几场）');
  assert.ok(/\b44px/.test(at('待定级').font) && !/DIN/.test(at('待定级').font), '「待定级」是文字，用小号字（原来按字数判断，3 个字被画成大数字）');
  assert.ok(at('1 胜 0 负'), '年度亮点的胜负带空格');
  const lockedY = at('小雨').y;

  // 解锁球风、有比赛等级、有常打对手
  drawn.length = 0;
  const axes = [['局分压制', 87], ['关键分', 64], ['硬仗韧性', 71], ['稳定发挥', 58], ['出勤活跃', 80]].map(([l, v]) => ({ l, v }));
  Poster.paint(ctx, Object.assign({}, base, {
    level: '2.5', played: 5, win: 3, lose: 2, tbRate: '50%', tbSub: '1 胜 1 负',
    mostOpp: { key: 'u2', name: '阿哲', count: 5, win: 3, lose: 2 },
    style: { unlocked: true, played: 5, need: 5, axes, tags: ['底线稳健'] },
  }), '2026-12-03');
  assert.ok(/\b104px/.test(at('2.5').font) && /DIN Alternate/.test(at('2.5').font), '数字等级用大号 DIN（和页面 .num 同一套）');
  assert.ok(at('底线稳健'), '解锁后画球风标签');
  assert.strictEqual(lockedY - at('小雨').y, 26, '没有标签那一行时头像、名字、等级下移 26，在页眉和球网之间居中');

  // 整张铺淡紫硬地纹理（第一笔就是纹理，铺满 750×1220）；纹理没读到用品牌渐变兜底，不画图
  const calls = [];
  const ctx2 = Object.assign({}, ctx, { drawImage: (...args) => calls.push(args), fillText: noop });
  Poster.paint(ctx2, Object.assign({}, base, { level: '2.5', style: PV.styleView([], 'u1') }), '2026-12-03', null, { width: 1000, height: 761 });
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0].slice(5), [0, 0, Poster.W, Poster.H], '纹理铺满整张图');
  const src = read('pkg-tools/utils/poster.js');
  assert.ok(/COURT_SRC = '\/images\/bg-card\.jpg'/.test(src) && /loadImage\(canvas, COURT_SRC\)/.test(src), '纹理用主包里的 bg-card.jpg，和头像一起加载');
  assert.ok(/NET_SRC = '\/images\/bg-mine\.jpg'/.test(src) && /loadImage\(canvas, NET_SRC\)/.test(src), '头部球网用主包里的 bg-mine.jpg，和头像一起加载');
  // 有球网图：先铺纹理再画球网，球网只画在头部（裁到网下沿）
  const calls2 = [];
  const ctx3 = Object.assign({}, ctx, { drawImage: (...args) => calls2.push(args), fillText: noop, rect: noop, clip: noop, save: noop, restore: noop });
  Poster.paint(ctx3, Object.assign({}, base, { level: '2.5', style: PV.styleView([], 'u1') }), '2026-12-03', null, { width: 1000, height: 761 }, { width: 1000, height: 561 });
  assert.strictEqual(calls2.length, 2);
  assert.ok(Math.abs(calls2[1][6] + 0.8 * 500 - 312) < 1, '网带上沿落在 y=312');
  assert.ok(!/fillStyle = '#FFFFFF';\s*ctx\.fill\(\)/.test(src), '不再画白色卡片（2026-12-03 用户嫌白底不好看）');
  assert.strictEqual(drawn.filter((d) => d.t === '3 胜 2 负').length, 2, '年度亮点右上角和常打对手都写「3 胜 2 负」');
  assert.ok(!drawn.some((d) => /交手|\d胜/.test(d.t)), '常打对手不写「交手 N 场」（格子放不下），胜负数字和字之间有空格');
  assert.ok(Math.abs(at('87').y - at('局分压制').y) <= 2, '雷达分数写在标签同一行（写在下面会压到雷达尖、贴着卡片底边；DIN 数字往下对 1 像素）');
});

test('对阵长图清晰度：完整版（带组内对阵）不因为图长就压到 1 倍；太长才往下压，单边不超过 8192、总像素不超过 1600 万（2026-12-05 完整版糊）', () => {
  const P = require('../pkg-tools/utils/draw-poster');
  const D = require('../utils/draw');
  const ns = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4'];
  const d = { _id: 'x', title: '周赛', mode: 'groups_ko', groupCount: 3, advance: 2, type: 'single', status: 'drawn', date: '2026-12-06', entrants: ns, groups: D.makeGroups(ns, [], 3) };
  const full = P.measureHeight(P.buildModel(d, [], {})), compact = P.measureHeight(P.buildModel(d, [], { compact: true }));
  assert.ok(full > 3000, '完整版比精简版长很多：' + full);
  assert.strictEqual(P.dprOf(full, 8192), P.dprOf(compact, 8192), '完整版和精简版一样清楚');
  assert.strictEqual(P.dprOf(full, 8192), 2, '2 倍：宽 1500，全屏预览放大也清楚');
  for (const H of [3000, 6000, 9000, 20000]) {
    const r = P.dprOf(H, 8192);
    assert.ok(r <= 2 && H * r <= 8192 + 1e-6 && P.W * r * H * r <= 16000000 + 1, `H=${H} dpr=${r}`);
  }
  assert.ok(P.dprOf(9000, 3840) < P.dprOf(9000, 8192), '导出失败时退回的保守上限更小');
});

test('活动高清对阵 / 战果长图（utils/draw-poster.js + pkg-tools/draw-poster）：支持单淘汰、循环＋淘汰（完整/精简）、四人轮换，Canvas 2D 零报错绘制与相册保存', async () => {
  const DP = require('../pkg-tools/utils/draw-poster');
  const makeCtx = () => {
    const texts = [], badFills = [];
    const noop = () => {};
    let curFill = '';
    const ctx = {
      get fillStyle() { return curFill; },
      set fillStyle(v) { if (typeof v === 'string' && /gradient/i.test(v)) badFills.push(v); curFill = v; },
      createLinearGradient: () => ({ addColorStop: noop }),
      fillRect: noop, strokeRect: noop, clearRect: noop,
      beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop,
      fill: noop, stroke: noop, save: noop, restore: noop, clip: noop,
      setTransform: noop, scale: noop,
      measureText: (s) => ({ width: String(s || '').length * 14 }),
      fillText: (s) => texts.push(String(s || '')),
    };
    return { ctx, texts, badFills };
  };

  // 1. 单淘汰（4 签已出冠军）：含时间场地、抢七比分、冠亚军横幅
  const dKo = {
    _id: 'd-ko', title: '周六单淘汰', mode: 'bracket', size: 4, type: 'single',
    date: '2026-11-28', startTime: '19:00', venue: '3 号场',
    place: { name: '中央球场', address: '网球路 1 号' },
    entrants: ['小雨', '阿哲', '林晨', '大维'],
    lines: [{ name: '小雨' }, { name: '阿哲' }, { name: '林晨' }, { name: '大维' }],
    cup: { kind: 'weekly', pointGroup: 'open', scoreVersion: 2 },
    slots: { '1-0': { date: '2026-11-28', time: '20:30', court: '1 号场' } },
  };
  const mKo = [
    { _id: 'm1', drawId: 'd-ko', drawKey: '0-0', ea: '小雨', eb: '阿哲', winner: 'a', sets: [{ a: 3, b: 1 }], outcome: 'retired' },
    { _id: 'm2', drawId: 'd-ko', drawKey: '0-1', ea: '林晨', eb: '大维', winner: 'a', sets: [{ a: 4, b: 3, tbA: 7, tbB: 5 }] },
    { _id: 'm3', drawId: 'd-ko', drawKey: '1-0', ea: '小雨', eb: '林晨', winner: 'a', sets: [{ a: 4, b: 1 }] },
  ];
  const modKo = DP.buildModel(dKo, mKo);
  assert.deepStrictEqual([modKo.statusText, modKo.statusLime, modKo.champion, modKo.runnerUp], ['最终战果', true, '小雨', '林晨']);
  const c1 = makeCtx();
  const hKo = DP.paint(c1.ctx, modKo, '2026-11-28');
  assert.ok(hKo >= 760);
  assert.ok(c1.texts.includes('LULU 网球') && c1.texts.includes('周六单淘汰') && c1.texts.includes('冠军') && c1.texts.includes('退赛') && c1.texts.some((t) => /亚军：林晨/.test(t)));
  assert.deepStrictEqual(c1.badFills, [], 'Canvas fillStyle 不能传 CSS linear-gradient 字符串（否则头像圆会变黑）');
  assert.ok(!c1.texts.some((t) => /出线|赛事|参赛|种子/.test(t)), '海报文本不含任何赛事禁词');

  // 2. 循环＋淘汰（2 组 × 3 人）：完整版含组内对阵，精简版只含积分榜与单淘汰，高度明显缩短
  const dGk = {
    _id: 'd-gk', title: '周日循环冲冠', mode: 'groups_ko', groupCount: 2, advance: 2, type: 'single',
    date: '2026-11-29', entrants: ['甲', '乙', '丙', '丁', '戊', '己'],
    groups: [
      { name: 'A 组', members: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] },
      { name: 'B 组', members: [{ name: '丁' }, { name: '戊' }, { name: '己' }] },
    ],
  };
  const fullModel = DP.buildModel(dGk, [], { compact: false });
  const compModel = DP.buildModel(dGk, [], { compact: true });
  assert.strictEqual(fullModel.hasGroups, true);
  assert.strictEqual(fullModel.groups[0].fixtures.length, 3);
  assert.strictEqual(compModel.groups[0].fixtures.length, 0);
  assert.ok(DP.measureHeight(fullModel) > DP.measureHeight(compModel) + 150, '精简版高度显著低于完整版');
  const c2 = makeCtx();
  DP.paint(c2.ctx, fullModel, '2026-11-29');
  assert.ok(c2.texts.includes('A 组') && c2.texts.includes('B 组') && c2.texts.includes('淘汰赛阶段'));

  // 3. 四人轮换双打
  const dRot = {
    _id: 'd-rot', title: '晚间四人轮换', mode: 'rotation', type: 'double',
    date: '2026-11-29', entrants: ['甲', '乙', '丙', '丁'],
    teams: { '甲 / 乙': ['甲', '乙'], '丙 / 丁': ['丙', '丁'], '甲 / 丙': ['甲', '丙'], '乙 / 丁': ['乙', '丁'], '甲 / 丁': ['甲', '丁'], '乙 / 丙': ['乙', '丙'] },
  };
  const modRot = DP.buildModel(dRot, []);
  assert.strictEqual(modRot.rotRounds.length, 3);
  const c3 = makeCtx();
  DP.paint(c3.ctx, modRot, '2026-11-29');
  assert.ok(c3.texts.includes('本场球友') && c3.texts.includes('第 1 轮') && c3.texts.includes('第 3 轮'));

  // 4. 页面配置、入口和端到端仿真（本机缓存即出图 → 切换精简版 → 保存相册）
  const appCfg = JSON.parse(read('app.json'));
  const toolsPkg = appCfg.subpackages.find((s) => s.root === 'pkg-tools');
  assert.ok(toolsPkg && toolsPkg.pages.includes('draw-poster/draw-poster'), '对阵图页注册在 pkg-tools 分包');
  const dpCfg = JSON.parse(read('pkg-tools/draw-poster/draw-poster.json'));
  assert.deepStrictEqual([dpCfg.enableShareAppMessage, dpCfg.enableShareTimeline], [false, false]);
  const dpXml = read('pkg-tools/draw-poster/draw-poster.wxml');
  assert.ok(/id="dp-cv-0"/.test(dpXml) && /id="dp-cv-1"/.test(dpXml) && !/<image\b[^>]*\{\{/.test(dpXml), '两块画布轮流用，没有动态图片');
  assert.ok(!/fading|dp-cv-wrap/.test(dpXml), '切换不淡出淡入');
  const dpCss = read('pkg-tools/draw-poster/draw-poster.wxss'), dpJs = read('pkg-tools/draw-poster/draw-poster.js');
  assert.ok(!/\.dp-cv\.back \{[^}]*opacity/.test(dpCss), '下面那块不设透明（真机上透明画布换上来会空白一帧）');
  assert.ok(/this\.posterPath = out\.filePath;\s*swap\(\);/.test(dpJs) && /const painted = \(\) => \{ paintedOk = true; \};/.test(dpJs), '导出完再换上来（2026-12-04 真机切精简版闪一下）');
  // 打开时先画缓存、云端读完再画一次：重画时不能盖「生成中」遮罩（真机上一进页面白闪两下），旧图留到新图画好
  assert.ok(!/wx:if="\{\{busy\}\}"/.test(dpXml) && !/正在排版/.test(dpXml), '对阵图页不盖生成中遮罩');
  assert.ok(/bindtap="openPoster"/.test(read('pages/draw-view/draw-view.wxml')));

  const savedPaths = [];
  const selected = [];
  const cMock = makeCtx().ctx;
  const fakeCanvas = { width: 0, height: 0, getContext: () => cMock };
  const mockWx = {
    hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {}, showModal() {},
    nextTick: (fn) => fn(),
    createSelectorQuery: () => ({
      in() { return this; },
      select(id) { selected.push(id); return this; },
      fields() { return this; },
      exec(cb) { cb([{ node: fakeCanvas }]); },
    }),
    canvasToTempFilePath: (o) => o.success({ tempFilePath: '/tmp/draw-poster.jpg' }),
    saveImageToPhotosAlbum: (o) => { savedPaths.push(o.filePath); o.success(); },
  };
  const prevWx = global.wx;
  global.wx = mockWx;
  const timers = new Map();
  let timerId = 0;
  try {
    let dpDef;
    const dpFile = path.join(root, 'pkg-tools/draw-poster/draw-poster.js');
    const dpReq = createRequire(dpFile);
    vm.runInNewContext(read('pkg-tools/draw-poster/draw-poster.js'), {
      require: (id) => (id === '../../utils/db' ? {
        peekDrawDetail: () => ({ draw: dGk }),
        cachedDraws: () => [dGk],
        cachedMatches: () => [],
        fetchDrawDetail: async () => ({ draw: dGk }),
        matchesShared: async () => [],
      } : dpReq(id)),
      wx: mockWx,
      Page: (d) => { dpDef = d; }, console, Date,
      setTimeout: (fn) => { timers.set(++timerId, fn); return timerId; }, clearTimeout: (id) => timers.delete(id),
    });
    const dp = Object.assign({}, dpDef, {
      data: JSON.parse(JSON.stringify(dpDef.data)),
      setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); },
    });
    dp.onLoad({ id: 'd-gk' });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(dp.data.ready, true);
    assert.strictEqual(dp.data.hasGroups, true);
    assert.strictEqual(dp.data.canSave, true);
    const fullCvH = dp.data.cvH;
    const front0 = dp.data.front;
    assert.strictEqual(dp.data.cvHs[front0], fullCvH, '卡片高度跟着显示着的那块画布');
    assert.strictEqual(selected[selected.length - 1], '#dp-cv-' + front0, '画在下面那块、画好换上来');
    // 切换完整版 / 精简版（双缓冲，完全不闪）：新版画在下面那块，画好之前上面照常显示旧版、卡片高度不变、按钮不变灰
    selected.length = 0;
    dp.setMode({ currentTarget: { dataset: { v: 'compact' } } });
    assert.strictEqual(dp.data.mode, 'compact');
    assert.deepStrictEqual([dp.data.front, dp.data.cvH, dp.data.canSave], [front0, fullCvH, true], '画好之前旧版留在上面、高度不变、按钮不变灰');
    assert.ok(dp.data.cvHs[1 - front0] < fullCvH, '下面那块先换成精简版的高度');
    assert.deepStrictEqual(selected, ['#dp-cv-' + (1 - front0)]);
    dp.savePoster();
    assert.deepStrictEqual(savedPaths, [], '新版还没画好：旧版那张不能当新版存');
    // 还没画好又点回完整版、再点精简版：前两次作废，只换上最后一次画的
    dp.setMode({ currentTarget: { dataset: { v: 'full' } } });
    dp.setMode({ currentTarget: { dataset: { v: 'compact' } } });
    assert.strictEqual(dp.data.front, front0, '作废的那几次画完也不换上来');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(dp.data.mode, 'compact');
    assert.strictEqual(dp.data.front, 1 - front0, '画好后两块对调');
    assert.ok(dp.data.cvH < fullCvH && dp.data.cvH === dp.data.cvHs[dp.data.front], '换上来的同时卡片换成精简版高度');
    assert.strictEqual(dp.data.canSave, true);
    assert.strictEqual(timers.size, 0, '不靠计时器');
    dp.savePoster();
    assert.deepStrictEqual(savedPaths, ['/tmp/draw-poster.jpg']);
  } finally {
    if (prevWx === undefined) delete global.wx;
    else global.wx = prevWx;
  }
});

test('外传名字（pkg-tools/utils/mask.js）：存相册的图、复制的文字里没同意公开展示的写「球友」，本人照常、认不出账号的也写「球友」、几位时编号', () => {
  const Mask = require('../pkg-tools/utils/mask');
  const DP = require('../pkg-tools/utils/draw-poster');
  const profiles = { u1: { shown: true, shownVer: 2 }, u2: { shown: false }, u3: {}, me: { shown: false } };
  // 1. 基本规则：同意的露名字；没同意 / 没选 / 没账号的写球友；本人没开也照常；只有一位时不编号
  const one = Mask.masker([{ id: 'a', uid: 'u1', name: '小雨' }, { id: 'b', uid: 'u2', name: '阿哲' }, { id: 'c', uid: 'me', name: '我自己' }], profiles, 'me');
  assert.deepStrictEqual([one('a'), one('b'), one('c'), one('不在名单')], ['小雨', '球友', '我自己', '球友']);
  const many = Mask.masker([{ id: 'b', uid: 'u2', name: '阿哲' }, { id: 'x', uid: '', name: '老名字' }, { id: 'd', uid: 'u3', name: '林晨' }, { id: 'b', uid: 'u2', name: '阿哲' }], profiles, 'me');
  assert.deepStrictEqual([many('b'), many('x'), many('d')], ['球友1', '球友2', '球友3'], '同一人只编一次号，按出现顺序');
  assert.strictEqual(Mask.masker([{ id: 'a', uid: 'u1', name: '小雨' }], null, '')('a'), '球友', '资料没读到：按没同意处理');
  // 只同意过旧版说明（没有 shownVer 或 1）：小程序里照常展示，但存出去的图、复制的文字里写「球友」
  const v1 = Mask.masker([{ id: 'a', uid: 'u1', name: '小雨' }, { id: 'b', uid: 'u2', name: '阿哲' }], { u1: { shown: true }, u2: { shown: true, shownVer: 1 } }, 'me');
  assert.deepStrictEqual([v1('a'), v1('b')], ['球友1', '球友2']);
  // 露名字的人真名恰好叫「球友」「球友1」：编号避开，不会出现两个一样的
  const clash = Mask.masker([{ id: 'a', uid: 'u1', name: '球友1' }, { id: 'b', uid: 'u2', name: 'x' }, { id: 'c', uid: 'u3', name: 'y' }], { u1: { shown: true, shownVer: 2 } }, 'me');
  assert.deepStrictEqual([clash('a'), clash('b'), clash('c')], ['球友1', '球友2', '球友3']);
  const lone = Mask.masker([{ id: 'a', uid: 'u1', name: '球友' }, { id: 'b', uid: 'u2', name: 'x' }], { u1: { shown: true, shownVer: 2 } }, 'me');
  assert.deepStrictEqual([lone('a'), lone('b')], ['球友', '球友1']);

  // 2. 对阵 / 战果长图：冠军、亚军、名单、单淘汰各场都换掉，本人照常
  const dKo = {
    _id: 'd-mk', title: '周六单淘汰', mode: 'bracket', size: 4, type: 'single', date: '2026-11-28',
    entrants: ['小雨', '阿哲', '林晨', '我自己'],
    lines: [{ name: '小雨' }, { name: '阿哲' }, { name: '林晨' }, { name: '我自己' }],
    uidOf: { 小雨: 'u1', 阿哲: 'u2', 林晨: 'u3', 我自己: 'me' },
  };
  const mKo = [
    { _id: 'm1', drawId: 'd-mk', drawKey: '0-0', ea: '小雨', eb: '阿哲', winner: 'b', sets: [{ a: 1, b: 4 }] },
    { _id: 'm2', drawId: 'd-mk', drawKey: '0-1', ea: '林晨', eb: '我自己', winner: 'b', sets: [{ a: 2, b: 4 }] },
    { _id: 'm3', drawId: 'd-mk', drawKey: '1-0', ea: '阿哲', eb: '我自己', winner: 'a', sets: [{ a: 4, b: 2 }] },
  ];
  const uidOf = ID.drawUids(dKo, []);
  const nameOf = Mask.masker(dKo.entrants.map((n) => ({ id: n, uid: uidOf[n] || '', name: n })), profiles, 'me');
  const plain = DP.buildModel(dKo, mKo);
  assert.deepStrictEqual([plain.champion, plain.runnerUp], ['阿哲', '我自己'], '不传 nameOf 时和原来一样');
  const mk = DP.buildModel(dKo, mKo, { nameOf });
  assert.deepStrictEqual([mk.champion, mk.championMembers, mk.runnerUp], ['球友1', ['球友1'], '我自己']);
  assert.deepStrictEqual(mk.entrants, ['小雨', '球友1', '球友2', '我自己']);
  const allNames = JSON.stringify(mk);
  assert.ok(!/阿哲|林晨/.test(allNames), '没同意的人名字不出现在长图的任何位置');
  const texts = [];
  const noop = () => {};
  DP.paint({
    fillStyle: '', createLinearGradient: () => ({ addColorStop: noop }), fillRect: noop, strokeRect: noop, clearRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop, fill: noop, stroke: noop,
    save: noop, restore: noop, clip: noop, setTransform: noop, scale: noop,
    measureText: (x) => ({ width: String(x || '').length * 14 }), fillText: (x) => texts.push(String(x || '')),
  }, mk, '2026-11-28');
  assert.ok(!texts.some((x) => /阿哲|林晨/.test(x)) && texts.some((x) => /球友1/.test(x)), '画到画布上的字也换掉了');

  // 3. 双打队名按成员逐个换；分组积分榜、四人轮换同样换
  const dRot = {
    _id: 'd-rot2', title: '四人轮换', mode: 'rotation', type: 'double', date: '2026-11-29',
    entrants: ['小雨', '阿哲', '林晨', '我自己'], uidOf: dKo.uidOf,
    teams: { '小雨 / 阿哲': ['小雨', '阿哲'], '林晨 / 我自己': ['林晨', '我自己'], '小雨 / 林晨': ['小雨', '林晨'], '阿哲 / 我自己': ['阿哲', '我自己'], '小雨 / 我自己': ['小雨', '我自己'], '阿哲 / 林晨': ['阿哲', '林晨'] },
  };
  const rot = DP.buildModel(dRot, [], { nameOf });
  assert.deepStrictEqual([rot.rotRounds[0].aName, rot.rotRounds[0].aMembers], ['小雨 / 球友1', ['小雨', '球友1']]);
  assert.ok(!/阿哲|林晨/.test(JSON.stringify(rot)));
  const dGk = {
    _id: 'd-gk2', title: '循环', mode: 'groups_ko', groupCount: 1, advance: 2, type: 'single', date: '2026-11-29',
    entrants: ['小雨', '阿哲', '林晨', '我自己'], uidOf: dKo.uidOf,
    groups: [{ name: 'A 组', members: [{ name: '小雨' }, { name: '阿哲' }, { name: '林晨' }, { name: '我自己' }] }],
  };
  assert.ok(!/阿哲|林晨/.test(JSON.stringify(DP.buildModel(dGk, [], { nameOf }))), '分组积分榜和组内对阵也换掉');

  // 4. 年度战报图只给本人生成；图里的拍档、对手按授权换
  const repXml = read('pkg-tools/report/report.wxml');
  assert.ok(/wx:if="\{\{annual && annual\.hasPlay && isSelf\}\}"[^>]*bindtap="openPoster"/.test(repXml), '看别人的页面不显示「生成战报图」；今年还没打过也不显示（2026-12-05）');
  const repJs = read('pkg-tools/report/report.js');
  assert.ok(/async resolvePosterAvatar\(\) \{\s*const prof = this\.freshProfiles && this\.freshProfiles\[this\.uid\];/.test(repJs), '战报图上的本人照片只认这次云端读到的资料，不用本机缓存的旧资料');
  assert.ok(/if \(!this\.myId \|\| this\.myId !== this\.uid\) return; \/\/ 只有本人能生成/.test(repJs));
  assert.ok(/const annual = this\.posterAnnual\(\);[\s\S]{0,120}Poster\.render\(node, annual,/.test(repJs), '生成用换过名字的年度摘要');
  const repReq = createRequire(path.join(root, 'pkg-tools/report/report.js'));
  let page = null;
  vm.runInNewContext(repJs, {
    require: (id) => (id === '../../utils/db' ? {} : id === '../../utils/photo' || id === '../../utils/privacy' ? {} : repReq(id)),
    Page: (o) => { page = o; }, console, wx: {},
  });
  const ctxp = Object.assign(Object.create(page), {
    myId: 'me', uid: 'me', freshProfiles: profiles,
    annual: { name: '我自己', bestMate: { key: 'u2', name: '阿哲', rate: 60, played: 5 }, mostOpp: { key: 'n:老名字', name: '老名字', count: 3, win: 1, lose: 2 } },
  });
  const pa = ctxp.posterAnnual();
  assert.deepStrictEqual([pa.name, pa.bestMate.name, pa.mostOpp.name, pa.bestMate.rate], ['我自己', '球友1', '球友2', 60]);
  assert.strictEqual(ctxp.annual.bestMate.name, '阿哲', '不改页面上显示用的原数据');
  ctxp.freshProfiles = { u2: { shown: true, shownVer: 2 } };
  assert.strictEqual(ctxp.posterAnnual().bestMate.name, '阿哲', '同意了就照常显示');
  ctxp.freshProfiles = null;
  assert.strictEqual(ctxp.posterAnnual().bestMate.name, '球友1', '还没拿到这次云端的最新资料：不信本机记着的授权');
  assert.ok(!/posterAnnual[\s\S]{0,600}this\.profiles\b/.test(repJs), '战报图换名不用本机缓存的资料');

  // 5. 对阵长图：拿到这次云端的最新授权之前不让存、不让全屏预览（全屏预览能长按保存）；读不到按谁都没同意
  const dpJs = read('pkg-tools/draw-poster/draw-poster.js');
  assert.ok(/previewPoster\(\) \{\n    if \(!this\.posterPath \|\| this\.notChecked\(\)\) return;/.test(dpJs));
  assert.ok(/if \(this\.notChecked\(\)\) return;/.test(dpJs.slice(dpJs.indexOf('savePoster()'))));
  assert.ok(/this\.profiles = players && db\.profilesOf \? \(db\.profilesOf\(players\) \|\| \{\}\) : \{\};/.test(dpJs), '读不到最新资料时不沿用旧授权');
  // 常打对手（至少交手 2 场）、最佳拍档（至少搭档 3 场）都带统计身份
  const g = (id, a, b, ak, bk, w) => ({ _id: id, date: '2026-03-0' + id.slice(1), type: a.length > 1 ? 'double' : 'single', a, b, aKeys: ak, bKeys: bk, winner: w, sets: [{ a: w === 'a' ? 6 : 2, b: w === 'a' ? 2 : 6 }] });
  const ms = [
    g('x1', ['我自己'], ['阿哲'], ['me'], ['u2'], 'a'), g('x2', ['我自己'], ['阿哲'], ['me'], ['u2'], 'b'),
    g('x3', ['我自己', '林晨'], ['小雨', '大维'], ['me', 'u3'], ['u1', 'u5'], 'a'),
    g('x4', ['我自己', '林晨'], ['甲', '乙'], ['me', 'u3'], ['u6', 'u7'], 'a'),
    g('x5', ['我自己', '林晨'], ['丙', '丁'], ['me', 'u3'], ['u8', 'u9'], 'b'),
  ];
  const mine = PV.annualView({ partners: PV.partnersView(ms, 'me', '我自己') }, ms, 'me', '我自己', '2026', null);
  assert.deepStrictEqual([mine.mostOpp && mine.mostOpp.key, mine.bestMate && mine.bestMate.key], ['u2', 'u3']);
  // 更早的记录没有统计身份（key 就是名字）：拍档、对手是同一位旧名字时只算一个人
  ctxp.annual = { name: '我自己', bestMate: { key: '老王', name: '老王', rate: 60, played: 3 }, mostOpp: { key: 'n:老王', name: '老王', count: 3, win: 1, lose: 2 } };
  ctxp.freshProfiles = profiles;
  const old = ctxp.posterAnnual();
  assert.deepStrictEqual([old.bestMate.name, old.mostOpp.name], ['球友', '球友']);
  ctxp.annual = null;
  assert.strictEqual(ctxp.posterAnnual(), null, '年度摘要没了不报错');
});

test('外传名字（续）：没同意的人拿亚军也换；页面只认这次云端的授权', async () => {
  const Mask = require('../pkg-tools/utils/mask');
  const DP = require('../pkg-tools/utils/draw-poster');
  const profiles = { u1: { shown: true, shownVer: 2 }, u2: { shown: false }, me: { shown: false } };
  // 1. 没同意的人拿亚军
  const d = {
    _id: 'd-ru', title: '周日', mode: 'bracket', size: 4, type: 'single', date: '2026-11-29',
    entrants: ['小雨', '阿哲', '林晨', '我自己'], lines: [{ name: '小雨' }, { name: '阿哲' }, { name: '林晨' }, { name: '我自己' }],
    uidOf: { 小雨: 'u1', 阿哲: 'u2', 林晨: 'u3', 我自己: 'me' },
  };
  const ms = [
    { _id: 'r1', drawId: 'd-ru', drawKey: '0-0', ea: '小雨', eb: '阿哲', winner: 'b', sets: [{ a: 1, b: 4 }] },
    { _id: 'r2', drawId: 'd-ru', drawKey: '0-1', ea: '林晨', eb: '我自己', winner: 'b', sets: [{ a: 2, b: 4 }] },
    { _id: 'r3', drawId: 'd-ru', drawKey: '1-0', ea: '阿哲', eb: '我自己', winner: 'b', sets: [{ a: 2, b: 4 }] },
  ];
  const nameOf = Mask.masker(d.entrants.map((n) => ({ id: n, uid: d.uidOf[n], name: n })), profiles, 'me');
  const m = DP.buildModel(d, ms, { nameOf });
  assert.deepStrictEqual([m.champion, m.runnerUp], ['我自己', '球友1']);
  assert.ok(!/阿哲|林晨/.test(JSON.stringify(m)));

  // 2. 对阵长图页实际跑：本机记着阿哲同意过（旧授权）→ 第一帧露名字但不能存；云端资料读失败 → 按谁都没同意重画，之后才能存
  const texts = [];
  const noop = () => {};
  const ctx = {
    fillStyle: '', createLinearGradient: () => ({ addColorStop: noop }), fillRect: noop, strokeRect: noop, clearRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop, fill: noop, stroke: noop,
    save: noop, restore: noop, clip: noop, setTransform: noop, scale: noop,
    measureText: (x) => ({ width: String(x || '').length * 14 }), fillText: (x) => texts.push(String(x || '')),
  };
  const toasts = [], saved = [];
  const mockWx = {
    hideShareMenu() {}, setNavigationBarTitle() {}, showModal() {}, showToast: (o) => toasts.push(o.title),
    nextTick: (fn) => fn(),
    createSelectorQuery: () => ({ in() { return this; }, select() { return this; }, fields() { return this; }, exec(cb) { cb([{ node: { width: 0, height: 0, getContext: () => ctx } }]); } }),
    canvasToTempFilePath: (o) => o.success({ tempFilePath: '/tmp/p.jpg' }),
    saveImageToPhotosAlbum: (o) => { saved.push(o.filePath); o.success(); },
    previewImage: () => saved.push('preview'),
  };
  let release;
  const gate = new Promise((r) => { release = r; });
  const prevWx = global.wx;
  global.wx = mockWx;
  try {
    const dpFile = path.join(root, 'pkg-tools/draw-poster/draw-poster.js');
    const dpReq = createRequire(dpFile);
    let dpDef;
    vm.runInNewContext(read('pkg-tools/draw-poster/draw-poster.js'), {
      require: (id) => (id === '../../utils/db' ? {
        cachedDraws: () => [d], cachedMatches: () => ms, cachedOpenid: () => 'me',
        cachedProfiles: () => ({ u2: { shown: true, shownVer: 2 } }),
        fetchDrawDetail: async () => null, getDraw: async () => null,
        matchesShared: async () => ms,
        playersShared: async () => { await gate; throw new Error('网络异常'); },
      } : dpReq(id)),
      wx: mockWx, Page: (x) => { dpDef = x; }, console, Date, setTimeout: (fn) => fn(), clearTimeout() {},
    });
    const dp = Object.assign({}, dpDef, { data: JSON.parse(JSON.stringify(dpDef.data)), setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); } });
    dp.onLoad({ id: 'd-ru' });
    await new Promise((r) => setImmediate(r));
    assert.ok(texts.some((x) => /阿哲/.test(x)), '第一帧按本机旧授权画（只是预览）');
    dp.savePoster(); dp.previewPoster();
    assert.deepStrictEqual(saved, [], '核对完之前不能存、不能全屏预览');
    assert.ok(toasts.some((x) => /核对/.test(x)));
    texts.length = 0;
    release();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.ok(texts.length && !texts.some((x) => /阿哲|林晨/.test(x)), '云端资料读失败：按谁都没同意重画');
    dp.savePoster();
    assert.deepStrictEqual(saved, ['/tmp/p.jpg']);
  } finally {
    if (prevWx === undefined) delete global.wx; else global.wx = prevWx;
  }
});

test('对阵图画球友照片：只画同意了最新版说明的人和本人；旧版同意、没同意、没照片、加载失败都画首字圆；拿到最新授权前不画', async () => {
  const DP = require('../pkg-tools/utils/draw-poster');
  const d = {
    _id: 'd-ph', title: '周日', mode: 'bracket', size: 4, type: 'single', date: '2026-11-29',
    entrants: ['小雨', '阿哲', '林晨', '我自己'], lines: [{ name: '小雨' }, { name: '阿哲' }, { name: '林晨' }, { name: '我自己' }],
    uidOf: { 小雨: 'u1', 阿哲: 'u2', 林晨: 'u3', 我自己: 'me' },
  };
  // 照片只认这次云端资料里的 photo（通过检测、正在公开的）；本人检测中的新照片（ownSrc）不画
  const profiles = { u1: { shown: true, shownVer: 2, photo: 'cloud://x/u1.jpg' }, u2: { shown: true, photo: 'cloud://x/u2.jpg' }, u3: { shown: true, shownVer: 2 }, me: { shown: false, photo: 'cloud://x/me.jpg' } };
  // 1. 页面挑出要画照片的人
  const file = path.join(root, 'pkg-tools/draw-poster/draw-poster.js');
  const req = createRequire(file);
  let def;
  vm.runInNewContext(read('pkg-tools/draw-poster/draw-poster.js'), {
    require: (id) => (id === '../../utils/db' ? {} : id === '../../utils/photo' ? {
      ownSrc: (uid) => (uid === 'me' ? '/local/pending-me.jpg' : ''),
      fileOf: () => 'cloud://x/stale-cache.jpg',
      peek: () => '', resolve: async (f) => (/hang/.test(f) ? new Promise(() => {}) : 'https://tmp/' + f.slice(-6)),
    } : req(id)),
    wx: {}, Page: (x) => { def = x; }, console, Date, setTimeout, clearTimeout,
  });
  const pg = Object.assign(Object.create(def), { profiles, myId: 'me', signups: [], profilesFresh: false });
  assert.strictEqual(JSON.stringify(await pg.photoSrcs(d)), '{}', '拿到这次云端的最新授权之前不画照片');
  pg.profilesFresh = true;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await pg.photoSrcs(d))), { 小雨: 'https://tmp/u1.jpg', 林晨: '', 我自己: 'https://tmp/me.jpg' }, '阿哲只同意过旧版：不画；林晨没照片：空；本人画通过检测的那张，不画检测中的');
  // 这次云端没读到（profiles 为空）：谁的照片都不画，也不拿本机旧缓存里的
  pg.profiles = {};
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await pg.photoSrcs(d))), { 我自己: '' });
  // 换链接卡住：最多等 DP.PHOTO_WAIT_MS，没拿到的空着（画首字圆），不让页面一直不能保存
  pg.profiles = { u1: { shown: true, shownVer: 2, photo: 'cloud://x/hang.jpg' }, u3: { shown: true, shownVer: 2, photo: 'cloud://x/u3.jpg' } };
  const clk = require('./fake-clock')(); // 虚拟时间：不真的等 3 秒
  const slow = await clk.run(async () => {
    const t0 = clk.now();
    const r = JSON.parse(JSON.stringify(await pg.photoSrcs(d)));
    assert.ok(clk.now() - t0 <= DP.PHOTO_WAIT_MS, '最多等 PHOTO_WAIT_MS，没有一直等');
    return r;
  });
  assert.deepStrictEqual(slow, { 小雨: '', 林晨: 'https://tmp/u3.jpg', 我自己: '' });

  // 2. 画布：有图的画照片（drawImage + clip），其余照旧首字圆
  const drawn = [], texts = [];
  const noop = () => {};
  const ctx = {
    fillStyle: '', createLinearGradient: () => ({ addColorStop: noop }), fillRect: noop, strokeRect: noop, clearRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop, fill: noop, stroke: noop,
    save: noop, restore: noop, clip: noop, setTransform: noop, scale: noop,
    drawImage: (img) => drawn.push(img.tag),
    measureText: (x) => ({ width: String(x || '').length * 14 }), fillText: (x) => texts.push(String(x || '')),
  };
  const model = DP.buildModel(d, []);
  DP.paint(ctx, model, '2026-11-29', { 小雨: { width: 320, height: 320, tag: 'yu' } });
  assert.ok(drawn.length >= 1 && drawn.every((x) => x === 'yu'), '只画了有照片的人');
  assert.ok(texts.includes('阿') && texts.includes('林'), '其他人照旧首字圆');
  drawn.length = 0;
  DP.paint(ctx, model, '2026-11-29');
  assert.deepStrictEqual(drawn, [], '不传照片：和原来一样');
  DP.paint(ctx, model, '2026-11-29', { 小雨: { width: 0, height: 0, tag: 'bad' } });
  assert.deepStrictEqual(drawn, [], '坏图（宽高为 0）退回首字圆');

  // 3. render 按地址加载：加载失败的退回首字圆，成功的画上
  const canvas = {
    width: 0, height: 0, getContext: () => ctx,
    createImage: () => { const img = { width: 320, height: 320 }; Object.defineProperty(img, 'src', { set(v) { img.tag = v; setImmediate(() => (/fail/.test(v) ? img.onerror() : img.onload())); } }); return img; },
  };
  const prevWx = global.wx;
  global.wx = { canvasToTempFilePath: (o) => o.success({ tempFilePath: '/tmp/x.jpg' }) };
  try {
    drawn.length = 0;
    let painted = 0;
    let made = 0;
    const mk = canvas.createImage;
    canvas.createImage = () => { made += 1; return mk(); };
    await DP.render(canvas, d, [], { model, genDate: '2026-11-29', photos: { 小雨: 'https://ok/yu.jpg', 我自己: 'https://fail/me.jpg' }, painted: () => { painted += 1; } });
    assert.ok(drawn.includes('https://ok/yu.jpg') && !drawn.includes('https://fail/me.jpg'));
    assert.strictEqual(painted, 1, '画到画布上就通知页面（淡入不用等导出）');
    // 同一块画布再画（切换完整版 / 精简版）：加载过的照片不再加载，失败的照旧再试
    const made1 = made;
    drawn.length = 0;
    await DP.render(canvas, d, [], { model, genDate: '2026-11-29', photos: { 小雨: 'https://ok/yu.jpg', 我自己: 'https://fail/me.jpg' } });
    assert.ok(drawn.includes('https://ok/yu.jpg'));
    assert.ok(made - made1 >= 1 && made - made1 < made1, '只重试了失败的那张');
    // 加载照片期间又开始了新的一轮：这一轮不改画布大小、不画、不出图
    drawn.length = 0;
    canvas.width = 11;
    const gone = await DP.render(canvas, d, [], { model, genDate: '2026-11-29', photos: { 小雨: 'https://ok/yu.jpg' }, stale: () => true });
    assert.strictEqual(gone, null);
    assert.deepStrictEqual([canvas.width, drawn.length], [11, 0]);
  } finally {
    if (prevWx === undefined) delete global.wx; else global.wx = prevWx;
  }
});

module.exports = T;

test('对阵长图：从活动详情点进来（这次启动 60 秒内刚从云端读过）直接按最新授权画、马上能存，后台核对没变就不重画；照片变了才重画；内存里没有才先画占位版（2026-12-04 用户嫌每次点进来闪一下）', async () => {
  const file = path.resolve(__dirname, '../pkg-tools/draw-poster/draw-poster.js');
  const draw = { _id: 'd1', title: '周六单淘汰', mode: 'bracket', size: 2, type: 'single', status: 'drawn', entrants: ['小明', '小红'], uidOf: { 小明: 'u1', 小红: 'u2' }, bracket: [[{ a: '小明', b: '小红' }]] };
  const profiles = (photo) => ({ u1: { uid: 'u1', name: '小明', shown: true, shownVer: 2, photo }, u2: { uid: 'u2', name: '小红', shown: false } });
  const run = async (hasMemo, freshPhoto) => {
    let def, release;
    const wait = new Promise((r) => { release = r; });
    const players = [{ name: '小明', uid: 'u1' }, { name: '小红', uid: 'u2' }];
    const fresh = [{ name: '小明', uid: 'u1' }, { name: '小红', uid: 'u2' }];
    const db = {
      peekDrawDetail: () => ({ draw: JSON.parse(JSON.stringify(draw)), signups: [] }),
      peekShared: () => (hasMemo ? { players, matches: [] } : null),
      profilesOf: (p) => (p === fresh ? profiles(freshPhoto) : profiles('cloud://a.jpg')),
      cachedOpenid: () => 'me', cachedMatches: () => [], cachedProfiles: () => ({}), cachedDrawSignups: () => [], cachedDraws: () => [],
      fetchDrawDetail: () => wait.then(() => ({ draw: JSON.parse(JSON.stringify(draw)), signups: [] })),
      matchesShared: () => wait.then(() => []), playersShared: () => wait.then(() => fresh), myOpenid: async () => 'me',
    };
    const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, nextTick() {}, showToast() {} };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (id === '../../utils/db' ? db : createRequire(file)(id)), Page: (d) => { def = d; }, wx, console, setTimeout, clearTimeout });
    const draws = [];
    const pg = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { if (o.busy === true) draws.push(this.profilesFresh); Object.assign(this.data, o); } });
    pg.onLoad({ id: 'd1' });
    const first = draws.slice();
    release(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
    return { first, all: draws };
  };
  assert.deepStrictEqual(await run(true, 'cloud://a.jpg'), { first: [true], all: [true] }, '内存里有：第一版就按最新授权画，核对没变不重画');
  assert.deepStrictEqual((await run(true, 'cloud://b.jpg')).all, [true, true], '核对回来照片换了：重画');
  assert.deepStrictEqual(await run(false, 'cloud://a.jpg'), { first: [false], all: [false, true] }, '内存里没有：先画占位版，核对完再画');
});

test('P2 · 年度战报图两位小数等级防贴边', () => {
  // 年度战报图：4 字符两位小数等级（如 3.67）在宽字体下自动收窄左列长昵称，留出至少 24px 间距
  const Poster = require('../pkg-tools/utils/poster');
  const noop = () => {};
  const drawn = [];
  const wideCtx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'middle',
    createLinearGradient: () => ({ addColorStop: noop }),
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop, quadraticCurveTo: noop,
    fillRect: noop, rect: noop, fill: noop, stroke: noop, save: noop, restore: noop, clip: noop, setLineDash: noop, drawImage: noop,
    measureText(s) {
      const px = /(\d+)px/.exec(this.font);
      const size = px ? Number(px[1]) : 24;
      return { width: String(s || '').length * (size >= 100 ? 66 : size * 0.95) };
    },
    fillText(s, x, y) { drawn.push({ t: String(s || ''), font: this.font, x, y, w: this.measureText(s).width }); },
  };
  Poster.paint(wideCtx, {
    year: '2026', name: '一个特别特别长的十个字昵称', initial: '一', color: '#A3A3CB', tier: '中高级球员',
    level: '3.67', played: 6, win: 4, lose: 2, rate: '67%', days: 3, gamesWon: 24, gamesLost: 14, bestStreak: 3, bestMonth: '12月 · 6 场',
    style: PV.styleView([], 'u1'),
  }, '2026-12-14');
  const nmDraw = drawn.find((d) => d.t.startsWith('一个'));
  const lvDraw = drawn.find((d) => d.t === '3.67');
  assert.ok(nmDraw && lvDraw);
  const nameRight = nmDraw.x + nmDraw.w;
  const lvLeft = lvDraw.x - lvDraw.w;
  assert.ok(lvLeft - nameRight >= 24 - 1e-6, `昵称右缘(${nameRight})与等级左缘(${lvLeft})至少留 24px 间距`);
});

test('活动完赛「一屏战报图」（mode: summary）：覆盖冠亚军、四强、统计与精彩数据速览，未同意公开展示的人全程脱敏为「球友」', () => {
  const DP = require('../pkg-tools/utils/draw-poster');
  const Mask = require('../pkg-tools/utils/mask');
  const noop = () => {};
  const makeRec = () => {
    const texts = [];
    const ctx = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'middle',
      createLinearGradient: () => ({ addColorStop: noop }),
      beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop, quadraticCurveTo: noop,
      fillRect: noop, strokeRect: noop, rect: noop, fill: noop, stroke: noop, save: noop, restore: noop, clip: noop, setLineDash: noop, drawImage: noop,
      measureText: (s) => ({ width: String(s || '').length * 14 }),
      fillText(s) { texts.push(String(s || '')); },
    };
    return { ctx, texts };
  };

  // 4 人单淘汰：u1(同意公开) 夺冠，u2(未同意) 亚军，含抢七与零封
  const d = {
    _id: 'sum1', title: '周末 3.5 单打活动', mode: 'bracket', type: 'single', size: 4, status: 'drawn',
    date: '2026-12-14', startTime: '14:00', entrants: ['张三', '王五', '李四', '赵六'],
    lines: [{ name: '张三' }, { name: '王五' }, { name: '李四' }, { name: '赵六' }],
    uidOf: { 张三: 'u1', 李四: 'u2', 王五: 'u3', 赵六: 'u4' },
  };
  const ms = [
    { _id: 'm1', drawId: 'sum1', drawKey: '0-0', type: 'single', a: ['张三'], b: ['王五'], ea: '张三', eb: '王五', winner: 'a', sets: [{ a: 6, b: 0 }] },
    { _id: 'm2', drawId: 'sum1', drawKey: '0-1', type: 'single', a: ['李四'], b: ['赵六'], ea: '李四', eb: '赵六', winner: 'a', sets: [{ a: 6, b: 4 }] },
    { _id: 'm3', drawId: 'sum1', drawKey: '1-0', type: 'single', a: ['张三'], b: ['李四'], ea: '张三', eb: '李四', winner: 'a', sets: [{ a: 7, b: 6, tbA: 7, tbB: 5 }] },
  ];
  const people = [
    { id: '张三', uid: 'u1', name: '张三' },
    { id: '李四', uid: 'u2', name: '李四' },
    { id: '王五', uid: 'u3', name: '王五' },
    { id: '赵六', uid: 'u4', name: '赵六' },
  ];
  const profiles = {
    u1: { name: '张三', shown: true, shownVer: 2 },
    u2: { name: '李四', shown: false },
    u3: { name: '王五', shown: true, shownVer: 2 },
    u4: { name: '赵六', shown: false },
  };
  const nameOf = Mask.masker(people, profiles, 'viewer');

  const model = DP.buildModel(d, ms, { mode: 'summary', nameOf });
  assert.strictEqual(model.mode, 'summary');
  assert.strictEqual(model.champion, '张三');
  assert.ok(/^球友/.test(model.runnerUp), '未同意公开的亚军必须脱敏');
  assert.strictEqual(model.summary.finalScore, '7-6(5)');
  assert.strictEqual(model.summary.semis.length, 2);
  assert.deepStrictEqual(model.summary.stats.map((x) => x.v), ['4', '3', '29']);
  assert.ok(model.summary.highlights.some((h) => h.tag === '抢七焦点战'));
  assert.ok(model.summary.highlights.some((h) => h.tag === '完胜零封'));

  const hSum = DP.measureHeight(model);
  assert.ok(hSum >= 760 && hSum <= 1400, `一屏战报图高度应在一屏区间内，当前=${hSum}`);
  const rec = makeRec();
  const drawnPhotos = [];
  rec.ctx.drawImage = (img) => drawnPhotos.push(img.who);
  DP.paint(rec.ctx, model, '2026-12-14', {
    张三: { width: 100, height: 100, who: '张三' },
    王五: { width: 100, height: 100, who: '王五' },
  });
  const joined = rec.texts.join('\n');
  assert.ok(joined.includes('本站冠军') && joined.includes('张三') && joined.includes('本站数据速览'));
  assert.ok(drawnPhotos.includes('张三') && drawnPhotos.includes('王五'), '冠军和四强的已授权头像都要画上');
  assert.ok(!joined.includes('李四') && !joined.includes('赵六'), '未同意公开的真实名字绝不能出现在一屏战报图任何位置');

  // 四人轮换单站战报：不出冠军、显示「本场积分表现」
  const rot = {
    _id: 'rot1', title: '周三轮换', mode: 'rotation', type: 'double', status: 'drawn',
    date: '2026-12-14', entrants: ['张三', '李四', '王五', '赵六'],
  };
  const rotModel = DP.buildModel(rot, [
    { _id: 'r1', drawId: 'rot1', drawKey: 'rot-0', type: 'double', a: ['张三', '李四'], b: ['王五', '赵六'], winner: 'a', sets: [{ a: 6, b: 4 }] },
  ], { mode: 'summary', nameOf });
  assert.strictEqual(rotModel.champion, '');
  assert.strictEqual(rotModel.summary.topRows.length, 4);
  const recRot = makeRec();
  DP.paint(recRot.ctx, rotModel, '2026-12-14');
  assert.ok(recRot.texts.includes('本场积分表现'));
  assert.ok(!recRot.texts.join('\n').includes('李四'));

  // 边界 1：B 方夺冠时最后一轮比分从冠军视角翻转（6-4 而非 4-6）；单边抢七缺值不误显示 (0)
  const bWinMs = [
    ms[0], ms[1],
    { _id: 'm3b', drawId: 'sum1', drawKey: '1-0', type: 'single', a: ['张三'], b: ['李四'], ea: '张三', eb: '李四', winner: 'b', sets: [{ a: 4, b: 6 }, { a: 6, b: 7, tbA: 5, tbB: '' }] },
  ];
  const bWinModel = DP.buildModel(d, bWinMs, { mode: 'summary' });
  assert.strictEqual(bWinModel.champion, '李四');
  assert.strictEqual(bWinModel.summary.finalScore, '6-4 / 7-6', 'B 方夺冠比分翻转且缺省单边抢七不出 (0)');
  assert.ok(!bWinModel.summary.highlights.some((h) => h.tag === '抢七焦点战'), '缺省单边抢七小分不误标抢七焦点战');

  // 边界 2：已公开展示的球友活动后改过昵称（a 为新昵称、aRaw 为对阵快照名），战报精彩数据与轮换榜均保留真名不误打码；重复 drawKey 去重只算最新一条
  const renamedMs = [
    { _id: 'm1_old', drawId: 'sum1', drawKey: '0-0', type: 'single', a: ['张三新名'], b: ['王五'], aRaw: ['张三'], bRaw: ['王五'], ea: '张三', eb: '王五', winner: 'a', sets: [{ a: 6, b: 4 }], createdAt: 100 },
    { _id: 'm1_new', drawId: 'sum1', drawKey: '0-0', type: 'single', a: ['张三新名'], b: ['王五'], aRaw: ['张三'], bRaw: ['王五'], ea: '张三', eb: '王五', winner: 'a', sets: [{ a: 6, b: 0 }], createdAt: 200 },
    ms[1],
    { _id: 'm3_ren', drawId: 'sum1', drawKey: '1-0', type: 'single', a: ['张三新名'], b: ['李四'], aRaw: ['张三'], bRaw: ['李四'], ea: '张三', eb: '李四', winner: 'a', sets: [{ a: 7, b: 6, tbA: 7, tbB: 5 }], createdAt: 300 },
  ];
  const rnModel = DP.buildModel(d, renamedMs, { mode: 'summary', nameOf });
  assert.strictEqual(rnModel.summary.stats[2].v, '29', '同一 drawKey 改过比分去重，只算最新 6-0 + 6-4 + 7-6 = 29 局');
  assert.ok(rnModel.summary.highlights.every((h) => !h.text.includes('张三新名')), '按对阵快照名匹配授权');
  assert.ok(rnModel.summary.highlights.some((h) => h.tag === '抢七焦点战' && h.text.includes('张三') && !h.text.includes('李四')), '已公开球友改名后不被误脱敏成「球友」，未公开对手仍脱敏');

  // 边界 3（回归审计）：遭遇赛（type: 'team'）单站战报按 3 人队伍汇总单双打胜负场，且已公开展示的双打组合不被误脱敏为单个「球友」
  const teamDraw = {
    _id: 'tm1', title: '惊喜遭遇赛', mode: 'groups', groupCount: 1, type: 'team', status: 'drawn', date: '2026-12-26',
    entrants: ['张三 / 王五 / 李四', '赵六 / 孙七 / 周八'],
    teams: { '张三 / 王五 / 李四': ['张三', '王五', '李四'], '赵六 / 孙七 / 周八': ['赵六', '孙七', '周八'] },
    groups: [{ name: 'A 组', members: [{ name: '张三 / 王五 / 李四' }, { name: '赵六 / 孙七 / 周八' }] }],
    lineups: { 'g0-0-1': { teams: ['张三 / 王五 / 李四', '赵六 / 孙七 / 周八'], singles: ['李四', '赵六'] } },
  };
  const teamProfiles = {
    u1: { shown: true, shownVer: 2 }, u3: { shown: true, shownVer: 2 }, u2: { shown: false },
    u4: { shown: false }, u5: { shown: true, shownVer: 2 }, u6: { shown: true, shownVer: 2 },
  };
  const teamUids = { 张三: 'u1', 李四: 'u2', 王五: 'u3', 赵六: 'u4', 孙七: 'u5', 周八: 'u6' };
  const teamPeople = [];
  teamDraw.entrants.forEach((e) => teamDraw.teams[e].forEach((n) => teamPeople.push({ id: n, uid: teamUids[n], name: n })));
  const teamNameOf = Mask.masker(teamPeople, teamProfiles, 'u1');
  const teamMatches = [
    { _id: 'tm_s', drawId: 'tm1', drawKey: 'g0-0-1s', type: 'single', a: ['李四'], b: ['赵六'], ea: '李四', eb: '赵六', winner: 'a', sets: [{ a: 4, b: 3 }] },
    { _id: 'tm_d', drawId: 'tm1', drawKey: 'g0-0-1d', type: 'double', a: ['张三', '王五'], b: ['孙七', '周八'], ea: '张三 / 王五', eb: '孙七 / 周八', winner: 'a', sets: [{ a: 4, b: 2 }] },
  ];
  const tmModel = DP.buildModel(teamDraw, teamMatches, { mode: 'summary', nameOf: teamNameOf });
  const lead = tmModel.summary.highlights.find((h) => h.tag === '全胜领跑');
  assert.ok(lead && lead.text.includes('张三 / 王五 / 球友1 · 2 胜 0 负'), '按 3 人队伍汇总 2 胜且保留已公开队员真名：' + JSON.stringify(tmModel.summary.highlights));
  assert.ok(!JSON.stringify(tmModel).includes('李四') && !JSON.stringify(tmModel).includes('赵六'));

  // 边界 4（回归审计）：录分页比分锁定后收起「修改比分」（发起人录入锁对发起人仍保留直接改）
  const scSrc = read('pkg-manage/score/score.js'), scXml = read('pkg-manage/score/score.wxml');
  assert.ok(/done && canEdit && !editLocked/.test(scXml) && /bind:state="onSocialState"/.test(scXml));
  let scDef;
  vm.runInNewContext(scSrc, { Page: (d) => { scDef = d; }, require: createRequire(path.join(root, 'pkg-manage/score/score.js')) });
  const sp = Object.assign({}, scDef, { data: Object.assign({}, scDef.data, { recordId: 'ev_1', isOwner: false, editLocked: false }), setData(o) { Object.assign(this.data, o); } });
  sp.onSocialState({ detail: { matchId: 'ev_1', confirmed: true, sides: { a: '录入', b: '阿杰' } } });
  assert.strictEqual(sp.data.editLocked, true, '对方确认锁定后隐藏直接修改按钮');
  sp.data.isOwner = true;
  sp.onSocialState({ detail: { matchId: 'ev_1', confirmed: true, sides: { a: '发起人录入', b: '发起人录入' } } });
  assert.strictEqual(sp.data.editLocked, false, '发起人代录锁允许发起人自己继续直接修改');
});
