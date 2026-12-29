// 云开发环境 ID：只有一个环境时可以留空（自动使用默认环境）
// 有多个环境时，填控制台「设置」里的环境 ID，例如 'tennis-7g8xxxx'
const ENV_ID = '';

App({
  globalData: { envId: ENV_ID },
  onLaunch() {
    if (!wx.cloud) {
      console.error('请使用 2.2.3 或以上的基础库以使用云能力');
      return;
    }
    wx.cloud.init(ENV_ID ? { env: ENV_ID, traceUser: true } : { traceUser: true });
    // 朋友圈单页模式：在首页与 custom-tab-bar 挂载前先藏起标签栏，不调云函数（utils/timeline.js）
    if (require('./utils/timeline').isTimeline()) { require('./utils/member').hideTabs(); return; }
    require('./utils/privacy').init(); // 隐私指引用自绘弹窗（components/privacy-pop）
    // 本机存着的头像缩略图：启动后马上问一次还公开吗（utils/photo.js 的 warm），延后一拍、不挡启动；本机 24 小时内确认过身份才有缓存可问
    if (require('./utils/member').knownActive()) setTimeout(() => require('./utils/photo').warm(), 0);
  },
  // 启动和每次回到前台查一次本人状态（谁打开都直接用，12-17）；还没选公开展示授权的问一次
  // 微信《用户隐私保护指引》：冷启动后首个页面显示时查一次，没同意过才弹官方窗口；同一次打开从后台切回不重复（见 utils/privacy.js）
  onShow() {
    if (require('./utils/timeline').isTimeline()) return; // 朋友圈单页模式：不校验、不跳转（见 utils/timeline.js）
    require('./utils/privacy').ensure();
    require('./utils/member').check();
  },
  // 要打开的页面不存在（比如已删除的挑战书 pages/challenge 的旧分享卡片）：进活动首页，不停在微信的「页面不存在」（2026-12-04）。
  // 必须在回调里同步跳转；活动首页是 tab 页，用 switchTab
  onPageNotFound() {
    wx.switchTab({ url: '/pages/draw/draw' });
  },
});
