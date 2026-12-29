// 球拍示意图的平涂颜色（组件 components/rk-art）：按品牌 / 系列配色（utils/racket-art.js）和本人记的手胶 / 球线颜色画一层 SVG，
//   上面盖 images/rk-<外形>.png 的光影图（3D 渲染出来的明暗和反光），两层合起来像真拍；不画品牌标志、不照着某一代产品描。
//   外形在 utils/racket-shape.js（和光影图同一个画布，scripts/racket-3d 生成）。结果是 base64 的 data URI，当背景图用；同一套配色只生成一次。
//   只在小程序端用，不进云函数（不用 sync-shared）。SVG 里只写 ASCII，base64 自己编（小程序没有 btoa）。
const SHAPES = require('./racket-shape');

// 画布 38×76 厘米，单位 1/50 厘米；y 从拍尾 0 到拍头顶 68.6 厘米，画布中心在 34.3
const U = 50, W = 38, H = 76, CY = 34.3;
const X = (x) => Math.round((x + W / 2) * U), Y = (y) => Math.round((CY + H / 2 - y) * U);
const r3 = (n) => Math.round(n * 1000) / 1000;

/** 用哪种外形：密线床、薄框或小拍面、厚框、标准 */
function shapeOf(c) {
  if (c.s === 18) return 'dense';
  if (c.w === 'thick' || c.z > 100) return 'thick';
  return c.w === 'thin' || c.z < 100 ? 'thin' : 'mid';
}

// 涂装方式 → 从拍头顶到拍喉底的色标 [高度（厘米）, 颜色键]；分色线是斜的，越靠外越高；
//   throat（拍臂换色）的分色线反过来斜，横着绕拍臂一圈、在接口下面，不然顺着拍臂拉成一长条像划痕
const PAINT = {
  solid: [[68, 'f'], [20, 'f']],
  band: [[68, 'f'], [41, 'f'], [41, 'a'], [36, 'a'], [36, 'f'], [20, 'f']],
  split: [[68, 'f'], [47, 'f'], [47, 'a'], [20, 'a']],
  fade: [[62, 'f'], [26, 'a']],
  throat: [[68, 'f'], [31, 'f'], [31, 'a'], [20, 'a']],
};
const SLOPE = 0.9, THROAT_SLOPE = -0.65, TOP = 69, BOTTOM = 8;
/** 左（-1）、右（1）半边各一条斜的渐变，在正中接上 */
function gradient(id, side, c) {
  const sl = c.p === 'throat' ? THROAT_SLOPE : SLOPE, k = 1 + sl * sl;
  const at = (l) => [X((-sl * side * l) / k), Y(l / k)];
  const a = at(TOP), b = at(BOTTOM);
  // 换色的地方留约 1 毫米过渡，边上不出锯齿
  const stops = (PAINT[c.p] || PAINT.band).map(([y, n], i, l) => `<stop offset="${r3((TOP - y) / (TOP - BOTTOM) + (i && l[i - 1][0] === y ? 0.002 : 0))}" stop-color="${c[n]}"/>`).join('');
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}">${stops}</linearGradient>`;
}

/** 颜色有多亮（0 黑 ~ 1 白，按人眼对红绿蓝的敏感度加权） */
function lightOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
const pale = (hex) => lightOf(hex) > 0.72;
const NO_COLOR = '#ECECF2'; // 没记拍线颜色

/** 一组拍线。展台、球拍详情按真实粗细（详情页浅色的垫一道灰边）；小图里只画成淡淡一层，浅色的换成灰的，不然浅底上看不见 */
function stringPath(d, hex, c) {
  if (c.t) return `<path d="${d}" stroke="${pale(hex) ? '#A5A5BA' : hex}" stroke-width="12" stroke-opacity="0.8"/>`;
  if (c.d) return `<path d="${d}" stroke="${hex}" stroke-width="8"/>`;
  return (pale(hex) ? `<path d="${d}" stroke="#70708C" stroke-opacity="0.55" stroke-width="20"/>` : '') + `<path d="${d}" stroke="${hex}" stroke-width="12"/>`;
}

