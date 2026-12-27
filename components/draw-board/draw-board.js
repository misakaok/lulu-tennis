const E = require('../../utils/event');
const R = require('../../utils/rating');
const S = require('../../utils/stats');
const db = require('../../utils/db');

// 把每盘局分拆成逐盘等宽列（含抢七上标、是否赢下该盘），用于 TNNS Live 风格对齐排版
function setColsOf(sets, side) {
  const opp = side === 'a' ? 'b' : 'a';
  const tbKey = side === 'a' ? 'tbA' : 'tbB';
  return (sets || []).map((s) => {
    const v = Number(s[side]), o = Number(s[opp]);
    const tb = s[tbKey];
    return {
      v: Number.isFinite(v) ? String(v) : '',
      w: Number.isFinite(v) && Number.isFinite(o) && v > o,
      tb: tb !== undefined && tb !== null && tb !== '' ? String(tb) : '',
    };
  });
}

// 遭遇赛的一次对抗：写单打、双打两场的局分（前单后双），底色给赢下那场的（2026-12-28 用户选的；原来写赢了几场，1:1 看不出谁赢）。
// 弃权、没开打就退赛的没有局分，写「胜 / 弃 / 退」，不编比分；三盘两胜的写这一场的总局数
function tieColsOf(d, idx, m) {
  const lu = E.lineupOf(d, m.key, m.a.name, m.b.name);
  if (!lu) return null;
  const a = [], b = [];
  for (const k of ['s', 'd']) {
    const r = E.resultFor(idx[m.key + k], E.teamLabel(lu[k][0]), E.teamLabel(lu[k][1]));
    if (!r) return null;
    const win = r.winner === 'a';
    let va, vb, tb = ['', ''];
    if (r.sets.length === 1) {
      const x = setColsOf(r.sets, 'a')[0], y = setColsOf(r.sets, 'b')[0];
      va = x.v; vb = y.v; tb = [x.tb, y.tb];
    } else if (r.sets.length) {
      const g = E.gamesOf({ sets: r.sets, outcome: 'normal' }); va = String(g[0]); vb = String(g[1]);
    } else {
      const lost = r.outcome === 'retired' ? '退' : '弃'; va = win ? '胜' : lost; vb = win ? lost : '胜';
    }
    const txt = !r.sets.length;
    a.push({ v: va, w: win, tb: tb[0], txt }); b.push({ v: vb, w: !win, tb: tb[1], txt });
  }
  return { a, b };
}

