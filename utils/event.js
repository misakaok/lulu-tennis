// 活动：把签表 / 分组和录入的比分串起来
//
// 活动里的每一场比分都存在 matches 集合里，并带上
//   drawId  所属活动（draws 里的 _id）
//   drawKey 是哪一场：淘汰赛 '轮-场'（如 '0-3'），小组赛 'g组-i-j'（如 'g0-1-2'），
//           小组赛＋淘汰赛里的淘汰赛 'k轮-场'（如 'k1-0'），
//           三四名 'p3'（淘汰赛）/ 'kp3'（小组赛＋淘汰赛），红蓝对抗 'rb1'、'rb2'…
//   ea / eb 录入时双方的参赛名（单打是名字，双打是 '张三 / 李四'）
// 签表、积分榜、赛程都由这些记录实时算出来，所以任何参赛者都能录分，
// 不需要改 draws 里的数据（draws 只有发起人能改）。
const D = require('./draw');

const TEAM_SEP = ' / ';

// 活动 / 比赛设置（用于展示；旧签表没有这些字段时用默认值。活动规则校验仍用 normRule，不放开 8 局和抢十）
function cfgOf(d) {
  d = d || {};
  const bestOf = d.bestOf === 3 ? 3 : 1;
  const setGames = d.setGames === 6 ? 6 : d.setGames === 8 ? 8 : 4;
  return {
    // 遭遇赛（'team'，2026-12-13）三人一队，每次对抗打 1 场单打 + 1 场双打；
    // 红蓝对抗每人单独报名、按人数算名额，这里固定是 'single'，每一场是单打还是双打看 ruleFor(d, key).type
    type: d.mode === 'redblue' ? 'single' : d.type === 'double' ? 'double' : d.type === 'team' ? 'team' : 'single',
    setGames,
    noAd: d.noAd !== false,
    bestOf,
    mtb: d.mtb === true && bestOf === 3 && setGames !== 8,
    ...(d.mtb === true && bestOf === 3 && setGames !== 8 && d.mtbTo === 7 ? { mtbTo: 7 } : {}),
  };
}
// 决胜盘的叫法：日常比赛可选抢七（mtbTo: 7，2026-12-04），没带是抢十
const mtbText = (cfg) => '决胜盘' + (cfg && cfg.mtbTo === 7 ? '抢七' : '抢十');

function formatText(cfg) {
  return [
    cfg.bestOf === 3 ? '三盘两胜' : '一盘',
    `${cfg.setGames} 局制`,
    cfg.noAd ? '金球' : '占先',
  ].concat(cfg.mtb ? [mtbText(cfg)] : []).join(' · ');
}

/* ---------- 赛制：活动形式 + 分阶段 / 分轮次规则 ---------- */
// mode: 'bracket' 淘汰赛 | 'groups' 小组赛 | 'groups_ko' 小组赛＋淘汰赛（每组前 advance 名进入淘汰赛）
// rules: { group: 规则, ko: 规则, rounds: { '2': 决赛规则, '4': 半决赛规则, ... } }
//   规则 = { setGames: 4|6, noAd: 金球?, bestOf: 1|3 }；rounds 的键是这一轮的人数（2 = 决赛）
// 旧活动没有 rules：所有场次都用顶层的 setGames / noAd / bestOf
// 界面用语：小组赛 / 淘汰赛 / 决赛 / 对阵表（12-17 用户放开；「赛事、参赛、抽签、出线、赛制」照旧不用）
const MODES = { bracket: '淘汰赛', groups: '小组赛', groups_ko: '小组赛＋淘汰赛', redblue: '红蓝对抗' };
// 比分记录里存的阶段名换成现在的叫法：11-15～12-17 存的「分组循环」「单淘汰 · 最后一轮 / 4 强 / 8 强」
//   显示成「小组赛」「淘汰赛 · 决赛 / 半决赛 / 1/4 决赛」（更早的记录本来就是这套）；只用于展示，数据库不动
function stageText(s) {
  return typeof s === 'string' ? s.replace(/分组循环/g, '小组赛').replace(/单淘汰/g, '淘汰赛')
    .replace(/最后一轮/g, '决赛').replace(/(^|[^\d])8 强/g, '$11/4 决赛').replace(/(^|[^\d])4 强/g, '$1半决赛')
    .replace(/三四名/g, '第 3、4 名') : s; // 2026-12-03 起界面写「第 3、4 名」，旧记录里存的「单淘汰 · 三四名」显示时换掉
}
const hasGroups = (d) => !!d && (d.mode === 'groups' || d.mode === 'groups_ko');
const isRedblue = (d) => !!d && d.mode === 'redblue';
const hasKo = (d) => !!d && d.mode !== 'groups' && !isRedblue(d);
// 红蓝对抗的场次 key：rb1、rb2…（云端发号，只增不复用）
const isBoutKey = (key) => /^rb\d+$/.test(key || '');
// 三四名的场次 key：淘汰赛 'p3'，小组赛＋淘汰赛 'kp3'
const isThirdKey = (key) => key === 'p3' || key === 'kp3';

/* ---------- 随机搭档、遭遇赛（2026-12-13 用户要求） ---------- */
// 双打搭档：draws.pairing = 'random' 随机搭档（每人单独报名，生成对阵时按水平分档、高低档互补配对）；没有这个字段是固定搭档（带搭档报名）
// 遭遇赛：draws.type = 'team'，每人单独报名，生成对阵时按档随机组成三人一队（每档抽 1 人）；
//   两队相遇是一次「对抗」（场次 key 照旧：'g0-1-2'、'0-1'、'k1-0'），由 1 场单打（key + 's'）和 1 场双打（key + 'd'）组成，
//   比分各录各的（正式战绩照常计入）。谁打单打由各队自己选、别人看不到（集合 lineups，只经云函数），
//   发起人或管理员「统一公布」后写进 draws.lineups[对抗 key] = { 队名: 单打球员 }，另外两人打双打。
//   对抗胜负：先比赢几场，1:1 比两场的总局数，局数也一样算双打赢的那队赢（tieOf）
const TEAM_SIZE = 3;
const isTeam = (d) => !!d && d.type === 'team' && !isRedblue(d);
const isRandomPair = (d) => !!d && d.pairing === 'random' && d.type === 'double' && !isRedblue(d);
// 每人单独报名、不带搭档：红蓝对抗、随机搭档、遭遇赛
const soloSignup = (d) => isRedblue(d) || isRandomPair(d) || isTeam(d);
const unitSize = (d) => (isTeam(d) ? TEAM_SIZE : cfgOf(d).type === 'double' ? 2 : 1);
// 「单打 / 双打 / 双打 · 随机搭档 / 遭遇赛」；红蓝对抗单双打混着打，不写（空）
const typeText = (d) => (isRedblue(d) ? '' : isTeam(d) ? '遭遇赛' : cfgOf(d).type === 'double' ? (isRandomPair(d) ? '双打 · 随机搭档' : '双打') : '单打');
// 水平分档（随机搭档双打）：只用这 4 档，2～4 档由管理员按实际人数分
const TIERS = [2.5, 3, 3.5, 4];
function tierOf(level) {
  const v = Number(level);
  if (!Number.isFinite(v)) return TIERS[1];
  return TIERS.reduce((best, t) => (Math.abs(t - v) < Math.abs(best - v) ? t : best), TIERS[0]);
}
const tierText = (t) => Number(t).toFixed(1);

/* ---------- 遭遇赛 ABC 三档选手池与配比组队（2026-12-15 用户要求） ---------- */
// 默认分档（有战绩按 LULU 水平分，新人按自评；管理员可随时调档，各档人数不设固定上限）：
//   内部默认按 ≥ 3.5 / 3.0～3.49 / < 3.0 分入 A / B / C 档；界面只显示纯档位（A 档 / B 档 / C 档），不标水平区间
// 合法 3 人队伍配比只有三种：A+B+C、B+B+C、B+B+B（每队最多 1 名 A 档，禁止双 A 等其他组合）
const POOL_TIERS = ['A', 'B', 'C'];
const POOL_TIER_META = {
  A: { tier: 'A', label: 'A 档', short: 'A 档', desc: '' },
  B: { tier: 'B', label: 'B 档', short: 'B 档', desc: '' },
  C: { tier: 'C', label: 'C 档', short: 'C 档', desc: '' },
};
const TEAM_COMBOS = ['A+B+C', 'B+B+C', 'B+B+B'];
function poolTierOf(level) {
  const v = Number(level);
  if (!Number.isFinite(v)) return 'C';
  if (v >= 3.5) return 'A';
  if (v >= 3.0) return 'B';
  return 'C';
}
const normPoolTier = (t) => (t === 'A' || t === 'B' || t === 'C' ? t : '');
// 校验一支 3 人队伍的档位配比，返回 { combo, valid, hasA }
function teamComboOf(tiers) {
  const list = Array.isArray(tiers) ? tiers.map(normPoolTier).filter(Boolean) : [];
  if (list.length !== TEAM_SIZE) return { combo: list.sort().join('+'), valid: false, hasA: list.indexOf('A') >= 0 };
  const combo = list.slice().sort().join('+');
  return { combo, valid: TEAM_COMBOS.indexOf(combo) >= 0, hasA: combo.indexOf('A') >= 0 };
}
// 检查 ABC 三档人数能否恰好完全拆分为 A+B+C / B+B+C / B+B+B（线性方程组有唯一解）：
//   x(A+B+C) = a, y(B+B+C) = c - a, z(B+B+B) = (b + a - 2c) / 3
function teamPoolCheck(people) {
  const counts = { A: 0, B: 0, C: 0 };
  (people || []).forEach((p) => {
    const t = normPoolTier(p && p.tier) || 'C';
    counts[t]++;
  });
  const a = counts.A, b = counts.B, c = counts.C, total = a + b + c;
  if (!total || total % TEAM_SIZE !== 0) {
    const need = total ? TEAM_SIZE - (total % TEAM_SIZE) : TEAM_SIZE;
    return { ok: false, counts, total, abc: 0, bbc: 0, bbb: 0, planText: '', error: `人数要是 ${TEAM_SIZE} 的倍数（现在 ${total} 人，还差 ${need} 人）` };
  }
  if (c < a) {
    return { ok: false, counts, total, abc: 0, bbc: 0, bbb: 0, planText: '', error: `按 A+B+C 配比，C 档不能少于 A 档（现在 A 档 ${a} 人、C 档 ${c} 人，请调整档位）` };
  }
  const needB = 2 * c - a;
  if (b < needB) {
    return { ok: false, counts, total, abc: 0, bbc: 0, bbb: 0, planText: '', error: `按 A+B+C / B+B+C 配比，B 档至少需要 ${needB} 人（现在 ${b} 人，请调整档位）` };
  }
  const abc = a, bbc = c - a, bbb = (b - needB) / TEAM_SIZE;
  const planText = [abc ? `${abc} 队 A+B+C` : '', bbc ? `${bbc} 队 B+B+C` : '', bbb ? `${bbb} 队 B+B+B` : ''].filter(Boolean).join(' · ');
  return { ok: true, counts, total, abc, bbc, bbb, planText, error: '' };
}
// 遭遇赛按 ABC 三档随机组队：档内随机，严格只生成 A+B+C / B+B+C / B+B+B，带 A 档的队伍排在前面
function tierTeamsABC(people, shuffle) {
  const chk = teamPoolCheck(people);
  if (!chk.ok) throw new Error(chk.error);
  const pool = { A: [], B: [], C: [] };
  (people || []).forEach((p) => {
    const t = normPoolTier(p && p.tier) || 'C';
    pool[t].push(p.name);
  });
  const A = shuffle(pool.A), B = shuffle(pool.B), C = shuffle(pool.C);
  const out = [];
  for (let i = 0; i < chk.abc; i++) out.push([A.shift(), B.shift(), C.shift()]);
  for (let i = 0; i < chk.bbc; i++) out.push([B.shift(), B.shift(), C.shift()]);
  for (let i = 0; i < chk.bbb; i++) out.push([B.shift(), B.shift(), B.shift()]);
  return out;
}

