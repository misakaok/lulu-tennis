// 排行页「吃蛋 · 送蛋」的表情蛋（2026-12-08 用户选的合成版）：每个档位称号一张脸，画在两张榜的每一档和称号图鉴上；
//   「我的蛋账」按蛋差换表情。所有蛋头上都戴一条网球头带，颜色跟着榜走：送蛋（净送）黄绿、吃蛋（净吃）淡砖红、
//   打平 / 没碰过淡紫——黄绿只给正向状态（CLAUDE.md 色板），吃蛋的蛋王王冠也是淡砖红。
//   画布 60×92（顶上留出王冠的位置），只用 app.wxss 色板里的颜色；结果是 base64 的 data URI，页面当背景图用（同 utils/racket-svg.js）。
//   SVG 里只写 ASCII。只在小程序端用，不进云函数。
//   「驴棚」（2026-12-17 用户要求，打到抢七得一头驴）的驴脸也在这里：donkey1「磨叽」半闭眼冒汗，donkey5「驴主」戴王冠，同一块画布、同一套色板。
const { b64 } = require('./racket-svg');

// 键：take / give + 称号的门槛（和 pages/rank/rank.js 的 EGG_TITLES 对应），plus / minus / even / none 是我的蛋账
const FACES = {
  take1: { band: 'brick', eyes: 'dot', mouth: 'o' }, // 尝鲜：「哦？」
  take2: { band: 'brick', eyes: 'dot', mouth: 'wave', sweat: true }, // 常客：冒汗
  take4: { band: 'brick', eyes: 'squeeze', mouth: 'wave', sweat: true, crack: 'side', crown: true }, // 蛋王：王冠、裂纹、眼睛挤成 > <
  give1: { band: 'lime', eyes: 'dot', mouth: 'smile' }, // 开张：微笑
  give2: { band: 'lime', eyes: 'happy', mouth: 'grin', blush: true }, // 养鸡场：眯眼笑、腮红
  give4: { band: 'lime', eyes: 'shades', mouth: 'smirk', crown: true }, // 蛋农大户：墨镜、王冠
  plus: { band: 'lime', eyes: 'happy', mouth: 'grin', blush: true }, // 净送
  minus: { band: 'brick', eyes: 'dot', mouth: 'wave', sweat: true, crack: 'top' }, // 净吃
  even: { band: 'lilac', eyes: 'dot', mouth: 'flat' }, // 打平
  none: { band: 'lilac', eyes: 'line', mouth: 'sleep' }, // 还没碰过蛋
};
// 头带和王冠的颜色：[填充, 深一档的边线]，都在色板里
const BAND = { lime: ['#C9E33A', '#A4C41B'], brick: ['#DDA9A9', '#A64848'], lilac: ['#B9B9DA', '#8484B6'] };

const INK = '#4F4F7D';
const LINE = `fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"`;
const EYES = {
  dot: `<circle cx="21" cy="46" r="2.8" fill="${INK}"/><circle cx="39" cy="46" r="2.8" fill="${INK}"/>`,
  happy: `<path d="M16 46q4.5-5 9 0M35 46q4.5-5 9 0" ${LINE}/>`,
  squeeze: `<path d="M17 42l6 4-6 4M43 42l-6 4 6 4" ${LINE}/>`,
  line: `<path d="M17 46h8M35 46h8" ${LINE}/>`,
  shades: '<rect x="11.5" y="40" width="15.5" height="10" rx="3.5" fill="#2E2E4A"/><rect x="33" y="40" width="15.5" height="10" rx="3.5" fill="#2E2E4A"/>' +
    '<path d="M27 43.5h6" stroke="#2E2E4A" stroke-width="2.2"/><path d="M14.5 42.6h4" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-opacity="0.7"/>',
};
const MOUTH = {
  o: `<circle cx="30" cy="57" r="3.2" fill="none" stroke="${INK}" stroke-width="2.4"/>`,
  wave: `<path d="M23 57q3.5-3.5 7 0t7 0" ${LINE}/>`,
  smile: `<path d="M25 55q5 4.6 10 0" ${LINE}/>`,
  grin: `<path d="M23 54q7 7 14 0" ${LINE}/>`,
  smirk: `<path d="M24 57q6 3.5 12-2.5" ${LINE}/>`,
  flat: `<path d="M25 56h10" ${LINE}/>`,
  sleep: `<path d="M27 56q3 2.4 6 0" ${LINE}/>`,
};
const CRACK = {
  top: 'M19 9l5 7 4-5 5 7 4-4',
  side: 'M6 40l6 3-3 5 6 3',
};

