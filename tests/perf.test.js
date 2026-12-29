// 体积与性能（阶段一）：打包忽略、球员主页不把全部比赛交给渲染层、活动首页分页、水平分 / 统计按共享数组只算一次
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const R = require('../utils/rating');
const S = require('../utils/stats');
const PV = require('../utils/player');
const ID = require('../utils/ident');

function loadDef(file, deps, wx) {
  const filename = path.join(ROOT, file);
  let def;
  vm.runInNewContext(read(file), {
    require: (id) => (deps && deps[id]) || createRequire(filename)(id), wx: wx || {}, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    Page: (d) => { def = d; }, Component: (d) => { def = d; }, getCurrentPages: () => [],
  });
  return def;
}
const host = (def, data, methods) => Object.assign({}, methods || def, {
  data: Object.assign(JSON.parse(JSON.stringify(def.data)), data || {}),
  setData(o, cb) { (this.sets = this.sets || []).push(o); Object.assign(this.data, o); if (cb) cb(); },
});

// 几位球员、几十场正式比赛（按用户 ID）
function fixture(n) {
  const people = [['alice', 'Alice'], ['bob', 'Bob'], ['carl', 'Carl'], ['dora', 'Dora']];
  const players = people.map(([uid, name], i) => ({ uid, name, self: true, shown: i !== 3, gender: i % 2 ? 'f' : 'm', level: 3 }));
  const raw = [];
  for (let i = 0; i < n; i++) {
    const x = people[i % 4], y = people[(i + 1 + (i % 3)) % 4];
    if (x === y) continue;
    raw.push({ _id: 'm' + i, type: 'single', a: [x[1]], b: [y[1]], aIds: [x[0]], bIds: [y[0]], winner: i % 3 ? 'a' : 'b', sets: [{ a: 6, b: i % 5 }], date: '2026-' + String(1 + (i % 11)).padStart(2, '0') + '-1' + (i % 9), createdAt: i });
  }
  return { players, matches: ID.normalizeMatches(raw, players) };
}
const profilesOf = (players) => { const o = {}; players.forEach((p) => { o[p.uid] = p; }); return o; };

