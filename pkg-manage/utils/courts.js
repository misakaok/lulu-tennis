// 成长档案 · 球场地图（只有本人可见）：把「去过的球场」合在一起算，只在小程序端用、不存库。
//   1. 参加过的活动自动点亮：正式战绩里我在其中一方（按用户 ID，m.aKeys / bKeys）、带活动 ID 的比赛，
//      弃权的不算（没去）；活动要有地图选点的坐标（没选地点的活动点不亮）。一个活动算一次，日期取我在这个活动里最早的一场。
//   2. 手动点亮：云端 court_visits 里本人的打卡（utils/archive.js 的 courts）。
//   相距不到 G.NEAR_M 米的算同一个球场；名称取最近一次有名称的（地点名称只来自地图选点，云端检测过）。
// 不修改传进来的共享数据。
const G = require('../../utils/growth');
const E = require('../../utils/event');
const RU = require('../../utils/rules');

const NAMELESS = '未命名的球场';

function drawVisits(draws, matches, myId) {
  if (!myId) return [];
  const byId = {};
  (draws || []).forEach((d) => { if (d && d._id && !d.deleted) byId[d._id] = d; });
  const first = {};
  (matches || []).forEach((m) => {
    if (!m || !m.drawId || !byId[m.drawId] || RU.outcomeOf(m) === 'walkover') return;
    const mine = (m.aKeys || []).indexOf(myId) >= 0 || (m.bKeys || []).indexOf(myId) >= 0;
    if (!mine || !G.validDate(m.date)) return;
    if (!first[m.drawId] || m.date < first[m.drawId]) first[m.drawId] = m.date;
  });
  const out = [];
  Object.keys(first).forEach((id) => {
    const d = byId[id], location = E.locationOf(d.location);
    if (!location) return;
    const p = E.placeOf(d.place);
    out.push({ src: 'draw', id, date: first[id], location, name: (p && p.name) || '', address: (p && p.address) || '', title: E.titleOf(d) });
  });
  return out;
}

function markVisits(list) {
  return (list || []).map((v) => {
    const location = v && E.locationOf(v.location);
    if (!location || !G.validDate(v.date)) return null;
    const p = E.placeOf(v.place);
    return { src: 'mark', id: v.id, date: v.date, location, name: (p && p.name) || '', address: (p && p.address) || '', createdAt: v.createdAt || 0 };
  }).filter(Boolean);
}

// 合成球场：按日期从早到晚，离已有球场不到 NEAR_M 米的并进去；最近点亮的排前面
function build(visits) {
  const sorted = visits.slice().sort((x, y) => x.date.localeCompare(y.date) || (x.createdAt || 0) - (y.createdAt || 0));
  const courts = [];
  sorted.forEach((v) => {
    let c = null, best = Infinity;
    courts.forEach((k) => { const dm = G.distM(k.location, v.location); if (dm <= G.NEAR_M && dm < best) { best = dm; c = k; } });
    if (!c) { c = { location: v.location, first: v.date, visits: [] }; courts.push(c); }
    c.visits.push(v);
  });
  return courts.map((c) => {
    const named = c.visits.filter((v) => v.name || v.address);
    const at = named[named.length - 1];
    const visits = c.visits.slice().reverse(); // 最近的在前
    return {
      // key 按最早那次的记录定（活动 d: / 打卡 m: + ID）：不能用序号，删掉或补录一个更早的球场后序号会挪位，
      //   开着的弹层、选中的标记会变成别的球场（2026-12-03 检查出来的）
      key: (c.visits[0].src === 'draw' ? 'd:' : 'm:') + c.visits[0].id, location: c.location, name: (at && (at.name || at.address)) || NAMELESS,
      address: at && at.name && at.address !== at.name ? at.address : '',
      first: c.first, last: visits[0].date, count: visits.length,
      fromDraw: visits.some((v) => v.src === 'draw'), fromMark: visits.some((v) => v.src === 'mark'),
      visits,
    };
  }).sort((x, y) => y.first.localeCompare(x.first) || y.last.localeCompare(x.last));
}

// 汇总：几个球场、去过几次、今年新点亮几个
function summary(courts, today) {
  const year = String(today || '').slice(0, 4);
  return {
    courts: courts.length,
    visits: courts.reduce((n, c) => n + c.count, 0),
    newThisYear: courts.filter((c) => c.first.slice(0, 4) === year).length,
    latest: courts[0] || null,
  };
}

function courtsOf(draws, matches, myId, marks) {
  return build(drawVisits(draws, matches, myId).concat(markVisits(marks)));
}

// 已经点亮过、离这个点不到 NEAR_M 米的球场（新点亮前提示「这里点亮过了，再打卡一次」）
function nearCourt(courts, loc) {
  return (courts || []).find((c) => G.distM(c.location, loc) <= G.NEAR_M) || null;
}

module.exports = { NAMELESS, drawVisits, markVisits, build, summary, courtsOf, nearCourt };
