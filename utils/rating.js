// 水平分（类似 NTRP）：内部按两位小数精确计算（如 2.55 / 2.95 / 3.14），比赛等级在界面上也显示两位小数（见 fmt）；自评、建议水平等档位按 0.5 一档（fmtTier）
//
// 算法（混合表现分 + 大分差预期内获胜对称衰减 + 连胜加速）：
//   1. 每人有一个起始水平：首次参赛前锁定的自评水平（startLevel / level），没有自评的默认 2.50
//   2. 每场比赛按日期与同日活动轮次先后（小组赛 → 淘汰赛各轮 → 决赛）计算：
//        预期得局率 E_share = 1 / (1 + 10^(-(我方水平 - 对方水平) / 1.4))
//        预期胜盘/胜场率 E_win = 由单局胜率 E_share 推出的对应局制（4/6/8 局、一盘/三盘两胜）精确对称胜率
//        综合赛前预期 E = 0.7 × E_share + 0.3 × E_win
//        综合实际表现 S = 0.7 × (我方赢的局数 / 总局数) + 0.3 × 胜负(1 或 0)
//        变化 = K × (S − E) × 这场的份量 × 大分差对称衰减 × 定级可靠度折扣
//      份量分开算（weighOf）：得局率按打了多少局（min(1, 总局数 / 8)），胜负按局制给固定份量（4 局制一盘 0.65，其他 1）；
//      S、E 里得局率和胜负的占比也跟着份量走，打满 8 局就是 0.7 / 0.3。原来整场一起乘局数权重，局数少的大比分输球
//      反而比 3:4 输扣得少（2026-12-27 改）：现在同一场多拿一局，结果一定更好
//      既保留「输了但局数远超预期仍能涨分（虽败犹荣）」，又打破纯得局率下业余球友连续赢球的天花板，避免同档/半档正常赢球反而掉分。
//   3. 大分差预期内获胜对称衰减（防明面高分专挑新手刷蛋 + 保护低分新手，且保持强手长期零漂移）：
//      当赛前分差 gap = |我方 - 对方| > 0.5 且高分方按预期获胜时，双方本场涨跌幅双向同乘 1 / (1 + ((gap - 0.5) / 0.45)^2)；
//      低分方爆冷赢球时不衰减（全额奖励/扣分）。不同于早年已废弃的「高出 0.5 赢球不加分」（单向封顶会导致强手只跌不涨），
//      双向同系数缩放令高分方赢球区间内的微涨与微跌严格对称，强手长期水平不漂移，但靠虐低一档以上新手刷蛋几乎涨不动。
//   4. 定级期与连胜超预期加速（防高手填低自评混新手局慢速炸鱼，兼顾快速进步球友）：
//      前 5 场是「定级中」（K = 0.8），定级后基础 K = 0.4（2026-12-27 从 1.2 / 0.6 调小：用真实比赛回测，预测胜负更准、跳动更小）；定级后若对同级或更高水平对手（我方 - 对方 < 0.5）连续赢球且场场综合表现高于预期，
//      第 4 连胜起临时放大 K（每多连胜 1 场 +0.1，最高至 0.8），输球、未超预期则归零；赢低自己 0.5 以上的对手不攒连胜加速。
//   5. 同场有人还在定级期：赛前预期是按两队平均水平算的，里面还没定级的人占多少，定级完成的一方这场就少算多少——
//      每人的定级进度 = 已打场数 / 5（满了算 1）；搭档按 1/本队人数、每位对手按 1/对方人数计没定级的部分，加起来是 u，
//      这场按 1 − u 计（不小于 0）；定级中的一方照常全额变化。
//   6. 双打：两人平均分作为队伍水平；两人各按自己的 K（定级中 / 连胜加速 / 定级后）和上面的折扣变化，多数时候相同。

const ID = require('./ident');

const DEFAULT_LEVEL = 2.5;
const MIN_LEVEL = 1.0;
const MAX_LEVEL = 7.0;
const SCALE = 1.4;            // 水平差 0.5 → 预期得局率约 70%
const K_NEW = 0.8;            // 定级期
const K_EST = 0.4;            // 定级后
const PROVISIONAL = 5;        // 前 5 场为定级期
const WIN_WEIGHT = 0.3;       // 综合表现分中「胜负」占 30%，「得局率」占 70%
const FULL_GAMES = 8;         // 得局率部分的满权重局数（8 局及以上按 100% 计，兼顾 4 局制与 6 局制）
const WIN_SHORT = 0.65;       // 胜负部分的份量：4 局制只打一盘时（一盘平均五局多，约 0.65 × 8 局），其他都是 1
const DAMP_GAP = 0.5;         // 分差超过 0.5 且高分方按预期赢球时启用对称衰减
const DAMP_WIDTH = 0.45;      // 对称衰减平滑宽度
const STREAK_AT = 3;          // 已有 3 连胜超预期后，第 4 场起启用连胜加速
const STREAK_STEP = 0.1;      // 连胜加速每场递增 K 幅度（上限 K_NEW）

