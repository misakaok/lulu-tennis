// 球员主页顶部的「LULU 球员卡」：比赛等级 / 自评等级分开标注、待定级；排名和排行榜一致并遵守公开展示授权
// （报名名单、战绩页「我的」卡片的名次也是同一个口径：S.playerStats 的 boardRank）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const ID = require('../utils/ident');
const PV = require('../utils/player');
const R = require('../utils/rating');
const T = [];
const test = (name, fn) => T.push({ name, fn });
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const m = (id, a, b, aIds, bIds, winner, date) => ({ _id: id, a, b, aIds, bIds, winner, sets: [{ a: winner === 'a' ? 6 : 2, b: winner === 'a' ? 2 : 6 }], date, createdAt: id.length });
// Ann（同意公开）、Bob（不同意，水平最高）、Cat（同意）、Dan（还没选）、Eve（同意，没有比赛、没填自评）
const players = [
  { name: 'Ann', uid: 'ann', self: true, level: 3, gender: 'f', shown: true },
  { name: 'Bob', uid: 'bob', self: true, level: 4, gender: 'm', shown: false },
  { name: 'Cat', uid: 'cat', self: true, level: 2.5, gender: 'f', shown: true },
  { name: 'Dan', uid: 'dan', self: true, level: 3, gender: 'm' },
  { name: 'Eve', uid: 'eve', self: true, gender: 'f', shown: true },
];
const profiles = {};
players.forEach((p) => { profiles[p.uid] = { uid: p.uid, name: p.name, gender: p.gender, level: typeof p.level === 'number' ? p.level : null, shown: p.shown === true }; });
const raw = [];
for (let i = 0; i < 6; i++) {
  raw.push(m('b' + i, ['Bob'], ['Ann'], ['bob'], ['ann'], 'a', '2026-10-0' + (i + 1)));
  raw.push(m('a' + i, ['Ann'], ['Cat'], ['ann'], ['cat'], i < 5 ? 'a' : 'b', '2026-10-1' + i));
}
raw.push(m('d0', ['Dan'], ['Cat'], ['dan'], ['cat'], 'a', '2026-10-20'));
const ms = ID.normalizeMatches(raw, players);

test('「我的」球员卡（12-13 方案 A）与球友主页：都不显示上一场涨跌；「我的」卡不放自评等级和「定级中」标签，近 5 场上面写「近 5 场」；球友主页有比赛等级就不显示自评等级', () => {
  const xml = read('components/player-home/player-home.wxml');
  const mine = xml.slice(xml.indexOf('<block wx:if="{{mine}}">'), xml.indexOf('<block wx:elif="{{view.profile}}">'));
  const other = xml.slice(xml.indexOf('<block wx:elif="{{view.profile}}">'));
  assert.ok(!/自评等级|上一场|定级中|view\.level\.self|view\.level\.last|provisional/.test(mine), '「我的」卡不放自评等级、上一场、定级中');
  assert.ok(/<text class="pm-fl">近 \{\{form\.length\}\} 场<\/text>/.test(mine));
  assert.ok(!/上一场|view\.level\.last|pc-last/.test(other), '球友主页不显示上一场');
  assert.ok(other.includes(`<view wx:if="{{statsKnown && view.level.match === '待定级'}}" class="pc-self">自评等级`), '球友主页：确认没有比赛等级的才显示自评等级，数据没读到时先不显示');
  assert.strictEqual(other.split('view.level.self}}').length, 2, '自评等级只有这一处');
});

test('「我的」头卡写「加入 LULU 第 N 天」：只给本人、按北京时间的日期算（加入当天是第 1 天）；第一帧用本机记着的，退出成员身份时一起清掉', () => {
  const xml = read('components/player-home/player-home.wxml'), js = read('components/player-home/player-home.js');
  assert.ok(/<view wx:if="\{\{isSelf && joinDays\}\}" class="pm-join">加入 LULU 第 <text class="pm-join-n">\{\{joinDays\}\}<\/text> 天<\/view>/.test(xml), '「我的」球员卡：名字下面');
  const setJoin = new Function('Date', 'return function () {' + /setJoin\(\) \{([\s\S]*?)\n    \},/.exec(js)[1] + '}')({ now: () => Date.parse('2026-12-10T01:00:00+08:00') });
  const days = (t) => { const c = { data: { joined: t, joinDays: -1 }, setData(d) { Object.assign(this.data, d); } }; setJoin.call(c); return c.data.joinDays; };
  assert.strictEqual(days(Date.parse('2026-12-10T00:30:00+08:00')), 1);
  assert.strictEqual(days(Date.parse('2026-12-09T23:59:00+08:00')), 2, '北京时间过了零点就算第二天');
  assert.strictEqual(days(Date.parse('2025-12-10T20:00:00+08:00')), 366);
  assert.strictEqual(days(0), 0, '不知道加入时间就不显示');
  assert.ok(/joined_at/.test(read('utils/member.js')) && /getStorageSync\('joined_at'\)/.test(read('pages/me/me.js')));
});

test('球员卡：比赛等级和自评等级分开标注，没有比赛 / 没填自评的写「待定级」；定级中照常标出', () => {
  const ann = PV.playerView(profiles, players, ms, 'ann');
  const r = R.computeRatings(ms, R.startLevelsFrom(players)).players.ann;
  assert.strictEqual(ann.level.match, R.fmt(r.level));
  assert.strictEqual(ann.level.self, '3.0');
  assert.strictEqual(ann.level.provisional, false);
  const eve = PV.playerView(profiles, players, ms, 'eve');
  assert.strictEqual(eve.level.match, '待定级'); assert.strictEqual(eve.level.self, '待定级'); assert.strictEqual(eve.level.tier, '');
  assert.deepStrictEqual([eve.stats.rank, eve.stats.matches, eve.stats.rate], ['暂无', '暂无', '暂无']);
  const dan = PV.playerView(profiles, players, ms, 'dan');
  assert.strictEqual(dan.level.provisional, true); assert.strictEqual(dan.level.played, 1); assert.strictEqual(dan.level.self, '3.0');
  // 场数、胜率和生涯战绩（utils/career.js）同一套计算
  const c = require('../utils/career').career(ms, 'ann', 'Ann', [], {});
  assert.strictEqual(ann.stats.matches, String(c.played));
  assert.strictEqual(ann.stats.rate, c.rate + '%');
  // 全部比赛页顶部数字卡：胜、负和生涯战绩一致；没比赛是 0
  assert.deepStrictEqual([ann.stats.win, ann.stats.lose], [String(c.win), String(c.lose)]);
  assert.deepStrictEqual([eve.stats.win, eve.stats.lose], ['0', '0']);
});

test('不那么素：全部比赛顶部数字卡；这些页面不用 emoji', () => {
  const hist = read('pkg-manage/history/history.wxml');
  assert.ok(/class="hs"/.test(hist) && ['场数', '胜', '负', '胜率'].every((l) => hist.indexOf(`<text class="hs-l">${l}</text>`) >= 0));
  // 界面上不用彩色 emoji（和 3D 配图风格不搭）：冠军用黄绿标签 / 奖杯插画，名次用金银铜奖牌图标（图片）；✓ ★ ✕ 这类单色符号可以
  const files = [];
  for (const dir of ['pages', 'pkg-tools', 'pkg-manage', 'components', 'pkg-manage/components']) {
    for (const d of fs.readdirSync(path.join(__dirname, '..', dir))) {
      for (const ext of ['wxml', 'js']) { const f = `${dir}/${d}/${d}.${ext}`; if (fs.existsSync(path.join(__dirname, '..', f))) files.push(f); }
    }
  }
  files.push('utils/career.js');
  for (const f of files) {
    const code = read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$|<!--[\s\S]*?-->/gm, '');
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(code), f + ' 里不要彩色 emoji');
  }
});

