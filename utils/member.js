// 成员资格（前端）：云函数每次都会校验，这里负责「被拒绝时」清掉受保护的缓存、跳到准入页
// 触发时机：小程序启动 / 回到前台、任何云函数返回 NOT_MEMBER
const GATE = '/pages/gate/gate';
const KEEP = { my_openid: 1, last_rules: 1, last_event_rules: 1, after_gate: 1 };

function clearProtected() {
  require('./memo').invalidate();
  try { require('./alerts').reset(); } catch (e) {} // 「看过」的记录在本机存储里，下面一起删；这里清内存和角标
  try { require('./db').forget(); } catch (e) {} // 本机缓存清空后，下次读取要重新整理并写回
  try {
    const info = wx.getStorageInfoSync();
    (info.keys || []).forEach((k) => { if (!KEEP[k]) wx.removeStorageSync(k); });
  } catch (e) {}
}

// 页面参数拼回查询串（onLoad 拿到的参数已经解码过，这里重新编码）
function queryOf(options) {
  const q = Object.keys(options || {}).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(options[k])).join('&');
  return q ? '?' + q : '';
}

// 访客：不是正式成员（2026-12-04 审核「登录规范」：准入页点左上角主页 / 返回要有效，不能又被弹回准入页）。
//   被拦下去准入页后点主页，活动首页显示固定介绍和「用邀请码加入」（pages/draw 的 guest），隐藏底部标签栏（别的 tab 都要成员）；
//   确认是正式成员后（status 读到 active）取消，下次进 tab 页时把标签栏显示回来（showTabs，由 alerts.applyBadges 调）
let guest = false, tabHidden = false;
const isGuest = () => guest;
const hasWx = (name) => typeof wx !== 'undefined' && typeof wx[name] === 'function';
function hideTabs() {
  tabHidden = true;
  if (hasWx('hideTabBar')) wx.hideTabBar({ animation: false, fail() {} });
}
function showTabs() {
  if (!tabHidden || guest || !hasWx('showTabBar')) return;
  wx.showTabBar({ animation: false, success: () => { tabHidden = false; }, fail() {} }); // 不在 tab 页时会失败：下次进 tab 页再显示
}

let kicking = false;
function kickout(status) {
  clearProtected();
  guest = true;
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const page = pages.length ? pages[pages.length - 1] : null;
  const cur = page ? page.route : '';
  if (cur === 'pages/gate/gate' || kicking) return;
  if (cur === 'pages/draw/draw' && page.data && page.data.guest) return; // 已经在访客首页：留在这里，不再弹去准入页
  kicking = true;
  if (cur) { try { wx.setStorageSync('after_gate', '/' + cur + queryOf(page.options)); } catch (e) {} } // 带上参数：从分享的活动链接进来，加入后回到那个活动
  wx.reLaunch({ url: GATE + (status ? '?status=' + status : ''), complete: () => { kicking = false; } });
}

// 同时发起的校验合并成一次（回到前台时 app.js 和当前页面会各调一次）；不缓存结果，每次新的校验都问云函数
let statusTask = null;
function status() {
  if (!statusTask) statusTask = fetchStatus().finally(() => { statusTask = null; });
  return statusTask;
}
// 只用来显示（「我的」页的用户 ID、管理员入口、待审核数）：结果在内存里缓存 60 秒（utils/memo.js），
// 自己的任何写操作、下拉刷新都会作废；正在进行的校验直接复用。不能用来判断成员资格（那个用 status / check）
function statusCached() {
  const memo = require('./memo');
  return memo.get('memberStatus', memo.ANY, status);
}
async function fetchStatus() {
  const cloud = require('./cloud');
  const r = await cloud.call('memberStatus');
  try {
    wx.setStorageSync('my_openid', r.uid);
    wx.setStorageSync('is_admin', !!r.isAdmin); // 只用来决定显示哪些按钮，权限由云函数判断
    if (r.status === 'active') wx.setStorageSync('member_ok_at', Date.now()); else clearProtected();
  } catch (e) {}
  guest = r.status !== 'active';
  applyBadge(r);
  if (r.status === 'active') {
    require('./rackets').refreshBadge(); // 球拍穿线 / 维护到期提醒（只在确认是正式成员后查）
    require('./alerts').refresh(); // 不漏消息：「活动」数字、「战绩」小红点（停在别的页面也能看到；和首页同时读不会重复请求）
  }
  return r;
}

// 管理员：有新的加入申请待审核时，底部「我的」上显示红点（处理完自动消失）。当前不在 tab 页时设置会失败，忽略即可
const ME_TAB = 4; // 底部第 5 个（活动、战绩、排行、球拍、我的）
function applyBadge(r) {
  try {
    const n = r && r.isAdmin && r.status === 'active' ? r.pendingApply || 0 : 0;
    if (n > 0) wx.showTabBarRedDot({ index: ME_TAB, fail() {} });
    else wx.hideTabBarRedDot({ index: ME_TAB, fail() {} });
  } catch (e) {}
}

// 启动 / 回到前台时重新校验；不是正式成员就清缓存、去准入页
async function check() {
  try {
    const r = await status();
    if (r.status !== 'active') kickout(r.status);
    else require('./consent').checkOnLaunch(r); // 老成员还没选公开展示授权：弹窗问一次
    return r;
  } catch (e) { return null; } // 网络问题：不处理（云函数仍会拦截所有数据请求）
}

// 当前用户是不是管理员（本机记录，只用于界面显示；最近一次校验成员资格时更新）
function isAdminLocal() { try { return !!wx.getStorageSync('is_admin'); } catch (e) { return false; } }
// 本机 24 小时内确认过是正式成员（和 utils/db.js 读受保护缓存同一个口径）：只用来让页面先显示、不等云端校验，
// 页面仍要调 status() 实时校验，不通过再收起；权限一律由云函数判断
function knownActive() {
  try { const ok = wx.getStorageSync('member_ok_at'); return !!ok && Date.now() - ok <= 24 * 3600 * 1000; } catch (e) { return false; }
}

module.exports = { status, statusCached, check, kickout, clearProtected, isAdminLocal, knownActive, isGuest, hideTabs, showTabs, GATE };