const SELF_LEVELS = [
  { v: 1.5, t: '1.5 刚开始学，还不太能回球' },
  { v: 2.0, t: '2.0 能简单对拉几拍' },
  { v: 2.5, t: '2.5 能稳定对拉，会发球' },
  { v: 3.0, t: '3.0 中速球稳定，有方向控制' },
  { v: 3.5, t: '3.5 能控制深度和旋转，会上网' },
  { v: 4.0, t: '4.0 有得分武器，比赛经验丰富' },
  { v: 4.5, t: '4.5 力量和变化都好，常打比赛' },
];

const round2 = (x) => Math.round(x * 100) / 100;
const clamp = (x) => Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, x));
const avg = (arr) => arr.reduce((s, x) => s + x, 0) / arr.length;
// 一个人的「定级进度」：赛前已打场数 / 定级场数（满了算 1）
const certOf = (p) => Math.min(p.played || 0, PROVISIONAL) / PROVISIONAL;
// 这场对 me 计入的比例：赛前预期（两队平均水平之差）里，搭档按 1/本队人数、每位对手按 1/对方人数算没定级的部分，1 减去它（不小于 0）
function relFor(team, opp, me) {
  let u = 0;
  team.forEach((q) => { if (q !== me) u += (1 - certOf(q)) / team.length; });
  opp.forEach((o) => { u += (1 - certOf(o)) / opp.length; });
  return Math.max(0, 1 - u);
}

function expectedShare(ra, rb) { return 1 / (1 + Math.pow(10, -(ra - rb) / SCALE)); }

// 单局胜率为 p 时赢下一盘的理论概率：严格满足 setWinProb(p) + setWinProb(1 - p) === 1
function setWinProb(p, setGames) {
  const q = 1 - p;
  if (setGames === 4) return Math.pow(p, 4) * (1 + 4 * q + 10 * q * q + 20 * q * q * q);
  if (setGames === 8) {
    let s = 0, c = 1;
    for (let k = 0; k <= 6; k++) { if (k > 0) c = (c * (7 + k)) / k; s += c * Math.pow(q, k); }
    const p77 = c * 2 * Math.pow(p, 7) * Math.pow(q, 7);
    return Math.pow(p, 8) * s + p77 * p * p * (1 + 2 * q);
  }
  return Math.pow(p, 6) * (1 + 6 * q + 21 * q * q + 56 * Math.pow(q, 3) + 126 * Math.pow(q, 4))
    + 252 * Math.pow(p, 7) * Math.pow(q, 5) * (1 + 2 * q);
}

function expectedWin(ra, rb, setGames, bestOf) {
  const ps = setWinProb(expectedShare(ra, rb), setGames === 4 ? 4 : setGames === 8 ? 8 : 6);
  return bestOf === 3 ? ps * ps * (3 - 2 * ps) : ps;
}

function expectedPerf(ra, rb, setGames, bestOf) {
  return (1 - WIN_WEIGHT) * expectedShare(ra, rb) + WIN_WEIGHT * expectedWin(ra, rb, setGames, bestOf);
}

// 一场的份量和综合表现：得局率部分按局数、胜负部分按局制固定，合起来 perf / expPerf 是按份量加权的平均，
//   变化 ∝ weight × (perf − expPerf)。正式计算和赛前模拟都用这个
function weighOf(share, winScore, mine, opp, setGames, bestOf, total) {
  const wg = (1 - WIN_WEIGHT) * Math.min(1, total / FULL_GAMES);
  const ww = WIN_WEIGHT * (setGames === 4 && bestOf !== 3 ? WIN_SHORT : 1);
  const weight = wg + ww;
  return {
    weight,
    perf: (wg * share + ww * winScore) / weight,
    expPerf: (wg * expectedShare(mine, opp) + ww * expectedWin(mine, opp, setGames, bestOf)) / weight,
  };
}

// 大分差预期内获胜对称衰减：双方分差 > 0.5 且高分方获胜时，胜负双方同乘这一系数；弱方爆冷赢球不衰减（返回 1）
function mismatchDamp(mine, opp, winScore) {
  if (winScore !== 1 && winScore !== 0) return 1;
  const gap = Math.abs(mine - opp);
  if (gap <= DAMP_GAP) return 1;
  const favWon = (mine > opp && winScore === 1) || (opp > mine && winScore === 0);
  if (!favWon) return 1;
  const x = (gap - DAMP_GAP) / DAMP_WIDTH;
  return 1 / (1 + x * x);
}

function kFor(prov, streak, mine, opp, winScore, perf, expPerf) {
  if (prov) return K_NEW;
  if (winScore === 1 && perf > expPerf + 1e-9 && mine - opp < DAMP_GAP && (streak || 0) >= STREAK_AT) {
    return Math.min(K_NEW, K_EST + STREAK_STEP * ((streak || 0) - STREAK_AT + 1));
  }
  return K_EST;
}

