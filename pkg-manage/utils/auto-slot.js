// 活动「一键智能排场」（纯计算，不读写数据库）：
//   按可用场地、开打时间、单场时长、场次间隔自动排定未完赛场次，按优先级满足约束与偏好：
//   - 硬约束（必须满足）：
//     1. 同场/同人不撞场：同一时间同一片场地只排 1 场；同一位球员（优先按 uid，无 uid 按名字）同一时间不出现在两场（遭遇赛同一次未公布对抗的 1 单 1 双允许并行）
//     2. 选手 / 队伍不连打（默认严格开启）：同一选手 / 队伍不能连续排在相邻波次，中间至少间隔一场（避不开时自动插入轮休波次；遭遇赛同对抗 1 单 1 双非同一批人不算连打）；
//        对手没定的淘汰赛场次按「可能晋级到这一场的人」算（feedsInto），和上一轮之间也留出休息
//     3. 固定场地类型约束：标记为固定单打 / 固定双打的场地只排对应类型场次，无匹配场地时明确提示排程失败
//     4. 阶段顺序：小组赛全部波次结束后再排淘汰赛；淘汰赛按轮次逐波推进，绝不倒挂；前面阶段有没排进去的，后面的阶段先不排；
//        别的日子也算：前面轮次排在更晚的日子，或后面轮次排在更早的日子，这天就不排
//     5. 「仅排未安排」不动手动填的日期、时间和场地：只填了时间的，在那个时间补一片空场地；只选了场地的，在那片场地上补时间；填了别的日期的跳过
//        （不在这次可用场地里、和分区或固单 / 固双对不上的也照用，别的场次不会排到可用场地以外）
//     6. 已经打完的场次照占当时的场地，刚打完的人同样要歇一波
//   - 优化偏好（尽量满足，无法满足时自动放宽并输出提示）：
//     1. 同半区 / 同分组优先安排在相邻编号场地、尽量集中（也可切到「按小组 / 半区」强制固定场地）；遭遇赛同一次对抗的单打、双打尽量同时开打、场地挨着
//     2. 场地均衡利用：各场地场次数量尽量平均，避免集中在少数场地
const E = require('../../utils/event');

const STEP_OPTS = [20, 25, 30, 40, 45];
const GAP_OPTS = [0, 5, 10, 15];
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

const courtNum = (c) => COURT_OPTS.indexOf(c) + 1;

function matchTypeOf(d, f) {
  if (f && f.tie && (f.tie.sub === 's' || f.tie.sub === 'd')) return f.tie.sub;
  if (E.isRedblue(d)) return E.ruleFor(d, f && f.key).type === 'double' ? 'd' : 's'; // 红蓝对抗单双打混着排，看这一场
  return d && d.type === 'double' ? 'd' : 's';
}

function normalizeCourtTypes(courts, raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  (courts || []).forEach((c) => {
    const v = raw[c];
    if (v === 's' || v === 'd') out[c] = v;
  });
  return out;
}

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
  if (E.isRedblue(d)) return 0; // 场次之间没有先后依赖
  const k = String(f.key || '');
  if (/^g\d+-/.test(k)) return 0;
  const r = Number.isFinite(f.round) ? f.round : 0;
  return 10 + r;
}

function sameTiePair(d, a, b) {
  return !!(d && d.type === 'team' && a && b && a.tie && b.tie && a.tie.key === b.tie.key && a.key !== b.key);
}

