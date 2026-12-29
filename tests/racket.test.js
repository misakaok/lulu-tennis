// 我的球拍：字段校验、提醒和统计，以及云函数的本人隔离（在内存数据库里跑真实代码）
const assert = require('assert');
const createEnv = require('./mock-cloud');
const K = require('../utils/racket');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const no = (r, re) => { assert.strictEqual(r && r.ok, false, '应该被拒绝：' + JSON.stringify(r)); if (re) assert.match(r.error, re); return r; };

const TODAY = '2026-11-17';
const racket = (o) => Object.assign({ brand: 'wilson', model: 'Blade', bought: '2026-01-10', status: 'active', tags: [], remind: { string: 30, overgrip: 14 } }, o || {});
const str = (o) => Object.assign({ kind: 'string', date: '2026-10-01', main: { brand: 'luxilon', model: 'ALU Power' }, cross: null, mains: 52, crosses: 50, cost: 80, feel: 4, tags: [] }, o || {});
const maint = (o) => Object.assign({ kind: 'maint', date: '2026-11-01', item: 'overgrip', cost: 15 }, o || {});

function setup() {
  const env = createEnv();
  env.load();
  env.members([['alice', 'Alice'], ['bob', 'Bob']]);
  return env;
}

test('校验：品牌、型号、球线、维护项目、备注只认固定选项；磅数、费用、手感、日期按范围；多余字段丢掉', () => {
  const r = K.cleanRacket(racket({ nickname: '我的爱拍', note: '自由文字', owner: 'bob', no: 99 }), TODAY);
  assert.ok(r.ok);
  assert.deepStrictEqual(Object.keys(r.rec).sort(), ['bought', 'brand', 'model', 'remind', 'status', 'tags']);
  assert.ok(K.cleanRacket(racket({ model: K.OTHER }), TODAY).ok);
  assert.ok(K.cleanRacket(racket({ brand: 'other', model: K.OTHER }), TODAY).ok);
  assert.ok(!K.cleanRacket(racket({ model: 'Pure Aero' }), TODAY).ok, '型号要属于这个品牌');
  assert.ok(!K.cleanRacket(racket({ brand: '自己写的牌子' }), TODAY).ok);
  assert.ok(!K.cleanRacket(racket({ bought: '2026-11-18' }), TODAY).ok);
  assert.ok(K.cleanRacket(racket({ bought: '' }), TODAY).ok, '购入日期可不填');
  assert.ok(!K.cleanRacket(racket({ status: 'sold' }), TODAY).ok, '没有交易相关的状态');
  assert.ok(!K.cleanRacket(racket({ tags: ['自由文字'] }), TODAY).ok);
  assert.ok(!K.cleanRacket(racket({ remind: { string: 33 } }), TODAY).ok, '提醒间隔只能选固定值');
  assert.ok(!K.cleanRacket(racket({ remind: { weight: 30 } }), TODAY).ok);
  assert.deepStrictEqual(K.cleanRacket(racket({ remind: { string: 0, overgrip: 14 } }), TODAY).rec.remind, { overgrip: 14 });

  const s = K.cleanLog(str({ racketId: 'x', owner: 'bob', note: '自由文字' }), TODAY);
  assert.ok(s.ok);
  assert.deepStrictEqual(Object.keys(s.rec).sort(), ['cost', 'cross', 'crossColor', 'crosses', 'date', 'feel', 'kind', 'main', 'mains', 'tags']);
  assert.ok(!K.cleanLog(str({ main: { brand: 'luxilon', model: 'RPM Blast' } }), TODAY).ok);
  assert.ok(K.cleanLog(str({ cross: { brand: 'babolat', model: 'VS Touch' } }), TODAY).ok, '混穿');
  assert.ok(!K.cleanLog(str({ cross: { brand: 'x', model: 'y' } }), TODAY).ok);
  for (const bad of [{ mains: 29 }, { crosses: 71 }, { mains: 52.5 }, { cost: -1 }, { cost: 10000 }, { cost: 'abc' }, { feel: 6 }, { feel: 2.5 }, { date: '2026-11-18' }, { date: '2026-02-30' }, { tags: ['断线'] }]) {
    assert.ok(!K.cleanLog(str(bad), TODAY).ok, JSON.stringify(bad));
  }
  assert.strictEqual(K.cleanLog(str({ cost: '' }), TODAY).rec.cost, null);
  assert.strictEqual(K.cleanLog(str({ cost: 80.456 }), TODAY).rec.cost, 80.46);
  assert.ok(K.cleanLog(maint(), TODAY).ok);
  assert.ok(!K.cleanLog(maint({ item: '换了个自己写的东西' }), TODAY).ok);
  assert.ok(!K.cleanLog({ kind: 'other', date: TODAY }, TODAY).ok);
});

test('提醒和统计：从最近一次记录算，没有记录从购入日期算；退役不提醒；混穿、磅数文字', () => {
  const r = { id: 'r1', no: 1, brand: 'wilson', model: 'Blade', bought: '2026-01-10', status: 'active', remind: { string: 30, overgrip: 14, grip: 180 } };
  const logs = [
    { id: 'l1', racketId: 'r1', kind: 'string', date: '2026-09-01', main: { brand: 'luxilon', model: 'ALU Power' }, cross: null, mains: 52, crosses: 52, cost: 80 },
    { id: 'l2', racketId: 'r1', kind: 'string', date: '2026-10-20', main: { brand: 'luxilon', model: 'ALU Power' }, cross: { brand: 'babolat', model: 'VS Touch' }, mains: 52, crosses: 50, cost: 120 },
    { id: 'l3', racketId: 'r1', kind: 'maint', date: '2026-11-10', item: 'overgrip', cost: 15 },
    { id: 'x', racketId: 'r2', kind: 'string', date: '2026-11-16', main: { brand: 'luxilon', model: '4G' }, mains: 50, crosses: 50 },
  ];
  const s = K.summary(r, logs, TODAY);
  assert.deepStrictEqual([s.stringCount, s.maintCount, s.cost], [2, 1, 215]);
  assert.strictEqual(s.lastString.date, '2026-10-20');
  assert.strictEqual(s.lastString.text, '竖 Luxilon ALU Power / 横 Babolat VS Touch');
  assert.strictEqual(s.lastString.tension, '竖 52 · 横 50 磅');
  assert.deepStrictEqual(s.timeline.map((l) => l.id), ['l3', 'l2', 'l1']);
  const by = {}; s.reminders.forEach((x) => { by[x.item] = x; });
  assert.deepStrictEqual([by.string.due, by.string.state, by.string.left], ['2026-11-19', 'soon', 2]);
  assert.deepStrictEqual([by.overgrip.due, by.overgrip.state], ['2026-11-24', 'soon']);
  assert.deepStrictEqual([by.grip, s.due], [undefined, 2], '底胶不再提醒（12-29）');
  const noGrip = K.summary(r, logs.filter((l) => l.kind === 'string'), TODAY).reminders;
  assert.deepStrictEqual([noGrip[0].item, noGrip[0].due, noGrip[0].state], ['overgrip', '2026-01-24', 'over'], '没有手胶记录：从购入日期算；已到期的排最前');
  assert.strictEqual(K.summary(Object.assign({}, r, { bought: '' }), [], TODAY).reminders[0].state, 'none');
  assert.strictEqual(K.summary(Object.assign({}, r, { status: 'retired' }), logs, TODAY).reminders.length, 0);
  const due = K.dueTotal([r, { id: 'r2', no: 2, brand: 'head', model: 'Speed', status: 'retired', remind: {} }], logs, TODAY);
  assert.strictEqual(due, 2, '退役的不算');
  assert.strictEqual(K.racketName({ brand: 'other', model: K.OTHER }), '其他');
  assert.strictEqual(K.racketName({ brand: 'head', model: K.OTHER }), 'Head 其他型号');
});

test('云函数：球拍和记录只属于本人；客户端传的 owner 无效；不能把记录挂到别人的球拍上', async () => {
  const env = setup();
  const a1 = ok(await env.call('alice', 'racketSave', { racket: racket(), owner: 'bob', openid: 'bob' }));
  assert.strictEqual(a1.no, 1);
  const doc = env.coll('rackets')[a1.id];
  assert.strictEqual(doc.owner, 'alice'); assert.strictEqual(doc._openid, undefined);
  assert.strictEqual(ok(await env.call('alice', 'racketSave', { racket: racket({ model: 'Clash' }) })).no, 2, '自动编号');
  const b1 = ok(await env.call('bob', 'racketSave', { racket: racket() }));
  assert.strictEqual(b1.no, 1, '每人各自编号');
  const l1 = ok(await env.call('alice', 'racketLogSave', { racketId: a1.id, log: str(), owner: 'bob' })).id;
  assert.strictEqual(env.coll('racket_logs')[l1].owner, 'alice');
  assert.strictEqual(env.coll('racket_logs')[l1].racketId, a1.id);
  // 别人：看不到、改不了、删不掉，也不能把记录挂到 alice 的球拍上
  const bl = ok(await env.call('bob', 'racketList', { owner: 'alice' }));
  assert.deepStrictEqual(bl.rackets.map((r) => r.id), [b1.id]); assert.strictEqual(bl.logs.length, 0);
  const before = JSON.stringify(env.store);
  no(await env.call('bob', 'racketSave', { id: a1.id, racket: racket({ status: 'retired' }) }), /不存在/);
  no(await env.call('bob', 'racketRemove', { id: a1.id }), /不存在/);
  no(await env.call('bob', 'racketLogSave', { racketId: a1.id, log: str() }), /不存在/);
  no(await env.call('bob', 'racketLogSave', { id: l1, racketId: b1.id, log: str() }), /不存在/);
  no(await env.call('bob', 'racketLogRemove', { id: l1 }), /不存在/);
  assert.strictEqual(JSON.stringify(env.store), before);
  no(await env.call('bob', 'data', { op: 'get', coll: 'rackets', where: { owner: 'alice' } }));
  no(await env.call('bob', 'data', { op: 'get', coll: 'racket_logs', where: { owner: 'alice' } }));
  // 本人修改：编辑记录不能换球拍、不能改类型；提醒整体替换（关掉的不残留）
  ok(await env.call('alice', 'racketLogSave', { id: l1, racketId: b1.id, log: str({ mains: 55, crosses: 53 }) }));
  assert.strictEqual(env.coll('racket_logs')[l1].racketId, a1.id);
  assert.strictEqual(env.coll('racket_logs')[l1].mains, 55);
  no(await env.call('alice', 'racketLogSave', { id: l1, log: maint() }), /类型/);
  ok(await env.call('alice', 'racketSave', { id: a1.id, racket: racket({ remind: { grip: 180 } }) }));
  assert.deepStrictEqual(env.coll('rackets')[a1.id].remind, { grip: 180 });
  assert.strictEqual(env.coll('rackets')[a1.id].no, 1, '编号不变');
  // 新版不再传标签和手感：编辑时云端原来的值不动；旧版（2.0.1）照样能存（12-30）
  ok(await env.call('alice', 'racketSave', { id: a1.id, racket: racket({ tags: ['新拍'] }) }));
  ok(await env.call('alice', 'racketLogSave', { id: l1, log: str({ feel: 5, tags: ['耐打'] }) }));
  const bare = (o) => { const x = Object.assign({}, o); delete x.feel; delete x.tags; return x; };
  ok(await env.call('alice', 'racketSave', { id: a1.id, racket: bare(racket({ status: 'spare' })) }));
  ok(await env.call('alice', 'racketLogSave', { id: l1, log: bare(str({ mains: 54 })) }));
  const rk1 = env.coll('rackets')[a1.id], lg1 = env.coll('racket_logs')[l1];
  assert.deepStrictEqual([rk1.status, rk1.tags, lg1.mains, lg1.feel, lg1.tags], ['spare', ['新拍'], 54, 5, ['耐打']]);
  no(await env.call('alice', 'racketSave', { racket: racket({ note: 'x', tags: ['自由文字'] }) }), /选项/);
  no(await env.call('alice', 'racketLogSave', { racketId: a1.id, log: str({ date: '2999-01-01' }) }), /晚于今天/);
});

