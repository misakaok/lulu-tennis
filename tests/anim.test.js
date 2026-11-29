// 数字滚动 utils/anim.js（纯展示：只影响显示过程，最后一帧必须是原值）
const assert = require('assert');
const Anim = require('../utils/anim');

const T = [];
const clock = require('./fake-clock')(); // 虚拟时间：动画照常一帧帧走，不用真的等它放完
const test = (name, fn) => T.push({ name, fn: () => clock.run(fn) });
const wait = clock.wait;
// 模拟页面：setData 支持 'a.b' 路径
const page = (data) => ({
  data, frames: 0,
  setData(o, cb) {
    this.frames++;
    Object.keys(o).forEach((k) => { const ks = k.split('.'); let t = this.data; while (ks.length > 1) t = t[ks.shift()]; t[ks[0]] = o[k]; });
    if (cb) setTimeout(cb, 16); // 渲染完成后回调（下一帧）
  },
});

test('rollText：文字里的数字按进度缩小，小数位数和其他文字不变', () => {
  assert.strictEqual(Anim.rollText('12胜 5负', 0.5), '6胜 3负');
  assert.strictEqual(Anim.rollText('3.52', 0.5), '1.76');
  assert.strictEqual(Anim.rollText('62%', 0), '0%');
  assert.strictEqual(Anim.rollText(40, 1), '40');
  assert.strictEqual(Anim.rollText('暂无', 0.3), '暂无');
});

test('roll：起始帧从 0 开始，结束后是原值（类型不变）；每个页面只滚一次', async () => {
  const p = page({ me: { played: 12, rate: 58, level: '3.52' } });
  const first = Anim.roll(p, { 'me.played': 12, 'me.rate': 58, 'me.level': '3.52' });
  assert.deepStrictEqual(first, { 'me.played': '0', 'me.rate': '0', 'me.level': '0.00' });
  await wait(Anim.MS + 150);
  assert.deepStrictEqual(p.data.me, { played: 12, rate: 58, level: '3.52' });
  assert.ok(p.frames > 3);
  assert.deepStrictEqual(Anim.roll(p, { 'me.played': 13 }), {});
});

test('roll：没有数据（0、暂无）时不滚，等有数据再滚；滚动中重新渲染（缓存画完云端又画）接着滚到新值，不跳到终点', async () => {
  const p = page({ s: { n: 0, t: '暂无' } });
  assert.deepStrictEqual(Anim.roll(p, { 's.n': 0, 's.t': '暂无' }), {});
  assert.deepStrictEqual(Anim.roll(p, { 's.n': 20, 's.t': '暂无' }), { 's.n': '0' }); // 没有数字的字段不参与
  await wait(80);
  const mid = Anim.roll(p, { 's.n': 40 }); // 新的渲染：放当前进度的一帧，不是终值
  const v = Number(mid['s.n']);
  assert.ok(v > 0 && v < 40, '接着滚，不跳到 40：' + mid['s.n']);
  p.setData(mid);
  const seen = [];
  const set = p.setData.bind(p);
  p.setData = (o) => { if (o['s.n'] !== undefined) seen.push(Number(o['s.n'])); set(o); };
  await wait(Anim.MS + 150);
  assert.strictEqual(p.data.s.n, 40);
  assert.ok(seen.every((x, i) => i === 0 || x >= seen[i - 1]) && seen[0] >= v, '只往上走，不回头');
  assert.deepStrictEqual(Anim.roll(p, { 's.n': 41 }), {}, '滚完以后不再滚');
});

test('once：一次启动只返回一次 true', () => {
  assert.strictEqual(Anim.once('t-x'), true);
  assert.strictEqual(Anim.once('t-x'), false);
  assert.strictEqual(Anim.once('t-y'), true);
});

test('leave / enter：切换 tab 回来时重播（动画类、数字从 0 再滚到原值）；只是被子页面盖住时不重播', async () => {
  const p = page({ play: true, me: { played: 12, rate: 58 } });
  Anim.roll(p, { 'me.played': 12, 'me.rate': 58 });
  await wait(Anim.MS + 150);
  global.getCurrentPages = () => [p, {}]; // 点进详情页
  Anim.leave(p);
  assert.strictEqual(p.data.play, true);
  assert.deepStrictEqual(Anim.enter(p), {});
  // 点进详情页：onHide 时新页面还没进页面栈，稍后才进 → 也不重播（2026-11-25 用户说返回战绩页闪一下）
  global.getCurrentPages = () => [p];
  Anim.leave(p);
  global.getCurrentPages = () => [p, {}];
  await wait(Anim.LEAVE_MS + 50);
  assert.strictEqual(p.data.play, true);
  Anim.enter(p);
  // 退到后台马上又回来（还没到 LEAVE_MS）：保持原样
  global.getCurrentPages = () => [p];
  Anim.leave(p);
  Anim.enter(p);
  await wait(Anim.LEAVE_MS + 50);
  assert.strictEqual(p.data.play, true);
  global.getCurrentPages = () => [{}]; // 切到别的 tab
  Anim.leave(p);
  await wait(Anim.LEAVE_MS + 50);
  assert.strictEqual(p.data.play, false);
  assert.deepStrictEqual(p.data.me, { played: '0', rate: '0' });
  // 切走期间数据变了：仍停在 0，回来时滚到新值
  assert.deepStrictEqual(Anim.roll(p, { 'me.played': 13, 'me.rate': 60 }), { 'me.played': '0', 'me.rate': '0' });
  p.data.me = { played: '0', rate: '0' };
  const plays = [];
  const set0 = p.setData;
  p.setData = function (o, cb) { if (o.play !== undefined) plays.push(o.play); return set0.call(this, o, cb); };
  assert.deepStrictEqual(Anim.enter(p), {}, '重播自己 setData，返回空');
  // 先确认「入场前」画出来（play: false + 数字 0），下一帧才加上动画类（不挤在同一帧，免得上下弹两下）
  assert.deepStrictEqual(plays, [false]);
  await wait(40);
  assert.deepStrictEqual(plays, [false, true]);
  await wait(Anim.MS + 150);
  assert.deepStrictEqual(p.data.me, { played: 13, rate: 60 });
  Anim.enter(p);
  assert.deepStrictEqual(plays, [false, true], '只重播一次');
  delete global.getCurrentPages;
});

