// 成长档案（只有本人可见）：私人比赛记录的统计、最近 6 个月走势和记录列表；
//   上面一排三个入口格子：球场地图（pkg-manage/court-map）、训练打卡（pkg-manage/training）、赛季目标（本页弹层）。
//   2026-12-03 用户嫌功能铺得太多：训练打卡和短板搬到自己的页面，赛季目标收进弹层，去掉正式战绩摘要卡（战绩页、「我的」里都有）。
//   正式战绩仍在后台算（officialOf），只给赛季目标的场次和等级用；私人记录和正式战绩分开统计，不相加。
//   私人记录、训练打卡、赛季目标都只经云函数按本人 OPENID 读写（utils/archive.js），这里没有任何查看别人档案的入口。
//   训练打卡和赛季目标 2026-12-04 从本机改成存云端，手机上的旧记录打开时先传上去（TR.uploadLocal）。
const A = require('../../utils/archive');
const G = require('../../utils/growth');
const db = require('../../utils/db');
const PV = require('../../utils/player');
const R = require('../../utils/rating');
const haptic = require('../../utils/haptic');
const TR = require('../utils/training');
const CT = require('../utils/courts');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// 胜 / 负 / 未完；类型标签后面带计分方式（抢7分 · 领先2分、抢10决胜），退赛写在比分前
const RES = { win: ['胜', 'w'], lose: ['负', 'l'], unfinished: ['未完', 'u'] };
function rowOf(r) {
  const mode = G.modeText(r), res = RES[r.result] || RES.lose;
  return {
    id: r.id, date: r.date, md: r.date.slice(5).replace('-', '/'),
    type: G.TYPES[r.type] || '', kind: (G.KINDS[r.kind] || '') + (mode ? ' · ' + mode : ''), formal: r.kind === 'formal',
    res: res[0], resCls: res[1], fin: r.finish === 'retiredMe' || r.finish === 'retiredOpp' ? G.finishText(r) : '',
    score: G.scoreText(r), tags: r.tags || [],
  };
}
// 按月分组：[{ ym, label, rows, sum }]
function groupByMonth(list) {
  const out = [], at = {};
  list.forEach((r) => {
    const ym = r.date.slice(0, 7);
    if (!at[ym]) { at[ym] = { ym, label: `${ym.slice(0, 4)} 年 ${Number(ym.slice(5))} 月`, rows: [], win: 0, lose: 0 }; out.push(at[ym]); }
    at[ym].rows.push(rowOf(r));
    if (r.result === 'win') at[ym].win++;
    else if (r.result === 'lose') at[ym].lose++;
  });
  out.forEach((g) => {
    const u = g.rows.length - g.win - g.lose;
    g.sum = `${g.rows.length} 场 · ${g.win} 胜 ${g.lose} 负` + (u ? ` · ${u} 未完` : '');
  });
  return out;
}
// 球场地图入口格子：几个球场（地图和列表在 pkg-manage/court-map）
const courtCardOf = (courts, t) => ({ courts: CT.summary(courts, t).courts });
// 赛季目标入口格子：设了目标写「达成几项 / 共几项」，没设写「未设定」
const goalTileOf = (gv) => (gv && gv.has ? { n: `${gv.items.filter((x) => x.done).length}/${gv.items.length}`, l: '项已达成' } : { n: '', l: '未设定' });
// 三个格子上的数在本机记一份（2026-12-04 用户嫌真机上格子的数字出来慢）：只存这几个数，不存记录本身；
//   同一账号、同一个月才用（「本月」次数跨月就不对了），打开先画，云端读完再更正。退出成员身份时随 clearProtected 清掉
const TILE_KEY = 'cache_growth_tiles';
function readTiles(uid, ym) {
  try {
    const c = wx.getStorageSync(TILE_KEY);
    return c && c.uid && c.uid === uid && c.ym === ym ? c : null;
  } catch (e) { return null; }
}
const diffText = (a, b) => (a === b ? '和上月持平' : a > b ? `比上月多 ${a - b} 场` : `比上月少 ${b - a} 场`);

