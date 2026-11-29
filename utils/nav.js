// 会来回循环的链接（比赛详情 ↔ 球员主页 ↔ 活动详情 ↔ 某位球员的全部比赛）用这个打开页面：
// 微信最多叠 10 层页面，满了 navigateTo 会直接失败、点了没反应。快满时改成替换当前页（返回时少一层，但不会点不动）
const MAX_PAGES = 10;
function go(url) {
  let n = 0;
  try { n = getCurrentPages().length; } catch (e) {}
  if (n >= MAX_PAGES - 1) { wx.redirectTo({ url }); return; }
  wx.navigateTo({ url, fail: () => wx.redirectTo({ url }) });
}
module.exports = { go, MAX_PAGES };