test('名次口径：球员卡、报名名单、战绩页卡片都和排行榜（生涯 · 全部 · 按水平）一致，只在同意公开展示的账号里排；没同意的显示「未公开」', async () => {
  const store = {};
  const pr = players.map((p) => Object.assign({}, p));
  const page = (() => {
    const filename = path.resolve(__dirname, '../pages/rank/rank.js');
    let def;
    vm.runInNewContext(read('pages/rank/rank.js'), {
      require: (id) => (id === '../../utils/db'
        ? { cachedMatches: () => ms, cachedMatchesOrNull: () => ms, cachedPlayersFull: () => pr, cachedProfile: () => null, profilesOf: () => profiles }
        : createRequire(filename)(id)),
      wx: { getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = v; }, hideShareMenu() {} }, Page: (d) => { def = d; }, console, Date,
    });
    return Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } });
  })();
  page.onLoad();
  const board = {};
  page.list.forEach((p) => { board[p.uid] = '#' + p.rank; });
  assert.deepStrictEqual(Object.keys(board).sort(), ['ann', 'cat'], '排行榜只有同意公开的');
  for (const uid of ['ann', 'cat']) assert.strictEqual(PV.playerView(profiles, players, ms, uid).stats.rank, board[uid], uid);
  // 报名名单（S.display）和战绩页「我的」卡片用同一个名次
  const S = require('../utils/stats');
  const st = S.playerStats(ms, players, profiles);
  for (const uid of ['ann', 'cat']) assert.strictEqual(S.display(st, profiles[uid].name, profiles[uid], uid).rank, '第 ' + board[uid].slice(1) + ' 名', uid);
  assert.strictEqual(S.display(st, 'Bob', profiles.bob, 'bob').rank, '未公开');
  assert.strictEqual(S.display(st, 'Eve', profiles.eve, 'eve').rank, '暂无');
  assert.strictEqual(S.playerStats(ms, players).map.cat.boardRank, st.map.cat.boardRank, '不传 profiles 时用球员列表里的授权');
  // 活动详情的报名名单：球员列表是复制版、本机还没有资料缓存（新装 / 清缓存）时，名次照样和排行榜一致
  let su = null;
  const dv = (() => {
    const filename = path.resolve(__dirname, '../pages/draw-view/draw-view.js');
    let def;
    vm.runInNewContext(read('pages/draw-view/draw-view.js'), {
      require: (id) => (id === '../../utils/db'
        ? { fetchSignups: async () => [], mySignup: async () => null, playersShared: async () => { throw new Error('网络异常'); }, cachedPlayersFull: () => JSON.parse(JSON.stringify(players)), cachedMatches: () => ms, cachedMatchesOrNull: () => ms, profilesOf: () => ({}), cachedProfiles: () => ({}) }
        : createRequire(filename)(id)),
      wx: {}, Page: (d) => { def = d; }, console, Date, setTimeout, clearTimeout,
    });
    return Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); if (p.signups) su = p.signups; } });
  })();
  dv.id = 'x';
  await dv.loadSignups({ _id: 'x', status: 'signup', mode: 'bracket', size: 8 }, ms, [
    { _id: 's1', drawId: 'x', name: 'Cat', _openid: 'cat', createdAt: 1 }, { _id: 's2', drawId: 'x', name: 'Bob', _openid: 'bob', createdAt: 2 },
  ]);
  const rk = {};
  su.forEach((g) => g.members.forEach((p) => { rk[p.uid] = p.rank; }));
  assert.deepStrictEqual(rk, { cat: '第 ' + board.cat.slice(1) + ' 名', bob: '未公开' });
  // 名字下一行不写「排名」「战绩」标签，没同意公开的写「排名未公开」
  const meta = {};
  su.forEach((g) => g.members.forEach((p) => { meta[p.uid] = p.meta; }));
  assert.match(meta.cat, /^第 \d+ 名 · \d+ 胜 \d+ 负$/);
  assert.match(meta.bob, /^排名未公开 · \d+ 胜 \d+ 负$/);
  assert.match(read('pages/draw-view/draw-view.wxml'), /<block wx:if="\{\{p\.meta\}\}"><text class="su-rk">\{\{p\.metaRank\}\}<\/text><text>· \{\{p\.metaRec\}\}<\/text><\/block><block wx:else>\{\{p\.statsWait \? '' : '还没有正式比赛'\}\}<\/block>/, '没打过正式比赛的写一句说明，不写两个「暂无」；比赛还没读到时先空着；名次一格固定宽，胜负上下对齐');
  assert.deepStrictEqual(su.map((g) => g.members.map((p) => p.metaRank + ' · ' + p.metaRec === p.meta)), su.map((g) => g.members.map(() => true)));
  assert.strictEqual(dv.data.rkW, 4, '名单里有「排名未公开」：名次一格按最宽的 5 个字留宽');
  // 退赛名单：名字一格按最长的名字留宽（汉字 26、字母 17 rpx），最多 182rpx，说明文字上下对齐
  dv.d = { entrants: [] };
  dv.applyRequests({ list: [{ type: 'withdraw', status: 'pending', entrant: '阿杰' }], withdrawals: [{ entrant: 'Momo橙子', stage: 'group', policy: 'walkover' }, { entrant: '林', stage: 'knockout' }], owner: true, myEntrants: [] });
  assert.strictEqual(dv.data.wdW, 4 * 17 + 2 * 26);
  dv.applyRequests({ list: [], withdrawals: [{ entrant: '一二三四五六七八九十', stage: 'knockout' }], owner: true, myEntrants: [] });
  assert.strictEqual(dv.data.wdW, 182, '名字特别长的不留那么宽，照常往后推');
  assert.strictEqual((read('pages/draw-view/draw-view.wxml').match(/class="wd-n" style="min-width:\{\{wdW\}\}rpx"/g) || []).length, 2, '已退赛和待处理的申请都用同一个宽度');
  await dv.loadSignups({ _id: 'x', status: 'signup', mode: 'bracket', size: 8 }, ms, [{ _id: 's1', drawId: 'x', name: 'Cat', _openid: 'cat', createdAt: 1 }], { players });
  assert.strictEqual(su.length, 1, '名单已换成这次读到的');
  assert.strictEqual(dv.data.rkW, Math.min(3, String(su[0].members[0].metaRank).replace(/\D/g, '').length), '只有「第 N 名」：按名次位数留宽');
  assert.match(read('pages/draw-view/draw-view.wxml'), /class="card su-card rk\{\{rkW\}\}"/, '名单卡片按宽度档加 rk1~rk4');
  assert.ok(['.rk2 .su-rk', '.rk3 .su-rk', '.rk4 .su-rk'].every((c) => read('pages/draw-view/draw-view.wxss').includes(c)), '每个宽度档都有样式');
  // 比赛还没读到（第一次打开、本机没缓存）：战绩和等级先空着，不先写「还没有正式比赛」、不先显示自评等级
  dv.matchesKnown = false;
  await dv.loadSignups({ _id: 'x', status: 'signup', mode: 'bracket', size: 8 }, [], [
    { _id: 's1', drawId: 'x', name: 'Cat', _openid: 'cat', createdAt: 1 },
  ], { players });
  assert.deepStrictEqual(su.map((g) => [g.members[0].meta, g.members[0].lvNum, g.members[0].lvNote, g.members[0].statsWait]), [['', '', '', true]]);
  dv.matchesKnown = true;
  const idx = (() => {
    const filename = path.resolve(__dirname, '../pages/index/index.js');
    let def;
    vm.runInNewContext(read('pages/index/index.js'), { require: createRequire(filename), wx: { getStorageSync: () => '' }, Page: (d) => { def = d; }, console, Date });
    return def;
  })();
  const card = (uid) => idx.meCard.call({ myId: uid }, ms, st, players).rankText;
  assert.strictEqual(card('cat'), '排名第 ' + board.cat.slice(1) + ' 位');
  assert.strictEqual(card('bob'), '未开启公开展示，不在排行榜里');
  // 没打过比赛的：同一张卡，数字留空、近 5 场空圆；比赛还没读到、不知道账号时不画
  const none = idx.meCard.call({ myId: 'nobody' }, ms, st, [{ uid: 'nobody', name: '新球友' }]);
  assert.deepStrictEqual([none.name, none.level, none.levelLbl, none.rankText, none.played, none.rate, none.recent.length, none.recent.every((x) => x.none)], ['新球友', '—', '待定级', '还没有比赛记录', 0, '—', 5, true]);
  assert.strictEqual(idx.meCard.call({ myId: 'nobody' }, ms, st, []).name, '球友');
  assert.deepStrictEqual([idx.meCard.call({ myId: 'nobody' }, [], { map: {} }, []), idx.meCard.call({ myId: '' }, ms, st, players)], [null, null]);
  // Bob 等级最高但没同意公开、Dan 还没选：卡上不显示名次，其他数据照常
  for (const uid of ['bob', 'dan']) {
    const v = PV.playerView(profiles, players, ms, uid);
    assert.strictEqual(v.stats.rank, '未公开', uid);
    assert.notStrictEqual(v.stats.matches, '暂无');
    assert.strictEqual(v.profile.shown, false);
  }
});

test('球员卡界面：卡面不写标题；头像 / 首字圆（<pl-av>）、昵称、比赛等级在卡面，排名 / 场数 / 胜率在卡片下方；只在站内展示', () => {
  const xml = read('components/player-home/player-home.wxml');
  const card = xml.slice(xml.indexOf('<view class="pcard'), xml.indexOf('class="foot-note"'));
  assert.ok(!/LULU 球员卡/.test(xml), '卡面不写「LULU 球员卡」标题（用户觉得显得 low）');
  assert.ok(/<pl-av class="sc-ph init" uid="\{\{view\.profile\.uid\}\}" name="\{\{view\.profile\.name\}\}" preview full \/>/.test(card), '照片 / 首字圆走 pl-av（按公开展示授权下发）');
  assert.ok(/\{\{view\.profile\.name\}\}/.test(card));
  assert.ok(card.indexOf('比赛等级') < card.indexOf('自评等级'));
  const stats = card.slice(card.indexOf('sc-bar'));
  assert.deepStrictEqual([...stats.matchAll(/<text class="l cap">([^<{]+)<\/text>/g)].map((x) => x[1]), ['排名', '场数', '胜率']);
  assert.match(card, /<view wx:if="\{\{!statsKnown \|\| view\.stats\.matches !== '暂无'\}\}" class="sc-bar">/, '确认没打过正式比赛才不画数据框（不显示三格「暂无」）；数据还没读到时照样画框');
  assert.match(card, /\{\{statsKnown \? view\.stats\.rank : ''\}\}/, '数据还没读到时格子空着，不写「暂无」');
  assert.match(card, /view\.profile && statsKnown && view\.stats\.matches === '暂无' \? 'pcard-new'/, '新人卡的底部留白也要等数据读到');
  assert.ok(!/还没有正式比赛</.test(card), '卡上不再重复写「还没有正式比赛」');
  const fixed = xml.replace('<image class="bg-img" src="/images/bg-card.jpg" mode="aspectFill" />', '').split('<image class="bd-img" src="/images/badges/{{item.id}}.png" mode="aspectFit" />').join('');
  assert.ok(!/<image /.test(fixed), '照片只走 pl-av；<image> 只有卡片背景和徽章图标（包里的静态配图）');
  assert.ok(!/stats4/.test(xml), '原来卡片下面单独的数据行已并进球员卡');
  // 只有「编辑资料 / 完善资料」按钮进资料页，点卡片其他地方不跳转（2026-11-24 用户报的 bug）
  assert.ok(/<view class="pcard[^>]*>/.test(card) && !/tap=/.test(card.match(/<view class="pcard[^>]*>/)[0]), '卡片本身不绑点击');
  assert.strictEqual((card.match(/tap="edit"/g) || []).length, 4, '只有编辑资料按钮和没资料时的「完善球员资料」大按钮调 edit（「我的」和别人的主页两种卡各一套）');
  assert.strictEqual((card.match(/class="pc-cta" hover-class="tap-on" catchtap="edit"/g) || []).length, 2, '大按钮点得动');
  // 第一版只在站内展示：没有分享、保存图片
  for (const f of ['components/player-home/player-home.js', 'pages/player/player.js']) {
    const js = read(f);
    assert.ok(!/onShareAppMessage|onShareTimeline|saveImageToPhotosAlbum|canvasToTempFilePath/.test(js), f);
  }
  // 「我的」和球员主页（排行 / 报名名单点进来）都用这个组件
  assert.ok(/<player-home id="home" uid="\{\{myId\}\}" joined="\{\{joinedAt\}\}" mine bind:summary="onHomeSummary">/.test(read('pages/me/me.wxml')));
  assert.ok(/<player-home id="home" uid="\{\{uid\}\}" \/>/.test(read('pages/player/player.wxml')));
});

