// 个人涨球与装备实验室 + 管理员提效 测试：
//   1. 球拍/球线 × 战绩交叉分析 + 双拍对比器 + 气温/拍面磅数参考器（pkg-tools/utils/racket-lab.js）
//   2. 成长档案 2.0：训练打卡 + 按月高频短板 Top3 + 个人赛季目标进度条（pkg-manage/utils/training.js；记录存云端，手机上的旧记录传上去）
//   3. 常用活动模板库：保存/覆盖/上限/删除/套用（pkg-manage/utils/templates.js）
//   4. 管理员运营统计与一键导出：时间段/水平成局率、30/90天活跃、年度总结与 CSV（pkg-manage/utils/ops.js）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../utils/cup');
const ID = require('../utils/ident');
const Lab = require('../pkg-tools/utils/racket-lab');
const TR = require('../pkg-manage/utils/training');
const GOAL_ANY = (k) => (k === 'matches' ? TR.GOAL_MATCH_OPTS : TR.GOAL_HOUR_OPTS).filter((x) => x > 0)[0];
const TPL = require('../pkg-manage/utils/templates');
const Ops = require('../pkg-manage/utils/ops');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function withWxStorage(fn) {
  const store = {};
  const had = Object.prototype.hasOwnProperty.call(global, 'wx');
  const old = global.wx;
  global.wx = {
    getStorageSync: (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : ''),
    setStorageSync: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: (k) => { delete store[k]; },
  };
  try { return fn(store); }
  finally { if (had) global.wx = old; else delete global.wx; }
}

