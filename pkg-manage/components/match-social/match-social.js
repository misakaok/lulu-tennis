// 赛后：确认赛果、比分纠错，以及撤销赛果
// 所有资格判断（是否参赛、是否结束、是否已确认）都由云函数完成，
// 这里只按云函数返回的状态显示按钮，按钮被绕过也提交不成功。
const cloud = require('../../../utils/cloud');
const pick = require('../../../utils/pick');

// 确认前的弹窗正文（2026-12-09）：确认后比分锁定、再改要对方同意，点之前再让本人看一眼这场比分。
//   board 是比赛详情页记分牌的数据（boardOf：a / b 名字、sets、winner）；胜方写在前面，比分也按胜方在前；
//   抢七写成 7-6(5)（括号里是输掉抢七那方的分），决胜盘抢十写成 10-7。没有记分牌数据（录分页里）只写锁定说明。
//   锁定说明看对方：对方已经算确认（录入方、已确认、裁定）时这一下就锁定；发起人 / 管理员录的分两方都没算确认，要两方各确认一次才锁定
const LOCK_NOTE = '确认后比分锁定，再改需要对方同意';
const WAIT_NOTE = '对方也确认后，比分才锁定';
// 比分状态卡里每一方的字：球员自己录的写「录入方」，发起人 / 管理员录的、裁定的、更正的照写（两方一样），
//   确认过的只写名字（前面有 ✓，顶部写着「比分已锁定」，不再加「已确认」，2026-12-09 用户嫌字多）
const sideText = (v) => (!v ? '未锁定' : v === '录入' ? '录入方' : v);

// 本人这一确认会不会马上锁定：对方那一方已经算确认了才会
function locksNow(st) {
  if (!st || (st.mySide !== 'a' && st.mySide !== 'b')) return true;
  return !!(st.sides && st.sides[st.mySide === 'a' ? 'b' : 'a']);
}
function confirmText(board, locks) {
  const note = locks === false ? WAIT_NOTE : LOCK_NOTE;
  const b = board || {};
  const names = (side) => (b[side] || []).map((p) => p && p.name).filter(Boolean).join(' / ');
  const sets = Array.isArray(b.sets) ? b.sets : [];
  if (!names('a') || !names('b') || !sets.length || (b.winner !== 'a' && b.winner !== 'b')) return note;
  const w = b.winner, l = w === 'a' ? 'b' : 'a';
  const has = (v) => v !== '' && v !== undefined && v !== null;
  const one = (s) => {
    const tw = w === 'a' ? s.tbA : s.tbB, tl = w === 'a' ? s.tbB : s.tbA;
    if (s.mtb) return `${tw}-${tl}`;
    const gw = w === 'a' ? s.a : s.b, gl = w === 'a' ? s.b : s.a;
    return `${gw}-${gl}` + (has(tw) && has(tl) ? `(${Math.min(Number(tw), Number(tl))})` : '');
  };
  return `${names(w)} 胜 ${names(l)}\n${sets.map(one).join('　')}\n${note}`;
}

// 「管理员更正」「撤销赛果」谁都看得到（2026-12-18 用户要求），没权限的点了不跳转、不弹确认，只轻提示；
//   撤销的资格：活动发起人、管理员；录入人只能撤销对方还没确认的正常比分（云函数会再校验）
function canRevoke(st, revocable) {
  return !!st && !!(st.isOwner || st.canAdminRevoke || (revocable && !st.confirmed && (!st.drawId || !st.outcome || st.outcome === 'normal')));
}
const noRight = (title) => { wx.showToast({ title, icon: 'none' }); };