test('云函数：删除球拍连同记录一起删，别人的不受影响；新用户也能用、只看得到自己的', async () => {
  const env = setup();
  const a1 = ok(await env.call('alice', 'racketSave', { racket: racket() })).id;
  const a2 = ok(await env.call('alice', 'racketSave', { racket: racket({ model: 'Clash' }) })).id;
  const b1 = ok(await env.call('bob', 'racketSave', { racket: racket() })).id;
  ok(await env.call('alice', 'racketLogSave', { racketId: a1, log: str() }));
  ok(await env.call('alice', 'racketLogSave', { racketId: a1, log: maint() }));
  const keep = ok(await env.call('alice', 'racketLogSave', { racketId: a2, log: str() })).id;
  ok(await env.call('bob', 'racketLogSave', { racketId: b1, log: str() }));
  assert.strictEqual(ok(await env.call('alice', 'racketRemove', { id: a1 })).logs, 2);
  const l = ok(await env.call('alice', 'racketList'));
  assert.deepStrictEqual(l.rackets.map((r) => r.id), [a2]); assert.deepStrictEqual(l.logs.map((x) => x.id), [keep]);
  assert.strictEqual(ok(await env.call('alice', 'racketSave', { racket: racket() })).no, 3, '删掉的编号不复用到在用的球拍上');
  ok(await env.call('alice', 'racketLogRemove', { id: keep }));
  for (const x of ok(await env.call('alice', 'racketList')).rackets) ok(await env.call('alice', 'racketRemove', { id: x.id }));
  assert.strictEqual(ok(await env.call('alice', 'racketList')).rackets.length, 0);
  const bl = ok(await env.call('bob', 'racketList'));
  assert.deepStrictEqual([bl.rackets.length, bl.logs.length], [1, 1], '别人的不受影响');
  assert.strictEqual(ok(await env.call('stranger', 'racketList')).rackets.length, 0);
  ok(await env.call('stranger', 'racketSave', { racket: racket() }));
  assert.strictEqual(ok(await env.call('stranger', 'racketList')).rackets.length, 1);
  assert.strictEqual(ok(await env.call('bob', 'racketList')).rackets.length, 1, '别人的不受影响');
});

test('页面：我的球拍各页不能分享，没有文字输入框（费用只能填数字），只经 utils/rackets.js 读写', () => {
  const fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '..');
  for (const p of ['pages/racket/racket', 'pkg-tools/racket-view/racket-view', 'pkg-tools/racket-edit/racket-edit', 'pkg-tools/racket-log/racket-log']) {
    const js = fs.readFileSync(path.join(root, p + '.js'), 'utf8');
    const xml = fs.readFileSync(path.join(root, p + '.wxml'), 'utf8');
    const cfg = JSON.parse(fs.readFileSync(path.join(root, p + '.json'), 'utf8'));
    assert.ok(!/onShareAppMessage|onShareTimeline/.test(js) && /wx\.hideShareMenu\(\)/.test(js), p);
    assert.strictEqual(cfg.enableShareAppMessage, false); assert.strictEqual(cfg.enableShareTimeline, false);
    assert.ok(!/<textarea\b/.test(xml));
    (xml.match(/<input\b[^>]*>/g) || []).forEach((tag) => assert.ok(/type="(digit|number)"/.test(tag), p + ' 只允许数字输入'));
    assert.ok(!/wx\.cloud\.database|setStorageSync/.test(js), p + ' 不写本机存储、不直连数据库');
  }
  const cloud = fs.readFileSync(path.join(root, 'utils/cloud.js'), 'utf8');
  assert.ok(/racketList: 1/.test(cloud), 'racketList 是只读操作');
});