function nextStreak(streak, mine, opp, winScore, perf, expPerf) {
  if (winScore !== 1 || perf <= expPerf + 1e-9) return 0;
  if (mine - opp >= DAMP_GAP) return streak || 0; // 赢低一档以上的对手不攒连胜加速，也不清空已有同级连胜
  return (streak || 0) + 1;
}

function setGamesOf(m) {
  if (m && (m.setGames === 4 || m.setGames === 6 || m.setGames === 8)) return m.setGames;
  let maxG = 0;
  ((m && m.sets) || []).forEach((s) => { maxG = Math.max(maxG, s.a || 0, s.b || 0); });
  return maxG >= 8 ? 8 : maxG >= 5 ? 6 : 4;
}

function bestOfOf(m) {
  return m && (m.bestOf === 3 || (Array.isArray(m.sets) && m.sets.length >= 2)) ? 3 : 1;
}

function timeOf(m) {
  const t = m.createdAt ? new Date(m.createdAt).getTime() : 0;
  return isNaN(t) ? 0 : t;
}

// 同一活动内的阶段轮次先后：小组赛 → 淘汰赛各轮（按轮次递增）→ 旧活动第 3、4 名；避免补录或改分打乱同日活动顺序
function drawStageOrder(key) {
  if (!key) return 0;
  const base = String(key).replace(/[sd]$/, ''); // 遭遇赛单/双打子场次后缀
  if (/^g\d+-\d+-\d+$/.test(base)) return 10;
  const bout = /^rb(\d+)$/.exec(base); // 红蓝对抗：按场次编号
  if (bout) return 10 + Number(bout[1]);
  const ko = /^(\d+)-\d+$/.exec(base);
  if (ko) return 100 + Number(ko[1]);
  const gko = /^k(\d+)-\d+$/.exec(base);
  if (gko) return 200 + Number(gko[1]);
  if (base === 'p3' || base === 'kp3') return 900;
  return 500;
}

// 比赛先后只有这一套：水平分、连胜、亮点、生涯、战绩列表都用它。返回从早到晚排好的新数组（按引用缓存，只读，要倒过来先复制）。
//   日期 → 活动（按这个活动当天最早录入的一场排，同一天两个活动不穿插）→ 阶段轮次 → 录入时间 → 编号。
//   先给每场算好完整的排序值再比：只拿两场互相比（同活动看轮次、不同活动看录入时间）会绕成圈，排出来的先后不可靠。
//   要传全部正式战绩、排完再筛某个人：只拿一部分来排，两个活动谁先谁后可能和别处不一样
const orderMemo = new WeakMap();
function ordered(matches) {
  matches = matches || [];
  const hit = orderMemo.get(matches);
  if (hit && hit.n === matches.length) return hit.v;
  const first = {};
  const rows = matches.map((m) => {
    const t = timeOf(m), date = String(m.date || ''), draw = String(m.drawId || ''), k = date + '#' + draw;
    if (draw && (first[k] === undefined || t < first[k])) first[k] = t;
    return { m, date, draw, k, t, st: draw ? drawStageOrder(m.drawKey) : 0, id: String(m._id || '') };
  });
  rows.forEach((r) => { r.at = r.draw ? first[r.k] : r.t; });
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  rows.sort((x, y) => cmp(x.date, y.date) || x.at - y.at || cmp(x.draw, y.draw) || x.st - y.st || x.t - y.t || cmp(x.id, y.id));
  const v = rows.map((r) => r.m);
  orderMemo.set(matches, { n: matches.length, v });
  return v;
}
const newestFirst = (matches) => ordered(matches).slice().reverse();

/**
 * matches: 全部比赛（带 aKeys / bKeys 统计身份，见 utils/ident.js；没有时按名字）
 * startLevels: { 统计身份或名字: 起始自评水平 }（startLevelsFrom）
 * 返回 { players: { 统计身份: { key, name, level, played, provisional, streak, history } }, deltas: { 比赛id: { 统计身份: 变化 } },
 *        pre: { 比赛id: { a, b, prov } } 赛前双方的等级（双打是两人平均）、是否有人还在定级期，亮点标签「爆冷」用，
 *        explain: { 比赛id: { 统计身份: 这一场实际参与计算的数据 } }（比赛详情「这场为什么涨分 / 掉分」用，见 whyOf）}
 * explain 只是把下面计算时用到的值原样记下来，不参与计算，不改变 players / deltas / pre 的结果
 */
