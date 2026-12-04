// 场边记分器：逐分记分的纯逻辑（不依赖页面，tests/scorer.test.js 直接测）
// 状态只存「规则 + 每一分是谁赢的」（'a' / 'b' 组成的字符串），当前小分、局分、各盘都由 replay 从头推出来，
// 所以「撤销上一分」就是去掉最后一个字符，跨局、跨盘、撤销决定胜负的最后一分都不用特殊处理。
// 局、盘、抢七 / 抢十何时结束都交给 utils/rules.js（checkSet / checkTb / cleanSet / checkMatch），不在这里另写一套规则：
//   4 局制 3:3 抢七（赢成 4:3）；6 局制 6:6 抢七（赢成 7:6），也可以 7:5；8 局制 8:8 抢七（赢成 9:8），也可以 9:7（只配一盘）
//   局内平分 deuce（只存本机草稿，不进录分数据）：'gold' 金球 40:40 一分定局 / 'ad' 占先 40:40 后净胜 2 分
//   抢七 / 抢十 noAd：true 先到 7/10 分即赢；false 先到 7/10 分且净胜 2 分
//   决胜盘抢十 mtb（只在三盘两胜且非 8 局时有效）：1:1 后第三盘直接抢 10 分，存成 { a: 1, b: 0, tbA, tbB, mtb: true }
//     mtbTo: 7 → 决胜盘改成抢七（2026-12-04，日常比赛也认），金球 / 占先照抢七那一项
// 完赛结果是原有的 { a, b, tbA?, tbB?, mtb? } 结构，必须通过 rules.checkMatch，才能带到日常录分页（pages/add）。
// 本机草稿只有规则和得分顺序，不含球员姓名、用户 ID 等个人资料；退出成员身份时 utils/member.js 的 clearProtected 会清掉。
// 活动场次（从 pages/score 打开）：草稿多带一个 ev = { drawId, key }（只是活动和场次的编号，不是个人资料），规则用这一场的规则，
//   完赛后回到这一场的录分页预填局分，仍由本人核对后提交（recordEventMatch），这里不写正式战绩。
const R = require('../../utils/rules');
const H = require('../../utils/highlight');

const DRAFT_KEY = 'scorer_draft';
const VERSION = 1;
const MAX_POINTS = 2000; // 防御：坏数据不至于让页面卡死（三盘两胜正常不到 400 分）
const CALLS = ['0', '15', '30', '40'];
const TAG_CODES = { A: 'ACE', D: '双误', W: '制胜分', U: '非受迫失误' };
const cleanTags = (raw, len) => {
  if (!raw || typeof raw !== 'string') return '';
  const s = raw.slice(0, len);
  return /[ADWU]/.test(s) ? s : '';
};

function cfgOf(raw) {
  const c = R.normCfg(raw || {});
  const bestOf = c.setGames === 8 ? 1 : (raw && Number(raw.bestOf) === 3 ? 3 : 1);
  const deuce = raw && (raw.deuce === 'gold' || raw.deuce === 'ad') ? raw.deuce : (c.noAd ? 'gold' : 'ad');
  const mtb = bestOf === 3 && c.setGames !== 8 && !!(raw && raw.mtb === true);
  return Object.assign({ setGames: c.setGames, noAd: c.noAd, deuce, bestOf, mtb }, mtb && raw.mtbTo === R.TB_TO ? { mtbTo: R.TB_TO } : {});
}
// 决胜盘抢到几分、叫什么
const mtbTo = (cfg) => (cfg && cfg.mtbTo === R.TB_TO ? R.TB_TO : R.MTB_TO);
const mtbName = (cfg) => (mtbTo(cfg) === R.TB_TO ? '抢七' : '抢十');
const need = (cfg) => Math.floor(cfg.bestOf / 2) + 1;
const other = (s) => (s === 'a' ? 'b' : 'a');

// 普通局：这一分之后有没有人赢下这一局（由局内平分 deuce 决定，不看抢七 noAd）
function gameWinner(p, cfg) {
  const hi = p.a > p.b ? 'a' : 'b', lo = other(hi);
  if (p[hi] < 4) return '';
  if (cfg.deuce === 'gold') return hi; // 金球：先到 4 分（3:3 时下一分定局）
  return p[hi] - p[lo] >= 2 ? hi : '';
}

