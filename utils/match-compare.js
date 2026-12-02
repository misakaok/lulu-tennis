// 比赛详情「双方数据」（2026-12-02）：比赛等级、胜率、场数、近 5 场胜场的对比条 + 单打交手记录。
// 全部在同一套正式战绩上现算（S.playerStats / R 的水平分），不存数据、不是第二套统计；近 5 场只算正常完赛的比赛（isNormal）。
// matches：正式战绩（共享数组，带 aKeys / bKeys，只读，这里不改它）；players：球员列表；profiles：db.profilesOf(players)
const R = require('./rating');
const S = require('./stats');
const { isNormal } = require('./rules');
const E = require('./event');
const ID = require('./ident');
const { h2hView } = require('./player');

const FORM = 5;     // 「近 5 场胜场」

const byNewest = (x, y) => String(y.date || '').localeCompare(String(x.date || '')) || (E.tsOf(y) - E.tsOf(x));
const keysOf = (m, side) => (m[side] || []).map((n, i) => (m[side + 'Keys'] || [])[i] || ID.NAME_KEY + n);
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

// 双方对比的一行：两边各一根条，按两边较大的值算长度；better 是占优的一方（显示出来一样就不分）
function cmpRow(k, l, a, b, va, vb) {
  const max = Math.max(va, vb);
  const w = (x) => (max > 0 ? Math.round((x / max) * 100) : 0);
  // 显示出来一样（比如水平分 2.53 和 2.47 都显示 2.5）：两根条一样长、不分高低
  if (a === b) return { k, l, a, b, wa: w(max), wb: w(max), better: '' };
  return { k, l, a, b, wa: w(va), wb: w(vb), better: va > vb ? 'a' : vb > va ? 'b' : '' };
}

// 每个统计身份最近 FORM 场正常完赛里赢了几场
function formOf(normal, keys) {
  const out = {};
  keys.forEach((k) => { out[k] = { n: 0, win: 0 }; });
  for (const m of normal) {
    ['a', 'b'].forEach((side) => keysOf(m, side).forEach((k) => {
      const f = out[k];
      if (!f || f.n >= FORM) return;
      f.n++;
      if (m.winner === side) f.win++;
    }));
    if (keys.every((k) => out[k].n >= FORM)) break;
  }
  return out;
}

// 正常完赛、按新到旧排好的列表：同一份正式战绩（共享数组）只排一次（比赛详情先用本机战绩画、云端读完再画，不用每次都排全部比赛）；长度变了重算
const normalMemo = new WeakMap();
function normalOf(matches) {
  const arr = matches || [];
  const hit = normalMemo.get(arr);
  if (hit && hit.len === arr.length) return hit.v;
  const v = arr.filter((m) => isNormal(m) && (m.sets || []).length && (m.winner === 'a' || m.winner === 'b')).sort(byNewest);
  normalMemo.set(arr, { len: arr.length, v });
  return v;
}

/**
 * 双方数据：
 *   rows：比赛等级、胜率、场数、近 5 场胜场（每个人的生涯数据，双打取两人平均；占优的一方 better）
 *   h2h：单打两人的交手记录（只算正常完赛，这一场正常完赛时也算在里面）；first 为真表示这一场就是两人唯一的一次
 * m 要带 aKeys / bKeys（正式战绩里的那一条）；normal 可以传排好序的正常完赛列表（不传就自己算）
 */
function compareOf(matches, players, profiles, m, normal) {
  normal = normal || normalOf(matches);
  const st = S.playerStats(matches, players, profiles);
  const ka = keysOf(m, 'a'), kb = keysOf(m, 'b');
  const form = formOf(normal, ka.concat(kb));
  const stat = (keys, f) => avg(keys.map((k) => f(st.map[k] || { played: 0, win: 0, rate: 0, level: R.DEFAULT_LEVEL }, k)));
  const lvA = stat(ka, (s) => s.level), lvB = stat(kb, (s) => s.level);
  const rtA = stat(ka, (s) => s.rate), rtB = stat(kb, (s) => s.rate);
  const plA = stat(ka, (s) => s.played), plB = stat(kb, (s) => s.played);
  const fmA = stat(ka, (s, k) => form[k].win), fmB = stat(kb, (s, k) => form[k].win);
  const num = (x) => String(Math.round(x * 10) / 10);
  const rows = [
    cmpRow('lv', '比赛等级', R.fmt(lvA), R.fmt(lvB), lvA, lvB),
    cmpRow('rate', '胜率', Math.round(rtA) + '%', Math.round(rtB) + '%', rtA, rtB),
    cmpRow('played', '场数', num(plA), num(plB), plA, plB),
    cmpRow('form', `近 ${FORM} 场胜场`, num(fmA), num(fmB), fmA, fmB),
  ];
  let h2h = null;
  if (ka.length === 1 && kb.length === 1) {
    const h = h2hView(matches, ka[0], m.a[0], kb[0], m.b[0]);
    // 交手次数只算正常完赛的；这一场是弃权 / 中途退赛时不在里面，以前正常打过 1 次也不是「第一次交手」
    const first = isNormal(m) && h && h.played === 1;
    if (h && h.played) h2h = { played: h.played, win: h.win, lose: h.lose, first, text: first ? '两人第一次交手' : `两人交手 ${h.played} 次 · ${m.a[0]} ${h.win} 胜 ${h.lose} 负` };
  }
  return { st, rows, h2h };
}

module.exports = { compareOf, FORM };
