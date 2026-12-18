// 从 app.json 实际注册的页面及其组件检查入口，避免停用的社交内容重新进入发布包的页面。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const T = [];
const allPages = (app) => (app.pages || []).concat((app.subpackages || []).flatMap((s) => (s.pages || []).map((p) => `${s.root}/${p}`)));
const PAGE_ROOTS = ['pages', 'pkg-tools', 'pkg-manage'];
const UI_ROOTS = PAGE_ROOTS.concat(['components', 'custom-tab-bar']);

T.push({ name: '所有注册页面和组件：没有相册、评价、简介、关注、联系人入口；照片只能在资料页（球员照片）上传，只经头像组件显示；球拍只有画的示意图', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const pages = allPages(app);
  // 照片上传入口只有资料页（球员照片，经 utils/photo.js → 云函数 setPhoto 检测）；球拍用按配色画的示意图（组件 rk-art），没有照片
  const UPLOAD = { 'pkg-manage/profile/profile': 1 };
  const SHOW = { 'pkg-manage/profile/profile': 1, 'components/pl-av/pl-av': 1 }; // 动态图片只有资料页预览和头像组件
  const seen = new Set();
  const inspect = (base) => {
    if (seen.has(base)) return;
    seen.add(base);
    const rel = path.relative(root, base);
    const code = fs.readFileSync(base + '.js', 'utf8');
    const xml = fs.readFileSync(base + '.wxml', 'utf8');
    const config = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
    assert.ok(!/\b(?:call|cached|cloudCall)\s*\(\s*['"](?:submitReview|saveBio|setFollow|addEventPhotos|listEventPhotos|reviewSummary|getBios|getContact|saveContact|avatarUrls)['"]/.test(code), base);
    assert.ok(!/wx\.(?:chooseImage|chooseMedia|uploadFile|chooseAvatar)\s*\(|wx\.cloud\.uploadFile/.test(code), base + ' 不能直接选图 / 上传');
    assert.ok(!/open-type\s*=\s*['"]chooseAvatar['"]/.test(xml), base);
    if (!UPLOAD[rel]) assert.ok(!/\bP\.(?:pick|upload|put)\s*\(|['"]setPhoto['"]/.test(code), base + ' 不能上传照片');
    // 动态图片只能用 <pl-av>；例外是包里的静态配图按编号取（如徽章 /images/badges/{{id}}.png），不是用户上传的
    if (!SHOW[rel]) assert.ok(!/<image\b[^>]*\bsrc\s*=\s*['"](?!\/images\/)[^'"]*\{\{/.test(xml), base + ' 动态图片只能用 <pl-av>');
    Object.values(config.usingComponents || {}).forEach((target) => {
      inspect(target.startsWith('/') ? path.join(root, target.slice(1)) : path.resolve(path.dirname(base), target));
    });
  };
  inspect(path.join(root, 'components/pl-av/pl-av')); // app.json 里的全局组件
  Object.values(app.usingComponents || {}).forEach((t) => inspect(path.join(root, t.slice(1))));
  pages.forEach((page) => inspect(path.join(root, page)));
  assert.ok(seen.size >= pages.length);
  // 照片的选取、上传只在 utils/photo.js；上传到本人目录后一律交给云函数 setPhoto 检测
  const photo = fs.readFileSync(path.join(root, 'utils/photo.js'), 'utf8');
  assert.ok(/call\('setPhoto'/.test(photo) && /cloudPath: `avatars\/\$\{uid\}\//.test(photo));
  // 球拍没有照片：不上传、不调用 racketPhoto，也没有拍照 / 相册 / 画布
  const rk = fs.readFileSync(path.join(root, 'utils/rackets.js'), 'utf8');
  assert.ok(!/racketPhoto|require\('\.\/photo'\)/.test(rk), '球拍不能上传照片');
  // 例外只有包里的静态界面配图（/images/ 下的固定图片，不是用户上传的）：空状态插画
  const FIXED_ART = /<image class="[\w-]+" src="\/images\/[\w-]+\.(?:png|jpg)" mode="aspectFit" \/>/g;
  assert.ok(!/racket-hero\.png/.test(fs.readFileSync(path.join(root, 'pages/racket/racket.wxml'), 'utf8')), '球拍页顶部卡片不再放重复的球拍插图');
  for (const p of ['pages/racket/racket', 'pkg-tools/racket-view/racket-view', 'pkg-tools/racket-edit/racket-edit', 'pkg-tools/racket-log/racket-log']) {
    const code = fs.readFileSync(path.join(root, p + '.js'), 'utf8') + fs.readFileSync(path.join(root, p + '.wxml'), 'utf8').replace(FIXED_ART, '');
    assert.ok(!/utils\/photo|chooseMedia|chooseImage|racketPhoto|setPhoto|<canvas\b|<image\b|rk-photo/.test(code), p + ' 不能有照片');
  }
  assert.ok(!fs.existsSync(path.join(root, 'components/rk-photo')), '球拍照片组件已删除');
} });

T.push({ name: '事件绑定不写空字符串、绑的函数都存在：弹层内容用 catchtap="noop" 拦住点击（catchtap="" 拦不住，点选项会冒泡到遮罩把弹层关掉）', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const bases = allPages(app).map((p) => path.join(root, p));
  ['components'].forEach((dir) => fs.readdirSync(path.join(root, dir)).forEach((c) => {
    const b = path.join(root, dir, c, c);
    if (fs.existsSync(b + '.wxml')) bases.push(b);
  }));
  bases.push(path.join(root, 'custom-tab-bar/index'));
  bases.forEach((base) => {
    const rel = path.relative(root, base);
    const xml = fs.readFileSync(base + '.wxml', 'utf8');
    const code = fs.readFileSync(base + '.js', 'utf8');
    assert.ok(!/\b(?:bind|catch|capture-bind|capture-catch|mut-bind):?[a-z]+\s*=\s*(['"])\s*\1/.test(xml), rel + ' 有空的事件绑定');
    (xml.match(/\bcatchtap\s*=\s*"([A-Za-z_]\w*)"/g) || []).forEach((m) => {
      const fn = m.replace(/.*"(.*)"/, '$1');
      assert.ok(new RegExp('\\b' + fn + '\\s*\\(').test(code), rel + ' 的 catchtap="' + fn + '" 没有对应的函数');
    });
  });
} });

T.push({ name: '活动首页顶部轮播：只换背景（固定底图 + 2 张淡入淡出），文字按钮不动；只有活动首页有；切走页面停、朋友圈单页不转', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  allPages(app).forEach((page) => {
    const xml = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8');
    if (page !== 'pages/draw/draw') assert.ok(!/hero-slide/.test(xml), page + '：轮播只在活动首页（每页最多一张背景图的唯一例外）');
  });
  const xml = fs.readFileSync(path.join(root, 'pages/draw/draw.wxml'), 'utf8');
  const hero = xml.slice(xml.indexOf('<view class="hero bg-host">'), xml.indexOf('<view class="hero-in">'));
  assert.deepStrictEqual((hero.match(/src="([^"]+)"/g) || []), ['src="/images/hero-court.jpg"', 'src="/images/hero-2.jpg"', 'src="/images/hero-3.jpg"']);
  assert.ok(!/<text|hero-title|hero-btn/.test(hero), '文字和按钮不在轮播里');
  const css = fs.readFileSync(path.join(root, 'pages/draw/draw.wxss'), 'utf8');
  (css.match(/\.hero-[\w-]+(?:\.[\w-]+)? \{[^}]*\}/g) || []).forEach((r) => {
    const t = (r.match(/transition:\s*([^;]+)/) || [])[1];
    if (t) assert.ok(/^opacity\b/.test(t.trim()), '轮播只动 opacity：' + r);
  });
  const js = fs.readFileSync(path.join(root, 'pages/draw/draw.js'), 'utf8');
  assert.ok(/onHide\(\) \{[^}]*this\.heroStop\(\);[^}]*\}/.test(js) && /onUnload\(\) \{[^}]*this\.heroStop\(\);[^}]*\}/.test(js), '切走页面停');
  assert.ok(/if \(this\.timeline\) return;\n\s*this\.heroStart\(\);/.test(js), '朋友圈单页模式不启动轮播');
} });

T.push({ name: '界面配图：背景图只用包里的静态图片（.bg-host 卡片里的 .bg-img），文件存在、压缩过；文字和按钮仍是页面组件', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const pages = allPages(app);
  const used = {};
  const comps = fs.readdirSync(path.join(root, 'components')).filter((c) => fs.existsSync(path.join(root, 'components', c, c + '.wxml'))).map((c) => 'components/' + c + '/' + c);
  pages.concat(comps).forEach((page) => {
    const xml = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8');
    (xml.match(/<image\b[^>]*class="bg-img"[^>]*>/g) || []).forEach((tag) => {
      const src = (tag.match(/\bsrc="([^"]*)"/) || [])[1] || '';
      assert.ok(/^\/(?:(?:pkg-[\w-]+\/)?images)\/[\w-]+\.(?:jpg|png)$/.test(src), page + ' 背景图只能是包里的静态图片：' + src);
      assert.ok(/mode="aspectFill"/.test(tag), page + ' 背景图铺满卡片');
      used[src] = 1;
    });
    // 背景图卡片：图片是第一个子元素，卡片带 bg-host
    (xml.match(/<view [^>]*class="[^"]*\bbg-host\b[^"]*"[^>]*>\s*<image\b[^>]*>/g) || []).forEach((m) => assert.ok(/class="bg-img"/.test(m), page));
    assert.strictEqual((xml.match(/class="bg-img"/g) || []).length, (xml.match(/class="[^"]*\bbg-host\b/g) || []).length, page + ' 每个 bg-host 一张背景图');
  });
  // 主包有 2MB 上限：配图压缩后放进来，单张不超过 80KB
  // 空状态插画和其他静态配图也一起查：文件存在、不超过 80KB
  pages.concat(comps).forEach((page) => {
    const xml = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8');
    (xml.match(/<image\b[^>]*\bsrc="\/(?:pkg-[\w-]+\/)?images\/[^"{]+"/g) || []).forEach((tag) => { used[tag.match(/src="([^"]+)"/)[1]] = 1; }); // 按编号取的（徽章）在 player-card 测试里逐个查
    assert.ok(!/empty-ball/.test(xml), page + ' 空状态用插画 .empty-art');
  });
  Object.keys(used).forEach((src) => {
    const f = path.join(root, src.slice(1));
    assert.ok(fs.existsSync(f), src + ' 不存在');
    assert.ok(fs.statSync(f).size < 80 * 1024, src + ' 太大');
  });
  ['/images/hero-court.jpg', '/images/hero-2.jpg', '/images/hero-3.jpg', '/pkg-manage/images/bg-score.jpg', '/images/bg-mine.jpg', '/images/bg-card.jpg', '/images/bg-gate.jpg', '/pkg-manage/images/bg-growth.jpg', '/images/art-ball.png', '/images/art-net.png', '/pkg-manage/images/art-basket.png', '/images/badges/champ.png']
    .forEach((f) => assert.ok(used[f], f + ' 没用上'));
  const draw = fs.readFileSync(path.join(root, 'pages/draw/draw.wxml'), 'utf8');
  assert.ok(/class="hero-title">活动</.test(draw) && /class="hero-btn"[^>]*bindtap="goNew"/.test(draw), '标题和按钮不放进图片里');
  const css = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8');
  // 图片垫在卡片内容下面：卡片自成一层（z-index: 0），图片 z-index: -1
  assert.ok(/\.bg-host \{ position: relative; overflow: hidden; z-index: 0; \}/.test(css) && /\.bg-img \{ position: absolute;[^}]*z-index: -1; \}/.test(css));
} });

T.push({ name: '所有注册页面和组件：文字输入只有比赛名称、昵称、称呼和搜索；没有手写新球员，不调用新增球员', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  // 仍然允许文字输入的页面：比赛名称（创建 / 编辑活动，各 1 个）、昵称（资料页）、准入页、搜索球员（首页；选人弹层 member-sheet，只在本机筛选，不保存）
  const allowed = { 'pkg-manage/profile/profile': 9, 'pages/gate/gate': 9, 'pages/index/index': 9, 'pkg-manage/draw-new/draw-new': 1, 'pkg-manage/event-edit/event-edit': 1, 'components/member-sheet/member-sheet': 1 };
  const comps = fs.readdirSync(path.join(root, 'components')).map((c) => `components/${c}/${c}`).filter((c) => fs.existsSync(path.join(root, c + '.wxml')));
  allPages(app).concat(comps).forEach((page) => {
    const xml = fs.readFileSync(path.join(root, page + '.wxml'), 'utf8');
    const code = fs.readFileSync(path.join(root, page + '.js'), 'utf8');
    const texts = (xml.match(/<input\b[^>]*>/g) || []).filter((tag) => !/type\s*=\s*['"](?:number|digit)['"]/.test(tag));
    assert.ok(texts.length <= (allowed[page] || 0), page + ' 不应有多余的文字输入框');
    assert.ok(!/\baddPlayer\s*\(/.test(code), page);
  });
} });

T.push({ name: '所有注册页面和组件：没有多行文字框和可输入弹窗，原因只从固定选项里选', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const E = require('../utils/event');
  Object.keys(E.REASONS).forEach((k) => assert.ok(E.REASONS[k].length >= 2 && E.REASONS[k].length <= 6, k + '：选择菜单最多 6 项'));
  const seen = new Set();
  const inspect = (base) => {
    if (seen.has(base)) return;
    seen.add(base);
    const code = fs.readFileSync(base + '.js', 'utf8');
    const xml = fs.readFileSync(base + '.wxml', 'utf8');
    assert.ok(!/<textarea\b|<editor\b/.test(xml), base + ' 不应有多行文字框');
    assert.ok(!/editable\s*:\s*true|placeholderText/.test(code), base + ' 不应有可输入弹窗');
    const config = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
    Object.values(config.usingComponents || {}).forEach((target) => {
      inspect(target.startsWith('/') ? path.join(root, target.slice(1)) : path.resolve(path.dirname(base), target));
    });
  };
  allPages(app).forEach((page) => inspect(path.join(root, page)));
} });

// 提取 JS 源码里的有效字符串 / 模板字面量内容，跳过注释与正则字面量（避免误杀 E.stageText / career.js 等兼容旧数据的正则）
function jsStrings(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  let prev = '';
  const tplStack = [];
  const regexAfter = new Set(['', '(', '[', '{', ',', ';', '=', '!', '&', '|', '?', ':', '~', '+', '-', '*', '%', '^', '<', '>']);
  const regexKw = new Set(['return', 'case', 'throw', 'in', 'of', 'typeof', 'void', 'delete', 'new', 'else', 'do']);
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      i += 2; while (i < n && src[i] !== '\n') i++; continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue;
    }
    if (c === '"' || c === '\'') {
      const q = c; i++; let s = '';
      while (i < n && src[i] !== q) { if (src[i] === '\\') { s += src.slice(i, i + 2); i += 2; } else s += src[i++]; }
      i++; out.push(s); prev = 'str'; continue;
    }
    if (c === '`' || (c === '}' && tplStack.length && tplStack[tplStack.length - 1] === 0)) {
      if (c === '}') tplStack.pop();
      i++; let s = ''; let expr = false;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') { s += src.slice(i, i + 2); i += 2; }
        else if (src[i] === '$' && src[i + 1] === '{') { tplStack.push(0); i += 2; expr = true; break; }
        else s += src[i++];
      }
      if (!expr && src[i] === '`') i++;
      out.push(s); prev = expr ? '{' : 'str'; continue;
    }
    if (c === '{' && tplStack.length) { tplStack[tplStack.length - 1]++; prev = '{'; i++; continue; }
    if (c === '}' && tplStack.length) { tplStack[tplStack.length - 1]--; prev = '}'; i++; continue; }
    if ((c === '+' || c === '-') && src[i + 1] === c) { prev = c + c; i += 2; continue; }
    if (c === '/' && (regexAfter.has(prev) || regexKw.has(prev))) {
      i++; let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i++; break; }
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prev = 're'; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i; while (j < n && /[\w$]/.test(src[j])) j++;
      prev = prev === '.' ? 'prop' : src.slice(i, j); i = j; continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    prev = c; i++;
  }
  assert.strictEqual(tplStack.length, 0, '模板字符串未闭合');
  return out;
}

T.push({ name: '所有注册页面、组件、自绘标签栏与工具模块：界面文字不用赛事、参赛、抽签、出线、赛制、总决赛（小组赛、淘汰赛、决赛、晋级 12-17 已放开）和社交圈子用语（球友圈、社区、交友等）；「种子」只出现在种子设置相关的界面', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const banned = /总决赛|分开排位|抽签|出线|赛制|参赛|赛事|球友圈|圈子|社区|社群|交友/; // 「球友圈」2026-11-19 未过审核；「比赛名称」按用户要求用在创建 / 编辑活动的名称栏；小组赛、淘汰赛、签表、赛程、决赛、晋级 12-17 用户放开；积分站叫「年终站」不叫「年终总决赛」
  // 「种子」只用在种子设置相关的界面（2026-11-22 用户要求把「分开排位」改成看得懂的种子设置；
  // 2026-11-29 活动列表卡片精简不再显示种子数，小组积分表下方增加「种子号」图例）：
  // 创建 / 生成对阵页的种子区块、活动详情的种子名单、小组积分表图例，且只用下面几种固定说法
  const SEED_PAGES = ['pkg-manage/draw-new/draw-new', 'pages/draw-view/draw-view', 'components/draw-board/draw-board'].map((p) => path.join(root, p));
  const seedOk = /种子(选手|队伍|优先轮空|号)|号种子/g;
  const seedUsed = new Set();
  const seen = new Set();
  const check = (label, text, base) => {
    const hit = text.match(banned);
    assert.ok(!hit, label + '：' + (hit && hit[0]));
    let rest = text;
    if (SEED_PAGES.indexOf(base) >= 0) {
      if (seedOk.test(text)) seedUsed.add(base);
      seedOk.lastIndex = 0;
      rest = text.replace(seedOk, '');
    }
    assert.ok(!/种子/.test(rest), label + '：「种子」只能用在种子设置相关的界面，并用「种子选手 / 种子队伍 / N 号种子」这些说法');
  };
  const inspect = (base) => {
    if (seen.has(base)) return;
    seen.add(base);
    const xml = fs.readFileSync(base + '.wxml', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    check(base + '.wxml', xml, base);
    // 脚本里只看字符串（提示、弹窗文字），不看注释
    const code = fs.readFileSync(base + '.js', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    check(base + '.js', code, base);
    const config = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
    assert.ok(!banned.test(config.navigationBarTitleText || ''), base + '.json');
    Object.values(config.usingComponents || {}).forEach((target) => {
      inspect(target.startsWith('/') ? path.join(root, target.slice(1)) : path.resolve(path.dirname(base), target));
    });
  };
  allPages(app).forEach((page) => inspect(path.join(root, page)));
  inspect(path.join(root, 'custom-tab-bar/index'));
  SEED_PAGES.forEach((p) => assert.ok(seedUsed.has(p), path.relative(root, p) + ' 应显示种子设置（不再用「分开排位」）'));
  // 扫描工具模块与云函数共享模块里的展示字符串：拦住「年终总决赛」等文案漏网，放行注释与兼容旧数据的正则字面量
  assert.ok(banned.test(jsStrings("const x = { label: '年终总决赛' };").join('\n')), '自检：应拦住字符串里的禁用词');
  assert.ok(banned.test(jsStrings('const x = `${a ? `内${"参赛"}` : "ok"}`;').join('\n')), '自检：应拦住嵌套模板字符串里的禁用词');
  assert.ok(!banned.test(jsStrings("// 年终总决赛\n/* 参赛 */\nconst r = s.replace(/赛事/g, '活动').replace(/1\\/4 总决赛/g, '8 强');\nconst n = i++ / 2;").join('\n')), '自检：放行注释、旧数据兼容正则与除法');
  const walkJs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const f = path.join(dir, e.name);
    return e.isDirectory() ? walkJs(f) : e.name.endsWith('.js') ? [f] : [];
  });
  const utilFiles = ['utils', 'pkg-tools/utils', 'pkg-manage/utils', 'cloudfunctions/tennis/shared'].flatMap((d) => walkJs(path.join(root, d)));
  assert.ok(utilFiles.length > 20);
  utilFiles.forEach((f) => {
    const strs = jsStrings(fs.readFileSync(f, 'utf8')).join('\n');
    const hit = strs.match(banned);
    assert.ok(!hit, path.relative(root, f) + ' 字符串含禁用词：' + (hit && hit[0]));
  });
} });

// 卡片里的列表行（上边框分隔 + 上下内边距）：最后一行的下边距会叠在卡片 30rpx 内边距上，底部比顶部多出一截留白
// （报名名单、成员管理、球员主页的交手 / 近期比赛都出过这个问题）。这类行都要有「:last-child { padding-bottom: 0 }」。
T.push({ name: '界面：卡片里带分隔线的列表行，第一行上面不画线、最后一行不再多出下边距', fn() {
  const files = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f); else if (e.name.endsWith('.wxss')) files.push(f);
  });
  UI_ROOTS.forEach((d) => walk(path.join(root, d)));
  const missing = [];
  files.forEach((f) => {
    const css = fs.readFileSync(f, 'utf8');
    const re = /(^|\n)\.([\w-]+)\s*\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(css))) {
      const cls = m[2], body = m[3];
      const esc = cls.replace(/-/g, '\\-');
      const divided = /border-top:\s*1rpx solid/.test(body) || new RegExp('\\.' + esc + ' \\+ \\.' + esc + '\\s*\\{[^}]*border-top:\\s*1rpx solid').test(css);
      if (!divided || !/padding:\s*[1-9]\d*rpx 0\s*[;}]/.test(body + '}')) continue;
      const fix = new RegExp('\\.' + cls + ':last-child\\s*\\{[^}]*padding-bottom:\\s*0');
      if (!fix.test(css)) missing.push(path.relative(root, f) + ' .' + cls);
    }
  });
  assert.deepStrictEqual(missing, []);
  // 「第一行上面不画分隔线」不能用 :first-of-type：小程序里标题、提示文字和行都是 view，它选中的是卡片里第一个 view，
  // 第一行上面照样有线。用「.行 + .行 { border-top }」只在两行之间画线
  const firstOfType = files.filter((f) => /:(first|last)-of-type/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
  assert.deepStrictEqual(firstOfType, []);
} });

T.push({ name: '分享范围守门：只有活动首页、活动详情、成员管理邀请能分享，其余全部注册页面（含准入页）一律关闭分享（配置关掉、onLoad 隐藏菜单、无分享回调）', fn() {
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const ALLOW = new Set(['pages/draw/draw', 'pages/draw-view/draw-view', 'pkg-manage/members/members']);
  for (const p of allPages(app)) {
    if (ALLOW.has(p)) continue;
    const cfg = JSON.parse(fs.readFileSync(path.join(root, p + '.json'), 'utf8'));
    const js = fs.readFileSync(path.join(root, p + '.js'), 'utf8');
    assert.strictEqual(cfg.enableShareAppMessage, false, p + ' 缺少 enableShareAppMessage: false');
    assert.strictEqual(cfg.enableShareTimeline, false, p + ' 缺少 enableShareTimeline: false');
    assert.ok(/wx\.hideShareMenu\(/.test(js), p + ' 缺少 wx.hideShareMenu()');
    assert.ok(!/onShareAppMessage|onShareTimeline/.test(js), p + ' 不应定义分享回调');
  }
} });

T.push({ name: '读取期间不放「正在读取 / 读取中 / 加载中」之类的占位文字（2026-11-25 用户要求）：先空着，读完直接出现', fn() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.wxml') ? [path.join(d, e.name)] : []));
  UI_ROOTS.flatMap((d) => walk(path.join(root, d))).forEach((f) => {
    const xml = fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    assert.ok(!/正在读取|读取中…|加载中…|正在确认身份/.test(xml), path.relative(root, f) + ' 里还有读取中的占位文字');
  });
} });

T.push({ name: '存进相册只有两处：活动对阵 / 战果长图、本人的年度战报图；图上的名字经 pkg-tools/utils/mask.js 按公开展示授权换成「球友」', fn() {
  const ALLOW = ['pkg-tools/draw-poster/draw-poster.js', 'pkg-tools/report/report.js'];
  const found = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f);
    else if (/\.js$/.test(e.name) && /saveImageToPhotosAlbum|showShareImageMenu/.test(fs.readFileSync(f, 'utf8'))) found.push(path.relative(root, f));
  });
  UI_ROOTS.concat(['utils']).forEach((d) => walk(path.join(root, d)));
  assert.deepStrictEqual(found.sort(), ALLOW.slice().sort(), '新增存图 / 分享图片入口要先确认外传名字的处理');
  const dp = fs.readFileSync(path.join(root, 'pkg-tools/draw-poster/draw-poster.js'), 'utf8');
  assert.ok(/nameOf: this\.nameOfFor\(this\.drawDoc\)/.test(dp) && /Mask\.masker\(/.test(dp), '对阵长图的名字按授权换');
  const rp = fs.readFileSync(path.join(root, 'pkg-tools/report/report.js'), 'utf8');
  assert.ok(/Mask\.masker\(/.test(rp) && /this\.posterAnnual\(\)/.test(rp), '年度战报图的拍档、对手按授权换');
} });

T.push({ name: '复制到剪贴板的入口都登记过：带球友名字的（双打排班、升降级冲场）经 mask.js 按授权换名', fn() {
  // 新增复制入口时先确认会不会把球友名字带出小程序（见 CLAUDE.md「存图和复制文字」）
  const ALLOW = {
    'pkg-tools/mixer/mixer.js': '排班表、冲场对阵和战报（经 outNameOf 换名）',
    'pkg-manage/members/members.js': '管理员：运营统计导出（真名，2026-11-26 用户说先不动）、用户 ID、邀请码',
  };
  const found = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f);
    else if (/\.js$/.test(e.name) && /setClipboardData/.test(fs.readFileSync(f, 'utf8'))) found.push(path.relative(root, f));
  });
  UI_ROOTS.concat(['utils']).forEach((d) => walk(path.join(root, d)));
  assert.deepStrictEqual(found.sort(), Object.keys(ALLOW).sort(), '新增复制入口要先确认外传名字的处理');
  const mixer = fs.readFileSync(path.join(root, 'pkg-tools/mixer/mixer.js'), 'utf8');
  assert.strictEqual((mixer.match(/setClipboardData/g) || []).length, 3);
  assert.strictEqual((mixer.match(/this\.outNameOf\(/g) || []).length, 3, '三处复制都换名字');
} });

T.push({ name: 'WXML 编译：wx:else / wx:elif 不能和 wx:for 写在同一个元素上（2026-12-02 活动首页报名行编译报错）', fn: () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.wxml') ? [path.join(d, e.name)] : []));
  UI_ROOTS.flatMap((d) => walk(path.join(root, d))).forEach((f) => {
    const tags = fs.readFileSync(f, 'utf8').match(/<[a-z][^>]*>/g) || [];
    tags.forEach((t) => assert.ok(!(/\swx:(else|elif)\b/.test(t) && /\swx:for=/.test(t)), `${path.relative(root, f)}：${t.slice(0, 80)}`));
  });
} });

