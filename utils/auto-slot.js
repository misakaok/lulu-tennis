// 活动「一键智能排场」（纯计算，不读写数据库）：
//   按可用场地、开打时间、单场时长自动排定未完赛场次：
//   - 硬约束：同一时间同一片场地只排 1 场；同一位球员（优先按 uid，无 uid 按名字）同一时间不出现在两场（遭遇赛同一次未公布对抗的 1 单 1 双允许并行）
//   - 阶段顺序：分组循环全部波次结束后再排单淘汰；单淘汰按轮次逐波推进，绝不倒挂
//   - 软优化：优先安排上一波次没上场的球友，减少连续背靠背疲劳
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
  const wavePlayers = new Map(); // waveIdx -> Set(playerKey)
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

      const prevSet = new Set(wavePlayers.get(wave - 1) || []);
      // 上一波次时间窗里的已固定场次也算连打参考
      const prevMins = mins - step;
      fixedSameDay.forEach((x) => {
        if (Math.abs(x.mins - prevMins) < step) x.ps.forEach((p) => prevSet.add(p));
      });
      const placed = overlapping.slice();
      const waveSet = wavePlayers.get(wave) || new Set();
      overlapping.forEach((x) => x.ps.forEach((p) => waveSet.add(p)));

      let usedAny = false;
      for (const court of freeCourts) {
        // 从 pool 里挑一场与 placed 无球员冲突、且尽量不连打、且尽量平衡球友出场次数的场次
        let bestI = -1;
        let bestScore = null;
        for (let i = 0; i < pool.length; i++) {
          const cand = pool[i];
          if (conflictWithItems(cand, placed)) continue;
          let b2b = 0;
          let load = 0;
          cand.ps.forEach((p) => {
            if (prevSet.has(p)) b2b++;
            load += scheduledCount[p] || 0;
          });
          // 若同一遭遇赛对抗里另一场已在本波次放进去了，优先紧接着把它的搭档场次放同一波次并行打
          const pairBoost = placed.some((p) => sameTiePair(d, cand.f, p.f)) ? 0 : 1;
          const sc = [pairBoost, b2b, load, cand.idx];
          if (!bestScore || sc[0] < bestScore[0] || (sc[0] === bestScore[0] && (sc[1] < bestScore[1] || (sc[1] === bestScore[1] && (sc[2] < bestScore[2] || (sc[2] === bestScore[2] && sc[3] < bestScore[3])))))) {
            bestScore = sc;
            bestI = i;
          }
        }
        if (bestI < 0) break;
        const pick = pool.splice(bestI, 1)[0];
        placed.push(pick);
        if (bestScore[1] > 0) backToBack += bestScore[1];
        pick.ps.forEach((p) => {
          waveSet.add(p);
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
        wavePlayers.set(wave, waveSet);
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
  autoSchedule,
  toMins,
  fmtMins,
};
