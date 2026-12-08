// 成员管理（仅管理员；管理员身份由云函数环境变量 ADMIN_OPENIDS 决定，云函数逐个操作校验）
//   待审核：批准 / 拒绝（填原因）   成员：移除（填原因，立即生效，不删历史记录）
//   邀请：生成一次性邀请码（可「发给球友」发带码的卡片，或复制码）（「历史球友」导入 2026-12-03 删掉了；以前导入的成员仍标「历史球友导入」）
//   运营统计：活动时段/水平成局率、成员近 30/90 天活跃出勤、年度结构化报表与 CSV 一键复制
const cloud = require('../../utils/cloud');
const db = require('../../utils/db');
const pick = require('../../utils/pick');
const { segSwitch } = require('../../utils/seg'); // 分段切换：先移滑块，这一帧画完再换内容（安卓上不顿）
const { copyFail } = require('../../utils/privacy'); // 剪切板是隐私接口：没同意隐私指引就停止这次复制
const SHARE_IMAGE = require('../../utils/share-card').FALLBACK; // 分享卡片封面（不指定时微信截页面顶部，有时截成空白）
const Ops = require('../utils/ops');
const P = require('../../utils/photo');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const MAIN_TABS = ['pending', 'active', 'invite', 'ops']; // 「历史球友」分页 2026-12-03 删掉了（升级早已完成）
const ACTIVE_PAGE = 10; // 成员列表默认显示 10 人，上拉触底每次再加载 10 人（2026-12-03 用户要求；不放「加载更多」条）
const MORE_MS = 600; // 上拉后先显示跳动的小点，约 0.6 秒再出下一批（和排行榜一样）
const OPS_TABS = [
  { value: 'draws', label: '成局率' },
  { value: 'members', label: '出勤活跃' },
  { value: 'export', label: '年度导出' },
];
const OPS_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'active30', label: '近30天活跃' },
  { value: 'warm', label: '31~90天' },
  { value: 'cold', label: '90天未出勤' },
];

