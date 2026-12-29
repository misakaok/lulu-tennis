// 新建活动：先定好赛制（单双打、局制、金球、盘数、淘汰 / 小组），再开放报名或直接选人抽签
const D = require('../../utils/draw');
const S = require('../../utils/stats');
const E = require('../../utils/event');
const R = require('../../utils/rating');
const db = require('../../utils/db');
const ID = require('../../utils/ident');
const PL = require('../utils/places');
const TPL = require('../utils/templates');
const C = require('../../utils/cup');
const SP = require('../../utils/sign-picks');
const cloud = require('../../utils/cloud');
const nav = require('../../utils/nav');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const SIZES = [8, 12, 16, 24, 32];
const GROUPS = [1, 2, 3, 4, 6, 8]; // 1 组 = 全员单循环（所有人在一组里互相打一场）
// 报名上限（单打、红蓝对抗按人，双打和遭遇赛按队）；双打多一个「2 队」= 4 人，凑一场双打用；遭遇赛三人一队（3 队一组 × 4 组 = 12 队）
const LIMITS = { single: [0, 6, 8, 12, 16, 24, 32], double: [0, 2, 6, 8, 12, 16, 24, 32], team: [0, 3, 4, 6, 8, 9, 12, 16], redblue: [0, 4, 6, 8, 10, 12, 16, 20, 24] };
const limitsOf = (type, mode) => LIMITS[mode === 'redblue' ? mode : type] || LIMITS.single;
const TIER_OPTS = E.TIERS.map((t) => ({ v: t, t: E.tierText(t) }));
const POOL_TIER_OPTS = E.POOL_TIERS.map((t) => ({ v: t, t: t + ' 档' }));
const CFG_KEY = 'last_event_rules';
const DEF_RULE = { setGames: 4, noAd: true, bestOf: 1 };
// 已生成对阵、未开打前（editingMatchups）允许改动的对阵结构设置（其余如活动形式、单双打、计分规则保持锁定）
const LAYOUT_KEYS = ['size', 'groupCount', 'advance', 'fillByes'];

// 地点名称没通过内容检测：活动照常创建，只保存了地图位置（提示会带到下一页）
const PLACE_DROPPED = { title: '已创建。地点名称没通过安全检测，只保存了地图位置', icon: 'none', duration: 2500 };