// 抢七 / 抢十：用 rules.checkTb 判断（noAd: true 先到目标分即赢，false 要净胜 2 分）
function tbWinner(p, cfg, to) {
  if (p.a === p.b) return '';
  const hi = p.a > p.b ? 'a' : 'b';
  return R.checkTb(p[hi], p[other(hi)], cfg, to) ? '' : hi;
}

// 从头推一遍：返回已完成的各盘、当前盘局分、当前局 / 抢七 / 抢十的小分、盘分、累计局数（发球轮转用）、是否完赛
function replay(rawCfg, points) {
  const cfg = cfgOf(rawCfg);
  const T = R.tbAt(cfg);
  const st = { cfg, sets: [], games: { a: 0, b: 0 }, pts: { a: 0, b: 0 }, tb: false, mtb: false, won: { a: 0, b: 0 }, done: false, winner: '', used: 0, totalGames: 0 };
  const str = String(points || '');
  for (let i = 0; i < str.length && i < MAX_POINTS; i++) {
    const w = str[i];
    if ((w !== 'a' && w !== 'b') || st.done) break;
    st.used = i + 1;
    st.pts[w]++;
    let set = null;
    const curMtb = st.mtb;
    if (st.tb) {
      if (!tbWinner(st.pts, cfg, curMtb ? mtbTo(cfg) : R.TB_TO)) continue;
      st.totalGames++; // 抢七算一局：首球发球方下一盘先接发（ITF 规则）
      set = curMtb
        ? R.cleanSet({ a: 0, b: 0, tbA: st.pts.a, tbB: st.pts.b }, cfg, true)
        : R.cleanSet({ a: T, b: T, tbA: st.pts.a, tbB: st.pts.b }, cfg, false); // 3:3 → 4:3（6 局制 6:6 → 7:6、8 局制 8:8 → 9:8）
    } else {
      const gw = gameWinner(st.pts, cfg);
      if (!gw) continue;
      st.games[gw]++;
      st.totalGames++;
      st.pts = { a: 0, b: 0 };
      if (st.games.a === T && st.games.b === T) { st.tb = true; continue; }
      const g = { a: st.games.a, b: st.games.b };
      if (!R.checkSet(g, cfg, false).ok) continue; // 还没打完（含 6 局制的 6:5、8 局制的 8:7）
      set = g;
    }
    const r = R.checkSet(set, cfg, curMtb);
    st.sets.push(set);
    st.won[r.winner]++;
    st.games = { a: 0, b: 0 }; st.pts = { a: 0, b: 0 }; st.tb = false; st.mtb = false;
    if (st.won[r.winner] === need(cfg)) { st.done = true; st.winner = r.winner; }
    else if (cfg.mtb && cfg.bestOf === 3 && st.won.a === 1 && st.won.b === 1) { st.tb = true; st.mtb = true; }
  }
  return st;
}

// 当前发球方（按 ITF 规则）：每完成一局交换发球；抢七 / 抢十按 1-2-2-2 轮换，下一盘由抢七首球接发方先发
function serveOf(st, first) {
  if (st.done || (first !== 'a' && first !== 'b')) return { server: '', tbServeIdx: 0, tbServeTotal: 0 };
  const base = st.totalGames % 2 === 0 ? first : other(first);
  if (!st.tb) return { server: base, tbServeIdx: 0, tbServeTotal: 0 };
  const tp = st.pts.a + st.pts.b;
  const server = Math.floor((tp + 1) / 2) % 2 === 0 ? base : other(base);
  return { server, tbServeIdx: tp === 0 ? 1 : (tp % 2 === 1 ? 1 : 2), tbServeTotal: tp === 0 ? 1 : 2 };
}