test('页面接入：战绩、排行、球拍切 tab 回来都不重播（无 play / ani-wait，不调 leave / enter），入场动画类固定', () => {
  const fs = require('fs');
  const path = require('path');
  ['index', 'rank', 'racket'].forEach((n) => {
    const base = path.join(__dirname, '..', 'pages', n, n);
    const wxml = fs.readFileSync(base + '.wxml', 'utf8'), js = fs.readFileSync(base + '.js', 'utf8');
    // 2026-11-29 用户觉得切 tab 内容先透明再滑入像闪一下，战绩、排行也不再重播（球拍页原本就不重播）
    assert.ok(!/\bplay\b|ani-wait/.test(wxml), n + ' wxml 不应再有 play 或 ani-wait');
    assert.ok(!/\bplay\s*:/.test(js), n + ' js data 不应再有 play');
    assert.ok(!/Anim\.(leave|enter)/.test(js), n + ' js 不应调用 Anim.leave / Anim.enter');
  });
  const idx = fs.readFileSync(path.join(__dirname, '..', 'pages', 'index', 'index.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{me\}\}" class="mine bg-host"/.test(idx) && !/ani-sheen/.test(idx), '「我的战绩」卡已去掉高光扫过');
  assert.ok(/class="mf \{\{item\.w \? 'w' : ''\}\} ani-pop"/.test(idx), '战绩页最近几场胜负球使用固定 ani-pop');
  // 比赛卡片列表不做入场动画也不做按下缩放回弹（2026-11-25 用户要求取消）
  assert.ok(/class="mc win-\{\{item\.winner\}\}" data-id/.test(idx) && !/class="mc [^"]*"[^>]*hover-class="tap-on"/.test(idx), '战绩页比赛卡片不要入场动画和按下缩放');
  // 排行榜领奖台入场动画类固定（只在首次出现时播一次）；表格（名次行、胜率条）不做动画（2026-11-25 用户要求取消）
  const rkw = fs.readFileSync(path.join(__dirname, '..', 'pages', 'rank', 'rank.wxml'), 'utf8');
  assert.ok(/class="pod r\{\{item\.rank\}\} ani-in"/.test(rkw) && /class="medal-img ani-pop"/.test(rkw) && /class="pod-base ani-grow-y"/.test(rkw), '排行榜领奖台使用固定入场动画类（不再带高光）');
  assert.ok(/class="tr \{\{item\.key === myKey \? 'me' : ''\}\}" hover-class/.test(rkw), '排行榜表格行不要入场动画');
  assert.ok(/class="rate-fill" style/.test(rkw), '胜率条不要生长动画');
  assert.ok(!/\.rate-fill \{[^}]*transition/.test(fs.readFileSync(path.join(__dirname, '..', 'pages', 'rank', 'rank.wxss'), 'utf8')), '胜率条不要宽度过渡');
  // 战绩页 onHide 保留 Anim.covered / Anim.LEAVE_MS（不漏消息判定是否切走 tab，和动画无关）
  const idxJs = fs.readFileSync(path.join(__dirname, '..', 'pages', 'index', 'index.js'), 'utf8');
  assert.ok(/Anim\.covered\(this\)/.test(idxJs) && /Anim\.LEAVE_MS/.test(idxJs), '战绩页保留不漏消息的 covered / LEAVE_MS');
  // 等待态类保留在全局样式里备用（一下子到位，不走按下回弹过渡）
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'app.wxss'), 'utf8'), /\.ani-wait, \.ani-wait-x, \.ani-wait-y, \.ani-wait-pop \{ transition: none !important; \}/);
});

