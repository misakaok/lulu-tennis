// 活动录分：从签表 / 赛程点进来，双方和赛制都已确定，只填局分
const E = require('../../utils/event');
const RT = require('../../utils/rating');
const db = require('../../utils/db');
const cloud = require('../../utils/cloud');
const pick = require('../../utils/pick');
const ID = require('../../utils/ident');
const S = require('../../utils/stats');
const nav = require('../../utils/nav');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

Page({
  data: {
    loading: true, error: '',
    title: '', stage: '', slotText: '', ruleStage: '', ruleText: '', ruleCustom: false, typeText: '', setGames: 4, noAd: true, bestOf: 1,
    sideA: [], sideB: [], aLabel: '', bLabel: '',
    date: '', today: '',
    done: false, resultSets: [], winner: '',
    editing: false, init: [], canEdit: false, editLocked: false, reason: '', withdrawReasons: E.REASONS.withdraw,
    check: { ok: false, msg: '' }, submitting: false,
    recordId: '', revocable: false,
    isOwner: false, outcomeText: '', unrated: null, retire: null, busy: false,
    // 未开打场次的赛前交手预览 & 「如果打成 X:Y」水平分模拟
    pre: null, simOpen: false, simSideLabel: '', simIdx: 2, simRes: null, simCanSwitch: false,
    rkOpen: false, rkBusy: false, rkList: [], rkId: '', rkMin: '60', // 首次录分完成后顺手记球拍时长
  },

  onLoad(options) {
    if (wx.hideShareMenu) wx.hideShareMenu({ fail() {} });
    this.drawId = options.drawId;
    this.key = options.key;
    const t = today();
    this.setData({ date: t, today: t });
    this.preview();
    this.load();
  },

  // 从「管理员更正」「申请修改比分」页回来，或在这页同意 / 裁定了改分：重读比分。
  // 正在填局分、记退赛、等着返回时不重读，免得冲掉
  onShow() { if (this.shown && !this.filling()) this.load(true); this.shown = true; },
  onChanged() { this.load(true); },
  filling() { const d = this.data; return !!(d.editing || d.retire || d.busy || d.submitting || this.leaving); },

  // 从活动详情点进来：先用活动详情刚读到的活动和报名（内存里 60 秒，db.peekDrawDetail）+ 本机战绩画出来（2026-11-24 用户嫌打开慢），
  // 云端读完后这一场没变化就不动（免得冲掉正在填的局分），变了再按最新的重画。提交时云端照样核对对阵版本
  preview() {
    const pre = db.peekDrawDetail(this.drawId);
    if (!pre || !pre.draw) return;
    const me = pre.profile || db.cachedProfile();
    // 这次启动已经读到过就用内存里的共享数据（只读），不再读一遍本机存储（2026-12-08 提速）
    const now = db.sharedNow ? db.sharedNow() : null;
    const players = now ? now.players : db.cachedPlayersFull ? db.cachedPlayersFull() : [];
    try { this.apply(pre.draw, now ? now.official : db.cachedMatches(), me, pre.signups || [], db.cachedOpenid() || (me && me._openid) || '', false, players); }
    catch (e) { this.shownSig = ''; } // 本机数据找不到这一场：不显示错误，等云端
  },

  async load(refresh) {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1; // 连着读了两次：只认最后一次
    let read = false;
    try {
      // 活动、报名名单、我的资料：云函数 drawDetail 一次取齐（原来分开读 3 次）；云函数还是旧版本时分开读
      const [bundle, matches, myId, players] = await Promise.all([
        db.fetchDrawDetail(this.drawId),
        db.matchesShared(), // 共享版（只读，不复制）：这页只拿来找这一场
        db.myOpenid().catch(() => ''),
        db.playersShared ? db.playersShared().catch(() => []) : Promise.resolve([]),
      ]);
      let d, me, signups;
      if (bundle) { d = bundle.draw; me = bundle.profile; signups = bundle.signups || []; }
      else {
        [d, me, signups] = await Promise.all([
          db.getDraw(this.drawId),
          db.getMyProfile().catch(() => db.cachedProfile()),
          db.fetchSignups(this.drawId).catch(() => []),
        ]);
      }
      read = true;
      if (seq !== this.loadSeq || (refresh && this.filling())) return;
      this.apply(d, matches, me, signups, myId, true, players);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      console.error(e);
      if (refresh && !read && this.f) { wx.showToast({ title: '网络异常，显示的是之前读到的比分', icon: 'none' }); return; } // 画过了：保留画面
      this.shownSig = '';
      this.setData({ loading: false, error: e.message || '加载失败，请稍后再试' });
    }
  },

  // fresh：云端结果。和已经画出来的（本机预览）一样就不重画
  apply(d, matches, me, signups, myId, fresh, players) {
    const owner = !!myId && d._openid === myId; // 活动文档已经读到了，不用再查一次
    const f = E.findFixture(d, matches, this.key);
    if (!f) throw new Error('找不到这场比赛，对阵表可能已经重新生成');
    if (!f.ready) throw new Error(f.void ? '这场比赛因退赛已取消（成绩不计）' : E.lineupPending(f) ? '这次对抗的阵容还没公布，公布后再来录分' : '对手还没确定，等上一轮打完再来录分');

    // 参赛者按用户 ID 判断（报名记录 / 签表快照），不看昵称；旧签表里没绑定 ID 的只能由发起人录
    const uidOf = ID.drawUids(d, signups);
    // 顶部双方头像：带用户 ID（有照片显示照片）和性别角标（2026-12-02 补，原来只按名字画首字圆）
    const gOf = S.genderFinder(players || []);
    const person = (n) => ({ name: n, uid: uidOf[n] || '', gender: gOf(n, uidOf[n]) });
    this.ids = { a: ID.idsFor(f.aMembers, uidOf), b: ID.idsFor(f.bMembers, uidOf) };
    const inMatch = !!myId && this.ids.a.concat(this.ids.b).indexOf(myId) >= 0;
    const endedUnplayed = !!d.endedAt && !f.done;
    this.inMatch = inMatch;
    if (!f.done && !endedUnplayed && inMatch) this.warmRackets();
    const myName = me && me.name;
    // 对手退赛自动判的弃权胜（没有比赛记录）或发起人已判弃权 / 退赛：只有发起人能改，球员不显示「修改比分」（云端同样会拒绝）
    const nonNormalPlayer = !owner && f.done && !f.virtual && !!f.outcome && f.outcome !== 'normal';
    const canEdit = !endedUnplayed && !nonNormalPlayer && (owner || (inMatch && !f.virtual) || (!f.done && require('../../utils/member').isAdminLocal()));
    const cfg = E.ruleFor(d, this.key); // 这一场所在阶段 / 轮次的规则（如决赛单独用 6 局制）
    const rec0 = f.done && f.recordId ? matches.find((m) => m._id === f.recordId) : null;
    const ps = players || [];
    const sig = JSON.stringify([d.drawVersion || 0, d.title, f, cfg, owner, inMatch, canEdit, !!(me && me.name), rec0 && [rec0.date, rec0._openid, rec0.recordedBy], (matches || []).length, ps.length]);
    if (fresh && sig === this.shownSig) return; // 本机预览画的就是最新的：不重画
    this.shownSig = sig;
    // 还没打的这一场已经打开着填局分：后台读完重画时，填好的比分和日期留着（局分组件不会跟着清空，这里也不能清）；
    //   双方换了人的不能沿用，要重新动一下比分才能交
    const filling = !!this.data.editing && !f.done && canEdit && !!this.f && !this.f.done;
    const samePair = filling && this.f.a === f.a && this.f.b === f.b;
    this.d = d; this.f = f; this.cfg = cfg;
    this.drawVersion = d.drawVersion || 0;
    if (!samePair) this.res = { ok: false, msg: '' };
    if (filling && !samePair) this.setData({ check: { ok: false, msg: '对阵有变化，请重新核对比分' } });
    let revocable = false;
    const scheduled = (f.slot && f.slot.date) || d.date;
    let date = scheduled && scheduled <= this.data.today ? scheduled : this.data.date;
    if (filling && this.dateSet) date = this.data.date;
    if (f.done && f.recordId) {
      const rec = rec0;
      if (rec && rec.date) date = rec.date;
      revocable = owner || (!!rec && !!myId && (rec._openid || rec.recordedBy) === myId); // 只是显示按钮，云函数会再校验
    }
    // 未开打场次：算赛前交手预览和水平分模拟底数（纯算力，复用共享战绩）
    let pre = null, simSide = 'a', simSideLabel = f.a, simIdx = 2, simRes = null, simCanSwitch = true;
    this.simCtx = null;
    if (!f.done) {
      const aKeys = f.aMembers.map((n, i) => this.ids.a[i] || ID.keyOf(ps, n));
      const bKeys = f.bMembers.map((n, i) => this.ids.b[i] || ID.keyOf(ps, n));
      const ratings = RT.ratingsOf(matches || [], ps);
      pre = RT.matchupPreview(ratings, ps, matches || [], { aKeys, bKeys, aNames: f.aMembers, bNames: f.bMembers, setGames: cfg.setGames });
      if (pre) {
        const myInA = !!myId && this.ids.a.indexOf(myId) >= 0;
        const myInB = !!myId && this.ids.b.indexOf(myId) >= 0;
        simSide = myInB ? 'b' : 'a';
        simCanSwitch = !(myInA || myInB);
        simSideLabel = myInA || myInB ? '你' : (simSide === 'a' ? f.a : f.b);
        this.simCtx = {
          ratings, players: ps, aKeys, bKeys, aNames: f.aMembers, bNames: f.bMembers,
          myKey: myInA || myInB ? myId : '', aLabel: f.a, bLabel: f.b, presets: pre.presets,
          setGames: cfg.setGames, bestOf: cfg.bestOf,
        };
        const def = pre.presets[simIdx] || pre.presets[0];
        if (def) {
          simRes = RT.simulateMatch(ratings, ps, {
            aKeys, bKeys, aNames: f.aMembers, bNames: f.bMembers,
            mySide: simSide, myKey: this.simCtx.myKey, gamesA: def.a, gamesB: def.b,
            setGames: cfg.setGames, bestOf: cfg.bestOf,
          });
        }
      }
    }
    this.simSide = simSide;
    const nextRecordId = f.done ? f.recordId || '' : '';
    const keepLock = this.lastRecordId === nextRecordId && !!this.data.editLocked;
    this.lastRecordId = nextRecordId;
    wx.setNavigationBarTitle({ title: f.done ? '比赛结果' : '录入比分' });
    this.setData({
      loading: false, error: '', date,
      title: d.title, stage: f.stage, slotText: f.done ? '' : f.slotText || '',
      ruleStage: cfg.stage, ruleText: E.ruleText(cfg), ruleCustom: !!cfg.custom, typeText: cfg.type === 'double' ? '双打' : '单打',
      setGames: cfg.setGames, noAd: cfg.noAd, bestOf: cfg.bestOf,
      sideA: f.aMembers.map(person), sideB: f.bMembers.map(person),
      aLabel: f.a, bLabel: f.b,
      done: f.done, winner: f.winner, isOwner: !!owner && !endedUnplayed, outcomeText: f.outcomeText || '',
      unrated: f.done && f.outcome && f.outcome !== 'normal' ? RT.unratedOf(f.outcome) : null, // 弃权 / 退赛（含退赛后判的弃权）：本场未计入水平分
      resultSets: f.sets.map((s) => ({
        a: s.a, b: s.b, aw: s.a > s.b, bw: s.b > s.a,
        tbA: s.tbA === undefined ? '' : s.tbA, tbB: s.tbB === undefined ? '' : s.tbB,
      })),
      canEdit, editLocked: keepLock, recordId: nextRecordId, revocable,
      reason: canEdit || nonNormalPlayer ? '' : (f.virtual ? '这场有人退赛，已自动判胜，如有异议请联系发起人' : endedUnplayed ? '活动已提前结束，未打场次不再录分' : (myName ? '只有这场的球员或活动发起人可以录分' : '设置昵称后，这场的球员才能录分')),
      editing: !f.done && canEdit,
      init: [],
      pre, simSideLabel, simIdx, simRes, simCanSwitch,
    });
  },

  /* ---------- 赛前水平分模拟 ---------- */
  toggleSim() { this.setData({ simOpen: !this.data.simOpen }); },
  pickSim(e) {
    const i = Number(e.currentTarget.dataset.i);
    if (!this.simCtx || !this.simCtx.presets[i]) return;
    this.runSim(i, this.simSide);
  },
  switchSimSide() {
    if (!this.simCtx || !this.data.simCanSwitch) return;
    this.runSim(this.data.simIdx, this.simSide === 'a' ? 'b' : 'a');
  },
  runSim(idx, side) {
    const c = this.simCtx;
    const p = c && c.presets[idx];
    if (!p) return;
    const res = RT.simulateMatch(c.ratings, c.players, {
      aKeys: c.aKeys, bKeys: c.bKeys, aNames: c.aNames, bNames: c.bNames,
      mySide: side, myKey: c.myKey, gamesA: p.a, gamesB: p.b,
      setGames: c.setGames, bestOf: c.bestOf,
    });
    const label = c.myKey ? '你' : (side === 'a' ? c.aLabel : c.bLabel);
    this.simSide = side;
    this.setData({ simIdx: idx, simSideLabel: label, simRes: res });
  },

  onDate(e) { this.dateSet = true; this.setData({ date: e.detail.value }); },

  startEdit() {
    if (this.data.editLocked) return;
    this.setData({ editing: true, init: this.f.sets });
  },
  cancelEdit() { this.setData({ editing: false }); },
  onSocialState(e) {
    const st = e && e.detail;
    if (!st || st.matchId !== this.data.recordId) return;
    const sides = st.sides || {};
    const organizerLock = (sides.a === '发起人录入' || sides.a === '管理员录入') && sides.a === sides.b;
    const hasOpenReq = !!(st.request && st.request.id);
    const editLocked = hasOpenReq || (!!st.confirmed && !(this.data.isOwner && organizerLock));
    if (editLocked !== !!this.data.editLocked) this.setData({ editLocked });
  },

  onSets(e) {
    this.res = e.detail;
    const r = this.res;
    let check;
    if (r.ok) {
      const wn = r.winner === 'a' ? this.f.a : this.f.b;
      check = { ok: true, msg: `${wn} 以 ${Math.max(r.won.a, r.won.b)}:${Math.min(r.won.a, r.won.b)} 获胜` };
    } else check = { ok: false, msg: r.msg };
    this.setData({ check });
  },

  // 录完、判完要回活动详情：过一会儿（先让提示显示完）再返回；这期间自己先返回了就不再多退一层。
  //   等着返回的这段时间（this.leaving）再点提交、判弃权、记退赛都不再提交；退不回去（这页是第一页）就解开，照旧能用
  backLater(ms) {
    this.leaving = true;
    setTimeout(() => { if (nav.stillHere(this)) this.goBackOrStay(); }, ms);
  },
  goBackOrStay() { wx.navigateBack({ fail: () => { this.leaving = false; } }); },

  async submit() {
    if (this.data.submitting || this.data.busy || this.leaving) return; // busy：正在判弃权 / 记退赛
    const r = this.res, f = this.f;
    if (!r || !r.ok) { wx.showToast({ title: this.data.check.msg || '请完善比分', icon: 'none' }); return; }
    if (!this.data.canEdit) { wx.showToast({ title: this.data.reason, icon: 'none' }); return; }
    this.setData({ submitting: true });
    try {
      // 活动比分只能经云函数写入：服务端按签表重新核对双方和本场规则，每一场只有一条记录（改比分是覆盖）
      const res = await this.withImpact('recordEventMatch', {
        drawId: this.drawId, key: this.key, drawVersion: this.drawVersion || 0, date: this.data.date, sets: r.sets, seen: this.seenOf(),
      });
      if (!res) return;
      this.leaving = true; // 已经录上：弹出记球拍时长时也不能再提交一次
      if (!f.done && this.inMatch && this.openRkPrompt(r.sets, this.data.date || today())) return;
      wx.showToast({ title: f.done ? '比分已更新' : '比分已保存', icon: 'success' });
      this.backLater(700);
    } catch (e) {
      console.error(e);
      wx.showModal({ title: '保存失败', content: e.message || '请稍后再试', showCancel: false });
    } finally {
      this.setData({ submitting: false });
    }
  },

  /* ---------- 本人首次录分完成后顺手记入球拍时长（有在役球拍时弹出，纯可选） ---------- */
  warmRackets() {
    try {
      const API = require('../../utils/rackets');
      const K = require('../../utils/racket');
      const c = API.cachedList && API.cachedList();
      if (c && Array.isArray(c.rackets)) { this.liveRks = K.liveRackets(c.rackets); return; }
      if (API.load) API.load().then((r) => { if (r && Array.isArray(r.rackets)) this.liveRks = K.liveRackets(r.rackets); }, () => {});
    } catch (e) {}
  },
  openRkPrompt(sets, date) {
    let list = this.liveRks;
    if (!list) {
      try {
        const API = require('../../utils/rackets');
        const K = require('../../utils/racket');
        const c = API.cachedList && API.cachedList();
        if (c && Array.isArray(c.rackets)) list = K.liveRackets(c.rackets);
      } catch (e) {}
    }
    if (!list || !list.length) return false;
    const K = require('../../utils/racket');
    this.rkDate = date;
    this.setData({ rkOpen: true, rkBusy: false, rkList: list, rkId: list[0].id, rkMin: String(K.estimateMatchMins(sets)) });
    return true;
  },
  pickRk(e) { this.setData({ rkId: e.currentTarget.dataset.id }); },
  rkMinQuick(e) { this.setData({ rkMin: e.currentTarget.dataset.m }); },
  rkMinInput(e) { this.setData({ rkMin: String(e.detail.value || '').replace(/\D/g, '').slice(0, 3) }); },
  // 弹层内容拦住点击、什么都不做：catchtap 写空字符串拦不住，点里面的选项会冒泡到遮罩把弹层关掉
  noop() {},
  skipRkLog() {
    if (this.data.rkBusy || !this.data.rkOpen) return; // 连点两下只返回一次
    this.setData({ rkOpen: false });
    this.goBackOrStay();
  },
  async saveRkLog() {
    if (this.data.rkBusy) return;
    if (!this.data.rkId) { wx.showToast({ title: '请先选择球拍', icon: 'none' }); return; }
    if (!/^\d+$/.test(this.data.rkMin)) { wx.showToast({ title: '请填打球分钟数', icon: 'none' }); return; }
    const K = require('../../utils/racket');
    const API = require('../../utils/rackets');
    const d = this.rkDate || today();
    const chk = K.cleanLog({ kind: 'play', date: d, minutes: Number(this.data.rkMin) }, today());
    if (!chk.ok) { wx.showToast({ title: chk.msg, icon: 'none' }); return; }
    this.setData({ rkBusy: true });
    try {
      await API.saveLog('', this.data.rkId, chk.rec);
      this.setData({ rkOpen: false, rkBusy: false });
      wx.showToast({ title: '已记入球拍时长', icon: 'success' });
      if (API.refreshBadge) API.refreshBadge();
      this.backLater(600);
    } catch (err) {
      this.setData({ rkBusy: false });
      wx.showToast({ title: (err && err.message) || '保存失败', icon: 'none' });
    }
  },

  goBack() { wx.navigateBack(); },

  // 打开时这一场的样子（还没结果是 null）：提交时带给云端核对，期间别人录了 / 改了 / 撤销了就提示刷新，不会盖掉别人刚录的比分
  seenOf() {
    const f = this.f;
    return f && f.done ? { sets: f.sets || [], winner: f.winner || '', outcome: f.outcome || 'normal' } : null;
  },

  /* ---------- 影响后续比赛时：先列出影响，确认（并选原因）后再提交 ---------- */
  async withImpact(action, data) {
    let r = await cloud.call(action, data);
    if (r.needConfirm) {
      const list = r.impact.map((x) => `${x.stage}：${x.a} vs ${x.b} ${x.score}`).join('\n');
      const ok = await new Promise((res) => wx.showModal({ title: '会影响后续比赛', content: `下面已录分的比赛对阵会变化，比分将作废并留档：\n${list}`, confirmText: '继续', confirmColor: '#e5484d', success: (x) => res(x.confirm), fail: () => res(false) }));
      if (!ok) return null;
      const reason = data.reason || (await pick.reason('fix', '处理原因（会留档）'));
      if (!reason) return null;
      r = await cloud.call(action, Object.assign({}, data, { confirmImpact: true, reason }));
    }
    return r;
  },

  /* ---------- 发起人：赛前弃权 / 中途退赛（不伪造局分，必须选原因） ---------- */
  pickSide() {
    return new Promise((resolve) => wx.showActionSheet({ itemList: [`${this.data.aLabel}`, `${this.data.bLabel}`], success: (r) => resolve(r.tapIndex === 0 ? 'a' : 'b'), fail: () => resolve(null) }));
  },
  async walkover() {
    if (this.data.busy || this.data.submitting || this.leaving) return;
    const side = await this.pickSide(); // 谁弃权
    if (!side) return;
    const reason = await pick.reason('withdraw', '弃权原因');
    if (!reason || this.data.busy || this.data.submitting || this.leaving) return; // 选的时候可能已经点了别的
    this.setData({ busy: true });
    try {
      const r = await this.withImpact('resolveFixture', { drawId: this.drawId, key: this.key, kind: 'walkover', loser: side, reason, seen: this.seenOf() });
      if (r) { wx.showToast({ title: '已判弃权', icon: 'success' }); this.backLater(700); }
    } catch (e) { wx.showModal({ title: '处理失败', content: e.message, showCancel: false }); }
    finally { this.setData({ busy: false }); }
  },
  async retireStart() {
    if (this.data.busy || this.data.submitting || this.leaving) return;
    const side = await this.pickSide(); // 谁中途退赛
    if (!side) return;
    this.setData({ retire: { side, name: side === 'a' ? this.data.aLabel : this.data.bLabel, sets: [{ a: '', b: '' }], reason: '' } });
  },
  retireInput(e) {
    const { i, k } = e.currentTarget.dataset;
    this.setData({ [`retire.sets[${i}].${k}`]: e.detail.value });
  },
  retireAddSet() { if (this.data.retire.sets.length < this.data.bestOf) this.setData({ 'retire.sets': this.data.retire.sets.concat([{ a: '', b: '' }]) }); },
  retireReason(e) { this.setData({ 'retire.reason': e.currentTarget.dataset.v }); },
  retireCancel() { this.setData({ retire: null }); },
  async retireSubmit() {
    if (this.data.busy || this.data.submitting || this.leaving) return;
    const rt = this.data.retire;
    if (!rt) return;
    const num = (v) => (/^\d{1,2}$/.test(v) ? Number(v) : NaN);
    const filled = rt.sets.map((s, i) => ({ i, a: num(s.a), b: num(s.b), blank: s.a === '' && s.b === '' })).filter((s) => !s.blank);
    if (!filled.length) { wx.showToast({ title: '请填写实际已打的局分', icon: 'none' }); return; }
    // 只填了一边不能当 0 存（3:2 漏填会变成 3:0）
    const half = filled.find((s) => Number.isNaN(s.a) || Number.isNaN(s.b));
    if (half) { wx.showToast({ title: `第 ${half.i + 1} 盘两边都要填，没赢局就填 0`, icon: 'none' }); return; }
    const sets = filled.map((s) => ({ a: s.a, b: s.b }));
    if (!E.reasonOf(rt.reason)) { wx.showToast({ title: '请选择退赛原因', icon: 'none' }); return; }
    this.setData({ busy: true });
    try {
      const r = await this.withImpact('resolveFixture', { drawId: this.drawId, key: this.key, kind: 'retired', loser: rt.side, reason: rt.reason, sets, date: this.data.date, seen: this.seenOf() });
      if (r) { wx.showToast({ title: '已记录退赛', icon: 'success' }); this.backLater(700); }
    } catch (e) { wx.showModal({ title: '处理失败', content: e.message, showCancel: false }); }
    finally { this.setData({ busy: false }); }
  },
  onRevoked() { this.backLater(600); }, // 回到活动页，签表 / 积分榜重新计算
});
