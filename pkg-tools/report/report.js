// 球风与年度数据二级页：集中展示年度战报卡（可本地生成海报图存相册）、五维球风雷达、年度打球黄绿热力图、对手与拍档、双打搭档表。
//   所有数据均由正式比赛比分实时计算，不接微信转发或社交分享接口。
const nav = require('../../utils/nav');
const db = require('../../utils/db');
const PV = require('../../utils/player');
const Poster = require('../utils/poster');
const Mask = require('../utils/mask');
const P = require('../../utils/photo');
const PRV = require('../../utils/privacy');

// 本人还没设资料：照样画出锁着的球风数据（灰色头像、「未设置资料」、雷达「已打 0 / 5 场」），不留空白页（2026-12-05 用户选的）
function noProfileView(uid) {
  return {
    profile: { uid, name: '未设置资料', none: true }, level: { match: '待定级' }, stats: { wl: '暂无' },
    style: PV.styleView([], uid, ''), trend: null, heatmap: null, relations: null, partners: null,
  };
}

// 打球热力图画在一块和卡片一样宽的画布上（单位 rpx，和 report.wxss 的 .hm-cv、左边星期列对齐）：每列 22（格子 18 + 间距 4），顶上 24 写月份。
//   不放进横向滚动区域（画布在里面有时裁不住，会盖住左边的星期、跑出卡片）：左右拖动时自己重画看得到的那一段
const HM = { col: 22, cell: 18, top: 24, gap: 4, radius: 4 };
const HM_COLORS = ['#EFEFF6', '#E9F5BE', '#C9E33A', '#A4C41B', '#587400']; // 同 .hm-lv0～4（图例照旧用这几个样式）
const HM_FUTURE = '#F6F6FB'; // 今天以后的日子：浅底、半透明
const HM_MONTH = '#70708C';
function rpxUnit() { // 1rpx 是多少 px
  try { const w = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).windowWidth; if (w > 0) return w / 750; } catch (e) {}
  return 0.5;
}
// 往当前路径里加一个圆角格子（不填色：同一种颜色的格子攒成一条路径，一次填完，拖动时每帧只填几次）
function addCell(ctx, x, y, s, r) {
  if (typeof ctx.roundRect === 'function') { ctx.roundRect(x, y, s, s, r); return; }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + s, y, x + s, y + s, r);
  ctx.arcTo(x + s, y + s, x, y + s, r);
  ctx.arcTo(x, y + s, x, y, r);
  ctx.arcTo(x, y, x + s, y, r);
  ctx.closePath();
}

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

