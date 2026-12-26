// 本人状态（前端）：12-17 起去掉准入页、球队口令和邀请（用户要求），谁打开都直接用，云函数不看成员记录、不拦人。
//   启动 / 回到前台查一次状态（memberStatus，云端顺手登记进成员名单）：拿用户 ID、是不是管理员、公开展示授权、有没有资料
const KEEP = { my_openid: 1, last_rules: 1, last_event_rules: 1 };

// 清空本机存的个人数据和缓存（保留用户 ID 等少数几项），场边记分草稿、冲场进度也一起清
function clearProtected() {
  require('./memo').invalidate();
  try { require('./alerts').reset(); } catch (e) {} // 「看过」的记录在本机存储里，下面一起删；这里清内存和角标
  try { require('./db').forget(); } catch (e) {} // 本机缓存清空后，下次读取要重新整理并写回
  try {
    const info = wx.getStorageInfoSync();
    (info.keys || []).forEach((k) => { if (!KEEP[k]) wx.removeStorageSync(k); });
  } catch (e) {}
}

const hasWx = (name) => typeof wx !== 'undefined' && typeof wx[name] === 'function';
// 自绘标签栏（12-13）：显示 / 隐藏只改 utils/tabbar.js 的状态。不能调原生 wx.showTabBar：会把微信自带的那条也叫出来，底部变成两排（12-26）；
//   原生 hideTabBar 只在朋友圈单页模式调（那里不会再显示回来），隐私弹窗只藏自绘的
let tabHidden = false;
function hideTabs() {
  tabHidden = true;
  require('./tabbar').hide(true);
  let single = false;
  try { single = require('./timeline').isTimeline(); } catch (e) {}
  if (single && hasWx('hideTabBar')) wx.hideTabBar({ animation: false, fail() {} });
}
function showTabs() {
  if (!tabHidden) return;
  try { if (require('./timeline').isTimeline()) return; } catch (e) {}
  try { if (require('./privacy').isOpen()) return; } catch (e) {}
  tabHidden = false;
  require('./tabbar').hide(false);
}

// 同时发起的校验合并成一次（回到前台时 app.js 和当前页面会各调一次）；不缓存结果，每次新的校验都问云函数
let statusTask = null;
function status() {
  if (!statusTask) statusTask = fetchStatus().finally(() => { statusTask = null; });
  return statusTask;
}
// 只用来显示（「我的」页的用户 ID、管理员入口）：结果在内存里缓存 60 秒（utils/memo.js），
// 自己的任何写操作、下拉刷新都会作废；正在进行的查询直接复用
function statusCached() {
  const memo = require('./memo');
  return memo.get('memberStatus', memo.ANY, status);
}
async function fetchStatus() {
  const cloud = require('./cloud');
  const memo = require('./memo');
  const since = memo.epoch();
  const r = await cloud.call('memberStatus');
  try {
    wx.setStorageSync('my_openid', r.uid);
    wx.setStorageSync('is_admin', !!r.isAdmin); // 只用来决定显示哪些按钮，权限由云函数判断
    wx.setStorageSync('joined_at', r.joinedAt || 0); // 「我的」头卡「加入 LULU 第 N 天」第一帧用
    wx.setStorageSync('member_ok_at', Date.now());
  } catch (e) {}
  // 最新结果放进 statusCached 的缓存（期间有过作废就不放）
  memo.put('memberStatus', memo.ANY, r, since);
  require('./rackets').refreshBadge(); // 球拍穿线 / 维护到期提醒
  require('./alerts').refresh(); // 不漏消息：「活动」数字、「战绩」小红点（停在别的页面也能看到；和首页同时读不会重复请求）
  return r;
}

// 启动 / 回到前台时查一次：还没选公开展示授权的问一次。没资料的不自动带去资料页（12-17 用户要求）：
//   先随便看，点「报名」时才提示设置昵称（活动详情 joinNow → 资料页 from=signup）
async function check() {
  try {
    const r = await status();
    require('./consent').checkOnLaunch(r);
    return r;
  } catch (e) { return null; } // 网络问题：不处理，下次回到前台再查
}

// 当前用户是不是管理员（本机记录，只用于界面显示；最近一次查状态时更新）
function isAdminLocal() { try { return !!wx.getStorageSync('is_admin'); } catch (e) { return false; } }
// 本机 24 小时内查到过状态（和 utils/db.js 读本机缓存同一个口径）：只用来让页面先显示管理员入口、不等云端，
// 页面仍要调 status() 实时确认，不是管理员再收起；权限一律由云函数判断
function knownActive() {
  try { const ok = wx.getStorageSync('member_ok_at'); return !!ok && Date.now() - ok <= 24 * 3600 * 1000; } catch (e) { return false; }
}

module.exports = { status, statusCached, check, clearProtected, isAdminLocal, knownActive, hideTabs, showTabs };
