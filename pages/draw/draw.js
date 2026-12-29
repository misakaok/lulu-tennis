const db = require('../../utils/db');
const E = require('../../utils/event');
const NX = () => require('../../utils/next-match'); // 第一帧用不到的：用到时才加载（C 同）
const C = () => require('../../utils/cup');
const TL = require('../../utils/timeline');
const M = require('../../utils/member');
const A = require('../../utils/alerts');
const PV = require('../../utils/privacy');
const BN = require('../../utils/banner');
const memo = require('../../utils/memo');
const { segSwitch } = require('../../utils/seg'); // 分段切换：先移滑块，这一帧画完再换内容（安卓上不顿）
const { setChanged } = require('../../utils/set-changed'); // 云端读完只传变了的字段（安卓上少重画）
const PAGE = 5; // 活动列表每页显示 5 场（和战绩页统一翻页节奏）
const WARM_MS = 800; // 读完数据后等这么久（首页画完、手上没在操作）再先算水平分和亮点，见 warmLater

// 我和这个活动的关系（按用户 ID）：我发起 / 已报名 / 参赛中 / 已结束
function roleOf(d, myId, signed) {
  if (!myId) return null;
  const owner = d._openid === myId;
  const entrant = Object.keys(d.uidOf || {}).some((n) => d.uidOf[n] === myId) || (d.status !== 'signup' && signed[d._id]);
  if (!owner && !signed[d._id] && !entrant) return null;
  return { owner, signed: !!signed[d._id], entrant: !!entrant };
}

