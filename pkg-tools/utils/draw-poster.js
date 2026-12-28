// 活动高清对阵 / 战果长图绘制（纯本机 Canvas 2D，淡紫 × 网球黄绿 × TNNS Live 逐盘比分条风格，不上传云端）
//   支持全部 4 种活动形式：淘汰赛（bracket）、小组赛（groups）、小组赛＋淘汰赛（groups_ko）、红蓝对抗（redblue）。
const E = require('../../utils/event');
const C = require('../../utils/cup');
const H = require('../../utils/highlight');
const { colorOf, initialOf, isNormal } = require('../../utils/rules');

const W = 750;
const PAD = 36;
const CARD_W = W - PAD * 2; // 678
const FONT = '"PingFang SC", "Helvetica Neue", sans-serif';
const NUM_FONT = '"DIN Alternate", "Avenir Next Condensed", "PingFang SC", sans-serif';

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function fitText(ctx, text, maxW) {
  const s = String(text || '');
  if (!maxW || ctx.measureText(s).width <= maxW) return s;
  let out = s;
  while (out.length > 1 && ctx.measureText(out + '…').width > maxW) out = out.slice(0, -1);
  return out + '…';
}

function setColsOf(sets, side) {
  const opp = side === 'a' ? 'b' : 'a';
  const tbKey = side === 'a' ? 'tbA' : 'tbB';
  return (sets || []).map((s) => {
    const v = Number(s[side]), o = Number(s[opp]), tb = s[tbKey];
    return {
      v: Number.isFinite(v) ? String(v) : '',
      w: Number.isFinite(v) && Number.isFinite(o) && v > o,
      tb: tb !== undefined && tb !== null && tb !== '' ? String(tb) : '',
    };
  });
}

function formatWhen(d) {
  const day = E.dayText(d.date || '');
  return [day || d.date || '', d.startTime || ''].filter(Boolean).join(' ');
}

function formatPlace(d) {
  const parts = [];
  if (d.place && d.place.name) parts.push(d.place.name);
  else if (d.place && d.place.address) parts.push(d.place.address);
  if (d.venue) parts.push(d.venue);
  return parts.join(' · ');
}

// 整理绘图模型（纯数据，便于计算精准画布总高度和单测校验）
function scoreStrOf(sets) {
  const numOpt = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
  return (sets || []).map((s) => {
    const a = Number(s.a), b = Number(s.b);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return '';
    const ta = numOpt(s.tbA), tb = numOpt(s.tbB);
    const minTb = ta !== null && tb !== null ? Math.min(ta, tb) : null;
    return `${a}-${b}${minTb !== null ? `(${minTb})` : ''}`;
  }).filter(Boolean).join(' / ');
}

const hasTbNum = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
function isTiebreakSet(s) {
  // 对齐 utils/highlight.js（hasTb）：只认真实记录的抢七小分，不靠局分差 1 猜
  return !!(s && hasTbNum(s.tbA) && hasTbNum(s.tbB));
}

