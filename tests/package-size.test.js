// 主包体积预算、主包和分包之间的引用：微信限制主包 2MB；主包不能同步 require 分包里的文件（真机上会报模块不存在，模拟器不一定报）
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const json = (f) => JSON.parse(read(f));
const KB = 1024;
const LIMIT = 2048 * KB;   // 微信的主包上限
const RESERVE = 250 * KB;  // 至少留出来的余量：以后加功能、加图先吃这一块，不够了先瘦身，不要直接改小
const WXML_RATIO = 3;      // WXML 编译成 JS 会变大：用开发者工具自带的 wcc 量过，约为去掉注释后的 2.8～3.3 倍

const app = json('app.json'), proj = json('project.config.json');
const roots = app.subpackages.map((s) => s.root.replace(/\/?$/, '/'));
const packOf = (f) => roots.find((r) => f.startsWith(r)) || '';

// 上传时会打进包里的文件（按 project.config.json 的 packOptions.ignore 去掉不上传的）
function packed() {
  const ignore = proj.packOptions.ignore, cloud = proj.cloudfunctionRoot.replace(/^\.\//, '').replace(/\/?$/, '/');
  const skip = (f, dir) => (dir && f + '/' === cloud) || f === 'node_modules' || f === '.git' || ignore.some((r) => {
    if (r.type === 'folder') return dir && f === r.value.replace(/^\.?\/|\/$/g, '');
    if (r.type === 'file') return !dir && f === r.value.replace(/^\.?\//, '');
    if (r.type === 'suffix') return !dir && f.endsWith(r.value);
    if (r.type === 'prefix') return path.basename(f).startsWith(r.value);
    throw new Error('没处理的 packOptions.ignore 类型：' + r.type);
  });
  const out = [];
  (function walk(d) {
    fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).forEach((e) => {
      const f = d ? d + '/' + e.name : e.name, dir = e.isDirectory();
      if (skip(f, dir)) return;
      if (dir) walk(f); else if (!/^(project\.(private\.)?config\.json|\.)/.test(f)) out.push(f);
    });
  }(''));
  return out;
}

// 上传时会压缩代码；这里只去注释和缩进，不改短变量名，估得比实际略大
const bytes = (s) => Buffer.byteLength(s);
const lines = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
const SIZE = {
  '.js': (s) => bytes(lines(s.split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/([;,{}()[\]])\s+\/\/ .*$/, '$1')).join('\n').replace(/^\s*\/\*[\s\S]*?\*\/\s*$/gm, ''))),
  '.wxss': (s) => bytes(lines(s.replace(/\/\*[\s\S]*?\*\//g, '')).replace(/\s*([{};:,])\s*/g, '$1')),
  '.wxml': (s) => bytes(lines(s.replace(/<!--[\s\S]*?-->/g, ''))) * WXML_RATIO,
};

test('主包体积：图片 + 压缩后的代码 + WXML 编译后的大小，离 2MB 上限至少还有 250KB', () => {
  const sum = {};
  const files = packed().filter((f) => !packOf(f)).map((f) => {
    const ext = path.extname(f), n = SIZE[ext] ? SIZE[ext](read(f)) : fs.statSync(path.join(ROOT, f)).size;
    sum[ext] = (sum[ext] || 0) + n;
    return [f, n];
  });
  assert.ok(files.some(([f]) => f === 'app.js') && files.some(([f]) => f.startsWith('images/')) && !files.some(([f]) => /^(tests|docs|scripts|cloudfunctions|pkg-)/.test(f)), '只算主包里会上传的文件');
  const total = files.reduce((s, [, n]) => s + n, 0), kb = (n) => Math.round(n / KB) + 'KB';
  const big = files.sort((a, b) => b[1] - a[1]).slice(0, 8).map(([f, n]) => `${f} ${kb(n)}`).join('、');
  assert.ok(total <= LIMIT - RESERVE, `主包约 ${kb(total)}，余量只剩 ${kb(LIMIT - total)}（要留 ${kb(RESERVE)}）。各类：${Object.keys(sum).map((k) => `${k} ${kb(sum[k])}`).join('、')}。最大的：${big}。低频模块可以放进分包用 require.async 取，图片先压缩`);
  if (process.env.SHOW_SIZE) process.stdout.write(`    主包约 ${kb(total)}，余量 ${kb(LIMIT - total)}：${Object.keys(sum).map((k) => `${k} ${kb(sum[k])}`).join('、')}\n`);
});

test('主包和分包的引用：主包不同步 require 分包、两个分包互不引用；异步取的文件都在分包里；用到别的包的组件都写了占位', () => {
  const bad = [], asyncIds = [], cross = [];
  packed().forEach((f) => {
    const own = packOf(f), dir = path.posix.dirname(f);
    if (f.endsWith('.js')) {
      const src = read(f);
      [...src.matchAll(/\brequire\(\s*(['"])(.+?)\1\s*\)/g)].forEach((m) => {
        const to = path.posix.join(dir, m[2]).replace(/(\.js)?$/, '.js');
        if (!fs.existsSync(path.join(ROOT, to))) bad.push(`${f} 引用的 ${m[2]} 不存在`);
        else if (packOf(to) && packOf(to) !== own) bad.push(`${f} 同步引用了 ${to}`);
      });
      if (/\brequire\(\s*[^'"\s)]/.test(src.replace(/^\s*\/\/.*$/gm, ''))) bad.push(`${f} 的 require 路径不是写死的`);
      [...src.matchAll(/\brequire\.async\(\s*(.+?)\s*\)/g)].forEach((m) => {
        const lit = /^'(.+)'$/.exec(m[1]), to = lit && path.posix.join(dir, lit[1]);
        if (!to || !packOf(to) || !fs.existsSync(path.join(ROOT, to))) bad.push(`${f} 异步取的 ${m[1]} 不在分包里`);
        asyncIds.push(to);
      });
    }
    if (f.endsWith('.json')) {
      const c = json(f), used = c.usingComponents || {};
      Object.keys(used).forEach((n) => {
        const to = used[n].startsWith('/') ? used[n].slice(1) : path.posix.join(dir, used[n]);
        if (!fs.existsSync(path.join(ROOT, to + '.json'))) bad.push(`${f} 的组件 ${n} 不存在`);
        if (!packOf(to) || packOf(to) === own) return;
        cross.push(n);
        if (!(c.componentPlaceholder || {})[n]) bad.push(`${f} 的组件 ${n} 在别的包里，没写 componentPlaceholder`);
      });
    }
  });
  assert.deepStrictEqual(bad, []);
  assert.deepStrictEqual([asyncIds, cross], [['pkg-manage/utils/slot-kit.js'], ['auto-slot', 'bout-sheet', 'draw-board', 'member-sheet', 'cup-board']]);
});

module.exports = T;
