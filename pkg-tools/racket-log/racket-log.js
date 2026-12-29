// 记录 / 编辑一次穿线或维护（只有本人可见）。球线、维护项目、备注、颜色都从固定选项里选；磅数用选择器，费用只能填数字。
//   新记穿线时，默认带上这支拍上一次的球线、磅数和颜色；新记手胶 / 底胶带上上一次的颜色。
const API = require('../../utils/rackets');
const K = require('../../utils/racket');
const A = require('../../utils/racket-art');
const nav = require('../../utils/nav');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const SB_NAMES = K.STRING_BRANDS.map((b) => b.n);
const TENSIONS = [];
for (let t = K.TENSION_MIN; t <= K.TENSION_MAX; t++) TENSIONS.push(t);
const T_NAMES = TENSIONS.map((t) => t + ' 磅');
const DEFAULT_T = 52;
// 颜色选项（可选，画在球拍示意图上）：名称来自 utils/racket.js，色块用 utils/racket-art.js 的色值
const S_COLORS = Object.keys(K.STRING_COLORS).map((k) => ({ k, n: K.STRING_COLORS[k], hex: A.STRING_HEX[k] }));
const G_COLORS = Object.keys(K.GRIP_COLORS).map((k) => ({ k, n: K.GRIP_COLORS[k], hex: A.GRIP_HEX[k] }));

// 球线选择 { brand, model } ⇄ 选择器下标
const pickView = (p) => {
  const bi = p ? K.STRING_BRANDS.findIndex((b) => b.k === p.brand) : -1;
  const models = bi >= 0 ? K.modelsOf(K.STRING_BRANDS, p.brand) : [];
  return { bi, models, mi: p ? models.indexOf(p.model) : -1 };
};
const pickOf = (v) => (v.bi >= 0 && v.mi >= 0 ? { brand: K.STRING_BRANDS[v.bi].k, model: v.models[v.mi] } : null);

