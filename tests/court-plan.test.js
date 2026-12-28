// 活动详情「场地」：按场地 × 开打时间排某一天的场次（utils/court-plan.js）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const CP = require('../utils/court-plan');
const { withAsync, slotKitOn } = require('./async-require');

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
  assert.ok(/this\.data\.tab === 'courts' && !plan\.count\) \|\| \(this\.data\.tab === 'board' && E\.isRedblue\(d\)\) \? 'schedule'/.test(js), '标签消失时退回场次');
  const part = xml.slice(xml.indexOf('<!-- 场地：'), xml.indexOf('</scroll-view>'));
  assert.ok(/bindtap="tapItem"/.test(part));
  assert.ok(!/require\('\.\/(db|cloud)'\)/.test(cp), '不另外读写');
});

test('一键智能排场（pkg-manage/utils/auto-slot.js）：零场地冲突、零同人同时出场、阶段轮次不倒挂、遭遇赛同对抗可并行、保留已排场次与重排全部', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const SC = require('../pkg-manage/utils/slot-conflict');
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
  const AS = require('../pkg-manage/utils/auto-slot');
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
  // 只有一场决赛、单个小组：没得分
  assert.deepStrictEqual(AS.zonesOf(Object.assign(eight('single', 'bracket'), { size: 2, lines: [{ name: '甲1' }, { name: '甲2' }] }), []), []);
  assert.deepStrictEqual(AS.zonesOf(Object.assign(eight('single', 'groups_ko'), { mode: 'groups', groupCount: 1, groups: [{ name: 'A 组', members: [{ name: '甲1' }, { name: '甲2' }] }] }), []), []);
});

test('一键智能排场 · 遭遇赛：同一次对抗的单打、双打同时打、场地挨着；场地是单数时前后脚接着打，不拆开', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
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

test('一键智能排场 · 后面轮次已经固定了时间：前面的轮次必须在那之前打完，来不及的不排、说明原因，不排到决赛同时或之后', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const names = ['甲', '乙', '丙', '丁'];
  const run = (finalTime, o) => AS.autoSchedule({
    _id: 'cap', mode: 'bracket', type: 'single', size: 4, status: 'drawn', date: '2026-12-26', startTime: '09:30',
    entrants: names, lines: names.map((name) => ({ name })), slots: { '1-0': { date: '', time: finalTime, court: '3 号场' } },
  }, [], {}, Object.assign({ startTime: '09:30', stepMins: 30, courts: C4.slice(0, 2) }, o));
  const semis = (r) => r.list.map((x) => [x.key, x.time]);
  ['09:00', '09:30', '09:45'].forEach((t) => {
    const r = run(t);
    assert.deepStrictEqual([semis(r), r.kept, r.overflow, r.blocked], [[], 1, 2, 2], `决赛固定 ${t}`);
  });
  // 决赛固定 10:00：半决赛 09:30 打完紧接着就是决赛，严格不连打时不排；允许紧凑或决赛晚一波（10:30）就排得下
  assert.deepStrictEqual([semis(run('10:00')), run('10:00').overflow], [[], 2]);
  const loose = { strictNoBackToBack: false };
  assert.deepStrictEqual([semis(run('10:00', loose)), run('10:00', loose).overflow], [[['0-0', '09:30'], ['0-1', '09:30']], 0]);
  assert.deepStrictEqual([semis(run('10:30')), run('10:30').overflow], [[['0-0', '09:30'], ['0-1', '09:30']], 0]);
  // 只有一片场地时只排得下一场
  const one = run('10:00', Object.assign({ courts: ['1 号场'] }, loose));
  assert.deepStrictEqual([semis(one), one.overflow, one.blocked], [[['0-0', '09:30']], 1, 1]);
  // 决赛固定在前一天：这天不能再排半决赛；固定在后一天不影响；重排全部会连决赛一起重排
  const nextDay = run('09:00', { date: '2026-12-27' });
  assert.deepStrictEqual([nextDay.count, nextDay.overflow, nextDay.pastDay], [0, 2, 2]);
  assert.deepStrictEqual([run('09:00', { date: '2026-12-25' }).count, run('09:00', { date: '2026-12-25' }).overflow], [2, 0]);
  assert.deepStrictEqual(semis(run('09:00', { overwrite: true })), [['0-0', '09:30'], ['0-1', '09:30'], ['1-0', '10:30']]);
  // 超出 23:59 的不算「来不及」
  const late = run('09:00', { overwrite: true, startTime: '23:50' });
  assert.deepStrictEqual([late.count > 0, late.overflow > 0, late.blocked], [true, true, 0]);
});

test('一键智能排场 · 弹层：连续选场地；换可用场地时分区重新平均分；点分区里的场地调整，至少留一片；排完再打开沿用上次的选择', async () => {
  const vm = require('vm');
  const { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js');
  let def; const saved = [], toasts = [];
  const db = { setFixtureSlots: async (id, slots, ver) => { saved.push([slots, ver]); return { slots }; } };
  const wx = { showToast: (o) => toasts.push(o.title), showModal: (o) => { throw new Error(o.content); } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: withAsync((id) => (id === '../../utils/db' ? db : createRequire(file)(id))), Page: (x) => { def = x; }, setTimeout, clearTimeout, console,
    wx,
  });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const v = slotKitOn(Object.assign({}, def, { data: Object.assign(plain(def.data), { isOwner: true, matches: [] }), setData(p) { Object.assign(this.data, p); }, renderSchedule() {} }), wx);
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
  // 决赛已经固定在开打时间、前面的排不进去：说明原因，不说「都已排好」、不自动切到重排全部，点确定也不提交
  const names = ['甲', '乙', '丙', '丁'];
  v.d = { _id: 'cap', drawVersion: 9, mode: 'bracket', type: 'single', size: 4, status: 'drawn', date: '2026-12-26', startTime: '09:30', entrants: names, lines: names.map((name) => ({ name })), slots: { '1-0': { date: '', time: '09:30', court: '3 号场' } } };
  v.openAutoSlot();
  const p = v.data.autoSlot;
  assert.deepStrictEqual([p.overwrite, p.preview.summary, p.preview.warn], [false, '按现在的时间和场地排不进去', '2 场来不及在已排好的后面轮次之前打完']);
  await v.autoSlotApply();
  assert.deepStrictEqual([saved.length, toasts[toasts.length - 1]], [1, '排不进去，请调整时间或场地']);
});

