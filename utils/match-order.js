// 比赛先后（从 utils/rating.js 拆出来）：utils/db.js 启动时只要排序，不用带上整份水平分算法；其他地方照旧经 R.ordered / R.newestFirst 取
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

module.exports = { ordered, newestFirst, drawStageOrder };
