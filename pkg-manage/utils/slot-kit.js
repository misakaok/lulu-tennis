// 活动详情里发起人用的排场：放在分包，页面用 require.async 取（pages/draw-view 的 loadSlotKit），主包不能直接 require
//   AS：一键智能排场的计算；SC：撞场、连打检查；sheet：「一键智能排场」弹层的做法，取到后并进活动详情页，this 就是那一页
//   （用到页面的 d / items / uidOf / once / saveSlots / renderSchedule）
const E = require('../../utils/event');
const AS = require('./auto-slot');
const SC = require('./slot-conflict');

const COURTS_FIRST = 11; // 先列前 11 片场地，加「更多」正好三行

// 按可用场地、开打时间、单场时长零冲突批量排定
const sheet = {
  // 排法：智能排列（场地混用，优先同半区相邻）/ 分区固定场地（上下半区、各小组只用分给自己的场地）
  buildAutoPreview(cfg) {
    const courtTypes = AS.normalizeCourtTypes(AS.COURT_OPTS, cfg.courtTypes); // 没勾选的场地也记着类型，勾回来还在；排场、保存时只用勾选的
    const norm = Object.assign({}, cfg, { courtTypes });
    const res = AS.autoSchedule(this.d, this.data.matches, this.uidOf, norm);
    const hasFixed = res.kept > 0 || (this.items || []).some((x) => !x.done && x.slot);
    const idx = norm.courts.map((c) => AS.COURT_OPTS.indexOf(c));
    const all = norm.allCourts || Math.max(...idx) >= COURTS_FIRST; // 平时只列前几片，选到后面的就全列出来
    const b2bTag = res.backToBack
      ? ` · 连打 ${res.backToBack} 人次`
      : res.maybeBackToBack ? ' · 淘汰赛可能连打'
        : ` · ${res.fixedClash || res.fixedB2B || res.fixedOrder ? '新排的不连打' : res.restWaves ? '不连打' : '零冲突不连打'}${res.restWaves ? `（含 ${res.restWaves} 轮休息）` : ''}`;
    const left = [res.noCourt ? `${res.noCourt} 场只填了时间，那时没有能用的场地` : '', res.away ? `${res.away} 场填了别的日期` : ''].filter(Boolean).join('；');
    const summary = res.count
      ? `将排 ${res.count} 场 · ${res.startTime}～${res.finishTime}${b2bTag}`
      : res.overflow ? '按现在的时间和场地排不进去'
        : left ? `这天没有能排的，${left}`
          : res.kept ? '未完赛场次都已排好，可切换「重排全部」' : '当前没有待安排的未完赛场次';
    const open = (this.items || []).filter((x) => !x.done); // 红蓝对抗还没打的场次里单打、双打都有时，也能指定固定场地
    const showTypes = E.isTeam(this.d) || (E.isRedblue(this.d) && open.some((x) => x.rule.type === 'single') && open.some((x) => x.rule.type === 'double'));
    const courtTypeChips = showTypes ? norm.courts.map((c) => {
      const t = courtTypes[c] || '';
      return { name: c, type: t, label: t === 's' ? '固单' : t === 'd' ? '固双' : '普通' };
    }) : [];
    const courtLoadText = res.count && res.courtLoads && res.courtLoads.length > 1
      ? '各场地：' + res.courtLoads.map((x) => `${x.court.replace(/\s*号场$/, '号')}${x.count}场`).join(' · ')
      : '';
    return Object.assign({}, norm, {
      courtChips: AS.COURT_OPTS.slice(0, all ? AS.COURT_OPTS.length : COURTS_FIRST).map((c) => ({ name: c, on: norm.courts.includes(c) })),
      courtTypeChips,
      moreCourts: !all,
      courtRange: [Math.min(...idx), Math.max(...idx)],
      zoneRows: norm.layout === 'zone' ? norm.zones.map((z) => ({
        id: z.id, name: z.name, chips: norm.courts.map((c) => ({ name: c, on: (norm.zoneCourts[z.id] || []).includes(c) })),
      })) : [],
      hasFixed,
      preview: {
        count: res.count,
        kept: res.kept,
        keep: !!(res.otherDays || res.noCourt), // 有排在别的日期的、只填了时间没场地的：不替用户切到「重排全部」
        overflow: res.overflow,
        warn: this.overflowText(res),
        hints: res.hints || [],
        courtLoadText,
        summary,
        waves: res.waves,
      },
    });
  },
  // 排不进去的场次是为什么：没有匹配类型的场地、超出当天、来不及在后面轮次之前打完、前面的轮次还没排完，或者前后轮次排在了别的日子
  overflowText(res) {
    const typeN = res.typeBlocked || 0, zoneN = res.zoneBlocked || 0;
    const blockedN = res.blocked || 0, heldN = res.held || 0, waitN = res.waitDay || 0, pastN = res.pastDay || 0;
    const late = Math.max(0, (res.overflow || 0) - blockedN - typeN - zoneN - heldN - waitN - pastN);
    const names = (types) => (types || []).map((t) => (t === 's' ? '单打' : '双打')).join(' / ');
    return [
      typeN ? `${typeN} 场${names(res.missingTypes)}没有匹配类型的场地` : '',
      zoneN ? `${zoneN} 场${names(res.zoneMissing)}所在分区没有匹配类型的场地` : '',
      late ? `${late} 场超出当天 23:59` : '',
      blockedN ? `${blockedN} 场来不及在已排好的后面轮次之前打完` : '',
      heldN ? `${heldN} 场要等前面的轮次排完才能排` : '',
      waitN ? `${waitN} 场的前面轮次排在更晚的日子` : '',
      pastN ? `${pastN} 场的后面轮次排在更早的日子` : '',
    ].filter(Boolean).join('，');
  },
  openAutoSheet() {
    if (!this.data.isOwner || !this.d || this.d.status === 'signup' || this.d.endedAt) return;
    const defTime = this.d.startTime && /^\d{2}:\d{2}$/.test(this.d.startTime) ? this.d.startTime : '09:00';
    const zones = AS.zonesOf(this.d, this.data.matches), courts = AS.defaultCourts(this.d);
    const halves = zones.some((z) => z.id === 'up'), groups = zones.some((z) => z.id === 'g0');
    // 刚在这一页排过的（对阵没变）接着用上次的选择，方便微调
    const last = this.autoLast && this.autoLast.ver === (this.d.drawVersion || 0) ? Object.assign({}, this.autoLast.cfg) : null;
    if (last && this.autoLast.when !== this.whenOf()) { delete last.date; delete last.startTime; } // 活动改期了：日期、时间用新的，场地和排法照旧
    // 时长、间隔、场地类型、是否允许紧凑以跟活动存在云端的为准（可能在另一台设备上改过）；日期、场地、排法云端不存，沿用这一页的
    const saved = this.d.slotCfg;
    const base = Object.assign({
      date: this.d.date || require('../../utils/next-match').todayOf(),
      startTime: defTime,
      stepMins: AS.defaultStep(this.d),
      gapMins: 0,
      courts,
      courtTypes: {},
      strictNoBackToBack: true,
      layout: 'mix',
    }, last, saved ? {
      stepMins: saved.stepMins || AS.defaultStep(this.d), gapMins: saved.gapMins || 0,
      courtTypes: saved.courtTypes || {}, strictNoBackToBack: saved.strictNoBackToBack !== false,
    } : null, {
      zones,
      zoneName: halves && groups ? '按小组 / 半区' : groups ? '按小组' : '按上下半区',
      overwrite: false,
    });
    base.zoneCourts = last ? this.zoneCourtsFor(Object.assign({}, last, { zones }), base.courtTypes) : AS.splitCourts(this.d, zones, courts, base.courtTypes);
    const next = this.buildAutoPreview(base);
    // 如果未完赛场次已经全排过、默认「仅排未安排」算出 0 场，自动切到「重排全部」方便调整；有排在别的日期的、只填了时间的不切，免得一点确定就把手动填的改了
    const finalState = !next.preview.count && next.preview.kept && !next.preview.keep && !next.preview.overflow
      ? this.buildAutoPreview(Object.assign({}, base, { overwrite: true }))
      : next;
    this.setData({ autoSlot: finalState });
  },
  whenOf() { return `${this.d.date || ''} ${this.d.startTime || ''}`; },
  autoSlotCancel() { this.setData({ autoSlot: null }); },
  // 场地类型变了，各分区用哪些场地：还是默认分法才跟着重新分；自己调过的不动，缺单打 / 双打场地时预览里会说明
  zoneCourtsFor(a, courtTypes) {
    const def = AS.splitCourts(this.d, a.zones, a.courts, a.courtTypes);
    const touched = a.zones.some((z) => String(a.zoneCourts[z.id] || '') !== String(def[z.id] || ''));
    return touched ? a.zoneCourts : AS.splitCourts(this.d, a.zones, a.courts, courtTypes);
  },
  autoSlotSet(patch) {
    const a = this.data.autoSlot; if (!a) return;
    const next = Object.assign({}, a, patch);
    if (patch.courts) {
      next.zoneCourts = AS.splitCourts(this.d, a.zones, patch.courts, next.courtTypes);
    } else if (patch.courtTypes) {
      next.zoneCourts = this.zoneCourtsFor(a, patch.courtTypes);
    }
    this.setData({ autoSlot: this.buildAutoPreview(next) });
  },
  autoSlotDate(e) { this.autoSlotSet({ date: e.detail.value }); },
  autoSlotTime(e) { this.autoSlotSet({ startTime: e.detail.value }); },
  autoSlotStep(e) {
    const stepMins = Number(e.currentTarget.dataset.m);
    if (stepMins) this.autoSlotSet({ stepMins });
  },
  autoSlotGap(e) {
    const gapMins = Number(e.currentTarget.dataset.g);
    if (Number.isFinite(gapMins) && gapMins >= 0) this.autoSlotSet({ gapMins });
  },
  autoSlotCourtType(e) {
    const a = this.data.autoSlot, c = e.currentTarget.dataset.c;
    if (!a || !c) return;
    const cur = (a.courtTypes && a.courtTypes[c]) || '';
    const nxt = cur === '' ? 's' : cur === 's' ? 'd' : '';
    const courtTypes = Object.assign({}, a.courtTypes || {});
    if (nxt) courtTypes[c] = nxt; else delete courtTypes[c];
    this.autoSlotSet({ courtTypes });
  },
  autoSlotNoB2B(e) { this.autoSlotSet({ strictNoBackToBack: e.currentTarget.dataset.v !== '0' }); },
  autoSlotCourt(e) {
    const a = this.data.autoSlot, c = e.currentTarget.dataset.c;
    if (!a || !c) return;
    if (a.courts.includes(c) && a.courts.length <= 1) { wx.showToast({ title: '至少保留 1 片场地', icon: 'none' }); return; }
    this.autoSlotSet({ courts: AS.COURT_OPTS.filter((x) => (x === c) !== a.courts.includes(x)) });
  },
  // 连续选：从几号到几号一次选好
  autoSlotRange(e) {
    const v = (e.detail.value || []).map(Number), lo = Math.min(v[0], v[1]), hi = Math.max(v[0], v[1]);
    if (lo >= 0) this.autoSlotSet({ courts: AS.COURT_OPTS.slice(lo, hi + 1) });
  },
  autoSlotMore() { this.autoSlotSet({ allCourts: true }); },
  autoSlotLayout(e) { this.autoSlotSet({ layout: e.currentTarget.dataset.v === 'zone' ? 'zone' : 'mix' }); },
  autoSlotZone(e) {
    const a = this.data.autoSlot, { z, c } = e.currentTarget.dataset;
    if (!a || !z || !c) return;
    const own = a.zoneCourts[z] || [];
    if (own.includes(c) && own.length <= 1) { wx.showToast({ title: '至少保留 1 片场地', icon: 'none' }); return; }
    this.autoSlotSet({ zoneCourts: Object.assign({}, a.zoneCourts, { [z]: a.courts.filter((x) => (x === c) !== own.includes(x)) }) });
  },
  autoSlotMode(e) { this.autoSlotSet({ overwrite: e.currentTarget.dataset.v === '1' }); },
  autoSlotApply() {
    const a = this.data.autoSlot;
    if (!a || this.data.busy || this.gone) return undefined;
    return this.once('slotLock', async () => {
      const res = AS.autoSchedule(this.d, this.data.matches, this.uidOf, a);
      if (!res.count) { wx.showToast({ title: res.overflow ? '排不进去，请调整时间或场地' : '没有需要安排的场次', icon: 'none' }); return; }
      const clearCnt = Object.keys(res.clearSlots || {}).length;
      if (res.overflow > 0) {
        const go = await new Promise((done) => wx.showModal({
          title: `还有 ${res.overflow} 场未排入`,
          content: `${this.overflowText(res)}${clearCnt ? '，其原有安排会被清空以避免撞场' : ''}。确认先保存已排好的 ${res.count} 场吗？`,
          cancelText: '返回修改',
          confirmText: '继续排场',
          success: (r) => done(!!r.confirm),
          fail: () => done(false),
        }));
        if (!go || this.gone) return;
      }
      const payload = Object.assign({}, res.clearSlots || {}, res.slots);
      this.setData({ busy: true });
      try {
        const cfg = { stepMins: a.stepMins, gapMins: a.gapMins || 0, courtTypes: AS.normalizeCourtTypes(a.courts, a.courtTypes), strictNoBackToBack: a.strictNoBackToBack !== false };
        const r = await this.saveSlots(payload, cfg);
        if (this.gone) return;
        const slots = Object.assign({}, this.d.slots || {});
        const saved = r.slots || payload;
        Object.keys(saved).forEach((k) => {
          const v = saved[k];
          if (v) slots[k] = v; else delete slots[k];
        });
        this.d = Object.assign({}, this.d, { slots }, r.cfg ? { slotCfg: r.cfg } : {});
        this.autoLast = {
          ver: this.d.drawVersion || 0,
          when: this.whenOf(),
          cfg: {
            date: a.date, startTime: a.startTime, stepMins: a.stepMins, gapMins: a.gapMins || 0,
            courts: a.courts, courtTypes: a.courtTypes || {}, strictNoBackToBack: a.strictNoBackToBack !== false,
            layout: a.layout, zoneCourts: a.zoneCourts,
          },
        };
        if (a.date) this.courtDay = a.date;
        this.setData({ autoSlot: null });
        this.renderSchedule();
        // 排好之后直接切到「场地」网格，方便发起人一览全场
        if (this.data.plan && this.data.plan.count) this.setData({ tab: 'courts', tabSeg: 'courts' });
        wx.showToast({ title: `已排好 ${res.count} 场比赛`, icon: 'none' });
      } catch (e) { if (!this.gone) wx.showModal({ title: '排场失败', content: e.message || '请稍后再试', showCancel: false }); }
      finally { if (!this.gone) this.setData({ busy: false }); }
    });
  },
};

module.exports = { AS, SC, sheet };