function computeRatings(matches, startLevels) {
  startLevels = startLevels || {};
  const P = {}, deltas = {}, pre = {}, explain = {};
  const startOf = (k, n) => {
    if (typeof startLevels[k] === 'number') return startLevels[k];
    // 账号（用户 ID）没有自评就用默认值，不按名字去借别人的；只有按名字统计的才按名字找
    if (k === n || k.indexOf('n:') === 0) return typeof startLevels[n] === 'number' ? startLevels[n] : DEFAULT_LEVEL;
    return DEFAULT_LEVEL;
  };
  const get = (k, n) => P[k] || (P[k] = { key: k, name: n, rating: startOf(k, n), played: 0, streak: 0, history: [] });
  const team = (m, side) => { const ks = m[side + 'Keys'] || []; return (m[side] || []).map((n, i) => get(ks[i] || n, n)); };

  // 弃权、中途退赛不计入水平分
  const list = ordered(matches).filter((m) => (!m.outcome && !m.walkover) || m.outcome === 'normal');

  list.forEach((m) => {
    const A = team(m, 'a'), B = team(m, 'b');
    if (!A.length || !B.length) return;
    let ga = 0, gb = 0;
    (m.sets || []).forEach((s) => { ga += s.a || 0; gb += s.b || 0; });
    const total = ga + gb;
    if (!total) return;

    const ra = avg(A.map((p) => p.rating)), rb = avg(B.map((p) => p.rating));
    if (m._id) pre[m._id] = { a: round2(ra), b: round2(rb), prov: A.concat(B).some((p) => p.played < PROVISIONAL) };
    const setGames = setGamesOf(m), bestOf = bestOfOf(m);
    const winA = m.winner === 'a' ? 1 : m.winner === 'b' ? 0 : (ga > gb ? 1 : ga < gb ? 0 : 0.5);
    const winB = 1 - winA;
    const S = ga / total, E = expectedShare(ra, rb);
    const { weight, perf: perfA, expPerf: expPerfA } = weighOf(S, winA, ra, rb, setGames, bestOf, total);
    const damp = mismatchDamp(ra, rb, winA);
    const d = {}, x = {};
    // 每人这场计入的比例：全部按赛前场数先算好（A 队先更新会改 played）
    const relOf = {};
    A.forEach((p) => { relOf[p.key] = relFor(A, B, p); });
    B.forEach((p) => { relOf[p.key] = relFor(B, A, p); });
    const update = (tm, side, s, e, perf, expP, winScore, mine, opp, gMine, gOpp) => tm.forEach((p) => {
      const prov = p.played < PROVISIONAL;
      const streakBefore = p.streak || 0;
      const K = kFor(prov, streakBefore, mine, opp, winScore, perf, expP);
      const streakBoost = !prov && K > K_EST;
      const rel = prov ? 1 : relOf[p.key]; // 自己定级完成、同场有人还在定级期：按他们在赛前预期里占的比例少算
      const raw = K * (perf - expP) * weight * damp * rel;
      const delta = raw;
      const before = p.rating;
      p.rating = clamp(p.rating + delta);
      const moved = round2(p.rating - before); // 实际变化（到了上下限时比 delta 小）：列表箭头、走势和「为什么涨分」都用它，方向一致
      x[p.key] = {
        side, before, after: p.rating, raw, delta, K, weight, damp, rel, prov,
        streakBefore, streakBoost, playedBefore: p.played, size: tm.length,
        mine, opp, share: s, expected: e, perf, expPerf: expP,
        games: gMine, oppGames: gOpp, won: winScore === 1,
        setGames, bestOf,
        clamped: p.rating !== before + delta,
      };
      p.played++;
      p.streak = nextStreak(streakBefore, mine, opp, winScore, perf, expP);
      d[p.key] = moved;
      p.history.push({ id: m._id, date: m.date, level: round2(p.rating), delta: moved });
    });
    update(A, 'a', S, E, perfA, expPerfA, winA, ra, rb, ga, gb);
    update(B, 'b', 1 - S, 1 - E, 1 - perfA, 1 - expPerfA, winB, rb, ra, gb, ga);
    if (m._id) { deltas[m._id] = d; explain[m._id] = x; }
  });

  Object.keys(P).forEach((k) => {
    const p = P[k];
    p.level = round2(p.rating);
    p.provisional = p.played < PROVISIONAL;
  });
  return { players: P, deltas, pre, explain };
}

// 从球员资料里取起始水平：已锁定起始快照（startLevel）的优先用快照（避免赛后改资料回溯篡改历史起点），否则用自评 level；
// 有账号的按用户 ID，只有名字的球员按名字（同名的账号不按名字给）
function startLevelsFrom(players) {
  const out = {};
  (players || []).forEach((p) => {
    if (!p || !p.name) return;
    const lv = typeof p.startLevel === 'number' ? p.startLevel : typeof p.level === 'number' ? p.level : null;
    if (lv === null) return;
    if (p.uid) out[p.uid] = lv;
    else if (!p.ambiguous) out[p.name] = lv;
  });
  return out;
}