Page({
  data: {
    id: '', racketId: '', kind: 'string', ready: false, error: '', today: '', title: '',
    date: '', sbNames: SB_NAMES, tNames: T_NAMES, main: pickView(null), hybrid: false, cross: pickView(null),
    ti: TENSIONS.indexOf(DEFAULT_T), ci: TENSIONS.indexOf(DEFAULT_T), cost: '', feel: 0, stars: [1, 2, 3, 4, 5],
    items: Object.keys(K.MAINT_ITEMS).map((k) => ({ k, n: K.MAINT_ITEMS[k] })), mitem: '',
    tagOpts: [], saving: false, removing: false,
    sColors: S_COLORS, gColors: G_COLORS, sNames: K.STRING_COLORS, gNames: K.GRIP_COLORS, scolor: '', ccolor: '', gcolor: '', colorItems: K.COLOR_ITEMS,
  },

  onLoad(o) {
    wx.hideShareMenu();
    const q = o || {};
    const id = decodeURIComponent(q.id || ''), racketId = decodeURIComponent(q.racket || '');
    this.setData({ id, racketId, kind: q.kind === 'maint' ? 'maint' : 'string', today: today(), date: today() });
    const open = ({ rackets, logs }) => {
      let rid = racketId, log = null;
      if (id) {
        log = logs.find((l) => l.id === id);
        if (!log) { this.setData({ error: '记录不存在，可能已被删除' }); return; }
        rid = log.racketId;
      }
      const r = rackets.find((x) => x.id === rid);
      if (!r) { this.setData({ error: '球拍不存在，可能已被删除' }); return; }
      const kind = log ? log.kind : this.data.kind;
      wx.setNavigationBarTitle({ title: `${log ? '编辑' : '记录'}${kind === 'string' ? '穿线' : '维护'}` });
      this.setData({ racketId: rid, kind, title: `${K.racketTitle(r)} · ${K.racketName(r)}` });
      this.logs = logs; // 选手胶 / 底胶时带上这支拍上一次记的颜色
      // 新记穿线：沿用这支拍上一次的球线和磅数
      const prev = log || (kind === 'string' ? logs.filter((l) => l.racketId === rid && l.kind === 'string').sort((a, b) => b.date.localeCompare(a.date))[0] : null);
      if (prev && prev.kind === 'string') {
        const hybrid = !!prev.cross && (prev.cross.brand !== prev.main.brand || prev.cross.model !== prev.main.model);
        this.setData({
          main: pickView(prev.main), hybrid, cross: pickView(hybrid ? prev.cross : null),
          ti: Math.max(0, TENSIONS.indexOf(prev.mains)), ci: Math.max(0, TENSIONS.indexOf(prev.crosses)),
          scolor: K.STRING_COLORS[prev.color] ? prev.color : '', ccolor: hybrid && K.STRING_COLORS[prev.crossColor] ? prev.crossColor : '',
        });
      }
      // 从球拍页的到期提醒点进来：先选好那一项（手胶、底胶连上次的颜色一起带上）
      if (!log && kind === 'maint' && K.MAINT_ITEMS[q.item]) this.setItem({ currentTarget: { dataset: { k: q.item } } });
      if (log) {
        this.tags = log.tags || [];
        this.setData({ date: log.date, cost: typeof log.cost === 'number' ? String(log.cost) : '', feel: log.feel || 0, mitem: log.item || '' });
        if (log.kind === 'maint') this.setData({ gcolor: K.GRIP_COLORS[log.color] ? log.color : '' });
      }
      this.setData({ ready: true });
      this.refreshTags();
    };
    // 从球拍详情点进来：60 秒内存里刚读过的（API.peekList，不读本机存的旧结果）找得到这支拍 / 这条记录就直接填好，不等云端
    const pre = API.peekList ? API.peekList() : null;
    if (pre && (id ? pre.logs.some((l) => l.id === id) : pre.rackets.some((x) => x.id === racketId))) { open(pre); return; }
    API.load().then(open).catch((e) => this.setData({ error: e.message || '读取失败' }));
  },

  refreshTags() {
    const on = this.tags || [];
    this.setData({ tagOpts: K.STRING_TAGS.map((t) => ({ t, on: on.indexOf(t) >= 0 })) });
  },
  onDate(e) { this.setData({ date: e.detail.value }); },
  onBrand(e) {
    const which = e.currentTarget.dataset.w, b = K.STRING_BRANDS[Number(e.detail.value)];
    const models = K.modelsOf(K.STRING_BRANDS, b.k);
    this.setData({ [which]: { bi: Number(e.detail.value), models, mi: models.length === 1 ? 0 : -1 } });
  },
  onModel(e) { this.setData({ [e.currentTarget.dataset.w + '.mi']: Number(e.detail.value) }); },
  toggleHybrid(e) { this.setData({ hybrid: !!e.detail.value }); },
  onMains(e) {
    const ti = Number(e.detail.value);
    // 横线磅数原来和竖线一样时跟着变
    this.setData(this.data.ci === this.data.ti ? { ti, ci: ti } : { ti });
  },
  onCrosses(e) { this.setData({ ci: Number(e.detail.value) }); },
  onCost(e) { this.setData({ cost: e.detail.value }); },
  setFeel(e) { const v = Number(e.currentTarget.dataset.v); this.setData({ feel: this.data.feel === v ? 0 : v }); },
  setItem(e) {
    const k = e.currentTarget.dataset.k;
    const patch = { mitem: k };
    // 新记手胶 / 底胶：带上这支拍上一次同一项记的颜色（大多数人一直用同一种）
    if (!this.data.id && K.COLOR_ITEMS[k] && k !== this.data.mitem) {
      const prev = (this.logs || []).filter((l) => l.racketId === this.data.racketId && l.kind === 'maint' && l.item === k).sort((a, b) => b.date.localeCompare(a.date))[0];
      patch.gcolor = prev && K.GRIP_COLORS[prev.color] ? prev.color : '';
    }
    this.setData(patch);
  },
  // 颜色：再点一次取消
  setColor(e) {
    const f = e.currentTarget.dataset.f, k = e.currentTarget.dataset.k;
    this.setData({ [f]: this.data[f] === k ? '' : k });
  },
  toggleTag(e) {
    const t = e.currentTarget.dataset.t, tags = (this.tags || []).slice(), i = tags.indexOf(t);
    if (i >= 0) tags.splice(i, 1);
    else if (tags.length >= K.MAX_TAGS) { wx.showToast({ title: `最多选 ${K.MAX_TAGS} 个`, icon: 'none' }); return; }
    else tags.push(t);
    this.tags = tags;
    this.refreshTags();
  },

  build() {
    const d = this.data;
    const cost = String(d.cost || '').trim();
    if (cost && !/^\d+(\.\d{1,2})?$/.test(cost)) return { ok: false, msg: '费用只能填数字，最多两位小数' };
    const base = { kind: d.kind, date: d.date, cost: cost ? Number(cost) : null };
    if (d.kind === 'maint') return K.cleanLog(Object.assign(base, { item: d.mitem, color: K.COLOR_ITEMS[d.mitem] ? d.gcolor || null : null }), d.today);
    const main = pickOf(d.main);
    if (!main) return { ok: false, msg: '请选择球线' };
    const cross = d.hybrid ? pickOf(d.cross) : null;
    if (d.hybrid && !cross) return { ok: false, msg: '请选择横线的球线' };
    return K.cleanLog(Object.assign(base, {
      main, cross, mains: TENSIONS[d.ti], crosses: TENSIONS[d.ci], feel: d.feel, tags: this.tags || [],
      color: d.scolor || null, crossColor: d.hybrid ? d.ccolor || null : null,
    }), d.today);
  },

  async save() {
    if (this.data.saving || this.data.removing) return; // 正在删除：不能再存回去
    const c = this.build();
    if (!c.ok) { wx.showToast({ title: c.msg, icon: 'none' }); return; }
    this.setData({ saving: true });
    try {
      await API.saveLog(this.data.id, this.data.racketId, c.rec);
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => { if (nav.stillHere(this)) wx.navigateBack(); }, 500); // 这期间自己先返回了就不再多退一层
    } catch (e) {
      wx.showToast({ title: e.message || '保存失败', icon: 'none' });
      this.setData({ saving: false });
    }
  },

  remove() {
    if (!this.data.id || this.data.removing || this.data.saving) return;
    wx.showModal({
      title: '删除这条记录？', content: '删除后无法恢复，统计和提醒会同步更新。', confirmText: '删除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm || this.data.removing || this.data.saving) return;
        this.setData({ removing: true });
        API.removeLog(this.data.id).then(() => {
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => { if (nav.stillHere(this)) wx.navigateBack(); }, 500);
        }).catch((e) => { wx.showToast({ title: e.message || '删除失败', icon: 'none' }); this.setData({ removing: false }); });
      },
    });
  },
});
