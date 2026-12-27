// 我的：就是自己的球员主页（和报名名单 / 排行榜点进去的球员主页共用 components/player-home），
// 不显示近期比赛（player-home 的 mine）；下方为 Bento 个人档案区（2026-12-14 改版）：
//   近 30 场胜负 + 赛季目标双格（纯展示）→ 我的主力装备橱窗（两格纯展示，点「球拍管理 ›」切球拍 tab）→ 球风数据雷达卡 → LULU 积分 / 成长档案 / 生涯成就三列瓷砖 → 克星 · 苦主 → 管理员列表。
const C = require('../../utils/cup');
const R = require('../../utils/rating');
const K = require('../../utils/racket');
const CUP_KEY = 'cache_cup_mine'; // 「我的 LULU 积分」卡上次的结果：{ uid, cup }

// 球风数据卡的五个维度和近 30 场空格子：summary 到之前先占位，卡片高度不跳
const PV = require('../../utils/player');
const AXES0 = PV.styleView([], '', '').axes.map((a) => ({ k: a.k, l: a.l, v: 0 }));
// 近 30 场胜负卡：格子固定 30 个，打过的写 w / l，没打满的留空；没打过的不写场数和下面那行字（12-22 用户要求）。ready：比赛数据读到了
const dotsOf = (res) => Array.from({ length: 30 }, (_, i) => ({ i, r: i < res.length ? (res[i] ? 'w' : 'l') : '' }));
const last30View = (l) => ({ ready: true, dots: dotsOf(l.res), played: l.res.length, sub: l.res.length ? `赢了 ${l.win} 场` : '' });
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

// 计算「赛季目标 / 下一档进度」Bento 卡片（覆盖等级 / 场次 / 训练时长三类目标）
function buildGoalCard(curLevel, yearPlayed, goals, yearTrainMin) {
  const year = String(new Date().getFullYear());
  const g = (Array.isArray(goals) ? goals : []).find((x) => x && String(x.year) === year);
  const lvGoal = g ? Number(g.level) || 0 : 0;
  const mGoal = g ? Number(g.matches) || 0 : 0;
  const hGoal = g ? Number(g.hours) || 0 : 0;
  // 1. 设了等级目标
  if (lvGoal > 0) {
    if (typeof curLevel === 'number') {
      const done = Number(R.fmt(curLevel)) >= lvGoal;
      const base = Math.max(1.0, lvGoal - 1.5);
      const span = Math.max(0.5, lvGoal - base);
      const pct = done ? 100 : Math.max(6, Math.min(99, Math.round(((curLevel - base) / span) * 100)));
      const gap = Math.max(0.01, Math.round((lvGoal - curLevel) * 100) / 100);
      return {
        title: '赛季目标', big: R.fmt(curLevel), unit: `/ ${R.fmtTier(lvGoal)} 档`,
        pct, sub: done ? '已达成目标' : `差 ${R.fmt(gap)} 达标`, pctText: `${pct}%`, done,
      };
    }
    return { title: '赛季目标', big: '待定级', unit: `目标 ${R.fmtTier(lvGoal)}`, pct: 0, sub: '', pctText: '', done: false, none: true };
  }
  // 2. 设了年度场次目标
  if (mGoal > 0) {
    const played = Number(yearPlayed) || 0;
    const done = played >= mGoal;
    const pct = Math.min(100, Math.round((played / mGoal) * 100));
    return {
      title: '年度目标', big: String(played), unit: `/ ${mGoal} 场`,
      pct, sub: done ? '已达成目标' : `还差 ${mGoal - played} 场`, pctText: `${pct}%`, done,
    };
  }
  // 3. 设了年度训练时长目标
  if (hGoal > 0) {
    const hours = Math.round(((Number(yearTrainMin) || 0) / 60) * 10) / 10;
    const done = hours >= hGoal;
    const pct = Math.min(100, Math.round((hours / hGoal) * 100));
    const left = Math.round(Math.max(0, hGoal - hours) * 10) / 10;
    return {
      title: '训练目标', big: String(hours), unit: `/ ${hGoal} 小时`,
      pct, sub: done ? '已达成目标' : `还差 ${left} 小时`, pctText: `${pct}%`, done,
    };
  }
  // 4. 还没设赛季目标：有比赛等级时展示升入下一 0.5 档进度
  if (typeof curLevel === 'number') {
    const floor = Math.floor(curLevel * 2) / 2;
    const next = Math.min(7.0, floor + 0.5);
    const pct = curLevel >= 7.0 ? 100 : Math.max(6, Math.min(99, Math.round(((curLevel - floor) / 0.5) * 100)));
    const gap = Math.max(0.01, Math.round((next - curLevel) * 100) / 100);
    return {
      title: '赛季目标', big: R.fmt(curLevel), unit: `/ ${R.fmtTier(next)} 档`,
      pct, sub: curLevel >= 7.0 ? '已达最高档' : `差 ${R.fmt(gap)} 升档`, pctText: `${pct}%`, done: curLevel >= 7.0,
    };
  }
  return { title: '赛季目标', big: '待定级', unit: '', pct: 0, sub: '', pctText: '', done: false, none: true };
}