test('一键智能排场 · 硬约束（不连打 + 固定单打/双打场地）+ 偏好（同半区相邻 + 场地负载均衡）+ 场次间隔', () => {
  const AS = require('../pkg-manage/utils/auto-slot');

  // 1. 遭遇赛 2 组 × 4 队、4 片场地：固定 1、2 单打 + 3、4 双打；严格不连打、零空场、各场地均衡
  const d = eight('team', 'groups_ko');
  const rFixed = AS.autoSchedule(d, [], {}, {
    startTime: '14:00', stepMins: 25, gapMins: 5, courts: C4,
    courtTypes: { '1 号场': 's', '2 号场': 's', '3 号场': 'd', '4 号场': 'd' },
  });
  assert.strictEqual(rFixed.count, 30);
  assert.strictEqual(rFixed.overflow, 0);
  assert.strictEqual(rFixed.typeBlocked, 0);
  assert.strictEqual(rFixed.backToBack, 0, '严格不连打：零连打');
  assert.strictEqual(rFixed.restWaves, 2, '小组赛自动交替轮休、零空场；只在小组赛后、半决赛后各歇一波');
  rFixed.list.forEach((x) => {
    if (x.key.endsWith('s')) assert.ok(['1 号场', '2 号场'].includes(x.court), `单打 ${x.key} 必须在固单场，实际 ${x.court}`);
    if (x.key.endsWith('d')) assert.ok(['3 号场', '4 号场'].includes(x.court), `双打 ${x.key} 必须在固双场，实际 ${x.court}`);
  });
  // 25 分单场 + 5 分间隔 = 30 分波次步长，8 波比赛 + 2 波休息，最后一波 18:30 开打，完赛 18:55（不含末尾间隔）
  assert.deepStrictEqual([rFixed.waves[0].time, rFixed.waves[1].time, rFixed.finishTime], ['14:00', '14:30', '18:55']);
  assert.ok(rFixed.loadSpread <= 1, `各场地负载均衡，实际差值=${rFixed.loadSpread}`);

  // 2. 固定单打/双打场地配置下：如果全是固单场地，双打场次明确报 typeBlocked，绝不违规塞进固单场
  const allSingle = AS.autoSchedule(d, [], {}, {
    startTime: '14:00', stepMins: 25, courts: C4,
    courtTypes: { '1 号场': 's', '2 号场': 's', '3 号场': 's', '4 号场': 's' },
  });
  assert.strictEqual(allSingle.typeBlocked, 15, '15 场双打无可用场地');
  assert.deepStrictEqual(allSingle.missingTypes, ['d']);
  assert.ok(allSingle.list.every((x) => /^g.*s$/.test(x.key)), '已排入的只有小组赛单打');
  assert.deepStrictEqual([allSingle.count, allSingle.held, allSingle.overflow], [12, 3, 18], '小组赛双打没排进去，淘汰赛单打也先不排');

  // 3. 遭遇赛按小组固定场地 + 1、2 固单 3、4 固双：splitCourts 自动给每组各配 1 固单 + 1 固双
  const zSplit = AS.splitCourts(d, AS.zonesOf(d, []), C4, { '1 号场': 's', '2 号场': 's', '3 号场': 'd', '4 号场': 'd' });
  assert.deepStrictEqual(zSplit.g0, ['1 号场', '3 号场']);
  assert.deepStrictEqual(zSplit.g1, ['2 号场', '4 号场']);

  // 4. 硬约束不连打 + 场地负载均衡：3 人单组循环 + 3 片场地 → 每两场之间自动插入轮休（0 连打），且 3 场均摊到 1/2/3 号场
  const g3 = {
    _id: 'g3', mode: 'groups', type: 'single', groupCount: 1, status: 'drawn', date: '2026-12-26', startTime: '10:00',
    entrants: ['甲', '乙', '丙'],
    groups: [{ name: 'A 组', members: [{ name: '甲' }, { name: '乙' }, { name: '丙' }] }],
    slots: {},
  };
  const strict3 = AS.autoSchedule(g3, [], {}, { startTime: '10:00', stepMins: 30, courts: ['1 号场', '2 号场', '3 号场'] });
  assert.strictEqual(strict3.count, 3);
  assert.strictEqual(strict3.backToBack, 0, '严格不连打');
  assert.strictEqual(strict3.restWaves, 2, '3 人单组两两共享球员，自动穿插 2 轮休息');
  assert.deepStrictEqual(strict3.list.map((x) => x.time), ['10:00', '11:00', '12:00']);
  assert.strictEqual(strict3.loadSpread, 0, '3 场均衡分到 3 片场地，不堆在 1 号场');
  assert.deepStrictEqual(strict3.list.map((x) => x.court).sort(), ['1 号场', '2 号场', '3 号场']);

  // 允许紧凑（strictNoBackToBack: false）：不插休息波次，连续排完并如实统计连打人次
  const compact3 = AS.autoSchedule(g3, [], {}, { startTime: '10:00', stepMins: 30, courts: ['1 号场', '2 号场', '3 号场'], strictNoBackToBack: false });
  assert.deepStrictEqual(compact3.list.map((x) => x.time), ['10:00', '10:30', '11:00']);
  assert.strictEqual(compact3.restWaves, 0);
  assert.ok(compact3.backToBack > 0);

  // 5. 弹层交互：场次间隔、场地类型（普通 → 固单 → 固双 → 普通）、严格不连打切换，以及单场手调实时重校验不连打与场地类型
  const vm = require('vm');
  const { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js');
  let def;
  const db = { setFixtureSlots: async (id, slots) => ({ slots }) };
  const wx = { showToast() {}, showModal() {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: withAsync((id) => (id === '../../utils/db' ? db : createRequire(file)(id))), Page: (x) => { def = x; }, setTimeout, clearTimeout, console,
    wx,
  });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const v = slotKitOn(Object.assign({}, def, { data: Object.assign(plain(def.data), { isOwner: true, matches: [] }), setData(p) { Object.assign(this.data, p); }, renderSchedule() {} }), wx);
  v.id = 'tm8'; v.d = Object.assign(eight('team', 'groups_ko'), { drawVersion: 1 }); v.uidOf = {}; v.items = [];
  const tap = (dataset) => ({ currentTarget: { dataset } });
  v.openAutoSlot();
  v.autoSlotRange({ detail: { value: [0, 3] } });
  v.autoSlotGap(tap({ g: 5 }));
  assert.strictEqual(v.data.autoSlot.gapMins, 5);
  v.autoSlotCourtType(tap({ c: '1 号场' }));
  assert.strictEqual(v.data.autoSlot.courtTypes['1 号场'], 's');
  v.autoSlotCourtType(tap({ c: '1 号场' }));
  assert.strictEqual(v.data.autoSlot.courtTypes['1 号场'], 'd');
  v.autoSlotCourtType(tap({ c: '1 号场' }));
  assert.strictEqual(v.data.autoSlot.courtTypes['1 号场'], undefined);
  // 全设为固单后明确提示无匹配场地
  C4.forEach((c) => v.autoSlotCourtType(tap({ c })));
  assert.strictEqual(v.data.autoSlot.preview.overflow, 18);
  assert.strictEqual(v.data.autoSlot.preview.warn, '15 场双打没有匹配类型的场地，3 场要等前面的轮次排完才能排');
  // 还原 1、2 固单 + 3、4 固双并保存，再测试单场调场实时重校验
  ['3 号场', '4 号场'].forEach((c) => v.autoSlotCourtType(tap({ c })));
  assert.strictEqual(v.data.autoSlot.preview.overflow, 0);
  v.autoSlotNoB2B(tap({ v: '0' }));
  assert.strictEqual(v.data.autoSlot.strictNoBackToBack, false);
  v.autoSlotNoB2B(tap({ v: '1' }));
  assert.strictEqual(v.data.autoSlot.strictNoBackToBack, true);
  // 实时重校验：把一场双打调到固单 1 号场，slotEdit.warnings 立即给出提示
  v.autoLast = { ver: 1, when: v.whenOf(), cfg: { stepMins: 25, gapMins: 5, courtTypes: { '1 号场': 's' } } };
  v.items = [{ key: 'g0-0-1d', stage: 'A 组 · 第 1 轮 · 双打', aText: '甲1 / 乙1 / 丙1', bText: '甲2 / 乙2 / 丙2', slot: null }];
  v.planSlot(tap({ key: 'g0-0-1d' }));
  v.slotCourt({ detail: { value: 1 } }); // 1 号场（固单）
  assert.ok(v.data.slotEdit.warnings.some((w) => /固定单打/.test(w.text)), '手动调到不匹配类型场地时实时告警');
});

test('一键智能排场 · 对手没定的淘汰赛也不连打：晋级的人至少歇一波；不用歇的不空等；允许紧凑时预览不说「不连打」；手动改也提醒', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const SC = require('../pkg-manage/utils/slot-conflict');
  const run = (d, o) => AS.autoSchedule(d, [], {}, Object.assign({ startTime: '14:00', stepMins: 30, courts: C4.slice(0, 2) }, o));
  const d8 = eight('single', 'bracket');
  const times = (r) => r.waves.map((w) => w.time);
  assert.deepStrictEqual(times(run(d8)), ['14:00', '14:30', '15:30', '16:30']);
  const loose = run(d8, { strictNoBackToBack: false });
  assert.deepStrictEqual([times(loose), loose.maybeBackToBack], [['14:00', '14:30', '15:00', '15:30'], 3]);
  // 16 人 2 片场地：第一轮要打 4 波，先打完的早就歇够了，1/4 决赛接着打、不空等
  const names = Array.from({ length: 16 }, (_, i) => '球友' + i);
  const r16 = run(Object.assign(eight('single', 'bracket'), { size: 16, entrants: names, teams: {}, lines: names.map((name) => ({ name })) }));
  assert.deepStrictEqual(times(r16).slice(0, 5), ['14:00', '14:30', '15:00', '15:30', '16:00']);
  // 小组赛之后的第一轮、遭遇赛同样歇一波
  ['single', 'team'].forEach((type) => {
    const r = run(eight(type, 'groups_ko'), { courts: C4 });
    const at = (re, pick) => pick(...r.list.filter((x) => re.test(x.key)).map((x) => AS.toMins(x.time)));
    assert.ok(at(/^k0-/, Math.min) - at(/^g/, Math.max) >= 60, type);
    assert.ok(at(/^k1-/, Math.min) - at(/^k0-/, Math.max) >= 60, type);
  });
  // 对手定了就只看真正上场的人
  assert.strictEqual(AS.feedsInto(d8, { key: '0-1' }, { key: '1-0', tbdA: true, tbdB: true }), true);
  assert.strictEqual(AS.feedsInto(d8, { key: '0-1' }, { key: '1-0', tbdA: true, tbdB: false }), false);
  assert.strictEqual(AS.feedsInto(d8, { key: '0-2' }, { key: '1-0', tbdA: true, tbdB: true }), false);
  // 手动把半决赛提前到紧跟上一轮：提醒；歇一波就不提醒
  const d = Object.assign({}, d8, { slots: run(d8).slots });
  const warn = (time) => SC.slotConflicts(d, [], {}, '1-0', { date: '', time, court: '1 号场' }, { stepMins: 30 }).map((h) => h.reasons.join());
  assert.deepStrictEqual(warn('15:00'), ['晋级的人可能连打（14:30 有相邻场次）']);
  assert.deepStrictEqual(warn('15:30'), []);
  // 预览标出上下半区，决赛和小组赛不标
  assert.deepStrictEqual(run(d8).waves.map((w) => w.items.map((i) => i.zone)), [['上半区', '下半区'], ['上半区', '下半区'], ['上半区', '下半区'], ['']]);
  assert.ok(run(eight('single', 'groups_ko')).waves.every((w) => w.items.every((i) => /淘汰赛 · 半决赛/.test(i.stage) === !!i.zone)));
});