module.exports = T;

T.push({ name: '所有页面和组件的 WXML 标签成对闭合（模板写错时开发者工具会直接报错）', fn() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.wxml') ? [path.join(d, e.name)] : []));
  const files = UI_ROOTS.flatMap((d) => walk(path.join(root, d)));
  assert.ok(files.length > 10);
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/\{\{[\s\S]*?\}\}/g, 'X');
    const stack = [];
    for (const m of src.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)) {
      const [, close, tag, self] = m;
      if (self) continue;
      if (!close) { stack.push(tag); continue; }
      assert.strictEqual(stack.pop(), tag, `${path.relative(root, f)} 的 </${tag}> 没有对应的开始标签`);
    }
    assert.deepStrictEqual(stack, [], `${path.relative(root, f)} 有没闭合的标签`);
  }
} });

T.push({ name: '用到 player-home 的页面：页面样式的类名不和组件里的类名重名（组件共享页面样式，重名会把组件排版弄乱）', fn() {
  const used = new Set();
  const tpl = fs.readFileSync(path.join(root, 'components/player-home/player-home.wxml'), 'utf8').replace(/\{\{[\s\S]*?\}\}/g, ' ');
  for (const m of tpl.matchAll(/class="([^"]*)"/g)) m[1].split(/\s+/).filter(Boolean).forEach((c) => used.add(c));
  const pages = fs.readdirSync(path.join(root, 'pages')).filter((d) => { const j = path.join(root, 'pages', d, d + '.json'); return fs.existsSync(j) && /player-home/.test(fs.readFileSync(j, 'utf8')); });
  assert.ok(pages.length >= 1);
  for (const d of pages) {
    const css = fs.readFileSync(path.join(root, 'pages', d, d + '.wxss'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const own = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
    const clash = [...own].filter((c) => used.has(c));
    assert.deepStrictEqual(clash, [], `pages/${d} 的样式和 player-home 重名：${clash.join('、')}`);
  }
} });

T.push({ name: '界面上的名称统一写「LULU 网球」（中间有空格）：页面、组件、utils 和 app.json 里不再出现「LULU网球」', fn() {
  const bad = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((f) => {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(js|json|wxml|wxss)$/.test(f.name) && fs.readFileSync(p, 'utf8').indexOf('LULU网球') >= 0) bad.push(path.relative(root, p));
  });
  UI_ROOTS.concat(['utils']).forEach((d) => walk(path.join(root, d)));
  if (fs.readFileSync(path.join(root, 'app.json'), 'utf8').indexOf('LULU网球') >= 0) bad.push('app.json');
  assert.deepStrictEqual(bad, []);
} });

T.push({ name: '界面不写「只有你自己能看到」这类提示（2026-12-03 用户要求删掉；公开展示说明和照片状态里讲后果的不算）', fn() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.wxml') ? [path.join(d, e.name)] : []));
  const files = UI_ROOTS.flatMap((d) => walk(path.join(root, d)));
  const allow = ['pkg-manage/profile/profile.wxml'];
  for (const f of files) {
    const rel = path.relative(root, f);
    if (allow.indexOf(rel) >= 0) continue;
    const src = fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    assert.ok(!/只有(你)?自己(能)?看[得]?到|只有你能看到|仅(你|自己|本人)可见/.test(src), `${rel} 还有「只有自己能看到」之类的提示`);
  }
} });