// 参赛者（单打 1 人 / 双打 2 人）的头像列表：交给全局 <pl-av> 渲染真实头像或彩色首字圆
// 性别：头像右下角角标（和场次列表同一份）。页面按这次读到的球员算好 { 名字: '男' / '女' } 传进来（genders）；
// 不读本机存储：超过 24 小时没校验成员资格、或第一次打开时，本机缓存读不到，角标会缺。没传时才按本机球员资料找
let gOf = () => '';
function avatarsOf(d, ent) {
  if (!ent) return [];
  const uidOf = (d && d.uidOf) || {};
  return E.membersOf(d, ent).map((name) => ({ name, uid: uidOf[name] || '', gender: gOf(name, uidOf[name]) }));
}
// 遭遇赛积分榜：一队三人各占一行。这一队还没打完的对抗里，按轮次第一次阵容已公布的（没有就看本队交了、还没公布的那次），
// 把打单打的排第一行、标「单打」，另外两人标「双打」：公布了大家都看得到（on）；没公布时只有本队自己看得到自己交的（own，虚线，picks 是云端只发给本队的）；
// 这次打完标签就收起，下一次按新的阵容标
function teamMembers(d, row, fixtures, picks) {
  const avs = avatarsOf(d, row.name);
  const open = fixtures.filter((x) => (x.a === row.name || x.b === row.name) && x.ready && !x.void && !x.done);
  let single = '', mode = '';
  for (const f of open) {
    const lu = E.lineupOf(d, f.key, f.a, f.b);
    if (lu) { single = lu.s[f.a === row.name ? 0 : 1][0]; mode = 'on'; break; }
  }
  if (!mode) {
    const f = open.find((x) => picks && picks[x.key] && E.membersOf(d, row.name).indexOf(picks[x.key]) >= 0);
    if (f) { single = picks[f.key]; mode = 'own'; }
  }
  return memsOf(avs, single, mode);
}
// 一队三人按阵容排好：打单打的在第一行
function memsOf(avs, single, mode) {
  const list = single ? avs.filter((a) => a.name === single).concat(avs.filter((a) => a.name !== single)) : avs;
  return list.map((a, i) => Object.assign({}, a, { role: single ? (a.name === single ? '单打' : '双打') : '', chip: mode && (a.name === single ? 's' : 'd') + ' ' + mode, first: i === 0 }));
}
// 淘汰赛对阵卡里的一队（遭遇赛）：同样三人各占一行；这次对抗还没打完、阵容定了就标「单打 / 双打」
function tieMembers(d, m, k, picks) {
  const x = m[k];
  if (!x.avs.length) return [];
  let single = '', mode = '';
  if (!m.done && !m.auto && !m.hasBye && m.a.name && m.b.name && !m.a.tbd && !m.b.tbd) {
    const lu = E.lineupOf(d, m.key, m.a.name, m.b.name);
    if (lu) { single = lu.s[k === 'a' ? 0 : 1][0]; mode = 'on'; }
    else if (picks && picks[m.key] && E.membersOf(d, x.name).indexOf(picks[m.key]) >= 0) { single = picks[m.key]; mode = 'own'; }
  }
  return memsOf(x.avs, single, mode);
}
// 遭遇赛「头像 | 名字 | 单打双打」的名字栏宽度（rpx）：整张积分榜（所有组、所有队）或整张对阵表用同一个宽度，
// 所有队的标签都在同一条竖线上（12-13 用户要求）。按最长的那一行估算（汉字 1 个字宽、英文数字约 0.6 个，第一行带种子号的加上种子号），
// 最多 cap（格子放得下的宽度，再长的名字省略）；rpx 跟屏幕宽度等比，各机型一样
function memWidth(teams, font, seedW, cap) {
  const textW = (s) => Array.from(String(s || '')).reduce((w, ch) => w + (ch.charCodeAt(0) < 256 ? 0.6 : 1), 0) * font;
  let w = 0;
  teams.forEach((t) => (t.mems || []).forEach((m) => { w = Math.max(w, textW(m.name) + (m.first && t.seed ? seedW : 0)); }));
  return Math.min(cap, Math.ceil(w) + 4);
}
function refreshGender(map) { gOf = map ? (name) => map[name] || '' : S.genderFinder(db.cachedPlayersFull()); }

// 补齐淘汰赛对阵卡展示数据（轮次和三四名共用）
function decorateMatch(d, m, isMe, picks, idx) {
  const tie = m.tie && idx ? tieColsOf(d, idx, m) : null;
  const hasSets = !!(m.sets && m.sets.length);
  ['a', 'b'].forEach((k) => {
    const x = m[k];
    x.avs = !x.bye && !x.tbd && x.name ? avatarsOf(d, x.name) : [];
    x.setCols = tie ? tie[k] : setColsOf(m.sets, k);
    x.mine = !!x.name && isMe(x.name);
    // 结果标签：轮空 / 弃权胜 / 弃权负 / 退赛（不生成虚假局分）
    x.tag = '';
    if (m.auto && x.win) x.tag = '轮空';
    else if (m.outcome === 'walkover') x.tag = x.win ? '弃权胜' : x.lose ? '弃权负' : '';
    else if (m.outcome === 'retired' && x.lose) x.tag = '退赛';
  });
  m.hasSets = hasSets;
  m.done = !!(m.a.win || m.b.win);
  m.lit = !!((m.a && m.a.name) || (m.b && m.b.name));
  if (E.isTeam(d)) ['a', 'b'].forEach((k) => { m[k].mems = tieMembers(d, m, k, picks); });
  return m;
}