test('一键智能排场 · 时长、间隔、场地类型跟活动一起存：退出再进来，面板预填、改单场照样按它校验', async () => {
  const vm = require('vm');
  const { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js');
  let def; const sent = [];
  const db = { setFixtureSlots: async (id, slots, ver, cfg) => { sent.push(JSON.parse(JSON.stringify(cfg))); return { slots, cfg }; } };
  const wx = { showToast() {}, showModal(o) { throw new Error(o.content); } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: withAsync((id) => (id === '../../utils/db' ? db : createRequire(file)(id))), Page: (x) => { def = x; }, setTimeout, clearTimeout, console,
    wx,
  });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const open = (d) => {
    const v = slotKitOn(Object.assign({}, def, { data: Object.assign(plain(def.data), { isOwner: true, matches: [] }), setData(p) { Object.assign(this.data, p); }, renderSchedule() {} }), wx);
    v.id = 'tm8'; v.d = d; v.uidOf = {}; v.items = [{ key: 'g0-0-1d', stage: 'A 组', aText: '甲', bText: '乙', slot: null }];
    return v;
  };
  const tap = (dataset) => ({ currentTarget: { dataset } });
  const v = open(Object.assign(eight('team', 'groups_ko'), { drawVersion: 1 }));
  v.openAutoSlot();
  v.autoSlotGap(tap({ g: 10 }));
  v.autoSlotStep(tap({ m: 40 }));
  v.autoSlotCourtType(tap({ c: '1 号场' }));
  v.autoSlotDate({ detail: { value: '2026-12-26' } });
  v.autoSlotTime({ detail: { value: '00:00' } });
  await v.autoSlotApply();
  const cfg = { stepMins: 40, gapMins: 10, courtTypes: { '1 号场': 's' }, strictNoBackToBack: true };
  assert.deepStrictEqual(sent, [cfg]);
  // 重新打开页面（没有 autoLast，只有云端下发的活动）
  const again = open(plain(v.d));
  assert.deepStrictEqual(plain(again.d.slotCfg), cfg);
  again.planSlot(tap({ key: 'g0-0-1d' }));
  again.slotCourt({ detail: { value: 1 } });
  assert.ok(again.data.slotEdit.warnings.some((w) => /固定单打/.test(w.text)));
  again.openAutoSlot();
  const a = plain(again.data.autoSlot);
  assert.deepStrictEqual([a.stepMins, a.gapMins, a.courtTypes], [40, 10, { '1 号场': 's' }]);
});

// 活动详情页（只跑排场、改单场这部分）：db 可换，toast / 弹窗记下来
function slotPage(d, db) {
  const vm = require('vm');
  const { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js');
  let def;
  const wx = { showToast() {}, showModal(o) { throw new Error(o.content); } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: withAsync((id) => (id === '../../utils/db' ? db || {} : createRequire(file)(id))), Page: (x) => { def = x; }, setTimeout, clearTimeout, console,
    wx,
  });
  const v = slotKitOn(Object.assign({}, def, { data: Object.assign(JSON.parse(JSON.stringify(def.data)), { isOwner: true, matches: [] }), setData(p) { Object.assign(this.data, p); }, renderSchedule() {} }), wx);
  v.id = d._id; v.d = d; v.uidOf = {};
  v.items = require('../utils/event').scheduleOf(d, []).map((x) => Object.assign({ aText: x.a, bText: x.b }, x));
  return v;
}
const tapOn = (dataset) => ({ currentTarget: { dataset } });

test('一键智能排场 · 前面的阶段没排完，后面的阶段先不排：淘汰赛不会排到小组赛前面，说明原因；重排全部时清掉后面阶段的旧安排', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const d = Object.assign(eight('single', 'groups_ko'), { slots: { 'k0-0': { date: '', time: '10:00', court: '1 号场' } } });
  const o = { startTime: '09:00', stepMins: 30, courts: C4.slice(0, 2) };
  // 一场半决赛固定在 10:00：12 场小组赛只排得下 2 场，另一场半决赛和决赛不排
  const r = AS.autoSchedule(d, [], {}, o);
  assert.ok(r.list.length > 0 && r.list.every((x) => /^g/.test(x.key)), r.list.map((x) => x.key + x.time).join());
  assert.deepStrictEqual([r.count + r.blocked, r.held, r.overflow, r.kept], [12, 2, r.blocked + 2, 1]);
  const v = slotPage(d);
  v.openAutoSlot();
  v.autoSlotRange({ detail: { value: [0, 1] } });
  assert.strictEqual(v.data.autoSlot.preview.warn, `${r.blocked} 场来不及在已排好的后面轮次之前打完，2 场要等前面的轮次排完才能排`);
  // 时间够就照常全排，没有「要等」的
  const all = AS.autoSchedule(eight('single', 'groups_ko'), [], {}, o);
  assert.deepStrictEqual([all.count, all.overflow, all.held], [15, 0, 0]);
  // 重排全部、小组赛排到 23:59 还没排完：半决赛不排，旧安排清掉
  const late = AS.autoSchedule(d, [], {}, Object.assign({}, o, { startTime: '22:30', overwrite: true }));
  assert.ok(late.list.every((x) => /^g/.test(x.key)));
  assert.deepStrictEqual([late.held, late.clearSlots], [3, { 'k0-0': null }]);
});