// 换边提醒（按 ITF 规则）：本盘奇数局结束换边；盘间若上一盘总局数为奇数（含抢七盘）换边；抢七 / 抢十每打满 6 分换边
function changeoverOf(st) {
  if (st.done) return { changeEnds: false, changeText: '' };
  if (st.tb) {
    const tp = st.pts.a + st.pts.b;
    if (tp > 0 && tp % 6 === 0) return { changeEnds: true, changeText: (st.mtb ? mtbName(st.cfg) : '抢七') + '每 6 分换边' };
    if (st.mtb && tp === 0 && st.sets.length > 0) {
      const prev = st.sets[st.sets.length - 1];
      if (((prev.a || 0) + (prev.b || 0)) % 2 === 1) return { changeEnds: true, changeText: '盘间换边' };
    }
    return { changeEnds: false, changeText: '' };
  }
  if (st.pts.a !== 0 || st.pts.b !== 0) return { changeEnds: false, changeText: '' };
  const cg = st.games.a + st.games.b;
  if (cg > 0 && cg % 2 === 1) return { changeEnds: true, changeText: '奇数局结束 · 换边' };
  if (cg === 0 && st.sets.length > 0) {
    const prev = st.sets[st.sets.length - 1];
    if (((prev.a || 0) + (prev.b || 0)) % 2 === 1) return { changeEnds: true, changeText: '盘间换边' };
  }
  return { changeEnds: false, changeText: '' };
}

// 当前这一分的叫法：普通局 0/15/30/40、平分 / 占先 / 金球；抢七 / 抢十用数字
function callOf(st) {
  const p = st.pts;
  if (st.done) return { a: '', b: '', text: '' };
  if (st.tb) return { a: String(p.a), b: String(p.b), text: st.mtb ? mtbName(st.cfg) : '抢七' };
  if (p.a >= 3 && p.b >= 3) {
    if (p.a === p.b) return { a: '40', b: '40', text: st.cfg.deuce === 'gold' ? '金球 · 这一分定局' : '平分' };
    const lead = p.a > p.b ? 'a' : 'b'; // 只会是占先制（金球制到这里局已经结束）
    return { a: lead === 'a' ? '占先' : '40', b: lead === 'b' ? '占先' : '40', text: (lead === 'a' ? 'A' : 'B') + ' 方占先' };
  }
  return { a: CALLS[p.a], b: CALLS[p.b], text: '' };
}

// 下一分如果是 side 赢，会不会拿下这一盘 / 整场（显示「盘点」「赛点」）
function pointFor(cfg, points, st, side) {
  if (st.done) return '';
  const nx = replay(cfg, points + side);
  if (nx.done) return '赛点';
  if (nx.sets.length > st.sets.length) return '盘点';
  return '';
}

function setText(s) {
  if (s.mtb === true && s.tbA !== undefined && s.tbB !== undefined) return `[${s.tbA}-${s.tbB}]`;
  return `${s.a}-${s.b}` + (s.tbA !== undefined && s.tbB !== undefined ? `(${Math.min(s.tbA, s.tbB)})` : '');
}

// 完赛结果：原有的 { sets, winner, won }，并且一定能通过 rules.checkMatch；没打完返回 null（deuce 不进录分数据）
function resultOf(state) {
  if (!state) return null;
  const st = replay(state.cfg, state.points);
  if (!st.done) return null;
  const chk = R.checkMatch(st.sets, st.cfg.bestOf, st.cfg);
  if (!chk.ok) return null;
  const out = { setGames: st.cfg.setGames, noAd: st.cfg.noAd, bestOf: st.cfg.bestOf, sets: chk.sets, winner: chk.winner, won: chk.won };
  if (st.cfg.mtb) out.mtb = true;
  if (st.cfg.mtbTo) out.mtbTo = st.cfg.mtbTo;
  return out;
}

// 日常录分页里自己固定在 A 方：记分时自己在 B 方，就把双方对调
function flipSets(sets) {
  return sets.map((s) => {
    const o = { a: s.b, b: s.a };
    if (s.tbA !== undefined) o.tbB = s.tbA;
    if (s.tbB !== undefined) o.tbA = s.tbB;
    if (s.mtb === true) o.mtb = true;
    return o;
  });
}
function handoff(state, side) {
  const r = resultOf(state);
  if (!r) return null;
  if (side !== 'b') return r;
  const sets = flipSets(r.sets);
  const chk = R.checkMatch(sets, r.bestOf, r);
  return Object.assign({}, r, { sets: chk.sets, winner: chk.winner, won: chk.won });
}