Page({
  data: {
    loading: true, view: null, annual: null, hmPick: '',
    topAxisIdx: -1,
    posterOpen: false, posterBusy: false, posterReady: false,
    isSelf: false, // 战报图只给本人生成（2026-11-26 用户确认）：看别人的页面不显示「生成战报图」
  },

  onLoad(options) {
    wx.hideShareMenu({ fail() {} });
    const myCached = db.cachedOpenid ? db.cachedOpenid() : '';
    const optUid = decodeURIComponent((options && options.uid) || '');
    this.wantSelf = !optUid;
    this.uid = optUid || myCached;
    this.myId = myCached;
    // 先画出来，再读云端共享数据更正：这次启动已经读到过战绩就用内存里的共享数据（和 load 拿到的同一批数组，没变就不再重算），
    //   还没读到过才读本机缓存（2026-12-08 提速）
    if (this.uid) {
      const now = db.sharedNow ? db.sharedNow() : null;
      if (now) this.render(db.profilesOf(now.players), now.players, now.official);
      else this.render(db.cachedProfiles(), db.cachedPlayersFull(), db.cachedMatches());
    }
    this.load();
  },

  async load() {
    try {
      const [players, matches, myId] = await Promise.all([
        db.playersShared(), db.matchesShared(), db.myOpenid ? db.myOpenid().catch(() => this.myId || '') : Promise.resolve(this.myId || ''),
      ]);
      this.myId = myId || this.myId || '';
      if (this.wantSelf && !this.uid && this.myId) this.uid = this.myId;
      this.freshProfiles = db.profilesOf(players) || {}; // 这次云端的最新资料（战报图的拍档、对手只认它）
      if (this.unloaded) return;
      this.render(db.profilesOf(players), players, matches);
    } catch (e) { console.error(e); }
    if (this.data.loading && !this.unloaded) this.setData({ loading: false });
  },

  render(profiles, players, matches) {
    if (!this.uid) return;
    // 数据、账号都和上次画的一样（共享数据没变时是同一批数组）：不再算一遍全部统计
    const src = this.srcRef;
    if (src && src.pf === profiles && src.p === players && src.m === matches && src.me === (this.myId || '')) return;
    this.srcRef = { pf: profiles, p: players, m: matches, me: this.myId || '' };
    const isSelf = !!this.myId && this.myId === this.uid;
    let v = PV.playerView(profiles, players, matches, this.uid);
    if (!v.profile) {
      if (!isSelf) return; // 别人没设资料：照旧显示「暂无球员数据」
      v = noProfileView(this.uid);
    }
    const year = (v.heatmap && v.heatmap.year) || String(new Date().getFullYear());
    const annual = v.profile.none ? null : PV.annualView(v, matches, this.uid, v.profile.name, year);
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
    // 热力图的 371 格留在页面实例上画进画布，不传给界面；界面只拿几个数
    const hm = v.heatmap;
    const weeks = hm ? hm.weeks : null;
    const heatmap = hm ? {
      year: hm.year, total: hm.total, days: hm.days, bestMonth: hm.bestMonth, streakWeeks: hm.streakWeeks,
    } : null;
    const view = {
      profile: v.profile,
      level: v.level,
      stats: v.stats,
      trend: v.trend,
      style: v.style,
      heatmap,
      relations: v.relations,
      partners: v.partners,
    };
    // 标题只写「球风数据」（report.json 写死，这里不改）：名字在下面的头卡里已经有了，「XX 的球风数据」在安卓上被右上角胶囊挤成「XX 的球…」（2026-12-05）
    // 云端返回与本机缓存完全一致时跳过第二次全量 setData，避免 371 格热力图与柱状图重复重绘
    const sig = JSON.stringify([isSelf, annualShown, topAxisIdx, view, weeks]);
    if (sig === this.renderedSig) return;
    this.renderedSig = sig;
    if (weeks && (!this.hmWeeks || weeks.length !== this.hmWeeks.length || hm.year !== this.hmYear)) this.hmOff = null; // 换了一年：重新滚到最近几个月
    this.hmWeeks = weeks;
    this.hmYear = hm ? hm.year : null;
    this.hmFocus = hm ? hm.focus : 0;
    this.setData({
      loading: false,
      isSelf,
      annual: annualShown,
      topAxisIdx,
      view,
      hmPick: '',
    }, () => this.drawHeatmap(0));
  },

  // 拿到画布：页面刚打开时可能晚一会儿才拿得到（只等 0.2 秒会留下空白，2026-12-28），每 0.1 秒再试、最多 3 秒；拿到后按屏幕像素设好尺寸，之后拖动只重画
  drawHeatmap(tries) {
    clearTimeout(this.hmTimer);
    const weeks = this.hmWeeks;
    if (!weeks || this.unloaded || typeof wx.createSelectorQuery !== 'function') return;
    wx.createSelectorQuery().in(this).select('#hm-cv').fields({ node: true, size: true }).exec((res) => {
      if (weeks !== this.hmWeeks || this.unloaded) return; // 又有新数据：以新的为准
      const r = res && res[0];
      const node = r && r.node;
      if (!node || !r.width) { if (tries < 30) this.hmTimer = setTimeout(() => this.drawHeatmap(tries + 1), 100); return; }
      let dpr = 2;
      try { dpr = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 2; } catch (e) {}
      node.width = Math.round(r.width * dpr);
      node.height = Math.round(r.height * dpr);
      const ctx = node.getContext('2d');
      ctx.scale(dpr, dpr);
      this.hmCv = { node, ctx, w: r.width, h: r.height, u: rpxUnit() };
      this.paintHeatmap();
    });
  },
  // 最多能往左拖多少（px）：最后一列的右边贴着画布右边
  hmMaxOff() {
    const cv = this.hmCv, weeks = this.hmWeeks;
    return cv && weeks ? Math.max(0, (weeks.length * HM.col - HM.gap) * cv.u - cv.w) : 0;
  },
  paintHeatmap() {
    const cv = this.hmCv, weeks = this.hmWeeks;
    if (!cv || !weeks) return;
    const { ctx, w, h, u } = cv;
    if (this.hmOff == null) this.hmOff = this.hmFocus * HM.col * u; // 打开时滚到最近几个月
    this.hmOff = Math.min(Math.max(0, this.hmOff), this.hmMaxOff());
    const off = this.hmOff, colW = HM.col * u;
    ctx.clearRect(0, 0, w, h);
    ctx.font = `${22 * u}px sans-serif`; // 字号不小于 22rpx
    ctx.textBaseline = 'middle';
    ctx.fillStyle = HM_MONTH;
    const groups = [[], [], [], [], [], []]; // 0～4 档 + 今天以后
    weeks.forEach((wk, wi) => {
      const x = wi * colW - off;
      if (wk.m && x > -60 * u && x < w) ctx.fillText(wk.m, x, (HM.top / 2) * u);
      if (x < -colW || x > w) return; // 看不到的列不画
      wk.cells.forEach((c, d) => {
        if (c.lv >= 0) groups[c.fut ? 5 : Math.min(c.lv, 4)].push(x, (HM.top + HM.gap + d * HM.col) * u); // 不在今年的日子空着
      });
    });
    const s = HM.cell * u, r = HM.radius * u;
    groups.forEach((g, k) => {
      if (!g.length) return;
      ctx.globalAlpha = k === 5 ? 0.55 : 1;
      ctx.fillStyle = k === 5 ? HM_FUTURE : HM_COLORS[k];
      ctx.beginPath();
      for (let i = 0; i < g.length; i += 2) addCell(ctx, g[i], g[i + 1], s, r);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  },

  // 左右拖：跟着手指走（不加惯性、不做动画）；先判断方向，上下滑照旧滚动页面
  hmStart(e) {
    const t = e.touches && e.touches[0];
    if (!t) return;
    this.hmDrag = { x: t.x, y: t.y, off: this.hmOff || 0, dir: '' };
  },
  hmMove(e) {
    const g = this.hmDrag, t = e.touches && e.touches[0];
    if (!g || !t || !this.hmCv) return;
    const dx = t.x - g.x, dy = t.y - g.y;
    if (!g.dir) { if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return; g.dir = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'; }
    if (g.dir !== 'x') return;
    this.hmOff = g.off - dx;
    const node = this.hmCv.node;
    if (typeof node.requestAnimationFrame !== 'function') { this.paintHeatmap(); return; }
    if (this.hmFrame) return; // 一帧只画一次
    this.hmFrame = true;
    node.requestAnimationFrame(() => { this.hmFrame = false; this.paintHeatmap(); });
  },
  // 松手：没拖动就当点了一下，按位置算是哪一周、星期几（点在格子之间的缝里算离得最近的那格）
  hmEnd(e) {
    const g = this.hmDrag;
    this.hmDrag = null;
    if (!g || g.dir) return;
    const t = (e.changedTouches && e.changedTouches[0]) || {};
    const x = typeof t.x === 'number' ? t.x : g.x, y = typeof t.y === 'number' ? t.y : g.y;
    const cv = this.hmCv, weeks = this.hmWeeks;
    if (!cv || !weeks) return;
    const half = HM.cell / 2;
    const wi = Math.round(((x + (this.hmOff || 0)) / cv.u - half) / HM.col), d = Math.round((y / cv.u - HM.top - HM.gap - half) / HM.col);
    const c = weeks[wi] && weeks[wi].cells[d];
    if (!c || c.lv < 0) return; // 点到月份字、空白处不处理
    this.setData({ hmPick: c.n ? `${c.md} · 打了 ${c.n} 场` : `${c.md} · 无正式比赛` });
  },

  openPlayer(e) {
    const u = e.currentTarget.dataset.uid;
    if (!u) return;
    const me = this.myId || (db.cachedOpenid ? db.cachedOpenid() : '');
    if (me && u === me) wx.switchTab({ url: '/pages/me/me' });
    else nav.go('/pages/player/player?uid=' + encodeURIComponent(u));
  },

  /* ---------- 纯本机 Canvas 生成年度战报长图并保存到相册 ---------- */
  onUnload() { this.unloaded = true; this.posterSeq = (this.posterSeq || 0) + 1; this.stopPosterTimer(); clearTimeout(this.hmTimer); this.hmCv = null; }, // 还在画的战报图、热力图都不再往下走
  stopPosterTimer() { if (this.posterTimer) { clearTimeout(this.posterTimer); this.posterTimer = null; } },

  // 战报图会存进相册、转发出去：只画通过检测、正在公开的照片，检测中的新照片不画。
  //   照片只认这次云端读到的最新资料（freshProfiles，没同意公开展示的不带 photo）：本机缩略图 24 小时内确认过就先显示（utils/photo.js），
  //   但外传的图不能用本机缓存的旧资料判断（2026-12-05）。还没读到就不画照片
  async resolvePosterAvatar() {
    const prof = this.freshProfiles && this.freshProfiles[this.uid];
    const fileID = (prof && prof.photo) || '';
    if (!fileID) return null;
    const src = P.peek(fileID) || await P.resolve(fileID).catch(() => '');
    return { src, fileID };
  },

  // 战报图里的「最佳拍档」「常打对手」：没同意公开展示的写「球友」（本人照常，pkg-tools/utils/mask.js）。
  //   图上只画一位（有拍档画拍档，没有才画对手），另一位不带，免得只有一个人却写成「球友1」
  posterAnnual() {
    const a = this.annual;
    if (!a) return null;
    // 统计身份：有账号是用户 ID，旧名字是「n:名字」；更早的记录没有统计身份时 key 就是名字本身，也按旧名字算
    const idOf = (x) => (!x.key || x.key === x.name ? 'n:' + x.name : x.key);
    const mostOpp = a.bestMate ? null : a.mostOpp;
    const people = [a.bestMate, mostOpp].filter(Boolean).map((x) => {
      const id = idOf(x);
      return { id, uid: id.indexOf('n:') === 0 ? '' : id, name: x.name };
    });
    // 本机记着的授权可能是旧的：没拿到这次云端的最新资料时，拍档、对手一律写「球友」
    const nameOf = Mask.masker(people, this.freshProfiles || {}, this.myId || '');
    const swap = (x) => (x ? Object.assign({}, x, { name: nameOf(idOf(x)) }) : x);
    return Object.assign({}, a, { bestMate: swap(a.bestMate), mostOpp: swap(mostOpp) });
  },

  openPoster() {
    if (!this.annual || !(this.annual.played > 0)) return;
    if (!this.myId || this.myId !== this.uid) return; // 只有本人能生成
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
    if (this.savingPic) return; // 连点两下只存一张
    this.savingPic = true;
    wx.saveImageToPhotosAlbum({
      filePath: this.posterPath,
      success: () => {
        this.savingPic = false;
        wx.showToast({ title: '已保存到相册', icon: 'success' });
      },
      fail: (err) => {
        this.savingPic = false;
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
