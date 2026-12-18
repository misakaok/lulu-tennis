// 自绘标签栏（2026-12-13，方案 B）：和原生一样的 5 个 tab；有提醒的 tab 名字前一个琥珀小点、名字加深（原生红点改不了颜色大小）。
//   提醒和朋友圈单页模式的隐藏都读 utils/tabbar.js 的共享状态；每个 tab 页有自己的一份，按所在页面定选中项。不做动画、不加按下效果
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
function routeIndex(page) {
  const route = page && page.route ? String(page.route).replace(/^\//, '') : '';
  return route ? LIST.findIndex((x) => x.path === route) : -1;
}
function currentIndex() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const page = pages.length ? pages[pages.length - 1] : null;
  return routeIndex(page);
}
// 反查本标签栏组件实例归属的页面下标：避免切换过渡期 getCurrentPages() 仍指向上一页导致选中项闪跳
function ownerIndex(bar) {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  for (let k = pages.length - 1; k >= 0; k--) {
    const p = pages[k];
    if (p && typeof p.getTabBar === 'function' && p.getTabBar() === bar) {
      const i = routeIndex(p);
      if (i >= 0) return i;
    }
  }
  return -1;
}

Component({
  data: { list: LIST, selected: -1, dots: {}, hidden: false },
  lifetimes: {
    attached() {
      this.sync();
      this.off = TB.watch((st) => this.apply(st));
    },
    ready() { this.sync(); },
    detached() { if (this.off) this.off(); this.off = null; },
  },
  pageLifetimes: { show() { this.sync(); } },
  methods: {
    sync(idx) {
      let i = -1;
      if (typeof idx === 'number' && idx >= 0 && idx < LIST.length) {
        this._owner = idx;
        TB.clearExpected();
        i = idx;
      } else if (typeof this._owner === 'number' && this._owner >= 0) {
        // 本实例归属已锁定：不再读取可能滞后的 getCurrentPages()，彻底避免切回旧 tab 时先闪成上一页再跳回
        i = this._owner;
      } else {
        const owned = ownerIndex(this);
        if (owned >= 0) {
          this._owner = owned;
          i = owned;
        } else {
          const exp = TB.peekExpected();
          i = exp >= 0 ? exp : currentIndex();
        }
      }
      this.apply(TB.state(), i);
    },
    apply(st, nextSel) {
      const hidden = !!(st.hidden || TL.isTimeline());
      const up = {};
      if (typeof nextSel === 'number' && nextSel >= 0 && nextSel !== this.data.selected) up.selected = nextSel;
      if (!sameDots(st.dots, this.data.dots)) up.dots = Object.assign({}, st.dots);
      if (hidden !== this.data.hidden) up.hidden = hidden;
      if (Object.keys(up).length) this.setData(up);
    },
    go(e) {
      if (this.data.hidden || TL.isTimeline()) return;
      const i = Number(e.currentTarget.dataset.i);
      if (!LIST[i]) return;
      // 按当前真实页面路由判断是否已在目标 tab，不拿可能滞后的 selected 拦截点击
      const cur = currentIndex();
      if (cur === i) {
        this._owner = i;
        if (i !== this.data.selected) this.setData({ selected: i });
        return;
      }
      TB.expect(i);
      wx.switchTab({ url: '/' + LIST[i].path, fail() { TB.clearExpected(); } });
    },
  },
});
