// 球拍示意图的配色（组件 components/rk-art）：按品牌 / 系列给一套颜色，画一支通用的球拍，不画品牌标志、不用产品图。
//   f 拍框主色、a 点缀色（拍框色带、拍喉和拍尾）、g 手柄颜色。只是「大致像这个系列」的示意，不对应具体代数和配色。
//   p 涂装方式：solid 单色 · band 拍头下半一圈色带 · split 上下双色 · fade 从拍头到拍喉渐变 · throat 拍喉用点缀色；
//   s: 18 是 18×20 的密线床（默认 16×19）。画法在 utils/racket-svg.js。
//   z 拍面大小（95 / 98 / 100 / 105 平方英寸，默认 100）；w 拍框粗细（thin 薄框 / thick 厚框，默认中等）。两样合起来归成 4 种外形（racket-svg 的 shapeOf）。按各系列主流款大致取，
//   只为看得出「小拍面薄框」和「大拍面厚框」的区别，不对应具体某一款的参数。
//   型号选「其他」或没有专门配色时用品牌的默认配色（_）；还没选品牌时用主题淡紫。
//   只在小程序端用，不进云函数（不用 sync-shared）。
const DARK = '#2B2B33';
const ART = {
  wilson: {
    _: { f: '#2B2B33', a: '#C8202E', p: 'band' },
    'Pro Staff': { f: '#1E1E22', a: '#B89B5E', p: 'solid', z: 98, w: 'thin' },
    Blade: { f: '#1F5A4A', a: '#9CC3B2', p: 'fade', z: 98, w: 'thin' },
    Clash: { f: '#C4262E', a: '#1E1E22', p: 'throat' },
    'RF 01': { f: '#1A1A1E', a: '#5E5E68', p: 'fade', z: 98, w: 'thin' },
    Defyer: { f: '#D4202C', a: '#1E1E22', p: 'solid' },
    Ultra: { f: '#1F6FB2', a: '#0E2A4A', p: 'fade', w: 'thick' },
    Shift: { f: '#D9D2E8', a: '#7A4FBF', p: 'solid' },
    Burn: { f: '#E8641B', a: '#1E1E22', p: 'split' },
    'Six.One': { f: '#1E1E22', a: '#C0392B', p: 'solid', s: 18, z: 95, w: 'thin' },
  },
  head: {
    _: { f: '#2B2B33', a: '#E8E8EE', p: 'band' },
    Speed: { f: '#D8D8DF', a: '#1E1E22', g: '#E4E4EA', p: 'split' },
    Radical: { f: '#F07A1A', a: '#1B2A4A', p: 'fade', z: 98 },
    Prestige: { f: '#7A1F2B', a: '#1E1E22', p: 'solid', s: 18, z: 95, w: 'thin' },
    Extreme: { f: '#E3DF1E', a: '#1E1E22', p: 'fade', w: 'thick' },
    Gravity: { f: '#1D8F9A', a: '#E2574C', p: 'fade', w: 'thin' },
    Boom: { f: '#3AB5B0', a: '#233B6E', p: 'split', w: 'thick' },
    Instinct: { f: '#1F5FBF', a: '#7FD3FF', p: 'fade', w: 'thick' },
    'IG Speed': { f: '#1E1E22', a: '#DEDEE4', p: 'split' },
    'Ti.S6': { f: '#B9BAC2', a: '#2B2B33', p: 'throat', z: 105, w: 'thick' },
  },
  babolat: {
    _: { f: '#1569C7', a: '#1E1E22', p: 'throat' },
    'Pure Aero': { f: '#F2D21B', a: '#1E1E22', p: 'split', w: 'thick' },
    'Pure Drive': { f: '#1569C7', a: '#0E1F3D', p: 'throat', w: 'thick' },
    'Pure Strike': { f: '#D8D8DF', a: '#D62D2D', p: 'split', z: 98, w: 'thin' },
    'Evo Drive': { f: '#2C7BE5', a: '#E2E2E8', p: 'band', w: 'thick' },
    'Evo Aero': { f: '#F2D21B', a: '#E2E2E8', p: 'band', w: 'thick' },
    'Evo Strike': { f: '#DEDEE4', a: '#D62D2D', p: 'band', w: 'thick' },
    Boost: { f: '#7B3FBF', a: '#F2D21B', p: 'band', z: 105, w: 'thick' },
  },
  yonex: {
    _: { f: '#1E5BD6', a: '#E2E2E8', p: 'band' },
    EZONE: { f: '#1E5BD6', a: '#8FD3FF', p: 'fade', w: 'thick' },
    VCORE: { f: '#D62A2A', a: '#1E1E22', p: 'fade' },
    Percept: { f: '#3D5A3B', a: '#C6A94C', p: 'fade', z: 98, w: 'thin' },
    MUSE: { f: '#BFC0C8', a: '#8E8E9C', p: 'solid', z: 98, w: 'thin' },
    'VCORE Pro': { f: '#1E3B34', a: '#1E1E22', p: 'fade', z: 98, w: 'thin' },
    Astrel: { f: '#EFA3BC', a: '#E2E2E8', g: '#E4E4EA', p: 'solid', z: 105, w: 'thick' },
  },
  prince: {
    _: { f: '#2A2A2A', a: '#E94E1B', p: 'throat' },
    Phantom: { f: '#2B2B2B', a: '#D9A441', p: 'solid', w: 'thin' },
    Tour: { f: '#2A2A2A', a: '#E94E1B', p: 'throat' },
    Textreme: { f: '#1C3A6E', a: '#D6D6D6', p: 'split' },
    Ripstick: { f: '#1E1E22', a: '#2E7D32', p: 'band', w: 'thick' },
    Warrior: { f: '#1E1E22', a: '#2FB5E8', p: 'throat', w: 'thick' },
    Beast: { f: '#1E1E22', a: '#F2C500', p: 'throat', w: 'thick' },
  },
  tecnifibre: {
    _: { f: '#1E1E22', a: '#E03C31', p: 'throat' },
    TFight: { f: '#1E1E22', a: '#E03C31', p: 'throat', z: 98 },
    TF40: { f: '#142A4F', a: '#E2E2E8', p: 'split', z: 98, w: 'thin' },
    Tempo: { f: '#D8D8DF', a: '#E88AA8', g: '#E4E4EA', p: 'fade' },
    'TF-X1': { f: '#2B2B2B', a: '#2FB5E8', p: 'band', w: 'thick' },
    'T-Rebound': { f: '#1E1E22', a: '#7ED957', p: 'band', z: 105, w: 'thick' },
  },
  dunlop: {
    _: { f: '#1E1E22', a: '#D0202E', p: 'throat' },
    CX: { f: '#1E1E22', a: '#D0202E', p: 'throat', z: 98 },
    SX: { f: '#F2C500', a: '#1E1E22', p: 'fade', w: 'thick' },
    FX: { f: '#1D4FA3', a: '#E2E2E8', p: 'split', w: 'thick' },
    LX: { f: '#D8D8DF', a: '#3AA0FF', g: '#E4E4EA', p: 'fade', z: 105, w: 'thick' },
  },
  volkl: {
    _: { f: '#1E1E22', a: '#F28C28', p: 'band' },
    'V-Cell': { f: '#1E1E22', a: '#F28C28', p: 'band' },
    'V-Feel': { f: '#D3CCBD', a: '#1E1E22', p: 'solid' },
    Vostra: { f: '#B0B0B0', a: '#E2232A', p: 'split' },
    'C10 Pro': { f: '#1E1E22', a: '#E2232A', p: 'solid', z: 98, w: 'thin' },
  },
  diadem: {
    _: { f: '#20232A', a: '#3AA0FF', p: 'band' },
    Nova: { f: '#20232A', a: '#3AA0FF', p: 'fade', w: 'thick' },
    Elevate: { f: '#1E1E22', a: '#7ED957', p: 'throat', z: 98 },
    Rise: { f: '#D8D8DF', a: '#3AA0FF', p: 'band', z: 105, w: 'thick' },
  },
  solinco: {
    _: { f: '#1E1E22', a: '#E03C31', p: 'solid' },
    Whiteout: { f: '#E0E0E6', a: '#1E1E22', g: '#E4E4EA', p: 'solid', z: 98, w: 'thin' },
    Blackout: { f: '#1E1E22', a: '#E03C31', p: 'solid' },
  },
  prokennex: {
    _: { f: '#1E1E22', a: '#2FB5E8', p: 'throat' },
    'Ki Q+': { f: '#1E1E22', a: '#2FB5E8', p: 'throat' },
    'Black Ace': { f: '#1E1E22', a: '#C6A94C', p: 'band', z: 98, w: 'thin' },
  },
  artengo: {
    _: { f: '#1E5BD6', a: '#E2E2E8', p: 'band' },
    TR960: { f: '#1E1E22', a: '#1E5BD6', p: 'split', z: 98, w: 'thin' },
    TR990: { f: '#1E1E22', a: '#F28C28', p: 'fade', w: 'thick' },
    TR930: { f: '#1E5BD6', a: '#C9E33A', p: 'band', w: 'thick' },
    TR500: { f: '#1E1E22', a: '#3AA0FF', p: 'band', z: 105, w: 'thick' },
    TR190: { f: '#2C7BE5', a: '#E2E2E8', p: 'throat', z: 105, w: 'thick' },
  },
  teloon: {
    _: { f: '#C4262E', a: '#E2E2E8', p: 'band' },
    SENSUS: { f: '#EE90B6', a: '#E2E2E8', p: 'fade', w: 'thick' },
    COACH: { f: '#1E1E22', a: '#C4262E', p: 'split' },
  },
  other: { _: { f: '#3A3A42', a: '#C9E33A', p: 'band' } },
};
const NONE = { f: '#8484B6', a: '#4F4F7D', g: '#4F4F7D', p: 'band' }; // 还没选品牌
// 用户记的手胶 / 球线颜色（选项和名称在 utils/racket.js 的 GRIP_COLORS / STRING_COLORS）画成什么颜色
const GRIP_HEX = { white: '#EAEAF0', black: '#2B2B33', gray: '#8E8E9C', yellow: '#E6E13C', blue: '#3C7ED8', pink: '#EE90B6', purple: '#8C68C8', green: '#56AE62', orange: '#EE8A2C', red: '#D4463F' };
const STRING_HEX = { natural: '#E3D3A8', white: '#FBFBFD', black: '#2E2E36', gray: '#A9AAB6', yellow: '#E4DF3A', gold: '#CDAA55', green: '#5DAE4B', blue: '#3F7FD6', red: '#D2463F', orange: '#EE8A2B', purple: '#8A62C6', pink: '#EC8DB5' };
const SIZES = [95, 98, 100, 105];