test('装备实验室：球拍/球线 × 战绩交叉分析（按拍对比、0~8h vs 8h+ 衰减、球线寿命与胜率）', () => {
  const players = [
    { uid: 'me', name: '小雨', level: 3.5, shown: true },
    { uid: 'op', name: '阿哲', level: 3.5, shown: true },
  ];
  const rackets = [
    { id: 'r1', no: 1, brand: 'wilson', model: 'Blade', status: 'active' },
    { id: 'r2', no: 2, brand: 'yonex', model: 'EZONE', status: 'active' },
  ];
  const logs = [
    // r1 在 10-01 穿 ALU Power，10-02/10-05 打 4h（新鲜期 0~8h），10-10 再加 6h → 累计 10h（进入 8h+ 衰减期）
    { id: 's1', racketId: 'r1', kind: 'string', date: '2026-10-01', main: { brand: 'luxilon', model: 'ALU Power' }, mains: 50, crosses: 48, cost: 120 },
    { id: 'p1', racketId: 'r1', kind: 'play', date: '2026-10-02', minutes: 120 },
    { id: 'p2', racketId: 'r1', kind: 'play', date: '2026-10-05', minutes: 120 },
    { id: 'p3', racketId: 'r1', kind: 'play', date: '2026-10-10', minutes: 360 },
    { id: 's2', racketId: 'r1', kind: 'string', date: '2026-10-20', main: { brand: 'luxilon', model: 'ALU Power' }, mains: 50, crosses: 48, tags: ['断线了'] },
    // r2 在 10-12 穿 RPM Blast 并打 90 分钟
    { id: 's3', racketId: 'r2', kind: 'string', date: '2026-10-12', main: { brand: 'babolat', model: 'RPM Blast' }, mains: 52, crosses: 52 },
    { id: 'p4', racketId: 'r2', kind: 'play', date: '2026-10-12', minutes: 90 },
  ];
  const raw = [
    // 10-02（r1 新鲜期 2h）胜
    { _id: 'm1', date: '2026-10-02', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['me'], bIds: ['op'], winner: 'a', sets: [{ a: 6, b: 2 }] },
    // 10-05（r1 新鲜期 4h）胜
    { _id: 'm2', date: '2026-10-05', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['me'], bIds: ['op'], winner: 'a', sets: [{ a: 6, b: 3 }] },
    // 10-10（r1 衰减期 10h）负
    { _id: 'm3', date: '2026-10-10', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['me'], bIds: ['op'], winner: 'b', sets: [{ a: 4, b: 6 }] },
    // 10-12（r2 新鲜期 1.5h）负
    { _id: 'm4', date: '2026-10-12', type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['me'], bIds: ['op'], winner: 'b', sets: [{ a: 3, b: 6 }] },
  ];
  const ms = ID.normalizeMatches(raw, players);
  const res = Lab.crossAnalyze(rackets, logs, ms, 'me', '2026-11-26');
  assert.strictEqual(res.linkedMatches, 4);
  const r1Row = res.racketRows.find((x) => x.id === 'r1');
  const r2Row = res.racketRows.find((x) => x.id === 'r2');
  assert.deepStrictEqual([r1Row.played, r1Row.win, r1Row.rate], [3, 2, 67]);
  assert.deepStrictEqual([r2Row.played, r2Row.win, r2Row.rate], [1, 0, 0]);
  // 新鲜期 0~8h：m1(胜)、m2(胜)、m4(负) → 3 场 2 胜 67%；衰减期 8h+：m3(负) → 1 场 0 胜 0%
  assert.deepStrictEqual([res.fresh.played, res.fresh.win, res.fresh.rate], [3, 2, 67]);
  assert.deepStrictEqual([res.worn.played, res.worn.win, res.worn.rate], [1, 0, 0]);
  // 两边不满 5 场：只说还差多少，不下结论（2026-12-05）
  assert.strictEqual(res.decayNote, '已关联 4 场带线龄的比赛（3 / 1），两边各满 5 场再对比');
  // 各满 5 场：只陈述两边胜率，不写「及时换线提升明显」这类因果结论
  const more = [];
  for (let i = 0; i < 6; i++) {
    const d = '2026-09-' + String(10 + i);
    more.push({ id: 'sx' + i, racketId: 'r2', kind: 'string', date: d, main: { brand: 'babolat', model: 'RPM Blast' }, mains: 52, crosses: 52 });
    more.push({ id: 'px' + i, racketId: 'r2', kind: 'play', date: d, minutes: 60 });
  }
  const ms2 = ID.normalizeMatches(raw.concat(Array.from({ length: 6 }, (_, i) => ({ _id: 'x' + i, date: '2026-09-' + String(10 + i), type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['me'], bIds: ['op'], winner: i < 5 ? 'a' : 'b', sets: [{ a: 6, b: 4 }] })),
    Array.from({ length: 4 }, (_, i) => ({ _id: 'y' + i, date: '2026-10-1' + (5 + i), type: 'single', a: ['小雨'], b: ['阿哲'], aIds: ['me'], bIds: ['op'], winner: 'b', sets: [{ a: 4, b: 6 }] }))), players);
  const logs2 = logs.concat(more, [15, 16, 17, 18].map((d) => ({ id: 'pz' + d, racketId: 'r1', kind: 'play', date: '2026-10-' + d, minutes: 30 })));
  const res2 = Lab.crossAnalyze(rackets, logs2, ms2, 'me', '2026-11-26');
  assert.ok(res2.fresh.played >= Lab.MIN_N && res2.worn.played >= Lab.MIN_N, JSON.stringify([res2.fresh, res2.worn]));
  assert.match(res2.decayNote, /^穿线 8h 内胜率 \d+%，8h 后 \d+%$/);
  assert.ok(!/明显|偏爱|容错/.test(res2.decayNote));
  // 球线寿命与断线统计
  const alu = res.stringRows.find((s) => /ALU Power/.test(s.name));
  assert.strictEqual(alu.count, 2);
  assert.strictEqual(alu.broken, 1);
  assert.strictEqual(alu.played, 3);
  assert.match(alu.lifeText, /均打 10h/);
  // 还没有带线龄的比赛：头卡不写引导说明；只穿过一次算不出寿命：不写（前面已有「穿线 1 次」）；没关联场次写「0 场」（2026-12-07）
  const none = Lab.crossAnalyze(rackets, [logs.find((l) => l.kind === 'string')], [], 'me', '2026-11-26');
  assert.strictEqual(none.decayNote, '');
  assert.deepStrictEqual([none.stringRows[0].count, none.stringRows[0].lifeText], [1, '']);
  const xml = require('fs').readFileSync(require('path').join(__dirname, '../pkg-tools/racket-lab/racket-lab.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{cross\.decayNote\}\}"/.test(xml) && xml.indexOf('无关联场次') < 0 && xml.indexOf("'0 场'") >= 0);
});

test('装备实验室：双拍参数配重对比器 & 穿线磅数经验参考（2026-12-05 核对：参考库只放空拍参数、挥重要实测，磅数不按拍面加减）', () => {
  const cmp = Lab.compareRackets(
    { name: 'Blade 98', brand: 'wilson', model: 'Blade', weight: 305, balance: 320, sw: 324, head: 98, pattern: '16×19', top: 2 },
    { name: 'EZONE 100', brand: 'yonex', model: 'EZONE', weight: 300, balance: 320, sw: 319, head: 100, pattern: '16×19' },
  );
  assert.strictEqual(cmp.a.weight, 307);
  assert.ok(cmp.a.sw > cmp.b.sw + 10);
  assert.strictEqual(cmp.rows.length, 5);
  assert.ok(cmp.tips.length >= 1);

  // 没填实测挥重：不拿通用值冒充，只显示铅片带来的增量；没有型号参考数据的提示按实测改（2026-12-05）
  const noSw = Lab.compareRackets({ name: 'A', weight: 305, balance: 320, head: 98, top: 2 }, { name: 'B', weight: 300, balance: 320, head: 100, generic: true });
  const swRow = noSw.rows.find((r) => r.k === '挥重');
  assert.deepStrictEqual([swRow.a, swRow.b, swRow.diff, swRow.winA], ['铅 +6.4', '—', '填实测挥重才能比', false]);
  assert.ok(noSw.tips.some((t) => /拍 B没有型号参考数据/.test(t)));
  // 参数接近又没填挥重：不写「填上实测挥重能比得更准」（表里已有），没有提示时整块不显示（2026-12-07）
  const same = Lab.compareRackets({ name: 'A', weight: 300, balance: 320, head: 100 }, { name: 'B', weight: 300, balance: 320, head: 100 });
  assert.deepStrictEqual(same.tips, []);
  assert.ok(/<view wx:if="\{\{cmp\.tips\.length\}\}" class="cmp-tips">/.test(require('fs').readFileSync(require('path').join(__dirname, '../pkg-tools/racket-lab/racket-lab.wxml'), 'utf8')));
  // 参考库：空拍参数、不带挥重；Burn 100 是 16×19；没列的系列用通用值
  assert.ok(Object.values(Lab.RACKET_SPECS).every((x) => x.ref && !('sw' in x)) && Lab.COMPARE_PRESETS.every((x) => !('sw' in x)));
  assert.strictEqual(Lab.RACKET_SPECS['wilson|Burn'].pattern, '16×19');
  assert.deepStrictEqual([Lab.specOfRacket({ brand: 'volkl', model: 'V-Cell' }).generic, Lab.specOfRacket({ brand: 'wilson', model: 'Blade' }).ref], [true, 'Blade 98 16×19']);

  const coldPoly = Lab.recommendTension({ temp: 'cold', material: 'poly', style: 'power', arm: 'sensitive' });
  const hotMulti = Lab.recommendTension({ temp: 'hot', material: 'multi', style: 'control', arm: 'normal' });
  assert.ok(coldPoly.mainRec < hotMulti.mainRec, '低温聚酯护手的磅数低于高温多丝控球');
  // 拍面大小不再加减（2026-12-05）；写明是经验参考
  assert.strictEqual(Lab.recommendTension({ head: 97 }).mainRec, Lab.recommendTension({ head: 105 }).mainRec);
  assert.ok(coldPoly.notes.some((n) => /按常见经验估算/.test(n)) && !('headDeltaText' in coldPoly));
  assert.ok(!/拍面大小|headDeltaText|ten\.head/.test(read('pkg-tools/racket-lab/racket-lab.wxml')), '磅数参考不再选拍面');
  assert.ok(coldPoly.mainRec >= 40 && hotMulti.mainRec <= 60);
  // 竖线、横线分开写大数字，不再写一个只对竖线成立的范围；常温不加减，不写「常温基准 0 磅」（2026-12-27）
  const tx = read('pkg-tools/racket-lab/racket-lab.wxml');
  assert.ok(/tenRes\.mainRec/.test(tx) && /tenRes\.crossRec/.test(tx) && !/rangeText|splitText/.test(tx) && /wx:if="\{\{tenRes\.tempDelta\}\}"/.test(tx));
  assert.strictEqual(Lab.recommendTension({ temp: 'mild' }).tempDelta, 0);
  assert.match(coldPoly.tempDeltaText, /-2\.5/);
  assert.match(hotMulti.tempDeltaText, /\+2/);
});

test('训练打卡、赛季目标改存云端（2026-12-04）：手机上的旧记录分批传上去，全部传完才删本机的（只删本人的）；传失败留着下次再传', async () => {
  const store = {};
  const had = Object.prototype.hasOwnProperty.call(global, 'wx'), old = global.wx;
  global.wx = { getStorageSync: (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : ''), setStorageSync: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, removeStorageSync: (k) => { delete store[k]; } };
  try {
    const log = (i) => ({ id: `tr_${1700000000000 + i}_${i}`, date: '2026-11-10', drill: 'serve', minutes: 60, score: 4, weakTags: ['失误多'], createdAt: 1700000000000 + i });
    const seed = () => {
      store.growth_training_logs_v1 = { u1: Array.from({ length: 25 }, (_, i) => log(i)), u2: [log(99)] };
      store.growth_season_goals_v1 = { 'u1:2025': { matches: GOAL_ANY('matches'), hours: 0, level: 0 }, 'u1:2026': { matches: 0, hours: GOAL_ANY('hours'), level: 0 }, 'u10:2026': { matches: GOAL_ANY('matches'), hours: 0, level: 0 } };
    };
    seed();
    const L = TR.localOf('u1');
    assert.deepStrictEqual([L.logs.length, L.logs[0].localId, L.goals.map((g) => g.year).sort()], [25, log(0).id, ['2025', '2026']], '前缀相近的账号（u10）不算');
    // 传失败：本机的一条不删
    assert.strictEqual(await TR.uploadLocal('u1', async () => { throw new Error('网络异常'); }), false);
    assert.strictEqual(TR.localOf('u1').logs.length, 25);
    // 分批：每批最多 20 条，目标只随第一批传
    const calls = [];
    assert.strictEqual(await TR.uploadLocal('u1', async (logs, goals) => { calls.push([logs.length, goals.length]); return {}; }), true);
    assert.deepStrictEqual(calls, [[20, 2], [5, 0]]);
    assert.deepStrictEqual(TR.localOf('u1'), { logs: [], goals: [] }, '传完删掉本机的');
    assert.strictEqual(TR.localOf('u2').logs.length, 1, '别的账号的不动');
    assert.strictEqual(TR.localOf('u10').goals.length, 1);
    assert.strictEqual(await TR.uploadLocal('u1', async () => { throw new Error('不该再传'); }), false, '本机没有了就不再传');
    // 只有目标、没有打卡也传
    store.growth_season_goals_v1 = { 'u3:2026': { matches: GOAL_ANY('matches'), hours: 0, level: 0 } };
    const c3 = [];
    await TR.uploadLocal('u3', async (logs, goals) => { c3.push([logs.length, goals.length]); });
    assert.deepStrictEqual(c3, [[0, 1]]);
    assert.ok(!('growth_season_goals_v1' in store), '删空了就去掉这个本机存储');
  } finally { if (had) global.wx = old; else delete global.wx; }
  // 页面：「清除全部私人记录」云端一起删训练打卡和目标，再删本机可能还没传上去的；有训练打卡或目标也显示清除按钮
  const js = fs.readFileSync(path.join(__dirname, '../pkg-manage/growth/growth.js'), 'utf8');
  const fn = js.slice(js.indexOf('  clearAll() {'));
  assert.ok(/A\.clear\(\)\.then\(\(\) => \{[\s\S]{0,200}TR\.dropLocal\(/.test(fn), '云端删掉之后再删本机的');
  assert.match(fn, /训练打卡、赛季目标/);
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/growth/growth.wxml'), 'utf8');
  assert.match(xml, /wx:if="\{\{has \|\| hasTrain\}\}" class="danger-zone"/);
  for (const f of ['pkg-manage/growth/growth.js', 'pkg-manage/training/training.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.ok(/TR\.uploadLocal\(uid\)\)[\s\S]{0,40}A\.training\(\)/.test(src), f + ' 先传旧记录再读云端');
    // 不再在本机存记录；成长档案页只记三个格子上的数（cache_growth_tiles）
    const calls = src.match(/(?:[sg]et|remove)Storage(Sync)?\([^)]*\)/g) || [];
    assert.ok(calls.every((c) => /TILE_KEY/.test(c)), f + ' 不再在本机存记录：' + calls.join(' '));
  }
});

test('成长档案 2.0：训练打卡、按月高频短板 Top3（合并比赛与训练标签）与个人赛季目标进度', () => {
  const G = require('../pkg-manage/utils/growth');
  const r1 = G.cleanTraining({ date: '2026-11-10', drill: 'serve', minutes: 60, score: 4, weakTags: ['一发掉速', '失误多'] }, '2026-11-26');
  const r2 = G.cleanTraining({ date: '2026-11-15', drill: 'rally', minutes: 90, score: 5, weakTags: ['反手偏浅', '失误多'] }, '2026-11-26');
  assert.ok(r1.ok && r2.ok);
  assert.ok(!G.cleanTraining({ date: '2026-11-20', drill: 'unknown', minutes: 60, score: 4 }, '2026-11-26').ok);
  const logs = TR.sortLogs([Object.assign({ id: 'a', createdAt: 1 }, r1.rec), Object.assign({ id: 'b', createdAt: 2 }, r2.rec)]);
  assert.deepStrictEqual(logs.map((l) => l.id), ['b', 'a'], '新的在前');
  const sum = TR.trainingSummary(logs, '2026-11-26');
  assert.deepStrictEqual([sum.totalCount, sum.monthCount, sum.monthHours, sum.yearMin], [2, 2, 2.5, 150]);

  // 合并成长档案私人比赛的「失误多 / 体能不足」与训练打卡短板
  const growthMatches = [
    { date: '2026-11-12', tags: ['失误多', '体能不足'] },
    { date: '2026-10-05', tags: ['心态波动'] },
  ];
  const wk = TR.weaknessTop3(growthMatches, logs, '2026-11');
  assert.strictEqual(wk.top3[0].tag, '失误多');
  assert.strictEqual(wk.top3[0].count, 3, '训练 2 次 + 比赛 1 次 = 3 次');
  assert.strictEqual(wk.top3.length, 3);
  // 切到 10 月只算 10 月
  const wk10 = TR.weaknessTop3(growthMatches, logs, '2026-10');
  assert.strictEqual(wk10.top3.length, 1);
  assert.strictEqual(wk10.top3[0].tag, '心态波动');

  // 个人赛季目标：云端各年的目标里取今年的，没设过是全 0
  const g = TR.goalsOf([{ year: '2025', matches: 20, hours: 0, level: 0 }, G.cleanGoals('2026', { matches: 50, hours: 20, level: 3.5 }, '2026-11-26').rec], '2026');
  assert.deepStrictEqual(TR.goalsOf([], '2026'), { year: '2026', matches: 0, hours: 0, level: 0 });
  const prog = TR.goalsProgress(g, { yearMatches: 25, yearTrainingMin: 600, currentLevel: 3.52 });
  assert.strictEqual(prog.items.length, 3);
  assert.strictEqual(prog.items[0].pct, 50);
  assert.strictEqual(prog.items[1].pct, 50);
  assert.deepStrictEqual([prog.items[2].done, prog.items[2].valText, prog.items[2].sub], [true, '3.52 → 3.5', '已达到目标 ✓'], '3.52 达成 3.5 目标');
  const near = TR.goalsProgress(g, { yearMatches: 25, yearTrainingMin: 600, currentLevel: 3.45 }).items[2];
  assert.deepStrictEqual([near.done, near.valText, near.sub], [false, '3.45 → 3.5', ''], '按实际等级比：3.45 还没达到 3.5（不再按 0.5 档四舍五入）');
  assert.ok(near.pct < 100);
  assert.strictEqual(TR.goalsProgress(g, { yearMatches: 25, yearTrainingMin: 600, currentLevel: 3.5 }).items[2].done, true, '正好 3.50 算达成');
  assert.ok(/只算正式战绩/.test(prog.items[0].sub) && /正式比赛/.test(prog.items[0].label));
  // 场次目标只算正式战绩，不加私人记录（分开统计、不相加；私人记录里的「正式比赛」多半也录进了正式战绩）
  const gjs = fs.readFileSync(path.join(__dirname, '../pkg-manage/growth/growth.js'), 'utf8');
  assert.ok(/yearMatches: off \? off\.yearPlayed : 0,/.test(gjs) && !/growthYear/.test(gjs), '赛季目标场次不加私人记录');
  // 目标等级的选项按 0.5 档写一位小数（3.0 不写成 3）
  const gx = fs.readFileSync(path.join(__dirname, '../pkg-manage/growth/growth.wxml'), 'utf8');
  assert.ok(/wx:for="\{\{goalLevelOpts\}\}"[^>]*>\{\{item\.t\}\}</.test(gx), '等级选项显示 item.t');
  assert.ok(/goalLevelOpts: TR\.GOAL_LEVEL_OPTS\.map\(\(v\) => \(\{ v, t: v \? R\.fmtTier\(v\) : '暂不设' \}\)\)/.test(gjs));
});

test('管理员提效：常用活动模板库（最多 5 套、同名覆盖、预设内置、删除与校验）', () => {
  withWxStorage(() => {
    const init = TPL.listTemplates();
    assert.strictEqual(init.saved.length, 0);
    assert.strictEqual(init.builtins.length, 3);

    for (let i = 1; i <= 5; i++) {
      const r = TPL.saveTemplate({
        title: `模板${i}`, mode: 'bracket', size: 8, type: 'single',
        rules: { ko: { setGames: 6, noAd: true, bestOf: 1 } },
        startTime: '19:00', venue: '3号场', level: { min: 3.0, max: 3.5 },
        cupOn: true, cupKind: 'weekly', cupPointGroup: '3.5',
      });
      assert.strictEqual(r.ok, true);
    }
    // 超过 5 套新模板被拦下
    const over = TPL.saveTemplate({ title: '模板6', mode: 'bracket', size: 8, type: 'single' });
    assert.strictEqual(over.ok, false);
    // 同名模板覆盖更新成功
    const upd = TPL.saveTemplate({ title: '模板1', mode: 'groups_ko', groupCount: 2, advance: 2, type: 'double' });
    assert.strictEqual(upd.ok, true);
    assert.strictEqual(upd.updated, true);
    assert.strictEqual(upd.all.saved.length, 5);
    assert.strictEqual(upd.all.saved.find((x) => x.name === '模板1').mode, 'groups_ko');

    // 删除后可继续保存
    const afterDel = TPL.removeTemplate(upd.rec.id);
    assert.strictEqual(afterDel.saved.length, 4);
    // 编号不重复（同一毫秒连着存也不撞号，删一套不会连带删掉别的）
    const ids = afterDel.saved.map((x) => x.id);
    assert.strictEqual(new Set(ids).size, ids.length);
    const realRandom = Math.random, realNow = Date.now;
    try {
      Math.random = () => 0.5; Date.now = () => 1; // 让两套的「毫秒 + 随机数」完全一样
      const x1 = TPL.saveTemplate({ title: '撞号A', mode: 'bracket', size: 8, type: 'single' });
      assert.strictEqual(x1.ok, true);
      TPL.removeTemplate(ids[0]);
      const x2 = TPL.saveTemplate({ title: '撞号B', mode: 'bracket', size: 8, type: 'single' });
      assert.notStrictEqual(x2.rec.id, x1.rec.id);
    } finally { Math.random = realRandom; Date.now = realNow; }
  });
});

test('管理员提效：运营统计（时段/水平成局率、30/90天活跃分层）与年度总结/CSV 一键导出', () => {
  const players = [
    { uid: 'u1', name: '小安', gender: 'm', level: 3.5, shown: true },
    { uid: 'u2', name: '阿博', gender: 'm', level: 3.0, shown: true },
    { uid: 'u3', name: '小陈', gender: 'f', level: 2.5, shown: true },
    { uid: 'u4', name: '大东', gender: 'm', level: 3.0, shown: true },
  ];
  const members = players.map((p) => ({ uid: p.uid, nickname: p.name, gender: p.gender }));
  const draws = [
    // 周六上午 3.0-3.5 已成局
    { _id: 'd1', date: '2026-11-14', startTime: '09:00', status: 'drawn', mode: 'bracket', entrants: ['小安', '阿博', '小陈', '大东'], level: { min: 3.0, max: 3.5 } },
    // 周三晚场 3.0-3.5 未成局（已过日期仍 signup）
    { _id: 'd2', date: '2026-11-18', startTime: '19:30', status: 'signup', mode: 'redblue', entrants: [], level: { min: 3.0, max: 3.5 } },
    // 未来活动（仍在报名中，不应拉低成局率）
    { _id: 'd3', date: '2026-12-05', startTime: '10:00', status: 'signup', mode: 'bracket', entrants: [] },
  ];
  const rawMatches = [];
  // u1 近 30 天打 4 场（高活跃），u2 近 30 天打 2 场（正常活跃），u3 60 天前打 1 场（31~90天），u4 无比赛（90天未出勤）
  for (let i = 1; i <= 4; i++) {
    rawMatches.push({ _id: 'r' + i, date: `2026-11-1${i}`, type: 'single', a: ['小安'], b: ['阿博'], aIds: ['u1'], bIds: [i <= 2 ? 'u2' : 'u9'], winner: 'a', sets: [{ a: 6, b: 3 }] });
  }
  rawMatches.push({ _id: 'old1', date: '2026-09-20', type: 'single', a: ['小陈'], b: ['阿博'], aIds: ['u3'], bIds: ['u2'], winner: 'a', sets: [{ a: 6, b: 4 }] });
  const ms = ID.normalizeMatches(rawMatches, players);

  const stopRec = C.cleanStop({ date: '2026-11-14', kind: 'weekly', format: 'single', scoreVersion: 2, pointGroup: 'open', places: { champion: ['u1'], runnerUp: ['u2'], semis: [['u3']], floor: [] } }, '2026-11-26').rec;
  const stops = [Object.assign({ id: 'st1', status: 'published' }, stopRec, { results: C.results(stopRec, () => 'm') })];

  const rep = Ops.opsReport({ draws, matches: ms, players, members, stops, today: '2026-11-26', year: 2026 });
  assert.deepStrictEqual([rep.overview.settledDraws, rep.overview.formedTotal, rep.overview.formRate], [2, 1, 50]);
  // 当天还在报名的不算；因报名人数不够删除的（云端 opsDroppedDraws）算没成局，按时段、水平归档
  const today = draws.concat([{ _id: 'd4', date: '2026-11-26', startTime: '19:00', status: 'signup', entrants: [] }]);
  const rep2 = Ops.opsReport({ draws: today, matches: ms, players, members, stops, today: '2026-11-26', year: 2026, dropped: [{ date: '2026-11-15', startTime: '10:00', level: null }] });
  assert.deepStrictEqual([rep2.overview.settledDraws, rep2.overview.formedTotal, rep2.overview.formRate], [3, 1, 33]);
  assert.deepStrictEqual(rep2.bySlot.find((b) => b.id === 'we_am'), { id: 'we_am', label: '周末上午', total: 2, formed: 1, rate: 50, avgPeople: 4 });
  assert.ok(rep2.byLevel.some((b) => b.id === 'none' && b.total === 1 && b.formed === 0));
  assert.deepStrictEqual([rep.overview.totalMembers, rep.overview.hotCount, rep.overview.active30, rep.overview.warmCount, rep.overview.coldCount], [4, 1, 2, 1, 1]);
  assert.strictEqual(rep.overview.active30Rate, 50);
  assert.strictEqual(rep.overview.active90Rate, 75);
  // 报表内容检查
  assert.match(rep.exports.summaryText, /LULU 网球 · 2026 年度运营汇总报表/);
  assert.match(rep.exports.summaryText, /小安/);
  assert.match(rep.exports.membersCsv, /^昵称,性别,比赛等级/);
  assert.match(rep.exports.cupCsv, /单打年终榜,1,小安/);
  // 遭遇赛单独一个榜：CSV 和年度总结都要有；没有的一段跳过、编号接着排
  const enc = Ops.opsReport({ draws, matches: ms, players, members, today: '2026-11-26', year: 2026, stops: stops.map((s) => Object.assign({}, s, { kind: 'encounter' })) });
  assert.match(enc.exports.cupCsv, /遭遇赛积分榜,1,小安/);
  assert.ok(!/年终榜/.test(enc.exports.cupCsv));
  assert.match(enc.exports.summaryText, /\n三、2026 遭遇赛积分榜 Top10\n1\. 小安/);
  assert.ok(!/俱乐部|决赛|签表/.test(rep.exports.summaryText + rep.exports.membersCsv + rep.exports.cupCsv));
});

test('运营统计年份（2026-12-04）：只有活动记录的往年也能选、能导出——因人数不够删掉的、普通活动都算；还没到日期的报名中活动不带出年份', () => {
  const base = { draws: [], matches: [], players: [], members: [], stops: [], today: '2026-12-04' };
  const rep = Ops.opsReport(Object.assign({}, base, { year: 2025, dropped: [{ date: '2025-06-07', startTime: '10:00', level: null }] }));
  assert.deepStrictEqual([rep.year, rep.years], [2025, [2026, 2025]]);
  assert.match(rep.exports.summaryText, /LULU 网球 · 2025 年度运营汇总报表/);
  assert.match(rep.exports.summaryText, /年度活动：共 1 场，成局 0 场/);
  const rep2 = Ops.opsReport(Object.assign({}, base, { year: 2024, draws: [{ _id: 'o1', date: '2024-05-01', startTime: '09:00', status: 'drawn', entrants: ['甲', '乙'] }] }));
  assert.deepStrictEqual([rep2.year, rep2.years], [2024, [2026, 2024]]);
  assert.match(rep2.exports.summaryText, /年度活动：共 1 场，成局 1 场/);
  const rep3 = Ops.opsReport(Object.assign({}, base, { draws: [{ _id: 'n1', date: '2027-01-09', status: 'signup', entrants: [] }] }));
  assert.deepStrictEqual([rep3.year, rep3.years], [2026, [2026]]);
});

test('新页面与入口合规：禁分享、零俱乐部字样、成员管理已用「运营统计」替换「数据核对」', () => {
  const app = JSON.parse(read('app.json'));
  assert.ok(app.subpackages.find((s) => s.root === 'pkg-tools').pages.includes('racket-lab/racket-lab'));
  assert.ok(!app.subpackages.find((s) => s.root === 'pkg-manage').pages.includes('ops/ops'));
  const cfg = JSON.parse(read('pkg-tools/racket-lab/racket-lab.json'));
  const js = read('pkg-tools/racket-lab/racket-lab.js');
  const xml = read('pkg-tools/racket-lab/racket-lab.wxml');
  assert.strictEqual(cfg.enableShareAppMessage, false);
  assert.strictEqual(cfg.enableShareTimeline, false);
  assert.ok(/wx\.hideShareMenu\(/.test(js) && !/onShareAppMessage|onShareTimeline/.test(js));
  assert.ok(!/俱乐部/.test(xml + js));
  assert.ok(/openLab/.test(read('pages/racket/racket.wxml')));
  // 2026-12-03 起训练打卡和短板在自己的页面（成长档案只留入口格子），赛季目标仍在成长档案的弹层里
  assert.ok(/openTrainSheet/.test(read('pkg-manage/training/training.wxml')) && /goTraining/.test(read('pkg-manage/growth/growth.wxml')) && /openGoalSheet/.test(read('pkg-manage/growth/growth.wxml')));
  assert.ok(app.subpackages.find((s) => s.root === 'pkg-manage').pages.includes('training/training'));
  assert.ok(/saveCurrentAsTemplate/.test(read('pkg-manage/draw-new/draw-new.wxml')));
  const memXml = read('pkg-manage/members/members.wxml');
  const memJs = read('pkg-manage/members/members.js');
  assert.ok(/data-v="ops"[^>]*>运营统计</.test(memXml) && !/数据核对|runAudit|auditSignups/.test(memXml + memJs));
  assert.ok(!/俱乐部/.test(memXml + memJs));
});

test('运营统计：只打开过小程序、没留过昵称的不算成员，不拉低活跃率；有昵称或资料名字的照常算', () => {
  const players = [{ uid: 'u1', name: '小安', gender: 'm', level: 3 }, { uid: 'u2', name: '阿博', gender: 'm', level: 3 }];
  const matches = ID.normalizeMatches([{ _id: 'r1', date: '2026-12-01', type: 'single', a: ['小安'], b: ['阿博'], aIds: ['u1'], bIds: ['u2'], winner: 'a', sets: [{ a: 6, b: 3 }] }], players);
  const visitors = ['v1', 'v2', 'v3'].map((uid) => ({ uid, name: '', nickname: '' }));
  const members = [{ uid: 'u1', nickname: '小安' }, { uid: 'u2', nickname: '' }].concat(visitors);
  const rep = Ops.opsReport({ draws: [], matches, players, members, stops: [], today: '2026-12-04', year: 2026 });
  assert.deepStrictEqual([rep.overview.totalMembers, rep.overview.active30, rep.overview.active30Rate], [2, 2, 100]);
  assert.ok(!/成员 v/.test(rep.exports.membersCsv));
  assert.strictEqual(rep.exports.membersCsv.trim().split('\n').length, 3, '表头加两位成员');
});

test('装备实验室：从球拍详情删拍、加记录返回后重读；正在对比的那支被删了换成还在的', async () => {
  const fs = require('fs'), vm = require('vm'), path = require('path'), { createRequire } = require('module');
  const file = path.join(__dirname, '../pkg-tools/racket-lab/racket-lab.js');
  let def, rackets = ['r1', 'r2', 'r3'].map((id, i) => ({ id, no: i + 1, brand: 'wilson', model: 'Blade', status: 'main' }));
  const deps = {
    '../../utils/db': { cachedOpenid: () => 'me', cachedMatches: () => [], matchesShared: async () => [], myOpenid: async () => 'me' },
    '../../utils/rackets': { load: async () => ({ rackets, logs: [] }), cachedList: () => null },
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: (id) => deps[id] || createRequire(file)(id), wx: { hideShareMenu() {} }, console, Page: (d) => { def = d; } });
  const p = Object.assign({}, def, { data: JSON.parse(JSON.stringify(def.data)), setData(o, cb) { Object.assign(this.data, o); if (cb) cb(); } });
  const wait = () => new Promise((r) => setTimeout(r, 5));
  p.onLoad({}); p.onShow(); await wait();
  assert.deepStrictEqual([p.data.sideA.id, p.data.sideB.id], ['r1', 'r2']);
  rackets = rackets.slice(1);
  p.onShow(); await wait();
  assert.deepStrictEqual([p.data.myOptions.length, p.data.sideA.id, p.data.sideB.id], [2, 'r3', 'r2']);
  rackets = [];
  p.onShow(); await wait();
  assert.deepStrictEqual([p.data.sideA.id, p.data.sideA.name, p.data.sideB.name], [undefined, 'Blade 98 16×19', 'EZONE 100']);
});

module.exports = T;
