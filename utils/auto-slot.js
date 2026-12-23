// 活动「一键智能排场」（纯计算，不读写数据库）：
//   按可用场地、开打时间、单场时长自动排定未完赛场次：
//   - 硬约束：同一时间同一片场地只排 1 场；同一位球员（优先按 uid，无 uid 按名字）同一时间不出现在两场（遭遇赛同一次未公布对抗的 1 单 1 双允许并行）
//   - 阶段顺序：小组赛全部波次结束后再排淘汰赛；淘汰赛按轮次逐波推进，绝不倒挂
//   - 软优化：优先安排上一波次没上场的球友，减少连续背靠背疲劳；遭遇赛同一次对抗的单打、双打尽量同时开打、场地挨着
//   - 排法：智能排列（所有场地混用）/ 分区固定场地（layout: 'zone'，上下半区、各小组只用分给自己的场地；决赛不分区）
const E = require('./event');

const STEP_OPTS = [20, 25, 30, 40, 45];
const COURT_OPTS = E.COURTS.filter(Boolean);
const MAX_MINS = 23 * 60 + 59;

const toMins = (t) => {
  const m = /^(\d{2}):(\d{2})$/.exec(String(t || ''));
  if (!m) return -1;
  const h = Number(m[1]), n = Number(m[2]);
  return h >= 0 && h <= 23 && n >= 0 && n <= 59 ? h * 60 + n : -1;
};

const fmtMins = (mins) => {
  const m = Math.max(0, Math.min(MAX_MINS, Math.round(mins)));
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
};

function defaultStep(d) {
  const f = E.cfgOf(d || {});
  if (f.bestOf >= 3) return 45;
  if (f.setGames <= 4) return 25;
  return 30;
}

function defaultCourts(d) {
  const used = [];
  const add = (c) => { const v = E.courtOf(c); if (v && !used.includes(v)) used.push(v); };
  Object.values((d && d.slots) || {}).forEach((s) => s && add(s.court));
  if (used.length >= 2) return used.sort((a, b) => COURT_OPTS.indexOf(a) - COURT_OPTS.indexOf(b));
  const v = E.courtOf(d && d.venue);
  if (v) {
    add(v);
    const idx = COURT_OPTS.indexOf(v);
    if (used.length < 2) add(COURT_OPTS[idx + 1] || COURT_OPTS[Math.max(0, idx - 1)]);
    return used.sort((a, b) => COURT_OPTS.indexOf(a) - COURT_OPTS.indexOf(b));
  }
  return ['1 号场', '2 号场'];
}

function playersOf(d, f, uidOf) {
  const out = new Set();
  const add = (n) => {
    if (!n) return;
    const u = uidOf && uidOf[n];
    out.add(u ? 'u:' + u : 'n:' + n);
  };
  // 遭遇赛未公布阵容前 f.aMembers/bMembers 为空，按整队成员查冲突（和 utils/slot-conflict.js 同一口径），
  // 避免把同一支队伍的不同对抗排在同一波次撞场；同一次对抗的 1 单 1 双由 sameTiePair 放行并行
  const names = f && f.tie && !f.tie.shown
    ? (f.tie.tbdA ? [] : E.membersOf(d, f.tie.a)).concat(f.tie.tbdB ? [] : E.membersOf(d, f.tie.b))
    : ((f && f.aMembers) || []).concat((f && f.bMembers) || []);
  names.forEach(add);
  return out;
}

function labelSide(f, side) {
  const T = side === 'a' ? 'A' : 'B';
  if (f && f.tie && !f.tie.shown) return f.tie['tbd' + T] ? (f.tie['label' + T] || '待定') : (f.tie[side] || '待定');
  return f && f['tbd' + T] ? (f['label' + T] || '待定') : ((f && f[side]) || '待定');
}

// 阶段顺序：确保前序阶段先排，后续轮次严格在后序波次开打
function phaseOf(d, f) {
  if (d && d.mode === 'rotation') return Math.max(0, (Number(f.round) || 1) - 1);
  const k = String(f.key || '');
  if (/^g\d+-/.test(k)) return 0;
  const r = Number.isFinite(f.round) ? f.round : 0;
  return 10 + r;
}