// 遭遇赛排兵布阵阶段：小组赛全阶段固定一套方案（key = 'group'，提交后不可改）；淘汰赛每轮可改（key = 对抗 key）
const GROUP_LINEUP_KEY = 'group';
const isGroupTieKey = (key) => /^g\d+-\d+-\d+$/.test(key || '');
/**
 * 按档组队（随机搭档 size = 2，遭遇赛 size = 3）。people: [{ name, tier }]；shuffle 打乱一个数组（D.shuffle）。
 * 每档内先打乱，按档从高到低排成一列，平均切成 size 段；第 i 队从每段各取 1 人，奇数段倒着取：
 *   size = 2 就是第 i 个配倒数第 i 个（4 档 4.0＋2.5、3.5＋3.0；2 档高＋低；3 档时中间那档里两两配），
 *   size = 3 就是最强段、中间段、最弱段各出 1 人。人数要正好是 size 的倍数。返回 [[名字…]…]
 */
function tierTeams(people, size, shuffle) {
  const list = (people || []).slice();
  if (!size || list.length % size) throw new Error(`人数要是 ${size} 的倍数`);
  const byTier = {};
  list.forEach((p) => { (byTier[p.tier] = byTier[p.tier] || []).push(p.name); });
  const L = [].concat(...Object.keys(byTier).map(Number).sort((x, y) => y - x).map((t) => shuffle(byTier[t])));
  const k = L.length / size, out = [];
  for (let i = 0; i < k; i++) {
    const team = [];
    for (let j = 0; j < size; j++) team.push(L[j * k + (j % 2 ? k - 1 - i : i)]);
    out.push(team);
  }
  return out;
}
// 混双随机搭档：男女各自按档排好（档内打乱），强的男球员配弱的女球员。男女人数要一样
function mixedPairs(men, women, shuffle) {
  if (men.length !== women.length) throw new Error(`混双要男女人数一样（现在男 ${men.length} 人、女 ${women.length} 人）`);
  const sorted = (arr) => [].concat(...[...new Set(arr.map((p) => p.tier))].sort((x, y) => y - x).map((t) => shuffle(arr.filter((p) => p.tier === t).map((p) => p.name))));
  const M = sorted(men), W = sorted(women).reverse();
  return M.map((m, i) => [m, W[i]]);
}

// 对抗里的单打 / 双打场次 key
const SUB_KEYS = { s: '单打', d: '双打' };
const isSubKey = (key) => /^(g\d+-\d+-\d+|k?\d+-\d+)[sd]$/.test(key || '');
const tieKeyOf = (key) => (isSubKey(key) ? key.slice(0, -1) : key);
// 公布过的阵容（draws.lineups[对抗 key] = { teams: [队名, 队名], singles: [单打, 单打] }，队名不当字段名：昵称里可能有「.」）：
//   这次对抗两队都在、单打球员是本队的人才算，否则当没公布（例如前面改了比分，对抗双方变了）
function lineupOf(d, key, ta, tb) {
  const l = d && d.lineups && d.lineups[key];
  if (!l || !Array.isArray(l.teams) || !Array.isArray(l.singles) || !ta || !tb) return null;
  const single = (team) => { const i = l.teams.indexOf(team); return i >= 0 ? l.singles[i] : ''; };
  const sa = single(ta), sb = single(tb), ma = membersOf(d, ta), mb = membersOf(d, tb);
  if (ma.length !== TEAM_SIZE || mb.length !== TEAM_SIZE || ma.indexOf(sa) < 0 || mb.indexOf(sb) < 0) return null;
  return {
    s: [[sa], [sb]],
    d: [ma.filter((n) => n !== sa), mb.filter((n) => n !== sb)],
  };
}
// 这一盘打完了没有（只看局数，不看抢七小分）：先到 sg 局并领先 2 局，4 局制 4:3，6 局制 7:5、7:6（8 局制同理）
function setOver(s, sg) {
  const x = Number(s.a) || 0, y = Number(s.b) || 0, hi = Math.max(x, y), lo = Math.min(x, y);
  if (hi === sg) return hi - lo >= (sg === 4 ? 1 : 2);
  return sg !== 4 && hi === sg + 1 && lo >= sg - 1 && lo < hi;
}
// 对手停在 lose 局时，赢下这一盘要几局：6 局制对手已有 5 局要 7:5、6 局要 7:6
const gamesToWin = (lose, sg) => Math.max(sg !== 4 && lose >= sg - 1 ? sg + 1 : sg, lose + 1);
// 弃权的一场按这一场规则打满算局数（一盘 4 局制 = 4:0）；
// 中途退赛：退赛方保留已打局数，获胜方按至少赢下所需盘局补齐（如一盘 4 局制 1:0 退赛记 4:0，0:3 领先方退赛记 4:3），防止落后方借退赛反抢 1:1 胜利
function gamesOf(res, rule) {
  const sets = res.sets || [];
  const sg = (rule && rule.setGames) || 4;
  const needSets = rule && rule.bestOf === 3 ? 2 : 1;
  if (res.outcome === 'walkover' && !sets.length) {
    const g = sg * needSets;
    return res.winner === 'a' ? [g, 0] : [0, g];
  }
  const got = sets.reduce((acc, x) => (x.mtb === true ? acc : [acc[0] + (Number(x.a) || 0), acc[1] + (Number(x.b) || 0)]), [0, 0]);
  if (res.outcome === 'retired' && (res.winner === 'a' || res.winner === 'b')) {
    const wi = res.winner === 'a' ? 0 : 1;
    const wKey = wi === 0 ? 'a' : 'b', lKey = wi === 0 ? 'b' : 'a';
    let wonSets = 0;
    const last = sets.length - 1;
    sets.forEach((s, i) => {
      const sw = Number(s[wKey]) || 0, sl = Number(s[lKey]) || 0;
      if (s.mtb === true) { if (i === last || sw > sl) wonSets++; return; }
      const done = i < last ? sw !== sl : setOver(s, sg); // 最后一盘也可能是打完了才退的（盘间退赛）
      if (done) { if (sw > sl) wonSets++; return; }
      const target = gamesToWin(sl, sg);
      if (sw < target) got[wi] += target - sw;
      wonSets++;
    });
    if (wonSets < needSets) got[wi] += (needSets - wonSets) * sg;
  }
  return got;
}
// 一次对抗的结果（按 ta 在前）：两场都有结果才算；没公布阵容、还差一场都是 null
function tieOf(d, idx, key, ta, tb) {
  const lu = lineupOf(d, key, ta, tb);
  if (!lu) return null;
  const rs = resultFor(idx[key + 's'], teamLabel(lu.s[0]), teamLabel(lu.s[1]));
  const rd = resultFor(idx[key + 'd'], teamLabel(lu.d[0]), teamLabel(lu.d[1]));
  if (!rs || !rd) return null;
  const rule = ruleFor(d, key + 's');
  const gs = gamesOf(rs, rule), gd = gamesOf(rd, rule);
  const winsA = (rs.winner === 'a' ? 1 : 0) + (rd.winner === 'a' ? 1 : 0);
  const ga = gs[0] + gd[0], gb = gs[1] + gd[1];
  const winner = winsA === 2 ? 'a' : winsA === 0 ? 'b' : ga !== gb ? (ga > gb ? 'a' : 'b') : rd.winner;
  return {
    winner, id: '', outcome: 'normal', resolution: null,
    sets: [{ a: winsA, b: 2 - winsA }], // 对阵表里显示成「赢了几场」
    tie: { wins: [winsA, 2 - winsA], games: [ga, gb], byGames: winsA === 1 && ga !== gb, byDouble: winsA === 1 && ga === gb },
  };
}
// 遭遇赛的单打 / 双打：两队都定了、只是阵容还没公布（录分、判弃权时按这个提示，不说「对手还没确定」）
const lineupPending = (f) => !!(f && f.tie && f.tie.ready && !f.tie.shown && !f.void);
// 这次对抗的比分说明：「2:0」「1:1 · 局数 9:7」「1:1 · 局数 8:8 · 双打胜」
function tieText(t) {
  if (!t) return '';
  return `${t.wins[0]}:${t.wins[1]}` + (t.wins[0] === 1 ? ` · 局数 ${t.games[0]}:${t.games[1]}` + (t.byDouble ? ' · 看双打' : '') : '');
}
// 活动里某一场的结果：遭遇赛按对抗算，其他就是这一场的比分记录
function fixtureResult(d, idx, key, a, b) {
  return isTeam(d) ? tieOf(d, idx, key, a, b) : resultFor(idx[key], a, b);
}

/* ---------- 红蓝对抗（2026-12-28 用户要求，代替四人轮转双打） ---------- */
// 每人单独报名，生成对阵时全部人分成红队、蓝队（人数差不超过 1），再排若干场「红队 vs 蓝队」，单打、双打可以混着排，一个人可以打多场。
//   draws.sides = { red: [名字], blue: [名字] }
//   draws.bouts = [{ key: 'rb1', a: [红队 1 或 2 人], b: [蓝队同样人数] }]，按出场顺序；没录分的随时可以加、改、删
//   draws.boutSeq  发到几号了（key 只增不复用）
// 总分：每赢一场 1 分；打完（或提前结束）后先比总分，再比总净胜局，还一样就是打平。
// 每场照常进正式战绩；阵营输赢不算冠军，不计 LULU 积分
const SIDES = { red: '红队', blue: '蓝队' };
const REDBLUE_MIN = 4, BOUT_MAX = 100;
const strs = (v) => (Array.isArray(v) ? v.filter((n) => typeof n === 'string' && n) : []);
const sidesOf = (d) => ({ red: strs(d && d.sides && d.sides.red), blue: strs(d && d.sides && d.sides.blue) });
const boutsOf = (d) => (isRedblue(d) && Array.isArray(d.bouts) ? d.bouts : [])
  .filter((x) => x && isBoutKey(x.key))
  .map((x) => ({ key: x.key, a: strs(x.a), b: strs(x.b) }));
