// 「安排时间场地」保存前的冲突与不连打校验（只在小程序端；只提示，不拦截，保存照常走 setFixtureSlot）。
// 默认调用（不传 opts）：查同一活动里、同一天、同一个明确开打时间、还没结束的场次：
//   · 场地冲突：两场单独排在同一片场地（只比较单场安排里选的场地；没单独排场地、只沿用活动场地的不算）
//   · 球员冲突：同一位球员同时在两场（按用户 ID，双打四位都查；对阵待定的一方只查已确定的）
// 传入 opts（{ stepMins, gapMins, courtTypes, checkBackToBack }）时，额外重校验：
//   · 固定单打 / 双打场地类型约束（courtTypes 标记的场地不匹配本场类型）
//   · 时间窗重叠（同场 / 同人开打间隔小于单场时长 + 场次间隔）
//   · 选手 / 队伍不连打（同一人 / 队在相邻波次已有场次，中间不足间隔一场，刚打完的也算；对手没定的看上一轮对应的场次）
//   · 前后轮次不倒序（要等的那几场还没打完就开打，或后面轮次开打时这场还没打完；跨天也查，跨天的没填时间也算，只列最要紧的一场）
const E = require('./event');
const ID = require('./ident');
const AS = require('./auto-slot');

// d：活动；matches：这个活动的比赛记录；uidOf：参加名 → 用户 ID（ID.drawUids）；key：正在编辑的场次；slot：要保存的 { date, time, court }
function slotConflicts(d, matches, uidOf, key, slot, opts) {
  const s = slot || {};
  const hasOpts = !!(opts && typeof opts === 'object');
  const date = s.date || (d && d.date) || '', time = s.time || '';
  const court = E.courtOf(s.court);
  if (!d) return [];
  const list = E.scheduleOf(d, matches || []);
  const self = list.find((x) => x.key === key);
  if (!self) return [];

  const out = [];
  const labelOf = (x, side) => {
    const T = side === 'a' ? 'A' : 'B';
    if (x.tie && !x.tie.shown) return x.tie['tbd' + T] ? x.tie['label' + T] || '待定' : x.tie[side] || '待定';
    return x['tbd' + T] ? x['label' + T] || '待定' : x[side];
  };

  // 固定单打 / 双打场地类型校验（仅传入 opts.courtTypes 时检查）
  if (hasOpts && court && opts.courtTypes) {
    const ct = opts.courtTypes[court];
    const mt = AS.matchTypeOf(d, self);
    if ((ct === 's' || ct === 'd') && ct !== mt) {
      const ctLabel = ct === 's' ? '固定单打' : '固定双打';
      const mtLabel = mt === 's' ? '单打' : '双打';
      out.push({
        key: self.key, stage: self.stage,
        a: labelOf(self, 'a'), b: labelOf(self, 'b'),
        reasons: [`${court}已设为${ctLabel}场地，本场为${mtLabel}`],
        court: false, courtType: true, backToBack: false, players: [],
      });
    }
  }

  const step = hasOpts ? Math.max(10, Number(opts.stepMins) || AS.defaultStep(d)) : 0;
  const gap = hasOpts ? Math.max(0, Number(opts.gapMins) || 0) : 0;
  const waveStep = step + gap;

  // 前后轮次倒序：这场要等的里面最晚打的（wait）、要等这场的里面最早打的（late）
  let wait = null, late = null;
  const misplaced = new Set();
  const startOf = (x) => AS.slotDay(d, x.slot) + ' ' + x.slot.time;
  if (hasOpts && !self.done) list.forEach((x) => {
    if (x.key === key || x.done || !x.slot) return;
    const isWait = AS.tooEarly(d, x.slot, s, waveStep) && AS.mustPrecede(d, x, self);
    const isLate = AS.tooEarly(d, s, x.slot, waveStep) && AS.mustPrecede(d, self, x);
    if (isWait && (!wait || startOf(x) > startOf(wait))) wait = x;
    if (isLate && (!late || startOf(x) < startOf(late))) late = x;
    if (isWait || isLate) misplaced.add(x.key);
  });
  const addOrder = () => [[wait, '前面', '才开打，这时还没打完'], [late, '后面', '就开打，来不及先打完这场']].forEach(([x, which, tail]) => {
    if (!x) return;
    const xDay = AS.slotDay(d, x.slot), day = xDay === date ? '' : E.dayText(xDay);
    const reason = x.slot.time ? `${which}的轮次 ${[day, x.slot.time].filter(Boolean).join(' ')} ${tail}` : `${which}的轮次排在 ${day}，${tail.split('，')[1]}`;
    const hit = out.find((h) => h.key === x.key);
    if (hit) { hit.reasons.push(reason); hit.order = true; return; }
    out.unshift({ // 放最前面，不被「另外还有 N 条」折起来
      key: x.key, stage: x.stage, a: labelOf(x, 'a'), b: labelOf(x, 'b'), time: x.slot.time,
      reasons: [reason], court: false, courtType: false, backToBack: false, order: true, players: [],
    });
  });

  if (!date || !time) { addOrder(); return out; }

  const people = (x) => {
    const names = x.tie && !x.tie.shown
      ? (x.tie.tbdA ? [] : E.membersOf(d, x.tie.a)).concat(x.tie.tbdB ? [] : E.membersOf(d, x.tie.b))
      : (x.aMembers || []).concat(x.bMembers || []);
    const ids = ID.idsFor(names, uidOf);
    const map = {};
    names.forEach((n, i) => {
      if (!n) return;
      const k = ids[i] ? ids[i] : (hasOpts ? 'n:' + n : '');
      if (k && !map[k]) map[k] = n;
    });
    return map;
  };

  const mine = people(self);
  const selfMins = AS.toMins(time);
  const checkB2B = hasOpts && opts.checkBackToBack !== false && waveStep > 0 && d.mode !== 'rotation'; // 四人轮转每轮都是同样 4 个人，不查连打

  list.forEach((x) => {
    if (x.key === key) return;
    const t = x.slot || {};
    if (!t.time) return;
    const xDate = t.date || d.date || '';
    // 打完的只在传了 opts 时查：原定比这场早的，看是不是同一批人刚打完；提前打完的、弃权和成绩取消的不算
    if (x.done && (!hasOpts || AS.toMins(t.time) > selfMins || x.outcome === 'walkover' || x.outcome === 'void')) return;
    if (xDate !== date) return;
    const xMins = AS.toMins(t.time);
    const sameExact = t.time === time;
    const diff = selfMins >= 0 && xMins >= 0 ? Math.abs(xMins - selfMins) : (sameExact ? 0 : Infinity);
    const overlap = hasOpts && waveStep > 0 ? diff < waveStep : sameExact;
    const adjacent = checkB2B && diff >= waveStep && diff < 2 * waveStep;
    if (!overlap && !adjacent) return;

    const reasons = [];
    const xCourt = E.courtOf(t.court);
    const sameTie = !!(self.tie && x.tie && self.tie.key === x.tie.key);
    const sameTieUnshown = !!(sameTie && (!self.tie.shown || !x.tie.shown));
    let isCourt = false;
    let isB2B = false;
    let both = [];

    if (overlap) {
      if (court && xCourt === court && (!x.done || sameExact)) { // 打完了场地就空出来了
        isCourt = true;
        reasons.push(sameExact ? `同一片场地（${court}）` : `同一片场地（${court}，${t.time} 时间重叠）`);
      }
      const theirs = sameTieUnshown ? {} : people(x);
      both = Object.keys(mine).filter((u) => theirs[u]).map((u) => mine[u]);
      if (both.length) {
        if (sameExact || !x.done) reasons.push(sameExact ? `${both.join('、')} 同时在这两场` : `${both.join('、')} 时间重叠（${t.time}）`);
        else if (checkB2B) { isB2B = true; reasons.push(`${both.join('、')} 会连打（${t.time} 那场刚打完）`); }
      }
    } else if (adjacent && !sameTie) {
      // 遭遇赛同一次对抗的单打和双打不是同一批人，不算连打
      const theirs = people(x);
      both = Object.keys(mine).filter((u) => theirs[u]).map((u) => mine[u]);
      if (both.length) {
        isB2B = true;
        reasons.push(`${both.join('、')} 会连打（${t.time} ${x.done ? '那场刚打完' : '有相邻场次'}）`);
      } else if (!misplaced.has(x.key) && (AS.feedsInto(d, x, self) || AS.feedsInto(d, self, x))) {
        isB2B = true;
        reasons.push(`晋级的人可能连打（${t.time} 有相邻场次）`);
      }
    }

    if (reasons.length) {
      out.push({
        key: x.key, stage: x.stage,
        a: labelOf(x, 'a'), b: labelOf(x, 'b'),
        time: t.time,
        reasons, court: isCourt, courtType: false, backToBack: isB2B, players: both,
      });
    }
  });

  addOrder();
  return out;
}

// 弹窗里的说明：哪几场、为什么（最多列 3 场）
const SHOW_MAX = 3;
function conflictText(hits, slot, d) {
  const s = slot || {};
  const when = [E.dayText(s.date || (d && d.date) || ''), s.time].filter(Boolean).join(' ');
  const onlySameTime = hits.every((h) => !h.backToBack && !h.courtType && !h.order && (!h.time || h.time === s.time));
  const lines = hits.slice(0, SHOW_MAX).map((h) => {
    if (h.courtType) return `· ${h.reasons.join('；')}`;
    const timeTag = !onlySameTime && h.time && h.time !== s.time ? `${h.time} ` : '';
    return `· ${timeTag}${h.stage}：${h.a} vs ${h.b}\n  ${h.reasons.join('；')}`;
  });
  if (hits.length > SHOW_MAX) lines.push(`另外还有 ${hits.length - SHOW_MAX} 条提醒`);
  return (onlySameTime ? `${when} 已经排了：\n` : `${when || '当前安排'} 检测到以下问题：\n`) + lines.join('\n');
}

module.exports = { slotConflicts, conflictText };