test('页面容器底色和页面底色一致：tab 页第一次打开时不先闪一下白（微信默认 #FFFFFFFF，2026-12-18）', () => {
  const win = JSON.parse(fs.readFileSync(path.join(__dirname, '../app.json'), 'utf8')).window;
  assert.strictEqual(win.backgroundColorContent, '#F0F0F7FF');
  assert.ok(/page \{\s*background: #F0F0F7;/.test(fs.readFileSync(path.join(__dirname, '../app.wxss'), 'utf8')), '和 app.wxss 的 page 底色同一个');
});
test('打包忽略 .claude 目录（本机的 Claude 设置不进小程序包）', () => {
  const cfg = JSON.parse(read('project.config.json'));
  assert.ok(cfg.packOptions.ignore.some((x) => x.type === 'folder' && x.value === '.claude'));
});

test('球友主页的冠军列表只列最近 3 个，生涯成就的总数照常是全部；「我的」页列全部（2026-12-29）', async () => {
  const { players } = fixture(3);
  const matches = [1, 2, 3, 4, 5].map((i) => ({ _id: 't' + i, createdAt: i, drawId: 'd' + i, drawTitle: '第' + i + '站', stage: '决赛', date: '2026-0' + i + '-01', type: 'single', a: ['Bob'], b: ['Alice'], aKeys: ['bob'], bKeys: ['alice'], winner: 'a', sets: [{ a: 4, b: 1 }] }));
  const profiles = profilesOf(players);
  const dbMock = { cachedMatchesOrNull: () => null, cachedProfiles: () => ({}), cachedPlayersFull: () => [], playersShared: async () => players, matchesShared: async () => matches, myOpenid: async () => 'alice', profilesOf: () => profiles };
  const def = loadDef('components/player-home/player-home.js', { '../../utils/db': dbMock });
  const other = host(def, { uid: 'bob', mine: false }, def.methods);
  await other.load();
  assert.deepStrictEqual(other.data.view.career.titles.map((x) => x.title), ['第5站', '第4站', '第3站']);
  assert.deepStrictEqual([other.data.view.career.cells[0].l, other.data.view.career.cells[0].n], ['冠军', '5']);
  const me = host(def, { uid: 'bob', mine: true }, def.methods);
  await me.load();
  assert.strictEqual(me.data.view.career.titles.length, 5);
});

test('球员主页：球友主页渲染层只拿最近 5 场（不传全部 rows）；「我的」页进一步跳过 recent / 重复 report / 未展开的 21 枚徽章，点开弹层再按需传 sheetBadges', async () => {
  const { players, matches } = fixture(30);
  const profiles = profilesOf(players);
  const dbMock = { cachedMatchesOrNull: () => null, cachedProfiles: () => ({}), cachedPlayersFull: () => [], playersShared: async () => players, matchesShared: async () => matches, myOpenid: async () => 'alice', profilesOf: () => profiles };
  const def = loadDef('components/player-home/player-home.js', { '../../utils/db': dbMock });
  // 1. 球友主页（mine=false）：只传最近 5 场、不传全部 rows
  const other = host(def, { uid: 'bob', mine: false }, def.methods);
  await other.load();
  const ov = other.sets.map((o) => o.view).filter(Boolean).pop();
  assert.ok(ov && ov.profile && !('rows' in ov), 'view 里没有全部比赛');
  assert.ok(other.view.rows.length > 5, '逻辑层还在');
  assert.strictEqual(other.data.total, other.view.rows.length);
  assert.deepStrictEqual(other.data.recent.map((x) => x.id), other.view.rows.slice(0, 5).map((x) => x.id));
  assert.ok(Array.isArray(ov.career.badges) && ov.career.badges.length >= 21, '球友主页照常直接展开徽章');
  assert.ok(other.sets.every((o) => !o.view || !('rows' in o.view)));
  assert.deepStrictEqual(Object.keys(other.data.report || {}), ['tag'], '看别人只传头卡上的球风标签，不传球风数据摘要');

  // 2. 「我的」页（mine=true）：跳过 recent、重复 report 和未展开的 21 枚徽章
  const me = host(def, { uid: 'alice', mine: true }, def.methods);
  await me.load();
  const mv = me.sets.map((o) => o.view).filter(Boolean).pop();
  assert.ok(mv && mv.profile && !('rows' in mv));
  assert.deepStrictEqual(me.data.recent, [], '「我的」页不展示近期比赛，不传给渲染层');
  assert.strictEqual(me.data.report, null, '「我的」页球风摘要只经 summary 事件交给页面，组件自己不重复存一份');
  assert.strictEqual('badges' in mv.career, false, '未开弹层前 21 枚徽章不随 view 传进 setData');
  assert.deepStrictEqual(me.data.sheetBadges, []);
  me.openBadges();
  assert.ok(me.data.sheetBadges.length >= 21, '点开生涯成就弹层才按需下发 21 枚徽章');
  assert.match(read('components/player-home/player-home.wxml'), /wx:for="\{\{recent\}\}"/);
  assert.match(read('components/player-home/player-home.wxml'), /wx:for="\{\{sheetBadges\}\}"/);
  assert.ok(!/view\.rows/.test(read('components/player-home/player-home.wxml')));
});

test('活动首页：每页显示 5 场并支持翻页 / 跳页；数据刷新保持当前页并防越界，切换选项卡回到第 1 页', () => {
  const def = loadDef('pages/draw/draw.js', { '../../utils/db': {} });
  const p = host(def);
  p.list = Array.from({ length: 12 }, (_, i) => ({ _id: 'd' + i, mine: i % 2 === 0 }));
  p.apply();
  assert.deepStrictEqual([p.data.shown.length, p.data.page, p.data.totalPages, p.data.totalCount], [5, 1, 3, 12]);
  assert.strictEqual(p.data.shown[0]._id, 'd0');
  p.nextPage();
  assert.deepStrictEqual([p.data.shown.length, p.data.page, p.data.shown[0]._id], [5, 2, 'd5']);
  p.apply(); // 录分 / 报名后回来重新整理：保持在第 2 页
  assert.deepStrictEqual([p.data.page, p.data.shown[0]._id], [2, 'd5']);
  p.nextPage();
  assert.deepStrictEqual([p.data.shown.length, p.data.page, p.data.shown[0]._id], [2, 3, 'd10']);
  p.nextPage(); // 尾页不动
  assert.strictEqual(p.data.page, 3);
  p.prevPage();
  assert.strictEqual(p.data.page, 2);
  p.pickPage({ detail: { value: 2 } }); // 滚轮直达第 3 页
  assert.strictEqual(p.data.page, 3);
  p.setTab({ currentTarget: { dataset: { v: 'mine' } } }); // 我的活动：6 个 → 2 页，回到第 1 页
  assert.deepStrictEqual([p.data.shown.length, p.data.page, p.data.totalPages], [5, 1, 2]);
  assert.ok(p.data.shown.every((x) => x.mine));
  p.nextPage();
  assert.deepStrictEqual([p.data.shown.length, p.data.page], [1, 2]);
  p.setTab({ currentTarget: { dataset: { v: 'next' } } });
  assert.deepStrictEqual([p.data.shown.length, p.data.totalPages], [0, 1]);
  p.setTab({ currentTarget: { dataset: { v: 'all' } } });
  assert.deepStrictEqual([p.data.shown.length, p.data.page], [5, 1]);
  // 朋友圈单页模式不翻页
  p.timeline = true; p.nextPage(); assert.strictEqual(p.data.page, 1);
  assert.match(read('pages/draw/draw.wxml'), /wx:if="\{\{tab !== 'next' && totalPages > 1\}\}" class="pager"/);
});

test('水平分 / 统计：同一组共享数组只算一次；换了数组、数组长度变了马上重算；结果和不缓存完全一样', () => {
  const { players, matches } = fixture(60);
  const profiles = profilesOf(players);
  const r1 = R.ratingsOf(matches, players);
  assert.strictEqual(R.ratingsOf(matches, players), r1, '同一组数组：直接用上次的结果');
  assert.deepStrictEqual(r1, R.computeRatings(matches, R.startLevelsFrom(players)));
  const s1 = S.playerStats(matches, players, profiles);
  assert.strictEqual(S.playerStats(matches, players, profiles), s1);
  assert.strictEqual(s1.ratings, r1, '统计和排行榜共用同一次水平分计算');
  // 不传 profiles、换 profiles：分开缓存（名次口径不同）
  const s2 = S.playerStats(matches, players);
  assert.notStrictEqual(s2, s1);
  assert.strictEqual(s2.ratings, r1);
  // 换了数组：重算，结果和直接算一样
  const m2 = matches.slice(0, 40);
  const r2 = R.ratingsOf(m2, players);
  assert.notStrictEqual(r2, r1);
  assert.deepStrictEqual(r2, R.computeRatings(m2, R.startLevelsFrom(players)));
  const p2 = players.map((x) => Object.assign({}, x, { level: 4 }));
  assert.notStrictEqual(R.ratingsOf(matches, p2), r1);
  assert.deepStrictEqual(R.ratingsOf(matches, p2), R.computeRatings(matches, R.startLevelsFrom(p2)));
  // 同一个数组里加了记录（复制版被改了）：长度不同就重算
  const mut = matches.slice();
  const before = S.playerStats(mut, players, profiles);
  mut.push(Object.assign({}, matches[0], { _id: 'extra' }));
  const after = S.playerStats(mut, players, profiles);
  assert.notStrictEqual(after, before);
  assert.strictEqual(after.map.alice.played + after.map.bob.played, before.map.alice.played + before.map.bob.played + 2, "第一场是 Alice 对 Bob，两人各多一场");
  // 没有数组（null）：照常算，不缓存
  assert.strictEqual(S.playerStats(null, null).total, 0);
});

test('共享的统计结果只读：球员主页、报名名单、排行榜都用过之后结果不变，再用一次和第一次一样', () => {
  const { players, matches } = fixture(60);
  const profiles = profilesOf(players);
  const st = S.playerStats(matches, players, profiles);
  const snap = JSON.stringify(st);
  const v1 = JSON.stringify(PV.playerView(profiles, players, matches, 'alice'));
  PV.playerView(profiles, players, matches, 'bob');
  players.forEach((p) => S.display(st, p.name, p, p.uid));
  // 排行页：按水平 / 本月进步 / 连胜各画一遍
  const def = loadDef('pages/rank/rank.js', { '../../utils/db': { profilesOf: () => profiles } });
  const rank = host(def);
  rank.setSource(matches, players, 'alice');
  assert.strictEqual(rank.ratings, st.ratings, '排行榜和球员主页共用同一次水平分计算');
  ['level', 'win', 'champ', 'active', 'streak', 'gain'].forEach((sort) => { rank.data.sort = sort; rank.render(); });
  // 「筛选」按钮上的文字（2026-11-29）：趣味榜单不分赛季不写范围；性别不限时不写；
  //   只有一个赛季（比赛全在今年，范围只有生涯）也不写范围，吃蛋 · 送蛋什么都没选时按钮上只有「筛选」（2026-12-08）
  const SE = require('../utils/season'), yr = SE.current(), last = String(Number(yr) - 1);
  const thisYear = matches.map((m) => Object.assign({}, m, { date: yr + m.date.slice(4) }));
  const flt = (r, sort, season, gender, view) => { Object.assign(r.data, { sort, season, gender, view: view || 'level' }); r.render(); return view ? r.data.eggFlt : r.data.fltText; };
  const one = host(def); one.setSource(thisYear, players, 'alice');
  assert.strictEqual(flt(one, 'level', 'all', 'all'), '按水平', '只有一个赛季：不写「生涯」');
  assert.strictEqual(flt(one, 'win', 'all', '女'), '按胜场 · 女');
  assert.strictEqual(flt(one, 'level', 'all', 'all', 'egg'), '', '吃蛋 · 送蛋什么都没选：只有「筛选」');
  assert.strictEqual(flt(one, 'level', 'all', '男', 'egg'), '男');
  const two = host(def); two.setSource(thisYear.concat([Object.assign({}, thisYear[0], { _id: 'old', date: last + '-06-01' })]), players, 'alice');
  assert.strictEqual(flt(two, 'level', 'all', 'all'), '生涯 · 按水平');
  assert.strictEqual(flt(two, 'win', yr, '女'), yr + ' 赛季 · 按胜场 · 女');
  assert.strictEqual(flt(two, 'streak', yr, 'all'), '连胜');
  assert.strictEqual(flt(two, 'champ', yr, 'all'), yr + ' 赛季 · 冠军', '冠军分赛季');
  assert.strictEqual(flt(two, 'level', 'all', 'all', 'egg'), '生涯');
  assert.ok(/<text wx:if="\{\{view === 'egg' \? eggFlt : fltText\}\}" class="flt-v">/.test(read('pages/rank/rank.wxml')), '没写选择时不留空的字块');
  // 吃蛋 · 送蛋（中间那一栏，按净额结算）：净额一样的同一档，档从多到少；每档一张称号表情蛋 + 还差几个升级（大家都看得到）；筛选按钮不写排序
  Object.assign(rank.data, { view: 'egg', sort: 'level', season: 'all', gender: 'all' }); rank.render();
  const [take, give] = rank.data.eggBoards;
  assert.deepStrictEqual([take.t, give.t, take.k, give.k], ['吃蛋榜', '送蛋榜', 'take', 'give']);
  const t = S.tally(matches, 'all');
  const net = S.eggNet(t);
  const faces = rank.data.eggFaces;
  [[take, net.take], [give, net.give]].forEach(([bd, val]) => {
    assert.strictEqual(bd.groups.reduce((s, g) => s + g.people.length, 0), bd.n);
    bd.groups.forEach((g, i) => {
      assert.ok(g.people.every((p) => val[p.key] === g.n));
      const min = g.n >= 4 ? 4 : g.n >= 2 ? 2 : 1;
      assert.strictEqual(g.tt, (bd.k === 'take' ? (g.n >= 4 ? '蛋王' : g.n >= 2 ? '常客' : '尝鲜') : (g.n >= 4 ? '蛋农大户' : g.n >= 2 ? '养鸡场' : '开张')), '档位称号');
      assert.ok(g.face === bd.k + min && /^data:image\/svg\+xml;base64,/.test(faces[g.face]), '每档一张称号表情蛋');
      const verb = bd.k === 'take' ? '吃' : '送';
      assert.strictEqual(g.hint, min === 4 ? '已经是最高称号' : min === 2 ? `再${verb} ${4 - g.n} 个${bd.k === 'take' ? '封「蛋王」' : '升「蛋农大户」'}` : `再${verb} 1 个升「${bd.k === 'take' ? '常客' : '养鸡场'}」`);
      if (i) assert.ok(g.n < bd.groups[i - 1].n);
    });
    // 称号图鉴：三档从低到高，门槛 1 个 / 2～3 个 / 4 个以上；这张榜上有人拿到的才点亮
    assert.deepStrictEqual(JSON.parse(JSON.stringify(bd.legend.map((x) => [x.face, x.range, x.got]))), [1, 2, 4].map((m, j) => [bd.k + m, ['1 个', '2～3 个', '4 个以上'][j], bd.groups.some((g) => g.face === bd.k + m)]));
  });
  const takeKeys = new Set(take.groups.flatMap((g) => g.people.map((p) => p.key)));
  assert.ok(give.groups.every((g) => g.people.every((p) => !takeKeys.has(p.key))), '净额结算后同一人不同时出现在吃蛋榜和送蛋榜');
  assert.deepStrictEqual(Object.keys(faces).sort(), ['even', 'give1', 'give2', 'give4', 'minus', 'none', 'plus', 'take1', 'take2', 'take4']);
  assert.deepStrictEqual([].concat(rank.data.eggBoards.map((b) => b.t)), ['吃蛋榜', '送蛋榜'], '只有两张榜：「驴棚」2026-12-27 用户要求删了');
  // 我的蛋账：本人的送出 / 吃下 / 蛋差，和榜单同一份统计
  const me = rank.data.eggMe, mg = t.bagel.alice || 0, mt = t.egg.alice || 0;
  assert.deepStrictEqual([me.give, me.take, me.diff], [mg, mt, mg - mt > 0 ? '+' + (mg - mt) : String(mg - mt)]);
  assert.ok(mg + mt > 0, '这组数据里本人有蛋');
  rank.data.view = 'level';
  assert.strictEqual(JSON.stringify(st), snap, '缓存的结果没被改动');
  assert.strictEqual(JSON.stringify(PV.playerView(profiles, players, matches, 'alice')), v1);
});

test('吃蛋 · 送蛋：我的蛋账（只给本人）按蛋差写一句话、换表情、标轴上的位置；表情蛋只用色板颜色、只写 ASCII（2026-12-08 合成版）', () => {
  const { players, matches } = fixture(30);
  const profiles = profilesOf(players);
  let fake = { champ: {}, bagel: {}, egg: {} };
  const def = loadDef('pages/rank/rank.js', { '../../utils/db': { profilesOf: () => profiles }, '../../utils/stats': Object.assign({}, S, { tally: () => fake }) });
  const rank = host(def);
  rank.setSource(matches, players, 'alice');
  rank.render();
  assert.strictEqual(rank.data.eggFaces, null, '只看水平排行：表情蛋图不传');
  rank.data.view = 'egg';
  const me = (give, take) => { fake = { champ: {}, bagel: { alice: give }, egg: { alice: take } }; rank.render(); const m = rank.data.eggMe; return [m.head, m.line, m.face, m.pos, m.fillL, m.fillW]; };
  assert.deepStrictEqual(me(2, 3), ['净吃 1 个蛋', '离「常客」还差 1 个，稳住', 'minus', 40, 40, 10]);
  assert.deepStrictEqual(me(3, 5), ['净吃 2 个蛋', '离「蛋王」还差 2 个，稳住', 'minus', 30, 30, 20]);
  assert.deepStrictEqual(me(1, 5), ['净吃 4 个蛋', '已经是「蛋王」了', 'minus', 10, 10, 40]);
  assert.deepStrictEqual(me(2, 0), ['净送 2 个蛋', '再送 2 个，升级「蛋农大户」', 'plus', 70, 50, 20]);
  assert.deepStrictEqual(me(5, 3), ['净送 2 个蛋', '再送 2 个，升级「蛋农大户」', 'plus', 70, 50, 20], '称号进度按净额 2 个算，不按累计送出 5 个');
  assert.deepStrictEqual(me(1, 1), ['蛋差打平', '吃送抵消，收支平衡', 'even', 50, 50, 0]);
  assert.deepStrictEqual(me(0, 0), ['还没碰过蛋', '干干净净，继续保持', 'none', 50, 50, 0]);
  assert.deepStrictEqual(me(9, 1), ['净送 8 个蛋', '已经是「蛋农大户」了', 'plus', 100, 50, 50], '超过 5 个停在轴的头上');
  assert.deepStrictEqual(me(0, 1), ['净吃 1 个蛋', '离「常客」还差 1 个，稳住', 'minus', 40, 40, 10]);
  // 净额结算榜单：alice 吃6送1→净吃5（蛋王），carl 吃3送0→净吃3（常客），bob 送4吃2→净送2（养鸡场）；打平的人两张榜都不上
  fake = { champ: {}, bagel: { alice: 1, bob: 4 }, egg: { alice: 6, bob: 2, carl: 3 } }; rank.render();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rank.data.eggBoards[0].groups.map((g) => [g.n, g.tt, g.face, g.hint]))), [[5, '蛋王', 'take4', '已经是最高称号'], [3, '常客', 'take2', '再吃 1 个封「蛋王」']]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rank.data.eggBoards[1].groups.map((g) => [g.n, g.tt, g.face, g.hint]))), [[2, '养鸡场', 'give2', '再送 2 个升「蛋农大户」']]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rank.data.eggBoards[0].legend.map((x) => x.got))), [false, true, true], '图鉴：吃蛋榜还没人「尝鲜」');
  // 全部人吃送打平：两张榜均为空，空提示写「大家的蛋都抵消打平了」，「我的蛋账」照常保留原始吃下/送出数
  fake = { champ: {}, bagel: { alice: 2, bob: 1 }, egg: { alice: 2, bob: 1 } }; rank.render();
  assert.strictEqual(rank.data.eggNone, true);
  assert.strictEqual(rank.data.eggNoneText, '大家的蛋都抵消打平了');
  assert.deepStrictEqual([rank.data.eggMe.give, rank.data.eggMe.take, rank.data.eggMe.head], [2, 2, '蛋差打平']);
  fake = { champ: {}, bagel: {}, egg: {} }; rank.render();
  assert.strictEqual(rank.data.eggNone, true);
  assert.strictEqual(rank.data.eggNoneText, '还没有人吃过蛋');
  assert.ok(!/驴|donkey/i.test(['pages/rank/rank.js', 'pages/rank/rank.wxml', 'pages/rank/rank.wxss', 'utils/egg-face.js', 'utils/stats.js'].map(read).join('')));
  // 表情蛋的 SVG：颜色都在 app.wxss 开头的色板里，只有 ASCII（base64 自己编）
  const EF = require('../utils/egg-face');
  const app = read('app.wxss');
  const pal = new Set((app.slice(0, app.indexOf('*/')).match(/#[0-9a-fA-F]{6}\b/g) || []).map((c) => c.toLowerCase()));
  Object.keys(EF.FACES).forEach((k) => {
    const svg = EF.svgOf(k);
    assert.ok(/^<svg [^>]*viewBox="0 -14 60 92"/.test(svg) && /^[\x20-\x7e]*$/.test(svg), k);
    // 同一个标签里属性不能重复（重复了整张图不显示：尝鲜那张脸出过）
    (svg.match(/<[a-zA-Z][^>]*>/g) || []).forEach((tag) => {
      const names = (tag.match(/\s([a-zA-Z:-]+)=/g) || []).map((x) => x.trim());
      assert.strictEqual(new Set(names).size, names.length, k + ' ' + tag);
    });
    (svg.match(/#[0-9a-fA-F]{6}\b/g) || []).forEach((c) => assert.ok(pal.has(c.toLowerCase()), k + ' ' + c));
  });
  assert.strictEqual(EF.uris(), EF.uris(), '只生成一次');
  assert.strictEqual(rank.sets.filter((o) => 'eggFaces' in o).length, 1, '表情蛋图只在第一次进这一栏时传一次');
  // 头带、王冠跟着榜走：黄绿只给送蛋 / 净送（正向），吃蛋 / 净吃淡砖红，打平 / 没碰过淡紫
  const band = { take1: 'DDA9A9', take2: 'DDA9A9', take4: 'DDA9A9', minus: 'DDA9A9', give1: 'C9E33A', give2: 'C9E33A', give4: 'C9E33A', plus: 'C9E33A', even: 'B9B9DA', none: 'B9B9DA' };
  Object.keys(band).forEach((k) => {
    const svg = EF.svgOf(k);
    assert.ok(svg.includes('#' + band[k]), k);
    assert.strictEqual(/#C9E33A/i.test(svg), band[k] === 'C9E33A', k + '：黄绿只给正向');
  });
  assert.ok(/fill="#DDA9A9" stroke="#A64848"/.test(EF.svgOf('take4')), '蛋王的王冠淡砖红');
});

test('排行页：只有一个赛季（比赛全在今年）时不列年份、筛选里不显示「范围」；有第二个年份才列出来，选过的赛季没了回到生涯', () => {
  const { players, matches } = fixture(30);
  const profiles = profilesOf(players);
  const def = loadDef('pages/rank/rank.js', { '../../utils/db': { profilesOf: () => profiles } });
  const rank = host(def);
  const SE = require('../utils/season');
  const one = matches.map((m) => Object.assign({}, m, { date: SE.current() + m.date.slice(4) }));
  rank.setSource(one, players, 'alice');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rank.data.seasons)), [{ label: '生涯', value: 'all' }], '只有今年：和生涯一样，不列');
  const old = one.concat([Object.assign({}, one[0], { _id: 'old', date: (Number(SE.current()) - 1) + '-06-01' })]);
  rank.setSource(old, players, 'alice');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rank.data.seasons.map((x) => x.value))), ['all', SE.current(), String(Number(SE.current()) - 1)]);
  rank.data.season = String(Number(SE.current()) - 1);
  rank.setSource(one, players, 'alice');
  assert.strictEqual(rank.data.season, 'all', '选过的赛季没了：回到生涯');
  assert.ok(/wx:if="\{\{\(view === 'egg' \|\| !seasonless\) && seasons\.length > 1\}\}"[\s\S]*?<view class="fs-k">范围<\/view>/.test(read('pages/rank/rank.wxml')), '只有一个赛季时不显示「范围」');
});