function sameTiePair(d, a, b) {
  return !!(d && d.type === 'team' && a && b && a.tie && b.tie && a.tie.key === b.tie.key && a.key !== b.key);
}

// 这一场属于哪个分区：小组赛按小组（g0、g1…），淘汰赛按上下半区（up / down）；决赛、第 3、4 名、四人轮转不分区
function zoneOf(d, key) {
  const k = String(key || '');
  if (!d || d.mode === 'rotation') return '';
  const g = /^g(\d+)-/.exec(k);
  if (g) return 'g' + g[1];
  const m = /^k?(\d+)-(\d+)[sd]?$/.exec(k);
  if (!m) return '';
  const lines = d.mode === 'groups_ko' ? E.koSize(d) : ((d.lines || []).length || E.koSize(d));
  const n = lines >> (Number(m[1]) + 1); // 这一轮有几场
  if (n < 2) return '';
  return Number(m[2]) < n / 2 ? 'up' : 'down';
}

// 可以分开固定场地的分区；某一类（小组 / 半区）不到两个就没得分
function zonesOf(d, matches) {
  const seen = new Set(E.scheduleOf(d, matches || []).map((f) => zoneOf(d, f.key)));
  const groups = ((d && d.groups) || []).map((g, i) => ({ id: 'g' + i, name: g.name || `${i + 1} 组` })).filter((z) => seen.has(z.id));
  const halves = [{ id: 'up', name: '上半区' }, { id: 'down', name: '下半区' }].filter((z) => seen.has(z.id));
  return (groups.length > 1 ? groups : []).concat(halves.length > 1 ? halves : []);
}
const isHalf = (z) => z.id === 'up' || z.id === 'down';

// 场地默认怎么分：按顺序平均分成连着的几段（8 队淘汰赛 1～4 号场 → 上半区 1、2，下半区 3、4），场地不够就轮着共用；
// 遭遇赛小组多、场地少时两片一段，单打、双打才能同时打
function splitCourts(d, zones, courts) {
  const out = {};
  const deal = (list) => {
    if (!list.length || !courts.length) return;
    const unit = d && d.type === 'team' && list.length > 2 ? 2 : 1;
    const parts = Math.min(list.length, Math.max(1, Math.floor(courts.length / unit)));
    const base = Math.floor(courts.length / parts), extra = courts.length % parts;
    const chunks = [];
    for (let i = 0, at = 0; i < parts; i++) {
      const n = base + (i < extra ? 1 : 0);
      chunks.push(courts.slice(at, at + n));
      at += n;
    }
    list.forEach((z, i) => { out[z.id] = chunks[i % parts].slice(); });
  };
  deal(zones.filter((z) => !isHalf(z)));
  deal(zones.filter(isHalf));
  return out;
}

function sharePlayer(pa, pb) {
  for (const x of pa) if (pb.has(x)) return true;
  return false;
}

