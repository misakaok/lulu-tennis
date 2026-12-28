// 球拍贴铅片配重计算器（纯前端物理公式：平衡点按重量加权平均，挥重增量 = 克数/1000 ×（离拍底 cm − 10）²，
//   和 Tennis Warehouse 等网站的配重计算器同一套行业通用公式；无文字输入、无图片、不读写数据库）
const K = require('../../utils/racket');
const A = require('../../utils/racket-art');
const S = require('../../utils/racket-svg');
const API = require('../../utils/rackets');

// 圆点画在哪（rpx）：竖拍转成横放（拍头朝左），不同外形的球拍各自对准自己的拍框。
//   方框 520、中心在 (390, 169)；组件 rk-art 竖放时 76 厘米高的画布占方框的 104%，中心是离拍尾 34.3 厘米
const CM = (520 * 1.04) / 76;
function posOf(brand, model) {
  const b = S.bedOf(A.artOf(brand, model)), half = b.fw / 2;
  const at = (y, dx) => `left:${Math.round(390 - (y - 34.3) * CM)}rpx;top:${Math.round(169 - dx * CM)}rpx`;
  return { top: at(b.cy + b.b + half, 0), nine: at(b.cy, b.a + half), three: at(b.cy, -b.a - half), throat: at(b.cy - b.b - 0.55, 0), handle: at(8, 0) };
}

const PRESETS = [
  { id: '285', label: '轻拍 285g', weight: 285, balance: 330 },
  { id: '300', label: '主流 300g', weight: 300, balance: 320 },
  { id: '305', label: '进阶 305g', weight: 305, balance: 315 },
  { id: '315', label: '重拍 315g', weight: 315, balance: 310 },
];
const SPOTS = [
  { k: 'top', n: '12 点拍顶', d: '挥重加得最多，击球更穿透' },
  { k: 'side', n: '3 / 9 点两侧', d: '更抗扭，接大力球更稳' },
  { k: 'throat', n: '拍喉三角区', d: '更扎实，平衡点几乎不变' },
  { k: 'handle', n: '手柄 / 底盖', d: '更头轻，网前更灵活' },
];

Page({
  data: {
    presets: PRESETS, presetId: '300',
    weight: '300', balance: '320',
    top: 0, side: 0, throat: 0, handle: 0,
    spots: SPOTS, r: null,
    rk: { name: '', brand: 'other', model: '', look: null }, pos: posOf('other', ''),
  },

  onLoad(o) {
    wx.hideShareMenu({ fail() {} });
    // 画本人的球拍：从球拍页带着当前这支进来，没带就用第一支没退役的；只用本机已有的数据，不另外读云端
    const c = API.cachedList(), id = decodeURIComponent((o && o.id) || '');
    const r = c && (c.rackets.find((x) => x.id === id) || c.rackets.find((x) => x.status !== 'retired'));
    if (r) this.setData({ rk: { name: K.racketName(r), brand: r.brand, model: r.model, look: K.lookOf(r, c.logs) }, pos: posOf(r.brand, r.model) });
    this.recalc();
  },

  recalc() {
    const d = this.data;
    const r = K.tuneRacket({ weight: d.weight, balance: d.balance, top: d.top, side: d.side, throat: d.throat, handle: d.handle });
    this.setData({ r });
  },

  pickPreset(e) {
    const p = PRESETS.find((x) => x.id === e.currentTarget.dataset.id);
    if (!p) return;
    this.setData({ presetId: p.id, weight: String(p.weight), balance: String(p.balance) });
    this.recalc();
  },
  onBase(e) {
    const k = e.currentTarget.dataset.k;
    if (k !== 'weight' && k !== 'balance') return;
    const v = String(e.detail.value || '').replace(/[^\d.]/g, '').slice(0, 5);
    this.setData({ [k]: v, presetId: '' });
    this.recalc();
  },
  stepSpot(e) {
    const { k, d } = e.currentTarget.dataset;
    if (k !== 'top' && k !== 'side' && k !== 'throat' && k !== 'handle') return;
    const cur = Number(this.data[k]) || 0;
    const next = Math.max(0, Math.min(40, Math.round((cur + Number(d)) * 10) / 10));
    this.setData({ [k]: next });
    this.recalc();
  },
  resetLead() {
    this.setData({ top: 0, side: 0, throat: 0, handle: 0 });
    this.recalc();
  },
});