test('缓动：4 次方减速（快起慢刹），两端是 0 和 1、全程单调不回头；滚动约 28ms 一帧', async () => {
  assert.strictEqual(Anim.ease(0), 0);
  assert.strictEqual(Anim.ease(1), 1);
  assert.ok(Math.abs(Anim.ease(0.5) - (1 - Math.pow(0.5, 4))) < 1e-12);
  assert.ok(Anim.ease(0.25) > 0.68, '前四分之一就走完大半');
  let prev = 0;
  for (let i = 1; i <= 100; i++) { const v = Anim.ease(i / 100); assert.ok(v >= prev && v <= 1); prev = v; }
  const p = page({ n: 0 });
  Anim.roll(p, { n: 40 });
  await wait(Anim.MS + 100);
  assert.strictEqual(p.data.n, 40);
  assert.ok(p.frames >= Math.floor(Anim.MS / 28) - 2 && p.frames <= Math.ceil(Anim.MS / 28) + 2, '帧数按 28ms 一帧');
});

test('全局动效类：只动 transform / opacity、已去掉高光扫过；排行领奖台按名次错峰（第 3 → 2 → 1）', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'app.wxss'), 'utf8');
  ['ani-pop', 'ani-score'].forEach((k) => assert.ok(new RegExp('@keyframes ' + k + ' ').test(css), k));
  assert.ok(!/ani-sheen/.test(css), 'app.wxss 已去掉 .ani-sheen 和 @keyframes ani-sheen');
  assert.ok(/\.ani-in \{ animation: ani-in [^;]*cubic-bezier\(0\.22, 1, 0\.36, 1\)/.test(css));
  assert.match(css, /\.num \{ font-family: "DIN Alternate", "Avenir Next Condensed", "Roboto Condensed", -apple-system, Roboto, sans-serif;/);
  // 毛玻璃块：半透明底不低于 0.16（不支持模糊的老机型照样看得清），入场 / 按压都不缩放。
  // 底色是半透白（.hero-tag）或烟熏冷紫 rgba(56, 54, 108, …)（球员卡数据条、战绩页 .ms、比赛详情 .hset，2026-11-25 统一）
  [['pkg-manage/match/match.wxss', ['hset', 'hero-tag']], ['pages/index/index.wxss', ['ms']], ['components/player-home/player-home.wxss', ['pc-stats']]].forEach(([f, ks]) => {
    const x = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    ks.forEach((k) => {
      const rule = x.match(new RegExp('\\n\\.' + k + ' \\{([^}]*)\\}'))[1];
      if (k !== 'hero-tag') assert.ok(/background: rgba\(56, 54, 108, 0\.16\)/.test(rule), k + ' 是烟熏冷紫底（三张紫色头卡的数据块统一；0.22 偏沉，2026-11-25 调浅到 0.16）');
      assert.ok(/backdrop-filter: blur/.test(rule), k);
      const bg = rule.match(/background: rgba\((?:255, ?255, ?255|56, ?54, ?108), ?([\d.]+)\)/);
      assert.ok(bg && Number(bg[1]) >= 0.16, k);
    });
  });
  assert.ok(!/scale/.test(fs.readFileSync(path.join(__dirname, '..', 'pkg-manage/match/match.wxss'), 'utf8').match(/@keyframes hset-in [^\n]*/)[0]));
  // 动画只动 transform / opacity
  (css.match(/@keyframes [^\n]*/g) || []).forEach((k) => {
    const props = (k.match(/[{;]\s*([a-z-]+):/g) || []).map((x) => x.replace(/[{;\s:]/g, ''));
    props.forEach((x) => assert.ok(x === 'transform' || x === 'opacity', k));
  });
  const rank = fs.readFileSync(path.join(__dirname, '..', 'pages', 'rank', 'rank.wxml'), 'utf8');
  const D = "\\{\\{item\\.rank === 1 \\? 600 : item\\.rank === 2 \\? 360 : 140\\}\\}ms";
  assert.match(rank, new RegExp('class="pod r\\{\\{item\\.rank\\}\\} ani-in" style="animation-delay:' + D + '"'));
  assert.match(rank, new RegExp('class="pod-base ani-grow-y" style="animation-delay:' + D + '"'));
  assert.match(rank, /class="medal-img ani-pop" style="animation-delay:\{\{item\.rank === 1 \? 1040 : item\.rank === 2 \? 800 : 580\}\}ms"/);
  // 领奖台底座不再有高光扫过
  const rcss = fs.readFileSync(path.join(__dirname, '..', 'pages', 'rank', 'rank.wxss'), 'utf8');
  assert.ok(!/ani-sheen|\.pod-base::after/.test(rcss), 'rank.wxss 已去掉底座高光');
  // 入场时长统一放慢约 25%（2026-11-25 用户觉得稍快），在全局类里改，页面不再单独覆盖
  [['ani-in', '0.62s'], ['ani-grow-x', '0.94s'], ['ani-grow-y', '0.78s'], ['ani-pop', '0.52s'], ['ani-score', '0.55s']].forEach(([k, d]) =>
    assert.ok(new RegExp('\\.' + k + ' \\{[^}]*animation: ' + k + ' ' + d.replace('.', '\\.')).test(css), k + ' 应为 ' + d));
  // 呼吸光点：外圈放大淡出，只动 transform / opacity（上面的 keyframes 检查也覆盖）
  assert.match(css, /@keyframes ani-pulse \{ 0% \{ opacity: 0\.7; transform: scale\(1\); \} 100% \{ opacity: 0; transform: scale\(2\.2\); \} \}/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'pages', 'draw', 'draw.wxml'), 'utf8'), /<view wx:if="\{\{item\.st === 'sign'\}\}" class="pulse"><\/view>\{\{item\.status\.text\}\}/);
  // .bg-host 卡片的第一个子元素仍是 .bg-img（高光不插子元素）
  ['pages/index/index.wxml', 'pkg-manage/match/match.wxml', 'components/player-home/player-home.wxml'].forEach((f) => {
    const x = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const re = /<view [^>]*class="[^"]*\bbg-host\b[^"]*"[^>]*>\s*(<[^>]*>)/g;
    let m, n = 0;
    while ((m = re.exec(x))) { n++; assert.ok(/^<image class="bg-img"/.test(m[1]), f + '：' + m[1]); }
    assert.ok(n > 0, f);
  });
});

