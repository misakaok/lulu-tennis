// 球员照片
//   数据库只存已通过微信图片检测的 fileID（players.photo，由云函数写入），显示前经云函数 photoUrls 换 30 分钟临时链接。
//   列表头像用 320×320 缩略图（photoUrls 默认发缩略图），并存到本机（utils/photo-cache.js），下次直接用本机文件；
//   点开看大图才取原图（full）。本机文件要等这次启动拿到最新球员资料（setPlayers）后才用：期间有人关了公开展示、换了照片，
//   先按最新资料删掉本机文件，不会多显示。
//   没有照片、链接拿不到、加载出错时，组件 components/pl-av 显示「彩色圆 + 名字首字」。
//   上传：相册 / 拍照 → 1:1 裁剪 → 画布缩放成 1080×1080 的 JPG → 上传到 avatars/<用户 ID>/ → 云函数 setPhoto 提交检测。
//   先审后显：检测通过、players.photo 换成这张之后才显示，之前连本人也看不到（所有页面照旧显示原来的照片或名字首字）；
//   这里只记「有照片在检测」，隔一会儿查一次 myPhoto，通过了马上换上。
const SIZE = 1080;                 // 照片边长（像素）
const QUALITY = 0.9;               // JPG 质量
const SAFE_MS = 25 * 60 * 1000;    // 链接缓存 25 分钟，早于云函数发的链接过期（30 分钟）
const FAIL_MS = 60 * 1000;         // 拿不到链接的照片 1 分钟内不重复请求
const BATCH = 50;
const MINE_KEY = 'photo_pending';  // 本机记一下「我有照片在检测」：只有这时才在启动后查 myPhoto
const MINE_DAYS = 3;               // 超过 3 天还没结果就不再显示，以资料页查到的状态为准
const READY_WAIT_MS = 4000;        // 本机有缩略图时，最多等 4 秒最新球员资料；等不到就照常取链接
const FRESH_MS = 24 * 3600 * 1000; // 本机缩略图 24 小时内确认过还公开：启动时直接用，后台再确认（2026-12-05 用户选的）
const L = require('./photo-cache');

/* ---------- 用户 ID / 名字 → 照片 fileID ---------- */
let byUid = null, byName = null;
const subs = new Set(); // 正在显示的头像组件：照片名单变了就刷新
let ready = false;      // 这次启动已经拿到最新球员资料（本机缩略图可以用了）
let readyWaiters = [];
const settleReady = () => { const w = readyWaiters; readyWaiters = []; w.forEach((fn) => fn()); };
function whenReady() {
  if (ready) return Promise.resolve(true);
  return new Promise((res) => {
    const timer = setTimeout(() => { readyWaiters = readyWaiters.filter((f) => f !== done); res(false); }, READY_WAIT_MS);
    const done = () => { clearTimeout(timer); res(true); };
    readyWaiters.push(done);
  });
}
// 这张照片现在还公开吗（按最新的照片名单）
const isPublic = (fileID) => { if (!byUid) seed(); return !!fileID && (Object.keys(byUid).some((k) => byUid[k] === fileID) || Object.keys(byName).some((k) => byName[k] === fileID)); };

// utils/db.js 整理球员资料（buildPlayers，数据来自云端）后调用；cached 为 true 表示是本机缓存的旧资料（seed）
const refreshAll = () => subs.forEach((c) => { try { c.refresh(); } catch (e) {} });
function setPlayers(players, profiles, cached) {
  const u = {}, n = {};
  Object.keys(profiles || {}).forEach((k) => { const p = profiles[k]; if (p && p.photo) u[k] = p.photo; });
  (players || []).forEach((p) => { if (p && p.uid && !p.ambiguous && p.photo) n[p.name] = p.photo; });
  let changed = !byUid || JSON.stringify(u) !== JSON.stringify(byUid) || JSON.stringify(n) !== JSON.stringify(byName);
  byUid = u; byName = n;
  if (!cached) {
    if (L.prune(new Set(Object.keys(u).map((k) => u[k]).concat(Object.keys(n).map((k) => n[k]))))) changed = true; // 不再公开的照片：本机文件删掉（先显示着的要换掉）
    if (!ready) { ready = true; settleReady(); }
  }
  if (mine && mine.fileID && u[mine.uid] === mine.fileID) { setMine(null); return; } // 检测通过了：大家看到的就是这张
  if (changed) refreshAll();
  syncMine(); // 启动后第一次拿到球员资料时，顺便看看本人有没有照片在检测（只查一次）
}
// 首页首屏快照带来的几个人的照片（{ 用户 ID 或 n:名字: fileID }，没照片的记 ''）：第一帧画这几个头像不用读整份球员缓存；
//   读到球员资料（本机或云端）后就不再用它
let primed = null;
function prime(map) { if (!byUid) primed = map || null; }
function seed() {
  if (byUid) return;
  try { const db = require('./db'); setPlayers(db.cachedPlayersFull(), db.cachedProfiles(), true); } catch (e) { byUid = {}; byName = {}; }
  syncMine();
}

