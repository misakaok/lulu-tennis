// 成长档案 2.0 私人辅助模块（只有本人可见、全固定选项、无自由文字输入）：
//   1. 结构化训练打卡（项目 + 时长 + 1~5 星完成度 + 可选固定复盘短板标签）
//   2. 按月赛后/训后高频短板 Top3（自动合并训练打卡短板 + 成长档案私人比赛负向标签）
//   3. 个人赛季目标进度条（纯数字档位：年度正式比赛场次 / 年度训练时长 / 目标比赛等级）；场次只算正式战绩，不加私人记录
// 2026-12-04 用户要求改成存云端：训练打卡、赛季目标经云函数按本人 OPENID 读写（utils/archive.js 的 training / saveTraining / saveGoals），
//   选项和校验在前后端共用的 pkg-manage/utils/growth.js。以前存在手机上的（按账号存在本机存储里），打开时传上云端，传完删掉本机的（uploadLocal）。
const R = require('../../utils/rating');
const G = require('./growth');

const { DRILLS, DURATIONS, RATINGS, WEAK_TAGS, GOAL_MATCH_OPTS, GOAL_HOUR_OPTS, GOAL_LEVEL_OPTS } = G;
const DRILL_MAP = Object.create(null);
DRILLS.forEach((d) => { DRILL_MAP[d.id] = d; });
const WEAK_SET = Object.create(null);
WEAK_TAGS.forEach((x) => { WEAK_SET[x.tag] = x.drill; });

const r1 = (n) => Math.round(n * 10) / 10;

// 云端读到的打卡按日期、记录时间从新到旧
function sortLogs(logs) {
  return (logs || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0));
}
// 云端读到的各年目标里取某一年的，没设过是全 0
function goalsOf(list, year) {
  const y = String(year || new Date().getFullYear());
  const g = (list || []).find((x) => x && String(x.year) === y);
  return { year: y, matches: g ? Number(g.matches) || 0 : 0, hours: g ? Number(g.hours) || 0 : 0, level: g ? Number(g.level) || 0 : 0 };
}

/* ---------- 以前存在手机上的记录：传上云端 ---------- */
const LOGS_KEY = 'growth_training_logs_v1'; // { 用户 ID: [打卡] }
const GOALS_KEY = 'growth_season_goals_v1'; // { '用户 ID:年份': 目标 }
const IMPORT_CHUNK = 20; // 和云函数 trainingImport 一次最多收的条数一致

function readBox(key) {
  try {
    const raw = typeof wx !== 'undefined' && wx.getStorageSync ? wx.getStorageSync(key) : null;
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) { return {}; }
}
function writeBox(key, obj) {
  try {
    if (typeof wx === 'undefined') return;
    if (Object.keys(obj).length) wx.setStorageSync(key, obj); else if (wx.removeStorageSync) wx.removeStorageSync(key);
  } catch (e) {}
}
// 本机还留着的本人记录：logs 带本机编号 localId（云端按它去重），goals 是各年的
function localOf(uid) {
  if (!uid) return { logs: [], goals: [] };
  const arr = readBox(LOGS_KEY)[uid];
  const logs = (Array.isArray(arr) ? arr : []).filter((x) => x && typeof x.id === 'string')
    .map((x) => ({ localId: x.id, date: x.date, drill: x.drill, minutes: x.minutes, score: x.score, weakTags: x.weakTags || [], createdAt: x.createdAt }));
  const box = readBox(GOALS_KEY);
  const goals = Object.keys(box).filter((k) => k.indexOf(uid + ':') === 0).map((k) => Object.assign({}, box[k], { year: k.slice(uid.length + 1) }));
  return { logs, goals };
}
// 传完了删掉本机的（只删本人的，别的账号的不动）
function dropLocal(uid) {
  if (!uid) return;
  const logs = readBox(LOGS_KEY);
  if (uid in logs) { delete logs[uid]; writeBox(LOGS_KEY, logs); }
  const goals = readBox(GOALS_KEY);
  const mine = Object.keys(goals).filter((k) => k.indexOf(uid + ':') === 0);
  if (mine.length) { mine.forEach((k) => delete goals[k]); writeBox(GOALS_KEY, goals); }
}
// 本机有旧记录就分批传上云端，全部传完才删本机的；失败留着下次再传（云端按 localId 去重，不会多出来）。
//   同时打开两个页面也只传一次。importFn 测试时换成假的
let uploading = null;
function uploadLocal(uid, importFn) {
  const L = localOf(uid);
  if (!L.logs.length && !L.goals.length) return Promise.resolve(false);
  if (uploading) return uploading;
  const send = importFn || require('../../utils/archive').importTraining;
  const chunks = [];
  for (let i = 0; i < L.logs.length; i += IMPORT_CHUNK) chunks.push(L.logs.slice(i, i + IMPORT_CHUNK));
  if (!chunks.length) chunks.push([]);
  uploading = chunks.reduce((p, c, i) => p.then(() => send(c, i === 0 ? L.goals : [])), Promise.resolve())
    .then(() => { dropLocal(uid); return true; })
    .catch((e) => { console.warn('[训练打卡] 本机旧记录上传失败，下次再传', e && e.message); return false; })
    .then((r) => { uploading = null; return r; });
  return uploading;
}

