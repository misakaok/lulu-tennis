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

module.exports = T;