test('球拍示意图 SVG（2026-12-05）：每个系列都画得出、涂装方式和线床密度有效、base64 正确、同一配色只生成一次；上面盖同一画布的光影图（12-28 换成 3D 渲染）', () => {
  const fs = require('fs'), path = require('path');
  const A = require('../utils/racket-art');
  const S = require('../utils/racket-svg');
  const PAINTS = ['solid', 'band', 'split', 'fade', 'throat'];
  for (const b of K.RACKET_BRANDS) {
    for (const m of K.modelsOf(K.RACKET_BRANDS, b.k)) {
      const raw = A.ART[b.k][m] || A.ART[b.k]._;
      assert.ok(PAINTS.indexOf(raw.p) >= 0, `${b.n} ${m} 涂装方式 ${raw.p}`);
      const c = A.artOf(b.k, m);
      const svg = S.svgOf(c);
      assert.ok(/^<svg [^>]*viewBox="0 0 1900 3800"/.test(svg) && svg.endsWith('</svg>'), `${b.k} ${m}`);
      assert.ok(/^[\x20-\x7e]*$/.test(svg), 'SVG 只写 ASCII（base64 是按 ASCII 编的）');
      assert.ok(svg.indexOf(c.f) >= 0 && svg.indexOf(c.g) >= 0, '用上了拍框和手柄的颜色');
      const uri = S.uriOf(c);
      assert.strictEqual(uri, 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
      assert.strictEqual(S.uriOf(Object.assign({}, c)), uri, '同一配色只生成一次');
    }
  }
  // 18×20 比 16×19 多画拍线（竖线是 V、横线是 H 线段）；展台上不垫灰边，拍线只画一遍
  const lines = (svg) => [(svg.split('</g>')[0].match(/M\d+ \d+V\d+/g) || []).length, (svg.split('</g>')[0].split('<g ')[1].match(/M\d+ \d+H\d+/g) || []).length];
  assert.deepStrictEqual(lines(S.svgOf(Object.assign({ d: 1 }, A.artOf('head', 'Prestige')))), [18, 20]);
  assert.deepStrictEqual(lines(S.svgOf(Object.assign({ d: 1 }, A.artOf('head', 'Speed')))), [16, 19]);
  ['a', 'ab', 'abc', 'abcd'].forEach((x) => assert.strictEqual(S.b64(x), Buffer.from(x).toString('base64')));
  // 每种外形都有光影图和影子图，画布同是 1:2；影子只给展台（12-18 用户嫌竖放的影子像重影）
  const xml = fs.readFileSync(path.join(__dirname, '../components/rk-art/rk-art.wxml'), 'utf8');
  assert.ok(/<image wx:if="\{\{laid\}\}" class="rka-img" src="\/images\/rk-\{\{shape\}\}-s\.png" mode="aspectFit" \/>\s*<view class="rka-img" style="background-image:url\(\{\{uri\}\}\)"><\/view>\s*<image class="rka-img" src="\/images\/rk-\{\{light\}\}\.png" mode="aspectFit" \/>/.test(xml), '从下到上：影子、颜色、光影');
  const artCss = fs.readFileSync(path.join(__dirname, '../components/rk-art/rk-art.wxss'), 'utf8'), stageCss = fs.readFileSync(path.join(__dirname, '../pages/racket/racket.wxss'), 'utf8');
  assert.ok(/background-size: contain; background-position: center;/.test(artCss) && !/aspect-ratio\s*:/.test(artCss + stageCss), '方框不是正方形也按比例画，不靠 aspect-ratio（iOS 14 和旧安卓不认，球拍会变形、颜色和光影错开）');
  let kb = 0;
  Object.keys(require('../utils/racket-shape')).forEach((n) => ['', '-t', '-s'].forEach((x) => {
    const png = fs.readFileSync(path.join(__dirname, `../images/rk-${n}${x}.png`));
    assert.strictEqual(png.readUInt32BE(20), png.readUInt32BE(16) * 2, n + x);
    kb += png.length / 1024;
  }));
  assert.ok(kb < 220, '12 张合计 ' + Math.round(kb) + 'KB');
});

test('球拍示意图按型号区分外形（2026-12-05）：拍面 95 / 98 / 100 / 105、拍框薄 / 中 / 厚都有效；归成 4 种外形，拍面越大拍头越大', () => {
  const A = require('../utils/racket-art');
  const S = require('../utils/racket-svg');
  for (const b of K.RACKET_BRANDS) {
    for (const m of K.modelsOf(K.RACKET_BRANDS, b.k)) {
      const raw = A.ART[b.k][m] || A.ART[b.k]._;
      assert.ok(raw.z === undefined || A.SIZES.indexOf(raw.z) >= 0, `${b.n} ${m} 拍面 ${raw.z}`);
      assert.ok(raw.w === undefined || raw.w === 'thin' || raw.w === 'thick', `${b.n} ${m} 拍框 ${raw.w}`);
      const c = A.artOf(b.k, m);
      assert.ok(A.SIZES.indexOf(c.z) >= 0 && ['thin', 'mid', 'thick'].indexOf(c.w) >= 0);
    }
  }
  assert.deepStrictEqual([A.artOf('wilson', 'Six.One').z, A.artOf('wilson', 'Six.One').w], [95, 'thin']);
  assert.deepStrictEqual([A.artOf('babolat', 'Boost').z, A.artOf('babolat', 'Boost').w], [105, 'thick']);
  assert.deepStrictEqual([A.artOf('head', 'Speed').z, A.artOf('head', 'Speed').w], [100, 'mid'], '没写的是 100、中等');
  assert.deepStrictEqual([A.artOf('', '').z, A.artOf('', '').w], [100, 'mid']);
  // 4 种外形：密线床、薄框或小拍面、厚框、标准
  const of = (b, m) => S.shapeOf(A.artOf(b, m));
  assert.deepStrictEqual([of('head', 'Prestige'), of('wilson', 'Blade'), of('wilson', 'Clash'), of('babolat', 'Boost'), of('', '')], ['dense', 'thin', 'mid', 'thick', 'mid']);
  const G = require('../utils/racket-shape');
  assert.deepStrictEqual(Object.keys(G).sort(), ['dense', 'mid', 'thick', 'thin']);
  assert.ok(G.dense.bed.a < G.thin.bed.a && G.thin.bed.a < G.mid.bed.a && G.mid.bed.a < G.thick.bed.a && G.thin.bed.fw < G.mid.bed.fw && G.mid.bed.fw < G.thick.bed.fw);
  Object.keys(G).forEach((n) => assert.ok(/^M[\d LZ]+$/.test(G[n].frame) && /^M[\d LZ]+$/.test(G[n].bridge), n));
  // 形状不同的同一配色是两张图
  const c = A.artOf('head', 'Speed');
  assert.notStrictEqual(S.uriOf(c), S.uriOf(Object.assign({}, c, { z: 105 })));
  assert.notStrictEqual(S.uriOf(c), S.uriOf(Object.assign({}, c, { w: 'thick' })));
});

test('球拍示意图画成本人的样子（2026-12-05）：手柄画手胶、顶上露一圈底胶（底胶换得比手胶晚就整个画底胶），拍线用最近一次穿线的颜色；选中的那次没记颜色用默认画法', () => {
  const A = require('../utils/racket-art');
  const S = require('../utils/racket-svg');
  // 每个颜色选项都有色值
  assert.deepStrictEqual(Object.keys(A.GRIP_HEX).sort(), Object.keys(K.GRIP_COLORS).sort());
  assert.deepStrictEqual(Object.keys(A.STRING_HEX).sort(), Object.keys(K.STRING_COLORS).sort());
  const r = { id: 'r1' };
  const L = (o) => Object.assign({ racketId: 'r1', createdAt: 1 }, o);
  assert.deepStrictEqual(K.lookOf(r, []), { grip: '', under: null, main: '', cross: '' });
  // 手柄：手胶、底胶里最近的一次（同一天按记录先后）；别的维护项目、别的球拍不算
  const logs = [
    L({ kind: 'maint', item: 'overgrip', date: '2026-10-01', color: 'white' }),
    L({ kind: 'maint', item: 'grip', date: '2026-10-20', color: 'black' }),
    L({ kind: 'maint', item: 'damper', date: '2026-11-01', color: 'red' }),
    L({ kind: 'maint', item: 'overgrip', date: '2026-11-05', color: 'pink', racketId: 'r2' }),
    L({ kind: 'string', date: '2026-09-01', main: { brand: 'luxilon', model: '4G' }, cross: null, color: 'gold' }),
    L({ kind: 'string', date: '2026-11-02', main: { brand: 'babolat', model: 'RPM Blast' }, cross: { brand: 'babolat', model: 'VS Touch' }, color: 'black', crossColor: 'natural' }),
  ];
  assert.deepStrictEqual(K.lookOf(r, logs), { grip: 'black', under: null, main: 'black', cross: 'natural' }, '底胶比手胶换得晚：整个手柄画底胶，不画那一圈');
  // 最近一次没记颜色：不拿更早的颜色顶替
  const later = logs.concat([L({ kind: 'maint', item: 'overgrip', date: '2026-11-10' }), L({ kind: 'string', date: '2026-11-11', main: { brand: 'luxilon', model: '4G' }, cross: null })]);
  assert.deepStrictEqual(K.lookOf(r, later), { grip: '', under: 'black', main: '', cross: '' }, '手胶在外面但没记颜色：手柄默认色，顶上照样露底胶');
  // 同一天：后记的算
  const sameDay = [L({ kind: 'maint', item: 'overgrip', date: '2026-11-10', color: 'white', createdAt: 1 }), L({ kind: 'maint', item: 'overgrip', date: '2026-11-10', color: 'blue', createdAt: 2 })];
  assert.strictEqual(K.lookOf(r, sameDay).grip, 'blue');
  // 手胶在底胶外面：同一天两样都换了（不管先记哪个）用手胶的；底胶比手胶晚才用底胶的（真机 2026-12-05：先记手胶红、后记底胶黑）
  const og = (date, color, createdAt) => L({ kind: 'maint', item: 'overgrip', date, color, createdAt });
  const bg = (date, color, createdAt) => L({ kind: 'maint', item: 'grip', date, color, createdAt });
  const gu = (ls) => { const x = K.lookOf(r, ls); return [x.grip, x.under]; };
  assert.deepStrictEqual(gu([og('2026-12-05', 'red', 1), bg('2026-12-05', 'black', 2)]), ['red', 'black']);
  assert.deepStrictEqual(gu([bg('2026-12-05', 'black', 1), og('2026-12-05', 'red', 2)]), ['red', 'black']);
  assert.deepStrictEqual(gu([og('2026-11-01', 'red', 1), bg('2026-12-05', 'black', 2)]), ['black', null], '底胶换得晚：手胶当已经拆了');
  assert.deepStrictEqual(gu([bg('2026-11-01', 'black', 2), og('2026-12-05', 'red', 1)]), ['red', 'black']);
  assert.deepStrictEqual(gu([og('2026-12-05', null, 1), bg('2026-12-05', 'black', 2)]), ['', 'black'], '手胶在外面但没记颜色：手柄默认画法');
  assert.deepStrictEqual(gu([bg('2026-12-05', 'black', 2)]), ['black', null], '只有底胶');
  assert.deepStrictEqual(gu([og('2026-12-05', 'white', 1)]), ['white', ''], '只有手胶：顶上露默认色的底胶');
  // 真机 2026-12-05：同一天手胶蓝，底胶先黄后粉 → 蓝手柄、顶上一圈粉（换底胶也看得出来）
  assert.deepStrictEqual(gu([og('2026-12-05', 'blue', 1), bg('2026-12-05', 'yellow', 2), bg('2026-12-05', 'pink', 3)]), ['blue', 'pink']);
  // 不混穿：横线和竖线同色；混穿没记横线颜色也和竖线同色
  assert.deepStrictEqual(K.lookOf(r, [L({ kind: 'string', date: '2026-11-02', main: {}, cross: null, color: 'yellow', crossColor: 'red' })]), { grip: '', under: null, main: 'yellow', cross: 'yellow' });
  assert.deepStrictEqual(K.lookOf(r, [L({ kind: 'string', date: '2026-11-02', main: {}, cross: {}, color: 'yellow' })]), { grip: '', under: null, main: 'yellow', cross: 'yellow' });
  // 不认识的颜色（数据被改坏）按没记
  assert.deepStrictEqual(K.lookOf(r, [L({ kind: 'maint', item: 'grip', date: '2026-11-02', color: 'rainbow' })]), { grip: '', under: null, main: '', cross: '' });
  // 画出来：手柄、竖线、横线用对应色值；没记的照旧（淡灰拍线、品牌手柄色）
  const base = A.artOf('wilson', 'Blade');
  const c = A.artFor('wilson', 'Blade', { grip: 'pink', main: 'black', cross: 'natural' });
  assert.deepStrictEqual([c.g, c.sm, c.sc], [A.GRIP_HEX.pink, A.STRING_HEX.black, A.STRING_HEX.natural]);
  const svg = S.svgOf(c);
  assert.ok(svg.indexOf(`fill="${A.GRIP_HEX.pink}"`) >= 0 && svg.indexOf(`stroke="${A.STRING_HEX.black}"`) >= 0 && svg.indexOf(`stroke="${A.STRING_HEX.natural}"`) >= 0);
  assert.deepStrictEqual(A.artFor('wilson', 'Blade', null), base);
  assert.deepStrictEqual(A.artFor('wilson', 'Blade', { grip: '', main: '', cross: '' }), base);
  assert.ok(/stroke="#ECECF2"/.test(S.svgOf(base)), '没记颜色：近白的拍线');
  // 白色、本色这类浅色拍线垫一道灰边，不然看不见
  const white = S.svgOf(A.artFor('wilson', 'Blade', { main: 'white', cross: 'white' }));
  assert.ok(/stroke="#70708C" stroke-opacity="0\.55" stroke-width="20"\/><path [^>]*stroke="#FBFBFD"/.test(white));
  assert.notStrictEqual(S.uriOf(c), S.uriOf(base), '颜色不同是两张图');
  // 手柄顶上那圈底胶：记了用底胶色，没记用默认手柄色；和手柄同色、手胶没缠在外面（under: null）都不画
  const band = (look) => A.artFor('wilson', 'Blade', look).gu;
  assert.strictEqual(band({ grip: 'red', under: 'pink' }), A.GRIP_HEX.pink);
  assert.strictEqual(band({ grip: 'red', under: '' }), base.g);
  assert.strictEqual(band({ grip: 'pink', under: 'pink' }), undefined);
  assert.strictEqual(band({ grip: '', under: '' }), undefined, '都没记颜色：和默认画法一样');
  assert.strictEqual(band({ grip: 'pink', under: null }), undefined);
  const banded = A.artFor('wilson', 'Blade', { grip: 'blue', under: 'pink' });
  assert.ok(S.svgOf(banded).indexOf(`fill="${A.GRIP_HEX.pink}"`) >= 0 && (S.svgOf(c).match(new RegExp(`fill="${A.GRIP_HEX.pink}"`, 'g')) || []).length === 2, '没露底胶：顶上那圈和手柄同色');
  assert.notStrictEqual(S.uriOf(banded), S.uriOf(A.artFor('wilson', 'Blade', { grip: 'blue', under: 'yellow' })), '只换底胶也是另一张图');
  // 页面：本人的球拍都按记的颜色画（球拍页、详情、编辑）
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  ['pages/racket/racket.wxml', 'pkg-tools/racket-view/racket-view.wxml', 'pkg-tools/racket-edit/racket-edit.wxml'].forEach((f) => {
    (read(f).match(/<rk-art [\s\S]*?\/>/g) || []).forEach((t) => assert.ok(/look="\{\{[\w.]+\}\}"/.test(t), f + ' ' + t));
  });
  assert.ok(/look: K\.lookOf\(r, logs\)/.test(read('pages/racket/racket.js')) && /look: K\.lookOf\(r, logs\)/.test(read('pkg-tools/racket-view/racket-view.js')));
  assert.ok(/look: K\.lookOf\(r, logs\)/.test(read('pkg-tools/racket-edit/racket-edit.js')));
});

test('记录的颜色（2026-12-05）：只认固定选项；手胶 / 底胶记颜色，别的维护项目清掉；穿线竖线、横线（只在混穿时）；没带字段不写（旧版小程序编辑保留）', () => {
  const T0 = '2026-12-05';
  // 维护
  assert.strictEqual(K.cleanLog(maint({ color: 'white' }), T0).rec.color, 'white');
  assert.strictEqual(K.cleanLog(maint({ item: 'grip', color: 'black' }), T0).rec.color, 'black');
  assert.strictEqual(K.cleanLog(maint({ item: 'damper', color: 'white' }), T0).rec.color, null, '避震器不记颜色');
  assert.strictEqual(K.cleanLog(maint({ color: null }), T0).rec.color, null);
  assert.strictEqual(K.cleanLog(maint({ color: '' }), T0).rec.color, null);
  assert.ok(!('color' in K.cleanLog(maint(), T0).rec), '没带字段不写');
  for (const bad of ['rainbow', 'natural', 1, {}, ['white']]) assert.match(K.cleanLog(maint({ color: bad }), T0).msg, /颜色/, String(bad));
  // 穿线
  const s1 = K.cleanLog(str({ color: 'yellow', crossColor: 'natural' }), T0).rec;
  assert.deepStrictEqual([s1.color, s1.crossColor], ['yellow', null], '不混穿：横线颜色不记');
  const s2 = K.cleanLog(str({ cross: { brand: 'babolat', model: 'VS Touch' }, color: 'gray', crossColor: 'natural' }), T0).rec;
  assert.deepStrictEqual([s2.color, s2.crossColor], ['gray', 'natural']);
  const s3 = K.cleanLog(str(), T0).rec;
  assert.ok(!('color' in s3) && s3.crossColor === null, '没带竖线颜色不写；不混穿横线颜色一律清掉');
  const s4 = K.cleanLog(str({ cross: { brand: 'babolat', model: 'VS Touch' } }), T0).rec;
  assert.ok(!('color' in s4) && !('crossColor' in s4), '混穿没带字段不写（旧版小程序编辑保留原值）');
  assert.strictEqual(K.cleanLog(maint({ item: 'damper' }), T0).rec.color, null, '旧版把手胶改成避震器（不带颜色）：也清掉');
  assert.match(K.cleanLog(str({ color: 'pinkish' }), T0).msg, /颜色/);
  assert.match(K.cleanLog(str({ cross: { brand: 'babolat', model: 'VS Touch' }, crossColor: 'rainbow' }), T0).msg, /颜色/);
  assert.match(K.cleanLog(maint({ color: 'gold' }), T0).msg, /颜色/, '金色只是球线的颜色');
  // 使用记录不带颜色
  assert.ok(!('color' in K.cleanLog(play({ color: 'white' }), T0).rec));
  // 文字
  assert.strictEqual(K.colorText({ kind: 'maint', item: 'overgrip', color: 'white' }), '白色');
  assert.strictEqual(K.colorText({ kind: 'string', color: 'yellow' }), '黄色');
  assert.strictEqual(K.colorText({ kind: 'string', cross: {}, color: 'gray', crossColor: 'natural' }), '竖 银灰 · 横 本色');
  assert.strictEqual(K.colorText({ kind: 'string', cross: {}, color: 'gray', crossColor: 'gray' }), '银灰');
  assert.strictEqual(K.colorText({ kind: 'string' }), '');
  // 留着的旧数据也不显示：避震器带颜色、不混穿带横线颜色
  assert.strictEqual(K.colorText({ kind: 'maint', item: 'damper', color: 'white' }), '');
  assert.strictEqual(K.colorText({ kind: 'maint', item: 'grip', color: 'white' }), '白色');
  assert.strictEqual(K.colorText({ kind: 'string', cross: null, color: 'gray', crossColor: 'natural' }), '银灰');
});

test('云函数：记录的颜色存取；旧版小程序编辑（不带颜色）保留原值，新版选「不记」清掉；不认识的颜色拒绝', async () => {
  const env = setup();
  const a = ok(await env.call('alice', 'racketSave', { racket: racket() })).id;
  const gid = ok(await env.call('alice', 'racketLogSave', { racketId: a, log: maint({ color: 'white' }) })).id;
  const sid = ok(await env.call('alice', 'racketLogSave', { racketId: a, log: str({ cross: { brand: 'babolat', model: 'VS Touch' }, color: 'black', crossColor: 'natural' }) })).id;
  const l = ok(await env.call('alice', 'racketList')).logs;
  const g = l.find((x) => x.id === gid), s = l.find((x) => x.id === sid);
  assert.deepStrictEqual([g.color, s.color, s.crossColor], ['white', 'black', 'natural']);
  assert.deepStrictEqual(K.lookOf({ id: a }, l), { grip: 'white', under: '', main: 'black', cross: 'natural' });
  // 旧版小程序编辑：不带颜色字段，原值保留
  ok(await env.call('alice', 'racketLogSave', { id: gid, log: maint({ cost: 20 }) }));
  ok(await env.call('alice', 'racketLogSave', { id: sid, log: str({ cross: { brand: 'babolat', model: 'VS Touch' }, mains: 53 }) }));
  assert.deepStrictEqual([env.coll('racket_logs')[gid].color, env.coll('racket_logs')[gid].cost], ['white', 20]);
  assert.deepStrictEqual([env.coll('racket_logs')[sid].color, env.coll('racket_logs')[sid].crossColor, env.coll('racket_logs')[sid].mains], ['black', 'natural', 53]);
  // 新版选「不记」：清掉；改成不混穿：横线颜色清掉
  ok(await env.call('alice', 'racketLogSave', { id: gid, log: maint({ color: null }) }));
  ok(await env.call('alice', 'racketLogSave', { id: sid, log: str({ color: 'yellow', crossColor: null }) }));
  assert.deepStrictEqual([env.coll('racket_logs')[gid].color, env.coll('racket_logs')[sid].color, env.coll('racket_logs')[sid].crossColor], [null, 'yellow', null]);
  const l2 = ok(await env.call('alice', 'racketList')).logs;
  assert.deepStrictEqual([l2.find((x) => x.id === gid).color, l2.find((x) => x.id === sid).crossColor], ['', ''], '没记的下发空字符串');
  // 不认识的颜色、别人的记录
  no(await env.call('alice', 'racketLogSave', { racketId: a, log: maint({ color: 'rainbow' }) }), /颜色/);
  no(await env.call('bob', 'racketLogSave', { id: gid, log: maint({ color: 'black' }) }), /不存在/);
  assert.strictEqual(env.coll('racket_logs')[gid].color, null);
});

test('页面：记录穿线 / 维护可以选颜色（固定选项，再点一次取消）；新记穿线带上上一次的颜色，新记手胶带上上一次手胶的颜色；时间线写颜色', () => {
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const xml = read('pkg-tools/racket-log/racket-log.wxml'), js = read('pkg-tools/racket-log/racket-log.js');
  assert.ok(/wx:for="\{\{sColors\}\}"[^>]*data-f="scolor"/.test(xml) && /wx:for="\{\{sColors\}\}"[^>]*data-f="ccolor"/.test(xml) && /wx:for="\{\{gColors\}\}"[^>]*data-f="gcolor"/.test(xml));
  assert.ok(/<block wx:if="\{\{colorItems\[mitem\]\}\}">/.test(xml), '只有手胶、底胶显示颜色');
  assert.ok(/this\.data\[f\] === k \? '' : k/.test(js), '再点一次取消');
  assert.ok(/color: d\.scolor \|\| null, crossColor: d\.hybrid \? d\.ccolor \|\| null : null/.test(js), '新版总是带上颜色字段（没选是 null）');
  assert.ok(/scolor: K\.STRING_COLORS\[prev\.color\]/.test(js) && /patch\.gcolor = prev && K\.GRIP_COLORS\[prev\.color\]/.test(js));
  assert.ok(!/<input\b(?![^>]*type="digit")/.test(xml), '颜色不加文字输入');
  // 颜色只画圆点，选中的名字写在旁边；先选项目，日期和费用在后面；横线不同用开关（2026-12-27）
  assert.ok(/\{\{scolor \? sNames\[scolor\] : '选填'\}\}/.test(xml) && /\{\{gcolor \? gNames\[gcolor\] : '选填'\}\}/.test(xml));
  assert.ok(xml.indexOf('维护项目</view>') < xml.indexOf('>日期<') && /<switch [^>]*checked="\{\{hybrid\}\}"[^>]*bindchange="toggleHybrid"/.test(xml));
  // 页面上跑一遍：选、取消、带上上一次的颜色
  const pg = {};
  global.Page = (o) => Object.assign(pg, o);
  const sw = (k) => ({ currentTarget: { dataset: { f: 'scolor', k } } });
  delete require.cache[require.resolve('../pkg-tools/racket-log/racket-log.js')];
  const saved = global.wx;
  global.wx = Object.assign({}, saved || {}, { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {} });
  try {
    require('../pkg-tools/racket-log/racket-log.js');
    pg.data = JSON.parse(JSON.stringify(pg.data));
    pg.setData = function (o) { Object.keys(o).forEach((k) => { this.data[k] = o[k]; }); };
    Object.assign(pg.data, { kind: 'string', racketId: 'r1', id: '', today: '2026-12-05', date: '2026-12-05', main: { bi: 0, models: ['ALU Power'], mi: 0 } });
    pg.toggleHybrid({ detail: { value: true } });
    assert.strictEqual(pg.data.hybrid, true);
    pg.toggleHybrid({ detail: { value: false } });
    assert.strictEqual(pg.data.hybrid, false);
    pg.setColor(sw('yellow'));
    assert.strictEqual(pg.data.scolor, 'yellow');
    pg.setColor(sw('yellow'));
    assert.strictEqual(pg.data.scolor, '', '再点一次取消');
    pg.setColor(sw('gold'));
    const b = pg.build();
    assert.ok(b.ok, JSON.stringify(b));
    assert.deepStrictEqual([b.rec.color, b.rec.crossColor], ['gold', null]);
    // 新记手胶：带上这支拍上一次手胶的颜色；底胶没记过就空着
    pg.logs = [{ racketId: 'r1', kind: 'maint', item: 'overgrip', date: '2026-11-01', color: 'pink' }, { racketId: 'r2', kind: 'maint', item: 'overgrip', date: '2026-11-20', color: 'black' }];
    Object.assign(pg.data, { kind: 'maint', mitem: '' });
    pg.setItem({ currentTarget: { dataset: { k: 'overgrip' } } });
    assert.strictEqual(pg.data.gcolor, 'pink');
    pg.setItem({ currentTarget: { dataset: { k: 'grip' } } });
    assert.strictEqual(pg.data.gcolor, '');
    pg.setItem({ currentTarget: { dataset: { k: 'damper' } } });
    assert.strictEqual(pg.build().rec.color, null, '避震器不记颜色');
  } finally { global.wx = saved; delete global.Page; }
  // 时间线：手胶写颜色，穿线写在磅数后面
  const v = read('pkg-tools/racket-view/racket-view.js');
  assert.ok(/sub: K\.colorText\(l\)/.test(v) && /\[K\.tensionText\(l\), K\.colorText\(l\)\]\.filter\(Boolean\)\.join\(' · '\)/.test(v));
});

test('记录穿线没有手感和标签，维护只有手胶 / 底胶 / 其他维护，提醒只有穿线 / 手胶，球拍没有备注标签（12-29 用户要求）；时间线也不显示旧的手感和标签（12-30）', async () => {
  const fs = require('fs'), path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(!/手感|class="star|tagOpts/.test(read('pkg-tools/racket-log/racket-log.wxml')));
  const API = require('../utils/rackets'), peek = API.peekList, saved = global.wx, file = require.resolve('../pkg-tools/racket-log/racket-log.js');
  const logs = [
    Object.assign(str({ feel: 4, tags: ['耐打', '断线了'] }), { id: 's1', racketId: 'r1' }),
    { id: 'm1', racketId: 'r1', kind: 'maint', item: 'damper', date: '2026-11-01', cost: 30 },
  ];
  const open = (q) => {
    let pg;
    global.Page = (o) => { pg = o; };
    global.wx = { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {} };
    API.peekList = () => ({ rackets: [Object.assign({ id: 'r1', no: 1 }, racket())], logs });
    delete require.cache[file];
    require(file);
    pg.data = JSON.parse(JSON.stringify(pg.data));
    pg.setData = function (o) { Object.assign(this.data, o); };
    pg.onLoad(q);
    return pg;
  };
  try {
    const names = (p) => p.data.items.map((x) => x.n);
    const s = open({ id: 's1' }).build();
    assert.deepStrictEqual([s.ok, 'feel' in s.rec, 'tags' in s.rec], [true, false, false], '改旧的穿线：不带手感和标签，云端保留原值');
    assert.ok(!/feel|tags|★/.test(['racket-view/racket-view.js', 'racket-view/racket-view.wxml', 'racket-view/racket-view.wxss', 'racket-edit/racket-edit.js'].map((f) => read('pkg-tools/' + f)).join('')), '页面上的代码删干净');
    const n = open({ racket: 'r1', kind: 'string' }).build();
    assert.deepStrictEqual([n.ok, 'feel' in n.rec, 'tags' in n.rec], [true, false, false], '新记的也不带');
    const m = open({ id: 'm1' }), mr = m.build();
    assert.deepStrictEqual([names(m), m.data.mitem, mr.ok, mr.rec.item], [['手胶', '底胶', '其他维护', '避震器'], 'damper', true, 'damper'], '改旧的避震器：照样列出来');
    assert.deepStrictEqual(names(open({ racket: 'r1', kind: 'maint' })), ['手胶', '底胶', '其他维护']);
  } finally { API.peekList = peek; global.wx = saved; delete global.Page; delete require.cache[file]; }
  // 提醒：以前给避震器、护线管设过的不再提醒，设置也不动；云端照样认（旧版小程序还能存）
  const r = Object.assign({ id: 'r1', no: 1 }, racket({ remind: { overgrip: 14, damper: 30, grommet: 30 } }));
  const sum = K.summary(r, [], TODAY);
  assert.deepStrictEqual([sum.reminders.map((x) => x.item), sum.due], [['overgrip'], 1]);
  assert.ok(K.cleanRacket(racket({ remind: { damper: 30 } }), TODAY).ok);
  // 编辑球拍：没有备注标签和说明小字；以前选过的备注、设过的底胶提醒保存时原样带回
  assert.ok(!/备注|示意图|tagOpts/.test(read('pkg-tools/racket-edit/racket-edit.wxml')) && !/r\.tags/.test(read('pkg-tools/racket-view/racket-view.wxml') + read('pages/racket/racket.js')));
  const ef = require.resolve('../pkg-tools/racket-edit/racket-edit.js'), saveR = API.saveRacket;
  let sent = null, ep;
  try {
    global.Page = (o) => { ep = o; };
    global.wx = { hideShareMenu() {}, setNavigationBarTitle() {}, showToast() {}, navigateBack() {} };
    API.peekList = () => ({ rackets: [Object.assign({ id: 'r1', no: 1 }, racket({ tags: ['新拍', '训练用'], remind: { string: 90, grip: 180 } }))], logs: [] });
    API.saveRacket = async (id, rec) => { sent = rec; return id; };
    delete require.cache[ef];
    require(ef);
    ep.data = JSON.parse(JSON.stringify(ep.data));
    ep.setData = function (o) { Object.assign(this.data, o); };
    ep.onLoad({ id: 'r1' });
    assert.deepStrictEqual(ep.data.reminds.map((x) => x.label), ['穿线', '手胶']);
    await ep.save();
    assert.deepStrictEqual(['tags' in sent, sent.remind], [false, { string: 90, grip: 180 }]);
    await new Promise((done) => setTimeout(done, 520)); // 等保存后返回的定时器跑完，再还原 wx
  } finally { API.peekList = peek; API.saveRacket = saveR; global.wx = saved; delete global.Page; delete require.cache[ef]; }
});

test('球拍示意图：每个品牌、每个系列都有配色，「其他」用品牌默认配色，没选品牌用主题色；不再有照片上传', async () => {
  const A = require('../utils/racket-art');
  const hex = /^#[0-9A-F]{6}$/i;
  for (const b of K.RACKET_BRANDS) {
    assert.ok(A.ART[b.k] && A.ART[b.k]._, b.k + ' 缺默认配色');
    for (const m of b.models) assert.ok(A.ART[b.k][m], `${b.n} ${m} 缺配色`);
    for (const m of K.modelsOf(K.RACKET_BRANDS, b.k)) { const c = A.artOf(b.k, m); assert.ok(hex.test(c.f) && hex.test(c.a) && hex.test(c.g), `${b.k} ${m}`); }
    assert.deepStrictEqual(A.artOf(b.k, K.OTHER), A.artOf(b.k, '没有的型号'));
  }
  assert.strictEqual(A.artOf('', '').f, '#8484B6');
  // 云端：球拍照片接口已删除；以前版本留下的照片字段不下发，删除球拍时一起删文件
  const env = setup();
  const a = ok(await env.call('alice', 'racketSave', { racket: racket() })).id;
  no(await env.call('alice', 'racketPhoto', { racketId: a, fileID: 'cloud://env1.x/avatars/alice/x.jpg' }), /未知操作/);
  Object.assign(env.coll('rackets')[a], { photo: 'cloud://env1.x/racket-photos/alice/old.jpg', photoState: 'ok', photoRequest: 'r', photoTrace: 't' });
  const r = ok(await env.call('alice', 'racketList')).rackets[0];
  assert.ok(!/photo/i.test(Object.keys(r).join(',')), '不下发照片字段');
  ok(await env.call('alice', 'racketRemove', { id: a }));
  assert.ok(env.deletedFiles.includes('cloud://env1.x/racket-photos/alice/old.jpg'));
  // 以前版本提交的球拍照片检测晚到：不处理、不报错
  env.put('avatar_checks', { _id: 'old-trace', kind: 'racket', uid: 'alice', racketId: a, request: 'r', fileID: 'x', status: 'checking', at: Date.now() });
  assert.strictEqual(await env.push({ trace_id: 'old-trace', result: { suggest: 'pass' } }), 'success');
  assert.strictEqual(env.coll('avatar_checks')['old-trace'].status, 'checking');
});

/* ---------- 按实际打球时长换线 ---------- */
const play = (o) => Object.assign({ kind: 'play', date: '2026-11-10', minutes: 90 }, o || {});

test('使用记录校验：只存日期 + 整数分钟（1～600），字符串、小数、0、超范围、未来日期都拒绝；多余字段丢掉', () => {
  const r = K.cleanLog(play({ note: '自由文字', cost: 30, racketId: 'x', owner: 'bob', photo: 'x.jpg' }), TODAY);
  assert.ok(r.ok);
  assert.deepStrictEqual(r.rec, { kind: 'play', date: '2026-11-10', minutes: 90 });
  assert.ok(K.cleanLog(play({ minutes: 1 }), TODAY).ok);
  assert.ok(K.cleanLog(play({ minutes: 600 }), TODAY).ok);
  for (const m of [0, -30, 601, 90.5, '90', '', null, undefined, NaN, Infinity, [90], { v: 90 }, true]) {
    assert.ok(!K.cleanLog(play({ minutes: m }), TODAY).ok, '应拒绝 ' + JSON.stringify(m));
  }
  assert.ok(!K.cleanLog(play({ date: '2026-11-18' }), TODAY).ok, '不能晚于今天');
  assert.ok(!K.cleanLog(play({ date: '2026-02-30' }), TODAY).ok);
  // 换线时长提醒：只能选固定值，默认关闭；没带字段（旧版小程序）不写
  assert.strictEqual(K.cleanRacket(racket({ hours: 20 }), TODAY).rec.hours, 20);
  assert.strictEqual(K.cleanRacket(racket({ hours: 0 }), TODAY).rec.hours, 0);
  assert.ok(!('hours' in K.cleanRacket(racket(), TODAY).rec));
  for (const h of [12, -10, '20', null, 20.5]) assert.ok(!K.cleanRacket(racket({ hours: h }), TODAY).ok, JSON.stringify(h));
});

test('已打时长：从最近一次穿线的日期算起（当天算新线），旧记录保留不累计；同日多次穿线、补录只看日期；没有穿线算全部', () => {
  const r = { id: 'r1', no: 1, brand: 'wilson', model: 'Blade', bought: '2026-01-10', status: 'active', remind: {}, hours: 20 };
  const s1 = { id: 's1', racketId: 'r1', kind: 'string', date: '2026-10-01', main: { brand: 'luxilon', model: '4G' }, cross: null, mains: 52, crosses: 52, createdAt: 1 };
  const s2 = Object.assign({}, s1, { id: 's2', date: '2026-11-01', createdAt: 2 });
  const p = (id, date, minutes, createdAt) => ({ id, racketId: 'r1', kind: 'play', date, minutes, createdAt: createdAt || 0 });
  const logs = [s1, s2, p('a', '2026-10-05', 120), p('b', '2026-10-31', 60), p('c', '2026-11-01', 90), p('d', '2026-11-05', 120), p('x', '2026-11-06', 300)];
  logs[logs.length - 1].racketId = 'r2'; // 别的球拍不算
  let s = K.summary(r, logs, TODAY);
  assert.deepStrictEqual([s.play.since, s.play.minutes, s.play.hours, s.play.sessions, s.play.target], ['2026-11-01', 210, '3.5', 2, 20], '穿线当天（11-01）的 90 分钟算新线');
  assert.deepStrictEqual(s.plays.map((l) => l.id), ['d', 'c', 'b', 'a'], '旧球线的使用记录保留');
  assert.deepStrictEqual([s.play.state, s.play.text, s.play.pct], ['ok', '还差 16.5 小时', 18]);
  assert.ok(s.timeline.every((l) => l.kind !== 'play'), '时间线只有穿线 / 维护');
  assert.deepStrictEqual([s.stringCount, s.maintCount], [2, 0], '使用记录不算维护次数');
  // 记一条新穿线：新球线从零累计，旧记录还在
  const s3 = Object.assign({}, s1, { id: 's3', date: '2026-11-10', createdAt: 3 });
  s = K.summary(r, logs.concat(s3), TODAY);
  assert.deepStrictEqual([s.play.since, s.play.minutes, s.play.sessions, s.plays.length], ['2026-11-10', 0, 0, 4]);
  // 同一天又记了一次穿线：还是这一天，结果和录入顺序无关
  const s4 = Object.assign({}, s1, { id: 's4', date: '2026-11-10', createdAt: 0 });
  const t1 = K.summary(r, logs.concat(s3, s4, p('e', '2026-11-10', 45)), TODAY).play;
  const t2 = K.summary(r, [p('e', '2026-11-10', 45), s4, s3].concat(logs.slice().reverse()), TODAY).play;
  assert.deepStrictEqual([t1.since, t1.minutes], ['2026-11-10', 45]);
  assert.deepStrictEqual(t1, t2, '只看日期，和录入顺序无关');
  // 补录：更早的使用记录归到当时的球线；补录一条更早的穿线不会把这次清零
  s = K.summary(r, logs.concat(p('f', '2026-10-20', 600)), TODAY);
  assert.strictEqual(s.play.minutes, 210);
  s = K.summary(r, logs.concat(Object.assign({}, s1, { id: 's0', date: '2026-09-01', createdAt: 9 })), TODAY);
  assert.deepStrictEqual([s.play.since, s.play.minutes], ['2026-11-01', 210]);
  // 补录一条更晚的使用记录，日期在这次穿线之后就算进来
  s = K.summary(r, logs.concat(p('g', '2026-11-16', 30, 99)), TODAY);
  assert.strictEqual(s.play.minutes, 240);
  // 没有穿线记录：全部使用记录都算
  s = K.summary(r, logs.filter((l) => l.kind === 'play'), TODAY);
  assert.deepStrictEqual([s.play.since, s.play.minutes], ['', 390]);
  // 文字
  assert.deepStrictEqual([K.hoursText(0), K.hoursText(90), K.hoursText(100), K.hoursText(1200)], ['0', '1.5', '1.7', '20']);
  assert.deepStrictEqual([K.minutesText(45), K.minutesText(60), K.minutesText(135)], ['45 分钟', '1 小时', '2 小时 15 分钟']);
});

test('换线提醒：时长和天数合成同一条「穿线」，两个都到了只算一次；没设时长（旧球拍）照旧；退役不提醒', () => {
  const base = { id: 'r1', no: 1, brand: 'wilson', model: 'Blade', bought: '2026-01-10', status: 'active', remind: { string: 30 } };
  const str1 = { id: 's1', racketId: 'r1', kind: 'string', date: '2026-10-01', main: { brand: 'luxilon', model: '4G' }, cross: null, mains: 52, crosses: 52 };
  const p = (id, minutes) => ({ id, racketId: 'r1', kind: 'play', date: '2026-10-10', minutes });
  const stringRm = (s) => s.reminders.filter((x) => x.item === 'string');
  // 旧球拍（没有 hours）：只有按天的提醒，和以前一样
  let s = K.summary(base, [str1, p('a', 600), p('b', 600)], TODAY);
  assert.strictEqual(stringRm(s).length, 1);
  assert.deepStrictEqual([stringRm(s)[0].state, stringRm(s)[0].text, stringRm(s)[0].hours], ['over', '已超过 17 天', undefined]);
  assert.strictEqual(s.play.state, '', '没设目标就没有时长状态');
  // 两个条件都到了：仍然只有一条，due 只算 1
  s = K.summary(Object.assign({}, base, { hours: 20 }), [str1, p('a', 600), p('b', 600)], TODAY);
  assert.strictEqual(stringRm(s).length, 1);
  assert.strictEqual(s.due, 1);
  assert.deepStrictEqual([stringRm(s)[0].state, stringRm(s)[0].hours, stringRm(s)[0].played], ['over', 20, '20']);
  // 天数没到、时长到了：显示时长
  const fresh = Object.assign({}, str1, { date: '2026-11-15' });
  const p2 = (id, minutes) => ({ id, racketId: 'r1', kind: 'play', date: '2026-11-16', minutes });
  s = K.summary(Object.assign({}, base, { hours: 10 }), [fresh, p2('a', 600), p2('b', 30)], TODAY);
  assert.deepStrictEqual([stringRm(s)[0].state, stringRm(s)[0].text, s.due], ['over', '已超过 0.5 小时', 1]);
  // 打满 80%：快到了
  s = K.summary(Object.assign({}, base, { hours: 10 }), [fresh, p2('a', 480)], TODAY);
  assert.deepStrictEqual([stringRm(s)[0].state, stringRm(s)[0].text], ['soon', '还差 2 小时']);
  // 只设时长、不按天：也是一条「穿线」
  s = K.summary(Object.assign({}, base, { remind: {}, hours: 10 }), [fresh, p2('a', 600)], TODAY);
  assert.deepStrictEqual([stringRm(s).length, stringRm(s)[0].state, stringRm(s)[0].text, stringRm(s)[0].everyText, s.due], [1, 'over', '刚好打满', '满 10 小时', 1]);
  // 时长关闭（0）：不出现时长提醒
  s = K.summary(Object.assign({}, base, { remind: {}, hours: 0 }), [fresh, p2('a', 600)], TODAY);
  assert.deepStrictEqual([s.reminders.length, s.due], [0, 0]);
  // 退役：不提醒，但时长照常统计
  s = K.summary(Object.assign({}, base, { hours: 10, status: 'retired' }), [fresh, p2('a', 600)], TODAY);
  assert.deepStrictEqual([s.reminders.length, s.play.minutes, s.play.state], [0, 600, '']);
  // tab 小红点（dueTotal）同样只算一次
  const due = K.dueTotal([Object.assign({}, base, { hours: 20 })], [str1, p('a', 600), p('b', 600)], TODAY);
  assert.strictEqual(due, 1);
});

test('云函数：使用记录只属于本人；分钟数严格校验；编辑不能换类型；旧版小程序编辑球拍不清掉时长提醒；删除球拍一起删', async () => {
  const env = setup();
  const a = ok(await env.call('alice', 'racketSave', { racket: racket({ hours: 20 }) })).id;
  const b = ok(await env.call('bob', 'racketSave', { racket: racket() })).id;
  assert.strictEqual(env.coll('rackets')[a].hours, 20);
  assert.strictEqual(env.coll('rackets')[b].hours, undefined, '没带字段就不写');
  const pid = ok(await env.call('alice', 'racketLogSave', { racketId: a, log: play({ note: 'x', owner: 'bob' }) })).id;
  const doc = env.coll('racket_logs')[pid];
  assert.deepStrictEqual([doc.owner, doc.racketId, doc.kind, doc.minutes, doc.note, doc._openid], ['alice', a, 'play', 90, undefined, undefined]);
  for (const m of ['90', 0, 601, 1.5, null]) no(await env.call('alice', 'racketLogSave', { racketId: a, log: play({ minutes: m }) }), /分钟/);
  // 别人：看不到、改不了、删不掉、不能挂到 alice 的球拍上
  const before = JSON.stringify(env.store);
  no(await env.call('bob', 'racketLogSave', { racketId: a, log: play() }), /不存在/);
  no(await env.call('bob', 'racketLogSave', { id: pid, racketId: b, log: play({ minutes: 5 }) }), /不存在/);
  no(await env.call('bob', 'racketLogRemove', { id: pid }), /不存在/);
  assert.strictEqual(JSON.stringify(env.store), before);
  const bl = ok(await env.call('bob', 'racketList'));
  assert.ok(!bl.logs.some((l) => l.id === pid));
  no(await env.call('bob', 'data', { op: 'get', coll: 'racket_logs', where: { kind: 'play' } }));
  no(await env.call('stranger', 'racketLogSave', { racketId: a, log: play() })); // 别人的球拍按「不存在」拒绝
  // 本人：列表带 minutes / hours；编辑只改日期和分钟，不能换球拍、不能改成穿线
  const al = ok(await env.call('alice', 'racketList'));
  assert.deepStrictEqual([al.rackets[0].hours, al.logs[0].minutes, al.logs[0].kind], [20, 90, 'play']);
  ok(await env.call('alice', 'racketLogSave', { id: pid, racketId: b, log: play({ date: '2026-11-12', minutes: 75 }) }));
  assert.deepStrictEqual([env.coll('racket_logs')[pid].racketId, env.coll('racket_logs')[pid].date, env.coll('racket_logs')[pid].minutes], [a, '2026-11-12', 75]);
  no(await env.call('alice', 'racketLogSave', { id: pid, log: str() }), /类型/);
  const sid = ok(await env.call('alice', 'racketLogSave', { racketId: a, log: str() })).id;
  no(await env.call('alice', 'racketLogSave', { id: sid, log: play() }), /类型/);
  // 旧版小程序编辑球拍（不带 hours）：保留；新版带 0：关闭
  ok(await env.call('alice', 'racketSave', { id: a, racket: racket({ status: 'spare' }) }));
  assert.deepStrictEqual([env.coll('rackets')[a].hours, env.coll('rackets')[a].status], [20, 'spare']);
  ok(await env.call('alice', 'racketSave', { id: a, racket: racket({ hours: 0 }) }));
  assert.strictEqual(env.coll('rackets')[a].hours, 0);
  no(await env.call('alice', 'racketSave', { id: a, racket: racket({ hours: 33 }) }), /时长/);
  // 删除：逐条、删除球拍
  const p2 = ok(await env.call('alice', 'racketLogSave', { racketId: a, log: play() })).id;
  ok(await env.call('alice', 'racketLogRemove', { id: p2 }));
  assert.ok(!env.coll('racket_logs')[p2]);
  const a2 = ok(await env.call('alice', 'racketSave', { racket: racket() })).id;
  const p3 = ok(await env.call('alice', 'racketLogSave', { racketId: a2, log: play() })).id;
  ok(await env.call('alice', 'racketRemove', { id: a }));
  assert.ok(!env.coll('racket_logs')[pid] && env.coll('racket_logs')[p3], '删除球拍只删它自己的使用记录');
  const bp = ok(await env.call('bob', 'racketLogSave', { racketId: b, log: play() })).id;
  ok(await env.call('alice', 'racketRemove', { id: a2 }));
  assert.ok(!env.coll('racket_logs')[p3]);
  assert.ok(env.coll('racket_logs')[bp], '别人的不受影响');
});

test('页面：球拍详情可以记 / 改 / 删使用记录（只经 utils/rackets.js），编辑页有时长提醒且默认关闭', () => {
  const fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '..');
  const vjs = fs.readFileSync(path.join(root, 'pkg-tools/racket-view/racket-view.js'), 'utf8');
  const vxml = fs.readFileSync(path.join(root, 'pkg-tools/racket-view/racket-view.wxml'), 'utf8');
  for (const fn of ['playAdd', 'playOpen', 'playSave', 'playRemove']) assert.ok(new RegExp(`bindtap="${fn}"`).test(vxml), fn);
  assert.ok(/API\.saveLog\(/.test(vjs) && /API\.removeLog\(/.test(vjs) && /kind: 'play'/.test(vjs));
  assert.ok(/<input\b[^>]*type="number"[^>]*bindinput="playMinutes"/.test(vxml), '分钟数只能填数字');
  const ejs = fs.readFileSync(path.join(root, 'pkg-tools/racket-edit/racket-edit.js'), 'utf8');
  assert.ok(/hours: 0 \}\); return;/.test(ejs), '新球拍默认关闭');
  assert.ok(/hours: K\.REMIND_HOURS\[d\.hi\]/.test(ejs), '保存时总是带上 hours（0 = 关闭）');
  assert.strictEqual(K.REMIND_HOURS[0], 0);
});

test('球拍表单的选填项（2026-12-08）：费用写「选填」，没填时不显示「元」；购入日期也写「选填」，不写「可不填」', () => {
  const fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '..');
  const log = fs.readFileSync(path.join(root, 'pkg-tools/racket-log/racket-log.wxml'), 'utf8');
  const edit = fs.readFileSync(path.join(root, 'pkg-tools/racket-edit/racket-edit.wxml'), 'utf8');
  assert.ok(/placeholder="选填"[^>]*value="\{\{cost\}\}"/.test(log) && /<text class="arrow \{\{cost \? '' : 'unit-off'\}\}">元<\/text>/.test(log));
  assert.ok(/\.unit-off \{ visibility: hidden; \}/.test(fs.readFileSync(path.join(root, 'pkg-tools/racket-log/racket-log.wxss'), 'utf8')), '「元」占着位置，输入时不跳');
  assert.ok(!/可不填/.test(log + edit) && /bought \|\| '选填'/.test(edit));
});

