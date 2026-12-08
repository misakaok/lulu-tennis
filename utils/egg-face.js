// 排行页「吃蛋 · 送蛋」的表情蛋（2026-12-08 用户选的合成版）：每个档位称号一张脸，画在两张榜的每一档和称号图鉴上；
//   「我的蛋账」按蛋差换表情。所有蛋头上都戴一条网球头带，颜色跟着榜走：送蛋（净送）黄绿、吃蛋（净吃）淡砖红、
//   打平 / 没碰过淡紫——黄绿只给正向状态（CLAUDE.md 色板），吃蛋的蛋王王冠也是淡砖红。
//   画布 60×92（顶上留出王冠的位置），只用 app.wxss 色板里的颜色；结果是 base64 的 data URI，页面当背景图用（同 utils/racket-svg.js）。
//   SVG 里只写 ASCII。只在小程序端用，不进云函数。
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

let all = null;
/** 所有表情的 data URI：{ take1: 'data:image/svg+xml;base64,…', … }（只生成一次） */
function uris() {
  if (!all) {
    all = {};
    Object.keys(FACES).forEach((k) => { all[k] = 'data:image/svg+xml;base64,' + b64(svgOf(k)); });
  }
  return all;
}

/**
 * 吃蛋 / 送蛋 n 个对应哪张脸（k 是 take / give）：按 FACES 里有的门槛（take1 / take2 / take4 …）取不超过 n 的最大一档。
 * 排行页的称号门槛（EGG_TITLES）和这里的脸一一对应，活动详情「本场之最」也从这里取，两处不会对不上
 */
function faceFor(k, n) {
  let best = 0;
  Object.keys(FACES).forEach((key) => {
    if (key.indexOf(k) !== 0) return;
    const min = Number(key.slice(k.length));
    if (min > 0 && n >= min && min > best) best = min;
  });
  return best ? k + best : '';
}

module.exports = { FACES, svgOf, uris, faceFor };