function buildModel(draw, matches, opts) {
  const d = draw || {};
  const ms = matches || [];
  const o = opts || {};
  const mode = o.mode === 'summary' ? 'summary' : (o.mode === 'compact' || o.compact ? 'compact' : 'full');
  const compact = mode === 'compact';
  // 外传名字（pkg-tools/utils/mask.js）：没同意公开展示的人写「球友」。nameOf 按个人换，双打队名按成员逐个换再拼起来
  const who = typeof o.nameOf === 'function' ? o.nameOf : null;
  const mem = (ent) => (who ? E.membersOf(d, ent).map(who) : E.membersOf(d, ent));
  const ent = (e) => (who && e ? E.teamLabel(mem(e)) : e);
  const cfg = E.cfgOf(d);
  const isDouble = cfg.type !== 'single'; // 双打、遭遇赛（三人一队）：按队算、表头写「队伍」
  const isTeam = E.isTeam(d);
  const isRb = E.isRedblue(d);
  const progress = E.progressOf(d, ms);
  const ended = !!d.endedAt;
  const allDone = progress.total > 0 && ((!!progress.champion && !progress.thirdPending) || progress.done === progress.total);

  const slotsMap = Object.create(null);
  const tieSlots = Object.create(null);
  E.scheduleOf(d, ms).forEach((item) => {
    if (!item || !item.key || !item.slotText) return;
    slotsMap[item.key] = item.slotText;
    if (item.tie && item.tie.key) (tieSlots[item.tie.key] = tieSlots[item.tie.key] || []).push(item.slotText);
  });
  Object.keys(tieSlots).forEach((tk) => {
    const uniq = Array.from(new Set(tieSlots[tk]));
    if (uniq.length) slotsMap[tk] = uniq.join(' / ');
  });
  const tieNoteOf = (t) => (t && t.wins && t.wins[0] === 1
    ? `局数 ${t.games[0]}:${t.games[1]}${t.byDouble ? ' · 看双打' : ''}` : '');

  const modeLbl = E.MODES[d.mode] || E.MODES.bracket;
  const catLbl = E.categoryText(d);
  const entCnt = (d.entrants || []).length;
  const unit = isDouble ? '队' : '人';
  const when = formatWhen(d);
  const place = formatPlace(d);
  const rulesSum = E.rulesSummary(d);
  const ruleLine = rulesSum.length ? rulesSum[0].text : '';

  const tags = [];
  const cupTag = C.drawCupText(d);
  if (cupTag) tags.push({ text: cupTag, solid: true });
  if (ruleLine) tags.push({ text: ruleLine, solid: false });
  const lv = E.levelRangeText(d);
  if (lv) tags.push({ text: `建议 ${lv}`, solid: false });

  let statusText = '对阵安排';
  let statusLime = false;
  if (allDone) { statusText = '最终战果'; statusLime = true; }
  else if (ended) { statusText = `已结束 · ${progress.done}/${progress.total} 场`; }
  else if (progress.done > 0) { statusText = `进行中 · ${progress.done}/${progress.total} 场`; }

  let runnerUp = '';
  let runnerUpMembers = [];
  let finalScore = '';
  let finalNote = '';
  let semis = [];
  let groups = [];
  let rounds = [];
  let third = null;
  let rb = null;

  if (isRb) {
    const v = E.redblueFor(d, ms);
    const names = (l) => (who ? l.map(who) : l.slice()); // 双打的两个人临时搭，不在 draws.teams 里，按场上的人逐个换
    const side = (x) => ({ score: x.score, games: x.games, names: names(x.members) });
    rb = { red: side(v.red), blue: side(v.blue), winner: v.winner, text: E.redblueText(v), byGames: v.over && v.red.score === v.blue.score, matches: [] };
    if (mode !== 'summary') rb.matches = v.fixtures.map((f) => ({
      label: f.stage,
      slot: slotsMap[f.key] || '',
      aName: E.teamLabel(names(f.aMembers)),
      bName: E.teamLabel(names(f.bMembers)),
      aMembers: names(f.aMembers),
      bMembers: names(f.bMembers),
      winner: f.winner || '',
      done: !!f.done,
      setsA: setColsOf(f.sets, 'a'),
      setsB: setColsOf(f.sets, 'b'),
      tagA: f.outcome === 'walkover' ? (f.winner === 'a' ? '弃权胜' : '弃权') : f.outcome === 'retired' && f.winner === 'b' ? '退赛' : '',
      tagB: f.outcome === 'walkover' ? (f.winner === 'b' ? '弃权胜' : '弃权') : f.outcome === 'retired' && f.winner === 'a' ? '退赛' : '',
    }));
  } else {
    const rawGroups = E.hasGroups(d) ? E.groupsFor(d, ms) : [];
    const adv = d.mode === 'groups_ko' ? (d.advance === 1 ? 1 : 2) : 0;
    const koView = E.hasKo(d) ? (d.mode === 'groups_ko' ? E.knockoutFor(d, ms, rawGroups) : E.bracketFor(d, ms)) : null;
    const wild = (koView && koView.wild) || []; // 补淘汰赛空位的最佳第 N 名，积分榜上也标晋级
    if (E.hasGroups(d)) {
      groups = rawGroups.map((g) => ({
        name: g.name,
        done: g.done,
        total: g.fixtures.length,
        advance: adv,
        table: g.table.map((r) => ({
          rank: r.rank,
          name: ent(r.name),
          members: mem(r.name),
          win: r.win,
          lose: r.lose,
          diffText: r.gameDiff > 0 ? `+${r.gameDiff}` : `${r.gameDiff}`,
          q: !!(adv && r.rank && (r.rank <= adv || wild.indexOf(r.name) >= 0)),
          withdrawn: r.withdrawn || '',
        })),
        fixtures: compact ? [] : g.fixtures.map((f) => ({
          label: `R${f.round || 1}`,
          slot: slotsMap[f.key] || '',
          tieNote: tieNoteOf(f.tie),
          aName: ent(f.a),
          bName: ent(f.b),
          aMembers: mem(f.a),
          bMembers: mem(f.b),
          winner: f.winner || '',
          done: !!f.done,
          setsA: setColsOf(f.sets, 'a'),
          setsB: setColsOf(f.sets, 'b'),
          tagA: f.outcome === 'walkover' ? (f.winner === 'a' ? '弃权胜' : '弃权')
            : f.outcome === 'retired' && f.winner === 'b' ? '退赛'
            : f.outcome === 'void' ? '取消' : '',
          tagB: f.outcome === 'walkover' ? (f.winner === 'b' ? '弃权胜' : '弃权')
            : f.outcome === 'retired' && f.winner === 'a' ? '退赛' : '',
        })),
      }));
    }
    if (E.hasKo(d)) {
      const v = koView;
      const koItem = (m, label) => {
        const aName = m.a.bye ? '轮空' : (m.a.name ? ent(m.a.name) : (m.a.label || '待定'));
        const bName = m.b.bye ? '轮空' : (m.b.name ? ent(m.b.name) : (m.b.label || '待定'));
        const tagOf = (x) => {
          if (m.auto && x.win) return '轮空';
          if (m.outcome === 'walkover') return x.win ? '弃权胜' : x.lose ? '弃权' : '';
          if (m.outcome === 'retired' && x.lose) return '退赛';
          return '';
        };
        return {
          label,
          slot: m.key ? (slotsMap[m.key] || '') : '',
          tieNote: tieNoteOf(m.tie),
          aName,
          bName,
          aMembers: !m.a.bye && !m.a.tbd && m.a.name ? mem(m.a.name) : [],
          bMembers: !m.b.bye && !m.b.tbd && m.b.name ? mem(m.b.name) : [],
          aMuted: !!(m.a.bye || m.a.tbd || !m.a.name),
          bMuted: !!(m.b.bye || m.b.tbd || !m.b.name),
          winner: m.a.win ? 'a' : m.b.win ? 'b' : '',
          done: !!(m.a.win || m.b.win),
          auto: !!m.auto,
          setsA: setColsOf(m.sets, 'a'),
          setsB: setColsOf(m.sets, 'b'),
          tagA: tagOf(m.a),
          tagB: tagOf(m.b),
        };
      };
      rounds = (v.rounds || []).map((rd) => ({
        name: rd.name,
        // 只有一场的轮次（决赛）：上面的轮次标签已经写了名字，卡片标题不再重复，只留右边的状态（12-13）
        matches: (rd.matches || []).map((m, mi) => koItem(m, rd.matches.length === 1 ? '' : `第 ${mi + 1} 场`)),
      }));
      if (v.third) {
        third = koItem(v.third, v.third.name || '第 3、4 名');
        if (third.done) {
          third.rankA = third.winner === 'a' ? '第 3 名' : '第 4 名';
          third.rankB = third.winner === 'b' ? '第 3 名' : '第 4 名';
        }
      }
      if (progress.champion && rounds.length) {
        const lastRd = rounds[rounds.length - 1];
        const fin = lastRd && lastRd.matches && lastRd.matches[0];
        if (fin && fin.done) {
          runnerUp = fin.winner === 'a' ? fin.bName : fin.aName;
          runnerUpMembers = fin.winner === 'a' ? fin.bMembers : fin.aMembers;
          const rawFin = v.rounds && v.rounds[v.rounds.length - 1] && v.rounds[v.rounds.length - 1].matches && v.rounds[v.rounds.length - 1].matches[0];
          if (rawFin && rawFin.sets && rawFin.sets.length) {
            const champSets = fin.winner === 'b'
              ? rawFin.sets.map((s) => ({ a: s.b, b: s.a, tbA: s.tbB, tbB: s.tbA }))
              : rawFin.sets;
            finalScore = scoreStrOf(champSets);
          } else if (isTeam && rawFin && rawFin.tie && Array.isArray(rawFin.tie.wins)) {
            const wA = rawFin.tie.wins[0], wB = rawFin.tie.wins[1];
            const cw = fin.winner === 'b' ? wB : wA;
            const lw = fin.winner === 'b' ? wA : wB;
            finalScore = `${cw}-${lw}`;
          }
          // 遭遇赛决赛 1:1：写清楚按什么赢的，局数按冠军这边写
          const t = isTeam && rawFin && rawFin.tie;
          if (t && t.wins && t.wins[0] === 1 && t.games) {
            finalNote = `局数 ${fin.winner === 'b' ? `${t.games[1]}:${t.games[0]}` : `${t.games[0]}:${t.games[1]}`}${t.byDouble ? ' · 看双打' : ''}`;
          }
        }
      }
      if (rounds.length >= 2) {
        const semiRd = rounds[rounds.length - 2];
        if (semiRd && semiRd.matches && semiRd.matches.length === 2) {
          semiRd.matches.forEach((sm) => {
            if (!sm.done || sm.auto) return;
            const loser = sm.winner === 'a' ? sm.bName : sm.aName;
            const lMem = sm.winner === 'a' ? sm.bMembers : sm.aMembers;
            if (loser && loser !== '轮空' && loser !== '待定') semis.push({ name: loser, members: lMem });
          });
        }
      }
    }
  }

  // 一屏单站战报数据（全部人名严格经 who / mem / ent 脱敏）
  let totalGames = 0;
  let tbCount = 0;
  let bagelCount = 0;
  let closest = null;
  let biggest = null;
  const winBoard = Object.create(null);
  const teamOfMember = Object.create(null);
  if (isTeam) {
    (d.entrants || []).forEach((tName) => {
      E.membersOf(d, tName).forEach((mName) => { if (mName && !teamOfMember[mName]) teamOfMember[mName] = tName; });
    });
  }
  const addBoard = (rawName, rawMembers, won, gf, ga) => {
    if (!rawName) return;
    const key = rawName;
    let r = winBoard[key];
    if (!r) {
      const hasEntry = !!(d.teams && Object.prototype.hasOwnProperty.call(d.teams, rawName)) || (d.entrants || []).indexOf(rawName) >= 0;
      const members = hasEntry ? mem(rawName)
        : (Array.isArray(rawMembers) && rawMembers.length ? (who ? rawMembers.map(who) : rawMembers.slice()) : mem(rawName));
      r = winBoard[key] = { raw: rawName, name: E.teamLabel(members), members, win: 0, lose: 0, diff: 0 };
    }
    if (won) r.win++; else r.lose++;
    r.diff += (gf - ga);
  };
  const normMatches = E.dedupe(ms || []).filter((x) => {
    if (!x) return false;
    if (d._id && x.drawId && x.drawId !== d._id) return false;
    return isNormal(x) && (x.winner === 'a' || x.winner === 'b') && Array.isArray(x.sets) && x.sets.length > 0;
  });
  normMatches.forEach((x) => {
    let ga = 0, gb = 0, hasTb = false;
    x.sets.forEach((s) => {
      const a = Number(s.a), b = Number(s.b);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      ga += a; gb += b;
      if (isTiebreakSet(s)) { tbCount++; hasTb = true; }
    });
    const bagels = H.bagelSets(x, 'a') + H.bagelSets(x, 'b');
    const hasBagel = bagels > 0;
    bagelCount += bagels;
    totalGames += ga + gb;
    // 优先取 aRaw / bRaw（与 d.entrants 及 Mask.masker 对齐），避免已公开展示的球友改名后被误脱敏为「球友」
    const aArr = Array.isArray(x.aRaw) && x.aRaw.length ? x.aRaw : (Array.isArray(x.a) ? x.a : []);
    const bArr = Array.isArray(x.bRaw) && x.bRaw.length ? x.bRaw : (Array.isArray(x.b) ? x.b : []);
    const aLabel = aArr.length ? E.teamLabel(who ? aArr.map(who) : aArr) : '';
    const bLabel = bArr.length ? E.teamLabel(who ? bArr.map(who) : bArr) : '';
    const winLabel = x.winner === 'a' ? aLabel : bLabel;
    const loseLabel = x.winner === 'a' ? bLabel : aLabel;
    const sc = scoreStrOf(x.winner === 'a' ? x.sets : x.sets.map((s) => ({ a: s.b, b: s.a, tbA: s.tbB, tbB: s.tbA })));
    const margin = Math.abs(ga - gb);
    const sumG = ga + gb;
    if (winLabel && loseLabel && sc) {
      const cRank = (hasTb ? 0 : 100) + margin * 10 - sumG * 0.01;
      if (!closest || cRank < closest.rank) {
        closest = { id: x._id || sc, rank: cRank, hasTb, title: hasTb ? '抢七焦点战' : '全场最胶着', line: `${winLabel}  ${sc}  ${loseLabel}` };
      }
      if (margin >= 3) {
        const bRank = margin * 100 + (hasBagel ? 50 : 0);
        if (!biggest || bRank > biggest.rank) {
          biggest = { id: x._id || sc, rank: bRank, hasBagel, title: hasBagel ? '完胜零封' : '最大分差', line: `${winLabel}  ${sc}  ${loseLabel}` };
        }
      }
    }
    if (isRb) {
      aArr.forEach((n) => addBoard(n, [n], x.winner === 'a', ga, gb));
      bArr.forEach((n) => addBoard(n, [n], x.winner === 'b', gb, ga));
    } else if (isTeam) {
      const ta = aArr.map((n) => teamOfMember[n]).find(Boolean) || x.ea || (aArr.length ? E.teamLabel(aArr) : '');
      const tb = bArr.map((n) => teamOfMember[n]).find(Boolean) || x.eb || (bArr.length ? E.teamLabel(bArr) : '');
      if (ta && tb) {
        addBoard(ta, aArr, x.winner === 'a', ga, gb);
        addBoard(tb, bArr, x.winner === 'b', gb, ga);
      }
    } else {
      const ea = x.ea || (aArr.length ? E.teamLabel(aArr) : '');
      const eb = x.eb || (bArr.length ? E.teamLabel(bArr) : '');
      if (ea && eb) {
        addBoard(ea, aArr, x.winner === 'a', ga, gb);
        addBoard(eb, bArr, x.winner === 'b', gb, ga);
      }
    }
  });

  const highlights = [];
  if (closest) highlights.push({ tag: closest.title, text: closest.line, lime: closest.hasTb });
  if (biggest && (!closest || biggest.id !== closest.id)) highlights.push({ tag: biggest.title, text: biggest.line, lime: false });
  const statBits = [];
  if (tbCount) statBits.push(`${tbCount} 次抢七`);
  if (bagelCount) statBits.push(`${bagelCount} 盘零封`);
  if (statBits.length && highlights.length < 3) {
    highlights.push({ tag: '关键数据', text: `本站共打出 ${statBits.join(' · ')}`, lime: false });
  }
  const boardList = Object.values(winBoard).sort((x, y) => y.win - x.win || y.diff - x.diff || x.lose - y.lose);
  if (highlights.length < 3 && boardList.length && boardList[0].win >= 2) {
    const top = boardList[0];
    const diffStr = top.diff > 0 ? `+${top.diff}` : `${top.diff}`;
    highlights.push({
      tag: top.lose === 0 ? '全胜领跑' : '最多胜场',
      text: `${top.name} · ${top.win} 胜 ${top.lose} 负（净胜 ${diffStr} 局）`,
      lime: top.lose === 0,
    });
  }

  // 小组赛用的简明榜（最多展示 4 条）
  let topRows = [];
  if (!progress.champion) {
    if (groups.length === 1 && groups[0].table.length) {
      topRows = groups[0].table.slice(0, 3).map((r, i) => ({
        badge: r.rank ? `第 ${r.rank} 名` : '—',
        name: r.name,
        members: r.members,
        stat: `${r.win}胜${r.lose}负 · ${r.diffText}`,
        hi: i === 0,
      }));
    } else if (groups.length > 1) {
      topRows = groups.map((g) => {
        const leader = g.table[0];
        return leader ? {
          badge: `${g.name}第 1`,
          name: leader.name,
          members: leader.members,
          stat: `${leader.win}胜${leader.lose}负 · ${leader.diffText}`,
          hi: g.done === g.total && g.total > 0,
        } : null;
      }).filter(Boolean).slice(0, 4);
    }
  }

  const summary = {
    stats: [
      { v: `${entCnt}`, l: isDouble ? '参加队伍' : '参加人数' },
      { v: progress.total && progress.done === progress.total ? `${progress.done}` : `${progress.done}/${progress.total}`, l: '完赛场次' },
      { v: totalGames ? `${totalGames}` : '—', l: '累计局数' },
    ],
    finalScore,
    finalNote,
    runnerUpMembers,
    semis: semis.slice(0, 2),
    topRows,
    highlights: highlights.slice(0, 3),
    done: progress.done,
    total: progress.total,
  };

  const subParts = [modeLbl, E.typeText(d), catLbl, entCnt ? `${entCnt} ${unit}` : '', when].filter(Boolean);
  return {
    mode,
    title: E.titleOf(d),
    subtitle: subParts.join(' · '),
    place,
    tags,
    statusText,
    statusLime,
    isDouble,
    isTeam,
    isRb,
    hasGroups: groups.length > 0,
    champion: progress.champion ? ent(progress.champion) : '',
    championMembers: progress.champion ? mem(progress.champion) : [],
    runnerUp,
    entrants: (d.entrants || []).map(ent),
    groups,
    rounds,
    third,
    rb,
    summary,
  };
}