function autoSchedule(d, matches, uidOf, opts) {
  const o = opts || {};
  const empty = { slots: {}, clearSlots: {}, list: [], waves: [], count: 0, kept: 0, overflow: 0, startTime: '', endTime: '', finishTime: '', backToBack: 0 };
  if (!d || d.status === 'signup' || d.endedAt) return empty;

  const courts = [];
  (o.courts || defaultCourts(d)).forEach((c) => {
    const v = E.courtOf(c);
    if (v && !courts.includes(v)) courts.push(v);
  });
  courts.sort((a, b) => COURT_OPTS.indexOf(a) - COURT_OPTS.indexOf(b));
  if (!courts.length) return empty;

  const date = typeof o.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : (d.date || '');
  const startMins = toMins(o.startTime);
  const baseMins = startMins >= 0 ? startMins : (toMins(d.startTime) >= 0 ? toMins(d.startTime) : 9 * 60);
  const step = Math.max(10, Math.min(180, Number(o.stepMins) || defaultStep(d)));
  const overwrite = !!o.overwrite;
  const fallbackCourt = E.courtOf(d.venue);

  // 分区固定场地：没给、给的场地不在可用场地里的分区用默认分法
  const zoneCourts = {};
  if (o.layout === 'zone') {
    const zones = zonesOf(d, matches), def = splitCourts(d, zones, courts), given = o.zoneCourts || {};
    zones.forEach((z) => {
      const own = courts.filter((c) => (given[z.id] || []).includes(c));
      zoneCourts[z.id] = own.length ? own : def[z.id];
    });
  }
  const courtOk = (f, court) => { const own = zoneCourts[zoneOf(d, f.key)]; return !own || own.includes(court); };

  const all = E.scheduleOf(d, matches || []);
  const fixed = [];
  const pending = [];
  all.forEach((f, idx) => {
    if (f.done) return;
    const s = f.slot || null;
    const hasFull = !!(s && s.time && (s.court || fallbackCourt));
    const phase = phaseOf(d, f);
    if (!overwrite && hasFull) fixed.push({ f, idx, phase, ps: playersOf(d, f, uidOf) });
    else pending.push({ f, idx, phase, ps: playersOf(d, f, uidOf) });
  });

  if (!pending.length) {
    return Object.assign({}, empty, { kept: fixed.length, startTime: fmtMins(baseMins) });
  }

  // 记录同日已保留场次的开打分钟数、场地与阶段：按时间窗重叠（|mins - fixedMins| < step）防撞场、防阶段倒挂
  const fixedSameDay = [];
  fixed.forEach((x) => {
    const s = x.f.slot;
    const fd = s.date || d.date || '';
    if (date && fd && fd !== date) return;
    const fm = toMins(s.time);
    if (fm < 0) return;
    fixedSameDay.push(Object.assign({}, x, {
      mins: fm,
      court: E.courtOf(s.court) || fallbackCourt,
    }));
  });

  // 按 phase 分组并按 phase 升序排
  const phases = Array.from(new Set(pending.map((x) => x.phase))).sort((a, b) => a - b);
  const scheduledCount = {}; // playerKey -> 已排场数（均衡进度）
  const waveItems = new Map(); // waveIdx -> 这一波次排进去的场次
  const startedTies = new Set(); // 遭遇赛：单打、双打已经排了一场的对抗
  const slots = {};
  const clearSlots = {};
  const list = [];
  let minWaveForPhase = 0;
  let overflow = 0;
  let backToBack = 0;
  const markOverflow = (rem) => {
    overflow += rem.length;
    if (overwrite && d.slots) {
      rem.forEach((x) => { if (d.slots[x.f.key]) clearSlots[x.f.key] = null; });
    }
  };

  const conflictWithItems = (cand, placed) => placed.some((p) => {
    if (sameTiePair(d, cand.f, p.f)) return false;
    return sharePlayer(cand.ps, p.ps);
  });

  for (const ph of phases) {
    // 若前置阶段有同日手动固定在较晚时间的场次，本阶段必须排在其预计打完之后，绝不阶段倒挂
    fixedSameDay.forEach((x) => {
      if (x.phase < ph) {
        const afterWave = Math.ceil((x.mins + step - baseMins) / step);
        if (afterWave > minWaveForPhase) minWaveForPhase = afterWave;
      }
    });
    const pool = pending.filter((x) => x.phase === ph);
    let wave = minWaveForPhase;
    let lastWaveUsed = minWaveForPhase - 1;

    while (pool.length) {
      const mins = baseMins + wave * step;
      if (mins > MAX_MINS) {
        markOverflow(pool);
        break;
      }
      const timeStr = fmtMins(mins);
      const overlapping = fixedSameDay.filter((x) => Math.abs(x.mins - mins) < step);
      const busyCourts = new Set();
      overlapping.forEach((x) => { if (x.court) busyCourts.add(x.court); });
      const freeCourts = courts.filter((c) => !busyCourts.has(c));
      if (!freeCourts.length) { wave++; continue; }

      // 上一波次时间窗里的已固定场次也算连打参考
      const prevMins = mins - step;
      const prev = (waveItems.get(wave - 1) || []).concat(fixedSameDay.filter((x) => Math.abs(x.mins - prevMins) < step));
      const placed = overlapping.slice();

      let usedAny = false;
      for (const court of freeCourts) {
        // 从 pool 里挑一场与 placed 无球员冲突、且尽量不连打、且尽量平衡球友出场次数的场次
        let bestI = -1;
        let bestScore = null;
        for (let i = 0; i < pool.length; i++) {
          const cand = pool[i];
          if (!courtOk(cand.f, court) || conflictWithItems(cand, placed)) continue;
          let b2b = 0;
          let load = 0;
          // 同一次对抗的单打、双打不是同一批人，前后脚打不算连打
          const before = prev.filter((x) => !sameTiePair(d, cand.f, x.f));
          cand.ps.forEach((p) => {
            if (before.some((x) => x.ps.has(p))) b2b++;
            load += scheduledCount[p] || 0;
          });
          // 同一次对抗的另一场已经排了：优先接着排这一场（同一波次并行，场地不够就紧接着打）
          const pairBoost = (cand.f.tie && startedTies.has(cand.f.tie.key)) || placed.some((p) => sameTiePair(d, cand.f, p.f)) ? 0 : 1;
          const sc = [pairBoost, b2b, load, cand.idx];
          if (!bestScore || sc[0] < bestScore[0] || (sc[0] === bestScore[0] && (sc[1] < bestScore[1] || (sc[1] === bestScore[1] && (sc[2] < bestScore[2] || (sc[2] === bestScore[2] && sc[3] < bestScore[3])))))) {
            bestScore = sc;
            bestI = i;
          }
        }
        if (bestI < 0) continue; // 分区固定时别的场地可能还排得进
        const pick = pool.splice(bestI, 1)[0];
        placed.push(pick);
        if (pick.f.tie) startedTies.add(pick.f.tie.key);
        if (bestScore[1] > 0) backToBack += bestScore[1];
        pick.ps.forEach((p) => {
          scheduledCount[p] = (scheduledCount[p] || 0) + 1;
        });
        const slot = { date: date === (d.date || '') ? '' : date, time: timeStr, court };
        slots[pick.f.key] = slot;
        list.push({
          key: pick.f.key,
          stage: pick.f.stage,
          a: labelSide(pick.f, 'a'),
          b: labelSide(pick.f, 'b'),
          date,
          time: timeStr,
          court,
        });
        usedAny = true;
      }

      if (usedAny) {
        waveItems.set(wave, placed);
        lastWaveUsed = wave;
      }
      wave++;
      // 安全阈值，防止极端情况下死循环
      if (wave > 200) { markOverflow(pool); break; }
    }
    minWaveForPhase = Math.max(minWaveForPhase, lastWaveUsed + 1);
  }

  list.sort((x, y) => x.time.localeCompare(y.time) || COURT_OPTS.indexOf(x.court) - COURT_OPTS.indexOf(y.court));
  const waveMap = [];
  list.forEach((it) => {
    let g = waveMap[waveMap.length - 1];
    if (!g || g.time !== it.time) { g = { time: it.time, items: [] }; waveMap.push(g); }
    g.items.push({ key: it.key, stage: it.stage, court: it.court, vs: `${it.a} vs ${it.b}` });
  });
  const firstTime = list.length ? list[0].time : fmtMins(baseMins);
  const lastTime = list.length ? list[list.length - 1].time : firstTime;
  const finishTime = list.length ? fmtMins(toMins(lastTime) + step) : firstTime;

  return {
    slots,
    clearSlots,
    list,
    waves: waveMap,
    count: list.length,
    kept: fixed.length,
    overflow,
    startTime: firstTime,
    endTime: lastTime,
    finishTime,
    backToBack,
  };
}

module.exports = {
  STEP_OPTS,
  COURT_OPTS,
  defaultStep,
  defaultCourts,
  zonesOf,
  splitCourts,
  autoSchedule,
  toMins,
  fmtMins,
};
