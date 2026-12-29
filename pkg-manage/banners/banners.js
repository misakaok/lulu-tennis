// 首页轮播（只有管理员，「我的」→ 管理 → 首页轮播）：从相册选照片（可一次选多张）、逐张裁成 16:9 上传，检测通过后在活动首页轮播；
//   每张可以选一个已经决出冠军的活动，照片底部写冠军名字。没有照片时首页照旧转内置的 3 张图
const db = require('../../utils/db');
const cloud = require('../../utils/cloud');
const P = require('../../utils/photo');
const BN = require('../../utils/banner');
const { setChanged } = require('../../utils/set-changed');
const W = 1280, H = 720;
const OPTS = 30; // 选冠军时列最近 30 个活动
const STATE = { checking: ['检测中', 'warn'], reject: ['没通过检测', 'bad'], error: ['检测出错，请重新上传', 'bad'] };
const POLL_MS = [4000, 12000, 30000]; // 上传后过一会儿看检测结果

Page({
  data: { ready: false, busy: false, full: false, live: 0, max: 6, list: [], opts: [] },
  onLoad() {
    wx.hideShareMenu({ fail() {} });
    this.temp = {}; // 刚传的先用本机那份显示
    this.load().then(() => { if (this.checking) this.poll(0); }); // 上次传完就退出了：接着看检测结果
  },
  onUnload() { this.gone = true; clearTimeout(this.timer); },
  onPullDownRefresh() { require('../../utils/memo').invalidate(); this.load().then(() => wx.stopPullDownRefresh()); },
  async load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    try {
      const [r, draws, matches] = await Promise.all([cloud.fresh('bannerList', { manage: true }), db.drawsShared(), db.matchesShared()]);
      if (seq !== this.loadSeq) return;
      BN.adopt(r.list.filter((b) => b.status === 'pass'), this.temp); // 后台的活动首页马上换好（离开这一页了也要）
      if (this.gone) return;
      const by = {};
      matches.forEach((m) => { if (m.drawId) (by[m.drawId] = by[m.drawId] || []).push(m); });
      const won = draws.map((d) => ({ id: d._id, date: d.date || '', title: d.title, champ: BN.champOf(d, by[d._id] || []) })).filter((x) => x.champ)
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      const opts = [{ id: '', label: '不写冠军' }].concat(won.slice(0, OPTS).map((x) => ({ id: x.id, label: `${x.title} · ${x.champ}` })));
      const list = r.list.map((b) => {
        const w = won.find((x) => x.id === b.drawId) || {}, st = STATE[b.status] || ['', ''];
        const live = b.status === 'pass' || b.status === 'checking';
        // 同一张不换地址，免得闪。检测中的云端不给链接：只有刚传的这台手机用自己的本机文件显示，别的管理员只看到「检测中」
        if (b.status === 'pass' && b.url && !this.temp[b.id]) this.temp[b.id] = b.url;
        const src = live ? this.temp[b.id] || '' : '';
        return { id: b.id, src, live, state: st[0], cls: st[1], champ: w.champ || '', many: BN.isTeam(w.champ || ''), title: w.champ ? w.title : '', opt: Math.max(0, opts.findIndex((o) => o.id === b.drawId)) };
      });
      const live = r.list.filter((b) => b.status === 'pass' || b.status === 'checking').length;
      setChanged(this, { ready: true, list, opts, max: r.max, live, full: live >= r.max });
      this.checking = r.list.some((b) => b.status === 'checking');
    } catch (e) {
      if (seq !== this.loadSeq || this.gone) return;
      console.error(e);
      wx.showToast({ title: e.message || '读取失败，请下拉重试', icon: 'none' });
    }
  },
  // 检测中的过一会儿再看结果
  poll(i) {
    clearTimeout(this.timer);
    if (this.gone || i >= POLL_MS.length) return;
    this.timer = setTimeout(async () => { await this.load(); if (this.checking) this.poll(i + 1); }, POLL_MS[i]);
  },
  canvas() {
    return new Promise((ok, bad) => {
      wx.createSelectorQuery().in(this).select('#bn-cv').fields({ node: true }).exec((r) => {
        const node = r && r[0] && r[0].node;
        if (node) ok(node); else bad(new Error('当前微信版本不支持处理照片，请升级微信后重试'));
      });
    });
  },
  // 一次只做一件事；失败弹窗说明
  async run(title, fn) {
    if (this.data.busy || this.picking) return; // 裁剪间隙误点了卡片按钮也不做，不然裁好的照片传不了
    this.setData({ busy: true });
    wx.showLoading({ title, mask: true });
    let err = null;
    try { await fn(); await this.load(); } catch (e) { console.error(e); err = e; }
    wx.hideLoading();
    this.setData({ busy: false });
    if (err) wx.showModal({ title: '没有成功', content: err.message || '请稍后再试', showCancel: false });
  },
  // 一次可以选多张（最多选到放满），逐张裁剪后依次上传
  async add() {
    if (this.data.busy || this.picking || !this.data.ready || this.data.full) return;
    this.picking = true; // 两次裁剪之间会露出这一页，别让上传框再点一次
    let got;
    try { got = await P.pickMany('album', '16:9', this.data.max - this.data.live); } catch (e) {
      wx.showModal({ title: '没有选好照片', content: e.message || '请重试', showCancel: false });
      return;
    } finally { this.picking = false; }
    const { paths, failed } = got, n = paths.length;
    if (this.gone || (!n && !failed)) return;
    let done = 0;
    await this.run('上传照片', async () => {
      let why = failed ? '裁剪失败，请重试' : '';
      if (n) {
        const canvas = await this.canvas(), uid = await db.myOpenid();
        // 新传的排在最前面：从最后选的开始传，传完先选的在前
        for (let i = 0; i < n && !this.gone; i++) { // 中途退出页面：剩下的不传
          if (n > 1) wx.showLoading({ title: `上传 ${i + 1} / ${n}`, mask: true });
          try {
            const file = await P.toSize(canvas, paths[n - 1 - i], W, H);
            this.temp[await BN.upload(file, uid)] = file;
            done++;
          } catch (e) { console.error(e); why = e.message || '请稍后再试'; } // 一张没成功，其他照样传
        }
      }
      if (this.gone) return; // 已经在别的页面了，不弹窗
      const bad = n + failed - done;
      if (!bad) return;
      if (done) await this.load();
      throw new Error(n + failed > 1 ? `传好 ${done} 张，${bad} 张没成功：${why}` : why);
    });
    if (this.gone) return;
    if (done) wx.pageScrollTo({ scrollTop: 0, duration: 0 }); // 新照片排在最前面，上传框在最下面
    if (this.checking) this.poll(0);
  },
  setChamp(e) {
    const id = e.currentTarget.dataset.id, o = this.data.opts[Number(e.detail.value)];
    if (o) this.run('保存中', () => cloud.call('bannerSet', { id, drawId: o.id }));
  },
  moveUp(e) { const id = e.currentTarget.dataset.id; this.run('保存中', () => cloud.call('bannerMove', { id })); },
  remove(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({ title: '删除照片', content: '删除后首页不再显示这张照片。', confirmText: '删除', confirmColor: '#b34d4d', success: (r) => { if (r.confirm) this.run('删除中', () => cloud.call('bannerRemove', { id })); } });
  },
});
