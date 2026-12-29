// 球拍详情用：每次穿线在位期间本人的正式战绩（只读计算，不写库、不分享）
//   比赛先按当天的打球记录认是哪支拍（打得最久的那支）；当天没记、又只有一支在用的拍，就算这支（买之前的不算）。
//   再看那天这支拍上是哪一次穿的线。
//   「装备实验室」和「铅片配重」2026-12-29 用户要求删除，只留下这一段。
const { isNormal } = require('../../utils/rules');

const byDate = (x, y) => String(x.date || '').localeCompare(String(y.date || '')) || (x.createdAt || 0) - (y.createdAt || 0);

function sideOfMatch(m, uid) {
  if (!m || !uid) return '';
  if ((m.aKeys || []).indexOf(uid) >= 0 || (m.aIds || []).indexOf(uid) >= 0) return 'a';
  if ((m.bKeys || []).indexOf(uid) >= 0 || (m.bIds || []).indexOf(uid) >= 0) return 'b';
  return '';
}

// 返回 { byId: { 穿线记录 id: { played, win, lose, rate, good, text } }, current: 最新一次穿线的那份或 null }
function stringLogStats(rackets, logs, matches, uid, racketId) {
  const none = { byId: {}, current: null };
  if (!racketId || !uid || !(matches && matches.length)) return none;
  const rkById = Object.create(null);
  (rackets || []).forEach((r) => { rkById[r.id] = r; });
  if (!rkById[racketId]) return none;
  const live = (rackets || []).filter((r) => r.status !== 'retired');
  const only = live.length === 1 ? live[0] : null;

  const playByDate = Object.create(null); // 日期 → { 球拍 id: 分钟 }
  (logs || []).forEach((l) => {
    if (!l || l.kind !== 'play' || !l.date || !rkById[l.racketId]) return;
    const d = playByDate[l.date] || (playByDate[l.date] = {});
    d[l.racketId] = (d[l.racketId] || 0) + (Number(l.minutes) || 0);
  });
  const racketOf = (date) => {
    const day = date ? playByDate[date] : null;
    if (day) return Object.keys(day).sort((x, y) => day[y] - day[x] || (rkById[x].no || 0) - (rkById[y].no || 0))[0];
    return only && (!only.bought || !date || date >= only.bought) ? only.id : '';
  };

  const strs = (logs || []).filter((l) => l && l.kind === 'string' && l.racketId === racketId).sort(byDate);
  const perf = Object.create(null);
  matches.forEach((m) => {
    const side = isNormal(m) ? sideOfMatch(m, uid) : '';
    if (!side || racketOf(m.date) !== racketId) return;
    let s = null;
    for (let i = strs.length - 1; i >= 0 && !s; i--) if (!m.date || strs[i].date <= m.date) s = strs[i];
    if (!s || !s.id) return;
    const p = perf[s.id] || (perf[s.id] = { played: 0, win: 0 });
    p.played++;
    if (m.winner === side) p.win++;
  });

  const byId = {};
  Object.keys(perf).forEach((id) => {
    const { played, win } = perf[id], lose = played - win, rate = Math.round((win / played) * 100);
    byId[id] = { played, win, lose, rate, good: played >= 2 && rate >= 60, text: `实战 ${played} 场 · ${win} 胜 ${lose} 负（${rate}%）` };
  });
  const latest = strs[strs.length - 1];
  return { byId, current: (latest && byId[latest.id]) || null };
}

module.exports = { stringLogStats };
