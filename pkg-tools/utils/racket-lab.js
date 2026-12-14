// 个人装备实验室纯计算模块（100% 本人私有数据，纯前端算力，无写库、无分享）：
//   1. crossAnalyze：球拍 / 球线 × 实战战绩交叉分析（按拍胜率对比、穿线 0～8h vs 8h+ 衰减对比、常用球线寿命与胜率）
//   2. compareRackets：双拍参数与贴铅片配重并排对比（内置主流型号空拍参数参考库，挥重要实测）
//   3. recommendTension：按气温、球线材质、打法倾向与手臂敏感度估算穿线磅数（经验参考，不是标准）
const K = require('../../utils/racket');
const { isNormal } = require('../../utils/rules');
const { tsOf } = require('../../utils/event');

const FRESH_HOURS = 8; // 球线新鲜期分界（小时）：0～8h vs 8h+
const MIN_N = 5;       // 两边各满 5 场才写对比的话；不够只列数字（2026-12-05：两三场就下结论站不住，胜负和对手关系更大）
const MIN_RECIPE = 3;  // 穿线配方满 3 场才标「顺手」

// 从穿线记录提取代表磅数（有横竖线取均值，否则取竖线），用于磅数区间归档
function tensionNumOf(log) {
  const m = Number(log && log.mains);
  const c = Number(log && log.crosses);
  if (m > 0 && c > 0) return Math.round(((m + c) / 2) * 10) / 10;
  return m > 0 ? m : (c > 0 ? c : 0);
}
function tensionBandOf(t) {
  if (!t || t <= 0) return '';
  if (t < 48) return 'low';
  if (t <= 51.5) return 'mid';
  return 'high';
}