test('底部 tab：「球拍」和「我的」的下标与红点 / 数字设置一致，最多 5 个', () => {
  const fs = require('fs'), path = require('path'), root = path.resolve(__dirname, '..');
  const tabs = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).tabBar.list.map((t) => t.pagePath);
  assert.ok(tabs.length <= 5);
  const src = fs.readFileSync(path.join(root, 'utils/rackets.js'), 'utf8');
  assert.strictEqual(tabs[Number(/const RACKET_TAB = (\d+)/.exec(src)[1])], 'pages/racket/racket');
  assert.strictEqual(tabs[4], 'pages/me/me'); // 「我的」tab 没有小红点了（加入申请 12-17 删掉了）
  for (const t of tabs) {
    const icon = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).tabBar.list.find((x) => x.pagePath === t);
    assert.ok(fs.existsSync(path.join(root, icon.iconPath)) && fs.existsSync(path.join(root, icon.selectedIconPath)), t);
  }
});

/* ---------- 列表页先显示、后更正：本机存一份上次的球拍列表 ---------- */
function rackKit(opts) {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const { createRequire } = require('module');
  const o = opts || {};
  const store = Object.assign({}, o.store || {});
  const sets = [];
  const toasts = [];
  const wx = {
    getStorageSync: (k) => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); },
    setStorage: (x) => { sets.push(x.key); store[x.key] = JSON.parse(JSON.stringify(x.data)); if (x.success) x.success(); },
    removeStorageSync: (k) => { delete store[k]; },
    showToast: (t) => toasts.push(t.title), hideShareMenu() {}, setTabBarBadge() {}, removeTabBarBadge() {}, setNavigationBarTitle() {},
  };
  const state = { epoch: 0, peek: undefined, reply: null, fail: null, onCall: null };
  const cloud = {
    cached: async () => { if (state.onCall) state.onCall(); if (state.fail) throw state.fail; return JSON.parse(JSON.stringify(state.reply)); },
    peek: () => state.peek, call: async () => ({ ok: true }),
  };
  const memo = { epoch: () => state.epoch, invalidate() { state.epoch++; } };
  const ROOT = path.resolve(__dirname, '..');
  const load = (file, deps) => {
    const filename = path.join(ROOT, file);
    const mod = { exports: {} };
    let def;
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      require: (id) => (deps[id] !== undefined ? deps[id] : createRequire(filename)(id)), module: mod, exports: mod.exports,
      wx, console, setTimeout: () => 0, clearTimeout() {}, Page: (d) => { def = d; }, getCurrentPages: () => [],
    });
    return def || mod.exports;
  };
  const API = load('utils/rackets.js', { './cloud': cloud, './memo': memo });
  const page = (file) => {
    const def = load(file || 'pages/racket/racket.js', { '../../utils/rackets': API, '../../utils/memo': memo });
    return Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(x) { (this.sets = this.sets || []).push(x); Object.assign(this.data, x); } });
  };
  return { API, store, sets, toasts, state, page };
}
const R1 = { id: 'r1', no: 1, brand: 'wilson', model: 'Blade', status: 'active', remind: {} };
const R2 = { id: 'r2', no: 2, brand: 'wilson', model: 'Blade', status: 'active', remind: {} };
const tickR = () => new Promise((r) => setImmediate(r));
const plainR = (x) => JSON.parse(JSON.stringify(x));

