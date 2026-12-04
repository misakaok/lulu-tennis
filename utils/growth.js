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

/* ---------- 计分方式、决胜盘、比赛状态（2026-12-04 用户要求扩充） ----------
 * 计分方式：按局，或抢 7 / 10 / 11 分（只打一局抢分，只填双方分数；和原来的抢11分一样只用于练习赛）。
 *   抢分两种获胜条件：先到目标分即赢（胜方正好是目标分），或达到目标分且领先 2 分（by2）。
 *   存成 race: 7 | 10 | 11、by2: true；旧记录的 points11: true 就是抢 11 分、先到即赢（新存的抢11分先到即赢也照样带上，旧版小程序认得）。
 * 决胜盘（只在按局、三盘两胜时有）：正常打盘 / 抢 7 决胜 / 抢 10 决胜。抢分决胜一律要领先 2 分；1:1 后第三盘只填小分，
 *   存法和正式战绩的决胜盘抢十一样（{ a: 1, b: 0, tbA, tbB, mtb: true }），记录上带 decider: 'tb7' | 'tb10'。
 * 比赛状态：正常完赛（由比分和规则判断）/ 未打完 / 我方退赛 / 对方退赛。后三种保存打到哪儿算哪儿的实际比分（不能已经打完），
 *   存 finish；未打完的 result 是 'unfinished'：算进总场次，不算胜负和胜率；退赛按退赛方定胜负。 */
const RACE_TO = [7, 10, 11];
const DECIDERS = { set: '正常打盘', tb7: '抢7决胜', tb10: '抢10决胜' };
const FINISHES = { normal: '正常完赛', unfinished: '未打完', retiredMe: '我方退赛', retiredOpp: '对方退赛' };
const isN = (n) => Number.isSafeInteger(n) && n >= 0;

// 一局抢分（先到 to 分；by2 要领先 2 分）打到这个比分：'done' 分出胜负 / 'going' 还在打 / 'bad' 打不出这个比分
function raceState(x, y, to, by2) {
  const hi = Math.max(x, y), lo = Math.min(x, y);
  if (!by2) return hi === to && lo < to ? 'done' : hi < to ? 'going' : 'bad';
  if (hi >= to && hi - lo >= 2) return hi === to || hi - lo === 2 ? 'done' : 'bad';
  return hi < to || (hi - lo <= 1 && lo >= to - 1) ? 'going' : 'bad';
}
const raceRule = (to, by2) => `抢${to}分：先到 ${to} 分${by2 ? '并领先 2 分' : ''}的一方获胜`;
// 这条记录的抢分规则；按局是 null
function raceOf(x) {
  if (x && RACE_TO.indexOf(x.race) >= 0) return { to: x.race, by2: x.by2 === true };
  return x && x.points11 === true ? { to: 11, by2: false } : null;
}

// 抢分比分。partial：没打完 / 退赛，比分要还在进行中
function checkRace(sets, to, by2, partial) {
  const s = Array.isArray(sets) && sets.length === 1 ? sets[0] : null;
  if (!s || !isN(s.a) || !isN(s.b)) return { ok: false, msg: '请填写双方分数' };
  const st = raceState(s.a, s.b, to, by2);
  const out = [{ a: s.a, b: s.b }];
  if (st === 'bad') return { ok: false, msg: `${raceRule(to, by2)}，${s.a}:${s.b} 不是有效比分` };
  if (partial) return st === 'done' ? { ok: false, done: true, msg: DONE_MSG } : { ok: true, sets: out };
  if (st === 'going') return { ok: false, going: true, msg: raceRule(to, by2) };
  return { ok: true, winner: s.a > s.b ? 'a' : 'b', sets: out };
}
// 旧接口：抢11分、先到即赢
const checkPoints11 = (sets) => checkRace(sets, 11, false, false);

const DONE_MSG = '比分已经打完了，请选「正常完赛」';
const tbVal = (v) => (v === '' || v === undefined || v === null ? null
  : typeof v === 'number' ? v : (/^\d+$/.test(String(v).trim()) ? Number(String(v).trim()) : NaN));