// 按名字（或用户 ID）找某人的比赛等级记录：先换成统计身份
function ratingOf(ratings, name, players, uid) {
  const k = ID.keyOf(players || [], name, uid);
  return ratings.players[k] || null;
}
function levelOf(ratings, name, players, uid) {
  const r = ratingOf(ratings, name, players, uid);
  if (r) return r.level;
  const p = (players || []).find((x) => (uid ? x.uid === uid : x.name === name));
  return p && typeof p.level === 'number' ? p.level : DEFAULT_LEVEL;
}

function tierOf(level) {
  if (level < 2.0) return '入门';
  if (level < 2.5) return '初级';
  if (level < 3.0) return '初中级';
  if (level < 3.5) return '中级';
  if (level < 4.0) return '中高级';
  if (level < 4.5) return '高级';
  return '精英';
}

// 显示：比赛等级显示两位小数（2.67、3.12，看得到差距）；自评等级、建议水平、目标、走势刻度这类档位按 0.5 一档（fmtTier）。
// 涨跌只显示方向箭头，不显示数字；没变化显示空
const fmt = (x) => round2(x).toFixed(2);
const fmtTier = (x) => (Math.round(x * 2) / 2).toFixed(1);
const fmtDelta = (d) => (d > 0 ? '↑' : d < 0 ? '↓' : '');

/**
 * 「这场为什么涨分 / 掉分」：只用 computeRatings 记下的这一场实际计算数据（explain），不按今天的等级倒推。
 * 方向和战绩列表的 ↑ / ↓ 一致（同一个 deltas 值）；只有计算结果支持的原因才写：
 *   涨 / 跌看综合表现（得局率 + 胜负，见 weighOf）和赛前预期谁高；对手第一次比赛（定级程度为 0）时这场不变化，说明是这个原因；
 *   到了上下限、局数少（不到 8 局）、大分差预期内获胜对称折算、连胜加速、对手定级中按比例、定级中、双打按两人平均，各自确有其事时才附上说明。
 * 等级经 fmt 显示两位小数，涨跌只给箭头。没有这场的计算数据返回 null（由页面说明不计分的原因）
 */
const pctOf = (x, digits) => (Math.round(x * Math.pow(10, 2 + digits)) / Math.pow(10, digits)).toFixed(digits) + '%';
function whyOf(ratings, matchId, key) {
  const x = ratings && ratings.explain && ratings.explain[matchId] && ratings.explain[matchId][key];
  if (!x) return null;
  const d = round2(x.after - x.before); // 实际变化，和战绩列表的箭头（deltas）同一个值
  const dir = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
  const dbl = x.size > 1;
  const you = dbl ? '你们' : '你';
  const result = x.won ? '这场赢了' : '这场输了';
  let reason;
  const oppNew = typeof x.rel === 'number' && x.rel === 0;
  if (x.clamped && dir === 'flat') reason = `水平分已经到了${x.raw > 0 ? '上限 ' + MAX_LEVEL.toFixed(1) : '下限 ' + MIN_LEVEL.toFixed(1)}，这场没有再变化`;
  else if (oppNew) reason = dbl
    ? `${result}；搭档或对手里还没有定级的人太多，赛前预期不准，这场不改变你的水平分`
    : `${result}；对方这场是第一次正式比赛、还没有定级，这场不改变你的水平分`;
  else if (dir === 'up') reason = x.won
    ? (x.share >= x.expected ? `${result}，${you}的得局率也高于赛前预期，水平分上升了` : `${result}，综合胜负和局数高于赛前预期，水平分上升了`)
    : `${result}，但${you}的得局率高于赛前预期，水平分上升了`;
  else if (dir === 'down') reason = x.won
    ? `${result}，但${you}拿到的局数低于赛前预期，水平分下降了`
    : (x.share <= x.expected ? `${result}，${you}的得局率低于赛前预期，水平分下降了` : `${result}，综合胜负和局数低于赛前预期，水平分下降了`);
  else reason = `${you}的综合表现和赛前预期接近，水平分基本没有变化`;
  const t0 = fmt(x.before), t1 = fmt(x.after);
  const tierText = t0 !== t1
    ? (dir === 'flat' ? `比赛等级 ${t0} → ${t1}（微调进位）` : `比赛等级 ${t0} → ${t1}`)
    : `比赛等级仍为 ${t0}`;
  const total = x.games + x.oppGames;
  const notes = [];
  if (x.clamped && dir !== 'flat') notes.push(`水平分到了${x.after >= MAX_LEVEL ? '上限 ' + MAX_LEVEL.toFixed(1) : '下限 ' + MIN_LEVEL.toFixed(1)}，变化在这里停住`);
  if (x.weight < 1 && total < FULL_GAMES) notes.push(`这场一共 ${total} 局（不到 ${FULL_GAMES} 局），变化幅度会小一些`);
  if (!oppNew && typeof x.damp === 'number' && x.damp < 1) {
    notes.push(`双方赛前水平差距较大且结果符合预期，本场变化幅度按 ${Math.round(x.damp * 100)}% 折算`);
  }
  if (!oppNew && x.streakBoost) notes.push('近期连续赢球且表现高于预期，本场按连胜加速计算');
  if (!oppNew && typeof x.rel === 'number' && x.rel < 1) {
    notes.push(dbl
      ? `搭档或对手还在定级期，赛前预期不够准，这场对你的影响按 ${Math.round(x.rel * 100)}% 计算`
      : `对方还在定级期，这场对你的影响按对方的定级进度（${Math.round(x.rel * 100)}%）计算`);
  }
  if (dbl) {
    // 搭档这场的实际变化：一样才说「变化相同」（一人还在定级期、或有人连胜加速/折扣不同时两人会不一样）
    const all = ratings.explain[matchId];
    const mate = Object.keys(all).find((k) => k !== key && all[k].side === x.side);
    const same = mate && round2(all[mate].after - all[mate].before) === d;
    notes.push('双打按两人平均水平作为队伍水平' + (same ? '，同队两人这场的变化相同' : ''));
  }
  // 两个比例四舍五入成整数一样、实际不一样时多显示一位小数，让方向对得上
  const digits = Math.round(x.share * 100) === Math.round(x.expected * 100) && x.share !== x.expected ? 1 : 0;
  const perfVal = typeof x.perf === 'number' ? x.perf : x.share;
  const expPerfVal = typeof x.expPerf === 'number' ? x.expPerf : x.expected;
  const pDigits = Math.round(perfVal * 100) === Math.round(expPerfVal * 100) && perfVal !== expPerfVal ? 1 : 0;
  return {
    dir, arrow: fmtDelta(d), title: dir === 'up' ? '水平分上升' : dir === 'down' ? '水平分下降' : '水平分没有变化',
    reason, tierText, notes,
    prov: x.prov, provText: x.prov ? `定级中 ${x.playedBefore + 1}/${PROVISIONAL}` : '',
    provNote: x.prov ? `前 ${PROVISIONAL} 场是定级期，每场水平分变化更快` : '',
    double: dbl,
    shareText: `${x.games}/${total} 局 · ${pctOf(x.share, digits)}`,
    expectedText: pctOf(x.expected, digits),
    perfText: pctOf(perfVal, pDigits),
    expPerfText: pctOf(expPerfVal, pDigits),
    mineLv: fmt(x.mine), oppLv: fmt(x.opp),
  };
}