// 计算精准总高度（与 paint 使用同一套尺寸常数，绝不截断也不留大白边）
const HERO_H_BASE = 224;
const CHAMP_H = 112;
const MATCH_H = 122;
const MATCH_GAP = 14;
const HALF_W = (CARD_W - MATCH_GAP) / 2; // 淘汰赛对阵卡一律半宽
const SEC_GAP = 22;
const ROW_H = 60; // 积分榜一行
// 遭遇赛（一队三人，2026-12-27）：半宽卡片写不下三个名字，冠军卡三人并排、每次对抗占满一行左右对着放
const CHAMP_TEAM_H = 180;
const TIE_CARD_H = 148;
const champH = (m) => (m.isTeam ? CHAMP_TEAM_H : CHAMP_H);
// 对抗下面的小字：比局数的说明 / 弃权退赛；没打的写时间场地
const tieCaption = (f) => (f.done ? f.tieNote || [f.tagA, f.tagB].filter(Boolean).join(' · ') : f.slot || '');
const tieRowH = (f) => (tieCaption(f) ? 76 : 56);
// 一组白卡的高度（measureHeight 和 paint 共用）
function groupHeight(m, g) {
  let h = 68 + 34 + g.table.length * ROW_H + 18;
  if (g.fixtures.length) {
    const rows = Math.ceil(g.fixtures.length / 2);
    h += 38 + 14 + (m.isTeam ? g.fixtures.reduce((n, f) => n + tieRowH(f), 0) : rows * MATCH_H + Math.max(0, rows - 1) * MATCH_GAP);
  }
  return h;
}
// 一轮淘汰赛：几列、每张卡多高、一共多高
function roundLayout(m, rd) {
  const cols = m.isTeam || rd.matches.length === 1 ? 1 : 2;
  const cardH = m.isTeam ? TIE_CARD_H : MATCH_H;
  const rows = Math.ceil(rd.matches.length / cols);
  return { cols, cardH, h: rows * cardH + Math.max(0, rows - 1) * MATCH_GAP };
}
// 战报里亚军 + 四强的高度：遭遇赛一队一行，其他两张卡并排
function podiumHeight(m, sm) {
  const semis = (sm.semis || []).length;
  if (m.isTeam) return 20 + ((m.runnerUp ? 1 : 0) + semis) * 60;
  return semis >= 2 ? 132 : 108;
}

// 红蓝对抗总比分卡：两队大比分 + 名单两栏（长图和战报共用）
const RB_ROW = 44;
const rbHeight = (rb) => 168 + Math.max(rb.red.names.length, rb.blue.names.length) * RB_ROW + 24;
function drawRedblue(ctx, rb, y) {
  const h = rbHeight(rb), mid = W / 2;
  roundRect(ctx, PAD, y, CARD_W, h, 28);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = 'rgba(132, 132, 182, 0.16)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textBaseline = 'middle';
  const colW = (CARD_W - 48 - 16) / 2;
  [{ x: rb.red, name: '红队', color: '#A64848', bg: '#FBF2F2', left: PAD + 24, k: -1, win: 'red' },
    { x: rb.blue, name: '蓝队', color: '#5E5E96', bg: '#EFEFF6', left: PAD + 24 + colW + 16, k: 1, win: 'blue' }].forEach((t) => {
    ctx.globalAlpha = rb.winner && rb.winner !== 'draw' && rb.winner !== t.win ? 0.5 : 1;
    ctx.fillStyle = t.color;
    ctx.textAlign = t.k < 0 ? 'left' : 'right';
    ctx.font = `bold 32px ${FONT}`;
    ctx.fillText(t.name, t.k < 0 ? PAD + 30 : PAD + CARD_W - 30, y + 64);
    ctx.textAlign = t.k < 0 ? 'right' : 'left';
    ctx.font = `bold 80px ${NUM_FONT}`;
    ctx.fillText(String(t.x.score), mid + t.k * 30, y + 64);
    ctx.globalAlpha = 1;
    roundRect(ctx, t.left, y + 156, colW, h - 156 - 22, 18);
    ctx.fillStyle = t.bg;
    ctx.fill();
    t.x.names.forEach((n, i) => {
      const cy = y + 166 + i * RB_ROW + RB_ROW / 2;
      drawAvatars(ctx, [n], t.left + 32, cy, 15);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#2E2E4A';
      ctx.font = `bold 22px ${FONT}`;
      ctx.fillText(fitText(ctx, n, colW - 76), t.left + 58, cy + 0.5);
    });
  });
  ctx.textAlign = 'center';
  ctx.fillStyle = '#A4A4BC';
  ctx.font = `bold 52px ${NUM_FONT}`;
  ctx.fillText(':', mid, y + 60);
  if (rb.text) {
    const text = rb.text + (rb.byGames ? ` · 净胜局 ${rb.red.games}:${rb.blue.games}` : ''), lime = rb.winner !== 'draw';
    ctx.font = `bold 21px ${FONT}`;
    const tw = ctx.measureText(text).width + 32;
    roundRect(ctx, mid - tw / 2, y + 112, tw, 34, 17);
    ctx.fillStyle = lime ? '#C9E33A' : '#EFEFF6';
    ctx.fill();
    ctx.fillStyle = lime ? '#2E3600' : '#4F4F7D';
    ctx.fillText(text, mid, y + 129.5);
  }
  ctx.textAlign = 'left';
  return h;
}

function measureSummaryHeight(m) {
  const sm = m.summary || { stats: [], semis: [], topRows: [], highlights: [] };
  let y = PAD;
  y += HERO_H_BASE + (m.place ? 30 : 0) + (m.tags.length ? 46 : 0) + SEC_GAP;
  if (m.champion) {
    const hasSub = !!(m.runnerUp || (sm.semis && sm.semis.length));
    const subH = podiumHeight(m, sm);
    y += 196 + (hasSub ? 14 + subH : 0) + SEC_GAP;
  } else if (m.rb) {
    y += rbHeight(m.rb) + SEC_GAP;
  } else if (sm.topRows && sm.topRows.length) {
    y += 62 + sm.topRows.length * 64 + 18 + SEC_GAP;
  }
  y += 116 + SEC_GAP; // 3 列核心数据条
  if (sm.highlights && sm.highlights.length) {
    y += 60 + sm.highlights.length * 76 + 18 + SEC_GAP;
  } else {
    y += 88 + SEC_GAP;
  }
  y += 58;
  return Math.max(760, Math.round(y));
}