/* ---------- 本人检测中的照片（只记编号，不显示） ---------- */
let mine = null;     // { uid, name, fileID }
let synced = false, syncing = false; // synced：这次启动已经查到过结果；没查成的，下次拿到球员资料再查
// 上传后查检测结果：通过就换上新照片。先查得勤；微信也可能几分钟才出结果，后面慢查的不要去掉
const POLL_MS = [3, 8, 20, 60, 180, 600].map((s) => s * 1000);
let polls = [];
const mineFlag = () => { try { return wx.getStorageSync(MINE_KEY) || null; } catch (e) { return null; } };
const store = (v) => { try { if (v) wx.setStorageSync(MINE_KEY, v); else wx.removeStorageSync(MINE_KEY); } catch (e) {} };
function setMine(v) {
  const before = mine && mine.fileID;
  mine = v && v.fileID ? { uid: v.uid, name: v.name || '', fileID: v.fileID } : null;
  if (!mine || mine.fileID !== before) { polls.forEach(clearTimeout); polls = []; }
  if (mine && !polls.length) polls = POLL_MS.map((ms) => setTimeout(() => { if (mine) syncMine(true); }, ms));
  if (v && v.uid) store({ uid: v.uid, name: v.name || '', fileID: v.fileID || '', at: Date.now() });
  else if (!v) store(null);
  if (!mine) refreshAll(); // 出结果了（或删掉了）：头像和资料页更新
}
// 没有用户 ID 的「球友」是没同意公开展示的人的代称（积分榜等）：不按名字找，免得真有人昵称叫「球友」时全显示成 TA 的照片
const anon = (uid, name) => !uid && name === '球友';
const checking = () => !!mine; // 本人有照片在检测（资料页用来判断出没出结果）
// 本人在资料页删除照片后立即清掉内存里自己的公开照片（不等最新球员资料回来），头像马上换回首字；检测中的新照片也一起作废
function clearOwn(uid) {
  try { require('./db').dropHome(); } catch (e) {} // 首屏快照里也记着这张
  if (uid) {
    seed();
    const old = byUid[uid];
    delete byUid[uid];
    if (old) Object.keys(byName).forEach((n) => { if (byName[n] === old) delete byName[n]; });
  }
  setMine(null); // 顺带让所有头像重新取一次
}
// 启动后第一次显示头像时：本机记着有照片在检测，就查一次 myPhoto
async function syncMine(force) {
  if (!force && (synced || syncing)) return;
  const flag = mineFlag();
  if (!flag || !flag.uid || Date.now() - (flag.at || 0) > MINE_DAYS * 86400000) { synced = true; if (flag) store(null); return; }
  const had = mine;
  syncing = true;
  try {
    const r = await require('./cloud').call('myPhoto');
    synced = true;
    const cur = mineFlag();
    if (mine !== had || !cur || cur.fileID !== flag.fileID) return; // 等结果期间已经删掉 / 换了新照片：以新的为准
    applyMine(flag.uid, flag.name, r);
  } catch (e) { console.warn('[照片] 查询检测状态失败', e && e.message); }
  finally { syncing = false; }
}
// 按 myPhoto 的结果更新：还在检测就接着等；通过了马上换成新照片，没通过、删除了就不再等
function applyMine(uid, name, r) {
  if (r && r.state === 'checking' && r.pending) {
    if (!mine || mine.fileID !== r.pending) setMine({ uid, name, fileID: r.pending });
    return;
  }
  // 冷启动后第一次查就已经通过了：内存里还没有 mine，按本机记着的那张认
  const was = mine || mineFlag();
  if (was && was.fileID) {
    // 刚通过检测：先把正式照片记上（不等下一次读球员资料），免得还显示旧照片
    if (r && r.photo && r.photo === was.fileID && was.uid === uid) {
      synced = true; // 已经有结果：下面 seed 不用再查一次
      seed();
      byUid[uid] = r.photo;
      if (was.name) byName[was.name] = r.photo;
      try { require('./db').dropHome(); } catch (e) {} // 首屏快照里还是旧照片
      if (r.url) urls[r.photo] = { url: r.url, exp: Date.now() + SAFE_MS };
    }
    setMine(null);
  } else store(null);
}
// 有用户 ID 按 ID 找；只有名字时按名字找（同名的不算）
function fileOf(uid, name) {
  if (anon(uid, name)) return '';
  const pk = uid || 'n:' + name; // 没有账号的按名字记，键带 n:
  if (!byUid && primed && pk in primed) return primed[pk] || '';
  seed();
  return (uid ? byUid[uid] : byName[name]) || '';
}

