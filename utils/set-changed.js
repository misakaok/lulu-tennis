// 只把和页面上已经画着的不一样的字段交给 setData（2026-12-05 安卓卡顿）。
//   页面先用本机缓存画、云端读完再画一次，两次内容多半一样；整块再传一遍，渲染层要重新比对、重排，
//   正好压在入场动画上，安卓上会卡一下（iPhone 不明显）。按顶层字段比较（JSON），一样的不传：
//   - 带路径的字段（'me.played'、'list[0].x'，比如数字滚动的帧）照传；
//   - 和页面上的是同一个对象（可能被原地改过，比不出来）照传，不猜；
//   - 全都一样就不调 setData（给了回调的照样回调）。
// 返回实际传了几个字段
function setChanged(ctx, next, cb) {
  const data = ctx.data || {};
  const out = {};
  let n = 0;
  Object.keys(next || {}).forEach((k) => {
    const v = next[k], cur = data[k];
    let same = false;
    if (!/[.[]/.test(k)) {
      if (v === cur) same = v === null || typeof v !== 'object';
      else if (v && cur && typeof v === 'object' && typeof cur === 'object') same = JSON.stringify(v) === JSON.stringify(cur);
    }
    if (!same) { out[k] = v; n++; }
  });
  if (n) ctx.setData(out, cb);
  else if (cb) Promise.resolve().then(cb);
  return n;
}

module.exports = { setChanged };