test('吃蛋 · 送蛋：本机没有比赛缓存时，比赛数据读到前不画「我的蛋账」（免得先写「还没碰过蛋」），读到后马上画', async () => {
  const { players, matches } = fixture(30);
  const profiles = profilesOf(players);
  const def = loadDef('pages/rank/rank.js', {
    '../../utils/db': { cachedMatchesOrNull: () => null, cachedPlayersFull: () => players, cachedProfile: () => ({ _openid: 'alice' }), profilesOf: () => profiles, matchesShared: async () => matches, playersShared: async () => players, myOpenid: async () => 'alice' },
  }, { hideShareMenu() {} });
  const rank = host(def);
  rank.onLoad();
  rank.data.view = 'egg'; rank.render();
  assert.strictEqual(rank.data.eggMe, null, '还不知道有没有比赛：先不画');
  await rank.load();
  const t = S.tally(matches, 'all');
  assert.ok(rank.data.eggMe && rank.data.eggMe.give === (t.bagel.alice || 0) && rank.data.eggMe.take === (t.egg.alice || 0), '读到后画出来');
});

test('亮点标签：H.tagsOf 按数组引用只算一次（核对水平分结果和条数），结果和 matchTags 一样、不改动输入', () => {
  const H = require('../utils/highlight');
  const { players, matches } = fixture(60);
  const ratings = R.ratingsOf(matches, players);
  const before = JSON.stringify(matches);
  const t1 = H.tagsOf(matches, ratings);
  assert.strictEqual(H.tagsOf(matches, ratings), t1, '同一组：直接用上次的结果');
  assert.deepStrictEqual(t1, H.matchTags(matches, ratings));
  assert.ok(Object.keys(t1).length > 0, '这组数据有亮点');
  assert.strictEqual(JSON.stringify(matches), before, '不改动共享的比赛数组');
  const r2 = R.computeRatings(matches, R.startLevelsFrom(players));
  assert.notStrictEqual(H.tagsOf(matches, r2), t1, '换了水平分结果：重算');
  const mut = matches.slice();
  const a = H.tagsOf(mut, ratings);
  mut.push(Object.assign({}, matches[0], { _id: 'extra', date: '2026-12-30', winner: 'b' }));
  const b = H.tagsOf(mut, ratings);
  assert.notStrictEqual(b, a, '条数变了：重算');
  assert.deepStrictEqual(b, H.matchTags(mut, ratings));
});