// 从球拍列表提取主力球拍 + 当前球线摘要（与球拍页同一套口径）
function buildEquip(data) {
  const rackets = (data && data.rackets) || [];
  const logs = (data && data.logs) || [];
  if (!rackets.length) return null;
  const list = rackets.slice().sort((a, b) => (a.status === 'retired') - (b.status === 'retired') || (a.status === 'spare') - (b.status === 'spare') || a.no - b.no);
  const r = list[0];
  const s = K.summary(r, logs, todayStr());
  const mineStr = logs.filter((l) => l.racketId === r.id && l.kind === 'string')
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
  return {
    id: r.id, brand: r.brand, model: r.model, look: K.lookOf(r, logs),
    title: K.racketTitle(r), name: K.racketName(r),
    str: s.lastString ? { short: mineStr ? K.stringShort(mineStr) : s.lastString.text } : null,
  };
}

Page({
  data: {
    myId: '', joinedAt: 0, isAdmin: false, cup: null,
    home: { report: null, axes: AXES0, topAxis: -1 },
    last30: { ready: false, dots: dotsOf([]), played: 0, sub: '' },
    goalCard: buildGoalCard(null, 0, []),
    equip: null, equipReady: false,
  },

  // 球员卡（按 myId 显示）、装备橱窗和成员管理入口先按本机记得的身份显示（24 小时内确认过），不等云端；load 拿到身份后再更正
  onLoad() {
    wx.hideShareMenu({ fail() {} }); // 战绩、排行、我的（带昵称和战绩）不能转发，菜单里不显示转发；只有活动首页能分享
    const M = require('../../utils/member');
    if (!M.knownActive()) return;
    let myId = '';
    let joinedAt = 0;
    try { myId = wx.getStorageSync('my_openid') || ''; joinedAt = Number(wx.getStorageSync('joined_at')) || 0; } catch (e) {}
    // 我的 LULU 积分：先显示本机记着的上一次结果（同一账号、同一年），云端读完再更正（2026-11-24 用户嫌出来慢）
    let cup = null;
    try { const c = wx.getStorageSync(CUP_KEY); if (c && c.uid === myId && c.cup && c.cup.year === C.thisYear()) cup = c.cup; } catch (e) {}
    const patch = Object.assign({ myId, joinedAt, isAdmin: M.isAdminLocal() }, cup ? { cup } : {});
    try {
      const RK = require('../../utils/rackets');
      const cached = RK && RK.cachedList && RK.cachedList();
      if (cached) { patch.equip = buildEquip(cached); patch.equipReady = true; }
    } catch (e) {}
    try {
      const A = require('../../utils/archive');
      const pk = A && A.peekTraining && A.peekTraining();
      if (pk && Array.isArray(pk.goals)) this.goals = pk.goals;
      const yr = String(new Date().getFullYear());
      if (pk && Array.isArray(pk.logs)) {
        this.yearTrainMin = pk.logs.reduce((sum, x) => sum + (x && String(x.date || '').slice(0, 4) === yr ? (Number(x.minutes) || 0) : 0), 0);
      }
      if (this.goals) patch.goalCard = buildGoalCard(null, 0, this.goals, this.yearTrainMin || 0);
    } catch (e) {}
    this.setData(patch);
  },
  onShow() {
    require('../../utils/tabbar').sync(this, 4);
    require('../../utils/alerts').applyBadges(true); // 从非 tab 页回来时补设角标（在非 tab 页设会失败）
    this.refreshAll();
  },
  onPullDownRefresh() {
    require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存（管理员刚更正 / 撤下的积分也马上看到）
    const c = this.selectComponent('#home');
    Promise.all([this.refreshAll(), c ? c.load() : null]).then(() => wx.stopPullDownRefresh());
  },

  // 合并 onShow / 下拉刷新的 5 路数据读取：并发拉取后统一做一次 diff，最多 1 次 setData（缓存未变 0 次）
  async refreshAll() {
    const seq = this.refreshSeq = (this.refreshSeq || 0) + 1;
    const patch = {}, meta = {};
    await Promise.all([
      this.load(patch),
      this.loadGrowth(),
      this.loadCup(patch, meta),
      this.loadGoal(patch),
      this.loadEquip(patch),
    ]);
    if (seq !== this.refreshSeq) return;
    // 目标卡等几路都读完再按最新的等级、场次算：等的时候比赛数据可能已经到了（onHomeSummary），先算好的会把它盖回 0 场
    const goalCard = buildGoalCard(this.curLevel, this.yearPlayed || 0, this.goals || [], this.yearTrainMin || 0);
    if (JSON.stringify(goalCard) !== JSON.stringify(this.data.goalCard)) patch.goalCard = goalCard;
    if (Object.keys(patch).length) this.setData(patch);
    if (meta.cupSrc) { this.cupSrc = meta.cupSrc; this.cupKey = meta.cupKey; }
  },

  // 我的 LULU 积分（2026-11-23 用户要求）：今年的单打 / 双打积分（遭遇赛有分才显示）+ 最近一站。
  async loadCup(sink, meta) {
    const seq = this.cupSeq = (this.cupSeq || 0) + 1;
    try {
      const [r, myId] = await Promise.all([require('../../utils/cloud').cached('cupList'), require('../../utils/db').myOpenid()]);
      if (seq !== this.cupSeq) return;
      const list = (r && r.list) || [];
      const year = C.thisYear();
      const key = [myId, year].join('|');
      if (list === this.cupSrc && key === this.cupKey) return;
      const m = C.mine(list, myId, year);
      const n = C.numText;
      const l = C.latestOf(list, myId);
      const stops = m.single.stops + m.double.stops + m.encounter.stops;
      const cup = {
        year, any: stops > 0,
        single: n(m.single.total), double: n(m.double.total), encounter: m.encounter.stops ? n(m.encounter.total) : '',
        last: l ? { date: l.year === year ? l.date.slice(5) : l.date, kind: C.stopKindText(l), format: C.formatText(l.format), tier: C.tierText(l.tier), total: n(l.total), which: l.board, year: l.year } : null,
      };
      if (JSON.stringify(cup) !== JSON.stringify(this.data.cup)) {
        if (sink) { sink.cup = cup; if (meta) { meta.cupSrc = list; meta.cupKey = key; } }
        else { this.cupSrc = list; this.cupKey = key; this.setData({ cup }); }
        try { wx.setStorage({ key: CUP_KEY, data: { uid: myId, cup }, fail() {} }); } catch (e) {}
      } else {
        this.cupSrc = list; this.cupKey = key;
      }
    } catch (e) { console.error(e); }
  },
  openCup() {
    const l = this.data.cup && this.data.cup.last;
    const year = this.data.cup && !this.data.cup.any && l ? l.year : C.thisYear();
    wx.navigateTo({ url: `/pkg-manage/cup-mine/cup-mine?year=${year}&which=${l && l.year === year ? l.which : 'single'}` });
  },

  // 成长档案：先把私人记录读到缓存里，点进去就能马上显示；读不到不提示
  loadGrowth() {
    return require('../../utils/archive').list().catch((e) => console.warn('[我的] 私人记录预读失败', e && e.message));
  },

  // 赛季目标：读云端 60 秒缓存，刷新 Bento 目标进度条
  async loadGoal(sink) {
    const seq = this.goalSeq = (this.goalSeq || 0) + 1;
    try {
      const A = require('../../utils/archive');
      if (!A || !A.training) return;
      const r = await A.training();
      if (seq !== this.goalSeq) return;
      this.goals = (r && r.goals) || [];
      const yr = String(new Date().getFullYear());
      const logs = Array.isArray(r && r.logs) ? r.logs : [];
      this.yearTrainMin = logs.reduce((sum, x) => sum + (x && String(x.date || '').slice(0, 4) === yr ? (Number(x.minutes) || 0) : 0), 0);
      if (sink) return; // refreshAll 几路都读完后统一算
      const goalCard = buildGoalCard(this.curLevel, this.yearPlayed || 0, this.goals || [], this.yearTrainMin || 0);
      if (JSON.stringify(goalCard) !== JSON.stringify(this.data.goalCard)) this.setData({ goalCard });
    } catch (e) { /* 读不到沿用升档进度 */ }
  },
  // 我的主力装备：60 秒缓存读本人球拍与穿线记录，渲染 Bento 主力球拍 + 当前球线橱窗
  async loadEquip(sink) {
    const seq = this.equipSeq = (this.equipSeq || 0) + 1;
    try {
      const RK = require('../../utils/rackets');
      if (!RK || !RK.load) return;
      const r = await RK.load();
      if (seq !== this.equipSeq) return;
      const equip = buildEquip(r);
      if (!this.data.equipReady || JSON.stringify(equip) !== JSON.stringify(this.data.equip)) {
        if (sink) { sink.equip = equip; sink.equipReady = true; } else this.setData({ equip, equipReady: true });
      }
    } catch (e) { /* 读不到保持现有缓存 */ }
  },

  async load(sink) {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    try {
      const member = require('../../utils/member');
      const ms = await member.statusCached();
      if (seq !== this.loadSeq || !ms) return;
      const patch = sink || {};
      if (ms.uid !== this.data.myId || ms.isAdmin !== this.data.isAdmin) { patch.myId = ms.uid; patch.isAdmin = ms.isAdmin; }
      if ((ms.joinedAt || 0) !== this.data.joinedAt) patch.joinedAt = ms.joinedAt || 0;
      if (!sink && Object.keys(patch).length) this.setData(patch);
    } catch (e) { console.error(e); }
  },
  openMembers(e) {
    const cloud = require('../../utils/cloud');
    if (cloud.prefetch) cloud.prefetch('listMembers');
    const tab = (e && e.currentTarget && e.currentTarget.dataset.tab) || 'active';
    wx.navigateTo({ url: '/pkg-manage/members/members' + (tab ? '?tab=' + tab : '') });
  },
  openBanners() { wx.navigateTo({ url: '/pkg-manage/banners/banners' }); },
  // 球员主页组件算好的「球风与年度数据」及近 30 场胜负
  onHomeSummary(e) {
    const d = e.detail || {};
    const rep = d.report || null;
    // 只留渲染层用到的 tag / radar，避免把 last30 / axes 在 home.report 里重复序列化一份
    const slimRep = rep ? { tag: rep.tag || '', radar: rep.radar || '' } : null;
    const home = { report: slimRep, axes: (rep && rep.axes) || AXES0, topAxis: rep && typeof rep.topAxis === 'number' ? rep.topAxis : -1 };
    const patch = {};
    if (JSON.stringify(home) !== JSON.stringify(this.data.home)) patch.home = home;
    if (rep && rep.last30) {
      const last30 = last30View(rep.last30);
      if (JSON.stringify(last30) !== JSON.stringify(this.data.last30)) patch.last30 = last30;
    }
    if (rep && 'curLevel' in rep) {
      this.curLevel = rep.curLevel;
      this.yearPlayed = rep.yearPlayed || 0;
      const goalCard = buildGoalCard(this.curLevel, this.yearPlayed, this.goals || [], this.yearTrainMin || 0);
      if (JSON.stringify(goalCard) !== JSON.stringify(this.data.goalCard)) patch.goalCard = goalCard;
    }
    if (Object.keys(patch).length) this.setData(patch);
  },
  openReport() { const c = this.selectComponent('#home'); if (c) c.openReport(); },
  openBadges() { const c = this.selectComponent('#home'); if (c) c.openBadges(); },
  openGrowth() { wx.navigateTo({ url: '/pkg-manage/growth/growth' }); },
  openRacket() { wx.switchTab({ url: '/pages/racket/racket' }); },
});