test('触觉反馈 utils/haptic.js：没有 wx、没有 vibrateShort、调用抛错都不报错；有就按轻 / 中震', () => {
  const H = require('../utils/haptic');
  const had = Object.prototype.hasOwnProperty.call(global, 'wx'), old = global.wx;
  try {
    delete global.wx;
    H.light(); H.medium();
    global.wx = {};
    H.light(); H.medium();
    global.wx = { vibrateShort() { throw new Error('不支持'); } };
    H.light(); H.medium();
    const got = [];
    global.wx = { vibrateShort: (o) => { got.push(o.type); assert.strictEqual(typeof o.fail, 'function'); } };
    H.light(); H.medium();
    assert.deepStrictEqual(got, ['light', 'medium']);
  } finally { if (had) global.wx = old; else delete global.wx; }
});

test('滑动胶囊：活动首页、排行（两处）、积分榜、战绩筛选都用同一个滑块，宽度按项数等分、按选中项平移；滑块只过渡 transform', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const css = read('app.wxss');
  const thumb = css.match(/\n\.seg-thumb \{([^}]*)\}/)[1];
  assert.ok(/transition: transform 0\.42s cubic-bezier\(0\.34, 1\.24, 0\.64, 1\);/.test(thumb) && !/transition:[^;]*(left|width|background)/.test(thumb));
  assert.ok(/\.seg\.has-thumb \.seg-item \{[^}]*background: transparent;/.test(css), '选中项本身不再画白底');
  const want = [
    ['pages/draw/draw.wxml', "width:33.3333%;transform:translateX({{(tab === 'all' ? 0 : tab === 'mine' ? 1 : 2) * 100}}%)"],
    ['pages/rank/rank.wxml', "width:50%;transform:translateX({{view === 'cup' ? 100 : 0}}%)"],
    ['pages/rank/rank.wxml', "width:33.3333%;transform:translateX({{(filter === 'single' ? 1 : filter === 'double' ? 2 : 0) * 100}}%)"],
    ['components/cup-board/cup-board.wxml', 'width:{{100 / boards.length}}%;transform:translateX({{whichIdx * 100}}%)'],
    ['pages/index/index.wxml', "width:33.3333%;transform:translateX({{(filter === 'single' ? 1 : filter === 'double' ? 2 : 0) * 100}}%)"],
  ];
  want.forEach(([f, style]) => {
    const x = read(f);
    assert.ok(x.indexOf('<view class="seg-track"><view class="seg-thumb" style="' + style + '"></view></view>') >= 0, f + ' ' + style);
  });
  // 积分榜：切换时滑块位置跟着选中项
  const Module = require('module');
  const vm = require('vm');
  let def;
  const file = path.join(__dirname, '..', 'components/cup-board/cup-board.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (/utils\/(cloud|db)$/.test(id) ? {} : Module.createRequire(file)(id)), Component: (d) => { def = d; }, console, setTimeout: () => 0, wx: {} });
  const c = Object.assign({}, def.methods, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); }, render() {} });
  c.setWhich({ currentTarget: { dataset: { v: 'encounter' } } });
  assert.strictEqual(c.data.whichIdx, c.data.boards.findIndex((b) => b.value === 'encounter'));
  c.setWhich({ currentTarget: { dataset: { v: 'single' } } });
  assert.strictEqual(c.data.whichIdx, 0);
});