test('战绩页、比赛详情、排行榜共用同一次水平分计算，战绩页亮点同一次（传的都是共享的正式战绩数组）；比赛详情不再算亮点', async () => {
  const H = require('../utils/highlight');
  const { players, matches } = fixture(60);
  const pending = [Object.assign({}, matches[0], { _id: 'p1', status: 'pending' })];
  const all = matches.concat(pending);
  const ratings = R.ratingsOf(matches, players); // 排行榜：R.ratingsOf(matchesShared, playersShared)
  const tags = H.tagsOf(matches, ratings);
  // 战绩页：setSource 拿到共享的正式战绩就直接用它（不再自己 filter 出新数组）
  const idx = loadDef('pages/index/index.js', { '../../utils/db': { profilesOf: () => profilesOf(players) } });
  const ih = host(idx);
  assert.strictEqual(ih.setSource(all, players, 'alice', matches), true);
  assert.strictEqual(ih.src.deltas, ratings.deltas, '和排行榜同一次水平分');
  assert.strictEqual(ih.src.tags, undefined, '战绩卡不放亮点标签（2026-12-14），不再算');
  assert.strictEqual(ih.src.shown, all, '列表照样含待确认的');
  assert.strictEqual(ih.setSource(all, players, 'alice', matches), false, '引用都没变：不重算');
  // 本机缓存先画（还没有共享的正式战绩）：自己筛
  const ih2 = host(idx);
  ih2.setSource(all, players, 'alice');
  assert.strictEqual(ih2.src.tags, undefined);
  assert.ok(/db\.matchesShared \? db\.matchesShared\(\) : null/.test(read('pages/index/index.js')), 'load 里取共享的正式战绩');
  // 比赛详情：同样的共享数组照常读完；头卡不放亮点标签（2026-12-07），不再算
  const id = Object.keys(tags)[0];
  const rec = matches.find((m) => m._id === id);
  const md = loadDef('pkg-manage/match/match.js', {
    '../../utils/db': {
      cachedMatchesAll: () => [], cachedPlayersFull: () => [], cachedOpenid: () => '',
      fetchMatchState: async () => ({ match: rec, status: 'official', matchId: id, changes: [] }),
      playersShared: async () => players, myOpenid: async () => 'alice', matchesShared: async () => matches,
    },
    '../../utils/member': { knownActive: () => false, isAdminLocal: () => false },
  });
  const mh = host(md);
  mh.id = id;
  await mh.load();
  assert.ok(mh.data.ready && mh.data.m, '照常读完');
  assert.ok(!('tags' in mh.data), '比赛详情不放亮点标签');
});

