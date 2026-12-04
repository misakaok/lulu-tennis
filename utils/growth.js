// 成长档案 · 私人比赛记录（只有本人可见）：字段校验和统计，小程序端和云函数共用（scripts/sync-shared.sh）。
//   私人记录和正式战绩（utils/official.js）是两回事：不进排行、等级分、球员主页，也不和正式战绩相加。
//   比分用 utils/rules.js 的 checkMatch 校验，胜负由比分算出，不能单独填。
//   「备注」只能从 NOTE_TAGS 里选（个人主体不放自由文字），没有对手、地点之类的文字字段。
const R = require('./rules');

const TYPES = { single: '单打', double: '双打' };
const KINDS = { practice: '练习赛', formal: '正式比赛' };
const NOTE_TAGS = ['状态好', '发挥稳定', '发球好', '接发好', '底线稳', '网前好', '失误多', '体能不足', '心态波动', '天气影响', '换了球拍', '有伤在身'];
const MAX_TAGS = 5;
const MAX_RECORDS = 2000; // 每人最多保存的私人记录数（防滥用）
const MIN_DATE = '2000-01-01';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

function checkPoints11(sets) {
  const score = Array.isArray(sets) && sets.length === 1 ? sets[0] : null;
  if (!score || ![score.a, score.b].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    return { ok: false, msg: '请填写双方分数' };
  }
  const { a, b } = score;
  // 抢11分（2026-11-24 用户要求）：先到 11 分直接赢，不用领先 2 分，所以胜方正好 11 分、负方 0～10 分
  if (Math.max(a, b) !== 11 || a === b) return { ok: false, msg: '抢11分：先到 11 分的一方获胜，胜方 11 分、负方 0～10 分' };
  return { ok: true, winner: a > b ? 'a' : 'b', sets: [{ a, b }] };
}

/**
 * 整理并校验一条私人比赛记录。input 来自小程序端，today 是今天（YYYY-MM-DD，云端按北京时间算）。
 * 只取认识的字段，其余一律丢掉。返回 { ok: true, rec } 或 { ok: false, msg }
 */
function clean(input, today) {
  const x = input && typeof input === 'object' ? input : {};
  if (!validDate(x.date)) return { ok: false, msg: '请选择比赛日期' };
  if (x.date < MIN_DATE) return { ok: false, msg: '比赛日期不对' };
  if (today && x.date > today) return { ok: false, msg: '比赛日期不能晚于今天' };
  if (!TYPES[x.type]) return { ok: false, msg: '请选择单打或双打' };
  if (!KINDS[x.kind]) return { ok: false, msg: '请选择练习赛或正式比赛' };
  if (x.setGames === 8 || x.mtb === true) return { ok: false, msg: '规则不对' };
  const cfg = R.normCfg(x);
  const points11 = x.points11 === true;
  if (points11 && x.kind !== 'practice') return { ok: false, msg: '抢11分只用于练习赛' };
  const bestOf = points11 || x.bestOf === 1 ? 1 : 3;
  let res;
  if (points11) {
    res = checkPoints11(x.sets);
  } else {
    if (!Array.isArray(x.sets) || !x.sets.length || x.sets.length > 3) return { ok: false, msg: '请填写比分' };
    const max = R.maxGames(cfg);
    if (x.sets.some((s) => !s || ![s.a, s.b].every((n) => Number.isInteger(n) && n >= 0 && n <= max))) {
      return { ok: false, msg: '比分不对' };
    }
    res = R.checkMatch(x.sets, bestOf, cfg);
  }
  if (!res.ok) return { ok: false, msg: res.msg };
  const tags = Array.isArray(x.tags) ? x.tags : [];
  if (tags.some((t) => NOTE_TAGS.indexOf(t) < 0)) return { ok: false, msg: '备注只能从选项里选' };
  const uniq = NOTE_TAGS.filter((t) => tags.indexOf(t) >= 0); // 去重，并按固定顺序存
  if (uniq.length > MAX_TAGS) return { ok: false, msg: `备注最多选 ${MAX_TAGS} 个` };
  return {
    ok: true,
    rec: {
      date: x.date, type: x.type, kind: x.kind,
      setGames: cfg.setGames, noAd: cfg.noAd, bestOf,
      ...(points11 ? { points11: true } : {}),
      sets: res.sets, result: res.winner === 'a' ? 'win' : 'lose', tags: uniq,
    },
  };
}

