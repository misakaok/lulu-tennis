// 分段切换（2026-12-05 安卓卡顿）：点了先只换选中项（seg：只给分段用的字段，滑块直接摆过去、不做滑动动画），
// 等这一帧画完（setData 回调）再换下面的内容（apply）。
// 选中项和下面的大块内容放在同一次 setData 里时，安卓上选中项要等内容重画完才亮，点了像没反应；分两步点了马上有反馈。
// 连着点了两下：只换最后一次的内容。序号按分段字段分开记：同一页有两个分段时，点了这个不会把另一个的内容丢掉
function segSwitch(ctx, seg, apply) {
  const seqs = ctx._segSeq = ctx._segSeq || {}, k = Object.keys(seg)[0];
  const n = seqs[k] = (seqs[k] || 0) + 1;
  ctx.setData(seg, () => { if (n === seqs[k]) apply(); });
}

module.exports = { segSwitch };
