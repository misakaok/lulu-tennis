// 活动详情「场地」：按场地 × 开打时间排某一天的场次（utils/court-plan.js）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const CP = require('../utils/court-plan');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const read = (f) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');
const it = (key, slot, extra) => Object.assign({ key, stage: '第 1 轮', aText: '甲' + key, bText: '乙' + key, slot, done: false, ready: true, mine: false }, extra);

test('场地：有一场单独排过时间或场地就有这一页；开打时间只认单场安排、没有的放「时间待定」；场地没单独排的沿用活动场地；连场地都没有的只计数', () => {
  const d = { date: '2026-12-06', venue: '6 号场' };
  const items = [
    it('a', { date: '', time: '14:00', court: '7 号场' }),
    it('b', { date: '', time: '14:00', court: '' }),             // 沿用活动场地 6 号场
    it('c', { date: '', time: '15:30', court: '5 号场' }, { done: true, score: '6:4' }),
    it('d', { date: '', time: '', court: '5 号场' }),             // 没有开打时间 → 时间待定
    it('e', null),                                                // 没安排 → 活动场地、时间待定
    it('f', { date: '', time: '15:30', court: '7 号场' }, { mine: true }),
  ];
  const p = CP.courtPlan(d, items, '', '2026-12-01');
  assert.strictEqual(p.count, 6);
  assert.strictEqual(p.missing, 0);
  assert.deepStrictEqual(p.courts, ['5 号场', '6 号场', '7 号场'], '按场地编号排（不是按字符串）');
  assert.deepStrictEqual(p.rows.map((r) => [r.time, r.tbd]), [['14:00', false], ['15:30', false], ['', true]], '时间待定排最后');
  const cell = (t, c) => p.rows.find((r) => r.time === t).cells.find((x) => x.court === c).list.map((b) => b.key + ':' + b.st);
  assert.deepStrictEqual(cell('14:00', '6 号场'), ['b:ready']);
  assert.deepStrictEqual(cell('15:30', '5 号场'), ['c:done']);
  assert.deepStrictEqual(cell('15:30', '7 号场'), ['f:mine']);
  assert.deepStrictEqual(cell('14:00', '5 号场'), []);
  assert.deepStrictEqual(cell('', '5 号场'), ['d:ready']);
  assert.deepStrictEqual(cell('', '6 号场'), ['e:ready']);
  assert.strictEqual(p.rows[1].cells[0].list[0].score, '6:4');
  assert.deepStrictEqual(p.days, [], '只有一天不显示日期');

  // 只单独排了场地、没排时间也有这一页
  const courtOnly = CP.courtPlan({ date: '2026-12-06' }, [it('x', { court: '3 号场' }), it('y', null)], '', '');
  assert.deepStrictEqual([courtOnly.count, courtOnly.missing, courtOnly.rows.length, courtOnly.rows[0].tbd], [1, 1, 1, true], '没有场地的那场只计数');
  // 一场都没单独安排过（只有活动场地 / 只排了日期）：没有这一页
  assert.strictEqual(CP.courtPlan(d, [it('x', null), it('y', null)], '', '').count, 0);
  assert.strictEqual(CP.courtPlan(d, [it('x', { date: '2026-12-07', time: '', court: '' })], '', '').count, 0, '只排了日期不算');
  // 排了时间但活动和这一场都没有场地：放不进任何一列
  const none = CP.courtPlan({ date: '2026-12-06' }, [it('x', { date: '', time: '14:00', court: '' })], '', '');
  assert.deepStrictEqual([none.count, none.missing, none.rows.length], [0, 1, 0]);
  // 对阵待定的场次也能排（单场安排可以先排好）
  assert.strictEqual(CP.courtPlan(d, [it('t', { time: '18:00' }, { ready: false, aText: '', bText: '' })], '', '').rows[0].cells[0].list[0].st, 'tbd');
});