test('「我的」页入口：球风数据一整行 + 三列 Bento 瓷砖（LULU 积分 / 成长档案 / 生涯成就）；不放全部比赛、新人起步卡（12-10 / 12-14）', () => {
  const js = read('components/player-home/player-home.js'), xml = read('pages/me/me.wxml'), meJs = read('pages/me/me.js');
  assert.ok(/triggerEvent\('summary', \{ report \}\)/.test(js));
  const plain = xml.replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/全部比赛/.test(plain), '「我的」页不放全部比赛');
  assert.ok(!/me-new|去看活动|定级进度|home\.fresh/.test(plain) && !/openEvents/.test(meJs), '不放新人起步卡');
  // 球风数据一整行：雷达 + 五个维度（summary 到之前先列名字，卡片不跳）；下面 LULU 积分、成长档案、生涯成就三列等宽 Bento 瓷砖
  assert.ok(/wx:for="\{\{home\.axes\}\}"/.test(xml) && /class="me-trio"/.test(xml));
  assert.ok(/report\.axes = /.test(js) && /const AXES0 = PV\.styleView\(/.test(meJs));
});

T.push({ name: '生涯成就徽章：每个徽章都有图标 images/badges/<id>.png（3D 图标，不再用 emoji），没达成的灰色变淡', fn() {
  const C = require('../utils/career');
  const ids = C.career([], 'u1', '小林').badges.map((b) => b.id);
  assert.ok(ids.length >= 21);
  ids.forEach((id) => {
    const f = path.join(__dirname, '../images/badges', id + '.png');
    assert.ok(fs.existsSync(f), id + ' 没有图标');
    assert.ok(fs.statSync(f).size < 12 * 1024, id + ' 图标太大');
  });
  const xml = read('components/player-home/player-home.wxml'), css = read('components/player-home/player-home.wxss');
  assert.ok(/<image class="bd-img" src="\/images\/badges\/\{\{item\.id\}\}\.png" mode="aspectFit" \/>/.test(xml) && !/\{\{item\.icon\}\}/.test(xml));
  assert.ok(/\.bd\.off \.bd-img \{[^}]*grayscale/.test(css));
  assert.ok(/class="bd \{\{item\.got \? 'got' : 'off'\}\}" hover-class/.test(xml) && !/class="bd [^"]*ani-/.test(xml), '徽章不做入场动画（2026-12-06 安卓卡）');
  // 「我的」页生涯成就并入三列 Bento 瓷砖（点开底部弹层看全部 21 枚）；球友主页仍直接展开
  assert.ok(/wx:if="\{\{!mine && view\.career\.has\}\}" class="card cr"/.test(xml), '球友主页直接展开生涯成就');
  assert.ok(/wx:if="\{\{mine && badgeSheet && view && view\.career\}\}"/.test(xml) && /class="cr-sh"/.test(xml), '点击生涯成就瓷砖弹底部弹层看全部徽章');
  assert.strictEqual(C.career([], 'u1', '小林').badges.filter((b) => b.got).length, 0);
  // 「编辑资料」胶囊只用半透明白底，不用毛玻璃（页面重画时模糊层重算，字看着会跳）
  assert.ok(!/backdrop-filter/.test(css.match(/\n\.pc-edit \{([^}]*)\}/)[1]), '编辑资料胶囊不用毛玻璃');
  // 「我的」入口格子（12-03 / 12-14 改版）：图标是 wxss 里的单色线条图，不用 emoji
  const me = read('pages/me/me.wxml'), meCss = read('pages/me/me.wxss');
  ['style', 'cup', 'growth', 'career', 'members', 'ops'].forEach((k) => assert.ok(new RegExp('class="me-(?:bn-)?ic me-ic-' + k + '(?:\\s|")').test(me) && new RegExp('\\.me-ic-' + k + ' \\{ background-image: url\\("data:image/svg\\+xml').test(meCss), k));
  assert.ok(!/📈|👥|🏆/.test(me));
} });

T.push({ name: '排行榜前三（2026-12-14 方案 C）：冠军用网球黄绿 NO.1 胶囊、第 2 / 3 名用纯样式数字徽标（不用 emoji 字符）', fn() {
  const fs = require('fs'), path = require('path');
  const xml = fs.readFileSync(path.join(__dirname, '../pages/rank/rank.wxml'), 'utf8');
  assert.ok(/class="c-crown num">NO\.1<\/text>/.test(xml) && /class="c-rno r\{\{item\.rank\}\} num">\{\{item\.rank\}\}<\/text>/.test(xml));
  assert.ok(!/[\u{1F947}-\u{1F949}]/u.test(xml), '不用彩色奖牌 emoji');
} });

test('按水平只看水平高低（2026-11-25 用户选的）：定级中的也有名次、也上领奖台，只标「定级中」；球员卡 / 报名名单 / 战绩页卡片同一口径', () => {
  // 截图里的情况：Ethan 打满 5 场（1 胜 4 负，水平 2.0 左右），花椰菜 1 场、大芋头 2 场都还在定级，水平更高
  const ps = [
    { name: 'Ethan', uid: 'eth', self: true, level: 2, gender: 'm', shown: true },
    { name: '花椰菜', uid: 'hua', self: true, level: 3, gender: 'm', shown: true },
    { name: '大芋头', uid: 'yu', self: true, level: 2.5, gender: 'f', shown: true },
    { name: '路人', uid: 'lu', self: true, level: 2, gender: 'm', shown: true },
  ];
  const pf = {};
  ps.forEach((p) => { pf[p.uid] = { uid: p.uid, name: p.name, gender: p.gender, level: p.level, shown: true }; });
  const rw = [
    m('x1', ['花椰菜'], ['Ethan'], ['hua'], ['eth'], 'a', '2026-11-20'),
    m('x2', ['大芋头'], ['Ethan'], ['yu'], ['eth'], 'a', '2026-11-21'),
    m('x3', ['大芋头'], ['Ethan'], ['yu'], ['eth'], 'a', '2026-11-22'),
    m('x4', ['路人'], ['Ethan'], ['lu'], ['eth'], 'a', '2026-11-23'),
    m('x5', ['Ethan'], ['路人'], ['eth'], ['lu'], 'a', '2026-11-24'),
  ];
  const mt = ID.normalizeMatches(rw, ps);
  const store = {};
  const load = () => {
    const filename = path.resolve(__dirname, '../pages/rank/rank.js');
    let def;
    vm.runInNewContext(read('pages/rank/rank.js'), {
      require: (id) => (id === '../../utils/db'
        ? { cachedMatches: () => mt, cachedMatchesOrNull: () => mt, cachedPlayersFull: () => ps, cachedProfile: () => ({ _openid: 'eth' }), profilesOf: () => pf }
        : createRequire(filename)(id)),
      wx: { getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = v; }, hideShareMenu() {} }, Page: (d) => { def = d; }, console, Date,
    });
    return Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } });
  };
  const page = load();
  page.onLoad();
  assert.deepStrictEqual(page.list.map((p) => [p.name, p.rank, p.provisional]), [['花椰菜', 1, true], ['大芋头', 2, true], ['Ethan', 3, false], ['路人', 4, true]], '不管定级与否，水平高的在前');
  assert.ok(page.list.every((p, i) => !i || page.list[i - 1].level >= p.level), '按水平从高到低');
  assert.strictEqual(JSON.stringify(page.data.top.map((p) => [p.name, p.rank, p.mainLbl])), JSON.stringify([['花椰菜', 1, '水平'], ['大芋头', 2, '水平'], ['Ethan', 3, '水平']]), '播报台前三按名次放（1 / 2 / 3），定级中的也写「水平」，排行页不标「定级中」');
  assert.strictEqual(page.data.lead.name, '花椰菜');
  assert.deepStrictEqual(page.data.runners.map((p) => p.name), ['大芋头', 'Ethan']);
  assert.deepStrictEqual(page.data.ranked.map((p) => [p.name, p.rank]), [['路人', 4]], '下方列表从第 4 名起排，不与前三重复');
  assert.ok(!('noRated' in page.data) && !/tr-sec|no-rated/.test(read('pages/rank/rank.wxml')), '不再分段');
  page.data.sort = 'win'; page.render();
  assert.ok(page.list.every((p, i) => p.rank === i + 1));
  // 球员卡、报名名单、战绩页卡片：同一口径
  const S = require('../utils/stats');
  const st = S.playerStats(mt, ps, pf);
  assert.strictEqual(PV.playerView(pf, ps, mt, 'eth').stats.rank, '#3');
  assert.strictEqual(PV.playerView(pf, ps, mt, 'hua').stats.rank, '#1');
  assert.strictEqual(S.display(st, 'Ethan', pf.eth, 'eth').rank, '第 3 名');
  assert.strictEqual(S.display(st, '大芋头', pf.yu, 'yu').rank, '第 2 名');
  // 战绩页「我的」卡片
  const idx = (() => {
    const filename = path.resolve(__dirname, '../pages/index/index.js');
    let def;
    vm.runInNewContext(read('pages/index/index.js'), { require: (id) => (id === '../../utils/db' ? { profilesOf: () => pf } : createRequire(filename)(id)), wx: {}, Page: (d) => { def = d; }, console, Date, setTimeout: () => 0, clearTimeout() {}, getCurrentPages: () => [] });
    return Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } });
  })();
  idx.myId = 'hua'; assert.strictEqual(idx.meCard(mt, st, ps).rankText, '排名第 1 位 · 定级中');
  idx.myId = 'eth'; assert.strictEqual(idx.meCard(mt, st, ps).rankText, '排名第 3 位');
  // 没同意公开展示的照旧「未公开」，名次在剩下的人里重排
  const pf2 = Object.assign({}, pf, { hua: Object.assign({}, pf.hua, { shown: false }) });
  const st2 = S.playerStats(mt.slice(), ps, pf2);
  assert.strictEqual(S.display(st2, '花椰菜', pf2.hua, 'hua').rank, '未公开');
  idx.myId = 'hua'; assert.strictEqual(idx.meCard(mt, st2, ps).rankText, '未开启公开展示，不在排行榜里');
  assert.strictEqual(S.display(st2, '大芋头', pf2.yu, 'yu').rank, '第 1 名');
});