// 常见系列的空拍（未穿线）参考参数：按各系列一款主流型号（ref）的厂商公布参数，只作默认初值，用户按自己实测改。
//   同一系列不同型号差别大（如 Blade 98 / 104），所以页面上写明「按哪一款」；拿不准的系列不列（2026-12-05 核对：
//   去掉挥重，厂商空拍挥重和穿线后实测挥重口径不一，混着比会误导；Burn 100 改回 16×19，18×16 是 Burn 100S）。
//   没列的系列用通用值，对比里会提示按实测修改
const RACKET_SPECS = {
  'wilson|Pro Staff': { ref: 'Pro Staff 97', weight: 315, balance: 310, head: 97, pattern: '16×19' },
  'wilson|Blade': { ref: 'Blade 98 16×19', weight: 305, balance: 320, head: 98, pattern: '16×19' },
  'wilson|Clash': { ref: 'Clash 100', weight: 295, balance: 310, head: 100, pattern: '16×19' },
  'wilson|Ultra': { ref: 'Ultra 100', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'wilson|Burn': { ref: 'Burn 100', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'head|Speed': { ref: 'Speed MP', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'head|Radical': { ref: 'Radical MP', weight: 300, balance: 320, head: 98, pattern: '16×19' },
  'head|Extreme': { ref: 'Extreme MP', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'babolat|Pure Aero': { ref: 'Pure Aero', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'babolat|Pure Drive': { ref: 'Pure Drive', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'babolat|Pure Strike': { ref: 'Pure Strike 98 16×19', weight: 305, balance: 320, head: 98, pattern: '16×19' },
  'yonex|EZONE': { ref: 'EZONE 100', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'yonex|VCORE': { ref: 'VCORE 100', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'yonex|Percept': { ref: 'Percept 97', weight: 310, balance: 310, head: 97, pattern: '16×19' },
  'tecnifibre|TFight': { ref: 'TFight 300', weight: 300, balance: 320, head: 98, pattern: '16×19' },
  'dunlop|CX': { ref: 'CX 200', weight: 305, balance: 315, head: 98, pattern: '16×19' },
  'dunlop|SX': { ref: 'SX 300', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  'dunlop|FX': { ref: 'FX 500', weight: 300, balance: 320, head: 100, pattern: '16×19' },
};
const GENERIC = { weight: 300, balance: 320, head: 100, pattern: '16×19' }; // 没有参考数据的系列：通用值，提示按实测改

const COMPARE_PRESETS = [
  { id: 'blade98', label: 'Blade 98 16×19', brand: 'wilson', model: 'Blade', weight: 305, balance: 320, head: 98, pattern: '16×19' },
  { id: 'speedmp', label: 'Speed MP', brand: 'head', model: 'Speed', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  { id: 'pureaero', label: 'Pure Aero', brand: 'babolat', model: 'Pure Aero', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  { id: 'ezone100', label: 'EZONE 100', brand: 'yonex', model: 'EZONE', weight: 300, balance: 320, head: 100, pattern: '16×19' },
  { id: 'prostaff', label: 'Pro Staff 97', brand: 'wilson', model: 'Pro Staff', weight: 315, balance: 310, head: 97, pattern: '16×19' },
  { id: 'clash100', label: 'Clash 100', brand: 'wilson', model: 'Clash', weight: 295, balance: 310, head: 100, pattern: '16×19' },
];

const HEAD_OPTS = [95, 97, 98, 99, 100, 102, 105];
const PATTERN_OPTS = ['16×19', '16×20', '18×20', '16×18'];

// 穿线磅数参考（2026-12-05 核对）：没有公认的公式，下面是常见经验（天冷球硬、球速慢，常见做法是降一两磅；天热反之），
//   加减的磅数只是经验值。页面写明「经验参考」，以球拍上标的磅数范围为准、按手感微调
const TEMP_OPTS = [
  { id: 'cold', label: '严寒 <10°C', delta: -2.5, tip: '天冷球偏硬、飞得慢，常见做法是降两三磅' },
  { id: 'cool', label: '偏凉 10~18°C', delta: -1.0, tip: '偏凉时常见做法是降 1 磅左右' },
  { id: 'mild', label: '舒适 18~26°C', delta: 0, tip: '常温按自己平时的磅数穿就行' },
  { id: 'warm', label: '炎热 26~32°C', delta: 1.0, tip: '天热球飞得快，常见做法是加 1 磅左右' },
  { id: 'hot', label: '酷暑 >32°C', delta: 2.0, tip: '很热时常见做法是加两磅左右；高温下球线掉磅也更快' },
];
const MAT_OPTS = [
  { id: 'poly', label: '聚酯单丝', base: 48, crossDiff: -2, life: '聚酯线一般比软线低几磅穿；常见建议打十几个小时就换，免得线变僵' },
  { id: 'hybrid', label: '子母混穿', base: 51, crossDiff: 2, life: '常见是竖线聚酯、横线软线；横竖差几磅各人习惯不同，按手感试' },
  { id: 'multi', label: '仿羊肠多丝', base: 53, crossDiff: 0, life: '多丝线弹性好、对手臂友好，起毛明显后手感会变' },
  { id: 'syngut', label: '尼龙合成线', base: 52, crossDiff: 0, life: '尼龙线手感均衡、便宜，适合日常练习' },
];
const STYLE_OPTS = [
  { id: 'control', label: '控球稳健', delta: 1.5 },
  { id: 'balance', label: '均衡全能', delta: 0 },
  { id: 'power', label: '借力轻松', delta: -1.5 },
];
const ARM_OPTS = [
  { id: 'normal', label: '手臂正常', delta: 0 },
  { id: 'sensitive', label: '易酸痛护手', delta: -2.0 },
];

// 球拍的参考参数：有参考数据的带 ref（按哪一款），没有的用通用值、generic 为真；都不带挥重（要实测）
function specOfRacket(r) {
  const sp = r ? RACKET_SPECS[`${r.brand || ''}|${r.model || ''}`] : null;
  return sp ? Object.assign({ generic: false }, sp) : Object.assign({ generic: true, ref: '' }, GENERIC);
}

function sideOfMatch(m, uid) {
  if (!m || !uid) return '';
  if ((m.aKeys || []).indexOf(uid) >= 0 || (m.aIds || []).indexOf(uid) >= 0) return 'a';
  if ((m.bKeys || []).indexOf(uid) >= 0 || (m.bIds || []).indexOf(uid) >= 0) return 'b';
  return '';
}

function pct(w, t) { return t ? Math.round((w / t) * 100) : 0; }
const r1 = (n) => Math.round(n * 10) / 10;

/* =========================================================================
 * 1. 「球拍 / 球线 × 实战战绩」交叉分析（按输入引用做单槽缓存，返回只读）
 * ========================================================================= */
let crossMemo = null;
function crossAnalyze(rackets, logs, matches, uid, todayStr) {
  const rn = rackets ? rackets.length : 0;
  const ln = logs ? logs.length : 0;
  const mn = matches ? matches.length : 0;
  if (crossMemo
    && crossMemo.rackets === rackets && crossMemo.logs === logs && crossMemo.matches === matches
    && crossMemo.uid === uid && crossMemo.todayStr === todayStr
    && crossMemo.rn === rn && crossMemo.ln === ln && crossMemo.mn === mn) {
    return crossMemo.res;
  }
  const res = computeCrossAnalyze(rackets, logs, matches, uid, todayStr);
  crossMemo = { rackets, logs, matches, uid, todayStr, rn, ln, mn, res };
  return res;
}

function computeCrossAnalyze(rackets, logs, matches, uid, todayStr) {
  const rkList = (rackets || []).slice().sort((a, b) => (a.status === 'retired') - (b.status === 'retired') || (a.no || 0) - (b.no || 0));
  const rkById = Object.create(null);
  rkList.forEach((r) => { rkById[r.id] = r; });
  const allLogs = (logs || []).filter((l) => l && rkById[l.racketId]);
  const playLogs = allLogs.filter((l) => l.kind === 'play');
  const strLogs = allLogs.filter((l) => l.kind === 'string');

  // 按日期索引每天每支拍的打球分钟数
  const playByDate = Object.create(null);
  playLogs.forEach((l) => {
    if (!l.date) return;
    const d = playByDate[l.date] || (playByDate[l.date] = {});
    d[l.racketId] = (d[l.racketId] || 0) + (Number(l.minutes) || 0);
  });

  // 按球拍升序排列穿线记录，方便按任意比赛日期定位当时球线及已打小时数
  const strsByRk = Object.create(null);
  const playsByRk = Object.create(null);
  rkList.forEach((r) => {
    strsByRk[r.id] = strLogs
      .filter((l) => l.racketId === r.id)
      .sort((x, y) => String(x.date).localeCompare(String(y.date)) || (x.createdAt || 0) - (y.createdAt || 0));
    playsByRk[r.id] = playLogs
      .filter((l) => l.racketId === r.id)
      .sort((x, y) => String(x.date).localeCompare(String(y.date)) || (x.createdAt || 0) - (y.createdAt || 0));
  });

  const activeRackets = rkList.filter((r) => r.status !== 'retired');
  const singleActive = activeRackets.length === 1 ? activeRackets[0].id : '';

  // 给本人每一场正常完赛正式比赛匹配球拍 & 球线状态
  const myMatches = (matches || [])
    .filter((m) => isNormal(m) && sideOfMatch(m, uid))
    .slice()
    .sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')) || tsOf(x) - tsOf(y));

  const rkStat = Object.create(null);
  rkList.forEach((r) => {
    const sum = K.summary(r, allLogs, todayStr);
    rkStat[r.id] = {
      id: r.id, no: r.no, brand: r.brand, model: r.model,
      title: K.racketTitle(r), name: K.racketName(r),
      retired: r.status === 'retired',
      played: 0, win: 0, lose: 0,
      singleP: 0, singleW: 0, doubleP: 0, doubleW: 0,
      gamesW: 0, gamesL: 0,
      playMin: (playsByRk[r.id] || []).reduce((s, p) => s + (p.minutes || 0), 0),
      stringCount: sum.stringCount,
      lastString: sum.lastString ? `${sum.lastString.text} · ${sum.lastString.tension}` : '暂无穿线',
    };
  });

  const fresh = { played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0 };
  const worn = { played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0 };

  const stringPerf = Object.create(null);
  const ensureStr = (name) => stringPerf[name] || (stringPerf[name] = {
    name, count: 0, broken: 0, dayGaps: [], minGaps: [], played: 0, win: 0, lose: 0,
  });

  // 穿线配方（球线 + 磅数）与单条穿线记录在位实战
  const recipePerf = Object.create(null);
  const recipeKeyOf = (log) => `${K.stringText(log)}|${K.tensionText(log) || ''}`;
  const ensureRecipe = (log) => {
    const k = recipeKeyOf(log);
    if (!recipePerf[k]) {
      recipePerf[k] = {
        key: k,
        string: K.stringText(log),
        tension: K.tensionText(log) || '',
        tensionNum: tensionNumOf(log),
        count: 0, broken: 0, dayGaps: [], minGaps: [],
        feels: [], rackets: Object.create(null),
        played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0,
      };
    }
    return recipePerf[k];
  };
  const logPerf = Object.create(null);
  const ensureLog = (id) => logPerf[id] || (logPerf[id] = { played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0 });
  const bandPerf = {
    low: { k: 'low', label: '<48 磅', sub: '偏低磅', played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0 },
    mid: { k: 'mid', label: '48～51.5 磅', sub: '常用中磅', played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0 },
    high: { k: 'high', label: '52 磅+', sub: '偏高磅', played: 0, win: 0, lose: 0, gamesW: 0, gamesL: 0 },
  };

  // 先统计每种球线、每套配方的穿线次数、断线、手感与寿命
  rkList.forEach((r) => {
    const strs = strsByRk[r.id] || [];
    const pls = playsByRk[r.id] || [];
    const rkTag = `${K.racketTitle(r)} ${K.racketName(r)}`.trim();
    strs.forEach((s, idx) => {
      const sn = K.stringText(s);
      const st = ensureStr(sn);
      const rc = ensureRecipe(s);
      st.count++;
      rc.count++;
      rc.rackets[rkTag] = (rc.rackets[rkTag] || 0) + 1;
      if (s.feel > 0) rc.feels.push(s.feel);
      if ((s.tags || []).indexOf('断线了') >= 0) { st.broken++; rc.broken++; }
      if (idx + 1 < strs.length) {
        const nextDate = strs[idx + 1].date;
        const d = K.daysBetween(s.date, nextDate);
        if (d > 0) { st.dayGaps.push(d); rc.dayGaps.push(d); }
        const mins = pls.filter((p) => p.date >= s.date && p.date < nextDate).reduce((acc, p) => acc + (p.minutes || 0), 0);
        if (mins > 0) { st.minGaps.push(mins); rc.minGaps.push(mins); }
      }
    });
  });

  let linkedMatches = 0;
  let directLinked = 0;

  myMatches.forEach((m) => {
    const side = sideOfMatch(m, uid);
    const won = m.winner === side;
    const isDbl = m.type === 'double' || ((m.a || []).length > 1);
    let gw = 0, gl = 0;
    (m.sets || []).forEach((s) => {
      const sa = Number(s.a) || 0, sb = Number(s.b) || 0;
      gw += side === 'a' ? sa : sb;
      gl += side === 'a' ? sb : sa;
    });

    // 1) 优先用比赛当天的球拍打球记录匹配；2) 仅有 1 支在用拍且无其他拍记录时归到该主力拍
    let rid = '';
    const dayMap = m.date ? playByDate[m.date] : null;
    if (dayMap) {
      const ids = Object.keys(dayMap).sort((x, y) => dayMap[y] - dayMap[x] || (rkById[x].no || 0) - (rkById[y].no || 0));
      if (ids.length) { rid = ids[0]; directLinked++; }
    } else if (singleActive) {
      const bought = rkById[singleActive].bought || '';
      if (!bought || !m.date || m.date >= bought) rid = singleActive;
    }
    if (!rid || !rkStat[rid]) return;

    linkedMatches++;
    const rs = rkStat[rid];
    rs.played++;
    if (won) rs.win++; else rs.lose++;
    rs.gamesW += gw; rs.gamesL += gl;
    if (isDbl) { rs.doubleP++; if (won) rs.doubleW++; }
    else { rs.singleP++; if (won) rs.singleW++; }

    // 查找这场比赛当天该球拍最近一次穿线，并累计该线在比赛日前（含当日）的打球小时数
    const strs = strsByRk[rid] || [];
    let curStr = null;
    for (let i = strs.length - 1; i >= 0; i--) {
      if (!m.date || strs[i].date <= m.date) { curStr = strs[i]; break; }
    }
    if (curStr) {
      const sn = K.stringText(curStr);
      const sp = ensureStr(sn);
      sp.played++;
      if (won) sp.win++; else sp.lose++;

      // 穿线配方（球线 + 磅数）实战累加
      const rc = ensureRecipe(curStr);
      rc.played++;
      if (won) rc.win++; else rc.lose++;
      rc.gamesW += gw; rc.gamesL += gl;

      // 单盘穿线记录在位实战累加
      if (curStr.id) {
        const lp = ensureLog(curStr.id);
        lp.played++;
        if (won) lp.win++; else lp.lose++;
        lp.gamesW += gw; lp.gamesL += gl;
      }

      // 磅数区间实战累加
      const bk = tensionBandOf(tensionNumOf(curStr));
      if (bk && bandPerf[bk]) {
        const bd = bandPerf[bk];
        bd.played++;
        if (won) bd.win++; else bd.lose++;
        bd.gamesW += gw; bd.gamesL += gl;
      }

      const minsBefore = (playsByRk[rid] || [])
        .filter((p) => p.date >= curStr.date && (!m.date || p.date <= m.date))
        .reduce((acc, p) => acc + (p.minutes || 0), 0);
      if (minsBefore > 0) {
        const hrs = minsBefore / 60;
        const bucket = hrs <= FRESH_HOURS ? fresh : worn;
        bucket.played++;
        if (won) bucket.win++; else bucket.lose++;
        bucket.gamesW += gw; bucket.gamesL += gl;
      }
    }
  });

  const racketRows = rkList.map((r) => {
    const x = rkStat[r.id];
    const gTot = x.gamesW + x.gamesL;
    return {
      id: x.id, title: x.title, name: x.name, brand: x.brand, model: x.model, look: K.lookOf(r, allLogs), retired: x.retired,
      played: x.played, win: x.win, lose: x.lose,
      rate: pct(x.win, x.played),
      rateText: x.played ? `${pct(x.win, x.played)}%` : '—',
      gameShare: gTot ? `${Math.round((x.gamesW / gTot) * 100)}%` : '—',
      singleText: x.singleP ? `单 ${x.singleW}胜${x.singleP - x.singleW}负` : '',
      doubleText: x.doubleP ? `双 ${x.doubleW}胜${x.doubleP - x.doubleW}负` : '',
      playHours: x.playMin > 0 ? `${K.hoursText(x.playMin)}h` : '0h',
      lastString: x.lastString,
    };
  }).sort((a, b) => b.played - a.played || b.rate - a.rate || (a.retired - b.retired));

  const formatBucket = (b, label) => {
    const gTot = b.gamesW + b.gamesL;
    return {
      label,
      played: b.played,
      win: b.win,
      lose: b.lose,
      rate: pct(b.win, b.played),
      rateText: b.played ? `${pct(b.win, b.played)}%` : '—',
      gameShare: gTot ? `${Math.round((b.gamesW / gTot) * 100)}%` : '—',
    };
  };
  const freshView = formatBucket(fresh, `0～${FRESH_HOURS}h 新鲜期`);
  const wornView = formatBucket(worn, `${FRESH_HOURS}h+ 衰减期`);

  // 只陈述数字，不下因果结论（胜负和对手、状态关系更大）；两边各满 MIN_N 场才比较
  let decayNote = ''; // 还没有带线龄的比赛：不写说明（2026-12-07 去掉「录完比赛顺手记球拍时长后…」那句引导）
  if (fresh.played >= MIN_N && worn.played >= MIN_N) {
    const diff = freshView.rate - wornView.rate;
    decayNote = Math.abs(diff) < 8
      ? `穿线 ${FRESH_HOURS}h 内和 ${FRESH_HOURS}h 后胜率接近（${freshView.rateText} / ${wornView.rateText}）`
      : `穿线 ${FRESH_HOURS}h 内胜率 ${freshView.rateText}，${FRESH_HOURS}h 后 ${wornView.rateText}`;
  } else if (fresh.played > 0 || worn.played > 0) {
    decayNote = `已关联 ${fresh.played + worn.played} 场带线龄的比赛（${fresh.played} / ${worn.played}），两边各满 ${MIN_N} 场再对比`;
  }

  const stringRows = Object.keys(stringPerf).map((k) => {
    const s = stringPerf[k];
    const avgDays = s.dayGaps.length ? Math.round(s.dayGaps.reduce((a, b) => a + b, 0) / s.dayGaps.length) : null;
    const avgHrs = s.minGaps.length ? K.hoursText(Math.round(s.minGaps.reduce((a, b) => a + b, 0) / s.minGaps.length)) : '';
    return {
      name: s.name,
      count: s.count,
      broken: s.broken,
      played: s.played,
      win: s.win,
      lose: s.lose,
      rate: pct(s.win, s.played),
      rateText: s.played ? `${pct(s.win, s.played)}%` : '—',
      lifeText: avgHrs ? `均打 ${avgHrs}h` : (avgDays !== null ? `均换 ${avgDays} 天` : ''), // 算不出寿命就不写（前面已有「穿线 N 次」，不再重复）
      avgDaysText: avgDays !== null ? `${avgDays} 天` : '—',
    };
  }).sort((a, b) => b.played - a.played || b.count - a.count);

  // 穿线配方排行（球线 + 磅数）
  const recipeRows = Object.keys(recipePerf).map((k) => {
    const s = recipePerf[k];
    const gTot = s.gamesW + s.gamesL;
    const avgDays = s.dayGaps.length ? Math.round(s.dayGaps.reduce((a, b) => a + b, 0) / s.dayGaps.length) : null;
    const avgHrs = s.minGaps.length ? K.hoursText(Math.round(s.minGaps.reduce((a, b) => a + b, 0) / s.minGaps.length)) : '';
    const avgFeel = s.feels.length ? r1(s.feels.reduce((a, b) => a + b, 0) / s.feels.length) : 0;
    const rkNames = Object.keys(s.rackets).sort((a, b) => s.rackets[b] - s.rackets[a]);
    const mainRacket = rkNames.length === 1 ? rkNames[0] : (rkNames.length > 1 ? `${rkNames[0]} 等 ${rkNames.length} 支拍` : '');
    const rate = pct(s.win, s.played);
    return {
      key: s.key,
      string: s.string,
      tension: s.tension,
      count: s.count,
      broken: s.broken,
      played: s.played,
      win: s.win,
      lose: s.lose,
      rate,
      rateText: s.played ? `${rate}%` : '—',
      gameShare: gTot ? `${Math.round((s.gamesW / gTot) * 100)}%` : '—',
      diff: s.gamesW - s.gamesL,
      feelText: avgFeel ? `${avgFeel}★` : '',
      lifeText: avgHrs ? `均打 ${avgHrs}h` : (avgDays !== null ? `均换 ${avgDays} 天` : ''),
      racketText: mainRacket,
      best: false,
    };
  }).sort((a, b) => b.played - a.played || b.rate - a.rate || b.count - a.count);

  // 至少有 2 套配方打过实战时，为满 MIN_RECIPE 场且胜率最高的配方标「实战顺手」
  const playedRecipes = recipeRows.filter((x) => x.played > 0);
  if (playedRecipes.length >= 2) {
    const cands = recipeRows.filter((x) => x.played >= MIN_RECIPE)
      .slice()
      .sort((a, b) => b.rate - a.rate || b.win - a.win || b.diff - a.diff);
    if (cands.length) cands[0].best = true;
  }

  // 磅数区间对比（至少 2 个区间有实战记录才展示）
  const tensionBands = ['low', 'mid', 'high'].map((k) => {
    const b = bandPerf[k];
    const gTot = b.gamesW + b.gamesL;
    const rate = pct(b.win, b.played);
    return {
      k: b.k, label: b.label, sub: b.sub,
      played: b.played, win: b.win, lose: b.lose,
      rate, rateText: b.played ? `${rate}%` : '—',
      gameShare: gTot ? `${Math.round((b.gamesW / gTot) * 100)}%` : '—',
      best: false,
    };
  });
  const activeBands = tensionBands.filter((b) => b.played > 0);
  const hasTensionCompare = activeBands.length >= 2;
  if (hasTensionCompare) {
    const topBand = activeBands.filter((b) => b.played >= MIN_RECIPE).slice().sort((a, b) => b.rate - a.rate || b.win - a.win)[0];
    if (topBand) topBand.best = true;
  }

  // 单条穿线记录在位实战摘要映射（给球拍详情时间线复用）
  const logStats = Object.create(null);
  Object.keys(logPerf).forEach((id) => {
    const x = logPerf[id];
    const rate = pct(x.win, x.played);
    const diff = x.gamesW - x.gamesL;
    const gTot = x.gamesW + x.gamesL;
    logStats[id] = {
      played: x.played,
      win: x.win,
      lose: x.lose,
      rate,
      rateText: `${rate}%`,
      gameShare: gTot ? `${Math.round((x.gamesW / gTot) * 100)}%` : '',
      diff,
      good: x.played >= 2 && rate >= 60,
      text: `实战 ${x.played} 场 · ${x.win} 胜 ${x.lose} 负（${rate}%）`,
    };
  });

  return {
    totalMyMatches: myMatches.length,
    linkedMatches,
    directLinked,
    freshHours: FRESH_HOURS,
    racketRows,
    fresh: freshView,
    worn: wornView,
    decayNote,
    stringRows,
    recipeRows,
    showStringSummary: stringRows.length > 0 && stringRows.length < recipeRows.length,
    tensionBands,
    hasTensionCompare,
    logStats,
  };
}

// 供单支球拍详情页使用：返回该支球拍每条穿线记录在位期间的实战战绩，以及最新一盘线的实战摘要
function stringLogStats(rackets, logs, matches, uid, racketId, todayStr) {
  if (!racketId || !uid || !(matches && matches.length)) return { byId: {}, current: null };
  const res = crossAnalyze(rackets, logs, matches, uid, todayStr);
  const byId = res.logStats || {};
  const strs = (logs || [])
    .filter((l) => l && l.racketId === racketId && l.kind === 'string')
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0));
  const latest = strs[0];
  const current = latest && latest.id && byId[latest.id] ? byId[latest.id] : null;
  return { byId, current };
}

/* =========================================================================
 * 2. 双拍参数与配重并排对比
 * ========================================================================= */
function evalSide(cfg) {
  const x = cfg || {};
  const tuned = K.tuneRacket({
    weight: x.weight || 300,
    balance: x.balance || 320,
    top: x.top || 0,
    side: x.side || 0,
    throat: x.throat || 0,
    handle: x.handle || 0,
  });
  // 挥重只认用户填的实测值（加上铅片带来的增量）；没填就只显示铅片的增量，不拿通用值冒充
  const hasSw = Number(x.sw) > 200;
  const estSw = hasSw ? r1(Number(x.sw) + tuned.swDelta) : null;
  const head = Number(x.head) || 100;
  const pattern = x.pattern || '16×19';
  return {
    name: x.name || '球拍',
    ref: x.ref || '',
    brand: x.brand || 'other',
    model: x.model || '',
    weight: tuned.newWeight,
    balance: tuned.newBalance,
    balTag: tuned.balTag,
    added: tuned.added,
    sw: estSw,
    swDelta: tuned.swDelta,
    generic: !!x.generic,
    head,
    pattern,
    stringInfo: x.stringInfo || '',
  };
}

function compareRackets(aCfg, bCfg) {
  const a = evalSide(aCfg);
  const b = evalSide(bCfg);
  const dw = r1(a.weight - b.weight);
  const bothSw = a.sw !== null && b.sw !== null;
  const dsw = bothSw ? r1(a.sw - b.sw) : 0;
  const swText = (s) => (s.sw !== null ? `${s.sw}` : s.swDelta ? `铅 +${s.swDelta}` : '—');
  const dh = a.head - b.head;

  const fmtDiff = (v, unit, pos) => {
    if (Math.abs(v) < 0.1) return '基本一致';
    return `${v > 0 ? 'A ' + pos : 'B ' + pos} ${Math.abs(v)}${unit}`;
  };

  const rows = [
    { k: '穿铅后总重', a: `${a.weight}g`, b: `${b.weight}g`, diff: fmtDiff(dw, 'g', '重'), winA: dw > 0, winB: dw < 0 },
    { k: '平衡点', a: `${a.balance}mm`, b: `${b.balance}mm`, diff: `${a.balTag} / ${b.balTag}`, winA: false, winB: false },
    { k: '挥重', a: swText(a), b: swText(b), diff: bothSw ? fmtDiff(dsw, '', '高') : '填实测挥重才能比', winA: bothSw && dsw > 0, winB: bothSw && dsw < 0 },
    { k: '拍面大小', a: `${a.head} in²`, b: `${b.head} in²`, diff: dh === 0 ? '相同拍面' : `${dh > 0 ? 'A' : 'B'} 拍面大 ${Math.abs(dh)}`, winA: dh > 0, winB: dh < 0 },
    { k: '线床密度', a: a.pattern, b: b.pattern, diff: a.pattern === b.pattern ? '相同线床' : '开放度不同', winA: false, winB: false },
  ];

  const tips = [];
  if (Math.abs(dsw) >= 6) tips.push(`${dsw > 0 ? '拍 A' : '拍 B'} 挥重更高（+${Math.abs(dsw)}），底线抽球更有穿透力；另一支网前变向更轻快`);
  if (Math.abs(dw) >= 8) tips.push(`${dw > 0 ? '拍 A' : '拍 B'} 更重 ${Math.abs(dw)}g，接大力发球抗扭更稳，长盘对体力要求也更高`);
  if (dh !== 0) tips.push(`${dh > 0 ? '拍 A' : '拍 B'} 拍面更大，甜区容错更高；较小拍面精准指向性更强`);
  // 都差不多：填了挥重才下「非常接近」的结论；没填不写（表里挥重那行已写「填实测挥重才能比」，2026-12-07 去掉重复的一句）
  if (!tips.length && bothSw) tips.push('两支球拍静态参数与挥重非常接近，可直接按球线配置或场上手感轮换使用');
  const gen = [a.generic && '拍 A', b.generic && '拍 B'].filter(Boolean);
  if (gen.length) tips.push(`${gen.join('、')}没有型号参考数据，重量和平衡点用的是通用值，按实测改更准`);

  return { a, b, rows, tips };
}

/* =========================================================================
 * 3. 按气温 × 球线 × 打法 × 手臂敏感度的穿线磅数参考器（经验估算）
 * ========================================================================= */
function recommendTension(input) {
  const x = input || {};
  const temp = TEMP_OPTS.find((t) => t.id === x.temp) || TEMP_OPTS[2];
  const mat = MAT_OPTS.find((m) => m.id === x.material) || MAT_OPTS[0];
  const style = STYLE_OPTS.find((s) => s.id === x.style) || STYLE_OPTS[1];
  const arm = ARM_OPTS.find((a) => a.id === x.arm) || ARM_OPTS[0];
  // 拍面大小不再加减磅数（2026-12-05：「小拍面要降磅」这类说法有争议，各拍厂商标的磅数范围本来就差不多）
  const rawMain = mat.base + temp.delta + style.delta + arm.delta;
  const clamped = Math.max(40, Math.min(60, Math.round(rawMain * 2) / 2));
  const lo = Math.max(38, Math.floor(clamped - 1));
  const hi = Math.min(62, Math.ceil(clamped + 1));
  const mainRec = Math.round(clamped);
  const crossRec = Math.max(38, Math.min(62, Math.round(clamped + mat.crossDiff)));

  const notes = [temp.tip, mat.life];
  if (arm.id === 'sensitive') notes.push('手臂容易酸痛：已降 2 磅；也可以考虑多丝线或软一点的聚酯线');
  notes.push('按常见经验估算，以球拍上标的磅数范围为准');

  return {
    rangeText: `${lo} – ${hi}`,
    mainRec,
    crossRec,
    splitText: mainRec === crossRec ? `横竖同磅 ${mainRec} 磅` : `建议 竖 ${mainRec} 磅 · 横 ${crossRec} 磅`,
    tempDeltaText: temp.delta === 0 ? '常温基准 0 磅' : `气温补偿 ${temp.delta > 0 ? '+' : ''}${temp.delta} 磅`,
    notes,
  };
}

module.exports = {
  FRESH_HOURS,
  MIN_N,
  MIN_RECIPE,
  RACKET_SPECS,
  COMPARE_PRESETS,
  HEAD_OPTS,
  PATTERN_OPTS,
  TEMP_OPTS,
  MAT_OPTS,
  STYLE_OPTS,
  ARM_OPTS,
  specOfRacket,
  crossAnalyze,
  stringLogStats,
  compareRackets,
  recommendTension,
};
