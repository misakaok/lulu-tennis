// 球拍示意图的配色（组件 components/rk-art）：按品牌 / 系列给一套颜色，画一支通用的球拍，不画品牌标志、不用产品图。
//   f 拍框主色、a 点缀色（拍框色带、拍喉和拍尾）、g 手柄颜色。只是「大致像这个系列」的示意，不对应具体代数和配色。
//   p 涂装方式：solid 单色 · band 拍头下半一圈色带 · split 上下双色 · fade 从拍头到拍喉渐变 · throat 拍喉用点缀色；
//   m: 1 哑光（高光弱一些）；s: 18 是 18×20 的密线床（默认 16×19）。画法在 utils/racket-svg.js。
//   型号选「其他」或没有专门配色时用品牌的默认配色（_）；还没选品牌时用主题淡紫。
//   只在小程序端用，不进云函数（不用 sync-shared）。
const DARK = '#2B2B33';
const ART = {
  wilson: {
    _: { f: '#2B2B33', a: '#C8202E', p: 'band' },
    'Pro Staff': { f: '#1E1E22', a: '#B89B5E', p: 'solid', m: 1 },
    Blade: { f: '#1F5A4A', a: '#9CC3B2', p: 'fade' },
    Clash: { f: '#C4262E', a: '#1E1E22', p: 'throat' },
    Ultra: { f: '#1F6FB2', a: '#0E2A4A', p: 'fade' },
    Shift: { f: '#D9D2E8', a: '#7A4FBF', p: 'solid' },
    Burn: { f: '#E8641B', a: '#1E1E22', p: 'split' },
    'Six.One': { f: '#1E1E22', a: '#C0392B', p: 'solid', m: 1, s: 18 },
  },
  head: {
    _: { f: '#2B2B33', a: '#E8E8EE', p: 'band' },
    Speed: { f: '#D8D8DF', a: '#1E1E22', g: '#E4E4EA', p: 'split' },
    Radical: { f: '#F07A1A', a: '#1B2A4A', p: 'fade' },
    Prestige: { f: '#7A1F2B', a: '#1E1E22', p: 'solid', m: 1, s: 18 },
    Extreme: { f: '#E3DF1E', a: '#1E1E22', p: 'fade' },
    Gravity: { f: '#1D8F9A', a: '#E2574C', p: 'fade' },
    Boom: { f: '#3AB5B0', a: '#233B6E', p: 'split' },
    Instinct: { f: '#1F5FBF', a: '#7FD3FF', p: 'fade' },
  },
  babolat: {
    _: { f: '#1569C7', a: '#1E1E22', p: 'throat' },
    'Pure Aero': { f: '#F2D21B', a: '#1E1E22', p: 'split' },
    'Pure Drive': { f: '#1569C7', a: '#0E1F3D', p: 'throat' },
    'Pure Strike': { f: '#D8D8DF', a: '#D62D2D', p: 'split' },
    'Evo Drive': { f: '#2C7BE5', a: '#F0F0F2', p: 'band' },
    'Evo Aero': { f: '#F2D21B', a: '#F0F0F2', p: 'band' },
    Boost: { f: '#7B3FBF', a: '#F2D21B', p: 'band' },
  },
  yonex: {
    _: { f: '#1E5BD6', a: '#F0F0F2', p: 'band' },
    EZONE: { f: '#1E5BD6', a: '#8FD3FF', p: 'fade' },
    VCORE: { f: '#D62A2A', a: '#1E1E22', p: 'fade' },
    Percept: { f: '#3D5A3B', a: '#C6A94C', p: 'fade', m: 1 },
    Astrel: { f: '#EFA3BC', a: '#FFFFFF', g: '#E4E4EA', p: 'solid' },
  },
  prince: {
    _: { f: '#2A2A2A', a: '#E94E1B', p: 'throat' },
    Phantom: { f: '#2B2B2B', a: '#D9A441', p: 'solid', m: 1 },
    Tour: { f: '#2A2A2A', a: '#E94E1B', p: 'throat' },
    Textreme: { f: '#1C3A6E', a: '#D6D6D6', p: 'split' },
    Ripstick: { f: '#1E1E22', a: '#2E7D32', p: 'band' },
    Warrior: { f: '#1E1E22', a: '#2FB5E8', p: 'throat' },
    Beast: { f: '#1E1E22', a: '#F2C500', p: 'throat' },
  },
  tecnifibre: {
    _: { f: '#1E1E22', a: '#E03C31', p: 'throat' },
    TFight: { f: '#1E1E22', a: '#E03C31', p: 'throat' },
    TF40: { f: '#142A4F', a: '#F0F0F2', p: 'split', m: 1 },
    Tempo: { f: '#D8D8DF', a: '#E88AA8', g: '#E4E4EA', p: 'fade' },
    'TF-X1': { f: '#2B2B2B', a: '#2FB5E8', p: 'band' },
    'T-Rebound': { f: '#1E1E22', a: '#7ED957', p: 'band' },
  },
  dunlop: {
    _: { f: '#1E1E22', a: '#D0202E', p: 'throat' },
    CX: { f: '#1E1E22', a: '#D0202E', p: 'throat' },
    SX: { f: '#F2C500', a: '#1E1E22', p: 'fade' },
    FX: { f: '#1D4FA3', a: '#F0F0F2', p: 'split' },
    LX: { f: '#D8D8DF', a: '#3AA0FF', g: '#E4E4EA', p: 'fade' },
  },
  volkl: {
    _: { f: '#1E1E22', a: '#F28C28', p: 'band' },
    'V-Cell': { f: '#1E1E22', a: '#F28C28', p: 'band' },
    'V-Feel': { f: '#D3CCBD', a: '#1E1E22', p: 'solid', m: 1 },
    Vostra: { f: '#B0B0B0', a: '#E2232A', p: 'split' },
    'C10 Pro': { f: '#1E1E22', a: '#E2232A', p: 'solid', m: 1 },
  },
  diadem: {
    _: { f: '#20232A', a: '#3AA0FF', p: 'band' },
    Nova: { f: '#20232A', a: '#3AA0FF', p: 'fade' },
    Elevate: { f: '#1E1E22', a: '#7ED957', p: 'throat' },
    Rise: { f: '#D8D8DF', a: '#3AA0FF', p: 'band' },
  },
  solinco: {
    _: { f: '#1E1E22', a: '#E03C31', p: 'solid' },
    Whiteout: { f: '#ECECF0', a: '#1E1E22', g: '#E4E4EA', p: 'solid' },
    Blackout: { f: '#1E1E22', a: '#E03C31', p: 'solid', m: 1 },
  },
  prokennex: {
    _: { f: '#1E1E22', a: '#2FB5E8', p: 'throat' },
    'Ki Q+': { f: '#1E1E22', a: '#2FB5E8', p: 'throat' },
    'Black Ace': { f: '#1E1E22', a: '#C6A94C', p: 'band' },
  },
  artengo: {
    _: { f: '#1E5BD6', a: '#F0F0F2', p: 'band' },
    TR960: { f: '#1E1E22', a: '#1E5BD6', p: 'split' },
    TR990: { f: '#1E1E22', a: '#F28C28', p: 'fade' },
    TR930: { f: '#1E5BD6', a: '#C9E33A', p: 'band' },
  },
  other: { _: { f: '#6E6EA3', a: '#C9E33A', p: 'band' } },
};
const NONE = { f: '#A3A3CB', a: '#6E6EA3', g: '#4F4F7D', p: 'band' }; // 还没选品牌

function artOf(brand, model) {
  const b = ART[brand];
  const c = b ? b[model] || b._ : NONE;
  return { f: c.f, a: c.a, g: c.g || DARK, p: c.p || 'band', m: c.m ? 1 : 0, s: c.s === 18 ? 18 : 16 };
}

module.exports = { ART, artOf };