module.exports = T;

test('排行页：云端结果和本机缓存画的一样就不再 setData，变了马上画（领奖台不做入场动画，2026-12-06）；切筛选马上画', async () => {
  const { players, matches } = fixture(40);
  const profiles = profilesOf(players);
  const filename = path.join(ROOT, 'pages/rank/rank.js');
  let def;
  vm.runInNewContext(read('pages/rank/rank.js'), {
    require: (id) => (id === '../../utils/db' ? { profilesOf: () => profiles } : createRequire(filename)(id)), wx: {}, console,
    setTimeout, clearTimeout, Date,
    Page: (d) => { def = d; }, getCurrentPages: () => [],
  });
  const rank = host(def);
  const tops = () => (rank.sets || []).filter((o) => 'top' in o).length;
  rank.setSource(matches, players, 'alice'); rank.render();
  assert.strictEqual(tops(), 1, '本机缓存先画出来');
  rank.setSource(matches.slice(), players, 'alice'); rank.render();
  assert.strictEqual(tops(), 1, '云端内容一样（换了数组）：不再 setData');
  const more = matches.concat(fixture(12).matches.map((m) => Object.assign({}, m, { _id: 'n' + m._id })));
  rank.setSource(more, players, 'alice'); rank.render();
  assert.strictEqual(tops(), 2, '内容变了马上画');
  rank.data.sort = 'win'; rank.render();
  assert.strictEqual(tops(), 3, '切筛选马上画');
});

