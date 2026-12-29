// 选球员的底部弹层（2026-11-24 用户要求：人多了系统滚轮不好选）：顶部按名字搜索，下面带头像的名字点选。
//   补录积分（pages/cup-edit）、管理员代报名（pages/draw-view）、先加入的球友（pkg-manage/draw-new）共用。
//   list：[{ uid, name, g（性别）, tag（右侧小字，如「冠军」）, on（选中）, off（变灰）, free（组名，如「周六方便」：这些人单独分一组排前面）, av（头像用的用户 ID，不填用 uid；移除报名时 uid 是报名记录） }]，由页面算好；
//   搜索只在本机按名字筛选，不保存、不上传。点名字触发 pick（{ uid }），多选时「确定」触发 confirm，关闭触发 close；
//   extra 有文字时底部多一个次要按钮（如代报名选搭档时的「不带搭档」），点了触发 extra。
//   页面用 wx:if 控制显示：每次打开都是新的，搜索框是空的。代报名、先加入的球友都是多选，双打选完一队回到选人界面；
//   弹层不关、直接换场景（切去选搭档或回到选人界面、标题变了、可选的人换了一批）时也清空搜索词；多选时只是勾选状态变了（同一批人）不清空
const SP = require('../../../utils/sign-picks');

Component({
  options: { addGlobalClass: true }, // 用 app.wxss 的 .btn-line / .btn-primary / .avatar
  properties: {
    title: { type: String, value: '选择球员' },
    sub: { type: String, value: '点名字选中' },
    multi: { type: Boolean, value: false },
    list: { type: Array, value: [] },
    empty: { type: String, value: '没有可选的球友' },
    extra: { type: String, value: '' },
  },
  // 复合监听：title 与 list 同帧切换场景只算一次，并合并 q 与 shown 为单次 setData
  observers: {
    'title, list': function () { if (this._ready) this.filter(); },
  },
  data: { q: '', shown: [] },
  lifetimes: {
    attached() { this._ready = true; this.filter(); },
    detached() { this._ready = false; },
  },
  methods: {
    filter(nextQ) {
      const list = this.data.list || [];
      const scene = this.data.title + '|' + list.map((x) => x.uid).join(',');
      let qVal = nextQ !== undefined ? nextQ : this.data.q;
      const patch = {};
      if (nextQ !== undefined) patch.q = qVal;
      else if (this.scene !== undefined && scene !== this.scene && qVal) { qVal = ''; patch.q = ''; }
      this.scene = scene;
      const q = String(qVal || '').trim().toLowerCase();
      patch.shown = SP.grouped(q ? list.filter((x) => x.name.toLowerCase().indexOf(q) >= 0) : list);
      this.setData(patch);
    },
    onQ(e) { this.filter(e.detail.value); },
    tap(e) { this.triggerEvent('pick', { uid: e.currentTarget.dataset.uid }); },
    confirm() { this.triggerEvent('confirm'); },
    more() { this.triggerEvent('extra'); },
    close() { this.triggerEvent('close'); },
    noop() {},
  },
});
