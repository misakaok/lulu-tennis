// 会来回循环的链接（比赛详情 ↔ 球员主页 ↔ 活动详情 ↔ 某位球员的全部比赛）用这个打开页面：
// 微信最多叠 10 层页面，满了 navigateTo 会直接失败、点了没反应。快满时改成替换当前页（返回时少一层，但不会点不动）
const MAX_PAGES = 10;
function go(url) {
  let n = 0;
  try { n = getCurrentPages().length; } catch (e) {}
  if (n >= MAX_PAGES - 1) { wx.redirectTo({ url }); return; }
  wx.navigateTo({ url, fail: () => wx.redirectTo({ url }) });
}

// 保存成功后过一会儿（先让提示显示完）再返回 / 跳转：到时这一页还在最上面才执行。
//   这期间用户自己先返回了（或又打开了别的页），就不再多退一层、不替换掉别的页面（2026-12-07）。
//   page.leaving：各页保存成功、等着离开时设上，这段时间再点提交不会重复提交（创建活动连点会多建一个）；
//   不离开了就解开，回到这一页还能接着用。拿不到页面栈时照常执行
function stillHere(page) {
  let stack = null;
  try { stack = getCurrentPages(); } catch (e) {}
  const here = !stack || !stack.length || stack[stack.length - 1] === page;
  if (!here) page.leaving = false;
  return here;
}
module.exports = { go, stillHere, MAX_PAGES };