// 淘汰赛每一场的两方来自哪些小组：direct = 直接从小组出线进来的（首轮，或首轮轮空直接进后面轮次的），any = 往前追到底要等哪些小组打完。
// 认不出是哪组的（最佳第 N 名），或只取第 1 名又开了空位补人、名字要等全部小组打完才一起填的（见 E.koLines），算全部小组。活动对象没换就用算过的
const koMemo = new WeakMap();
function koSources(d) {
  const hit = koMemo.get(d);
  if (hit && hit.groups === d.groups && hit.withdrawals === d.withdrawals) return hit.out;
  const groups = d.groups || [], every = groups.map((g, i) => i), out = {};
  const groupsOf = (x) => {
    if (x.bye) return [];
    const i = groups.findIndex((g) => String(x.label || '').startsWith(String(g.name).replace(/\s*组$/, '') + ' 组第 '));
    return i >= 0 ? [i] : every;
  };
  const rounds = d.mode === 'groups_ko' && groups.length ? E.knockoutFor(d, []).rounds : [];
  const together = d.advance === 1 && !!rounds.length && rounds[0].matches.some((m) => [m.a, m.b].some((x) => /^最佳第/.test(x.label || '')));
  rounds.forEach((rd, r) => rd.matches.forEach((m, i) => {
    const side = (s, k) => {
      if (!r) { const own = groupsOf(m[s]); return { direct: own, any: together && own.length ? every : own }; }
      const from = rounds[r - 1].matches[i * 2 + k], src = out[from.key];
      return { direct: from.hasBye ? src.a.direct.concat(src.b.direct) : [], any: src.a.any.concat(src.b.any) };
    };
    out[m.key] = { a: side('a', 0), b: side('b', 1) };
  }));
  koMemo.set(d, { groups: d.groups, withdrawals: d.withdrawals, out });
  return out;
}

const KO_KEY = /^(k?)(\d+)-(\d+)[sd]?$/;
// 小组赛 prev 的结果会不会决定淘汰赛 next 还没定的一方；how 见 koSources
function groupDecides(d, prev, n, src, how) {
  const g = /^g(\d+)-/.exec(String(prev.key || ''));
  if (!g || n[1] !== 'k') return false;
  const from = koSources(d)[`k${n[2]}-${n[3]}`];
  if (!from) return false;
  return (!!src.tbdA && from.a[how].includes(Number(g[1]))) || (!!src.tbdB && from.b[how].includes(Number(g[1])));
}

// next 还没定的一方会不会由 prev 的人晋级上来：淘汰赛看上一轮对应的两场，小组赛看 TA 那个小组。
// wide：排场用，淘汰赛首轮和全部小组赛之间都歇一波（小组赛本来就全部排完才排淘汰赛）；改单场、预览提醒不传，只看真正会进这一场的小组
function feedsInto(d, prev, next, wide) {
  if (!d || !prev || !next) return false;
  const n = KO_KEY.exec(String(next.key || ''));
  if (!n) return false;
  const src = next.tie || next;
  const p = KO_KEY.exec(String(prev.key || ''));
  if (!p) {
    if (wide && n[1] === 'k' && Number(n[2]) === 0) return /^g\d+-/.test(String(prev.key || '')) && !!(src.tbdA || src.tbdB);
    return groupDecides(d, prev, n, src, 'direct');
  }
  if (p[1] !== n[1] || Number(p[2]) + 1 !== Number(n[2]) || Number(p[3]) >> 1 !== Number(n[3])) return false;
  return !!(Number(p[3]) % 2 ? src.tbdB : src.tbdA);
}

// next 要不要等 prev 打完才能开打（不止上一轮：1/4 决赛之后还有决赛）：只看真正会打进这一场的小组、场次
function mustPrecede(d, prev, next) {
  if (!d || !prev || !next) return false;
  const n = KO_KEY.exec(String(next.key || ''));
  if (!n) return false;
  const src = next.tie || next;
  const p = KO_KEY.exec(String(prev.key || ''));
  if (!p) return groupDecides(d, prev, n, src, 'any');
  const gap = Number(n[2]) - Number(p[2]);
  if (p[1] !== n[1] || gap < 1) return false;
  const from = Number(p[3]) >> (gap - 1); // prev 的人打到 next 的上一轮时在第几场
  return from >> 1 === Number(n[3]) && !!(from % 2 ? src.tbdB : src.tbdA);
}

// 安排 next 开打时 prev 是不是还没打完：不同日期的只比日期（没填时间也算），同一天的要两边都有时间
const slotDay = (d, s) => (s && (s.date || (s.time && d.date))) || '';
function tooEarly(d, prev, next, waveStep) {
  const a = slotDay(d, prev), b = slotDay(d, next);
  if (!a || !b) return false;
  if (a !== b) return b < a;
  return !!prev.time && !!next.time && toMins(next.time) - toMins(prev.time) < waveStep;
}