const boutOf = (d, key) => boutsOf(d).find((x) => x.key === key) || null;

// 校验（创建页和云端同一套）：没问题返回 ''
function boutError(sides, x) {
  const a = x && Array.isArray(x.a) ? x.a : [], b = x && Array.isArray(x.b) ? x.b : [];
  if (a.length !== b.length || a.length < 1 || a.length > 2) return '每场是单打 1 对 1 或双打 2 对 2';
  if (new Set(a).size !== a.length || new Set(b).size !== b.length) return '同一位球友不能在一场里出现两次';
  if (a.some((n) => sides.red.indexOf(n) < 0) || b.some((n) => sides.blue.indexOf(n) < 0)) return '每场要红队对蓝队，请重新选人';
  return '';
}
function sidesError(entrants, sides) {
  const ents = entrants || [], all = sides.red.concat(sides.blue);
  if (ents.length < REDBLUE_MIN) return `红蓝对抗至少要 ${REDBLUE_MIN} 人`;
  if (all.length !== ents.length || new Set(all).size !== all.length || all.some((n) => ents.indexOf(n) < 0)) return '每位球友要正好在红队或蓝队里';
  return Math.abs(sides.red.length - sides.blue.length) > 1 ? '两队人数最多差 1 人' : '';
}
function redblueError(entrants, sides, bouts) {
  const e = sidesError(entrants, sides);
  if (e) return e;
  const list = Array.isArray(bouts) ? bouts : [];
  if (!list.length) return '至少排 1 场';
  if (list.length > BOUT_MAX) return `最多排 ${BOUT_MAX} 场`;
  return list.reduce((msg, x) => msg || boutError(sides, x), '');
}

// 分队。people：[{ name, level, g（'m' / 'f' / ''） }]；how：'level' 按水平蛇形（男、女、没填性别的各排各的，两边男女尽量一样多），'random' 随机
function splitSides(people, how, rand) {
  const out = { red: [], blue: [] }, sum = { red: 0, blue: 0 };
  const lv = (p) => (Number.isFinite(Number(p.level)) ? Number(p.level) : 0);
  if (how === 'random') {
    const pool = (people || []).slice(), rnd = rand || Math.random;
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
    const first = rnd() < 0.5 ? 'red' : 'blue'; // 总人数是单数时，多的那个人随机到哪队
    pool.forEach((p, i) => out[(i % 2 === 0) === (first === 'red') ? 'red' : 'blue'].push(p.name));
    return out;
  }
  const g = (p) => (p.g === 'm' || p.g === 'f' ? p.g : '');
  ['m', 'f', ''].forEach((k) => {
    const list = (people || []).filter((p) => g(p) === k).sort((x, y) => lv(y) - lv(x));
    if (!list.length) return;
    // 蛇形 1 2 2 1 1 2 2 1…，从哪队开始：先看排完两队人数差，再看水平总和差
    const plan = (start) => {
      const other = start === 'red' ? 'blue' : 'red';
      const at = list.map((_, i) => (Math.floor((i + 1) / 2) % 2 === 0 ? start : other));
      const n = { red: out.red.length, blue: out.blue.length }, t = Object.assign({}, sum);
      at.forEach((side, i) => { n[side]++; t[side] += lv(list[i]); });
      return { at, t, dn: Math.abs(n.red - n.blue), dt: Math.abs(t.red - t.blue) };
    };
    const r = plan('red'), b = plan('blue');
    const best = b.dn < r.dn || (b.dn === r.dn && b.dt < r.dt - 1e-9) ? b : r;
    best.at.forEach((side, i) => out[side].push(list[i].name));
    Object.assign(sum, best.t);
  });
  return out;
}

// 自动排场：每人打 times 场（1～3），一轮一轮排，先让上场少的人上，同队里各人场数最多差 1（人少的一队会多打）。
//   尽量换搭档、换对手，两边水平接近；每轮里水平高的排在后面。kind：'double' 全双打 | 'single' 全单打 | 'mixed' 双打、单打轮着来（至少 2 场）。
//   随机数是固定种子：同样的名单和水平每次排出来一样。levelOf(名字) → 数字
const BOUT_TIMES = [1, 2, 3];
function autoBouts(sides, kind, levelOf, times) {
  const lv = {}, big = Math.max(sides.red.length, sides.blue.length);
  sides.red.concat(sides.blue).forEach((n) => { const v = Number(levelOf ? levelOf(n) : 0); lv[n] = Number.isFinite(v) ? v : 0; });
  if (!sides.red.length || !sides.blue.length) return [];
  const waves = []; // 每一轮：几人一组、打几场
  let left = BOUT_MAX;
  const seen = { 1: 0, 2: 0 };
  for (let r = 0; r < Math.max(kind === 'mixed' ? 2 : 1, times || 1); r++) {
    const size = kind === 'single' || (kind === 'mixed' && r % 2 === 1) ? 1 : 2;
    const total = Math.ceil((big * (seen[size] + 1)) / size), n = total - Math.ceil((big * seen[size]) / size);
    if (n > left && r) break; // 超过总数上限就少排一轮
    seen[size]++; left -= n;
    waves.push({ size, n: Math.min(n, BOUT_MAX) });
  }
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const avg = (u) => u.reduce((t, n) => t + lv[n], 0) / u.length;
  const attempt = (w) => { // w：总场数少的先上，占多大比重
    const played = { 1: {}, 2: {} }, all = {}, met = {};
    const c = (m, k) => m[k] || 0, vs = (x, y) => (x < y ? x + '\n' + y : y + '\n' + x);
    let cost = 0;
    // 从一队里挑一组：只从这一类打得最少的人里挑（不够再加上次少的），再按代价选
    const choose = (list, size, extra) => {
      const p = played[size], order = list.slice().sort((x, y) => c(p, x) - c(p, y));
      const cap = c(p, order[Math.min(size, order.length) - 1]), low = c(p, order[0]);
      const pool = list.filter((n) => c(p, n) <= cap), must = low < cap ? pool.filter((n) => c(p, n) === low) : [];
      let best = null, bestCost = Infinity;
      const tryIt = (u) => {
        if (must.some((n) => u.indexOf(n) < 0)) return;
        const k = u.reduce((t, n) => t + c(all, n) * w, 0) + (size === 2 ? c(met, vs(u[0], u[1])) * 10 + Math.abs(lv[u[0]] - lv[u[1]]) : 0) + extra(u);
        if (k + rnd() * 0.6 < bestCost) { bestCost = k; best = u; }
      };
      pool.forEach((x, i) => { if (size === 1) tryIt([x]); else for (let k = i + 1; k < pool.length; k++) tryIt([x, pool[k]]); });
      cost += bestCost;
      best.forEach((n) => { p[n] = c(p, n) + 1; all[n] = c(all, n) + 1; });
      if (size === 2) met[vs(best[0], best[1])] = c(met, vs(best[0], best[1])) + 1;
      return best;
    };
    const out = waves.map(({ size, n }) => {
      const list = [];
      for (let i = 0; i < n; i++) {
        const a = choose(sides.red, size, () => 0);
        const b = choose(sides.blue, size, (u) => Math.abs(avg(u) - avg(a)) * 3 + a.reduce((t, x) => t + u.reduce((m, y) => m + c(met, vs(x, y)), 0), 0) * (size === 1 ? 6 : 2));
        a.forEach((x) => b.forEach((y) => { met[vs(x, y)] = c(met, vs(x, y)) + 1; }));
        list.push({ a, b });
      }
      return list.sort((x, y) => avg(x.a) + avg(x.b) - avg(y.a) - avg(y.b));
    });
    // 单双打混排时，换搭档的代价可能盖过场数，排出同队差 2 场以上的：uneven 记超出多少
    const uneven = [sides.red, sides.blue].reduce((k, l) => { const t = l.map((n) => c(all, n)); return k + Math.max(0, Math.max(...t) - Math.min(...t) - 1); }, 0);
    return { cost, uneven, list: [].concat(...out) };
  };
  let best = attempt(4);
  // 试 30 次挑最好的：先看场数匀不匀，再看代价；30 次都不匀就加大场数的比重接着试（最多 300 次）
  for (let i = 1; i < 30 || (best.uneven && i < 300); i++) {
    const x = attempt(i < 30 ? 4 : 100);
    if (x.uneven < best.uneven || (x.uneven === best.uneven && x.cost < best.cost)) best = x;
  }
  return best.list;
}

// 每一场（按出场顺序）：红队在前、蓝队在后
function boutsFor(d, matches) {
  const idx = indexFor(matches, d._id);
  return boutsOf(d).map((x, i) => {
    const a = teamLabel(x.a), b = teamLabel(x.b), res = resultFor(idx[x.key], a, b);
    return {
      key: x.key, round: 1, no: i + 1, stage: `第 ${i + 1} 场 · ${x.a.length === 2 ? '双打' : '单打'}`,
      a, b, aMembers: x.a, bMembers: x.b, ready: true, done: !!res, void: false, winner: res ? res.winner : '', sets: res ? res.sets : [],
      recordId: res ? res.id : '', outcome: res ? res.outcome : '', resolution: res ? res.resolution : null,
    };
  });
}
// 总比分。winner：'red' / 'blue' / 'draw'，没打完是空；提前结束的按已经打完的场次算（一场没打就没有结果）
function redblueFor(d, matches) {
  const sides = sidesOf(d), fixtures = boutsFor(d, matches);
  const score = [0, 0], games = [0, 0];
  let done = 0;
  fixtures.forEach((f) => {
    if (!f.done || (f.winner !== 'a' && f.winner !== 'b')) return;
    done++;
    score[f.winner === 'a' ? 0 : 1]++;
    const g = gamesOf(f, ruleFor(d, f.key));
    games[0] += g[0]; games[1] += g[1];
  });
  const total = fixtures.length, over = done > 0 && (done === total || !!(d && d.endedAt));
  const diff = score[0] - score[1] || games[0] - games[1];
  return {
    red: { name: SIDES.red, members: sides.red, score: score[0], games: games[0] },
    blue: { name: SIDES.blue, members: sides.blue, score: score[1], games: games[1] },
    done, total, over, winner: !over ? '' : diff > 0 ? 'red' : diff < 0 ? 'blue' : 'draw',
    byGames: over && score[0] === score[1] && games[0] !== games[1], fixtures,
  };
}
// 「红队胜 / 蓝队胜 / 红蓝打平」，没打完返回空
const redblueText = (r) => (!r || !r.winner ? '' : r.winner === 'draw' ? '红蓝打平' : `${SIDES[r.winner]}胜`);

