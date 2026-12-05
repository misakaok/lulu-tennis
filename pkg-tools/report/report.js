// 球风与年度数据二级页：集中展示年度战报卡（可本地生成海报图存相册）、五维球风雷达、年度打球黄绿热力图、关键分统计、对手与拍档、双打搭档表。
//   所有数据均由正式比赛比分实时计算，不接微信转发或社交分享接口。
const nav = require('../../utils/nav');
const db = require('../../utils/db');
const PV = require('../../utils/player');
const Poster = require('../utils/poster');
const Mask = require('../utils/mask');
const P = require('../../utils/photo');
const PRV = require('../../utils/privacy');
const haptic = require('../../utils/haptic');

const ANIM_MS = 750; // 等级走势柱子入场播完的时间：0.15s 开始、0.7s 结束（report.wxss 的 .tr-grow）

// 本人还没设资料：照样画出锁着的球风数据（灰色头像、「未设置资料」、雷达「已打 0 / 5 场」），不留空白页（2026-12-05 用户选的）
function noProfileView(uid) {
  return {
    profile: { uid, name: '未设置资料', none: true }, level: { match: '待定级' }, stats: { wl: '暂无' },
    style: PV.styleView([], uid, '', null, null, null), trend: null, heatmap: null, clutch: null, relations: null, partners: null,
  };
}

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