test('排行页：上拉加载过，再点当前的筛选回到前 10 名，之后照常能继续加载', () => {
  const people = Array.from({ length: 28 }, (_, i) => ({ uid: 'u' + i, name: '球友' + i, self: true, shown: true, gender: 'm', level: 3 }));
  const matches = ID.normalizeMatches(people.map((p, i) => { const q = people[(i + 1) % 28]; return { _id: 'm' + i, type: 'single', a: [p.name], b: [q.name], aIds: [p.uid], bIds: [q.uid], winner: 'a', sets: [{ a: 6, b: i % 5 }], date: '2026-05-01', createdAt: i }; }), people);
  const profiles = profilesOf(people), filename = path.join(ROOT, 'pages/rank/rank.js');
  let def, timer = null;
  vm.runInNewContext(read('pages/rank/rank.js'), {
    require: (id) => (id === '../../utils/db' ? { profilesOf: () => profiles } : createRequire(filename)(id)), wx: {}, console,
    setTimeout: (f) => { timer = f; return 1; }, clearTimeout() {}, Date, Page: (d) => { def = d; }, getCurrentPages: () => [],
  });
  const rank = host(def);
  rank.setData = function (o) { Object.keys(o).forEach((k) => { const m = /^ranked\[(\d+)\]$/.exec(k); if (m) this.data.ranked[m[1]] = o[k]; else this.data[k] = o[k]; }); };
  rank.setSource(matches, people, 'u0'); rank.limit = 10; rank.render();
  assert.strictEqual(rank.rest.length, 25);
  const more = () => { rank.loadMore(); timer(); };
  more();
  assert.strictEqual(rank.data.ranked.length, 20);
  rank.pick('sort', { currentTarget: { dataset: { v: rank.data.sort } } });
  assert.deepStrictEqual([rank.data.ranked.length, rank.data.more], [10, true]);
  more();
  assert.strictEqual(rank.data.ranked.length, 20);
});

test('setChanged：只把和页面上不一样的字段交给 setData；路径字段、同一个对象照传；全一样不调 setData 但照样回调（2026-12-05 安卓卡顿）', async () => {
  const { setChanged } = require('../utils/set-changed');
  const page = { data: { a: 1, list: [{ x: 1 }], o: { k: 'v' }, s: 'x' }, sets: [], setData(o, cb) { this.sets.push(o); Object.assign(this.data, o); if (cb) cb(); } };
  assert.strictEqual(setChanged(page, { a: 1, list: [{ x: 1 }], s: 'x' }), 0, '内容一样（换了数组）：不传');
  assert.strictEqual(page.sets.length, 0);
  let called = 0;
  setChanged(page, { a: 1 }, () => { called++; });
  await Promise.resolve();
  assert.strictEqual(called, 1, '没传也照样回调');
  assert.strictEqual(setChanged(page, { a: 2, list: [{ x: 1 }], s: 'x', 'o.k': 'w' }), 2);
  assert.deepStrictEqual(Object.keys(page.sets[0]), ['a', 'o.k'], '只传变了的和路径字段，顺序不变');
  const same = page.data.o;
  assert.strictEqual(setChanged(page, { o: same }), 1, '同一个对象可能被原地改过：照传');
  assert.strictEqual(setChanged(page, { n: null, u: undefined }), 1, 'null 第一次出现要传，undefined 和没有一样');
  // 先显示、后更正的页面：云端读完的重画都走 setChanged
  ['pages/index/index.js', 'pages/draw/draw.js', 'components/player-home/player-home.js', 'pages/racket/racket.js',
    'pkg-manage/history/history.js', 'pkg-tools/racket-view/racket-view.js', 'pkg-manage/match/match.js'].forEach((f) => {
    assert.ok(/require\('\.\.\/\.\.\/utils\/set-changed'\)/.test(read(f)) && /setChanged\(this, /.test(read(f)), f);
  });
});

test('分段切换（utils/seg.js）：先只改滑块和选中的字，这一帧画完（setData 回调）再换内容；连点两下只换最后一次（2026-12-05 安卓卡顿）', () => {
  const { segSwitch } = require('../utils/seg');
  const cbs = [];
  const page = { data: { tab: 'a', tabSeg: 'a' }, sets: [], setData(o, cb) { this.sets.push(o); Object.assign(this.data, o); if (cb) cbs.push(cb); } };
  segSwitch(page, { tabSeg: 'b' }, () => page.setData({ tab: 'b' }));
  assert.deepStrictEqual(page.sets, [{ tabSeg: 'b' }], '先只动滑块');
  assert.strictEqual(page.data.tab, 'a', '内容还没换');
  segSwitch(page, { tabSeg: 'c' }, () => page.setData({ tab: 'c' }));
  cbs.forEach((f) => f());
  assert.strictEqual(page.data.tab, 'c', '只换最后一次');
  assert.strictEqual(page.sets.filter((o) => 'tab' in o).length, 1);
  // 分段的滑块和选中的字只看分段专用的字段，不看内容字段
  [['pages/index/index.wxml', 'filterSeg'], ['pages/draw/draw.wxml', 'tabSeg'], ['pages/rank/rank.wxml', 'viewSeg'],
    ['pages/draw-view/draw-view.wxml', 'tabSeg'], ['pages/draw-view/draw-view.wxml', 'schSeg'], ['pkg-manage/components/cup-board/cup-board.wxml', 'whichIdx'],
    ['pkg-manage/members/members.wxml', 'tabIdx'], ['pkg-manage/members/members.wxml', 'opsTabIdx']].forEach(([f, k]) => {
    assert.ok(new RegExp('class="seg-item[^"]*\\{\\{' + k + ' ===').test(read(f)), f + ' ' + k);
  });
  // 排行页「全部 / 单打 / 双打」是轻选项（不是分段），选中的样子同样只看 filterSeg
  assert.ok(/class="type-chip \{\{filterSeg === item\.value/.test(read('pages/rank/rank.wxml')));
});

test('先画页面用的数据（2026-12-08 提速）：这次启动已经从云端读到过，就直接给内存里的共享数组、不读本机存储；还没读到过（重新打开小程序）读本机缓存', async () => {
  const createEnv = require('./mock-cloud');
  const env = createEnv(); env.load();
  env.members([['alice', 'Alice'], ['bob', 'Bob']]);
  env.put('draws', { _id: 'd1', _openid: 'alice', title: 'T', status: 'drawn', type: 'single', mode: 'bracket', size: 2, entrants: ['Alice', 'Bob'], lines: [{ name: 'Alice' }, { name: 'Bob' }], createdAt: 1 });
  for (let i = 0; i < 6; i++) env.put('matches', { _id: 'm' + i, _openid: 'alice', a: ['Alice'], b: ['Bob'], aIds: ['alice'], bIds: ['bob'], winner: 'a', sets: [{ a: 6, b: i }], date: '2026-10-0' + (i + 1), createdAt: i });
  const saved = { wx: global.wx, pages: global.getCurrentPages };
  const storage = { member_ok_at: Date.now(), my_openid: 'alice' };
  let reads = 0;
  global.wx = {
    getStorageSync: (k) => { if (/^cache_/.test(k)) reads++; return storage[k]; },
    setStorageSync: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)); },
    setStorage({ key, data, success }) { setTimeout(() => { storage[key] = JSON.parse(JSON.stringify(data)); if (success) success(); }, 0); },
    removeStorageSync: (k) => { delete storage[k]; }, getStorageInfoSync: () => ({ keys: Object.keys(storage) }),
    cloud: { callFunction: async ({ data }) => ({ result: await env.call('alice', data.action, data) }) },
  };
  global.getCurrentPages = () => [];
  Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
  try {
    const db = require(path.join(ROOT, 'utils/db.js'));
    assert.strictEqual(db.sharedNow(), null, '这次启动还没读到过');
    assert.strictEqual(db.firstMatchesOrNull(), null, '本机也没缓存：还不知道');
    const [off, all, players, draws] = await Promise.all([db.matchesShared(), db.matchesAllShared(), db.playersShared(), db.drawsShared()]);
    await new Promise((r) => setTimeout(r, 0)); // 等本机缓存异步写完
    reads = 0;
    const now = db.sharedNow();
    assert.ok(now.official === off && now.all === all && now.players === players, '就是共享的那几个数组');
    assert.ok(db.firstMatchesOrNull() === off && db.firstDraws() === draws);
    assert.strictEqual(reads, 0, '不读本机存储');
    // 过了缓存期重新读、云端没变：还是同一个数组（页面比较引用就不再重算）
    require(path.join(ROOT, 'utils/memo.js')).invalidate();
    assert.strictEqual(await db.matchesShared(), off);
    assert.strictEqual(db.sharedNow().official, off);
    // 重新打开小程序（内存里的没了）：先读本机缓存（复制版）
    Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
    const db2 = require(path.join(ROOT, 'utils/db.js'));
    assert.strictEqual(db2.sharedNow(), null);
    const c = db2.firstMatchesOrNull();
    assert.ok(Array.isArray(c) && c !== off && c.length === off.length, '读本机缓存');
    assert.ok(db2.firstDraws() !== draws);
  } finally {
    global.wx = saved.wx; global.getCurrentPages = saved.pages;
    Object.keys(require.cache).forEach((k) => { if (k.startsWith(path.join(ROOT, 'utils'))) delete require.cache[k]; });
  }
});

