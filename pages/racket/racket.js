// 我的球拍（底部「球拍」tab，只有本人可见）：全部球拍、累计穿线 / 维护次数和小程序内提醒（tab 上的数字）。
//   数据只经云函数按本人 OPENID 读写（utils/rackets.js），没有任何查看别人球拍、分享或交易的入口。
const API = require('../../utils/rackets');
const K = require('../../utils/racket');
const { setChanged } = require('../../utils/set-changed'); // 云端读完只传变了的字段（安卓上少重画）

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function tabLabelOf(r) {
  if (r.model && r.model !== K.OTHER) return r.model;
  const b = K.RACKET_BRANDS.find((x) => x.k === r.brand);
  return b && b.k !== 'other' ? b.n : K.racketTitle(r);
}

// 右边那句（right）：离到期还远时不写，快到了、到期了才写还剩多少 / 超了多少；不写「提醒已开」（2026-12-28 用户要求）
function progOf(r, s, t) {
  const retired = r.status === 'retired';
  const hasHours = s.play.target > 0 && !retired;
  const hours = {
    hasTarget: hasHours,
    pct: hasHours ? s.play.pct : 0,
    state: hasHours ? s.play.state : '',
    left: s.play.target > 0 ? `已打 ${s.play.hours} / ${s.play.target} 小时` : `${s.lastString ? '这条线' : '累计'}已打 ${s.play.hours} 小时`,
    right: hasHours ? (s.play.state === 'ok' ? '' : s.play.text) : (retired ? '已退役' : '未设时长提醒'),
  };
  const every = (r.remind && r.remind.string) || 0;
  const base = (s.lastString && s.lastString.date) || r.bought || '';
  const used = base ? Math.max(0, K.daysBetween(base, t)) : 0;
  let days;
  if (every > 0 && base && !retired) {
    const pct = Math.min(100, Math.round((used / every) * 100));
    const leftDays = every - used;
    const state = leftDays < 0 ? 'over' : leftDays <= K.SOON_DAYS ? 'soon' : 'ok';
    days = {
      hasTarget: true, pct, state,
      left: `已用 ${used} / ${every} 天`,
      right: state === 'ok' ? '' : leftDays < 0 ? `已超过 ${-leftDays} 天` : leftDays === 0 ? '今天到期' : `还有 ${leftDays} 天`,
    };
  } else {
    days = {
      hasTarget: false, pct: 0, state: '',
      left: base ? `${s.lastString ? '已穿线' : '已使用'} ${used} 天` : '暂无穿线日期',
      right: retired ? '已退役' : (every > 0 ? '待记录穿线' : '未设天数提醒'),
    };
  }
  return { hours, days, defMode: !hasHours && days.hasTarget ? 'days' : 'hours' };
}

function cardOf(r, logs, t) {
  const s = K.summary(r, logs, t);
  const alerts = s.reminders.filter((x) => x.state === 'over' || x.state === 'soon').slice(0, 3).map((x) => ({ k: x.item, t: `${x.label} · ${x.state === 'over' ? '已到期' : '快到了'}`, cls: x.state === 'over' ? 'bad' : 'warn' }));
  const subParts = [];
  if (Array.isArray(r.tags) && r.tags.length) subParts.push(r.tags.slice(0, 3).join(' · '));
  else if (r.bought) subParts.push(`购于 ${r.bought}`);
  const prog = progOf(r, s, t);
  return {
    id: r.id, no: r.no, brand: r.brand, model: r.model, look: K.lookOf(r, logs),
    title: K.racketTitle(r), name: K.racketName(r), tabLabel: tabLabelOf(r),
    sub: subParts.join(' · '),
    retired: r.status === 'retired',
    status: r.status === 'active' ? '' : (K.STATUS[r.status] || ''), // 「在用」是默认状态不标，只标备用 / 已退役（2026-12-03）
    stringCount: s.stringCount, maintCount: s.maintCount,
    // 这条线（从最近一次穿线算起）打了多少小时；没穿过线算全部打球时长。设了按时长提醒、没退役的才画进度条
    pl: { label: s.lastString ? '这条线' : '已打', hours: s.play.hours, pct: s.play.target && r.status !== 'retired' ? s.play.pct : -1, state: s.play.state },
    curStr: s.lastString ? { has: true, text: s.lastString.text, tension: s.lastString.tension, date: s.lastString.date, ago: s.lastString.ago } : { has: false },
    prog,
    hasDue: alerts.length > 0,
    alerts,
  };
}