/* ---------- 状态：开始、加一分、撤销 ---------- */
// 场次编号和对阵版本：重排后同一编号可能换了球员，草稿必须跟着当时的版本。
function evOf(ev) {
  if (!ev || !/^[A-Za-z0-9_-]{1,64}$/.test(typeof ev.drawId === 'string' ? ev.drawId : '') ||
      !/^[A-Za-z0-9_-]{1,32}$/.test(typeof ev.key === 'string' ? ev.key : '')) return null;
  const out = { drawId: ev.drawId, key: ev.key };
  if (ev.drawVersion !== undefined) {
    if (!Number.isSafeInteger(ev.drawVersion) || ev.drawVersion < 0) return null;
    out.drawVersion = ev.drawVersion;
  }
  return out;
}
const sameEv = (state, drawId, key, version) => !!(state && state.ev && state.ev.drawId === drawId && state.ev.key === key &&
  (version === undefined || (state.ev.drawVersion || 0) === version));
const sameCfg = (x, y) => { const a = cfgOf(x), b = cfgOf(y); return a.setGames === b.setGames && a.noAd === b.noAd && a.bestOf === b.bestOf && a.mtb === b.mtb && mtbTo(a) === mtbTo(b); };

function start(cfg, now, ev, serve) {
  const t = now || Date.now();
  const s = { v: VERSION, id: 'sc' + t.toString(36) + Math.floor(Math.random() * 1296).toString(36), cfg: cfgOf(cfg), points: '', createdAt: t, updatedAt: t };
  const e = evOf(ev);
  if (e) s.ev = e;
  if (serve === 'a' || serve === 'b') s.serve = serve;
  return s;
}
function setServe(state, side, now) {
  if (!state) return state;
  const out = Object.assign({}, state, { updatedAt: now || Date.now() });
  if (side === 'a' || side === 'b') out.serve = side;
  else delete out.serve;
  return out;
}
// 完赛后锁住：再加分不生效（返回原状态）。撤销最后一分后可以继续
function addPoint(state, side, now) {
  if (!state || (side !== 'a' && side !== 'b')) return state;
  if (replay(state.cfg, state.points).done) return state;
  return Object.assign({}, state, { points: state.points + side, updatedAt: now || Date.now() });
}
function undo(state, now) {
  if (!state || !state.points) return state;
  const pts = state.points.slice(0, -1);
  const out = Object.assign({}, state, { points: pts, updatedAt: now || Date.now() });
  const t = cleanTags(state.tags, pts.length);
  if (t) out.tags = t; else delete out.tags;
  return out;
}

// 给刚记完的最后一分打 / 取消技术统计标签（'A' ACE / 'D' 双误 / 'W' 制胜分 / 'U' 非受迫失误；重复点同一项即取消）
function tagLast(state, code, now) {
  if (!state || !state.points) return state;
  const n = state.points.length;
  const prev = (state.tags || '').padEnd(n, '.').slice(0, n);
  const ch = TAG_CODES[code] ? (prev[n - 1] === code ? '.' : code) : '.';
  const next = prev.slice(0, n - 1) + ch;
  const out = Object.assign({}, state, { updatedAt: now || Date.now() });
  const t = cleanTags(next, n);
  if (t) out.tags = t; else delete out.tags;
  return out;
}

// 本场技术统计（纯本地计算）：总得分、最长连续得分、发球得分率与破发点兑现（设了先发球方自动算）、
// 可选标签（ACE / 双误 / 制胜分 / 非受迫失误，双误和非受迫失误归到丢分方）、局势走势条（最多 24 采样点）
// 双方对比条：两边各一根条，从中间往两边长，按两方里较大的那个数算长度（0～100）；
//   better 是这一项占优的一方（双误、非受迫失误少的占优），一样或没有数据时为空。na / nb 为 null 表示这一方没有数据（不画条）
function row(k, l, a, b, na, nb, lowGood) {
  const ok = (x) => typeof x === 'number' && isFinite(x);
  const max = Math.max(ok(na) ? na : 0, ok(nb) ? nb : 0);
  const w = (x) => (ok(x) && max > 0 ? Math.round((x / max) * 100) : 0);
  let better = '';
  if (ok(na) && ok(nb) && na !== nb) better = (lowGood ? na < nb : na > nb) ? 'a' : 'b';
  return { k, l, a, b, wa: w(na), wb: w(nb), better };
}

