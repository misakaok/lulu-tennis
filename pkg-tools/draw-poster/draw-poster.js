// 活动高清对阵 / 战果图预览与保存页（纯本机 Canvas 2D，不上传云端、不走微信转发接口）
const db = require('../../utils/db');
const DP = require('../utils/draw-poster');
const Mask = require('../utils/mask');
const P = require('../../utils/photo');
const E = require('../../utils/event');
const ID = require('../../utils/ident');
const PRV = require('../../utils/privacy');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const STAGE_W_RPX = 686;
// 两块画布轮流用（双缓冲，2026-11-27 用户要求切换完全不闪）：上面那块（front）一直显示着，
// 新版在下面被盖住的那块画好，画完在同一次 setData 里换到上面、同时把卡片换成新高度，中间不露空白、不露拉伸的旧图
const CANVAS_ID = (i) => '#dp-cv-' + i;

Page({
  data: {
    ready: false,
    error: '',
    drawTitle: '',
    statusText: '',
    hasGroups: false,
    compact: false,
    mode: 'full',
    cvH: 1000, // 卡片高度 = 上面那块画布的高度
    cvHs: [1000, 1000], // 两块画布各自的高度
    front: 0, // 显示着的那块
    busy: false,
    canSave: false,
  },

  onLoad(options) {
    wx.hideShareMenu({ fail() {} });
    this.id = decodeURIComponent((options && options.id) || '');
    if (!this.id) { this.setData({ error: '未指定活动' }); return; }
    const initMode = options && options.mode === 'summary' ? 'summary' : 'full';
    if (initMode !== 'full') this.setData({ mode: initMode, compact: false });
    // 先出图，再后台核对云端最新比分。
    // 从活动详情点进来时，活动、报名、球员资料和战绩这次启动 60 秒内刚从云端读过（内存里的，不是本机存储）：
    //   直接按这份最新授权画带照片的图、马上能存；后台核对的结果没变就不重画（2026-12-04 用户嫌每次点进来都闪一下：
    //   原来先画一版全是首字圆的占位图，云端回来再整张换掉）。内存里没有（过期了）才照旧先用本机缓存画占位版
    const peek = db.peekDrawDetail ? db.peekDrawDetail(this.id) : null;
    const shared = peek && peek.draw && peek.draw.status !== 'signup' && db.peekShared ? db.peekShared() : null;
    if (shared) {
      this.myId = db.cachedOpenid ? db.cachedOpenid() : '';
      this.signups = Array.isArray(peek.signups) ? peek.signups : [];
      this.profiles = (db.profilesOf && db.profilesOf(shared.players)) || {};
      this.profilesFresh = true;
      this.applySource(peek.draw, shared.matches || []);
      this.loadFresh();
      return;
    }
    // 活动和战绩：这次启动读到过（超过 60 秒）就用内存里的共享数据（只读），不再读一遍本机存储（2026-12-08 提速）；
    //   授权资料照旧用本机的、按没拿到最新的处理（profilesFresh 为假，只预览、不让存）
    const cachedDraw = (peek && peek.draw)
      || ((db.firstDraws ? db.firstDraws() : db.cachedDraws ? db.cachedDraws() : []).find((x) => x && x._id === this.id) || null);
    const cachedMatches = (db.firstMatchesOrNull ? db.firstMatchesOrNull() : db.cachedMatches ? db.cachedMatches() : null) || [];
    // 外传名字要的报名（认用户 ID）、资料（看授权）、本人 ID 也先用本机的，读不到的按没同意处理
    this.myId = db.cachedOpenid ? db.cachedOpenid() : '';
    this.signups = (peek && peek.signups) || (db.cachedDrawSignups ? db.cachedDrawSignups(this.id) : null) || [];
    this.profiles = db.cachedProfiles ? db.cachedProfiles() : {};
    this.profilesFresh = false; // 本机记着的授权可能是旧的：拿到这次云端的最新资料之前只预览、不让存
    if (cachedDraw && cachedDraw.status !== 'signup') {
      this.applySource(cachedDraw, cachedMatches);
    }
    this.loadFresh();
  },

  onUnload() {
    this.gone = true;
    this.stopTimer();
  },

  stopTimer() {
    if (this.drawTimer) { clearTimeout(this.drawTimer); this.drawTimer = null; }
  },

  async loadFresh() {
    try {
      const [bundle, allMatches, players, myId] = await Promise.all([
        db.fetchDrawDetail ? db.fetchDrawDetail(this.id).catch(() => null) : Promise.resolve(null),
        db.matchesShared ? db.matchesShared().catch(() => (db.cachedMatches ? db.cachedMatches() : [])) : Promise.resolve([]),
        db.playersShared ? db.playersShared().catch(() => null) : Promise.resolve(null),
        db.myOpenid ? db.myOpenid().catch(() => '') : Promise.resolve(''),
      ]);
      if (this.gone) return;
      if (myId) this.myId = myId;
      if (bundle && Array.isArray(bundle.signups)) this.signups = bundle.signups;
      const d = (bundle && bundle.draw) || (db.getDraw ? await db.getDraw(this.id).catch(() => null) : null);
      if (this.gone) return;
      // 读不到最新资料时按谁都没同意处理（不沿用本机记着的旧授权）。
      // 换上最新授权和下面重画之间不能有 await：否则这段时间里能把按旧授权画的图存走
      this.profiles = players && db.profilesOf ? (db.profilesOf(players) || {}) : {};
      this.profilesFresh = true;
      if (!d) {
        if (this.drawDoc) this.drawNow(false); // 活动读不到：照旧用本机的活动，但按最新授权重画
        else this.setData({ error: '未找到这个活动，可能已被删除' });
        return;
      }
      if (d.status === 'signup') {
        this.drawSeq = (this.drawSeq || 0) + 1; // 作废还在画的那张
        this.posterPath = '';
        this.setData({ ready: false, canSave: false, error: '活动还在报名中，生成对阵后再来保存长图' });
        return;
      }
      this.applySource(d, allMatches || []);
    } catch (e) {
      if (this.gone) return;
      this.profiles = {};
      this.profilesFresh = true;
      if (this.drawDoc) this.drawNow(false);
      else this.setData({ error: '活动读取失败，请返回重试' });
    }
  },

  applySource(draw, allMatches) {
    const d = Object.assign({}, draw, { _id: draw._id || this.id });
    const matches = (allMatches || []).filter((m) => m && m.drawId === d._id);
    this.drawDoc = d;
    this.drawMatches = matches;
    this.drawNow(false);
  },

  // 外传名字：没同意公开展示的人写「球友」，本人照常（pkg-tools/utils/mask.js）
  nameOfFor(d) {
    const uidOf = ID.drawUids(d, this.signups || []);
    const people = [];
    (d.entrants || []).forEach((ent) => E.membersOf(d, ent).forEach((n) => people.push({ id: n, uid: uidOf[n] || '', name: n })));
    return Mask.masker(people, this.profiles || {}, this.myId || '');
  },

  // 图上画照片的人：同意了最新版说明的（名字露出来的）和本人，只画通过检测、正在公开的照片（缩略图，本机文件或临时链接）。
  // 本人检测中的新照片（P.ownSrc）不画：这张图会被存走、转发到小程序以外，没过检测的照片不能外传。
  // 照片和授权都只认这次从云端读到的资料（this.profiles），读不到就谁的照片都不画；返回 { 图上的名字: 地址 }。
  // 换链接最多等 DP.PHOTO_WAIT_MS，没拿到的画首字圆，不让页面一直不能保存
  async photoSrcs(d) {
    if (!this.profilesFresh) return {};
    const uidOf = ID.drawUids(d, this.signups || []);
    const ok = Mask.shownBy(this.profiles || {}, this.myId || '');
    const out = {};
    const tasks = [];
    (d.entrants || []).forEach((ent) => E.membersOf(d, ent).forEach((n) => {
      const uid = uidOf[n] || '';
      if (!ok(uid) || out[n] !== undefined || /^球友\d*$/.test(n)) return; // 真名就叫「球友N」的不画，免得和换掉的名字撞
      out[n] = '';
      const prof = (this.profiles || {})[uid];
      const fileID = (prof && prof.photo) || '';
      if (!fileID) return;
      const seen = P.peek(fileID);
      if (seen) { out[n] = seen; return; }
      tasks.push(P.resolve(fileID).then((u) => { out[n] = u || ''; }).catch(() => {}));
    }));
    await DP.within(Promise.all(tasks), DP.PHOTO_WAIT_MS);
    return Object.assign({}, out); // 超时后晚到的链接不再改这一份
  },

  // 图上会画照片的人和照片（只比较 fileID）：后台核对回来后照片有变才重画
  photoKey(d) {
    if (!this.profilesFresh) return '';
    const uidOf = ID.drawUids(d, this.signups || []);
    const ok = Mask.shownBy(this.profiles || {}, this.myId || '');
    const out = [];
    (d.entrants || []).forEach((ent) => E.membersOf(d, ent).forEach((n) => {
      const uid = uidOf[n] || '';
      const prof = (this.profiles || {})[uid];
      if (ok(uid) && prof && prof.photo) out.push(n + '=' + prof.photo);
    }));
    return out.join('|');
  },

  setMode(e) {
    const m = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.v;
    const next = m === 'summary' ? 'summary' : m === 'compact' ? 'compact' : 'full';
    if (next === this.data.mode) return;
    // 旧版留在上面照常显示，新版在下面那块画好再换上来（drawNow）
    this.setData({ mode: next, compact: next === 'compact' }, () => this.drawNow(true));
  },

  setCompact(e) {
    const v = e.currentTarget.dataset.v === '1';
    const next = v ? 'compact' : 'full';
    if (v === this.data.compact && next === this.data.mode) return;
    // 旧版留在上面照常显示，新版在下面那块画好再换上来（drawNow）
    this.setData({ compact: v, mode: next }, () => this.drawNow(true));
  },

  drawNow(force) {
    if (!this.drawDoc) return;
    const mode = this.data.mode === 'summary' ? 'summary' : (this.data.mode === 'compact' || this.data.compact ? 'compact' : 'full');
    const compact = mode === 'compact';
    const model = DP.buildModel(this.drawDoc, this.drawMatches || [], { mode, compact, nameOf: this.nameOfFor(this.drawDoc) });
    // 拿到最新授权后重画一次（这时才画照片）；图上的人换了照片、改了授权也重画
    const sig = JSON.stringify([mode, compact, model, !!this.profilesFresh, this.photoKey(this.drawDoc)]);
    if (!force && sig === this.renderedSig && (this.posterPath || this.data.busy)) return;
    this.renderedSig = sig;
    this.posterPath = '';

    const H = DP.measureHeight(model);
    const cvH = Math.round((STAGE_W_RPX * H) / DP.W);
    const navTitle = mode === 'summary' ? '单站战报图' : (model.statusLime ? '活动战果图' : '活动对阵图');
    if (navTitle !== this.lastTitle) {
      this.lastTitle = navTitle;
      wx.setNavigationBarTitle({ title: navTitle });
    }

    this.stopTimer();
    const seq = this.drawSeq = (this.drawSeq || 0) + 1;
    // 画在下面那块（被盖住、看不见）；还没画出过图时上面那块是空的，卡片直接用新高度
    const back = 1 - this.data.front;
    const cvHs = this.data.cvHs.slice();
    cvHs[back] = cvH;
    const paintCanvas = (tries) => {
      if (seq !== this.drawSeq || this.gone) return;
      wx.createSelectorQuery().in(this).select(CANVAS_ID(back)).fields({ node: true, size: true }).exec(async (res) => {
        if (seq !== this.drawSeq || this.gone) return;
        const node = res && res[0] && res[0].node;
        if (!node) {
          if (tries < 4) { this.drawTimer = setTimeout(() => paintCanvas(tries + 1), 60); return; }
          this.renderedSig = '';
          this.setData({ busy: false });
          wx.showToast({ title: '当前微信版本暂不支持画布导出', icon: 'none' });
          return;
        }
        try {
          const photos = await this.photoSrcs(this.drawDoc).catch(() => ({}));
          if (seq !== this.drawSeq || this.gone) return;
          const stale = () => seq !== this.drawSeq || this.gone;
          // 换到上面、卡片同时换成新高度：等导出成图片之后再换（2026-12-04 真机上切「精简版」画完马上换会闪一下：
          //   画布刚画完、还没真正显示出来就被换到上面，中间露出一帧空白）。导出要等画布内容就绪，这时再换，期间旧版照常显示
          let paintedOk = false;
          const swap = () => {
            if (stale() || !paintedOk) return;
            this.hasPainted = true;
            this.setData({ front: back, cvH });
          };
          const painted = () => { paintedOk = true; };
          let out;
          try {
            out = await DP.render(node, this.drawDoc, this.drawMatches || [], { mode, compact, model, genDate: todayStr(), photos, stale, painted });
          } catch (err) { swap(); throw err; } // 画好了、只是导出失败：照样换上来给人看
          if (!out || stale()) return; // 又有新的一轮在画：这一轮不碰画布、不出图
          this.posterPath = out.filePath;
          swap();
          this.setData({ busy: false, canSave: !!this.profilesFresh }); // 还没核对完授权的那一版不亮「保存」
        } catch (err) {
          console.error(err);
          if (seq !== this.drawSeq || this.gone) return;
          this.renderedSig = '';
          this.setData({ busy: false });
          wx.showToast({ title: '长图生成失败，请重试', icon: 'none' });
        }
      });
    };

    this.setData({
      ready: true,
      error: '',
      drawTitle: model.title,
      statusText: model.statusText,
      hasGroups: model.hasGroups,
      cvHs,
      // 画出过图之后，卡片高度等新图画好、换上来时才变（painted）；按钮也不先变灰再变亮（posterPath 空着时点了只提示还在生成）
      ...(this.hasPainted ? {} : { cvH }),
      ...(this.profilesFresh ? {} : { canSave: false }),
      busy: true,
    }, () => {
      if (typeof wx.nextTick === 'function') wx.nextTick(() => paintCanvas(0));
      else this.drawTimer = setTimeout(() => paintCanvas(0), 40);
    });
  },

  // 拿到这次云端的最新授权之前不让存、不让全屏预览（全屏预览可以长按保存）
  notChecked() {
    if (this.profilesFresh) return false;
    wx.showToast({ title: '正在核对球友的公开展示设置，请稍等', icon: 'none' });
    return true;
  },

  previewPoster() {
    if (!this.posterPath || this.notChecked()) return;
    wx.previewImage({ urls: [this.posterPath], current: this.posterPath });
  },

  savePoster() {
    if (!this.posterPath) { wx.showToast({ title: '长图还在生成中', icon: 'none' }); return; }
    if (this.notChecked()) return;
    wx.saveImageToPhotosAlbum({
      filePath: this.posterPath,
      success: () => {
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
        wx.showToast({ title: '保存失败，可点全屏预览长按保存', icon: 'none' });
      },
    });
  },

  goBack() { wx.navigateBack({ fail() { wx.switchTab({ url: '/pages/draw/draw' }); } }); },
});
