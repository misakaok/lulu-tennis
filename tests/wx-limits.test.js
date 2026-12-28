// 微信接口的长度限制（真机才看得出来）：带图标的提示最多显示 7 个字、弹窗按钮最多 4 个字；
// 会来回循环的链接用 utils/nav.js，页面栈快满（10 层）时改成替换当前页，不会点了没反应
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const root = path.resolve(__dirname, '..');
const jsFiles = () => {
  const out = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (!/^(node_modules|tests|docs|scripts|cloudfunctions|\.)/.test(e.name)) walk(p); }
    else if (e.name.endsWith('.js')) out.push(p);
  });
  walk(root);
  return out;
};
// 汉字算 1 个字，字母数字算半个
const width = (s) => Array.from(s).reduce((n, c) => n + (c.charCodeAt(0) > 127 ? 1 : 0.5), 0);

// 提取 showToast({ ... }) 完整对象字面量（正确跨过模板字符串里的 ${...}，避免在第一个 } 提前截断）
function toastObjects(src) {
  const out = [];
  let i = 0;
  while ((i = src.indexOf('showToast({', i)) >= 0) {
    let j = i + 'showToast('.length, depth = 0, q = '';
    for (; j < src.length; j++) {
      const c = src[j];
      if (q) { if (c === '\\') j++; else if (c === q) q = ''; continue; }
      if (c === '\'' || c === '"' || c === '`') { q = c; continue; }
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { out.push(src.slice(i + 'showToast({'.length, j)); break; }
    }
    i = j + 1;
  }
  return out;
}

test('带图标的 showToast 标题不超过 7 个字，showModal 按钮不超过 4 个字', () => {
  const bad = [];
  jsFiles().forEach((f) => {
    const t = fs.readFileSync(f, 'utf8');
    const rel = path.relative(root, f);
    toastObjects(t).forEach((body) => {
      const icon = /icon\s*:\s*'(\w+)'/.exec(body);
      const title = /title\s*:\s*(['"`])([^'"`]*)\1/.exec(body);
      // 模板字符串里的 ${...} 按至少 2 个字符宽度（1 个汉字宽）保守估算
      if (title && !(icon && icon[1] === 'none') && width(title[2].replace(/\$\{[^}]*\}/g, '00')) > 7) bad.push(rel + ' 提示「' + title[2] + '」');
    });
    for (const m of t.matchAll(/(confirmText|cancelText)\s*:\s*(['"`])([^'"`]*)\2/g)) {
      if (width(m[3]) > 4) bad.push(rel + ' 按钮「' + m[3] + '」');
    }
  });
  assert.deepStrictEqual(bad, []);
  // 成员管理复制提示是「已复制」+ 名称拼出来的，名称最多 4 个字
  const mem = fs.readFileSync(path.join(root, 'pkg-manage/members/members.js'), 'utf8');
  const label = /const label = (.*);/.exec(mem)[1];
  (label.match(/'([^']*)'/g) || []).forEach((q) => assert.ok(width('已复制' + q.slice(1, -1)) <= 7, '复制提示太长：' + q));
});

test('nav.go：页面栈没满用 navigateTo（失败退回 redirectTo），快满时直接 redirectTo', () => {
  const calls = [];
  global.wx = {
    navigateTo: (o) => { calls.push(['navigateTo', o.url]); if (o.fail && o.url === '/fail') o.fail(); },
    redirectTo: (o) => calls.push(['redirectTo', o.url]),
  };
  const nav = require('../utils/nav');
  let n = 3;
  global.getCurrentPages = () => Array.from({ length: n }, () => ({}));
  nav.go('/a');
  n = nav.MAX_PAGES - 1;
  nav.go('/b');
  n = 2;
  nav.go('/fail');
  assert.deepStrictEqual(calls, [['navigateTo', '/a'], ['redirectTo', '/b'], ['navigateTo', '/fail'], ['redirectTo', '/fail']]);
  delete global.getCurrentPages;
  delete global.wx;
});

test('nav.stillHere：保存后延时返回 / 跳转前看这一页还在不在最上面；不在了（自己先返回了、又打开了别的页）就不动，并解开 leaving', () => {
  const nav = require('../utils/nav');
  const page = { leaving: true }, other = {};
  delete global.getCurrentPages;
  assert.strictEqual(nav.stillHere(page), true, '拿不到页面栈：照常执行');
  global.getCurrentPages = () => [];
  assert.strictEqual(nav.stillHere(page), true);
  global.getCurrentPages = () => [other, page];
  assert.deepStrictEqual([nav.stillHere(page), page.leaving], [true, true], '还在最上面：照常返回');
  global.getCurrentPages = () => [other];
  assert.deepStrictEqual([nav.stillHere(page), page.leaving], [false, false], '自己先返回了：不再多退一层');
  page.leaving = true;
  global.getCurrentPages = () => [page, other];
  assert.deepStrictEqual([nav.stillHere(page), page.leaving], [false, false], '上面又开了一页：不动，回来还能接着用');
  delete global.getCurrentPages;
});

test('会循环的链接（比赛详情、球员主页、活动详情、全部比赛、战报页）都经 nav.go 打开', () => {
  const want = {
    'pages/draw-view/draw-view.js': ['/pages/player/player'],
    'components/player-home/player-home.js': ['/pkg-manage/match/match', '/pkg-manage/history/history', '/pkg-tools/report/report'],
    'pkg-manage/match/match.js': ['/pages/draw-view/draw-view', '/pages/player/player'],
    'pkg-manage/history/history.js': ['/pkg-manage/match/match'],
    'pkg-tools/report/report.js': ['/pages/player/player'],
  };
  Object.keys(want).forEach((f) => {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    want[f].forEach((u) => {
      assert.ok(t.includes("nav.go('" + u), f + ' 打开 ' + u + ' 要用 nav.go');
      assert.ok(!t.includes("wx.navigateTo({ url: '" + u), f + ' 不应再直接 navigateTo ' + u);
    });
  });
});

test('中优修复：记中途退赛时普通录分表单和按钮藏起来；比赛记录、我的积分页返回时重读；改名额 / 提前结束后「我的报名」缓存作废', () => {
  const fs = require('fs'), path = require('path');
  const rd = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const sx = rd('pkg-manage/score/score.wxml');
  assert.strictEqual((sx.match(/wx:if="\{\{editing\}\}"[^>]*hidden="\{\{!!retire\}\}"/g) || []).length, 2);
  assert.ok(sx.includes('wx:elif="{{done && canEdit && !editLocked && !retire}}"'));
  assert.ok(/async retireStart\(\) \{\s*if \(this\.data\.busy \|\| this\.data\.submitting \|\| this\.leaving\) return;/.test(rd('pkg-manage/score/score.js')));
  assert.ok(rd('pkg-manage/history/history.wxml').includes('wx:if="{{shown.length}}" class="card list"'), '没有记录时不留空白卡');
  ['pkg-manage/history/history.js', 'pkg-manage/cup-mine/cup-mine.js'].forEach((p) => assert.ok(rd(p).includes('onShow() { if (this.opened) this.load(); this.opened = true; }'), p));
  const cl = rd('utils/cloud.js');
  ['updateDrawSettings', 'closeDraw'].forEach((a) => assert.ok(cl.includes(a + ": ['draws', 'signups', 'requests']"), a));
  assert.ok(cl.includes('auditSignups: 1'));
});

module.exports = T;