test('一键智能排场 · 「仅排未安排」不改手动填的时间：只填了时间的，在那个时间补一片空场地，别的场次给它让开；没有空场地就原样留着', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const at = (time, court, date) => ({ date: date || '', time, court: court || '' });
  const o = { startTime: '09:00', stepMins: 30, courts: C4.slice(0, 2) };
  const run = (slots, extra, dExtra) => AS.autoSchedule(Object.assign(eight('single', 'bracket'), { slots }, dExtra), [], {}, Object.assign({}, o, extra));
  // 决赛手填 18:00：时间不变，补上场地；其余 6 场照排，都在它之前
  const r = run({ '2-0': at('18:00') });
  assert.deepStrictEqual(r.slots['2-0'], at('18:00', '1 号场'));
  assert.deepStrictEqual([r.count, r.kept, r.overflow], [7, 0, 0]);
  assert.deepStrictEqual(r.waves[r.waves.length - 1].items.map((x) => x.key), ['2-0'], '预览里看得到');
  // 第一轮手填 09:00：占一片场地，同时间只再排一场
  const first = run({ '0-3': at('09:00') });
  assert.strictEqual(first.slots['0-3'].time, '09:00');
  assert.deepStrictEqual(first.waves[0].items.length, 2);
  assert.strictEqual(new Set(first.waves[0].items.map((x) => x.court)).size, 2);
  // 那个时间两片场地都有人：不硬塞，也不改时间
  const full = run({ '0-0': at('09:00', '1 号场'), '0-1': at('09:00', '2 号场'), '0-2': at('09:00') });
  assert.deepStrictEqual([full.slots['0-2'], full.kept], [undefined, 3]);
  // 只剩它没场地时也补得上；日期单独写过的保留；排在别的日子的不动
  const only = {}; ['0-0', '0-1', '0-2', '0-3', '1-0', '1-1'].forEach((k, i) => { only[k] = at(AS.fmtMins(540 + i * 60), '1 号场'); });
  assert.deepStrictEqual(run(Object.assign({ '2-0': at('18:00', '', '2026-12-26') }, only)).slots, { '2-0': at('18:00', '2 号场', '2026-12-26') }, '1 号场场次多，补到 2 号场');
  assert.deepStrictEqual(run(Object.assign({ '2-0': at('18:00', '', '2026-12-27') }, only)).count, 0);
  // 固定单打 / 双打场地照样认：1 号场固双，单打决赛补 2 号场
  assert.strictEqual(run({ '2-0': at('18:00') }, { courtTypes: { '1 号场': 'd' } }).slots['2-0'].court, '2 号场');
  // 活动有场地编号的沿用活动场地，不另外补；重排全部才会改时间
  assert.deepStrictEqual([run({ '2-0': at('18:00') }, {}, { venue: '5 号场' }).slots['2-0'], run({ '2-0': at('18:00') }, {}, { venue: '5 号场' }).kept], [undefined, 1]);
  // 默认场地那个时间只能沿用一场：同时开打的第二场补一片空场地，没有空的就说明
  const dup = run({ '0-0': at('09:00'), '0-1': at('09:00') }, {}, { venue: '1 号场' });
  assert.deepStrictEqual([dup.slots['0-0'], dup.slots['0-1'], dup.kept, dup.noCourt], [undefined, at('09:00', '2 号场'), 1, 0]);
  const taken = run({ '0-0': at('09:00'), '0-1': at('09:00', '1 号场') }, {}, { venue: '1 号场' });
  assert.deepStrictEqual(taken.slots['0-0'], at('09:00', '2 号场'), '别人自己选了默认场地：让开');
  const none = run({ '0-0': at('09:00'), '0-1': at('09:00', '1 号场'), '0-2': at('09:00', '2 号场') }, {}, { venue: '1 号场' });
  assert.deepStrictEqual([none.slots['0-0'], none.noCourt], [undefined, 1]);
  assert.notStrictEqual(run({ '2-0': at('18:00') }, { overwrite: true }).slots['2-0'].time, '18:00');
  // 弹层里能切到「重排全部」
  const v = slotPage(Object.assign(eight('single', 'bracket'), { slots: { '2-0': at('18:00') } }));
  v.openAutoSlot();
  assert.deepStrictEqual([v.data.autoSlot.overwrite, v.data.autoSlot.hasFixed], [false, true]);
});

test('一键智能排场 · 「仅排未安排」保留手动选的场地：只选了场地的在那片场地上补时间，不在可用场地里也照用；重排全部才会换', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const at = (court) => ({ date: '', time: '', court });
  const o = { startTime: '09:00', stepMins: 30, courts: C4.slice(0, 2) };
  const run = (slots, extra, d) => AS.autoSchedule(Object.assign(d || eight('single', 'bracket'), { slots }), [], {}, Object.assign({}, o, extra));
  const base = run({});
  // 第一轮最后一场选了 1 号场、决赛选了 2 号场：场地不变，先占 1 号场，不多等一波
  const r = run({ '0-3': at('1 号场'), '2-0': at('2 号场') });
  assert.deepStrictEqual([r.slots['0-3'].court, r.slots['0-3'].time, r.slots['2-0'].court], ['1 号场', '09:00', '2 号场']);
  assert.deepStrictEqual([r.count, r.overflow, r.finishTime], [7, 0, base.finishTime]);
  // 都选了同一片：一场接一场，不撞场
  const same = run({ '0-0': at('1 号场'), '0-1': at('1 号场'), '0-2': at('1 号场'), '0-3': at('1 号场') });
  const first = same.list.filter((x) => /^0-/.test(x.key));
  assert.ok(first.every((x) => x.court === '1 号场'));
  assert.strictEqual(new Set(first.map((x) => x.time)).size, 4);
  // 6 号场不在这次可用场地里：决赛照用，别的场次不会排过去；各场地场数里也算上
  const out = run({ '2-0': at('6 号场') });
  assert.deepStrictEqual(out.list.filter((x) => x.court === '6 号场').map((x) => x.key), ['2-0']);
  assert.deepStrictEqual(out.courtLoads.map((x) => x.court), ['1 号场', '2 号场', '6 号场']);
  // 和分区、固单 / 固双对不上：听手动选的
  assert.strictEqual(run({ '0-0': at('4 号场') }, { courts: C4, layout: 'zone' }).slots['0-0'].court, '4 号场');
  assert.strictEqual(run({ '0-0': at('2 号场') }, { courtTypes: { '2 号场': 'd' } }).slots['0-0'].court, '2 号场');
  // 遭遇赛：双打选了 3 号场，同一次对抗的单打照样同时打
  const team = run({ '0-0d': at('3 号场') }, { courts: C4 }, eight('team', 'bracket'));
  assert.strictEqual(team.slots['0-0d'].court, '3 号场');
  assert.strictEqual(team.slots['0-0s'].time, team.slots['0-0d'].time);
  // 重排全部：不看原来选的
  assert.deepStrictEqual(run({ '2-0': at('6 号场') }, { overwrite: true }).courtLoads.map((x) => x.court), ['1 号场', '2 号场']);
  const v = slotPage(Object.assign(eight('single', 'bracket'), { slots: { '2-0': at('6 号场') } }));
  v.openAutoSlot();
  assert.deepStrictEqual([v.data.autoSlot.overwrite, v.data.autoSlot.hasFixed], [false, true], '能切到「重排全部」');
});

