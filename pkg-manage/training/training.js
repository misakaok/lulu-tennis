// 成长档案 · 训练打卡（只有本人可见）：打卡统计、按月高频短板 Top3、最近的打卡。
//   打卡记录存云端（2026-12-04 从本机改过来）：经云函数按本人 OPENID 读写（utils/archive.js），手机上的旧记录先传上去（TR.uploadLocal）。
//   短板 Top3 合并训练打卡和私人比赛记录的标签，私人记录只经 utils/archive.js 读（先用 60 秒内存里的）。
//   2026-12-03 从成长档案页搬过来（成长档案只留入口格子）。
const A = require('../../utils/archive');
const db = require('../../utils/db');
const TR = require('../utils/training');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

Page({
  data: {
    tr: null, weak: null, weakYm: '', saving: false, error: '',
    drillOpts: TR.DRILLS, durOpts: TR.DURATIONS, rateOpts: TR.RATINGS, weakTagOpts: TR.WEAK_TAGS,
    trSheet: false, trForm: { drill: 'serve', minutes: 60, score: 4, weakTags: [] }, trWeakMap: {},
  },

  onLoad() {
    wx.hideShareMenu(); // 私人档案不能分享
    this.growthList = (A.peek && A.peek()) || [];
    const td = A.peekTraining && A.peekTraining(); // 60 秒内读过（成长档案页刚读）就先画
    if (td) { this.logs = td.logs; this.refresh(); }
    this.load();
    // 私人比赛记录只用来汇总短板标签：读不到不影响打卡
    A.list().then((list) => { this.growthList = list || []; if (this.logs) this.refresh(); })
      .catch((e) => console.warn('[训练打卡] 私人记录读取失败', e && e.message));
  },
  // 先把手机上的旧记录传上去，再读云端；失败时画过就轻提示、没画过显示读取失败和重试。
  //   保存、删除后会拿到最新的列表：同时还在读的旧结果作废（loadSeq 加一），不盖掉刚存的
  load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    return db.myOpenid()
      .then((uid) => TR.uploadLocal(uid))
      .then(() => A.training())
      .then((td) => { if (seq !== this.loadSeq) return; this.logs = td.logs; this.refresh(); })
      .catch((e) => {
        if (seq !== this.loadSeq) return;
        const msg = (e && e.message) || '网络异常，请稍后再试';
        if (this.logs) wx.showToast({ title: msg, icon: 'none' }); else this.setData({ error: msg });
      });
  },
  retry() { this.setData({ error: '' }); this.load(); },
  // 保存、删除成功后用云端最新的列表重画
  apply(td) { this.loadSeq = (this.loadSeq || 0) + 1; this.logs = td.logs; },

  refresh() {
    const day = today(), logs = TR.sortLogs(this.logs || []);
    const weak = TR.weaknessTop3(this.growthList || [], logs, this.data.weakYm || day.slice(0, 7));
    this.setData({ tr: TR.trainingSummary(logs, day), weak, weakYm: weak.ym, error: '' });
  },

  pickWeakMonth(e) {
    const ym = e.currentTarget.dataset.ym;
    if (!ym || ym === this.data.weakYm) return;
    this.setData({ weakYm: ym }, () => this.refresh());
  },
  openTrainSheet() {
    this.setData({ trSheet: true, trForm: { drill: 'serve', minutes: 60, score: 4, weakTags: [] }, trWeakMap: {} });
  },
  closeTrainSheet() { this.setData({ trSheet: false }); },
  // 弹层内容拦住点击、什么都不做：点里面的选项不冒泡到遮罩
  noop() {},
  setTrField(e) {
    const { k, v } = e.currentTarget.dataset;
    if (k !== 'drill' && k !== 'minutes' && k !== 'score') return;
    this.setData({ [`trForm.${k}`]: k === 'drill' ? v : Number(v) });
  },
  toggleWeakTag(e) {
    const tag = e.currentTarget.dataset.t;
    const cur = (this.data.trForm.weakTags || []).slice();
    const idx = cur.indexOf(tag);
    if (idx >= 0) cur.splice(idx, 1);
    else {
      if (cur.length >= 3) { wx.showToast({ title: '每次最多选 3 个复盘标签', icon: 'none' }); return; }
      cur.push(tag);
    }
    const map = {};
    cur.forEach((t) => { map[t] = true; });
    this.setData({ 'trForm.weakTags': cur, trWeakMap: map });
  },
  saveTrain() {
    if (this.data.saving || this.removing) return;
    const t = today();
    const log = Object.assign({ date: t }, this.data.trForm);
    this.setData({ saving: true });
    wx.showLoading({ title: '保存中', mask: true });
    A.saveTraining(log)
      .then(() => A.training()) // 写操作成功后内存缓存已作废：这里读到的是云端最新的
      .then((td) => {
        wx.hideLoading();
        this.apply(td);
        this.setData({ trSheet: false, weakYm: t.slice(0, 7) }, () => this.refresh());
        wx.showToast({ title: '训练打卡已记录', icon: 'success' });
      })
      .catch((e) => { wx.hideLoading(); wx.showToast({ title: (e && e.message) || '保存失败', icon: 'none' }); })
      .then(() => this.setData({ saving: false }));
  },
  removeTrain(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.removing || this.data.saving) return;
    wx.showModal({
      title: '删除这条训练打卡？',
      content: '删除后本月训练时长和短板统计会自动更新。',
      confirmText: '删除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm || this.removing) return;
        this.removing = true;
        wx.showLoading({ title: '删除中', mask: true });
        A.removeTraining(id)
          .then(() => A.training())
          .then((td) => { wx.hideLoading(); this.apply(td); this.refresh(); })
          .catch((err) => { wx.hideLoading(); wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' }); })
          .then(() => { this.removing = false; });
      },
    });
  },
});
