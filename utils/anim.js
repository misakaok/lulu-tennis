// 页面动画相关的小工具。数字滚动（roll）2026-12-06 已删除：安卓上每 28ms setData 一次会卡，数字一律直接显示，不要加回。

// 是不是被新打开的子页面盖住（点进详情），而不是切了 tab / 退到后台。战绩页不漏消息用它判断要不要去掉「新」标签：
// 点进详情时 onHide 可能比新页面进页面栈早，所以战绩页隔 LEAVE_MS 再看一次
function covered(ctx) {
  try {
    const ps = getCurrentPages();
    return ps.indexOf(ctx) >= 0 && ps[ps.length - 1] !== ctx;
  } catch (e) { return false; }
}
const LEAVE_MS = 200;

module.exports = { covered, LEAVE_MS };