Page({
  data: {
    tab: 'pending', tabIdx: 0, d: null, loading: true, lastInvite: '',
    activeList: [], activeMore: false, activeLoading: false, noGender: 0, onlyNoGender: false,
    // 运营统计标签页
    opsTabs: OPS_TABS, opsTab: 'draws', opsTabIdx: 0,
    opsFilters: OPS_FILTERS, opsFilter: 'all', opsMembers: [], opsMore: false, opsLoading: false, opsCount: 0,
    opsReport: null, opsYear: new Date().getFullYear(),
    opsExpKind: 'summary', opsExpText: '',
  },
  // 「我的」页的「成员管理」（没有待审核时进「成员」）、「邀请球友」「运营统计」格子：直接打开对应的分页（onShow 里照常读运营统计）
  onLoad(o) {
    const tab = o && o.tab;
    if (tab === 'active' || tab === 'invite' || tab === 'ops') this.setData({ tab, tabIdx: MAIN_TABS.indexOf(tab) });
  },
  onShow() {
    this.load();
    db.playersShared().catch(() => {}); // 头像按最新球员资料找照片（只有公开展示的人有）；60 秒内读过就直接用内存里的
    if (this.data.tab === 'ops') this.loadOps(true);
  },
  onPullDownRefresh() {
    require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    const tasks = [this.load()];
    if (this.data.tab === 'ops') tasks.push(this.loadOps(true));
    Promise.all(tasks).then(() => wx.stopPullDownRefresh());
  },
  // 先用 60 秒内读到过的成员列表马上显示（活动详情、创建活动页给管理员预读过），再实时读一次更正（2026-11-24 用户嫌打开慢）
  async load() {
    const pre = !this.d && cloud.peek('listMembers');
    if (pre) { this.d = pre; this.setData(Object.assign({ d: pre, loading: false }, this.activeView()), () => this.fillScreen()); }
    try {
      const d = await cloud.fresh('listMembers');
      this.d = d;
      this.setData(Object.assign({ d, loading: false }, this.activeView()), () => this.fillScreen());
      if (this.opsRaw) this.computeOps(this.data.opsYear);
    } catch (e) {
      this.setData({ loading: false });
      // 已经显示着成员名单（之前读到的、或内存里的）：刷新失败（比如审核、移除后重新读取时网络不好）只轻提示、保留名单，
      //   不再整页退出；从来没读到过（不是管理员、网络不通）才提示打不开并返回
      if (this.d) { wx.showToast({ title: e.message || '刷新失败，请下拉重试', icon: 'none' }); return; }
      wx.showModal({ title: '无法打开', content: e.message, showCancel: false, success: () => wx.navigateBack() });
    }
  },
  setTab(e) {
    const v = e.currentTarget.dataset.v;
    const idx = MAIN_TABS.indexOf(v);
    this.stopMore();
    // tabIdx 只给分段的滑块和选中的字用：先动，这一帧画完再换下面的内容
    segSwitch(this, { tabIdx: idx >= 0 ? idx : 0 }, () => {
      this.setData({ tab: v }, () => this.fillScreen());
      if (v === 'ops') this.loadOps();
    });
  },

  /* ---------- 运营统计（成局率 / 出勤活跃 / 年度导出） ---------- */
  async loadOps(force) {
    if (!force && this.opsRaw) { this.computeOps(this.data.opsYear); return; }
    const seq = this.opsSeq = (this.opsSeq || 0) + 1;
    // 先画出来，再静默读共享数据更正：这次启动已经读到过就用内存里的共享数据（只读），还没读到过才读本机缓存（2026-12-08 提速）
    if (!this.opsRaw) {
      const now = db.sharedNow ? db.sharedNow() : null;
      this.opsRaw = {
        draws: (db.firstDraws ? db.firstDraws() : db.cachedDraws && db.cachedDraws()) || [],
        matches: (now ? now.official : db.cachedMatches && db.cachedMatches()) || [],
        players: (now ? now.players : db.cachedPlayersFull && db.cachedPlayersFull()) || [],
        stops: (cloud.peek('cupList') && cloud.peek('cupList').list) || [],
        dropped: (cloud.peek('opsDroppedDraws') && cloud.peek('opsDroppedDraws').list) || [],
      };
      this.computeOps(this.data.opsYear);
    }
    try {
      const [draws, matches, players, cupRes, dropRes] = await Promise.all([
        db.drawsShared().catch(() => db.cachedDraws()),
        db.matchesShared().catch(() => db.cachedMatches()),
        db.playersShared().catch(() => db.cachedPlayersFull()),
        cloud.cached('cupList').catch(() => null),
        cloud.cached('opsDroppedDraws').catch(() => null), // 旧版云函数没有这个操作：只是不算删掉的
      ]);
      if (seq !== this.opsSeq) return;
      this.opsRaw = {
        draws: draws || [],
        matches: matches || [],
        players: players || [],
        stops: (cupRes && cupRes.list) || [],
        dropped: (dropRes && dropRes.list) || [],
      };
      this.computeOps(this.data.opsYear);
    } catch (e) {
      if (seq !== this.opsSeq) return;
      wx.showToast({ title: '运营数据读取失败', icon: 'none' });
    }
  },
  computeOps(year) {
    if (!this.opsRaw) return;
    const members = (this.d && this.d.active) || [];
    const report = Ops.opsReport(Object.assign({ today: todayStr(), year, members }, this.opsRaw));
    const opsExpText = this.pickOpsExport(report, this.data.opsExpKind);
    this.setData(Object.assign({ opsReport: report, opsYear: report.year, opsExpText }, this.opsView(report.memberRows)), () => this.fillScreen());
  },
  // 出勤明细：和成员列表一样先显示前 opsLimit 人（默认 10），上拉触底再加载（2026-12-04）；刷新保持已展开的人数，切筛选回到前 10 人
  opsView(rows = this.data.opsReport ? this.data.opsReport.memberRows : [], flt = this.data.opsFilter) {
    const list = this.filterOpsMembers(rows, flt), limit = this.opsLimit || ACTIVE_PAGE;
    return { opsMembers: list.slice(0, limit), opsMore: list.length > limit, opsCount: list.length };
  },
  filterOpsMembers(rows, flt) {
    const list = rows || [];
    if (flt === 'active30') return list.filter((m) => m.m30 >= 1);
    if (flt === 'warm') return list.filter((m) => m.tier === 'warm');
    if (flt === 'cold') return list.filter((m) => m.tier === 'cold');
    return list;
  },
  pickOpsExport(report, kind) {
    if (!report || !report.exports) return '';
    if (kind === 'members') return report.exports.membersCsv;
    if (kind === 'cup') return report.exports.cupCsv;
    return report.exports.summaryText;
  },
  setOpsTab(e) {
    const v = e.currentTarget.dataset.v;
    const idx = OPS_TABS.findIndex((x) => x.value === v);
    if (idx < 0 || v === this.data.opsTab) return;
    this.stopMore();
    segSwitch(this, { opsTabIdx: idx }, () => this.setData({ opsTab: v }, () => this.fillScreen()));
  },
  setOpsFilter(e) {
    const v = e.currentTarget.dataset.v || 'all';
    if (v === this.data.opsFilter) return;
    this.stopMore();
    this.opsLimit = ACTIVE_PAGE;
    this.setData(Object.assign({ opsFilter: v }, this.opsView(undefined, v)), () => this.fillScreen());
  },
  setOpsYear(e) {
    const y = Number(e.currentTarget.dataset.v);
    if (!y || y === this.data.opsYear) return;
    this.computeOps(y);
  },
  setOpsExpKind(e) {
    const k = e.currentTarget.dataset.v || 'summary';
    if (k === this.data.opsExpKind) return;
    this.setData({ opsExpKind: k, opsExpText: this.pickOpsExport(this.data.opsReport, k) });
  },
  copyOpsExport() {
    const k = this.data.opsExpKind;
    const text = this.pickOpsExport(this.data.opsReport, k);
    if (!text) { wx.showToast({ title: '暂无可复制数据', icon: 'none' }); return; }
    const label = k === 'members' ? '出勤表' : k === 'cup' ? '积分表' : '年度汇总'; // 带对勾的提示最多显示 7 个字
    wx.setClipboardData({ data: text, fail: copyFail, success: () => { wx.showToast({ title: `已复制${label}`, icon: 'success' }); } });
  },

  // 成员列表：没填性别的数一下（含还没设置资料、但加入时留了昵称的），可以只看他们。
  // 先显示前 activeLimit 人（默认 10），上拉触底再加载；刷新数据（审核、移除、设置性别后）保持已经展开的人数，切「只看他们」回到前 10 人
  activeView(only = this.data.onlyNoGender) {
    const raw = (this.d && this.d.active) || [];
    const all = raw.filter((m) => m.admin).concat(raw.filter((m) => !m.admin)); // 管理员排最前（2026-12-04），各自保持云端给的顺序
    const missing = all.filter((m) => !m.gender && (m.nickname || m.name));
    const list = only ? missing : all, limit = this.activeLimit || ACTIVE_PAGE;
    const shown = list.slice(0, limit);
    // 按钮列：显示出来的人里有谁有照片 / 能被移除，才给这一列留位置
    return { activeList: shown, activeMore: list.length > limit, noGender: missing.length, onlyNoGender: only,
      colPhoto: shown.some((m) => m.hasPhoto), colRemove: shown.some((m) => !m.admin) };
  },
  toggleNoGender() { this.stopMore(); this.activeLimit = ACTIVE_PAGE; this.setData(this.activeView(!this.data.onlyNoGender), () => this.fillScreen()); },
  // 现在显示的、能上拉加载的列表：「成员」分页，或运营统计的「出勤活跃」
  pager() {
    if (this.data.tab === 'active') return 'active';
    if (this.data.tab === 'ops' && this.data.opsTab === 'members') return 'ops';
    return '';
  },
  onReachBottom() { const k = this.pager(); if (k) this.loadMore(k); },
  // 上拉：先显示跳动的小点，MORE_MS 后出下一批；now 为 true（不满一屏自动补）时马上出
  loadMore(kind, now) {
    if (!this.data[kind + 'More'] || this.moreTimer) return; // 正在加载这一批：不重复触发
    const step = () => {
      this.moreTimer = null;
      if (kind === 'ops') {
        this.opsLimit = (this.opsLimit || ACTIVE_PAGE) + ACTIVE_PAGE;
        this.setData(Object.assign({ opsLoading: false }, this.opsView()), () => this.fillScreen());
      } else {
        this.activeLimit = (this.activeLimit || ACTIVE_PAGE) + ACTIVE_PAGE;
        this.setData(Object.assign({ activeLoading: false }, this.activeView()), () => this.fillScreen());
      }
    };
    if (now === true) { step(); return; }
    this.setData({ [kind + 'Loading']: true });
    this.moreTimer = setTimeout(step, MORE_MS);
  },
  stopMore() {
    if (this.moreTimer) { clearTimeout(this.moreTimer); this.moreTimer = null; }
    if (this.data.activeLoading || this.data.opsLoading) this.setData({ activeLoading: false, opsLoading: false });
  },
  onUnload() { if (this.moreTimer) clearTimeout(this.moreTimer); },
  // 页面滚不动就触发不了上拉：大屏手机上 10 人可能不满一屏，这时直接再加载，直到能滚动或全部显示完
  fillScreen() {
    const k = this.pager();
    if (!k || !this.data[k + 'More'] || typeof wx.createSelectorQuery !== 'function') return;
    wx.createSelectorQuery().select('.page').boundingClientRect((r) => {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      if (r && win && r.height <= win.windowHeight + 40 && this.pager() === k) this.loadMore(k, true);
    }).exec();
  },
  // 点名字一栏：菜单里「复制用户 ID」（openid）：设置管理员时粘贴到云函数环境变量 ADMIN_OPENIDS，避免手抄出错。
  //   不常用，2026-12-04 从每行的按钮收进这里，给长名字和常用操作腾地方
  rowMenu(e) {
    const uid = e.currentTarget.dataset.uid;
    if (!uid) return;
    wx.showActionSheet({ itemList: ['复制用户 ID'], success: (r) => { if (r.tapIndex === 0) this.copyId(uid); } });
  },
  copyId(uid) {
    wx.setClipboardData({ data: uid, success: () => wx.showToast({ title: '已复制用户 ID', icon: 'none' }), fail: copyFail });
  },
  async run(action, data, ok) {
    if (this.busy) return;
    this.busy = true;
    try { const r = await cloud.call(action, data); if (ok) wx.showToast({ title: ok, icon: 'none' }); await this.load(); return r; }
    catch (e) { wx.showModal({ title: '操作失败', content: e.message, showCancel: false }); return null; }
    finally { this.busy = false; }
  },
  approve(e) { this.run('reviewMember', { uid: e.currentTarget.dataset.uid, approve: true }, '已批准'); },
  async reject(e) {
    const reason = await pick.reason('member', '拒绝原因（申请人会看到）');
    if (!reason) return;
    this.run('reviewMember', { uid: e.currentTarget.dataset.uid, approve: false, reason }, '已拒绝');
  },
  async remove(e) {
    const { uid, name } = e.currentTarget.dataset;
    const go = await new Promise((done) => wx.showModal({ title: `移除 ${name || '该成员'}`, content: '移除后立即不能使用，历史比分和记录保留。下一步选择原因。', confirmText: '继续', confirmColor: '#e5484d', success: (x) => done(x.confirm), fail: () => done(false) }));
    if (!go) return;
    const reason = await pick.reason('member', '移除原因');
    if (!reason) return;
    this.run('removeMember', { uid, reason }, '已移除');
  },
  // 替没选性别的成员补选（点已有的性别可以更正）；成员本人之后仍可在编辑资料里改。
  // 还没设置资料的（fresh）：先说明会用 TA 加入时的昵称替 TA 建好资料（云端 setMemberGender 建、留档）
  async setGender(e) {
    const { uid, name, gender, fresh } = e.currentTarget.dataset;
    if (fresh) {
      const go = await new Promise((done) => wx.showModal({
        title: `替 ${name} 建好资料？`, content: `TA 还没设置资料。选好性别后，会用 TA 加入时的昵称「${name}」替 TA 建好资料（会留档），之后就能报名、被选进积分；TA 以后可以在编辑资料里改昵称和性别。`,
        confirmText: '选性别', success: (x) => done(x.confirm), fail: () => done(false),
      }));
      if (!go) return;
    }
    wx.showActionSheet({
      alertText: `${name || '该成员'}的性别${gender ? '（现在是' + (gender === 'm' ? '男' : '女') + '）' : ''}`, itemList: ['男', '女'],
      success: (r) => this.run('setMemberGender', { uid, gender: r.tapIndex === 0 ? 'm' : 'f' }, '已保存'),
    });
  },
  // 照片已经过微信检测才公开；万一有不合适的，管理员可以移除（改回首字圆，留档），成员可以重新上传
  // 点头像看大图：列表里只显示缩略图，点开时才取原图（不在每行预取）；没照片、没公开的点了没反应
  async viewPhoto(e) {
    const fileID = P.fileOf(e.currentTarget.dataset.uid);
    if (!fileID || this.opening) return;
    this.opening = true;
    try {
      const url = (await P.full(fileID)) || (await P.resolve(fileID));
      if (url) wx.previewImage({ urls: [url], current: url, showmenu: false });
    } finally { this.opening = false; }
  },
  async clearPhoto(e) {
    const { uid, name } = e.currentTarget.dataset;
    const go = await new Promise((done) => wx.showModal({ title: `移除${name || '该成员'}的照片`, content: '移除后显示名字首字，TA 可以重新上传。', confirmText: '移除', confirmColor: '#e5484d', success: (x) => done(x.confirm), fail: () => done(false) }));
    if (go) this.run('adminClearPhoto', { uid }, '已移除照片');
  },
  restore(e) { this.run('reviewMember', { uid: e.currentTarget.dataset.uid, approve: true }, '已恢复为成员'); },
  // 一键清空「已拒绝 / 已移除」：只是从列表里收起，不删记录（云端 clearMemberHistory，留档）
  async clearOthers() {
    const n = ((this.d && this.d.others) || []).length;
    if (!n) return;
    const go = await new Promise((done) => wx.showModal({
      title: `清空这 ${n} 人？`, content: '只是不再显示在这里，不删除记录，TA 们仍然不能使用小程序。以后重新申请或用邀请码加入时，会照常出现在待审核或成员里。',
      confirmText: '清空', success: (x) => done(x.confirm), fail: () => done(false),
    }));
    if (go) this.run('clearMemberHistory', {}, '已清空');
  },
  async invite() {
    const r = await this.run('createInvite', { days: 7 }, '');
    if (r) { this.setData({ lastInvite: r.code, tab: 'invite', tabIdx: MAIN_TABS.indexOf('invite') }); wx.showToast({ title: '已生成，点「发给球友」', icon: 'none' }); }
  },
  copyCode(e) { wx.setClipboardData({ data: e.currentTarget.dataset.code, fail: copyFail, success: () => wx.showToast({ title: '邀请码已复制', icon: 'none' }) }); },
  revoke(e) { this.run('revokeInvite', { code: e.currentTarget.dataset.code }, '已作废'); },
  onShareAppMessage(e) {
    const code = (e && e.target && e.target.dataset && e.target.dataset.code) || this.data.lastInvite;
    return { title: '邀请你加入 LULU 网球', path: '/pages/gate/gate?invite=' + code, imageUrl: SHARE_IMAGE };
  },
});