test('场地：同一片场地同一时间排了两场（冲突只提示不拦截）叠在同一格；跨几天时默认今天，否则第一个还有没打完场次的日子', () => {
  const d = { date: '2026-12-06', venue: '' };
  const items = [
    it('a', { date: '2026-12-06', time: '14:00', court: '3 号场' }, { done: true }),
    it('b', { date: '2026-12-07', time: '09:00', court: '3 号场' }),
    it('c', { date: '2026-12-07', time: '09:00', court: '3 号场' }),
    it('d', { date: '2026-12-08', time: '10:00', court: '4 号场' }),
  ];
  const p = CP.courtPlan(d, items, '', '2026-12-01');
  assert.strictEqual(p.day, '2026-12-07', '12-06 都打完了');
  assert.deepStrictEqual(p.rows[0].cells[0].list.map((b) => b.key), ['b', 'c']);
  assert.deepStrictEqual(p.days.map((x) => [x.date, x.on]), [['2026-12-06', false], ['2026-12-07', true], ['2026-12-08', false]]);
  assert.ok(/^12月6日 周/.test(p.days[0].text));
  assert.strictEqual(CP.courtPlan(d, items, '', '2026-12-08').day, '2026-12-08', '今天有就看今天');
  assert.strictEqual(CP.courtPlan(d, items, '2026-12-06', '2026-12-08').day, '2026-12-06', '用户选过的日子优先');
  assert.strictEqual(CP.courtPlan(d, items, '2026-12-31', '2026-12-08').day, '2026-12-08', '选的日子已经没有场次就重新选');
});

