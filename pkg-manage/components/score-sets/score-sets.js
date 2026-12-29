const R = require('../../../utils/rules');

const emptySet = () => ({ a: 0, b: 0, tbA: '', tbB: '' });
const fromRecord = (s) => ({
  a: s.a, b: s.b,
  tbA: s.tbA === undefined ? '' : String(s.tbA), tbB: s.tbB === undefined ? '' : String(s.tbB),
});

// 局分录入：每盘 +/−，3:3（6 局制 6:6、8 局制 8:8）时多出两个抢七小分格子；mtb && bestOf === 3 时第三盘只填抢十小分
//   （成长档案可以把决胜盘改成抢七 mtbTo: 7，mtbBy2 要领先 2 分）
// 每次修改都会触发 change 事件，detail 是 rules.checkMatch 的结果，另带 raw（填的原样，成长档案按它算没打完的比分）
Component({
  options: { addGlobalClass: true },
  properties: {
    setGames: { type: Number, value: 4 },
    noAd: { type: Boolean, value: true },
    bestOf: { type: Number, value: 3 },
    mtb: { type: Boolean, value: false },
    mtbTo: { type: Number, value: 10 },
    mtbBy2: { type: Boolean, value: false },
    aLabel: { type: String, value: 'A 方' },
    bLabel: { type: String, value: 'B 方' },
    init: { type: Array, value: [] }, // 修改已有比分时传入原来的局分
  },
  data: { setsView: [], canAddSet: false, addSetText: '', tbLabel: '', tbHint: '', mtbHint: '', mtbTitle: '决胜盘抢十' },

  lifetimes: {
    attached() {
      if (!this.sets) this.sets = this.data.init && this.data.init.length ? this.data.init.map(fromRecord) : [emptySet()];
      this.refresh();
    },
  },

  observers: {
    'setGames, noAd, mtb, mtbTo, mtbBy2'() {
      if (!this.sets) return;
      const cfg = this.cfg(), max = R.maxGames(cfg);
      this.sets.forEach((s, i) => {
        if (cfg.mtb && this.data.bestOf === 3 && i === 2) {
          s.a = 0; s.b = 0;
          return;
        }
        s.a = Math.min(s.a, max); s.b = Math.min(s.b, max);
        if (!R.needTiebreak(s.a, s.b, cfg)) { s.tbA = ''; s.tbB = ''; }
      });
      this.refresh();
    },
    bestOf(v) {
      if (!this.sets) return;
      if (v === 1) this.sets = this.sets.slice(0, 1);
      this.refresh();
    },
    init(v) {
      if (v && v.length) { this.sets = v.map(fromRecord); this.refresh(); }
    },
  },

  methods: {
    cfg() {
      const c = { setGames: this.data.setGames, noAd: this.data.noAd, mtb: !!this.data.mtb };
      if (c.mtb && this.data.mtbTo === R.TB_TO) c.mtbTo = R.TB_TO;
      if (c.mtb && this.data.mtbBy2) c.mtbBy2 = true;
      return c;
    },

    refresh() {
      if (!this.sets) this.sets = [emptySet()];
      const cfg = this.cfg();
      const res = R.checkMatch(this.sets, this.data.bestOf, cfg);
      const T = R.tbAt(cfg);
      const mtbTo = cfg.mtbTo || R.MTB_TO, mtbName = mtbTo === R.TB_TO ? '抢七' : '抢十';
      this.setData({
        setsView: this.sets.map((s, i) => {
          const isMtb = !!(cfg.mtb && this.data.bestOf === 3 && i === 2);
          const c = R.cleanSet(s, cfg, isMtb); // 3:3 填了小分后，赢家显示高亮
          return {
            a: s.a, b: s.b, tbA: s.tbA, tbB: s.tbB, isMtb,
            needTb: !isMtb && R.needTiebreak(s.a, s.b, cfg),
            aw: c.a > c.b, bw: c.b > c.a,
          };
        }),
        canAddSet: this.data.bestOf === 3 && this.sets.length < 3 && !!res.undecided,
        addSetText: this.data.bestOf === 3 && this.sets.length === 2 && cfg.mtb ? '＋ 添加决胜盘' + mtbName : `＋ 添加第 ${this.sets.length + 1} 盘`,
        mtbTitle: '决胜盘' + mtbName,
        tbLabel: `${T}:${T} 抢七小分`,
        tbHint: cfg.noAd ? `先到 ${R.TB_TO} 分，净胜 1 分即赢` : `先到 ${R.TB_TO} 分且领先 2 分`,
        mtbHint: cfg.noAd && !cfg.mtbBy2 ? `先到 ${mtbTo} 分即赢` : `先到 ${mtbTo} 分且领先 2 分`,
      });
      this.triggerEvent('change', Object.assign({}, res, { raw: this.sets.map((x) => Object.assign({}, x)) }));
    },

    step(e) {
      const { i, side, d } = e.currentTarget.dataset;
      const cfg = this.cfg(), s = this.sets[i];
      s[side] = Math.max(0, Math.min(R.maxGames(cfg), s[side] + Number(d)));
      if (!R.needTiebreak(s.a, s.b, cfg)) { s.tbA = ''; s.tbB = ''; }
      this.refresh();
    },

    onTb(e) {
      const { i, side } = e.currentTarget.dataset;
      this.sets[i][side === 'a' ? 'tbA' : 'tbB'] = e.detail.value;
      this.refresh();
    },

    addSet() { if (this.sets.length >= this.data.bestOf) return; this.sets.push(emptySet()); this.refresh(); }, // 连点两下不会多出一盘
    removeSet(e) { this.sets.splice(Number(e.currentTarget.dataset.i), 1); this.refresh(); },
  },
});