// 打到一半的一盘（只能是最后一盘）：局分还到不了这一盘结束；抢七 / 决胜抢分的小分可以填到一半。打不出这个比分返回 null
function partialSet(s, cfg, isMtb) {
  const ta = tbVal(s.tbA), tb = tbVal(s.tbB);
  if ([ta, tb].some((v) => v !== null && !isN(v))) return null;
  if (isMtb) {
    const x = ta || 0, y = tb || 0;
    return raceState(x, y, cfg.mtbTo || R.MTB_TO, cfg.mtbBy2 === true || !cfg.noAd) === 'going' ? { a: 0, b: 0, tbA: x, tbB: y, mtb: true } : null;
  }
  const { a, b } = s, N = cfg.setGames, T = R.tbAt(cfg), hi = Math.max(a, b), lo = Math.min(a, b);
  if (a === T && b === T) { // 抢七打到一半
    if (ta === null && tb === null) return { a, b };
    const x = ta || 0, y = tb || 0;
    return raceState(x, y, R.TB_TO, !cfg.noAd) === 'going' ? { a, b, tbA: x, tbB: y } : null;
  }
  return hi < N || (T === N && hi === N && lo === N - 1) ? { a, b } : null;
}
// 按局、没打完的整场：前面的盘都打完了，最后一盘可以打到一半，整场还没分出胜负
function checkGamesPartial(raw, bestOf, cfg) {
  if (!Array.isArray(raw) || !raw.length || raw.length > bestOf) return { ok: false, msg: '请填写比分' };
  const need = Math.floor(bestOf / 2) + 1, won = { a: 0, b: 0 }, sets = [];
  for (let i = 0; i < raw.length; i++) {
    if (won.a === need || won.b === need) return { ok: false, msg: `比赛在第 ${i} 盘已经结束，请删除多余的盘` };
    const isMtb = !!(cfg.mtb && bestOf === 3 && i === 2);
    const pre = raw.length > 1 ? `第 ${i + 1} 盘：` : '';
    const c = R.cleanSet(raw[i], cfg, isMtb);
    const r = R.checkSet(c, cfg, isMtb);
    if (r.ok) { won[r.winner]++; sets.push(c); continue; }
    if (i < raw.length - 1) return { ok: false, msg: pre + r.msg };
    const p = partialSet(raw[i], cfg, isMtb);
    if (!p) return { ok: false, msg: pre + '比分不对' };
    sets.push(p);
  }
  if (won.a === need || won.b === need) return { ok: false, done: true, msg: DONE_MSG };
  return { ok: true, sets, won };
}
const hasScore = (sets) => (sets || []).some((s) => s.a || s.b || s.tbA || s.tbB);

/**
 * 只算比分（编辑页实时提示和保存前的校验共用）：x 里有 race / by2 / setGames / noAd / bestOf / decider / finish / sets。
 * 返回 { ok, msg, result: 'win' | 'lose' | 'unfinished', sets, won?, race, bestOf, decider, cfg, finish }
 */
function scoreOf(x) {
  const finish = x.finish === undefined || x.finish === null ? 'normal' : x.finish;
  if (!FINISHES[finish]) return { ok: false, msg: '请选择比赛状态' };
  if (x.race !== undefined && x.race !== null && x.race !== 0 && RACE_TO.indexOf(x.race) < 0) return { ok: false, msg: '计分方式不对' };
  if (x.setGames === 8 || x.mtb === true) return { ok: false, msg: '规则不对' };
  if (x.decider !== undefined && x.decider !== null && !DECIDERS[x.decider]) return { ok: false, msg: '决胜盘规则不对' };
  const race = raceOf(x);
  const bestOf = race || x.bestOf === 1 ? 1 : 3;
  const decider = !race && bestOf === 3 && (x.decider === 'tb7' || x.decider === 'tb10') ? x.decider : '';
  const cfg = Object.assign(R.normCfg({ setGames: x.setGames, noAd: x.noAd }), decider ? { mtb: true, mtbTo: decider === 'tb7' ? 7 : 10, mtbBy2: true } : {});
  const partial = finish !== 'normal';
  let res;
  if (race) res = checkRace(x.sets, race.to, race.by2, partial);
  else {
    if (!Array.isArray(x.sets) || !x.sets.length || x.sets.length > 3) return { ok: false, msg: '请填写比分' };
    const max = R.maxGames(cfg);
    if (x.sets.some((s) => !s || ![s.a, s.b].every((n) => Number.isInteger(n) && n >= 0 && n <= max))) return { ok: false, msg: '比分不对' };
    res = partial ? checkGamesPartial(x.sets, bestOf, cfg) : R.checkMatch(x.sets, bestOf, cfg);
    // 选了正常完赛、比分却还在打：提示选未打完或退赛
    if (!res.ok && !partial && hasScore(x.sets) && checkGamesPartial(x.sets, bestOf, cfg).ok) res = { ok: false, msg: `${res.msg}；没打完请选「未打完」或退赛` };
  }
  if (race && !res.ok && res.going) res = { ok: false, msg: `${raceRule(race.to, race.by2)}；没打完请选「未打完」或退赛` };
  if (!res.ok) return { ok: false, msg: res.msg };
  if (finish === 'unfinished' && !hasScore(res.sets)) return { ok: false, msg: '请填写打到哪儿的比分' };
  const result = finish === 'unfinished' ? 'unfinished' : finish === 'retiredMe' ? 'lose' : finish === 'retiredOpp' ? 'win' : res.winner === 'a' ? 'win' : 'lose';
  return { ok: true, result, sets: res.sets, won: res.won, race, bestOf, decider, cfg, finish };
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
  if (raceOf(x) && x.kind !== 'practice') return { ok: false, msg: '抢分只用于练习赛' };
  const sc = scoreOf(x);
  if (!sc.ok) return { ok: false, msg: sc.msg };
  const tags = Array.isArray(x.tags) ? x.tags : [];
  if (tags.some((t) => NOTE_TAGS.indexOf(t) < 0)) return { ok: false, msg: '备注只能从选项里选' };
  const uniq = NOTE_TAGS.filter((t) => tags.indexOf(t) >= 0); // 去重，并按固定顺序存
  if (uniq.length > MAX_TAGS) return { ok: false, msg: `备注最多选 ${MAX_TAGS} 个` };
  const r = sc.race;
  return {
    ok: true,
    rec: {
      date: x.date, type: x.type, kind: x.kind,
      setGames: sc.cfg.setGames, noAd: sc.cfg.noAd, bestOf: sc.bestOf,
      ...(r ? { race: r.to } : {}), ...(r && r.by2 ? { by2: true } : {}), ...(r && r.to === 11 && !r.by2 ? { points11: true } : {}),
      ...(sc.decider ? { decider: sc.decider } : {}),
      sets: sc.sets, result: sc.result, ...(sc.finish !== 'normal' ? { finish: sc.finish } : {}), tags: uniq,
    },
  };
}
// 列表上的计分方式：「抢11分」「抢7分 · 领先2分」「抢10决胜」；按局一盘 / 三盘两胜不写
function modeText(rec) {
  const r = raceOf(rec);
  if (r) return `抢${r.to}分` + (r.by2 ? ' · 领先2分' : '');
  return rec && DECIDERS[rec.decider] && rec.decider !== 'set' ? DECIDERS[rec.decider] : '';
}
// 2026-12-04 之前的旧版小程序只认识按局和抢11分先到即赢：用了别的规则的记录交给它编辑会被当成按局正常完赛存回去，
//   改写胜负、丢掉规则。新版保存时带 v: REC_VER，云端见到这种记录、请求又不带版本号就拒绝（旧格式的记录旧版照常能改）
const REC_VER = 2;
function needsNewClient(rec) {
  const r = raceOf(rec);
  return !!(rec && ((r && (r.to !== 11 || r.by2)) || (DECIDERS[rec.decider] && rec.decider !== 'set') || (FINISHES[rec.finish] && rec.finish !== 'normal')));
}
const finishText = (rec) => (rec && rec.finish && rec.finish !== 'normal' ? FINISHES[rec.finish] || '' : '');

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

