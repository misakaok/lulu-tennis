// 活动详情「本场之最」（2026-12-08 用户要的趣味内容，大家都看得到）：活动打完后，从这个活动的正式战绩里挑几项之最。
//   全部实时算，不存库；只看正常完赛的比赛（isNormal），送蛋、逆转、抢七、爆冷和亮点标签 / 生涯徽章用同一组判断（utils/highlight.js）。
//   按「一方」统计：单打是人，双打是这一队（四人轮转每轮搭档不同，就按每一对算）；按统计身份（aKeys / bKeys，见 utils/ident.js）累计，
//   不按名字（同名的两个账号不会被算成一个人），展示时写名字。并列的都写上，超过两位写「等 N 位」。
//   每项一句固定的调侃，送蛋 / 吃蛋配排行页的表情蛋（档位和吃蛋榜、送蛋榜一样）。只在小程序端用，不进云函数。
const { isNormal } = require('./rules');
const H = require('./highlight');
const R = require('./rating');

const other = (s) => (s === 'a' ? 'b' : 'a');
const EF = require('./egg-face');

const sideName = (m, s) => (m[s] || []).join(' / ');
// 这一方的统计身份：有账号按用户 ID，没有的按名字（和排行、战绩同一套），双打是两人身份拼起来
const sideKey = (m, s) => (m[s] || []).map((n, i) => (m[s + 'Keys'] || [])[i] || n).join('|');

/** 并列的名字：两位以内全写，再多写前两位「等 N 位」 */
function whoOf(names) {
  return names.length > 2 ? `${names.slice(0, 2).join('、')} 等 ${names.length} 位` : names.join('、');
}

/** 按一方累计 count(m, side)，取最多的（至少 1）；返回 { n, who } 或 null */
function topBy(list, count) {
  const sum = {}, name = {}, order = [];
  list.forEach((m) => ['a', 'b'].forEach((s) => {
    const n = count(m, s);
    if (!n) return;
    const k = sideKey(m, s);
    if (!(k in sum)) { sum[k] = 0; name[k] = sideName(m, s); order.push(k); }
    sum[k] += n;
  }));
  const max = Math.max.apply(null, [0].concat(order.map((k) => sum[k])));
  if (max < 1) return null;
  return { n: max, who: whoOf(order.filter((k) => sum[k] === max).map((k) => name[k])) };
}

// 最长一场的调侃按局数换：短盘活动打 8 局也是「最长」，不说「腿还在吗」那么夸张
const longLine = (g) => (g >= 20 ? '腿还在吗' : g >= 13 ? '来回拉锯最久的一场' : '打得最久的一场');
const gamesOf = (m) => (m.sets || []).reduce((t, s) => t + (Number(s.a) || 0) + (Number(s.b) || 0), 0);

/**
 * matches: 这个活动的正式战绩（带 aKeys / bKeys）；ratings: R.ratingsOf 的结果（取赛前等级 pre，算爆冷）。
 * 返回 [{ k, title, n, unit, who, line, face }]，没有可写的返回 []。
 * n 是大数字（爆冷是胜方赛前等级），unit 跟在后面；face 是 utils/egg-face.js 的键（只有送蛋、吃蛋有）
 */
function bestOf(matches, ratings) {
  const list = (matches || []).filter((m) => isNormal(m) && (m.winner === 'a' || m.winner === 'b') && (m.sets || []).length).sort(H.byTime);
  if (!list.length) return [];
  const pre = (ratings && ratings.pre) || {};
  const out = [];

  // 最大冷门：赛前等级差最大的爆冷（同样大的取先打的那场）
  let up = null;
  list.forEach((m) => {
    const w = m.winner, p = pre[m._id];
    if (!H.upsetBy(m, w, pre)) return;
    const gap = p[other(w)] - p[w];
    if (!up || gap > up.gap + 1e-9) up = { gap, m, w: p[w], l: p[other(w)] };
  });
  if (up) out.push({ k: 'upset', title: '最大冷门', n: R.fmt(up.w), unit: `胜 ${R.fmt(up.l)}`, who: sideName(up.m, up.m.winner), line: '等级只是参考' });

  // 最长一场：总局数最多（只打了一场的活动不写）
  if (list.length > 1) {
    let long = null;
    list.forEach((m) => { const g = gamesOf(m); if (!long || g > long.g) long = { g, m }; });
    if (long && long.g > 0) out.push({ k: 'long', title: '最长一场', n: String(long.g), unit: '局', who: `${sideName(long.m, 'a')} 对 ${sideName(long.m, 'b')}`, line: longLine(long.g) });
  }

  const give = topBy(list, (m, s) => H.bagelSets(m, s));
  if (give) out.push({ k: 'give', title: '送蛋王', n: String(give.n), unit: '个蛋', who: give.who, line: '对手一局没拿到', face: EF.faceFor('give', give.n) });
  const take = topBy(list, (m, s) => H.bagelSets(m, other(s)));
  if (take) out.push({ k: 'take', title: '吃蛋王', n: String(take.n), unit: '个蛋', who: take.who, line: '吃饱了，下次再来', face: EF.faceFor('take', take.n) });
  const back = topBy(list, (m, s) => (H.comebackBy(m, s) ? 1 : 0));
  if (back) out.push({ k: 'comeback', title: '逆转王', n: String(back.n), unit: '场逆转', who: back.who, line: '先丢一盘也不慌' });
  const tb = topBy(list, H.tb7Wins);
  if (tb) out.push({ k: 'tb', title: '大心脏', n: String(tb.n), unit: '盘抢七赢下', who: tb.who, line: '关键分从不手软' });
  return out;
}

module.exports = { bestOf, whoOf, longLine };
