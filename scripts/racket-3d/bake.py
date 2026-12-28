# 把 render.py 的渲染结果做成小程序用的文件：python bake.py <渲染目录> <小程序目录>
#   images/rk-<外形>.png    光影图（明暗、反光、固定深色的部件），盖在平涂的颜色上面；颜色由 utils/racket-svg.js 按配色画
#   images/rk-<外形>-t.png  小图用的光影图：去掉拍线和线孔（缩小后糊成杂点）
#   images/rk-<外形>-s.png  地面影子，只给球拍页展台用
#   utils/racket-shape.js   平涂要用的外形（和光影图同一个画布，单位 1/50 厘米）
# 算法：同一像素换不同底色 c 时，结果近似 s + k×c（s 反光、k 明暗），由深浅两张图解出 s、k；
#   叠图「颜色 s、不透明度 1-k」盖在平涂上正好得到 s + k×c，所以任何颜色都能用同一张图。
import sys, os, json, numpy as np
from PIL import Image
SRC, APP = sys.argv[1], sys.argv[2]
W, H, HS, TW = 300, 600, 300, 210       # 光影图、影子图高、小图宽的像素
CW, CH, U = 38, 76, 50         # 画布（厘米）和单位
TOP, MID = 34.3 + CH / 2, CW / 2
load = lambda f: np.asarray(Image.open(os.path.join(SRC, f)).convert('RGBA'), float) / 255
def shrink(a, w, h): return np.dstack([np.asarray(Image.fromarray(a[..., i].astype('float32')).resize((w, h), Image.LANCZOS)) for i in range(a.shape[2])]).clip(0, 1)
def save(rgb, al, path, n):    # 按预乘颜色聚类成 n 色的调色板图
    X = np.dstack([rgb * al[..., None] * 1.3, al]).reshape(-1, 4)
    u, inv, cnt = np.unique((X * 255).round().astype(int), axis=0, return_inverse=True, return_counts=True)
    u = u / 255.; wt = np.sqrt(cnt); rng = np.random.default_rng(1); n = min(n, len(u))
    C = np.vstack([[0] * 4, u[rng.choice(len(u), n - 1, replace=False, p=wt / wt.sum())]])
    for _ in range(16):
        lab = np.concatenate([((x[:, None] - C[None]) ** 2).sum(2).argmin(1) for x in np.array_split(u, 40)])
        m = np.bincount(lab, wt, n)
        for d in range(4): C[:, d] = np.where(m > 0, np.bincount(lab, wt * u[:, d], n) / np.maximum(m, 1e-9), C[:, d])
        C[0] = 0
    P = C.copy(); P[:, :3] = P[:, :3] / 1.3 / np.maximum(P[:, 3:], 1e-3); P = (P.clip(0, 1) * 255 + .5).astype('uint8')
    im = Image.fromarray(lab[inv.ravel()].reshape(al.shape).astype('uint8'), 'P'); im.putpalette(P[:, :3].tobytes())
    im.save(path, optimize=True, transparency=P[:, 3].tobytes()); print(os.path.basename(path), os.path.getsize(path) // 1024, 'KB')
# 手柄单独压一层明暗（白手胶正面受光太满，圆柱感和缠绕的接缝都看不出，2026-12-28 真机）：左边受光、右边背光，每圈手胶的接缝上方一道暗影
def handle(h, w):
    yy, xx = np.mgrid[0:h, 0:w]; x = (xx + .5) / w * CW - MID; y = TOP - (yy + .5) / h * CH
    u = np.clip(x / 1.79, -1, 1); round_ = .97 - .16 * np.clip(-u - .15, 0, 1) ** 1.6 - .40 * np.clip(u + .12, 0, 2) ** 1.9
    ph = (y / 2.05 + np.arccos(u) / (2 * np.pi)) % 1    # 和 render.py 里手胶的螺旋同一个相位
    seam = .28 * np.exp(-(ph / .13) ** 2) + .07 * (1 - ph)
    return (y > 1.3) & (y < 16.5) & (abs(x) < 2.1), round_ * (1 - np.where(y < 14.5, seam, 0))
# 拍框、拍杆补圆管的明暗（渲染的光太匀，白色的只剩平平一条，像过曝，2026-12-28 用户看总览图提的）：左上受光、右下背光，两边往里收
#   做法：外形糊开当成高度，坡度朝哪边就按哪边的光算
def tube(a, J, h, w):
    yy, xx = np.mgrid[0:h, 0:w]; x = (xx + .5) / w * CW - MID; y = TOP - (yy + .5) / h * CH
    m = (a > .5) & (np.hypot(x / J['a'], (y - J['cy']) / J['b']) > 1) & (y > 16.4)
    g = .34 * w / CW; q = np.arange(-int(g * 3), int(g * 3) + 1); q = np.exp(-(q / g) ** 2 / 2); q /= q.sum(); f = m.astype(float)
    for ax in (0, 1): f = np.apply_along_axis(np.convolve, ax, f, q, 'same')
    gy, gx = np.gradient(f, CH / h, CW / w); away = -(gx * .72 + gy * .69); edge = np.hypot(gx, gy)   # away > 0：朝右下
    return np.where(m, TUBE[0] - (TUBE[1] * np.clip(away, 0, 2) + TUBE[2] * np.clip(edge, 0, 2)), 1).clip(.45, 1)
TUBE = 1, .46, .05   # 整体亮度、背光侧加深、两边往里收
# 两臂合拢的地方：渲染出来中间有两道竖沟、尖角底下一小块平台发亮，抹成一根实心拍杆，尖角里压暗
def throat(v, h, w, dark):
    v = v.copy(); y = TOP - (np.arange(h) + .5) / h * CH; c = lambda x: int((x + MID) / CW * w); l, r = c(-.8), c(.8)
    t = np.linspace(0, 1, r - l + 1).reshape((1, -1) + (1,) * (v.ndim - 2)); L, Q = v[:, l - 1:l + 2].mean(1, keepdims=True), v[:, r - 1:r + 2].mean(1, keepdims=True)
    m = (np.clip((23.5 - y) / .5, 0, 1) * (y > 18.4)).reshape((-1, 1) + (1,) * (v.ndim - 2))
    v[:, l:r + 1] = v[:, l:r + 1] * (1 - m) + (L * (1 - t) + Q * t) * m
    yy, xx = np.mgrid[0:h, 0:w]; X = (xx + .5) / w * CW - MID; Z = TOP - (yy + .5) / h * CH
    g = 1 - dark * np.exp(-(X / .55) ** 2 - ((Z - 23.3) / .8) ** 2); return v * (g[..., None] if v.ndim == 3 else g)
D2, D1 = 0xE6 / 255, 0x26 / 255
shapes = {}
for n in ('mid', 'thin', 'thick', 'dense'):
    if not os.path.exists(os.path.join(SRC, n + '_dark.png')): continue
    w, b, g = load(n + '_light.png'), load(n + '_dark.png'), load(n + '_ground.png')
    HANDLE, SHADE = handle(*w.shape[:2])
    a = w[..., 3]; Pw = w[..., :3] * a[..., None]; Pb = b[..., :3] * b[..., 3:]
    k = (Pw - Pb) / (D2 - D1); s = np.clip(Pb - k * D1, 0, 1) * 1.05
    km = k.mean(2) / 1.05; km = np.where(km > .08 * a, a * (np.maximum(km, 0) / np.maximum(a, 1e-3)) ** 1.6, np.maximum(km, 0)) # 明暗加强一点，缩小了也看得出
    km = np.minimum(km, a * np.where(HANDLE, SHADE, 9))
    T = tube(a, json.load(open(os.path.join(SRC, n + '.json'))), *a.shape); km = np.minimum(km, a) * T; s = s * (.35 + .65 * T)[..., None]
    km = throat(km, *a.shape, .13); s = throat(s, *a.shape, .5)
    kc = np.minimum(km, a); s = np.clip(s + ((km - kc) * .5)[..., None], 0, 1)
    al = np.maximum(np.clip(a - kc, 0, 1), s.max(2))
    q = shrink(np.dstack([s, al]), W, H); save((q[..., :3] / np.maximum(q[..., 3:], 1e-3)).clip(0, 1), q[..., 3], f'{APP}/images/rk-{n}.png', 256)
    J = json.load(open(os.path.join(SRC, n + '.json'))); yy, xx = np.mgrid[0:H, 0:W]
    e = np.hypot(((xx + .5) / W * CW - MID) / (J['a'] - .12), (TOP - (yy + .5) / H * CH - J['cy']) / (J['b'] - .12)); keep = np.clip((e - 1) * J['a'] * 6, 0, 1)
    t = shrink(q * keep[..., None], TW, TW * 2)
    save((t[..., :3] / np.maximum(t[..., 3:], 1e-3)).clip(0, 1), t[..., 3], f'{APP}/images/rk-{n}-t.png', 96)
    sh = np.where(a < .98, np.clip((g[..., 3] - a) / np.maximum(1 - a, .02), 0, 1), np.nan)   # 球拍底下的影子看不见，用旁边的补，免得边上透出一圈亮边
    for ax in (0, 1):
        for d in range(1, 26):
            m = np.isnan(sh); 
            if not m.any(): break
            r1, r2 = np.roll(sh, 1, ax), np.roll(sh, -1, ax); f = np.nanmax(np.dstack([r1, r2, np.zeros_like(r1) - 1]), 2); sh = np.where(m & (f >= 0), f, sh)
    sh = np.nan_to_num(sh) * .72; q = shrink(sh[..., None], HS // 2, HS)[..., 0]
    save(np.ones(q.shape + (3,)) * np.array([0x38, 0x36, 0x6C]) / 255, q, f'{APP}/images/rk-{n}-s.png', 32)
    G = json.load(open(os.path.join(SRC, n + '.json'))); X = lambda x: round((x + MID) * U); Y = lambda y: round((TOP - y) * U)
    poly = lambda p: 'M' + 'L'.join(f'{X(x)} {Y(y)}' for x, y in p) + 'Z'
    shapes[n] = {'frame': poly(G['frame']), 'bridge': poly(G['bridge']), 'm': ''.join(f'M{X(x)} {Y(lo)}V{Y(hi)}' for x, lo, hi in G['m']), 'c': ''.join(f'M{X(lo)} {Y(y)}H{X(hi)}' for y, lo, hi in G['c']),
                 'bed': {'a': round(G['a'], 2), 'b': round(G['b'], 2), 'cy': round(G['cy'], 2), 'fw': G['fw']}}
with open(f'{APP}/utils/racket-shape.js', 'w') as f:
    f.write('// 球拍外形（scripts/racket-3d/bake.py 生成，不要手改）：和 images/rk-*.png 同一个画布 38×76 厘米、单位 1/50 厘米；bed 是拍线区的半宽、半高、中心高度和拍框宽（厘米）\nmodule.exports = {\n')
    for n, v in shapes.items(): f.write(f'  {n}: ' + json.dumps(v, separators=(',', ':')).replace('"', "'") + ',\n')
    f.write('};\n')
print('racket-shape.js', os.path.getsize(f'{APP}/utils/racket-shape.js') // 1024, 'KB')