function measureHeight(m) {
  if (m && m.mode === 'summary') return measureSummaryHeight(m);
  let y = PAD;
  y += HERO_H_BASE + (m.place ? 30 : 0) + (m.tags.length ? 46 : 0) + SEC_GAP;
  if (m.champion) y += champH(m) + SEC_GAP;

  if (m.rb) {
    y += rbHeight(m.rb) + SEC_GAP + m.rb.matches.length * (MATCH_H + MATCH_GAP) + SEC_GAP;
  } else {
    if (m.groups.length) {
      m.groups.forEach((g) => {
        y += groupHeight(m, g) + SEC_GAP;
      });
    }
    if (m.rounds.length) {
      y += 42; // 「淘汰赛阶段 / 各轮对阵」分节标题
      m.rounds.forEach((rd) => {
        y += 42 + roundLayout(m, rd).h + 18;
      });
      if (m.third) y += 42 + (m.isTeam ? TIE_CARD_H : MATCH_H) + 18; // 三四名标题条 + 全宽对阵卡
    }
  }

  y += 58; // 底部页脚
  return Math.max(760, Math.round(y));
}

function avatarFill(ctx, name, cx, cy, r) {
  const raw = String(colorOf(name) || '');
  const hexes = raw.match(/#[0-9a-fA-F]{3,8}/g);
  if (hexes && hexes.length >= 2 && typeof ctx.createLinearGradient === 'function') {
    const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    g.addColorStop(0, hexes[0]);
    g.addColorStop(1, hexes[1]);
    return g;
  }
  return (hexes && hexes[0]) || '#C9C9E4';
}

// 这一次 paint 能用的球友照片：显示名 → 已加载的图片（render 里按 opts.photos 加载，只有同意了最新版说明的人和本人才有）
let IMGS = {};

// 照片按正方形居中裁成圆形画上；画不了（旧基础库没有 drawImage / clip）返回 false，退回首字圆
function drawPhoto(ctx, img, x, cy, r) {
  if (!img || !img.width || !img.height) return false;
  if (['drawImage', 'clip', 'save', 'restore'].some((k) => typeof ctx[k] !== 'function')) return false;
  const side = Math.min(img.width, img.height);
  ctx.save();
  try {
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, x - r, cy - r, r * 2, r * 2);
    return true;
  } catch (e) {
    return false; // 个别图片画不了：退回首字圆，不让整张图失败
  } finally {
    ctx.restore();
  }
}

