// 页面动画：全局入场类、各页接入（数字滚动 2026-12-06 已删除）
const assert = require('assert');
const Anim = require('../utils/anim');

const T = [];
const test = (name, fn) => T.push({ name, fn });

test('数字不滚动（2026-12-06 安卓卡顿）：Anim 不再有 roll，战绩页、球员卡都直接显示', () => {
  ['roll', 'rollText', 'stop', 'ease', 'MS'].forEach((k) => assert.strictEqual(Anim[k], undefined, 'Anim.' + k + ' 已删除'));
  const fs = require('fs'), path = require('path');
  ['pages/index/index.js', 'components/player-home/player-home.js'].forEach((f) => assert.ok(!/Anim\.roll|Anim\.stop/.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')), f));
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
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(/class="mf \{\{item\.w \? 'w' : ''\}\}">/.test(idx), '战绩页最近几场胜负球直接显示（2026-12-06）');
  const rx = read('pkg-tools/report/report.wxml'), rc = read('pkg-tools/report/report.wxss');
  assert.ok(!/tr-now|tr-in/.test(rx.replace(/<!--[\s\S]*?-->/g, '') + rc), '最后一根柱子上不再标当前等级（2026-12-05 用户要求去掉）');
  // 成长档案：顶部卡片、最近 6 个月柱子、记录列表都不做动画（2026-12-06）
  const gx = read('pkg-manage/growth/growth.wxml'), gc = read('pkg-manage/growth/growth.wxss');
  assert.ok(/class="bar \{\{index === 5/.test(gx) && !/ani-|animation|bar-in|bar-clip/.test(gx + gc), '成长档案不做动画（2026-12-06 用户要求取消）');
  // 球风数据的等级走势：柱子直接画出来，不做入场动画，云端更正也不用等（2026-12-06 用户要求去掉）
  const rj = read('pkg-tools/report/report.js'), gj = read('pkg-manage/growth/growth.js');
  assert.ok(/class="tr-bars /.test(rx) && !/tr-grow|tr-clip|animation|ani-|tr-fade/.test(rx.replace(/<!--[\s\S]*?-->/g, '') + rc), '等级走势柱子不做动画');
  assert.ok(!/ANIM_MS|animUntil|holdTimer/.test(rj) && /if \(this\.unloaded\) return;/.test(rj));
  assert.ok(/setChanged\(this, patch\);/.test(gj));
  // 比赛卡片列表不做入场动画也不做按下缩放回弹（2026-11-25 用户要求取消）
  assert.ok(/class="mc win-\{\{item\.winner\}\}" data-id/.test(idx) && !/class="mc [^"]*"[^>]*hover-class="tap-on"/.test(idx), '战绩页比赛卡片不要入场动画和按下缩放');
  // 排行页不做动画（2026-12-06 用户要求去掉领奖台入场；12-14 改版为方案 C 紧凑型体育播报台）；表格（名次行、胜率条）也不做
  const rkw = fs.readFileSync(path.join(__dirname, '..', 'pages', 'rank', 'rank.wxml'), 'utf8');
  assert.ok(/class="stage bg-host"/.test(rkw) && /class="c-hero /.test(rkw) && /class="c-run"/.test(rkw) && !/animation-delay|pod-in|medal-in|base-in|ani-/.test(rkw), '排行榜播报台不做入场动画');
  // 球拍页的球拍卡片不做入场动画（2026-12-06 用户要求去掉）；右下角小狗颠球照旧
  // 球拍详情也不做动画（2026-12-06 用户要求：点进去不要动画）
  assert.ok(!/ani-|animation/.test(read('pkg-tools/racket-view/racket-view.wxml') + read('pkg-tools/racket-view/racket-view.wxss')), '球拍详情不做动画');
  const rkx = read('pages/racket/racket.wxml');
  assert.ok(!/ani-|animation-delay/.test(rkx) && /animation: rk-idle-ball/.test(read('pages/racket/racket.wxss')), '球拍卡片不做入场动画，小狗照旧颠球');
  assert.ok(/class="tr \{\{item\.key === myKey \? 'me' : ''\}\}" data-key/.test(rkw), '排行榜表格行不要入场动画');
  // 点球员进主页不加按下反馈（2026-12-13 用户说点头像闪一下白：行按下变淡到一半，跳转时还没恢复）：播报台（冠军 / 亚季军）、榜单行、蛋榜名字
  assert.ok(!/class="(?:tr|c-hero|c-lead|c-run|eg-p)[^"]*"[^>]*hover-class/.test(rkw) && (rkw.match(/bindtap="tapPlayer"/g) || []).length === 4, '排行页点球员不加按下反馈');
  assert.ok(/class="su-row" data-uid="\{\{p\.uid\}\}" bindtap="openPlayer"/.test(read('pages/draw-view/draw-view.wxml')), '活动详情报名名单点球员也不加按下反馈');
  // 带头像的整行按下变淡，照片会闪一下白（12-28 LULU 积分榜又遇到）：除了选人弹层的小格子，头像外面都不能有 hover-class
  const bad = [];
  const walk = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).forEach((f) => {
    const p = `${dir}/${f.name}`;
    if (f.isDirectory()) { walk(p); return; }
    if (!/\.wxml$/.test(f.name) || /member-sheet/.test(p)) return;
    const open = [];
    const re = /<(\/?)([\w-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
    const s = read(p).replace(/<!--[\s\S]*?-->/g, '');
    for (let m = re.exec(s); m; m = re.exec(s)) {
      if (m[1]) { while (open.length && open.pop().t !== m[2]); continue; }
      const hover = /hover-class="(?!none")/.test(m[3]);
      if (m[2] === 'pl-av' && (hover || open.some((x) => x.hover))) bad.push(p);
      if (!m[4]) open.push({ t: m[2], hover });
    }
  });
  ['pages', 'components', 'pkg-tools', 'pkg-manage'].forEach(walk);
  assert.deepStrictEqual(bad, [], '带头像的行不加按下变淡');
  assert.ok(/class="rate-fill" style/.test(rkw), '胜率条不要生长动画');
  assert.ok(!/\.rate-fill \{[^}]*transition/.test(fs.readFileSync(path.join(__dirname, '..', 'pages', 'rank', 'rank.wxss'), 'utf8')), '胜率条不要宽度过渡');
  // 战绩页 onHide 保留 Anim.covered / Anim.LEAVE_MS（不漏消息判定是否切走 tab，和动画无关）
  const idxJs = fs.readFileSync(path.join(__dirname, '..', 'pages', 'index', 'index.js'), 'utf8');
  assert.ok(/Anim\.covered\(this\)/.test(idxJs) && /Anim\.LEAVE_MS/.test(idxJs), '战绩页保留不漏消息的 covered / LEAVE_MS');
  // 切 tab 重播那套已删除（2026-11-29 收尾）：Anim 不再有 leave / enter / once，全局样式不再有等待态 .ani-wait*
  ['leave', 'enter', 'once'].forEach((k) => assert.strictEqual(Anim[k], undefined, 'Anim.' + k + ' 已删除'));
  assert.ok(!/ani-wait/.test(fs.readFileSync(path.join(__dirname, '..', 'app.wxss'), 'utf8')), 'app.wxss 不再有 .ani-wait*');
});

test('只留三处动画（2026-12-06 用户要求）：活动首页顶部轮播、「报名中」呼吸光点、球拍页小狗颠球；其余页面不做动画和过渡、不平滑滚动', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const walk = (d) => fs.readdirSync(d).flatMap((f) => { const p = path.join(d, f); return fs.statSync(p).isDirectory() ? walk(p) : [p]; });
  const files = ['app.wxss'].map((f) => path.join(root, f)).concat(['pages', 'components', 'pkg-manage', 'pkg-tools', 'custom-tab-bar'].flatMap((d) => walk(path.join(root, d))));
  assert.ok(files.some((f) => path.relative(root, f) === 'custom-tab-bar/index.wxss'), 'custom-tab-bar 纳入动画/过渡检查');
  const strip = (x) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
  files.filter((f) => f.endsWith('.wxss')).forEach((f) => {
    const rel = path.relative(root, f), css = strip(fs.readFileSync(f, 'utf8'));
    const lines = css.split('\n').filter((l) => /animation|@keyframes|transition|will-change/.test(l));
    const allowed = rel === 'app.wxss' ? /ani-pulse/ : rel === path.join('pages', 'draw', 'draw.wxss') ? /hero-slide|hero-dot-i/ : rel === path.join('pages', 'racket', 'racket.wxss') ? /rk-idle|ball-|transition: transform 0\.28s|^\s*transition:/ : null;
    lines.forEach((l) => assert.ok(allowed && allowed.test(l), rel + ' 不应有动画：' + l.trim()));
  });
  files.filter((f) => f.endsWith('.wxml')).forEach((f) => {
    const x = strip(fs.readFileSync(f, 'utf8'));
    assert.ok(!/\bani-[a-z]|animation-delay|-in\b" style="animation/.test(x), path.relative(root, f) + ' 不应有入场动画类');
    assert.ok(!/scroll-with-animation/.test(x), path.relative(root, f) + ' 滚动区不平滑滚动');
  });
  files.filter((f) => f.endsWith('.js')).forEach((f) => {
    const x = fs.readFileSync(f, 'utf8');
    (x.replace(/\/\/[^\n]*/g, "").match(/pageScrollTo\(\{[^}]*\}/g) || []).forEach((c) => assert.ok(/duration: 0\b/.test(c), path.relative(root, f) + ' 滚动不做动画：' + c));
  });
  const css = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8');
  assert.match(css, /@keyframes ani-pulse \{ 0% \{ opacity: 0\.7; transform: scale\(1\); \} 100% \{ opacity: 0; transform: scale\(2\.2\); \} \}/);
  assert.match(css, /\.pulse::after \{[^}]*animation: ani-pulse 2\.2s ease-out infinite; \}/);
  assert.match(fs.readFileSync(path.join(root, 'pages/draw/draw.wxml'), 'utf8'), /<view wx:if="\{\{item\.st === 'sign' && !\(item\.sign && item\.sign\.full\)\}\}" class="pulse"><\/view>\{\{item\.status\.text\}\}/);
  assert.match(fs.readFileSync(path.join(root, 'pages/draw/draw.wxss'), 'utf8'), /\.hero-slide\.on \{[^}]*transition: opacity 0\.6s ease; \}/, '首页轮播照旧');
  assert.match(fs.readFileSync(path.join(root, 'pages/racket/racket.wxss'), 'utf8'), /\.ball-add \.ball-btn \{ animation: rk-idle-ball/, '小狗照旧颠球');
  assert.match(css, /\n\.tap-on \{ opacity: 0\.86; \}/, '按下立刻变淡，不渐变');
  assert.match(css, /\.num \{ font-family: "DIN Alternate", "Avenir Next Condensed", "Roboto Condensed", -apple-system, Roboto, sans-serif;/);
  // 毛玻璃块：半透明底不低于 0.16（不支持模糊的老机型照样看得清）。
  // 底色是半透白（.hero-tag）或烟熏冷紫 rgba(56, 54, 108, …)（球员卡数据条、战绩页 .ms、比赛详情 .hset，2026-11-25 统一）
  [['pkg-manage/match/match.wxss', ['hset', 'hero-tag']], ['pages/index/index.wxss', ['ms']], ['pages/rank/rank.wxss', ['c-run']], ['components/player-home/player-home.wxss', ['pc-stats']]].forEach(([f, ks]) => {
    const x = fs.readFileSync(path.join(root, f), 'utf8');
    ks.forEach((k) => {
      const rule = x.match(new RegExp('\\n\\.' + k + ' \\{([^}]*)\\}'))[1];
      if (k !== 'hero-tag') assert.ok(/background: rgba\(56, 54, 108, 0\.16\)/.test(rule), k + ' 是烟熏冷紫底');
      assert.ok(/backdrop-filter: blur/.test(rule), k);
      const bg = rule.match(/background: rgba\((?:255, ?255, ?255|56, ?54, ?108), ?([\d.]+)\)/);
      assert.ok(bg && Number(bg[1]) >= 0.16, k);
    });
  });
  assert.ok(!/ani-sheen|\.pod-base::after/.test(fs.readFileSync(path.join(root, 'pages/rank/rank.wxss'), 'utf8')), '领奖台底座没有高光扫过');
  // .bg-host 卡片的第一个子元素仍是 .bg-img
  ['pages/index/index.wxml', 'pages/rank/rank.wxml', 'pkg-manage/match/match.wxml', 'components/player-home/player-home.wxml'].forEach((f) => {
    const x = fs.readFileSync(path.join(root, f), 'utf8');
    const re = /<view [^>]*class="[^"]*\bbg-host\b[^"]*"[^>]*>\s*(<[^>]*>)/g;
    let m, n = 0;
    while ((m = re.exec(x))) { n++; assert.ok(/^<image class="bg-img"/.test(m[1]), f + '：' + m[1]); }
    assert.ok(n > 0, f);
  });
});

test('整个小程序不振动（2026-12-06 用户要求全部去掉）：没有 utils/haptic.js，也不直接调 wx.vibrate*', () => {
  const fs = require('fs'), path = require('path');
  const walk = (d) => fs.readdirSync(d).flatMap((f) => { const p = path.join(d, f); return fs.statSync(p).isDirectory() ? walk(p) : [p]; });
  const root = path.join(__dirname, '..');
  assert.ok(!fs.existsSync(path.join(root, 'utils/haptic.js')), 'utils/haptic.js 已删除');
  ['pages', 'components', 'pkg-manage', 'pkg-tools', 'custom-tab-bar', 'utils'].flatMap((d) => walk(path.join(root, d))).concat([path.join(root, 'app.js')]).filter((f) => f.endsWith('.js')).forEach((f) => {
    const x = fs.readFileSync(f, 'utf8');
    assert.ok(!/wx\.vibrate(Short|Long)|haptic/.test(x), path.relative(root, f) + ' 不振动');
  });
});

test('分段胶囊：活动首页、排行、积分榜、战绩筛选都用同一个滑块，宽度按项数等分、按选中项摆放；不做滑动动画', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const css = read('app.wxss');
  const thumb = css.match(/\n\.seg-thumb \{([^}]*)\}/)[1];
  assert.ok(!/transition/.test(thumb), '滑块直接摆到选中项，不做滑动动画（2026-12-06）');
  assert.ok(/\.seg\.has-thumb \.seg-item \{[^}]*background: transparent;/.test(css), '选中项本身不再画白底');
  const want = [
    // 滑块只看分段专用的字段（tabSeg / viewSeg / filterSeg / whichIdx）：点了先动，这一帧画完再换内容（utils/seg.js，2026-12-05 安卓卡顿）
    ['pages/draw/draw.wxml', "width:33.3333%;transform:translateX({{(tabSeg === 'all' ? 0 : tabSeg === 'mine' ? 1 : 2) * 100}}%)"],
    ['pages/rank/rank.wxml', "width:33.3333%;transform:translateX({{(viewSeg === 'egg' ? 1 : viewSeg === 'cup' ? 2 : 0) * 100}}%)"],
    ['pkg-manage/components/cup-board/cup-board.wxml', 'width:{{100 / boards.length}}%;transform:translateX({{whichIdx * 100}}%)'],
    ['pages/index/index.wxml', "width:33.3333%;transform:translateX({{(filterSeg === 'single' ? 1 : filterSeg === 'double' ? 2 : 0) * 100}}%)"],
  ];
  want.forEach(([f, style]) => {
    const x = read(f);
    assert.ok(x.indexOf('<view class="seg-track"><view class="seg-thumb" style="' + style + '"></view></view>') >= 0, f + ' ' + style);
  });
  // 积分榜：切换时滑块位置跟着选中项
  const Module = require('module');
  const vm = require('vm');
  let def;
  const file = path.join(__dirname, '..', 'pkg-manage/components/cup-board/cup-board.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => (/utils\/(cloud|db)$/.test(id) ? {} : Module.createRequire(file)(id)), Component: (d) => { def = d; }, console, setTimeout: () => 0, wx: {} });
  const c = Object.assign({}, def.methods, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); }, render() {} });
  c.setWhich({ currentTarget: { dataset: { v: 'double' } } });
  assert.strictEqual(c.data.whichIdx, c.data.boards.findIndex((b) => b.value === 'double'));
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
  assert.ok(/<view wx:if="\{\{item\.progressShort\}\}" class="d-pb">[\s\S]*?style="width:\{\{item\.progressPct\}\}%"[\s\S]*?<text class="d-pb-t num">\{\{item\.progressShort\}\}<\/text>/.test(xml));
  // 活动首页的活动卡片和「我的下一场」卡片点击直接进详情，不做按下缩放回弹（2026-11-25 用户觉得点进去前抖一下）
  assert.ok(/class="card draw [^"]*"[^>]*bindtap="open"/.test(xml) && !/class="card (?:draw|nx)[^"]*"[^>]*hover-class="tap-on"/.test(xml), '活动卡片不要按下缩放反馈');
});