/* ---------- 汇总统计：训练打卡摘要 + 按月高频短板 Top3 + 个人赛季目标进度 ---------- */
function trainingSummary(logs, todayStr) {
  const list = (logs || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0));
  const ym = String(todayStr || '').slice(0, 7);
  const year = String(todayStr || '').slice(0, 4);
  let monthCount = 0, monthMin = 0, yearMin = 0, totalMin = 0;
  const drillCnt = Object.create(null);

  list.forEach((l) => {
    const mins = Number(l.minutes) || 0;
    totalMin += mins;
    if (ym && String(l.date || '').slice(0, 7) === ym) { monthCount++; monthMin += mins; }
    if (year && String(l.date || '').slice(0, 4) === year) yearMin += mins;
    if (DRILL_MAP[l.drill]) drillCnt[l.drill] = (drillCnt[l.drill] || 0) + 1;
  });

  const topDrillId = Object.keys(drillCnt).sort((a, b) => drillCnt[b] - drillCnt[a])[0] || '';
  const recent = list.slice(0, 6).map((l) => ({
    id: l.id,
    date: l.date,
    md: String(l.date || '').slice(5).replace('-', '/'),
    drillLabel: (DRILL_MAP[l.drill] && DRILL_MAP[l.drill].label) || '专项训练',
    minutes: l.minutes,
    stars: '★'.repeat(l.score || 3) + '☆'.repeat(5 - (l.score || 3)),
    weakTags: l.weakTags || [],
  }));

  return {
    totalCount: list.length,
    totalHours: r1(totalMin / 60),
    monthCount,
    monthHours: r1(monthMin / 60),
    yearMin,
    yearHours: r1(yearMin / 60),
    topDrill: topDrillId ? DRILL_MAP[topDrillId].label : '',
    recent,
  };
}