const SHAFT = `M${X(-0.82)} ${Y(21.8)}Q${X(-0.7)} ${Y(23.1)} ${X(0)} ${Y(23.3)}Q${X(0.7)} ${Y(23.1)} ${X(0.82)} ${Y(21.8)}L${X(1.3)} ${Y(15.7)}H${X(-1.3)}Z`; // 两臂合拢后的实心拍杆
const UNDER = `M${X(-1.62)} ${Y(16.8)}H${X(1.62)}V${Y(12.7)}H${X(-1.62)}Z`; // 手柄顶上露出来的那圈底胶
const GRIP = `M${X(-1.66)} ${Y(14.2)}Q${X(0)} ${Y(14.95)} ${X(1.66)} ${Y(14.4)}V${Y(1)}H${X(-1.66)}Z`;

/**
 * 生成 SVG 文本。c 来自 artOf / artFor：f 拍框主色、a 点缀色、g 手柄、p 涂装方式、s 线床密度、z 拍面大小、w 拍框粗细；
 * sm / sc 是记了颜色时竖线、横线的颜色，gu 是手柄顶上露出来的底胶颜色；d: 1 是球拍页展台（淡紫场地上，不描边）；t: 1 是小图
 */
function svgOf(c) {
  const g = SHAPES[shapeOf(c)], frame = g.frame + g.bridge, half = X(0);
  const sm = c.sm || NO_COLOR, sc = c.sc || sm;
  const shaft = c.p === 'solid' || c.p === 'band' ? c.f : c.a;
  const cap = c.p === 'solid' || c.p === 'throat' ? '#1E1E22' : c.a;
  // 白色、浅灰的部件在浅底上看不清：底下先垫一圈深色轮廓
  const edge = (d, hex) => (!c.d && pale(hex) ? `<path d="${d}" fill="none" stroke="#1E1E32" stroke-opacity="0.5" stroke-width="34"/>` : '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W * U} ${H * U}" width="300" height="600"><defs>` +
    gradient('l', -1, c) + gradient('r', 1, c) +
    // 两半在正中多叠一点，不留细缝
    `<clipPath id="k"><path d="M0 0H${half + 4}V${H * U}H0Z"/></clipPath><clipPath id="q"><path d="M${half} 0H${W * U}V${H * U}H${half}Z"/></clipPath></defs>` +
    `<g fill="none">${stringPath(g.c, sc, c)}${stringPath(g.m, sm, c)}</g>` + // 先横线后竖线
    edge(frame, pale(c.f) ? c.f : c.p === 'solid' ? c.f : c.a) + edge(GRIP, c.g) +
    `<path d="${SHAFT}" fill="${shaft}"/>` +
    `<path d="${frame}" fill="url(#l)" clip-path="url(#k)"/><path d="${frame}" fill="url(#r)" clip-path="url(#q)"/>` +
    `<path d="${UNDER}" fill="${c.gu || c.g}"/><path d="${GRIP}" fill="${c.g}"/>` +
    `<rect x="${X(-1.92)}" y="${Y(1.25)}" width="192" height="60" rx="22" fill="${cap}"/></svg>`;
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
/** 配色、形状、拍线颜色 → data URI（同一套只生成一次） */
function uriOf(c) {
  const key = [c.f, c.a, c.g, c.p, shapeOf(c), c.sm || '', c.sc || '', c.gu || '', c.d ? 1 : 0, c.t ? 1 : 0].join('|');
  if (!cache[key]) cache[key] = 'data:image/svg+xml;base64,' + b64(svgOf(c));
  return cache[key];
}

module.exports = { svgOf, uriOf, b64, shapeOf, bedOf: (c) => SHAPES[shapeOf(c)].bed };