test('性别角标：有头像的地方性别显示在头像右下角（男蓝 ♂、女粉 ♀），名字旁边不再另写「男 / 女」', () => {
  const files = ['pages/draw-view/draw-view.wxml', 'pkg-manage/components/member-sheet/member-sheet.wxml', 'pages/rank/rank.wxml', 'pkg-manage/components/cup-board/cup-board.wxml',
    'pages/index/index.wxml', 'pkg-manage/match/match.wxml', 'components/player-home/player-home.wxml', 'pkg-manage/components/draw-board/draw-board.wxml', 'pkg-manage/score/score.wxml'];
  for (const f of files) {
    const s = read(f);
    assert.ok(/<pl-av [^\n]*gender="\{\{/.test(s), `${f}：头像要带 gender`); // 属性里可能有「length > 1」，按整行找
    assert.ok(!/class="gd/.test(s) && !/\b(su-g|g-tag|ms-g)\b/.test(s), `${f}：名字旁边不再写性别`);
  }
  // 积分榜 / 对阵表（draw-board）：每个头像都带（2026-12-02 用户发现漏了）
  const board = read('pkg-manage/components/draw-board/draw-board.wxml');
  assert.strictEqual((board.match(/<pl-av /g) || []).length, (board.match(/<pl-av [^\n]*gender="\{\{av\.gender\}\}"/g) || []).length);
  const js = read('components/pl-av/pl-av.js'), wxml = read('components/pl-av/pl-av.wxml'), css = read('components/pl-av/pl-av.wxss');
  assert.ok(/'男' \? 'm'/.test(js) && /'女' \? 'f'/.test(js), '认 m / f / 男 / 女');
  assert.strictEqual((wxml.match(/class="pa-g pa-\{\{g\}\}"/g) || []).length, 2, '两种头像写法都有角标');
  assert.ok(!/overflow:hidden/.test(wxml) && /border-radius: inherit/.test(css), '头像不裁切角标，照片按圆角裁');
  assert.ok(/\.pa-m \{ background-color: #6FA3E8/.test(css) && /\.pa-f \{ background-color: #EE8DB3/.test(css));
});

module.exports = T;

test('头像照片晚到（冷启动等最新球员资料）：先显示不带字的淡色圆，照片到了淡入；拿不到才显示首字；马上就有的照片不淡入（2026-12-04 用户选方案 B）', async () => {
  const file = path.resolve(__dirname, '../components/pl-av/pl-av.js');
  const mk = (P) => {
    let def;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (id === '../../utils/photo' ? P : createRequire(file)(id)), Component: (d) => { def = d; }, console });
    const c = Object.assign({}, def.methods, { data: Object.assign(JSON.parse(JSON.stringify(def.data)), { uid: 'u1', name: '何同学' }), setData(o) { Object.assign(this.data, o); } });
    return c;
  };
  const base = { fileOf: () => 'f1', full: async () => '', subs: new Set() };
  let release;
  const late = mk(Object.assign({}, base, { peek: () => '', resolve: () => new Promise((r) => { release = r; }) }));
  late.refresh();
  assert.deepStrictEqual([late.data.wait, late.data.url], [true, ''], '等照片：淡色圆、不写字');
  release('wxfile://f1.jpg'); await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual([late.data.wait, late.data.url], [false, 'wxfile://f1.jpg'], '照片到了直接显示');
  const none = mk(Object.assign({}, base, { peek: () => '', resolve: async () => '' }));
  none.refresh(); await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual([none.data.wait, none.data.url, none.data.initial], [false, '', '何'], '拿不到链接：显示首字');
  const now = mk(Object.assign({}, base, { peek: () => 'wxfile://f1.jpg', resolve: async () => 'x' }));
  now.refresh();
  assert.deepStrictEqual([now.data.wait, now.data.url], [false, 'wxfile://f1.jpg'], '马上就有：直接显示');
  const nophoto = mk(Object.assign({}, base, { fileOf: () => '', peek: () => '', resolve: async () => '' }));
  nophoto.refresh();
  assert.deepStrictEqual([nophoto.data.wait, nophoto.data.initial], [false, '何'], '没照片的人：照旧首字圆');
  const wxml = read('components/pl-av/pl-av.wxml');
  assert.ok(/background:\{\{wait \? '#EFEFF6' : color\}\}/.test(wxml) && /<text wx:if="\{\{!url && !wait\}\}">/.test(wxml) && !/fade/.test(wxml + read('components/pl-av/pl-av.js').replace(/\/\/[^\n]*/g, '')), '照片到了直接显示、不淡入（2026-12-06 安卓卡）');
});

test('「我的」生涯成就空卡：本机有比赛缓存时马上显示（cached），不等云端；没有缓存（第一次打开）才等云端读完', async () => {
  const run = async (cache) => {
    let def;
    let release;
    const wait = new Promise((r) => { release = r; });
    const db = {
      cachedMatchesOrNull: () => cache, cachedProfiles: () => ({}), cachedPlayersFull: () => [],
      playersShared: () => wait.then(() => []), matchesShared: () => wait.then(() => []), myOpenid: async () => 'u1', profilesOf: () => ({}),
    };
    const file = path.resolve(__dirname, '../components/player-home/player-home.js');
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (id === '../../utils/db' ? db : createRequire(file)(id)), Component: (d) => { def = d; }, console, wx: {} });
    const c = Object.assign({}, def.methods, { data: Object.assign(JSON.parse(JSON.stringify(def.data)), { uid: 'u1', mine: true }), setData(o) { Object.assign(this.data, o); } });
    const p = c.load();
    const before = { cached: c.data.cached, loaded: c.data.loaded, statsKnown: c.data.statsKnown };
    release(); await p;
    return [before, c.data.loaded, c.data.statsKnown];
  };
  assert.deepStrictEqual(await run([]), [{ cached: true, loaded: false, statsKnown: true }, true, true], '有缓存（没有比赛）：云端还没回来就显示，可以断定没打过比赛');
  assert.deepStrictEqual(await run(null), [{ cached: false, loaded: false, statsKnown: false }, true, true], '没有缓存：等云端，读完才断定（之前数据框照画、格子空着）');
});

test('球星卡没有可显示的照片时收矮：和头像组件用同一个判断（P.fileOf）；有照片照旧；「我的」页不受影响', () => {
  const file = path.resolve(__dirname, '../components/player-home/player-home.js');
  const noPic = (uid, photo, mine) => {
    let def;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (id === '../../utils/db' ? {} : id === '../../utils/photo' ? { fileOf: (u) => (u === uid ? photo : 'other') } : createRequire(file)(id)), Component: (d) => { def = d; }, console, wx: {} });
    const c = Object.assign({}, def.methods, { data: Object.assign(JSON.parse(JSON.stringify(def.data)), { uid, mine }), setData(o) { Object.assign(this.data, o); } });
    c.render(profiles, players, ms, uid, true);
    return c.data.noPic;
  };
  assert.deepStrictEqual([noPic('ann', '', false), noPic('ann', 'cloud://a.jpg', false), noPic('ann', '', true), noPic('nobody', '', false)], [true, false, false, false]);
  const xml = read('components/player-home/player-home.wxml'), css = read('components/player-home/player-home.wxss');
  assert.ok(xml.includes("{{noPic ? 'sc-low' : ''}}"));
  const rpx = (sel, k) => Number(new RegExp(sel.replace(/\./g, '\\.') + ' \\{[^}]*' + k + ': (\\d+)rpx').exec(css)[1]);
  const cut = rpx('\n.sc-tx', 'margin-top') - rpx('.sc-low .sc-tx', 'margin-top');
  assert.ok(cut > 0);
  for (const [sel, k] of [['.sc-sh', 'top'], ['.sc-tx.sc-self', 'margin-top']]) assert.strictEqual(rpx('\n' + sel, k) - rpx('.sc-low ' + sel, k), cut, sel + '：和文字上移一样多');
});

test('比赛详情页：点双方头像或名字进入球员主页（点自己跳「我的」，没绑定账号轻提示）', () => {
  const xml = read('pkg-manage/match/match.wxml'), css = read('pkg-manage/match/match.wxss');
  assert.strictEqual((xml.match(/class="hs-av-w" data-uid="\{\{p\.uid\}\}" bindtap="openPlayer"/g) || []).length, 2, '双方头像外层都绑 openPlayer');
  assert.strictEqual((xml.match(/class="hs-n" data-uid="\{\{p\.uid\}\}" bindtap="openPlayer"/g) || []).length, 2, '双方名字也都绑 openPlayer');
  assert.ok(/\.hs-av-w \+ \.hs-av-w \{ margin-left: -28rpx; \}/.test(css), '双打两张头像重叠间距保持不变');
  const nav = [], tab = [], toast = [];
  const file = path.resolve(__dirname, '../pkg-manage/match/match.js');
  let def;
  vm.runInNewContext(read('pkg-manage/match/match.js'), {
    require: (id) => (id === '../../utils/db' ? { cachedOpenid: () => 'u1' } : id === '../../utils/cloud' || id === '../../utils/member' ? {} : id === '../../utils/nav' ? { go: (u) => nav.push(u) } : createRequire(file)(id)),
    wx: { navigateTo: (o) => nav.push(o.url), switchTab: (o) => tab.push(o.url), showToast: (o) => toast.push(o.title) },
    Page: (d) => { def = d; }, console, setTimeout: () => 0,
  });
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } });
  p.openPlayer({ currentTarget: { dataset: { uid: 'u2' } } });
  p.openPlayer({ currentTarget: { dataset: { uid: 'u1' } } });
  p.openPlayer({ currentTarget: { dataset: { uid: '' } } });
  assert.deepStrictEqual(nav, ['/pages/player/player?uid=u2']);
  assert.deepStrictEqual(tab, ['/pages/me/me']);
  assert.deepStrictEqual(toast, ['这位球员没有绑定账号']);
});

