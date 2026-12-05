// 球拍示意图的 SVG 画法（组件 components/rk-art）：通用球拍外形 + 品牌 / 系列配色（utils/racket-art.js），
//   不画品牌标志、不照着某一代产品描。画布 100×100，整支拍略微倾斜；结果是 base64 的 data URI，
//   组件当背景图用（不用 <image>，球拍页面不放图片标签）。同一套配色只生成一次。
//   只在小程序端用，不进云函数（不用 sync-shared）。SVG 里只写 ASCII，base64 自己编（小程序没有 btoa）。

// 拍框是一整块：外轮廓从拍杆沿两根拍喉臂上去、绕过拍头一圈；里面挖掉拍线区和拍喉的镂空
//   （拍线区上宽下窄的蛋形，下沿那一截就是拍喉横梁）
const OUTER = 'M46.3 69.5C44.4 60 28 51 27.2 33C26 17 36 3 50 3C64 3 74 17 72.8 33C72 51 55.6 60 53.7 69.5Z';
const HEAD_I = 'M50 6.4C63 6.4 69.6 15.6 69.6 27C69.6 40.4 60.3 51.7 50 51.7C39.7 51.7 30.4 40.4 30.4 27C30.4 15.6 37 6.4 50 6.4Z';
const HOLE = 'M35.5 50.5Q50 61 64.5 50.5Q55 58 51 64.8L49 64.8Q45 58 35.5 50.5Z';
const FRAME = OUTER + HEAD_I + HOLE;
const SHAFT = 'M46.3 69L53.7 69L53.9 72.6L46.1 72.6Z';
// 手柄：略微外扩；两侧画八角柄的棱，斜线是缠着的手胶
const GRIP = 'M45.6 72.4L54.4 72.4L54.8 94.4L45.2 94.4Z';
// 拍头顶上的护框条
const BUMPER = 'M32.2 12.9C36.6 7.4 43 4.1 50 4.1C57 4.1 63.4 7.4 67.8 12.9';

// 涂装方式 → 从拍头顶（y=3）到拍喉底（y=70）的竖向色标 [位置, 颜色键]
const PAINT = {
  solid: [[0, 'f'], [1, 'f']],
  band: [[0, 'f'], [0.53, 'f'], [0.53, 'a'], [0.64, 'a'], [0.64, 'f'], [1, 'f']],
  split: [[0, 'f'], [0.42, 'f'], [0.42, 'a'], [1, 'a']],
  fade: [[0.08, 'f'], [0.82, 'a']],
  throat: [[0, 'f'], [0.75, 'f'], [0.75, 'a'], [1, 'a']],
};

const r2 = (n) => Math.round(n * 100) / 100;

/** 拍线：竖线（主线）16 或 18 根、横线 19 或 20 根，只画在拍线区里 */
function strings(dense) {
  const mains = dense ? 18 : 16, crosses = dense ? 20 : 19;
  const sx = 37 / mains, sy = 43 / crosses;
  let d = '';
  for (let i = 0; i < mains; i++) { const x = r2(50 + (i - (mains - 1) / 2) * sx); d += `M${x} 5V53`; }
  for (let j = 0; j < crosses; j++) { const y = r2(29 + (j - (crosses - 1) / 2) * sy); d += `M29 ${y}H71`; }
  return d;
}

/** 手胶的斜纹，限在手柄里 */
function wraps() {
  let d = '';
  for (let y = 70; y < 98; y += 2.6) d += `M44 ${r2(y + 2.4)}L56 ${r2(y)}`;
  return d;
}

/** 颜色有多亮（0 黑 ~ 1 白，按人眼对红绿蓝的敏感度加权） */
function lightOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