// 不计入水平分的场次：弃权、中途退赛（computeRatings 只算 outcome 为 normal 的）、成绩取消（退赛后这些记录已作废，不在正式战绩里）、
// 轮空（没有对手、没有比赛记录，直接晋级）。场数、胜率也一样只算正常完赛的（rules.isNormal）。比赛详情、活动录分页、对阵表共用这几句
const UNRATED = {
  walkover: '弃权：没有实际打完的比分，不计入水平分、场数和胜率',
  retired: '中途退赛：比赛没有打完，已打的局分保留，但不计入水平分、场数和胜率',
  void: '成绩已取消：不计入水平分、场数和胜率',
  bye: '轮空：这一轮没有对手，直接晋级，不计入水平分、场数和胜率',
};
const unratedOf = (kind) => (UNRATED[kind] ? { title: '本场未计入水平分', text: UNRATED[kind] } : null);

// 同一份比赛 + 球员数组只算一次水平分：排行榜、球员主页、活动报名名单都传共享数据（db.matchesShared / playersShared，
// 只读、没变时是同一个数组），切页面不再各算一遍。按数组引用认（WeakMap，临时数组用完就回收），
// 再核对长度防止有人往同一个数组里加了记录。结果是共享的：调用方只能读，不能改（tests/client.test.js 检查）
const ratingsMemo = new WeakMap();
function ratingsOf(matches, players) {
  matches = matches || []; players = players || [];
  const c = ratingsMemo.get(matches);
  if (c && c.p === players && c.mn === matches.length && c.pn === players.length) return c.r;
  const r = computeRatings(matches, startLevelsFrom(players));
  ratingsMemo.set(matches, { p: players, mn: matches.length, pn: players.length, r });
  return r;
}

/* ---------- 赛前交手预览 & 「如果打成 X:Y」水平分模拟（纯计算，不改正式算法；等级两位小数，涨跌只给箭头） ---------- */
function curStateOf(ratings, startLevels, key, name) {
  const r = ratings && ratings.players && key ? ratings.players[key] : null;
  if (r) return { rating: typeof r.rating === 'number' ? r.rating : r.level, played: r.played || 0, streak: r.streak || 0 };
  if (key && typeof startLevels[key] === 'number') return { rating: startLevels[key], played: 0, streak: 0 };
  if (name && (!key || key === name || key.indexOf('n:') === 0) && typeof startLevels[name] === 'number') {
    return { rating: startLevels[name], played: 0, streak: 0 };
  }
  return { rating: DEFAULT_LEVEL, played: 0, streak: 0 };
}

