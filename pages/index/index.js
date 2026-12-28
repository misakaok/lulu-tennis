const db = require('../../utils/db');
const R = require('../../utils/rating');
const { colorOf, initialOf, isNormal } = require('../../utils/rules');
const S = require('../../utils/stats');
const Anim = require('../../utils/anim');
const A = require('../../utils/alerts');
const { segSwitch } = require('../../utils/seg'); // 分段切换：先移滑块，这一帧画完再换内容（安卓上不顿）
const { setChanged } = require('../../utils/set-changed'); // 云端读完只传变了的字段（安卓上少重画）

const PAGE = 5;         // 每页显示 5 场
const SEARCH_MS = 300;  // 搜索防抖
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad = (n) => (n < 10 ? '0' + n : '' + n);
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function dateLabel(str) {
  const now = new Date();
  const yest = new Date(now.getTime() - 86400000);
  if (str === ymd(now)) return '今天';
  if (str === ymd(yest)) return '昨天';
  const [y, m, d] = str.split('-').map(Number);
  const w = WEEK[new Date(y, m - 1, d).getDay()];
  return (y === now.getFullYear() ? '' : `${y}年`) + `${m}月${d}日 ${w}`;
}

function shortDate(str) {
  if (!str) return '';
  const y = String(new Date().getFullYear());
  return str.indexOf(y + '-') === 0 ? str.slice(5) : str.slice(2);
}

// 按日期筛选时的当日统计摘要（不改动原数组）：含当日总场数、单双打分布、上场人数、本人胜负与相邻有比赛的日期
function buildDaySummary(shown, dates, pickDate, myId, shownCount) {
  if (!pickDate) return null;
  const dayList = (shown || []).filter((m) => m.date === pickDate);
  let single = 0, double = 0, myWin = 0, myLose = 0;
  const names = {};
  dayList.forEach((m) => {
    if (m.type === 'double') double++; else single++;
    (m.a || []).concat(m.b || []).forEach((n) => { if (n) names[n] = 1; });
    if (myId && m.status !== 'pending' && isNormal(m)) {
      const inA = (m.aKeys || []).indexOf(myId) >= 0;
      const inB = !inA && (m.bKeys || []).indexOf(myId) >= 0;
      if (inA || inB) {
        if (m.winner === (inA ? 'a' : 'b')) myWin++; else myLose++;
      }
    }
  });
  const ds = dates || [];
  const prev = ds.find((d) => d < pickDate) || '';
  let next = '';
  for (let i = ds.length - 1; i >= 0; i--) {
    if (ds[i] > pickDate) { next = ds[i]; break; }
  }
  const nearest = dayList.length ? '' : (prev || next);
  return {
    date: pickDate,
    label: dateLabel(pickDate),
    total: dayList.length,
    single,
    double,
    players: Object.keys(names).length,
    myPlayed: myWin + myLose,
    myWin,
    myLose,
    shown: shownCount,
    hasFilter: shownCount !== dayList.length,
    prev,
    next,
    nearest,
    nearestShort: shortDate(nearest),
  };
}