test('活动首页卡片：进行中的活动有进度条（已完成场数 / 总场数，四舍五入成百分比），报名中、已出冠军的没有', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const Module = require('module');
  const E = require('../utils/event');
  const file = path.join(__dirname, '..', 'pages/draw/draw.js');
  let def;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (/utils\/db$/.test(id) ? {} : Module.createRequire(file)(id)), Page: (d) => { def = d; }, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, wx: {}, getCurrentPages: () => [] });
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } });
  const drawn = { _id: 'b1', title: '周六单打', mode: 'bracket', size: 4, status: 'drawn', date: '2026-11-20', entrants: ['小明', '阿杰', '小周', '小林'], lines: [{ name: '小明' }, { name: '阿杰' }, { name: '小周' }, { name: '小林' }] };
  const sign = { _id: 'b2', title: '报名中', mode: 'bracket', size: 4, status: 'signup', date: '2026-11-30', entrants: [] };
  p.draws = [drawn, sign]; p.matches = []; p.signups = []; p.myId = '';
  p.render();
  const pr = E.progressOf(drawn, []);
  assert.ok(pr.total > 0);
  const v = p.list.find((x) => x._id === 'b1');
  assert.strictEqual(v.progressPct, Math.round((pr.done / pr.total) * 100));
  assert.strictEqual(v.progressShort, pr.done + '/' + pr.total + ' 场');
  assert.strictEqual(v.st, 'play');
  const s = p.list.find((x) => x._id === 'b2');
  assert.deepStrictEqual([s.progressShort, s.st], ['', 'sign']);
  const xml = fs.readFileSync(path.join(__dirname, '..', 'pages/draw/draw.wxml'), 'utf8');
  assert.ok(/<view wx:elif="\{\{item\.progressShort\}\}" class="d-pb">[\s\S]*?style="width:\{\{item\.progressPct\}\}%"[\s\S]*?<text class="d-pb-t num">\{\{item\.progressShort\}\}<\/text>/.test(xml));
  // 活动首页的活动卡片和「我的下一场」卡片点击直接进详情，不做按下缩放回弹（2026-11-25 用户觉得点进去前抖一下）
  assert.ok(/class="card draw [^"]*"[^>]*bindtap="open"/.test(xml) && !/class="card (?:draw|nx)[^"]*"[^>]*hover-class="tap-on"/.test(xml), '活动卡片不要按下缩放反馈');
});