test('年度打球黄绿热力格（PV.heatmapView）：按当年每天场数着色、排除赛前弃权与他年；连续活跃周数与最活跃月份准确', () => {
  const list = [
    m('h1', ['Ann'], ['Cat'], ['ann'], ['cat'], 'a', '2026-10-05'),
    m('h2', ['Ann'], ['Cat'], ['ann'], ['cat'], 'a', '2026-10-05'), // 同一天 2 场
    m('h3', ['Ann'], ['Cat'], ['ann'], ['cat'], 'b', '2026-10-12'), // 下一周
    Object.assign(m('h4', ['Ann'], ['Cat'], ['ann'], ['cat'], 'a', '2026-10-13'), { outcome: 'walkover' }), // 弃权不算
    m('h5', ['Ann'], ['Cat'], ['ann'], ['cat'], 'a', '2025-10-05'), // 去年不算
  ];
  const norm = ID.normalizeMatches(list, players);
  const hm = PV.heatmapView(norm, 'ann', 'Ann', '2026-11-25');
  assert.strictEqual(hm.year, 2026);
  assert.deepStrictEqual([hm.total, hm.days, hm.streakWeeks, hm.bestMonth], [3, 2, 2, '10月 · 3 场']);
  const flat = hm.weeks.reduce((a, w) => a.concat(w.cells), []);
  assert.strictEqual(flat.find((c) => c.d === '2026-10-05').lv, 2);
  assert.strictEqual(flat.find((c) => c.d === '2026-10-12').lv, 1);
  assert.strictEqual(flat.find((c) => c.d === '2026-10-13').n, 0, '弃权不计入热力格');
  assert.strictEqual(flat.find((c) => c.d === '2026-12-01').fut, true);
  assert.strictEqual(PV.heatmapView(norm, 'eve', 'Eve', '2026-11-25'), null, '当年 0 场返回 null');
  const xml = read('components/player-home/player-home.wxml');
  const rpt = read('pkg-tools/report/report.wxml');
  assert.ok(!/openReport|rp-card/.test(xml) && /class="pc-tag sc-lime">\{\{report\.tag\}\}</.test(xml) && !/我和 TA|如果和 TA 打一场|h2h|sim-/.test(xml), '球友主页不放球风数据入口（头卡只留球风标签，球风数据只在「我的」页看），也不放「我和 TA」交手和试算');
  assert.ok(/openReport/.test(read('pages/me/me.wxml') + read('pages/me/me.js')), '「我的」页照样能点进球风数据');
  assert.ok(/打球热力图/.test(rpt) && /bindtouchend="hmEnd"/.test(rpt) && !/<scroll-view[^>]*>\s*(<!--[^>]*-->\s*)?<canvas/.test(rpt) && /五维球风/.test(rpt));
});