// 名称按用户输入展示；场地只选固定编号，地图只保留坐标。
const TITLE_MAX = 20;
const COURTS = [''].concat(Array.from({ length: 30 }, (_, i) => `${i + 1} 号场`));
function courtOf(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return COURTS.indexOf(s) >= 0 ? s : '';
}
function locationOf(l) {
  return l && Number.isFinite(l.latitude) && Math.abs(l.latitude) <= 90
    && Number.isFinite(l.longitude) && Math.abs(l.longitude) <= 180
    ? { latitude: l.latitude, longitude: l.longitude } : null;
}
// 地图选点返回的地点名称和地址（2026-11-21 用户要求展示给成员看，方便认路）：
// 只由云端在内容检测明确 pass 后写进 draws.place；以前版本存在 location.name / address 里的文字没检测过，不展示
const PLACE_NAME_MAX = 40, PLACE_ADDR_MAX = 80;
function placeOf(p) {
  const t = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n) : '');
  const name = t(p && p.name, PLACE_NAME_MAX), address = t(p && p.address, PLACE_ADDR_MAX);
  return name || address ? { name, address } : null;
}
// 原因只能从固定选项里选（改分、退赛、弃权、裁定、撤销、删除活动、成员审核），不接受手写文字。
// 每组最多 6 项（选择菜单的上限）。reasonOf：是固定选项就原样返回，否则返回空（旧记录里手写的原因不再展示）
const REASONS = {
  score: ['比分录反了', '局数录错了', '抢七小分录错了', '盘数录错了', '录错了场次'], // 申请改分
  decline: ['原比分没有问题', '新比分也不对', '需要双方再核对'], // 对方拒绝改分
  rule: ['核对后采用新比分', '核对后保留原比分', '双方说法不一致'], // 发起人裁定
  withdraw: ['受伤', '身体不适', '临时有事', '时间冲突', '天气原因', '未到场'], // 退赛、弃权
  keep: ['已经开赛，请打完', '临近开赛，来不及调整', '请先和发起人沟通'], // 拒绝退赛申请
  fix: ['比分录错了', '录错了场次', '重复录入', '比赛没有打', '发起人更正'], // 撤销、影响后续场次的改动
  drop: ['活动取消', '重复创建', '创建错了', '报名人数不够'], // 删除活动
  member: ['不认识这位球友', '信息不完整，请重新申请', '本人要求退出', '长期不参加活动'], // 拒绝申请、移除成员
  cup: ['录错了这一站', '重复录入', '比赛没有打', '不计入积分'], // 撤下一站 LULU 积分
  close: ['天气原因', '时间到了', '中途商议结束', '场地原因', '人数不足'], // 提前结束活动
};
const ALL_REASONS = Object.keys(REASONS).reduce((all, k) => all.concat(REASONS[k]), []);
const reasonOf = (v) => (typeof v === 'string' && ALL_REASONS.indexOf(v.trim()) >= 0 ? v.trim() : '');
function titleOf(d) {
  return d && typeof d.title === 'string' && d.title.trim() ? d.title.trim() : '网球活动';
}
// 昵称禁止含「.」「$」开头或「 / 」（MongoDB 对象键和双打队名分隔符）；库里已有的老昵称按数组条目读写兼容
const UNSAFE_DB_KEY = /(^\$|\.)/;
const BAD_NICK_RE = /(\.|^\$|\s\/\s)/;
const nickError = (nm) => (BAD_NICK_RE.test(String(nm || '')) ? '昵称不能包含 .、$ 开头或「 / 」，可用「·」代替' : '');
function splitSafeMap(obj) {
  const map = {}, entries = [];
  Object.keys(obj || {}).forEach((k) => {
    if (UNSAFE_DB_KEY.test(k)) entries.push([k, obj[k]]);
    else map[k] = obj[k];
  });
  return { map, entries };
}
function mergeSafeMap(obj, entries) {
  const out = Object.assign({}, obj || {});
  if (Array.isArray(entries)) entries.forEach((p) => { if (Array.isArray(p) && typeof p[0] === 'string') out[p[0]] = p[1]; });
  return out;
}
function publicDraw(d) {
  if (!d) return d;
  const location = locationOf(d.location);
  const out = Object.assign({}, d, { title: titleOf(d), venue: courtOf(d.venue), location, place: location ? placeOf(d.place) : null });
  delete out.address;
  if (Array.isArray(d.teamEntries)) out.teams = mergeSafeMap(d.teams, d.teamEntries);
  if (Array.isArray(d.uidEntries)) out.uidOf = mergeSafeMap(d.uidOf, d.uidEntries);
  if (Array.isArray(d.avatarEntries)) out.avatars = mergeSafeMap(d.avatars, d.avatarEntries);
  delete out.teamEntries; delete out.uidEntries; delete out.avatarEntries;
  const level = levelRangeOf(d.level); // 建议水平：不合法的旧值按没设置处理
  if (level) out.level = level; else delete out.level;
  // LULU 积分活动（draws.cup，只由管理员创建时设置）：只认三种类别，不合法的按普通活动处理
  const cup = require('./cup').drawCupOf(d);
  if (cup) out.cup = cup; else delete out.cup;
  // 提前结束状态：原因只保留固定选项，未结束时去掉残留字段
  if (d.endedAt) out.endReason = REASONS.close.indexOf(d.endReason) >= 0 ? d.endReason : '';
  else { delete out.endedAt; delete out.endReason; delete out.endedBy; }
  if (Array.isArray(d.withdrawals)) out.withdrawals = d.withdrawals.map((w) => {
    const row = Object.assign({}, w); delete row.reason; return row;
  });
  if (d.slots) {
    out.slots = {};
    Object.keys(d.slots).forEach((key) => { const s = slotOf(d, key); if (s) out.slots[key] = s; });
  }
  if (isTeam(d) && d.poolTiers && typeof d.poolTiers === 'object' && !Array.isArray(d.poolTiers)) {
    const pt = {};
    Object.keys(d.poolTiers).forEach((k) => { const t = normPoolTier(d.poolTiers[k]); if (t) pt[k] = t; });
    if (Object.keys(pt).length) out.poolTiers = pt; else delete out.poolTiers;
  } else delete out.poolTiers;
  if (isRedblue(d) && d.status !== 'signup') { out.sides = sidesOf(d); out.bouts = boutsOf(d); }
  else { delete out.sides; delete out.bouts; delete out.boutSeq; }
  return out;
}
// 保留录分时的活动名称快照；处理原因只留在服务端审计，不随公开战绩下发。
function publicMatch(m) {
  if (!m) return m;
  const out = Object.assign({}, m);
  if (m.drawId) { out.drawTitle = titleOf({ title: m.drawTitle }); if (m.stage) out.stage = stageText(m.stage); }
  else { delete out.drawTitle; delete out.stage; } // 日常比赛没有自定义活动标题入口。
  if (m.resolution) { out.resolution = Object.assign({}, m.resolution); delete out.resolution.reason; }
  return out;
}

function normRule(r, fb) {
  r = r || {}; fb = fb || {};
  const sg = r.setGames || fb.setGames, bo = r.bestOf || fb.bestOf;
  return {
    setGames: sg === 6 ? 6 : 4,
    noAd: r.noAd !== undefined ? !!r.noAd : fb.noAd !== false,
    bestOf: bo === 3 ? 3 : 1,
  };
}
function ruleText(r) {
  const T = r.setGames === 4 ? 3 : r.setGames;
  return `${r.setGames} 局制 · ${T}:${T} 抢七 · ${r.noAd ? '金球' : '占先'} · ${r.bestOf === 3 ? '三盘两胜' : '一盘'}` + (r.mtb ? ' · ' + mtbText(r) : '');
}
const sameRule = (x, y) => x.setGames === y.setGames && x.noAd === y.noAd && x.bestOf === y.bestOf;

// 淘汰赛签数（2 的幂）：淘汰赛按签数；小组赛＋淘汰赛按出线人数
function koSize(d) {
  if (!d) return 2;
  if (d.mode === 'groups_ko') return D.nextPow2(Math.max(2, (d.groupCount || 2) * (d.advance || 2)));
  if (Array.isArray(d.lines) && d.lines.length >= 2) return D.nextPow2(d.lines.length); // 对阵已生成：按实际签位算，轮次名和分轮次规则才对得上
  return D.nextPow2(d.size || 8);
}
// 淘汰赛有哪些轮次：[{ players: 8, name: '1/4 决赛' }, { players: 4, ... }, { players: 2, name: '决赛' }]
function koRounds(d) {
  const out = [];
  for (let n = koSize(d); n >= 2; n /= 2) out.push({ players: n, name: D.roundName(n) });
  return out;
}

function stageRules(d) {
  const legacy = normRule(d);
  const r = (d && d.rules) || null;
  if (!r) return { group: legacy, ko: legacy, rounds: {} };
  const ko = normRule(r.ko, legacy);
  const rounds = {};
  Object.keys(r.rounds || {}).forEach((k) => { if (r.rounds[k]) rounds[k] = normRule(r.rounds[k], ko); });
  return { group: normRule(r.group, legacy), ko, rounds };
}

// 某一场比赛适用的规则（录分时自动使用）
function ruleFor(d, key) {
  if (isTeam(d) && isSubKey(key)) return Object.assign(ruleFor(d, tieKeyOf(key)), { type: key.slice(-1) === 's' ? 'single' : 'double' });
  const type = cfgOf(d).type;
  const s = stageRules(d);
  if (/^g/.test(key || '')) return Object.assign({ type, stage: MODES.groups }, s.group);
  if (isRedblue(d)) { // 每一场是单打还是双打看这场上几个人
    const x = boutOf(d, key);
    return Object.assign({ type: x && x.a.length === 2 ? 'double' : 'single', stage: MODES.redblue }, s.group);
  }
  if (isThirdKey(key)) {
    const custom = s.rounds[4];
    return Object.assign({ type, stage: `${MODES.bracket} · 第 3、4 名`, custom: !!custom }, custom || s.ko);
  }
  const r = parseInt(String(key || '0').replace(/^k/, ''), 10) || 0;
  const players = Math.max(2, koSize(d) >> r);
  const custom = s.rounds[players];
  return Object.assign({ type, stage: `${MODES.bracket} · ${D.roundName(players)}`, custom: !!custom }, custom || s.ko);
}

// 活动详情里展示的赛制：每个阶段一行；单独设置过的轮次也列出来
function rulesSummary(d) {
  const s = stageRules(d), out = [];
  if (isRedblue(d)) return [{ stage: '每场', text: ruleText(s.group) }];
  if (hasGroups(d)) out.push({ stage: MODES.groups, text: ruleText(s.group) });
  if (hasKo(d)) {
    const rs = koRounds(d), custom = rs.filter((x) => s.rounds[x.players] && !sameRule(s.rounds[x.players], s.ko));
    const others = rs.filter((x) => custom.indexOf(x) < 0);
    if (others.length) out.push({ stage: custom.length ? `${MODES.bracket}（${others.map((x) => x.name).join('、')}）` : MODES.bracket, text: ruleText(s.ko) });
    // 单独设置过的轮次：规则一样的相邻轮次合成一行（「8 强、4 强」）；只有上面还有一行「淘汰赛」的默认规则可对比时才加粗，
    //   每一轮都单独设过时不加粗（2026-12-03：小组赛一行细、其余几行粗，看着像样式出错）
    const rows = [];
    custom.forEach((x) => {
      const text = ruleText(s.rounds[x.players]), last = rows[rows.length - 1];
      if (last && last.text === text) last.names.push(x.name); else rows.push({ names: [x.name], text });
    });
    rows.forEach((x) => out.push({ stage: x.names.join('、'), text: x.text, hl: others.length > 0 }));
  }
  return out;
}