Page({
  data: {
    loading: true, view: null, annual: null, hmPick: '',
    topAxisIdx: -1, hasClutchMetrics: false,
    posterOpen: false, posterBusy: false, posterReady: false,
    isSelf: false, // 战报图只给本人生成（2026-11-26 用户确认）：看别人的页面不显示「生成战报图」
  },

  onLoad(options) {
    wx.hideShareMenu({ fail() {} });
    const myCached = db.cachedOpenid ? db.cachedOpenid() : '';
    this.uid = decodeURIComponent((options && options.uid) || '') || myCached;
    this.myId = myCached;
    if (!this.uid) { this.setData({ loading: false }); return; }
    // 先用本机缓存画出来，再读云端共享数据更正
    this.render(db.cachedProfiles(), db.cachedPlayersFull(), db.cachedMatches());
    this.load();
  },

  async load() {
    try {
      const [players, matches, myId] = await Promise.all([
        db.playersShared(), db.matchesShared(), db.myOpenid ? db.myOpenid().catch(() => this.myId || '') : Promise.resolve(this.myId || ''),
      ]);
      this.myId = myId || this.myId || '';
      this.freshProfiles = db.profilesOf(players) || {}; // 这次云端的最新资料（战报图的拍档、对手只认它）
      // 先用本机缓存画的柱子还在升：等停了再更正。云端结果有一点不一样就要整页重画（含 371 格热力图），
      //   和柱子同时进行时安卓上会顿一下（2026-12-05）；一样的话 render 本来就不重画
      const wait = this.animUntil ? this.animUntil - Date.now() : 0;
      if (wait > 0) await new Promise((res) => { this.holdTimer = setTimeout(res, wait); });
      if (this.unloaded) return;
      this.render(db.profilesOf(players), players, matches);
    } catch (e) { console.error(e); }
    if (this.data.loading) this.setData({ loading: false });
  },

  render(profiles, players, matches) {
    if (!this.uid) return;
    const isSelf = !!this.myId && this.myId === this.uid;
    let v = PV.playerView(profiles, players, matches, this.uid);
    if (!v.profile) {
      if (!isSelf) return; // 别人没设资料：照旧显示「暂无球员数据」
      v = noProfileView(this.uid);
    }
    const year = (v.heatmap && v.heatmap.year) || String(new Date().getFullYear());
    const annual = v.profile.none ? null : PV.annualView(v, matches, this.uid, v.profile.name, year, null); // 不带年度装备（2026-12-03 用户要求：战报页和战报图都不显示）
    this.annual = annual; // 完整年度摘要留给本机 Canvas 海报使用
    // 视图层只传 WXML 展示所需的精简字段，避免把 annual.style（重复雷达 SVG）再传一遍
    const annualShown = annual ? {
      year: annual.year, played: annual.played, rate: annual.rate,
      days: annual.days, bestStreak: annual.bestStreak,
      hasPlay: annual.played > 0, // 今年还没打过：不放「生成战报图」（画出来全是 0）
    } : null;
    let topAxisIdx = -1;
    if (v.style && v.style.unlocked && v.style.axes && v.style.axes.length) {
      topAxisIdx = 0;
      for (let i = 1; i < v.style.axes.length; i++) {
        if (v.style.axes[i].v > v.style.axes[topAxisIdx].v) topAxisIdx = i;
      }
    }
    const hasClutchMetrics = !!(v.clutch && (v.clutch.tb.played || v.clutch.tight.played || v.clutch.comeback.played));
    const view = {
      profile: v.profile,
      level: v.level,
      stats: v.stats,
      trend: v.trend,
      style: v.style,
      heatmap: v.heatmap,
      clutch: v.clutch,
      relations: v.relations,
      partners: v.partners,
    };
    // 标题只写「球风数据」：名字在下面的头卡里已经有了，「XX 的球风数据」在安卓上被右上角胶囊挤成「XX 的球…」（2026-12-05）
    const title = '球风数据';
    if (title !== this.lastTitle) { this.lastTitle = title; wx.setNavigationBarTitle({ title }); }
    // 云端返回与本机缓存完全一致时跳过第二次全量 setData，避免 371 格热力图与柱状图重复重绘
    const sig = JSON.stringify([isSelf, annualShown, topAxisIdx, hasClutchMetrics, view]);
    if (sig === this.renderedSig) return;
    this.renderedSig = sig;
    if (!this.animUntil && view.trend) this.animUntil = Date.now() + ANIM_MS; // 第一次画出柱子：入场从这时开始播
    this.setData({
      loading: false,
      isSelf,
      annual: annualShown,
      topAxisIdx,
      hasClutchMetrics,
      view,
      hmPick: '',
    });
  },

  hmTap(e) {
    const { md, n, lv } = (e.target && e.target.dataset) || {}; // 外层统一接点击：点到月份字、格子间隙时没有 md，不处理
    if (Number(lv) < 0 || !md) return;
    const cnt = Number(n) || 0;
    this.setData({ hmPick: cnt ? `${md} · 打了 ${cnt} 场` : `${md} · 无正式比赛` });
  },

  openPlayer(e) {
    const u = e.currentTarget.dataset.uid;
    if (!u) return;
    const me = this.myId || (db.cachedOpenid ? db.cachedOpenid() : '');
    if (me && u === me) wx.switchTab({ url: '/pages/me/me' });
    else nav.go('/pages/player/player?uid=' + encodeURIComponent(u));
  },

  /* ---------- 纯本机 Canvas 生成年度战报长图并保存到相册 ---------- */
  onUnload() { this.unloaded = true; if (this.holdTimer) clearTimeout(this.holdTimer); this.stopPosterTimer(); },
  stopPosterTimer() { if (this.posterTimer) { clearTimeout(this.posterTimer); this.posterTimer = null; } },

  // 战报图会存进相册、转发出去：只画通过检测、正在公开的照片，检测中的新照片（P.ownSrc）不画。
  //   照片只认这次云端读到的最新资料（freshProfiles，没同意公开展示的不带 photo）：本机缩略图 24 小时内确认过就先显示（utils/photo.js），
  //   但外传的图不能用本机缓存的旧资料判断（2026-12-05）。还没读到就不画照片
  async resolvePosterAvatar() {
    const prof = this.freshProfiles && this.freshProfiles[this.uid];
    const fileID = (prof && prof.photo) || '';
    if (!fileID) return null;
    const src = P.peek(fileID) || await P.resolve(fileID).catch(() => '');
    return { src, fileID };
  },

  // 战报图里的「最佳拍档」「常打对手」：没同意公开展示的写「球友」（本人照常，pkg-tools/utils/mask.js）
  posterAnnual() {
    const a = this.annual;
    if (!a) return null;
    // 统计身份：有账号是用户 ID，旧名字是「n:名字」；更早的记录没有统计身份时 key 就是名字本身，也按旧名字算
    const idOf = (x) => (!x.key || x.key === x.name ? 'n:' + x.name : x.key);
    const people = [a.bestMate, a.mostOpp].filter(Boolean).map((x) => {
      const id = idOf(x);
      return { id, uid: id.indexOf('n:') === 0 ? '' : id, name: x.name };
    });
    // 本机记着的授权可能是旧的：没拿到这次云端的最新资料时，拍档、对手一律写「球友」
    const nameOf = Mask.masker(people, this.freshProfiles || {}, this.myId || '');
    const swap = (x) => (x ? Object.assign({}, x, { name: nameOf(idOf(x)) }) : x);
    return Object.assign({}, a, { bestMate: swap(a.bestMate), mostOpp: swap(a.mostOpp) });
  },

  openPoster() {
    if (!this.annual || !(this.annual.played > 0)) return;
    if (!this.myId || this.myId !== this.uid) return; // 只有本人能生成
    haptic.light();
    this.stopPosterTimer();
    this.posterPath = '';
    const seq = this.posterSeq = (this.posterSeq || 0) + 1;
    const avatarP = this.resolvePosterAvatar().catch(() => null);
    const draw = (tries) => {
      if (seq !== this.posterSeq || !this.data.posterOpen) return;
      const q = wx.createSelectorQuery().in(this);
      q.select('#poster-cv').fields({ node: true, size: true }).exec(async (res) => {
        if (seq !== this.posterSeq || !this.data.posterOpen) return;
        const node = res && res[0] && res[0].node;
        if (!node) {
          // 安卓较慢机型上 wx:if 刚挂载的 2d 画布节点可能晚一帧就绪，短暂重试
          if (tries < 3) { this.posterTimer = setTimeout(() => draw(tries + 1), 60); return; }
          this.setData({ posterBusy: false });
          wx.showToast({ title: '当前微信版本暂不支持画布导出', icon: 'none' });
          return;
        }
        try {
          const avatar = await avatarP;
          if (seq !== this.posterSeq || !this.data.posterOpen) return;
          const annual = this.posterAnnual();
          if (!annual) { this.setData({ posterBusy: false }); return; }
          const filePath = await Poster.render(node, annual, todayStr(), avatar);
          if (seq !== this.posterSeq || !this.data.posterOpen) return;
          this.posterPath = filePath;
          this.setData({ posterBusy: false, posterReady: true });
        } catch (err) {
          console.error(err);
          if (seq !== this.posterSeq || !this.data.posterOpen) return;
          this.setData({ posterBusy: false });
          wx.showToast({ title: '生成失败，请重试', icon: 'none' });
        }
      });
    };
    this.setData({ posterOpen: true, posterBusy: true, posterReady: false }, () => {
      if (typeof wx.nextTick === 'function') wx.nextTick(() => draw(0));
      else this.posterTimer = setTimeout(() => draw(0), 40);
    });
  },

  // 弹层内容拦住点击、什么都不做：catchtap 写空字符串拦不住，点里面的选项会冒泡到遮罩把弹层关掉
  noop() {},
  closePoster() {
    this.posterSeq = (this.posterSeq || 0) + 1;
    this.stopPosterTimer();
    this.setData({ posterOpen: false, posterBusy: false });
  },

  previewPoster() {
    if (!this.posterPath) return;
    wx.previewImage({ urls: [this.posterPath], current: this.posterPath });
  },

  savePoster() {
    if (!this.posterPath) { wx.showToast({ title: '战报图还在生成中', icon: 'none' }); return; }
    wx.saveImageToPhotosAlbum({
      filePath: this.posterPath,
      success: () => {
        haptic.medium();
        wx.showToast({ title: '已保存到相册', icon: 'success' });
      },
      fail: (err) => {
        if (PRV.isDenied(err)) { PRV.stopped(); return; }
        const msg = String((err && err.errMsg) || '');
        if (/cancel/i.test(msg)) return;
        if (!PRV.isUndeclared(err) && /auth deny|authorize/i.test(msg)) {
          wx.showModal({
            title: '需要相册权限',
            content: '请在设置中开启「保存到相册」权限，开启后再点保存即可。',
            confirmText: '去设置',
            success: (r) => { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        wx.showToast({ title: '保存失败，可点大图长按保存', icon: 'none' });
      },
    });
  },
});