// 正式战绩摘要（只读，和球员主页一致）
// 用这次读到的内存结果（共享版，只读）：本机缓存是异步写的，读完马上同步读 cachedProfiles / cachedPlayersFull / cachedMatches 可能还是空的
function officialOf(myId, t, players, matches) {
  const v = PV.playerView(db.profilesOf(players), players, matches, myId);
  if (!v.profile) return null;
  const c = v.career, ym = t.slice(0, 7);
  const month = v.rows.filter((r) => r.outcome === 'normal' && r.date.slice(0, 7) === ym).length;
  const pct = (x) => (x.played ? Math.round((x.win / x.played) * 100) + '%' : '—');
  const rp = (R.ratingsOf ? R.ratingsOf(matches, players) : R.computeRatings(matches, R.startLevelsFrom(players))).players[myId];
  return {
    played: c.played, win: c.win, lose: c.lose, rate: c.played ? c.rate + '%' : '—', month,
    single: `${c.single.played} 场 · 胜率 ${pct(c.single)}`, double: `${c.double.played} 场 · 胜率 ${pct(c.double)}`,
    yearPlayed: v.rows.filter((r) => r.outcome === 'normal' && r.date.slice(0, 4) === t.slice(0, 4)).length,
    curLevel: rp ? rp.level : null,
  };
}