const teamLabel = (names) => names.filter(Boolean).join(TEAM_SEP);
function membersOf(d, ent) {
  if (d && d.teams && d.teams[ent]) return d.teams[ent];
  if (d && Array.isArray(d.teamEntries)) {
    const hit = d.teamEntries.find((p) => Array.isArray(p) && p[0] === ent);
    if (hit && Array.isArray(hit[1])) return hit[1];
  }
  return [ent];
}

// 活动组别（按个人资料里的性别限制报名）：'' 不限 | 'm' 男子 | 'f' 女子 | 'mixed' 混双（只有双打才有，搭档必须一男一女）
const CATEGORIES = { m: '男子', f: '女子', mixed: '混双' };
function categoryOf(d) {
  const c = d && d.category;
  if (c === 'm' || c === 'f') return c;
  return c === 'mixed' && cfgOf(d).type === 'double' ? 'mixed' : '';
}
const categoryText = (d) => CATEGORIES[categoryOf(d)] || '';

// 报名名额，按人数算（双打一队 2 人）：淘汰赛是签数，小组赛是创建时填的上限（没填 = 不限，返回 0）
function capacityOf(d) {
  const n = d && (d.mode === 'bracket' ? d.size : d.limit);
  return n > 0 ? n * unitSize(d) : 0;
}
// 候补：按报名先后排队，名额用完之后报名的都是候补（前面有人取消，后面的自动递补，不用存状态）。
// 返回 { 报名记录 _id: 1 }
function waitingOf(signups, cap) {
  const out = {};
  if (!(cap > 0)) return out;
  let used = 0, full = false;
  (signups || []).slice().sort((x, y) => tsOf(x) - tsOf(y) || String(x._id).localeCompare(String(y._id))).forEach((s) => {
    const n = s.partner ? 2 : 1;
    if (full || used + n > cap) { full = true; out[s._id] = 1; } else used += n;
  });
  return out;
}
// 报名情况（活动详情用）：按人数算，双打带搭档的一条占 2 个名额，候补顺序就是 waitingOf 的报名先后。
// 只要有人在候补（例如只剩 1 个名额、排在前面的是两人一组），剩下的名额就不算空位：新报名照样排在候补后面，
// 所以这时不写「还差 N 人」。不设上限（cap = 0）只显示已报名人数。
// full：新报名会不会进候补（和 signUp 返回的 waiting 一致）
function signupStatus(d, signups) {
  const list = signups || [], cap = capacityOf(d);
  const wait = waitingOf(list, cap);
  let used = 0, waiting = 0;
  list.forEach((s) => { const n = s.partner ? 2 : 1; if (wait[s._id]) waiting += n; else used += n; });
  if (!cap) return { cap: 0, used, waiting: 0, left: 0, full: false, wait, text: `已报名 ${used} 人`, note: '' };
  const left = Math.max(0, cap - used), full = waiting > 0 || !left;
  let text, note = '';
  if (!waiting) {
    text = left ? `已报名 ${used}/${cap} 人 · 还差 ${left} 人` : `已报名 ${used}/${cap} 人 · 已满`;
    if (left === 1 && cfgOf(d).type === 'double' && !soloSignup(d)) note = '只剩 1 个名额：单人报名可以直接报上，带搭档报名会进候补';
  } else if (!left) text = `已满 · 候补 ${waiting} 人`;
  else {
    text = `已报名 ${used}/${cap} 人 · 候补 ${waiting} 人`;
    note = `剩下的 ${left} 个名额不够排在最前面的候补（两人一组），新报名也排在候补后面，有人取消后按报名先后递补`;
  }
  return { cap, used, waiting, left, full, wait, text, note };
}

// 建议水平（只作参考，不限制报名）：draws.level = { min, max }，两端都从 LEVELS 里选，允许 min === max（只建议 3.0）。
// LEVELS 必须和 utils/rating.js 的 SELF_LEVELS 一致（rating.js 不在云函数共享文件里，tests 检查两边一致）。
// 没设置、不是这些选项、min > max 一律按没设置处理（返回 null）
const LEVELS = [1.5, 2, 2.5, 3, 3.5, 4, 4.5];
function levelRangeOf(v) {
  if (!v || typeof v !== 'object') return null;
  const { min, max } = v;
  if (LEVELS.indexOf(min) < 0 || LEVELS.indexOf(max) < 0 || min > max) return null;
  return { min, max };
}
// 校验提交的建议水平（前端保存前、云端写入前用同一套）：没设置 / 清空返回 ''，不合法返回提示文字
function levelError(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'object' || LEVELS.indexOf(v.min) < 0 || LEVELS.indexOf(v.max) < 0) return '建议水平只能从选项里选';
  return v.min > v.max ? '建议水平的最低不能高于最高' : '';
}
const levelNum = (x) => x.toFixed(1); // 选项本身就是 0.5 一档，和 R.fmtTier 的结果相同
// 「2.5–3.0」，上下限相同只写「3.0」，没设置返回 ''
function levelRangeText(d) {
  const r = levelRangeOf(d && d.level);
  return r ? (r.min === r.max ? levelNum(r.min) : `${levelNum(r.min)}–${levelNum(r.max)}`) : '';
}

function tsOf(m) {
  const t = m && m.createdAt;
  if (!t) return 0;
  if (typeof t === 'number') return t;
  const v = new Date(t).getTime();
  return isNaN(v) ? 0 : v;
}

// 同一场比赛被录了多次（改比分）时，只保留最新的一条
function dedupe(list) {
  const best = {};
  const k = (m) => m.drawId + '#' + m.drawKey;
  (list || []).forEach((m) => { if (m.drawId && m.drawKey && (!best[k(m)] || tsOf(m) >= tsOf(best[k(m)]))) best[k(m)] = m; });
  return (list || []).filter((m) => !m.drawId || !m.drawKey || best[k(m)] === m);
}

function indexFor(matches, drawId) {
  const idx = {};
  (matches || []).forEach((m) => {
    if (!drawId || m.drawId !== drawId || !m.drawKey) return;
    if (!idx[m.drawKey] || tsOf(m) >= tsOf(idx[m.drawKey])) idx[m.drawKey] = m;
  });
  return idx;
}

function flipSets(sets) {
  return (sets || []).map((s) => {
    const o = { a: s.b, b: s.a };
    if (s.tbB !== undefined) o.tbA = s.tbB;
    if (s.tbA !== undefined) o.tbB = s.tbA;
    if (s.mtb === true) o.mtb = true;
    return o;
  });
}

function scoreText(sets) {
  return (sets || []).map((s) => (s.mtb === true && s.tbA !== undefined && s.tbB !== undefined
    ? `[${s.tbA}:${s.tbB}]`
    : `${s.a}:${s.b}` + (s.tbA !== undefined && s.tbB !== undefined ? `(${s.tbA}:${s.tbB})` : ''))).join('  ');
}

// 记录 m 是不是 ea vs eb 这场；返回按 ea 在前方向的结果
function resultFor(m, ea, eb) {
  if (!m) return null;
  const outcome = m.outcome || (m.walkover ? 'walkover' : 'normal');
  const base = { id: m._id, record: m, outcome, resolution: m.resolution || null };
  if (m.ea === ea && m.eb === eb) return Object.assign(base, { winner: m.winner, sets: m.sets || [] });
  if (m.ea === eb && m.eb === ea) return Object.assign(base, { winner: m.winner === 'a' ? 'b' : 'a', sets: flipSets(m.sets) });
  return null; // 对阵已经变了（比如前一轮改了比分），这条记录不再算这场
}

/* ---------- 退赛 ---------- */
// draws.withdrawals: [{ entrant, stage: 'group' | 'ko', policy: 'walkover' | 'void', keepSeat, reason, by, at }]（只由云函数写入）
//   小组赛退赛必须由发起人明确选择处理方式（没有默认）：
//     walkover 「已赛成绩保留，未赛场次判对手弃权胜」：未赛场次由云函数写成弃权记录；退赛者不能出线
//     void     「取消该球员全部小组成绩」：TA 参与的小组赛（含已打的）都不计入积分榜；其他人只按彼此间的比赛排名
//   淘汰赛退赛：TA 下一场（对手确定后）自动判对手弃权胜，不生成虚假比分和记录
//     keepSeat（2026-12-22 起登记的都带）：小组名次、淘汰赛对阵和已录比分都不动。以前登记的没有这个标记，当时是由同组下一名顶上、
//     后面的比分按顶上的人录的，照旧显示，不能改算
function withdrawalsOf(d) {
  const out = {};
  ((d && d.withdrawals) || []).forEach((w) => { if (w && w.entrant) out[w.entrant] = w; });
  return out;
}
// 要从小组排名里去掉的退赛（小组赛阶段退的，和没有 keepSeat 的旧记录）
function groupWithdrawals(d) {
  const wd = withdrawalsOf(d), out = {};
  Object.keys(wd).forEach((n) => { if (!wd[n].keepSeat) out[n] = wd[n]; });
  return out;
}
// 现在退赛算哪个阶段（前端要不要问处理方式、云端登记同一套）。items：E.scheduleOf 的场次。
// 小组赛＋淘汰赛：TA 的名字填进淘汰赛对阵之前算小组赛（和 koLines 一致：本组打完就填，开了空位补人的等全部小组打完）
function withdrawStage(d, items, entrant) {
  if (!hasGroups(d)) return 'ko';
  if (d.mode === 'groups') return 'group';
  const gi = (d.groups || []).findIndex((g) => (g.members || []).some((m) => m && m.name === entrant));
  const pre = gi < 0 || koFill(d) > 0 ? 'g' : `g${gi}-`;
  return (items || []).some((x) => x.key.indexOf(pre) === 0 && !x.done) ? 'group' : 'ko';
}
// 淘汰赛：一方已退赛且这场还没有记录 → 对手弃权胜（虚拟结果，不是比赛记录）
// 第 3、4 名（2026-12-06 用户要求：活动不需要决出第 3、4 名）：新对阵不再生成；旧对阵带着的，只有真打过（有比分记录）才显示、
// 计入，没打的不显示、不算待赛
function thirdOn(d, idx) {
  const res = (d && d.results) || {};
  return !!(d && d.thirdPlace) && !!(idx.p3 || idx.kp3 || res.p3 || res.kp3);
}
function koLookup(d, idx) {
  const wd = withdrawalsOf(d);
  return (key, a, b) => {
    const hit = fixtureResult(d, idx, key, a.name, b.name);
    if (hit) return hit;
    const wa = wd[a.name], wb = wd[b.name];
    if (!wa && !wb) return null;
    // 两人都退了：先退的那位输（后退的当时已经靠 TA 弃权晋级，后面可能都打过了，不能翻过来）。按登记先后，withdrawals 只往后加
    const at = (n) => (d.withdrawals || []).findIndex((x) => x && x.entrant === n);
    const w = wa && (!wb || at(a.name) < at(b.name)) ? 'b' : 'a';
    return { winner: w, sets: [], id: '', outcome: 'walkover', virtual: true, resolution: { type: 'withdraw', reason: (w === 'a' ? wb : wa).reason || '', side: w === 'a' ? 'b' : 'a' } };
  };
}