test('排行榜前三紧凑型体育播报台（2026-12-14 方案 C）：bg-card.jpg 淡紫球场质感 + 淡白透视球场线条、冠军横幅 + 亚季军毛玻璃双格；筛选收进弹层', () => {
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const xml = read('pages/rank/rank.wxml'), css = read('pages/rank/rank.wxss');
  const stage = xml.slice(xml.indexOf('<view wx:if="{{lead}}" class="stage bg-host">'), xml.indexOf('<!-- 完整榜单'));
  assert.ok(stage.length > 0 && /<image class="bg-img" src="\/images\/bg-card\.jpg" mode="aspectFill" \/>/.test(stage) && /<view class="stage-court \{\{runners\.length \? '' : 'solo'\}\}"><\/view>/.test(stage));
  // 透视网球场：样式里的 base64 淡白矢量线，只有线条（边线、中线 + 球网虚线），没有图片 / 文字；球网在冠军和第 2、3 名之间，只有冠军一人时不画
  const m = css.match(/\.stage-court \{[^}]*url\("data:image\/svg\+xml;base64,([A-Za-z0-9+\/=]+)"\)/);
  assert.ok(m, '球场线写在样式里');
  const svg = Buffer.from(m[1], 'base64').toString('utf8');
  assert.ok(/^<svg /.test(svg) && !/<image|<text|href=/.test(svg), '只有矢量线条');
  assert.strictEqual((svg.match(/<line /g) || []).length, 6, '4 条边线 + 中线 + 球网虚线');
  assert.ok(/stroke-dasharray="6 6"/.test(svg), '球网是虚线');
  assert.ok(/<line x1="44" y1="190" x2="658" y2="190" stroke-dasharray="6 6"/.test(svg) && /<line x1="351" y1="0" x2="351" y2="190"\/>/.test(svg), '球网在冠军和第 2、3 名之间（y=190），两头接上外侧边线，中线画到球网');
  const solo = css.match(/\.stage-court\.solo \{[^}]*url\("data:image\/svg\+xml;base64,([A-Za-z0-9+\/=]+)"\)/);
  assert.ok(solo, '只有冠军一人时换一张没有球网的线稿');
  const soloSvg = Buffer.from(solo[1], 'base64').toString('utf8');
  assert.ok((soloSvg.match(/<line /g) || []).length === 4 && !/stroke-dasharray/.test(soloSvg), '只有冠军一人：只画 4 条边线，不画球网和中线');
  assert.ok(/\.c-rno\.r3 \{ background: #fff; color: #4F4F7D; \}/.test(css) && /\.pr-rno\.r3 \{ background: #fff; color: #4F4F7D; \}/.test(css), '第 2、3 名名次圆同一个样式（白底深紫字）');
  const table = xml.slice(xml.indexOf('<!-- 完整榜单'));
  assert.ok(/<view class="c-n"><text class="lv num">\{\{item\.colText\}\}<\/text><\/view>/.test(table) && !/定级中/.test(xml) && !/\.(?:prov|nm-sub|c-rprov) \{/.test(css), '排行页不标「定级中」，水平一列只放数字、上下对齐');
  assert.ok(/class="c-hero \{\{runners\.length \? '' : 'solo'\}\}"/.test(stage) && /wx:if="\{\{runners\.length\}\}" class="c-runners"/.test(stage), '冠军顶部大横幅 + 亚季军并排双格');
  // 第一名点击热区收在左侧头像 + 信息块（.c-lead），右侧空白、分数（.c-score）与下方空隙不误跳第一名主页
  assert.ok(/<view class="c-hero \{\{runners\.length \? '' : 'solo'\}\}">\s*<view class="c-lead" data-key="\{\{lead\.key\}\}" bindtap="tapPlayer">/.test(stage), '第一名仅左侧头像信息块触发跳转，不绑在整行 .c-hero 上');
  assert.ok(/\.c-hero \{[^}]*margin-bottom:\s*26rpx/.test(css) && !/\.c-hero \{[^}]*padding-bottom/.test(css), '上下排间距用 margin-bottom，空隙不吃点击');
  assert.ok(/\.c-lead \{[^}]*flex:\s*0 1 auto/.test(css) && /\.c-who \{[^}]*flex:\s*0 1 auto/.test(css), '左侧信息块按内容宽度收缩，不拉满右侧空白区');
  assert.ok(/class="c-hname"/.test(stage) && !/\.c-name \{[^}]*color:\s*#fff/i.test(css), '冠军名字用 .c-hname，不与列表 .c-name 冲突导致白字隐身');
  assert.strictEqual((stage.match(/<image /g) || []).length, 1, '播报台里只有一张背景纹理图，不加多余图片');
  assert.ok(!/ani-ring|ani-sheen/.test(css) && !/ani-ring/.test(read('app.wxss')), '不做水纹光环与高光扫过');
  // 生涯 / 赛季、排序、性别收进「筛选」弹层；播报台前只有两行控件：「水平排行 / LULU 农场 / LULU 积分」分段，下面一行左边「全部 / 单打 / 双打」、右边筛选
  const rkw = read('pages/rank/rank.wxml');
  assert.ok(!/sort-row|season-row|pod-wm|top-seg/.test(rkw + css));
  assert.ok(/<view class="flt-row">\s*<view class="type-chips">[\s\S]*?bindtap="setFilter"[\s\S]*?<\/view>\s*<view class="flt-btn"/.test(rkw), '全部 / 单打 / 双打和筛选在同一行');
  assert.strictEqual((rkw.match(/class="seg /g) || []).length, 1, '只剩最上面一条分段');
  assert.ok(/bindtap="openFlt"[^>]*>[\s\S]*?\{\{view === 'egg' \? eggFlt : fltText\}\}/.test(rkw) && /wx:if="\{\{fltOpen\}\}"/.test(rkw), '筛选按钮写着当前选择，点开是底部弹层');
});

test('战绩页背景与记分牌（2026-11-25）：我的战绩卡对角柔光且内容盖在上面、比赛卡纯 CSS 球场暗纹；不加图片、不加入场动画', () => {
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const xml = read('pages/index/index.wxml'), css = read('pages/index/index.wxss');
  const rule = (sel) => { const m = css.match(new RegExp('\\n' + sel.replace(/[.:()]/g, '\\$&') + ' \\{([^}]*)\\}')); return m ? m[1] : ''; };
  // 页顶淡紫柔幕去掉了（2026-12-28 用户要求）：导航栏下面直接是页面灰底
  ['pages/index/index', 'pages/rank/rank', 'pages/racket/racket', 'pages/me/me', 'pkg-tools/report/report', 'pkg-tools/racket-lab/racket-lab', 'pkg-tools/racket-tune/racket-tune'].forEach((p) => {
    const s = read(p + '.wxss');
    assert.ok(!/\.page::before|(?:^|\n)page \{/.test(s), p + ' 页顶不垫柔幕、不改页面底色');
  });
  // 我的战绩卡：::before 铺满整卡（z 0），内容 z 1；背景图仍是第一个子元素；已去掉高光扫过
  assert.ok(/<view wx:if="\{\{me\}\}" class="mine bg-host"[^>]*>\s*<image class="bg-img"/.test(xml));
  assert.ok(/bottom: 0;[^}]*z-index: 0;/.test(rule('.mine::before')) && !/\.mine::after/.test(css));
  assert.ok(/\n\.mine-h, \.mine-stats, \.mine-form \{ position: relative; z-index: 1; \}/.test(css));
  // 比赛卡：背后的淡球场线已去掉（2026-11-29 用户看真机像没对齐的表格边框）；卡片不加入场动画
  assert.ok(!/mc-court|mc-mid|mc-arc/.test(xml + css), '战绩卡不再有球场暗纹');
  // 积分榜下的「组内对阵」整块去掉了（2026-12-02 用户觉得和「场次」重复）：积分榜只放积分表，每一场在「场次」里看、录分
  const board = ['wxml', 'wxss', 'js'].map((x) => fs.readFileSync(path.join(__dirname, '..', 'pkg-manage/components/draw-board', 'draw-board.' + x), 'utf8')).join('\n');
  assert.ok(!/fx-card|g-fix|roundGroups|tapFixture/.test(board), '积分榜不再放组内对阵');
  // 2026-12-01 用户要求去掉胜方竖条（右边胜时像滚动条）和侧边微光：胜方只靠加粗、深色比分和黄绿小圆点
  assert.ok(!/\.mc\.win-[ab]/.test(css), '战绩卡不再有胜方竖条和侧边微光');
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
  // 递归扫描全部 wxml / wxss，不再出现 ani-sheen、ani-ring
  const walk = (dir, out) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, out);
    else if (/\.(wxml|wxss)$/.test(e.name)) out.push(f);
  });
  const files = [path.join(root, 'app.wxss')];
  ['pages', 'components', 'pkg-manage', 'pkg-tools', 'custom-tab-bar'].forEach((d) => walk(path.join(root, d), files));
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
  assert.ok(/font-size:\s*22rpx;/.test(capRule) && /letter-spacing:\s*0\.08em;/.test(capRule) && /font-weight:\s*600;/.test(capRule) && /color:\s*#70708C;/.test(capRule));
  assert.ok(/\.cap\.on-dark \{[^}]*color: #fff; text-shadow: 0 1rpx 4rpx rgba\(54, 52, 104, 0\.3\);/.test(css), '紫底小字用纯白加淡阴影，不用半透明白');
  // 四处数据块说明文字均已应用 .cap
  assert.ok(/class="pc-lv-lbl cap on-dark"/.test(read('components/player-home/player-home.wxml')));
  assert.ok(/class="l cap on-dark"/.test(read('components/player-home/player-home.wxml')));
  assert.ok(/class="ms-l cap on-dark"/.test(read('pages/index/index.wxml')));
  assert.ok(/class="c-score-l cap on-dark"/.test(read('pages/rank/rank.wxml')));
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
  ['pages', 'components', 'pkg-manage', 'pkg-tools', 'custom-tab-bar'].forEach((d) => walk(path.join(root, d)));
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
    { _id: 'd3', title: '红蓝', mode: 'redblue', type: 'single', status: 'drawn', date: '2026-11-22', entrants: ['A', 'B', 'C', 'D'] },
    { _id: 'd4', title: '报名中约球', mode: 'groups_ko', groupCount: 2, type: 'single', status: 'signup', date: '2026-11-30', level: { min: 3, max: 3.5 } },
    { _id: 'd5', title: '报名中红蓝', mode: 'redblue', type: 'single', status: 'signup', date: '2026-11-30', level: { min: 2.5, max: 3 } },
  ];
  dp.matches = []; dp.signups = []; dp.myId = '';
  dp.render();
  const byId = Object.fromEntries(dp.list.map((x) => [x._id, x.tags.join(' · ')]));
  // 2026-12-01 改版：人数挪到底部头像行（双打按人数算），标签里不再写
  assert.strictEqual(byId.d1, '单打 · 小组赛＋淘汰赛');
  assert.strictEqual(byId.d2, '混双 · 小组赛');
  assert.strictEqual(byId.d3, '红蓝对抗');
  assert.deepStrictEqual(['d1', 'd2', 'd3'].map((k) => dp.list.find((x) => x._id === k).sign.used), [8, 8, 4]);
  assert.strictEqual(byId.d4, '单打 · 小组赛＋淘汰赛', '2026-12-01 改版：建议水平只在详情页看');
  assert.strictEqual(byId.d5, '红蓝对抗');
  // 2. cup-edit 紧凑单行名次排版
  const ceXml = read('pkg-manage/cup-edit/cup-edit.wxml');
  const ceCss = read('pkg-manage/cup-edit/cup-edit.wxss');
  assert.ok(/class="ce-slots"/.test(ceXml) && /class="ce-slot"/.test(ceXml) && /class="ce-cells \{\{size === 2 \? 'dbl' : ''\}\}"/.test(ceXml));
  assert.ok(/\.ce-slot \{[^}]*min-height:\s*88rpx;/.test(ceCss));
  assert.ok(/\.ce-slot \+ \.ce-slot \{[^}]*border-top:\s*1rpx solid/.test(ceCss) && /\.ce-slot:last-child \{[^}]*padding-bottom:\s*0;/.test(ceCss));
  // 3. draw-board 小组积分表图例（hasQ 仅循环＋淘汰有出线名额时显示，hasSeed 仅该组有种子时显示）
  const dbFile = path.join(root, 'pkg-manage/components/draw-board/draw-board.js');
  let dbDef;
  vm.runInNewContext(fs.readFileSync(dbFile, 'utf8'), { require: Module.createRequire(dbFile), Component: (d) => { dbDef = d; }, console });
  const runBoard = (draw) => {
    const inst = Object.assign({ data: JSON.parse(JSON.stringify(dbDef.data)), setData(o) { Object.assign(this.data, o); } }, dbDef.methods);
    dbDef.observers['draw, matches, me, genders, picks'].call(inst, draw, [], '');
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
  const dbXml = read('pkg-manage/components/draw-board/draw-board.wxml');
  const dbCss = read('pkg-manage/components/draw-board/draw-board.wxss');
  assert.ok(/wx:if="\{\{g\.hasQ \|\| g\.hasSeed \|\| isTeam\}\}" class="g-legend"/.test(dbXml));
  assert.ok(/class="g-leg-bar"><\/view><text>晋级<\/text>/.test(dbXml) && /class="g-seed g-leg-seed num">1<\/text><text>种子号<\/text>/.test(dbXml));
  assert.ok(/\.g-legend \{[^}]*font-size:\s*22rpx;[^}]*color:\s*#70708C;/.test(dbCss));
});

module.exports = T;

test('安卓卡顿（2026-12-05）：轮播图常驻成层；按下变淡的大块和得分键不再常驻成层（不渐变了，2026-12-06）', () => {
  const fs = require('fs');
  const path = require('path');
  const rule = (f, sel) => {
    const css = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const all = css.match(new RegExp('\\n\\' + sel + ' \\{[^}]*\\}', 'g')) || [];
    return all.join('\n');
  };
  assert.match(rule('pages/draw/draw.wxss', '.hero-slide'), /will-change: opacity/, '活动首页轮播图');
  [['pages/me/me.wxss', '.me-tile'], ['pkg-manage/growth/growth.wxss', '.tile'], ['components/player-home/player-home.wxss', '.rp-card'],
    ['pages/draw-view/draw-view.wxss', '.rot-r']].forEach(([f, sel]) => {
    assert.ok(!/will-change/.test(rule(f, sel)), f + ' ' + sel);
  });
  ['pkg-manage/components/draw-board/draw-board.wxss', 'pages/racket/racket.wxss'].forEach((f) => assert.ok(!/(tap-on|dock-tap) \{[^}]*scale/.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')), f));
});