test('排行榜领奖台包在「舞台卡」里（2026-11-25）：透视网球场底纹、底座长在卡片底边；筛选三行左对齐', () => {
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const xml = read('pages/rank/rank.wxml'), css = read('pages/rank/rank.wxss');
  const stage = xml.slice(xml.indexOf('<view wx:if="{{top.length}}" class="card stage">'), xml.indexOf('<!-- 完整榜单 -->'));
  assert.ok(stage.length > 0 && /<view class="stage-court"><\/view>/.test(stage));
  // 透视网球场（方向 B）：样式里的 base64 矢量线，只有线条（边线、底线、发球线、中线 + 球网虚线），没有图片 / 文字
  const m = css.match(/\.stage-court \{[^}]*url\("data:image\/svg\+xml;base64,([A-Za-z0-9+\/=]+)"\)/);
  assert.ok(m, '球场线写在样式里');
  const svg = Buffer.from(m[1], 'base64').toString('utf8');
  assert.ok(/^<svg /.test(svg) && !/<image|<text|href=/.test(svg), '只有矢量线条');
  assert.strictEqual((svg.match(/<line /g) || []).length, 8, '4 条边线 + 远端底线 + 远端发球线 + 远半场中线 + 球网（省掉近端发球线，不穿名字）');
  assert.ok(/stroke-dasharray="5 5"/.test(svg) && /id="n"/.test(svg) && /stop-opacity="0\.22"/.test(svg) && /stop-opacity="0\.02"/.test(svg), '球网是横向渐淡虚线，普通线四段渐隐');
  assert.ok(!/sc-arc|sc-mid/.test(xml + css), 'Gemini 版的中圈 / 中线已去掉');
  assert.ok(/<view class="podium \{\{top\.length >= 3 \? '' : 'few'\}\}">/.test(stage), '领奖台本身不再单独判断 top.length');
  assert.strictEqual((stage.match(/<image /g) || []).length, 1, '舞台卡里只有奖牌图标，不加图片');
  assert.ok(/\.stage \{[^}]*padding: 34rpx 20rpx 0;/.test(css) && /ellipse 46% 36% at 50% 29%/.test(css), '底部不留内边距，底座长在卡片底边；聚光对齐球网中点与第 1 名头像');
  assert.ok(!/\.stage \{[^}]*201,\s*227,\s*58/.test(css), '舞台卡静置背景不放黄绿底光，避免第 1 名延迟入场前空白处发绿');
  assert.ok(/\.stage-court \{[^}]*height: 520rpx; pointer-events: none; z-index: 0;/.test(css) && /\.podium \{ position: relative; z-index: 1;/.test(css));
  // 2026-11-29 克制改版：第 1 名头像水纹光环（ani-ring / ani-ring-sub）已去掉，保留领奖台、奖牌和透视球场线
  assert.ok(!/\.r1 \.pod-av::(before|after)/.test(css), 'rank.wxss 已去掉第 1 名头像水纹光环');
  assert.ok(!/ani-ring/.test(css) && !/ani-ring/.test(read('app.wxss')), 'rank.wxss 和 app.wxss 不再有 ani-ring / ani-ring-sub');
  assert.ok(/\.sort-row \{[^}]*justify-content: flex-start;/.test(css) && (css.match(/\.top-seg \{/g) || []).length === 1);
});

test('战绩页背景与记分牌（2026-11-25）：顶部淡紫柔幕、我的战绩卡对角柔光且内容盖在上面、比赛卡纯 CSS 球场暗纹；不加图片、不加入场动画', () => {
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const xml = read('pages/index/index.wxml'), css = read('pages/index/index.wxss');
  const rule = (sel) => { const m = css.match(new RegExp('\\n' + sel.replace(/[.:()]/g, '\\$&') + ' \\{([^}]*)\\}')); return m ? m[1] : ''; };
  // 柔幕：局部层叠，垫在页面内容下面
  assert.ok(/position: relative; z-index: 0;/.test(rule('.page')));
  assert.ok(/pointer-events: none; z-index: -1;/.test(rule('.page::before')) && /#A3A3CB 0%/.test(rule('.page::before')));
  // 我的战绩卡：::before 铺满整卡（z 0），内容 z 1；背景图仍是第一个子元素；已去掉高光扫过
  assert.ok(/<view wx:if="\{\{me\}\}" class="mine bg-host"[^>]*>\s*<image class="bg-img"/.test(xml));
  assert.ok(/bottom: 0;[^}]*z-index: 0;/.test(rule('.mine::before')) && !/\.mine::after/.test(css));
  assert.ok(/\n\.mine-h, \.mine-stats, \.mine-form \{ position: relative; z-index: 1; \}/.test(css));
  // 比赛卡：俯视横向网球场底纹（SVG 矢量线，无圆圈、无图片），在最底层；双方和比分在上面；卡片不加入场动画
  assert.ok(/<view class="mc-body">\s*(<!--[^>]*-->\s*)?<view class="mc-court"><\/view>/.test(xml));
  assert.ok(!/mc-mid|mc-arc/.test(xml + css), '去掉旧的圆圈中线，改用俯视网球场线');
  const mcM = css.match(/\.mc-court \{[^}]*url\("data:image\/svg\+xml;base64,([A-Za-z0-9+\/=]+)"\)/);
  assert.ok(mcM, '比赛卡球场线写在样式里');
  const mcSvg = Buffer.from(mcM[1], 'base64').toString('utf8');
  assert.ok(/^<svg /.test(mcSvg) && !/<image|<text|<circle|href=/.test(mcSvg), '只有矢量线条、无圆圈和图片');
  assert.strictEqual((mcSvg.match(/<line /g) || []).length, 6, '上下单打边线 + 左右发球线 + 发球中线 + 竖向球网虚线');
  assert.ok(/stroke-dasharray="4 4"/.test(mcSvg), '正中是球网虚线');
  assert.ok(/pointer-events: none; z-index: 0;/.test(rule('.mc-court')) && /\n\.mc-body \.sd, \.mc-body \.sc \{ position: relative; z-index: 1; \}/.test(css));
  assert.ok(!/\.mc\.win-[ab]::before/.test(css) && /\.mc\.win-a \.mc-body::before, \.mc\.win-b \.mc-body::before \{[^}]*#C6C6E4, #9E9EC8/.test(css) && /rgba\(163, 163, 203, 0\.09\)/.test(rule('.mc.win-a')), '胜方一侧用内缩浅淡紫圆头短竖条 + 冷雾紫微光，不放荧光黄绿通长竖条');
  assert.ok(/class="mc win-\{\{item\.winner\}\}" data-id/.test(xml) && !/class="mc [^"]*ani-/.test(xml) && !/class="mc [^"]*"[^>]*hover-class="tap-on"/.test(xml));
  const cards = xml.slice(xml.indexOf('<view class="date">'));
  assert.ok(!/<image /.test(cards.slice(0, cards.indexOf('class="fabs"'))), '比赛卡里不放图片');
});

test('减装饰（2026-11-29）：全项目不再出现 ani-sheen / ani-ring；sheenOk 与球员卡斜放球场线已移除', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.strictEqual(Anim.sheenOk, undefined, 'utils/anim.js 已删除 sheenOk');
  assert.strictEqual(typeof Anim.once, 'function', 'Anim.once 保留备用');
  // 递归扫描全部 wxml / wxss，不再出现 ani-sheen、ani-ring
  const walk = (dir, out) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out);
    else if (/\.(wxml|wxss)$/.test(e.name)) out.push(f);
  });
  const files = [path.join(root, 'app.wxss')];
  ['pages', 'components', 'pkg-manage', 'pkg-tools'].forEach((d) => walk(path.join(root, d), files));
  const hitSheen = [], hitRing = [];
  files.forEach((f) => {
    const s = fs.readFileSync(f, 'utf8');
    if (/ani-sheen/.test(s)) hitSheen.push(path.relative(root, f));
    if (/ani-ring/.test(s)) hitRing.push(path.relative(root, f));
  });
  assert.deepStrictEqual(hitSheen, [], '全项目 wxml / wxss 不再出现 ani-sheen');
  assert.deepStrictEqual(hitRing, [], '全项目 wxml / wxss 不再出现 ani-ring');
  // 球员卡已去掉斜放球场线（.court / .c-line），保留背景图与 ::before 对角微光
  const phXml = read('components/player-home/player-home.wxml');
  const phCss = read('components/player-home/player-home.wxss');
  assert.ok(!/class="court"|class="c-line/.test(phXml), 'player-home.wxml 已去掉斜放球场线');
  assert.ok(!/\.pcard \.court|\.c-line/.test(phCss), 'player-home.wxss 已去掉斜放球场线样式');
  assert.ok(/\.pcard::before \{/.test(phCss), '保留 ::before 对角微光');
  // 页面 / 组件 JS 不再留无用的 sheen / Anim.once('match-hero')
  ['components/player-home/player-home.js', 'pages/index/index.js', 'pkg-manage/match/match.js'].forEach((f) => {
    assert.ok(!/\bsheen\b|sheenOk|match-hero/.test(read(f)), f + ' 不再有 sheen 或 match-hero');
  });
});

