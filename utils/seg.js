// 分段切换（2026-12-05 安卓卡顿）：点了先只移滑块、换选中的字（seg：只给分段用的字段），
// 等这一帧画完（setData 回调）再换下面的内容（apply）。
// 滑块和下面的大块内容放在同一次 setData 里时，安卓上滑块要等内容重画完才开始动，一顿再跳过去；iPhone 看不出来。
// 连着点了两下：只换最后一次的内容
function segSwitch(ctx, seg, apply) {
  const n = ctx._segSeq = (ctx._segSeq || 0) + 1;
  ctx.setData(seg, () => { if (n === ctx._segSeq) apply(); });
}

module.exports = { segSwitch };
