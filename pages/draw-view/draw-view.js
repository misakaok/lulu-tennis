// 活动详情：报名 → 签表 / 积分榜 → 赛程 → 点比赛录分
const nav = require('../../utils/nav');
const E = require('../../utils/event');
const R = require('../../utils/rating');
const db = require('../../utils/db');
const ID = require('../../utils/ident');
const cloud = require('../../utils/cloud');
const pick = require('../../utils/pick');
const C = require('../../utils/cup');
const SC = require('../../utils/slot-conflict');
const AS = require('../../utils/auto-slot'); // 发起人一键智能排场（纯计算，保存仍走 setFixtureSlot）
const CP = require('../../utils/court-plan'); // 「场地」：按场地 × 开打时间看某一天的场次（只是换一种排法，不存数据）
const WV = require('../../utils/withdraw-view'); // 「退赛／弃权」筛选：只整理现有的赛程和退赛名单
const Card = require('../../utils/share-card'); // 分享卡片封面（不指定时微信截页面顶部，有时截成空白）
const S = require('../../utils/stats');
const SP = require('../../utils/sign-picks');
const { colorOf, initialOf } = require('../../utils/rules');
const { segSwitch } = require('../../utils/seg'); // 分段切换：先移滑块，这一帧画完再换内容（安卓上不顿）
const { setChanged } = require('../../utils/set-changed'); // 预览、云端两次内容一样时不再整块传（对阵表、赛程有十几 KB，对阵组件也不用重算）

const NO_PARTNER = '暂时没有搭档（由发起人配对）';
// 读到过的活动天气：{ 活动 ID: { at, sig, w } }，也存在本机（cache_weather，退出成员身份时 clearProtected 一起清掉）。
//   再打开同一个活动时第一帧先画（3 小时内、同一份预报；重启小程序也算），云端读完再更正
const WEATHER_KEY = 'cache_weather', WEATHER_MEMO_MS = 3 * 3600 * 1000;
// 内存里那份在缓存代际变了时（写操作、下拉刷新、退出成员身份 clearProtected）重新从本机读：退出身份后本机已清空，不会再把旧的写回去
let weatherMemo = null, weatherEpoch = -1;
const wMemo = () => {
  const ep = require('../../utils/memo').epoch();
  if (!weatherMemo || ep !== weatherEpoch) {
    weatherEpoch = ep;
    try { const v = wx.getStorageSync(WEATHER_KEY); weatherMemo = v && typeof v === 'object' ? v : {}; } catch (e) { weatherMemo = {}; }
  }
  return weatherMemo;
};
function wRemember(id, v) { // v 为 null 就删掉；顺带清掉过期的，本机只留 3 小时内的
  const m = wMemo(), now = Date.now();
  if (v) m[id] = v; else delete m[id];
  Object.keys(m).forEach((k) => { if (!m[k] || !(now - m[k].at < WEATHER_MEMO_MS)) delete m[k]; });
  try { wx.setStorage({ key: WEATHER_KEY, data: m, fail() {} }); } catch (e) {}
}
// 记着的天气是哪一份：预报种类、日期、整点和城市（坐标取到 0.1 度，和云端一样）都一样才拿来先画；活动时间、地点改了就不用
const weatherSig = (d, plan) => { const l = E.locationOf(d.location); return l ? JSON.stringify([plan, l.latitude.toFixed(1), l.longitude.toFixed(1)]) : ''; };
// 逐小时天气：天气字那一列按这几小时里最长的字数定宽（最多 5 个字），温度居中，左右空出一样宽
const wFit = (w) => (w && w.kind === 'hourly' && Array.isArray(w.cells) ? Object.assign({}, w, { xw: Math.min(5, Math.max(1, ...w.cells.map((c) => String(c.text || '').length))) }) : w);
const COURTS_FIRST = 11; // 一键排场先列前 11 片场地，加「更多」正好三行

// 退赛是怎么处理的（退赛名单、补结旧申请时用）
const WD_POLICY = { walkover: '未赛场次判对手弃权胜', void: '取消全部小组成绩' };
const wdText = (w) => (w.stage === 'group' ? WD_POLICY[w.policy] || '' : '淘汰赛阶段退赛，下一场对手弃权胜');

// 头卡说明行：不写「每组前 N 名晋级」（12-13 报名中也不写了，用户说不需要；对阵生成后积分榜标题里有），日期也不写（时间地点卡里有）——2026-11-29 用户看到这一行太长、日期被拆成两行
function modeText(d) {
  if (E.isRedblue(d)) return E.MODES.redblue;
  if (d.mode === 'groups') return `${E.MODES.groups} · ${d.groupCount} 组`;
  if (d.mode === 'groups_ko') return `${E.MODES.groups_ko} · ${d.groupCount} 组`;
  return `${E.MODES.bracket} · ${d.size} 签`;
}
// 每一项内部用不换行空格：只在「 · 」之间换行，「8 人」「2 组」不会拆开（和活动列表卡片一样）
const keepTogether = (text) => text.split(' · ').map((x) => x.replace(/ /g, '\u00a0')).join(' · ');

// 性别角标（场次列表、积分榜 / 对阵表共用）：{ 名字: '男' / '女' }，只算这个活动里的人（传给 draw-board 不用带整份球员）
function gendersOf(d, uidOf, gOf) {
  const seen = {}, out = {};
  const add = (n) => { if (!n || seen[n]) return; seen[n] = 1; const g = gOf(n, uidOf[n]); if (g) out[n] = g; };
  Object.keys(uidOf || {}).forEach(add);
  (d.entrants || []).forEach((ent) => E.membersOf(d, ent).forEach(add));
  return out;
}

function cupStateOf(d, items, r) {
  const list = items || [];
  const ended = !!(d && d.endedAt);
  const wait = { note: ended ? '活动已提前结束，没有打满全部场次' : '全部场次结束后结算', btn: '' };
  const cup = C.drawCupOf(d);
  // 云端结果没到时按本页场次先判断，口径同 C.fromDraw：只记参加保底的提前结束也算可以结算
  const done = (r && r.fresh && typeof r.fresh.done === 'boolean') ? r.fresh.done : (list.length > 0 && list.every((x) => x.done)) || (ended && !!(cup && cup.floorOnly));
  const s = r && r.stop;
  // 已在「LULU 积分」手动补录过同一站：不给结算按钮，写明是哪天那一站（以前整张卡藏起来，管理员不知道为什么没有结算，12-13）
  if (r && !s && r.manual) {
    const md = /^\d{4}-(\d{2})-(\d{2})$/.exec(r.manual.date || '');
    return { cupBox: { note: `已手动补录过${md ? ` ${Number(md[1])}月${Number(md[2])}日` : ''}那一站积分，不用再结算`, btn: '' }, canEditCup: false };
  }
  if (r && r.removed) return { cupBox: { note: '这个活动的积分已经撤下', btn: '' }, canEditCup: false };
  // 已经发布过、后来又有场次被撤销 / 重新打开：积分照旧有效，留着入口好更正
  if (!done) return { cupBox: s && s.status === 'published' ? { note: '有场次撤销或重开，已发布的积分照旧有效', warn: true, btn: '查看积分', primary: false } : wait, canEditCup: !s };
  // 只记参加保底的活动提前结束了也能结算（C.fromDraw）
  if (!s) return { cupBox: { note: ended ? '活动已结束' : '全部场次已结束', btn: '结算 LULU 积分', primary: true }, canEditCup: true };
  if (r.stale) return { cupBox: { note: '赛果改过，名次和' + (s.status === 'published' ? '已发布的积分' : '草稿') + '对不上', warn: true, btn: '重新核对积分', primary: true }, canEditCup: false };
  if (s.status !== 'published') return { cupBox: { note: '已保存草稿，成员还看不到', btn: '继续结算', primary: true }, canEditCup: false };
  return { cupBox: { note: '✓ 已发布' + (s.fixes ? ` · 更正过 ${s.fixes} 次` : ''), ok: true, btn: '查看积分', primary: false }, canEditCup: false };
}

// 退赛名单名字一格的最小宽度（rpx）：按最长的名字估（26rpx 粗体：汉字 26、字母数字约 17），说明文字从同一位置开始。
// 最多留 182rpx（7 个汉字），更长的照常往后推、不截断；估少了也只是往后推，不会叠字
function wdNameWidth(names) {
  let w = 0;
  names.forEach((n) => { let x = 0; for (const ch of String(n || '')) x += /[\x00-\xff]/.test(ch) ? 17 : 26; if (x > w) w = x; });
  return Math.min(182, w);
}