Component({
  options: { addGlobalClass: true },
  properties: {
    matchId: { type: String, value: '' },
    preset: { type: Object, value: null }, // 页面已经取到的 matchState 结果：第一次直接用，不再调云函数
    pageLoads: { type: Boolean, value: false }, // 页面每次显示都会重读并更新 preset（比赛详情页）
    revocable: { type: Boolean, value: false }, // 前端提示用：活动比赛的录入人（云函数会再校验）
    inScore: { type: Boolean, value: false }, // 放在录分页里：页面自己有「修改比分」，这里不再放一个（点了会再压一层同样的录分页）
    board: { type: Object, value: null }, // 比赛详情页的记分牌数据：确认弹窗里写比分用（不传只写锁定说明）
  },
  // 多字段监听器在同批属性更新后执行，不依赖 Promise 微任务的调度时机。
  observers: { 'matchId, preset'() { this.load(true); } },
  data: { st: null, loading: false, busy: false, err: '' },
  // 从改分页 / 活动录分页回来刷新；页面自己会重读的（pageLoads）等它经 preset 传过来，不再调一次
  pageLifetimes: { show() { if (this.loaded && !(this.data.pageLoads && this.data.preset)) this.load(); } },
  methods: {
    async load(usePreset) {
      const id = this.data.matchId;
      if (!id) return;
      const seq = this.loadSeq = (this.loadSeq || 0) + 1;
      const changed = this.loadedId !== id;
      const pre = usePreset === true && this.data.preset && this.data.preset.matchId === id ? this.data.preset : null;
      this.loaded = true; this.loadedId = id;
      if (changed) this.setData({ st: null, err: '' });
      if (!pre) this.setData({ loading: true });
      try {
        const st = pre ? Object.assign({}, pre) : await cloud.call('matchState', { matchId: id });
        if (seq !== this.loadSeq || this.data.matchId !== id) return;
        const sides = st.sides || {};
        // 谁都能看这张卡（2026-12-18 用户要求，原来只给相关的人看）：旁观的人只看锁定状态，按钮按云端给的权限出，改分原因云端已按人过滤
        const nextSt = Object.assign(st, {
          sideA: sideText(sides.a), // 没确认的一方写「未锁定」：比分录了就生效，确认只用来锁定，写「待确认」像是还没生效（2026-12-08）
          sideB: sideText(sides.b),
        });
        this.setData({ st: nextSt, err: '', loading: false });
        if (typeof this.triggerEvent === 'function') this.triggerEvent('state', nextSt);
      } catch (e) { if (seq === this.loadSeq && this.data.matchId === id) this.setData({ err: e.message, loading: false }); }
    },
    // 防连点：弹窗确认、选原因、云端提交、刷新全程加锁，结束后释放
    once(name, fn) {
      if (this[name]) return undefined;
      this[name] = true;
      const done = () => { this[name] = false; };
      return Promise.resolve().then(fn).then((v) => { done(); return v; }, (e) => { done(); throw e; });
    },
    confirm() {
      if (this.data.busy) return undefined;
      return this.once('actLock', async () => {
        // 确认后就锁定了：先弹窗再看一眼比分，点「确认无误」才提交（2026-12-09 用户要求）
        const go = await new Promise((done) => wx.showModal({
          title: '确认这场比分？', content: confirmText(this.data.board, locksNow(this.data.st)),
          cancelText: '再看看', confirmText: '确认无误', confirmColor: '#6E6EA3',
          success: (x) => done(!!x.confirm), fail: () => done(false),
        }));
        if (!go || this.data.busy) return;
        this.setData({ busy: true });
        try {
          await cloud.call('confirmResult', { matchId: this.data.matchId });
          wx.showToast({ title: '已确认', icon: 'success' });
          await this.load();
        } catch (e) { wx.showModal({ title: '无法确认', content: e.message, showCancel: false }); }
        finally { this.setData({ busy: false }); }
      });
    },
    /* ---------- 比分纠错 ---------- */
    // 活动比赛在场次里改（自动沿用本场规则）
    edit() {
      const st = this.data.st;
      if (st.drawId) wx.navigateTo({ url: `/pkg-manage/score/score?drawId=${st.drawId}&key=${st.drawKey}` });
    },
    adminFix() {
      if (!(this.data.st && this.data.st.canAdminFix)) return noRight('只有管理员可以更正比分');
      wx.navigateTo({ url: `/pkg-manage/correct/correct?matchId=${this.data.matchId}&mode=admin` });
    },
    requestChange() { wx.navigateTo({ url: `/pkg-manage/correct/correct?matchId=${this.data.matchId}&mode=request` }); },
    async act(action, data, okText) {
      if (this.data.busy) return null; // 防重复点击（云函数里还有原子领取，重复处理只会生效一次）
      this.setData({ busy: true });
      try {
        const r = await cloud.call(action, data);
        if (okText && !r.needConfirm) wx.showToast({ title: okText, icon: 'none' });
        return r;
      } catch (e) { wx.showModal({ title: '操作失败', content: e.message, showCancel: false }); return null; }
      finally { this.setData({ busy: false }); }
    },
    // 改分申请处理完：刷新这张卡；采用了新比分的，告诉所在页面重读比分（不然记分牌还是旧的）
    async settled(changed) {
      await this.load();
      if (changed) this.triggerEvent('changed');
    },
    respond(e) {
      if (this.data.busy || !this.data.st || !this.data.st.request) return undefined;
      const accept = e.currentTarget.dataset.v === '1';
      return this.once('actLock', async () => {
        const note = accept ? '' : await pick.reason('decline', '拒绝修改的原因');
        if (note === null) return;
        const r = await this.act('respondScoreChange', { requestId: this.data.st.request.id, accept, note }, accept ? '已同意，新比分生效' : '已拒绝，保留原比分');
        if (r) await this.settled(accept);
      });
    },
    rule(e) {
      if (this.data.busy || !this.data.st || !this.data.st.request) return undefined;
      const accept = e.currentTarget.dataset.v === '1';
      return this.once('actLock', async () => {
        const reason = await pick.reason('rule', accept ? '裁定：采用新比分' : '裁定：保留原比分');
        if (!reason) return;
        const data = { requestId: this.data.st.request.id, accept, reason };
        let r = await this.act('ruleScoreChange', data, accept ? '已裁定，新比分生效' : '已裁定，保留原比分');
        if (r && r.needConfirm) {
          // 会改变后续已录分的比赛：明确列出影响，确认后才执行（受影响的比分作废并留档）
          const list = r.impact.map((x) => `${x.stage}：${x.a} vs ${x.b} ${x.score}`).join('\n');
          const ok = await new Promise((res) => wx.showModal({
            title: '会影响后续比赛', content: `采用新比分后，下面已录分的比赛对阵会变化，比分将作废：\n${list}`,
            confirmText: '确认裁定', confirmColor: '#e5484d', success: (x) => res(!!x.confirm), fail: () => res(false),
          }));
          if (!ok) return;
          r = await this.act('ruleScoreChange', Object.assign(data, { confirmImpact: true }), '已裁定，后续比赛已重新安排');
        }
        if (r) await this.settled(accept);
      });
    },
    cancelRequest() {
      if (this.data.busy || !this.data.st || !this.data.st.request) return undefined;
      return this.once('actLock', async () => {
        const r = await this.act('cancelScoreChange', { requestId: this.data.st.request.id }, '已撤回');
        if (r) await this.load();
      });
    },

    revoke() {
      if (this.data.busy) return undefined;
      if (!canRevoke(this.data.st, this.data.revocable)) return noRight('只有管理员或活动发起人可以撤销');
      return this.once('actLock', async () => {
        const confirmed = await new Promise((done) => wx.showModal({
          title: '撤销这场比赛的赛果？',
          content: '比分会被删除，战绩、排名、水平分和后面的对阵随之更新，已有的确认不再生效。',
          confirmText: '撤销', confirmColor: '#e5484d',
          success: (r) => done(!!r.confirm), fail: () => done(false),
        }));
        if (!confirmed) return;
        this.setData({ busy: true });
        try {
          let res = await cloud.call('revokeMatch', { matchId: this.data.matchId });
          if (res.needConfirm) {
            // 管理员撤销会推翻后续已录分的比赛：列出影响，确认后才执行（不用填原因，照样留档）
            const lines = (res.impact || []).map((x) => `${x.stage}：${x.a} vs ${x.b} ${x.score}`).join('\n');
            const go = await new Promise((done) => wx.showModal({
              title: '会影响后续比赛', content: `撤销后，下面已录分的比赛比分将作废：\n${lines}`,
              confirmText: '确认撤销', confirmColor: '#e5484d', success: (x) => done(!!x.confirm), fail: () => done(false),
            }));
            if (!go) return;
            res = await cloud.call('revokeMatch', { matchId: this.data.matchId, confirmImpact: true });
            if (res.needConfirm || res.needReason) { wx.showToast({ title: '比分刚刚有变动，请重试', icon: 'none' }); await this.load(); return; }
          }
          if (res.needReason) {
            // 发起人撤销已确认 / 弃权退赛 / 影响后续场次的比分：必须选原因；有影响时先列出并确认
            const impact = res.impact || [];
            if (impact.length) {
              const lines = impact.map((x) => `${x.stage}：${x.a} vs ${x.b} ${x.score}`).join('\n');
              const go = await new Promise((done) => wx.showModal({
                title: '会影响后续比赛', content: `撤销后，下面已录分的比赛比分将作废：\n${lines}`,
                confirmText: '继续', confirmColor: '#e5484d', success: (x) => done(!!x.confirm), fail: () => done(false),
              }));
              if (!go) return;
            }
            const reason = await pick.reason('fix', '撤销原因（会留档）');
            if (!reason) return;
            res = await cloud.call('revokeMatch', { matchId: this.data.matchId, reason, confirmImpact: true });
            if (res.needReason) { wx.showToast({ title: '比分刚刚有变动，请重试', icon: 'none' }); await this.load(); return; }
          }
          wx.showToast({ title: '已撤销', icon: 'success' });
          this.triggerEvent('revoked');
        } catch (err) {
          wx.showModal({ title: '撤销失败', content: err.message, showCancel: false });
        } finally {
          this.setData({ busy: false });
        }
      });
    },
  },
});