test('一键智能排场 · 「允许紧凑」跟活动一起存：改单场不再提醒连打（撞场照样提醒），重新进来还是「允许紧凑」；提醒写明是哪一场，不重复', async () => {
  const sent = [];
  const db = { setFixtureSlots: async (id, slots, ver, cfg) => { sent.push(cfg.strictNoBackToBack); return { slots, cfg }; } };
  const d0 = Object.assign(eight('single', 'bracket'), { drawVersion: 1, startTime: '09:00' });
  const v = slotPage(d0, db);
  v.openAutoSlot();
  v.autoSlotNoB2B(tapOn({ v: '0' }));
  await v.autoSlotApply();
  assert.deepStrictEqual(sent, [false]);
  const slots = { '0-0': { date: '', time: '09:00', court: '1 号场' }, '0-1': { date: '', time: '09:00', court: '2 号场' } };
  const edit = (slotCfg, time) => {
    const p = slotPage(Object.assign({}, d0, { slots, slotCfg }));
    p.planSlot(tapOn({ key: '1-0' }));
    p.slotCourt({ detail: { value: 1 } });
    p.slotTime({ detail: { value: time } });
    return JSON.parse(JSON.stringify(p.data.slotEdit.warnings));
  };
  const cfg = { stepMins: 30, gapMins: 0, courtTypes: {} };
  assert.deepStrictEqual(edit(Object.assign({ strictNoBackToBack: false }, cfg), '09:30'), []);
  assert.strictEqual(edit(Object.assign({ strictNoBackToBack: false }, cfg), '09:00').length, 1, '同一片场地照样提醒');
  // 严格不连打（旧活动没存这一项也算）：两场上游在同一时间，两条提醒分得清是哪一场
  const warns = edit(cfg, '09:30');
  assert.deepStrictEqual(warns.map((w) => w.key), ['0-0', '0-1']);
  assert.ok(/甲1 vs 甲2/.test(warns[0].text) && /甲3 vs 甲4/.test(warns[1].text), warns.map((w) => w.text).join('\n'));
  assert.ok(/wx:for="\{\{slotEdit\.warnings\}\}" wx:key="key"/.test(read('pages/draw-view/draw-view.wxml')));
  // 重新进页面：面板预填
  const again = (slotCfg) => { const p = slotPage(Object.assign({}, d0, { slotCfg })); p.openAutoSlot(); return p.data.autoSlot.strictNoBackToBack; };
  assert.deepStrictEqual([again(JSON.parse(JSON.stringify(v.d.slotCfg))), again(cfg), again(undefined)], [false, true, true]);
});

test('一键智能排场 · 分区场地自己调过的，点固单 / 固双不会变回默认；没调过的才跟着场地类型重新分', () => {
  const v = slotPage(eight('team', 'groups_ko'));
  const zone = (id) => Array.from(v.data.autoSlot.zoneCourts[id]).map((c) => parseInt(c, 10));
  const type = (n) => v.autoSlotCourtType(tapOn({ c: n + ' 号场' }));
  v.openAutoSlot();
  v.autoSlotRange({ detail: { value: [0, 3] } });
  v.autoSlotLayout(tapOn({ v: 'zone' }));
  // 没调过：1、2 固单 3、4 固双 → 每组一单一双
  type(1); type(2); type(3); type(3); type(4); type(4);
  assert.deepStrictEqual([zone('g0'), zone('g1')], [[1, 3], [2, 4]]);
  // A 组加上 2 号场，再改 4 号场类型：A 组不动
  v.autoSlotZone(tapOn({ z: 'g0', c: '2 号场' }));
  type(4);
  assert.deepStrictEqual([zone('g0'), zone('g1')], [[1, 2, 3], [2, 4]]);
  // 换可用场地照旧重新平均分
  v.autoSlotRange({ detail: { value: [4, 7] } });
  assert.deepStrictEqual([zone('g0'), zone('g1')], [[5, 6], [7, 8]]);
});

test('一键智能排场 · 跨天不倒序、不改手动填的日期：前面轮次排在更晚的日子，后面的先不排；只填了别的日期的跳过、原样留着，给那天排场时再排', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const at = (date, time, court) => ({ date, time: time || '', court: court || '' });
  const D26 = '2026-12-26', D27 = '2026-12-27';
  const run = (slots, extra) => AS.autoSchedule(Object.assign(eight('single', 'groups_ko'), { slots }), [], {}, Object.assign({ date: D26, startTime: '09:00', stepMins: 30, courts: C4 }, extra));
  const semis = { 'k0-0': at(D27, '09:30', '1 号场'), 'k0-1': at(D27, '09:30', '2 号场') };
  // 半决赛排在 27 号：给 26 号排场只排小组赛，决赛不排；给 27 号排场时小组赛排不了、决赛排在半决赛后面
  const a = run(semis);
  assert.ok(a.count === 12 && a.list.every((x) => /^g/.test(x.key)));
  assert.deepStrictEqual([a.overflow, a.waitDay, a.kept], [1, 1, 2]);
  const groups = {}; a.list.forEach((x) => { groups[x.key] = a.slots[x.key]; });
  const b = run(Object.assign({}, semis, groups), { date: D27 });
  assert.deepStrictEqual(b.slots, { 'k1-0': at(D27, '10:30', '3 号场') });
  // 只填了日期：26 号跳过（后面的决赛也先不排），27 号排上，日期和手动选的场地都在
  const only = { 'k0-0': at(D27), 'k0-1': at(D27, '', '3 号场') };
  const c = run(only);
  assert.deepStrictEqual([c.count, c.slots['k0-0'], c.slots['k0-1'], c.away, c.waitDay, c.kept], [12, undefined, undefined, 2, 1, 2]);
  assert.ok(c.hints.includes('2 场填了别的日期，这次不排'));
  const e = run(Object.assign({}, only, groups), { date: D27 });
  assert.deepStrictEqual([e.count, e.away, e.slots['k0-0'].date, e.slots['k0-1'].date, e.slots['k0-1'].court], [3, 0, D27, D27, '3 号场']);
  assert.strictEqual(run({ 'k0-0': at(D26) }).slots['k0-0'].date, D26, '填的就是这天：日期照留');
  // 重排全部不看原来的日期
  assert.deepStrictEqual([run(only, { overwrite: true }).count, run(only, { overwrite: true }).away], [15, 0]);
  // 弹层：只剩填了别的日期的，不自动切到重排全部；写明原因
  const v = slotPage(Object.assign(eight('single', 'groups_ko'), { slots: Object.assign({ 'k1-0': at(D27) }, only, groups) }));
  v.openAutoSlot();
  assert.deepStrictEqual([v.data.autoSlot.overwrite, v.data.autoSlot.hasFixed, v.data.autoSlot.preview.summary], [false, true, '这天没有能排的，3 场填了别的日期']);
  const w = slotPage(Object.assign(eight('single', 'groups_ko'), { slots: Object.assign({}, semis, groups) }));
  w.openAutoSlot();
  assert.deepStrictEqual([w.data.autoSlot.overwrite, w.data.autoSlot.preview.warn], [false, '1 场的前面轮次排在更晚的日子']);
});

