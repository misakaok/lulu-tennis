// 自绘标签栏（2026-12-13，方案 B）：和原生一样的 5 个 tab；有提醒的 tab 名字前一个琥珀小点、名字加深（原生红点改不了颜色大小）。
//   提醒和访客隐藏都读 utils/tabbar.js 的共享状态；每个 tab 页有自己的一份，按所在页面定选中项。不做动画、不加按下效果
const TB = require('../utils/tabbar');
const TL = require('../utils/timeline');
const LIST = [
  { path: 'pages/draw/draw', text: '活动', icon: '/images/tab/draw.png', on: '/images/tab/draw-on.png' },
  { path: 'pages/index/index', text: '战绩', icon: '/images/tab/record.png', on: '/images/tab/record-on.png' },
  { path: 'pages/rank/rank', text: '排行', icon: '/images/tab/rank.png', on: '/images/tab/rank-on.png' },
  { path: 'pages/racket/racket', text: '球拍', icon: '/images/tab/racket.png', on: '/images/tab/racket-on.png' },
  { path: 'pages/me/me', text: '我的', icon: '/images/tab/me.png', on: '/images/tab/me-on.png' },
];
const sameDots = (a, b) => LIST.every((x, i) => !!a[i] === !!b[i]);
function currentIndex() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const page = pages.length ? pages[pages.length - 1] : null;
  return page ? LIST.findIndex((x) => x.path === page.route) : -1;
}

Component({
  data: { list: LIST, selected: -1, dots: {}, hidden: false },
  lifetimes: {
    attached() {
      this.sync();
      this.off = TB.watch((st) => this.apply(st));
    },
    detached() { if (this.off) this.off(); this.off = null; },
  },
  pageLifetimes: { show() { this.sync(); } },
  methods: {
    sync() {
      const i = currentIndex();
      if (i >= 0 && i !== this.data.selected) this.setData({ selected: i });
      this.apply(TB.state());
    },
    apply(st) {
      const hidden = !!(st.hidden || TL.isTimeline());
      const up = {};
      if (!sameDots(st.dots, this.data.dots)) up.dots = Object.assign({}, st.dots);
      if (hidden !== this.data.hidden) up.hidden = hidden;
      if (Object.keys(up).length) this.setData(up);
    },
    go(e) {
      if (this.data.hidden || TL.isTimeline()) return;
      const i = Number(e.currentTarget.dataset.i);
      if (i === this.data.selected || !LIST[i]) return;
      wx.switchTab({ url: '/' + LIST[i].path });
    },
  },
});
