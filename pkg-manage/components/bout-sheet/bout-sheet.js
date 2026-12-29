// 红蓝对抗「加一场 / 改一场」的底部弹层：选单打或双打，再从红队、蓝队里各点 1 或 2 位。
//   活动详情（pages/draw-view）和创建页（pkg-manage/draw-new）共用；只负责选，保存、删除由页面做。
//   red / blue：[{ name, lv }]（lv 是水平小字，可以没有）；bout：{ a, b, size（几对几，缺人时要带） } 是要改的那一场，null 是新加
//   slot：时间场地那一行的文字（活动详情里改已有场次时才有，不传不显示）
//   触发 save（{ a, b }）、remove、slot、close
const E = require('../../../utils/event');

Component({
  options: { addGlobalClass: true }, // 用 app.wxss 的按钮、分段
  properties: {
    red: { type: Array, value: [] },
    blue: { type: Array, value: [] },
    bout: { type: Object, value: null },
    removable: { type: Boolean, value: false },
    slot: { type: String, value: '' },
    busy: { type: Boolean, value: false },
  },
  data: { size: 2, a: [], b: [], redOn: {}, blueOn: {} },
  lifetimes: {
    attached() {
      const x = this.data.bout;
      this.put(x ? { size: (x.size || x.a.length) === 1 ? 1 : 2, a: x.a.slice(), b: x.b.slice() } : {});
    },
  },
  methods: {
    put(patch) {
      const on = (l) => l.reduce((m, n) => { m[n] = true; return m; }, {});
      const s = Object.assign({ size: this.data.size, a: this.data.a, b: this.data.b }, patch);
      this.setData(Object.assign(s, { redOn: on(s.a), blueOn: on(s.b) }));
    },
    setSize(e) {
      const size = Number(e.currentTarget.dataset.v);
      this.put({ size, a: this.data.a.slice(0, size), b: this.data.b.slice(0, size) });
    },
    // 点已选的取消；满了再点别人，换掉最早选的那位
    tap(e) {
      const { side, n } = e.currentTarget.dataset, cur = this.data[side];
      this.put({ [side]: cur.indexOf(n) >= 0 ? cur.filter((x) => x !== n) : cur.concat([n]).slice(-this.data.size) });
    },
    save() {
      if (this.data.busy) return;
      const { a, b, size } = this.data;
      if (a.length !== size || b.length !== size) { wx.showToast({ title: `两队各选 ${size} 位`, icon: 'none' }); return; }
      const names = (l) => l.map((x) => x.name);
      const err = E.boutError({ red: names(this.data.red), blue: names(this.data.blue) }, { a, b });
      if (err) { wx.showToast({ title: err, icon: 'none' }); return; }
      this.triggerEvent('save', { a, b });
    },
    // 去排时间场地：人改过还没保存的先提醒，不悄悄丢掉
    openSlot() {
      const { a, b, bout, busy } = this.data;
      if (busy || !bout) return;
      const same = (x, y) => x.length === y.length && x.every((n) => y.indexOf(n) >= 0);
      if (!same(a, bout.a) || !same(b, bout.b)) { wx.showToast({ title: '换了人，请先保存', icon: 'none' }); return; }
      this.triggerEvent('slot');
    },
    remove() { if (!this.data.busy) this.triggerEvent('remove'); },
    close() { this.triggerEvent('close'); },
    noop() {},
  },
});