const pct = (win, played) => (played ? Math.round((win / played) * 100) : 0);
const ymOf = (date) => String(date || '').slice(0, 7);
// 往前数 n 个月（含本月），返回 ['2026-06', …, '2026-11']
function lastMonths(today, n) {
  let y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const out = [];
  for (let i = 0; i < n; i++) {
    out.unshift(`${y}-${m < 10 ? '0' + m : m}`);
    m--; if (!m) { m = 12; y--; }
  }
  return out;
}
const byDate = (x, y) => String(y.date).localeCompare(String(x.date)) || (y.createdAt || 0) - (x.createdAt || 0);

// 比分文字（我在前，写法和球员主页的战绩一样）：「4-2 4-3(7-5)」
function scoreText(rec) {
  return (rec.sets || []).map((s) => `${s.a}-${s.b}` + (typeof s.tbA === 'number' && typeof s.tbB === 'number' ? `(${s.tbA}-${s.tbB})` : '')).join(' ');
}

/**
 * 私人记录的统计（全部由记录实时计算，删改后马上跟着变）。records 是本人的全部私人记录
 */
function summary(records, today) {
  const list = (records || []).slice().sort(byDate);
  const tally = (rows) => { const win = rows.filter((r) => r.result === 'win').length; return { played: rows.length, win, lose: rows.length - win, rate: pct(win, rows.length) }; };
  const all = tally(list);
  const months = lastMonths(today, 6);
  const thisYm = months[5], lastYm = months[4];
  const inMonth = (ym) => list.filter((r) => ymOf(r.date) === ym);
  // 当前连胜 / 连败（从最近一场往回数）、最长连胜（按时间顺序）
  let cur = 0, curWin = null;
  for (const r of list) {
    const w = r.result === 'win';
    if (curWin === null) curWin = w;
    if (w !== curWin) break;
    cur++;
  }
  let best = 0, run = 0;
  list.slice().reverse().forEach((r) => { run = r.result === 'win' ? run + 1 : 0; if (run > best) best = run; });
  const trend = months.map((ym) => Object.assign({ ym, label: Number(ym.slice(5)) + '月' }, tally(inMonth(ym))));
  const peak = Math.max(1, ...trend.map((t) => t.played));
  trend.forEach((t) => { t.h = Math.round((t.played / peak) * 100); });
  return Object.assign(all, {
    single: tally(list.filter((r) => r.type === 'single')),
    double: tally(list.filter((r) => r.type === 'double')),
    practice: tally(list.filter((r) => r.kind === 'practice')),
    formal: tally(list.filter((r) => r.kind === 'formal')),
    thisMonth: tally(inMonth(thisYm)), lastMonth: tally(inMonth(lastYm)),
    streak: { n: cur, win: !!curWin }, bestStreak: best,
    recent: list.slice(0, 10).map((r) => (r.result === 'win' ? 'W' : 'L')),
    trend,
  });
}

/* ---------- 球场地图：手动点亮（打卡）一个球场 ----------
 * 只有本人可见（集合 court_visits，经云函数按 OPENID 读写）。一条 = 某天去过某个球场：
 *   日期 + 地图选点的坐标 + 地点名称和地址（来自 wx.chooseLocation，不手写；云端检测通过才保存，没通过只存坐标）。
 * 参加过的活动由小程序按活动地点自动点亮（pkg-manage/utils/courts.js），不存在这里。 */
