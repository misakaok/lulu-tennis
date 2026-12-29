// 成长档案 · 球场地图（只有本人可见）：去过的球场在地图上点亮。
//   参加过的活动按活动地点自动点亮；在外面打的球用地图选点自己点亮（云端 court_visits，只经 courtList / courtSave / courtRemove）。
//   合并、汇总在 pkg-manage/utils/courts.js。不能分享、不能存图，没有查看别人的入口；不用定位接口，只用地图选点（wx.chooseLocation）。
const A = require('../../utils/archive');
const db = require('../../utils/db');
const G = require('../utils/growth');
const CT = require('../utils/courts');

const ICON = '/pkg-manage/images/court-lit.png';
const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function markersOf(courts, focus) {
  return courts.map((c, i) => {
    const on = c.key === focus;
    return { id: i, latitude: c.location.latitude, longitude: c.location.longitude, iconPath: ICON, width: on ? 40 : 28, height: on ? 40 : 28, anchor: { x: 0.5, y: 0.5 }, zIndex: on ? 2 : 1 };
  });
}
function rowsOf(courts) {
  return courts.map((c) => ({
    key: c.key, name: c.name, address: c.address, count: c.count, fromDraw: c.fromDraw, fromMark: c.fromMark,
    sub: `${c.first.replace(/-/g, '/')} 第一次来` + (c.count > 1 ? ` · 去过 ${c.count} 次` : ''),
  }));
}