test('活动详情页：有能排进来的场次才多一个「场地」标签；点场次和场次列表一样进录分页；只整理现有数据', () => {
  const js = read('pages/draw-view/draw-view.js'), xml = read('pages/draw-view/draw-view.wxml'), cp = read('utils/court-plan.js');
  assert.ok(/CP\.courtPlan\(d, items/.test(js), '和场次列表同一份数据');
  assert.ok(/wx:if="\{\{plan\.count\}\}"[^>]*data-v="courts"/.test(xml), '没有可排的场次不显示标签');
  assert.ok(/tab === 'courts' && !plan\.count \? 'schedule'/.test(js), '标签消失时退回场次');
  const part = xml.slice(xml.indexOf('<!-- 场地：'), xml.indexOf('</scroll-view>'));
  assert.ok(/bindtap="tapItem"/.test(part));
  assert.ok(!/require\('\.\/(db|cloud)'\)/.test(cp), '不另外读写');
});

test('一键智能排场（utils/auto-slot.js）：零场地冲突、零同人同时出场、阶段轮次不倒挂、遭遇赛同对抗可并行、保留已排场次与重排全部', () => {
  const AS = require('../utils/auto-slot');
  const SC = require('../utils/slot-conflict');
  const E = require('../utils/event');

  // 1. 4 人循环＋淘汰：A/B 两组各 3 人 + 4 强 + 最后一轮，2 片场地
  const gA = { name: 'A 组', members: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] };
  const gB = { name: 'B 组', members: [{ name: '丁' }, { name: '戊' }, { name: '己' }] };
  const uidOf = { 甲: 'u1', 乙: 'u2', 丙: 'u3', 丁: 'u4', 戊: 'u5', 己: 'u6' };
  const d = {
    _id: 'as1', mode: 'groups_ko', type: 'single', groupCount: 2, advance: 2, size: 4,
    status: 'drawn', date: '2026-12-20', startTime: '14:00', setGames: 4,
    entrants: ['甲', '乙', '丙', '丁', '戊', '己'], groups: [gA, gB], uidOf, slots: {},
  };
  assert.strictEqual(AS.defaultStep(d), 25, '4 局默认 25 分钟');
  const plan = AS.autoSchedule(d, [], uidOf, { date: '2026-12-20', startTime: '14:00', stepMins: 25, courts: ['2 号场', '1 号场'] });
  const totalUnfinished = E.scheduleOf(d, []).filter((x) => !x.done).length;
  assert.strictEqual(plan.count, totalUnfinished, '全部未完赛场次均排入');
  assert.strictEqual(plan.overflow, 0);
  // 任意两场经 slot-conflict 校验均零冲突
  const withSlots = Object.assign({}, d, { slots: plan.slots });
  Object.keys(plan.slots).forEach((k) => {
    const hits = SC.slotConflicts(withSlots, [], uidOf, k, plan.slots[k]);
    assert.deepStrictEqual(hits, [], `场次 ${k} 应零冲突`);
  });
  // 分组循环全部开打时间严格早于单淘汰第 1 轮，单淘汰第 1 轮严格早于最后一轮
  const maxGroup = Math.max(...plan.list.filter((x) => /^g\d+-/.test(x.key)).map((x) => AS.toMins(x.time)));
  const minKo0 = Math.min(...plan.list.filter((x) => x.key.startsWith('k0-')).map((x) => AS.toMins(x.time)));
  const maxKo0 = Math.max(...plan.list.filter((x) => x.key.startsWith('k0-')).map((x) => AS.toMins(x.time)));
  const koFinal = AS.toMins(plan.list.find((x) => x.key === 'k1-0').time);
  assert.ok(maxGroup < minKo0, '分组循环排完再开单淘汰');
  assert.ok(maxKo0 < koFinal, '4 强排完再开最后一轮');

  // 2. 仅排未安排 vs 重排全部：已有安排保留不动且新排场次自动避开已占用时间/场地/球员
  const partial = Object.assign({}, d, { slots: { 'g0-1-2': { date: '', time: '14:00', court: '1 号场' } } });
  const keepPlan = AS.autoSchedule(partial, [], uidOf, { date: '2026-12-20', startTime: '14:00', stepMins: 25, courts: ['1 号场', '2 号场'], overwrite: false });
  assert.strictEqual(keepPlan.kept, 1);
  assert.strictEqual(keepPlan.slots['g0-1-2'], undefined, '已排场次不覆盖');
  const merged = Object.assign({}, partial, { slots: Object.assign({}, partial.slots, keepPlan.slots) });
  Object.keys(merged.slots).forEach((k) => {
    assert.deepStrictEqual(SC.slotConflicts(merged, [], uidOf, k, merged.slots[k]), [], `合并后场次 ${k} 零冲突`);
  });
  const overPlan = AS.autoSchedule(partial, [], uidOf, { date: '2026-12-20', startTime: '14:00', stepMins: 25, courts: ['1 号场', '2 号场'], overwrite: true });
  assert.strictEqual(overPlan.kept, 0);
  assert.strictEqual(overPlan.count, totalUnfinished);

  // 3. 遭遇赛同一次未公布对抗的 1 单 1 双可并行安排在同一波次的两片场地上
  const teamDraw = {
    _id: 'tm1', mode: 'bracket', type: 'team', size: 2, status: 'drawn', date: '2026-12-20', startTime: '10:00',
    entrants: ['甲 / 乙 / 丙', '丁 / 戊 / 己'],
    teams: { '甲 / 乙 / 丙': ['甲', '乙', '丙'], '丁 / 戊 / 己': ['丁', '戊', '己'] },
    lines: [{ name: '甲 / 乙 / 丙' }, { name: '丁 / 戊 / 己' }],
    uidOf, slots: {},
  };
  const teamPlan = AS.autoSchedule(teamDraw, [], uidOf, { date: '2026-12-20', startTime: '10:00', stepMins: 30, courts: ['1 号场', '2 号场'] });
  assert.strictEqual(teamPlan.count, 2);
  assert.strictEqual(teamPlan.list[0].time, '10:00');
  assert.strictEqual(teamPlan.list[1].time, '10:00', '遭遇赛同一对抗的单双打可同一时间分两片场地同时开打');
  assert.notStrictEqual(teamPlan.list[0].court, teamPlan.list[1].court);

  // 4. 边界：非整步长固定场次（14:10）与时间窗重叠避让；较晚手动固定分组赛（16:00）防单淘汰倒挂
  const tricky = Object.assign({}, d, {
    slots: {
      'g0-1-2': { date: '', time: '14:10', court: '1 号场' }, // 与 14:00(步长25分) 重叠
      'g1-1-2': { date: '', time: '16:00', court: '2 号场' }, // 较晚的分组赛，单淘汰不能早于 16:25
    },
  });
  const trickyPlan = AS.autoSchedule(tricky, [], uidOf, { date: '2026-12-20', startTime: '14:00', stepMins: 25, courts: ['1 号场', '2 号场'], overwrite: false });
  assert.strictEqual(trickyPlan.kept, 2);
  const at1400 = trickyPlan.list.filter((x) => x.time === '14:00');
  assert.ok(at1400.every((x) => x.court !== '1 号场'), '14:00 绝不能把 1 号场再排给别的比赛（14:10 已占用）');
  assert.ok(at1400.every((x) => !/乙|丙/.test(x.a + x.b)), '14:10 出场的球员（乙/丙）绝不能同时排在 14:00');
  const koMin = Math.min(...trickyPlan.list.filter((x) => x.key.startsWith('k0-')).map((x) => AS.toMins(x.time)));
  assert.ok(koMin >= AS.toMins('16:25'), `单淘汰必须在最晚固定分组赛(16:00+25m)之后开打，实际=${AS.fmtMins(koMin)}`);

  // 5. 回归：遭遇赛未公布阵容时，不同对抗涉及同一支队伍绝不同时撞场；预览显示队名而非「待定 vs 待定」
  const teamGroupDraw = {
    _id: 'tm2', mode: 'groups', type: 'team', groupCount: 1, status: 'drawn', date: '2026-12-20', startTime: '10:00',
    entrants: ['甲 / 乙 / 丙', '丁 / 戊 / 己', '庚 / 辛 / 壬'],
    teams: { '甲 / 乙 / 丙': ['甲', '乙', '丙'], '丁 / 戊 / 己': ['丁', '戊', '己'], '庚 / 辛 / 壬': ['庚', '辛', '壬'] },
    groups: [{ name: 'A 组', members: [{ name: '甲 / 乙 / 丙' }, { name: '丁 / 戊 / 己' }, { name: '庚 / 辛 / 壬' }] }],
    uidOf: { 甲: 'u1', 乙: 'u2', 丙: 'u3', 丁: 'u4', 戊: 'u5', 己: 'u6', 庚: 'u7', 辛: 'u8', 壬: 'u9' },
    slots: {},
  };
  // 4 片场地同时可用：3 支队任意两场不同对抗都共享同一支队，每波次最多只能打 1 次对抗（1 单 + 1 双共 2 场）
  const tgPlan = AS.autoSchedule(teamGroupDraw, [], teamGroupDraw.uidOf, { date: '2026-12-20', startTime: '10:00', stepMins: 30, courts: ['1 号场', '2 号场', '3 号场', '4 号场'] });
  assert.strictEqual(tgPlan.count, 6);
  assert.strictEqual(tgPlan.waves.length, 3, '3 支队未公布阵容时，每波次只能排 1 次对抗（同队不同对抗绝不撞场）');
  tgPlan.waves.forEach((w) => {
    assert.strictEqual(w.items.length, 2, '每次对抗的 1 单 1 双并行排在同一波次');
    assert.strictEqual(w.items[0].key.slice(0, -1), w.items[1].key.slice(0, -1), '同一波次的两场属于同一次对抗');
    assert.ok(!/待定 vs 待定/.test(w.items[0].vs), '未公布阵容预览显示双方队名，而非待定 vs 待定');
  });
  // 单淘汰待定场次预览显示「A 组第 1」等来源标签而非全写「待定 vs 待定」
  const koPreview = plan.list.find((x) => x.key === 'k0-0');
  assert.ok(koPreview && /组第/.test(koPreview.a) && /组第/.test(koPreview.b), `待定单淘汰预览应带来源标签，实际=${koPreview && koPreview.a} vs ${koPreview && koPreview.b}`);

  // 6. 回归：重排全部（overwrite: true）且超出 23:59 溢出时，clearSlots 清掉溢出场次的旧安排以防撞场
  const firstKey = plan.list[0].key;
  const late = Object.assign({}, d, {
    slots: {
      [firstKey]: { date: '', time: '23:30', court: '1 号场' },
      'k0-0': { date: '', time: '23:30', court: '2 号场' },
      'k1-0': { date: '', time: '23:45', court: '1 号场' },
    },
  });
  const latePlan = AS.autoSchedule(late, [], uidOf, { date: '2026-12-20', startTime: '23:30', stepMins: 30, courts: ['1 号场', '2 号场'], overwrite: true });
  assert.ok(latePlan.overflow > 0, '23:30 起排完整循环+淘汰必然溢出当天 23:59');
  assert.strictEqual(latePlan.clearSlots['k0-0'], null, '溢出且原有安排的场次通过 clearSlots 清空');
  assert.strictEqual(latePlan.clearSlots['k1-0'], null);
  assert.ok(latePlan.slots[firstKey] && latePlan.clearSlots[firstKey] === undefined, '已成功重排的场次不放入 clearSlots');
  Object.keys(latePlan.slots).forEach((k) => assert.strictEqual(latePlan.clearSlots[k], undefined, 'slots 与 clearSlots 绝不重叠'));
});