function artOf(brand, model) {
  const b = ART[brand];
  const c = b ? b[model] || b._ : NONE;
  return {
    f: c.f, a: c.a, g: c.g || DARK, p: c.p || 'band', s: c.s === 18 ? 18 : 16,
    z: SIZES.indexOf(c.z) >= 0 ? c.z : 100, w: c.w === 'thin' || c.w === 'thick' ? c.w : 'mid',
  };
}

/**
 * 画成这支拍现在的样子：look 来自 utils/racket.js 的 lookOf（手胶 / 底胶、竖线、横线的颜色，没记的是空）。
 * 手胶缠在外面时（under 不是 null）手柄顶上露一圈底胶：gu 是那一圈的颜色，和手柄一样就不画
 */
function artFor(brand, model, look) {
  const c = artOf(brand, model);
  const l = look || {};
  const g0 = c.g;
  if (GRIP_HEX[l.grip]) c.g = GRIP_HEX[l.grip];
  if (l.under !== null && l.under !== undefined) { const u = GRIP_HEX[l.under] || g0; if (u !== c.g) c.gu = u; }
  if (STRING_HEX[l.main]) { c.sm = STRING_HEX[l.main]; c.sc = STRING_HEX[l.cross] || c.sm; }
  return c;
}

module.exports = { ART, GRIP_HEX, STRING_HEX, SIZES, artOf, artFor };