// 记分牌中间的比分：打多盘显示盘分，只打一盘显示局分；下面一行列出每盘（有抢七时带括号）
function scoreOf(m) {
  const sets = m.sets || [];
  const oc = m.outcome || (m.walkover ? 'walkover' : 'normal');
  const setText = sets.map((s) => (s.mtb === true && s.tbA !== undefined && s.tbB !== undefined
    ? `[${s.tbA}-${s.tbB}]`
    : `${s.a}-${s.b}` + (s.tbA !== undefined && s.tbB !== undefined ? `(${Math.min(s.tbA, s.tbB)})` : ''))).join('  ');
  let big = ['-', '-'];
  if (sets.length === 1) big = [sets[0].a, sets[0].b];
  else if (sets.length) big = [sets.filter((s) => s.a > s.b).length, sets.filter((s) => s.b > s.a).length];
  return {
    bigA: big[0], bigB: big[1],
    setText: oc === 'walkover' ? '弃权' : (sets.length > 1 || /\(|\[/.test(setText) ? setText : '') + (oc === 'retired' ? ' 中途退赛' : ''),
  };
}

function toView(m, deltas, gOf) {
  const d = deltas[m._id] || {};
  const side = (k) => (m[k] || []).map((n, i) => ({ name: n, uid: (m[k + 'Ids'] || [])[i] || '', initial: initialOf(n), color: colorOf(n), gender: gOf ? gOf(n, (m[k + 'Ids'] || [])[i]) : '' }));
  // 一队一个箭头：同队两人涨跌方向一致（同一个得局率），但一人还在定级期或有定级折扣时幅度可能不同、甚至一人不变，取先有变化的那位
  const teamDelta = (k) => {
    if (!(m[k] || []).length) return undefined;
    const vs = (m[k + 'Keys'] || m[k] || []).map((key) => d[key]).filter((v) => v !== undefined);
    return vs.length ? (vs.find((v) => v) || 0) : undefined;
  };
  const deltaText = (k) => { const v = teamDelta(k); return v === undefined ? '' : R.fmtDelta(v); };
  // 卡片标题行（2026-12-14 方案 A）：去掉「单打 / 双打」胶囊与冗余的「淘汰赛 · 」前缀，活动名与轮次分开显示；
  // 右边不放亮点标签（连胜、抢七、爆冷…，2026-12-14 用户要求取消），只在有未读提醒时放「新 / 比分有改动」
  const stage = String(m.stage || '').replace(/^(单淘汰|淘汰赛)\s*·\s*/, '').trim();
  const typeText = m.type === 'double' ? '双打' : '单打';
  const eventTitle = m.drawId ? (m.drawTitle || '活动') : typeText;
  const eventStageParts = m.drawId && stage ? stage.split(/\s*·\s*/).filter(Boolean) : []; // 「A 组 · 第 3 轮」拆开画，每个分隔点都用同样的淡灰
  const eventStage = eventStageParts.join(' · ');
  return {
    _id: m._id,
    drawId: m.drawId || '',
    eventTitle,
    eventStage,
    eventStageParts,
    typeText,
    formatText: (m.bestOf === 1 ? '一盘' : '三盘两胜') + ` · ${m.setGames || 4}局制`
      + (m.noAd === false ? ' · 占先' : ' · 金球')
      + (m.mtb === true && m.bestOf === 3 ? (m.mtbTo === 7 ? ' · 决胜盘抢七' : ' · 决胜盘抢十') : ''),
    winner: m.winner,
    a: side('a'),
    b: side('b'),
    aDelta: deltaText('a'), bDelta: deltaText('b'),
    aUp: (teamDelta('a') || 0) > 0, bUp: (teamDelta('b') || 0) > 0,
    aText: (m.a || []).join(' / '),
    bText: (m.b || []).join(' / '),
    ...scoreOf(m),
  };
}

Page({
  data: {
    loading: true,
    groups: [],
    stat: { total: 0, month: 0, players: 0 },
    me: null, // 我的战绩卡：还不知道账号、比赛还没读到时不显示，顶部改为显示全部比赛的统计
    filter: 'all', filterSeg: 'all', // filterSeg 只给分段的滑块和选中的字用（先动，见 setFilter）
    who: '',
    today: ymd(new Date()),
    pickDate: '',
    pickShort: '',
    daySummary: null,
    page: 1,
    totalPages: 1,
    totalCount: 0,
    pageOpts: ['第 1 页'],
    types: [{ label: '全部', value: 'all' }, { label: '单打', value: 'single' }, { label: '双打', value: 'double' }],
  },

  onLoad() {
    wx.hideShareMenu({ fail() {} }); // 战绩、排行、我的（带昵称和战绩）不能转发，菜单里不显示转发；只有活动首页能分享
    this.page = 1;
    // 本人 ID 先用本机记着的（资料里没有就用登录时记下的），免得顶部先画「全部比赛」卡、云端读完再换成「我的战绩」卡
    // 这次启动已经读到过战绩（比如先开了活动首页）：直接用内存里的共享数据画，和 load 拿到的是同一批数组，云端没变就不再重算、重画；
    //   还没读到过才读本机缓存（2026-12-08 提速）
    const myId = db.cachedOpenid() || (db.cachedProfile() || {})._openid || '';
    const now = db.sharedNow ? db.sharedNow() : null;
    if (now) this.setSource(now.all, now.players, myId, now.official);
    else this.setSource(db.cachedMatchesAll(), db.cachedPlayersFull(), myId);
    this.render();
  },
  onShow() {
    require('../../utils/tabbar').sync(this, 1);
    // 不漏消息：正在看战绩时 tab 上的小红点收起；读到的「新 / 比分有改动」马上记成看过，但页面自己留一份（this.unread），
    // 这次停留里卡片照常显示；点进某场详情再回来只去掉那一场；切到别的 tab 再回来才全部去掉（退到后台、进球员主页回来照常显示）
    this.visible = true;
    if (this.unreadTimer) { clearTimeout(this.unreadTimer); this.unreadTimer = null; } // 刚离开又回来：照旧
    if (this.unreadDrop || (this.unreadUid && A.uid() !== this.unreadUid)) { this.unread = {}; this.unreadDrop = false; } // 切过 tab / 换了账号
    A.applyBadges(true);
    A.viewMatches(true);
    const nowYmd = ymd(new Date());
    if (nowYmd !== this.data.today) this.setData({ today: nowYmd });
    if (JSON.stringify(this.unread || {}) !== (this.unreadShown || '{}')) this.render(); // 看过的标签马上去掉，不等云端
    this.load();
  },
  onHide() {
    this.visible = false;
    A.viewMatches(false);
    // 等一会儿再看：还没被子页面盖住、也不是退到后台，才是切到了别的 tab
    clearTimeout(this.unreadTimer);
    this.unreadTimer = setTimeout(() => { this.unreadTimer = null; if (!Anim.covered(this) && !A.isAppHidden()) this.unreadDrop = true; }, Anim.LEAVE_MS);
  },
  dropUnread(id) {
    if (!this.unread || !this.unread[id]) return;
    const rest = Object.assign({}, this.unread);
    delete rest[id];
    this.unread = rest;
  },
  // 把这次读到的「新 / 比分有改动」收进页面，并记成看过（页面在前台时才算看到）
  takeUnread() {
    if (!this.visible) return;
    const t = A.matchTags();
    if (!Object.keys(t).length) return;
    if (this.unreadUid !== this.myId) this.unread = {};
    this.unreadUid = this.myId;
    this.unread = Object.assign({}, this.unread, t);
    A.seeMatches(this.myId);
  },
  onPullDownRefresh() { require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    this.load().then(() => wx.stopPullDownRefresh()); },

  async load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    try {
      // 共享数据（不复制，只读）：数据没变时是同一个数组，比较引用就知道要不要重算
      // 正式战绩也拿共享版（和 matchesAllShared 同一次整理的结果，不多读）：排行榜、球员主页、比赛详情传的是同一个数组，
      // 水平分（R.ratingsOf）、球员统计（S.playerStats）全站只算一次
      const [m, p, id, official] = await Promise.all([db.matchesAllShared(), db.playersShared(), db.myOpenid().catch(() => ''), db.matchesShared ? db.matchesShared() : null]);
      if (seq !== this.loadSeq) return;
      const myId = id || this.myId || '';
      // 不漏消息：别人录了 / 改了我参加的比赛（只用这次云端读到的正式战绩和身份算，身份没读到不用上次的）
      if (official && id) { A.updateMatches(official, id); this.myId = id; this.takeUnread(); }
      // 数据和上次一样（比如从详情页返回、缓存命中）就不重算、不重新渲染；标签变了也要重画
      if (this.setSource(m, p, myId, official) || JSON.stringify(this.unread || {}) !== this.unreadShown) this.render();
    } catch (e) {
      if (seq !== this.loadSeq) return;
      console.error(e);
      wx.showToast({ title: '网络异常，显示的是缓存数据', icon: 'none' });
    }
    if (seq === this.loadSeq && this.data.loading) this.setData({ loading: false });
  },

  // 换数据源：水平分涨跌、顶部统计只在数据变化时算一次（搜索、筛选、翻页都不重算）
  // 比较的是数组引用（db.*Shared 数据没变时返回同一个数组），不把全部数据序列化一遍。返回是否有变化
  // official：共享的正式战绩（db.matchesShared，和 matches 里去掉待确认的一样、同样按日期从新到旧）；没有（本机缓存先画）就自己筛
  setSource(matches, players, myId, official) {
    const src = this.srcRef;
    if (src && src.m === matches && src.p === players && src.id === (myId || '') && src.o === (official || null)) return false;
    this.srcRef = { m: matches, p: players, id: myId || '', o: official || null };
    const shown = matches || [];
    const all = official || shown.filter((m) => m.status !== 'pending'); // 统计和水平分涨跌只算正式战绩
    const month = ymd(new Date()).slice(0, 7);
    const names = {};
    all.forEach((m) => (m.a || []).concat(m.b || []).forEach((n) => { names[n] = 1; }));
    this.gOf = S.genderFinder(players);
    this.myId = myId || '';
    // 和排行榜同一套口径（S.playerStats：名次按水平排序，只在同意公开展示的人里排）
    const st = S.playerStats(all, players || [], db.profilesOf(players || []));
    const dateSet = {};
    shown.forEach((m) => { if (m.date) dateSet[m.date] = 1; });
    const dates = Object.keys(dateSet).sort((a, b) => b.localeCompare(a));
    this.src = {
      shown,
      dates,
      me: this.meCard(all, st, players || []),
      deltas: st.ratings.deltas,
      stat: { total: all.length, month: all.filter((m) => (m.date || '').indexOf(month) === 0).length, players: Object.keys(names).length },
    };
    return true;
  },

  // 列表显示正式战绩 + 待对手确认的日常比赛；按筛选条件过滤后按页切片展示（每页 PAGE 场）
  render() {
    const { shown, deltas, stat, me, dates } = this.src || { shown: [], deltas: {}, stat: this.data.stat, me: null, dates: [] };
    const who = (this.who !== undefined ? this.who : this.data.who).trim();
    const filter = this.data.filter;
    const pickDate = this.data.pickDate || '';
    const list = shown.filter((m) =>
      (!pickDate || m.date === pickDate) &&
      (filter === 'all' || m.type === filter) &&
      (!who || (m.a || []).concat(m.b || []).some((n) => n.indexOf(who) >= 0)));
    const totalCount = list.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE));
    const page = Math.min(Math.max(1, this.page || 1), totalPages);
    this.page = page;
    const start = (page - 1) * PAGE;
    const groups = [];
    list.slice(start, start + PAGE).forEach((m) => {
      let g = groups[groups.length - 1];
      if (!g || g.date !== m.date) { g = { date: m.date, label: dateLabel(m.date), items: [] }; groups.push(g); }
      g.items.push(Object.assign(toView(m, deltas, this.gOf), { alert: (this.unread || {})[m._id] || '' }));
    });
    this.unreadShown = JSON.stringify(this.unread || {});
    const pageOpts = [];
    for (let i = 1; i <= totalPages; i++) pageOpts.push(`第 ${i} 页`);
    const daySummary = pickDate ? buildDaySummary(shown, dates, pickDate, this.myId, totalCount) : null;
    // 顶部卡片的数字直接显示，不再从 0 滚上去（2026-12-06 安卓卡顿：滚动每 28ms setData 一次）
    setChanged(this, {
      groups, daySummary, page, totalPages, totalCount, pageOpts,
      stat: Object.assign({}, stat), me: me && Object.assign({}, me),
    });
  },

  // 我的战绩卡：水平分、名次、场次、胜负、胜率、最近 5 场（只算正式战绩里正常完赛的）
  meCard(all, st, players) {
    const uid = this.myId, s = uid && st.map[uid];
    const p = players.find((x) => x.uid === uid) || {};
    // 还没打过正式比赛：同一张卡、同样的排法，数字留空、近 5 场画空圆（2026-12-27 用户要求）；比赛还没读到时先不画，免得打过的人先看到「0 场」
    if (!s) {
      if (!uid || !all.length) return null;
      const nm = p.name || '球友'; // 没设置昵称的
      return {
        name: nm, uid, initial: initialOf(nm), color: colorOf(nm), level: '—', levelLbl: '待定级', rankText: '还没有比赛记录',
        played: 0, win: 0, lose: 0, rate: '—', recent: [0, 1, 2, 3, 4].map((i) => ({ i, none: true })),
      };
    }
    const name = p.name || '';
    const recent = R.newestFirst(all).filter((m) => isNormal(m) && ((m.aKeys || []).indexOf(uid) >= 0 || (m.bKeys || []).indexOf(uid) >= 0))
      .slice(0, 5).map((m, i) => ({ i, w: m.winner === ((m.aKeys || []).indexOf(uid) >= 0 ? 'a' : 'b') }));
    return {
      name, uid, initial: initialOf(name), color: colorOf(name),
      level: R.fmt(s.level), levelLbl: s.provisional ? '定级中' : '水平分',
      rankText: !s.boardRank ? '未开启公开展示，不在排行榜里' : `排名第 ${s.boardRank} 位` + (s.provisional ? ' · 定级中' : ''),
      played: s.played, win: s.win, lose: s.played - s.win, rate: s.rate, recent,
    };
  },

  setFilter(e) {
    const v = e.currentTarget.dataset.v;
    segSwitch(this, { filterSeg: v }, () => { this.page = 1; this.setData({ filter: v }); this.render(); });
  },
  onPickDate(e) {
    const d = e && e.detail && e.detail.value;
    if (!d) return;
    this.page = 1;
    this.setData({ pickDate: d, pickShort: shortDate(d) });
    this.render();
  },
  jumpDate(e) {
    const d = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.d;
    if (!d) return;
    this.page = 1;
    this.setData({ pickDate: d, pickShort: shortDate(d) });
    this.render();
  },
  clearDate() {
    if (!this.data.pickDate) return;
    this.page = 1;
    this.setData({ pickDate: '', pickShort: '', daySummary: null });
    this.render();
  },
  goPage(next) {
    const tp = this.data.totalPages || 1;
    const p = Math.min(Math.max(1, next), tp);
    if (p === (this.page || 1)) return;
    this.page = p;
    this.render();
    if (typeof wx !== 'undefined' && wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  prevPage() { this.goPage((this.page || 1) - 1); },
  nextPage() { this.goPage((this.page || 1) + 1); },
  pickPage(e) {
    const idx = Number(e && e.detail && e.detail.value);
    if (!Number.isFinite(idx)) return;
    this.goPage(idx + 1);
  },
  // 输入时只记下关键词，停顿 300ms 再过滤（不在每个字上重新渲染整个列表）
  onSearch(e) {
    this.who = e.detail.value;
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => { this.page = 1; this.setData({ who: this.who }); this.render(); }, SEARCH_MS);
  },
  onUnload() { clearTimeout(this.searchTimer); A.viewMatches(false); }, // 只能有一个 onUnload（原来有两个，后面的把前面的盖掉了）
  // 点击比赛：详情页里可以确认赛果；活动比赛可以从详情页进入活动
  openMatch(e) { // 先发出比赛状态请求，利用页面切换动画的时间（比赛详情第一次读取接过去）
    const id = e.currentTarget.dataset.id;
    this.dropUnread(id); // 点进详情：回来只去掉这一场的标签
    db.prefetchMatchState(id);
    wx.navigateTo({ url: '/pkg-manage/match/match?id=' + id });
  },

  once(name, fn) {
    if (this[name]) return undefined;
    this[name] = true;
    const done = () => { this[name] = false; };
    return Promise.resolve().then(fn).then((v) => { done(); return v; }, (e) => { done(); throw e; });
  },

  onLong(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return undefined;
    return this.once('longLock', async () => {
      const picked = await new Promise((done) => wx.showActionSheet({
        itemList: ['删除这条记录'],
        itemColor: '#e5484d',
        success: () => done(true),
        fail: () => done(false),
      }));
      if (!picked) return;
      const confirmed = await new Promise((done) => wx.showModal({
        title: '确定删除？',
        content: '删除后所有人都看不到这条记录了',
        confirmColor: '#e5484d',
        success: (r) => done(!!r.confirm),
        fail: () => done(false),
      }));
      if (!confirmed) return;
      try {
        const res = await db.removeMatch(id);
        // 需要填原因 / 确认对后续场次的影响：到比赛详情里撤销
        if (res && (res.needReason || res.needConfirm)) { wx.navigateTo({ url: '/pkg-manage/match/match?id=' + id }); return; }
        wx.showToast({ title: '已删除' });
        await this.load(); // 删除会作废缓存（utils/cloud.js），这里拿到的是新数据
      } catch (err) {
        console.error(err);
        wx.showModal({ title: '删除失败', content: err.message || '请稍后再试', showCancel: false });
      }
    });
  },
});
