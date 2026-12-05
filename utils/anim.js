// 数字滚动：场数、胜率、等级分第一次显示时从 0 滚到实际值（纯展示，不改数据）。
// 用法：把起始帧并进渲染的那一次 setData（路径写在整块数据后面，会盖住对应字段）
//   this.setData(Object.assign({ me }, Anim.roll(this, { 'me.played': me.played, 'me.rate': me.rate })));
// 每个页面 / 组件实例只滚一次；滚动中又有新的渲染时（再次调用 roll，比如先用本机缓存画、云端读完又画一次）
// 接着滚到新的值，不跳到终点再停（2026-11-25 用户嫌数字闪一下）。
// 切 tab 回来不重播（2026-11-29 用户觉得闪，战绩、排行、球拍都不重播）：入场动画和数字滚动只在页面第一次出现时播一次。
const MS = 600;   // 总时长：0.6s，和比赛详情的比分入场一样快（2026-12-05 用户嫌原来 0.75s 慢，所有页面统一）
const STEP = 28;  // 每帧间隔（逻辑层没有 requestAnimationFrame）；28ms 兼顾 iOS 顺滑和中低端安卓 setData 的通信开销

const ease = (t) => 1 - Math.pow(1 - t, 4); // 快起慢刹（4 次方减速）

// 把文字里的每个数字按进度 t（0～1）缩小，小数位数不变：'12胜 5负' → '6胜 3负'，'3.52' → '1.76'
function rollText(v, t) {
  return String(v).replace(/\d+(\.\d+)?/g, (m, dec) => {
    const n = parseFloat(m) * t;
    return dec ? n.toFixed(dec.length - 1) : String(Math.round(n));
  });
}

function frame(values, t) {
  const out = {};
  Object.keys(values).forEach((k) => { out[k] = t >= 1 ? values[k] : rollText(values[k], t); });
  return out;
}

function stop(ctx) {
  if (ctx._rollTimer) { clearTimeout(ctx._rollTimer); ctx._rollTimer = null; }
}

// values：{ 数据路径: 最终值 }。返回要并进同一次 setData 的起始帧；不需要滚动时返回 {}
function pickNums(values) {
  const target = {};
  Object.keys(values || {}).forEach((k) => { if (/[1-9]/.test(String(values[k]))) target[k] = values[k]; });
  return target;
}

function roll(ctx, values) {
  if (ctx._rollTimer) { // 正在滚：换成新的终点接着滚，这次 setData 里放当前进度的那一帧（不让整块数据把数字一下子盖成终值）
    ctx._rollTarget = pickNums(values);
    return frame(ctx._rollTarget, ease(Math.min(1, (Date.now() - ctx._rollStart) / MS)));
  }
  if (ctx._rolled) return {};
  const target = pickNums(values);
  if (!Object.keys(target).length) return {}; // 还没有数据（都是 0 或「暂无」）：等有数据的那次渲染再滚
  ctx._rolled = true;
  ctx._rollTarget = target;
  ctx._rollStart = Date.now();
  const tick = () => {
    const t = Math.min(1, (Date.now() - ctx._rollStart) / MS);
    ctx.setData(frame(ctx._rollTarget, ease(t)));
    ctx._rollTimer = t < 1 ? setTimeout(tick, STEP) : null;
  };
  ctx._rollTimer = setTimeout(tick, STEP);
  return frame(target, 0);
}

// 是不是被新打开的子页面盖住（点进详情），而不是切了 tab / 退到后台。战绩页不漏消息用它判断要不要去掉「新」标签：
// 点进详情时 onHide 可能比新页面进页面栈早，所以战绩页隔 LEAVE_MS 再看一次
function covered(ctx) {
  try {
    const ps = getCurrentPages();
    return ps.indexOf(ctx) >= 0 && ps[ps.length - 1] !== ctx;
  } catch (e) { return false; }
}
const LEAVE_MS = 200;

module.exports = { roll, stop, rollText, covered, MS, LEAVE_MS, ease };
