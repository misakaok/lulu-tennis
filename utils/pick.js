// 原因一律从固定选项里选（E.REASONS），点选比打字快，也不用检测内容；云端不收手写的。
// 取消返回 null。title 只有安卓会显示在选项上方。
const E = require('./event');

function reason(kind, title) {
  const list = E.REASONS[kind] || [];
  return new Promise((resolve) => wx.showActionSheet({
    alertText: title || '请选择原因', itemList: list,
    success: (r) => resolve(list[r.tapIndex] || null), fail: () => resolve(null),
  }));
}

module.exports = { reason };
