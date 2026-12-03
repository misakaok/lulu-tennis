// 成长档案 · 训练打卡（只有本人可见）：打卡统计、按月高频短板 Top3、最近的打卡。
//   打卡记录只存本机（pkg-manage/utils/training.js，按账号，退出成员身份随 clearProtected 清掉）；
//   短板 Top3 合并训练打卡和私人比赛记录的标签，私人记录只经 utils/archive.js 读（先用 60 秒内存里的）。
//   2026-12-03 从成长档案页搬过来（成长档案只留入口格子）。
const A = require('../../utils/archive');
const db = require('../../utils/db');
const haptic = require('../../utils/haptic');
const TR = require('../utils/training');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

Page({
  data: {
    tr: null, weak: null, weakYm: '',
    drillOpts: TR.DRILLS, durOpts: TR.DURATIONS, rateOpts: TR.RATINGS, weakTagOpts: TR.WEAK_TAGS,
    trSheet: false, trForm: { drill: 'serve', minutes: 60, score: 4, weakTags: [] }, trWeakMap: {},
  },

  onLoad() {
    wx.hideShareMenu(); // 私人档案不能分享
    this.growthList = (A.peek && A.peek()) || [];
    this.refresh();
    // 私人比赛记录只用来汇总短板标签：读不到不影响打卡
    A.list().then((list) => { this.growthList = list || []; this.refresh(); })
      .catch((e) => console.warn('[训练打卡] 私人记录读取失败', e && e.message));
  },
  uid() { return (db.cachedOpenid && db.cachedOpenid()) || ''; },

  refresh() {
    const day = today(), logs = TR.loadLogs(this.uid());
    const weak = TR.weaknessTop3(this.growthList || [], logs, this.data.weakYm || day.slice(0, 7));
    this.setData({ tr: TR.trainingSummary(logs, day), weak, weakYm: weak.ym });
  },

  pickWeakMonth(e) {
    const ym = e.currentTarget.dataset.ym;
    if (!ym || ym === this.data.weakYm) return;
    haptic.light();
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
    const t = today();
    const r = TR.addLog(this.uid(), Object.assign({ date: t }, this.data.trForm), t);
    if (!r.ok) { wx.showToast({ title: r.msg || '保存失败', icon: 'none' }); return; }
    this.setData({ trSheet: false, weakYm: t.slice(0, 7) }, () => this.refresh());
    wx.showToast({ title: '训练打卡已记录', icon: 'success' });
  },
  removeTrain(e) {
    const id = e.currentTarget.dataset.id, uid = this.uid();
    if (!id || !uid) return;
    wx.showModal({
      title: '删除这条训练打卡？',
      content: '删除后本月训练时长和短板统计会自动更新。',
      confirmText: '删除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm) return;
        TR.removeLog(uid, id);
        this.refresh();
      },
    });
  },
});
