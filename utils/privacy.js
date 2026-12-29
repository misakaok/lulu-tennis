// 微信《用户隐私保护指引》（2026-11-23 用户要求启动时主动提示）：完整指引在微信公众平台后台配置。
//   弹窗自己画（12-17 用户要求，components/privacy-pop）：init() 注册 wx.onNeedPrivacyAuthorization，微信要用户同意时（启动时主动问、
//   拍照 / 选照片 / 地图选点 / 复制等用到隐私接口时）都交给最上面那一页的 <privacy-pop>；同意 / 不同意后回给微信。
//   页面上没有这个组件（不该发生，测试保证每页都有）就按「不同意」处理，这次操作停止。基础库太旧没有这个接口时照旧是微信官方弹窗。
//   冷启动、首个页面显示后查一次 wx.getPrivacySetting：只有 needAuthorization === true（还没同意过）才调 wx.requirePrivacyAuthorize（会走上面的弹窗）。
//   同一次打开（进程没被销毁）只查一次：从后台切回、再次 onShow 都复用这次的结果，不重复弹；已同意的用户不会弹。
//   拒绝 / 关闭：照常使用不需要授权的功能；以后用户主动用到隐私接口时再弹，这次没同意就停止这次操作（isDenied 判断，调用处静默停止并轻提示）。
//   旧版微信没有这两个接口、或查询失败：直接跳过，启动流程照常。
//   和「公开展示授权」（utils/consent.js，players.shown）是两回事：同意隐私指引不会改 shown；两个都要弹时先处理隐私指引（consent 等 ready()）。
//   朋友圈单页模式（utils/timeline.js）：app.js 不调用这里，沿用原来的启动逻辑。

const WAIT_PAGE_MS = 5000; // 等首个页面出现最多等多久（官方弹窗要在页面上显示）
const AFTER_PAGE_MS = 300; // 页面出现后再等一下，等它渲染出来

let task = null;
let contractName = ''; // 后台配置的指引名称（getPrivacySetting 的 privacyContractName），弹窗里可以点开看全文

// ---------- 自绘弹窗 ----------
const AGREE_ID = 'privacy-agree'; // components/privacy-pop 里同意按钮的 id，回给微信的 buttonId 要和它一致
let pending = []; // 等用户回答的微信回调（同一时间可能有几个隐私接口在等）
let pop = null; // 正在显示的弹窗组件
function topPop() {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const page = pages && pages[pages.length - 1];
  return page && typeof page.selectComponent === 'function' ? page.selectComponent('#privacy-pop') : null;
}
function onNeed(resolve) {
  const p = topPop();
  if (!p) { resolve({ event: 'disagree' }); return; }
  pending.push(resolve);
  if (pop && pop !== p) pop.close();
  pop = p;
  try { require('./member').hideTabs(); } catch (e) {} // 弹窗盖整页：标签栏先藏起来
  p.open(contractName);
}
function isOpen() { return !!pop; }
// 弹窗所在页面直接返回 / 卸载了：按不同意结清回调，不让授权队列和启动 task 永远挂起
function dismiss(target) {
  if (pop && (!target || pop === target)) answer(false);
}
// 弹窗里点了「同意并继续」（微信已经记下同意）/「不同意」
function answer(ok) {
  const list = pending;
  pending = [];
  // 先关掉这个弹窗再回给微信：回调里可能马上又要一次授权、打开新弹窗，后关会把新的也关掉
  const p = pop;
  pop = null;
  if (p) { try { p.close(); } catch (e) {} try { require('./member').showTabs(); } catch (e) {} }
  list.forEach((r) => { try { r(ok ? { buttonId: AGREE_ID, event: 'agree' } : { event: 'disagree' }); } catch (e) {} });
}
// 启动时调用一次（app.js onLaunch，朋友圈单页模式不调）
let inited = false;
function init() {
  if (inited || typeof wx.onNeedPrivacyAuthorization !== 'function') return;
  inited = true;
  wx.onNeedPrivacyAuthorization(onNeed);
}

function call(fn, opt) {
  return new Promise((resolve) => {
    try { fn(Object.assign({}, opt, { success: (r) => resolve({ ok: true, r }), fail: (e) => resolve({ ok: false, e }) })); }
    catch (e) { resolve({ ok: false, e }); }
  });
}

// 等到首个页面已经显示（getCurrentPages 有页面），超时也继续（让微信自己处理）
function waitPage() {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      if (pages && pages.length) { setTimeout(resolve, AFTER_PAGE_MS); return; }
      if (Date.now() - t0 >= WAIT_PAGE_MS) { resolve(); return; }
      setTimeout(tick, 100);
    };
    tick();
  });
}

/**
 * 结果：'agreed'（已同意，或这次点了同意）/ 'denied'（拒绝或关闭）/ 'unsupported'（旧版微信没有接口）/ 'error'（查询失败）
 */
async function run() {
  if (typeof wx.getPrivacySetting !== 'function' || typeof wx.requirePrivacyAuthorize !== 'function') return 'unsupported';
  const s = await call(wx.getPrivacySetting);
  if (!s.ok || !s.r) return 'error';
  if (s.r.privacyContractName) contractName = s.r.privacyContractName;
  if (s.r.needAuthorization !== true) return 'agreed';
  await waitPage();
  const a = await call(wx.requirePrivacyAuthorize);
  return a.ok ? 'agreed' : 'denied';
}

// 启动时调用（app.js onShow）：同一次打开只执行一次，之后返回同一个结果
function ensure() {
  if (!task) task = run().catch(() => 'error');
  return task;
}
// 等隐私指引处理完（公开展示授权弹窗之前用）；没有启动过检查（比如测试、朋友圈单页）就不等
function ready() { return task || Promise.resolve('skipped'); }

// 接口失败是不是因为用户没同意隐私指引（官方弹窗里拒绝 / 关闭）：errno 104
const isDenied = (e) => !!e && (e.errno === 104 || /privacy permission is not authorized/i.test(e.errMsg || ''));
// 后台指引里没声明这项（真机才会拦）：errno 112
const isUndeclared = (e) => !!e && (e.errno === 112 || /not declared in the privacy/i.test(e.errMsg || ''));
// 没同意就停止这次操作：只轻提示一下，不弹窗、不报错
function stopped() {
  try { wx.showToast({ title: '未同意隐私保护指引，已停止这次操作', icon: 'none' }); } catch (e) {}
}

// 复制（剪切板也属于隐私接口）失败：没同意隐私指引就停止，其他原因轻提示
function copyFail(e) {
  if (isDenied(e)) { stopped(); return; }
  try { wx.showToast({ title: '没有复制成功，请重试', icon: 'none' }); } catch (x) {}
}

module.exports = { init, answer, dismiss, isOpen, ensure, ready, isDenied, isUndeclared, stopped, copyFail, WAIT_PAGE_MS, AGREE_ID };