// 8 队活动：type 单打 / 双打 / 遭遇赛；mode bracket / groups_ko（2 组）
function eight(type, mode) {
  const teams = {}, entrants = [];
  for (let i = 1; i <= 8; i++) {
    const m = (type === 'team' ? ['甲', '乙', '丙'] : type === 'double' ? ['甲', '乙'] : ['甲']).map((x) => x + i);
    entrants.push(m.join(' / ')); teams[m.join(' / ')] = m;
  }
  const d = { _id: 'e8', mode, type, size: mode === 'bracket' ? 8 : 4, groupCount: 2, advance: 2, status: 'drawn', date: '2026-12-26', startTime: '09:00', entrants, teams, slots: {} };
  if (mode === 'bracket') d.lines = entrants.map((name) => ({ name }));
  else d.groups = ['A 组', 'B 组'].map((name, g) => ({ name, members: entrants.slice(g * 4, g * 4 + 4).map((n) => ({ name: n })) }));
  return d;
}
const C4 = ['1 号场', '2 号场', '3 号场', '4 号场'];

test('一键智能排场 · 分区固定场地：上半区 1、2 号场，下半区 3、4 号场，决赛不分区；小组也能各用各的场地；分法能自己改', () => {
  const AS = require('../utils/auto-slot');
  const run = (d, o) => AS.autoSchedule(d, [], {}, Object.assign({ startTime: '09:00', stepMins: 30, courts: C4 }, o));
  const courtsOf = (r, re) => Array.from(new Set(r.list.filter((x) => re.test(x.key)).map((x) => x.court))).sort();
  ['single', 'double', 'team'].forEach((type) => {
    const d = eight(type, 'bracket');
    assert.deepStrictEqual(AS.zonesOf(d, []).map((z) => z.name), ['上半区', '下半区']);
    const r = run(d, { layout: 'zone' });
    assert.strictEqual(r.count, type === 'team' ? 14 : 7);
    assert.ok(courtsOf(r, /^(0-[01]|1-0)[sd]?$/).every((c) => ['1 号场', '2 号场'].includes(c)), type + ' 上半区（1/4 决赛前两场和半决赛第一场）只用 1、2 号场');
    assert.ok(courtsOf(r, /^(0-[23]|1-1)[sd]?$/).every((c) => ['3 号场', '4 号场'].includes(c)), type + ' 下半区只用 3、4 号场');
    assert.strictEqual(courtsOf(r, /^2-0/).length, type === 'team' ? 2 : 1, '决赛照排');
  });
  // 自己改分法；分区里不在可用场地里的不算，一片都不剩就用默认分法
  const d = eight('team', 'bracket');
  const own = run(d, { layout: 'zone', zoneCourts: { up: ['4 号场'], down: ['9 号场'] } });
  assert.deepStrictEqual(courtsOf(own, /^(0-[01]|1-0)/), ['4 号场']);
  assert.deepStrictEqual(courtsOf(own, /^(0-[23]|1-1)/), ['3 号场', '4 号场']);
  // 小组赛＋淘汰赛：小组和半区都能分
  const g = eight('team', 'groups_ko');
  assert.deepStrictEqual(AS.zonesOf(g, []).map((z) => z.name), ['A 组', 'B 组', '上半区', '下半区']);
  const gr = run(g, { layout: 'zone' });
  assert.deepStrictEqual([courtsOf(gr, /^g0-/), courtsOf(gr, /^g1-/), courtsOf(gr, /^k0-0/), courtsOf(gr, /^k0-1/)], [C4.slice(0, 2), C4.slice(2), C4.slice(0, 2), C4.slice(2)]);
  assert.strictEqual(gr.overflow, 0);
  // 场地比小组少：轮着共用；遭遇赛两片一段
  const zs = ['g0', 'g1', 'g2'].map((id) => ({ id }));
  assert.deepStrictEqual(AS.splitCourts({ type: 'double' }, zs, C4.slice(0, 2)), { g0: ['1 号场'], g1: ['2 号场'], g2: ['1 号场'] });
  assert.deepStrictEqual(AS.splitCourts({ type: 'team' }, zs, C4), { g0: C4.slice(0, 2), g1: C4.slice(2), g2: C4.slice(0, 2) });
  // 只有一场决赛、四人轮转、单个小组：没得分
  assert.deepStrictEqual(AS.zonesOf(Object.assign(eight('single', 'bracket'), { size: 2, lines: [{ name: '甲1' }, { name: '甲2' }] }), []), []);
  assert.deepStrictEqual(AS.zonesOf(Object.assign(eight('single', 'groups_ko'), { mode: 'groups', groupCount: 1, groups: [{ name: 'A 组', members: [{ name: '甲1' }, { name: '甲2' }] }] }), []), []);
});