function statsView(rackets, logs, t) {
  const y = K.yearlyStats(rackets, logs, t);
  const chips = [];
  if (y.yearCost > 0) {
    const parts = [];
    if (y.stringCost > 0) parts.push(`穿线 ¥${y.stringCost}`);
    if (y.maintCost > 0) parts.push(`维护 ¥${y.maintCost}`);
    if (parts.length) chips.push(parts.join(' · '));
  }
  if (y.avgHours) chips.push(`每条线均打 ${y.avgHours}h`);
  if (!y.brokenYear && y.brokenAll > 0) chips.push(`累计断线 ${y.brokenAll} 次`);
  // 常用球线：同一款至少穿过 2 次才算常用；只写型号（品牌太长，2026-12-07）
  if (y.topString && y.topString.count >= 2) chips.push(`常用球线 ${y.topString.short} · ${y.topString.count} 次`);
  return {
    year: y.year,
    costText: y.yearCost > 0 ? `¥${y.yearCost}` : '¥0',
    avgText: y.avgDays !== null ? `${y.avgDays} 天` : '—',
    hoursText: y.yearPlayMin > 0 ? `${y.yearPlayHours}h` : '0h',
    badge: y.brokenYear > 0 ? `今年断线 ${y.brokenYear} 次` : (y.allCost > y.yearCost ? `累计 ¥${y.allCost}` : ''),
    chips,
    hasData: y.hasData,
  };
}