// 本场亮点：逆转、抢七 / 抢十、送蛋的判断和战绩亮点标签同一套（utils/highlight.js），再加记分器才有的「最长连得 N 分」（至少 5 分）
const STREAK_MIN = 5;
function highlightsOf(res, stats) {
  if (!res || (res.winner !== 'a' && res.winner !== 'b')) return [];
  const m = { sets: res.sets, winner: res.winner };
  const w = res.winner;
  const out = [];
  if (H.comebackBy(m, w)) out.push({ k: 'comeback', t: '逆转 · 先丢一盘', cls: 'lime' });
  const tb = (res.sets || []).filter((s) => s.tbA !== undefined && s.tbB !== undefined);
  if (tb.length) out.push({ k: 'tb', t: tb.some((s) => s.mtb !== true) || res.mtbTo === R.TB_TO ? '抢七' : '抢十', cls: '' });
  if (H.bagelBy(m, w)) out.push({ k: 'bagel', t: '送蛋', cls: '' });
  const n = res.sets.length;
  if (n === 3) out.push({ k: 'decider', t: `决胜盘 ${setText(res.sets[2])}`, cls: '' });
  const ms = stats && stats.maxStreak;
  const top = ms ? Math.max(ms.a, ms.b) : 0;
  if (top >= STREAK_MIN) out.push({ k: 'streak', t: `最长连得 ${top} 分`, cls: '' });
  return out;
}