function drawAvatars(ctx, members, cx, cy, r) {
  const list = (members || []).slice(0, 3);
  if (!list.length) return 0;
  const step = r * 1.45;
  list.forEach((name, idx) => {
    const x = cx + idx * step;
    if (drawPhoto(ctx, IMGS[name], x, cy, r)) {
      if (idx > 0) {
        ctx.beginPath();
        ctx.arc(x, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
      return;
    }
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = avatarFill(ctx, name, x, cy, r);
    ctx.fill();
    if (idx > 0) {
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#2E2E4A';
    ctx.font = `bold ${Math.round(r * 1.05)}px ${FONT}`;
    ctx.fillText(initialOf(name), x, cy + 0.5);
  });
  ctx.textAlign = 'left';
  return r * 2 + (list.length - 1) * step;
}

// 绘制单张 TNNS Live 风格对阵卡片
function drawMatchCard(ctx, m, x, y, w, h, spotlight) {
  roundRect(ctx, x, y, w, h, 20);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = spotlight ? 'rgba(154, 188, 22, 0.55)' : 'rgba(132, 132, 182, 0.18)';
  ctx.lineWidth = spotlight ? 2 : 1.5;
  ctx.stroke();

  // 顶行：轮次/场次标签 + 时间场地或状态
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = spotlight ? '#587400' : '#70708C';
  ctx.font = `bold 19px ${FONT}`;
  ctx.fillText(m.label || '', x + 18, y + 22);

  const rightHint = (m.done && m.tieNote) || m.slot || (m.auto ? '轮空' : m.done ? '已完赛' : '待打');
  ctx.textAlign = 'right';
  ctx.fillStyle = (m.done && m.tieNote) || m.slot ? '#6E6EA3' : (m.done ? '#70708C' : '#A4A4BC');
  ctx.font = `${(m.done && m.tieNote) || m.slot ? 'bold ' : ''}18px ${FONT}`;
  ctx.fillText(fitText(ctx, rightHint, w - 120), x + w - 18, y + 22);
  ctx.textAlign = 'left';

  // 分隔线
  ctx.beginPath();
  ctx.moveTo(x + 16, y + 38);
  ctx.lineTo(x + w - 16, y + 38);
  ctx.strokeStyle = '#F2F2F8';
  ctx.lineWidth = 1;
  ctx.stroke();

  const hasAnySets = !!(m.setsA.length || m.setsB.length);
  const reserveDot = !!(m.done && hasAnySets);
  const drawSide = (rowY, name, members, sets, tag, rank, isWin, isLose, isMuted) => {
    const midY = rowY + 19;
    // 胜方左侧紫色竖条
    if (isWin) {
      roundRect(ctx, x + 10, rowY + 6, 4.5, 26, 2.5);
      ctx.fillStyle = spotlight ? '#95B815' : '#8484B6';
      ctx.fill();
    }
    let tx = x + 22;
    if (members && members.length) {
      const avW = drawAvatars(ctx, members, tx + 13, midY, 13);
      tx += avW + 10;
    }

    // 右侧比分框 / 状态标签（胜负两行均预留 16px 胜方圆点列，确保逐盘比分垂直对齐）
    let rightEdge = x + w - 16;
    if (reserveDot) {
      if (isWin) {
        ctx.beginPath();
        ctx.arc(rightEdge - 5, midY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#C9E33A';
        ctx.fill();
      }
      rightEdge -= 16;
    }
    if (sets.length) {
      const boxW = 32, boxH = 28, gap = 5;
      const totalW = sets.length * boxW + (sets.length - 1) * gap;
      let bx = rightEdge - totalW;
      sets.forEach((sc) => {
        roundRect(ctx, bx, midY - boxH / 2, boxW, boxH, 7);
        ctx.fillStyle = sc.w ? '#EAEAF7' : '#F5F5FA';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = sc.w ? '#2E2E4A' : '#9A9AB4';
        ctx.font = `${sc.w ? 'bold ' : ''}21px ${NUM_FONT}`;
        ctx.fillText(sc.v, bx + (sc.tb ? boxW / 2 - 4 : boxW / 2), midY + 1);
        if (sc.tb) {
          ctx.font = `bold 12px ${NUM_FONT}`;
          ctx.fillText(sc.tb, bx + boxW - 7, midY - 6);
        }
        bx += boxW + gap;
      });
      rightEdge -= totalW + 8;
      ctx.textAlign = 'left';
    }
    // 中途退赛同时有局分和「退赛」标签时一并画出；无局分时画状态标签或「胜」
    if (tag) {
      ctx.font = `bold 16px ${FONT}`;
      const tw = ctx.measureText(tag).width + 16;
      roundRect(ctx, rightEdge - tw, midY - 12, tw, 24, 10);
      ctx.fillStyle = isWin ? '#E9F5BE' : '#FFF5DC';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = isWin ? '#3F5B00' : '#9A6A00';
      ctx.fillText(tag, rightEdge - tw / 2, midY + 0.5);
      rightEdge -= tw + 8;
      ctx.textAlign = 'left';
    } else if (!sets.length && isWin) {
      roundRect(ctx, rightEdge - 36, midY - 12, 36, 24, 10);
      ctx.fillStyle = '#C9E33A';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#2E3600';
      ctx.font = `bold 17px ${FONT}`;
      ctx.fillText('胜', rightEdge - 18, midY + 0.5);
      rightEdge -= 44;
      ctx.textAlign = 'left';
    }

    // 三四名打完后的名次胶囊（第 3 名 / 第 4 名）
    if (rank) {
      ctx.font = `bold 16px ${FONT}`;
      const rw = ctx.measureText(rank).width + 16;
      roundRect(ctx, rightEdge - rw, midY - 12, rw, 24, 10);
      ctx.fillStyle = isWin ? '#E9F5BE' : '#EFEFF8';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = isWin ? '#3F5B00' : '#70708C';
      ctx.fillText(rank, rightEdge - rw / 2, midY + 0.5);
      rightEdge -= rw + 8;
      ctx.textAlign = 'left';
    }

    // 名称
    const maxNameW = Math.max(60, rightEdge - tx);
    ctx.textAlign = 'left';
    ctx.fillStyle = isWin ? '#2E2E4A' : isMuted ? '#B0B0C6' : isLose ? '#9A9AB4' : '#323252';
    ctx.font = `${isWin ? 'bold ' : ''}22px ${FONT}`;
    ctx.fillText(fitText(ctx, name, maxNameW), tx, midY + 0.5);
  };

  drawSide(y + 42, m.aName, m.aMembers, m.setsA, m.tagA, m.rankA || '', m.winner === 'a', m.done && m.winner !== 'a', !!m.aMuted);
  drawSide(y + 80, m.bName, m.bMembers, m.setsB, m.tagB, m.rankB || '', m.winner === 'b', m.done && m.winner !== 'b', !!m.bMuted);
}

// 遭遇赛队名：三个名字尽量写全，先缩字号（最小 min），还放不下才省略。返回要画的文字，字号已经设好
function teamText(ctx, members, name, maxW, size, min, bold) {
  const text = members && members.length ? members.join(' / ') : String(name || '');
  for (let px = size; px >= min; px--) {
    ctx.font = `${bold ? 'bold ' : ''}${px}px ${FONT}`;
    if (ctx.measureText(text).width <= maxW) return text;
  }
  return fitText(ctx, text, maxW);
}

// 三人等宽并排：头像在上、名字在下
function drawTrio(ctx, members, x, w, cy, r, size) {
  const list = (members || []).slice(0, 3);
  const colW = w / Math.max(1, list.length);
  list.forEach((n, i) => {
    const cx = x + colW * (i + 0.5);
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
    ctx.fillStyle = '#C9E33A';
    ctx.fill();
    drawAvatars(ctx, [n], cx, cy, r);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#2E2E4A';
    ctx.fillText(teamText(ctx, [n], n, colW - 12, size, 20, true), cx, cy + r + 28);
  });
  ctx.textAlign = 'left';
}

// 对抗中间的比分：打完写「2 : 0」（赢的一边深色），没打写 VS
function drawTieScore(ctx, f, cx, midY, size) {
  const a = f.setsA[0], b = f.setsB[0];
  ctx.textAlign = 'center';
  if (!f.done || !a || !b) {
    ctx.fillStyle = f.done ? '#70708C' : '#A4A4BC';
    ctx.font = `bold ${size - 8}px ${f.done ? FONT : NUM_FONT}`;
    ctx.fillText(f.auto ? '轮空' : f.done ? '完赛' : 'VS', cx, midY);
  } else {
    const gap = size * 0.62;
    ctx.font = `bold ${size}px ${NUM_FONT}`;
    ctx.fillStyle = f.winner === 'a' ? '#2E2E4A' : '#A4A4BC';
    ctx.fillText(a.v, cx - gap, midY);
    ctx.fillStyle = f.winner === 'b' ? '#2E2E4A' : '#A4A4BC';
    ctx.fillText(b.v, cx + gap, midY);
    ctx.fillStyle = '#A4A4BC';
    ctx.fillText(':', cx, midY - 1);
  }
  ctx.textAlign = 'left';
}

const sideColor = (f, k) => (f[k + 'Muted'] ? '#B0B0C6' : f.winner === k ? '#2E2E4A' : f.done ? '#8A8AA6' : '#323252');

// 组内的一次对抗：一行「队名  2 : 0  队名」，头像上面积分榜已经有了，不再画
function drawTieRow(ctx, f, x, y, w) {
  const cap = tieCaption(f);
  const midY = y + 28;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9090AA';
  ctx.font = `bold 18px ${NUM_FONT}`;
  ctx.fillText(f.label || '', x, midY);
  const left = x + 34, cx = left + (w - 34) / 2, half = 40, nameW = (w - 34) / 2 - half;
  ctx.textAlign = 'right';
  ctx.fillStyle = sideColor(f, 'a');
  ctx.fillText(teamText(ctx, f.aMembers, f.aName, nameW, 21, 16, f.winner === 'a'), cx - half, midY);
  ctx.textAlign = 'left';
  ctx.fillStyle = sideColor(f, 'b');
  ctx.fillText(teamText(ctx, f.bMembers, f.bName, nameW, 21, 16, f.winner === 'b'), cx + half, midY);
  drawTieScore(ctx, f, cx, midY, 26);
  if (cap) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#6E6EA3';
    ctx.font = `17px ${FONT}`;
    ctx.fillText(fitText(ctx, cap, w - 80), cx, midY + 27);
    ctx.textAlign = 'left';
  }
}

// 淘汰赛的一次对抗：占满一行，两队左右对着放（头像在上、名字在下），比分在中间
function drawTieCard(ctx, f, x, y, w, h, spotlight) {
  roundRect(ctx, x, y, w, h, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = spotlight ? '#C9E33A' : 'rgba(132, 132, 182, 0.18)';
  ctx.lineWidth = spotlight ? 3 : 1.5;
  ctx.stroke();
  ctx.textBaseline = 'middle';
  const cx = x + w / 2, half = 56, sideW = w / 2 - half - 20, r = 25;
  ['a', 'b'].forEach((k) => {
    const mid = k === 'a' ? x + 20 + sideW / 2 : x + w - 20 - sideW / 2;
    const members = f[k + 'Members'] || [];
    const win = f.winner === k;
    if (members.length) {
      const n = Math.min(3, members.length), avW = r * 2 + (n - 1) * r * 1.45;
      if (f.done && !win) ctx.globalAlpha = 0.55;
      drawAvatars(ctx, members, mid - avW / 2 + r, y + 52, r);
      ctx.globalAlpha = 1;
    }
    const tag = f[k + 'Name'] === '轮空' ? '' : f['tag' + k.toUpperCase()];
    const rank = f['rank' + k.toUpperCase()];
    ctx.textAlign = 'center';
    ctx.fillStyle = sideColor(f, k);
    ctx.fillText(teamText(ctx, members, f[k + 'Name'], sideW, 22, 16, win), mid, members.length ? y + 104 : y + 56);
    const extra = [rank, tag].filter(Boolean).join(' · ');
    if (extra) {
      ctx.fillStyle = win ? '#587400' : '#9A6A00';
      ctx.font = `bold 17px ${FONT}`;
      ctx.fillText(extra, mid, y + 129);
    }
  });
  drawTieScore(ctx, f, cx, y + 56, 40);
  // 比分下面：场次名、比局数的说明；没打的写时间场地
  const lines = [f.label, f.done ? f.tieNote : ''].filter(Boolean);
  ctx.textAlign = 'center';
  lines.forEach((t, i) => {
    ctx.fillStyle = i || !f.label ? '#6E6EA3' : '#84849E';
    ctx.font = `17px ${FONT}`;
    ctx.fillText(fitText(ctx, t, half * 2 + 6), cx, y + 92 + i * 24);
  });
  if (!f.done && f.slot) {
    ctx.fillStyle = '#6E6EA3';
    ctx.font = `17px ${FONT}`;
    ctx.fillText(fitText(ctx, f.slot, w - 60), cx, y + 130);
  }
  ctx.textAlign = 'left';
}

function paint(ctx, model, genDate, imgs) {
  IMGS = imgs || {};
  try { return paintBody(ctx, model, genDate); } finally { IMGS = {}; }
}

function paintBody(ctx, model, genDate) {
  const m = model || {};
  const H = measureHeight(m);

  // 整体淡紫冷雾底色
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#E8E8F6');
  bg.addColorStop(0.35, '#F2F2F8');
  bg.addColorStop(1, '#ECECF6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // ── 1. 顶部淡紫主头卡 ──
  let y = PAD;
  const heroH = HERO_H_BASE + (m.place ? 30 : 0) + (m.tags.length ? 46 : 0);
  roundRect(ctx, PAD, y, CARD_W, heroH, 32);
  const hg = ctx.createLinearGradient(PAD, y, PAD + CARD_W, y + heroH);
  hg.addColorStop(0, '#A7A7D0');
  hg.addColorStop(1, '#7D7DB2');
  ctx.fillStyle = hg;
  ctx.fill();

  // 淡球场几何纹理（裁切在头卡圆角内）
  ctx.save();
  roundRect(ctx, PAD, y, CARD_W, heroH, 32);
  ctx.clip();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'; // 线会从标题和标签后面穿过，再深就影响看字
  ctx.lineWidth = 3;
  ctx.strokeRect(PAD + 380, y + 66, 360, 210);
  ctx.beginPath();
  ctx.moveTo(PAD + 530, y + 66);
  ctx.lineTo(PAD + 530, y + 276);
  ctx.stroke();
  ctx.restore();

  ctx.textBaseline = 'middle';
  // 品牌胶囊
  roundRect(ctx, PAD + 28, y + 26, 142, 38, 19);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 21px ${FONT}`;
  ctx.fillText('LULU 网球', PAD + 28 + 71, y + 45);

  // 右上状态胶囊
  ctx.font = `bold 21px ${FONT}`;
  const stW = Math.max(120, ctx.measureText(m.statusText || '').width + 36);
  roundRect(ctx, PAD + CARD_W - 28 - stW, y + 26, stW, 38, 19);
  ctx.fillStyle = m.statusLime ? '#C9E33A' : 'rgba(255, 255, 255, 0.22)';
  ctx.fill();
  ctx.fillStyle = m.statusLime ? '#2E3600' : '#FFFFFF';
  ctx.fillText(m.statusText || '', PAD + CARD_W - 28 - stW / 2, y + 45);

  // 活动标题
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 40px ${FONT}`;
  ctx.fillText(fitText(ctx, m.title || '网球活动', CARD_W - 56), PAD + 28, y + 114);

  // 活动概要（形式 · 单双打 · 人数 · 日期时间）
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.font = `23px ${FONT}`;
  ctx.fillText(fitText(ctx, m.subtitle || '', CARD_W - 56), PAD + 28, y + 162);

  let innerY = y + 194;
  if (m.place) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
    ctx.font = `21px ${FONT}`;
    ctx.fillText(fitText(ctx, `场地：${m.place}`, CARD_W - 56), PAD + 28, innerY);
    innerY += 32;
  }

  if (m.tags && m.tags.length) {
    let tx = PAD + 28;
    const tagY = innerY + 2;
    m.tags.forEach((tg) => {
      ctx.font = `bold 20px ${FONT}`;
      const tw = ctx.measureText(tg.text).width + 28;
      if (tx + tw > PAD + CARD_W - 24) return;
      roundRect(ctx, tx, tagY, tw, 36, 18);
      ctx.fillStyle = tg.solid ? '#5E5E96' : 'rgba(255, 255, 255, 0.2)';
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(tg.text, tx + 14, tagY + 18);
      tx += tw + 10;
    });
  }
  y += heroH + SEC_GAP;

  // ── 一屏单站战报模式 ──
  if (m.mode === 'summary') {
    const sm = m.summary || { stats: [], semis: [], topRows: [], highlights: [] };

    // A. 冠军 / 焦点领奖台
    if (m.champion) {
      const hasSub = !!(m.runnerUp || (sm.semis && sm.semis.length));
      // 冠军大卡（柔和黄绿渐变底 + 品牌边框）
      roundRect(ctx, PAD, y, CARD_W, 196, 28);
      const cg = ctx.createLinearGradient(PAD, y, PAD + CARD_W, y + 196);
      cg.addColorStop(0, '#F6FBE0');
      cg.addColorStop(1, '#FFFFFF');
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.strokeStyle = '#C9E33A';
      ctx.lineWidth = 3;
      ctx.stroke();

      // 顶部：冠军徽章 + 决赛比分
      roundRect(ctx, PAD + 26, y + 24, 96, 38, 19);
      ctx.fillStyle = '#C9E33A';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#2E3600';
      ctx.font = `bold 21px ${FONT}`;
      ctx.fillText('本站冠军', PAD + 26 + 48, y + 43);

      if (sm.finalScore) {
        ctx.font = `bold 20px ${NUM_FONT}`;
        const fTxt = `决赛 ${m.isTeam ? sm.finalScore.replace('-', ':') : sm.finalScore}${sm.finalNote ? ` · ${sm.finalNote}` : ''}`;
        const fw = ctx.measureText(fTxt).width + 28;
        roundRect(ctx, PAD + CARD_W - 26 - fw, y + 24, fw, 38, 19);
        ctx.fillStyle = '#EFEFF8';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#4F4F7D';
        ctx.fillText(fTxt, PAD + CARD_W - 26 - fw / 2, y + 43);
      }

      // 主体：大头像 + 冠军名
      let cx = PAD + 28;
      if (m.isTeam) drawTrio(ctx, m.championMembers, PAD + 20, CARD_W - 40, y + 104, 32, 28);
      else {
      if (m.championMembers && m.championMembers.length) {
        const avW = drawAvatars(ctx, m.championMembers, cx + 34, y + 124, 34);
        cx += avW + 20;
      }
      ctx.textAlign = 'left';
      ctx.fillStyle = '#2E2E4A';
      ctx.font = `bold 42px ${FONT}`;
      ctx.fillText(fitText(ctx, m.champion, PAD + CARD_W - cx - 26), cx, y + 118);
      ctx.fillStyle = '#587400';
      ctx.font = `21px ${FONT}`;
      ctx.fillText(m.isDouble ? '默契夺冠组合' : '单站最高荣誉', cx, y + 156);
      }
      y += 196;

      // 下方并排：亚军 + 四强（四强每位都画头像 + 名字，2 位四强纵向排两行避免挤占截断）
      if (hasSub) {
        y += 14;
        const hasSemi = !!(sm.semis && sm.semis.length);
        const multiSemi = hasSemi && sm.semis.length >= 2;
        const subH = podiumHeight(m, sm);
        const subW = hasSemi && m.runnerUp ? (CARD_W - 14) / 2 : CARD_W;
        let sx = PAD;
        if (m.isTeam) {
          // 遭遇赛：亚军、四强一队一行，三个名字写全
          roundRect(ctx, PAD, y, CARD_W, subH, 24);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.strokeStyle = 'rgba(132, 132, 182, 0.16)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          const list = (m.runnerUp ? [{ tag: '亚军', name: m.runnerUp, members: sm.runnerUpMembers }] : [])
            .concat((sm.semis || []).map((x) => ({ tag: '四强', name: x.name, members: x.members })));
          list.forEach((x, i) => {
            const cy = y + 10 + i * 60 + 30;
            roundRect(ctx, PAD + 24, cy - 15, 66, 30, 15);
            ctx.fillStyle = x.tag === '亚军' ? '#E6E6F4' : '#F2F2F8';
            ctx.fill();
            ctx.textAlign = 'center';
            ctx.fillStyle = x.tag === '亚军' ? '#4F4F7D' : '#70708C';
            ctx.font = `bold 18px ${FONT}`;
            ctx.fillText(x.tag, PAD + 57, cy + 0.5);
            const tx = PAD + 108 + drawAvatars(ctx, x.members, PAD + 108 + 20, cy, 20) + 14;
            ctx.textAlign = 'left';
            ctx.fillStyle = '#2E2E4A';
            ctx.fillText(teamText(ctx, x.members, x.name, PAD + CARD_W - 24 - tx, 24, 18, x.tag === '亚军'), tx, cy + 0.5);
          });
        }
        if (m.runnerUp && !m.isTeam) {
          roundRect(ctx, sx, y, subW, subH, 24);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.strokeStyle = 'rgba(132, 132, 182, 0.16)';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          roundRect(ctx, sx + 20, y + 16, 66, 28, 14);
          ctx.fillStyle = '#EFEFF8';
          ctx.fill();
          ctx.textAlign = 'center';
          ctx.fillStyle = '#4F4F7D';
          ctx.font = `bold 18px ${FONT}`;
          ctx.fillText('亚军', sx + 20 + 33, y + 30);

          const ruCy = multiSemi ? y + 86 : y + 72;
          const ruR = multiSemi ? 20 : 18;
          let rx = sx + 20;
          if (sm.runnerUpMembers && sm.runnerUpMembers.length) {
            const aw = drawAvatars(ctx, sm.runnerUpMembers, rx + ruR, ruCy, ruR);
            rx += aw + 12;
          }
          ctx.textAlign = 'left';
          ctx.fillStyle = '#2E2E4A';
          ctx.font = `bold 26px ${FONT}`;
          ctx.fillText(fitText(ctx, m.runnerUp, sx + subW - rx - 18), rx, ruCy);
          sx += subW + 14;
        }
        if (hasSemi && !m.isTeam) {
          const rw = m.runnerUp ? subW : CARD_W;
          roundRect(ctx, sx, y, rw, subH, 24);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.strokeStyle = 'rgba(132, 132, 182, 0.16)';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          roundRect(ctx, sx + 20, y + 16, 66, 28, 14);
          ctx.fillStyle = '#F2F2F8';
          ctx.fill();
          ctx.textAlign = 'center';
          ctx.fillStyle = '#70708C';
          ctx.font = `bold 18px ${FONT}`;
          ctx.fillText('四强', sx + 20 + 33, y + 30);

          sm.semis.forEach((s, si) => {
            const r = multiSemi ? 14 : 18;
            const cy = multiSemi ? (y + 68 + si * 36) : (y + 72);
            let tx = sx + 20;
            if (s.members && s.members.length) {
              const aw = drawAvatars(ctx, s.members, tx + r, cy, r);
              tx += aw + 10;
            }
            ctx.textAlign = 'left';
            ctx.fillStyle = '#323252';
            ctx.font = `bold ${multiSemi ? 22 : 24}px ${FONT}`;
            ctx.fillText(fitText(ctx, s.name, sx + rw - tx - 18), tx, cy);
          });
        }
        y += subH;
      }
      y += SEC_GAP;
    } else if (m.rb) {
      y += drawRedblue(ctx, m.rb, y) + SEC_GAP;
    } else if (sm.topRows && sm.topRows.length) {
      const th = 62 + sm.topRows.length * 64 + 18;
      roundRect(ctx, PAD, y, CARD_W, th, 28);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(132, 132, 182, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = '#323252';
      ctx.font = `bold 25px ${FONT}`;
      ctx.fillText('各组领跑与排名', PAD + 26, y + 34);

      let ry = y + 62;
      sm.topRows.forEach((r, idx) => {
        if (idx > 0) {
          ctx.beginPath();
          ctx.moveTo(PAD + 26, ry);
          ctx.lineTo(PAD + CARD_W - 26, ry);
          ctx.strokeStyle = '#F2F2F8';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        const midY = ry + 32;
        roundRect(ctx, PAD + 26, midY - 16, 86, 32, 16);
        ctx.fillStyle = r.hi ? '#C9E33A' : '#EFEFF8';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = r.hi ? '#2E3600' : '#4F4F7D';
        ctx.font = `bold 18px ${FONT}`;
        ctx.fillText(r.badge, PAD + 26 + 43, midY + 0.5);

        let nx = PAD + 126;
        if (r.members && r.members.length) {
          const aw = drawAvatars(ctx, r.members, nx + 16, midY, 16);
          nx += aw + 12;
        }
        ctx.textAlign = 'right';
        ctx.fillStyle = '#6E6EA3';
        ctx.font = `bold 21px ${NUM_FONT}`;
        const stW = ctx.measureText(r.stat).width;
        ctx.fillText(r.stat, PAD + CARD_W - 26, midY + 0.5);

        ctx.textAlign = 'left';
        ctx.fillStyle = '#2E2E4A';
        ctx.font = `bold 25px ${FONT}`;
        ctx.fillText(fitText(ctx, r.name, PAD + CARD_W - 42 - stW - nx), nx, midY + 0.5);
        ry += 64;
      });
      y += th + SEC_GAP;
    }

    // B. 3 列核心数据条
    const stats = sm.stats || [];
    const colGap = 14;
    const colW = (CARD_W - colGap * 2) / 3;
    stats.slice(0, 3).forEach((st, idx) => {
      const bx = PAD + idx * (colW + colGap);
      roundRect(ctx, bx, y, colW, 116, 24);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(132, 132, 182, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = '#4F4F7D';
      ctx.font = `bold 40px ${NUM_FONT}`;
      ctx.fillText(st.v, bx + colW / 2, y + 48);
      ctx.fillStyle = '#70708C';
      ctx.font = `20px ${FONT}`;
      ctx.fillText(st.l, bx + colW / 2, y + 88);
    });
    ctx.textAlign = 'left';
    y += 116 + SEC_GAP;

    // C. 精彩数据速览
    if (sm.highlights && sm.highlights.length) {
      const hh = 60 + sm.highlights.length * 76 + 18;
      roundRect(ctx, PAD, y, CARD_W, hh, 28);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(132, 132, 182, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = '#323252';
      ctx.font = `bold 25px ${FONT}`;
      ctx.fillText('本站数据速览', PAD + 26, y + 34);

      let hy = y + 60;
      sm.highlights.forEach((hl) => {
        roundRect(ctx, PAD + 22, hy + 6, CARD_W - 44, 62, 18);
        ctx.fillStyle = hl.lime ? '#F4F9E3' : '#F6F6FB';
        ctx.fill();

        ctx.font = `bold 18px ${FONT}`;
        const tw = ctx.measureText(hl.tag).width + 24;
        roundRect(ctx, PAD + 36, hy + 21, tw, 32, 16);
        ctx.fillStyle = hl.lime ? '#C9E33A' : '#E6E6F4';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = hl.lime ? '#2E3600' : '#4F4F7D';
        ctx.fillText(hl.tag, PAD + 36 + tw / 2, hy + 37.5);

        ctx.textAlign = 'left';
        ctx.fillStyle = '#2E2E4A';
        ctx.font = `bold 22px ${FONT}`;
        const tx = PAD + 36 + tw + 14;
        ctx.fillText(fitText(ctx, hl.text, PAD + CARD_W - 36 - tx), tx, hy + 37.5);
        hy += 76;
      });
      y += hh + SEC_GAP;
    } else {
      roundRect(ctx, PAD, y, CARD_W, 88, 24);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#70708C';
      ctx.font = `22px ${FONT}`;
      ctx.fillText('待开打 · 录分后自动汇总本站战报', W / 2, y + 44);
      ctx.textAlign = 'left';
      y += 88 + SEC_GAP;
    }

    // D. 底部页脚
    ctx.textAlign = 'center';
    ctx.fillStyle = '#9090AA';
    ctx.font = `20px ${FONT}`;
    ctx.fillText(`LULU 网球 · 单站战报${genDate ? ' · ' + genDate : ''}`, W / 2, H - 28);
    ctx.textAlign = 'left';
    return H;
  }

  // ── 2. 冠军高光横幅（完赛出冠军时展示） ──
  if (m.champion) {
    roundRect(ctx, PAD, y, CARD_W, champH(m), 28);
    const cg = ctx.createLinearGradient(PAD, y, PAD + CARD_W, y + champH(m));
    cg.addColorStop(0, '#F7FBE2');
    cg.addColorStop(1, '#FFFFFF');
    ctx.fillStyle = cg;
    ctx.fill();
    ctx.strokeStyle = '#C9E33A';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (m.isTeam) {
      drawTrio(ctx, m.championMembers, PAD + 116, CARD_W - 132, y + 50, 32, 26);
      if (m.runnerUp) {
        const { finalScore: fin = '', finalNote: note = '' } = m.summary || {};
        ctx.textAlign = 'center';
        ctx.fillStyle = '#70708C';
        ctx.fillText(teamText(ctx, null, `决赛${fin ? ' ' + fin.replace('-', ':') : ''}${note ? `（${note}）` : ''} 胜 ${m.runnerUp}`, CARD_W - 60, 21, 17, false), W / 2, y + 152);
      }
    }
    // 黄绿「冠军」徽章
    roundRect(ctx, PAD + 24, y + 32, 82, 48, 24);
    ctx.fillStyle = '#C9E33A';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#2E3600';
    ctx.font = `bold 24px ${FONT}`;
    ctx.fillText('冠军', PAD + 24 + 41, y + 56);

    let cx = PAD + 124;
    if (!m.isTeam) {
    if (m.championMembers && m.championMembers.length) {
      const avW = drawAvatars(ctx, m.championMembers, cx + 22, y + 56, 22);
      cx += avW + 14;
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#2E2E4A';
    ctx.font = `bold 34px ${FONT}`;
    ctx.fillText(fitText(ctx, m.champion, PAD + CARD_W - cx - 24), cx, y + (m.runnerUp ? 42 : 56));
    if (m.runnerUp) {
      ctx.fillStyle = '#70708C';
      ctx.font = `21px ${FONT}`;
      ctx.fillText(fitText(ctx, `亚军：${m.runnerUp}`, PAD + CARD_W - cx - 24), cx, y + 78);
    }
    }
    y += champH(m) + SEC_GAP;
  }

  // ── 3A. 红蓝对抗：总比分 + 名单 + 各场比分 ──
  if (m.rb) {
    y += drawRedblue(ctx, m.rb, y) + SEC_GAP;
    m.rb.matches.forEach((f) => {
      drawMatchCard(ctx, f, PAD, y, CARD_W, MATCH_H, false);
      y += MATCH_H + MATCH_GAP;
    });
    y += SEC_GAP;
  }

  // ── 3B. 小组赛（每组独立白卡：积分榜 + 可选 2 列组内对阵） ──
  if (m.groups && m.groups.length) {
    m.groups.forEach((g) => {
      const gh = groupHeight(m, g);
      roundRect(ctx, PAD, y, CARD_W, gh, 28);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(132, 132, 182, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 组标题行（去掉「前 N 名进入淘汰赛」提示文字，只保留组名、积分榜与进度，三者垂直居中对齐）
      roundRect(ctx, PAD + 24, y + 20, 82, 34, 17);
      ctx.fillStyle = '#EFEFF8';
      ctx.fill();
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#4F4F7D';
      ctx.font = `bold 22px ${FONT}`;
      ctx.fillText(g.name, PAD + 24 + 41, y + 37.5);

      ctx.textAlign = 'left';
      ctx.fillStyle = '#70708C';
      ctx.font = `21px ${FONT}`;
      ctx.fillText('积分榜', PAD + 118, y + 37);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#70708C';
      ctx.font = `21px ${FONT}`;
      ctx.fillText(`${g.done}/${g.total} ${m.isTeam ? '对抗' : '场'}`, PAD + CARD_W - 24, y + 37);
      ctx.textAlign = 'left';

      // 表头
      const thY = y + 78;
      ctx.fillStyle = '#9090AA';
      ctx.font = `19px ${FONT}`;
      ctx.fillText('名次', PAD + 24, thY);
      ctx.fillText(m.isDouble ? '队伍' : '球友', PAD + 88, thY);
      ctx.textAlign = 'right';
      ctx.fillText('胜-负', PAD + CARD_W - 116, thY);
      ctx.fillText('净胜局', PAD + CARD_W - 24, thY);
      ctx.textAlign = 'left';

      ctx.beginPath();
      ctx.moveTo(PAD + 24, thY + 18);
      ctx.lineTo(PAD + CARD_W - 24, thY + 18);
      ctx.strokeStyle = '#EFEFF7';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 积分榜行
      let ry = thY + 24;
      g.table.forEach((r, ri) => {
        if (ri > 0) {
          ctx.beginPath();
          ctx.moveTo(PAD + 24, ry);
          ctx.lineTo(PAD + CARD_W - 24, ry);
          ctx.strokeStyle = '#F5F5FA';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        const midY = ry + ROW_H / 2;
        // 名次圆
        ctx.beginPath();
        ctx.arc(PAD + 42, midY, 15, 0, Math.PI * 2);
        ctx.fillStyle = r.q ? '#C9E33A' : '#F2F2F8';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = r.q ? '#2E3600' : '#70708C';
        ctx.font = `bold 20px ${NUM_FONT}`;
        ctx.fillText(r.rank ? String(r.rank) : '—', PAD + 42, midY + 0.5);

        // 头像 + 名称
        let nx = PAD + 74;
        const avW = drawAvatars(ctx, r.members, nx + 18, midY, 18);
        nx += avW + 10;
        ctx.textAlign = 'left';
        ctx.fillStyle = r.withdrawn ? '#A4A4BC' : '#2E2E4A';
        ctx.font = `${r.q ? 'bold ' : ''}24px ${FONT}`;
        const nm = r.withdrawn ? `${r.name}（退赛）` : r.name;
        const nameW = PAD + CARD_W - 184 - nx;
        ctx.fillText(m.isTeam ? teamText(ctx, null, nm, nameW, 24, 18, r.q) : fitText(ctx, nm, nameW), nx, midY + 0.5);

        // 胜-负 & 净胜局
        ctx.textAlign = 'right';
        ctx.fillStyle = '#323252';
        ctx.font = `bold 24px ${NUM_FONT}`;
        ctx.fillText(`${r.win}-${r.lose}`, PAD + CARD_W - 116, midY + 0.5);
        ctx.fillStyle = r.diffText.startsWith('+') ? '#587400' : '#84849E';
        ctx.font = `bold 22px ${NUM_FONT}`;
        ctx.fillText(r.diffText, PAD + CARD_W - 24, midY + 0.5);
        ctx.textAlign = 'left';
        ry += ROW_H;
      });

      // 组内各场对阵（2 列网格）
      if (g.fixtures.length) {
        let fy = ry + 12;
        ctx.fillStyle = '#70708C';
        ctx.font = `bold 20px ${FONT}`;
        ctx.fillText('组内对阵', PAD + 24, fy + 14);
        fy += 36;
        const innerW = CARD_W - 48;
        const colW = (innerW - MATCH_GAP) / 2;
        if (m.isTeam) {
          g.fixtures.forEach((f, fi) => {
            if (fi) {
              ctx.beginPath();
              ctx.moveTo(PAD + 24, fy);
              ctx.lineTo(PAD + CARD_W - 24, fy);
              ctx.strokeStyle = '#F2F2F8';
              ctx.lineWidth = 1;
              ctx.stroke();
            }
            drawTieRow(ctx, f, PAD + 24, fy, innerW);
            fy += tieRowH(f);
          });
        } else g.fixtures.forEach((f, fi) => {
          const col = fi % 2;
          const row = Math.floor(fi / 2);
          const fx = PAD + 24 + col * (colW + MATCH_GAP);
          const curY = fy + row * (MATCH_H + MATCH_GAP);
          drawMatchCard(ctx, f, fx, curY, colW, MATCH_H, false);
        });
      }
      y += gh + SEC_GAP;
    });
  }

  // ── 3C. 淘汰赛各轮对阵（2 列网格；只有一场的轮次和上面的卡一样半宽、居中，12-13 用户嫌整行太大） ──
  if (m.rounds && m.rounds.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#323252';
    ctx.font = `bold 26px ${FONT}`;
    ctx.fillText(m.hasGroups ? '淘汰赛阶段' : '各轮对阵', PAD + 4, y + 16);
    y += 42;

    m.rounds.forEach((rd, rIdx) => {
      const isFinal = rIdx === m.rounds.length - 1 && rd.matches.length === 1;
      // 轮次标题条
      roundRect(ctx, PAD, y + 2, 116, 30, 15);
      ctx.fillStyle = isFinal ? '#C9E33A' : '#E6E6F4';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = isFinal ? '#2E3600' : '#4F4F7D';
      ctx.font = `bold 20px ${FONT}`;
      ctx.fillText(rd.name, PAD + 58, y + 17);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#84849E';
      ctx.font = `20px ${FONT}`;
      ctx.fillText(`${rd.matches.length} ${m.isTeam ? '对抗' : '场'}`, PAD + 128, y + 17);
      y += 42;

      const { cols, cardH, h: roundH } = roundLayout(m, rd);
      const colW = m.isTeam ? CARD_W : HALF_W;
      const left = cols === 1 ? PAD + (CARD_W - colW) / 2 : PAD;
      rd.matches.forEach((item, mi) => {
        const col = mi % cols;
        const row = Math.floor(mi / cols);
        const mx = left + col * (colW + MATCH_GAP);
        const my = y + row * (cardH + MATCH_GAP);
        (m.isTeam ? drawTieCard : drawMatchCard)(ctx, item, mx, my, colW, cardH, isFinal);
      });
      y += roundH + 18;
    });
    if (m.third) {
      // 三四名放在决赛下面，不干扰上面 rounds 和决赛的 isFinal 高光
      roundRect(ctx, PAD, y + 2, 136, 30, 15); // 标题条按「第 3、4 名」的宽度
      ctx.fillStyle = '#E6E6F4';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#4F4F7D';
      ctx.font = `bold 20px ${FONT}`;
      ctx.fillText('第 3、4 名', PAD + 68, y + 17);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#84849E';
      ctx.font = `20px ${FONT}`;
      ctx.fillText(m.third.done ? '已决出' : '1 场', PAD + 148, y + 17);
      y += 42;
      if (m.isTeam) drawTieCard(ctx, m.third, PAD, y, CARD_W, TIE_CARD_H, false);
      else drawMatchCard(ctx, m.third, PAD + (CARD_W - HALF_W) / 2, y, HALF_W, MATCH_H, false); // 和决赛一样半宽居中
      y += (m.isTeam ? TIE_CARD_H : MATCH_H) + 18;
    }
  }

  // ── 4. 底部简洁页脚 ──
  ctx.textAlign = 'center';
  ctx.fillStyle = '#9090AA';
  ctx.font = `20px ${FONT}`;
  ctx.fillText(`LULU 网球 · 活动对阵与战果${genDate ? ' · ' + genDate : ''}`, W / 2, H - 28);
  ctx.textAlign = 'left';
  return H;
}

async function render(canvas, draw, matches, opts) {
  const o = opts || {};
  const model = o.model || buildModel(draw, matches, o);
  // 先把照片加载好，再动画布：加载期间画布保持上一版（不白屏）；期间又开始了新的一轮（stale）就不碰画布
  const imgs = await loadPhotos(canvas, o.photos);
  if (typeof o.stale === 'function' && o.stale()) return null;
  const H = measureHeight(model);
  const draw1 = async (maxSide) => {
    const dpr = dprOf(H, maxSide);
    const cw = Math.round(W * dpr);
    const ch = Math.round(H * dpr);
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    else if (typeof ctx.scale === 'function') ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    paint(ctx, model, o.genDate || '', imgs);
    if (typeof o.painted === 'function') o.painted(); // 画布上已经是新图（导出还要一会儿）：页面这时就可以淡入
    return new Promise((ok, bad) => wx.canvasToTempFilePath({
      canvas, destWidth: cw, destHeight: ch,
      fileType: 'jpg', quality: 0.92, success: ok, fail: bad,
    }));
  };
  let r;
  try { r = await draw1(MAX_SIDE); }
  catch (e) {
    if (dprOf(H, MAX_SIDE) === dprOf(H, SAFE_SIDE)) throw e;
    r = await draw1(SAFE_SIDE); // 个别机型画布不够大导出失败：按保守的高度上限再画一次
  }
  return { filePath: r.tempFilePath, width: W, height: H, model };
}

// 导出清晰度：默认 2 倍（宽 1500，全屏预览放大看也清楚；2026-12-05 从 1.5 倍提高）。图太长时才往下压，免得超过画布上限：
//   单边不超过 MAX_SIDE、总像素不超过 MAX_AREA（iOS 画布上限约 4096×4096 的面积）。
//   2026-12-05：原来高度上限 3840，带组内对阵的完整版（12 人约 3500 高）只剩 1.1 倍、看着糊，放宽到 8192；
//   导出失败时退回 SAFE_SIDE 再画一次。
const BASE_DPR = 2;
const MAX_SIDE = 8192;
const SAFE_SIDE = 3840;
const MAX_AREA = 16000000;
function dprOf(H, maxSide) {
  const h = Math.max(H, 1);
  return Math.min(BASE_DPR, maxSide / h, Math.sqrt(MAX_AREA / (W * h)));
}

// 等照片最多这么久（换链接、加载图片各算一次）：到点没好的画首字圆，不让页面一直不能保存
const PHOTO_WAIT_MS = 3000;
// 等 p 最多 ms 毫秒（到点就不等了，p 照常在后台结束）；p 出错也算结束
function within(p, ms) {
  let timer = null;
  return Promise.race([
    Promise.resolve(p).catch(() => null),
    new Promise((ok) => { timer = setTimeout(ok, ms); }),
  ]).then(() => { clearTimeout(timer); });
}

// photos：{ 显示名: 图片地址 }（页面只放同意了最新版说明的人和本人）；整批最多等 PHOTO_WAIT_MS，加载不出来的画首字圆
// 已加载的照片按画布、地址记住：切换完整版 / 精简版、拿到最新授权重画时不用再加载一遍（画布换了就重新加载）
const loaded = typeof WeakMap === 'function' ? new WeakMap() : null;
async function loadPhotos(canvas, photos) {
  const names = Object.keys(photos || {}).filter((n) => photos[n]);
  if (!names.length) return {};
  const { loadAvatar } = require('./poster');
  let seen = null;
  if (loaded && canvas && typeof canvas === 'object') {
    seen = loaded.get(canvas);
    if (!seen) { seen = new Map(); loaded.set(canvas, seen); }
  }
  const got = {};
  await within(Promise.all(names.map((n) => {
    const src = photos[n];
    if (seen && seen.has(src)) { got[n] = seen.get(src); return null; }
    return loadAvatar(canvas, src).then((img) => { if (img) { got[n] = img; if (seen) seen.set(src, img); } }).catch(() => {});
  })), PHOTO_WAIT_MS);
  return Object.assign({}, got); // 到点后晚到的图不进这一版
}

module.exports = {
  W,
  PHOTO_WAIT_MS,
  dprOf,
  within,
  buildModel,
  measureHeight,
  paint,
  render,
};