/* ---------- fileID → 临时链接 ---------- */
const urls = {}; // fileID → { url, exp }
let pending = {}, timer = null;
const inFlight = new Map();
const retriedAt = new Map();

// 本机缩略图现在能不能用：这次启动已经确认过（最新球员资料到了 / 云端说还公开），或者 24 小时内确认过（先用着，后台照样问，
//   不公开了就删文件、换回首字）。以前要等这次启动确认完才用，冷启动头像总要空一两秒（2026-12-05 用户选的：先用本机照片）
const usable = (fileID) => ready || confirmed.has(fileID) || L.fresh(fileID, FRESH_MS);
function peek(fileID) {
  if (fileID && usable(fileID)) {
    const local = L.get(fileID);
    if (local) { if (!ready) checkPublic(fileID); return local; } // 先用着：这次启动还没确认的，后台问一次（warm 问过的不重复问）
  }
  const c = urls[fileID];
  return c && c.exp > Date.now() ? c.url : '';
}
// skipLocal：这次不用本机文件，直接取链接
// 本机有缩略图、但这次启动还没拿到最新球员资料时，两条路一起走，谁先确认用谁（2026-12-04 用户嫌冷启动头像空白很久）：
//   1. 问云函数「还公开吗」（checkPublic，启动时 warm 已经先问过本机存着的全部）：公开就直接用本机文件；
//   2. 等最新球员资料（要等全部战绩下完，战绩多时好几秒）：到了按它判断，不再公开的本机文件已被删掉。
//   第 1 条说不公开（或网络不通）就等第 2 条；第 2 条等超时（READY_WAIT_MS）就看第 1 条的结果
function resolve(fileID, skipLocal) {
  if (!fileID) return Promise.resolve('');
  if (!skipLocal && L.has(fileID)) {
    if (usable(fileID)) { const local = peek(fileID); if (local) return Promise.resolve(local); }
    return new Promise((res) => {
      let done = false, said = null;
      const finish = (v) => { if (!done) { done = true; res(v); } };
      const local = () => (L.has(fileID) ? L.get(fileID) : '');
      const usePublic = () => { const l = local(); if (l) finish(l); else resolve(fileID, true).then(finish); }; // 本机文件刚被删（坏了）：改用链接
      checkPublic(fileID).then((ok) => {
        said = ok;
        if (ok) usePublic(); // 云端确认还公开
      });
      whenReady().then((ok) => {
        if (ok) finish(local()); // 最新资料到了：还公开的本机文件还在
        else if (said === false) finish(''); // 等资料超时：云端也没说公开
        else if (said === null) checkPublic(fileID).then((pub) => (pub ? usePublic() : finish(''))); // 还在问：等它
      });
    });
  }
  const c = urls[fileID];
  if (c && c.exp > Date.now()) return Promise.resolve(c.url);
  if (inFlight.has(fileID)) return inFlight.get(fileID);
  const task = new Promise((res) => {
    (pending[fileID] = pending[fileID] || []).push(res);
    if (!timer) timer = setTimeout(flush, 0); // 同一时刻的请求合并成一批
  });
  inFlight.set(fileID, task);
  task.then(() => { if (inFlight.get(fileID) === task) inFlight.delete(fileID); });
  return task;
}
async function flush() {
  timer = null;
  const waiters = pending;
  pending = {};
  const ids = Object.keys(waiters);
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    let files = {}, thumbs = {};
    try {
      const r = await require('./cloud').call('photoUrls', { fileIDs: chunk });
      files = r.files || {}; thumbs = r.thumbs || {};
    } catch (e) { console.warn('[照片] 获取链接失败', e && e.message); }
    const now = Date.now();
    chunk.forEach((id) => {
      urls[id] = files[id] ? { url: files[id], exp: now + SAFE_MS } : { url: '', exp: now + FAIL_MS };
      waiters[id].forEach((fn) => fn(urls[id].url));
      if (files[id] && thumbs[id]) L.save(id, files[id], isPublic); // 只存缩略图（旧版云函数发的是原图，不存）
    });
  }
}
/* ---------- 本机缩略图：这次启动确认还公开 ---------- */
// 本机已有缩略图的照片只问「还公开吗」（photoUrls 带 check: true）：云端不换临时链接、不补做缩略图，回 { shown: { fileID: 1 } }；
// 旧版云函数不认 check，照旧回 files，有链接就算公开（顺便记下链接）。确认过的这次启动直接用本机文件
const CHECK_BATCH = 100; // 云函数一次最多认 100 个
const confirmed = new Set();
const checks = new Map(); // fileID → Promise<boolean>：这次启动问过的（含在途的），不重复问
let checkPending = {}, checkTimer = null, warmed = false;
function checkPublic(fileID) {
  if (confirmed.has(fileID)) return Promise.resolve(true);
  if (checks.has(fileID)) return checks.get(fileID);
  const task = new Promise((res) => {
    (checkPending[fileID] = checkPending[fileID] || []).push(res);
    if (!checkTimer) checkTimer = setTimeout(flushChecks, 0); // 同一时刻的合并成一批
  });
  checks.set(fileID, task);
  return task;
}
async function flushChecks() {
  checkTimer = null;
  const waiters = checkPending;
  checkPending = {};
  const ids = Object.keys(waiters);
  for (let i = 0; i < ids.length; i += CHECK_BATCH) {
    const chunk = ids.slice(i, i + CHECK_BATCH);
    let r = null;
    try { r = await require('./cloud').call('photoUrls', { fileIDs: chunk, check: true }); } catch (e) { console.warn('[照片] 确认照片失败', e && e.message); }
    const live = !!r;
    const pub = (live && (r.shown || r.files)) || {};
    let dropped = false;
    chunk.forEach((id) => {
      const ok = !!pub[id];
      if (ok) confirmed.add(id);
      // 云端说不公开了（关了公开展示、换了照片、被移除）：本机文件删掉，先显示着的头像换掉
      if (live && !ok && L.has(id)) { L.drop(id); dropped = true; }
      if (live && !r.shown && r.files && r.files[id]) urls[id] = { url: r.files[id], exp: Date.now() + SAFE_MS }; // 旧版云函数：链接也留着
      if (!live) checks.delete(id); // 没问成：下次再问
      waiters[id].forEach((fn) => fn(live && ok));
    });
    if (live) L.mark(chunk.filter((id) => pub[id]));
    if (dropped) refreshAll();
  }
}
// 启动时调用（app.js，本机 24 小时内确认过是正式成员、不是朋友圈单页模式）：本机存着的缩略图一次问完，
// 不等页面画出来、头像组件挂上才问
function warm() {
  if (warmed) return;
  warmed = true;
  L.ids().forEach(checkPublic);
}

