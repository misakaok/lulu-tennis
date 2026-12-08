// 本人缺照片提示条（2026-12-08 用户要求：很多人不传照片，名单、对阵表、排行榜全是首字圆，要在常去的页面一直提醒）
//   只给开了公开展示、还没有照片（检测中的也算有）的本人看；关不掉，传了照片就消失；点了去资料页直接打开选照片。
//   左边是本人现在在大家眼里的样子（首字圆）。判断见 utils/photo-nudge.js 的 lacking()；
//   放在活动首页、活动详情、战绩、排行、「我的」（components/player-home）
const N = require('../../utils/photo-nudge');
const P = require('../../utils/photo');

Component({
  options: { virtualHost: true, styleIsolation: 'apply-shared' }, // 用 app.wxss 的 .tap-on
  data: { on: false, uid: '', name: '' },
  lifetimes: {
    attached() { this.check = () => this.update(); P.watch(this.check); this.update(); },
    detached() { P.unwatch(this.check); },
  },
  pageLifetimes: { show() { this.update(); } }, // 从资料页传完照片回来
  methods: {
    update() {
      const me = N.lacking();
      const d = { on: !!me, uid: me ? me.uid : '', name: me ? me.name : '' };
      if (d.on !== this.data.on || d.uid !== this.data.uid || d.name !== this.data.name) this.setData(d);
    },
    go() {
      if (this.opening) return; // 防连点
      this.opening = true;
      wx.navigateTo({ url: '/pkg-manage/profile/profile?from=photo', complete: () => { this.opening = false; } });
    },
  },
});
