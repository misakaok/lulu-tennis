// 微信《用户隐私保护指引》的自绘弹窗（12-17 用户要求：版式参考品牌小程序的「用户隐私保护提示」——白卡居中、粗标题、说明、
//   大按钮「同意并继续」、下面一行「不同意」；按钮用淡紫 .btn-primary，不用黑色）。
// 每个页面末尾放一个 <privacy-pop id="privacy-pop" />（tests/privacy.test.js 检查）：utils/privacy.js 在 wx.onNeedPrivacyAuthorization 里
//   找到最上面那一页的这个组件打开。「同意并继续」必须是 open-type="agreePrivacyAuthorization" 的 button（微信只认它记下同意），
//   点完再由 utils/privacy.js 回 { buttonId, event: 'agree' }。不做动画
Component({
  options: { addGlobalClass: true },
  data: { show: false, name: '' },
  lifetimes: {
    detached() { if (this.data.show) require('../../utils/privacy').dismiss(this); },
  },
  methods: {
    open(name) { this.setData({ show: true, name: name || '《LULU 网球小程序隐私保护指引》' }); },
    close() { if (this.data.show) this.setData({ show: false }); },
    onAgree() { require('../../utils/privacy').answer(true); },
    onDisagree() { require('../../utils/privacy').answer(false); },
    // 点指引名称：打开微信公众平台后台配置的完整指引
    openContract() { if (typeof wx.openPrivacyContract === 'function') wx.openPrivacyContract({ fail() {} }); },
    noop() {},
  },
});