test('球风数据页热力图画在一块和卡片一样宽的画布上：371 格不传给界面，只画看得到的列；左右拖动重画，点哪一格按位置算出是哪天', () => {
  const y = new Date().getFullYear();
  const raw = [m('c1', ['Ann'], ['Cat'], ['ann'], ['cat'], 'a', `${y}-01-05`), m('c2', ['Ann'], ['Cat'], ['ann'], ['cat'], 'b', `${y}-01-05`)];
  const ms = ID.normalizeMatches(raw, players);
  const prof = { ann: { _openid: 'ann', name: 'Ann', shown: true } };
  let fills = 0, cells = 0, texts = [];
  const ctx = { scale() {}, clearRect() { fills = 0; cells = 0; texts = []; }, beginPath() {}, moveTo() {}, arcTo() {}, closePath() { cells++; }, fill() { fills++; }, fillText(t) { texts.push(t); } };
  const node = { width: 0, height: 0, getContext: () => ctx };
  const W = 303, H = 89; // 卡片里剩下的宽度 606rpx（1rpx = 0.5px）
  const query = () => { const q = { in: () => q, select: () => q, fields: () => q, exec: (cb) => cb([{ node, width: W, height: H }]) }; return q; };
  let def;
  const file = path.resolve(__dirname, '../pkg-tools/report/report.js');
  vm.runInNewContext(read('pkg-tools/report/report.js'), {
    require: (id) => (id === '../../utils/db' ? { cachedOpenid: () => 'ann', cachedProfiles: () => prof, cachedPlayersFull: () => players, cachedMatches: () => ms, cachedMatchesOrNull: () => ms, profilesOf: () => prof } : createRequire(file)(id)),
    Page: (d) => { def = d; }, console, setTimeout, clearTimeout,
    wx: { hideShareMenu() {}, getWindowInfo: () => ({ windowWidth: 375, pixelRatio: 2 }), createSelectorQuery: query },
  });
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); }, load() {} });
  p.onLoad({ uid: 'ann' });
  assert.ok(!('weeks' in p.data.view.heatmap) && !JSON.stringify(p.data).includes('"cells"'), '格子不传给界面');
  const u = 0.5, colW = 22 * u, maxOff = (p.hmWeeks.length * 22 - 4) * u - W;
  assert.strictEqual(p.hmOff, Math.min(p.hmFocus * colW, maxOff), '打开时滚到最近几个月');
  assert.ok(cells > 0 && cells <= 29 * 7, '只画看得到的列（一屏大约 28 列）');
  assert.ok(fills <= 6, '同一种颜色的格子一次填完（拖动时每帧只填几次）');
  // 拖到最左：1 月出来；拖过头停在边上
  p.hmStart({ touches: [{ x: 100, y: 40 }] });
  p.hmMove({ touches: [{ x: 100 + 5000, y: 42 }] });
  p.hmEnd({ changedTouches: [{ x: 5100, y: 42 }] });
  assert.deepStrictEqual([p.hmOff, texts[0], p.data.hmPick], [0, '1月', ''], '拖动不算点格子');
  // 上下滑：交给页面滚动，热力图不动
  p.hmStart({ touches: [{ x: 100, y: 40 }] });
  p.hmMove({ touches: [{ x: 90, y: 140 }] });
  p.hmEnd({ changedTouches: [{ x: 90, y: 140 }] });
  assert.strictEqual(p.hmOff, 0);
  // 点 1 月 5 日那一格
  let wi = -1, d = -1;
  p.hmWeeks.forEach((w, i) => w.cells.forEach((c, k) => { if (c.d === `${y}-01-05`) { wi = i; d = k; } }));
  const at = { x: (wi * 22 + 9) * u, y: (24 + 4 + d * 22 + 9) * u };
  p.hmStart({ touches: [at] }); p.hmEnd({ changedTouches: [at] });
  assert.strictEqual(p.data.hmPick, '1月5日 · 打了 2 场');
  p.hmStart({ touches: [{ x: 4, y: 4 }] }); p.hmEnd({ changedTouches: [{ x: 4, y: 4 }] }); // 点到月份那一行：不处理
  assert.strictEqual(p.data.hmPick, '1月5日 · 打了 2 场');
  // 点在格子之间的缝里：算离得最近的那格（缝的上半 / 左半算上一格），不跳到下一格
  const pick = (cx, cy) => { p.data.hmPick = ''; const t = { x: cx * u, y: cy * u }; p.hmStart({ touches: [t] }); p.hmEnd({ changedTouches: [t] }); return p.data.hmPick; };
  const top = 24 + 4 + d * 22, left = wi * 22;
  assert.deepStrictEqual([pick(left + 9, top + 19), pick(left + 19, top + 9), pick(left + 1, top + 1)], Array(3).fill('1月5日 · 打了 2 场'));
  assert.ok(/ctx\.font = `\$\{22 \* u\}px/.test(read('pkg-tools/report/report.js')), '月份字 22rpx（字号不小于 22rpx）');
  assert.ok(!/\.hm-(dl|lt) \{[^}]*font-size: (1\d|2[01])rpx/.test(read('pkg-tools/report/report.wxss')), '星期、图例字也不小于 22rpx');
});

test('排行页分页：默认显示前 10 人，上拉触底（onReachBottom）先出小点、0.6 秒后再加载其余人，切筛选重置回 10 人', async () => {
  const clock = require('./fake-clock')();
  const ps = [];
  const pfs = {};
  const raw = [];
  for (let i = 1; i <= 15; i++) {
    const uid = 'u' + i, name = '球员' + i;
    ps.push({ name, uid, level: 2.5 + i * 0.05, shown: true });
    pfs[uid] = { _openid: uid, name, level: 2.5 + i * 0.05, shown: true };
    if (i > 1) raw.push(m('rm' + i, ['球员' + i], ['球员1'], [uid], ['u1'], 'a', '2026-11-20'));
  }
  const ms = ID.normalizeMatches(raw, ps);
  const filename = path.resolve(__dirname, '../pages/rank/rank.js');
  let def;
  vm.runInNewContext(read('pages/rank/rank.js'), {
    require: (id) => (id === '../../utils/db'
      ? { cachedMatches: () => ms, cachedMatchesOrNull: () => ms, cachedPlayersFull: () => ps, cachedProfile: () => null, profilesOf: () => pfs }
      : createRequire(filename)(id)),
    wx: { hideShareMenu() {}, vibrateShort() {} }, Page: (d) => { def = d; }, console, Date, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
  });
  const sent = [];
  const page = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(p) { // 和真机一样认 ranked[10] 这种路径
    sent.push(Object.keys(p));
    Object.keys(p).forEach((k) => { const a = /^(\w+)\[(\d+)\]$/.exec(k); if (a) this.data[a[1]][Number(a[2])] = p[k]; else this.data[k] = p[k]; });
  } });
  page.onLoad();
  assert.deepStrictEqual([page.data.top.length, page.data.ranked.length, page.data.more, page.data.totalCount], [3, 10, true, 15], '前三在播报台，列表默认显示第 4～13 名（10 人）');
  page.onReachBottom();
  assert.deepStrictEqual([page.data.ranked.length, page.data.moreLoading], [10, true], '上拉：先出小点，名单还没加');
  page.onReachBottom(); // 正在加载时再触底不重复加
  await clock.wait(599);
  assert.strictEqual(page.data.ranked.length, 10, '不到 0.6 秒还没出来');
  await clock.wait(1);
  assert.deepStrictEqual([page.data.ranked.length, page.data.more, page.data.moreLoading], [12, false, false], '0.6 秒后加载其余 2 人（第 14、15 名）');
  assert.deepStrictEqual(sent[sent.length - 1].filter((k) => /^ranked/.test(k)), ['ranked[10]', 'ranked[11]'], '只传新加的 2 人，已显示的 10 人不重传');
  assert.strictEqual(page.data.ranked[10].key, page.list[13].key);
  page.setSort({ currentTarget: { dataset: { v: 'win' } } });
  assert.deepStrictEqual([page.data.ranked.length, page.data.more], [10, true], '切换排序重置回前 10 人');
  page.onReachBottom();
  page.setSort({ currentTarget: { dataset: { v: 'level' } } });
  await clock.wait(1000);
  assert.deepStrictEqual([page.data.ranked.length, page.data.moreLoading], [10, false], '加载中切筛选：那一批不要了');
  const wxml = read('pages/rank/rank.wxml');
  assert.ok(/wx:if="\{\{more && moreLoading\}\}" class="load-dots"/.test(wxml) && /wx:elif="\{\{more\}\}" class="more-bar"/.test(wxml), '加载中把「上拉加载更多」换成小点');
  assert.ok(/\.load-dots view \{[^}]*\}/.test(read('app.wxss')) && !/ani-dot/.test(read('app.wxss')), '小点静止不跳（2026-12-06 只留三处动画）');
});

test('比赛列表右边三列对齐：胜负标签同宽、比分靠右不留宽、箭头没有也占位（2026-11-30，12-28 改靠右）', () => {
  const c = PV.rowCols([{ win: false, score: '0-4' }, { outcomeTag: '弃权胜', score: '' }, { win: true, score: '3-4(1-7)' }]);
  assert.ok(c.tag >= 80, '有「弃权胜」时所有标签都按它的宽度');
  assert.deepStrictEqual(PV.rowCols([]), { tag: 56 });
  for (const f of ['components/player-home/player-home.wxml', 'pkg-manage/history/history.wxml']) {
    const s = read(f);
    assert.ok(!/class="mr-res[^"]*">/.test(s), `${f}：胜负标签要带统一宽度`);
    assert.ok(!/class="mr-sc[^>]*style=/.test(s), `${f}：比分不留宽，免得一场长比分把别的行的名字截断`);
    assert.ok(!/wx:if="\{\{item\.delta\}\}" class="mr-d/.test(s), `${f}：涨跌箭头没有也要占位`);
  }
});

test('涨跌箭头：赢球时等级下降用灰紫，只有输球下降才用红（战绩页、球员主页、全部比赛）', () => {
  for (const f of ['components/player-home/player-home', 'pkg-manage/history/history']) {
    assert.ok(read(f + '.wxml').includes("{{item.down && !item.win ? 'down' : ''}}\">{{item.delta}}"), f);
    assert.ok(/\.mr-d \{[^}]*color: #70708C;/.test(read(f + '.wxss')), f + ' 默认灰紫');
  }
  const xml = read('pages/index/index.wxml');
  for (const k of ['a', 'b']) assert.ok(xml.includes(`class="dl {{item.${k}Up ? 'up' : item.winner === '${k}' ? '' : 'down'}}"`), k);
  assert.ok(/\.dl \{[^}]*color: #70708C; background: #EFEFF6;/.test(read('pages/index/index.wxss')));
});

test('活动详情的性别角标（场次列表、积分榜 / 对阵表）：按这次读到的球员算，本机球员缓存读不到时照样有（超过 24 小时没校验成员资格、第一次打开）', async () => {
  const cloudPlayers = [
    { name: '小明', uid: 'me', self: true, gender: 'm' }, { name: '阿杰', uid: 'jie', self: true, gender: 'm' },
    { name: '小周', uid: 'zhou', self: true, gender: 'f' }, { name: '小林', uid: 'lin', self: true, gender: 'f' },
  ];
  const draw = {
    _id: 'd2', title: '周六单打', mode: 'bracket', size: 4, status: 'drawn', date: '2026-11-29', _openid: 'boss',
    entrants: ['小明', '阿杰', '小周', '小林'], lines: [{ name: '小明' }, { name: '阿杰' }, { name: '小周' }, { name: '小林' }],
    uidOf: { 小明: 'me', 阿杰: 'jie', 小周: 'zhou', 小林: 'lin' },
  };
  let stored = []; // 本机球员缓存（超过 24 小时没校验成员资格时 cachedPlayersFull 读出来是空的）
  const fakeDb = {
    peekDrawDetail: () => null, cachedDrawSignups: () => null, cachedDraws: () => [], cachedMatches: () => [], cachedMatchesOrNull: () => [], cachedProfile: () => ({ name: '小明' }),
    cachedOpenid: () => 'me', cachedPlayersFull: () => stored, playersShared: async () => cloudPlayers, fetchPlayersFull: async () => cloudPlayers, profilesOf: () => ({}),
    fetchDrawDetail: async () => ({ draw: JSON.parse(JSON.stringify(draw)), profile: { name: '小明' }, signups: [] }), matchesShared: async () => [], myOpenid: async () => 'me',
  };
  const run = (file, hook) => {
    const filename = path.resolve(__dirname, '..', file);
    vm.runInNewContext(read(file), Object.assign({
      require: (id) => (/^(\.\.\/)+utils\/db$/.test(id) ? fakeDb : id === '../../utils/member' ? { isAdminLocal: () => false } : createRequire(filename)(id)),
      wx: { setNavigationBarTitle() {} }, console, Date, setTimeout, clearTimeout,
    }, hook));
  };
  let page;
  run('pages/draw-view/draw-view.js', { Page: (d) => { page = d; } });
  const v = Object.assign({}, page, { data: JSON.parse(JSON.stringify(page.data)), setData(p) { Object.assign(this.data, p); } });
  v.makeCover = () => {};
  v.onLoad({ id: 'd2' });
  await v.load();
  const want = { 小明: '男', 阿杰: '男', 小周: '女', 小林: '女' };
  assert.deepStrictEqual(JSON.parse(JSON.stringify(v.data.genders)), want, '页面按云端读到的球员算');
  const inSchedule = {};
  v.data.schedule.forEach((x) => x.aP.concat(x.bP).forEach((p) => { inSchedule[p.name] = p.gender; }));
  assert.deepStrictEqual(inSchedule, want, '场次列表');
  assert.ok(/<draw-board [^>]*genders="\{\{genders\}\}"/.test(read('pages/draw-view/draw-view.wxml')), '积分榜 / 对阵表拿同一份');

  let comp;
  run('pkg-manage/components/draw-board/draw-board.js', { Component: (c) => { comp = c; } });
  const board = Object.assign({ data: JSON.parse(JSON.stringify(comp.data)), setData(p) { Object.assign(this.data, p); } }, comp.methods);
  const avs = () => { const o = {}; board.data.rounds.forEach((r) => r.matches.forEach((m) => ['a', 'b'].forEach((k) => m[k].avs.forEach((p) => { o[p.name] = p.gender; })))); return o; };
  const obs = comp.observers['draw, matches, me, genders, picks'];
  obs.call(board, draw, [], '小明', v.data.genders);
  assert.deepStrictEqual(avs(), want, '对阵表用页面传进来的，不读本机存储');
  // 没传 genders：按本机球员资料找（读不到就没有角标，这就是修之前的问题；读得到照常）
  obs.call(board, draw, [], '小明', null);
  assert.deepStrictEqual(avs(), { 小明: '', 阿杰: '', 小周: '', 小林: '' }, '没传、本机读不到：没有角标');
  stored = cloudPlayers;
  obs.call(board, draw, [], '小明', null);
  assert.deepStrictEqual(avs(), want, '没传、本机读得到：照常');
});

test('新用户（还没设资料、还没比赛）：「我的」页照样显示生涯成就空卡和球风数据入口（0/5 场解锁）；球风数据页画锁着的雷达；看别人照旧（2026-12-05 用户选的）', async () => {
  // 球员卡组件
  const home = async (mine, prof) => {
    let def;
    const db = {
      cachedMatchesOrNull: () => [], cachedProfiles: () => prof, cachedPlayersFull: () => [],
      playersShared: async () => [], matchesShared: async () => [], myOpenid: async () => 'u1', profilesOf: () => prof,
    };
    const file = path.resolve(__dirname, '../components/player-home/player-home.js');
    const events = [];
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (id === '../../utils/db' ? db : createRequire(file)(id)), Component: (d) => { def = d; }, console, wx: {}, setTimeout: (f) => f() });
    const c = Object.assign({}, def.methods, {
      data: Object.assign(JSON.parse(JSON.stringify(def.data)), { uid: 'u1', mine }),
      setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); }, triggerEvent: (n, d) => events.push([n, d]),
    });
    await c.load();
    return { c, events };
  };
  const a = await home(true, {});
  assert.strictEqual(a.c.data.view.profile, null);
  assert.deepStrictEqual([a.c.data.view.career.has, a.c.data.view.career.got, a.c.data.view.career.total >= 21], [false, 0, true], '没资料也有空的生涯成就摘要');
  a.c.openBadges();
  assert.ok(a.c.data.sheetBadges.length >= 21, '点开弹层按需加载全部徽章');
  const sumA = a.events.find(([n, d]) => n === 'summary' && d.report);
  assert.ok(sumA, '交给「我的」页显示入口格子');
  assert.deepStrictEqual([sumA[1].report.tag, sumA[1].report.unlocked], ['0/5 场解锁球风', false], '球风数据入口照样显示');
  const b = await home(true, { u1: { name: '阿明', shown: true } });
  const sumB = b.events.find(([n, d]) => n === 'summary' && d.report);
  assert.deepStrictEqual([b.c.data.view.career.has, sumB[1].report.tag], [false, '0/5 场解锁球风'], '设了资料还没比赛：一样');
  const o = await home(false, {});
  assert.deepStrictEqual([o.c.data.report, o.c.data.view.career], [null, undefined], '看别人没资料的主页：照旧不显示');
  const xml = read('components/player-home/player-home.wxml');
  const sheetBlock = xml.indexOf('<block wx:if="{{mine && badgeSheet && view && view.career}}">');
  assert.ok(sheetBlock > xml.lastIndexOf('</block>', sheetBlock) && xml.lastIndexOf('</block>', sheetBlock) > xml.indexOf('<block wx:if="{{view.profile}}">'), '「我的」生涯成就弹层不在「有资料才显示」的块里（没资料也能点开看 21 个徽章）');

  // 球风数据页
  const report = (myId, prof) => {
    let def;
    const file = path.resolve(__dirname, '../pkg-tools/report/report.js');
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      require: (id) => (id === '../../utils/db' ? { cachedOpenid: () => myId, cachedProfiles: () => prof, cachedPlayersFull: () => [], cachedMatches: () => [], cachedMatchesOrNull: () => [], profilesOf: () => prof } : createRequire(file)(id)),
      Page: (d) => { def = d; }, console, wx: { hideShareMenu() {}, setNavigationBarTitle() {} },
    });
    const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); }, load() {} });
    p.onLoad({ uid: 'u1' });
    return p.data;
  };
  const self = report('u1', {});
  assert.deepStrictEqual([self.view.profile.none, self.view.profile.name, self.view.style.unlocked, self.view.style.played, self.view.style.need, self.annual], [true, '未设置资料', false, 0, 5, null], '本人没资料：锁着的雷达，没有年度数据');
  assert.strictEqual(report('u2', {}).view, null, '看别人没资料：照旧「暂无球员数据」');
  const zero = report('u1', { u1: { name: '阿明', shown: true } });
  assert.strictEqual(zero.annual.hasPlay, false, '今年还没打过：不放「生成战报图」');
});

test('头像首字居中：所有 <pl-av> 用的样式类都带居中（2026-12-05 真机上球风数据头卡的首字跑到左上角）；球风数据页标题只写「球风数据」', () => {
  const glob = (d) => fs.readdirSync(path.join(__dirname, '..', d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? glob(path.join(d, e.name)) : [path.join(d, e.name)]));
  const app = read('app.wxss');
  const bad = [];
  ['pages', 'components', 'pkg-manage', 'pkg-tools'].flatMap(glob).filter((f) => f.endsWith('.wxml')).forEach((w) => {
    const x = read(w), cf = w.replace(/\.wxml$/, '.wxss');
    const css = fs.existsSync(path.join(__dirname, '..', cf)) ? read(cf) : '';
    (x.match(/<pl-av[^>]*class="[^"]+"/g) || []).forEach((tag) => {
      const ks = tag.match(/class="([^"]+)"/)[1].split(/\s+/).filter((k) => k && !/[{}]/.test(k));
      const ok = ks.some((k) => [css, app].some((src) => new RegExp('\\.' + k.replace(/-/g, '\\-') + '\\b[^{}]*\\{[^}]*justify-content: center').test(src)));
      if (!ok) bad.push(w + ' ' + ks.join(' '));
    });
  });
  assert.deepStrictEqual(bad, []);
  assert.ok(/"navigationBarTitleText": "球风数据"/.test(read('pkg-tools/report/report.json')) && !/setNavigationBarTitle/.test(read('pkg-tools/report/report.js')), '标题由页面配置写死，页面里不再按名字改');
});

test('「我的」页 Bento 档案升级版（2026-12-14）：近 30 场胜负格子 & 赛季目标双格 + 我的主力装备橱窗 + 最强球风高亮', async () => {
  const xml = read('pages/me/me.wxml'), css = read('pages/me/me.wxss');
  assert.ok(/class="me-bn-row"/.test(xml) && /wx:for="\{\{last30\.dots\}\}"/.test(xml) && /class="me-gbar"/.test(xml), 'Bento 双格：近 30 场格子与目标进度');
  const bnBlock = xml.slice(xml.indexOf('class="me-bn-row"'), xml.indexOf('class="me-bx me-eq"'));
  assert.ok(!/bindtap=|hover-class=|热力图 ›/.test(bnBlock), '近 30 场和赛季目标只展示，不绑点击跳转和箭头文案');
  assert.ok(/class="me-bx me-eq">/.test(xml) && /class="me-eq-go"[^>]*bindtap="openRacket"/.test(xml) && /<rk-art class="me-eq-rk"[^>]*look="\{\{equip\.look\}\}" upright \/>/.test(xml) && /class="me-eq-coil"/.test(xml), '我的装备双格橱窗（两格纯展示不跳转，点右上角球拍管理切 tab）');
  const eqGrid = xml.slice(xml.indexOf('class="me-eq-grid"'), xml.indexOf('class="me-eq-empty"'));
  assert.ok(!/bindtap=|hover-class=/.test(eqGrid), '1 号拍与当前球线两个展示格无点击效果');
  assert.ok(/\.me-ax-fill\.me-ax-top \{ background: #C9E33A; \}/.test(css) && /index === home\.topAxis \? 'me-ax-top' : ''/.test(xml), '球风最强维度黄绿高亮');

  // 跑一遍 pages/me/me.js：首帧缓存、summary 目标 4 种状态、装备主拍排序与 tab 切换
  const year = String(new Date().getFullYear());
  const dAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const rMain = { id: 'r1', no: 1, brand: 'wilson', model: 'Blade', status: 'active', remind: {} };
  const rSpare = { id: 'r2', no: 2, brand: 'head', model: 'Speed', status: 'spare', remind: {} };
  const logs = [
    { id: 's1', racketId: 'r1', kind: 'string', date: dAgo(5), main: { brand: 'head', model: 'Hawk Touch' }, mains: 53, crosses: 53, color: 'gray' },
    { id: 'p1', racketId: 'r1', kind: 'play', date: dAgo(2), minutes: 120 },
  ];
  const state = {
    goals: [{ year, level: 4.5, matches: 0 }],
    rackets: { rackets: [rSpare, rMain], logs },
    switched: [],
  };
  const file = path.resolve(__dirname, '../pages/me/me.js');
  let def;
  const mockReq = (id) => {
    if (id === '../../utils/member') return { knownActive: () => true, isAdminLocal: () => false, refreshPending: async () => ({ uid: 'u1', isAdmin: false, joinedAt: 1 }), statusCached: async () => ({ uid: 'u1', isAdmin: false, joinedAt: 1 }) };
    if (id === '../../utils/rackets') return { cachedList: () => state.rackets, load: async () => state.rackets };
    if (id === '../../utils/archive') return { list: async () => [], peekTraining: () => ({ goals: state.goals, logs: state.logs || [] }), training: async () => ({ goals: state.goals, logs: state.logs || [] }) };
    return createRequire(file)(id);
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: mockReq, Page: (d) => { def = d; }, console, Date,
    wx: {
      hideShareMenu() {},
      getStorageSync: (k) => (k === 'my_openid' ? 'u1' : k === 'joined_at' ? 1 : ''),
      switchTab: (o) => state.switched.push(o.url),
      navigateTo() {},
    },
  });
  const pg = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } });
  pg.onLoad();
  assert.strictEqual(pg.data.equipReady, true, '首帧读取本机球拍缓存');
  assert.deepStrictEqual([pg.data.equip.id, pg.data.equip.title, pg.data.equip.name], ['r1', '1 号拍', 'Wilson Blade'], '主力在役拍排在备用拍前面');
  assert.strictEqual(pg.data.equip.str.short, 'Hawk Touch');

  // 近 30 场只画格子，赛季目标只有数字和进度条，解锁后不写球风标签（2026-12-28 用户要求）
  assert.strictEqual(pg.data.last30.dots.length, 30);
  pg.onHomeSummary({ detail: { report: { tag: '0/5 场解锁球风', unlocked: false, last30: { res: [] } } } });
  assert.strictEqual(pg.data.home.report.tag, '0/5 场解锁球风', '没解锁的留着，不然不知道雷达为什么是空的');
  assert.deepStrictEqual([pg.data.goalCard.pre, pg.data.goalCard.big, pg.data.goalCard.unit], ['目标', '4.5', ''], '还没定级只写目标，不再写一遍「待定级」');
  assert.ok(!/last30\.(?:played|sub)|goalCard\.(?:sub|pctText)|me-eq-sub/.test(xml), '双格不写场数、赢了几场、还差多少、百分比；装备两格只写名字，不写穿线次数、磅数、几天前');

  // 1. 设了等级目标
  pg.onHomeSummary({ detail: { report: { tag: '出勤王', unlocked: true, axes: [{ k: 'a', l: '胜率', v: 70 }, { k: 'b', l: '关键分', v: 92 }], topAxis: 1, last30: { res: [1, 0, 1] }, curLevel: 4.12, yearPlayed: 14 } } });
  assert.deepStrictEqual([pg.data.home.topAxis, pg.data.home.report.tag, pg.data.last30.dots.map((d) => d.r || '-').join('')], [1, '', 'wlw' + '-'.repeat(27)]);
  assert.deepStrictEqual([pg.data.goalCard.big, pg.data.goalCard.unit, pg.data.goalCard.pct], ['4.12', '/ 4.5 档', 75]);

  // 2. 设了年度场次目标
  state.goals = [{ year, level: 0, matches: 50 }];
  await pg.loadGoal();
  assert.deepStrictEqual([pg.data.goalCard.title, pg.data.goalCard.big, pg.data.goalCard.unit, pg.data.goalCard.pct], ['年度目标', '14', '/ 50 场', 28]);

  // 2b. 只设了年度训练时长目标
  state.goals = [{ year, level: 0, matches: 0, hours: 20 }];
  state.logs = [{ date: `${year}-05-01`, minutes: 150 }, { date: `${year}-05-02`, minutes: 90 }];
  await pg.loadGoal();
  assert.deepStrictEqual([pg.data.goalCard.title, pg.data.goalCard.big, pg.data.goalCard.unit, pg.data.goalCard.pct], ['训练目标', '4', '/ 20 小时', 20]);

  // 3. 未设自定义目标：按下一 0.5 档算升档进度（纯展示，不带跳转箭头）
  state.goals = [];
  await pg.loadGoal();
  assert.deepStrictEqual([pg.data.goalCard.unit, pg.data.goalCard.pct], ['/ 4.5 档', 24]);

  // 4. 空球拍列表 & 跳转球拍 tab
  state.rackets = { rackets: [], logs: [] };
  await pg.loadEquip();
  assert.deepStrictEqual([pg.data.equip, pg.data.equipReady], [null, true]);
  pg.openRacket();
  assert.deepStrictEqual(state.switched, ['/pages/racket/racket']);

  // 跑一遍 player-home：mine=true 下发的 summary 带 last30（排除弃权，新的在前，最多 30 场）与 curLevel / yearPlayed
  const phFile = path.resolve(__dirname, '../components/player-home/player-home.js');
  let compDef;
  const today = dAgo(0), yest = dAgo(1);
  const phPlayers = [{ uid: 'u1', self: true, name: '阿明', shown: true, level: 3 }, { uid: 'u2', self: true, name: '对手', shown: true, level: 3 }];
  const phMatches = ID.normalizeMatches([
    m('m1', ['阿明'], ['对手'], ['u1'], ['u2'], 'a', today),
    m('m2', ['阿明'], ['对手'], ['u1'], ['u2'], 'a', today),
    m('m3', ['阿明'], ['对手'], ['u1'], ['u2'], 'b', yest),
    Object.assign(m('m4', ['阿明'], ['对手'], ['u1'], ['u2'], 'a', yest), { outcome: 'walkover' }),
  ], phPlayers);
  const phProfs = { u1: { uid: 'u1', name: '阿明', shown: true, level: 3 }, u2: { uid: 'u2', name: '对手', shown: true, level: 3 } };
  vm.runInNewContext(fs.readFileSync(phFile, 'utf8'), {
    require: (id) => (id === '../../utils/db' ? {
      cachedOpenid: () => 'u1', cachedProfiles: () => phProfs, cachedPlayersFull: () => phPlayers,
      cachedMatchesOrNull: () => phMatches, profilesOf: () => phProfs,
      playersShared: async () => phPlayers, matchesShared: async () => phMatches, myOpenid: async () => 'u1',
    } : createRequire(phFile)(id)),
    Component: (d) => { compDef = d; }, console, Date, setTimeout: (f) => f(), wx: { nextTick: (f) => f() },
  });
  const evs = [];
  const ph = Object.assign({}, compDef.methods, {
    data: Object.assign(JSON.parse(JSON.stringify(compDef.data)), { uid: 'u1', mine: true }),
    setData(o) { Object.assign(this.data, o); },
    triggerEvent(n, d) { evs.push([n, d]); },
  });
  await ph.load();
  const rep = evs[evs.length - 1][1].report;
  assert.deepStrictEqual(Array.from(rep.last30.res), [1, 1, 0], '排除弃权；今天赢的两场在前，昨天输的在后');
  ph.srcRef = null; ph.render(phProfs, phPlayers, [], 'u1', false);
  assert.strictEqual(evs[evs.length - 1][1].report.last30, undefined, '比赛数据还没读到：不当成没打过');
  assert.strictEqual(typeof rep.curLevel, 'number');
  assert.strictEqual(rep.yearPlayed, 3);
});

test('「我的」页三列 Bento 功能瓷砖（2026-12-14 方案 A）：LULU 积分 / 成长档案 / 生涯成就并排等宽，点生涯成就弹底部 21 徽章弹层且切页自动收起', async () => {
  const meXml = read('pages/me/me.wxml'), meCss = read('pages/me/me.wxss');
  const phXml = read('components/player-home/player-home.wxml'), phCss = read('components/player-home/player-home.wxss');
  assert.ok(/class="me-trio"/.test(meXml) && (meXml.match(/class="me-tri"/g) || []).length === 3, '三列等宽 Bento 瓷砖');
  assert.ok(/bindtap="openCup"/.test(meXml) && /bindtap="openGrowth"/.test(meXml) && /bindtap="openBadges"/.test(meXml), '三格分别绑定积分、成长档案、生涯成就');
  assert.ok(meCss.indexOf('.me-ic.me-tri-ic') > meCss.indexOf('.me-ic {'), '.me-tri-ic 在 .me-ic 之后覆盖尺寸');
  assert.ok(!/class="card cr-bar"/.test(phXml), 'player-home 不再在底部单独画一条生涯成就摘要卡');
  assert.ok(/\.cr-sh-x \{ width: 88rpx; height: 88rpx; line-height: 88rpx; margin: -16rpx;/.test(phCss), '弹层关闭按钮 88rpx 可点区');
  assert.ok(/\.cr-sh \{[^}]*bottom: calc\(100rpx \+ env\(safe-area-inset-bottom\)\)/.test(phCss), '弹层贴在自绘标签栏上方');

  // 跑一遍 player-home：生涯成就弹层开关与切页自动收起
  const phFile = path.resolve(__dirname, '../components/player-home/player-home.js');
  const runHome = async (mine, matches) => {
    let compDef;
    const ps = [{ uid: 'u1', self: true, name: '阿明', shown: true, level: 3 }, { uid: 'u2', self: true, name: '对手', shown: true, level: 3 }];
    const pf = { u1: { uid: 'u1', name: '阿明', shown: true, level: 3 }, u2: { uid: 'u2', name: '对手', shown: true, level: 3 } };
    const norm = ID.normalizeMatches(matches, ps);
    vm.runInNewContext(fs.readFileSync(phFile, 'utf8'), {
      require: (id) => (id === '../../utils/db' ? {
        cachedOpenid: () => 'u1', cachedProfiles: () => pf, cachedPlayersFull: () => ps,
        cachedMatchesOrNull: () => norm, profilesOf: () => pf,
        playersShared: async () => ps, matchesShared: async () => norm, myOpenid: async () => 'u1',
      } : createRequire(phFile)(id)),
      Component: (d) => { compDef = d; }, console, Date, setTimeout: (f) => f(), wx: { nextTick: (f) => f() },
    });
    const evs = [];
    const c = Object.assign({}, compDef.methods, {
      data: Object.assign(JSON.parse(JSON.stringify(compDef.data)), { uid: 'u1', mine }),
      setData(o) { Object.assign(this.data, o); },
      triggerEvent(n, d) { evs.push([n, d]); },
    });
    await c.load();
    return { c, compDef, evs };
  };

  const empty = await runHome(true, []);
  assert.deepStrictEqual([empty.c.careerBadges.length > 0, empty.c.careerBadges.some((b) => b.got), empty.c.data.badgeSheet], [true, false, false]);
  empty.c.openBadges();
  assert.deepStrictEqual([empty.c.data.badgeSheet, empty.c.data.badgeOnlyGot], [true, false]);
  empty.compDef.pageLifetimes.hide.call(empty.c);
  assert.strictEqual(empty.c.data.badgeSheet, false, '切走 tab 自动收起弹层');

  const win60 = (id, stage) => ({
    _id: id, a: ['阿明'], b: ['对手'], aIds: ['u1'], bIds: ['u2'], winner: 'a',
    sets: [{ a: 6, b: 0 }], date: '2026-12-10', createdAt: Number(id.slice(1)),
    drawId: 'd1', drawTitle: '冬日积分站', stage,
  });
  const rich = await runHome(true, [win60('m1', '小组赛'), win60('m2', '半决赛'), win60('m3', '最后一轮')]);
  assert.ok(rich.c.careerBadges.filter((b) => b.got).length >= 6);
  rich.c.openBadges();
  rich.c.toggleSheetBadges();
  assert.strictEqual(rich.c.data.badgeOnlyGot, true);
  rich.c.closeBadges();
  assert.strictEqual(rich.c.data.badgeSheet, false);

  // 三格只有居中的图标和标题，不写积分 / 场次 / 徽章数（2026-12-27 用户要求删）
  const trio = meXml.slice(meXml.indexOf('class="me-trio"'), meXml.indexOf('</player-home>'));
  assert.ok(!/\{\{/.test(trio), '三格里没有会变的数字');
  assert.ok(!/me-tri-(sub|bar)/.test(meXml + meCss) && !/cupSub|growthSub|BADGE_TOTAL/.test(read('pages/me/me.js')));
});

test('同日排序与连胜一致性（P1-9）：同日倒序输入下 annualView.bestStreak / styleView 与 career.js 一致；近期与交手同日按 tsOf 降序（不再按 _id 乱序）', () => {
  const CA = require('../utils/career');
  const mk = (id, winner, date, createdAt) => ({
    _id: id, a: ['Ann'], b: ['Cat'], aIds: ['ann'], bIds: ['cat'], winner,
    sets: [{ a: winner === 'a' ? 6 : 2, b: winner === 'a' ? 2 : 6 }], date, createdAt,
  });
  // 真实时间顺序：11-19 胜 → 11-20 连续 3 胜（_id 字典序刻意与时间相反：m_z 最早、m_a 最晚）→ 11-20 最后一场负
  // 正确最长连胜应为 4；若只按 date 升序，倒序输入（dataset 默认 date desc, ts desc）会把 11-20 的负排在最前导致误算成 3
  const fwdRaw = [
    mk('m0', 'a', '2026-11-19', 50),
    mk('m_z', 'a', '2026-11-20', 100),
    mk('m_m', 'a', '2026-11-20', 200),
    mk('m_b', 'a', '2026-11-20', 300),
    mk('m_a', 'b', '2026-11-20', 400),
  ];
  const revRaw = fwdRaw.slice().reverse();
  const fwd = ID.normalizeMatches(fwdRaw, players);
  const rev = ID.normalizeMatches(revRaw, players);

  const carFwd = CA.career(fwd, 'ann', 'Ann');
  const carRev = CA.career(rev, 'ann', 'Ann');
  const pvFwd = PV.playerView(profiles, players, fwd, 'ann');
  const pvRev = PV.playerView(profiles, players, rev, 'ann');
  const annFwd = PV.annualView(pvFwd, fwd, 'ann', 'Ann', '2026');
  const annRev = PV.annualView(pvRev, rev, 'ann', 'Ann', '2026');

  assert.strictEqual(carFwd.bestStreak, 4);
  assert.strictEqual(carRev.bestStreak, 4);
  assert.strictEqual(annFwd.bestStreak, 4, '正序输入 annualView.bestStreak 与 career 一致');
  assert.strictEqual(annRev.bestStreak, 4, '同日倒序输入 annualView.bestStreak 与 career 一致（不被误算成 3）');
  assert.deepStrictEqual(pvRev.style.axes, pvFwd.style.axes, '同日倒序输入 styleView 五维分（含稳定发挥）与正序完全一致');

  const wantDesc = ['m_a', 'm_b', 'm_m', 'm_z', 'm0'];
  assert.deepStrictEqual(pvRev.rows.map((r) => r.id), wantDesc, 'playerView.rows 同日按 tsOf 降序，不按 _id 字典序');
  assert.deepStrictEqual(pvFwd.rows.map((r) => r.id), wantDesc, 'playerView.rows 正序输入同样按 tsOf 降序');
});