test('战绩页、排行页、球员主页、球风数据、全部比赛、比赛详情：内存里有共享数据就直接用它画第一帧（不读本机存储），云端回来是同一批数组就不再重算、不再重画（2026-12-08 提速）', async () => {
  const { players, matches } = fixture(40);
  const profiles = profilesOf(players);
  let cacheReads = 0;
  const cached = (v) => () => { cacheReads++; return v; };
  const db = {
    sharedNow: () => ({ official: matches, all: matches, players }),
    cachedMatchesOrNull: cached(matches.slice()), cachedMatchesAll: cached(matches.slice()), cachedMatches: cached(matches.slice()), cachedPlayersFull: cached(players.slice()), cachedProfiles: cached(profiles),
    cachedOpenid: () => 'alice', cachedProfile: () => ({ _openid: 'alice', name: 'Alice' }),
    profilesOf: (p) => (p === players ? profiles : {}),
    matchesShared: async () => matches, matchesAllShared: async () => matches, playersShared: async () => players, myOpenid: async () => 'alice',
    fetchMatchState: async (id) => ({ match: matches.find((m) => m._id === id), status: 'official', matchId: id, changes: [] }),
  };
  const member = { knownActive: () => true, isAdminLocal: () => false, statusCached: async () => ({ status: 'active' }) };
  const deps = { '../../utils/db': db, '../../utils/member': member };
  const wx = { hideShareMenu() {}, setNavigationBarTitle() {}, nextTick: (f) => f() };
  // 排行页
  const rank = host(loadDef('pages/rank/rank.js', deps, wx));
  rank.onLoad();
  const tops = () => (rank.sets || []).filter((o) => 'top' in o).length;
  const ratings = rank.ratings;
  assert.strictEqual(tops(), 1, '第一帧画出来');
  await rank.load();
  assert.strictEqual(tops(), 1, '云端回来同一批：不再画');
  assert.strictEqual(rank.ratings, ratings, '水平分没重算');
  // 战绩页
  const idx = host(loadDef('pages/index/index.js', deps, wx));
  idx.onLoad();
  const src = idx.src;
  assert.strictEqual(src.shown, matches);
  await idx.load();
  assert.strictEqual(idx.src, src, '没重算');
  // 球员主页（组件）
  const ph = loadDef('components/player-home/player-home.js', deps, wx);
  const home = host(ph, { uid: 'bob' }, ph.methods);
  home.triggerEvent = () => {};
  await home.load();
  assert.ok(home.data.recent.length && home.data.isSelf === false, '第一帧就有近期比赛，也认得出不是本人（本人 ID 先用本机记着的）');
  const n = home.sets.length;
  await home.load();
  assert.strictEqual(home.sets.length, n + 1, '再读一次同一批数据：只有 loaded 一次 setData');
  // 球风数据、全部比赛
  const rp = host(loadDef('pkg-tools/report/report.js', deps, wx));
  rp.onLoad({ uid: 'alice' });
  const sig = rp.renderedSig;
  await rp.load();
  assert.ok(sig && rp.renderedSig === sig && rp.srcRef.m === matches);
  const hs = host(loadDef('pkg-manage/history/history.js', deps, wx));
  hs.onLoad({ uid: 'alice' });
  const rows = hs.rows;
  await hs.load();
  assert.strictEqual(hs.rows, rows, '全部比赛没重算');
  // 比赛详情
  const md = host(loadDef('pkg-manage/match/match.js', deps, wx));
  md.id = matches[3]._id;
  md.preview();
  assert.ok(md.data.m && md.data.cmp, '第一帧画出记分牌和双方数据');
  assert.strictEqual(cacheReads, 0, '都没读本机存储');
});