// 冠军卡：头像、种子号，和决赛的比分、对手（按冠军这边写，比如「6–4 胜 Jerry」；弃权 / 退赛只写标签，不编局分；轮空到最后的不写这一行）
function championOf(d, champ, rounds) {
  if (!champ || !champ.name) return null;
  const rd = rounds[rounds.length - 1];
  const m = rd && rd.matches[0];
  const side = m && !m.auto ? (m.a.win ? 'a' : m.b.win ? 'b' : '') : '';
  let finalScore = '', finalOpp = '', finalTag = '';
  if (side && m[side].name === champ.name) {
    const o = side === 'a' ? 'b' : 'a';
    finalOpp = m[o].name || '';
    if (m.outcome === 'walkover') finalTag = '对手弃权';
    else if (m.tie) {
      const t = side === 'a' ? m.tie : { wins: [m.tie.wins[1], m.tie.wins[0]], games: [m.tie.games[1], m.tie.games[0]], byGames: m.tie.byGames, byDouble: m.tie.byDouble };
      finalScore = E.tieText(t);
    } else {
      if (m.outcome === 'retired') finalTag = '对手退赛';
      finalScore = (m.sets || []).filter((x) => Number.isFinite(Number(x[side])) && Number.isFinite(Number(x[o])))
        .map((x) => `${x[side]}–${x[o]}`).join(' ');
    }
  }
  return { name: champ.name, seed: champ.seed || '', avs: avatarsOf(d, champ.name), finalOpp, finalScore, finalTag };
}