// 显示出错（链接失效、本机文件坏了）：清掉，下次重新获取
function invalidate(fileID) {
  if (L.has(fileID)) { L.drop(fileID); return; }
  const now = Date.now();
  if (retriedAt.has(fileID) && now - retriedAt.get(fileID) < FAIL_MS) return;
  retriedAt.set(fileID, now);
  delete urls[fileID];
}

// 点开看大图：取原图链接（不存本机）；取不到返回 ''
const fullUrls = {};
const fullFlight = new Map();
function full(fileID) {
  if (!fileID) return Promise.resolve('');
  const c = fullUrls[fileID];
  if (c && c.exp > Date.now()) return Promise.resolve(c.url);
  if (fullFlight.has(fileID)) return fullFlight.get(fileID); // 先取好的（组件显示时）和点开时的合并成一次
  const task = (async () => {
    try {
      const url = ((await require('./cloud').call('photoUrls', { fileIDs: [fileID], full: true })).files || {})[fileID] || '';
      if (url) fullUrls[fileID] = { url, exp: Date.now() + SAFE_MS };
      return url;
    } catch (e) { console.warn('[照片] 获取原图失败', e && e.message); return ''; }
    finally { fullFlight.delete(fileID); }
  })();
  fullFlight.set(fileID, task);
  return task;
}

/* ---------- 上传 ---------- */
const p = (fn, o) => new Promise((ok, bad) => fn(Object.assign({}, o, { success: ok, fail: bad })));