function weaknessTop3(growthMatches, trainingLogs, targetYm) {
  const monthsSet = Object.create(null);
  const ym = targetYm || '';
  if (ym) monthsSet[ym] = 1;
  (growthMatches || []).forEach((m) => { if (m && m.date) monthsSet[String(m.date).slice(0, 7)] = 1; });
  (trainingLogs || []).forEach((l) => { if (l && l.date) monthsSet[String(l.date).slice(0, 7)] = 1; });
  const months = Object.keys(monthsSet).filter((k) => /^\d{4}-\d{2}$/.test(k)).sort().reverse().slice(0, 6);
  const activeYm = months.indexOf(ym) >= 0 ? ym : (months[0] || ym);

  const count = Object.create(null);
  let totalHits = 0;
  const hit = (t) => {
    if (!WEAK_SET[t]) return;
    count[t] = (count[t] || 0) + 1;
    totalHits++;
  };

  (growthMatches || []).forEach((m) => {
    if (!m || !m.date || (activeYm && String(m.date).slice(0, 7) !== activeYm)) return;
    (m.tags || []).forEach(hit);
  });
  (trainingLogs || []).forEach((l) => {
    if (!l || !l.date || (activeYm && String(l.date).slice(0, 7) !== activeYm)) return;
    (l.weakTags || []).forEach(hit);
  });

  const sorted = Object.keys(count)
    .map((tag) => ({
      tag,
      count: count[tag],
      pct: totalHits ? Math.round((count[tag] / totalHits) * 100) : 0,
      drill: WEAK_SET[tag] || '专项练习',
    }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  return {
    ym: activeYm,
    ymLabel: activeYm ? `${activeYm.slice(0, 4)} 年 ${Number(activeYm.slice(5))} 月` : '本月',
    months: months.map((k) => ({ ym: k, label: `${Number(k.slice(5))}月` })),
    totalHits,
    top3: sorted.slice(0, 3),
  };
}

function goalsProgress(goals, stats) {
  const g = goals || { year: String(new Date().getFullYear()), matches: 0, hours: 0, level: 0 };
  const s = stats || {};
  const yearMatches = Number(s.yearMatches) || 0;
  const yearHours = r1((Number(s.yearTrainingMin) || 0) / 60);
  const curLevel = typeof s.currentLevel === 'number' && isFinite(s.currentLevel) ? s.currentLevel : null;
  const items = [];

  if (g.matches > 0) {
    const pct = Math.min(100, Math.round((yearMatches / g.matches) * 100));
    const left = Math.max(0, g.matches - yearMatches);
    items.push({
      k: 'matches',
      label: `年度正式比赛 ${g.matches} 场`,
      valText: `${yearMatches} / ${g.matches} 场`,
      pct,
      done: yearMatches >= g.matches,
      sub: left === 0 ? '年度目标已达成 ✓' : `还差 ${left} 场（只算正式战绩）`,
    });
  }
  if (g.hours > 0) {
    const pct = Math.min(100, Math.round((yearHours / g.hours) * 100));
    const left = r1(Math.max(0, g.hours - yearHours));
    items.push({
      k: 'hours',
      label: `年度训练 ${g.hours} 小时`,
      valText: `${yearHours} / ${g.hours} h`,
      pct,
      done: yearHours >= g.hours,
      sub: left === 0 ? '训练目标已达成 ✓' : `还差 ${left} 小时`,
    });
  }
  if (g.level > 0) {
    const targetText = R.fmtTier(g.level);
    const curText = curLevel !== null ? R.fmt(curLevel) : '待定级';
    const done = curLevel !== null && Number(R.fmt(curLevel)) >= g.level; // 按显示的两位小数比，3.45 不算达到 3.5
    // 进度条以 1.5 为起点映射到目标等级
    const pct = curLevel === null ? 0 : (done ? 100 : Math.max(8, Math.min(96, Math.round(((curLevel - 1.5) / Math.max(0.5, g.level - 1.5)) * 100))));
    items.push({
      k: 'level',
      label: `冲刺比赛等级 ${targetText}`,
      valText: `${curText} → ${targetText}`,
      pct,
      done,
      sub: curLevel === null ? '还没有比赛等级' : (done ? '已达到目标 ✓' : ''),
    });
  }

  return { year: g.year, has: items.length > 0, goals: g, items };
}

module.exports = {
  DRILLS,
  DURATIONS,
  RATINGS,
  WEAK_TAGS,
  GOAL_MATCH_OPTS,
  GOAL_HOUR_OPTS,
  GOAL_LEVEL_OPTS,
  sortLogs,
  goalsOf,
  localOf,
  dropLocal,
  uploadLocal,
  trainingSummary,
  weaknessTop3,
  goalsProgress,
};