test('全局质感与对比度（2026-11-29）：.card 28rpx 单层淡阴影、.cap 全局说明标签、.num -0.03em、全项目不再用 #84849E', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const css = read('app.wxss');
  // .card：圆角 28rpx、1rpx 冷紫细描边、单层淡阴影（没有逗号叠多层阴影）
  const cardRule = css.match(/\n\.card \{([^}]*)\}/)[1];
  assert.ok(/border-radius:\s*28rpx;/.test(cardRule), '.card 圆角为 28rpx');
  assert.ok(/border:\s*1rpx solid rgba\(132, 132, 182, 0\.16\);/.test(cardRule), '.card 保持 1rpx 冷紫细描边');
  const cardShadow = cardRule.match(/box-shadow:\s*([^;]+);/)[1].trim();
  assert.strictEqual(cardShadow, '0 2rpx 8rpx rgba(84, 84, 146, 0.06)', '.card 改为单层淡阴影');
  // 战绩页 .mc 阴影同步为同一层淡阴影
  const mcRule = read('pages/index/index.wxss').match(/\n\.mc \{([^}]*)\}/)[1];
  assert.strictEqual(mcRule.match(/box-shadow:\s*([^;]+);/)[1].trim(), '0 2rpx 8rpx rgba(84, 84, 146, 0.06)', '.mc 阴影和白卡一致');
  // .cap 全局小说明标签 + .cap.on-dark
  const capRule = css.match(/\n\.cap \{([^}]*)\}/)[1];
  assert.ok(/font-size:\s*20rpx;/.test(capRule) && /letter-spacing:\s*0\.12em;/.test(capRule) && /font-weight:\s*600;/.test(capRule) && /color:\s*#74748F;/.test(capRule));
  assert.ok(/\.cap\.on-dark \{[^}]*color:\s*rgba\(255, 255, 255, 0\.74\);/.test(css));
  // 四处数据块说明文字均已应用 .cap
  assert.ok(/class="pc-lv-lbl cap on-dark"/.test(read('components/player-home/player-home.wxml')));
  assert.ok(/class="l cap on-dark"/.test(read('components/player-home/player-home.wxml')));
  assert.ok(/class="ms-l cap on-dark"/.test(read('pages/index/index.wxml')));
  assert.ok(/class="pod-lbl cap on-dark"/.test(read('pages/rank/rank.wxml')));
  assert.ok(/class="hset-l cap on-dark"/.test(read('pkg-manage/match/match.wxml')));
  // .num 字距 -0.03em；大数字放大约 8%（偶数 rpx）
  assert.ok(/\.num \{[^}]*letter-spacing:\s*-0\.03em;/.test(css));
  assert.ok(/\.pc-lv \{[^}]*font-size:\s*116rpx;/.test(read('components/player-home/player-home.wxss')));
  assert.ok(/\.ms-n \{[^}]*font-size:\s*42rpx;/.test(read('pages/index/index.wxss')));
  // .ui-tag 默认文字色 #5E5E96；全项目 wxss 不再出现 #84849E
  assert.ok(/\.ui-tag \{[^}]*color:\s*#5E5E96;/.test(css));
  const wxssFiles = [path.join(root, 'app.wxss')];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f); else if (e.name.endsWith('.wxss')) wxssFiles.push(f);
  });
  ['pages', 'components', 'pkg-manage', 'pkg-tools'].forEach((d) => walk(path.join(root, d)));
  const oldColor = wxssFiles.filter((f) => /#84849e/i.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
  assert.deepStrictEqual(oldColor, [], '全项目 wxss 不再出现 #84849E');
});

