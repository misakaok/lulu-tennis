// 球拍示意图的 SVG 画法（组件 components/rk-art）：通用球拍外形 + 品牌 / 系列配色、拍面大小和拍框粗细（utils/racket-art.js），
//   手柄和拍线可以按本人记的手胶 / 球线颜色画；不画品牌标志、不照着某一代产品描。画布 100×100，整支拍略微倾斜；结果是 base64 的 data URI，
//   组件当背景图用（不用 <image>，球拍页面不放图片标签）。同一套配色只生成一次。
//   只在小程序端用，不进云函数（不用 sync-shared）。SVG 里只写 ASCII，base64 自己编（小程序没有 btoa）。

// 拍杆和手柄（所有型号一样长）
const SHAFT = 'M46.3 69L53.7 69L53.9 72.6L46.1 72.6Z';
// 手柄：略微外扩，斜线是缠着的手胶。长度约占全拍 29%、宽 8～8.6（真拍手柄约占 26%，示意图稍放长、比真拍粗，
//   原来 22 长、9.6 宽看着又短又粗，2026-12-07 加长 4、收窄一点）
const GRIP = 'M46 72.4L54 72.4L54.3 98.4L45.7 98.4Z';
// 手柄顶上露出来的那圈底胶（手胶斜着收口）
const UNDER = 'M44 72.4H56V76.6L44 79.4Z';
// 拍面大小 → 拍头放大倍数（球拍总长不变：小拍面的拍喉长一些）；拍框粗细 → 顶部 / 两侧的框宽
const SCALE = { 95: 0.93, 98: 0.97, 100: 1, 105: 1.05 };
const BEAM = { thin: { t: 2.6, s: 2.1 }, mid: { t: 3.4, s: 2.8 }, thick: { t: 4.4, s: 3.8 } };

/**
 * 拍框的形状。拍框是一整块：外轮廓从拍杆沿两根拍喉臂上去、绕过拍头一圈；里面挖掉拍线区（上宽下窄的蛋形，
 * 下沿那一截就是拍喉横梁）和拍喉的镂空。拍头上的点以拍头顶（50, 3）为基准按拍面缩放；厚框的拍线区小一圈、
 * 拍喉的臂和横梁粗一些
 */
function geom(z, w) {
  const k = SCALE[z] || 1, b = BEAM[w] || BEAM.mid;
  const P = (x, y) => `${r2(50 + (x - 50) * k)} ${r2(3 + (y - 3) * k)}`;
  const outer = `M46.3 69.5C44.4 60 ${P(28, 51)} ${P(27.2, 33)}C${P(26, 17)} ${P(36, 3)} ${P(50, 3)}` +
    `C${P(64, 3)} ${P(74, 17)} ${P(72.8, 33)}C${P(72, 51)} 55.6 60 53.7 69.5Z`;
  const yT = 3 + b.t, yM = 3 + 24 * k, yB = 3 + 48.7 * k - (b.t - 3.4), hw = 22.4 * k - b.s;
  const up = yT + 0.447 * (yM - yT), low = yM + 0.5425 * (yB - yM);
  const X = (f) => r2(50 + f * hw);
  const inner = `M50 ${r2(yT)}C${X(0.663)} ${r2(yT)} ${X(1)} ${r2(up)} ${X(1)} ${r2(yM)}C${X(1)} ${r2(low)} ${X(0.526)} ${r2(yB)} 50 ${r2(yB)}` +
    `C${X(-0.526)} ${r2(yB)} ${X(-1)} ${r2(low)} ${X(-1)} ${r2(yM)}C${X(-1)} ${r2(up)} ${X(-0.663)} ${r2(yT)} 50 ${r2(yT)}Z`;
  const d = (b.s - 2.8) * 1.6; // 厚框为正：镂空收小
  const cx = 14.5 * k - d, cy = 3 + 47.5 * k + 0.3 * d, ty = 3 + 58 * k + 0.3 * d, ay = 64.8 - d, sx = 5 - 0.2 * d, sy = 58 - 0.5 * d;
  const hole = `M${r2(50 - cx)} ${r2(cy)}Q50 ${r2(ty)} ${r2(50 + cx)} ${r2(cy)}Q${r2(50 + sx)} ${r2(sy)} 51 ${r2(ay)}L49 ${r2(ay)}Q${r2(50 - sx)} ${r2(sy)} ${r2(50 - cx)} ${r2(cy)}Z`;
  return {
    outer, inner, hole, bed: { yT, yB, hw },
  };
}

