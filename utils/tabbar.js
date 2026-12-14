// 自定义标签栏（custom-tab-bar，2026-12-13）的共享状态：哪个 tab 有提醒、要不要藏起来（访客）。
//   微信原生红点改不了颜色大小，换成自绘标签栏后提醒画成「名字前琥珀小点 + 名字加深」（方案 B）；
//   原生的 showTabBarRedDot / hideTabBar 对自绘标签栏不起作用，一律经这里，每个 tab 页自己那份标签栏订阅同一份状态
let st = { dots: {}, hidden: false };
const subs = [];

function emit(ev) { subs.slice().forEach((f) => { try { f(st, ev); } catch (e) {} }); }

// 设某个 tab 的提醒（index 按 app.json 的 tabBar.list 顺序）；调用方自己去重，这里每次都通知
function dot(index, on) {
  on = !!on;
  if (!!st.dots[index] !== on) st = Object.assign({}, st, { dots: Object.assign({}, st.dots, { [index]: on }) });
  emit({ index, on });
}
function hide(hidden) {
  hidden = !!hidden;
  if (st.hidden !== hidden) st = Object.assign({}, st, { hidden });
  emit({ hidden });
}
const state = () => st;
// 订阅：返回取消函数（标签栏组件 detached 时取消）
function watch(fn) {
  subs.push(fn);
  return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); };
}

// 页面 onShow 时显式同步本页自定义标签栏的选中项与状态（微信不保证触发 custom-tab-bar 的 pageLifetimes.show，
// 新 tab 首次 attached 时 getCurrentPages() 也可能还是上一页）
function sync(page, idx) {
  if (!page || typeof page.getTabBar !== 'function') return;
  const bar = page.getTabBar();
  if (bar && typeof bar.sync === 'function') bar.sync(idx);
}

module.exports = { dot, hide, state, watch, sync };