/** 生成 SVG 文本。c 来自 artOf：f 拍框主色、a 点缀色、g 手柄、p 涂装方式、m 哑光、s 线床密度 */
function svgOf(c) {
  const paint = (PAINT[c.p] || PAINT.band).map(([o, k]) => `<stop offset="${o}" stop-color="${k === 'a' ? c.a : c.f}"/>`).join('');
  const hi = c.m ? 0.14 : 0.34, lo = c.m ? 0.1 : 0.2; // 哑光的高光、暗面都弱一些
  // 白色、浅灰的拍框在浅底上看不清：拍框或点缀色是浅色时轮廓线加深
  const pale = lightOf(c.f) > 0.72 || (c.p !== 'solid' && lightOf(c.a) > 0.72);
  const edge = pale ? 'stroke="#1E1E32" stroke-opacity="0.42" stroke-width="0.45"' : 'stroke="#1E1E32" stroke-opacity="0.26" stroke-width="0.35"';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">' +
    '<defs>' +
    `<linearGradient id="p" gradientUnits="userSpaceOnUse" x1="0" y1="3" x2="0" y2="70">${paint}</linearGradient>` +
    // 横向的光影：左边受光、右边背光，让拍框和手柄有圆柱感
    `<linearGradient id="l" gradientUnits="userSpaceOnUse" x1="27" y1="0" x2="73" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="${hi}"/><stop offset="0.32" stop-color="#fff" stop-opacity="0"/><stop offset="0.7" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${lo}"/></linearGradient>` +
    `<linearGradient id="h" gradientUnits="userSpaceOnUse" x1="45.2" y1="0" x2="54.8" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="0.2" stop-color="#fff" stop-opacity="0.22"/><stop offset="0.2" stop-color="#fff" stop-opacity="0"/><stop offset="0.8" stop-color="#000" stop-opacity="0"/><stop offset="0.8" stop-color="#000" stop-opacity="0.2"/><stop offset="1" stop-color="#000" stop-opacity="0.2"/></linearGradient>` +
    `<clipPath id="b"><path d="${HEAD_I}"/></clipPath>` +
    `<clipPath id="w"><path d="${GRIP}"/></clipPath>` +
    '</defs>' +
    '<g transform="translate(53 50) rotate(-20) scale(1.02) translate(-50 -50)">' +
    // 落在底上的淡影
    `<g transform="translate(1.4 1.8)" fill="#28285A" fill-opacity="0.09"><path d="${OUTER}${HOLE}" fill-rule="evenodd"/><path d="${GRIP}"/></g>` +
    // 手柄、拍杆、拍喉、拍框
    `<path d="${GRIP}" fill="${c.g}" ${edge}/>` +
    `<path d="${wraps()}" clip-path="url(#w)" fill="none" stroke="#fff" stroke-opacity="0.15" stroke-width="0.9"/>` +
    `<path d="${GRIP}" fill="url(#h)"/>` +
    `<rect x="44.6" y="93.6" width="10.8" height="3.4" rx="1.4" fill="${c.a}" ${edge}/>` +
    `<path d="${SHAFT}" fill="${c.f}"/>` +
    `<rect x="45.6" y="71.6" width="8.8" height="1.8" fill="${c.a}"/>` +
    `<path d="${FRAME}" fill-rule="evenodd" fill="url(#p)" ${edge}/>` +
    `<path d="${FRAME}" fill-rule="evenodd" fill="url(#l)"/>` +
    // 拍线区和拍线
    `<path d="${HEAD_I}" fill="#F7F7FB"/>` +
    `<path d="${strings(c.s === 18)}" clip-path="url(#b)" fill="none" stroke="#70708C" stroke-opacity="0.5" stroke-width="0.38"/>` +
    `<path d="${BUMPER}" fill="none" stroke="#14141E" stroke-opacity="0.32" stroke-width="1.3" stroke-linecap="round"/>` +
    // 拍框左侧一道高光（哑光的不画）
    (c.m ? '' : '<path d="M29.4 16.5C28.6 19.8 28.3 23.2 28.4 27" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="0.8" stroke-linecap="round"/>') +
    '</g></svg>';
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** 只给 ASCII 文本用的 base64 */
function b64(s) {
  let out = '';
  for (let i = 0; i < s.length; i += 3) {
    const n = (s.charCodeAt(i) << 16) | ((s.charCodeAt(i + 1) || 0) << 8) | (s.charCodeAt(i + 2) || 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < s.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < s.length ? B64[n & 63] : '=');
  }
  return out;
}

const cache = {};
/** 配色 → data URI（同一套配色只生成一次） */
function uriOf(c) {
  const key = [c.f, c.a, c.g, c.p, c.m, c.s].join('|');
  if (!cache[key]) cache[key] = 'data:image/svg+xml;base64,' + b64(svgOf(c));
  return cache[key];
}

module.exports = { svgOf, uriOf, b64 };
