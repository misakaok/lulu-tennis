// 球员数据（场数、胜率、排名、等级）：都由有效比赛记录实时计算
// 「有效」= db.fetchMatches 返回的记录：活动里改过比分只算最新一条，撤销 / 删除的不算
const R = require('./rating');
const { computeRank } = require('./rules');
const ID = require('./ident');

// 排行榜的「按水平」排序：只按水平高低，再按胜场（排行页也用这个，保证名次一致）。
// 定级中（没打满 R.PROVISIONAL 场）的不排后面、照样有名次，只在界面上标「定级中」（2026-11-25 用户选的）
function rankOrder(list) {
  return list.slice().sort((x, y) => (y.level - x.level) || (y.win - x.win));
}

// map 按统计身份（用户 ID，或 'n:' + 名字，见 utils/ident.js）索引；只有名字时用 stats.keyOf(名字) 换算
//   rank：全体统计身份里的名次（内部用）；boardRank：排行榜上的名次——和排行榜默认榜（生涯 · 全部 · 按水平）一致，
//   只在同意公开展示的账号里排（定级中的也排）；没同意的 / 没有账号的旧名字是 0（shown 为假，界面显示「未公开」）。
//   界面上显示名次一律用 boardRank（球员卡、报名名单、战绩页我的卡片）。
//   profiles（db.profilesOf(players)，按用户 ID）可选：不传时用 players 里的 uid / shown
//   同一组（比赛、球员、资料）数组引用只算一次（见 R.ratingsOf），结果共享、只读
const statsMemo = new WeakMap();
function playerStats(matches, players, profiles) {
  if (!matches || !players) return computeStats(matches, players, profiles);
  const c = statsMemo.get(matches);
  if (c && c.p === players && c.pf === profiles && c.mn === matches.length && c.pn === players.length) return c.r;
  const r = computeStats(matches, players, profiles);
  statsMemo.set(matches, { p: players, pf: profiles, mn: matches.length, pn: players.length, r });
  return r;
}
function computeStats(matches, players, profiles) {
  const ratings = R.ratingsOf(matches || [], players || []);
  const rows = computeRank(matches || [], 'all').map((p) => {
    const r = ratings.players[p.key];
    return Object.assign(p, { level: r ? r.level : R.DEFAULT_LEVEL, provisional: !r || r.provisional });
  });
  const map = {};
  const shownUid = {};
  if (profiles) Object.keys(profiles).forEach((u) => { if (profiles[u] && profiles[u].shown === true) shownUid[u] = 1; });
  else (players || []).forEach((p) => { if (p && p.uid && p.shown === true) shownUid[p.uid] = 1; });
  let n = 0;
  rankOrder(rows).forEach((p, i) => {
    const shown = !!shownUid[p.key];
    map[p.key] = { played: p.played, win: p.win, rate: p.rate, rank: i + 1, boardRank: shown ? ++n : 0, shown, level: p.level, provisional: p.provisional };
  });
  return { map, ratings, total: rows.length, keyOf: ID.keyResolver(players || []) };
}

const GENDER = { m: '男', f: '女' };
const NONE = '暂无';
const HIDDEN = '未公开'; // 没同意公开展示：不上排行榜，也不显示名次

// 报名列表等处展示用：没有数据的显示「暂无」。有用户 ID 时按 ID 找，否则按名字
function display(stats, name, profile, uid) {
  const s = stats.map[stats.keyOf(name, uid)];
  const self = profile && typeof profile.level === 'number' ? profile.level : null;
  return {
    gender: (profile && GENDER[profile.gender]) || NONE,
    played: s && s.played ? `${s.played} 场` : NONE,
    // 报名名单显示「4 胜 1 负」（2026-12-01 用户要求，原来的「场数 N 场 胜率 X%」在窄屏上会折到第二行）
    record: s && s.played ? `${s.win} 胜 ${s.played - s.win} 负` : NONE,
    rank: rankText(s, (n) => `第 ${n} 名`),
    level: s && s.played ? R.fmt(s.level) + (s.provisional ? ' 定级中' : '') : self !== null ? `${R.fmtTier(self)} 自评` : NONE,
  };
}