// 涂装方式 → 从拍头顶（y=3）到拍喉底（y=70）的竖向色标 [位置, 颜色键]
const PAINT = {
  solid: [[0, 'f'], [1, 'f']],
  band: [[0, 'f'], [0.53, 'f'], [0.53, 'a'], [0.64, 'a'], [0.64, 'f'], [1, 'f']],
  split: [[0, 'f'], [0.42, 'f'], [0.42, 'a'], [1, 'a']],
  fade: [[0.08, 'f'], [0.82, 'a']],
  throat: [[0, 'f'], [0.75, 'f'], [0.75, 'a'], [1, 'a']],
};

const r2 = (n) => Math.round(n * 100) / 100;

/** 拍线：竖线（主线）16 或 18 根、横线 19 或 20 根，铺满拍线区（画的时候按拍线区裁掉多的） */
function strings(dense, bed) {
  const mains = dense ? 18 : 16, crosses = dense ? 20 : 19;
  const sx = (bed.hw * 2 * 0.944) / mains, sy = ((bed.yB - bed.yT) * 0.95) / crosses, cy = (bed.yT + bed.yB) / 2;
  let m = '', c = '';
  for (let i = 0; i < mains; i++) m += `M${r2(50 + (i - (mains - 1) / 2) * sx)} ${r2(bed.yT - 1)}V${r2(bed.yB + 1)}`;
  for (let j = 0; j < crosses; j++) c += `M${r2(50 - bed.hw - 1)} ${r2(cy + (j - (crosses - 1) / 2) * sy)}H${r2(50 + bed.hw + 1)}`;
  return { m, c };
}

/** 手胶的斜纹，限在手柄里 */
function wraps() {
  let d = '';
  for (let y = 70; y < 102; y += 2.6) d += `M44 ${r2(y + 2.4)}L56 ${r2(y)}`;
  return d;
}

/** 颜色有多亮（0 黑 ~ 1 白，按人眼对红绿蓝的敏感度加权） */
function lightOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

const EDGE = 'stroke="#1E1E32" stroke-opacity="0.26" stroke-width="0.35"';
const EDGE_PALE = 'stroke="#1E1E32" stroke-opacity="0.5" stroke-width="0.75"'; // 白色、浅灰在浅底上看不清：轮廓线加深加粗（缩到展柜框里还要有 1 像素以上）

/** 一组拍线：没记颜色画淡灰；记了颜色按颜色画，白色、本色这类浅色先垫一道灰边，不然在拍线区上看不见 */
function stringPath(d, hex) {
  const at = 'clip-path="url(#b)" fill="none"';
  if (!hex) return `<path d="${d}" ${at} stroke="#70708C" stroke-opacity="0.5" stroke-width="0.38"/>`;
  if (lightOf(hex) > 0.78) return `<path d="${d}" ${at} stroke="#70708C" stroke-opacity="0.45" stroke-width="0.62"/><path d="${d}" ${at} stroke="${hex}" stroke-width="0.42"/>`;
  return `<path d="${d}" ${at} stroke="${hex}" stroke-opacity="0.92" stroke-width="0.44"/>`;
}

/** 平放在场地上的软影子（朝右下，和 images/bg-racket.jpg 里球的影子同向）：几层越来越宽的淡色叠出柔边，画在图里，不用样式里的实时投影（安卓卡） */
function groundShadow(g) {
  const d = `<path d="${g.outer}${g.hole}" fill-rule="evenodd"/><path d="${SHAFT}"/><path d="${GRIP}"/>`;
  return '<g transform="translate(4.4 3)" fill="#38366C" stroke="#38366C" stroke-linejoin="round">' +
    [0.1, 1, 2, 3, 4, 5].map((w) => `<g opacity="0.06" stroke-width="${w}">${d}</g>`).join('') + '</g>';
}

/**
 * 生成 SVG 文本。c 来自 artOf / artFor：f 拍框主色、a 点缀色、g 手柄、p 涂装方式、m 哑光、s 线床密度、
 * z 拍面大小、w 拍框粗细；sm / sc 是记了颜色时竖线、横线的颜色，gu 是手柄顶上露出来的底胶颜色
 */