/* ---------- 淘汰赛 ---------- */
function bracketFor(d, matches) {
  const idx = indexFor(matches, d._id);
  return D.bracketView(d.lines || [], d.results || {}, koLookup(d, idx), '', { third: thirdOn(d, idx) });
}

/* ---------- 小组赛 ---------- */
// 单循环轮转法：尽量让每个人隔一场再打
function roundRobin(n) {
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(i);
  if (n % 2) ids.push(-1);
  const m = ids.length, rounds = [];
  for (let r = 0; r < m - 1; r++) {
    const pairs = [];
    for (let k = 0; k < m / 2; k++) {
      const x = ids[k], y = ids[m - 1 - k];
      if (x >= 0 && y >= 0) pairs.push(x < y ? [x, y] : [y, x]);
    }
    rounds.push(pairs);
    ids.splice(1, 0, ids.pop());
  }
  return rounds;
}

// 小组排名：胜场 → 两人同胜场看交手 → 净胜盘 → 净胜局
//   弃权场次：算胜负，不算盘和局；中途退赛：胜负按处理结果，已打的盘局照算（没打完的那盘只算局）
//   退赛（withdrawn）的球员排在最后、不能出线；成绩被取消（void）的球员和 TA 的场次都不计入
function standings(members, fixtures, wd, rule) {
  const sg = (rule && rule.setGames) || 4;
  wd = wd || {};
  const row = {};
  members.forEach((p, i) => {
    row[p.name] = { name: p.name, seed: p.seed || 0, order: i, played: 0, win: 0, lose: 0, setW: 0, setL: 0, gameW: 0, gameL: 0, wo: 0 };
  });
  fixtures.forEach((f) => {
    if (!f.done || f.void) return;
    const A = row[f.a], B = row[f.b];
    A.played++; B.played++;
    if (f.winner === 'a') { A.win++; B.lose++; } else { B.win++; A.lose++; }
    if (f.tie) { // 遭遇赛：「盘」记成赢的场数，局是两场的总局数
      A.setW += f.tie.wins[0]; A.setL += f.tie.wins[1]; B.setW += f.tie.wins[1]; B.setL += f.tie.wins[0];
      A.gameW += f.tie.games[0]; A.gameL += f.tie.games[1]; B.gameW += f.tie.games[1]; B.gameL += f.tie.games[0];
      return;
    }
    if (f.outcome === 'walkover') { (f.winner === 'a' ? B : A).wo++; return; }
    const li = f.sets.length - 1, lastOpen = f.outcome === 'retired' && li >= 0 && !setOver(f.sets[li], sg) ? li : -1; // 中途退赛：最后一盘没打完的，只算局不算盘
    f.sets.forEach((s, si) => {
      if (si === lastOpen || s.a === s.b) { A.gameW += s.a; A.gameL += s.b; B.gameW += s.b; B.gameL += s.a; return; }
      A.gameW += s.a; A.gameL += s.b; B.gameW += s.b; B.gameL += s.a;
      if (s.a > s.b) { A.setW++; B.setL++; } else { B.setW++; A.setL++; }
    });
  });
  const h2h = (x, y) => {
    const f = fixtures.find((g) => g.done && ((g.a === x.name && g.b === y.name) || (g.a === y.name && g.b === x.name)));
    if (!f) return 0;
    return (f.a === x.name) === (f.winner === 'a') ? -1 : 1;
  };
  const all = Object.keys(row).map((k) => {
    const r = row[k];
    r.setDiff = r.setW - r.setL;
    r.gameDiff = r.gameW - r.gameL;
    r.withdrawn = wd[r.name] ? wd[r.name].policy || 'walkover' : '';
    return r;
  });
  const list = all.filter((r) => !r.withdrawn);
  list.sort((x, y) => y.win - x.win || y.setDiff - x.setDiff || y.gameDiff - x.gameDiff || x.order - y.order);
  let out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && list[j].win === list[i].win) j++;
    const block = list.slice(i, j);
    if (block.length === 2 && h2h(block[0], block[1]) > 0) block.reverse();
    out = out.concat(block);
    i = j;
  }
  out.forEach((r, k) => { r.rank = k + 1; });
  // 退赛的排在最后，不占名次、不能出线
  all.filter((r) => r.withdrawn).forEach((r) => { r.rank = 0; out.push(r); });
  return out;
}

// 遭遇赛小组赛积分榜（2026-12-15 用户确认排名优先级）：
//   1. 单双打加总胜负场（每场单打 / 双打各计 1 胜 1 负，胜多在前、同胜负少在前）
//   2. 单双打加总净胜局（全部单打、双打净胜局累加）
//   3. 双方双打胜负关系（2 队同分直接看彼此双打胜负；3 队及以上同分看同分队之间双打交手胜负，套圈时落入第 4 级）
//   4. 双打净胜局（小组内全部双打净胜局）
function sortTeamBlock(block, dblMatches) {
  if (block.length <= 1) return block;
  const names = {};
  block.forEach((r) => { names[r.name] = 1; });
  const hWin = {}, hLose = {};
  block.forEach((r) => { hWin[r.name] = 0; hLose[r.name] = 0; });
  dblMatches.forEach((m) => {
    if (!names[m.a] || !names[m.b]) return;
    if (m.winner === 'a') { hWin[m.a]++; hLose[m.b]++; }
    else if (m.winner === 'b') { hWin[m.b]++; hLose[m.a]++; }
  });
  const sorted = block.slice().sort((x, y) =>
    (hWin[y.name] - hWin[x.name]) || (hLose[x.name] - hLose[y.name]) ||
    (y.dblGameDiff - x.dblGameDiff) || (x.order - y.order));
  const out = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j < sorted.length && hWin[sorted[j].name] === hWin[sorted[i].name] && hLose[sorted[j].name] === hLose[sorted[i].name]) j++;
    const sub = sorted.slice(i, j);
    if (sub.length > 1 && sub.length < block.length) out.push(...sortTeamBlock(sub, dblMatches));
    else out.push(...sub);
    i = j;
  }
  return out;
}
function teamStandings(members, d, idx, fixtures, wd) {
  wd = wd || {};
  const row = {};
  members.forEach((p, i) => {
    row[p.name] = {
      name: p.name, seed: p.seed || 0, order: i, played: 0, win: 0, lose: 0,
      setW: 0, setL: 0, gameW: 0, gameL: 0, dblWin: 0, dblLose: 0, dblGameW: 0, dblGameL: 0, wo: 0,
    };
  });
  const dblMatches = [];
  fixtures.forEach((f) => {
    if (f.void) return;
    const lu = lineupOf(d, f.key, f.a, f.b);
    if (!lu) return;
    const A = row[f.a], B = row[f.b];
    if (!A || !B) return;
    const rule = ruleFor(d, f.key + 's');
    const rs = resultFor(idx[f.key + 's'], teamLabel(lu.s[0]), teamLabel(lu.s[1]));
    const rd = resultFor(idx[f.key + 'd'], teamLabel(lu.d[0]), teamLabel(lu.d[1]));
    if (rs) {
      const gs = gamesOf(rs, rule);
      A.played++; B.played++;
      if (rs.winner === 'a') { A.win++; B.lose++; } else { B.win++; A.lose++; }
      A.gameW += gs[0]; A.gameL += gs[1]; B.gameW += gs[1]; B.gameL += gs[0];
    }
    if (rd) {
      const gd = gamesOf(rd, rule);
      A.played++; B.played++;
      if (rd.winner === 'a') { A.win++; B.lose++; A.dblWin++; B.dblLose++; }
      else { B.win++; A.lose++; B.dblWin++; A.dblLose++; }
      A.gameW += gd[0]; A.gameL += gd[1]; B.gameW += gd[1]; B.gameL += gd[0];
      A.dblGameW += gd[0]; A.dblGameL += gd[1]; B.dblGameW += gd[1]; B.dblGameL += gd[0];
      dblMatches.push({ a: f.a, b: f.b, winner: rd.winner });
    }
  });
  const all = Object.keys(row).map((k) => {
    const r = row[k];
    r.setDiff = r.win - r.lose;
    r.gameDiff = r.gameW - r.gameL;
    r.dblGameDiff = r.dblGameW - r.dblGameL;
    r.withdrawn = wd[r.name] ? wd[r.name].policy || 'walkover' : '';
    return r;
  });
  const list = all.filter((r) => !r.withdrawn);
  list.sort((x, y) => (y.win - x.win) || (x.lose - y.lose) || (y.gameDiff - x.gameDiff) || (y.dblGameDiff - x.dblGameDiff) || (x.order - y.order));
  let out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && list[j].win === list[i].win && list[j].lose === list[i].lose && list[j].gameDiff === list[i].gameDiff) j++;
    const block = list.slice(i, j);
    out = out.concat(block.length >= 2 ? sortTeamBlock(block, dblMatches) : block);
    i = j;
  }
  out.forEach((r, k) => { r.rank = k + 1; });
  all.filter((r) => r.withdrawn).forEach((r) => { r.rank = 0; out.push(r); });
  return out;
}

function groupsFor(d, matches) {
  const idx = indexFor(matches, d._id);
  const wd = groupWithdrawals(d);
  const voided = (n) => !!(wd[n] && wd[n].policy === 'void');
  const team = isTeam(d);
  return (d.groups || []).map((g, gi) => {
    const members = g.members || [];
    const fixtures = [];
    roundRobin(members.length).forEach((pairs, r) => pairs.forEach(([i, j]) => {
      const a = members[i].name, b = members[j].name, key = `g${gi}-${i}-${j}`;
      const res = fixtureResult(d, idx, key, a, b);
      const v = voided(a) || voided(b); // 成绩取消的球员参与的场次：不再进行，已打记录在退赛时一并作废，不计入积分榜和战绩
      fixtures.push(Object.assign({
        key, round: r + 1, stage: `${g.name} · 第 ${r + 1} 轮`, a, b, ready: !v,
        done: !!res || v, void: v, winner: res && !v ? res.winner : '', sets: res && !v ? res.sets : [], recordId: res && !v ? res.id : '',
        outcome: v ? 'void' : res ? res.outcome : '', resolution: res && !v ? res.resolution : null,
      }, res && res.tie && !v ? { tie: res.tie } : {}));
    }));
    const table = team ? teamStandings(members, d, idx, fixtures, wd) : standings(members, fixtures, wd, ruleFor(d, `g${gi}-`));
    return { name: g.name, members, fixtures, table, done: fixtures.filter((f) => f.done).length };
  });
}