function toView(d, matches, myId, signed, now) {
  const signing = d.status === 'signup';
  const ended = !!d.endedAt;
  const cfg = E.cfgOf(d);
  // 2026-12-02 用户要求精简：不再写「提前结束 · 已完赛 10/15 场」「全部 N 场已完赛」这一行，提前结束写在右上角状态里，
  //   进行中只留细进度条；冠军也不显示（只用来判断是否已结束）
  let champion = '', rbText = '', finished = ended, early = signing && ended, progressPct = 0, progressShort = '', upcoming = false, flipAt = '';
  if (!signing) {
    const p = E.progressOf(d, matches);
    // 对阵出了但还没到开始时间、一场都没录：写「未开始」，不写「进行中」（2026-12-03 用户要求：到活动开始时间才算进行中；
    //   没填开始时间的按当天零点；提前录了一场就算进行中）
    flipAt = !ended && p.done === 0 && now ? startKey(d) : '';
    if (flipAt && flipAt > now) upcoming = true; else flipAt = '';
    champion = p.champion;
    if (E.isRedblue(d)) rbText = E.redblueText(E.redblueFor(d, matches)); // 红蓝对抗打完（或提前结束）：红队胜 / 蓝队胜 / 红蓝打平
    finished = ended || (!!champion && !p.thirdPending) || (p.total > 0 && p.done === p.total);
    early = ended && !champion && p.done < p.total;
    // 卡片底部的细进度条：已完成场数 / 总场数（没有场次、已出冠军、已提前结束的不画；
    //   「未开始」也不画：一场没录，空槽和「0/N 场」跟右上角的「未开始」重复，到点或录了第一场变成进行中再出现，2026-12-03 用户要求）
    if (!champion && !ended && !upcoming && p.total > 0) { progressPct = Math.round((p.done / p.total) * 100); progressShort = p.done + '/' + p.total + ' 场'; }
  }
  const role = roleOf(d, myId, signed);
  // 我和活动的关系（状态另外显示在右上角，这里不再重复「已结束」）
  const roleTags = [];
  if (role) {
    if (role.owner) roleTags.push('我发起');
    if (signing && !ended && role.signed) roleTags.push('已报名');
    if (!signing && role.entrant) roleTags.push(finished ? '参加过' : '参加中');
  }
  const modeText = E.MODES[d.mode] || E.MODES.bracket;
  const typeText = (E.categoryText(d) && E.categoryOf(d) !== 'mixed' ? E.categoryText(d) : '') + (E.categoryOf(d) === 'mixed' ? '混双' : cfg.type === 'team' ? '遭遇赛' : cfg.type === 'double' ? '双打' : '单打');
  const first = E.isRedblue(d) ? E.categoryText(d) : typeText; // 红蓝对抗单双打混着打，不写单双打
  // 卡片标签（2026-12-01 改版，用户看过设计图后定的「简化版」）：组别单双打 · 积分活动写「LULU 积分 · 周赛」、
  //   普通活动写活动形式（积分活动的形式在详情页看）；建议水平、种子数只在详情页看
  const cupTag = C().drawCupText(d);
  const tags = [];
  if (first) tags.push(first);
  tags.push(cupTag || modeText);
  // 时间地点一行：活动开始时间 · 地图选点的地点名称（都没有就不显示）
  const where = [d.startTime || '', (d.place && d.place.name) || ''].filter(Boolean).join(' · ');
  // 人数在底部的头像行里写，标签里不再重复。
  // 报名行（报名中、没提前结束、云端带了 signBrief 的）：叠放头像 + 「11/12 人」，右边只放一样：我已报名 / 候补中，否则有候补写「候补 N 人」；满了右上角状态写「已满」。
  //   旧版云函数没有 signBrief 时照旧显示底部的「已报名」小标签
  const b = signing && !ended && d.signBrief && typeof d.signBrief.used === 'number' ? d.signBrief : null;
  let sign = null;
  if (b) {
    const my = signed[d._id];
    sign = {
      avs: (b.people || []).slice(0, 4).map((x, i) => ({ k: i, uid: x.u || '', name: x.n || '' })),
      empty: !b.used, used: b.used, cap: b.cap > 0 ? '/' + b.cap : '', unit: '\u00a0人', // 不换行空格：普通空格会被吞掉，数字和「人」挤在一起
      mine: my ? (my === 'wait' ? '候补中' : '✓ 已报名') : '',
      wait: !my && b.waiting > 0 ? `候补 ${b.waiting} 人` : '',
      full: b.cap > 0 && b.used >= b.cap, // 名额满了：右上角状态写「已满」（2026-12-02 用户要求），人数照旧「12/12 人」
    };
    roleTags.length = 0; // 报名中卡片底部只留报名行，「我发起」「已报名」不再另起一行
  } else if (!signing) {
    // 已出对阵（进行中 / 已结束）：同样一行叠放头像 + 人数（2026-12-01 用户要求：不显示冠军，显示参加的人），
    //   人来自活动自己的对阵名单（双打按队员拆开，按对阵名单顺序），右边写「参加中 / 参加过」
    const uidOf = d.uidOf || {}, seen = {}, people = [];
    const split = (ent) => (d.teams && d.teams[ent]) || (cfg.type === 'double' ? String(ent).split(' / ') : [ent]); // 没有 teams 的旧双打按队名拆
    (d.entrants || []).forEach((ent) => split(ent).forEach((n) => { if (n && !seen[n]) { seen[n] = 1; people.push(n); } }));
    sign = {
      avs: people.slice(0, 4).map((n, i) => ({ k: i, uid: uidOf[n] || '', name: n })),
      empty: !people.length, used: people.length, cap: '', unit: '\u00a0人',
      mine: role && role.entrant ? (finished ? '参加过' : '参加中') : '', wait: '',
    };
    // LULU 积分活动决出冠军后，这一行最右边加黄绿小块「冠军 名字」（2026-12-06 用户要求：有仪式感；不放冠军头像、奖牌，
    //   左边照旧是参加的人）；其他普通活动照旧不显示。
    // 遭遇赛不计积分也显示（2026-12-27 用户要求）：同一行最右边，三个人名写全（字小一号、斜杠收紧），
    //   位置要留给人名，这种卡片不再写「参加过」
    if (champion && (cupTag || cfg.type === 'team')) sign.champ = champion;
    if (rbText) { sign.rb = rbText; sign.rbDraw = rbText === '红蓝打平'; }
    if (sign.champ && cfg.type === 'team') { sign.champTeam = split(champion); sign.mine = ''; }
    roleTags.length = 0;
  }
  return {
    _id: d._id, mine: !!role, roleTags, tags, where, sign,
    pinnedAt: Number(d.pinnedAt) || 0, // 置顶（管理员设置）：排在最前面，越晚置顶越靠前
    title: d.title,
    date: d.date || '',
    day: dayOf(d.date),
    status: early ? { text: '提前结束', cls: '' } : ended ? { text: '已结束', cls: '' } : signing ? (sign && sign.full ? { text: '已满', cls: '' } : { text: '报名中', cls: 'lime' }) : finished ? { text: '已结束', cls: '' } : upcoming ? { text: '未开始', cls: '' } : { text: '进行中', cls: 'solid' },
    st: ended ? 'done' : signing ? 'sign' : finished ? 'done' : 'play', // 日期块色带：报名中黄绿 / 进行中淡紫 / 已结束灰
    flipAt, // 未开始的活动几点变成进行中（render 记下最早的一个，到点后切回首页时重画）
    progressPct, progressShort, // 普通活动卡片不显示冠军（2026-12-01 用户要求）；LULU 积分活动和遭遇赛的冠军放在 sign.champ（遭遇赛按人拆开的在 sign.champTeam）
  };
}