Page({
  data: {
    ready: false, error: '', has: false, sum: null, rows: [], markers: [], center: null, scale: 12,
    focus: '', sheet: null, // 点开的球场：{ key, name, address, visits }
    add: null, // 点亮前确认：{ name, address, date, near }
    today: '', saving: false, // today：日期选择器最晚能选到哪天，onShow 里按当天填
  },

  onLoad() {
    wx.hideShareMenu(); // 私人档案不能分享
    this.courts = [];
    this.early();
    this.load();
  },
  onShow() { const t = today(); if (t !== this.data.today) this.setData({ today: t }); }, // 过了零点切回来跟着变
  onPullDownRefresh() {
    require('../../utils/memo').invalidate();
    this.load().then(() => wx.stopPullDownRefresh());
  },

  // 先画：60 秒内读过的打卡（内存）+ 本机缓存的活动和战绩；之后照常读云端更正
  early() {
    try {
      const marks = A.peekCourts ? A.peekCourts() : null;
      const myId = (db.cachedOpenid && db.cachedOpenid()) || '';
      if (!marks || !myId || !db.cachedDraws || !db.cachedMatches) return;
      // 这次启动已经读到过活动和战绩就用内存里的共享数据（只读），不再读一遍本机存储（2026-12-08 提速）
      const now = db.sharedNow ? db.sharedNow() : null;
      this.show(CT.courtsOf(db.firstDraws ? db.firstDraws() : db.cachedDraws(), now ? now.official : db.cachedMatches(), myId, marks), false);
    } catch (e) { console.warn('[球场地图] 本机数据画不出来，等云端', e); }
  },

  async load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    try {
      const [myId, draws, matches, marks] = await Promise.all([db.myOpenid(), db.drawsShared(), db.matchesShared(), A.courts()]);
      if (seq !== this.loadSeq) return;
      this.show(CT.courtsOf(draws, matches, myId, marks), true);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      if (this.drawn) wx.showToast({ title: e.message || '网络异常，显示的是上次的记录', icon: 'none' });
      else this.setData({ error: e.message || '读取失败' });
    }
  },

  show(courts, ready) {
    const sig = JSON.stringify(courts);
    const same = sig === this.sig;
    this.courts = courts;
    this.sig = sig;
    this.drawn = true;
    if (same) { if (ready && !this.data.ready) this.setData({ ready: true }); return; }
    const focus = courts.some((c) => c.key === this.data.focus) ? this.data.focus : '';
    const first = courts[0];
    this.setData({
      ready: this.data.ready || ready, error: '', has: courts.length > 0,
      sum: CT.summary(courts, today()), rows: rowsOf(courts), markers: markersOf(courts, focus), focus,
      center: this.data.center || (first ? { latitude: first.location.latitude, longitude: first.location.longitude } : null),
      sheet: this.data.sheet ? this.sheetOf(this.data.sheet.key) : null,
    }, () => { if (!focus) this.fitAll(); });
  },
  // 移动地图只改 latitude / longitude / scale，不用 MapContext.moveToLocation：它属于定位接口，
  //   要声明 scope.userLocation（开发者工具会弹「需要在 app.json 中声明 permission」），球场地图不用定位
  moveTo(loc, scale) {
    // 地图被拖动过以后，再设成同一个中心不会生效：交替加一个极小的偏移（约 1 厘米）强制更新
    this.flip = !this.flip;
    const d = this.flip ? 1e-7 : 0;
    this.setData({ center: { latitude: loc.latitude + d, longitude: loc.longitude }, scale });
  },
  fitAll() {
    const pts = this.courts.map((c) => c.location);
    if (!pts.length) return;
    if (pts.length === 1) this.moveTo(pts[0], 15);
    else wx.createMapContext('cm', this).includePoints({ points: pts, padding: [60, 60, 60, 60] });
  },

  sheetOf(key) {
    const c = this.courts.find((x) => x.key === key);
    if (!c) return null;
    return {
      key, name: c.name, address: c.address, count: c.count,
      visits: c.visits.map((v) => ({
        id: v.id, src: v.src, date: v.date.replace(/-/g, '/'),
        what: v.src === 'draw' ? v.title : '自己点亮',
      })),
    };
  },
  focusOn(key) {
    const c = this.courts.find((x) => x.key === key);
    if (!c) return;
    this.setData({ focus: key, markers: markersOf(this.courts, key), sheet: this.sheetOf(key) });
    this.moveTo(c.location, 16);
  },
  tapRow(e) { this.focusOn(e.currentTarget.dataset.key); },
  tapMarker(e) {
    const c = this.courts[Number(e.detail.markerId)];
    if (c) this.focusOn(c.key);
  },
  closeSheet() { this.setData({ sheet: null }); },
  noop() {},

  removeVisit(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.saving) return;
    wx.showModal({
      title: '删除这次打卡？',
      content: '只删除这一次自己点亮的记录；参加活动自动点亮的不受影响。',
      confirmText: '删除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm || this.data.saving) return;
        this.setData({ saving: true });
        A.removeCourt(id)
          .then(() => { wx.showToast({ title: '已删除', icon: 'none' }); return this.load(); })
          .catch((err) => wx.showToast({ title: err.message || '删除失败', icon: 'none' }))
          .then(() => this.setData({ saving: false }));
      },
    });
  },

  // 点亮：只用地图选点（坐标 + 地图上的地点名称），不手写；保存时云端检测地点名称
  pick() {
    if (!this.data.ready) return;
    const E = require('../../utils/event');
    // 不传起始坐标：打开在已点亮的球场时，没选中新地点就点「确定」会记成旧位置（12-03 用户真机遇到点在成华区、记成武侯区）
    wx.chooseLocation({
      success: (r) => {
        const loc = E.locationOf(r);
        if (!loc) return;
        const place = E.placeOf(r);
        const near = CT.nearCourt(this.courts, loc);
        this.picked = { location: loc, place };
        // 确认弹层里画一张小地图，存之前能看清点的位置；地图上没选中具体地点（没有名称和地址）时明确提示
        this.setData({ add: {
          name: (place && (place.name || place.address)) || CT.NAMELESS, address: place && place.name && place.address !== place.name ? place.address : '',
          unnamed: !place, date: today(), near: near ? near.name : '', loc,
          markers: [{ id: 0, latitude: loc.latitude, longitude: loc.longitude, iconPath: ICON, width: 32, height: 32, anchor: { x: 0.5, y: 0.5 } }],
        } });
      },
      fail: (e) => {
        if (/cancel/.test(e.errMsg || '')) return;
        const PV = require('../../utils/privacy');
        if (PV.isDenied(e)) { PV.stopped(); return; }
        if (PV.isUndeclared(e)) { wx.showModal({ title: '无法打开地图', content: '小程序还没有声明使用位置信息，请联系管理员在后台「用户隐私保护指引」里补上。', showCancel: false }); return; }
        wx.showModal({ title: '无法打开地图', content: '请在小程序设置里允许使用位置信息。', showCancel: false });
      },
    });
  },
  onAddDate(e) { this.setData({ 'add.date': e.detail.value }); },
  closeAdd() { this.setData({ add: null }); },
  saveAdd() {
    const add = this.data.add, p = this.picked;
    if (!add || !p || this.data.saving) return;
    const c = G.cleanCourt({ date: add.date, location: p.location, place: p.place }, today());
    if (!c.ok) { wx.showToast({ title: c.msg, icon: 'none' }); return; }
    this.setData({ saving: true });
    wx.showLoading({ title: '保存中', mask: true });
    A.saveCourt(c.rec).then((r) => {
      wx.hideLoading();
      this.setData({ add: null, focus: '' });
      if (r && r.placeDropped) wx.showModal({ title: '已点亮', content: '地点名称没有通过内容检测，只保存了位置，地图上会显示为「' + CT.NAMELESS + '」。', showCancel: false });
      else wx.showToast({ title: add.near ? '又来打卡了' : '新球场已点亮', icon: 'success' });
      return this.load();
    }).catch((e) => { wx.hideLoading(); wx.showToast({ title: e.message || '保存失败', icon: 'none' }); })
      .then(() => this.setData({ saving: false }));
  },
  retry() { this.setData({ error: '' }); this.load(); },
});
