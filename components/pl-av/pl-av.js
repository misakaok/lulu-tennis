// 球员头像：有通过检测的照片就显示照片，否则显示「彩色圆 + 名字首字」
//   用法：<pl-av class="avatar sm" uid="{{p.uid}}" name="{{p.name}}" />（class 直接用页面里原来首字圆的样式）
//   有用户 ID 按 ID 找照片，只有名字时按名字找（同名的不算）；preview 为 true 时点击查看大图
//   本人有照片在检测时，本人看到的是这张新照片（utils/photo.js 的 ownSrc），别人看到的仍是已通过的
//   gender（'m' / 'f' / '男' / '女'，其他不显示）：右下角性别角标，男蓝 ♂、女粉 ♀（2026-12-01 用户要求）；
//     只在原来名字旁边写性别、旁边有头像的地方传（报名名单、对阵、战绩卡、比赛详情、排行表格、积分榜、选人弹层、球员卡），
//     那些地方不再另写「男 / 女」；积分榜没授权的人本来就不带性别，照旧不传
//   平时显示 320 缩略图（本机有就用本机文件，见 utils/photo-cache.js），点开大图才取原图
//   有照片、但链接还没拿到（冷启动时本机文件要等这次的最新球员资料才能用，一般一两秒）：先显示不带字的淡色圆（wait），
//     照片到了直接显示（不淡入：2026-12-06 安卓上一屏十几个头像一起淡入会卡）；拿不到才显示首字。不再先出首字再跳成照片，看着像刷新了一下（2026-12-04 用户选的方案）
const P = require('../../utils/photo');
const R = require('../../utils/rules');

const genderOf = (v) => (v === 'm' || v === '男' ? 'm' : v === 'f' || v === '女' ? 'f' : '');

Component({
  options: { virtualHost: true, styleIsolation: 'apply-shared' }, // 页面里原来首字圆的样式（含 .r1 .avatar.big 这类组合选择器）照样生效
  externalClasses: ['class'],
  properties: {
    uid: { type: String, value: '' },
    name: { type: String, value: '' },
    preview: { type: Boolean, value: false },
    gender: { type: String, value: '' },
  },
  // 复合监听：uid / name / gender 同时变更时合并为一次 refresh + 单次 setData（挂载前不提前触发）
  observers: {
    'uid, name, gender': function () { if (this._ready) this.refresh(); },
  },
  data: { url: '', initial: '', color: '#C9C9DE', g: '', wait: false },
  lifetimes: {
    attached() { this._ready = true; P.subs.add(this); this.refresh(); },
    detached() { this._ready = false; P.subs.delete(this); },
  },
  methods: {
    refresh() {
      const { uid, name, gender } = this.data;
      const own = P.ownSrc(uid, name);
      const fileID = own ? '' : P.fileOf(uid, name);
      this.own = own;
      const d = {
        initial: name ? R.initialOf(name) : '',
        color: name ? R.colorOf(name) : '#C9C9DE',
        url: own || (fileID ? P.peek(fileID) : ''),
        g: genderOf(gender),
      };
      d.wait = !!fileID && !d.url;
      if (fileID !== this.fileID) this.retried = false;
      this.fileID = fileID;
      if (d.url !== this.data.url || d.initial !== this.data.initial || d.color !== this.data.color || d.wait !== this.data.wait || d.g !== this.data.g) this.setData(d);
      if (fileID && !d.url) {
        P.resolve(fileID).then((url) => {
          if (this.fileID !== fileID) return;
          if (url && url !== this.data.url) this.setData({ url, wait: false });
          else if (!url && this.data.wait) this.setData({ wait: false }); // 拿不到链接：显示首字
        });
      }
      if (fileID && this.data.preview) P.full(fileID); // 能点开看大图的（球员主页 / 「我的」顶部）：先把原图链接取好，点开不用等
    },
    onErr() {
      if (this.own) { // 本人检测中照片的链接过期了：重新查一次（本机文件出错就改回已通过的照片）
        const own = this.own;
        this.own = '';
        this.setData({ url: '' });
        if (/^https?:/.test(own)) P.syncMine(true); else P.setMine(null);
        return;
      }
      const fileID = this.fileID;
      this.setData({ url: '', wait: false });
      if (!fileID || this.retried) return;
      this.retried = true; // 链接可能过期了：重新取一次
      P.invalidate(fileID);
      P.resolve(fileID).then((url) => { if (this.fileID === fileID && url) this.setData({ url }); });
    },
    // 点开看大图：列表里显示的是缩略图，这里取原图（本人检测中的照片直接用它；取不到原图就用现在这张）
    // 只在「preview 且有照片」时绑定（catchtap，见 wxml），点击不会再触发外面卡片的跳转
    async onTap() {
      if (!this.data.url) return;
      const show = (u) => wx.previewImage({ urls: [u], current: u, showmenu: false });
      if (this.own || !this.fileID) return show(this.data.url);
      if (this.opening) return;
      this.opening = true;
      try { show((await P.full(this.fileID)) || this.data.url); } finally { this.opening = false; }
    },
  },
});