// 趣味榜单（排行页）：本月活跃（本月完赛场数）、连胜（当前连胜场数）、进步（本月等级涨幅）。
// 都从同一套正式战绩和水平分算，只数正常完赛的比赛；type = 'all' | 'single' | 'double'（进步榜的等级不分单双打）
// month: 'YYYY-MM'。返回 { active, streak, gain }，各自是 { 统计身份: 数值 }
function boards(matches, ratings, type, month) {
  const { isNormal } = require('./rules');
  const { tsOf } = require('./event');
  const active = {}, streak = {}, gain = {};
  (matches || []).filter((m) => isNormal(m) && (type === 'all' || m.type === type))
    .sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')) || tsOf(x) - tsOf(y))
    .forEach((m) => ['a', 'b'].forEach((side) => {
      const keys = m[side + 'Keys'] || [];
      (m[side] || []).forEach((n, i) => {
        const k = keys[i] || n;
        if (String(m.date || '').indexOf(month) === 0) active[k] = (active[k] || 0) + 1;
        streak[k] = m.winner === side ? (streak[k] || 0) + 1 : 0;
      });
    }));
  const ps = (ratings && ratings.players) || {};
  Object.keys(ps).forEach((k) => {
    const hs = (ps[k].history || []).filter((h) => String(h.date || '').indexOf(month) === 0);
    if (hs.length) gain[k] = Math.round(hs.reduce((s, h) => s + h.delta, 0) * 100) / 100;
  });
  return { active, streak, gain };
}

// 冠军榜、送蛋榜、吃蛋榜（排行页）：从正式战绩数，分赛季（matches 先按赛季筛好）、按单双打筛选。
//   冠军 = 活动决赛的胜方（和生涯成就同一个判断，弃权胜也算）；
//   送蛋 / 吃蛋按盘数（和亮点「送蛋」同一个判断），只数正常完赛的比赛。双打两人各记一次
//   抢七按盘数（和亮点「抢七」同一个判断，含决胜盘抢十），两边在场的人各记一次（驴棚，2026-12-17）
//   返回 { champ, bagel, egg, tb }，各自是 { 统计身份: 数值 }
function tally(matches, type) {
  const { isNormal } = require('./rules');
  const { isFinal, teamFinals } = require('./career');
  const H = require('./highlight');
  const champ = {}, bagel = {}, egg = {}, tb = {};
  const add = (o, m, side, v) => { if (v) (m[side] || []).forEach((n, i) => { const k = (m[side + 'Keys'] || [])[i] || n; o[k] = (o[k] || 0) + v; }); };
  (matches || []).filter((m) => type === 'all' || m.type === type).forEach((m) => {
    if (isFinal(m) && (m.winner === 'a' || m.winner === 'b')) add(champ, m, m.winner, 1);
    if (!isNormal(m)) return;
    ['a', 'b'].forEach((side) => { const n = H.bagelSets(m, side); add(bagel, m, side, n); add(egg, m, side === 'a' ? 'b' : 'a', n); });
    const tbn = H.tbSets(m);
    add(tb, m, 'a', tbn); add(tb, m, 'b', tbn);
  });
  if (type === 'all') {
    teamFinals(matches).forEach((tf) => { add(champ, tf, tf.winner, 1); });
  }
  return { champ, bagel, egg, tb };
}

// LULU 农场净额结算（2026-12-17 用户要求）：按 净额 = 送出 - 吃下 抵消。
//   净送 > 0 进送蛋榜（give），净吃 > 0 进吃蛋榜（take），吃送打平不上任何一张榜（避免累计比赛越多蛋越多）
function eggNet(t) {
  const bagel = (t && t.bagel) || {}, egg = (t && t.egg) || {};
  const give = {}, take = {}, seen = {};
  Object.keys(bagel).concat(Object.keys(egg)).forEach((k) => {
    if (seen[k]) return;
    seen[k] = 1;
    const diff = (bagel[k] || 0) - (egg[k] || 0);
    if (diff > 0) give[k] = diff;
    else if (diff < 0) take[k] = -diff;
  });
  return { give, take };
}