function teamKeysOf(m, side) {
  const ks = m[side + 'Keys'];
  return (ks && ks.length ? ks : (m[side] || [])).slice().sort().join('\x00');
}

function scorePresets(setGames) {
  return setGames === 4
    ? [[4, 0], [4, 1], [4, 2], [4, 3], [3, 4], [2, 4], [1, 4], [0, 4]]
    : [[6, 0], [6, 2], [6, 4], [7, 6], [6, 7], [4, 6], [2, 6], [0, 6]];
}

/**
 * 模拟一场假设比分对某一方水平分的影响（严格复用 computeRatings 的公式、定级期、大分差对称衰减、连胜加速和对手定级程度的规则）。
 * 界面展示 fmt 的两位小数等级和 ↑ / ↓ 箭头。
 */
function simulateMatch(ratings, players, opts) {
  if (!opts) return null;
  const aKeys = (opts.aKeys || []).filter(Boolean);
  const bKeys = (opts.bKeys || []).filter(Boolean);
  if (!aKeys.length || !bKeys.length) return null;
  const ga = Math.max(0, Number(opts.gamesA) || 0);
  const gb = Math.max(0, Number(opts.gamesB) || 0);
  const total = ga + gb;
  if (!total) return null;

  const start = startLevelsFrom(players);
  const aNames = opts.aNames || [], bNames = opts.bNames || [];
  const A = aKeys.map((k, i) => curStateOf(ratings, start, k, aNames[i]));
  const B = bKeys.map((k, i) => curStateOf(ratings, start, k, bNames[i]));
  const ra = avg(A.map((x) => x.rating)), rb = avg(B.map((x) => x.rating));

  const side = opts.mySide === 'b' ? 'b' : opts.mySide === 'a' ? 'a'
    : (opts.myKey && bKeys.indexOf(opts.myKey) >= 0 ? 'b' : 'a');
  const idx = side === 'a' ? aKeys.indexOf(opts.myKey) : bKeys.indexOf(opts.myKey);
  const me = side === 'a' ? (A[idx >= 0 ? idx : 0]) : (B[idx >= 0 ? idx : 0]);
  const mine = side === 'a' ? ra : rb;
  const opp = side === 'a' ? rb : ra;
  const gMine = side === 'a' ? ga : gb;
  const gOpp = total - gMine;
  const winScore = opts.winner ? (opts.winner === side ? 1 : 0) : (gMine > gOpp ? 1 : gMine < gOpp ? 0 : 0.5);
  const won = winScore === 1;

  const setGames = opts.setGames === 4 || opts.setGames === 6 || opts.setGames === 8
    ? opts.setGames : (Math.max(ga, gb) >= 8 ? 8 : Math.max(ga, gb) >= 5 ? 6 : 4);
  const bestOf = opts.bestOf === 3 ? 3 : 1;
  const S = gMine / total;
  const E = expectedShare(mine, opp);
  const { weight, perf, expPerf: expP } = weighOf(S, winScore, mine, opp, setGames, bestOf, total);
  const damp = mismatchDamp(mine, opp, winScore);
  const prov = me.played < PROVISIONAL;
  const K = kFor(prov, me.streak || 0, mine, opp, winScore, perf, expP);
  const rel = prov ? 1 : (side === 'a' ? relFor(A, B, me) : relFor(B, A, me)); // 和 computeRatings 一样
  const raw = K * (perf - expP) * weight * damp * rel;
  const delta = raw;
  const before = me.rating;
  const after = clamp(before + delta);
  const clamped = after !== before + delta;
  const d = round2(after - before);
  const dir = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
  const t0 = fmt(before), t1 = fmt(after);
  const tierUp = dir === 'up' && Number(t1) > Number(t0);
  const tierDown = dir === 'down' && Number(t1) < Number(t0);
  const digits = Math.round(S * 100) === Math.round(E * 100) && S !== E ? 1 : 0;

  let summary;
  if (clamped && dir === 'flat') summary = `已到${raw > 0 ? '上限 ' + MAX_LEVEL.toFixed(1) : '下限 ' + MIN_LEVEL.toFixed(1)}，水平分不再变化`;
  else if (rel === 0) summary = A.length + B.length > 2 ? '搭档或对手里还没有定级的人太多，这场不改变你的水平分' : '对方还没有正式比赛记录，这场不改变你的水平分';
  else if (dir === 'up') summary = won
    ? (S >= E ? '得局率高于赛前预期，水平分上升' : '赢下比赛，综合胜负和局数高于赛前预期，水平分上升')
    : '虽败犹荣：得局率高于赛前预期，水平分仍会上升';
  else if (dir === 'down') summary = won
    ? '赢了但拿到的局数低于赛前预期，水平分下降'
    : (S <= E ? '得局率低于赛前预期，水平分下降' : '输掉比赛，综合胜负和局数低于赛前预期，水平分下降');
  else summary = '综合表现接近赛前预期，水平分基本不变';

  const tierText = t0 !== t1
    ? (dir === 'flat' ? `比赛等级 ${t0} → ${t1}（微调进位）` : `比赛等级 ${t0} → ${t1}`)
    : `比赛等级仍为 ${t0}`;

  return {
    side, dir, arrow: fmtDelta(d),
    title: dir === 'up' ? '水平分上升' : dir === 'down' ? '水平分下降' : '水平分不变',
    summary, tierUp, tierDown, tierText,
    shareText: `${gMine}/${total} 局 · ${pctOf(S, digits)}`,
    expectedText: pctOf(E, digits),
    mineLv: fmt(mine), oppLv: fmt(opp),
    prov, provText: prov ? `定级中 ${me.played + 1}/${PROVISIONAL}` : '',
  };
}