function svgOf(c) {
  const g = geom(c.z, c.w);
  const frame = g.outer + g.inner + g.hole;
  const paint = (PAINT[c.p] || PAINT.band).map(([o, k]) => `<stop offset="${o}" stop-color="${k === 'a' ? c.a : c.f}"/>`).join('');
  const hi = c.m ? 0.14 : 0.34, lo = c.m ? 0.1 : 0.2; // 哑光的高光、暗面都弱一些
  const edge = lightOf(c.f) > 0.72 || (c.p !== 'solid' && lightOf(c.a) > 0.72) ? EDGE_PALE : EDGE;
  const paleGrip = lightOf(c.g) > 0.72;
  const st = strings(c.s === 18, g.bed);
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">' +
    '<defs>' +
    `<linearGradient id="p" gradientUnits="userSpaceOnUse" x1="0" y1="3" x2="0" y2="70">${paint}</linearGradient>` +
    // 横向的光影：左边受光、右边背光，让拍框和手柄有圆柱感
    `<linearGradient id="l" gradientUnits="userSpaceOnUse" x1="27" y1="0" x2="73" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="${hi}"/><stop offset="0.32" stop-color="#fff" stop-opacity="0"/><stop offset="0.7" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="${lo}"/></linearGradient>` +
    `<linearGradient id="h" gradientUnits="userSpaceOnUse" x1="45.7" y1="0" x2="54.3" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="0.2" stop-color="#fff" stop-opacity="0.22"/><stop offset="0.2" stop-color="#fff" stop-opacity="0"/><stop offset="0.8" stop-color="#000" stop-opacity="0"/><stop offset="0.8" stop-color="#000" stop-opacity="0.2"/><stop offset="1" stop-color="#000" stop-opacity="0.2"/></linearGradient>` +
    `<clipPath id="b"><path d="${g.inner}"/></clipPath>` +
    `<clipPath id="w"><path d="${GRIP}"/></clipPath>` +
    '</defs>' +
    (c.d ? '<g transform="translate(50 50) scale(0.95) translate(-50 -53)">' : c.u ? '<g transform="translate(50 50) scale(0.98) translate(-50 -52)">' : '<g transform="translate(53 50.5) rotate(-20) scale(0.95) translate(-50 -52)">') + // 默认斜放，u: 1 竖直居中，再带 d: 1 是平放在场地上（留出影子的位置）
    // 落在底上的淡影：只给斜放的；竖放的背后偏移影子像重影，不画（2026-12-18）；d: 1 的画场地上的软影子
    (c.d ? groundShadow(g) : c.u ? '' : `<g transform="translate(1.4 1.8)" fill="#28285A" fill-opacity="0.09"><path d="${g.outer}${g.hole}" fill-rule="evenodd"/><path d="${GRIP}"/></g>`) +
    // 手柄（浅色手胶的斜纹用暗线）、拍杆、拍喉、拍框
    `<path d="${GRIP}" fill="${c.g}" ${paleGrip ? EDGE_PALE : edge}/>` +
    `<path d="${wraps()}" clip-path="url(#w)" fill="none" stroke="${paleGrip ? '#000' : '#fff'}" stroke-opacity="${paleGrip ? 0.08 : 0.15}" stroke-width="0.9"/>` +
    // 手胶缠到快顶上斜着收口，上面露一圈底胶；重描一遍手柄轮廓（那一圈盖住了一半描边）
    (c.gu ? `<path d="${UNDER}" clip-path="url(#w)" fill="${c.gu}"/><path d="M56 76.6L44 79.4" clip-path="url(#w)" fill="none" stroke="#000" stroke-opacity="0.22" stroke-width="0.35"/>` : '') +
    `<path d="${GRIP}" fill="url(#h)"/>` +
    (c.gu ? `<path d="${GRIP}" fill="none" ${paleGrip || lightOf(c.gu) > 0.72 ? EDGE_PALE : edge}/>` : '') +
    `<rect x="45.2" y="97.6" width="9.6" height="3.4" rx="1.4" fill="${c.a}" ${edge}/>` + // 柄尾盖
    `<path d="${SHAFT}" fill="${c.f}"/>` +
    `<rect x="46" y="71.6" width="8" height="1.8" fill="${c.a}"/>` +
    `<path d="${frame}" fill-rule="evenodd" fill="url(#p)" ${edge}/>` +
    `<path d="${frame}" fill-rule="evenodd" fill="url(#l)"/>` +
    // 拍线区和拍线（先横线后竖线）
    `<path d="${g.inner}" fill="#F7F7FB"/>` +
    stringPath(st.c, c.sc || c.sm) + stringPath(st.m, c.sm) +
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
/** 配色、形状、拍线颜色 → data URI（同一套只生成一次） */
function uriOf(c) {
  const key = [c.f, c.a, c.g, c.p, c.m, c.s, c.z, c.w, c.sm || '', c.sc || '', c.gu || '', c.u ? 1 : 0, c.d ? 1 : 0].join('|');
  if (!cache[key]) cache[key] = 'data:image/svg+xml;base64,' + b64(svgOf(c));
  return cache[key];
}

module.exports = { svgOf, uriOf, b64, geom };