Page({
  data: { loading: true, error: '', cards: [], curIdx: 0, cur: null, progMode: 'hours', curProg: null, o: null, st: null, scrolling: false, atEnd: false, paused: false },

  onLoad() {
    wx.hideShareMenu(); // 私人数据不能分享
    // 先显示：本机存的上次结果（或 60 秒内刚读过的）直接画出来，不再先闪「正在读取…」；onShow 里照常读云端再更正
    const c = API.cachedList();
    if (c) this.show(c);
  },
  onShow() {
    require('../../utils/tabbar').sync(this, 3);
    require('../../utils/alerts').applyBadges(true); // 从非 tab 页回来时补设角标（在非 tab 页设会失败）
    if (this.data.paused) this.setData({ paused: false });
    this.load();
  },
  onHide() { this.stopDock(true); },
  onUnload() { this.stopDock(true); },
  stopDock(pause) {
    clearTimeout(this.scrollTimer); this.scrollTimer = null;
    const patch = {};
    if (this.data.scrolling) patch.scrolling = false;
    if (pause && !this.data.paused) patch.paused = true;
    if (Object.keys(patch).length) this.setData(patch);
  },
  // 上下滑动时半隐贴右边（只切一次状态，不逐帧 setData）；停滑 420ms 后滑回右下角；
  //   停在页面最底下就缩小坐在右下角（atEnd），不挡最后一张卡的数字和按钮（2026-12-27），往上滑再回来
  onPageScroll() {
    if (!this.data.scrolling) this.setData({ scrolling: true });
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = null;
      this.checkEnd();
    }, 420);
  },
  // 量页尾那块空白是不是整块露出来了；量的时候又开始滑、或已经切走，就不管这次的结果
  checkEnd() {
    const done = (atEnd) => {
      if (this.scrollTimer || this.data.paused) return;
      const patch = {};
      if (this.data.scrolling) patch.scrolling = false;
      if (atEnd !== this.data.atEnd) patch.atEnd = atEnd;
      if (Object.keys(patch).length) this.setData(patch);
    };
    if (!this.data.st) { done(false); return; } // 还没有球拍：底下没有要让开的卡片
    try {
      const h = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).windowHeight;
      wx.createSelectorQuery().in(this).select('.tb-gap').boundingClientRect((r) => done(!!r && r.bottom <= h + 12)).exec();
    } catch (e) { done(false); }
  },
  onPullDownRefresh() {
    require('../../utils/memo').invalidate();
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1; // onShow 和下拉刷新同时读：只认最后一次
    try {
      const { rackets, logs } = await API.load();
      if (seq !== this.loadSeq) return;
      this.show({ rackets, logs });
      API.applyBadge(rackets, logs);
      this.checkEnd(); // 刚打开（大屏一屏放得下、不用滑）、增删球拍后页面高度变了：看是不是已经在最底下
    } catch (e) {
      if (seq !== this.loadSeq) return;
      // 已经画过（本机上次的记录或之前读到的）：保留着，只轻提示；从来没画出来过才整页显示读取失败
      if (this.drawn) wx.showToast({ title: '网络异常，显示的是上次的记录', icon: 'none' });
      else this.setData({ loading: false, error: e.message || '读取失败' });
    }
  },
  show({ rackets, logs }) {
    const t = today();
    // 在用的排前面，备用拍次之，已退役的放最后（与「我的」装备橱窗同一套排序口径）
    const list = rackets.slice().sort((a, b) => (a.status === 'retired') - (b.status === 'retired') || (a.status === 'spare') - (b.status === 'spare') || a.no - b.no);
    this.drawn = true;
    // 顶部卡片不做动画（2026-11-25 用户觉得动画太多）：数字直接显示，不滚
    const cards = list.map((r) => cardOf(r, logs, t));
    const o = K.overview(rackets, logs, t);
    let curIdx = this.curId ? cards.findIndex((c) => c.id === this.curId) : 0;
    if (curIdx < 0) curIdx = 0;
    const cur = cards[curIdx] || null;
    this.curId = cur ? cur.id : '';
    const progMode = this.modePicked ? this.data.progMode : cur ? cur.prog.defMode : 'hours';
    const curProg = cur ? cur.prog[progMode] : null;
    setChanged(this, { loading: false, error: '', cards, curIdx, cur, progMode, curProg, o, st: statsView(rackets, logs, t) });
  },
  selectAt(idx) {
    const cards = this.data.cards;
    if (!cards.length) return;
    const curIdx = ((idx % cards.length) + cards.length) % cards.length;
    const cur = cards[curIdx];
    this.curId = cur.id;
    const progMode = this.modePicked ? this.data.progMode : cur.prog.defMode;
    setChanged(this, { curIdx, cur, progMode, curProg: cur.prog[progMode] });
  },
  pickRacket(e) { this.selectAt(Number(e.currentTarget.dataset.i) || 0); },
  prevRacket() { this.selectAt(this.data.curIdx - 1); },
  nextRacket() { this.selectAt(this.data.curIdx + 1); },
  stStart(e) {
    const t = e.touches && e.touches[0];
    this.swipe = t ? { x: t.clientX, y: t.clientY } : null;
  },
  stEnd(e) {
    const s = this.swipe; this.swipe = null;
    const t = e.changedTouches && e.changedTouches[0];
    if (!s || !t || this.data.cards.length < 2) return;
    const dx = t.clientX - s.x, dy = t.clientY - s.y;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) this.selectAt(this.data.curIdx + (dx < 0 ? 1 : -1));
  },
  setProgMode(e) {
    const mode = e.currentTarget.dataset.m;
    const cur = this.data.cur;
    if ((mode !== 'hours' && mode !== 'days') || mode === this.data.progMode) return;
    this.modePicked = true;
    this.setData({ progMode: mode, curProg: cur ? cur.prog[mode] : null });
  },
  retry() { this.setData({ loading: true, error: '' }); this.load(); },
  // 点击添加球拍（空态按钮与右下角悬浮 LULU 挂件共用）：直接跳转，不打断颠球循环
  add() {
    clearTimeout(this.scrollTimer); this.scrollTimer = null;
    if (this.data.scrolling) this.setData({ scrolling: false });
    wx.navigateTo({ url: '/pkg-tools/racket-edit/racket-edit' });
  },
  open(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || (this.data.cur && this.data.cur.id);
    if (id) wx.navigateTo({ url: '/pkg-tools/racket-view/racket-view?id=' + encodeURIComponent(id) });
  },
  // 到期提醒的标签：直接去记这支拍的这一项
  logDue(e) {
    const k = e.currentTarget.dataset.k, id = this.data.cur && this.data.cur.id;
    if (id) wx.navigateTo({ url: `/pkg-tools/racket-log/racket-log?racket=${encodeURIComponent(id)}&kind=${k === 'string' ? 'string' : 'maint&item=' + k}` });
  },
  openLab() { wx.navigateTo({ url: '/pkg-tools/racket-lab/racket-lab' }); },
  openTune() { const c = this.data.cur; wx.navigateTo({ url: '/pkg-tools/racket-tune/racket-tune' + (c && c.id ? '?id=' + encodeURIComponent(c.id) : '') }); },
});