/* ---------- 小组赛＋淘汰赛：按小组排名生成淘汰赛签表 ---------- */
// 小组第一按小组顺序当种子（A1 = 1 号、B1 = 2 号…），轮空优先给排名靠前的小组第一；
// 小组第二交叉对阵（A1 对 B2、B1 对 A2…），同组的两人分在上下半区。
// 哪组先打完，哪组的名字先填进签表（2026-12-22 用户要求）；没打完的组显示「A 组第 1」这样的占位，一场的两边都定了才能录分。
// 开了空位补人的要跨组比成绩、位置也可能对调，等全部小组打完再一起填。
// 小组赛改了比分导致排名变化，签表跟着变；对不上的淘汰赛旧比分自动不算（和淘汰赛改分规则一致）。
//
// 空位补人（draws.fillByes，2026-12-06 用户要求）：各组前 advance 名凑不满签数时（如 3 组 × 2 人 = 6 人打 8 签），
// 空位默认轮空；开了 fillByes 就由各组下一名（前 2 名进入时是第 3 名）里成绩最好的几位补上，对阵原来轮空的小组第一：
// 成绩较差的对排名靠前的小组第一，首轮不碰同组。只在空位不超过组数时能开（各组下一名够补），见 canFillByes。
const advOf = (d) => (d && d.advance === 1 ? 1 : 2);
// 淘汰赛的空位数：签数减去各组前 advance 名
function koSpare(d) {
  if (!d || d.mode !== 'groups_ko') return 0;
  return Math.max(0, koSize(d) - (d.groupCount || 2) * advOf(d));
}
// 实际能补几个：空位不超过组数才能补；已分组的再看各组（去掉退赛的）够不够 advance + 1 人，
// 还没分组时按 count 位参加者平均分组估算（创建页已选好人时），都没有就按空位数（报名中还不知道人数）
function fillRoom(d, count) {
  const spare = koSpare(d), G = (d && d.groupCount) || 2, need = advOf(d) + 1;
  if (!spare || spare > G) return 0;
  if (Array.isArray(d.groups) && d.groups.length) {
    const wd = groupWithdrawals(d);
    return Math.min(spare, d.groups.filter((g) => (g.members || []).filter((m) => m && !wd[m.name]).length >= need).length);
  }
  if (count > 0) {
    const lo = Math.floor(count / G);
    return Math.min(spare, lo >= need ? G : lo + 1 >= need ? count % G : 0);
  }
  return spare;
}
const canFillByes = (d, count) => fillRoom(d, count) > 0;
// 这个活动要补几个空位（没开、或不能补是 0）
const koFill = (d, count) => (d && d.fillByes === true ? fillRoom(d, count) : 0);
// 各组同一名次之间比成绩：胜率 → 场均净胜盘 → 场均净胜局 → 小组顺序（遭遇赛：总胜率 → 场均总净胜局 → 场均双打净胜局）
function crossCmp(x, y) {
  const per = (k) => (y.row[k] || 0) * (x.row.played || 1) - (x.row[k] || 0) * (y.row.played || 1);
  if (typeof x.row.dblGameDiff === 'number' || typeof y.row.dblGameDiff === 'number') {
    return per('win') || per('gameDiff') || per('dblGameDiff') || x.gi - y.gi;
  }
  return per('win') || per('setDiff') || per('gameDiff') || x.gi - y.gi;
}

function koLines(d, groups) {
  const G = groups.length, adv = advOf(d);
  const groupDone = (g) => g.fixtures.length > 0 && g.done === g.fixtures.length;
  const complete = G > 0 && groups.every(groupDone);
  const n = koSize(d), order = D.bracketOrder(n), lines = new Array(n).fill(null);
  const B = Math.max(0, n - G * adv), filling = B > 0 && B <= G && koFill(d) > 0; // B：空位数；filling：空位由最佳第 N 名补
  const letter = (gi) => String(groups[gi].name).replace(/\s*组$/, '');
  const rowAt = (gi, rank) => groups[gi].table.filter((r) => !r.withdrawn)[rank - 1]; // 退赛的不能出线，由下一名递补
  const q = (gi, rank) => {
    const row = rowAt(gi, rank);
    if (!row) return { bye: true };
    return complete || (!filling && groupDone(groups[gi])) ? { name: row.name, from: `${letter(gi)}${rank}` } : { tbd: true, label: `${letter(gi)} 组第 ${rank}` };
  };
  const pos = (seed) => order.indexOf(seed);
  for (let gi = 0; gi < G; gi++) lines[pos(gi + 1)] = q(gi, 1);
  // 空位都对着 1 号、2 号…小组第一（B 个）
  const wild = [], wildPos = [];
  if (filling) {
    const cands = [];
    for (let gi = 0; gi < G; gi++) { const row = rowAt(gi, adv + 1); if (row) cands.push({ gi, row }); }
    const k = Math.min(B, cands.length);
    // 人不够补（有的组没有第 adv+1 名）时，排名靠前的小组第一照旧轮空：补的是对着 B-k+1 … B 号的空位；
    // 若只补 1 位且唯一候选正好和该空位的小组第一同组（如 3 组里仅 B 组有第 3 名），则改对另一个原本轮空的小组第一，不拆散其他组第一
    const seats = [];
    for (let s = B - k + 1; s <= B; s++) seats.push(s);
    const pick = (complete ? cands.sort(crossCmp) : cands).slice(0, k).reverse(); // 成绩最差的对排名最靠前的
    if (k === 1 && B > 1 && pick[0].gi === seats[0] - 1) {
      for (let s = B; s >= 1; s--) if (pick[0].gi !== s - 1) { seats[0] = s; break; }
    }
    const clash = (i, j) => pick[j].gi === seats[i] - 1; // 第 j 位补到 seats[i] 会碰上自己小组第一
    for (let i = 0; i < k; i++) {
      if (!clash(i, i)) continue;
      for (let j = 0; j < k; j++) {
        if (j !== i && !clash(i, j) && !clash(j, i)) { const t = pick[i]; pick[i] = pick[j]; pick[j] = t; break; }
      }
    }
    const avoidLabel = k >= 2 || B > 1; // 补位 >= 2 个或有轮空可互换时，首轮必避开对面小组第一所在组
    seats.forEach((s, i) => {
      const c = pick[i];
      if (complete) { wild.push(c.row.name); wildPos.push(pos(s) ^ 1); }
      lines[pos(s) ^ 1] = complete ? { name: c.row.name, from: `${letter(c.gi)}${adv + 1}` }
        : { tbd: true, label: avoidLabel ? `最佳第 ${adv + 1} 名（非 ${letter(s - 1)} 组）` : `最佳第 ${adv + 1} 名` };
    });
  }
  if (adv === 2) {
    for (let s = 1; s <= B; s++) if (!lines[pos(s) ^ 1]) lines[pos(s) ^ 1] = { bye: true };
    const placed = {};
    for (let gi = 0; gi < G; gi++) {
      const p = pos(gi + 1) ^ 1;
      if (lines[p]) continue;
      let gj = (gi ^ 1) < G && !placed[gi ^ 1] ? gi ^ 1 : -1;
      for (let j = 0; gj < 0 && j < G; j++) if (j !== gi && !placed[j]) gj = j;
      if (gj >= 0) { lines[p] = q(gj, 2); placed[gj] = 1; }
    }
    // 剩下的小组第二（对应的小组第一轮空了）：放到自己小组第一的另一个半区，且首轮不碰同组
    const half = n / 2;
    for (let gk = 0; gk < G; gk++) {
      if (placed[gk]) continue;
      const other = pos(gk + 1) < half ? [half, n] : [0, half];
      const empty = (lo, hi) => { const out = []; for (let i = lo; i < hi; i++) if (!lines[i]) out.push(i); return out; };
      const sameGroup = (i) => { const p = lines[i ^ 1]; return p && p.from && p.from[0] === letter(gk) || (p && p.label && p.label[0] === letter(gk)); };
      const cands = empty(other[0], other[1]).concat(empty(0, n));
      const i = cands.find((x) => !sameGroup(x));
      lines[i !== undefined ? i : cands[0]] = q(gk, 2);
      placed[gk] = 1;
    }
  }
  for (let i = 0; i < n; i++) if (!lines[i]) lines[i] = { bye: true };
  // 只补 1 个空位、补上的正好和对面的小组第一同组（如 3 组各取第 1 名、补 1 个最佳第 2 名是 A2）：没法在补位的人之间换，
  // 就和别的首轮位置对调，两边都不碰同组、不对轮空
  const grp = (x) => (x && x.from ? x.from[0] : '');
  wildPos.forEach((p) => {
    if (grp(lines[p]) !== grp(lines[p ^ 1])) return;
    for (let x = 0; x < n; x++) {
      if (x === p || x === (p ^ 1) || !lines[x].name || !lines[x ^ 1].name) continue;
      if (grp(lines[x]) !== grp(lines[p ^ 1]) && grp(lines[p]) !== grp(lines[x ^ 1])) { const t = lines[x]; lines[x] = lines[p]; lines[p] = t; break; }
    }
  });
  return { lines, complete, wild };
}

function knockoutFor(d, matches, groups) {
  const idx = indexFor(matches, d._id);
  const { lines, complete, wild } = koLines(d, groups || groupsFor(d, matches));
  const v = D.bracketView(lines, {}, koLookup(d, idx), 'k', { third: thirdOn(d, idx) });
  return Object.assign(v, { complete, wild });
}

/* ---------- 赛程（所有场次的列表） ---------- */
// 结果说明：弃权胜 / 弃权负、中途退赛、成绩取消；正常完赛就是比分
function outcomeText(x) {
  if (x.outcome === 'void') return '退赛，成绩取消';
  if (!x.done || !x.outcome || x.outcome === 'normal') return '';
  const loser = x.winner === 'a' ? x.b : x.a;
  if (x.outcome === 'walkover') return `${loser} 弃权`;
  if (x.outcome === 'retired') return `${loser} 中途退赛`;
  return '';
}
function item(d, x) {
  const ot = outcomeText(x);
  return Object.assign(x, {
    aMembers: x.aMembers || (x.tbdA ? [] : membersOf(d, x.a)),
    bMembers: x.bMembers || (x.tbdB ? [] : membersOf(d, x.b)),
    score: [x.outcome === 'walkover' || x.outcome === 'void' ? '' : scoreText(x.sets), ot].filter(Boolean).join(' · '),
    outcomeText: ot,
  });
}