// 比分文字（我在前，写法和球员主页的战绩一样）：「4-2 4-3(7-5)」；决胜盘抢分只写小分「[10-8]」
const hasTb = (s) => typeof s.tbA === 'number' && typeof s.tbB === 'number';
function scoreText(rec) {
  return (rec.sets || []).map((s) => (s.mtb === true ? (hasTb(s) ? `[${s.tbA}-${s.tbB}]` : '[0-0]')
    : `${s.a}-${s.b}` + (hasTb(s) ? `(${s.tbA}-${s.tbB})` : ''))).join(' ');
}

/**
 * 私人记录的统计（全部由记录实时计算，删改后马上跟着变）。records 是本人的全部私人记录
 */
// 未打完的（result: 'unfinished'）算进场次（played），不算胜负：胜率 = 胜 / (胜 + 负)，decided 是分出胜负的场数；连胜、最近几场也跳过
function summary(records, today) {
  const list = (records || []).slice().sort(byDate);
  const tally = (rows) => {
    const win = rows.filter((r) => r.result === 'win').length, lose = rows.filter((r) => r.result === 'lose').length;
    return { played: rows.length, win, lose, unfinished: rows.length - win - lose, decided: win + lose, rate: pct(win, win + lose) };
  };
  const decided = list.filter((r) => r.result === 'win' || r.result === 'lose');
  const all = tally(list);
  const months = lastMonths(today, 6);
  const thisYm = months[5], lastYm = months[4];
  const inMonth = (ym) => list.filter((r) => ymOf(r.date) === ym);
  // 当前连胜 / 连败（从最近一场往回数）、最长连胜（按时间顺序）
  let cur = 0, curWin = null;
  for (const r of decided) {
    const w = r.result === 'win';
    if (curWin === null) curWin = w;
    if (w !== curWin) break;
    cur++;
  }
  let best = 0, run = 0;
  decided.slice().reverse().forEach((r) => { run = r.result === 'win' ? run + 1 : 0; if (run > best) best = run; });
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
    recent: decided.slice(0, 10).map((r) => (r.result === 'win' ? 'W' : 'L')),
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
  RACE_TO, DECIDERS, FINISHES, REC_VER, needsNewClient, raceOf, raceState, checkRace, scoreOf, modeText, finishText,
  MAX_COURT_VISITS, NEAR_M, distM, cleanCourt,
  DRILLS, DURATIONS, RATINGS, WEAK_TAGS, GOAL_MATCH_OPTS, GOAL_HOUR_OPTS, GOAL_LEVEL_OPTS, MAX_TRAINING, cleanTraining, cleanGoals };