test('活动卡片 meta 三项精简与管理页排版 / 积分表图例（2026-11-29）', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const Module = require('module');
  const root = path.join(__dirname, '..');
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  // 1. 活动列表卡片 toView meta：单打/双打（含组别）· 人数 · 活动形式（报名中无人数、可带建议水平；已出对阵无建议水平、无种子、无组数/签数）
  const drawFile = path.join(root, 'pages/draw/draw.js');
  let drawDef;
  vm.runInNewContext(fs.readFileSync(drawFile, 'utf8'), { require: (id) => (/utils\/db$/.test(id) ? {} : Module.createRequire(drawFile)(id)), Page: (d) => { drawDef = d; }, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, wx: {}, getCurrentPages: () => [] });
  const dp = Object.assign({}, drawDef, { data: JSON.parse(JSON.stringify(drawDef.data)), setData(o) { Object.assign(this.data, o); } });
  dp.draws = [
    { _id: 'd1', title: '周六单打', mode: 'groups_ko', groupCount: 2, status: 'drawn', date: '2026-11-20', entrants: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], seeds: ['A', 'B'], level: { min: 2.5, max: 3 } },
    { _id: 'd2', title: '周日混双', mode: 'groups', groupCount: 2, type: 'double', category: 'mixed', status: 'drawn', date: '2026-11-21', entrants: ['A / B', 'C / D', 'E / F', 'G / H'] },
    { _id: 'd3', title: '四人轮换', mode: 'rotation', type: 'double', status: 'drawn', date: '2026-11-22', entrants: ['A', 'B', 'C', 'D'] },
    { _id: 'd4', title: '报名中约球', mode: 'groups_ko', groupCount: 2, type: 'single', status: 'signup', date: '2026-11-30', level: { min: 3, max: 3.5 } },
    { _id: 'd5', title: '报名中轮换', mode: 'rotation', type: 'double', status: 'signup', date: '2026-11-30', level: { min: 2.5, max: 3 } },
  ];
  dp.matches = []; dp.signups = []; dp.myId = '';
  dp.render();
  const byId = Object.fromEntries(dp.list.map((x) => [x._id, x.meta.replace(/\u00a0/g, ' ')]));
  assert.strictEqual(byId.d1, '单打 · 8 人 · 循环＋淘汰');
  assert.strictEqual(byId.d2, '混双 · 4 队 · 分组循环');
  assert.strictEqual(byId.d3, '4 人 · 四人轮换双打');
  assert.strictEqual(byId.d4, '单打 · 循环＋淘汰 · 建议水平 3.0–3.5');
  assert.strictEqual(byId.d5, '四人轮换双打 · 建议水平 2.5–3.0');
  // 2. cup-edit 紧凑单行名次排版
  const ceXml = read('pkg-manage/cup-edit/cup-edit.wxml');
  const ceCss = read('pkg-manage/cup-edit/cup-edit.wxss');
  assert.ok(/class="ce-slots"/.test(ceXml) && /class="ce-slot"/.test(ceXml) && /class="ce-cells \{\{size === 2 \? 'dbl' : ''\}\}"/.test(ceXml));
  assert.ok(/\.ce-slot \{[^}]*min-height:\s*88rpx;/.test(ceCss));
  assert.ok(/\.ce-slot \+ \.ce-slot \{[^}]*border-top:\s*1rpx solid/.test(ceCss) && /\.ce-slot:last-child \{[^}]*padding-bottom:\s*0;/.test(ceCss));
  // 3. draw-board 小组积分表图例（hasQ 仅循环＋淘汰有出线名额时显示，hasSeed 仅该组有种子时显示）
  const dbFile = path.join(root, 'components/draw-board/draw-board.js');
  let dbDef;
  vm.runInNewContext(fs.readFileSync(dbFile, 'utf8'), { require: Module.createRequire(dbFile), Component: (d) => { dbDef = d; }, console });
  const runBoard = (draw) => {
    const inst = Object.assign({ data: JSON.parse(JSON.stringify(dbDef.data)), setData(o) { Object.assign(this.data, o); } }, dbDef.methods);
    dbDef.observers['draw, matches, me'].call(inst, draw, [], '');
    return inst.data.groups;
  };
  const comboGroups = runBoard({
    mode: 'groups_ko', advance: 2,
    groups: [
      { name: 'A 组', members: [{ name: 'A', seed: 1 }, { name: 'B' }, { name: 'C' }] },
      { name: 'B 组', members: [{ name: 'D' }, { name: 'E' }, { name: 'F' }] },
    ],
  });
  assert.deepStrictEqual(comboGroups.map((g) => [g.hasQ, g.hasSeed]), [[true, true], [true, false]]);
  const pureGroups = runBoard({ mode: 'groups', groups: [{ name: 'A 组', members: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }] });
  assert.deepStrictEqual(pureGroups.map((g) => [g.hasQ, g.hasSeed]), [[false, false]]);
  const dbXml = read('components/draw-board/draw-board.wxml');
  const dbCss = read('components/draw-board/draw-board.wxss');
  assert.ok(/wx:if="\{\{g\.hasQ \|\| g\.hasSeed\}\}" class="g-legend"/.test(dbXml));
  assert.ok(/class="g-leg-bar"><\/view><text>进入下一轮<\/text>/.test(dbXml) && /class="g-seed g-leg-seed num">1<\/text><text>种子号<\/text>/.test(dbXml));
  assert.ok(/\.g-legend \{[^}]*font-size:\s*20rpx;[^}]*color:\s*#74748F;/.test(dbCss));
});

module.exports = T;