function koItems(d, view, stagePrefix) {
  const out = [];
  const push = (m, stage) => out.push(item(d, Object.assign({
    key: m.key, round: m.r + 1, stage,
    a: m.a.name || '', b: m.b.name || '', tbdA: !m.a.name, tbdB: !m.b.name,
    labelA: m.a.label || '', labelB: m.b.label || '', // 这个小组还没打完时显示「A 组第 1」
    ready: m.ready, done: !!(m.a.win || m.b.win), winner: m.a.win ? 'a' : m.b.win ? 'b' : '',
    sets: m.sets || [], recordId: m.recordId || '', outcome: m.outcome || '', resolution: m.resolution || null, virtual: !!m.virtual,
  }, m.tie ? { tie: m.tie } : {})));
  view.rounds.forEach((rd, rIdx) => {
    // 三四名排在 4 强之后、决赛之前
    if (view.third && rIdx === view.rounds.length - 1) push(view.third, stagePrefix + (view.third.name || '第 3、4 名'));
    rd.matches.forEach((m) => {
      if (m.hasBye) return;
      push(m, stagePrefix + rd.name);
    });
  });
  return out;
}
// 遭遇赛：所有对抗（和 scheduleOf 同样的顺序，没有轮空），每项是一次对抗（tie 是结果）
function tiesOf(d, matches) {
  if (!isTeam(d) || !d || d.status === 'signup') return [];
  return baseSchedule(d, matches);
}
// 遭遇赛的一次对抗展开成单打、双打两场：没公布阵容前双方都是「待公布」，不能录分
function subItems(d, idx, x) {
  const lu = x.ready && !x.void ? lineupOf(d, x.key, x.a, x.b) : null;
  return Object.keys(SUB_KEYS).map((k) => {
    const key = x.key + k, pa = lu ? lu[k][0] : [], pb = lu ? lu[k][1] : [];
    const a = teamLabel(pa), b = teamLabel(pb);
    const res = lu ? resultFor(idx[key], a, b) : null;
    return item(d, {
      key, round: x.round, stage: `${x.stage} · ${SUB_KEYS[k]}`, a, b, tbdA: !lu, tbdB: !lu,
      labelA: lu ? '' : '待公布', labelB: lu ? '' : '待公布', aMembers: pa, bMembers: pb,
      ready: !!lu, done: !!res || !!x.void, void: !!x.void, winner: res ? res.winner : '', sets: res ? res.sets : [], recordId: res ? res.id : '',
      outcome: x.void ? 'void' : res ? res.outcome : '', resolution: res ? res.resolution : null, virtual: false,
      tie: { key: x.key, a: x.a, b: x.b, tbdA: !!x.tbdA, tbdB: !!x.tbdB, labelA: x.labelA || '', labelB: x.labelB || '', ready: !!x.ready && !x.void, shown: !!lu, done: !!x.done, winner: x.winner || '', result: x.tie || null, sub: k },
    });
  });
}

function withRule(d, x) {
  const r = ruleFor(d, x.key);
  const slot = slotOf(d, x.key);
  return Object.assign(x, { rule: r, ruleText: ruleText(r), ruleCustom: !!r.custom, slot, slotText: slotText(slot) });
}

/* ---------- 单场安排：这一场具体哪天、几点、哪片场地 ---------- */
// draws.slots: { 场次 key: { date: 'YYYY-MM-DD', time: 'HH:MM', court: '3 号场' } }（只由云函数 setFixtureSlot 写入，场地从 COURTS 选）
// 按场次位置存：对阵还没确定的场次（如决赛）也可以先排好；没填的场次沿用活动的日期、时间和场地
const WEEK = '日一二三四五六';
function dayText(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  if (!m) return '';
  return `${Number(m[2])}月${Number(m[3])}日 周${WEEK[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()]}`;
}
function slotOf(d, key) {
  const s = d && d.slots && d.slots[key];
  const court = courtOf(s && s.court);
  return s && (s.date || s.time || court) ? { date: s.date || '', time: s.time || '', court } : null;
}
function slotText(s) {
  if (!s) return '';
  return [[dayText(s.date), s.time].filter(Boolean).join(' '), s.court].filter(Boolean).join(' · ');
}

function scheduleOf(d, matches) {
  if (!d || d.status === 'signup') return [];
  if (isTeam(d)) { // 遭遇赛：能录分的是每次对抗里的单打、双打
    const idx = indexFor(matches, d._id);
    return [].concat(...baseSchedule(d, matches).map((x) => subItems(d, idx, x))).map((x) => withRule(d, x));
  }
  return baseSchedule(d, matches);
}
function baseSchedule(d, matches) {
  let out = [];
  if (isRedblue(d)) out = boutsFor(d, matches).map((f) => item(d, f));
  else if (hasGroups(d)) {
    const groups = groupsFor(d, matches);
    const all = [];
    groups.forEach((g) => g.fixtures.forEach((f) => all.push(f)));
    all.sort((x, y) => x.round - y.round); // 按轮次穿插各组
    out = all.map((f) => item(d, Object.assign({}, f)));
    if (d.mode === 'groups_ko') out = out.concat(koItems(d, knockoutFor(d, matches, groups), MODES.bracket + ' · '));
  } else out = koItems(d, bracketFor(d, matches), '');
  return out.map((x) => withRule(d, x));
}

function findFixture(d, matches, key) {
  return scheduleOf(d, matches).find((x) => x.key === key) || null;
}

// 改一场比分 / 登记退赛之前，看会影响哪些「已经有比分记录」的后续场次：
// 对比改动前后的赛程，对阵变了、或变成不能打的已录场次都算受影响（不会被静默覆盖）
function impactOf(dBefore, mBefore, dAfter, mAfter, exceptKey) {
  const after = {};
  scheduleOf(dAfter, mAfter).forEach((x) => { after[x.key] = x; });
  return scheduleOf(dBefore, mBefore).filter((x) => {
    if (x.key === exceptKey || !x.done || !x.recordId) return false;
    const y = after[x.key];
    return !y || !y.recordId || y.recordId !== x.recordId || y.a !== x.a || y.b !== x.b;
  }).map((x) => ({ key: x.key, stage: x.stage, a: x.a, b: x.b, score: x.score, recordId: x.recordId }));
}

// 列表页用：进度和冠军
function progressOf(d, matches) {
  const s = scheduleOf(d, matches);
  let champion = '', third = null;
  if (d.mode === 'groups_ko' && d.groups) {
    const v = knockoutFor(d, matches);
    champion = (v.champion || {}).name || '';
    third = v.third;
  } else if (d.mode !== 'groups' && d.lines) {
    const v = bracketFor(d, matches);
    champion = (v.champion || {}).name || '';
    third = v.third;
  }
  const thirdPending = !!(third && !(third.a.win || third.b.win));
  return { done: s.filter((x) => x.done).length, total: s.length, champion, thirdPending };
}

// 活动天气（2026-12-10，和风天气）：要不要查、查哪种。前端（要不要调云函数）和云函数（查哪份预报）同一套。
//   只给没删、没提前结束、选了地图位置、还没开打、7 天内（今天算第 1 天）的活动；时间一律按北京时间。
//   有开打时间、离开打不到 22 小时：查逐小时（开打那一小时起 3 个整点，24 小时预报盖得住）；其余查逐天（按活动日期）。
//   没写开打时间的活动当天过完才算开打。返回 null 表示不显示天气
const WEATHER_DAYS = 7, WEATHER_HOURLY_MS = 22 * 3600 * 1000, WEATHER_HOURS = 3, CST_MS = 8 * 3600 * 1000;
function weatherPlan(d, now) {
  if (!d || d.deleted || d.endedAt || !locationOf(d.location)) return null;
  if (typeof d.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return null;
  const [y, m, dd] = d.date.split('-').map(Number);
  const hm = typeof d.startTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(d.startTime) ? d.startTime.split(':').map(Number) : null;
  const dayStart = Date.UTC(y, m - 1, dd) - CST_MS; // 活动那天 0 点（北京时间）
  const start = hm ? dayStart + (hm[0] * 60 + hm[1]) * 60000 : dayStart + 24 * 3600 * 1000;
  const today = new Date(now + CST_MS).toISOString().slice(0, 10);
  const todayStart = Date.UTC(...today.split('-').map((x, i) => Number(x) - (i === 1 ? 1 : 0))) - CST_MS;
  if (!(now < start) || dayStart - todayStart >= WEATHER_DAYS * 24 * 3600 * 1000) return null;
  if (hm && start - now <= WEATHER_HOURLY_MS) {
    const hours = [];
    for (let i = 0; i < WEATHER_HOURS; i++) hours.push(new Date(dayStart + CST_MS + (hm[0] + i) * 3600 * 1000).toISOString().slice(0, 13)); // 'YYYY-MM-DDTHH'（北京时间）
    return { kind: 'hourly', date: d.date, hours, night: hm[0] >= 18 };
  }
  return { kind: 'daily', date: d.date, night: !!hm && hm[0] >= 18 };
}

// 常打时间（12-29 用户要求，资料页选填、可多选，存 players.freeAt）：发活动选日期时显示那天有几个人方便，挑人时单独分一组、排在前面。
//   只有本人和管理员看得到（云函数 freeCounts），资料页标题旁写明「仅管理员可见」。前端和云函数同一套
const FREE_TIMES = [{ v: 'wd', t: '工作日晚上' }, { v: 'sat', t: '周六' }, { v: 'sun', t: '周日' }];
const freeTimesOf = (list) => FREE_TIMES.map((x) => x.v).filter((v) => Array.isArray(list) && list.indexOf(v) >= 0);
// 活动日期算哪一段；工作日选了 17 点以前开始的不算晚上、比 today 早的（补记以前的活动），返回 null
function freeSlotOf(date, startTime, today) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  if (!m || (today && date < today)) return null;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
  const v = day === 6 ? 'sat' : day === 0 ? 'sun' : startTime && startTime < '17:00' ? '' : 'wd';
  return FREE_TIMES.find((x) => x.v === v) || null;
}

module.exports = {
  FREE_TIMES, freeTimesOf, freeSlotOf,
  weatherPlan, WEATHER_DAYS,
  TITLE_MAX, REASONS, reasonOf, COURTS, courtOf, locationOf, placeOf, titleOf, publicDraw, publicMatch,
  CATEGORIES, categoryOf, categoryText, capacityOf, waitingOf, signupStatus, LEVELS, levelRangeOf, levelRangeText, levelError,
  TEAM_SEP, cfgOf, formatText, mtbText, teamLabel, membersOf, tsOf, dedupe, indexFor, flipSets, scoreText, resultFor,
  bracketFor, roundRobin, standings, groupsFor, scheduleOf, findFixture, progressOf,
  TEAM_SIZE, isTeam, isRandomPair, soloSignup, unitSize, typeText, TIERS, tierOf, tierText, tierTeams, mixedPairs,
  POOL_TIERS, POOL_TIER_META, TEAM_COMBOS, poolTierOf, normPoolTier, teamComboOf, teamPoolCheck, tierTeamsABC,
  GROUP_LINEUP_KEY, isGroupTieKey,
  SUB_KEYS, isSubKey, tieKeyOf, lineupOf, gamesOf, tieOf, tieText, tiesOf, lineupPending,
  nickError, splitSafeMap, mergeSafeMap,
  isThirdKey, isRedblue, isBoutKey, SIDES, REDBLUE_MIN, BOUT_MAX, BOUT_TIMES, sidesOf, boutsOf, boutOf, boutError, sidesError, redblueError, splitSides, autoBouts, redblueFor, redblueText,
  withdrawalsOf, withdrawStage, outcomeText, impactOf, dayText, slotOf, slotText, MODES, stageText, hasGroups, hasKo, normRule, ruleText, sameRule, koSize, koRounds, stageRules, ruleFor, rulesSummary, koLines, knockoutFor, thirdOn, koSpare, canFillByes, koFill,
};
