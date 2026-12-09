#!/usr/bin/env node
// 运行全部测试：node tests/run.js（不需要安装依赖；云函数用 tests/mock-cloud.js 的内存数据库）
// 也会检查小程序里的共享文件和 cloudfunctions/tennis/shared/ 里的是否一致
const fs = require('fs');
const path = require('path');

(async () => {
  let pass = 0, fail = 0;
  const root = path.resolve(__dirname, '..');
  const shared = path.join(root, 'cloudfunctions/tennis/shared');
  // 和 scripts/sync-shared.sh 同一规则：分包里的 growth 引用主包共享文件的路径，在 shared/ 里改成同目录
  const toShared = (src) => src.replace(/require\('\.\.\/\.\.\/utils\/([a-z-]*)'\)/g, "require('./$1')");
  for (const f of ['utils/rules', 'utils/draw', 'utils/event', 'utils/official', 'pkg-manage/utils/growth', 'utils/racket', 'utils/cup']) {
    const a = toShared(fs.readFileSync(path.join(root, f + '.js'), 'utf8'));
    const b = fs.readFileSync(path.join(shared, path.basename(f) + '.js'), 'utf8');
    if (a === b) pass++; else { fail++; console.log(`✗ 共享文件不一致：${f}.js，请运行 scripts/sync-shared.sh`); }
  }
  // 云函数那份只能引用 shared/ 里有的文件（上传时只带自己的目录）
  for (const f of fs.readdirSync(shared).filter((x) => x.endsWith('.js'))) {
    const bad = [...fs.readFileSync(path.join(shared, f), 'utf8').matchAll(/require\((['"])(.*?)\1\)/g)].map((m) => m[2])
      .filter((id) => !/^\.\/[a-z-]+$/.test(id) || !fs.existsSync(path.join(shared, id + '.js')));
    if (!bad.length) pass++; else { fail++; console.log(`✗ 云函数共享文件 ${f} 引用了 shared/ 里没有的文件：${bad.join('、')}`); }
  }
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort();
  for (const f of files) {
    console.log(`\n${f}`);
    for (const t of require(path.join(__dirname, f))) {
      const { error: err, log, warn } = console;
      console.error = console.warn = console.log = () => {}; // 云函数里的日志（预期内的失败、排查用的记录）不打印
      let res = null;
      try { await t.fn(); } catch (e) { res = e; }
      finally { console.error = err; console.log = log; console.warn = warn; }
      if (res) { fail++; console.log(`  ✗ ${t.name}\n    ${(res && res.stack) || res}`); } else { pass++; console.log(`  ✓ ${t.name}`); }
    }
  }
  console.log(`\n${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