// 驴棚（2026-12-17 用户要求）：打到抢七算「磨叽」，每盘得一头驴；送一个蛋（送出的原始盘数，不是净送）抵一头。
//   净驴 = 抢七盘数 - 送出的蛋，> 0 才上驴棚；吃蛋榜、送蛋榜照旧，不受驴影响
function donkeyNet(t) {
  const tb = (t && t.tb) || {}, bagel = (t && t.bagel) || {};
  const out = {};
  Object.keys(tb).forEach((k) => { const n = tb[k] - (bagel[k] || 0); if (n > 0) out[k] = n; });
  return out;
}

// 名字旁边显示性别用：有用户 ID 按 ID 找，否则按名字（同名对应多个账号时不显示）。没填返回 ''
function genderFinder(players) {
  const byUid = {}, byName = {};
  (players || []).forEach((p) => { if (p.uid) byUid[p.uid] = p.gender; if (!p.ambiguous) byName[p.name] = p.gender; });
  return (name, uid) => GENDER[uid ? byUid[uid] : byName[name]] || '';
}

// 名次显示（球员卡、报名名单共用）：没比赛「暂无」、没同意公开「未公开」、其余按 fmt 写名次（定级中的也有名次）
function rankText(s, fmt) {
  if (!s || !s.played) return NONE;
  if (!s.boardRank) return HIDDEN;
  return fmt(s.boardRank);
}

// 黄金搭档榜（双打组合排行）：只数正式正常完赛的双打比赛（含双打活动、四人轮换、遭遇赛双打）。
//   同一对组合无论报名/录分先后顺序，按两位球员的统计身份归一化合并；默认搭档满 PAIR_MIN 场入榜。
//   公开展示过滤由页面按双人 shown 口径处理，这里返回全部达标组合的原始统计
const PAIR_MIN = 3;
function pairRank(matches, minPlayed) {
  const { isNormal } = require('./rules');
  const { tsOf } = require('./event');
  const min = Number.isFinite(minPlayed) && minPlayed > 0 ? minPlayed : PAIR_MIN;
  const map = {};
  const gamesOf = (sets, side) => {
    const opp = side === 'a' ? 'b' : 'a';
    let gf = 0, ga = 0;
    (sets || []).forEach((s) => {
      const x = Number(s[side]), y = Number(s[opp]);
      if (Number.isFinite(x) && Number.isFinite(y)) { gf += x; ga += y; }
    });
    return gf - ga;
  };
  (matches || []).filter(isNormal).forEach((m) => {
    const dStr = String(m.date || '');
    const ts = tsOf(m);
    ['a', 'b'].forEach((side) => {
      const names = m[side] || [];
      if (names.length !== 2 || !names[0] || !names[1]) return;
      const ks = m[side + 'Keys'] || m[side + 'Ids'] || [];
      const u0 = ks[0] || ('n:' + names[0]), u1 = ks[1] || ('n:' + names[1]);
      if (!u0 || !u1 || u0 === u1) return;
      const pA = { key: u0, uid: String(u0).indexOf('n:') === 0 ? '' : u0, name: names[0] };
      const pB = { key: u1, uid: String(u1).indexOf('n:') === 0 ? '' : u1, name: names[1] };
      const [first, second] = String(pA.key) <= String(pB.key) ? [pA, pB] : [pB, pA];
      const pk = first.key + '|' + second.key;
      let r = map[pk];
      if (!r) {
        r = map[pk] = { key: pk, p1: first, p2: second, _d: dStr, _ts: ts, played: 0, win: 0, lose: 0, diff: 0 };
      } else if (dStr > r._d || (dStr === r._d && ts >= r._ts)) {
        // 无论输入正序还是倒序，始终保留较新一场比赛里的最新名字
        r.p1 = first; r.p2 = second; r._d = dStr; r._ts = ts;
      }
      r.played++;
      if (m.winner === side) r.win++; else r.lose++;
      r.diff += gamesOf(m.sets, side);
    });
  });
  return Object.keys(map)
    .map((k) => {
      const r = map[k];
      delete r._d; delete r._ts;
      r.rate = r.played ? Math.round((r.win / r.played) * 100) : 0;
      r.label = `${r.p1.name} / ${r.p2.name}`;
      return r;
    })
    .filter((r) => r.played >= min);
}

module.exports = { rankOrder, playerStats, display, rankText, genderFinder, boards, tally, eggNet, donkeyNet, pairRank, PAIR_MIN, GENDER, NONE, HIDDEN };