Page({
  data: {
    canPublish: false, authError: '', denied: false, title: '', mode: 'bracket', size: 8, groupCount: 4, entry: 'signup',
    type: 'single', pairing: 'fixed', advance: 2, fillByes: false, canFill: false, byRound: false, koInfo: '',
    category: '', limit: 0, limits: LIMITS.single, waitInfo: '',
    rules: { group: DEF_RULE, ko: DEF_RULE, rounds: {} }, koRoundList: [],
    sizes: SIZES, groupOpts: GROUPS,
    chips: [], seedChips: [], seedList: [], teamList: [],
    tierOn: false, isTeamPool: false, tierList: [], tierSum: '', tierOpts: TIER_OPTS, poolPlan: '', poolErr: '', swapPick: '', // 随机搭档按 2.5～4.0 分档；遭遇赛按 ABC 三档选手池组队
    info: '', seedInfo: '', canDraw: false, preview: null, manualOpts: [], manualIndexes: [], manualLabels: [], saving: false,
    manualOnly: false, editingMatchups: false,
    pre: [], preSheet: null, // 开放报名时先加入的球友：[{ key, ids, who, playerId, partnerId, text, names }]；preSheet 是选人弹层
    recentPlaces: [], lastCopy: null, tplSaved: [], tplBuiltins: [], tplMax: TPL.MAX_TEMPLATES, tplOpen: false, formInit: null, heroTop: '', heroSub: '',
    cupOn: false, cupKind: 'weekly', cupKinds: C.KINDS, cupFloor: false, cupPointGroup: 'open', cupPointGroups: C.POINT_GROUPS, cupErr: '', cupNote: '', cupText: '',
    fromSignup: false, // 从「报名」进来：用报名名单抽签，赛制已锁定
    editingSettings: false, settingsLoading: false, fixedRb: false,
    rb: null, rbSheet: null, boutTimes: E.BOUT_TIMES, // 红蓝对抗：分队和场次；rbSheet 是「加一场 / 改一场」弹层
  },

  goHome() { wx.reLaunch({ url: '/pages/draw/draw' }); },

  async onLoad(options) {
    if (wx.hideShareMenu) wx.hideShareMenu({ fail() {} });
    const editingSettings = !!(options && options.id && options.settings === '1');
    // 每次打开都实时校验身份；本机记得是管理员（24 小时内确认过）就先显示表单、校验在后台跑，不通过再收起（提交仍由云端校验）
    const M = require('../../utils/member');
    const DENIED = '这个页面仅限管理员使用';
    const check = M.status().then((m) => (m.status === 'active' && m.isAdmin ? '' : DENIED), () => '身份校验失败，请返回后重试');
    const lock = (err) => { if (err) this.setData({ canPublish: false, authError: err, denied: err === DENIED }); return !!err; };
    if (M.knownActive() && M.isAdminLocal()) check.then(lock);
    else if (lock(await check)) return;
    this.setData({ canPublish: true, authError: '' });
    const d = new Date();
    this.date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    this.selected = []; // 选中的球员（双打按顺序两两组队）
    this.seeds = [];    // 种子（参赛单位：单打是名字，双打是「张三 / 李四」）
    this.players = [];
    this.tiers = {};      // 随机搭档分档：{ 名字: 2.5 | 3 | 3.5 | 4 }，没分的按水平分算
    this.poolTiers = {};  // 遭遇赛选手池分档：{ 名字: 'A' | 'B' | 'C' }，没分的继承 draw.poolTiers 或按水平算
    this.drawPoolTiers = {};
    this.rbSides = { red: [], blue: [] }; // 红蓝对抗的分队和场次（[{ key（改旧对阵时才有）, a, b }]）
    this.rbBouts = []; this.rbKind = 'double'; this.rbTimes = 2; // 全双打 / 全单打 / 单双混合，每人打几场
    this.rbSideSet = false; this.rbBoutSet = false; // 手动动过分队 / 场次：之后名单变了不再整个重排
    if (editingSettings) {
      this.drawId = options.id;
      this.setData({ editingSettings: true, settingsLoading: true });
      await this.loadSettings();
      return;
    }
    this.setPlayers(db.cachedPlayersFull());
    let last = {};
    try { last = wx.getStorageSync(CFG_KEY) || {}; } catch (e) {}
    // 记住上次的赛制设置（含分阶段 / 分轮次规则）
    const st = E.stageRules(last);
    const lastType = E.cfgOf(last).type;
    this.setData({ type: lastType, pairing: lastType === 'double' && last.pairing === 'random' ? 'random' : 'fixed', limits: limitsOf(lastType), rules: st, byRound: Object.keys(st.rounds).length > 0 });
    if (options && options.id) {
      this.drawId = options.id;
      this.setData({ fromSignup: true, entry: 'pick', manualOnly: options.manual === '1' });
      wx.setNavigationBarTitle({ title: '截止报名 · 生成对阵' });
      this.loadSignups();
    } else {
      this.setData({ title: `${d.getMonth() + 1}月${d.getDate()}日 内部赛` }); // 默认填好当天的名称，可以改
      this.loadTemplates();
      this.loadPlayers();
      this.loadRecentPlaces();
      this.loadFree();
      cloud.cached('listMembers').catch(() => {}); // 预读成员列表（内存里 60 秒）：点「先加入的球友」时选人弹层马上出来
    }
    this.refresh();
  },

  // 修改活动规则：先用活动详情刚读到的活动（内存里 60 秒，db.peekDrawDetail）填好（2026-11-24 用户嫌打开慢），
  //   云端读完内容没变就不动（免得冲掉正在改的），变了再重填。保存时云端照样核对 settingsVersion
  async loadSettings() {
    const pre = db.peekDrawDetail(this.drawId);
    if (pre && pre.draw && pre.draw.status === 'signup') { try { this.applySettings(pre.draw); } catch (e) { this.settingsSig = ''; } }
    try {
      const d = await db.getDraw(this.drawId);
      if (d.status !== 'signup') throw new Error('对阵生成后不能修改活动规则');
      this.applySettings(d);
    } catch (e) {
      this.setData({ canPublish: false, settingsLoading: false, authError: e.message || '读取活动失败' });
    }
  },
  applySettings(d) {
    const { type } = E.cfgOf(d);
    const rules = E.stageRules(d), cup = C.drawCupOf(d);
    const view = {
      title: d.title, mode: d.mode, size: d.size || 8, groupCount: d.groupCount || 4, advance: d.advance === 1 ? 1 : 2, fillByes: d.fillByes === true,
      type, pairing: E.isRandomPair(d) ? 'random' : 'fixed', category: E.categoryOf(d), rules, byRound: Object.keys(rules.rounds).length > 0,
      limit: d.limit || 0, limits: limitsOf(type, d.mode), fixedRb: E.isRedblue(d),
      cupOn: !!cup, cupKind: cup ? cup.kind : 'weekly', cupFloor: !!(cup && cup.floorOnly), cupText: C.drawCupText(d),
    };
    const sig = JSON.stringify([d.settingsVersion || 0, view]);
    if (sig === this.settingsSig) return;
    this.settingsSig = sig;
    this.settingsVersion = d.settingsVersion || 0;
    wx.setNavigationBarTitle({ title: '修改活动规则' });
    this.setData(view);
    this.refresh();
    this.setData({ settingsLoading: false });
  },

  setPlayers(full) {
    this.fullPlayers = full || []; // levelOf 用：不在排序比较里反复读本机存储
    this.nameUid = Object.assign(this.nameUid || {}, ID.uidByName(full));
    // 已不是正式成员的不列出（本机旧缓存先画过的也去掉）；报名名单里的、已经选上的照常保留
    const gone = {};
    full.forEach((p) => { if (p.left) gone[p.name] = 1; });
    const keep = (n) => !gone[n] || (this.signUid && this.signUid[n] !== undefined) || this.selected.indexOf(n) >= 0;
    const names = full.filter((p) => !p.left).map((p) => p.name);
    this.players.forEach((n) => { if (names.indexOf(n) < 0 && keep(n)) names.push(n); });
    this.players = names;
  },

  // 最近使用的地点 + 最近一次活动（用于「复刻上次活动」一键复用设置，不带 LULU 积分和旧日期）
  pickLastDraw(list) {
    const arr = (list || []).filter((d) => d && !d.deleted && E.MODES[d.mode]); // 已经删掉的赛制不能复用
    if (!arr.length) return null;
    const latest = arr.slice().sort((a, b) => E.tsOf(b) - E.tsOf(a) || String(b.date || '').localeCompare(String(a.date || '')))[0];
    this.lastDrawRaw = latest;
    const cfg = E.cfgOf(latest);
    const modeLabel = E.MODES[latest.mode] || '活动';
    return {
      title: latest.title || '上次活动',
      meta: [modeLabel, E.typeText(latest), E.ruleText(cfg)].filter(Boolean).join(' · '),
    };
  },
  loadRecentPlaces() {
    const c = db.firstDraws ? db.firstDraws() : db.cachedDraws ? db.cachedDraws() : []; // 这次启动读到过就用内存里的（只读）
    this.setData({ recentPlaces: PL.recentPlaces(c), lastCopy: this.pickLastDraw(c) });
    if (!db.drawsShared) return Promise.resolve();
    return db.drawsShared().then((list) => {
      this.setData({ recentPlaces: PL.recentPlaces(list), lastCopy: this.pickLastDraw(list) });
    }).catch(() => {});
  },
  copyLastDraw() {
    const d = this.lastDrawRaw;
    if (!d || this.data.fromSignup || this.data.editingSettings) return;
    const type = E.cfgOf(d).type;
    const pairing = E.isRandomPair(d) ? 'random' : 'fixed';
    const groupCount = GROUPS.indexOf(d.groupCount) >= 0 ? d.groupCount : 4;
    const advance = d.mode === 'groups_ko' && groupCount === 1 ? 2 : (d.advance === 1 ? 1 : 2);
    const rules = E.stageRules(d);
    const limits = limitsOf(type, d.mode);
    const limit = limits.indexOf(d.limit || 0) >= 0 ? (d.limit || 0) : 0;
    const formInit = {
      date: this.date,
      startTime: d.startTime || '',
      venue: d.venue || '',
      location: E.locationOf(d.location),
      place: d.location ? E.placeOf(d.place) : null,
      level: E.levelRangeOf(d.level),
    };
    this.seeds = [];
    this.tierDirty = (type === 'team' || (type === 'double' && pairing === 'random')) && this.selected.length > 0;
    this.setData({
      mode: d.mode,
      size: SIZES.indexOf(d.size) >= 0 ? d.size : 8,
      groupCount,
      advance,
      fillByes: d.fillByes === true,
      type, pairing,
      category: type !== 'double' && E.categoryOf(d) === 'mixed' ? '' : E.categoryOf(d),
      limit: d.mode === 'bracket' ? 0 : limit,
      limits,
      rules,
      byRound: Object.keys(rules.rounds || {}).length > 0,
      cupOn: false, cupFloor: false, // 积分默认不计，不沿用上次的积分设置
      preview: null, manualOpts: [], manualIndexes: [],
      formInit,
    });
    this.rbSync();
    this.refresh();
    wx.showToast({ title: '已复用上次活动设置，日期保持今天', icon: 'none' });
  },

  // 常用活动模板库（最多 5 套自定义模板 + 3 套常用预设）：建活动一步套用，日期始终保持今天
  loadTemplates() {
    const all = TPL.listTemplates();
    this.setData({ tplSaved: all.saved, tplBuiltins: all.builtins, tplMax: all.max });
  },
  toggleTplPanel() { this.setData({ tplOpen: !this.data.tplOpen }); },
  saveCurrentAsTemplate() {
    if (this.data.fromSignup || this.data.editingSettings) return;
    const i = this.info || {};
    const d = this.data;
    const res = TPL.saveTemplate({
      title: d.title,
      mode: d.mode,
      size: d.size,
      groupCount: d.groupCount,
      advance: d.advance,
      fillByes: d.fillByes,
      type: d.type,
      pairing: d.pairing,
      category: d.category,
      limit: d.limit,
      rules: d.rules,
      startTime: i.startTime || '',
      venue: i.venue || '',
      location: i.location || null,
      place: i.place || null,
      level: i.level || null,
      cupOn: d.cupOn,
      cupKind: d.cupKind,
      cupFloor: d.cupFloor,
      cupPointGroup: d.cupPointGroup,
    });
    if (!res.ok) { wx.showToast({ title: res.msg || '保存失败', icon: 'none' }); return; }
    this.setData({ tplSaved: res.all.saved, tplBuiltins: res.all.builtins, tplOpen: true });
    wx.showToast({ title: res.updated ? `已更新模板「${res.rec.name}」` : `已保存模板「${res.rec.name}」`, icon: 'none' });
  },
  applyTemplate(e) {
    if (this.data.fromSignup || this.data.editingSettings) return;
    const id = e.currentTarget.dataset.id;
    const list = (this.data.tplSaved || []).concat(this.data.tplBuiltins || []);
    const t = list.find((x) => x.id === id);
    if (!t) return;
    const type = t.mode !== 'redblue' && (t.type === 'double' || t.type === 'team') ? t.type : 'single';
    const pairing = type === 'double' && t.pairing === 'random' ? 'random' : 'fixed';
    const groupCount = GROUPS.indexOf(t.groupCount) >= 0 ? t.groupCount : 4;
    const advance = t.mode === 'groups_ko' && groupCount === 1 ? 2 : (t.advance === 1 ? 1 : 2);
    const rules = E.stageRules({ mode: t.mode, type, rules: t.rules });
    const limits = limitsOf(type, t.mode);
    const limit = limits.indexOf(t.limit || 0) >= 0 ? (t.limit || 0) : 0;
    const formInit = {
      date: this.date,
      startTime: t.startTime || '',
      venue: t.venue || '',
      location: E.locationOf(t.location),
      place: t.location ? E.placeOf(t.place) : null,
      level: E.levelRangeOf(t.level),
    };
    this.seeds = [];
    this.tierDirty = (type === 'team' || (type === 'double' && pairing === 'random')) && this.selected.length > 0;
    const patch = {
      mode: t.mode,
      size: SIZES.indexOf(t.size) >= 0 ? t.size : 8,
      groupCount,
      advance,
      fillByes: t.fillByes === true,
      type, pairing,
      category: type !== 'double' && t.category === 'mixed' ? '' : (t.category || ''),
      limit: t.mode === 'bracket' ? 0 : limit,
      limits,
      rules,
      byRound: Object.keys(rules.rounds || {}).length > 0,
      cupOn: !!t.cupOn && !C.drawCupError({ mode: t.mode, type }, t.cupKind, !!t.cupFloor),
      cupKind: C.kindText(t.cupKind) ? t.cupKind : 'weekly',
      cupFloor: !!t.cupFloor,
      cupPointGroup: C.pointGroupText(t.cupPointGroup) ? t.cupPointGroup : 'open',
      preview: null, manualOpts: [], manualIndexes: [],
      formInit,
      tplOpen: false,
    };
    if (t.title) patch.title = t.title;
    this.setData(patch);
    this.rbSync();
    this.refresh();
    wx.showToast({ title: `已套用「${t.name}」`, icon: 'none' });
  },
  deleteTemplate(e) {
    const { id, name } = e.currentTarget.dataset;
    if (!id) return;
    wx.showModal({
      title: '删除这个模板？',
      content: `将删除常用模板「${name || ''}」，不影响已创建的活动。`,
      confirmText: '删除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm) return;
        const all = TPL.removeTemplate(id);
        this.setData({ tplSaved: all.saved, tplBuiltins: all.builtins });
      },
    });
  },

  // 球员和比赛用共享版（和排行榜、活动详情同一个数组，不复制）；水平分用 R.ratingsOf 按数组引用只算一次。这一页只读它们
  sharedPlayers() { return (db.playersShared || db.fetchPlayersFull)(); },
  sharedMatches() { return (db.matchesShared || db.fetchMatches)(); },
  ratingsFor(matches, full) { return R.ratingsOf ? R.ratingsOf(matches, full) : R.computeRatings(matches, R.startLevelsFrom(full)); },
  async loadPlayers() {
    try {
      const [full, matches] = await Promise.all([this.sharedPlayers(), this.sharedMatches()]);
      this.setPlayers(full);
      this.ratings = this.ratingsFor(matches, full);
      this.refresh();
    } catch (e) { console.error(e); }
  },

  // 报名模式：读取活动设置和报名名单，默认全部参赛，按水平推荐种子。
  // 从活动详情点「截止报名，生成对阵」/「手动调整对阵」进来：先用活动详情刚读到的活动和报名（内存 60 秒，db.peekDrawDetail）
  // + 本机球员、战绩画出来（2026-11-25 用户嫌先闪一下上次的默认规则和空名单）；云端读完版本和名单都没变就不重画
  // （不冲掉已经调整的勾选、种子），变了才按最新的重画。生成时云端照样核对版本
  async loadSignups() {
    const pre = db.peekDrawDetail ? db.peekDrawDetail(this.drawId) : null;
    if (pre && pre.draw && pre.signups) {
      try {
        // 这次启动已经读到过就用内存里的共享数据（只读，水平分按引用缓存，和下面云端读完那次同一批），还没读到过才读本机缓存（2026-12-08 提速）
        const now = db.sharedNow ? db.sharedNow() : null;
        const m0 = (now ? now.official : db.cachedMatches && db.cachedMatches()) || [];
        const p0 = (now ? now.players : db.cachedPlayersFull && db.cachedPlayersFull()) || [];
        if (!this.blocked(pre.draw, m0)) {
          this.tierUnseeded = !this.data.editingMatchups && pre.draw.status === 'signup' && !p0.length;
          this.applySignups(pre.draw, pre.signups, p0, m0);
          this.signSig = this.sigOfSignups(pre.draw, pre.signups);
        }
      } catch (e) { this.signSig = ''; }
    }
    try {
      const [draw, signups, full, matches] = await Promise.all([
        db.getDraw(this.drawId), db.fetchSignups(this.drawId), this.sharedPlayers(), this.sharedMatches(),
      ]);
      if (this.blocked(draw, matches)) throw new Error('当前活动不能调整对阵');
      if (this.signSig && this.sigOfSignups(draw, signups) === this.signSig) {
        // 和先画的一样：换上最新的球员和水平分；冷启动首帧没拿到球员资料时重按真实水平分档一次
        this.setPlayers(full);
        this.ratings = this.ratingsFor(matches, full);
        const reseed = this.tierMode() && !this.data.editingMatchups && draw.status === 'signup' && this.tierUnseeded && !this.tierTouched && full.length > 0;
        this.tierUnseeded = false;
        this.rbSync();
        if (reseed) this.tierPair(true); else this.refresh();
        return;
      }
      this.tierUnseeded = false;
      this.applySignups(draw, signups, full, matches);
      this.signSig = this.sigOfSignups(draw, signups);
    } catch (e) {
      console.error(e);
      this.setData({ canPublish: false, authError: e.message || '读取报名名单失败' });
    }
  },
  // 已生成对阵的活动只有在没录分、没退赛时才能手动调整
  blocked(draw, matches) {
    return draw.status !== 'signup' && (!this.data.manualOnly || Object.keys(draw.results || {}).length ||
      (draw.withdrawals || []).length || (matches || []).some((m) => m.drawId === this.drawId));
  },
  // 名单签名：各版本号、状态、遭遇赛选手池调档 + 每条报名（谁、和谁、先后）
  poolTiersKey(pt) {
    return pt && typeof pt === 'object' ? Object.keys(pt).sort().map((k) => [k, pt[k]]) : null;
  },
  sigOfSignups(draw, signups) {
    return JSON.stringify([draw.status, draw.settingsVersion || 0, draw.rosterVersion || 0, draw.drawVersion || 0, draw.boutSeq || 0, draw.bouts || 0, this.poolTiersKey(draw && draw.poolTiers), (signups || []).map((s) => [s._id, s.name, s.partner || ''])]);
  },
  applySignups(draw, signups, full, matches) {
    this.setPlayers(full);
    this.ratings = this.ratingsFor(matches, full);
    const editingMatchups = draw.status !== 'signup';
    this.originalMatchups = editingMatchups ? draw : null;
    this.signUid = ID.drawUids(draw, signups);
    const prevPtSig = this.poolTiersSig || '';
    this.drawPoolTiers = E.isTeam(draw) && draw.poolTiers && typeof draw.poolTiers === 'object' ? Object.assign({}, draw.poolTiers) : {};
    const curPtSig = JSON.stringify(this.poolTiersKey(this.drawPoolTiers));
    this.poolTiersSig = curPtSig;
    const cfg = E.cfgOf(draw), st = E.stageRules(draw);
    this.settingsVersion = draw.settingsVersion || 0;
    this.rosterVersion = draw.rosterVersion || 0;
    this.drawVersion = draw.drawVersion || 0;
    this.boutSeq = draw.boutSeq || 0;
    // 双打：已经带搭档的先排，单人报名的排在后面按顺序两两配对
    const names = [];
    const push = (n) => { if (n && names.indexOf(n) < 0) names.push(n); };
    // 候补的不默认参赛：留在可选名单里，发起人想让谁上可以自己点
    const wait = E.waitingOf(signups, E.capacityOf(draw));
    const inList = signups.filter((s) => !wait[s._id]), waiting = signups.filter((s) => wait[s._id]);
    if (editingMatchups) {
      (draw.entrants || []).forEach((ent) => E.membersOf(draw, ent).forEach(push));
    } else if (cfg.type === 'double' && !E.soloSignup(draw)) {
      inList.filter((s) => s.partner).forEach((s) => { push(s.name); push(s.partner); });
      let solos = inList.filter((s) => !s.partner).map((s) => s.name);
      // 混双：没搭档的按「一男一女」交替排，按顺序两两配对时尽量凑成混双（性别读个人资料）
      if (E.categoryOf(draw) === 'mixed') {
        const gOf = require('../../utils/stats').genderFinder(full);
        const men = solos.filter((n) => gOf(n, this.signUid[n]) === '男'), women = solos.filter((n) => gOf(n, this.signUid[n]) === '女');
        const rest = solos.filter((n) => men.indexOf(n) < 0 && women.indexOf(n) < 0);
        const mixed = [];
        while (men.length && women.length) { mixed.push(men.shift()); mixed.push(women.shift()); }
        solos = mixed.concat(men, women, rest);
      }
      solos.forEach(push);
    } else inList.forEach((s) => { push(s.name); push(s.partner); }); // 每人单独报名的（红蓝对抗、随机搭档、遭遇赛）没有 partner
    names.forEach((n) => { if (this.players.indexOf(n) < 0) this.players.push(n); });
    waiting.forEach((s) => [s.name, s.partner].forEach((n) => { if (n && this.players.indexOf(n) < 0) this.players.push(n); }));
    const before = this.selected.slice(); // 按档配好的顺序：名单再读一次时沿用，不悄悄重新随机
    this.selected = names.slice();
    this.setData({
      category: E.categoryOf(draw), limit: draw.limit || 0, cupText: C.drawCupText(draw),
      waitInfo: !editingMatchups && waiting.length ? `有 ${waiting.length} 条候补报名没有选上` : '',
      editingMatchups,
      title: draw.title, mode: draw.mode, size: draw.size || 8, groupCount: draw.groupCount || 4, advance: draw.advance === 1 ? 1 : 2, fillByes: draw.fillByes === true,
      type: cfg.type, pairing: E.isRandomPair(draw) ? 'random' : 'fixed', limits: limitsOf(cfg.type, draw.mode), rules: st, byRound: Object.keys(st.rounds).length > 0,
    });
    if (this.isRb()) {
      if (editingMatchups) {
        this.rbSides = E.sidesOf(draw); this.rbBouts = E.boutsOf(draw);
        this.rbSideSet = true; this.rbBoutSet = true;
        wx.setNavigationBarTitle({ title: '重新分队 / 调整对阵' });
      } else this.rbSync();
      this.setData({ rbSheet: null });
      this.refresh();
    } else if (editingMatchups) {
      this.seeds = (draw.seeds || []).slice();
      wx.setNavigationBarTitle({ title: E.hasGroups(draw) ? '重新分组 / 调整对阵' : '调整对阵' });
      this.refresh();
      if (this.data.canDraw) this.doDraw(null, true);
    } else if (this.tierMode()) {
      // 随机搭档、遭遇赛：第一次打开先按水平分档配好一次，管理员可以调整分档后重新配。
      //   之后名单再读到（云端比先画的新）：配好的不动；名单变了（有人报名 / 取消）只把新来的排到后面、标成要重新配，不自动重新随机
      if (!this.tierPaired) { this.tierPaired = true; this.tierPair(true); }
      else {
        const same = before.length === names.length && names.every((n) => before.indexOf(n) >= 0);
        const ptChanged = this.isTeamMode() && prevPtSig && curPtSig !== prevPtSig;
        if (same && ptChanged && !this.tierTouched) { this.tierPair(true); return; }
        if (same) {
          this.selected = before;
          if (ptChanged) this.tierDirty = true;
        } else {
          this.selected = before.filter((n) => names.indexOf(n) >= 0).concat(names.filter((n) => before.indexOf(n) < 0));
          this.tierDirty = true;
        }
        this.setData({ preview: null });
        this.refresh();
      }
    } else {
      this.recommendSeeds(true);
    }
  },

  isDouble() { return this.data.type === 'double'; },
  isTeamMode() { return this.data.type === 'team'; },
  // 一队几人：单打 1、双打 2、遭遇赛 3（红蓝对抗参加的是个人，按 1 算）
  unitN() { return this.data.type === 'team' ? E.TEAM_SIZE : this.isDouble() ? 2 : 1; },
  // 按水平分档配对 / 组队：双打随机搭档、遭遇赛（选人或按报名名单生成对阵时）
  tierMode() { return this.data.type === 'team' || (this.isDouble() && this.data.pairing === 'random'); },
  tierOfName(name) { return this.tiers[name] || E.tierOf(this.levelOf(name)); },
  poolTierOfName(name) {
    const manual = E.normPoolTier((this.poolTiers || {})[name]);
    if (manual) return manual;
    const uid = this.uidOfName(name);
    const saved = uid && this.drawPoolTiers ? E.normPoolTier(this.drawPoolTiers[uid]) : '';
    return saved || E.poolTierOf(this.levelOf(name));
  },
  teamComboOfEnt(ent) {
    return E.teamComboOf(this.membersOf(ent).map((n) => this.poolTierOfName(n)));
  },
  // 是否严格校验并提交遭遇赛 ABC 选手池配比：新生成、原活动已带 poolTiers，或调整对阵时主动改过分档/重配/互换队员；
  // 未开打的老遭遇赛（无 poolTiers 且未动过分档）调整分组/对阵时放行，不误传 poolTiers
  strictPoolCombo() {
    return !this.data.editingMatchups || !!this.tierTouched || !!(this.originalMatchups && this.originalMatchups.poolTiers);
  },
  poolTiersMap(names) {
    const out = {};
    (names || []).forEach((n) => {
      const u = this.uidOfName(n);
      if (u && !/^\$|\./.test(u)) out[u] = this.poolTierOfName(n);
    });
    return out;
  },

  // 参赛单位和双打 / 遭遇赛队伍：按选的顺序每 2 人（遭遇赛 3 人）一队
  entrants() {
    const n = this.unitN();
    if (n === 1) { this.teams = null; return this.selected.slice(); }
    const out = [], teams = {};
    for (let i = 0; i + n <= this.selected.length; i += n) {
      const team = this.selected.slice(i, i + n);
      const label = E.teamLabel(team);
      teams[label] = team;
      out.push(label);
    }
    this.teams = teams;
    return out;
  },
  membersOf(ent) { return (this.teams && this.teams[ent]) || [ent]; },

  uidOfName(name) { return (this.signUid || {})[name] || (this.nameUid || {})[name] || ''; },
  ratingOfName(name) { return this.ratings ? R.ratingOf(this.ratings, name, this.fullPlayers || [], this.uidOfName(name)) : null; },
  levelOf(name) { return this.ratings ? R.levelOf(this.ratings, name, this.fullPlayers || [], this.uidOfName(name)) : R.DEFAULT_LEVEL; },
  levelTextOf(name) {
    if (!this.ratings) return '';
    const v = this.levelOf(name);
    return this.ratingOfName(name) ? R.fmt(v) : R.fmtTier(v);
  },
  levelOfEnt(ent) {
    const ms = this.membersOf(ent);
    return ms.reduce((s, n) => s + this.levelOf(n), 0) / ms.length;
  },

  isGroups() { return this.data.mode !== 'bracket' && !this.isRb(); }, // 小组赛、小组赛＋淘汰赛都要先分组
  isRb() { return this.data.mode === 'redblue'; },
  maxSeeds(n) {
    if (this.isRb()) return 0; // 红蓝对抗没有种子
    return D.maxSeeds(this.isGroups() ? 'groups' : 'bracket', this.isGroups() ? this.data.groupCount : this.data.size, n);
  },
  recSeeds(n) {
    if (this.isRb()) return 0;
    const base = this.isGroups() ? this.data.groupCount : D.nextPow2(this.data.size) / 4;
    if (this.isTeamMode() && this.isGroups() && !this.tierDirty) {
      const aCnt = this.entrants().filter((ent) => this.teamComboOfEnt(ent).hasA).length;
      if (aCnt > 0) return Math.min(this.maxSeeds(n), Math.max(base, aCnt));
    }
    return Math.min(this.maxSeeds(n), base);
  },
  // 种子的叫法：单打「N 位种子选手」，双打「N 支种子队伍」（只在种子设置相关的界面用「种子」）
  seedUnit() { return this.unitN() > 1 ? '支' : '位'; },
  seedName() { return this.unitN() > 1 ? '种子队伍' : '种子选手'; },

  // 按水平分推荐种子（遭遇赛优先把带 A 档的队伍排在最前面，分组时各组带 A 档队数自动均衡）
  recommendSeeds(silent) {
    const ents = this.entrants();
    const team = this.isTeamMode();
    const sorted = ents.slice().sort((a, b) => {
      if (team) {
        const ha = this.teamComboOfEnt(a).hasA ? 1 : 0, hb = this.teamComboOfEnt(b).hasA ? 1 : 0;
        if (ha !== hb) return hb - ha;
      }
      return this.levelOfEnt(b) - this.levelOfEnt(a);
    });
    this.seeds = sorted.slice(0, this.recSeeds(ents.length));
    this.setData({ preview: null });
    this.refresh();
    if (!silent) wx.showToast({ title: `已按水平推荐 ${this.seeds.length} ${this.seedUnit()}${this.seedName()}`, icon: 'none' });
  },

  // 顶部概要：形式 · 签数 / 组数 · 参加方式；日期 · 时间 · 单双打 · 组别
  setHero() {
    const { mode, size, groupCount, entry, type, pairing, category, fromSignup, limit } = this.data;
    const i = this.info || {};
    const top = [E.MODES[mode], mode === 'redblue' ? (limit && entry === 'signup' ? `限 ${limit} 人` : '') : mode === 'bracket' ? `${size} 签` : (groupCount === 1 ? '全员单循环' : `${groupCount} 组`), fromSignup ? '' : (entry === 'signup' ? '公开报名' : '邀请球友')];
    if (this.data.editingSettings && this.data.cupText) top.unshift(this.data.cupText);
    else if (this.data.cupOn && !fromSignup) top.unshift(C.drawCupText({ cup: { kind: this.data.cupKind, pointGroup: this.data.cupFloor ? 'open' : this.data.cupPointGroup, floorOnly: this.data.cupFloor } }));
    const cat = { m: '男子', f: '女子', mixed: '混双' }[category] || '';
    const sub = (fromSignup ? [] : [E.dayText(i.date) || '日期待定', i.startTime || '时间待定']).concat([E.typeText({ type, pairing, mode }), cat]);
    const heroTop = top.filter(Boolean).join(' · '), heroSub = sub.filter(Boolean).join(' · ');
    if (heroTop !== this.data.heroTop || heroSub !== this.data.heroSub) this.setData({ heroTop, heroSub });
  },
  refresh() {
    this.setHero();
    this.checkCup();
    const { mode, size, groupCount, entry } = this.data;
    const per = this.unitN(), dbl = per > 1;
    const ents = this.entrants();
    const n = ents.length, unit = dbl ? '队' : '人';
    const max = this.maxSeeds(n);
    this.seeds = this.seeds.filter((s) => ents.indexOf(s) >= 0).slice(0, max);
    const rest = dbl ? this.selected.length % per : 0;
    const odd = rest > 0;
    const tiered = this.tierMode() && (entry === 'pick' || this.data.fromSignup);
    const isTeamPool = tiered && this.isTeamMode();

    // 分档列表与 ABC 选手池配比校验
    let tierList = [], tierSum = '', poolPlan = '', poolErr = '';
    if (isTeamPool) {
      tierList = this.selected.map((name) => ({ name, level: this.levelTextOf(name), tier: this.poolTierOfName(name) }));
      const chk = E.teamPoolCheck(tierList);
      tierSum = E.POOL_TIERS.map((t) => `${t} 档 ${chk.counts[t]} 人`).join(' · ');
      if (tierList.length) {
        if (chk.ok) poolPlan = `可组：${chk.planText}`;
        else poolErr = chk.error;
      }
    } else if (tiered) {
      tierList = this.selected.map((name) => ({ name, level: this.levelTextOf(name), tier: this.tierOfName(name) }));
      const cnt = {};
      tierList.forEach((x) => { cnt[x.tier] = (cnt[x.tier] || 0) + 1; });
      tierSum = E.TIERS.slice().reverse().filter((t) => cnt[t]).map((t) => `${E.tierText(t)} 档 ${cnt[t]} 人`).join(' · ');
    }

    const lv = (x) => (this.ratings ? R.fmt(x) : '');
    const teamList = dbl && !(tiered && this.tierDirty)
      ? ents.map((t, i) => {
        if (!isTeamPool) return { no: i + 1, name: t, level: lv(this.levelOfEnt(t)) };
        const mems = this.membersOf(t).map((name) => ({ name, tier: this.poolTierOfName(name) }));
        const cb = E.teamComboOf(mems.map((m) => m.tier));
        return { no: i + 1, name: t, level: lv(this.levelOfEnt(t)), members: mems, combo: cb.combo, valid: cb.valid, hasA: cb.hasA };
      }).concat(odd ? [{ no: ents.length + 1, name: this.selected.slice(this.selected.length - rest).concat(Array(per - rest).fill('？')).join(' / '), level: '' }] : [])
      : [];
    const strictCombo = isTeamPool && this.strictPoolCombo();
    const badCombo = strictCombo && !this.tierDirty && !odd && teamList.some((t) => t.members && !t.valid);

    let info = '', ok = false;
    const rb = this.isRb() && (entry === 'pick' || this.data.fromSignup) ? this.rbView(ents) : null;
    // 公开报名不放提示（2026-12-05 用户要求去掉「创建后发给球友……」那张卡）
    if (entry === 'signup') ok = true;
    else if (rb) { ok = rb.ok; info = rb.info; }
    else if (odd) info = `已选 ${this.selected.length} 人，${per === 3 ? '遭遇赛' : '双打'}还差 ${per - rest} 人才能凑成一队`;
    else if (tiered && this.tierDirty) info = isTeamPool && poolErr ? poolErr : `分档或名单改了，请点「${per === 3 ? '按档随机组队' : '按档随机配对'}」`;
    else if (badCombo) info = '有队伍不符合 A+B+C、B+B+C 或 B+B+B 配比，请重新组队或互换队员';
    else if (mode === 'bracket') {
      const byes = D.nextPow2(size) - n;
      if (n < 2) info = dbl ? `最多 ${size} 队` : `最多 ${size} 人`;
      else if (n > size) info = `已有 ${n} ${unit}，超过 ${size} 个签位`;
      else { ok = true; info = `已有 ${n} / ${size} ${unit}` + (byes ? ` · 首轮 ${byes} 个轮空` + (this.seeds.length ? '（种子优先轮空）' : '') : ''); }
    } else if (n < groupCount * 2) info = `分 ${groupCount} 组至少需要 ${groupCount * 2} ${unit}，现在 ${n} ${unit}`;
    else {
      ok = true;
      const lo = Math.floor(n / groupCount), hi = Math.ceil(n / groupCount);
      info = groupCount === 1 ? `已有 ${n} ${unit} · 全员单循环，每${unit}打 ${n - 1} 场` : `已有 ${n} ${unit} · 分 ${groupCount} 组，每组 ${lo === hi ? lo : lo + '~' + hi} ${unit}`;
    }
    const su = this.seedUnit();
    const seedInfo = `建议选 ${this.recSeeds(n)} ${su}，最多 ${max} ${su}`;
    const chip = (ent) => ({
      name: ent, level: dbl ? lv(this.levelOfEnt(ent)) : this.levelTextOf(ent),
    });

    const flatPre = this.syncPre();
    const slot = this.freeSlot(), freeIds = (slot && this.freeWho && this.freeWho[slot.v]) || [];
    this.freeKey = slot ? slot.v : '';
    const keepSwap = this.data.swapPick && this.selected.indexOf(this.data.swapPick) >= 0 && isTeamPool && !this.tierDirty ? this.data.swapPick : '';
    this.setData(Object.assign({
      chips: SP.grouped(this.players.map((p) => {
        const i = this.selected.indexOf(p);
        return { name: p, free: freeIds.indexOf((this.nameUid || {})[p]) >= 0 ? SP.freeName(slot) : '', level: this.levelTextOf(p), on: i >= 0, team: dbl && i >= 0 && !(tiered && this.tierDirty) ? Math.floor(i / per) + 1 : 0 };
      })),
      tierOn: tiered, isTeamPool, tierOpts: isTeamPool ? POOL_TIER_OPTS : TIER_OPTS, tierList, tierSum, poolPlan, poolErr, swapPick: keepSwap,
      teamList, rb,
      seedChips: this.isRb() ? [] : ents.map((p) => Object.assign(chip(p), { seed: this.seeds.indexOf(p) + 1 })),
      seedList: this.seeds.map((p, i) => Object.assign(chip(p), { seed: i + 1 })),
      info, seedInfo, canDraw: ok && !(tiered && this.tierDirty) && !badCombo,
    }, flatPre ? { pre: flatPre } : {}, this.ruleView()));
  },

  // 当前设置组成的「草稿活动」，用来计算淘汰赛轮次和赛制一览
  draft() {
    const { mode, size, groupCount, advance, fillByes, type, rules, byRound } = this.data;
    return { mode, size, groupCount, advance, fillByes, type, rules: { group: rules.group, ko: rules.ko, rounds: byRound ? rules.rounds : {} } };
  },
  ruleView() {
    const d = this.draft(), st = E.stageRules(d);
    const ko = E.hasKo(d) ? E.koRounds(d) : [];
    const n = this.knownCount(), q = d.groupCount * d.advance, spare = E.koSpare(d), fill = E.koFill(d, n);
    const koInfo = d.mode !== 'groups_ko' ? ''
      : fill ? `${d.groupCount} 组 × ${d.advance} 人 + ${fill} 个最佳第 ${d.advance + 1} 名 = ${q + fill} 人进入淘汰赛（${E.koSize(d)} 签）`
      : `${d.groupCount} 组 × ${d.advance} 人 = ${q} 人进入淘汰赛（${E.koSize(d)} 签${spare ? `，${spare} 个轮空给排名靠前的小组第一` : ''}）`;
    return {
      koRoundList: ko.map((r) => ({ players: r.players, name: r.name, custom: !!st.rounds[r.players], rule: st.rounds[r.players] || st.ko, text: E.ruleText(st.ko) })),
      koInfo, canFill: E.canFillByes(d, n),
    };
  },
  // 已选好的参加人数（双打按队）：用来判断各组够不够人补空位；公开报名还不知道人数是 0
  knownCount() {
    if (this.data.entry === 'signup' && !this.data.fromSignup) return 0;
    try { return this.entrants().length; } catch (e) { return 0; }
  },
  // 首个阶段的规则也写在顶层（旧版本页面和战绩列表用）
  cfg() {
    const d = this.draft(), st = E.stageRules(d);
    return Object.assign({ type: this.data.type }, E.hasGroups(d) || E.isRedblue(d) ? st.group : st.ko);
  },
  saveCfg() {
    if (this.isRb()) return; // 红蓝对抗不分单双打，不记进「上次的设置」
    try { wx.setStorageSync(CFG_KEY, Object.assign(this.cfg(), { rules: this.draft().rules, pairing: this.data.pairing })); } catch (e) {}
  },
  changed(data) {
    if (this.data.fromSignup) {
      if (!this.data.editingMatchups) return; // 报名时就定好了，报名中改规则走「修改规则」页
      const allow = {};
      LAYOUT_KEYS.forEach((k) => { if (k in data) allow[k] = data[k]; });
      if (!Object.keys(allow).length) return;
      data = allow;
    }
    const next = Object.assign({}, this.data, data);
    // 小组赛＋淘汰赛只分 1 组时，只进第 1 名就没有淘汰赛了：固定前 2 名打决赛
    if (next.mode === 'groups_ko' && next.groupCount === 1 && next.advance !== 2) data = Object.assign({}, data, { advance: 2 });
    this.setData(Object.assign({ preview: null, manualOpts: [], manualIndexes: [], manualLabels: [] }, data));
    if (!this.data.editingSettings && !this.data.editingMatchups) this.saveCfg();
    this.refresh();
  },

  onTitle(e) { if (!this.data.fromSignup) this.setData({ title: e.detail.value }); },
  onInfo(e) {
    this.info = e.detail;
    const s = this.freeSlot(), k = s ? s.v : '';
    if (this.freeWho && k !== this.freeKey) this.refresh(); else this.setHero(); // 换了日期：名单里那天方便的跟着换
  },
  // 那天方便的球友（资料页「常打时间」）：挑人时单独分一组、排前面；从报名名单生成对阵时人已经定了，不分
  loadFree() { return cloud.cached('freeCounts').then((r) => { this.freeWho = r.who || null; if (this.freeWho) this.refresh(); }).catch(() => {}); }, // 旧版云函数没有
  freeSlot() { const i = this.info || {}; return this.data.fromSignup ? null : E.freeSlotOf(i.date || this.date, i.startTime, this.date); },

  inputTitle() {
    const title = this.data.title.trim();
    if (!title || title.length > E.TITLE_MAX) {
      wx.showToast({ title: title ? `比赛名称最多 ${E.TITLE_MAX} 个字` : '请填写比赛名称', icon: 'none' });
      return '';
    }
    return title;
  },

  // 时间地点
  infoFields() {
    const i = this.info || {};
    return { date: i.date || this.date, startTime: i.startTime || '', venue: E.courtOf(i.venue), location: E.locationOf(i.location), place: E.placeOf(i.place), level: E.levelRangeOf(i.level) };
  },
  // 建议水平（可选，只作参考）：表单里选的不合法时不提交
  levelOk() {
    const err = E.levelError((this.info || {}).level);
    if (err) wx.showToast({ title: err, icon: 'none' });
    return !err;
  },
  // LULU 积分：开启、切换类别都不改已选的活动形式、组数、晋级的人数和签数（2026-11-24 用户要求）；
  // 形式推不出名次（小组赛）时只提示，由管理员自己改成「小组赛＋淘汰赛」或「淘汰赛」，改好之前不能创建
  setCup(e) {
    const on = e.currentTarget.dataset.v === '1';
    if (on === this.data.cupOn) return;
    this.setData({ cupOn: on });
    this.refresh();
  },
  setCupKind(e) { this.setData({ cupKind: e.currentTarget.dataset.v }); this.refresh(); },
  // 积分方式：按名次 / 只记参加保底（2026-12-06：没按名次打的活动，打过球的人每人 2 分；小组赛也能计）
  setCupFloor(e) { this.setData({ cupFloor: e.currentTarget.dataset.v === '1' }); this.refresh(); },
  setCupPointGroup(e) {
    const group = C.pointGroupOf(this.data.cupKind, e.currentTarget.dataset.v);
    if (!group || this.data.fromSignup) return;
    this.setData({ cupPointGroup: group }); // 只影响积分：已经排好的对阵不清掉
    this.refresh();
  },
  checkCup() {
    const { cupOn, cupKind } = this.data;
    const cupErr = cupOn ? C.drawCupError(this.data, cupKind, !!this.data.cupFloor) : '';
    const cupNote = cupOn ? C.drawCupNote(cupKind, !!this.data.cupFloor) : '';
    if (cupErr !== this.data.cupErr || cupNote !== this.data.cupNote) this.setData({ cupErr, cupNote });
  },
  cupOk() {
    if (this.data.fromSignup || !this.data.cupOn) return true;
    const err = C.drawCupError(this.data, this.data.cupKind, !!this.data.cupFloor);
    if (err) wx.showToast({ title: err, icon: 'none' });
    return !err;
  },
  setEntry(e) {
    this.setData({ entry: e.currentTarget.dataset.v, preview: null }); this.refresh();
  },
  // 红蓝对抗：每人单独报名、单双打排场时再定，没有混双，不计 LULU 积分；换回别的形式时还原单双打和搭档
  setMode(e) {
    if (this.data.fromSignup) return;
    const mode = e.currentTarget.dataset.v;
    if (this.data.editingSettings && (this.data.fixedRb || mode === 'redblue')) return;
    if (mode === this.data.mode) return;
    const was = this.isRb(), { limit, groupCount } = this.data;
    if (mode !== 'redblue' && !was) { this.changed({ mode }); return; }
    this.seeds = [];
    if (mode === 'redblue') {
      this.beforeRb = { type: this.data.type, pairing: this.data.pairing };
      const limits = LIMITS.redblue;
      this.setData({ mode, type: 'single' }); // 分队要先知道现在是红蓝对抗
      this.rbSync();
      this.changed({ pairing: 'fixed', limits, limit: limits.indexOf(limit) >= 0 ? limit : 0, cupOn: false, category: this.data.category === 'mixed' ? '' : this.data.category });
      return;
    }
    const { type, pairing } = this.beforeRb || { type: 'single', pairing: 'fixed' }, limits = limitsOf(type);
    this.tierDirty = this.selected.length > 0;
    this.changed({ mode, type, pairing, limits, limit: limits.indexOf(limit) >= 0 && groupCount * 2 <= limit ? limit : 0 });
  },
  setSize(e) { this.changed({ size: Number(e.currentTarget.dataset.v) }); },
  setGroups(e) {
    const groupCount = Number(e.currentTarget.dataset.v), { limit, entry } = this.data;
    if (limit && entry === 'signup' && groupCount * 2 > limit) {
      wx.showToast({ title: `报名上限 ${limit} ${this.unitN() > 1 ? '队' : '人'}，最多分 ${GROUPS.filter((g) => g * 2 <= limit).pop() || 1} 组`, icon: 'none' });
      return;
    }
    this.changed({ groupCount });
  },
  setType(e) {
    if (this.isRb() || this.data.editingSettings || this.data.fromSignup) return;
    const type = e.currentTarget.dataset.v;
    if (type === this.data.type) return;
    this.seeds = [];
    this.tierDirty = this.selected.length > 0; // 一队几人变了：选好的人要重新配
    const next = { type, limits: limitsOf(type) };
    if (type !== 'double' && this.data.category === 'mixed') next.category = ''; // 单打、遭遇赛没有混双
    if (next.limits.indexOf(this.data.limit) < 0) next.limit = 0; // 「2 队」只有双打有
    this.changed(next);
  },
  // 双打搭档：固定搭档（带搭档报名）/ 随机搭档（每人单独报名，生成对阵时按水平分档、高低档互补配对）
  setPairing(e) {
    if (this.data.editingSettings || this.data.fromSignup) return;
    const pairing = e.currentTarget.dataset.v === 'random' ? 'random' : 'fixed';
    if (pairing === this.data.pairing) return;
    this.tierDirty = pairing === 'random' && this.selected.length > 0;
    this.changed({ pairing });
  },
  // 分档：点一位球员的档位（遭遇赛为 A/B/C 三档，随机搭档为 2.5～4.0）
  setTier(e) {
    const { name } = e.currentTarget.dataset;
    if (!name) return;
    if (this.isTeamMode()) {
      const tier = E.normPoolTier(e.currentTarget.dataset.t);
      if (!tier || this.poolTierOfName(name) === tier) return;
      if (!this.poolTiers) this.poolTiers = {};
      this.poolTiers[name] = tier;
      this.tierTouched = true;
      this.tierDirty = true;
      this.setData({ preview: null, swapPick: '' });
      this.refresh();
      return;
    }
    const tier = Number(e.currentTarget.dataset.t);
    if (E.TIERS.indexOf(tier) < 0 || this.tierOfName(name) === tier) return;
    this.tiers[name] = tier;
    this.tierTouched = true;
    this.tierDirty = true;
    this.setData({ preview: null });
    this.refresh();
  },
  // 遭遇赛手动调整家庭（队伍）：点第一位队员选中，再点另一位队员互换位置，实时校验三种合法配比
  tapTeamMember(e) {
    const name = e.currentTarget.dataset.name;
    if (!name || !this.isTeamMode() || this.tierDirty) return;
    const cur = this.data.swapPick;
    if (!cur) { this.setData({ swapPick: name }); return; }
    if (cur === name) { this.setData({ swapPick: '' }); return; }
    const i = this.selected.indexOf(cur), j = this.selected.indexOf(name);
    if (i < 0 || j < 0) { this.setData({ swapPick: '' }); return; }
    const tmp = this.selected[i]; this.selected[i] = this.selected[j]; this.selected[j] = tmp;
    this.tierTouched = true;
    this.seeds = [];
    this.setData({ swapPick: '', preview: null });
    this.recommendSeeds(true);
    const bad = (this.data.teamList || []).some((t) => t.members && !t.valid);
    wx.showToast({ title: bad ? '已互换，请调整不合配比的队伍' : '已互换队员', icon: 'none' });
  },
  // 按档配对 / 组队：遭遇赛按 ABC 三档（A+B+C / B+B+C / B+B+B）；随机搭档按 2.5～4.0 高低档互补
  tierPair(silent) {
    const n = this.unitN(), sel = this.selected.slice();
    const toast = (title) => { if (!silent) wx.showToast({ title, icon: 'none' }); };
    if (!sel.length || sel.length % n) { this.tierDirty = sel.length > 0; this.refresh(); toast(`人数要是 ${n} 的倍数，现在 ${sel.length} 人`); return; }
    let teams;
    try {
      if (this.isTeamMode()) {
        const people = sel.map((name) => ({ name, tier: this.poolTierOfName(name) }));
        teams = E.tierTeamsABC(people, D.shuffle);
      } else {
        const people = sel.map((name) => ({ name, tier: this.tierOfName(name) }));
        if (n === 2 && this.data.category === 'mixed') {
          const gOf = require('../../utils/stats').genderFinder(this.fullPlayers || []);
          const uid = (x) => (this.signUid || {})[x] || (this.nameUid || {})[x];
          const men = people.filter((p) => gOf(p.name, uid(p.name)) === '男'), women = people.filter((p) => gOf(p.name, uid(p.name)) === '女');
          if (men.length + women.length !== people.length) throw new Error('有球员没选性别，混双没法按男女配对');
          teams = E.mixedPairs(men, women, D.shuffle);
        } else teams = E.tierTeams(people, n, D.shuffle);
      }
    } catch (err) { this.tierDirty = true; this.refresh(); toast(err.message); return; }
    this.selected = [].concat(...teams);
    this.tierDirty = false;
    this.seeds = [];
    this.setData({ preview: null, swapPick: '' });
    this.recommendSeeds(true);
    toast(n === 3 ? '已按 ABC 三档随机组队' : '已按档随机配对');
  },
  tierPairTap() { this.tierTouched = true; this.tierPair(false); },
  setCategory(e) { if (!this.data.editingSettings) this.changed({ category: e.currentTarget.dataset.v }); },
  // 报名上限：分的组数要放得下（每组至少 2 队 / 人），否则截止报名后生成不了，组数跟着减少（例如「2 队」只能 1 组）
  setLimit(e) {
    if (this.data.fromSignup) return;
    const limit = Number(e.currentTarget.dataset.v);
    const next = { limit };
    if (limit && !this.isRb() && this.data.groupCount * 2 > limit) {
      next.groupCount = GROUPS.filter((g) => g * 2 <= limit).pop() || 1;
      wx.showToast({ title: `报名上限 ${limit} ${this.unitN() > 1 ? '队' : '人'}，最多分 ${next.groupCount} 组`, icon: 'none' });
    }
    this.changed(next);
  },
  setAdvance(e) { if (this.data.groupCount !== 1) this.changed({ advance: Number(e.currentTarget.dataset.v) }); },
  // 淘汰赛空位：轮空 / 由最佳第 N 名补上（2026-12-06）；组数、进入人数改了没有空位时这一项藏起来、不再生效（E.koFill）
  setFill(e) { this.changed({ fillByes: e.currentTarget.dataset.v === '1' }); },
  // 某个阶段 / 轮次的规则变了：stage = 'group' | 'ko' | 轮次人数（'2' = 决赛）
  onRule(e) {
    const stage = String(e.currentTarget.dataset.stage);
    const rules = JSON.parse(JSON.stringify(this.data.rules));
    if (stage === 'group' || stage === 'ko') rules[stage] = e.detail;
    else rules.rounds[stage] = e.detail;
    this.changed({ rules });
  },
  setByRound(e) { this.changed({ byRound: e.currentTarget.dataset.v === '1' }); },
  toggleRound(e) {
    const p = String(e.currentTarget.dataset.p);
    const rules = JSON.parse(JSON.stringify(this.data.rules));
    if (e.detail.value) rules.rounds[p] = Object.assign({}, rules.ko); // 从统一规则复制一份再改
    else delete rules.rounds[p];
    this.changed({ rules });
  },

  togglePlayer(e) {
    const name = e.currentTarget.dataset.name;
    const i = this.selected.indexOf(name);
    if (i >= 0) this.selected.splice(i, 1);
    else this.selected.push(name);
    if (this.tierMode()) this.tierDirty = true;
    this.rbSync();
    this.setData({ preview: null });
    this.refresh();
  },
  selectAll() { this.selected = this.players.slice(); this.tierDirty = this.tierMode(); this.rbSync(); this.setData({ preview: null }); this.refresh(); },
  clearAll() { this.selected = []; this.seeds = []; this.tierDirty = false; this.rbSideSet = false; this.rbBoutSet = false; this.rbSync(); this.setData({ preview: null }); this.refresh(); },

  // 双打：把已选球员随机重新配对
  shufflePairs() {
    this.selected = D.shuffle(this.selected);
    this.seeds = [];
    this.setData({ preview: null });
    this.recommendSeeds(true);
    wx.showToast({ title: '已随机配对', icon: 'none' });
  },

  toggleSeed(e) {
    const name = e.currentTarget.dataset.name;
    const i = this.seeds.indexOf(name);
    const max = this.maxSeeds(this.entrants().length);
    if (i >= 0) this.seeds.splice(i, 1);
    else if (this.seeds.length >= max) {
      wx.showToast({ title: `最多选 ${max} ${this.seedUnit()}${this.seedName()}`, icon: 'none' });
      return;
    } else this.seeds.push(name);
    this.setData({ preview: null });
    this.refresh();
  },
  autoSeeds() { this.recommendSeeds(false); },

  seedUp(e) {
    const i = Number(e.currentTarget.dataset.i);
    if (i <= 0) return;
    const t = this.seeds[i - 1]; this.seeds[i - 1] = this.seeds[i]; this.seeds[i] = t;
    this.setData({ preview: null });
    this.refresh();
  },

  /* ---------- 红蓝对抗：分队 + 排场次（规则和校验都在 utils/event.js，云端再核对一次） ---------- */
  // 名单变了：没手动动过就按水平重新分队、重新排场；动过的只把新来的补进人少的一队、去掉的人移走，场次留着等管理员改
  rbSync() {
    if (!this.isRb()) return;
    const sel = this.selected, s = this.rbSides;
    if (!this.rbSideSet) this.rbSides = this.rbSplitBy('level');
    else {
      const red = s.red.filter((n) => sel.indexOf(n) >= 0), blue = s.blue.filter((n) => sel.indexOf(n) >= 0);
      sel.forEach((n) => { if (red.indexOf(n) < 0 && blue.indexOf(n) < 0) (red.length <= blue.length ? red : blue).push(n); });
      this.rbSides = { red, blue };
    }
    this.rbAuto();
  },
  rbSplitBy(how) {
    const gOf = S.genderFinder(this.fullPlayers || []), G = { 男: 'm', 女: 'f' };
    return E.splitSides(this.selected.map((name) => ({ name, level: this.levelOf(name), g: G[gOf(name, this.uidOfName(name))] || '' })), how);
  },
  // 场次没手动动过：跟着分队重新自动排（两队人数差超过 1 时先不动，等换好人）
  rbAuto() {
    if (this.rbBoutSet) return;
    if (!this.selected.length) this.rbBouts = [];
    else if (!E.sidesError(this.selected, this.rbSides)) this.rbBouts = E.autoBouts(this.rbSides, this.rbKind, (n) => this.levelOf(n), this.rbTimes);
  },
  rbView(ents) {
    const s = this.rbSides, list = this.rbBouts;
    const side = (l) => ({
      list: l.map((name) => ({ name, level: this.levelTextOf(name) })), n: l.length,
      avg: l.length && this.ratings ? R.fmt(l.reduce((t, n) => t + this.levelOf(n), 0) / l.length) : '',
    });
    const bouts = list.map((x, i) => ({ no: i + 1, type: x.a.length === 2 ? '双打' : '单打', a: E.teamLabel(x.a), b: E.teamLabel(x.b), bad: !!E.boutError(s, x) }));
    const bad = bouts.find((x) => x.bad);
    const err = ents.length < E.REDBLUE_MIN ? `已选 ${ents.length} 位，红蓝对抗至少要 ${E.REDBLUE_MIN} 人`
      : E.sidesError(ents, s) || (bad ? `第 ${bad.no} 场的人换了队，请改这场或重新自动排` : E.redblueError(ents, s, list));
    const idle = ents.filter((n) => !list.some((x) => x.a.indexOf(n) >= 0 || x.b.indexOf(n) >= 0));
    return {
      show: ents.length >= E.REDBLUE_MIN, red: side(s.red), blue: side(s.blue), bouts, kind: this.rbBoutSet ? '' : this.rbKind, times: this.rbBoutSet ? 0 : this.rbTimes,
      ok: !err, info: err || `红队 ${s.red.length} 人 · 蓝队 ${s.blue.length} 人 · 共 ${list.length} 场`,
      idle: !err && idle.length ? `${idle.join('、')} 还没有场次` : '',
    };
  },
  rbSplit(e) {
    this.rbSides = this.rbSplitBy(e.currentTarget.dataset.how === 'random' ? 'random' : 'level');
    this.rbSideSet = e.currentTarget.dataset.how === 'random';
    this.rbBoutSet = false; // 两队都换了，场次跟着重排
    this.rbAuto();
    this.refresh();
  },
  rbSwap(e) {
    const { n } = e.currentTarget.dataset, s = this.rbSides, inRed = s.red.indexOf(n) >= 0;
    if (!inRed && s.blue.indexOf(n) < 0) return;
    this.rbSides = inRed ? { red: s.red.filter((x) => x !== n), blue: s.blue.concat([n]) } : { red: s.red.concat([n]), blue: s.blue.filter((x) => x !== n) };
    this.rbSideSet = true;
    this.rbAuto();
    this.refresh();
  },
  rbKindTap(e) {
    const err = E.sidesError(this.selected, this.rbSides);
    if (err) { wx.showToast({ title: err, icon: 'none' }); return; }
    const { v, times } = e.currentTarget.dataset;
    if (v) this.rbKind = v; else this.rbTimes = Number(times);
    if (this.rbKind === 'mixed' && this.rbTimes < 2) { // 混合是双打、单打各至少一场
      this.rbTimes = 2;
      wx.showToast({ title: '单双混合每人至少 2 场', icon: 'none' });
    }
    this.rbBoutSet = false;
    this.rbAuto();
    this.refresh();
  },
  rbOpen(e) {
    const i = e.currentTarget.dataset.i, at = i === undefined ? -1 : Number(i), x = this.rbBouts[at] || null;
    if (!x && this.rbBouts.length >= E.BOUT_MAX) { wx.showToast({ title: `最多排 ${E.BOUT_MAX} 场`, icon: 'none' }); return; }
    const row = (name) => ({ name, lv: this.levelTextOf(name) }), s = this.rbSides;
    // 换了队的人先从这一场里去掉，重新选
    const bout = x && { a: x.a.filter((n) => s.red.indexOf(n) >= 0), b: x.b.filter((n) => s.blue.indexOf(n) >= 0), size: x.a.length };
    this.setData({ rbSheet: { i: x ? at : -1, bout, red: s.red.map(row), blue: s.blue.map(row) } });
  },
  rbClose() { this.setData({ rbSheet: null }); },
  rbSave(e) {
    const { i } = this.data.rbSheet || {}, { a, b } = e.detail;
    if (i === undefined) return;
    const list = this.rbBouts.slice();
    if (i >= 0) list[i] = Object.assign({}, list[i], { a, b }); else list.push({ a, b });
    this.rbBouts = list; this.rbBoutSet = true;
    this.setData({ rbSheet: null });
    this.refresh();
  },
  rbRemove() {
    const { i } = this.data.rbSheet || {};
    if (!(i >= 0)) return;
    this.rbBouts = this.rbBouts.filter((x, k) => k !== i); this.rbBoutSet = true;
    this.setData({ rbSheet: null });
    this.refresh();
  },
  rbPayload() {
    return Object.assign(this.settings(), {
      entrants: this.selected.slice(), seeds: [], results: {}, teams: {}, uidOf: this.uidsOf(this.selected),
      sides: this.rbSides, bouts: this.rbBouts,
    });
  },

  // 参赛名 → 用户 ID 的快照：报名记录优先，其次是球员列表里唯一的昵称；都没有就不绑定
  uidsOf(names) {
    const out = {};
    names.forEach((n) => { const u = (this.signUid || {})[n] || (this.nameUid || {})[n]; if (u) out[n] = u; });
    return out;
  },

  // 保存到 draws：活动形式、分阶段 / 分轮次规则；顶层 setGames 等是首个阶段的规则（兼容旧版本）
  settings() {
    const d = this.draft();
    const rules = { group: d.rules.group, ko: d.rules.ko, rounds: {} };
    if (E.hasKo(d)) E.koRounds(d).forEach((r) => { if (d.rules.rounds[r.players]) rules.rounds[r.players] = d.rules.rounds[r.players]; });
    const extra = {};
    if (this.data.category && (this.data.category !== 'mixed' || this.isDouble())) extra.category = this.data.category;
    if (this.isDouble() && this.data.pairing === 'random') extra.pairing = 'random';
    if (this.data.limit && d.mode !== 'bracket' && this.data.entry === 'signup') extra.limit = this.data.limit;
    if (!this.data.fromSignup && !this.data.editingSettings && this.data.cupOn) {
      extra.cup = C.drawCupOf({ cup: { kind: this.data.cupKind, pointGroup: this.data.cupFloor ? 'open' : this.data.cupPointGroup, floorOnly: this.data.cupFloor, scoreVersion: C.SCORE_VERSION } }); // 只记保底不分组别
    }
    if (d.mode === 'groups_ko') extra.fillByes = E.koFill(d, this.knownCount()) > 0; // 总是带上：没带的（旧版）云端保留原来的选择
    return Object.assign({ mode: d.mode, size: d.size, groupCount: d.groupCount, advance: d.advance, rules }, extra, this.cfg());
  },

  doDraw(e, forceManual) {
    if (!this.data.canDraw) { wx.showToast({ title: this.data.info, icon: 'none' }); return; }
    try {
      const ents = this.entrants();
      const base = Object.assign(this.settings(), {
        entrants: ents, seeds: this.seeds.slice(), results: {},
        teams: this.teams || {}, uidOf: this.uidsOf(this.selected),
      });
      if (this.isTeamMode() && this.strictPoolCombo()) {
        const pt = this.poolTiersMap(this.selected);
        if (Object.keys(pt).length) base.poolTiers = pt;
      }
      const manualOnly = this.data.manualOnly && !this.data.editingMatchups;
      const manual = forceManual === true || manualOnly || (e && e.currentTarget.dataset.manual === 'yes');
      if (manual) {
        const old = this.originalMatchups;
        const cur = this.data.preview;
        const sameList = (arr) => Array.isArray(arr) && arr.length === ents.length && arr.every((name) => ents.includes(name));
        const sameCur = sameList(cur && cur.entrants);
        const sameOld = sameList(old && old.entrants);
        const slot = (name) => {
          if (!name) return { bye: true };
          const seed = base.seeds.indexOf(name) + 1;
          return seed ? { name, seed } : { name };
        };
        let positions, manualLabels;
        if (this.isGroups()) {
          // 优先沿用刚刚随机出的同组数预览（方便随机后再手动微调），其次沿用原活动的同组数分组；组数或名单变了则按种子蛇形起排
          const src = sameCur && Array.isArray(cur.groups) && cur.groups.length === base.groupCount ? cur.groups
            : sameOld && Array.isArray(old.groups) && old.groups.length === base.groupCount ? old.groups : null;
          let groups;
          if (src) {
            groups = src.map((g, i) => ({ name: String.fromCharCode(65 + i) + ' 组', members: g.members.map((s) => slot(s.name)) }));
          } else {
            groups = Array.from({ length: base.groupCount }, (_, i) => ({ name: String.fromCharCode(65 + i) + ' 组', members: [] }));
            base.seeds.forEach((name, i) => {
              const round = Math.floor(i / base.groupCount), p = i % base.groupCount;
              groups[round % 2 === 0 ? p : base.groupCount - 1 - p].members.push(slot(name));
            });
            ents.filter((x) => base.seeds.indexOf(x) < 0).forEach((name) => {
              let min = Infinity;
              groups.forEach((x) => { min = Math.min(min, x.members.length); });
              groups.find((x) => x.members.length === min).members.push(slot(name));
            });
          }
          base.groups = groups;
          positions = groups.flatMap((g) => g.members);
          manualLabels = groups.flatMap((g) => g.members.map((_, i) => `${g.name} · ${i + 1}`));
        } else {
          // 第一次手动排：轮空和种子位置照随机生成的分布（轮空分散、种子优先轮空，不会两个轮空碰在一起、有人连着两轮轮空），
          // 其余签位按名单顺序填，方便对照别的平台的对阵逐个调整
          const fresh = () => {
            const rest = ents.filter((x) => base.seeds.indexOf(x) < 0);
            let k = 0;
            return D.makeBracket(ents, base.seeds, base.size).map((s) => (s.bye || s.seed ? s : { name: rest[k++] }));
          };
          const wantLen = D.nextPow2(base.size);
          const src = sameCur && Array.isArray(cur.lines) && cur.lines.length === wantLen ? cur.lines
            : sameOld && Array.isArray(old.lines) && old.lines.length === wantLen ? old.lines : null;
          base.lines = src ? src.map((s) => slot(s && s.name)) : fresh();
          positions = base.lines;
          manualLabels = positions.map((_, i) => `签位 ${i + 1}`);
        }
        const manualOpts = positions.some((s) => s.bye) ? ents.concat('轮空') : ents;
        const manualIndexes = positions.map((s) => s.bye ? ents.length : ents.indexOf(s.name));
        this.setData({ preview: base, manualOpts, manualIndexes, manualLabels });
        if (forceManual !== true) setTimeout(() => wx.pageScrollTo({ selector: '#preview', duration: 0 }), 50);
        return;
      }
      const preview = !this.isGroups()
        ? Object.assign(base, { lines: D.makeBracket(ents, this.seeds, this.data.size) })
        : Object.assign(base, { groups: D.makeGroups(ents, this.seeds, this.data.groupCount) });
      this.setData({ preview, manualOpts: [], manualIndexes: [], manualLabels: [] });
      setTimeout(() => wx.pageScrollTo({ selector: '#preview', duration: 0 }), 50);
    } catch (err) {
      wx.showToast({ title: err.message, icon: 'none' });
    }
  },

  setManualSlot(e) {
    const { preview, manualOpts, manualIndexes, saving } = this.data;
    if (!preview || !manualOpts.length || saving) return;
    const i = Number(e.currentTarget.dataset.i), j = Number(e.detail.value);
    const positions = preview.lines ? preview.lines.slice() : preview.groups.flatMap((g) => g.members);
    if (!positions[i] || !Number.isInteger(j) || j < 0 || j >= manualOpts.length) return;
    if (manualIndexes[i] === j) return;
    const from = manualIndexes.indexOf(j);
    if (from < 0) return;
    [positions[i], positions[from]] = [positions[from], positions[i]];
    const indexes = manualIndexes.slice();
    [indexes[i], indexes[from]] = [indexes[from], indexes[i]];
    if (preview.lines) this.setData({ 'preview.lines': positions, manualIndexes: indexes });
    else {
      let offset = 0;
      const groups = preview.groups.map((g) => {
        const members = positions.slice(offset, offset + g.members.length);
        offset += g.members.length;
        return { name: g.name, members };
      });
      this.setData({ 'preview.groups': groups, manualIndexes: indexes });
    }
  },

  // 开放报名：只保存活动设置，抽签等报名结束后再做
  async publishSignup() {
    if (!this.data.canPublish || this.data.editingSettings) return;
    if (this.data.saving || this.leaving) return; // 已经建好、等着跳到活动详情：再点不会多建一个
    const title = this.inputTitle();
    if (!title || !this.levelOk() || !this.cupOk()) return;
    const info = this.infoFields();
    if (info.date < this.date) { wx.showToast({ title: '公开报名请选择今天或之后', icon: 'none' }); return; }
    this.setData({ saving: true });
    try {
      const r = await db.addDraw(Object.assign(this.settings(), info, {
        title, status: 'signup', results: {},
      }));
      const id = r.id;
      this.leaving = true;
      const go = () => { if (nav.stillHere(this)) wx.redirectTo({ url: '/pages/draw-view/draw-view?id=' + id }); }; // 这期间自己先返回了就不再跳
      const fails = await this.addPreSignups(id);
      if (fails.length) { // 活动已经建好：没加进去的列出来，之后在活动详情里补
        wx.showModal({ title: '活动已创建', content: `有 ${fails.length} 条没加进报名名单：\n${fails.join('\n')}\n可以在活动详情里用「＋ 添加报名」再加`, showCancel: false, complete: go });
        return;
      }
      wx.showToast(r.placeDropped ? PLACE_DROPPED : { title: this.data.pre.length ? `已创建，先加入 ${this.data.pre.length} 条报名` : '已创建', icon: r.placeDropped || this.data.pre.length ? 'none' : 'success' });
      setTimeout(go, 600);
    } catch (e) {
      console.error(e);
      wx.showModal({ title: '创建失败', content: e.message || '请稍后再试', showCancel: false });
    } finally {
      this.setData({ saving: false });
    }
  },

  // 开放报名时先加入的球友（2026-11-24 用户要求；2026-11-30 改成多选）：已经确定参加的先选好，活动创建后逐条代报名
  //   （云端 adminAddSignup，按本人报名同一套规则校验组别、性别、重名、搭档，留档）；按选的顺序报名，名额满了的进候补。
  //   双打可以带搭档；改成单打 / 红蓝对抗时，选好的搭档拆成各自单独报名
  prePair() { return this.data.type === 'double' && this.data.pairing !== 'random'; }, // 随机搭档、遭遇赛每人单独报名
  // 从固定搭档切到每人单独报名时，把已绑定的成对项拆回单人一条，保证「已选 N 人」与单独删减一致
  syncPre() {
    if (this.prePair() || !(this.data.pre || []).some((x) => (x.ids || []).length > 1)) return null;
    const seen = {}, out = [];
    (this.data.pre || []).forEach((x) => (x.ids || []).forEach((uid, i) => {
      if (!uid || seen[uid]) return;
      seen[uid] = 1;
      out.push(SP.row({ uid, name: (x.who || [])[i] || '' }, null));
    }));
    return out;
  },
  showPreSheet() {
    const pair = this.prePair();
    this.prePlayer = null;
    this.setData({
      preSheet: {
        title: '先加入的球友',
        sub: SP.subOf(this.preDraft, pair, '选择已经确定参加的'),
        multi: true,
        list: SP.listOf(this.prePool, this.preDraft, pair),
        extra: '',
      },
    });
  },
  onUnload() { this.gone = true; clearTimeout(this.preTimer); },
  async openPre() {
    if (this.data.saving || this.preBusy) return;
    if (!this.prePool) {
      this.preBusy = true;
      let shown = false; // 预读还没回来：过 0.3 秒还没好才提示（提示要在 toast 之前关掉，不然会把 toast 一起关掉）
      const slow = this.preTimer = setTimeout(() => { shown = true; wx.showLoading({ title: '读取成员' }); }, 300);
      const done = () => { clearTimeout(slow); if (shown) wx.hideLoading(); this.preBusy = false; };
      try {
        const { active } = await cloud.cached('listMembers'); // 进页面时预读过
        const G = require('../../utils/stats').GENDER;
        this.prePool = (active || []).filter((m) => m.uid && m.nickname)
          .map((m) => ({ uid: m.uid, name: m.nickname, g: G[m.gender] || '' }));
        done();
        if (this.gone) return;
      } catch (e) { done(); if (!this.gone) wx.showToast({ title: e.message || '读取成员失败', icon: 'none' }); return; }
    }
    if (!this.prePool.length) { wx.showToast({ title: '没有可添加的球友', icon: 'none' }); return; }
    this.prePool = SP.markFree(this.prePool, this.freeWho, this.freeSlot());
    this.preDraft = this.data.pre.slice(); // 在草稿里改，点「确定」才写回 pre
    this.showPreSheet();
  },
  prePick(e) {
    const p = (this.prePool || []).find((m) => m.uid === e.detail.uid);
    if (!p) return;
    if (this.prePlayer) { // 搭档界面：选好搭档组成一队，回到主界面继续选
      if (p.uid === this.prePlayer.uid || SP.without(this.preDraft, p.uid) !== this.preDraft) return;
      this.preDraft = this.preDraft.concat([SP.row(this.prePlayer, p)]);
      this.showPreSheet();
      return;
    }
    const next = SP.without(this.preDraft, p.uid);
    if (next !== this.preDraft) { this.preDraft = next; this.showPreSheet(); return; } // 点已选的人：取消 / 撤掉整条
    if (!this.prePair()) { this.preDraft = this.preDraft.concat([SP.row(p, null)]); this.showPreSheet(); return; }
    this.prePlayer = p; // 双打：切到搭档界面
    this.setData({
      preSheet: {
        title: `选择 ${p.name} 的搭档`,
        sub: '也可以不带搭档',
        multi: false,
        list: SP.free(this.prePool, this.preDraft, p.uid),
        extra: '不带搭档',
      },
    });
  },
  preSolo() {
    if (!this.prePlayer) return;
    this.preDraft = this.preDraft.concat([SP.row(this.prePlayer, null)]);
    this.showPreSheet();
  },
  confirmPre() {
    this.prePlayer = null;
    const pre = (this.preDraft || []).slice();
    this.preDraft = null;
    this.setData({ pre, preSheet: null });
  },
  closePre() {
    if (this.prePlayer) { this.showPreSheet(); return; } // 搭档界面取消：退回主界面，已选保留
    this.preDraft = null;
    this.setData({ preSheet: null });
  },
  removePre(e) { const pre = this.data.pre.slice(); pre.splice(Number(e.currentTarget.dataset.i), 1); this.setData({ pre }); },
  // 活动建好后逐条代报名，返回没加进去的「名字：原因」
  async addPreSignups(drawId) {
    const pairs = this.prePair();
    const rows = pairs ? this.data.pre : this.data.pre.flatMap((x) => x.ids.map((id, k) => ({ playerId: id, partnerId: '', text: x.who[k] })));
    const fails = [];
    for (const x of rows) {
      try { await cloud.call('adminAddSignup', { drawId, playerId: x.playerId, partnerId: x.partnerId }); }
      catch (e) { fails.push(`${x.text}：${e.message || '添加失败'}`); }
    }
    return fails;
  },

  async saveSettings() {
    if (!this.data.canPublish || !this.data.editingSettings || this.data.settingsLoading || this.data.saving || this.leaving || !this.cupOk()) return;
    this.setData({ saving: true });
    try {
      await db.updateDrawSettings(this.drawId, this.settings(), this.settingsVersion);
      this.leaving = true;
      wx.showToast({ title: '规则已更新', icon: 'success' });
      if (nav.stillHere(this)) wx.navigateBack({ fail: () => { this.leaving = false; } }); // 退不回去就解开，照旧能用
    } catch (e) {
      wx.showModal({ title: '保存失败', content: e.message || '请稍后再试', showCancel: false });
    } finally {
      this.setData({ saving: false });
    }
  },

  async save() {
    if (!this.data.canPublish) return;
    if (this.isRb() && !this.data.canDraw) { wx.showToast({ title: this.data.info, icon: 'none' }); return; }
    const p = this.isRb() ? this.rbPayload() : this.data.preview;
    if (!p || this.data.saving || this.leaving) return; // 已经生成、等着跳走：再点不会重复提交
    const title = this.drawId ? this.data.title : this.inputTitle();
    if (!title || (!this.drawId && (!this.levelOk() || !this.cupOk()))) return;
    this.setData({ saving: true });
    try {
      let id = this.drawId, dropped = false;
      if (id) {
        await db.generateDraw(id, Object.assign({}, p, {
          settingsVersion: this.settingsVersion || 0, rosterVersion: this.rosterVersion || 0, drawVersion: this.drawVersion || 0,
          ...(this.isRb() ? { boutSeq: this.boutSeq || 0 } : {}),
        }), this.data.editingMatchups || this.data.manualOpts.length > 0);
      } else {
        const r = await db.addDraw(Object.assign({}, p, this.infoFields(), { title, status: 'drawn' }));
        id = r.id; dropped = r.placeDropped;
      }
      this.leaving = true;
      wx.showToast(dropped ? PLACE_DROPPED : { title: this.data.editingMatchups ? '对阵已更新' : '已生成', icon: 'success' });
      if (this.data.manualOnly || this.data.editingMatchups) { if (nav.stillHere(this)) wx.navigateBack({ fail: () => wx.redirectTo({ url: '/pages/draw-view/draw-view?id=' + id }) }); }
      else setTimeout(() => { if (nav.stillHere(this)) wx.redirectTo({ url: '/pages/draw-view/draw-view?id=' + id }); }, 600);
    } catch (e) {
      console.error(e);
      wx.showModal({ title: '保存失败', content: e.message || '请稍后再试', showCancel: false });
    } finally {
      this.setData({ saving: false });
    }
  },
});