test('一键智能排场 · 遭遇赛：同一次对抗的单打、双打同时打、场地挨着；场地是单数时前后脚接着打，不拆开', () => {
  const AS = require('../utils/auto-slot');
  const d = eight('team', 'bracket');
  const ties = (r) => {
    const out = {};
    r.list.forEach((x) => { (out[x.key.slice(0, -1)] = out[x.key.slice(0, -1)] || []).push(x); });
    return Object.values(out);
  };
  const num = (c) => parseInt(c, 10);
  ['mix', 'zone'].forEach((layout) => ties(AS.autoSchedule(d, [], {}, { startTime: '09:00', stepMins: 30, courts: C4, layout })).forEach(([a, b]) => {
    assert.strictEqual(a.time, b.time);
    assert.strictEqual(Math.abs(num(a.court) - num(b.court)), 1);
  }));
  const odd = AS.autoSchedule(d, [], {}, { startTime: '09:00', stepMins: 30, courts: C4.slice(0, 3) });
  ties(odd).forEach(([a, b]) => assert.ok(Math.abs(AS.toMins(a.time) - AS.toMins(b.time)) <= 30));
  assert.strictEqual(odd.backToBack, 0, '同一次对抗的单打、双打不是同一批人，不算连打');
});

test('一键智能排场 · 弹层：连续选场地；换可用场地时分区重新平均分；点分区里的场地调整，至少留一片；排完再打开沿用上次的选择', async () => {
  const vm = require('vm');
  const { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js');
  let def; const saved = [], toasts = [];
  const db = { setFixtureSlots: async (id, slots, ver) => { saved.push([slots, ver]); return { slots }; } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: (id) => (id === '../../utils/db' ? db : createRequire(file)(id)), Page: (x) => { def = x; }, setTimeout, clearTimeout, console,
    wx: { showToast: (o) => toasts.push(o.title), showModal: (o) => { throw new Error(o.content); } },
  });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const v = Object.assign({}, def, { data: Object.assign(plain(def.data), { isOwner: true, matches: [] }), setData(p) { Object.assign(this.data, p); }, renderSchedule() {} });
  v.id = 'e8'; v.d = Object.assign(eight('team', 'bracket'), { drawVersion: 3 }); v.uidOf = {}; v.items = [];
  const tap = (dataset) => ({ currentTarget: { dataset } });
  const rows = () => plain(v.data.autoSlot.zoneRows).map((z) => [z.name, z.chips.filter((c) => c.on).map((c) => parseInt(c.name, 10))]);

  v.openAutoSlot();
  assert.strictEqual(v.data.autoSlot.zoneName, '按上下半区');
  assert.strictEqual(v.data.autoSlot.layout, 'mix');
  assert.strictEqual(v.data.autoSlot.courtChips.length, 11);
  v.autoSlotRange({ detail: { value: [3, 0] } }); // 反着选也认
  assert.deepStrictEqual(plain(v.data.autoSlot.courts), C4);
  v.autoSlotLayout(tap({ v: 'zone' }));
  assert.deepStrictEqual(rows(), [['上半区', [1, 2]], ['下半区', [3, 4]]]);
  v.autoSlotZone(tap({ z: 'up', c: '2 号场' }));
  v.autoSlotZone(tap({ z: 'up', c: '1 号场' }));
  assert.deepStrictEqual(rows()[0], ['上半区', [1]]);
  assert.deepStrictEqual(toasts, ['至少保留 1 片场地']);
  v.autoSlotCourt(tap({ c: '5 号场' }));
  assert.deepStrictEqual(rows(), [['上半区', [1, 2, 3]], ['下半区', [4, 5]]]);
  v.autoSlotCourt(tap({ c: '5 号场' }));
  await v.autoSlotApply();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0][1], 3);
  assert.strictEqual(saved[0][0]['0-0s'].court, '1 号场');
  assert.strictEqual(saved[0][0]['0-2s'].court, '3 号场');
  assert.strictEqual(v.data.autoSlot, null);
  v.openAutoSlot();
  assert.deepStrictEqual([v.data.autoSlot.layout, v.data.autoSlot.overwrite], ['zone', true]);
  assert.deepStrictEqual(rows(), [['上半区', [1, 2]], ['下半区', [3, 4]]]);
  // 活动改期后再打开：日期、开打时间用新的，场地和排法照旧
  v.d.date = '2026-12-27'; v.d.startTime = '14:00';
  v.openAutoSlot();
  assert.deepStrictEqual([v.data.autoSlot.date, v.data.autoSlot.startTime, v.data.autoSlot.layout, v.data.autoSlot.courts.length], ['2026-12-27', '14:00', 'zone', 4]);
  v.d.drawVersion = 4;
  v.openAutoSlot();
  assert.strictEqual(v.data.autoSlot.layout, 'mix', '重新分组后不沿用');
});

module.exports = T;