// 活动开始时刻统一成「YYYY-MM-DD HH:MM」方便和现在比较：没填开始时间按当天 00:00；没有日期返回空串（当作已经开始）
const p2 = (n) => String(n).padStart(2, '0');
function startKey(d) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(d.date || '');
  if (!m) return '';
  const t = /^(\d{1,2}):(\d{2})/.exec(d.startTime || '');
  return `${m[1]}-${p2(m[2])}-${p2(m[3])} ${t ? p2(t[1]) + ':' + t[2] : '00:00'}`;
}
function nowKey(now) {
  return new Date((now || new Date()).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' '); // 北京时间，和活动时间比
}

// 左边日期块：大字日，小字月和星期；没有日期显示「待定」
const WEEK = '日一二三四五六';
function dayOf(date) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date || '');
  if (!m) return { d: '待定', m: '', w: '' };
  const y = +m[1], mo = +m[2], dd = +m[3];
  return { d: String(dd), m: `${mo}月`, w: '周' + WEEK[new Date(y, mo - 1, dd).getDay()] };
}

// 翻页条的几项：一共 total 场时第 page 页
function pagerOf(total, page) {
  const totalPages = Math.max(1, Math.ceil(total / PAGE)), pageOpts = [];
  for (let i = 1; i <= totalPages; i++) pageOpts.push(`第 ${i} 页`);
  return { page: Math.min(Math.max(1, page || 1), totalPages), totalPages, totalCount: total, pageOpts };
}