const MAX_COURT_VISITS = 1000; // 每人最多打卡次数（防滥用）
const NEAR_M = 100; // 相距不到 100 米算同一个球场
// 两点距离（米）
function distM(a, b) {
  const rad = Math.PI / 180, dLat = (b.latitude - a.latitude) * rad, dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function cleanCourt(input, today) {
  const E = require('./event');
  const v = input || {};
  if (!validDate(v.date) || v.date < MIN_DATE || v.date > today) return { ok: false, msg: '日期不对' };
  const location = E.locationOf(v.location);
  if (!location) return { ok: false, msg: '请在地图上选择球场' };
  return { ok: true, rec: { date: v.date, location, place: E.placeOf(v.place) } };
}

/* ---------- 训练打卡、赛季目标（只有本人可见） ----------
 * 2026-12-04 用户要求从本机改成存云端（集合 training_logs、season_goals，经云函数按 OPENID 读写）：
 *   原来只在手机上，换手机、删小程序、退出成员身份都会丢。全部固定选项，没有文字输入。 */
const DRILLS = [
  { id: 'serve', label: '发球专项', short: '发球' },
  { id: 'rally', label: '底线多拍', short: '底线' },
  { id: 'return', label: '接发球', short: '接发' },
  { id: 'volley', label: '网前截击', short: '截击' },
  { id: 'footwork', label: '步法体能', short: '步法' },
];
const DURATIONS = [15, 30, 45, 60, 90, 120];
const RATINGS = [1, 2, 3, 4, 5];
// 固定复盘短板标签（含成长档案比赛里的负向备注标签，方便跨记录统一按月统计 Top3）
const WEAK_TAGS = [
  { tag: '一发掉速', drill: '发球专项' },
  { tag: '反手偏浅', drill: '底线多拍' },
  { tag: '关键分保守', drill: '模拟局分抗压' },
  { tag: '接发偏短', drill: '接发球' },
  { tag: '截击不稳', drill: '网前截击' },
  { tag: '移动偏慢', drill: '步法体能' },
  { tag: '失误多', drill: '底线多拍' },
  { tag: '体能不足', drill: '步法体能' },
  { tag: '心态波动', drill: '模拟局分抗压' },
];
const GOAL_MATCH_OPTS = [0, 20, 30, 50, 80, 100];
const GOAL_HOUR_OPTS = [0, 10, 20, 40, 60, 100];
const GOAL_LEVEL_OPTS = [0, 2.5, 3.0, 3.5, 4.0, 4.5];
const MAX_TRAINING = 2000; // 每人最多保存的训练打卡数（防滥用）

// 一条训练打卡：项目、时长（5～300 分钟）、完成度 1～5、最多 3 个复盘标签；多余字段丢掉
function cleanTraining(input, today) {
  const x = input && typeof input === 'object' ? input : {};
  if (!DRILLS.some((d) => d.id === x.drill)) return { ok: false, msg: '请选择训练项目' };
  const minutes = Number(x.minutes);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 300) return { ok: false, msg: '请选择训练时长' };
  const score = Number(x.score);
  if (!Number.isInteger(score) || score < 1 || score > 5) return { ok: false, msg: '请选择完成度' };
  if (!validDate(x.date) || x.date < MIN_DATE || x.date > today) return { ok: false, msg: '训练日期不对' };
  const raw = Array.isArray(x.weakTags) ? x.weakTags : [];
  const weakTags = WEAK_TAGS.map((w) => w.tag).filter((t) => raw.indexOf(t) >= 0).slice(0, 3);
  return { ok: true, rec: { date: x.date, drill: x.drill, minutes, score, weakTags } };
}
// 某一年的赛季目标：只认固定档位，不认的当 0（不设）；年份只能是今年或往前几年
function cleanGoals(year, input, today) {
  const y = String(year || '');
  const now = Number(String(today || '').slice(0, 4));
  if (!/^\d{4}$/.test(y) || !now || Number(y) > now || Number(y) < 2000) return { ok: false, msg: '年份不对' };
  const x = input && typeof input === 'object' ? input : {};
  const pick = (opts, v) => (opts.indexOf(Number(v)) >= 0 ? Number(v) : 0);
  return { ok: true, rec: { year: y, matches: pick(GOAL_MATCH_OPTS, x.matches), hours: pick(GOAL_HOUR_OPTS, x.hours), level: pick(GOAL_LEVEL_OPTS, x.level) } };
}

module.exports = { TYPES, KINDS, NOTE_TAGS, MAX_TAGS, MAX_RECORDS, clean, checkPoints11, summary, scoreText, lastMonths, validDate,
  MAX_COURT_VISITS, NEAR_M, distM, cleanCourt,
  DRILLS, DURATIONS, RATINGS, WEAK_TAGS, GOAL_MATCH_OPTS, GOAL_HOUR_OPTS, GOAL_LEVEL_OPTS, MAX_TRAINING, cleanTraining, cleanGoals };
