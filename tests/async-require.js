// 分包异步加载（require.async）：测试里用沙箱加载页面时，给传进去的 require 补上 .async
//   withAsync(req)：异步返回同一个 req 取到的模块；slotKitOn(v, wx)：排场模块已经取好的活动详情页（和页面 loadSlotKit 取到后做的一样），弹窗、提示走传进来的 wx
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

const withAsync = (req) => {
  const r = (id) => req(id);
  r.async = (id) => Promise.resolve().then(() => req(id));
  return r;
};
const slotKitOn = (v, wx) => {
  const file = path.resolve(__dirname, '../pkg-manage/utils/slot-kit.js'), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: createRequire(file), module, wx, console });
  const kit = module.exports;
  return Object.assign(v, kit.sheet, { slotKit: kit });
};
module.exports = { withAsync, slotKitOn };