test('一键智能排场 · 打到一半再排：打完的场次照占当时的场地，刚打完的人歇一波；提前打完的只占场地不挡人，弃权的不占', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const at = (time, court) => ({ date: '', time, court });
  const rec = (key, a, b, extra) => Object.assign({ _id: 'e8' + key, drawId: 'e8', drawKey: key, ea: a, eb: b, winner: 'a', sets: [{ a: 6, b: 3 }], createdAt: 1 }, extra);
  const run = (slots, ms, extra) => AS.autoSchedule(Object.assign(eight('single', 'bracket'), { slots }), ms, {}, Object.assign({ startTime: '09:00', stepMins: 30, courts: C4.slice(0, 1) }, extra));
  const m0 = rec('0-0', '甲1', '甲2'), m1 = rec('0-1', '甲3', '甲4');
  const r = run({ '0-0': at('09:00', '1 号场') }, [m0]);
  assert.strictEqual(r.list[0].time, '09:30', '09:00 的 1 号场已经打过一场');
  assert.strictEqual(run({ '0-0': at('09:00', '1 号场') }, [m0], { overwrite: true }).list[0].time, '09:30', '重排全部也一样');
  assert.strictEqual(run({ '0-0': at('09:00', '1 号场') }, [rec('0-0', '甲1', '甲2', { outcome: 'walkover', sets: [] })]).list[0].time, '09:00', '弃权没打，场地空着');
  assert.strictEqual(run({ '0-0': { date: '2026-12-25', time: '09:00', court: '1 号场' } }, [m0]).list[0].time, '09:00', '前一天打的不占');
  // 半决赛的两个人 10:00 刚打完：10:30 不接着打；允许紧凑时可以
  const others = { '0-2': at('09:00', '2 号场'), '0-3': at('09:00', '3 号场'), '1-1': at('12:00', '4 号场'), '2-0': at('14:00', '4 号场') };
  const semi = (time, extra) => run(Object.assign({ '0-0': at(time, '1 号场'), '0-1': at(time, '2 号场') }, others), [m0, m1], Object.assign({ startTime: '10:30', courts: C4 }, extra)).slots['1-0'].time;
  assert.deepStrictEqual([semi('10:00'), semi('10:00', { strictNoBackToBack: false })], ['11:00', '10:30']);
  // 原定 10:45、11:00 的提前打完了：人不用等，照样 10:30 打
  assert.deepStrictEqual([semi('10:45'), semi('11:00')], ['10:30', '10:30']);
  // 选了 1 号场，前两波都被 09:15 打完的那场占着：往后排到 10:00，不误报排不下
  const wait = run({ '0-0': at('09:15', '1 号场'), '0-2': at('', '1 号场') }, [m0, m1, rec('0-3', '甲7', '甲8')], { courts: C4.slice(0, 2) });
  assert.deepStrictEqual([wait.slots['0-2'].time, wait.overflow], ['10:00', 0]);
});

test('一键智能排场 · 设置以云端为准：另一台设备改过时长、场地类型后，这一页改单场和再打开面板都用新的；场地、排法沿用这一页的', () => {
  const v = slotPage(Object.assign(eight('team', 'groups_ko'), { drawVersion: 1 }));
  const split = { g0: ['1 号场', '2 号场'], g1: ['3 号场', '4 号场'], up: ['1 号场', '2 号场'], down: ['3 号场', '4 号场'] };
  v.autoLast = { ver: 1, when: v.whenOf(), cfg: { date: '2026-12-26', startTime: '10:00', stepMins: 25, gapMins: 0, courts: C4, courtTypes: {}, strictNoBackToBack: true, layout: 'zone', zoneCourts: split } };
  const opts = () => { const o = v.slotCheckOpts(); return [o.stepMins, o.gapMins, Object.keys(o.courtTypes).length, o.checkBackToBack]; };
  assert.deepStrictEqual(opts(), [25, 0, 0, true], '云端还没有：用这一页刚排过的');
  v.d = Object.assign({}, v.d, { slotCfg: { stepMins: 45, gapMins: 5, courtTypes: { '1 号场': 's', '2 号场': 's', '3 号场': 'd', '4 号场': 'd' }, strictNoBackToBack: false } });
  assert.deepStrictEqual(opts(), [45, 5, 4, false]);
  v.openAutoSlot();
  const a = v.data.autoSlot;
  assert.deepStrictEqual([a.stepMins, a.gapMins, a.strictNoBackToBack, a.startTime, a.layout, a.courts.length], [45, 5, false, '10:00', 'zone', 4]);
  assert.deepStrictEqual(Array.from(a.zoneCourts.g0), ['1 号场', '3 号场'], '没自己调过分区：跟着新的场地类型重新分');
  v.autoLast.cfg.zoneCourts = Object.assign({}, split, { g0: ['1 号场', '4 号场'] });
  v.openAutoSlot();
  assert.deepStrictEqual(Array.from(v.data.autoSlot.zoneCourts.g0), ['1 号场', '4 号场'], '自己调过的不动');
});

test('一键智能排场 · 排不进去说准原因：整个可用场地没有这个类型，和只是没分给这个分区，分开写', () => {
  const v = slotPage(eight('team', 'groups_ko'));
  v.openAutoSlot();
  v.autoSlotSet({ courts: C4.slice(0, 2), layout: 'zone' });
  v.autoSlotSet({ courtTypes: { '1 号场': 's', '2 号场': 'd' } });
  v.autoSlotSet({ zoneCourts: { g0: ['1 号场'], g1: C4.slice(0, 2), up: C4.slice(0, 2), down: C4.slice(0, 2) } });
  assert.strictEqual(v.data.autoSlot.preview.warn, '6 场双打所在分区没有匹配类型的场地，6 场要等前面的轮次排完才能排');
  v.autoSlotSet({ courtTypes: { '1 号场': 's', '2 号场': 's' } });
  assert.ok(/^15 场双打没有匹配类型的场地/.test(v.data.autoSlot.preview.warn), v.data.autoSlot.preview.warn);
});

test('改单场 · 小组第一首轮轮空、直接进第二轮的，紧跟着自己小组的比赛也提醒连打；别的小组不提醒', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const names = Array.from({ length: 9 }, (_, i) => '球友' + i);
  const d = { _id: 'g9', mode: 'groups_ko', type: 'single', size: 8, groupCount: 3, advance: 2, status: 'drawn', date: '2026-12-26', entrants: names, slots: {},
    groups: ['A 组', 'B 组', 'C 组'].map((name, g) => ({ name, members: names.slice(g * 3, g * 3 + 3).map((n) => ({ name: n })) })) };
  const tbd = { tbdA: true, tbdB: true };
  const feeds = (g, key, x) => AS.feedsInto(d, { key: `g${g}-0-1` }, Object.assign({ key }, x || tbd));
  // 3 组各进 2 人打 8 签：A、B 组第一轮空，各进一场半决赛
  assert.deepStrictEqual([0, 1, 2].map((g) => ['k1-0', 'k1-1'].filter((k) => feeds(g, k))), [['k1-0'], ['k1-1'], []]);
  assert.strictEqual(feeds(0, 'k2-0'), false, '决赛不是直接进的');
  assert.strictEqual(feeds(0, 'k1-0', { tbdA: false, tbdB: false }), false, '人已经定了就只看真正上场的人');
  assert.strictEqual(feeds(0, 'k1-0s', { tie: tbd }), true, '遭遇赛的单打、双打一样');
  assert.strictEqual(AS.feedsInto(eight('single', 'groups_ko'), { key: 'g0-0-1' }, Object.assign({ key: 'k1-0' }, tbd)), false, '没有轮空的不变');
});