function statsOf(rawCfg, points, firstServe, rawTags) {
  const cfg = cfgOf(rawCfg);
  const T = R.tbAt(cfg);
  const str = String(points || '');
  const tags = String(rawTags || '');
  const hasServe = firstServe === 'a' || firstServe === 'b';
  const st = { games: { a: 0, b: 0 }, pts: { a: 0, b: 0 }, tb: false, mtb: false, won: { a: 0, b: 0 }, done: false, totalGames: 0 };
  const pts = { a: 0, b: 0 };
  const streak = { a: 0, b: 0 }, maxStreak = { a: 0, b: 0 };
  const srvTot = { a: 0, b: 0 }, srvWon = { a: 0, b: 0 };
  const bpTot = { a: 0, b: 0 }, bpWon = { a: 0, b: 0 };
  const ace = { a: 0, b: 0 }, df = { a: 0, b: 0 }, win = { a: 0, b: 0 }, ue = { a: 0, b: 0 };
  const diffs = [];
  let tagged = 0;

  for (let i = 0; i < str.length && i < MAX_POINTS; i++) {
    const w = str[i];
    if ((w !== 'a' && w !== 'b') || st.done) break;
    const lo = other(w);
    // 这一分开始前的发球方与是否处于破发点
    const curSrv = hasServe ? serveOf(st, firstServe).server : '';
    if (curSrv) {
      srvTot[curSrv]++;
      if (w === curSrv) srvWon[curSrv]++;
      if (!st.tb) {
        const rec = other(curSrv);
        const testPts = { a: st.pts.a + (rec === 'a' ? 1 : 0), b: st.pts.b + (rec === 'b' ? 1 : 0) };
        if (gameWinner(testPts, cfg) === rec) {
          bpTot[rec]++;
          if (w === rec) bpWon[rec]++;
        }
      }
    }
    pts[w]++;
    streak[w]++; streak[lo] = 0;
    if (streak[w] > maxStreak[w]) maxStreak[w] = streak[w];
    diffs.push(pts.a - pts.b);

    const tg = tags[i];
    if (tg === 'A') { ace[w]++; tagged++; }
    else if (tg === 'D') { df[lo]++; tagged++; }
    else if (tg === 'W') { win[w]++; tagged++; }
    else if (tg === 'U') { ue[lo]++; tagged++; }

    // 推进一分状态
    st.pts[w]++;
    let set = null;
    const curMtb = st.mtb;
    if (st.tb) {
      if (!tbWinner(st.pts, cfg, curMtb ? mtbTo(cfg) : R.TB_TO)) continue;
      st.totalGames++;
      set = curMtb
        ? R.cleanSet({ a: 0, b: 0, tbA: st.pts.a, tbB: st.pts.b }, cfg, true)
        : R.cleanSet({ a: T, b: T, tbA: st.pts.a, tbB: st.pts.b }, cfg, false);
    } else {
      const gw = gameWinner(st.pts, cfg);
      if (!gw) continue;
      st.games[gw]++;
      st.totalGames++;
      st.pts = { a: 0, b: 0 };
      if (st.games.a === T && st.games.b === T) { st.tb = true; continue; }
      const g = { a: st.games.a, b: st.games.b };
      if (!R.checkSet(g, cfg, false).ok) continue;
      set = g;
    }
    const r = R.checkSet(set, cfg, curMtb);
    st.won[r.winner]++;
    st.games = { a: 0, b: 0 }; st.pts = { a: 0, b: 0 }; st.tb = false; st.mtb = false;
    if (st.won[r.winner] === need(cfg)) st.done = true;
    else if (cfg.mtb && cfg.bestOf === 3 && st.won.a === 1 && st.won.b === 1) { st.tb = true; st.mtb = true; }
  }

  // 局势走势：最多采样 24 根柱子，纵轴按最大分差归一化到 14%～100%
  const MAX_BARS = 24;
  let sampled = diffs;
  if (diffs.length > MAX_BARS) {
    sampled = [];
    for (let j = 0; j < MAX_BARS; j++) {
      const idx = Math.round((j * (diffs.length - 1)) / (MAX_BARS - 1));
      sampled.push(diffs[idx]);
    }
  }
  const peak = sampled.reduce((m, x) => Math.max(m, Math.abs(x)), 1);
  const bars = sampled.map((d, i) => ({
    i, side: d > 0 ? 'a' : d < 0 ? 'b' : 'e',
    h: d === 0 ? 8 : Math.max(16, Math.round((Math.abs(d) / peak) * 100)),
  }));
  const pct = (w, t) => (t ? Math.round((w / t) * 100) + '%' : '—');
  const bpText = (w, t) => (t ? `${w}/${t}` : '—');
  const ratio = (w, t) => (t ? w / t : null);
  const rows = [
    row('pts', '总得分', String(pts.a), String(pts.b), pts.a, pts.b),
    row('stk', '最长连续得分', String(maxStreak.a), String(maxStreak.b), maxStreak.a, maxStreak.b),
  ];
  if (hasServe && (srvTot.a || srvTot.b)) {
    rows.push(row('srv', '发球得分率', pct(srvWon.a, srvTot.a), pct(srvWon.b, srvTot.b), ratio(srvWon.a, srvTot.a), ratio(srvWon.b, srvTot.b)));
    rows.push(row('bp', '破发点兑现', bpText(bpWon.a, bpTot.a), bpText(bpWon.b, bpTot.b), ratio(bpWon.a, bpTot.a), ratio(bpWon.b, bpTot.b)));
  }
  if (tagged > 0) {
    rows.push(row('ace', 'ACE', String(ace.a), String(ace.b), ace.a, ace.b));
    rows.push(row('df', '双误', String(df.a), String(df.b), df.a, df.b, true));
    rows.push(row('win', '制胜分', String(win.a), String(win.b), win.a, win.b));
    rows.push(row('ue', '非受迫失误', String(ue.a), String(ue.b), ue.a, ue.b, true));
  }
  return {
    total: pts.a + pts.b, hasServe, tagged,
    pts, maxStreak, srvTot, srvWon, bpTot, bpWon, ace, df, win, ue,
    rows, bars,
  };
}