test('活动首页读完数据后趁空闲先算好水平分和亮点（2026-12-08）：用这次云端读到的共享数据（和战绩页、排行榜、球员主页同一次），不马上算；数据没变不再算，期间又变了等下次', async () => {
  const H = require('../utils/highlight');
  const { players, matches } = fixture(30);
  const timers = [], calls = [];
  let got = null;
  const spyR = { ratingsOf: (m, p) => { calls.push(['r', m, p]); got = R.ratingsOf(m, p); return got; } };
  const spyH = { tagsOf: (m, r) => { calls.push(['h', m, r]); return H.tagsOf(m, r); } };
  let now = { official: matches, all: matches, players };
  const filename = path.join(ROOT, 'pages/draw/draw.js');
  let def;
  vm.runInNewContext(read('pages/draw/draw.js'), {
    require: (id) => ({ '../../utils/db': { sharedNow: () => now }, '../../utils/rating': spyR, '../../utils/highlight': spyH }[id] || createRequire(filename)(id)),
    wx: {}, console, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    Page: (d) => { def = d; }, getCurrentPages: () => [],
  });
  assert.ok(/if \(!stale\) this\.warmLater\(matches\);/.test(read('pages/draw/draw.js')), '只用这次云端读到的（有一项没读到不算）');
  const page = host(def);
  page.warmLater(matches);
  assert.ok(calls.length === 0 && timers.length === 1 && timers[0].ms >= 500, '不马上算：等首页画完、手上没在操作');
  timers[0].f();
  assert.deepStrictEqual(calls.map((c) => c[0]), ['r', 'h']);
  assert.ok(calls[0][1] === matches && calls[0][2] === players && calls[1][1] === matches && calls[1][2] === got, '用共享数据');
  assert.strictEqual(R.ratingsOf(matches, players), got, '各页面拿到的就是先算好的这一份');
  page.warmLater(matches);
  assert.strictEqual(timers.length, 1, '数据没变不再算');
  page.warmLater(matches.slice());
  now = { official: matches.slice(), all: matches, players }; // 等的期间又读到了新的
  timers[1].f();
  assert.strictEqual(calls.length, 2, '期间数据又变了：这次不算，等下次读完');
});

test('高频组件合并 observers 与单次 setData（pl-av / rk-art / member-sheet）+「我的」页 refreshAll 合流单次 setData', async () => {
  // 1. <pl-av>：复合 observers，attached 一次同时写入 initial / color / url / wait / g
  const plDef = loadDef('components/pl-av/pl-av.js', {
    '../../utils/photo': { fileOf: () => '', peek: () => '', subs: new Set() },
  });
  assert.ok(plDef.observers && plDef.observers['uid, name, gender'], 'pl-av 使用复合 observers');
  assert.ok(!plDef.properties.uid.observer && !plDef.properties.name.observer && !plDef.properties.gender.observer, 'pl-av 不再写三个独立 observer');
  const av = host(plDef, { uid: 'u1', name: '小明', gender: '男' }, plDef.methods);
  plDef.observers['uid, name, gender'].call(av); // 挂载前触发不应 setData
  assert.strictEqual((av.sets || []).length, 0);
  plDef.lifetimes.attached.call(av);
  assert.strictEqual(av.sets.length, 1, '挂载只调 1 次 setData 同时写入首字、颜色和性别角标');
  assert.deepStrictEqual([av.data.initial, av.data.g], ['小', 'm']);

  // 2. <rk-art>：复合 observers，初始不预生成空拍 SVG，切拍单次 setData
  const rkDef = loadDef('components/rk-art/rk-art.js');
  assert.strictEqual(rkDef.data.uri, '', '模块加载时不提前生成会被覆盖的空拍 SVG');
  assert.ok(rkDef.observers && rkDef.observers['brand, model, look, upright, laid, fine'], 'rk-art 使用复合 observers');
  const rk = host(rkDef, { brand: 'wilson', model: 'Clash', upright: true }, rkDef.methods);
  rkDef.observers['brand, model, look, upright, laid, fine'].call(rk);
  assert.strictEqual((rk.sets || []).length, 0, '挂载前不画');
  rkDef.lifetimes.attached.call(rk);
  assert.strictEqual(rk.sets.length, 1, '挂载只画 1 次');
  assert.ok(/^data:image\/svg\+xml;base64,/.test(rk.data.uri));

  // 3. <member-sheet>：搜索输入与换场景清搜索均合并为单次 setData
  const msDef = loadDef('pkg-manage/components/member-sheet/member-sheet.js');
  assert.ok(msDef.observers && msDef.observers['title, list']);
  const sh = host(msDef, { title: '添加报名', list: [{ uid: 'a', name: 'Alice' }, { uid: 'b', name: 'Bob' }] }, msDef.methods);
  msDef.lifetimes.attached.call(sh);
  assert.strictEqual(sh.sets.length, 1);
  sh.onQ({ detail: { value: 'bo' } });
  assert.strictEqual(sh.sets.length, 2, '输入搜索只 1 次 setData 同时更新 q 与 shown');
  assert.deepStrictEqual([sh.data.q, sh.data.shown.map((x) => x.uid)], ['bo', ['b']]);
  sh.data.title = '选择搭档';
  msDef.observers['title, list'].call(sh);
  assert.strictEqual(sh.sets.length, 3, '换场景清空搜索词 + 刷新列表合为 1 次 setData');
  assert.deepStrictEqual([sh.data.q, sh.data.shown.length], ['', 2]);

  // 4. pages/me refreshAll：5 路并发拉取合并成最多 1 次 setData；数据没变再刷 0 次 setData
  const year = new Date().getFullYear();
  const meDef = loadDef('pages/me/me.js', {
    '../../utils/member': { statusCached: async () => ({ uid: 'u1', isAdmin: true, joinedAt: 100 }) },
    '../../utils/archive': { list: async () => [{ id: 'g1' }], training: async () => ({ goals: [{ year: String(year), matches: 20, level: 0, hours: 0 }], logs: [] }) },
    '../../utils/cloud': { cached: async () => ({ list: [] }) },
    '../../utils/db': { myOpenid: async () => 'u1' },
    '../../utils/rackets': { load: async () => ({ rackets: [{ id: 'r1', no: 1, brand: 'wilson', model: 'Clash', status: 'active', remind: {} }], logs: [] }) },
  }, { setStorage() {} });
  const pg = host(meDef);
  await pg.refreshAll();
  assert.strictEqual(pg.sets.length, 1, '5 路数据全部合并为 1 次 setData');
  assert.deepStrictEqual([pg.data.myId, pg.data.isAdmin, pg.data.joinedAt, pg.data.equip.name], ['u1', true, 100, 'Wilson Clash']);
  await pg.refreshAll();
  assert.strictEqual(pg.sets.length, 1, '缓存未变再次刷新：0 次 setData');
});