T.push({ name: '胜负、涨跌不用红绿（2026-12-03）：胜黄绿、负淡紫灰、涨淡紫、跌淡砖红，样式里不再出现绿色 #2f8a52', fn() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.wxss') ? [path.join(d, e.name)] : []));
  UI_ROOTS.flatMap((d) => walk(path.join(root, d))).concat([path.join(root, 'app.wxss')]).forEach((f) => {
    assert.ok(!/#2f8a52|#e7f6ec|#e9f6ee/i.test(fs.readFileSync(f, 'utf8')), path.relative(root, f));
  });
  const ph = fs.readFileSync(path.join(root, 'components/player-home/player-home.wxss'), 'utf8');
  assert.ok(/\.mr-res\.w \{ background: #C9E33A; color: #2E3600; \}/.test(ph) && /\.mr-res\.l \{ background: #EFEFF6; color: #70708C; \}/.test(ph));
} });

T.push({ name: '成长档案、训练打卡、球场地图底部弹层的关闭 ✕：可点范围 88rpx（约 44pt），负外边距保持图标位置不变（2026-12-04）', fn() {
  ['pkg-manage/training/training.wxss', 'pkg-manage/court-map/court-map.wxss', 'pkg-manage/growth/growth.wxss'].forEach((f) => {
    const css = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(/\.sh-x \{ width: 88rpx; height: 88rpx; line-height: 88rpx; margin: -16rpx;/.test(css), f);
  });
} });

T.push({ name: '字重只用 400 / 600 / 700 / 800（2026-12-05 收回精修前留下的 500），不用 900', fn() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.wxss') ? [path.join(d, e.name)] : []));
  const bad = [];
  UI_ROOTS.flatMap((d) => walk(path.join(root, d))).concat([path.join(root, 'app.wxss')]).forEach((f) => {
    const s = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    (s.match(/font-weight\s*:\s*\d+/g) || []).forEach((w) => { if (!/(400|600|700|800)$/.test(w)) bad.push(path.relative(root, f) + ' ' + w); });
  });
  assert.deepStrictEqual(bad, []);
} });

T.push({ name: '样式里的颜色都在 app.wxss 开头的色板里；圆角不超过 40rpx（胶囊、圆和写明的例外除外）（2026-12-04 按实际在用的补全规格）', fn() {
  const app = fs.readFileSync(path.join(root, 'app.wxss'), 'utf8');
  const end = app.indexOf('*/');
  const HEX = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g;
  const pal = new Set((app.slice(0, end).match(HEX) || []).map((c) => c.toLowerCase()));
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(wxss|wxml)$/.test(e.name) ? [path.join(d, e.name)] : []));
  const files = UI_ROOTS.flatMap((d) => walk(path.join(root, d)));
  assert.ok(files.some((f) => path.relative(root, f) === 'custom-tab-bar/index.wxss'), 'custom-tab-bar 纳入样式色板与圆角检查');
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
  const sources = files.map((f) => [path.relative(root, f), strip(fs.readFileSync(f, 'utf8'))]).concat([['app.wxss', strip(app.slice(end + 2))]]);
  const badColor = [];
  sources.forEach(([f, s]) => (s.match(HEX) || []).forEach((c) => { if (!pal.has(c.toLowerCase())) badColor.push(f + ' ' + c); }));
  assert.deepStrictEqual(badColor, [], '色板外的颜色：先看色板里有没有能用的，确实要加就写进 app.wxss 开头的色板');
  // 圆角：超过 40rpx 的只能是胶囊（999rpx 或高度一半）和写明的例外
  const EXC = /\.page::before|\.share\b|\.toss-cap\b/;
  const badRadius = [];
  sources.filter(([f]) => f.endsWith('.wxss')).forEach(([f, s]) => {
    for (const m of s.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      const sel = m[1].trim(), body = m[2];
      const h = body.match(/(?<![-\w])height\s*:\s*(\d+)rpx/);
      for (const r of body.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;]+)/g)) {
        r[1].trim().split(/\s+/).forEach((v) => {
          const n = v.match(/^(\d+)rpx$/);
          if (!n) return;
          const x = Number(n[1]);
          if (x <= 40 || x === 999 || (h && Number(h[1]) === x * 2) || EXC.test(sel)) return;
          badRadius.push(`${f} ${sel.split('\n').pop()} ${v}`);
        });
      }
    }
  });
  assert.deepStrictEqual(badRadius, [], '圆角超过 40rpx：卡片最多 28～32、头卡和弹层 34～40，按钮用胶囊（见 app.wxss 开头的圆角档位）');
  assert.ok(!/\.stat-n|\.stat-l/.test(app), '没有页面用的 .stat-n / .stat-l 已删除');
} });