// 选图：返回原图的本地临时路径（最多 count 张）；取消返回 []
async function choose(source, count) {
  let r;
  try {
    // 取原图：裁剪、缩放后统一压一次，避免先被压缩再放大变糊
    r = await p(wx.chooseMedia, { count, mediaType: ['image'], sourceType: [source], sizeType: ['original'], camera: 'front' });
  } catch (e) {
    const msg = (e && e.errMsg) || '';
    const no = e && e.errno;
    if (/cancel/.test(msg)) return [];
    console.error('[照片] 选图失败', no, msg);
    // 112：后台「用户隐私保护指引」没声明这项（真机才会拦，模拟器不拦）；104：用户没同意隐私保护指引
    if (no === 112 || /not declared in the privacy/i.test(msg)) throw new Error(`小程序还没有声明使用${source === 'camera' ? '摄像头' : '相册照片'}，请联系管理员在后台「用户隐私保护指引」里补上`);
    // 104：微信弹了隐私保护指引、用户没同意 → 停止这次操作（轻提示，不再弹报错）
    if (require('./privacy').isDenied(e)) { require('./privacy').stopped(); return []; }
    if (/auth den|authorize/i.test(msg)) throw new Error(source === 'camera' ? '没有使用摄像头的权限，请点右上角「…」→ 设置，打开摄像头' : '没有访问相册的权限，请在手机设置里允许微信访问照片');
    throw new Error((source === 'camera' ? '无法打开相机' : '无法打开相册') + (msg ? '（' + msg.replace(/^chooseMedia:fail\s*/, '') + '）' : ''));
  }
  return (r.tempFiles || []).map((f) => f && f.tempFilePath).filter(Boolean).slice(0, count);
}
// 裁剪一张：返回裁好的路径；取消返回 ''
async function crop(src, scale) {
  if (!wx.cropImage) return src; // 基础库低于 2.26.0 没有裁剪：缩放时居中取正方形
  try { return (await p(wx.cropImage, { src, cropScale: scale })).tempFilePath; } catch (e) {
    if (/cancel/.test((e && e.errMsg) || '')) return '';
    console.error('[照片] 裁剪失败', e && e.errMsg);
    throw new Error('裁剪失败，请重试');
  }
}
// 选一张并裁剪：返回裁好的本地临时路径；取消返回 ''
//   scale：裁剪比例，球员照片 1:1，首页轮播图 16:9
async function pick(source, scale = '1:1') {
  const [src] = await choose(source, 1);
  return src ? crop(src, scale) : '';
}
// 一次选多张，再一张一张裁：裁剪时点取消的那张跳过，裁剪失败的计入 failed，都不影响其他张
//   失败的隔一会儿再试一次：上一张的裁剪页可能还没完全退出
const CROP_RETRY_MS = 350;
async function pickMany(source, scale, count) {
  const paths = [];
  let failed = 0;
  for (const src of await choose(source, count)) {
    try {
      const x = await crop(src, scale).catch(() => new Promise((r) => setTimeout(r, CROP_RETRY_MS)).then(() => crop(src, scale)));
      if (x) paths.push(x);
    } catch (e) { failed++; }
  }
  return { paths, failed };
}

// 用页面上的 2d 画布把照片画成 w×h，导出 JPG（球员照片是 SIZE×SIZE 的正方形）
const toSquare = (canvas, src) => toSize(canvas, src, SIZE, SIZE);
async function toSize(canvas, src, w, h) {
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = canvas.createImage();
  await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('照片读取失败，请换一张')); img.src = src; });
  const k = Math.min(img.width / w, img.height / h), sw = w * k, sh = h * k; // 比例不对就居中裁
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, w, h);
  const r = await p(wx.canvasToTempFilePath, { canvas, x: 0, y: 0, width: w, height: h, destWidth: w, destHeight: h, fileType: 'jpg', quality: QUALITY });
  return r.tempFilePath;
}

// 上传到 avatars/<用户 ID>/，再交给云函数提交检测（检测通过后才对其他球友显示）
async function upload(filePath, uid) {
  const name = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fileID;
  try { fileID = (await wx.cloud.uploadFile({ cloudPath: `avatars/${uid}/${name}.jpg`, filePath })).fileID; } catch (e) {
    console.error('[照片] 上传失败', e);
    throw new Error('照片上传失败，请检查网络后重试');
  }
  const r = await require('./cloud').call('setPhoto', { fileID });
  // 服务端会把照片复制一份再检测，通过后公开的是那一份（r.pending）；旧版云函数没有就用上传的编号
  return Object.assign({}, r, { fileID: r.pending || fileID });
}

module.exports = { prime, SIZE, warm, setPlayers, fileOf, clearOwn, peek, resolve, full, invalidate, subs, pick, pickMany, toSquare, toSize, upload, setMine, checking, syncMine, applyMine };
