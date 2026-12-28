// 活动详情「一键智能排场」的底部弹层：只负责显示，点了什么用 act 事件交给页面（{ name, dataset, value }，做法在 pkg-manage/utils/slot-kit.js）
const AS = require('../../utils/auto-slot');

const ACTS = [
  'autoSlotCancel', 'autoSlotDate', 'autoSlotTime', 'autoSlotStep', 'autoSlotGap',
  'autoSlotRange', 'autoSlotCourt', 'autoSlotMore', 'autoSlotCourtType', 'autoSlotNoB2B',
  'autoSlotLayout', 'autoSlotZone', 'autoSlotMode', 'autoSlotApply',
];

Component({
  options: { addGlobalClass: true }, // 用 app.wxss 的按钮、小字
  properties: {
    autoSlot: { type: Object, value: null },
    busy: { type: Boolean, value: false },
  },
  data: {
    stepOpts: AS.STEP_OPTS,
    gapOpts: AS.GAP_OPTS,
    courtRangeOpts: [AS.COURT_OPTS, AS.COURT_OPTS.map((c) => '到 ' + c)],
  },
  methods: ACTS.reduce((m, name) => {
    m[name] = function act(e) { this.triggerEvent('act', { name, dataset: e.currentTarget.dataset, value: e.detail && e.detail.value }); };
    return m;
  }, { noop() {} }),
});