test('球拍页穿线白卡：这条线（从最近一次穿线算起）打了多少小时；设了按时长提醒的才画进度条', () => {
  const k = rackKit({ store: { my_openid: 'alice' } });
  const p = k.page();
  const d = (n) => { const x = new Date(Date.now() - n * 86400000); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const rackets = [Object.assign({}, R1, { hours: 10 }), R2, Object.assign({}, R1, { id: 'r3', no: 3, hours: 10, status: 'retired' })];
  const logs = [
    { id: 'p0', racketId: 'r1', kind: 'play', date: d(20), minutes: 120 }, // 上一条线打的，不算
    Object.assign(str({ id: 's1', date: d(10) }), { racketId: 'r1' }),
    { id: 'p1', racketId: 'r1', kind: 'play', date: d(5), minutes: 90 }, { id: 'p2', racketId: 'r1', kind: 'play', date: d(1), minutes: 120 },
    { id: 'p3', racketId: 'r2', kind: 'play', date: d(3), minutes: 45 },
    { id: 'p4', racketId: 'r3', kind: 'play', date: d(3), minutes: 600 },
  ];
  p.show({ rackets, logs });
  const xml = require('fs').readFileSync(require('path').join(__dirname, '../pages/racket/racket.wxml'), 'utf8');
  assert.ok(/class="pg-bar"/.test(xml) && /wx:if="\{\{curProg && curProg\.hasTarget\}\}" class="pg-bar"/.test(xml), '展台下方穿线白卡按目标画进度条');
  assert.ok(!/pctText|pg-pct/.test(xml), '不写百分比：进度条和「已用 22 / 90 天」已经说清楚（2026-12-28 用户要求）');
  assert.strictEqual(p.data.cur.id, 'r1');
  assert.deepStrictEqual([p.data.progMode, p.data.curProg.hasTarget, p.data.curProg.pct], ['hours', true, 35]);
  assert.deepStrictEqual([p.data.curProg.left, p.data.curProg.right], ['已打 3.5 / 10 小时', ''], '离到期还远：右边不写');
  {
    const right = (used, mode, mins) => {
      const q = rackKit({ store: { my_openid: 'alice' } }).page();
      q.show({ rackets: [Object.assign({}, R1, { hours: 10, remind: { string: 90 } })], logs: [Object.assign(str({ id: 's1', date: d(used) }), { racketId: 'r1' }), { id: 'p1', racketId: 'r1', kind: 'play', date: d(1), minutes: mins || 60 }] });
      return q.data.cur.prog[mode].right;
    };
    assert.deepStrictEqual([22, 83, 85, 90, 93].map((n) => right(n, 'days')), ['', '还有 7 天', '还有 5 天', '今天到期', '已超过 3 天'], '7 天内到期才写');
    assert.deepStrictEqual([right(22, 'hours', 540), right(22, 'hours', 660)], ['还差 1 小时', '已超过 1 小时']);
  }
  // 切换到「天数」和切到第 2 支拍（未设提醒不画进度条）
  p.setProgMode({ currentTarget: { dataset: { m: 'days' } } });
  assert.strictEqual(p.data.progMode, 'days');
  p.pickRacket({ currentTarget: { dataset: { i: 1 } } });
  assert.deepStrictEqual([p.data.curIdx, p.data.cur.id, p.data.curProg.hasTarget], [1, 'r2', false]);
  p.prevRacket();
  assert.strictEqual(p.data.cur.id, 'r1');
  p.nextRacket();
  assert.strictEqual(p.data.cur.id, 'r2');
  // 横向滑动切拍
  p.stStart({ touches: [{ clientX: 200, clientY: 100 }] });
  p.stEnd({ changedTouches: [{ clientX: 100, clientY: 108 }] });
  assert.strictEqual(p.data.cur.id, 'r3');
  // 重新加载后保留当前选中的球拍
  p.show({ rackets, logs });
  assert.strictEqual(p.data.cur.id, 'r3');
  // 展台和别处的分开缓存（展台不描边）；斜放只在组件样式里转，不进图
  const A = require('../utils/racket-art'), S = require('../utils/racket-svg');
  const baseArt = A.artFor('wilson', 'Blade', null);
  assert.ok(!/rotate/.test(S.svgOf(baseArt)) && S.uriOf(Object.assign({}, baseArt, { d: 1 })) !== S.uriOf(baseArt));
});

test('球拍列表本机缓存：读到云端结果后存 { uid, rackets, logs }，只认同一账号；内容没变不重复写；读的期间有过作废不写', async () => {
  const k = rackKit({ store: { my_openid: 'alice' } });
  k.state.reply = { rackets: [R1], logs: [] };
  assert.strictEqual(k.API.cachedList(), null, '没读过：没有可先显示的');
  await k.API.load();
  assert.deepStrictEqual(plainR(k.store[k.API.KEY]), { uid: 'alice', rackets: [R1], logs: [] });
  await k.API.load();
  assert.strictEqual(k.sets.filter((x) => x === k.API.KEY).length, 1, '内容没变不再写');
  assert.deepStrictEqual(plainR(k.API.cachedList()), { rackets: [R1], logs: [] });
  // 60 秒内刚读过的内存结果更新：先用它
  k.state.peek = { rackets: [R1, R2], logs: [] };
  assert.strictEqual(k.API.cachedList().rackets.length, 2);
  k.state.peek = undefined;
  // 换了账号：不用别人的
  k.store.my_openid = 'bob';
  assert.strictEqual(k.API.cachedList(), null);
  k.store.my_openid = 'alice';
  // 读的期间有过作废（写操作）：结果照常返回，但不写进本机
  k.state.reply = { rackets: [R1, R2], logs: [] };
  k.state.onCall = () => { k.state.epoch++; };
  assert.strictEqual((await k.API.load()).rackets.length, 2);
  assert.strictEqual(k.store[k.API.KEY].rackets.length, 1);
  k.state.onCall = null;
  // 不知道是谁（没有 my_openid）：不写
  const k2 = rackKit();
  k2.state.reply = { rackets: [R1], logs: [] };
  await k2.API.load();
  assert.ok(!(k2.API.KEY in k2.store));
});

test('球拍列表页：有上次的记录就直接画出来（不显示「正在读取…」），云端读完再更正；读取失败时保留上次的记录只轻提示，没有记录才整页显示读取失败', async () => {
  const k = rackKit({ store: { my_openid: 'alice' } });
  k.store[k.API.KEY] = { uid: 'alice', rackets: [R1], logs: [] };
  k.state.reply = { rackets: [R1, R2], logs: [] };
  const p = k.page();
  p.onLoad();
  assert.deepStrictEqual([p.data.loading, p.data.cards.length], [false, 1], '第一帧就有上次的球拍');
  // 顶部卡片静止（用户觉得动画太多）：不滑入、配图不动
  const rxml = require('fs').readFileSync(require('path').join(__dirname, '../pages/racket/racket.wxml'), 'utf8');
  assert.match(rxml, /class="hero /);
  assert.ok(!/art-in|art-box/.test(rxml));
  p.onShow();
  await tickR();
  assert.deepStrictEqual([p.data.loading, p.data.error, p.data.cards.length], [false, '', 2], '云端读完更正');
  assert.strictEqual(k.store[k.API.KEY].rackets.length, 2);
  // 读取失败：保留着
  const q = k.page();
  q.onLoad();
  k.state.fail = new Error('网络异常');
  q.onShow();
  await tickR();
  assert.deepStrictEqual([q.data.error, q.data.cards.length], ['', 2]);
  assert.deepStrictEqual(k.toasts, ['网络异常，显示的是上次的记录']);
  // 没有可先显示的：先空着等云端，失败整页提示
  const k3 = rackKit({ store: { my_openid: 'alice' } });
  k3.state.fail = new Error('网络异常');
  const r = k3.page();
  r.onLoad();
  assert.strictEqual(r.data.loading, true);
  r.onShow();
  await tickR();
  assert.deepStrictEqual([r.data.loading, r.data.error], [false, '网络异常']);
});

test('球拍详情：本机记着的球拍列表里有这支拍就直接画出来，云端读完再更正；读取失败保留上次的只轻提示；本机没有这支拍照旧等云端', async () => {
  const k = rackKit({ store: { my_openid: 'alice' } });
  const L1 = { id: 'l1', racketId: 'r1', kind: 'maint', date: '2026-11-01', item: 'overgrip', cost: 15 };
  const L2 = { id: 'l2', racketId: 'r1', kind: 'maint', date: '2026-11-10', item: 'overgrip', cost: 15 };
  k.store[k.API.KEY] = { uid: 'alice', rackets: [R1, R2], logs: [L1] };
  k.state.reply = { rackets: [R1, R2], logs: [L1, L2] };
  const p = k.page('pkg-tools/racket-view/racket-view.js');
  p.onLoad({ id: 'r1' });
  assert.deepStrictEqual([p.data.loading, p.data.r && p.data.r.no, p.data.shown.length], [false, 1, 1], '第一帧就有这支拍和上次的记录');
  p.onShow();
  await tickR();
  assert.strictEqual(p.data.shown.length, 2, '云端读完更正');
  k.state.fail = new Error('网络异常');
  const q = k.page('pkg-tools/racket-view/racket-view.js');
  q.onLoad({ id: 'r1' });
  q.onShow();
  await tickR();
  assert.deepStrictEqual([q.data.error, q.data.loading], ['', false]);
  assert.deepStrictEqual(k.toasts, ['网络异常，显示的是上次的记录']);
  // 本机没有这支拍（别的手机上刚加的）：先空着等云端，失败整页提示
  const r = k.page('pkg-tools/racket-view/racket-view.js');
  r.onLoad({ id: 'r9' });
  assert.strictEqual(r.data.loading, true);
  r.onShow();
  await tickR();
  assert.deepStrictEqual([r.data.loading, r.data.error], [false, '网络异常']);
});

test('球拍示意图去底色要写两层类名（.a .b）：组件 rk-art 自带底色，只写一层会被它盖住，露出一块灰底', () => {
  const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
  const bad = [];
  let seen = 0;
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).forEach((e) => {
    const f = d + '/' + e.name;
    if (e.isDirectory()) { walk(f); return; }
    if (!f.endsWith('.wxml')) return;
    const css = f.replace(/wxml$/, 'wxss');
    if (!fs.existsSync(path.join(root, css))) return;
    const text = fs.readFileSync(path.join(root, css), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    (fs.readFileSync(path.join(root, f), 'utf8').match(/<rk-art [^>]*class="([\w-]+)/g) || []).map((t) => /class="([\w-]+)/.exec(t)[1]).forEach((c) => {
      const rules = (text.match(/[^{}]+\{[^}]*\}/g) || []).filter((x) => new RegExp('\\.' + c + '\\s*\\{').test(x) && /background: transparent/.test(x));
      rules.forEach((x) => { seen++; if (!/\.[\w-]+\s+\.[\w-]+\s*\{/.test(x)) bad.push(css + ' .' + c); });
    });
  });
  ['pages', 'components', 'pkg-tools', 'pkg-manage'].forEach(walk);
  assert.ok(seen >= 3, '至少查到三处');
  assert.deepStrictEqual(bad, []);
});

test('球拍详情头卡（2026-12-08）：「上次穿线」数字和「天前 / 个月前」分开画，今天 / 昨天整词，没穿过写「—」；「在用」不标，备用照标', async () => {
  const ymd = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const str = (n) => ({ id: 's' + n, racketId: 'r1', kind: 'string', date: ymd(n), main: { brand: 'wilson', model: 'NXT' }, mains: 52, crosses: 52 });
  const view = async (logs, racket) => {
    const k = rackKit({ store: { my_openid: 'alice' } });
    k.state.reply = { rackets: [racket || R1], logs };
    const p = k.page('pkg-tools/racket-view/racket-view.js');
    p.onLoad({ id: 'r1' });
    p.onShow();
    await tickR();
    return p.data;
  };
  assert.deepStrictEqual(plainR((await view([str(3)])).s.ago), { n: '3', u: '天前', word: '' });
  assert.deepStrictEqual(plainR((await view([str(65)])).s.ago), { n: '2', u: '个月前', word: '' });
  assert.deepStrictEqual(plainR((await view([str(1)])).s.ago), { n: '', u: '', word: '昨天' });
  assert.deepStrictEqual(plainR((await view([str(0)])).s.ago), { n: '', u: '', word: '今天' });
  const none = await view([]);
  assert.deepStrictEqual([plainR(none.s.ago), 'last' in none.s, none.r.status], [{ n: '—', u: '', word: '' }, false, ''], '没穿过线写「—」；「在用」不标');
  assert.strictEqual((await view([], Object.assign({}, R1, { status: 'spare' }))).r.status, '备用');
  const fs = require('fs'), path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '../pkg-tools/racket-view/racket-view.wxss'), 'utf8');
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-tools/racket-view/racket-view.wxml'), 'utf8');
  // 几号拍只写在导航栏；球拍直接放在淡紫底上（2026-12-27）
  assert.ok(!/hero-no/.test(css + xml) && /\.hero-head \.hero-ph \{[^}]*background: transparent/.test(css), '头卡不重复写「N 号拍」，球拍不加底框');
  // 球线使用时长：一次都没记过只留标题一行；记过，或设了按时长提醒，才展开（2026-12-27）
  const play = { id: 'p1', racketId: 'r1', kind: 'play', date: ymd(1), minutes: 90 };
  assert.deepStrictEqual([none.p.empty, (await view([str(3), play])).p.empty, (await view([], Object.assign({}, R1, { hours: K.REMIND_HOURS[1] }))).p.empty], [true, false, false]);
  assert.ok(/<block wx:if="\{\{!p\.empty\}\}">\s*<view class="pl-top">/.test(xml));
});

test('球拍详情：时间线和球拍信息同一次画出来，有记录的球拍不会先闪一下「还没有穿线和维护记录」；切换筛选同一次更新', async () => {
  const k = rackKit({ store: { my_openid: 'alice' } });
  const L1 = { id: 'l1', racketId: 'r1', kind: 'maint', date: '2026-11-01', item: 'overgrip', cost: 15 };
  k.store[k.API.KEY] = { uid: 'alice', rackets: [R1, R2], logs: [L1] };
  k.state.reply = { rackets: [R1, R2], logs: [L1] };
  const p = k.page('pkg-tools/racket-view/racket-view.js');
  const frames = [];
  const set = p.setData.bind(p);
  p.setData = (patch, cb) => { set(patch, cb); frames.push({ r: !!p.data.r, loading: p.data.loading, shown: p.data.shown.length }); };
  p.onLoad({ id: 'r1' });
  p.onShow();
  await tickR();
  const bad = frames.filter((x) => x.r && !x.loading && x.shown === 0);
  assert.deepStrictEqual(bad, [], '画出球拍的每一帧时间线都已经有记录');
  const n = frames.length;
  p.setFilter({ currentTarget: { dataset: { v: 'string' } } });
  assert.deepStrictEqual([frames.length - n, p.data.filter, p.data.shown.length], [1, 'string', 0], '切到「穿线」一次更新');
  p.setFilter({ currentTarget: { dataset: { v: 'maint' } } });
  assert.strictEqual(p.data.shown.length, 1);
});

test('球拍页方案 B（2026-12-14）：顶部快切胶囊 + 淡紫竖立球拍展台 + 高对比白卡当前穿线与时长/天数进度 + 装备统计；空状态走同款淡紫展台引导添加', () => {
  const fs = require('fs'), path = require('path');
  const xml = fs.readFileSync(path.join(__dirname, '..', 'pages/racket/racket.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'pages/racket/racket.wxss'), 'utf8');
  assert.ok(/class="rk-tabs"/.test(xml) && /bindtap="pickRacket"/.test(xml) && /catchtap="prevRacket"/.test(xml) && /catchtap="nextRacket"/.test(xml), '顶部快切胶囊与左右切拍');
  assert.ok(/<rk-art class="st-art"[^>]*upright laid \/>/.test(xml), '展台竖立矢量球拍');
  assert.strictEqual((xml.match(/class="hero [^>]*bg-host[^>]*>\s*<image class="bg-img" src="\/images\/bg-racket\.jpg" mode="aspectFill" \/>/g) || []).length, 2, '有球拍和空卡铺同一张场地图（2026-12-28）');
  assert.ok(/upright laid \/>/.test(xml) && !/st-glow|\.hero::(before|after)/.test(xml + css), '球拍影子落在场地上，不叠光晕和网纹');
  assert.ok(/class="hero hero-empty bg-host"[^>]*bindtap="add"/.test(xml) && /还没有球拍/.test(xml), '空状态淡紫展台引导添加');
  // 还没有球拍：和有球拍的同一套版面（展台 + 穿线卡），不画球拍（2026-12-27 用户要求）；三个数都是空的不显示装备统计（12-29）
  const emptyHero = xml.slice(xml.indexOf('hero hero-empty'), xml.indexOf('高对比白卡'));
  assert.ok(!/<rk-art/.test(emptyHero) && /class="st-top"/.test(emptyHero) && /class="st-foot"/.test(emptyHero) && /wx:if="\{\{!cur\}\}" class="card str-card"/.test(xml));
  {
    const ep = rackKit({ store: { my_openid: 'alice' } }).page();
    ep.show({ rackets: [], logs: [] });
    ep.setProgMode({ currentTarget: { dataset: { m: 'days' } } });
    assert.deepStrictEqual([ep.data.cur, ep.data.progMode, ep.data.curProg, !!ep.data.st], [null, 'days', null, false]);
    const one = { id: 'r1', no: 1, brand: 'wilson', model: 'Clash', status: 'active' };
    ep.show({ rackets: [one], logs: [] });
    assert.strictEqual(ep.data.st, null, '有球拍、没记录也不显示');
    const str = { id: 's1', racketId: 'r1', kind: 'string', date: new Date().getFullYear() + '-01-01', main: { brand: 'wilson', model: 'NXT' }, mains: 52, crosses: 52 };
    ep.show({ rackets: [one], logs: [str] });
    assert.strictEqual(ep.data.st, null, '只穿过一次线、没填花费：三个数都是空的，不显示');
    ep.show({ rackets: [one], logs: [Object.assign({ cost: 120 }, str)] });
    assert.strictEqual(ep.data.st.costText, '¥120', '填了花费就显示');
    ep.show({ rackets: [one], logs: [{ id: 'p1', racketId: 'r1', kind: 'play', date: new Date().getFullYear() + '-01-01', minutes: 60 }] });
    assert.strictEqual(ep.data.st.hoursText, '1h', '记了打球时长就显示');
  }
  assert.ok(/class="card str-card"/.test(xml) && /bindtap="setProgMode"/.test(xml) && /class="str-coil"/.test(xml), '高对比白卡当前穿线 + 时长/天数切换 + 矢量球线盘');
  assert.ok(!/clearAll|清除全部球拍|danger-zone/.test(xml + css), '球拍列表页不放清除全部按钮，在每支球拍详情里按拍删除');
  assert.ok(/<text wx:if="\{\{cur\.status\}\}" class="ui-tag">/.test(xml) && !/'solid'/.test(xml), '「在用」不标，备用 / 已退役用普通小标签');
  const vxml = fs.readFileSync(path.join(__dirname, '../pkg-tools/racket-view/racket-view.wxml'), 'utf8');
  const vjs = fs.readFileSync(path.join(__dirname, '../pkg-tools/racket-view/racket-view.js'), 'utf8');
  assert.ok(/<view wx:if="\{\{r\.status\}\}" class="hero-top"><text class="hero-st">/.test(vxml) && /status: r\.status === 'active' \? ''/.test(vjs), '详情页头卡也不标「在用」（2026-12-08）');
  assert.ok(/class="card eq-card"/.test(xml) && /装备统计/.test(xml), '球拍页展示装备年度花费与换线统计卡');
});

test('装备年度花费与换线周期统计（K.yearlyStats）：拆解穿线与维护花费、计算相邻穿线平均天数与时长、常用球线；不再统计断线（12-29）', () => {
  const rs = [
    { id: 'r1', no: 1, brand: 'wilson', model: 'Clash', status: 'active' },
    { id: 'r2', no: 2, brand: 'yonex', model: 'Percept', status: 'active' },
  ];
  const logs = [
    { id: 'l0', racketId: 'r1', kind: 'string', date: '2025-12-20', main: { brand: 'luxilon', model: 'ALU Power' }, mains: 50, crosses: 50, cost: 150, tags: [] },
    { id: 'l1', racketId: 'r1', kind: 'string', date: '2026-01-10', main: { brand: 'luxilon', model: 'ALU Power' }, mains: 50, crosses: 50, cost: 160, tags: ['断线了'] },
    { id: 'l2', racketId: 'r1', kind: 'play', date: '2026-01-10', minutes: 120 }, // 穿线当天算新线
    { id: 'l3', racketId: 'r1', kind: 'play', date: '2026-01-20', minutes: 180 },
    { id: 'l4', racketId: 'r1', kind: 'string', date: '2026-02-10', main: { brand: 'yonex', model: 'Poly Tour Pro' }, mains: 48, crosses: 48, cost: 120, tags: ['断线了'] },
    { id: 'l5', racketId: 'r2', kind: 'maint', date: '2026-03-01', item: 'overgrip', cost: 25 },
    { id: 'l6', racketId: 'r2', kind: 'play', date: '2026-03-02', minutes: 90 },
  ];
  const st = K.yearlyStats(rs, logs, '2026-11-25');
  assert.strictEqual(st.year, '2026');
  assert.deepStrictEqual([st.stringCost, st.maintCost, st.yearCost, st.allCost], [280, 25, 305, 455]);
  assert.deepStrictEqual([st.yearStrings, st.yearMaints, st.yearPlayMin, st.yearPlayHours], [2, 1, 390, '6.5']);
  assert.ok(!('brokenYear' in st) && !('brokenAll' in st));
  // r1 两次相邻间隔：2025-12-20 → 2026-01-10 (21 天)、2026-01-10 → 2026-02-10 (31 天) → 平均 26 天；期间时长只有第二段有 300 分钟 = 5h
  assert.deepStrictEqual([st.avgDays, st.avgHours], [26, '5']);
  assert.deepStrictEqual(st.topString, { name: 'Luxilon ALU Power', short: 'ALU Power', count: 2 });
  assert.deepStrictEqual([
    K.stringShort({ main: { brand: 'wilson', model: 'Champion\'s Choice' } }),
    K.stringShort({ main: { brand: 'luxilon', model: K.OTHER } }),
    K.stringShort({ main: { brand: 'luxilon', model: 'ALU Power' }, cross: { brand: 'babolat', model: 'VS Touch' } }),
  ], ['Champion\'s Choice', 'Luxilon', '竖 ALU Power / 横 VS Touch'], '常用球线只写型号，没型号写品牌');
  assert.strictEqual(st.hasData, true);
  // 空记录
  const empty = K.yearlyStats(rs, [], '2026-11-25');
  assert.deepStrictEqual([empty.yearCost, empty.avgDays, empty.avgHours, empty.topString, empty.hasData], [0, null, '', null, false]);
});

test('球拍页：没有颠球小狗（12-30 用户要求删），添加球拍是右下角的圆按钮；球拍卡跟着屏幕长高；到期标签直达', async () => {
  const fs = require('fs'), path = require('path'), vm = require('vm');
  const { createRequire } = require('module');
  const clock = require('./fake-clock')();
  await clock.run(async () => {
    const nav = [];
    const pageWx = { navigateTo: (o) => nav.push(o.url), hideShareMenu() {} };
    const rkApi = { cachedList: () => null, applyBadge() {} };
    const file = path.join(__dirname, '..', 'pages/racket/racket.js');
    let def;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      require: (id) => (id === '../../utils/rackets' ? rkApi : createRequire(file)(id)),
      wx: pageWx,
      Page: (d) => { def = d; }, setTimeout, clearTimeout, console,
    });
    const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } });
    p.setData = (o, cb) => { Object.assign(p.data, o); if (cb) cb(); }; // 和真机一样执行回调
    assert.strictEqual(p.data.cards.length, 0);
    const rxml = fs.readFileSync(path.join(__dirname, '../pages/racket/racket.wxml'), 'utf8');
    const rcss = fs.readFileSync(path.join(__dirname, '../pages/racket/racket.wxss'), 'utf8');
    assert.ok(!/ball-|art-lulu|onPageScroll/.test(rxml + rcss + fs.readFileSync(file, 'utf8')) && !fs.existsSync(path.join(__dirname, '../images/art-lulu.png')), '小狗和它的图都删了');
    assert.ok(/<block wx:if="\{\{cur\}\}">\s*<view class="rk-add-gap"><\/view>\s*<view class="rk-add"[^>]*bindtap="add"/.test(rxml) && !/class="rk-tab rk-add/.test(rxml) && /\.rk-add \{\s*position: fixed; right: 28rpx; bottom: calc\(124rpx \+ env\(safe-area-inset-bottom\)\)/.test(rcss), '添加按钮在右下角、不放顶上那排（12-30 用户要求），只有一支球拍也有');
    assert.ok(/min-height: calc\(100vh - 100rpx - env\(safe-area-inset-bottom\)\)/.test(rcss) && /\.filled > \.hero \{ flex: 1 0 auto;/.test(rcss), '屏幕高时球拍卡长高，底下不空一大块');
    p.add();
    assert.deepStrictEqual(nav, ['/pkg-tools/racket-edit/racket-edit']);
    // 「在用」不标；球拍卡不写「上次穿线 / 维护 / 打球 / 还没有记录」那一行（2026-12-08），列表页头卡也不写（2026-12-10，在球拍详情里看）
    const rk = { id: 'r1', no: 1, brand: 'wilson', model: 'Clash', status: 'active' };
    p.show({ rackets: [rk, Object.assign({}, rk, { id: 'r2', no: 2, status: 'spare' })], logs: [] });
    assert.deepStrictEqual(p.data.cards.map((c) => [c.status, 'last' in c]), [['', false], ['备用', false]]);
    assert.ok(!/addLog|class="quick/.test(rxml), '球拍页底下不放快捷记录按钮（12-29 试过，用户觉得丑）');
    const ymd = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    p.show({ rackets: [rk], logs: [{ id: 'l3', racketId: 'r1', kind: 'string', date: ymd(1), main: { brand: 'wilson', model: 'NXT' }, mains: 52, crosses: 52, cost: 100 }] });
    assert.ok(!('last' in p.data.cards[0]), '球拍卡不写上次穿线');
    assert.ok(!/rk-last|item\.last\b/.test(fs.readFileSync(path.join(__dirname, '../pages/racket/racket.wxml'), 'utf8')), '球拍卡没有最近一条记录那一行');
    assert.ok(!p.data.st.chips.some((c) => c.indexOf('常用') >= 0), '只穿过 1 次不算常用');
    p.show({ rackets: [rk], logs: [{ id: 'l3', racketId: 'r1', kind: 'string', date: ymd(1), main: { brand: 'wilson', model: 'NXT' }, mains: 52, crosses: 52 }, { id: 'l4', racketId: 'r1', kind: 'string', date: ymd(20), main: { brand: 'wilson', model: 'NXT' }, mains: 52, crosses: 52 }] });
    assert.ok(p.data.st.chips.indexOf('常用球线 NXT · 2 次') >= 0, '至少 2 次才显示，只写型号');
    // 到期提醒是小标签，点了直接去记那一项（2026-12-28）
    p.show({ rackets: [Object.assign({}, rk, { remind: { overgrip: 21, string: 30 } })], logs: [{ id: 'm1', racketId: 'r1', kind: 'maint', item: 'overgrip', date: ymd(22) }, { id: 'l5', racketId: 'r1', kind: 'string', date: ymd(28), main: { brand: 'wilson', model: 'NXT' }, mains: 52, crosses: 52 }] });
    assert.deepStrictEqual(p.data.cur.alerts.map((a) => [a.k, a.t, a.cls]), [['overgrip', '手胶 · 已到期', 'bad'], ['string', '穿线 · 快到了', 'warn']]);
    nav.length = 0;
    ['overgrip', 'string'].forEach((k) => p.logDue({ currentTarget: { dataset: { k } } }));
    assert.deepStrictEqual(nav, ['/pkg-tools/racket-log/racket-log?racket=r1&kind=maint&item=overgrip', '/pkg-tools/racket-log/racket-log?racket=r1&kind=string']);
  });
});

test('球拍详情：每盘线在位期间的战绩（string-stats）；当天记了打球时长的算那支拍，没记又有两支在用的不算', () => {
  const Lab = require('../pkg-tools/utils/string-stats');
  const rackets = [{ id: 'r1', no: 1, brand: 'head', model: 'Speed', status: 'active', bought: '2026-01-01' }];
  const logs = [
    // 第 1 盘：RPM Blast 46/46（偏低磅），2 场 1 胜 1 负
    { id: 's1', racketId: 'r1', kind: 'string', date: '2026-10-01', main: { brand: 'babolat', model: 'RPM Blast' }, mains: 46, crosses: 46, feel: 3 },
    { id: 'p1', racketId: 'r1', kind: 'play', date: '2026-10-05', minutes: 90 },
    // 第 2 盘：RPM Blast 50/48（中磅），3 场全胜；打上真实固定标签「断线了」
    { id: 's2', racketId: 'r1', kind: 'string', date: '2026-10-20', main: { brand: 'babolat', model: 'RPM Blast' }, mains: 50, crosses: 48, feel: 5, tags: ['断线了'] },
    { id: 'p2', racketId: 'r1', kind: 'play', date: '2026-10-22', minutes: 120 },
    // 第 3 盘：Polytour Pro 53/53（偏高磅），1 场 0 胜 1 负
    { id: 's3', racketId: 'r1', kind: 'string', date: '2026-11-10', main: { brand: 'yonex', model: 'Polytour Pro' }, mains: 53, crosses: 53, feel: 4 },
  ];
  const mk = (id, date, win, a, b) => ({
    _id: id, date, type: 'single', a: ['我'], b: ['对手'], aKeys: ['u1'], bKeys: ['u2'],
    winner: win ? 'a' : 'b', sets: [{ a, b }], createdAt: 1,
  });
  const matches = [
    mk('m1', '2026-10-03', true, 6, 4),
    mk('m2', '2026-10-10', false, 3, 6),
    mk('m3', '2026-10-22', true, 6, 2),
    mk('m4', '2026-10-28', true, 6, 3),
    mk('m5', '2026-11-02', true, 6, 1),
    mk('m6', '2026-11-15', false, 2, 6),
  ];

  // 单支球拍详情每盘穿线在位实战统计
  const sl = Lab.stringLogStats(rackets, logs, matches, 'u1', 'r1');
  assert.strictEqual(sl.byId.s2.text, '实战 3 场 · 3 胜 0 负（100%）');
  assert.strictEqual(sl.byId.s2.good, true);
  assert.strictEqual(sl.byId.s1.text, '实战 2 场 · 1 胜 1 负（50%）');
  assert.strictEqual(sl.current.text, '实战 1 场 · 0 胜 1 负（0%）', '最新一盘线 s3 的在位实战摘要');
  // 多一支在用的拍：只认当天记过打球时长的（m3）；买球拍之前的比赛不算
  const two = Lab.stringLogStats(rackets.concat({ id: 'r2', no: 2, brand: 'yonex', model: 'EZONE', status: 'active' }), logs, matches, 'u1', 'r1');
  assert.deepStrictEqual(Object.keys(two.byId).map((k) => [k, two.byId[k].played]), [['s2', 1]]);
  const late = Lab.stringLogStats([Object.assign({}, rackets[0], { bought: '2026-11-01' })], logs, matches, 'u1', 'r1');
  assert.deepStrictEqual(Object.keys(late.byId).sort().map((k) => [k, late.byId[k].played]), [['s2', 2], ['s3', 1]]);
});

module.exports = T;

test('球拍小图不画拍线细节（12-28：缩小后糊成杂点）：没写 fine / laid 的用 -t 光影图、拍线画淡；大图和淡紫底上的写 fine', () => {
  const fs = require('fs'), path = require('path'), vm = require('vm');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  let def;
  vm.runInNewContext(read('components/rk-art/rk-art.js'), { require: (id) => require(path.join(__dirname, '../components/rk-art', id)), Component: (d) => { def = d; } });
  const light = (o) => { const h = { data: Object.assign({ brand: 'wilson', model: 'Blade', look: null, uri: '' }, o), setData(p) { Object.assign(this.data, p); } }; def.methods.paint.call(h); return [h.data.light, h.data.uri]; };
  const small = light({}), fine = light({ fine: true }), laid = light({ laid: true });
  assert.deepStrictEqual([small[0], fine[0], laid[0]], ['thin-t', 'thin', 'thin']);
  assert.ok(small[1] !== fine[1] && fine[1] !== laid[1]);
  assert.ok(/<rk-art class="hero-ph" fine /.test(read('pkg-tools/racket-view/racket-view.wxml')));
});

test('拍臂换色（throat 涂装）只有一刀，横着绕拍臂、在接口下面；硬换色的地方留一点过渡（以前几道细条顺着拍臂拉长，像划痕，12-28）', () => {
  const A = require('../utils/racket-art'), S = require('../utils/racket-svg');
  const grad = (b, m) => /<linearGradient id="l"[^>]*x1="(-?\d+)" y1="(-?\d+)" x2="(-?\d+)" y2="(-?\d+)">(.*?)<\/linearGradient>/.exec(S.svgOf(A.artFor(b, m, null)));
  const g = grad('babolat', 'Pure Drive'), off = [...g[5].matchAll(/offset="([\d.]+)"/g)].map((x) => +x[1]);
  assert.strictEqual(off.length, 4, '两种颜色、一处换色');
  assert.ok(off[2] > off[1] && off[2] - off[1] < 0.004);
  assert.ok(+g[3] > +g[1], '左半边的渐变往右下走：分色线横切拍臂');
  const o = grad('babolat', 'Pure Aero');
  assert.ok(+o[3] < +o[1], '拍头的分色线照旧，越靠外越高');
});