Page({
  data: {
    draw: null, meta: '', metaSign: '', levelText: '', formatText: '', seedLabel: '', seedRows: [], error: '', myName: '', myId: '',
    cupTag: '', cupBox: null, canEditCup: false, cupKindBusy: false, isRb: false, rb: null, boutEdit: null, canAddBout: false,
    ready: false, btnReady: false, signupsKnown: false, signing: false, ended: false, endReason: '', canClose: false, canReopen: false, closeBusy: false, posterBtnText: '生成对阵图', editMatchupsText: '调整对阵',
    isDouble: false, signups: [], waitSignups: [], poolGroups: [], poolSummary: '', poolPlan: '', rkW: 1, wdW: 0, signText: '', signNote: '', joined: false, isOwner: false, full: false, metaHide: true, busy: false, genders: null,
    partnerOpts: [], info: null, weather: null, adminSheet: null, rmSheet: null, adminBusy: false, // adminSheet：管理员代报名的选人弹层（components/member-sheet）
    // tabSeg / schSeg 只给分段的滑块和选中的字用（点了先动，这一帧画完再换内容，见 utils/seg.js）
    matches: [], tab: 'board', tabSeg: 'board', schSeg: 'all', schedule: [], plan: null, courtDay: '', onlyMine: false, focus: '', progress: '', todo: 0, slotEdit: null, autoSlot: null, canAutoSlot: false, myLineups: [], reveal: null, lineupPicks: null,
    schFilter: 'all', wdView: { entrants: [], rows: [] }, wdCount: 0, // 场次：全部 / 退赛／弃权
    courts: E.COURTS.map((c) => c || '沿用活动场地'),
    stepOpts: AS.STEP_OPTS,
    gapOpts: AS.GAP_OPTS,
    courtRangeOpts: [AS.COURT_OPTS, AS.COURT_OPTS.map((c) => '到 ' + c)],
  },

  onLoad(options) {
    this.id = options.id;
    // 从活动首页「我的下一场」进来：打开「场次」并定位到这一场（只定位一次，返回本页刷新时不再跳）
    if (options.tab === 'schedule') { this.setData({ tab: 'schedule', tabSeg: 'schedule' }); this.focusKey = decodeURIComponent(options.key || ''); }
    this.preview();
    // 进页面马上开始读（活动首页点卡片时已经预先发出，这里直接接过来），不等 onShow；紧接着的第一次 onShow 不再重复读
    this.skipShow = true;
    this.load();
  },
  onShow() { // 从录分页 / 资料页 / 抽签页回来时刷新
    if (this.skipShow) { this.skipShow = false; return; }
    this.load();
  },
  onUnload() { this.gone = true; clearTimeout(this.focusTimer); }, // 关闭后不再画分享封面
  onPullDownRefresh() { require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    this.load().then(() => wx.stopPullDownRefresh()); },

  // 先用本机已有的数据画出来（活动列表的本机缓存 + 本机战绩），云端 drawDetail 读完再更正。
  //   报名中的活动：内存里 60 秒内读过的详情（peekDrawDetail）、上次的名单（cachedDrawSignups）或我的报名缓存（cachedMySignups）
  //   能确定报名状态时，第一帧同步画出报名 / 取消 / 截止报名 / 删除等按钮（btnReady: true），避免页面打开后按钮延迟蹦出与宽度跳动；
  //   云端读完（ready: true）后再按最新结果更正，名单为空时仍在 ready 前不提示「还没有人报名」。
  preview() {
    let d = null, signups = null, me = null, peekCup = null;
    try {
      const peek = db.peekDrawDetail(this.id);
      if (peek && peek.draw) { d = peek.draw; signups = peek.signups || null; me = peek.profile || null; peekCup = peek.cup || null; }
      if (!d) d = (db.firstDraws ? db.firstDraws() : db.cachedDraws()).find((x) => x && x._id === this.id) || null;
      if (d && !signups) signups = db.cachedDrawSignups(this.id);
    } catch (e) { d = null; }
    if (!d) return;
    me = me || db.cachedProfile();
    try {
      // 这次启动已经读到过战绩：直接用内存里的共享数据（和 load 拿到的同一批数组：水平分、名单统计按引用缓存，云端回来没变就不再重画），
      //   还没读到过才读本机缓存（2026-12-08 提速）
      const now = db.sharedNow ? db.sharedNow() : null;
      if (now) this.gPlayers = now.players;
      const cm = now ? now.official : db.cachedMatchesOrNull();
      const all = cm || [];
      this.matchesKnown = !!cm; // 本机没存过比赛：报名名单的战绩和等级先空着，云端读完再填（不先写「还没有正式比赛」）
      const myId = db.cachedOpenid() || (me && me._openid) || '';
      let extra = null;
      if (d.status === 'signup') {
        const players = now ? now.players : db.cachedPlayersFull();
        if (Array.isArray(signups)) {
          const mine = signups.find((s) => !!myId && s._openid === myId) || null;
          extra = Object.assign(this.buildSignupPatch(d, signups, mine, players, !!now, all, myId), { btnReady: true, signupsKnown: true });
        } else {
          const mySu = db.cachedMySignups ? db.cachedMySignups() : null;
          if (Array.isArray(mySu)) {
            const joined = mySu.some((s) => s && s.drawId === this.id);
            this.partnerPool = players.filter((p) => p.uid && !p.left && p.uid !== myId);
            extra = {
              joined,
              full: false,
              partnerOpts: [NO_PARTNER].concat(this.partnerPool.map((p) => p.name)),
              btnReady: true,
            };
          }
        }
      } else {
        extra = { btnReady: true };
      }
      this.show(d, all, me, myId, null, null, extra);
      const wm = wMemo()[this.id], wp = E.weatherPlan(d, Date.now());
      if (wm && wp && wm.sig === weatherSig(d, wp) && Date.now() - wm.at < WEATHER_MEMO_MS) { this.wSig = wm.sig; this.setData({ weather: wFit(wm.w) }); }
      // 天气不等活动详情：本机有这个活动就马上去查（和 drawDetail 同时读），云端读完详情再调一次也是接着这一个请求（cloud.cached 正在读的不重复发）
      this.loadWeather(d);
      if (d.status !== 'signup' && require('../../utils/member').isAdminLocal() && C.drawCupOf(d)) {
        if (peekCup) this.applyCup(peekCup);
        else if (!this.data.cupBox) {
          // 内存里没有结算情况：还没打完的（只会是「全部场次结束后结算」）先按本页场次画出来，不等云端（12-14 用户嫌每次延迟出来）；
          //   本页看着已打完的要看云端有没有结算过，照旧等云端，不先画「结算」按钮；标签能不能点（canEditCup）照旧等云端
          const { cupBox } = cupStateOf(d, this.items, null);
          if (cupBox && !cupBox.btn) this.setData({ cupBox });
        }
      }
    } catch (e) { console.warn('[活动详情] 本机缓存画不出来，等云端', e); }
  },

  // 防乱序：onShow、下拉刷新、处理退赛后都会调 load，几次请求先后回来时只用最后一次的结果（旧的晚到也不画）
  load() {
    const p = this.loadNow();
    this.loadP = p;
    return p;
  },
  async loadNow() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    const stale = () => seq !== this.loadSeq || this.gone;
    try {
      // 活动、报名名单、我的资料、退赛申请：云函数 drawDetail 一次取齐。比赛和球员用共享版（只读，不复制，
      // 和排行榜、球员主页共用一次水平分计算）同时读；drawDetail 先回来就先用本机的比赛 / 球员画出人数和名单，不干等
      const shared = { all: null, players: null, known: false };
      // known：比赛真的读到了（云端读完，或读失败时本机有缓存），报名名单才能断定谁「还没有正式比赛」
      const allP = db.matchesShared().then((x) => { shared.known = true; return x; }, () => { const c = db.cachedMatchesOrNull(); shared.known = !!c; return c || []; }).then((x) => (shared.all = x));
      const playersP = db.playersShared().then((x) => (shared.players = { players: x, shared: true }), () => (shared.players = { players: db.cachedPlayersFull() }));
      const [bundle, myId] = await Promise.all([db.fetchDrawDetail(this.id), db.myOpenid().catch(() => '')]);
      let d, me, signups;
      if (bundle) { d = bundle.draw; me = bundle.profile; signups = bundle.signups; }
      else { // 云函数还是旧版本：分开读取
        [d, me, signups] = await Promise.all([
          db.getDraw(this.id),
          db.getMyProfile().catch(() => db.cachedProfile()),
          db.fetchSignups(this.id).catch(() => []),
        ]);
      }
      if (stale()) return;
      this.loadWeather(d); // 详情一到就查天气，不等页面画完、不等战绩（本机有这个活动时 preview 里已经发出，这里接着用）
      const fresh = { bundle, signups };
      if (shared.all && shared.players) {
        this.matchesKnown = shared.known;
        await this.show(d, shared.all, me, myId, Object.assign(fresh, { players: shared.players }), stale);
      } else {
        // 共享数据还在路上（比如战绩缓存刚过期、要重新读全部）：先用这次启动内存里的（没有才读本机缓存）画，回来后再按最新的整理一遍（排名、胜率、场次）
        const now = db.sharedNow ? db.sharedNow() : null;
        const cm = now ? now.official : db.cachedMatchesOrNull();
        this.matchesKnown = !!cm;
        await this.show(d, cm || [], me, myId, Object.assign({}, fresh, { players: now ? { players: now.players, shared: true } : { players: db.cachedPlayersFull() }, early: true }), stale);
        const [all] = await Promise.all([allP, playersP]);
        if (stale()) return;
        this.matchesKnown = shared.known;
        await this.show(d, all, me, myId, Object.assign(fresh, { players: shared.players, again: true }), stale);
      }
      if (stale()) return;
      this.loaded = true;
      // 不漏消息（utils/alerts.js）：云端读完就算看过这个活动（首页卡片的标签、tab 小红点跟着去掉）。
      // 在这页里自己报名、取消、生成对阵后会重新读，也按最新内容记成看过，自己的操作不会再被提示
      require('../../utils/alerts').seeDraw(d, myId, signups, shared.all || db.cachedMatches());
    } catch (e) {
      if (stale()) return;
      console.error(e);
      // 只画过本机缓存、云端没读到：不留着缓存的内容（可能已被删除）
      this.setData(this.loaded ? { error: '活动加载失败，可能已被删除' } : { error: '活动加载失败，可能已被删除', draw: null, ready: false, btnReady: false, signupsKnown: false });
    }
  },

  // fresh：云端结果 { bundle, signups }；null 表示只是本机缓存的预览
  async show(d, all, me, myId, fresh, stale, previewExtra) {
    const signups = fresh ? fresh.signups : [];
    d = Object.assign({}, d, { _id: d._id || this.id }); // 不原地修改共享缓存里的活动对象
    this.uidOf = ID.drawUids(d, signups); // 「我的比赛」按用户 ID 判断
    this.d = d;
    this.allMatches = all;
    wx.setNavigationBarTitle({ title: d.title || '活动' });
    const signing = d.status === 'signup';
    const ended = !!d.endedAt;
    const endReason = ended && E.REASONS.close.indexOf(d.endReason) >= 0 ? d.endReason : '';
    const cfg = E.cfgOf(d);
    const n = (d.entrants || []).length;
    const unit = E.unitSize(d) > 1 ? '队' : '人';
    const meta = keepTogether(modeText(d) + (E.categoryText(d) ? ' · ' + E.categoryText(d) : '') + (ended ? ' · 已结束' : signing ? '' : ` · ${n} ${unit}`));
    // 「报名中」单独放：名额满了不写（下面一行已经写「已满」，2026-12-02 用户要求），和活动首页卡片右上角改成「已满」一致
    const metaSign = signing && !ended ? ' · 报名中' : '';
    // 种子名单（旧活动也一样）：单打「种子选手」、双打「种子队伍」，按顺序显示「1 号种子 张三」
    const seedRows = (Array.isArray(d.seeds) ? d.seeds : []).filter((s) => typeof s === 'string' && s).map((name, i) => ({ no: i + 1, name }));
    const seedLabel = cfg.type === 'single' ? '种子选手' : '种子队伍';
    const matches = all.filter((m) => m.drawId === this.id);
    // 随机生成仍由发起人操作；管理员也可手动排对阵。
    const isAdmin = require('../../utils/member').isAdminLocal();
    const isOwner = !!myId && d._openid === myId; // 活动文档已经读到了，不用再查一次
    const canManage = isOwner || isAdmin;
    const p0 = signing ? { done: 0, total: 0, champion: '', thirdPending: false } : E.progressOf(d, matches);
    const naturallyDone = !signing && ((!!p0.champion && !p0.thirdPending) || (p0.total > 0 && p0.done === p0.total));
    const canClose = canManage && !ended && !naturallyDone;
    const canReopen = canManage && ended;
    const canEditMatchups = isAdmin && !signing && !ended && !matches.length &&
      !Object.keys(d.results || {}).length && !(d.withdrawals || []).length;
    // 小组赛＋淘汰赛的淘汰赛有空位：管理员可以改成由最佳第 N 名补上 / 改回轮空，淘汰赛录分前都能改（2026-12-06，云端 setFillByes 再核对）
    const koStarted = matches.some((m) => /^k/.test(m.drawKey || '')) || Object.keys(d.results || {}).some((k) => /^k/.test(k));
    const canFill = isAdmin && !signing && !ended && d.mode === 'groups_ko' && (E.canFillByes(d) || d.fillByes === true) && !koStarted;
    const fillOn = E.koFill(d) > 0;
    const fillBtn = fillOn ? '淘汰赛空位改回轮空' : `淘汰赛空位由最佳第 ${(d.advance === 1 ? 1 : 2) + 1} 名补上`;
    // 积分标签能不能点（管理员更正类别）：报名中一定还没结算，第一帧就定下来；已生成对阵的由 loadCupBox 按云端结果更正，
    // 这里不先清成 false（否则每次回到这页标签都会先变样再变回来）。顶部所有内容一次 setData，不分几帧蹦出来
    const cupOn = isAdmin && !!C.drawCupOf(d);
    // 建活动时忘了选积分：管理员补选（2026-12-06，云端 setDrawCup 再核对；红蓝对抗、遭遇赛不在活动里结算积分）
    const canAddCup = isAdmin && !C.drawCupOf(d) && !E.isRedblue(d) && !E.isTeam(d);
    const posterBtnText = naturallyDone ? '生成战果图' : '生成对阵图';
    const top = {
      draw: d, meta, metaSign, levelText: E.levelRangeText(d), cupTag: C.drawCupText(d), seedLabel, seedRows, error: '', signing, ended, endReason, myName: (me && me.name) || '', myId,
      formatText: E.typeText(d), rulesSum: E.rulesSummary(d), isDouble: cfg.type === 'double', isRb: E.isRedblue(d), matches,
      solo: E.soloSignup(d), isTeam: E.isTeam(d), // 每人单独报名（红蓝对抗、随机搭档、遭遇赛）；遭遇赛三人一队
      isOwner, canManage, canClose, canReopen, canEdit: isAdmin, canPublish: isOwner && isAdmin, canEditMatchups, canAddBout: canManage && !signing && !ended && E.isRedblue(d), editMatchupsText: E.isRedblue(d) ? '重新分队 / 调整对阵' : E.hasGroups(d) ? '重新分组 / 调整对阵' : '调整对阵', canFill, fillOn, fillBtn, canAddCup, posterBtnText, info: this.infoOf(d),
    };
    // 性别角标：按这次读到的球员算，不在画的时候读本机存储（超过 24 小时没校验成员资格、或第一次打开时本机缓存读不到，角标会缺）；
    //   本机缓存画的预览没有球员，沿用这页上次读到的
    const gPlayers = (fresh && fresh.players && fresh.players.players) || this.gPlayers || db.cachedPlayersFull();
    this.gPlayers = gPlayers;
    top.genders = gendersOf(d, this.uidOf, S.genderFinder(gPlayers));
    if (signing) { top.canEditCup = cupOn; top.cupBox = null; this.cupSeq = (this.cupSeq || 0) + 1; } // 报名中：取消还在路上的结算查询
    else if (!cupOn) top.canEditCup = false;
    // 头卡「· 报名中」满了不写（metaHide）：名单还不知道时先看活动列表带的 signBrief（和首页卡片同一个口径），
    //   连它都没有就先不写、名单读完再出现（不先写出来又去掉，2026-12-02 用户嫌闪一下）
    if (signing && !fresh && !(previewExtra && 'metaHide' in previewExtra)) {
      const b = d.signBrief;
      top.metaHide = b && typeof b.used === 'number' ? b.cap > 0 && b.used >= b.cap : true;
    }
    if (!fresh) { // 预览：同一次 setData 合并已缓存的报名名单和按钮状态，首帧直接到位
      if (previewExtra) Object.assign(top, previewExtra);
      setChanged(this, top);
      if (!signing) this.renderSchedule(true);
      return;
    }
    setChanged(this, top); // 预览、云端、共享数据回来的几次多半一样：只传变了的（对阵组件跟着 draw / matches 重算，一样就不动）
    if (signing) {
      await this.loadSignups(d, all, fresh.bundle ? signups : null, fresh.players, { ready: true, btnReady: true, signupsKnown: true });
      if (stale && stale()) return;
      // 管理员：顺手预读成员列表（内存里 60 秒），点「＋ 添加报名」时选人弹层马上出来
      if (isAdmin && !this.membersAsked) { this.membersAsked = true; cloud.cached('listMembers').catch(() => {}); }
    } else {
      this.signupSeq = (this.signupSeq || 0) + 1; // 已出签表：取消此前还在路上的报名名单刷新
      this.shareCounts = { entrants: n, unit };
      this.makeCover();
      if (fresh.bundle && 'lineup' in fresh.bundle) this.lineup = fresh.bundle.lineup; // 遭遇赛：哪些队交了阵容、本队交的单打
      this.renderSchedule();
      // 退赛申请和积分结算随 drawDetail 一起回来，不靠战绩：拿到就直接画（和 ready 同时出来，不再等二次云函数）。
      // 旧版云函数没带 cup / requests 时，等最新战绩回来的那一遍再兜底单独查，免得 early 阶段调两次
      if (fresh.bundle && fresh.bundle.requests) { this.reqSeq = (this.reqSeq || 0) + 1; this.applyRequests(fresh.bundle.requests); }
      const hasCup = !!(fresh.bundle && fresh.bundle.cup);
      if (hasCup && isAdmin && C.drawCupOf(d)) this.applyCup(fresh.bundle.cup);
      else if (!isAdmin || !C.drawCupOf(d)) { this.cupSeq = (this.cupSeq || 0) + 1; if (this.data.cupBox !== null || this.data.canEditCup) this.setData({ cupBox: null, canEditCup: false }); }
      if (!fresh.early) {
        if (!hasCup) this.loadCupBox(isAdmin);
        if (!fresh.bundle) this.loadRequests();
      }
    }
    if (stale && stale()) return;
    if (!this.data.ready || !this.data.btnReady) this.setData({ ready: true, btnReady: true });
  },

  /* ---------- LULU 积分活动：管理员结算（全部场次结束后；云端 drawDetail / cupFromDraw / cupSave 再校验管理员和完赛） ---------- */
  applyCup(r) {
    this.cupSeq = (this.cupSeq || 0) + 1;
    const { cupBox, canEditCup } = cupStateOf(this.d, this.items, r);
    if (canEditCup !== !!this.data.canEditCup || JSON.stringify(cupBox) !== JSON.stringify(this.data.cupBox)) {
      this.setData({ cupBox, canEditCup });
    }
  },
  async loadCupBox(isAdmin) {
    const seq = this.cupSeq = (this.cupSeq || 0) + 1;
    const set = (cupBox, canEditCup = false) => {
      if (seq === this.cupSeq && (canEditCup !== !!this.data.canEditCup || JSON.stringify(cupBox) !== JSON.stringify(this.data.cupBox))) {
        this.setData({ cupBox, canEditCup });
      }
    };
    if (!isAdmin || !C.drawCupOf(this.d)) { set(null); return; }
    try {
      const r = await cloud.call('cupFromDraw', { drawId: this.id });
      const { cupBox, canEditCup } = cupStateOf(this.d, this.items, r);
      set(cupBox, canEditCup);
    } catch (e) {
      console.warn(e.message);
      set({ note: '暂时读不到积分结算情况，下拉刷新重试', btn: '' });
    }
  },
  // 补选计入 LULU 积分：选类别 → 积分方式（推不出名次的形式只能只记参加保底）→ 按名次的再选组别 → 确认
  addCup() {
    if (!this.data.ready || !this.data.canAddCup || this.data.cupKindBusy || !this.d) return undefined;
    return this.once('cupLock', async () => {
      const d = this.d;
      const sheet = (itemList) => new Promise((resolve) => wx.showActionSheet({ itemList, success: (r) => resolve(r.tapIndex), fail: () => resolve(-1) }));
      const ki = await sheet(C.KINDS.map((k) => k.label));
      const kind = C.KINDS[ki];
      if (!kind) return;
      const ranked = !C.drawCupError(d, kind.value, false);
      let floorOnly = true;
      if (ranked) {
        const mi = await sheet(['按名次', '只记参加保底']);
        if (mi < 0) return;
        floorOnly = mi === 1;
      }
      let group = C.POINT_GROUPS[0];
      if (!floorOnly) {
        group = C.POINT_GROUPS[await sheet(C.POINT_GROUPS.map((g) => g.label))];
        if (!group) return;
      }
      const tag = C.drawCupText({ cup: { kind: kind.value, pointGroup: group.value } });
      const ok = await new Promise((resolve) => wx.showModal({
        title: '计入 LULU 积分？',
        content: `标为「${tag}」${floorOnly ? '，只记参加保底（打过球的人每人 2 分）' : '，按名次结算'}。已经补录过这一天${kind.label}积分的，不会重复结算。`,
        confirmText: '计入',
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      }));
      if (!ok) return;
      this.setData({ cupKindBusy: true });
      try {
        const r = await cloud.call('setDrawCup', { drawId: this.id, cup: { kind: kind.value, pointGroup: group.value, floorOnly } });
        this.d = Object.assign({}, this.d, { cup: r.cup });
        this.setData({ draw: this.d, cupTag: C.drawCupText(this.d), canAddCup: false });
        wx.showToast({ title: '已计入积分', icon: 'success' });
        this.loadCupBox(true);
      } catch (e) {
        wx.showModal({ title: '没有计入', content: e.message || '请刷新后重试', showCancel: false });
      } finally {
        this.setData({ cupKindBusy: false });
      }
    });
  },
  openCupSettle() { wx.navigateTo({ url: '/pkg-manage/cup-edit/cup-edit?drawId=' + encodeURIComponent(this.id) }); },
  async editCupKind() {
    if (!this.data.ready || !this.data.canEditCup || this.data.cupKindBusy) return; // 只画了本机缓存时先不让改
    const cup = C.drawCupOf(this.d);
    if (!cup) return;
    const choices = C.KINDS.filter((k) => k.value !== cup.kind && !C.drawCupError(this.d, k.value));
    if (!choices.length) { wx.showToast({ title: '当前活动没有其他可选类别', icon: 'none' }); return; }
    this.setData({ cupKindBusy: true });
    try {
      const picked = await new Promise((resolve) => wx.showActionSheet({ itemList: choices.map((k) => k.label), success: resolve, fail: () => resolve(null) }));
      const choice = picked && choices[picked.tapIndex];
      if (!choice) return;
      const before = C.KINDS.find((k) => k.value === cup.kind);
      const confirmed = await new Promise((resolve) => wx.showModal({
        title: '修改积分类别',
        content: `将${before.label}改为${choice.label}？已报名的球友和对阵安排会保留。`,
        success: (r) => resolve(r.confirm),
        fail: () => resolve(false),
      }));
      if (!confirmed) return;
      const r = await cloud.call('updateDrawCupKind', { drawId: this.id, kind: choice.value, fromKind: cup.kind });
      this.d = Object.assign({}, this.d, { cup: r.cup });
      this.setData({ draw: this.d, cupTag: C.drawCupText(this.d) });
      wx.showToast({ title: '积分类别已修改', icon: 'success' });
    } catch (e) {
      wx.showModal({ title: '修改失败', content: e.message || '请刷新后重试', showCancel: false });
    } finally {
      this.setData({ cupKindBusy: false });
    }
  },

  /* ---------- 时间地点 ---------- */
  infoOf(d) {
    const WEEK = '日一二三四五六';
    let when = d.date || '';
    if (d.date) { const [y, m, dd] = d.date.split('-').map(Number); when = `${m}月${dd}日 周${WEEK[new Date(y, m - 1, dd).getDay()]}`; }
    if (d.startTime) when += ' ' + d.startTime;
    const loc = E.locationOf(d.location);
    if (!d.venue && !loc && !d.startTime) return { when, empty: true };
    // 地点：云端检测过的名称和地址（publicDraw 已处理）；以前的活动只有坐标，显示「已设置地图位置」
    const place = loc ? d.place || { name: '已设置地图位置', address: '' } : null;
    return { when, venue: d.venue || '', place, canNav: !!loc };
  },

  /* ---------- 退赛（签表生成后）：球员申请，发起人处理；发起人也可以直接登记 ---------- */
  async loadRequests() {
    const seq = this.reqSeq = (this.reqSeq || 0) + 1;
    try {
      const r = await cloud.call('drawRequests', { drawId: this.id });
      if (seq !== this.reqSeq || this.gone) return;
      this.applyRequests(r);
    } catch (e) { console.warn(e.message); }
  },
  applyRequests(r) {
    {
      const noWd = E.isTeam(this.d) || E.isRedblue(this.d); // 遭遇赛、红蓝对抗不登记退赛
      const wd = E.withdrawalsOf(this.d);
      const wdPending = r.list.filter((x) => x.type === 'withdraw' && x.status === 'pending');
      this.setData({
        wdPending, wdW: wdNameWidth((r.withdrawals || []).concat(wdPending).map((x) => x.entrant)),
        myWd: r.list.find((x) => x.type === 'withdraw' && !r.owner) || null,
        canWithdraw: noWd ? false : !r.owner || r.myEntrants.length ? r.myEntrants.some((e) => !wd[e]) : false,
        withdrawn: (r.withdrawals || []).map((w) => ({ entrant: w.entrant, text: wdText(w) })),
        wdOwner: r.owner,
        wdCandidates: noWd ? [] : (this.d.entrants || []).filter((e) => !wd[e]),
      });
    }
  },
  // 防连点：选原因、确认、提交、刷新整个过程只走一次；结束（成功、失败、取消）后才能再点
  once(name, fn) {
    if (this[name]) return undefined; // 正在进行：直接忽略（不返回 Promise）
    this[name] = true;
    const done = () => { this[name] = false; };
    return Promise.resolve().then(fn).then((v) => { done(); return v; }, (e) => { done(); throw e; });
  },
  requestWithdraw() {
    return this.once('wdLock', async () => {
      const reason = await pick.reason('withdraw', '退赛原因（发起人会看到）');
      if (!reason) return;
      try { await cloud.call('requestWithdraw', { drawId: this.id, reason }); wx.showToast({ title: '已提交，等发起人处理', icon: 'none' }); await this.loadRequests(); }
      catch (e) { wx.showModal({ title: '提交失败', content: e.message, showCancel: false }); }
    });
  },
  // 还没进淘汰赛对阵（和云端同一套）：必须由发起人明确选择处理方式（没有默认）
  // 已经登记过、只剩申请没结掉的不用再选（云端按原来登记的处理方式，不会改）
  needPolicy(entrant) { return !E.withdrawalsOf(this.d)[entrant] && E.withdrawStage(this.d, this.items, entrant) === 'group'; },
  pickPolicy() {
    return new Promise((resolve) => wx.showActionSheet({
      itemList: ['已赛成绩保留，未赛场次判对手弃权胜', '取消该球员全部小组成绩（含已打的）'],
      success: (r) => resolve(r.tapIndex === 0 ? 'walkover' : 'void'), fail: () => resolve(null),
    }));
  },
  doWithdraw(base) { return this.once('wdLock', () => this.doWithdrawNow(base)); },
  async doWithdrawNow(base) {
    let policy;
    if (this.needPolicy(base.entrant)) { policy = await this.pickPolicy(); if (!policy) return; }
    const reason = await pick.reason('withdraw', '退赛原因（会留档）');
    if (!reason) return;
    const data = Object.assign({ drawId: this.id, approve: true, policy, reason }, base);
    try {
      let r = await cloud.call('handleWithdraw', data);
      if (r.needConfirm) {
        const list = r.impact.map((x) => `${x.stage}：${x.a} vs ${x.b} ${x.score}`).join('\n');
        const ok = await new Promise((res) => wx.showModal({ title: '会影响后续比赛', content: `下面已录分的比赛对阵会变化，比分将作废并留档：\n${list}`, confirmText: '确认处理', confirmColor: '#e5484d', success: (x) => res(!!x.confirm), fail: () => res(false) }));
        if (!ok) return;
        r = await cloud.call('handleWithdraw', Object.assign(data, { confirmImpact: true }));
      }
      if (r.already) wx.showModal({ title: '之前已经登记过退赛', content: `这次只结掉了申请，仍按之前登记的处理：${wdText(r)}。`, showCancel: false });
      else wx.showToast({ title: '已处理退赛', icon: 'success' });
      await this.load();
    } catch (e) {
      wx.showModal({ title: '处理失败', content: e.message, showCancel: false });
      if (base.requestId) this.loadRequests(); // 申请可能已经作废（对阵调整过）：收起那一条
    }
  },
  approveWithdraw(e) { const x = this.data.wdPending[e.currentTarget.dataset.i]; return x ? this.doWithdraw({ requestId: x.id, entrant: x.entrant }) : undefined; },
  rejectWithdraw(e) {
    const x = this.data.wdPending[e.currentTarget.dataset.i];
    if (!x) return undefined;
    return this.once('wdLock', async () => {
      const reason = await pick.reason('keep', '拒绝退赛申请的原因');
      if (!reason) return;
      try { await cloud.call('handleWithdraw', { drawId: this.id, requestId: x.id, approve: false, reason }); wx.showToast({ title: '已拒绝', icon: 'none' }); await this.loadRequests(); }
      catch (err) { wx.showModal({ title: '处理失败', content: err.message, showCancel: false }); }
    });
  },
  ownerWithdraw(e) { const entrant = this.data.wdCandidates[Number(e.detail.value)]; return entrant ? this.doWithdraw({ entrant }) : undefined; },

  // 活动天气（2026-12-10，和风天气）：「时间地点」卡里的「天气」一行。只给 7 天内还没开打、选了地图位置的活动（E.weatherPlan，和云端同一套）；
  //   离开打 22 小时内显示开打起 3 个整点，更早按天。云端按城市缓存 3 小时；查不到就不显示这一行，不提示失败、不推送
  async loadWeather(d) {
    const plan = E.weatherPlan(d, Date.now());
    if (!plan) { // 不该显示了（已开打、提前结束、改了日期 / 地点）：作废还在路上的请求（preview 里按本机旧数据发出的），不再画
      this.weatherSeq = (this.weatherSeq || 0) + 1;
      if (wMemo()[this.id]) wRemember(this.id, null);
      if (this.data.weather) { this.wSig = ''; this.setData({ weather: null }); }
      return;
    }
    const seq = this.weatherSeq = (this.weatherSeq || 0) + 1, sig = weatherSig(d, plan);
    try {
      const r = await cloud.cached('drawWeather', { drawId: this.id });
      if (seq !== this.weatherSeq || this.gone) return;
      const w = (r && r.weather) || null, wv = wFit(w);
      wRemember(this.id, w ? { at: Date.now(), sig, w } : null);
      this.wSig = w ? sig : '';
      if (JSON.stringify(wv) !== JSON.stringify(this.data.weather)) this.setData({ weather: wv });
    } catch (e) {
      console.warn('[活动天气] 没读到', e && e.message);
      // 已经画着的天气留着；活动时间、地点改过（画着的是旧日期、旧城市的）就收起
      if (seq === this.weatherSeq && !this.gone && this.data.weather && this.wSig !== sig) { this.wSig = ''; this.setData({ weather: null }); }
    }
  },

  openMap() {
    const d = this.d, loc = d.location;
    if (loc && typeof loc.latitude === 'number') {
      const p = d.place || {};
      wx.openLocation({ latitude: loc.latitude, longitude: loc.longitude, name: p.name || d.venue || '活动场地', address: p.address || '', scale: 16 });
    }
  },
  openPoster() {
    if (!this.d || this.d.status === 'signup') return;
    wx.navigateTo({ url: '/pkg-tools/draw-poster/draw-poster?id=' + encodeURIComponent(this.id) });
  },
  // 点报名名单里的球员 → 球员主页（按用户 ID 打开，和「我的」同一套页面）
  openPlayer(e) {
    const uid = e.currentTarget.dataset.uid;
    if (!uid) { wx.showToast({ title: '这位球员没有绑定账号', icon: 'none' }); return; }
    if (uid === this.data.myId) { wx.switchTab({ url: '/pages/me/me' }); return; }
    nav.go('/pages/player/player?uid=' + encodeURIComponent(uid));
  },
  goEdit() { if (!this.data.canEdit) return; wx.navigateTo({ url: '/pkg-manage/event-edit/event-edit?id=' + this.id }); },
  goEditSettings() {
    if (this.data.canEdit && this.data.signing) wx.navigateTo({ url: '/pkg-manage/draw-new/draw-new?id=' + encodeURIComponent(this.id) + '&settings=1' });
  },

  /* ---------- 报名 ---------- */
  buildSignupPatch(d, list, mine, players, shared, matches, myId) {
    this.signupRows = list;
    const stats = S.playerStats(matches || db.cachedMatches(), players, shared && db.profilesOf ? db.profilesOf(players) : undefined);
    const known = this.matchesKnown !== false; // 比赛还没读到（第一次打开、本机没缓存）：战绩和等级先空着，名字照常
    const profOf = {};
    players.forEach((p) => { profOf[p.name] = p; });
    const byUid = {};
    players.forEach((p) => { if (p.uid) byUid[p.uid] = p; });
    const poolOverrides = (E.isTeam(d) && d.poolTiers) || {};
    const person = (snapName, uid) => {
      const cur = uid && byUid[uid];
      const name = cur ? cur.name : snapName;
      const prof = cur || profOf[name];
      const shown = S.display(stats, name, prof, uid);
      const stRec = stats.map[stats.keyOf(name, uid)];
      const lvVal = stRec && stRec.played ? stRec.level : (prof && typeof prof.level === 'number' ? prof.level : R.DEFAULT_LEVEL);
      const overTier = uid ? E.normPoolTier(poolOverrides[uid]) : '';
      const poolTier = overTier || E.poolTierOf(lvVal);
      // 等级数字和「定级中 / 自评」分两层显示（数字大、说明小），不再整串加粗
      const sp = shown.level.indexOf(' ');
      return Object.assign({
        name, uid: uid || '', initial: initialOf(name), color: colorOf(name),
        lvVal, poolTier, poolEdited: !!overTier,
        lvNum: !known ? '' : sp < 0 ? shown.level : shown.level.slice(0, sp), lvNote: !known || sp < 0 ? '' : shown.level.slice(sp + 1),
        // 名字下一行不写「排名」「战绩」标签：「第 11 名 · 7 胜 2 负」；没打过正式比赛的写一句淡色说明（statsWait 时先空着）。
        // 界面上名次（metaRank）放一格，格宽按名单里最宽的名次定（rkW），「·」和胜负（metaRec）从同一位置开始，上下对齐
        meta: !known || shown.record === S.NONE ? '' : (shown.rank === S.HIDDEN ? '排名未公开' : shown.rank) + ' · ' + shown.record,
        metaRank: shown.rank === S.HIDDEN ? '排名未公开' : shown.rank, metaRec: shown.record,
        statsWait: !known,
      }, shown);
    };
    const st = E.signupStatus(d, list);
    const capP = st.cap, wait = st.wait;
    // 名单分两段：先是占到名额的，再是候补（候补前面一条细分隔线写「候补」）；两段各自从 1 编号。
    // 候补不一定都在最后（双打只剩 1 位时，后报的单人能先占上），所以按段重排、段内保持报名先后
    const rows = list.map((s) => {
      const members = [person(s.name, s._openid)];
      if (s.partner) members.push(person(s.partner, s.partnerId));
      return Object.assign({ _id: s._id, solo: !s.partner, waiting: !!wait[s._id], members }, members[0]);
    });
    const inRows = rows.filter((r) => !r.waiting), waitRows = rows.filter((r) => r.waiting);
    inRows.forEach((r, i) => { r.no = i + 1; });
    waitRows.forEach((r, i) => { r.no = i + 1; r.waitHead = i === 0; });
    const signups = inRows.concat(waitRows);
    // 名次一格的宽度档：1~3 = 名次最多几位数，4 = 有人「排名未公开」（5 个字，最宽）。按最宽的定，「·」离名次不会太远
    let rkW = 1;
    signups.forEach((r) => r.members.forEach((p) => {
      if (p.meta) rkW = Math.max(rkW, p.metaRank === '排名未公开' ? 4 : Math.min(3, String(p.metaRank).replace(/\D/g, '').length));
    }));
    const waitPeople = st.waiting;
    const takenId = {};
    let people = 0;
    list.forEach((s) => { people += s.partner ? 2 : 1; if (s._openid) takenId[s._openid] = 1; if (s.partnerId) takenId[s.partnerId] = 1; });
    const partnerOpts = this.partnerOptsOf(players.filter((p) => p.uid && !p.left && p.uid !== myId && !takenId[p.uid]));
    // 遭遇赛报名选手池：按 A / B / C 三档分组展示（有战绩按 LULU 水平，新人按自评；管理员可随时调档），候补单独排下面；
    // 无本机战绩缓存（!known）时不先按默认值误分档闪跳，等战绩读完立刻精准分三档
    let poolGroups = [], poolSummary = '', poolPlan = '';
    if (E.isTeam(d) && known) {
      const buckets = { A: [], B: [], C: [] };
      inRows.forEach((r) => { (buckets[r.poolTier] || buckets.C).push(r); });
      poolGroups = E.POOL_TIERS.map((tier) => {
        const meta = E.POOL_TIER_META[tier];
        const items = buckets[tier].slice().sort((a, b) => (b.lvVal - a.lvVal) || (a.no - b.no))
          .map((r, i) => Object.assign({}, r, { poolNo: i + 1 }));
        return { tier, label: meta.label, count: items.length, list: items };
      });
      if (inRows.length) {
        poolSummary = E.POOL_TIERS.map((t) => `${t} 档 ${buckets[t].length} 人`).join(' · ');
        const chk = E.teamPoolCheck(inRows.map((r) => ({ name: r.name, tier: r.poolTier })));
        poolPlan = chk.ok ? `可组：${chk.planText}` : '队伍配比：A+B+C · B+B+C · B+B+B';
      }
    }
    this.shareCounts = { people, cap: capP, wait: waitPeople };
    return {
      signups, waitSignups: waitRows, poolGroups, poolSummary, poolPlan, partnerOpts, rkW,
      joined: !!mine || (!!myId && !!takenId[myId]),
      full: st.full,
      metaHide: capP > 0 && people - waitPeople >= capP, // 名额真的占满了就不写「· 报名中」（和活动首页卡片的「已满」同一个口径；只剩 1 位、候补是两人一组的不算）
      signText: st.text, signNote: st.note,
      myWaiting: !!mine && !!wait[mine._id] || signups.some((x) => x.waiting && x.members.some((p) => p.uid && p.uid === myId)),
    };
  },

  // preloaded：drawDetail 已经带回来的报名名单（没有就重新读，报名 / 取消后用）
  // pl：{ players, shared }（load 已经读到的球员；shared = db.playersShared 的共享数组）。不传就自己读共享版
  async loadSignups(d, matches, preloaded, pl, extra) {
    const seq = this.signupSeq = (this.signupSeq || 0) + 1;
    let list, mineDoc, got;
    if (preloaded && pl) {
      list = preloaded; mineDoc = null; got = pl;
    } else {
      [list, mineDoc, got] = await Promise.all([
        preloaded || db.fetchSignups(this.id), preloaded ? null : db.mySignup(this.id),
        pl || db.playersShared().then((players) => ({ players, shared: true }), () => ({ players: db.cachedPlayersFull() })),
      ]);
    }
    if (seq !== this.signupSeq || this.gone) return; // 后发的新刷新已经开始 / 页面已关：不让旧名单盖掉新的
    const myId = this.data.myId;
    const mine = preloaded ? list.find((s) => !!myId && s._openid === myId) : mineDoc;
    const patch = this.buildSignupPatch(d, list, mine, got.players || [], !!got.shared, matches, myId);
    if (extra) Object.assign(patch, extra);
    setChanged(this, patch); // 和预览画的名单一样就不再整块传
    this.makeCover();
  },

  // 管理员代报名（补录外部活动）：多选正式成员（双打选完一队回到选人界面接着选，可以不带搭档），确定后按顺序逐条调
  //   云端 adminAddSignup 按本人报名同一套规则校验（组别、性别、重名、搭档），并留档。已在名单里的（含被带的搭档）不出现
  adminPair() { return this.data.isDouble && !this.data.solo; }, // 随机搭档、遭遇赛、红蓝对抗：每人单独报名
  showAdminSheet() {
    const pair = this.adminPair();
    this.adminPlayer = null;
    this.setData({
      adminSheet: {
        title: '添加报名',
        sub: SP.subOf(this.adminDraft, pair, '选择要报名的球友'),
        multi: true,
        list: SP.listOf(this.adminPool, this.adminDraft, pair),
        extra: '',
      },
    });
  },
  async openAdminSignup() {
    if (!this.data.canEdit || !this.data.signing || this.data.adminBusy) return;
    if (!this.data.ready && this.loadP) { try { await this.loadP; } catch (e) {} }
    if (!this.data.canEdit || !this.data.signing) return;
    this.setData({ adminBusy: true });
    try {
      const { active } = await cloud.cached('listMembers'); // 进页面时预读过；60 秒内的就直接用（报名照样由云端按规则校验）
      const taken = new Set((this.signupRows || []).flatMap((s) => [s._openid, s.partnerId]).filter(Boolean));
      this.adminPool = (active || []).filter((m) => m.uid && m.nickname && !taken.has(m.uid))
        .map((m) => ({ uid: m.uid, name: m.nickname, g: S.GENDER[m.gender] || '' }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      if (!this.adminPool.length) { wx.showToast({ title: '没有可添加的球友', icon: 'none' }); return; }
      this.adminDraft = []; // 每次打开都是空选择
      this.showAdminSheet();
    } catch (e) { wx.showToast({ title: e.message || '读取成员失败', icon: 'none' }); }
    finally { this.setData({ adminBusy: false }); }
  },
  adminPick(e) {
    const p = (this.adminPool || []).find((m) => m.uid === e.detail.uid);
    if (!p) return;
    if (this.adminPlayer) { // 搭档界面：选好搭档组成一队，回到主界面继续选
      if (p.uid === this.adminPlayer.uid || SP.without(this.adminDraft, p.uid) !== this.adminDraft) return;
      this.adminDraft = this.adminDraft.concat([SP.row(this.adminPlayer, p)]);
      this.showAdminSheet();
      return;
    }
    const next = SP.without(this.adminDraft, p.uid);
    if (next !== this.adminDraft) { this.adminDraft = next; this.showAdminSheet(); return; } // 点已选的人：取消 / 撤掉整队
    if (!this.adminPair()) { this.adminDraft = this.adminDraft.concat([SP.row(p, null)]); this.showAdminSheet(); return; }
    this.adminPlayer = p; // 双打：切到搭档界面
    this.setData({
      adminSheet: {
        title: `选择 ${p.name} 的搭档`,
        sub: '也可以不带搭档',
        multi: false,
        list: SP.free(this.adminPool, this.adminDraft, p.uid),
        extra: '不带搭档',
      },
    });
  },
  adminSolo() {
    if (!this.adminPlayer) return;
    this.adminDraft = this.adminDraft.concat([SP.row(this.adminPlayer, null)]);
    this.showAdminSheet();
  },
  closeAdminSheet() {
    if (this.adminPlayer) { this.showAdminSheet(); return; } // 搭档界面取消：退回主界面，已选保留
    this.adminDraft = [];
    this.setData({ adminSheet: null });
  },
  confirmAdminSignup() {
    const rows = (this.adminDraft || []).slice();
    if (!rows.length) { wx.showToast({ title: '还没有选球友', icon: 'none' }); return; }
    this.adminPlayer = null;
    this.adminDraft = [];
    this.setData({ adminSheet: null });
    wx.showModal({
      title: '添加报名？',
      content: `把 ${rows.map((x) => x.text).join('、')} 加进报名名单（按选的顺序，名额满了的进候补，会留档）`,
      confirmText: '添加',
      success: (r) => { if (r.confirm) this.saveAdminSignup(rows); },
    });
  },
  async saveAdminSignup(rows) {
    if (this.data.adminBusy || !rows || !rows.length) return;
    this.setData({ adminBusy: true });
    const fails = [];
    let already = 0, waiting = 0, loading = false;
    try {
      for (let i = 0; i < rows.length; i++) {
        const x = rows[i];
        wx.showLoading({ title: `正在添加 ${i + 1}/${rows.length}`, mask: true });
        loading = true;
        try {
          const r = await cloud.call('adminAddSignup', { drawId: this.id, playerId: x.playerId, partnerId: x.partnerId });
          if (r && r.already) already++;
          else if (r && r.waiting) waiting++;
        } catch (e) {
          fails.push(`${x.text}：${e.message || '添加失败'}`);
        }
      }
      if (loading) { wx.hideLoading(); loading = false; } // 在提示之前关掉，免得把 toast 一起关掉
      try { await this.loadSignups(this.d, this.allMatches); } catch (e) {}
      if (fails.length) {
        const ok = rows.length - fails.length;
        wx.showModal({ title: `有 ${fails.length} 条没加进报名名单`, content: fails.join('\n') + (ok ? '\n其余已添加' : ''), showCancel: false });
      } else {
        const added = rows.length - already;
        let msg = added ? `已添加 ${added} 条` : '选的球友已在名单里';
        if (added && waiting) msg += `，其中 ${waiting} 条进候补`;
        if (added && already) msg += `，${already} 条原本就在名单里`;
        wx.showToast({ title: msg, icon: 'none' });
      }
    } finally {
      if (loading) wx.hideLoading();
      this.setData({ adminBusy: false });
    }
  },

  // 管理员移除报名（2026-12-01 用户要求，和代报名配套）：按报名记录多选（双打一队一项，连同搭档），确定后一次调
  //   云端 adminRemoveSignup（只在报名中、留档），候补按报名先后自动递补
  rmList() {
    const on = this.rmDraft || [];
    return (this.data.signups || []).map((s) => {
      const n = on.indexOf(s._id) + 1;
      return {
        uid: s._id, av: (s.members[0] || {}).uid || '',
        name: s.members.map((p) => p.name).join(' / '),
        g: s.members.length === 1 && s.members[0].gender !== '暂无' ? s.members[0].gender : '',
        on: !!n, tag: n ? String(n) : (s.waiting ? '候补' : ''),
      };
    });
  },
  showRmSheet() {
    const n = (this.rmDraft || []).length;
    const pair = this.adminPair();
    this.setData({ rmSheet: { sub: n ? `已选 ${n} ${pair ? '队' : '人'}` : (pair ? '选择要移除的队伍，连同搭档一起移除' : '选择要移除的球友'), list: this.rmList() } });
  },
  async openAdminRemove() {
    if (!this.data.canEdit || !this.data.signing || this.data.adminBusy) return;
    if (!this.data.ready && this.loadP) { try { await this.loadP; } catch (e) {} }
    if (!this.data.canEdit || !this.data.signing || !this.data.ready) return;
    if (!(this.data.signups || []).length) { wx.showToast({ title: '名单里没有人', icon: 'none' }); return; }
    this.rmDraft = [];
    this.showRmSheet();
  },
  rmPick(e) {
    const id = e.detail.uid;
    if (!(this.data.signups || []).some((s) => s._id === id)) return;
    const on = this.rmDraft || [];
    this.rmDraft = on.indexOf(id) >= 0 ? on.filter((x) => x !== id) : on.concat([id]);
    this.showRmSheet();
  },
  closeRmSheet() { this.rmDraft = []; this.setData({ rmSheet: null }); },
  confirmAdminRemove() {
    const ids = (this.rmDraft || []).slice();
    if (!ids.length) { wx.showToast({ title: '还没有选球友', icon: 'none' }); return; }
    const names = ids.map((id) => (this.data.signups || []).find((s) => s._id === id)).filter(Boolean)
      .map((s) => s.members.map((p) => p.name).join(' / '));
    this.closeRmSheet();
    wx.showModal({
      title: '移除报名？',
      content: `把 ${names.join('、')} 移出报名名单（${this.adminPair() ? '连同搭档，' : ''}候补会按顺序递补，会留档）`,
      confirmText: '移除', confirmColor: '#b34d4d',
      success: (r) => { if (r.confirm) this.saveAdminRemove(ids); },
    });
  },
  async saveAdminRemove(ids) {
    if (this.data.adminBusy || !ids || !ids.length) return;
    this.setData({ adminBusy: true });
    let loading = true;
    wx.showLoading({ title: '正在移除', mask: true });
    try {
      const r = await cloud.call('adminRemoveSignup', { drawId: this.id, signupIds: ids });
      try { await this.loadSignups(this.d, this.allMatches); } catch (e) {}
      wx.hideLoading(); loading = false; // 在提示之前关掉，免得把 toast 一起关掉
      const n = (r && r.removed) || 0;
      wx.showToast({ title: n ? `已移除 ${n} 条` : '已经不在名单里', icon: 'none' });
    } catch (e) {
      if (loading) { wx.hideLoading(); loading = false; }
      wx.showModal({ title: '移除失败', content: e.message || '请稍后再试', showCancel: false });
    } finally {
      if (loading) wx.hideLoading();
      this.setData({ adminBusy: false });
    }
  },

  // 遭遇赛选手池：管理员随时调整选手的 A / B / C 档位（云端持久化到 draws.poolTiers）；once 锁住弹窗到接口返回全程防连点
  pickPoolTier(e) {
    if (!this.data.canEdit || !this.data.signing || !this.data.isTeam || this.data.ended || this.data.busy) return undefined;
    const { uid, name, tier, edited } = e.currentTarget.dataset;
    if (!uid) return undefined;
    return this.once('tierLock', async () => {
      const isEdited = Number(edited) === 1;
      const opts = ['A 档', 'B 档', 'C 档'].concat(isEdited ? ['恢复默认分档'] : []);
      const idx = await new Promise((resolve) => wx.showActionSheet({
        alertText: `调整 ${name || '球友'} 的选手池档位`,
        itemList: opts,
        success: (r) => resolve(r.tapIndex),
        fail: () => resolve(-1),
      }));
      if (idx < 0) return;
      const next = idx < 3 ? E.POOL_TIERS[idx] : '';
      if (next && next === tier && isEdited) return;
      this.setData({ busy: true });
      try {
        const res = await cloud.call('setPoolTier', { drawId: this.id, targetUid: uid, tier: next });
        const nextDraw = Object.assign({}, this.d);
        if (res && res.poolTiers && Object.keys(res.poolTiers).length) nextDraw.poolTiers = res.poolTiers;
        else delete nextDraw.poolTiers;
        if (res && typeof res.rosterVersion === 'number') nextDraw.rosterVersion = res.rosterVersion;
        this.d = nextDraw;
        this.setData({ draw: nextDraw });
        await this.loadSignups(nextDraw, this.allMatches, this.signupRows);
        wx.showToast({ title: next ? `已调至 ${next} 档` : '已恢复默认分档', icon: 'none' });
      } catch (err) {
        wx.showModal({ title: '调档失败', content: err.message || '请稍后再试', showCancel: false });
      } finally {
        this.setData({ busy: false });
      }
    });
  },

  // 双打：先在弹出的列表里选搭档
  // 选单打开着的时候名单不换：选完只回第几个，中途换了名单会对到别人；新名单先放着，选完或取消再换上。
  //   开着的这段时间里刚被别人报走的，提交前会再核对（joinNow）
  partnerOptsOf(pool) {
    if (this.picking) { this.nextPool = pool; return this.data.partnerOpts; }
    this.partnerPool = pool;
    return [NO_PARTNER].concat(pool.map((p) => p.name));
  },
  // 正在提交时选单打不开（disabled），但点击照样会到这里：不能上锁。
  // 切后台时选单被系统收起、没回 cancel 的：锁留到下次打开选单、选完或取消时解开。不要在 onShow 里解锁：
  //   有的手机回来时选单还开着，这时换名单会选错人；名单旧一点没关系，提交前会再核对
  openPartner() { if (!this.data.busy) this.picking = true; },
  closePartner() {
    this.picking = false;
    const pool = this.nextPool;
    this.nextPool = null;
    if (pool) this.setData({ partnerOpts: this.partnerOptsOf(pool) });
  },
  joinDouble(e) {
    const i = Number(e.detail.value), pick = i > 0 ? this.partnerPool[i - 1] : null;
    this.closePartner();
    this.join(pick);
  },

  // 在第一个 await 之前就上锁：读资料的那一下连点两次也只报一次名（busy 要等读完资料才设）
  join(partnerPick) {
    if (this.data.busy) return undefined;
    return this.once('joinLock', () => this.joinNow(partnerPick));
  },
  async joinNow(partnerPick) {
    const pick = partnerPick && partnerPick.uid ? partnerPick : null;
    let me = db.cachedProfile();
    try { me = await db.getMyProfile(); } catch (e) {}
    if (!me) {
      wx.showModal({
        title: '先设置昵称', content: '报名名单里会显示你的昵称', confirmText: '去设置',
        success: (r) => { if (r.confirm) wx.navigateTo({ url: '/pkg-manage/profile/profile?from=signup' }); },
      });
      return;
    }
    this.setData({ busy: true });
    try {
      let partner = null;
      if (pick) {
        const list = await db.fetchSignups(this.id);
        if (list.some((s) => s._openid === pick.uid || s.partnerId === pick.uid)) {
          wx.showToast({ title: `${pick.name} 已经报名了`, icon: 'none' });
          await this.loadSignups(this.d, this.allMatches);
          return;
        }
        partner = { name: pick.name, uid: pick.uid };
      }
      const res = await db.signUp(this.id, partner);
      wx.showToast(res && res.waiting ? { title: '名额已满，已排进候补', icon: 'none' } : { title: '报名成功', icon: 'success' });
      await this.loadSignups(this.d, this.allMatches);
    } catch (e) {
      console.error(e);
      wx.showModal({ title: '报名失败', content: e.message || '请稍后再试', showCancel: false });
    } finally { this.setData({ busy: false }); }
  },

  // 防连点：确认框弹出到取消完成（或点了「取消」）之间再点不会再弹一次、不会重复提交
  quit() {
    if (this.data.busy) return undefined;
    return this.once('quitLock', async () => {
      const ok = await new Promise((resolve) => wx.showModal({
        title: '取消报名？',
        content: this.data.isDouble && !this.data.solo ? '会连同你的搭档一起取消' : '',
        success: (r) => resolve(!!r.confirm), fail: () => resolve(false),
      }));
      if (!ok) return;
      this.setData({ busy: true });
      try {
        const mine = await db.mySignup(this.id);
        if (!mine) { wx.showToast({ title: '是搭档帮你报的名，请让 TA 取消', icon: 'none' }); return; }
        await db.cancelSignup(this.id);
        await this.loadSignups(this.d, this.allMatches);
        wx.showToast({ title: '已取消' });
      } catch (e) { wx.showModal({ title: '取消失败', content: e.message || '请稍后再试', showCancel: false }); }
      finally { this.setData({ busy: false }); }
    });
  },

  async startDraw() {
    if (!this.data.canEdit || !this.data.signing) return;
    if (!this.data.ready && this.loadP) { try { await this.loadP; } catch (e) {} }
    if (!this.data.canEdit || !this.data.signing) return;
    if (this.data.signups.length < 2) { wx.showToast({ title: '报名的还不够', icon: 'none' }); return; }
    if (this.data.isRb && this.data.signups.filter((s) => !s.waiting).length < E.REDBLUE_MIN) { wx.showToast({ title: `红蓝对抗至少要 ${E.REDBLUE_MIN} 人`, icon: 'none' }); return; }
    wx.navigateTo({ url: '/pkg-manage/draw-new/draw-new?id=' + encodeURIComponent(this.id) + (this.data.canPublish ? '' : '&manual=1') });
  },
  // 淘汰赛空位：轮空 ↔ 由最佳第 N 名补上（管理员，淘汰赛还没录分时）
  async toggleFill() {
    if (!this.data.canFill || this.data.fillBusy || !this.d) return;
    return this.once('fillLock', () => this.toggleFillNow());
  },
  async toggleFillNow() {
    const on = !this.data.fillOn, n = E.koSpare(this.d), r = (this.d.advance === 1 ? 1 : 2) + 1;
    const go = await new Promise((done) => wx.showModal({
      title: on ? `空位由最佳第 ${r} 名补上？` : '空位改回轮空？',
      content: on
        ? `淘汰赛的 ${n} 个空位不再轮空，由各组第 ${r} 名里成绩最好的 ${n} 位补上（依次比胜率、场均净胜盘、场均净胜局），对阵原来轮空的小组第一，首轮不碰同组。淘汰赛开始录分后就不能再改。`
        : `淘汰赛的 ${n} 个空位改回轮空，排名靠前的小组第一直接晋级。`,
      confirmText: on ? '确认补上' : '改回轮空',
      success: (x) => done(!!x.confirm),
      fail: () => done(false),
    }));
    if (!go) return;
    this.setData({ fillBusy: true });
    try {
      await db.setFillByes(this.id, on);
    } catch (e) {
      this.setData({ fillBusy: false });
      wx.showModal({ title: '修改失败', content: e.message || '请稍后再试', showCancel: false });
      return;
    }
    wx.showToast({ title: on ? '空位已改由第 ' + r + ' 名补上' : '已改回轮空', icon: 'none' });
    // 已经改好了：刷新失败只轻提示，不当成修改失败（再点一次会被当成没变化）
    try { await this.load(); } catch (e) { wx.showToast({ title: '已修改，刷新失败，请下拉刷新', icon: 'none' }); }
    this.setData({ fillBusy: false });
  },
  editDrawMatchups() {
    if (this.data.canEdit && this.data.canEditMatchups) wx.navigateTo({ url: '/pkg-manage/draw-new/draw-new?id=' + encodeURIComponent(this.id) + '&manual=1' });
  },

  /* ---------- 签表 / 赛程 ---------- */
  renderSchedule(preview) {
    const d = this.d;
    const list = E.scheduleOf(d, this.data.matches);
    // 头像带性别角标（show 按这次读到的球员算好的 genders，和积分榜 / 对阵表同一份）；双打的队名和成员名对不上时只显示队名
    const gm = this.data.genders;
    const gOf = gm ? (n) => gm[n] || '' : S.genderFinder(db.cachedPlayersFull());
    const uidOf = this.uidOf || {};
    const side = (members) => members.map((n) => ({ name: n, uid: uidOf[n] || '', initial: initialOf(n), color: colorOf(n), gender: gOf(n, uidOf[n]) }));
    const setCols = (sets, s) => {
      const opp = s === 'a' ? 'b' : 'a', tbk = s === 'a' ? 'tbA' : 'tbB';
      return (sets || []).map((x) => {
        const v = Number(x[s]), o = Number(x[opp]), tb = x[tbk];
        return { v: Number.isFinite(v) ? String(v) : '', w: Number.isFinite(v) && Number.isFinite(o) && v > o, tb: tb !== undefined && tb !== null && tb !== '' ? String(tb) : '' };
      });
    };
    const team = E.isTeam(d), lu = this.lineup || { sent: {}, mine: {} };
    const myIds = (names) => ID.idsFor(names, this.uidOf);
    const inTeam = (ent) => !!this.data.myId && !!ent && myIds(E.membersOf(d, ent)).indexOf(this.data.myId) >= 0;
    const items = list.map((x) => {
      const hasSets = !!(x.sets && x.sets.length);
      const scoreNote = x.done ? (x.outcome && x.outcome !== 'normal' ? (x.outcomeText || x.score || '') : (hasSets ? '' : (x.score || ''))) : '';
      return Object.assign({}, x, {
        aP: side(x.aMembers), bP: side(x.bMembers),
        aG: !x.tbdA && x.aMembers.join(' / ') === x.a, bG: !x.tbdB && x.bMembers.join(' / ') === x.b,
        aText: x.tbdA ? x.labelA || '待定' : x.a, bText: x.tbdB ? x.labelB || '待定' : x.b,
        aSets: setCols(x.sets, 'a'), bSets: setCols(x.sets, 'b'), hasSets, scoreNote,
        mine: !!this.data.myId && ID.idsFor(x.aMembers.concat(x.bMembers), this.uidOf).indexOf(this.data.myId) >= 0,
        status: x.done ? 'done' : x.ready ? 'ready' : 'tbd',
      });
    });
    // 遭遇赛：每次对抗的单打前面加一行对抗头（两队、对抗比分、阵容交了没有）；「只看我的」按队算（本队的两场都留着）
    // 小组赛排兵布阵后锁定不可更改；淘汰赛每轮次在公布前可自由修改
    if (team) {
      const grp = lu.group || null;
      items.forEach((x) => {
        const t = x.tie;
        x.play = x.mine; // 我上场的这一场（待录分的小红点按这个算）
        x.mine = inTeam(t.a) || inTeam(t.b);
        if (t.sub !== 's') return;
        const myTeam = inTeam(t.a) ? t.a : inTeam(t.b) ? t.b : '';
        const sent = (lu.sent && lu.sent[t.key]) || [];
        const picked = (lu.mine && lu.mine[t.key]) || '';
        const open = t.ready && !t.shown && !d.endedAt;
        const isGrp = E.isGroupTieKey(t.key);
        const grpLocked = isGrp && !!myTeam && !!(grp && grp.locked && grp.myTeam === myTeam);
        const grpSingle = grpLocked ? (grp.mine || picked) : '';
        // 打完：写哪队胜（用打单打的那位代表，不写三个人全名）和比分，赢的那队在前（2026-12-28 用户要求）
        const wi = t.winner === 'b' ? 1 : 0, r = t.result;
        const winName = r && t.winner ? ((wi ? x.bMembers : x.aMembers) || [])[0] || '' : '';
        x.tieHead = {
          show: !t.shown || !!t.result, // 阵容公布后两张场次卡里已经有全部名字，不再重复写两队；打完再出来写对抗比分
          names: !t.shown, // 打完的对抗头只写一行结果，不写两队名字（2026-12-27 用户要求）
          key: t.key, pickKey: isGrp ? E.GROUP_LINEUP_KEY : t.key,
          a: t.tbdA ? t.labelA || '待定' : t.a, b: t.tbdB ? t.labelB || '待定' : t.b, winner: t.winner,
          winName, winGap: /[\x21-\x7e]$/.test(winName), // 英文名、数字名后面空一格：「Wade 队胜」
          score: r ? `${r.wins[wi]}:${r.wins[1 - wi]}` : '',
          games: r && r.wins[0] === 1 ? `${r.games[wi]}:${r.games[1 - wi]}` : '', byDouble: !!(r && r.byDouble),
          lineup: !t.ready ? '' : t.shown ? (t.result ? '对抗结果' : '') : `阵容 ${sent.length}/2 队已交`,
          pick: open && myTeam && !grpLocked ? (isGrp ? '排兵布阵 ›' : (picked ? `本队已交：${picked} 打单打 · 改` : '选谁打单打 ›')) : '',
          lockedNote: open && grpLocked ? `本队已锁定：${grpSingle} 打单打（小组赛不可更改）` : '',
          team: myTeam, picked: isGrp ? grpLocked : !!picked, isGroup: isGrp,
        };
      });
    }
    const done = items.filter((x) => x.done).length;
    const p = E.progressOf(d, this.data.matches);
    this.items = items;
    // 退赛／弃权：参赛状态 + 赛程影响（谁晋级、积分榜怎么记），和场次列表同一份数据；「只看我的」一样生效
    const my = this.data.myId;
    const wv = WV.withdrawView(d, items, (name) => !!my && ID.idsFor(E.membersOf(d, name), this.uidOf).indexOf(my) >= 0);
    const only = this.data.onlyMine;
    const ended = !!d.endedAt;
    // 场地：没有一场同时有开打时间和场地时不显示这个标签（停在这个标签上就退回场次）
    const plan = CP.courtPlan(d, items, this.data.courtDay, require('../../utils/next-match').todayOf());
    //   红蓝对抗没有对阵表标签：总比分卡一直在上面，下面就是场次
    const tab = (this.data.tab === 'courts' && !plan.count) || (this.data.tab === 'board' && E.isRedblue(d)) ? 'schedule' : this.data.tab;
    setChanged(this, {
      rb: E.isRedblue(d) ? this.redblueView() : null,
      plan, courtDay: plan.day, tab, tabSeg: tab === this.data.tab ? this.data.tabSeg : tab, // 场地标签没了退回场次：滑块跟着
      canAutoSlot: !!(this.data.isOwner && !ended && d.status !== 'signup' && items.some((x) => !x.done)),
      wdView: { entrants: only ? wv.entrants.filter((x) => x.mine) : wv.entrants, rows: only ? wv.rows.filter((x) => x.mine) : wv.rows },
      wdCount: wv.count,
      schedule: this.data.onlyMine ? items.filter((x) => x.mine) : items,
      todo: ended ? 0 : items.filter((x) => (team ? x.play : x.mine) && x.ready && !x.done).length,
      reveal: team ? this.revealView(items) : null,
      myLineups: team ? this.myLineupsOf(items) : [],
      lineupPicks: team ? ((this.lineup && this.lineup.mine) || {}) : null,
      // 头卡进度：一场都还没打时不写「已完成 0 / N 场」（2026-12-04，开打前只是噪音），录了第一场才出现；打完换成冠军
      progress: p.champion ? (p.thirdPending && !ended ? `冠军：${p.champion} · 第 3、4 名待打` : `冠军：${p.champion}`) : ended ? `已提前结束 · 完赛 ${done} / ${items.length} 场` : done ? `已完成 ${done} / ${items.length} 场` : '',
    });
    this.focusFixture(preview);
  },
  // 红蓝对抗的总比分卡：两队得分、比分条（红从左、蓝从右，中间是还没打的）、名单（我高亮）
  redblueView() {
    const d = this.d, r = E.redblueFor(d, this.data.matches), all = r.total;
    const people = (names) => {
      const ids = ID.idsFor(names, this.uidOf);
      return names.map((n, i) => ({ name: n, uid: ids[i] || '', gender: (this.data.genders || {})[n] || '', me: !!this.data.myId && ids[i] === this.data.myId }));
    };
    const left = r.total - r.done;
    return {
      a: r.red.score, b: r.blue.score,
      aw: all ? Math.round((r.red.score / all) * 1000) / 10 : 0, bw: all ? Math.round((r.blue.score / all) * 1000) / 10 : 0,
      win: r.winner, text: E.redblueText(r) || (r.done ? `还有 ${left} 场` : `共 ${r.total} 场`),
      games: r.over && r.red.score === r.blue.score ? `局数 ${r.red.games}:${r.blue.games}` : '',
      red: people(r.red.members), blue: people(r.blue.members),
    };
  },
  // 加一场 / 改一场（发起人、管理员；没录分的才能改，云端再核对）
  openBout(e) {
    if (!this.data.canAddBout || !this.data.ready || this.data.busy) return;
    const key = e.currentTarget.dataset.key || '', x = key ? E.boutOf(this.d, key) : null;
    if (key && !x) return;
    const ps = this.gPlayers || [], rs = R.ratingsOf(this.allMatches || [], ps);
    const row = (n) => ({ name: n, lv: R.fmt(R.levelOf(rs, n, ps, this.uidOf[n])) });
    const sides = E.sidesOf(this.d), it = (this.items || []).find((i) => i.key === key);
    const slot = key && this.data.isOwner ? (it && it.slotText) || '去安排' : ''; // 时间场地只有发起人能排
    this.setData({ boutEdit: { key, bout: x, slot, red: sides.red.map(row), blue: sides.blue.map(row), removable: E.boutsOf(this.d).length > 1 } });
  },
  closeBout() { this.setData({ boutEdit: null }); },
  slotBout() {
    const { key } = this.data.boutEdit || {};
    this.setData({ boutEdit: null });
    if (key) this.planSlot({ currentTarget: { dataset: { key } } });
  },
  saveBout(e) { return this.sendBout({ bout: e.detail }, this.data.boutEdit && this.data.boutEdit.key ? '已保存' : '已加一场'); },
  async removeBout() {
    const go = await new Promise((done) => wx.showModal({
      title: '删除这一场？', content: '', confirmText: '删除', confirmColor: '#b34d4d', success: (r) => done(!!r.confirm), fail: () => done(false),
    }));
    return go ? this.sendBout({ remove: true }, '已删除') : undefined;
  },
  sendBout(data, okText) {
    const be = this.data.boutEdit;
    if (!be || this.data.busy) return undefined;
    return this.once('boutLock', async () => {
      this.setData({ busy: true });
      try {
        await db.setBout(this.id, Object.assign({}, data, be.key ? { key: be.key, drawVersion: this.d.drawVersion || 0 } : {}));
        this.setData({ boutEdit: null });
        wx.showToast({ title: okText, icon: 'none' });
        try { await this.load(); } catch (err) { wx.showToast({ title: '已保存，刷新失败，请下拉刷新', icon: 'none' }); }
      } catch (err) { wx.showModal({ title: '没有保存', content: err.message || '请稍后再试', showCancel: false }); }
      finally { this.setData({ busy: false }); }
    });
  },
  // 遭遇赛「本队阵容」：
  //   小组赛合并成 1 行固定出战方案（确定后锁定不可更改）；
  //   淘汰赛每轮次 1 行（公布前可随时修改，下一轮可重新排阵）
  myLineupsOf(items) {
    if (this.d.endedAt) return [];
    const lu = this.lineup || { sent: {}, mine: {}, group: null };
    const out = [];
    const grp = lu.group;
    if (grp && grp.myTeam && grp.hasOpen) {
      out.push({
        key: E.GROUP_LINEUP_KEY, isGroup: true, team: grp.myTeam,
        stage: '小组赛 · 固定阵容',
        opp: grp.locked ? `${grp.mine} 打单打 · 等待统一公布` : '全阶段通用，确定后不可更改',
        picked: grp.mine || '', locked: !!grp.locked,
      });
    }
    items.filter((x) => x.tieHead && !x.tieHead.isGroup && x.tieHead.pick).forEach((x) => {
      const h = x.tieHead;
      out.push({
        key: h.key, isGroup: false, team: h.team,
        stage: x.stage.replace(/ · 单打$/, ''),
        opp: '对 ' + (h.team === x.tie.a ? h.b : h.a),
        picked: h.picked ? ((lu.mine || {})[h.key] || '') : '', locked: false,
      });
    });
    return out;
  },
  // 遭遇赛「统一公布」（发起人、管理员）：两队都交了的对抗有几次、还在等的有几次
  revealView(items) {
    if (!this.data.canManage || this.d.endedAt) return null;
    const lu = this.lineup || { sent: {}, group: null };
    let go = 0, wait = 0, hasOpenGroup = false;
    items.forEach((x) => {
      if (!x.tieHead || x.tie.shown || !x.tie.ready) return;
      if (x.tieHead.isGroup) hasOpenGroup = true;
      if (((lu.sent || {})[x.tie.key] || []).length >= 2) go++; else wait++;
    });
    if (!go && !wait) return null;
    const grp = hasOpenGroup && lu.group && lu.group.total ? lu.group : null;
    return Object.assign({ go, wait }, grp ? { groupNote: `小组赛 ${grp.submitted.length}/${grp.total} 队已定阵` } : {});
  },
  // 遭遇赛：本队选谁打单打（另外两人打双打）。
  //   小组赛（key = 'group'）：二次确认后锁定不可更改；淘汰赛每轮次公布前可自由修改；once 锁住弹窗到提交全程防连点
  pickLineup(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || this.data.busy) return undefined;
    return this.once('lineupLock', async () => {
      const isGroup = key === E.GROUP_LINEUP_KEY || E.isGroupTieKey(key);
      let team = '';
      if (isGroup) {
        const grp = this.lineup && this.lineup.group;
        if (grp && grp.locked) { wx.showToast({ title: '小组赛出战方案已确定，不得更改', icon: 'none' }); return; }
        team = (grp && grp.myTeam) || ((this.items || []).find((i) => i.tieHead && i.tieHead.isGroup && i.tieHead.team) || { tieHead: {} }).tieHead.team || '';
      } else {
        const x = (this.items || []).find((i) => i.tieHead && i.tieHead.key === key);
        team = (x && x.tieHead && x.tieHead.team) || '';
      }
      if (!team) return;
      const names = E.membersOf(this.d, team);
      const submitKey = isGroup ? E.GROUP_LINEUP_KEY : key;
      const idx = await new Promise((resolve) => wx.showActionSheet({
        alertText: isGroup ? '小组赛：选谁打单打（确定后不可更改）' : '本轮淘汰赛：选谁打单打（公布前可修改）',
        itemList: names,
        success: (r) => resolve(r.tapIndex),
        fail: () => resolve(-1),
      }));
      const single = idx >= 0 ? names[idx] : '';
      if (!single) return;
      if (isGroup) {
        const doubles = names.filter((n) => n !== single);
        const ok = await new Promise((resolve) => wx.showModal({
          title: '确定小组赛出战方案？',
          content: `单打：${single}\n双打：${doubles.join(' / ')}\n\n确定后整个小组赛阶段所有场次均按此方案出战，不得更改。统一公布前对手看不到。`,
          confirmText: '确认锁定',
          success: (m) => resolve(!!m.confirm),
          fail: () => resolve(false),
        }));
        if (!ok) return;
      }
      this.setData({ busy: true });
      try {
        await cloud.call('submitLineup', { drawId: this.id, key: submitKey, single });
        wx.showToast({ title: isGroup ? '已锁定小组赛出战方案' : '已交，统一公布前可修改', icon: 'none' });
        try { await this.load(); } catch (err) { wx.showToast({ title: '已交，刷新失败，请下拉刷新', icon: 'none' }); }
      } catch (err) { wx.showModal({ title: '没交上', content: err.message || '请稍后再试', showCancel: false }); }
      finally { this.setData({ busy: false }); }
    });
  },
  // 统一公布：两队都交了的对抗一起公布，之后才能录分、不能再改
  revealLineups() {
    const r = this.data.reveal;
    if (!r || this.data.busy) return undefined;
    if (!r.go) { wx.showToast({ title: '还没有两队都交了阵容的对抗', icon: 'none' }); return undefined; }
    return this.once('revealLock', async () => {
      const go = await new Promise((done) => wx.showModal({
        title: `公布 ${r.go} 次对抗的阵容？`,
        content: '公布后大家都能看到谁打单打、谁打双打，不能再改' + (r.wait ? `。还有 ${r.wait} 次对抗有队伍没交，交齐后再公布` : ''),
        confirmText: '公布',
        success: (m) => done(!!m.confirm),
        fail: () => done(false),
      }));
      if (!go) return;
      this.setData({ busy: true });
      try {
        const res = await cloud.call('revealLineups', { drawId: this.id });
        wx.showToast({ title: `已公布 ${res.revealed} 次对抗`, icon: 'none' });
        try { await this.load(); } catch (err) { wx.showToast({ title: '已公布，刷新失败，请下拉刷新', icon: 'none' }); }
      } catch (err) { wx.showModal({ title: '公布失败', content: err.message || '请稍后再试', showCancel: false }); }
      finally { this.setData({ busy: false }); }
    });
  },
  // preview：本机缓存画的，找不到这一场先不放弃，等云端读完再找一次
  focusFixture(preview) {
    const key = this.focusKey;
    if (!key) return;
    const found = (this.items || []).some((x) => x.key === key);
    if (!found && preview) return;
    this.focusKey = '';
    if (!found) return;
    this.setData({ focus: key });
    setTimeout(() => { if (!this.gone) wx.pageScrollTo({ selector: '#sch-' + key, offsetTop: -24, duration: 0, fail() {} }); }, 50); // 等这次渲染完再滚
    this.focusTimer = setTimeout(() => { if (!this.gone) this.setData({ focus: '' }); }, 2400); // 高亮一会儿就恢复
  },

  /* ---------- 单场安排（发起人）：这一场具体哪天、几点、哪片场地 ---------- */
  // 对阵还没确定的场次也可以先排；没排的场次沿用活动的日期、时间和场地
  slotCheckOpts() {
    // 以跟活动存在云端的为准（draws.slotCfg，可能在另一台设备上改过）；云端还没有才用这一页刚排过的
    const last = (this.d && this.d.slotCfg) || (this.autoLast && this.autoLast.ver === (this.d && this.d.drawVersion || 0) ? this.autoLast.cfg : null);
    return {
      stepMins: (last && last.stepMins) || AS.defaultStep(this.d),
      gapMins: (last && last.gapMins) || 0,
      courtTypes: (last && last.courtTypes) || {},
      checkBackToBack: !(last && last.strictNoBackToBack === false), // 排场选了「允许紧凑」的，改单场也不再提醒连打
    };
  },
  evalSlotEdit(se) {
    const slot = { date: se.date, time: se.time, court: E.courtOf(se.court) };
    const hits = SC.slotConflicts(this.d, this.data.matches, this.uidOf, se.key, slot, this.slotCheckOpts());
    return Object.assign({}, se, {
      warnings: hits.slice(0, 3).map((h) => ({ key: h.key, text: (h.courtType ? '' : `${h.stage}（${h.a} vs ${h.b}）：`) + h.reasons.join('；') })),
      warnMore: Math.max(0, hits.length - 3),
    });
  },
  planSlot(e) {
    const x = (this.items || []).find((i) => i.key === e.currentTarget.dataset.key);
    if (!x || !this.data.isOwner) return;
    const s = x.slot || {};
    const se = { key: x.key, title: `${x.stage} · ${x.aText} vs ${x.bText}`, date: s.date || '', time: s.time || '', court: E.courtOf(s.court), courtIndex: E.COURTS.indexOf(E.courtOf(s.court)), had: !!x.slot, defDate: this.d.date || '' };
    this.setData({ slotEdit: this.evalSlotEdit(se) });
  },
  slotDate(e) {
    const se = this.data.slotEdit; if (!se) return;
    this.setData({ slotEdit: this.evalSlotEdit(Object.assign({}, se, { date: e.detail.value })) });
  },
  slotTime(e) {
    const se = this.data.slotEdit; if (!se) return;
    this.setData({ slotEdit: this.evalSlotEdit(Object.assign({}, se, { time: e.detail.value })) });
  },
  slotCourt(e) {
    const se = this.data.slotEdit; if (!se) return;
    const index = Number(e.detail.value);
    this.setData({ slotEdit: this.evalSlotEdit(Object.assign({}, se, { court: E.COURTS[index] || '', courtIndex: index })) });
  },
  slotCancel() { this.setData({ slotEdit: null }); },
  slotClear() { this.saveSlot({ date: '', time: '', court: '' }); },
  slotSave() {
    const s = this.data.slotEdit;
    const slot = { date: s.date, time: s.time, court: E.courtOf(s.court) };
    if (!slot.date && !slot.time && !slot.court) { wx.showToast({ title: '请至少填一项', icon: 'none' }); return; }
    // 同一天重校验：撞场（同场地 / 同人时间重叠）、选手不连打、固定单/双打场地类型 → 只提示不拦截，可返回修改或仍然保存
    const hits = SC.slotConflicts(this.d, this.data.matches, this.uidOf, s.key, slot, this.slotCheckOpts());
    if (!hits.length) { this.saveSlot(slot); return; }
    const hasExtra = hits.some((h) => h.backToBack || h.courtType);
    wx.showModal({
      title: hasExtra ? '检测到冲突或连打' : '时间场地有冲突', content: SC.conflictText(hits, slot, this.d),
      cancelText: '返回修改', confirmText: '仍然保存',
      success: (r) => { if (r.confirm) this.saveSlot(slot); }, // 返回修改：安排面板保持打开
    });
  },
  async saveSlot(slot) {
    if (this.data.busy) return;
    const key = this.data.slotEdit.key;
    this.setData({ busy: true });
    try {
      const r = await db.setFixtureSlot(this.id, key, slot, this.d.drawVersion || 0);
      const slots = Object.assign({}, this.d.slots || {});
      if (r.slot) slots[key] = r.slot; else delete slots[key];
      this.d = Object.assign({}, this.d, { slots });
      this.setData({ slotEdit: null });
      this.renderSchedule();
      wx.showToast({ title: r.slot ? '已保存安排' : '已清除安排', icon: 'none' });
    } catch (e) { wx.showModal({ title: '保存失败', content: e.message || '请稍后再试', showCancel: false }); }
    finally { this.setData({ busy: false }); }
  },

  /* ---------- 一键智能排场（发起人）：按可用场地、开打时间、单场时长零冲突批量排定 ---------- */
  // 排法：智能排列（场地混用，优先同半区相邻）/ 分区固定场地（上下半区、各小组只用分给自己的场地）
  buildAutoPreview(cfg) {
    const courtTypes = AS.normalizeCourtTypes(AS.COURT_OPTS, cfg.courtTypes); // 没勾选的场地也记着类型，勾回来还在；排场、保存时只用勾选的
    const norm = Object.assign({}, cfg, { courtTypes });
    const res = AS.autoSchedule(this.d, this.data.matches, this.uidOf, norm);
    const hasFixed = res.kept > 0 || (this.items || []).some((x) => !x.done && x.slot);
    const idx = norm.courts.map((c) => AS.COURT_OPTS.indexOf(c));
    const all = norm.allCourts || Math.max(...idx) >= COURTS_FIRST; // 平时只列前几片，选到后面的就全列出来
    const b2bTag = res.backToBack
      ? ` · 连打 ${res.backToBack} 人次`
      : res.maybeBackToBack ? ' · 淘汰赛可能连打'
        : ` · ${res.fixedClash || res.fixedB2B || res.fixedOrder ? '新排的不连打' : res.restWaves ? '不连打' : '零冲突不连打'}${res.restWaves ? `（含 ${res.restWaves} 轮休息）` : ''}`;
    const left = [res.noCourt ? `${res.noCourt} 场只填了时间，那时没有能用的场地` : '', res.away ? `${res.away} 场填了别的日期` : ''].filter(Boolean).join('；');
    const summary = res.count
      ? `将排 ${res.count} 场 · ${res.startTime}～${res.finishTime}${b2bTag}`
      : res.overflow ? '按现在的时间和场地排不进去'
        : left ? `这天没有能排的，${left}`
          : res.kept ? '未完赛场次都已排好，可切换「重排全部」' : '当前没有待安排的未完赛场次';
    const open = (this.items || []).filter((x) => !x.done); // 红蓝对抗还没打的场次里单打、双打都有时，也能指定固定场地
    const showTypes = E.isTeam(this.d) || (E.isRedblue(this.d) && open.some((x) => x.rule.type === 'single') && open.some((x) => x.rule.type === 'double'));
    const courtTypeChips = showTypes ? norm.courts.map((c) => {
      const t = courtTypes[c] || '';
      return { name: c, type: t, label: t === 's' ? '固单' : t === 'd' ? '固双' : '普通' };
    }) : [];
    const courtLoadText = res.count && res.courtLoads && res.courtLoads.length > 1
      ? '各场地：' + res.courtLoads.map((x) => `${x.court.replace(/\s*号场$/, '号')}${x.count}场`).join(' · ')
      : '';
    return Object.assign({}, norm, {
      courtChips: AS.COURT_OPTS.slice(0, all ? AS.COURT_OPTS.length : COURTS_FIRST).map((c) => ({ name: c, on: norm.courts.includes(c) })),
      courtTypeChips,
      moreCourts: !all,
      courtRange: [Math.min(...idx), Math.max(...idx)],
      zoneRows: norm.layout === 'zone' ? norm.zones.map((z) => ({
        id: z.id, name: z.name, chips: norm.courts.map((c) => ({ name: c, on: (norm.zoneCourts[z.id] || []).includes(c) })),
      })) : [],
      hasFixed,
      preview: {
        count: res.count,
        kept: res.kept,
        keep: !!(res.otherDays || res.noCourt), // 有排在别的日期的、只填了时间没场地的：不替用户切到「重排全部」
        overflow: res.overflow,
        warn: this.overflowText(res),
        hints: res.hints || [],
        courtLoadText,
        summary,
        waves: res.waves,
      },
    });
  },
  // 排不进去的场次是为什么：没有匹配类型的场地、超出当天、来不及在后面轮次之前打完、前面的轮次还没排完，或者前后轮次排在了别的日子
  overflowText(res) {
    const typeN = res.typeBlocked || 0, zoneN = res.zoneBlocked || 0;
    const blockedN = res.blocked || 0, heldN = res.held || 0, waitN = res.waitDay || 0, pastN = res.pastDay || 0;
    const late = Math.max(0, (res.overflow || 0) - blockedN - typeN - zoneN - heldN - waitN - pastN);
    const names = (types) => (types || []).map((t) => (t === 's' ? '单打' : '双打')).join(' / ');
    return [
      typeN ? `${typeN} 场${names(res.missingTypes)}没有匹配类型的场地` : '',
      zoneN ? `${zoneN} 场${names(res.zoneMissing)}所在分区没有匹配类型的场地` : '',
      late ? `${late} 场超出当天 23:59` : '',
      blockedN ? `${blockedN} 场来不及在已排好的后面轮次之前打完` : '',
      heldN ? `${heldN} 场要等前面的轮次排完才能排` : '',
      waitN ? `${waitN} 场的前面轮次排在更晚的日子` : '',
      pastN ? `${pastN} 场的后面轮次排在更早的日子` : '',
    ].filter(Boolean).join('，');
  },
  openAutoSlot() {
    if (!this.data.isOwner || !this.d || this.d.status === 'signup' || this.d.endedAt) return;
    const defTime = this.d.startTime && /^\d{2}:\d{2}$/.test(this.d.startTime) ? this.d.startTime : '09:00';
    const zones = AS.zonesOf(this.d, this.data.matches), courts = AS.defaultCourts(this.d);
    const halves = zones.some((z) => z.id === 'up'), groups = zones.some((z) => z.id === 'g0');
    // 刚在这一页排过的（对阵没变）接着用上次的选择，方便微调
    const last = this.autoLast && this.autoLast.ver === (this.d.drawVersion || 0) ? Object.assign({}, this.autoLast.cfg) : null;
    if (last && this.autoLast.when !== this.whenOf()) { delete last.date; delete last.startTime; } // 活动改期了：日期、时间用新的，场地和排法照旧
    // 时长、间隔、场地类型、是否允许紧凑以跟活动存在云端的为准（可能在另一台设备上改过）；日期、场地、排法云端不存，沿用这一页的
    const saved = this.d.slotCfg;
    const base = Object.assign({
      date: this.d.date || require('../../utils/next-match').todayOf(),
      startTime: defTime,
      stepMins: AS.defaultStep(this.d),
      gapMins: 0,
      courts,
      courtTypes: {},
      strictNoBackToBack: true,
      layout: 'mix',
    }, last, saved ? {
      stepMins: saved.stepMins || AS.defaultStep(this.d), gapMins: saved.gapMins || 0,
      courtTypes: saved.courtTypes || {}, strictNoBackToBack: saved.strictNoBackToBack !== false,
    } : null, {
      zones,
      zoneName: halves && groups ? '按小组 / 半区' : groups ? '按小组' : '按上下半区',
      overwrite: false,
    });
    base.zoneCourts = last ? this.zoneCourtsFor(Object.assign({}, last, { zones }), base.courtTypes) : AS.splitCourts(this.d, zones, courts, base.courtTypes);
    const next = this.buildAutoPreview(base);
    // 如果未完赛场次已经全排过、默认「仅排未安排」算出 0 场，自动切到「重排全部」方便调整；有排在别的日期的、只填了时间的不切，免得一点确定就把手动填的改了
    const finalState = !next.preview.count && next.preview.kept && !next.preview.keep && !next.preview.overflow
      ? this.buildAutoPreview(Object.assign({}, base, { overwrite: true }))
      : next;
    this.setData({ autoSlot: finalState });
  },
  whenOf() { return `${this.d.date || ''} ${this.d.startTime || ''}`; },
  autoSlotCancel() { this.setData({ autoSlot: null }); },
  noop() {},
  // 场地类型变了，各分区用哪些场地：还是默认分法才跟着重新分；自己调过的不动，缺单打 / 双打场地时预览里会说明
  zoneCourtsFor(a, courtTypes) {
    const def = AS.splitCourts(this.d, a.zones, a.courts, a.courtTypes);
    const touched = a.zones.some((z) => String(a.zoneCourts[z.id] || '') !== String(def[z.id] || ''));
    return touched ? a.zoneCourts : AS.splitCourts(this.d, a.zones, a.courts, courtTypes);
  },
  autoSlotSet(patch) {
    const a = this.data.autoSlot; if (!a) return;
    const next = Object.assign({}, a, patch);
    if (patch.courts) {
      next.zoneCourts = AS.splitCourts(this.d, a.zones, patch.courts, next.courtTypes);
    } else if (patch.courtTypes) {
      next.zoneCourts = this.zoneCourtsFor(a, patch.courtTypes);
    }
    this.setData({ autoSlot: this.buildAutoPreview(next) });
  },
  autoSlotDate(e) { this.autoSlotSet({ date: e.detail.value }); },
  autoSlotTime(e) { this.autoSlotSet({ startTime: e.detail.value }); },
  autoSlotStep(e) {
    const stepMins = Number(e.currentTarget.dataset.m);
    if (stepMins) this.autoSlotSet({ stepMins });
  },
  autoSlotGap(e) {
    const gapMins = Number(e.currentTarget.dataset.g);
    if (Number.isFinite(gapMins) && gapMins >= 0) this.autoSlotSet({ gapMins });
  },
  autoSlotCourtType(e) {
    const a = this.data.autoSlot, c = e.currentTarget.dataset.c;
    if (!a || !c) return;
    const cur = (a.courtTypes && a.courtTypes[c]) || '';
    const nxt = cur === '' ? 's' : cur === 's' ? 'd' : '';
    const courtTypes = Object.assign({}, a.courtTypes || {});
    if (nxt) courtTypes[c] = nxt; else delete courtTypes[c];
    this.autoSlotSet({ courtTypes });
  },
  autoSlotNoB2B(e) { this.autoSlotSet({ strictNoBackToBack: e.currentTarget.dataset.v !== '0' }); },
  autoSlotCourt(e) {
    const a = this.data.autoSlot, c = e.currentTarget.dataset.c;
    if (!a || !c) return;
    if (a.courts.includes(c) && a.courts.length <= 1) { wx.showToast({ title: '至少保留 1 片场地', icon: 'none' }); return; }
    this.autoSlotSet({ courts: AS.COURT_OPTS.filter((x) => (x === c) !== a.courts.includes(x)) });
  },
  // 连续选：从几号到几号一次选好
  autoSlotRange(e) {
    const v = (e.detail.value || []).map(Number), lo = Math.min(v[0], v[1]), hi = Math.max(v[0], v[1]);
    if (lo >= 0) this.autoSlotSet({ courts: AS.COURT_OPTS.slice(lo, hi + 1) });
  },
  autoSlotMore() { this.autoSlotSet({ allCourts: true }); },
  autoSlotLayout(e) { this.autoSlotSet({ layout: e.currentTarget.dataset.v === 'zone' ? 'zone' : 'mix' }); },
  autoSlotZone(e) {
    const a = this.data.autoSlot, { z, c } = e.currentTarget.dataset;
    if (!a || !z || !c) return;
    const own = a.zoneCourts[z] || [];
    if (own.includes(c) && own.length <= 1) { wx.showToast({ title: '至少保留 1 片场地', icon: 'none' }); return; }
    this.autoSlotSet({ zoneCourts: Object.assign({}, a.zoneCourts, { [z]: a.courts.filter((x) => (x === c) !== own.includes(x)) }) });
  },
  autoSlotMode(e) { this.autoSlotSet({ overwrite: e.currentTarget.dataset.v === '1' }); },
  autoSlotApply() {
    const a = this.data.autoSlot;
    if (!a || this.data.busy) return undefined;
    return this.once('slotLock', async () => {
      const res = AS.autoSchedule(this.d, this.data.matches, this.uidOf, a);
      if (!res.count) { wx.showToast({ title: res.overflow ? '排不进去，请调整时间或场地' : '没有需要安排的场次', icon: 'none' }); return; }
      const clearCnt = Object.keys(res.clearSlots || {}).length;
      if (res.overflow > 0) {
        const go = await new Promise((done) => wx.showModal({
          title: `还有 ${res.overflow} 场未排入`,
          content: `${this.overflowText(res)}${clearCnt ? '，其原有安排会被清空以避免撞场' : ''}。确认先保存已排好的 ${res.count} 场吗？`,
          cancelText: '返回修改',
          confirmText: '继续排场',
          success: (r) => done(!!r.confirm),
          fail: () => done(false),
        }));
        if (!go) return;
      }
      const payload = Object.assign({}, res.clearSlots || {}, res.slots);
      this.setData({ busy: true });
      try {
        const cfg = { stepMins: a.stepMins, gapMins: a.gapMins || 0, courtTypes: AS.normalizeCourtTypes(a.courts, a.courtTypes), strictNoBackToBack: a.strictNoBackToBack !== false };
        const r = await db.setFixtureSlots(this.id, payload, this.d.drawVersion || 0, cfg);
        const slots = Object.assign({}, this.d.slots || {});
        const saved = r.slots || payload;
        Object.keys(saved).forEach((k) => {
          const v = saved[k];
          if (v) slots[k] = v; else delete slots[k];
        });
        this.d = Object.assign({}, this.d, { slots }, r.cfg ? { slotCfg: r.cfg } : {});
        this.autoLast = {
          ver: this.d.drawVersion || 0,
          when: this.whenOf(),
          cfg: {
            date: a.date, startTime: a.startTime, stepMins: a.stepMins, gapMins: a.gapMins || 0,
            courts: a.courts, courtTypes: a.courtTypes || {}, strictNoBackToBack: a.strictNoBackToBack !== false,
            layout: a.layout, zoneCourts: a.zoneCourts,
          },
        };
        this.setData({ autoSlot: null, courtDay: a.date || this.data.courtDay });
        this.renderSchedule();
        // 排好之后直接切到「场地」网格，方便发起人一览全场
        if (this.data.plan && this.data.plan.count) this.setData({ tab: 'courts', tabSeg: 'courts' });
        wx.showToast({ title: `已排好 ${res.count} 场比赛`, icon: 'none' });
      } catch (e) { wx.showModal({ title: '排场失败', content: e.message || '请稍后再试', showCancel: false }); }
      finally { this.setData({ busy: false }); }
    });
  },

  setTab(e) {
    const v = e.currentTarget.dataset.v;
    segSwitch(this, { tabSeg: v }, () => this.setData({ tab: v }));
  },
  // 场地：活动跨几天时切换日期
  setCourtDay(e) {
    const day = e.currentTarget.dataset.d;
    if (day === this.data.courtDay) return;
    this.setData({ courtDay: day });
    this.renderSchedule();
  },
  toggleMine() { this.setData({ onlyMine: !this.data.onlyMine }); this.renderSchedule(); },
  setSchFilter(e) {
    const v = e.currentTarget.dataset.v === 'wd' ? 'wd' : 'all';
    segSwitch(this, { schSeg: v }, () => this.setData({ schFilter: v }));
  },
  // 退赛／弃权里的场次：能打开的（有对阵的）进录分页查看；成绩取消的场次没有可看的比分
  tapWd(e) {
    const r = (this.data.wdView.rows || []).find((x) => x.key === e.currentTarget.dataset.key);
    if (!r) return;
    if (!r.ready) { wx.showToast({ title: '这场因退赛已取消，没有比分', icon: 'none' }); return; }
    this.openMatch(r.key, true);
  },

  // 点签表 / 积分榜 / 赛程里的某一场 → 录分页（已录的可以查看或修改）
  onOpen(e) {
    const key = e.detail.key;
    // 遭遇赛：对阵表里点的是一次对抗，跳到「场次」里这次对抗的单打、双打
    if (this.d && E.isTeam(this.d) && !E.isSubKey(key)) {
      this.focusKey = key + 's';
      this.setData({ tab: 'schedule', tabSeg: 'schedule', schFilter: 'all', schSeg: 'all', onlyMine: false });
      this.renderSchedule();
      return;
    }
    this.openMatch(key, e.detail.ready);
  },
  tapItem(e) {
    const x = this.items.find((i) => i.key === e.currentTarget.dataset.key);
    if (E.lineupPending(x)) { wx.showToast({ title: '这次对抗的阵容还没公布', icon: 'none' }); return; }
    if (x) this.openMatch(x.key, x.ready);
  },
  openMatch(key, ready) {
    if (!ready) { wx.showToast({ title: '对手还没确定，等上一轮打完', icon: 'none' }); return; }
    wx.navigateTo({ url: `/pkg-manage/score/score?drawId=${this.id}&key=${key}` });
  },

  // 提前结束活动（发起人或管理员）：下雨、时间到了或中途商议不打了，可直接结束；已录比分完整保留，可随时恢复
  closeDraw() {
    if (!this.data.canClose || this.data.closeBusy) return undefined;
    return this.once('closeLock', async () => {
      const reason = await pick.reason('close', '结束原因');
      if (!reason) return;
      const pinned = !!(this.d && this.d.pinnedAt);
      const go = await new Promise((done) => wx.showModal({
        title: '提前结束这个活动？',
        content: `原因：${reason}\n\n已录入的比分和战绩会完整保留，未打场次标记为未进行、不再出现在「我的下一场」${pinned ? '，并自动取消置顶' : ''}。之后如需继续可以随时恢复。`,
        confirmText: '确认结束',
        success: (x) => done(!!x.confirm),
        fail: () => done(false),
      }));
      if (!go) return;
      this.setData({ closeBusy: true });
      try {
        await db.closeDraw(this.id, true, reason);
        wx.showToast({ title: '活动已结束', icon: 'success' });
        await this.load();
      } catch (e) {
        wx.showModal({ title: '结束失败', content: e.message || '请稍后再试', showCancel: false });
      } finally { this.setData({ closeBusy: false }); }
    });
  },

  reopenDraw() {
    if (!this.data.canReopen || this.data.closeBusy) return undefined;
    return this.once('closeLock', async () => {
      const go = await new Promise((done) => wx.showModal({
        title: '恢复这个活动？',
        content: '恢复后活动回到原来的状态，未打场次可以继续录分或报名。',
        confirmText: '恢复活动',
        success: (x) => done(!!x.confirm),
        fail: () => done(false),
      }));
      if (!go) return;
      this.setData({ closeBusy: true });
      try {
        await db.closeDraw(this.id, false);
        wx.showToast({ title: '活动已恢复', icon: 'success' });
        await this.load();
      } catch (e) {
        wx.showModal({ title: '恢复失败', content: e.message || '请稍后再试', showCancel: false });
      } finally { this.setData({ closeBusy: false }); }
    });
  },

  // 删除活动（仅管理员，原因必选、留档；旧活动的非管理员发起人也不能绕过）
  remove() {
    if (!this.data.canEdit || this.removing) return undefined;
    return this.once('removeLock', async () => {
      const cup = C.drawCupOf(this.d) ? '结算过的 LULU 积分也会从榜上去掉。' : '';
      const go = await new Promise((done) => wx.showModal({
        title: this.data.isOwner ? '删除这个活动？' : '删除这个活动（管理员）',
        content: this.data.isOwner
          ? `删除后所有人都看不到这个活动了，已录的比分不再算进战绩，${cup ? '结算过的 LULU 积分从榜上去掉，' : ''}未处理的申请会作废。下一步选择删除原因，会留档。`
          : `已录的比分不再算进战绩。${cup}下一步选择删除原因，会留档。`,
        confirmText: '继续',
        confirmColor: '#e5484d',
        success: (x) => done(!!x.confirm),
        fail: () => done(false),
      }));
      if (!go) return;
      const reason = await pick.reason('drop', '删除原因');
      if (!reason) return;
      await this.removeNow(reason);
    });
  },

  // 置顶 / 取消置顶（管理员，2026-11-24 用户要求）：活动列表里排在最前面
  togglePin() {
    if (!this.data.canEdit || this.data.pinBusy) return undefined;
    return this.once('pinLock', async () => {
      const pinned = !this.data.draw.pinnedAt;
      if (!pinned) { // 已置顶：确认后再取消，免得误点
        const go = await new Promise((done) => wx.showModal({ title: '取消置顶？', content: '取消后这个活动回到活动列表原来的位置', confirmText: '取消置顶', cancelText: '保留', success: (x) => done(!!x.confirm), fail: () => done(false) }));
        if (!go) return;
      }
      this.setData({ pinBusy: true });
      try {
        await db.pinDraw(this.id, pinned);
        this.d = Object.assign({}, this.d, { pinnedAt: pinned ? Date.now() : 0 });
        this.setData({ 'draw.pinnedAt': pinned ? Date.now() : 0 });
        wx.showToast({ title: pinned ? '已置顶' : '已取消置顶', icon: 'none' });
      } catch (e) {
        wx.showModal({ title: pinned ? '置顶失败' : '取消置顶失败', content: e.message || '请稍后再试', showCancel: false });
      } finally {
        this.setData({ pinBusy: false });
      }
    });
  },

  // 删除时显示「正在删除」，删完返回上一页（分享直达无上一页时回活动首页）
  async removeNow(reason) {
    if (this.removing) return;
    this.removing = true;
    wx.showLoading({ title: '正在删除', mask: true });
    try {
      await db.removeDraw(this.id, reason, E.titleOf(this.d));
      wx.hideLoading();
      wx.showToast({ title: '已删除' });
      wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/draw/draw' }) });
    } catch (e) {
      wx.hideLoading();
      wx.showModal({ title: '删除失败', content: e.message || '请稍后再试', showCancel: false });
    } finally { this.removing = false; }
  },

  goHome() { wx.switchTab({ url: '/pages/draw/draw' }); },

  /* ---------- 分享封面 ---------- */
  // 只记下封面要画的内容（日期、人数），点分享时才画（2026-12-06：原来进页面 0.8 秒后就在后台画，
  //   安卓上画图、压成 JPG 要占一阵，正好赶上刚开始往上滑，会卡一下；苹果没事）。内容没变就用上次画好的
  makeCover() {
    const info = Card.cardInfo(this.d, this.shareCounts);
    const key = JSON.stringify(info);
    if (key === this.coverKey) return;
    this.coverKey = key;
    this.coverInfo = info;
    this.cover = '';
    this.coverJob = null; // 上一份内容还在画的话照样画完，新的排在它后面（见 drawCover）
  },
  // 分享时画封面：同一份内容只画一次；画不出来这次用固定封面，下次分享再画。
  //   只有一块画布：每次都排在上一次后面画（coverChain），不会两次同时在一块画布上画、导出串了内容
  drawCover() {
    if (this.coverJob) return this.coverJob;
    const key = this.coverKey, info = this.coverInfo;
    const job = (this.coverChain || Promise.resolve())
      .then(() => this.shareCanvas())
      .then((cv) => Card.render(cv, info))
      .then((path) => { if (key === this.coverKey) this.cover = path; })
      .catch((e) => {
        console.warn('[分享封面] 生成失败，这次用固定封面', e);
        if (this.coverJob === job) this.coverJob = null; // 失败不留着：下次分享重画
      });
    this.coverJob = job;
    this.coverChain = job;
    return job;
  },
  // 画布平时不放在页面上（安卓上一块画布也要单独占一层），要画时才放上去
  shareCanvas() {
    if (this.cv) return Promise.resolve(this.cv);
    return new Promise((ok, bad) => {
      const query = () => wx.createSelectorQuery().in(this).select('#share-cv').fields({ node: true }).exec((r) => {
        const node = r && r[0] && r[0].node;
        if (!node) return bad(new Error('取不到画布'));
        this.cv = node;
        ok(node);
      });
      if (this.data.cvOn) query(); else this.setData({ cvOn: true }, query);
    });
  },

  onShareAppMessage() {
    const d = this.data.draw;
    const t = d ? E.titleOf(d) : '网球'; // 旧活动没有名称时和页面上一样写「网球活动」
    const base = {
      title: this.data.signing ? `${t} 开始报名啦，点击报名` : `${t} · 对阵和场次`,
      path: `/pages/draw-view/draw-view?id=${this.id}`,
      imageUrl: this.cover || Card.FALLBACK,
    };
    if (this.cover || !this.coverInfo) return base;
    // 还没画：现画，微信最多等 3 秒，超时或画不出来用固定封面
    return Object.assign({}, base, { promise: this.drawCover().then(() => Object.assign({}, base, { imageUrl: this.cover || Card.FALLBACK })) });
  },
});
