// 活动详情「场地」：按「场地 × 开打时间」排出某一天的场次（2026-12-02 用户看了设计稿要求，借鉴俱乐部 app 的场地占用表）。
// 只是把现有的单场安排（draws.slots，经 E.scheduleOf 带在每一场的 slot 上）换一种排法展示，不存数据、不改安排：
//   · 至少有一场单独安排过开打时间或场地才有这一页（2026-12-02 用户选的方案 A：原来要求时间、场地都有，现有活动几乎都没有）
//   · 开打时间只认单场安排的 time（和「我的下一场」、冲突提示一样，活动开始时间不算某一场的开打时间）；没有的放在最后一行「时间待定」
//   · 日期没单独排的沿用活动日期，场地没单独排的沿用活动场地（venue），和场次列表的说法一致
//   · 连场地都没有的场次不知道放哪一列，只给个数（在「场次」里看）
//   · 同一片场地、同一时间排了两场（冲突提示只提示、不拦截）就叠在同一格里，不丢
// items：活动详情 renderSchedule 整理好的场次（带 key / stage / slot / done / ready / mine / aText / bText / score）
const E = require('./event');

const courtNo = (c) => E.COURTS.indexOf(c);

function placeOf(d, x) {
  const s = x.slot || {};
  const time = /^\d{2}:\d{2}$/.test(s.time || '') ? s.time : '';
  const court = E.courtOf(s.court) || E.courtOf(d && d.venue);
  const date = s.date || (d && d.date) || '';
  return court ? { date, time, court } : null;
}
// 这一场有没有单独安排过开打时间或场地（只排了日期的不算）
const arranged = (x) => !!(x.slot && (/^\d{2}:\d{2}$/.test(x.slot.time || '') || E.courtOf(x.slot.court)));

// 这几天里默认看哪一天：今天有就看今天，否则第一个还有没打完场次的日子，再否则第一天
function pickDay(days, placed, today) {
  if (days.indexOf(today) >= 0) return today;
  const open = days.find((day) => placed.some((p) => p.date === day && !p.x.done));
  return open || days[0];
}

/**
 * d：活动；items：场次；day：要看的日期（不在这几天里就自动选）；today：'YYYY-MM-DD'（手机本地日期，和小程序别处的「今天」一样）
 * 返回 { count, missing, days: [{ date, text, on }], day, courts, rows: [{ time, tbd, cells: [{ court, list }] }] }；
 * count = 能排进来的场次数（0 表示这个活动没有可以按场地看的安排）；time 为空的那一行是「时间待定」（tbd）
 */
function courtPlan(d, items, day, today) {
  const placed = [];
  let missing = 0;
  (items || []).forEach((x) => {
    const p = placeOf(d, x);
    if (p) placed.push(Object.assign({ x }, p)); else missing++;
  });
  if (!placed.length || !(items || []).some(arranged)) return { count: 0, missing, days: [], day: '', courts: [], rows: [] };
  const days = Array.from(new Set(placed.map((p) => p.date))).sort((a, b) => (a || '9').localeCompare(b || '9'));
  const cur = days.indexOf(day) >= 0 ? day : pickDay(days, placed, today || '');
  const list = placed.filter((p) => p.date === cur);
  const courts = Array.from(new Set(list.map((p) => p.court))).sort((a, b) => courtNo(a) - courtNo(b));
  const times = Array.from(new Set(list.map((p) => p.time))).sort((a, b) => (a || '99').localeCompare(b || '99'));
  const rows = times.map((time) => ({
    time,
    tbd: !time,
    cells: courts.map((court) => ({
      court,
      list: list.filter((p) => p.time === time && p.court === court).map((p) => block(p.x)),
    })),
  }));
  return {
    count: placed.length,
    missing,
    days: days.length > 1 ? days.map((date) => ({ date, text: date ? E.dayText(date) : '日期待定', on: date === cur })) : [],
    day: cur,
    courts,
    rows,
  };
}

function block(x) {
  const st = x.done ? 'done' : x.mine ? 'mine' : x.ready ? 'ready' : 'tbd';
  const unshown = !!(x.tie && !x.tie.shown);
  return {
    key: x.key,
    stage: x.stage || '',
    a: unshown ? (x.tie.tbdA ? x.tie.labelA || '待定' : x.tie.a || '待定') : (x.aText || x.a || '待定'),
    b: unshown ? (x.tie.tbdB ? x.tie.labelB || '待定' : x.tie.b || '待定') : (x.bText || x.b || '待定'),
    score: x.done ? x.score || '' : '',
    st,
    mine: !!x.mine,
  };
}

module.exports = { courtPlan, placeOf };