Page({
  data: {
    loading: true, error: '', has: false, hasTrain: false, savingGoal: false, s: null, groups: [], monthDiff: '', clearing: false,
    // 入口格子：球场地图、训练打卡（本月次数）、赛季目标；赛季目标的进度和设定都在弹层里
    tr: null, goalView: null, goalTile: null, court: null,
    goalPanel: false, goalSheet: false, goalForm: { matches: 50, hours: 20, level: 3.5 },
    goalMatchOpts: TR.GOAL_MATCH_OPTS, goalHourOpts: TR.GOAL_HOUR_OPTS,
    // 等级档位按 0.5 档写一位小数（3.0、4.0），不能在 wxml 里直接显示数字（会写成 3、4）
    goalLevelOpts: TR.GOAL_LEVEL_OPTS.map((v) => ({ v, t: v ? R.fmt(v) : '暂不设' })),
  },

  onLoad() {
    wx.hideShareMenu(); // 私人档案不能分享
    this.myId = (db.cachedOpenid && db.cachedOpenid()) || '';
    this.growthList = [];
    const c = readTiles(this.myId, today().slice(0, 7));
    if (c) this.setData({ court: c.court, tr: c.tr, goalTile: c.goalTile });
    this.refreshLab(today());
  },
  // 三个格子都是云端（和正式战绩）算出来的真数时才记下；没变不写
  saveTiles() {
    const d = this.data, uid = this.myId;
    if (!uid || !d.court || !this.td || !d.tr || !d.goalTile || !(this.official || this.officialDone)) return;
    const c = { uid, ym: today().slice(0, 7), court: d.court, tr: { monthCount: d.tr.monthCount }, goalTile: d.goalTile };
    const key = JSON.stringify(c);
    if (key === this.tilesKey) return;
    this.tilesKey = key;
    try { wx.setStorage({ key: TILE_KEY, data: c, fail() {} }); } catch (e) {}
  },
  // 先画后更正（2026-11-25 用户嫌从「我的」点进来先空白）：私人记录只用 60 秒内存里的（「我的」页刚读过，A.peek），
  // 不写也不读本机存储；正式战绩摘要先用本机缓存算；之后照常读云端静默更正
  early() {
    const t = today();
    const list = A.peek ? A.peek() : null;
    if (list) this.show(list, t);
    try {
      const myId = (db.cachedOpenid && db.cachedOpenid()) || '';
      if (myId && !this.official && db.cachedPlayersFull && db.cachedMatches) {
        this.myId = myId;
        const official = officialOf(myId, t, db.cachedPlayersFull() || [], db.cachedMatches() || []);
        if (official) { this.official = official; this.refreshLab(t); }
      }
    } catch (e) { console.warn('[成长档案] 本机战绩算不出摘要，等云端', e); }
    const td = A.peekTraining ? A.peekTraining() : null;
    if (td && !this.td) { this.td = td; this.refreshLab(t); }
    try {
      const marks = A.peekCourts ? A.peekCourts() : null;
      const myId = (db.cachedOpenid && db.cachedOpenid()) || '';
      if (marks && myId && !this.data.court && db.cachedDraws && db.cachedMatches) {
        this.setData({ court: courtCardOf(CT.courtsOf(db.cachedDraws(), db.cachedMatches(), myId, marks), t) });
      }
    } catch (e) { console.warn('[成长档案] 本机数据算不出球场地图，等云端', e); }
  },
  onShow() { this.early(); this.load(); },
  onPullDownRefresh() {
    require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    this.load().then(() => wx.stopPullDownRefresh());
  },
  show(raw, t) {
    const list = raw.filter((r) => G.validDate(r.date)).sort((x, y) => y.date.localeCompare(x.date) || y.createdAt - x.createdAt);
    this.growthList = list;
    const s = G.summary(list, t);
    this.drawn = true; // 画过有效内容：之后刷新失败不冲成整页报错
    this.setData({
      loading: false, error: '', has: list.length > 0, s,
      monthDiff: diffText(s.thisMonth.played, s.lastMonth.played),
      groups: groupByMonth(list),
    });
    this.refreshLab(t);
  },

  // 训练打卡、赛季目标还没从云端读到（this.td）时格子先空着，读到再画
  refreshLab(t) {
    const td = this.td;
    if (!td) return;
    const day = t || today();
    const logs = TR.sortLogs(td.logs);
    const tr = TR.trainingSummary(logs, day);
    const year = day.slice(0, 4);
    const goals = TR.goalsOf(td.goals, year);
    const off = this.official;
    // 场次目标只算正式战绩（2026-11-27 用户选的）：私人记录和正式战绩分开统计、不相加，
    // 私人记录里选「正式比赛」的那场多半也录进了正式战绩，加起来会算两遍
    const goalView = TR.goalsProgress(goals, {
      yearMatches: off ? off.yearPlayed : 0,
      yearTrainingMin: tr.yearMin,
      currentLevel: off ? off.curLevel : null,
    });
    // 正式战绩还没算出来时，场次和等级目标的进度会先算成 0：格子先留着本机记的数，等正式战绩到了再更正（不闪一下 0）
    const patch = { tr, goalView, hasTrain: td.logs.length > 0 || td.goals.length > 0 };
    if (off || this.officialDone || !this.data.goalTile) patch.goalTile = goalTileOf(goalView);
    this.setData(patch);
    this.saveTiles();
  },

  async load() {
    const t = today();
    const seq = this.loadSeq = (this.loadSeq || 0) + 1; // onShow 和下拉刷新同时读：只认最后一次，旧结果不盖新结果
    // 正式战绩只是附带的摘要：失败不影响私人记录
    const official = Promise.all([db.myOpenid(), db.playersShared(), db.matchesShared()])
      .then(([myId, players, matches]) => {
        if (seq !== this.loadSeq) return;
        this.myId = myId || this.myId || '';
        this.official = officialOf(myId, t, players, matches); // 只给赛季目标用，界面不显示：不放进 setData
        this.officialDone = true;
        this.refreshLab(t);
      })
      .catch((e) => { console.warn('正式战绩读取失败', e.message); this.officialDone = true; this.refreshLab(t); });
    // 球场地图入口卡：同样只是附带的，失败不影响私人记录
    const courts = Promise.resolve().then(() => Promise.all([db.myOpenid(), db.drawsShared(), db.matchesShared(), A.courts()]))
      .then(([myId, draws, matches, marks]) => {
        if (seq !== this.loadSeq) return;
        const court = courtCardOf(CT.courtsOf(draws, matches, myId, marks), t);
        if (JSON.stringify(court) !== JSON.stringify(this.data.court)) this.setData({ court });
        this.saveTiles();
      })
      .catch((e) => console.warn('球场地图读取失败', e.message));
    // 训练打卡和赛季目标：先把手机上的旧记录传上去再读；失败不影响私人记录。
    //   单独编号（trSeq）：改目标、清除后拿到的是最新的，还在读的旧结果作废，不盖掉刚存的
    const ts = this.trSeq = (this.trSeq || 0) + 1;
    const training = db.myOpenid()
      .then((uid) => TR.uploadLocal(uid))
      .then(() => A.training())
      .then((td) => {
        if (seq !== this.loadSeq || ts !== this.trSeq) return;
        this.td = td;
        this.refreshLab(t);
      })
      .catch((e) => console.warn('训练打卡读取失败', e.message));
    try {
      const list = await A.list();
      if (seq !== this.loadSeq) return;
      this.show(list, t);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      // 已经画过（内存里刚读过的或之前读到的）：保留着，只轻提示；从来没画出来过才整页显示读取失败
      if (this.drawn) wx.showToast({ title: e.message || '网络异常，显示的是上次的记录', icon: 'none' });
      else this.setData({ loading: false, error: e.message || '读取失败' });
    }
    await Promise.all([official, courts, training]);
  },

  goCourts() { wx.navigateTo({ url: '/pkg-manage/court-map/court-map' }); },
  add() { wx.navigateTo({ url: '/pkg-manage/growth-edit/growth-edit' }); },
  open(e) { wx.navigateTo({ url: '/pkg-manage/growth-edit/growth-edit?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  retry() { this.setData({ loading: true, error: '' }); this.load(); },
  goTraining() { wx.navigateTo({ url: '/pkg-manage/training/training' }); },

  // 个人赛季目标交互（纯数字档位点选）：点格子先看进度，没设过直接设定
  openGoals() {
    if (!this.td) return; // 云端的目标还没读到：先不让设，免得拿空表单盖掉已经设过的
    if (this.data.goalView && this.data.goalView.has) this.setData({ goalPanel: true });
    else this.openGoalSheet();
  },
  closeGoalPanel() { this.setData({ goalPanel: false }); },
  openGoalSheet() {
    const cur = (this.data.goalView && this.data.goalView.goals) || { matches: 0, hours: 0, level: 0 };
    haptic.light();
    this.setData({ goalPanel: false, goalSheet: true, goalForm: { matches: cur.matches, hours: cur.hours, level: cur.level } });
  },
  // 弹层内容拦住点击、什么都不做：catchtap 写空字符串拦不住，点里面的选项会冒泡到遮罩把弹层关掉
  noop() {},
  closeGoalSheet() { this.setData({ goalSheet: false }); },
  setGoalField(e) {
    const { k, v } = e.currentTarget.dataset;
    if (k !== 'matches' && k !== 'hours' && k !== 'level') return;
    haptic.light();
    this.setData({ [`goalForm.${k}`]: Number(v) });
  },
  saveGoal() {
    if (this.data.savingGoal) return;
    const t = today();
    this.setData({ savingGoal: true });
    wx.showLoading({ title: '保存中', mask: true });
    A.saveGoals(t.slice(0, 4), this.data.goalForm)
      .then(() => A.training()) // 写操作成功后内存缓存已作废：读到的是云端最新的
      .then((td) => {
        wx.hideLoading();
        this.trSeq = (this.trSeq || 0) + 1;
        this.td = td;
        haptic.medium();
        this.setData({ goalSheet: false }, () => this.refreshLab(t));
        wx.showToast({ title: '赛季目标已更新', icon: 'success' });
      })
      .catch((e) => { wx.hideLoading(); wx.showToast({ title: (e && e.message) || '保存失败', icon: 'none' }); })
      .then(() => this.setData({ savingGoal: false }));
  },

  // 清除本人的全部私人记录（两次确认；正式战绩不受影响）
  clearAll() {
    if (this.data.clearing) return;
    wx.showModal({
      title: '清除全部私人记录？',
      content: '会永久删除你在成长档案里记录的全部比赛、训练打卡、赛季目标和自己点亮的球场，无法恢复。正式战绩、排行和等级不受影响。',
      confirmText: '清除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm) return;
        this.setData({ clearing: true });
        A.clear().then((n) => {
          // 云端一起删了比赛记录、球场打卡、训练打卡和赛季目标；手机上万一还有没传上去的旧记录也删掉（云端没删成就都不动）
          TR.dropLocal(this.myId || (db.cachedOpenid && db.cachedOpenid()) || '');
          this.td = null; this.tilesKey = '';
          try { wx.removeStorageSync(TILE_KEY); } catch (e) {} // 格子上记的数也删掉，读完云端再记
          this.setData({ tr: null, goalView: null, goalTile: null, hasTrain: false });
          wx.showToast({ title: '已清除全部私人记录', icon: 'none' });
          this.drawn = false; // 清除后读不到：不留着已清除的记录
          return this.load();
        }).catch((e) => wx.showToast({ title: e.message || '清除失败', icon: 'none' }))
          .then(() => this.setData({ clearing: false }));
      },
    });
  },
});