/** 一张脸的 SVG 文本 */
function svgOf(key) {
  const f = FACES[key];
  if (!f) return '';
  const [fill, edge] = BAND[f.band];
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -14 60 92" width="60" height="92">' +
    '<defs><radialGradient id="e" cx="36%" cy="30%" r="80%"><stop offset="0" stop-color="#fff"/><stop offset="0.45" stop-color="#fff"/>' +
    '<stop offset="0.8" stop-color="#EFEFF6"/><stop offset="1" stop-color="#DCDCEA"/></radialGradient></defs>' +
    '<ellipse cx="30" cy="73.5" rx="20" ry="3" fill="#2E2E4A" fill-opacity="0.16"/>' + // 落在底上的影子
    '<path d="M30 2C46 2 58 28 58 46C58 63 46 74 30 74C14 74 2 63 2 46C2 28 14 2 30 2Z" fill="url(#e)" stroke="#8484B6" stroke-opacity="0.35"/>' +
    (f.crown ? `<path d="M17 6L14-9 23-2 30-13 37-2 46-9 43 6Z" fill="${fill}" stroke="${edge}" stroke-width="1.4" stroke-linejoin="round"/>` : '') +
    // 网球头带
    `<path d="M4.6 27C14 23.6 46 23.6 55.4 27L57.2 34.6C46 30.8 14 30.8 2.8 34.6Z" fill="${fill}"/>` +
    `<path d="M3.6 31C14 27.6 46 27.6 56.4 31" fill="none" stroke="${edge}" stroke-opacity="0.55"/>` +
    (f.crack ? `<path d="${CRACK[f.crack]}" fill="none" stroke="#6E6EA3" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>` : '') +
    EYES[f.eyes] + MOUTH[f.mouth] +
    (f.sweat ? '<path d="M50.5 38q3.6 5.6 0 8.4q-3.6-2.8 0-8.4Z" fill="#B9B9DA"/>' : '') +
    (f.blush ? '<g fill="#DDA9A9" fill-opacity="0.55"><ellipse cx="14.5" cy="53" rx="4" ry="2.5"/><ellipse cx="45.5" cy="53" rx="4" ry="2.5"/></g>' : '') +
    '</svg>';
}

// 驴棚的驴脸：键是 donkey + 称号门槛（和 pages/rank/rank.js 的 EGG_TITLES.donkey 对应）
const DONKEYS = {
  donkey1: { eyes: 'sleepy', mouth: 'wave', sweat: true }, // 磨叽：半闭眼、冒汗
  donkey5: { eyes: 'smug', mouth: 'smirk', crown: true }, // 驴主：眯眼得意、王冠
};
const D_EYES = {
  sleepy: `<path d="M16.5 40.5q4.5 3.2 9 0M34.5 40.5q4.5 3.2 9 0" ${LINE}/><path d="M17 37.5h8M35 37.5h8" stroke="#8484B6" stroke-width="2" stroke-linecap="round"/>`,
  smug: `<path d="M16.5 40q4.5-4.6 9 0M34.5 40q4.5-4.6 9 0" ${LINE}/>`,
};
const D_MOUTH = {
  wave: `<path d="M24 68q3-2.6 6 0t6 0" ${LINE}/>`,
  smirk: `<path d="M24 67.5q6 3.6 12-2" ${LINE}/>`,
};
/** 一张驴脸的 SVG 文本：两只长耳朵、灰紫色的头、浅色口鼻 */
function donkeySvgOf(key) {
  const f = DONKEYS[key];
  if (!f) return '';
  const ear = (x, r) => `<g transform="rotate(${r} ${x} 18)"><ellipse cx="${x}" cy="4" rx="6.6" ry="16.5" fill="#B9B9DA" stroke="#8484B6" stroke-opacity="0.5"/>` +
    `<ellipse cx="${x}" cy="6" rx="3.1" ry="11" fill="#DDA9A9" fill-opacity="0.75"/></g>`;
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -14 60 92" width="60" height="92">' +
    '<ellipse cx="30" cy="75" rx="19" ry="3" fill="#2E2E4A" fill-opacity="0.16"/>' + // 影子
    ear(17, -20) + ear(43, 20) +
    '<path d="M30 17C43 17 51 27 51 41C51 50 49 55 47 59L13 59C11 55 9 50 9 41C9 27 17 17 30 17Z" fill="#B9B9DA" stroke="#8484B6" stroke-opacity="0.45"/>' +
    '<ellipse cx="30" cy="62" rx="17.5" ry="12" fill="#EFEFF6" stroke="#8484B6" stroke-opacity="0.35"/>' + // 口鼻
    (f.crown
      ? '<path d="M21 21L19 8 25.5 13 30 4 34.5 13 41 8 39 21Z" fill="#A3A3CB" stroke="#6E6EA3" stroke-width="1.4" stroke-linejoin="round"/>'
      : '<path d="M23 22q2-7 4.5-1q2.5-7 5 0q2.5-6 4.5 1" fill="#8484B6"/>') + // 王冠 / 一撮鬃毛
    D_EYES[f.eyes] +
    '<g fill="#8484B6"><ellipse cx="23.5" cy="60" rx="2.2" ry="3"/><ellipse cx="36.5" cy="60" rx="2.2" ry="3"/></g>' + // 鼻孔
    D_MOUTH[f.mouth] +
    (f.sweat ? '<path d="M50 30q3.6 5.6 0 8.4q-3.6-2.8 0-8.4Z" fill="#DCDCEA" stroke="#8484B6" stroke-opacity="0.5"/>' : '') +
    '</svg>';
}

let all = null;
/** 所有表情（表情蛋和驴脸）的 data URI：{ take1: 'data:image/svg+xml;base64,…', donkey1: …, … }（只生成一次） */
function uris() {
  if (!all) {
    all = {};
    Object.keys(FACES).forEach((k) => { all[k] = 'data:image/svg+xml;base64,' + b64(svgOf(k)); });
    Object.keys(DONKEYS).forEach((k) => { all[k] = 'data:image/svg+xml;base64,' + b64(donkeySvgOf(k)); });
  }
  return all;
}

module.exports = { FACES, DONKEYS, svgOf, donkeySvgOf, uris };