const HERO_SLIDES = 3; // 没有照片时顶部背景轮播张数（hero-court + hero-2 + hero-3）
const HERO_MS = 3000; // 每张停 3 秒（2026-11-23 用户嫌 4 秒慢）
const CD_MS = 10000; // 倒计时每 10 秒看一次，分钟变了才更新
// 各张卡片的倒计时：{ next: 下一场, 活动 ID: 报名的活动 }
function cdOf(next, signed) {
  const cd = {}, now = Date.now();
  if (next) cd.next = NX().leftOf(next.at, now);
  (signed || []).forEach((x) => { cd[x.drawId] = NX().leftOf(x.at, now); });
  return cd;
}
Page({
  data: { shown: [], page: 1, totalPages: 1, totalCount: 0, pageOpts: ['第 1 页'], loading: true, undo: null, tab: 'all', tabSeg: 'all', mineCount: 0, next: null, signed: [], cd: {}, nextStale: false, canPublish: false, slide: 0, prev: -1, banners: [], dots: [0, 1, 2] },
  onLoad() {
    // 朋友圈单页模式：只显示固定介绍，隐藏自绘标签栏，不读缓存、不调云函数（见 utils/timeline.js）
    if (TL.isTimeline()) { this.timeline = true; M.hideTabs(); this.setData({ timeline: true, loading: false }); return; }
    // 谁打开都是正式成员（12-17 去掉准入页和公开工具首页）：直接画活动页；本机缓存只在 24 小时内确认过身份时才读得到（utils/db.js），新人先空着等云端
    this.initMemberCache();
  },
  initMemberCache() {
    BN.subs.add(this.onBanners = (list) => this.useBanners(list)); // 管理页换了照片：在后台就先换好
    this.bannerSrc = BN.first(); // 本机存着的轮播照片（24 小时内确认过的）：第一帧就画
    this.myId = db.cachedOpenid ? db.cachedOpenid() : '';
    // 「创建活动」按钮先按本机记得的身份显示（24 小时内确认过的管理员），不等云端；load 里拿到身份后再更正
    const canPublish = !!(M.knownActive() && M.isAdminLocal && M.isAdminLocal());
    if (this.drawSnap(canPublish)) return;
    this.readLocal();
    this.render();
    if (canPublish) this.setData({ canPublish });
  },
  // 冷启动第一帧：只用上次存的首屏快照（几 KB，见 keepSnap 和 db.cachedHome），一次 setData 画完；全部活动、战绩和「我的下一场」等
  //   云端读完再算。有「未开始」的活动到点了，快照里的状态就不对，不用它
  drawSnap(canPublish) {
    const s = db.cachedHome ? db.cachedHome() : null;
    if (!s || (s.flipAt && nowKey() >= s.flipAt)) return false;
    this.snap = s;
    this.page = 1;
    require('../../utils/photo').prime(s.photos);
    this.setData(Object.assign(this.bannerPatch((b) => s.champs[b.id]), pagerOf(s.total, 1), { shown: s.list, mineCount: s.mine, canPublish }));
    return true;
  },
  // 云端读完、画好之后存一份快照：第 1 页的卡片、数量和这几张卡片上的头像。「新活动」这类标签每次都等云端算，不存
  keepSnap() {
    if (!db.keepHome || this.freshAt !== memo.epoch()) return; // 读完之后又写过东西：手上的可能是旧的，等下次读完再存
    const P = require('../../utils/photo'), photos = {}, champs = {};
    const list = this.list.slice(0, PAGE).map((x) => Object.assign({}, x, { alert: null }));
    list.forEach((x) => ((x.sign && x.sign.avs) || []).forEach((p) => { photos[p.uid || 'n:' + p.name] = P.fileOf(p.uid, p.name); })); // 没有账号的也记上：第一帧画首字，不用为它读整份球员缓存
    this.data.banners.forEach((b) => { if (b.champ || b.title) champs[b.id] = { champ: b.champ, title: b.title }; });
    db.keepHome(this.myId, { list, total: this.list.length, mine: this.list.filter((x) => x.mine).length, flipAt: this.flipAt, champs, photos });
  },
  // 读本机存着的全部活动和战绩。手上只有快照时，切分段、翻页、云端没读到才走到这里
  readLocal() {
    this.snap = null;
    this.signups = (db.cachedMySignups && db.cachedMySignups()) || [];
    // 这次启动已经读到过（比如从分享的活动详情进来再点「活动」）：用内存里的共享数据（和 load 拿到的同一批数组，没变就不再重画），
    //   还没读到过才读本机缓存（2026-12-08 提速）
    const now = db.sharedNow ? db.sharedNow() : null;
    this.draws = db.firstDraws ? db.firstDraws() : (db.cachedDraws ? db.cachedDraws() : []);
    this.matches = now ? now.official : (db.cachedMatches ? db.cachedMatches() : []);
  },
  onShow() {
    this.hidden = false;
    require('../../utils/tabbar').sync(this, 0);
    if (this.timeline) return;
    this.heroStart();
    this.cdStart();
    A.applyBadges(true); // 从非 tab 页回来时补设角标（在非 tab 页设会失败）
    // 刚删除了活动：先从手上的列表里去掉马上显示，再在后台重新读取；
    // 从活动详情回来（已经算看过）：马上去掉那张卡片的标签，不等云端（读不到也不卡着）
    if (this.snap && db.withoutRemoved(this.snap.list) !== this.snap.list) this.render();
    const kept = db.withoutRemoved(this.draws);
    if (kept !== this.draws || (this.draws && A.version() !== this.alertVer)) { this.draws = kept; this.render(); }
    this.showUndo();
    this.load();
  },
  // 刚删除了活动（5 分钟内）：顶部提示「已删除 · 撤回」，误删可以马上恢复（2026-11-24 用户要求）
  showUndo() {
    const r = db.recentRemoved();
    const undo = r ? { id: r.id, title: r.title } : null;
    if ((undo && undo.id) !== (this.data.undo && this.data.undo.id)) this.setData({ undo });
  },
  closeUndo() { db.dismissRemoved(); this.setData({ undo: null }); },
  async undoRemove() {
    const u = this.data.undo;
    if (!u || this.restoring) return;
    this.restoring = true;
    wx.showLoading({ title: '正在撤回', mask: true });
    try {
      await db.restoreDraw(u.id);
      wx.hideLoading();
      this.setData({ undo: null });
      wx.showToast({ title: '已撤回' });
      await this.load();
    } catch (e) {
      wx.hideLoading();
      wx.showModal({ title: '撤回失败', content: e.message || '请稍后再试', showCancel: false });
    } finally { this.restoring = false; }
  },
  onHide() { this.hidden = true; this.heroStop(); this.cdStop(); },
  onUnload() { BN.subs.delete(this.onBanners); this.gone = true; this.hidden = true; clearTimeout(this.warmTimer); this.heroStop(); this.cdStop(); },
  // 「我的下一场」卡片顶上的倒计时（12-28 用户选的）：只在看着这一栏时走，字变了才更新；切走就停
  cdStart() {
    this.cdStop();
    if (this.data.tab !== 'next' || this.hidden) return;
    this.cdTick();
    this.cdTimer = setInterval(() => this.cdTick(), CD_MS);
  },
  cdStop() { if (this.cdTimer) { clearInterval(this.cdTimer); this.cdTimer = null; } },
  cdTick() { setChanged(this, { cd: cdOf(this.data.next, this.data.signed) }); },
  // 顶部背景轮播：3 张（0 = 底下固定的 hero-court），每 HERO_MS 换一张；切走页面就停，回来接着转；点小圆点直接切换并重新计时
  heroStart() {
    this.heroStop();
    if (this.data.dots.length < 2) return; // 只有一张照片：不转
    this.heroTimer = setInterval(() => this.setData({ prev: this.data.slide, slide: (this.data.slide + 1) % this.data.dots.length }), HERO_MS);
  },
  // 管理员传的轮播照片（没有就照旧转内置的 3 张）；冠军按活动现在的对阵算，改了比分、删了活动跟着变
  drawBanners(byDraw) {
    this.showBanners((b) => {
      const d = b.drawId ? (this.draws || []).find((x) => x._id === b.drawId) : null;
      return d ? { champ: BN.champOf(d, byDraw[d._id] || []), title: d.title } : null;
    });
  },
  showBanners(capOf) {
    const patch = this.bannerPatch(capOf);
    setChanged(this, patch);
    if (patch.dots && !this.hidden) this.heroStart();
  },
  // capOf(b)：照片上写的 { champ, title }，没有就不写
  bannerPatch(capOf) {
    const list = (this.bannerSrc || []).map((b) => {
      const c = capOf(b) || {}, champ = c.champ || '';
      return { id: b.id, src: b.src, champ, many: BN.isTeam(champ), title: c.title || '' };
    });
    const ids = (l) => l.map((x) => x.id).join();
    const patch = { banners: list };
    if (ids(list) !== ids(this.data.banners)) {
      Object.assign(patch, { slide: 0, prev: -1, dots: Array.from({ length: list.length || HERO_SLIDES }, (_x, i) => i) });
    } else {
      list.forEach((x, i) => { x.src = this.data.banners[i].src; }); // 同一张照片不换地址，免得闪一下
    }
    return patch;
  },
  // 失败过两次的照片不再放（重新取地址时别的照片会把它带回来）
  okBanners(list) { return list.filter((b) => !(this.bannerBad && this.bannerBad[b.id] > 1)); },
  async loadBanners() {
    const list = await BN.load();
    if (list) this.useBanners(list); // 没读到：照旧显示手上的
  },
  useBanners(list) {
    if (this.gone) return;
    const next = this.okBanners(list);
    const sig = (l) => JSON.stringify((l || []).map((b) => [b.id, b.drawId]));
    if (sig(next) === sig(this.bannerSrc)) return;
    this.bannerSrc = next;
    // 只换照片，不把全部活动重算一遍；手上只有首屏快照时先用快照里的冠军，云端读完 render 再更正
    if (this.snap) this.showBanners((b) => this.snap.champs[b.id]); else this.drawBanners(this.byDraw());
    this.keepSnap(); // 轮播照片比活动晚读到：快照里的冠军字样补上
  },
  // 照片显示不出来（链接过期、本机文件坏了）：重新取一次地址，还不行就不放这张
  async bannerFail(e) {
    const id = e.currentTarget.dataset.id;
    this.bannerBad = this.bannerBad || {};
    const again = !this.bannerBad[id];
    this.bannerBad[id] = again ? 1 : 2;
    BN.drop(id);
    const list = again ? await BN.load(true) : null;
    if (this.gone) return;
    this.bannerSrc = again && list ? this.okBanners(list) : (this.bannerSrc || []).filter((b) => b.id !== id);
    setChanged(this, { banners: this.data.banners.map((b) => Object.assign({}, b, { src: ((this.bannerSrc.find((x) => x.id === b.id)) || b).src })) });
    this.render();
  },
  heroStop() { if (this.heroTimer) { clearInterval(this.heroTimer); this.heroTimer = null; } },
  pickSlide(e) {
    const i = Number(e.currentTarget.dataset.i);
    if (i !== this.data.slide) this.setData({ prev: this.data.slide, slide: i });
    this.heroStart();
  },
  onPullDownRefresh() { if (this.timeline) { wx.stopPullDownRefresh(); return; }
    require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    this.load().then(() => wx.stopPullDownRefresh()); },
  // 先按活动把比赛分好组，每个活动只看自己的比赛（不用每个活动都扫一遍全部战绩）
  byDraw() {
    const out = {};
    (this.matches || []).forEach((m) => { if (m.drawId) (out[m.drawId] = out[m.drawId] || []).push(m); });
    return out;
  },
  render() {
    if (this.snap) this.readLocal();
    const signed = {};
    (this.signups || []).forEach((s) => { signed[s.drawId] = s.waiting ? 'wait' : 1; }); // waiting 来自云端 mySignups（旧版云函数没有就按已报名）
    const byDraw = this.byDraw();
    this.drawBanners(byDraw);
    const now = nowKey();
    const list = (this.draws || []).map((d) => Object.assign(toView(d, byDraw[d._id] || [], this.myId, signed, now), { alert: A.drawTagOf(d._id) })); // 有新变化：已递补、对阵已出…（utils/alerts.js）
    // 置顶的排最前（越晚置顶越靠前），其余保持原来的顺序（按创建时间，新的在前）
    if (list.some((x) => x.pinnedAt)) list.sort((a, b) => b.pinnedAt - a.pinnedAt);
    this.list = list;
    // 最早一个「未开始」到点的时刻：切回首页时过了这个点就重画（页面一直开着不会自己跳）
    this.flipAt = list.reduce((a, x) => (x.flipAt && (!a || x.flipAt < a) ? x.flipAt : a), '');
    // 我的下一场：录分、改时间场地之后活动 / 战绩会重新读到新数组，这里跟着重算
    this.today = NX().todayOf();
    this.alertVer = A.version();
    const next = NX().nextMatch(this.draws, this.matches, this.myId, this.signups, this.today);
    if (next) next.moved = A.nextMoved(next.drawId, next.key); // 这一场的时间、场地刚变过（同一活动别的场次变了不算）
    const signedList = NX().signedDraws(this.draws, this.signups, this.myId, this.today);
    setChanged(this, { mineCount: list.filter((x) => x.mine).length, next, signed: signedList, cd: cdOf(next, signedList) }); // 倒计时一起给，免得卡片先矮后高
    this.apply();
  },
  // 按页切片交给渲染层（每页 PAGE 场）：数据刷新（录分、报名后回来）保持当前页并防越界，切换选项卡回到第 1 页
  apply() {
    if (this.snap) { this.render(); return; }
    const tab = this.data.tab;
    const all = tab === 'all' ? this.list : tab === 'mine' ? this.list.filter((x) => x.mine) : [];
    const pg = pagerOf(all.length, this.page);
    this.page = pg.page;
    const start = (pg.page - 1) * PAGE;
    setChanged(this, Object.assign({ shown: all.slice(start, start + PAGE) }, pg));
  },
  setTab(e) {
    const v = e.currentTarget.dataset.v;
    segSwitch(this, { tabSeg: v }, () => { this.page = 1; this.setData({ tab: v }); this.apply(); this.cdStart(); }); // tabSeg 只给分段的滑块和选中的字用（先动）
  },
  goPage(next) {
    if (this.timeline) return;
    const tp = this.data.totalPages || 1;
    const p = Math.min(Math.max(1, next), tp);
    if (p === (this.page || 1)) return;
    this.page = p;
    this.apply();
    if (typeof wx !== 'undefined' && wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  prevPage() { this.goPage((this.page || 1) - 1); },
  nextPage() { this.goPage((this.page || 1) + 1); },
  pickPage(e) {
    const idx = Number(e && e.detail && e.detail.value);
    if (!Number.isFinite(idx)) return;
    this.goPage(idx + 1);
  },

  async load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1, since = memo.epoch();
    // 「我的下一场」要靠最新的战绩、我的身份和我的报名算：其中任何一项没读到（用了缓存或空值），算出来的就可能不对，
    // 这时在「我的下一场」里提示网络异常，不直接说「暂无下一场」
    let stale = false;
    const soft = (p, fallback) => p.catch(() => { stale = true; return fallback(); });
    // 「创建活动」按钮只决定显示（创建页打开时实时校验身份，云函数也会校验）：用 60 秒缓存，不每次切 tab 都调云函数；
    // 单独更新，不等活动、战绩这些读完
    this.loadBanners(); // 单独更新，不等活动、战绩
    const showNew = require('../../utils/member').statusCached()
      .then((m) => !!m && m.status === 'active' && !!m.isAdmin, () => false)
      .then((v) => { if (seq === this.loadSeq && v !== this.data.canPublish) this.setData({ canPublish: v }); });
    try {
      const [list, matches, myId, signups] = await Promise.all([
        db.drawsShared(), soft(db.matchesShared(), () => db.cachedMatches()), soft(db.myOpenid(), () => ''), soft(db.fetchMySignups(), () => (db.cachedMySignups && db.cachedMySignups()) || []), // 活动、比赛用共享数据（只读）；我的报名没读到就用本机存的，不把「已报名」抹掉
      ]);
      // 不漏消息（utils/alerts.js）：只用这次云端读到的算，有一项没读到就不更新（保留上次的标签和角标）
      if (seq !== this.loadSeq) return;
      if (!stale) { A.updateMatches(matches, myId); A.updateDraws(list, matches, signups, myId); }
      // 数据和上次一样（切换 tab、从子页面返回、缓存命中）就不重算、不重新渲染：活动、比赛比较引用，我的报名（很少）比较内容
      const sig = JSON.stringify([myId, signups]);
      // 隔天再打开也要重算「我的下一场」（昨天的场次不再显示）；看过某个活动后标签变了也要重画
      if (list !== this.draws || matches !== this.matches || sig !== this.sig || NX().todayOf() !== this.today || (this.flipAt && nowKey() >= this.flipAt) || A.version() !== this.alertVer) {
        this.sig = sig;
        this.snap = null;
        this.draws = list; this.matches = matches; this.myId = myId; this.signups = signups;
        this.render();
      }
      if (!stale) { this.freshAt = since; this.keepSnap(); }
      if (!stale) this.warmLater(matches); // 趁空闲先算好水平分和亮点（见 warmLater）
    } catch (e) {
      if (seq !== this.loadSeq) return;
      stale = true;
      console.error(e);
      if (this.snap) this.render(); // 只画过快照：改用本机全部缓存
      wx.showToast({ title: '网络异常，显示的是缓存数据', icon: 'none' });
    }
    if (seq !== this.loadSeq) return;
    if (stale !== this.data.nextStale) this.setData({ nextStale: stale });
    if (this.data.loading) this.setData({ loading: false });
    await showNew;
  },
  // 水平分和亮点趁空闲先算好（2026-12-08）：都按数组引用缓存，战绩、排行、球员主页、比赛详情用的是同一批共享数据，
  //   第一次切过去就不用再整库算（1,500 场真机要几十毫秒，正好卡在切 tab 那一下）。只算这次云端读到的；数据没变（同一个数组）不再算
  warmLater(matches) {
    if (matches === this.warmed) return;
    this.warmed = matches;
    try {
      clearTimeout(this.warmTimer);
      this.warmTimer = setTimeout(() => {
        this.warmTimer = null;
        try {
          const now = db.sharedNow ? db.sharedNow() : null;
          if (!now || now.official !== matches) return; // 期间数据又变了：等下次读完再算
          const ratings = require('../../utils/rating').ratingsOf(now.official, now.players);
          require('../../utils/highlight').tagsOf(now.official, ratings);
        } catch (e) {} // 只是提前算，算不了就等用到时再算
      }, WARM_MS);
    } catch (e) {}
  },
  goNew() { if (!this.data.canPublish) return; wx.navigateTo({ url: '/pkg-manage/draw-new/draw-new' }); },
  // 点卡片先把活动详情请求发出去（页面切换动画期间并行读），详情页第一次读取直接接过来
  open(e) {
    const id = e.currentTarget.dataset.id;
    db.prefetchDrawDetail(id);
    wx.navigateTo({ url: '/pages/draw-view/draw-view?id=' + id });
  },
  // 我的下一场 → 活动详情的「场次」页签，并定位到这一场（录分仍从那里的场次入口进）
  openNext() {
    const n = this.data.next;
    if (!n) return;
    db.prefetchDrawDetail(n.drawId);
    wx.navigateTo({ url: `/pages/draw-view/draw-view?id=${n.drawId}&tab=schedule&key=${encodeURIComponent(n.key)}` });
  },
  // 我报名的活动 → 活动详情（先预取详情请求，减少打开等待）
  openSigned(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    if (!id) return;
    db.prefetchDrawDetail(id);
    wx.navigateTo({ url: '/pages/draw-view/draw-view?id=' + id });
  },
  // 把「我的下一场」或「我报名的活动」写进手机日历（用户主动点按钮，由系统弹窗确认；不带人名，也不记加没加过）
  addCalendar(e) {
    const ds = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const from = ds.from || 'next';
    const idx = ds.i === '' || ds.i === null || ds.i === undefined ? -1 : Number(ds.i);
    const cal = from === 'signed'
      ? (this.data.signed && this.data.signed[idx] && this.data.signed[idx].cal)
      : from === 'next' ? (this.data.next && this.data.next.cal) : null;
    if (!cal) return;
    if (typeof wx.addPhoneCalendar !== 'function') {
      wx.showToast({ title: '微信版本太旧，暂不支持', icon: 'none' });
      return;
    }
    wx.addPhoneCalendar(Object.assign({}, cal, {
      success: () => {
        wx.showToast({ title: '已加到手机日历' });
      },
      fail: (e) => {
        if (PV.isDenied(e)) { PV.stopped(); return; } // 没同意隐私保护指引：停止这次操作
        const msg = String((e && e.errMsg) || '');
        if (/cancel/i.test(msg)) return; // 用户在系统确认框里取消：不打扰
        if (!PV.isUndeclared(e) && /auth den|authorize/i.test(msg)) {
          wx.showModal({
            title: '需要日历权限',
            content: '请在设置里开启日历权限，开启后再点「加到手机日历」。',
            confirmText: '去设置',
            success: (r) => { if (r && r.confirm && typeof wx.openSetting === 'function') wx.openSetting(); },
          });
          return;
        }
        wx.showToast({ title: '没有加上，请稍后再试', icon: 'none' });
      },
    }));
  },
  // 右上角「转发给朋友」：只转发小程序首页，标题和封面固定（不带活动名称、人名等任何内容）；
  // 被管理员移除的人点开会被云函数拦下（utils/member.js 清数据、提示），看不到数据
  onShareAppMessage() {
    return { title: 'LULU 网球 · 一起来打球', path: '/pages/draw/draw', imageUrl: '/images/share-home.jpg' };
  },
  // 「分享到朋友圈」：同样只分享首页、固定标题和封面（朋友圈缩略图是 1:1 方图）；
  // 朋友圈点开是单页模式，只显示上面的固定介绍，不读任何数据
  onShareTimeline() {
    return { title: 'LULU 网球 · 一起来打球', imageUrl: '/images/share-timeline.jpg' };
  },
});
