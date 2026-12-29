// 个人装备实验室：实战交叉分析（球拍/球线 × 战绩）+ 双拍参数配重对比 + 穿线磅数经验参考
//   2026-12-05 核对：交叉分析两边各满 5 场才写对比；参考库只放空拍参数、挥重要实测；磅数参考不再按拍面加减
const db = require('../../utils/db');
const racketsAPI = require('../../utils/rackets');
const K = require('../../utils/racket');
const Lab = require('../utils/racket-lab');

const TABS = [
  { value: 'cross', label: '实战分析' },
  { value: 'compare', label: '双拍对比' },
  { value: 'tension', label: '磅数参考' },
];
const pad = (n) => (n < 10 ? '0' + n : '' + n);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DEFAULT_SIDES = {
  sideA: { name: 'Blade 98 16×19', brand: 'wilson', model: 'Blade', weight: '305', balance: '320', sw: '', head: 98, pattern: '16×19', top: 0, side: 0, handle: 0 },
  sideB: { name: 'EZONE 100', brand: 'yonex', model: 'EZONE', weight: '300', balance: '320', sw: '', head: 100, pattern: '16×19', top: 0, side: 0, handle: 0 },
};

Page({
  data: {
    tabs: TABS,
    tab: 'cross',
    tabIdx: 0,
    ready: false,
    cross: null,
    // 双拍对比
    presets: Lab.COMPARE_PRESETS,
    myOptions: [],
    sideA: Object.assign({}, DEFAULT_SIDES.sideA),
    sideB: Object.assign({}, DEFAULT_SIDES.sideB),
    headOpts: Lab.HEAD_OPTS,
    patternOpts: Lab.PATTERN_OPTS,
    cmp: null, pickA: { head: 0, pattern: 0 }, pickB: { head: 0, pattern: 0 },
    // 磅数参考
    tempOpts: Lab.TEMP_OPTS.map((t) => { const p = t.label.split(' '); return { id: t.id, name: p[0], range: p[1] }; }), // 名称和温度分两行写
    matOpts: Lab.MAT_OPTS,
    styleOpts: Lab.STYLE_OPTS,
    armOpts: Lab.ARM_OPTS,
    ten: { temp: 'mild', material: 'poly', style: 'balance', arm: 'normal' },
    tenRes: null,
  },

  onLoad(options) {
    wx.hideShareMenu({ fail() {} });
    const tabs = TABS;
    const t = (options && options.tab) || 'cross';
    const idx = Math.max(0, tabs.findIndex((x) => x.value === t));
    this.setData({ tabs, tab: tabs[idx].value, tabIdx: idx });
    this.recalcCompare();
    this.recalcTension();

    const c = racketsAPI.cachedList ? racketsAPI.cachedList() : null;
    const myId = (db.cachedOpenid && db.cachedOpenid()) || '';
    // 战绩：这次启动已经读到过就用内存里的共享数据（只读），不再读一遍本机存储（2026-12-08 提速）
    if (c) this.applyData(c.rackets, c.logs, (db.firstMatchesOrNull ? db.firstMatchesOrNull() : db.cachedMatches()) || [], myId, false);
    this.load();
  },

  onShow() { if (this.opened) this.load(); this.opened = true; }, // 从球拍详情改型号、加记录、删除回来：重读

  async load() {
    const seq = this.seq = (this.seq || 0) + 1;
    try {
      const [rk, matches, myId] = await Promise.all([
        racketsAPI.load().catch(() => racketsAPI.cachedList()),
        db.matchesShared().catch(() => db.cachedMatches() || []),
        db.myOpenid ? db.myOpenid().catch(() => (db.cachedOpenid && db.cachedOpenid()) || '') : Promise.resolve(''),
      ]);
      if (seq !== this.seq) return;
      this.applyData((rk && rk.rackets) || [], (rk && rk.logs) || [], matches || [], myId || '', true);
    } catch (e) {
      if (seq !== this.seq) return;
      this.setData({ ready: true });
    }
  },

  applyData(rackets, logs, matches, myId, ready) {
    const today = todayStr();
    const cross = Lab.crossAnalyze(rackets, logs, matches, myId, today);
    const myOptions = (rackets || []).slice()
      .sort((a, b) => (a.status === 'retired') - (b.status === 'retired') || (a.no || 0) - (b.no || 0))
      .map((r) => {
        const sp = Lab.specOfRacket(r);
        return {
          id: r.id,
          label: `${K.racketTitle(r)} ${K.racketName(r)}`,
          name: `${K.racketTitle(r)} ${K.racketName(r)}`,
          brand: r.brand || 'other',
          model: r.model || '',
          weight: String(sp.weight),
          balance: String(sp.balance),
          sw: '', // 挥重要实测，参考库不给
          head: sp.head,
          pattern: sp.pattern,
          ref: sp.ref || '', generic: sp.generic,
        };
      });

    const patch = { cross, myOptions };
    if (ready) patch.ready = true;
    // 首次载入时若有个人球拍，自动带入前两支作为对比默认项
    if (!this.initedPairs && myOptions.length) {
      this.initedPairs = true;
      patch.sideA = Object.assign({ top: 0, side: 0, handle: 0 }, myOptions[0]);
      if (myOptions.length >= 2) patch.sideB = Object.assign({ top: 0, side: 0, handle: 0 }, myOptions[1]);
    }
    // 正在对比的那支被删了：换成还在的一支，没有就回到默认型号
    if (ready) ['sideA', 'sideB'].forEach((k, i) => {
      const id = (patch[k] || this.data[k]).id;
      if (!id || myOptions.some((x) => x.id === id)) return;
      const other = (patch[i ? 'sideA' : 'sideB'] || this.data[i ? 'sideA' : 'sideB']).id;
      const next = myOptions.find((x) => x.id !== other);
      patch[k] = next ? Object.assign({ top: 0, side: 0, handle: 0 }, next) : Object.assign({}, DEFAULT_SIDES[k]);
    });
    this.setData(patch, () => this.recalcCompare());
  },

  setTab(e) {
    const v = e.currentTarget.dataset.v;
    const list = this.data.tabs || TABS;
    const idx = list.findIndex((x) => x.value === v);
    if (idx < 0 || v === this.data.tab) return;
    this.setData({ tab: v, tabIdx: idx });
  },

  recalcCompare() {
    const { sideA, sideB, headOpts, patternOpts } = this.data;
    const at = (s) => ({ head: Math.max(0, headOpts.indexOf(s.head)), pattern: Math.max(0, patternOpts.indexOf(s.pattern)) }); // 选择器打开时停在现在的这一项
    this.setData({ cmp: Lab.compareRackets(sideA, sideB), pickA: at(sideA), pickB: at(sideB) });
  },

  pickMyRacket(e) {
    const side = e.currentTarget.dataset.side === 'b' ? 'sideB' : 'sideA';
    const item = this.data.myOptions[Number(e.detail.value)];
    if (!item) return;
    this.setData({ [side]: Object.assign({ top: 0, side: 0, handle: 0 }, item) }, () => this.recalcCompare());
  },

  pickPreset(e) {
    const side = e.currentTarget.dataset.side === 'b' ? 'sideB' : 'sideA';
    const p = this.data.presets[Number(e.detail.value)];
    if (!p) return;
    this.setData({
      [side]: {
        name: p.label, brand: p.brand, model: p.model,
        weight: String(p.weight), balance: String(p.balance), sw: '',
        head: p.head, pattern: p.pattern, top: 0, side: 0, handle: 0,
      },
    }, () => this.recalcCompare());
  },

  onSideNum(e) {
    const { side, k } = e.currentTarget.dataset;
    const key = side === 'b' ? 'sideB' : 'sideA';
    if (k !== 'weight' && k !== 'balance' && k !== 'sw') return;
    const v = String(e.detail.value || '').replace(/[^\d.]/g, '').slice(0, 5);
    const patch = { [`${key}.${k}`]: v };
    if (k !== 'sw') { patch[`${key}.generic`] = false; patch[`${key}.ref`] = ''; } // 自己填了重量 / 平衡点：不再提示通用值，也不再写「按 XX 空拍参数」
    this.setData(patch, () => this.recalcCompare());
  },

  stepSideLead(e) {
    const { side, k, d } = e.currentTarget.dataset;
    const key = side === 'b' ? 'sideB' : 'sideA';
    if (k !== 'top' && k !== 'side' && k !== 'handle') return;
    const cur = Number(this.data[key][k]) || 0;
    const next = Math.max(0, Math.min(20, Math.round((cur + Number(d)) * 10) / 10));
    this.setData({ [`${key}.${k}`]: next }, () => this.recalcCompare());
  },

  pickSideHead(e) {
    const side = e.currentTarget.dataset.side === 'b' ? 'sideB' : 'sideA';
    const v = this.data.headOpts[Number(e.detail.value)];
    if (!v) return;
    this.setData({ [`${side}.head`]: v }, () => this.recalcCompare());
  },

  pickSidePattern(e) {
    const side = e.currentTarget.dataset.side === 'b' ? 'sideB' : 'sideA';
    const v = this.data.patternOpts[Number(e.detail.value)];
    if (!v) return;
    this.setData({ [`${side}.pattern`]: v }, () => this.recalcCompare());
  },

  recalcTension() {
    this.setData({ tenRes: Lab.recommendTension(this.data.ten) });
  },

  pickTen(e) {
    const { k, v } = e.currentTarget.dataset;
    if (!k) return;
    const val = v;
    if (this.data.ten[k] === val) return;
    this.setData({ [`ten.${k}`]: val }, () => this.recalcTension());
  },

  openTune() { wx.navigateTo({ url: '/pkg-tools/racket-tune/racket-tune' }); },
  openRacket(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pkg-tools/racket-view/racket-view?id=' + encodeURIComponent(id) });
  },
});