/**
 * 赛前交手预览：双方水平档位、预期得局比例、局势参考、历史交手与近 5 场状态（单打）。
 */
function matchupPreview(ratings, players, matches, opts) {
  if (!opts) return null;
  const aKeys = (opts.aKeys || []).filter(Boolean);
  const bKeys = (opts.bKeys || []).filter(Boolean);
  if (!aKeys.length || !bKeys.length) return null;
  const aNames = opts.aNames || [], bNames = opts.bNames || [];
  const start = startLevelsFrom(players);
  const A = aKeys.map((k, i) => curStateOf(ratings, start, k, aNames[i]));
  const B = bKeys.map((k, i) => curStateOf(ratings, start, k, bNames[i]));
  const ra = avg(A.map((x) => x.rating)), rb = avg(B.map((x) => x.rating));
  const E = expectedShare(ra, rb);
  const aSharePct = Math.round(E * 100), bSharePct = 100 - aSharePct;
  const gap = Math.abs(ra - rb);
  const sg = opts.setGames === 4 ? 4 : 6;
  const aLabel = aNames.join(' / ') || 'A 方';
  const bLabel = bNames.join(' / ') || 'B 方';
  const fav = ra >= rb ? aLabel : bLabel;

  let outlook;
  if (gap < 0.15) outlook = '双方水平接近，预计会打得比较胶着';
  else if (gap < 0.45) outlook = `${fav} 略占上风，预计在 ${sg === 4 ? '4:2' : '6:4'} 左右`;
  else if (gap < 0.85) outlook = `${fav} 纸面占优，预计在 ${sg === 4 ? '4:1 ~ 4:2' : '6:2 ~ 6:3'} 左右`;
  else outlook = `${fav} 纸面优势较大，下风方多拿几局也能涨分`;

  const normal = ordered(matches).filter((m) => (!m.outcome && !m.walkover) || m.outcome === 'normal');
  const akSig = aKeys.slice().sort().join('\x00');
  const bkSig = bKeys.slice().sort().join('\x00');
  let aWin = 0, bWin = 0;
  normal.forEach((m) => {
    const mkA = teamKeysOf(m, 'a'), mkB = teamKeysOf(m, 'b');
    if (mkA === akSig && mkB === bkSig) { if (m.winner === 'a') aWin++; else if (m.winner === 'b') bWin++; }
    else if (mkA === bkSig && mkB === akSig) { if (m.winner === 'b') aWin++; else if (m.winner === 'a') bWin++; }
  });
  const h2hPlayed = aWin + bWin;

  const formOf = (key) => {
    const out = [];
    normal.forEach((m) => {
      const ksA = m.aKeys || m.a || [], ksB = m.bKeys || m.b || [];
      if (ksA.indexOf(key) >= 0) out.push(m.winner === 'a' ? 'w' : 'l');
      else if (ksB.indexOf(key) >= 0) out.push(m.winner === 'b' ? 'w' : 'l');
    });
    return out.slice(-5);
  };
  const single = aKeys.length === 1 && bKeys.length === 1;
  return {
    aLv: fmt(ra), bLv: fmt(rb),
    aSharePct, bSharePct, outlook, double: !single,
    h2h: { played: h2hPlayed, aWin, bWin, text: h2hPlayed ? `历史交手 ${h2hPlayed} 场 · ${aWin} - ${bWin}` : '此前还没有正式交手记录' },
    formA: single ? formOf(aKeys[0]) : [],
    formB: single ? formOf(bKeys[0]) : [],
    presets: scorePresets(sg).map(([a, b]) => ({ a, b, label: `${a}:${b}` })),
  };
}

module.exports = {
  ordered, newestFirst,
  DEFAULT_LEVEL, PROVISIONAL, SELF_LEVELS, WIN_WEIGHT, FULL_GAMES, DAMP_GAP,
  expectedShare, setWinProb, expectedWin, expectedPerf, mismatchDamp, drawStageOrder,
  computeRatings, ratingsOf, startLevelsFrom, ratingOf, levelOf, tierOf, fmt, fmtTier, fmtDelta, whyOf, unratedOf,
  simulateMatch, matchupPreview, scorePresets,
};