test('一键智能排场 · 两天的活动都排好了：再打开不自动切「重排全部」，不会一点确定就把第二天挪回第一天；自己点了重排会写明', () => {
  const E = require('../utils/event');
  const d = eight('single', 'groups_ko');
  E.scheduleOf(d, []).forEach((x, i) => { d.slots[x.key] = { date: /^k/.test(x.key) ? '2026-12-27' : '', time: require('../pkg-manage/utils/auto-slot').fmtMins(540 + (/^k/.test(x.key) ? i - 11 : i) * 45), court: '1 号场' }; });
  const v = slotPage(d);
  v.openAutoSlot();
  assert.deepStrictEqual([v.data.autoSlot.overwrite, v.data.autoSlot.preview.count, v.data.autoSlot.preview.summary], [false, 0, '未完赛场次都已排好，可切换「重排全部」']);
  v.autoSlotMode(tapOn({ v: '1' }));
  assert.ok(v.data.autoSlot.preview.hints.includes('3 场原来排在别的日期，会一起改到这天'));
  // 都排在这一天的照旧自动切过去，方便调整
  Object.keys(d.slots).forEach((k) => { d.slots[k].date = ''; });
  const same = slotPage(d);
  same.openAutoSlot();
  assert.deepStrictEqual([same.data.autoSlot.overwrite, same.data.autoSlot.preview.count], [true, 15]);
});

test('一键智能排场 · 默认分区：不管怎么标固单 / 固双，只要可用场地里两种都打得了，每个小组都有单打、双打场地', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const zones = (n) => Array.from({ length: n }, (_, i) => ({ id: 'g' + i }));
  assert.deepStrictEqual(AS.splitCourts({ type: 'team' }, zones(3), C4.concat('5 号场'), { '1 号场': 's', '2 号场': 's', '3 号场': 's' }),
    { g0: ['1 号场', '3 号场', '4 号场'], g1: ['2 号场', '5 号场'], g2: ['1 号场', '3 号场', '4 号场'] });
  const okS = (t) => (c) => t[c] !== 'd', okD = (t) => (c) => t[c] !== 's';
  for (let nz = 2; nz <= 4; nz++) for (let nc = 2; nc <= 5; nc++) for (let m = 0; m < 3 ** nc; m++) {
    const courts = AS.COURT_OPTS.slice(0, nc), t = {};
    courts.forEach((c, i) => { const r = Math.floor(m / 3 ** i) % 3; if (r) t[c] = r === 1 ? 's' : 'd'; });
    if (!courts.some(okS(t)) || !courts.some(okD(t))) continue;
    const out = AS.splitCourts({ type: 'team' }, zones(nz), courts, t);
    assert.ok(Object.values(out).every((own) => own.some(okS(t)) && own.some(okD(t))), JSON.stringify([t, out]));
    assert.deepStrictEqual(Array.from(new Set([].concat(...Object.values(out)))).sort(), courts.slice().sort(), '每片场地都用上');
  }
});

test('一键智能排场 · 预览照实写：只填了时间、那时没有能用的场地的说明白；手动排的本来就撞场或连打时，不说「零冲突不连打」', () => {
  const at = (time, court) => ({ date: '', time, court: court || '' });
  const open = (d, courts) => { const v = slotPage(d); v.openAutoSlot(); if (courts) v.autoSlotSet({ courts }); return v.data.autoSlot; };
  const b4 = (slots) => ({ _id: 'b4', mode: 'bracket', type: 'single', size: 4, status: 'drawn', date: '2026-12-26', startTime: '09:00', entrants: ['甲', '乙', '丙', '丁'], lines: ['甲', '乙', '丙', '丁'].map((name) => ({ name })), slots });
  // 两片场地 09:00 都有人（一场半决赛占一片、可用的只勾了这一片）
  const p = open(b4({ '0-0': at('09:00', '1 号场'), '0-1': at('09:00'), '1-0': at('12:00', '1 号场') }), ['1 号场']);
  assert.deepStrictEqual([p.overwrite, p.preview.count, p.preview.summary], [false, 0, '这天没有能排的，1 场只填了时间，那时没有能用的场地']);
  const some = open(b4({ '0-0': at('09:00', '1 号场'), '0-1': at('09:00') }), ['1 号场']);
  assert.ok(some.preview.count === 1 && some.preview.hints.includes('1 场只填了时间，那时没有能用的场地'));
  // 甲 09:00、09:30 连着打两场
  const g = (t2, c2) => ({ _id: 'g4', mode: 'groups', type: 'single', groupCount: 1, status: 'drawn', date: '2026-12-26', startTime: '09:00', entrants: ['甲', '乙', '丙', '丁'],
    groups: [{ name: 'A 组', members: ['甲', '乙', '丙', '丁'].map((name) => ({ name })) }], slots: { 'g0-0-1': at('09:00', '1 号场'), 'g0-0-2': at(t2, c2) } });
  const read1 = (x) => [/新排的不连打/.test(x.preview.summary), /零冲突/.test(x.preview.summary), x.preview.hints.filter((h) => /手动排好/.test(h))];
  assert.deepStrictEqual(read1(open(g('09:30', '1 号场'))), [true, false, ['手动排好的场次里有 1 处撞场或连打']]);
  assert.deepStrictEqual(read1(open(g('09:00', '2 号场'))), [true, false, ['手动排好的场次里有 1 处撞场或连打']]);
  assert.deepStrictEqual(read1(open(g('12:00', '1 号场')))[2], []);
});

test('一键智能排场 · 预览的提醒和改单场一致：手动排的前后轮次倒序要说明，都沿用活动场地的不算撞场', () => {
  const at = (time, court, date) => ({ date: date || '', time, court: court || '' });
  const names = ['甲', '乙', '丙', '丁'];
  const open = (slots, extra) => {
    const v = slotPage(Object.assign({ _id: 'b4', mode: 'bracket', type: 'single', size: 4, status: 'drawn', date: '2026-12-26', startTime: '09:00', entrants: names, lines: names.map((name) => ({ name })), slots }, extra));
    v.openAutoSlot();
    return v.data.autoSlot.preview;
  };
  const order = '手动排好的场次里有 1 场排在前面的轮次打完之前';
  const same = open({ '0-0': at('10:00', '1 号场'), '1-0': at('10:00', '2 号场') });
  assert.ok(same.count === 1 && !/零冲突/.test(same.summary) && same.hints.includes(order), same.summary + same.hints);
  assert.ok(open({ '0-0': at('10:00', '1 号场', '2026-12-27'), '1-0': at('10:00', '2 号场') }).hints.includes(order), '跨天');
  assert.ok(open({ '0-0': at('', '', '2026-12-27'), '1-0': at('10:00', '2 号场') }).hints.includes(order), '只填了日期');
  assert.ok(!open({ '0-0': at('09:00', '1 号场'), '1-0': at('12:00', '2 号场') }).hints.some((h) => /手动排好/.test(h)));
  // 活动有默认场地，两场都只填了时间：和改单场一样不算撞场；自己选了同一片才算
  const venue = { venue: '1 号场' };
  assert.ok(!open({ '0-0': at('10:00'), '0-1': at('10:00') }, venue).hints.some((h) => /撞场/.test(h)));
  assert.ok(open({ '0-0': at('10:00', '1 号场'), '0-1': at('10:00', '1 号场') }, venue).hints.includes('手动排好的场次里有 1 处撞场或连打'));
});

test('一键智能排场 · 小组赛全部打完、歇一波再排淘汰赛：不因为最后一波只剩别的小组就提前开（改单场才只看会打进这一场的小组）', () => {
  const AS = require('../pkg-manage/utils/auto-slot');
  const names = Array.from({ length: 12 }, (_, i) => '球友' + i);
  const d = { _id: 'g4', mode: 'groups_ko', type: 'single', size: 8, groupCount: 4, advance: 2, status: 'drawn', date: '2026-12-26', startTime: '09:00', entrants: names, slots: {},
    groups: Array.from({ length: 4 }, (_, g) => ({ name: 'ABCD'[g] + ' 组', members: names.slice(g * 3, g * 3 + 3).map((name) => ({ name })) })) };
  for (let n = 1; n <= 6; n++) {
    const r = AS.autoSchedule(d, [], {}, { startTime: '09:00', stepMins: 30, courts: AS.COURT_OPTS.slice(0, n) });
    const at = (re) => r.list.filter((x) => re.test(x.key)).map((x) => AS.toMins(x.time));
    assert.strictEqual(Math.min(...at(/^k0-/)) - Math.max(...at(/^g/)), 60, n + ' 片场地');
  }
});