// 给页面用的视图：记分牌（各盘 + 本盘局分 + 本局小分）、叫分、发球权、换边提醒、盘点 / 赛点、完赛文字
function view(state) {
  const st = replay(state.cfg, state.points);
  const cfg = st.cfg;
  const call = callOf(st);
  const srv = serveOf(st, state.serve);
  const ch = changeoverOf(st);
  const cols = st.sets.map((s, i) => (s.mtb === true
    ? { k: 's' + i, a: s.tbA, b: s.tbB, tbA: s.tbA, tbB: s.tbB, mtb: true, aw: s.a > s.b, bw: s.b > s.a, tbLo: '' }
    : { k: 's' + i, a: s.a, b: s.b, tbA: s.tbA, tbB: s.tbB, aw: s.a > s.b, bw: s.b > s.a, tbLo: s.tbA !== undefined ? Math.min(s.tbA, s.tbB) : '' }));
  if (!st.done && !st.mtb) cols.push({ k: 'cur', a: st.games.a, b: st.games.b, cur: true });
  const res = st.done ? resultOf(state) : null;
  const elapsedMin = state.createdAt > 0 && state.updatedAt > state.createdAt
    ? Math.min(600, Math.round((state.updatedAt - state.createdAt) / 60000)) : 0;
  const tbServeText = st.tb && !st.done && srv.server
    ? `${srv.server === 'a' ? 'A 方' : 'B 方'}发球（${srv.tbServeTotal === 1 ? '首球' : `连发第 ${srv.tbServeIdx}/2 球`}）`
    : '';
  const n = state.points.length;
  const lastSide = n > 0 ? state.points[n - 1] : '';
  const lastTag = n > 0 && state.tags && TAG_CODES[state.tags[n - 1]] ? state.tags[n - 1] : '';
  const stats = n > 0 ? statsOf(cfg, state.points, state.serve, state.tags) : null;
  const rulesText = [
    `${cfg.setGames} 局制`,
    cfg.deuce === 'gold' ? '局内金球' : '局内占先',
    cfg.noAd ? '抢七先到 7 分' : '抢七领先 2 分',
    cfg.bestOf === 3 ? '三盘两胜' : '一盘',
  ].concat(cfg.mtb ? ['决胜盘' + mtbName(cfg)] : []).join(' · ');
  const tbText = st.mtb
    ? `决胜盘${mtbName(cfg)} · ${cfg.noAd ? `先到 ${mtbTo(cfg)} 分` : `先到 ${mtbTo(cfg)} 分且净胜 2 分`}`
    : `${R.tbAt(cfg)}:${R.tbAt(cfg)} 抢七 · ${cfg.noAd ? `先到 ${R.TB_TO} 分` : `先到 ${R.TB_TO} 分且净胜 2 分`}`;
  return {
    cfg,
    rulesText,
    tbText,
    cols,
    setNo: st.sets.length + (st.done ? 0 : 1),
    tb: st.tb,
    mtb: st.mtb, mtbName: mtbName(cfg),
    callA: call.a, callB: call.b, callText: call.text,
    serveFirst: state.serve === 'a' || state.serve === 'b' ? state.serve : '',
    server: srv.server,
    tbServeText,
    changeEnds: ch.changeEnds, changeText: ch.changeText,
    pointA: pointFor(cfg, state.points, st, 'a'), pointB: pointFor(cfg, state.points, st, 'b'),
    won: st.won,
    done: st.done, winner: st.winner,
    resultText: res ? `${res.winner === 'a' ? 'A' : 'B'} 方 ${Math.max(res.won.a, res.won.b)}:${Math.min(res.won.a, res.won.b)} 获胜` : '',
    setsText: (res ? res.sets : st.sets).map(setText).join('  '),
    elapsedMin,
    lastSide, lastTag, stats,
    highlights: highlightsOf(res, stats),
    count: n, canUndo: n > 0,
  };
}