// 显示对阵表（淘汰赛）或小组赛积分榜，结果由活动里录入的比分算出
Component({
  properties: {
    draw: { type: Object, value: null },      // 活动（draws 里的一条）
    matches: { type: Array, value: [] },      // 这个活动已录入的比分
    editable: { type: Boolean, value: false }, // 点比赛能否进入录分
    me: { type: String, value: '' },           // 当前用户昵称，用来高亮
    genders: { type: Object, value: null },    // { 名字: '男' / '女' }：页面按这次读到的球员算好传进来（只含这个活动里的人）
    picks: { type: Object, value: null },      // 遭遇赛：本队交了、还没公布的阵容 { 对抗 key: 打单打的人 }（云端只发给本队）
  },
  data: { rounds: [], champion: null, third: null, groups: [], colH: 0, isDouble: false, isTeam: false, memW: 0, pmemW: 0, activeRound: 0, scrollInto: '' },
  observers: {
    'draw, matches, me, genders, picks'(d, matches, me, genders, picks) {
      if (!d) return;
      refreshGender(genders);
      const isMe = (ent) => !!me && E.membersOf(d, ent).indexOf(me) >= 0;
      const isDouble = E.cfgOf(d).type !== 'single'; // 双打、遭遇赛：对阵格子放得下两三个头像
      const isTeam = E.isTeam(d);
      let groups = [], rounds = [], champion = null, third = null, colH = 0, koPending = false, memW = 0, pmemW = 0;
      const raw = E.hasGroups(d) ? E.groupsFor(d, matches || []) : [];
      // 小组赛＋淘汰赛：先排出淘汰赛，补空位的最佳第 N 名在积分榜上也标「晋级」
      const v = E.hasKo(d) ? (d.mode === 'groups_ko' ? E.knockoutFor(d, matches || [], raw) : E.bracketFor(d, matches || [])) : null;
      const wild = (v && v.wild) || [];
      if (E.hasGroups(d)) {
        const adv = d.mode === 'groups_ko' ? (d.advance === 1 ? 1 : 2) : 0;
        groups = raw.map((g) => {
          const table = g.table.map((r) => Object.assign({}, r, {
            avs: avatarsOf(d, r.name),
            mems: isTeam ? teamMembers(d, r, g.fixtures, picks) : null,
            col3: isTeam ? r.gameDiff : r.setDiff,
            col4: isTeam ? (r.dblGameDiff || 0) : r.gameDiff,
            mine: isMe(r.name),
            q: !!(adv && r.rank && (r.rank <= adv || wild.indexOf(r.name) >= 0)),
            wdText: r.withdrawn === 'void' ? '退赛·成绩取消' : r.withdrawn ? '退赛' : '',
          }));
          return {
            name: g.name, done: g.done, total: g.fixtures.length,
            hasQ: adv > 0, // 仅小组赛＋淘汰赛且有晋级名额时显示对应图例
            hasSeed: table.some((r) => !!r.seed), // 仅该组存在种子时显示种子号图例
            table,
          };
        });
      }
      if (isTeam && groups.length) {
        const rows = [];
        groups.forEach((g) => g.table.forEach((r) => rows.push(r)));
        memW = memWidth(rows, 26, 48, 170);
      }
      if (v) {
        koPending = d.mode === 'groups_ko' && !v.complete;
        const idx = isTeam ? E.indexFor(matches || [], d._id) : null;
        v.rounds.forEach((rd, rIdx) => {
          rd.id = `rd-${rIdx}`;
          rd.matches.forEach((m) => decorateMatch(d, m, isMe, picks, idx));
        });
        if (v.third) {
          third = decorateMatch(d, v.third, isMe, picks, idx);
          third.a.rankTag = third.done ? (third.a.win ? '第 3 名' : '第 4 名') : '';
          third.b.rankTag = third.done ? (third.b.win ? '第 3 名' : '第 4 名') : '';
        }
        rounds = v.rounds; champion = championOf(d, v.champion, rounds);
        // 冠军路线（2026-12-09 用户选的黄绿版）：决出冠军后，冠军赢下的每一场标 cp（连线加粗变黄绿）、冠军那一行标 cw（左竖条变黄绿），
        // 下一轮冠军所在的格子标 cpIn（进来的横线也变黄绿）；冠军没决出时不画
        if (champion) {
          const cn = champion.name;
          rounds.forEach((rd, rIdx) => rd.matches.forEach((m) => {
            const s = m.a.win && m.a.name === cn ? 'a' : m.b.win && m.b.name === cn ? 'b' : '';
            m.cp = !!s;
            if (s) m[s].cw = true;
            m.cpIn = rIdx > 0 && (m.a.name === cn || m.b.name === cn);
          }));
        }
        colH = (rounds.length ? rounds[0].matches.length : 0) * (isTeam ? 404 : 176); // 遭遇赛一队三行，格子高一些
        if (isTeam) {
          const sides = [];
          rounds.concat(third ? [{ matches: [third] }] : []).forEach((rd) => rd.matches.forEach((m) => sides.push(m.a, m.b)));
          pmemW = memWidth(sides, 22, 44, 160);
        }
      }
      const activeRound = this.data.activeRound < rounds.length ? this.data.activeRound : 0;
      const next = {
        groups, rounds, champion, third, colH, isDouble, isTeam, activeRound, memW, pmemW,
        both: d.mode === 'groups_ko', koPending,
      };
      const sig = JSON.stringify(next);
      if (sig === this._boardSig) return;
      this._boardSig = sig;
      this.setData(next);
    },
  },
  methods: {
    jumpRound(e) {
      const i = Number(e.currentTarget.dataset.i);
      if (!Number.isInteger(i) || i < 0 || i >= this.data.rounds.length) return;
      this.setData({ activeRound: i, scrollInto: `rd-${i}` });
    },
    tapMatch(e) {
      if (!this.data.editable) return;
      const { r, i } = e.currentTarget.dataset;
      const m = this.data.rounds[r].matches[i];
      // 轮空没有比赛记录：点了说明一下（直接晋级，本场未计入水平分）；两边都轮空的空位不提示
      if (m.hasBye) { if (m.auto) wx.showToast({ title: `轮空直接晋级，${R.unratedOf('bye').title}`, icon: 'none', duration: 2500 }); return; }
      if (m.auto) return;
      this.triggerEvent('open', { key: m.key, ready: m.ready });
    },
    tapThird() {
      if (!this.data.editable || !this.data.third) return;
      const m = this.data.third;
      this.triggerEvent('open', { key: m.key, ready: m.ready });
    },
  },
});