test('一键智能排场 · 设过固单 / 固双的场地，取消勾选再勾回来类型还在；没勾选的不参与排场、也不存', async () => {
  const sent = [];
  const v = slotPage(eight('team', 'bracket'), { setFixtureSlots: async (id, slots, ver, cfg) => { sent.push(JSON.parse(JSON.stringify(cfg.courtTypes))); return { slots, cfg }; } });
  const chips = () => v.data.autoSlot.courtTypeChips.map((c) => c.name + c.label);
  v.openAutoSlot();
  v.autoSlotRange({ detail: { value: [0, 2] } });
  v.autoSlotCourtType(tapOn({ c: '1 号场' }));
  v.autoSlotCourt(tapOn({ c: '1 号场' }));
  assert.deepStrictEqual(chips(), ['2 号场普通', '3 号场普通']);
  v.autoSlotCourt(tapOn({ c: '1 号场' }));
  assert.deepStrictEqual(chips(), ['1 号场固单', '2 号场普通', '3 号场普通']);
  v.autoSlotRange({ detail: { value: [1, 2] } }); // 连续选缩小范围也一样
  v.autoSlotRange({ detail: { value: [0, 2] } });
  assert.strictEqual(chips()[0], '1 号场固单');
  v.autoSlotRange({ detail: { value: [1, 2] } });
  assert.strictEqual(v.data.autoSlot.preview.overflow, 0);
  await v.autoSlotApply();
  assert.deepStrictEqual(sent, [{}]);
});

test('一键智能排场 · 排场模块在分包、按需取：没取好时点了等取到再开，连点只开最后一次；取不到轻提示、再点重新取；离开页面不再开；取好后点了马上开', async () => {
  const vm = require('vm');
  const { createRequire } = require('module');
  const file = path.resolve(__dirname, '..', 'pages/draw-view/draw-view.js');
  const toasts = [], asked = [], sent = [];
  const page = (load) => {
    let def;
    const req = (id) => (id === '../../utils/db' ? { setFixtureSlots: async (id2, slots, ver, cfg) => { sent.push(ver); return { slots, cfg }; } } : createRequire(file)(id));
    req.async = (id) => { asked.push(id); return load(() => req(id)); };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: req, Page: (x) => { def = x; }, setTimeout, clearTimeout, console, wx: { showToast: (o) => toasts.push(o.title), showModal(o) { throw new Error(o.content); } } });
    const v = Object.assign({}, def, { data: Object.assign(JSON.parse(JSON.stringify(def.data)), { isOwner: true, matches: [] }), sets: 0, setData(p) { if (p.autoSlot || p.slotEdit) this.sets++; Object.assign(this.data, p); }, renderSchedule() {} });
    v.id = 'e8'; v.d = Object.assign(eight('team', 'bracket'), { drawVersion: 3 }); v.uidOf = {};
    v.items = require('../utils/event').scheduleOf(v.d, []).map((x) => Object.assign({ aText: x.a, bText: x.b }, x));
    return v;
  };
  let done;
  const v = page((get) => new Promise((r) => { done = () => r(get()); }));
  const key = v.items[0].key;
  const first = v.openAutoSlot(), again = v.openAutoSlot();
  const slot = v.planSlot({ currentTarget: { dataset: { key } } });
  assert.deepStrictEqual([v.data.autoSlot, v.data.slotEdit, asked], [null, null, ['../../pkg-manage/utils/slot-kit.js']], '只取一次');
  done();
  await Promise.all([first, again, slot]);
  assert.deepStrictEqual([v.data.autoSlot, v.data.slotEdit.key, v.sets], [null, key, 1], '只开最后点的那个');
  v.slotCancel();
  v.openAutoSlot();
  assert.ok(v.data.autoSlot, '取好后点了马上开，不隔一拍');
  // 弹层组件的事件交给同名的方法；不认识的不理
  const act = (name, dataset, value) => v.autoSlotAct({ detail: { name, dataset, value } });
  act('autoSlotRange', {}, [0, 1]); act('autoSlotStep', { m: 40 }); act('autoSlotGap', { g: 0 });
  assert.deepStrictEqual([Array.from(v.data.autoSlot.courts), v.data.autoSlot.stepMins, v.data.autoSlot.gapMins], [['1 号场', '2 号场'], 40, 0]);
  act('onUnload', {}); assert.ok(!v.gone);
  act('autoSlotApply', {});
  await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual([sent, v.data.autoSlot], [[3], null], '带 drawVersion 保存，存好收起');
  // 取不到：轻提示；再点重新取
  let ok = false;
  const w = page((get) => (ok ? Promise.resolve(get()) : Promise.reject(new Error('timeout'))));
  toasts.length = 0;
  await w.openAutoSlot();
  assert.deepStrictEqual([toasts, w.data.autoSlot], [['网络不稳定，请再点一次'], null]);
  ok = true;
  await w.openAutoSlot();
  assert.ok(w.data.autoSlot);
  // 等的时候离开了这一页
  const g = page((get) => Promise.resolve().then(get)), p = g.openAutoSlot();
  g.gone = true; await p;
  assert.strictEqual(g.data.autoSlot, null);
});

test('一键智能排场 · 弹层组件：每个点击都交给页面同名的方法；分包没到时占位是空的 view；进页面先取好', () => {
  const xml = read('pkg-manage/components/auto-slot/auto-slot.wxml'), view = read('pages/draw-view/draw-view.wxml'), js = read('pages/draw-view/draw-view.js');
  const kit = require('../pkg-manage/utils/slot-kit');
  const saved = global.Component; let def = null;
  global.Component = (x) => { def = x; };
  const file = require.resolve('../pkg-manage/components/auto-slot/auto-slot'); delete require.cache[file];
  try { require(file); } finally { global.Component = saved; }
  const used = [...new Set([...xml.matchAll(/bind(?:tap|change)="(\w+)"/g)].map((m) => m[1]))];
  used.forEach((n) => { assert.strictEqual(typeof kit.sheet[n], 'function', n); assert.strictEqual(typeof def.methods[n], 'function', n); });
  let got = null;
  def.methods.autoSlotGap.call({ triggerEvent: (n, d) => { got = [n, d]; } }, { currentTarget: { dataset: { g: 5 } }, detail: {} });
  assert.deepStrictEqual(got, ['act', { name: 'autoSlotGap', dataset: { g: 5 }, value: undefined }]);
  assert.strictEqual(def.data.courtRangeOpts[1][0], '到 1 号场');
  assert.ok(/<auto-slot wx:if="\{\{canAutoSlot \|\| autoSlot\}\}" auto-slot="\{\{autoSlot\}\}" busy="\{\{busy\}\}" bind:act="autoSlotAct" \/>/.test(view));
  assert.ok(/^<block wx:if="\{\{autoSlot\}\}">/.test(xml), '没打开时什么都不画');
  assert.strictEqual(JSON.parse(read('pages/draw-view/draw-view.json')).componentPlaceholder['auto-slot'], 'view');
  assert.ok(/this\.data\.isOwner && !ended && d\.status !== 'signup'\) this\.loadSlotKit\(\)/.test(js));
  // 两个弹层共用的外框样式一样
  const css = read('pages/draw-view/draw-view.wxss'), own = read('pkg-manage/components/auto-slot/auto-slot.wxss');
  own.split('\n').filter((l) => /^\.(sheet|btn-primary\.sheet)/.test(l)).forEach((l) => assert.ok(css.includes(l), l));
});

module.exports = T;