/* ---------- 本机草稿 ---------- */
// 只认本模块写出的结构：规则合法、得分只有 a / b；完赛后多出来的分去掉
function restore(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== VERSION) return null;
  if (typeof raw.id !== 'string' || !/^sc[0-9a-z]{1,20}$/.test(raw.id)) return null;
  if (typeof raw.points !== 'string' || !/^[ab]*$/.test(raw.points) || raw.points.length > MAX_POINTS) return null;
  if (!raw.cfg || [4, 6, 8].indexOf(raw.cfg.setGames) < 0 || typeof raw.cfg.noAd !== 'boolean' || [1, 3].indexOf(raw.cfg.bestOf) < 0) return null;
  if (raw.cfg.deuce !== undefined && raw.cfg.deuce !== 'gold' && raw.cfg.deuce !== 'ad') return null;
  if (raw.cfg.mtb !== undefined && typeof raw.cfg.mtb !== 'boolean') return null;
  if (raw.cfg.setGames === 8 && raw.cfg.bestOf === 3) return null;
  if (raw.cfg.mtb === true && (raw.cfg.bestOf !== 3 || raw.cfg.setGames === 8)) return null;
  if (raw.cfg.mtbTo !== undefined && (raw.cfg.mtbTo !== R.TB_TO || raw.cfg.mtb !== true)) return null;
  if (raw.serve !== undefined && raw.serve !== 'a' && raw.serve !== 'b') return null;
  if (raw.tags !== undefined && (typeof raw.tags !== 'string' || !/^[.ADWU]*$/.test(raw.tags) || raw.tags.length > raw.points.length)) return null;
  const cfg = cfgOf(raw.cfg);
  const st = replay(cfg, raw.points);
  if (raw.ev !== undefined && !evOf(raw.ev)) return null;
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const out = { v: VERSION, id: raw.id, cfg, points: raw.points.slice(0, st.used), createdAt: num(raw.createdAt), updatedAt: num(raw.updatedAt) };
  if (raw.ev !== undefined) out.ev = evOf(raw.ev);
  if (raw.serve === 'a' || raw.serve === 'b') out.serve = raw.serve;
  const t = cleanTags(raw.tags, st.used);
  if (t) out.tags = t;
  return out;
}
function loadDraft() {
  try { return restore(wx.getStorageSync(DRAFT_KEY)); } catch (e) { return null; }
}
function saveDraft(state) {
  const d = { v: VERSION, id: state.id, cfg: state.cfg, points: state.points, createdAt: state.createdAt, updatedAt: state.updatedAt };
  const e = evOf(state.ev);
  if (e) d.ev = e;
  if (state.serve === 'a' || state.serve === 'b') d.serve = state.serve;
  const t = cleanTags(state.tags, state.points.length);
  if (t) d.tags = t;
  try { wx.setStorageSync(DRAFT_KEY, d); return true; } catch (err) { return false; }
}
// 只清掉指定的那一场（正式提交成功后）：期间又开了新的一场就不动
function clearDraft(id) {
  try {
    const d = loadDraft();
    if (!id || (d && d.id === id) || !d) wx.removeStorageSync(DRAFT_KEY);
  } catch (e) {}
}

// 活动场次完赛后「带入这一场录分」：记分页退回录分页前留个标记（只在内存里），录分页 onShow 取走后预填。
//   只认同一场（drawId + key），取一次就清掉，避免别的录分页误用
let pending = null;
function setPending(state) { pending = state && state.ev ? { id: state.id, drawId: state.ev.drawId, key: state.ev.key } : null; }
function takePending(drawId, key) {
  const p = pending;
  if (!p || p.drawId !== drawId || p.key !== key) return '';
  pending = null;
  return p.id;
}

// 日常比赛：从「记一场」页进来的，「带入日常录分」时退回那一页预填（不叠一层新的录分页），只在内存里带 id 和自己在哪一方
let dailyPending = null;
function setDailyPending(id, side) { dailyPending = id ? { id, side: side === 'b' ? 'b' : 'a' } : null; }
function takeDailyPending() { const p = dailyPending; dailyPending = null; return p; }

// 活动场次双方的名字：由录分页打开记分器时放在内存里（不写进草稿，草稿里没有姓名）；小程序重开后没有就显示 A 方 / B 方
const labels = {};
const evKey = (e) => e.drawId + '/' + e.key + '/' + (e.drawVersion || 0);
function setLabels(ev, l) {
  const e = evOf(ev);
  if (e && l) labels[evKey(e)] = { a: String(l.a || '').slice(0, 40), b: String(l.b || '').slice(0, 40), title: String(l.title || '').slice(0, 40) };
}
function labelsOf(ev) { const e = evOf(ev); return (e && labels[evKey(e)]) || null; }

module.exports = {
  DRAFT_KEY, TAG_CODES, cfgOf, replay, callOf, serveOf, changeoverOf, statsOf, highlightsOf, resultOf, flipSets, handoff, start, setServe, addPoint, undo, tagLast, view, setText,
  restore, loadDraft, saveDraft, clearDraft, evOf, sameEv, sameCfg, setPending, takePending, setDailyPending, takeDailyPending, setLabels, labelsOf,
};