// 这一场属于哪个分区：小组赛按小组（g0、g1…），淘汰赛按上下半区（up / down）；决赛、第 3、4 名、红蓝对抗不分区
function zoneOf(d, key) {
  const k = String(key || '');
  if (!d) return '';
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
const HALF_NAME = { up: '上半区', down: '下半区' };

// 场地默认怎么分：按顺序平均分成连着的几段（8 队淘汰赛 1～4 号场 → 上半区 1、2，下半区 3、4），场地不够就轮着共用；
// 遭遇赛小组多、场地少时两片一段，单打、双打才能同时打；若标记了固定单打/双打场地导致某段缺单打或双打场地，则按单双配对切分
function splitCourts(d, zones, courts, courtTypes) {
  const out = {};
  const types = normalizeCourtTypes(courts, courtTypes);
  const hasTypes = Object.keys(types).length > 0;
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
    // 遭遇赛设了固定单/双打场地（如 1、2 固单，3、4 固双）：连续切分会有一组全单、一组全双，改按单双各分一片配对
    const needBoth = d && d.type === 'team' && hasTypes && parts > 1
      && courts.some((c) => types[c] !== 'd') && courts.some((c) => types[c] !== 's');
    const broken = needBoth && chunks.some((ch) => !ch.some((c) => types[c] !== 'd') || !ch.some((c) => types[c] !== 's'));
    if (broken) {
      const sList = courts.filter((c) => types[c] === 's');
      const dList = courts.filter((c) => types[c] === 'd');
      const mList = courts.filter((c) => !types[c]);
      // 先保证每一份单打、双打都有场地（一片固单配一片固双，配不上的给一片普通场地），剩下的补给片数最少的
      const pairs = Math.min(sList.length, dList.length);
      const pairCount = Math.min(list.length, Math.max(1, pairs + mList.length));
      const balanced = Array.from({ length: pairCount }, (_, i) => (i < pairs ? [sList.shift(), dList.shift()] : [mList.shift()]));
      sList.concat(dList, mList).forEach((c) => {
        balanced.reduce((min, ch) => (ch.length < min.length ? ch : min)).push(c);
      });
      balanced.forEach((ch) => ch.sort((a, b) => COURT_OPTS.indexOf(a) - COURT_OPTS.indexOf(b)));
      list.forEach((z, i) => { out[z.id] = balanced[i % pairCount].slice(); });
      return;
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

function cmpTuple(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function autoSchedule(d, matches, uidOf, opts) {
  const o = opts || {};
  const empty = {
    slots: {}, clearSlots: {}, list: [], waves: [],
    count: 0, kept: 0, away: 0, otherDays: 0, noCourt: 0, fixedClash: 0, fixedB2B: 0, fixedOrder: 0,
    overflow: 0, blocked: 0, held: 0, waitDay: 0, pastDay: 0,
    typeBlocked: 0, missingTypes: [], zoneBlocked: 0, zoneMissing: [],
    restWaves: 0, zoneRelaxed: 0, courtLoads: [], loadSpread: 0, hints: [],
    startTime: '', endTime: '', finishTime: '', backToBack: 0, maybeBackToBack: 0,
  };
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
  const gap = Math.max(0, Math.min(60, Number(o.gapMins) || 0));
  const waveStep = step + gap;
  const overwrite = !!o.overwrite;
  const strictNoB2B = o.strictNoBackToBack !== false;
  const fallbackCourt = E.courtOf(d.venue);
  const courtTypes = normalizeCourtTypes(courts, o.courtTypes);
  const typeOk = (f, court) => { const ct = courtTypes[court]; return !ct || ct === matchTypeOf(d, f); };

  // 分区固定场地（layout === 'zone'）与半区理想相邻段（智能排列软偏好用）
  const zones = zonesOf(d, matches);
  const targetCourts = splitCourts(d, zones, courts, courtTypes);
  const zoneCourts = {};
  if (o.layout === 'zone') {
    const given = o.zoneCourts || {};
    zones.forEach((z) => {
      const own = courts.filter((c) => (given[z.id] || []).includes(c));
      zoneCourts[z.id] = own.length ? own : targetCourts[z.id];
    });
  }
  const courtOk = (f, court) => { const own = zoneCourts[zoneOf(d, f.key)]; return !own || own.includes(court); };

  const all = E.scheduleOf(d, matches || []);
  const fixed = [];
  const pending = [];
  const dated = []; // 手动填了日期或时间、这次不动的（含别的日期的）
  const played = []; // 这天已经打完的：照占当时的场地
  let otherDays = 0; // 排在别的日期的（填没填时间都算）
  let away = 0; // 只填了别的日期、没填时间的：原样留着，等给那天排场时再排
  let laterFrom = Infinity; // 排在更晚日子的最早阶段：它后面的阶段这天不排
  let earlierTo = -1; // 排在更早日子的最晚阶段：它前面的阶段这天不排
  all.forEach((f, idx) => {
    const s = f.slot || null;
    const x = { f, idx, phase: phaseOf(d, f), zone: zoneOf(d, f.key), mType: matchTypeOf(d, f), ps: playersOf(d, f, uidOf) };
    const day = slotDay(d, s);
    const otherDay = !!(date && day && day !== date);
    if (f.done) {
      const mins = toMins(s && s.time);
      if (mins >= 0 && !otherDay && f.outcome !== 'walkover' && f.outcome !== 'void') played.push(Object.assign(x, { mins, court: E.courtOf(s.court) || fallbackCourt }));
      return;
    }
    if (otherDay) otherDays++;
    if (overwrite || !s) { pending.push(x); return; }
    if (otherDay) {
      if (day > date) laterFrom = Math.min(laterFrom, x.phase);
      else earlierTo = Math.max(earlierTo, x.phase);
    }
    if (s.time || otherDay) dated.push(x);
    if (s.time) fixed.push(x);
    else if (otherDay) away++;
    else pending.push(Object.assign(x, { pin: E.courtOf(s.court), day: s.date }));
  });

  // 这次会用到的全部场地：可用场地，加上手动选过、但不在可用场地里的
  const lanes = COURT_OPTS.filter((c) => courts.includes(c) || pending.some((x) => x.pin === c));
  const canUse = (x, court) => (x.pin ? court === x.pin : courts.includes(court) && courtOk(x.f, court) && typeOk(x.f, court));

  // 记录同日已保留场次的开打分钟数、场地与阶段：按时间窗重叠（|mins - fixedMins| < waveStep）防撞场、防阶段倒挂
  const fixedSameDay = [];
  const initCourtLoad = {};
  lanes.forEach((c) => { initCourtLoad[c] = 0; });
  fixed.forEach((x) => {
    const s = x.f.slot;
    const fd = s.date || d.date || '';
    if (date && fd && fd !== date) return;
    const fm = toMins(s.time);
    if (fm < 0) return;
    const own = E.courtOf(s.court);
    fixedSameDay.push(Object.assign({}, x, { mins: fm, court: own, own })); // own：这一场自己选的，不含沿用的活动场地
  });
  // 只填了时间的沿用活动场地；那片场地那个时间已经有别的场次了（同时开打的只有第一场能沿用），后面的留给下面补一片空着的
  if (fallbackCourt) {
    fixedSameDay.filter((x) => !x.own).forEach((x) => {
      if (!fixedSameDay.concat(played).some((y) => y !== x && y.court === fallbackCourt && Math.abs(y.mins - x.mins) < waveStep)) x.court = fallbackCourt;
    });
  }
  fixedSameDay.forEach((x) => { if (x.court && initCourtLoad[x.court] !== undefined) initCourtLoad[x.court]++; });

  // 只填了时间、没有场地的：时间不动，补一片那个时间空着的场地（优先本区、场次少的）；没有合适的就原样留着
  const filled = [];
  fixedSameDay.filter((x) => !x.court).forEach((x) => {
    const busy = new Set(fixedSameDay.concat(played).filter((y) => Math.abs(y.mins - x.mins) < waveStep).map((y) => y.court));
    const own = targetCourts[x.zone] || courts;
    const rank = (c) => [own.includes(c) ? 0 : 1, initCourtLoad[c], courtNum(c)];
    const court = courts.filter((c) => !busy.has(c) && courtOk(x.f, c) && typeOk(x.f, c)).sort((a, b) => cmpTuple(rank(a), rank(b)))[0];
    if (!court) return;
    x.court = court;
    x.own = court;
    initCourtLoad[court]++;
    filled.push(x);
  });
  const kept = fixed.length + away - filled.length;

  const noCourt = fixedSameDay.filter((x) => !x.court).length; // 只填了时间、那个时间没有能用的场地

  // 手动排好的场次之间本来就撞场 / 连打 / 前后轮次倒序的：不去动它，但预览里不能说「零冲突不连打」。口径和改单场的提醒一样（沿用活动场地的不算撞场）
  let fixedClash = 0;
  let fixedB2B = 0;
  fixedSameDay.forEach((x, i) => fixedSameDay.slice(i + 1).forEach((y) => {
    const diff = Math.abs(x.mins - y.mins);
    if (diff >= 2 * waveStep) return;
    const share = !sameTiePair(d, x.f, y.f) && sharePlayer(x.ps, y.ps);
    if (diff < waveStep) { if (share || (x.own && x.own === y.own)) fixedClash++; }
    else if (share || (x.mins < y.mins ? feedsInto(d, x.f, y.f) : feedsInto(d, y.f, x.f))) fixedB2B++;
  }));
  const fixedBad = fixedClash + (strictNoB2B ? fixedB2B : 0);
  const fixedOrder = dated.filter((y) => dated.some((x) => mustPrecede(d, x.f, y.f) && tooEarly(d, x.f.slot, y.f.slot, waveStep))).length;
  const fixedHint = [
    fixedOrder ? `手动排好的场次里有 ${fixedOrder} 场排在前面的轮次打完之前` : '',
    fixedBad ? `手动排好的场次里有 ${fixedBad} 处撞场${strictNoB2B ? '或连打' : ''}` : '',
  ].filter(Boolean);
  const facts = { kept, away, otherDays, noCourt, fixedClash, fixedB2B, fixedOrder };

  if (!pending.length && !filled.length) {
    return Object.assign({}, empty, facts, { hints: fixedHint, startTime: fmtMins(baseMins) });
  }

  // 硬约束预检：没有任何可用场地能接的场次不空转，直接报原因——可用场地里就没有这个类型（typeBlocked），或者有、但没分给这个分区（zoneBlocked）
  const schedPending = [];
  const typeBlockedItems = [];
  const zoneBlockedItems = [];
  pending.forEach((x) => {
    if (lanes.some((c) => canUse(x, c))) schedPending.push(x);
    else (courts.some((c) => typeOk(x.f, c)) ? zoneBlockedItems : typeBlockedItems).push(x);
  });
  const typesIn = (items) => Array.from(new Set(items.map((x) => x.mType)));

  const conflictWithItems = (cand, placed) => placed.some((p) => {
    if (sameTiePair(d, cand.f, p.f)) return false;
    return sharePlayer(cand.ps, p.ps);
  });

  const rowOf = (x, day, time, court) => ({
    key: x.f.key, stage: x.f.stage, zone: x.zone, mType: x.mType,
    a: labelSide(x.f, 'a'), b: labelSide(x.f, 'b'), date: day, time, court,
  });

  // 用指定策略（zoneAnchor：半区锚定相邻段；waveCluster：同波次同组集中）排一个完整方案
  const runStrategy = (strategy) => {
    const phases = Array.from(new Set(schedPending.map((x) => x.phase))).sort((a, b) => a - b);
    const scheduledCount = {};
    const courtLoad = Object.assign({}, initCourtLoad);
    const waveItems = new Map();
    const startedTies = new Set();
    const slots = {};
    const clearSlots = {};
    const list = [];
    filled.forEach((x) => {
      const s = x.f.slot;
      slots[x.f.key] = { date: s.date || '', time: s.time, court: x.court };
      list.push(rowOf(x, s.date || date, s.time, x.court));
    });
    let minWaveForPhase = 0;
    let overflow = 0;
    let blocked = 0;
    let held = 0;
    let waitDay = 0;
    let pastDay = 0;
    let stuckPhase = Infinity; // 有场次没排进去的最早阶段：它后面的阶段都先不排，免得淘汰赛排到小组赛前面
    let backToBack = 0;
    let maybeBackToBack = 0;
    let restWaves = 0;
    let zoneRelaxed = 0;
    let maxWaveUsed = -1;

    const markOverflow = (rem) => {
      overflow += rem.length;
      rem.forEach((x) => { stuckPhase = Math.min(stuckPhase, x.phase); });
      if (overwrite && d.slots) {
        rem.forEach((x) => { if (d.slots[x.f.key]) clearSlots[x.f.key] = null; });
      }
    };
    markOverflow(typeBlockedItems.concat(zoneBlockedItems));

    for (const ph of phases) {
      fixedSameDay.forEach((x) => {
        if (x.phase < ph) {
          const afterWave = Math.ceil((x.mins + waveStep - baseMins) / waveStep);
          if (afterWave > minWaveForPhase) minWaveForPhase = afterWave;
        }
      });
      const deadline = Math.min(...fixedSameDay.filter((x) => x.phase > ph).map((x) => x.mins));
      const pool = schedPending.filter((x) => x.phase === ph);
      if (ph > laterFrom || ph < earlierTo || ph > stuckPhase) {
        if (ph > laterFrom) waitDay += pool.length;
        else if (ph < earlierTo) pastDay += pool.length;
        else held += pool.length;
        markOverflow(pool);
        continue;
      }
      let wave = minWaveForPhase;
      let lastWaveUsed = minWaveForPhase - 1;
      let emptyWithNoPrev = 0;

      while (pool.length) {
        const mins = baseMins + wave * waveStep;
        if (mins + waveStep > deadline) {
          blocked += pool.length;
          markOverflow(pool);
          break;
        }
        if (mins > MAX_MINS) {
          markOverflow(pool);
          break;
        }
        const timeStr = fmtMins(mins);
        const overlapping = fixedSameDay.filter((x) => Math.abs(x.mins - mins) < waveStep);
        const playedNow = played.filter((x) => Math.abs(x.mins - mins) < waveStep);
        const busyCourts = new Set();
        overlapping.concat(playedNow).forEach((x) => { if (x.court) busyCourts.add(x.court); });
        const freeCourts = lanes.filter((c) => !busyCourts.has(c));
        if (!freeCourts.length) { wave++; continue; }

        // 相邻上一波次 + 紧邻下一波次的已固定场次，共同作为「不连打」检查窗口
        const prevMins = mins - waveStep;
        const nextMins = mins + waveStep;
        const prev = (waveItems.get(wave - 1) || []).concat(
          fixedSameDay.filter((x) => !overlapping.includes(x) && Math.abs(x.mins - prevMins) < waveStep),
          played.filter((x) => !playedNow.includes(x) && x.mins < mins && Math.abs(x.mins - prevMins) < waveStep)
        );
        const nextFixed = fixedSameDay.filter((x) => !overlapping.includes(x) && Math.abs(x.mins - nextMins) < waveStep);
        const adj = prev.concat(nextFixed);
        const placed = overlapping.concat(playedNow.filter((x) => x.mins <= mins)); // 原定更晚、已经提前打完的不挡人，只占场地
        const waveAssigned = []; // { item, court }
        const avail = freeCourts.slice();

        let usedAny = false;
        while (avail.length && pool.length) {
          let bestI = -1;
          let bestCi = -1;
          let bestScore = null;
          let bestB2B = 0;
          let bestMaybe = false;
          let bestRelaxed = false;

          for (let i = 0; i < pool.length; i++) {
            const cand = pool[i];
            if (conflictWithItems(cand, placed)) continue;

            // 硬约束 ①：选手 / 队伍不连打（同一次遭遇赛对抗的单双打不是同一批人，不算连打）
            const adjOthers = adj.filter((x) => !sameTiePair(d, cand.f, x.f));
            let b2b = 0;
            let pLoad = 0;
            cand.ps.forEach((p) => {
              if (adjOthers.some((x) => x.ps.has(p))) b2b++;
              pLoad += scheduledCount[p] || 0;
            });
            // 对手没定的：晋级上来的人刚打完上一轮（或紧接着要打下一轮），同样算连打
            const maybe = adjOthers.some((x) => feedsInto(d, x.f, cand.f, true) || feedsInto(d, cand.f, x.f, true));
            if (strictNoB2B && (b2b > 0 || maybe)) continue;

            const pairPlaced = waveAssigned.find((w) => sameTiePair(d, cand.f, w.item.f));
            const pairBoost = (cand.f.tie && startedTies.has(cand.f.tie.key)) || pairPlaced ? 0 : 1;
            const z = cand.zone;
            const zTarget = z && targetCourts[z] ? targetCourts[z] : null;
            const sameZonePlaced = z ? waveAssigned.filter((w) => w.item.zone === z) : [];
            const anyZonedPlaced = waveAssigned.some((w) => !!w.item.zone);

            for (let ci = 0; ci < avail.length; ci++) {
              const court = avail[ci];
              if (!canUse(cand, court)) continue;

              const cNum = courtNum(court);
              const pairDist = pairPlaced ? Math.abs(cNum - courtNum(pairPlaced.court)) : 0;

              let zoneScore = 0;
              let relaxed = false;
              if (z) {
                const distTarget = zTarget ? Math.min(...zTarget.map((tc) => Math.abs(cNum - courtNum(tc)))) : 0;
                const inTarget = !zTarget || zTarget.includes(court);
                if (strategy === 'waveCluster' && o.layout !== 'zone') {
                  if (anyZonedPlaced) {
                    if (sameZonePlaced.length) {
                      const distSame = Math.min(...sameZonePlaced.map((w) => Math.abs(cNum - courtNum(w.court))));
                      zoneScore = distSame;
                    } else {
                      zoneScore = 100 + distTarget;
                    }
                  } else {
                    zoneScore = (inTarget ? 0 : 10) + distTarget;
                  }
                  if (!inTarget) relaxed = true;
                } else {
                  zoneScore = (inTarget ? 0 : 100) + distTarget;
                  if (sameZonePlaced.length) {
                    const distSame = Math.min(...sameZonePlaced.map((w) => Math.abs(cNum - courtNum(w.court))));
                    zoneScore += distSame;
                  }
                  if (!inTarget) relaxed = true;
                }
              }

              const cLoad = courtLoad[court] || 0;
              // 选好了场地的先占，免得那片被别的场次用掉、白等一波
              const sc = [pairBoost, b2b, cand.pin ? 0 : 1, pairDist, zoneScore, cLoad, pLoad, cand.idx, ci];
              if (!bestScore || cmpTuple(sc, bestScore) < 0) {
                bestScore = sc;
                bestI = i;
                bestCi = ci;
                bestB2B = b2b;
                bestMaybe = maybe;
                bestRelaxed = relaxed && !cand.pin;
              }
            }
          }

          if (bestI < 0) break;
          const pick = pool.splice(bestI, 1)[0];
          const court = avail.splice(bestCi, 1)[0];
          placed.push(pick);
          waveAssigned.push({ item: pick, court });
          if (pick.f.tie) startedTies.add(pick.f.tie.key);
          if (bestB2B > 0) backToBack += bestB2B;
          if (bestMaybe) maybeBackToBack++;
          if (bestRelaxed) zoneRelaxed++;
          courtLoad[court] = (courtLoad[court] || 0) + 1;
          pick.ps.forEach((p) => {
            scheduledCount[p] = (scheduledCount[p] || 0) + 1;
          });
          const slot = { date: pick.day || (date === (d.date || '') ? '' : date), time: timeStr, court };
          slots[pick.f.key] = slot;
          list.push(rowOf(pick, date, timeStr, court));
          usedAny = true;
        }

        if (usedAny) {
          waveItems.set(wave, placed);
          lastWaveUsed = wave;
          if (wave > maxWaveUsed) maxWaveUsed = wave;
          emptyWithNoPrev = 0;
        } else {
          // 没排进任何场次：若是因上一波次不连打引起，记一次自动轮休波次并前进到下一波
          const around = overlapping.length + playedNow.length;
          if (strictNoB2B && adj.length > 0 && !around) restWaves++;
          if (!adj.length && !around) {
            emptyWithNoPrev++;
            if (emptyWithNoPrev >= 2) { markOverflow(pool); break; }
          }
        }
        wave++;
        if (wave > 200) { markOverflow(pool); break; }
      }
      minWaveForPhase = Math.max(minWaveForPhase, lastWaveUsed + 1);
    }

    const loadVals = courts.map((c) => courtLoad[c] || 0);
    const loadSpread = loadVals.length ? Math.max(...loadVals) - Math.min(...loadVals) : 0;
    const courtLoads = lanes.map((c) => ({ court: c, count: courtLoad[c] || 0 }));
    return {
      slots, clearSlots, list, overflow, blocked, held, waitDay, pastDay, backToBack, maybeBackToBack, restWaves, zoneRelaxed,
      maxWaveUsed, loadSpread, courtLoads,
    };
  };

  // 智能排列且有多个分组/半区时，同时评估「半区锚定」与「同波次同组集中」两种策略，自动选综合最优
  const canCluster = o.layout !== 'zone' && zones.length > 1;
  const candA = runStrategy('zoneAnchor');
  const best = (() => {
    if (!canCluster) return candA;
    const candB = runStrategy('waveCluster');
    const scoreOf = (r) => [r.overflow, r.backToBack, r.maxWaveUsed, r.zoneRelaxed, r.loadSpread];
    return cmpTuple(scoreOf(candB), scoreOf(candA)) < 0 ? candB : candA;
  })();

  best.list.sort((x, y) => x.time.localeCompare(y.time) || COURT_OPTS.indexOf(x.court) - COURT_OPTS.indexOf(y.court));
  const waveMap = [];
  best.list.forEach((it) => {
    let g = waveMap[waveMap.length - 1];
    if (!g || g.time !== it.time) { g = { time: it.time, items: [] }; waveMap.push(g); }
    g.items.push({ key: it.key, stage: it.stage, zone: HALF_NAME[it.zone] || '', court: it.court, vs: `${it.a} vs ${it.b}` });
  });
  const firstTime = best.list.length ? best.list[0].time : fmtMins(baseMins);
  const lastTime = best.list.length ? best.list[best.list.length - 1].time : firstTime;
  const finishTime = best.list.length ? fmtMins(toMins(lastTime) + step) : firstTime;

  const hints = fixedHint.slice();
  if (noCourt) hints.push(`${noCourt} 场只填了时间，那时没有能用的场地`);
  if (away) hints.push(`${away} 场填了别的日期，这次不排`);
  if (overwrite && otherDays) hints.push(`${otherDays} 场原来排在别的日期，会一起改到这天`);
  if (best.restWaves > 0) hints.push(`为保证不连打，自动穿插了 ${best.restWaves} 轮休息`);
  if (o.layout !== 'zone' && best.zoneRelaxed > 0 && best.list.length > 0) {
    hints.push('部分场次为避免连打或均衡场地，已放宽同半区相邻限制');
  }
  if (best.loadSpread >= 2 && best.list.length > 0 && courts.length > 1) {
    const loads = best.courtLoads.filter((x) => courts.includes(x.court)).map((x) => x.count);
    hints.push(`各场地场次分布 ${Math.min(...loads)}～${Math.max(...loads)} 场`);
  }

  return Object.assign({}, facts, {
    slots: best.slots,
    clearSlots: best.clearSlots,
    list: best.list,
    waves: waveMap,
    count: best.list.length,
    overflow: best.overflow,
    blocked: best.blocked,
    held: best.held,
    waitDay: best.waitDay,
    pastDay: best.pastDay,
    typeBlocked: typeBlockedItems.length,
    missingTypes: typesIn(typeBlockedItems),
    zoneBlocked: zoneBlockedItems.length,
    zoneMissing: typesIn(zoneBlockedItems),
    restWaves: best.restWaves,
    zoneRelaxed: best.zoneRelaxed,
    courtLoads: best.courtLoads,
    loadSpread: best.loadSpread,
    hints,
    startTime: firstTime,
    endTime: lastTime,
    finishTime,
    backToBack: best.backToBack,
    maybeBackToBack: best.maybeBackToBack,
  });
}

module.exports = {
  STEP_OPTS,
  GAP_OPTS,
  COURT_OPTS,
  defaultStep,
  defaultCourts,
  matchTypeOf,
  feedsInto,
  mustPrecede,
  slotDay,
  tooEarly,
  normalizeCourtTypes,
  zonesOf,
  splitCourts,
  autoSchedule,
  toMins,
  fmtMins,
};
