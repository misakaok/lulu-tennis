// 数据读写。所有集合在控制台都设为「仅管理端可读写」：小程序端不直接访问数据库，
// 而是经云函数 tennis 的数据网关（utils/gateway.js）只读；写入都走专门的云函数操作。
//   matches  比赛记录      players  球员 / 个人资料
//   draws    抽签          signups  报名
const { dedupe, tsOf, publicDraw, publicMatch } = require('./event');
const ID = require('./ident');
const OF = require('./official');
const { newestFirst } = require('./match-order');
const GW = require('./gateway');
const db = () => GW;
// 本机缓存：只有最近 24 小时内查到过本人状态才读
const cacheGet = (k, d) => {
  try {
    const ok = wx.getStorageSync('member_ok_at');
    if (!ok || Date.now() - ok > 24 * 3600 * 1000) return d;
    return wx.getStorageSync(k) || d;
  } catch (e) { return d; }
};
// 写本机缓存。单个 key 超过 1MB、或总量超过 10MB 时会写入失败：
// 这时删掉这个 key（宁可离线时不显示，也不显示一份过期很久的旧数据），并在控制台提示
const cacheSet = (k, v) => {
  try { wx.setStorageSync(k, v); return true; } catch (e) {
    console.warn('[缓存] 写入本机缓存失败，已清除这一项：', k, (e && (e.errMsg || e.message)) || e);
    try { wx.removeStorageSync(k); } catch (e2) {}
    return false;
  }
};
// 本机缓存记着「是从哪份数据整理出来的」（k#of，2026-12-08）：冷启动云端回 same（见 cache_ds）时，同一份数据、
//   同一个发布版整理出来的本机已经有了，就不再重写（战绩上千场时每次冷启动都要把几百 KB 重新序列化、写一遍）。
//   开始写先去掉标记，写成功才记上；体验版、开发版没有版本号，不记（整理代码随时在改，照旧每次重写）
const BUILD = (() => { try { const m = wx.getAccountInfoSync().miniProgram; return m.envVersion === 'release' ? m.version || '' : ''; } catch (e) { return ''; } })();
const tagOf = (hash) => (hash && BUILD ? hash + '|' + BUILD : '');
const isTagged = (k, tag) => !!tag && cacheGet(k + '#of', '') === tag;
const untag = (k) => { try { wx.removeStorageSync(k + '#of'); } catch (e) {} };
const setTag = (k, tag) => { if (tag) { try { wx.setStorageSync(k + '#of', tag); } catch (e) {} } };
// 大块缓存（球员、报名等；比赛和活动列表会超过 1MB，走下面分段的 bigSetLater）：异步写，不卡界面；只在内容变了、重新整理时才写。
// tag：来源标记（见上，不传就不动标记）；after：写好之后调用
// 连着写两次时只认最后一次：先写的失败不删后写的；先写的反而后写完时去掉来源标记，下次冷启动重写
const laterSeq = {};
function cacheSetLater(k, v, tag, after) {
  const seq = laterSeq[k] = (laterSeq[k] || 0) + 1;
  const last = () => laterSeq[k] === seq;
  if (tag !== undefined) untag(k);
  if (typeof wx.setStorage !== 'function') { if (cacheSet(k, v)) setTag(k, tag); return; }
  const drop = () => { try { wx.removeStorageSync(k); } catch (e) {} };
  try {
    wx.setStorage({
      key: k, data: v,
      success: () => { if (last()) setTag(k, tag); else if (tag) untag(k); if (after) after(); },
      fail: (e) => { console.warn('[缓存] 写入本机缓存失败，已清除这一项：', k, (e && (e.errMsg || e.message)) || e); if (last()) drop(); },
    });
  } catch (e) { drop(); }
}

// 大数组本机缓存（2026-11-29）：微信本机存储单个 key 上限 1MB、总量 10MB，全部战绩约 1400 场就会超过 1MB
// 导致整份写入失败、缓存被清掉；活动列表带着完整对阵，一百多个活动也可能超过（2026-12-28 起同样分段）。超过约 900KB 时按条目顺序拆成多段存（k@1…k@(n-1) 和头 k）：
// - 先写第 1～n-1 段，第 0 段（头）最后写，写完前不会暴露半截新数据
// - 头和各段带同一个 stamp，防正在覆盖或中途失败时读到半新半旧的数据（缺一段或 stamp 不一致就当没缓存）
// - 超过 6 段（约 5.4MB，给其他缓存留足 10MB 总量空间）或单条本身超上限就不缓存，删掉头和全部分段
// - 整份不超过上限时仍直接存数组（兼容老格式），并删掉以前留下的旧分段
const DEFAULT_CACHE_PART_BYTES = 900 * 1024;
let CACHE_PART_BYTES = DEFAULT_CACHE_PART_BYTES;
const CACHE_MAX_PARTS = 6;
const _setCachePartBytes = (n) => { CACHE_PART_BYTES = n > 0 ? n : DEFAULT_CACHE_PART_BYTES; };
// 估算字符串按 UTF-8 编码后的字节数（中文按 3 字节，不依赖 TextEncoder，兼容老版本基础库）
function utf8Bytes(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) <= 0xDFFF) { n += 4; i++; }
    else n += 3;
  }
  return n;
}
function bigDropParts(k, from) {
  for (let i = from; i < CACHE_MAX_PARTS; i++) { try { wx.removeStorageSync(k + '@' + i); } catch (e) {} }
}
function bigDropAll(k) {
  try { wx.removeStorageSync(k); } catch (e) {}
  bigDropParts(k, 1);
  untag(k);
}
let bigSeq = 0;
const bigState = {};
function bigSetLater(k, list, tag) {
  const seq = ++bigSeq;
  untag(k); // 内容要换了：先去掉来源标记，写成功才记上
  if (!Array.isArray(list)) { bigState[k] = { seq, dropped: true }; bigDropAll(k); return; }
  const limit = CACHE_PART_BYTES;
  const fullBytes = utf8Bytes(JSON.stringify(list));
  // 整份没超上限：仍按老格式直接存数组，并清理以前可能留下的分段
  if (fullBytes <= limit) {
    bigState[k] = { seq, dropped: false };
    if (typeof wx.setStorage !== 'function') {
      try { wx.setStorageSync(k, list); bigDropParts(k, 1); setTag(k, tag); } catch (e) {
        console.warn('[缓存] 写入本机缓存失败，已清除这一项：', k, (e && (e.errMsg || e.message)) || e);
        bigDropAll(k);
      }
      return;
    }
    try {
      wx.setStorage({
        key: k, data: list,
        success: () => {
          const curState = bigState[k];
          if (curState && curState.seq !== seq) { if (curState.dropped) bigDropAll(k); return; }
          bigDropParts(k, 1);
          setTag(k, tag);
        },
        fail: (e) => {
          console.warn('[缓存] 写入本机缓存失败，已清除这一项：', k, (e && (e.errMsg || e.message)) || e);
          const curState = bigState[k];
          if (!curState || curState.seq === seq || curState.dropped) bigDropAll(k);
        },
      });
    } catch (e) { bigDropAll(k); }
    return;
  }
  // 超过上限：逐条按字节数切段，含外层包装字节，保证每段 JSON 不超上限
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const headWrap = utf8Bytes(JSON.stringify({ v: 2, parts: CACHE_MAX_PARTS, stamp, list: [] }));
  const partWrap = utf8Bytes(JSON.stringify({ stamp, list: [] }));
  const chunks = [];
  let cur = [], curBytes = headWrap;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const itemBytes = utf8Bytes(JSON.stringify(item));
    const addBytes = cur.length ? itemBytes + 1 : itemBytes;
    if (curBytes + addBytes > limit) {
      if (!cur.length) { bigState[k] = { seq, dropped: true }; bigDropAll(k); return; } // 单条本身超上限：放弃缓存
      chunks.push(cur);
      if (chunks.length >= CACHE_MAX_PARTS || partWrap + itemBytes > limit) {
        bigState[k] = { seq, dropped: true }; bigDropAll(k); return; // 超过 6 段或单条超上限：不缓存
      }
      cur = [item];
      curBytes = partWrap + itemBytes;
    } else {
      cur.push(item);
      curBytes += addBytes;
    }
  }
  if (cur.length) chunks.push(cur);
  if (chunks.length > CACHE_MAX_PARTS) { bigState[k] = { seq, dropped: true }; bigDropAll(k); return; }
  bigState[k] = { seq, dropped: false };
  const headData = { v: 2, parts: chunks.length, stamp, list: chunks[0] };
  if (typeof wx.setStorage !== 'function') {
    try {
      for (let i = 1; i < chunks.length; i++) wx.setStorageSync(k + '@' + i, { stamp, list: chunks[i] });
      wx.setStorageSync(k, headData); // 头最后写
      bigDropParts(k, chunks.length);
      setTag(k, tag);
    } catch (e) {
      console.warn('[缓存] 写入本机缓存失败，已清除这一项：', k, (e && (e.errMsg || e.message)) || e);
      bigDropAll(k);
    }
    return;
  }
  let failed = false, left = chunks.length - 1;
  const superseded = () => bigState[k] && bigState[k].seq !== seq;
  const onFail = (key, e) => {
    if (!failed) {
      failed = true;
      console.warn('[缓存] 写入本机缓存失败，已清除这一项：', key, (e && (e.errMsg || e.message)) || e);
    }
    if (!superseded() || bigState[k].dropped) bigDropAll(k);
  };
  const writeHead = () => {
    if (superseded()) { if (bigState[k].dropped) bigDropAll(k); return; }
    if (failed) { bigDropAll(k); return; }
    try {
      wx.setStorage({
        key: k, data: headData,
        success: () => {
          if (superseded()) { if (bigState[k].dropped) bigDropAll(k); return; }
          if (failed) { bigDropAll(k); return; }
          bigDropParts(k, chunks.length);
          setTag(k, tag);
        },
        fail: (e) => onFail(k, e),
      });
    } catch (e) { onFail(k, e); }
  };
  // 先写第 1～n-1 段，全部成功后再写第 0 段（头）
  for (let i = 1; i < chunks.length; i++) {
    const pk = k + '@' + i, pd = { stamp, list: chunks[i] };
    try {
      wx.setStorage({
        key: pk, data: pd,
        success: () => {
          if (superseded()) { if (bigState[k].dropped) bigDropAll(k); return; }
          if (failed) { bigDropAll(k); return; }
          if (--left === 0) writeHead();
        },
        fail: (e) => onFail(pk, e),
      });
    } catch (e) { onFail(pk, e); break; }
  }
}
function bigGet(k, d) {
  const head = cacheGet(k, null);
  if (!head) return d;
  if (Array.isArray(head)) return head; // 老格式：直接存数组
  if (typeof head !== 'object' || head.v !== 2 || !head.stamp || !Array.isArray(head.list)) return d;
  const parts = head.parts;
  if (!Number.isInteger(parts) || parts < 2 || parts > CACHE_MAX_PARTS) return d;
  const out = head.list.slice();
  for (let i = 1; i < parts; i++) {
    const seg = cacheGet(k + '@' + i, null);
    if (!seg || typeof seg !== 'object' || seg.stamp !== head.stamp || !Array.isArray(seg.list)) return d;
    for (let j = 0; j < seg.list.length; j++) out.push(seg.list[j]);
  }
  return out;
}

// 循环分页取全部。每页 100 条（数据网关单次上限），每页都是一次云函数调用，页越大调用次数越少
// 不先查总数：读到不满一页就是最后一页（不到 100 条的集合只要 1 次调用）
// 结果按「集合 + 条件 + 排序」在内存里缓存 60 秒，并合并同时发起的相同请求（见 utils/memo.js）
const PAGE = 100;
const memo = require('./memo');
const keyOf = (name, orders, where) => JSON.stringify([name, orders || [], where || null]);
function fetchAll(name, orders, where) {
  return memo.get(keyOf(name, orders, where), name, () => fetchAllRaw(name, orders, where));
}
async function fetchAllRaw(name, orders, where) {
  const base = where ? db().collection(name).where(where) : db().collection(name);
  let all = [];
  for (let skip = 0; ; skip += PAGE) {
    let q = base;
    (orders || []).forEach(([field, dir]) => { q = q.orderBy(field, dir); });
    const res = await q.skip(skip).limit(PAGE).get();
    all = all.concat(res.data);
    if (res.data.length < PAGE) break;
  }
  return all;
}

// 当前用户 ID：云函数从微信登录态拿到的 openid（不能伪造），缓存在本机
let openidTask = null;
function myOpenid() {
  const cached = cacheGet('my_openid', '');
  if (cached) return Promise.resolve(cached);
  if (!openidTask) openidTask = require('./member').status().then((r) => r.uid).finally(() => { openidTask = null; });
  return openidTask;
}
// 同步版：本机记着的用户 ID（24 小时内确认过身份才有），只用来先画页面，权限一律由云端判断
const cachedOpenid = () => cacheGet('my_openid', '');

/* ---------- 比赛 ---------- */
// 活动里同一场改过比分时，旧记录不再计入战绩和水平分
// 名字按用户 ID 换成当前昵称（改昵称后历史记录跟着本人走），见 utils/ident.js
// 正式战绩的比分快照（verified 集合：仅管理端可读写，经网关读取，只有云函数能写）
async function fetchVerified() {
  const list = await fetchAll('verified', []);
  const map = {};
  list.forEach((v) => { if (v._id !== OF.META_ID) map[v._id] = v; });
  return map;
}
async function getVerified(id) {
  try { return (await db().collection('verified').doc(id).get()).data || null; } catch (e) { return null; }
}

// 一次取齐比赛（已标好 official / pending）和球员资料：云函数 dataset，1 次调用（战绩多了分几段并行取）。
// 段数太多（tooLarge）或云函数还是旧版本（未知操作）时返回 null，调用方改用分页读取。
// 带上次拿到的内容指纹（have）：内容没变时云函数只回 same，不用再下载和解析一遍；冷启动内存里没有，用本机存的那份（cache_ds）。
// 返回的是原始结果（不复制），只在本文件里用，不能修改
const DS_COLLS = ['matches', 'players', 'verified'];
const ORD_MATCHES = [['date', 'desc'], ['createdAt', 'desc']];
const ORD_PLAYERS = [['createdAt', 'asc']];
// 只有云函数是旧版本（未知操作）才退回分页读取（数据太大 tooLarge 在 datasetRaw 里直接返回 null）；
// 网络异常照常报错，不能悄悄改成分页再读一遍
const datasetFallback = (e) => { if (/未知操作/.test((e && e.message) || '')) return null; throw e; };
let lastDs = null; // 上一次取到的数据集（内存里）：{ hash, matches, players }
// 本机也存一份原始数据集和它的指纹（cache_ds，2026-12-08）：冷启动内存里没有指纹，原来每次都整包下载（1,500 场约 500KB，
//   3,000 多场要分两段取）。现在带上本机这份的指纹，内容没变云端只回 same，直接用本机这份：和整包下载拿到的一模一样
//   （云端照旧每次全量读库、算指纹，授权和照片不会旧），整理出来的结果也一样。内容和是谁取的无关（见云函数 dataset），不按账号分。
//   按云端分段原样存（每段不超过云端单次上限 900KB，本机单个 key 上限 1MB）：cache_ds@0 带球员，各段带同一个 stamp；
//   头 cache_ds（指纹、段数、stamp）开始写之前先删、各段都写好了才写，写到一半中断不会被当成完整的。
//   缺段、stamp 不符、超过 24 小时没确认身份（cacheGet）都当没有：不带指纹，整包下载。超过 DS_MAX_PARTS 段不存（给其他缓存留空间）
const DS_KEY = 'cache_ds';
const DS_MAX_PARTS = 4;
let dsSeq = 0;
function dsHead() {
  const h = cacheGet(DS_KEY, null);
  return h && h.v === 1 && typeof h.hash === 'string' && h.hash && typeof h.stamp === 'string' && Number.isInteger(h.parts) && h.parts >= 1 && h.parts <= DS_MAX_PARTS ? h : null;
}
function dsLoad(head) {
  const matches = [];
  let players = null;
  for (let i = 0; i < head.parts; i++) {
    const seg = cacheGet(DS_KEY + '@' + i, null);
    if (!seg || seg.stamp !== head.stamp || !Array.isArray(seg.matches) || (i === 0 && !Array.isArray(seg.players))) return null;
    if (i === 0) players = seg.players;
    for (let j = 0; j < seg.matches.length; j++) matches.push(seg.matches[j]);
  }
  return { hash: head.hash, matches, players };
}
function dsDrop() {
  dsSeq++; // 还在写的那份作废，不然写完又把头记上
  try { wx.removeStorageSync(DS_KEY); } catch (e) {}
  for (let i = 0; i < DS_MAX_PARTS; i++) { try { wx.removeStorageSync(DS_KEY + '@' + i); } catch (e) {} }
}
// 整包下载完存一份（chunks：云端各段的比赛，顺序和整份一样）
function dsSave(hash, chunks, players) {
  const seq = ++dsSeq;
  if (!hash || !chunks.length || chunks.length > DS_MAX_PARTS || typeof wx.setStorage !== 'function') { dsDrop(); return; }
  try { wx.removeStorageSync(DS_KEY); } catch (e) {} // 先删头
  const n = chunks.length;
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let left = n, failed = false;
  const onFail = (e) => {
    if (failed) return;
    failed = true;
    console.warn('[缓存] 写入本机数据集失败，已清除：', (e && (e.errMsg || e.message)) || e);
    if (seq === dsSeq) dsDrop();
  };
  chunks.forEach((list, i) => {
    try {
      wx.setStorage({
        key: DS_KEY + '@' + i, data: i ? { stamp, matches: list } : { stamp, matches: list, players },
        success: () => {
          if (seq !== dsSeq) return; // 又有更新的一份在写：交给它（stamp 不同，混在一起也认不成完整的）
          if (failed || --left > 0) return;
          try {
            wx.setStorageSync(DS_KEY, { v: 1, hash, parts: n, stamp }); // 各段都写好了才写头
            for (let j = n; j < DS_MAX_PARTS; j++) wx.removeStorageSync(DS_KEY + '@' + j); // 以前多出来的段
          } catch (e) { dsDrop(); }
        },
        fail: onFail,
      });
    } catch (e) { onFail(e); }
  });
}
// 战绩多了会分段下发（chunked，2026-11-29）：先取第 0 段（带球员），有几段就并行取其余的，按顺序拼回整份；
// 取的期间有人录分、指纹变了（changed）就整体重取，重取 DS_RETRY 次还不行就退回分页读取
const DS_RETRY = 2;
async function datasetOnce(call) {
  const disk = lastDs ? null : dsHead(); // 冷启动：内存里没有上一次的，用本机存的那份的指纹
  const have = lastDs ? lastDs.hash : disk ? disk.hash : '';
  const r = await call('dataset', Object.assign({ chunked: true }, have ? { have } : {}));
  if (r.tooLarge) return { tooLarge: true };
  if (r.same) {
    if (have && r.hash === have) {
      if (lastDs && lastDs.hash === have) return { ds: lastDs };
      const ds = disk ? dsLoad(disk) : null;
      if (ds) return { ds };
      dsDrop(); // 本机那份读不全了：去掉，整包重取
    }
    return { changed: true };
  }
  const parts = r.parts > 1 ? r.parts : 1;
  const chunks = [r.matches || []];
  if (parts > 1) {
    const rest = await Promise.all(Array.from({ length: parts - 1 }, (_, i) => call('dataset', { chunked: true, part: i + 1, hash: r.hash })));
    if (rest.some((x) => x.tooLarge)) return { tooLarge: true };
    if (rest.some((x) => x.changed || x.hash !== r.hash || x.part !== rest.indexOf(x) + 1)) return { changed: true };
    rest.forEach((x) => chunks.push(x.matches || []));
  }
  const matches = chunks.length > 1 ? chunks[0].concat(...chunks.slice(1)) : chunks[0];
  return { ds: { hash: r.hash || '', matches, players: r.players || [] }, chunks };
}
function datasetRaw() {
  return memo.raw('dataset', DS_COLLS, async () => {
    const call = require('./cloud').call;
    try {
      for (let i = 0; i <= DS_RETRY; i++) {
        const since = memo.epoch(DS_COLLS);
        const got = await datasetOnce(call);
        if (got.ds && since !== memo.epoch(DS_COLLS)) return got.ds; // 读的过程中写过东西：可能是旧的，只给这次用，不留下
        if (got.tooLarge) { lastDs = null; dsDrop(); return null; }
        if (got.changed) continue;
        lastDs = got.ds.hash ? got.ds : null;
        if (got.chunks) dsSave(got.ds.hash, got.chunks, got.ds.players); // 整包下载的：存一份，下次冷启动带它的指纹
        return got.ds;
      }
      lastDs = null;
      return null; // 一直在变（有人连着录分）：这次改回分页读取
    } catch (e) {
      if (/未知操作/.test((e && e.message) || '')) return null;
      throw e;
    }
  });
}

// 整理后的结果（正式战绩、战绩列表、球员列表）也放进内存缓存：缓存期内不重新整理、不重写本机存储。
// 数据集内容没变（指纹相同）时，过了缓存期也直接沿用上一次整理好的结果。
// 这些结果的有效期跟着原始数据走（见 utils/memo.js 的 deps）。
const DEP_KEYS = ['dataset', keyOf('matches', ORD_MATCHES), keyOf('players', ORD_PLAYERS), keyOf('verified', [])];
const kept = {}; // 名称 → { hash, value }
const latest = {}; // 名称 → 这次启动最近一次整理好的结果（共享版，只读）：先画页面用（见 firstMatchesOrNull）
function derived(name, load, compute, noCopy) {
  return memo[noCopy ? 'raw' : 'get']('d:' + name, DS_COLLS, async () => {
    const since = memo.epoch(DS_COLLS);
    const src = await load();
    const old = since !== memo.epoch(DS_COLLS); // 读的过程中写过东西（录分、删照片…）：这份可能是旧的，只给这次用，不写进 kept / latest / 本机
    const k = kept[name];
    if (src.hash && k && k.hash === src.hash) { if (!old) latest[name] = k.value; return k.value; }
    const value = compute(src, old);
    if (old) return value;
    kept[name] = src.hash ? { hash: src.hash, value } : null;
    latest[name] = value;
    return value;
  }, DEP_KEYS);
}
// 读全部比赛记录并标出状态：official 正式 / pending 日常比赛待对手确认 / invalid 不认可（见 utils/official.js）
async function loadMatches() {
  const ds = await datasetRaw().catch(datasetFallback);
  if (ds) return { hash: ds.hash, tagged: ds.matches, players: await playersBuilt() };
  const [raw, players, verified] = await Promise.all([
    fetchAll('matches', ORD_MATCHES),
    playersBuilt().catch(() => cachedPlayersFull()),
    fetchVerified().catch((e) => { console.error('读取 verified 集合失败，请确认已创建', e); return null; }),
  ]);
  // verified 集合还没建：先按旧规则全部计入，避免历史战绩突然消失（集合配置见 docs/项目进度.md）
  const tagged = raw.map((m) => Object.assign({}, m, { status: verified ? OF.statusOf(m, verified) : 'official' }));
  return { hash: '', tagged, players };
}

// 比赛记录整理一次，同时得到两份列表（同一批对象）：
//   official 正式战绩：战绩统计、排名、水平分、签表晋级都只用这些
//   all      战绩列表用：正式战绩 + 待对手确认的日常比赛（标 pending，不计入任何统计），按日期从新到旧
// 本机只缓存 all 一份（cachedMatches 从里面去掉待确认的），内容变了才异步写
const matchLists = () => derived('matches', loadMatches, ({ hash, tagged, players }, old) => {
  const official = newestFirst(ID.normalizeMatches(dedupe(tagged.filter((m) => m.status === 'official')).map(publicMatch), players)); // 也排好：近 5 场这类直接取前几条
  const pending = ID.normalizeMatches(tagged.filter((m) => m.status === 'pending').map(publicMatch), players);
  const all = newestFirst(official.concat(pending));
  const tag = tagOf(hash);
  if (!old && !isTagged('cache_matches_all', tag)) bigSetLater('cache_matches_all', all, tag); // 同一份数据、同一个发布版整理过的本机已经有了：不重写
  try { wx.removeStorageSync('cache_matches'); } catch (e) {} // 以前单独存的正式战绩（和 all 重复）
  return { official, all };
}, true);
// 复制一份给调用方（可以随便改）
const fetchMatches = () => matchLists().then((r) => memo.clone(r.official));
// 共享的原始结果（不复制）：只读的页面用，不能修改。数据没变时返回的是同一个数组，
// 页面可以直接比较引用（===）判断要不要重算，不用把全部数据序列化一遍
const matchesShared = () => matchLists().then((r) => r.official);
const matchesAllShared = () => matchLists().then((r) => r.all);
const cachedMatchesAll = () => bigGet('cache_matches_all', []).map(publicMatch);
const cachedMatches = () => bigGet('cache_matches_all', []).filter((m) => m.status !== 'pending').map(publicMatch);
// 同上，但本机还没有缓存（第一次打开、24 小时没确认过身份）时返回 null：用来区分「确实没有比赛」和「还不知道」
const cachedMatchesOrNull = () => { const a = bigGet('cache_matches_all', null); return a ? a.filter((m) => m.status !== 'pending').map(publicMatch) : null; };
// 先画页面用（同步，2026-12-08 提速）：这次启动已经从云端读到过，就直接用内存里那份共享数据（只读，不能修改）——
//   和本机缓存一样新或更新（本机缓存就是从它写的），不用再读一遍本机存储、整理全部战绩（战绩多了上 MB，安卓上要几十毫秒）；
//   云端回来内容没变时是同一个数组，页面比较引用就不再重算、不再重画（水平分、统计、亮点都按数组引用缓存）。
//   这次启动还没读到过才读本机缓存（cached*，复制版）
const firstMatchesOrNull = () => (latest.matches ? latest.matches.official : cachedMatchesOrNull());
// 这次启动已经从云端读到过的比赛和球员（共享版，只读）；还没读到过返回 null（页面改读本机缓存）
const sharedNow = () => (latest.matches && latest.players ? { official: latest.matches.official, all: latest.matches.all, players: latest.players } : null);

/* ---------- 球员 / 个人资料 ---------- */
// 球员列表：本人设置的资料（self: true）带用户 ID（uid = _openid）。
// 同名只显示一条；如果有两个账号用了同一个昵称，这个名字不绑定任何 ID（ambiguous），避免冒用。
async function playerDocs() {
  const ds = await datasetRaw().catch(datasetFallback);
  return { hash: ds ? ds.hash : '', docs: ds ? ds.players : await fetchAll('players', ORD_PLAYERS) };
}
const fetchPlayersFull = () => derived('players', playerDocs, (src, old) => buildPlayers(src.docs, src.hash, old));
const playersBuilt = () => derived('players', playerDocs, (src, old) => buildPlayers(src.docs, src.hash, old), true); // 不复制，不能修改
const playersShared = playersBuilt; // 只读的页面用：数据没变时是同一个数组（同 matchesShared）
// 按用户 ID 的本人资料（和 cachedProfiles 同样内容）：跟着 buildPlayers 的结果走，不用再读本机存储
const profilesByList = new WeakMap();
const profilesOf = (players) => profilesByList.get(players) || cachedProfiles();
function buildPlayers(list, hash, old) { // old：可能是旧数据（见 derived），不写本机、不更新头像
  const tag = tagOf(hash); // 本机缓存的来源标记：同一份数据、同一个发布版整理过的不重写（见 cacheSetLater）
  // 按用户 ID 的本人资料（每个账号取最早那条）：球员主页按 ID 找人，不受同名影响
  const byUid = {};
  list.forEach((p) => {
    if (!p.self || !p._openid || !p.name || byUid[p._openid]) return;
    byUid[p._openid] = { uid: p._openid, name: p.name, gender: p.gender || '', photo: p.photo || '', level: typeof p.level === 'number' ? p.level : null, formerNames: p.formerNames || [], shown: p.shown === true, shownVer: p.shown === true ? (p.shownVer || 1) : 0 };
  });
  if (!old && !isTagged('cache_profiles', tag)) cacheSetLater('cache_profiles', byUid, tag);
  const map = {}, order = [];
  list.forEach((p) => {
    if (!p.name) return;
    const cur = map[p.name];
    const item = {
      name: p.name, level: typeof p.level === 'number' ? p.level : null, gender: p.gender || '',
      self: !!p.self, uid: p.self ? p._openid || '' : '', formerNames: p.self ? p.formerNames || [] : [], photo: p.self ? p.photo || '' : '',
      shown: !!p.self && p.shown === true, // 本人同意公开展示（排行榜只显示这些人）
    };
    if (typeof p.startLevel === 'number') item.startLevel = p.startLevel; // 首次参赛后锁定的水平分起点快照
    if (p.self && p.left === true) item.left = true; // 已不是正式成员：选人的地方不列出（历史照常显示）
    if (!cur) { map[p.name] = item; order.push(p.name); }
    else if (item.self && cur.self && item.uid !== cur.uid) { cur.uid = ''; cur.ambiguous = true; }
    else if (item.self && !cur.self) map[p.name] = item;
  });
  const arr = order.map((n) => map[n]);
  if (!old && !isTagged('cache_players_full', tag)) cacheSetLater('cache_players_full', arr, tag);
  profilesByList.set(arr, byUid);
  if (!old) require('./photo').setPlayers(arr, byUid); // 头像组件按用户 ID / 名字找照片
  return arr;
}
const cachedPlayersFull = () => cacheGet('cache_players_full', []);
const cachedProfiles = () => cacheGet('cache_profiles', {});

// 我的资料记录（正常只有一条；万一因为网络重试多出几条，取最早的那条）
async function myProfileDocs() {
  const me = await myOpenid();
  const res = await db().collection('players').where({ _openid: me, self: true }).get();
  return res.data.sort((a, b) => tsOf(a) - tsOf(b));
}

let mySeq = 0; // 只让最后一次读的写进本机：改完资料后，改之前发出的读取晚到了也不盖回旧的
async function getMyProfile() {
  const seq = ++mySeq;
  const p = (await myProfileDocs())[0] || null;
  if (seq === mySeq) cacheSet('my_profile', p || '');
  return p;
}
const cachedProfile = () => cacheGet('my_profile', null) || null;

// 保存个人资料：经云函数 saveProfile（服务端检查昵称不和别人重复）。
// 照片另走 utils/photo.js → 云函数 setPhoto（要过图片检测）；以前传过的旧照片 avatar（没经过检测、不再显示）原样带回去，不清掉数据库里的旧值
// shown：公开展示授权（第一次设置资料必须为 true；不传就不改）；freeAt：常打时间（没改过就不传）
async function saveMyProfile({ name, avatar, level, gender, shown, freeAt }) {
  dropHome(); // 首屏快照里有本人的昵称和照片
  // shownVer：同意时用户看到的是第几版授权说明（资料页、弹窗用的都是 utils/consent.js 的最新说明）
  const r = await require('./cloud').call('saveProfile', { name, avatar: /^cloud:\/\//.test(avatar || '') ? avatar : '', level, gender, shown, shownVer: shown === true ? require('./consent').VER : undefined, freeAt });
  if (!r.profile) return getMyProfile();
  mySeq++; // 保存之前发出的读取不再写进本机
  cacheSet('my_profile', r.profile); // 云端回的就是存好的资料，不用再读一次
  return r.profile;
}
// 公开展示授权：开启 / 关闭（启动时的授权弹窗、资料页上传照片前）
async function setShown(on) {
  dropHome();
  const r = await require('./cloud').call('setShown', { on: !!on, ver: require('./consent').VER });
  mySeq++; // 开关之前发出的读取不再写进本机
  const p = cachedProfile();
  if (p) cacheSet('my_profile', Object.assign({}, p, { shown: r.shown, shownVer: r.shownVer !== undefined ? r.shownVer : (r.shown ? (p.shownVer || 1) : 0) }));
  return r.shown;
}

/* ---------- 抽签 ---------- */
// 活动列表：原始记录 60 秒内存缓存（fetchAll）；过期重新读到的内容没变，就沿用上一次整理好的同一个数组，也不重写本机缓存
const ORD_DRAWS = [['createdAt', 'desc']];
let drawsKept = null; // { sig, value }
const drawsShared = () => memo.raw('d:draws', 'draws', async () => {
  const since = memo.epoch('draws');
  const raw = await memo.raw(keyOf('draws', ORD_DRAWS), 'draws', () => fetchAllRaw('draws', ORD_DRAWS));
  const sig = JSON.stringify(raw);
  if (drawsKept && drawsKept.sig === sig) return drawsKept.value;
  const value = raw.map(publicDraw);
  if (since !== memo.epoch('draws')) return value; // 读的过程中写过东西：可能是旧的，不留下
  drawsKept = { sig, value };
  bigSetLater('cache_draws', value);
  return value;
}, [keyOf('draws', ORD_DRAWS)]);
const cachedDraws = () => bigGet('cache_draws', []).map(publicDraw);
const firstDraws = () => (drawsKept ? withoutRemoved(drawsKept.value) : cachedDraws()); // 先画页面用：同 firstMatchesOrNull（刚删除的去掉）

// 活动首页的首屏快照：第 1 页那几张卡片算好的样子，只有几 KB。冷启动第一帧只读它，不读全部活动和战绩（12-29 冷启动提速）。
//   只认同一账号、同一发布版、24 小时内存的；这次启动已经从云端读到过数据就不用它（内存里的更新）。
//   内容由 pages/draw 定；改了卡片字段把 HOME_VER 加一（开发版、体验版没有版本号，靠它区分）
const HOME_KEY = 'cache_draw_home';
const HOME_VER = 1;
const HOME_MS = 24 * 3600 * 1000;
const HOME_RENEW_MS = 3600 * 1000; // 内容没变也隔一小时重存一次，续上时间
let homeKept = { json: '', at: 0 };
let homeGen = 0, homeNow = null; // 存一次、作废一次都加一；现在该存着的那份（作废了是 null）
function cachedHome() {
  if (drawsKept || latest.matches) return null;
  const c = cacheGet(HOME_KEY, null);
  if (!c || c.v !== HOME_VER || c.build !== BUILD || !c.uid || c.uid !== cachedOpenid() || !(Date.now() - c.at <= HOME_MS)) return null;
  return c.home && Array.isArray(c.home.list) ? c.home : null;
}
function keepHome(uid, home) {
  if (!uid) return;
  const json = JSON.stringify([uid, home]), at = Date.now();
  if (json === homeKept.json && at - homeKept.at < HOME_RENEW_MS) return;
  homeKept = { json, at };
  homeGen++;
  homeNow = { v: HOME_VER, build: BUILD, uid, at, home };
  writeHome();
}
// 异步写完时已经不是最新的了（期间作废过，或又存了新的一份）：按现在该有的样子再写一次 / 删掉，不管几次写盘谁先完成
function writeHome() {
  const gen = homeGen;
  cacheSetLater(HOME_KEY, homeNow, undefined, () => {
    if (gen === homeGen) return;
    if (homeNow) writeHome(); else dropHome();
  });
}
function dropHome() {
  homeGen++;
  homeNow = null;
  homeKept = { json: '', at: 0 };
  try { wx.removeStorageSync(HOME_KEY); } catch (e) {}
}

async function getMatch(id) {
  try { return publicMatch((await db().collection('matches').doc(id).get()).data) || null; } catch (e) { return null; }
}
async function getDraw(id) { return publicDraw((await db().collection('draws').doc(id).get()).data); }
// 活动详情页一次取齐：活动、报名名单、我的资料、退赛申请（云函数 drawDetail，1 次调用）。
// 云函数还是旧版本（未知操作）时返回 null，页面改用原来的分开读取
// 点活动卡片时先发出去（利用页面切换动画的时间），活动详情 load 第一次读取时接过这个请求，不再另发。
// 只接一次（之后的刷新、下拉照常发新请求）；期间有过写操作 / 清缓存（epoch 变了）或超过 PREFETCH_MS 没被接走的不用
const PREFETCH_MS = 10 * 1000;
const prefetched = {};
function prefetchDrawDetail(id) {
  if (!id) return;
  const cur = prefetched[id];
  if (cur && cur.epoch === memo.epoch() && Date.now() - cur.at < PREFETCH_MS) return; // 双击卡片：已经在读，不再发一次
  const task = fetchDrawDetailNow(id);
  task.catch(() => {}); // 失败不提示：详情页接过来时自己处理
  prefetched[id] = { epoch: memo.epoch(), at: Date.now(), task };
}
function fetchDrawDetail(id) {
  const p = prefetched[id];
  delete prefetched[id];
  if (p && p.epoch === memo.epoch() && Date.now() - p.at < PREFETCH_MS) return p.task;
  return fetchDrawDetailNow(id);
}
// 比赛详情的 matchState（detail：比赛记录、状态、确认情况、修改记录）：和活动详情一样，点比赛卡片时先发出去，
// 比赛详情 load 第一次读取接过来（只接一次；期间有写操作 / 清缓存或超过 PREFETCH_MS 的不用；连点两次只发一次）
const msPrefetched = {};
const matchStateNow = (id) => require('./cloud').call('matchState', { matchId: id, detail: true });
function prefetchMatchState(id) {
  if (!id) return;
  const cur = msPrefetched[id];
  if (cur && cur.epoch === memo.epoch() && Date.now() - cur.at < PREFETCH_MS) return;
  const task = matchStateNow(id);
  task.catch(() => {}); // 失败不提示：详情页接过来时自己处理
  msPrefetched[id] = { epoch: memo.epoch(), at: Date.now(), task };
}
function fetchMatchState(id) {
  const p = msPrefetched[id];
  delete msPrefetched[id];
  if (p && p.epoch === memo.epoch() && Date.now() - p.at < PREFETCH_MS) return p.task;
  return matchStateNow(id);
}
async function fetchDrawDetailNow(id) {
  let r;
  const since = memo.epoch();
  try { r = await require('./cloud').call('drawDetail', { drawId: id }); } catch (e) {
    if (/未知操作/.test((e && e.message) || '')) return null;
    throw e;
  }
  if (since === memo.epoch()) cacheSet('my_profile', r.profile || ''); // 期间有过写操作（如刚改完资料）：不让旧结果盖掉本机资料
  r.draw = publicDraw(r.draw);
  // 录分页先用它画出来（只在内存、60 秒，任何写操作、下拉刷新都作废）；读的过程中有过写操作的不放，免得旧结果盖掉
  if (memo.put(detailKey(id), memo.ANY, r, since)) keepSignups(id, r.signups);
  return memo.clone(r);
}
// 最近打开过的活动的报名名单（本机缓存）：再打开活动详情时先显示上次的名单和人数，
// 云端读完再更正；报名 / 取消这些按钮仍要等云端读完（ready）。最多记 SIGNUPS_KEEP 个活动
const SIGNUPS_KEY = 'cache_draw_signups', SIGNUPS_KEEP = 10;
function keepSignups(id, list) {
  if (!id || !Array.isArray(list)) return;
  const all = Object.assign({}, cacheGet(SIGNUPS_KEY, {}));
  const n = Object.keys(all).reduce((m, k) => Math.max(m, (all[k] && all[k].n) || 0), 0) + 1; // 先后顺序（同一毫秒也分得清）
  all[id] = { n, list };
  const ids = Object.keys(all).sort((a, b) => ((all[b] && all[b].n) || 0) - ((all[a] && all[a].n) || 0));
  ids.slice(SIGNUPS_KEEP).forEach((k) => delete all[k]);
  cacheSetLater(SIGNUPS_KEY, all);
}
function cachedDrawSignups(id) {
  const x = cacheGet(SIGNUPS_KEY, {})[id];
  return x && Array.isArray(x.list) ? x.list : null;
}
const detailKey = (id) => 'drawDetail:' + id;
// 活动详情最近一次读到的结果（复制版）：从活动详情点进录分页时先用它显示，云端读完再更正；没有 / 过期返回 null
// 同步取这次启动 60 秒内从云端读到的球员和正式战绩（只在内存，不复制，不能修改）：两样都在才返回，否则 null。
// 对阵长图从活动详情点进来时用它直接按最新授权画（pkg-tools/draw-poster）
function peekShared() {
  const players = memo.peek('d:players'), lists = memo.peek('d:matches');
  return players && lists ? { players, matches: lists.official } : null;
}
function peekDrawDetail(id) {
  const v = memo.peek(detailKey(id));
  return v ? memo.clone(v) : null;
}

// 活动的写入都经云函数（服务端逐个字段校验；只有发起人能改）
const cloudCall = (action, data) => require('./cloud').call(action, data);
// 新建活动：只有设置 → 开放报名；带 entrants / lines / groups → 直接生成签表。返回活动 ID
// 返回 { id, placeDropped }：placeDropped = 地点名称没通过内容检测，只保存了地图位置
async function addDraw(data) { const r = await cloudCall('createDraw', { draw: data }); return { id: r.id, placeDropped: !!r.placeDropped }; }
// 报名截止后生成签表（已经录分或登记过退赛的不能重新生成）
async function generateDraw(id, data, manual) {
  const payload = { drawId: id, draw: data };
  if (manual) payload.manual = true;
  await cloudCall('generateDraw', payload);
}
async function updateDrawSettings(id, settings, settingsVersion) { await cloudCall('updateDrawSettings', { drawId: id, settings, settingsVersion }); }
// 编辑活动信息：手动名称、日期、开始时间、场地编号、定位；公开文字先经云端检测
async function updateDrawInfo(id, info) { const r = await cloudCall('updateDrawInfo', { drawId: id, info }); return { placeDropped: !!(r && r.placeDropped) }; }
// 删除活动（软删除：活动不再显示，已录比分不再计入战绩，撤回后恢复）。管理员删除别人的活动要带原因
// 删除成功后记下来：返回活动列表时先把它从手上的列表里去掉，不用等重新读取（云端也不会再返回它）
const removedDraws = {};
let lastRemoved = null; // 最近一次删除：{ id, title, at }，活动首页据此显示「撤回」
async function removeDraw(id, reason, title) {
  await cloudCall('removeDraw', { drawId: id, reason: reason || '' });
  removedDraws[id] = 1;
  lastRemoved = { id, title: title || '', at: Date.now() };
  bigSetLater('cache_draws', cachedDraws().filter((d) => d._id !== id));
  if (drawsKept) drawsKept = { sig: '', value: withoutRemoved(drawsKept.value) }; // 本机那份已经去掉它：撤回后重新读到一样的内容也要再写一次
  dropHome();
}
// 刚删除的活动（UNDO_MS 内、还没撤回 / 关掉）：活动首页顶部显示「已删除 · 撤回」
const UNDO_MS = 5 * 60 * 1000;
function recentRemoved() {
  if (lastRemoved && Date.now() - lastRemoved.at > UNDO_MS) lastRemoved = null;
  return lastRemoved;
}
function dismissRemoved() { lastRemoved = null; }
// 置顶 / 取消置顶（管理员）
async function pinDraw(id, pinned) { await cloudCall('pinDraw', { drawId: id, pinned: !!pinned }); }
// 小组赛＋淘汰赛已出对阵：淘汰赛空位轮空 / 由最佳第 N 名补上（管理员，淘汰赛还没录分时）
async function setFillByes(id, on) { await cloudCall('setFillByes', { drawId: id, on: !!on }); }
// 提前结束 / 恢复活动（发起人或管理员）
async function closeDraw(id, closed, reason) { return cloudCall('closeDraw', { drawId: id, closed: !!closed, reason: reason || '' }); }
// 撤回删除：成功后不再从列表里去掉它，重新读取就能看到
async function restoreDraw(id) {
  await cloudCall('restoreDraw', { drawId: id });
  delete removedDraws[id];
  if (lastRemoved && lastRemoved.id === id) lastRemoved = null;
}
// 去掉本次刚删除的活动；没有要去掉的就原样返回同一个数组（页面按引用判断要不要重算）
function withoutRemoved(list) {
  return (list || []).some((d) => removedDraws[d._id]) ? list.filter((d) => !removedDraws[d._id]) : list;
}
// 单场 / 批量安排（发起人）：这一场的日期、时间、场地；三项都空 = 清除。返回 { slot } / { slots, count }
// drawVersion：页面上这张对阵表的版本，对阵已经调整过的云端会拒绝
// 红蓝对抗：加一场（不带 key）/ 改一场 / 删一场（remove）
function setBout(id, data) { return cloudCall('setBout', Object.assign({ drawId: id }, data)); }
function setFixtureSlot(id, key, slot, drawVersion) {
  const body = { drawId: id, key, slot };
  if (drawVersion !== undefined) body.drawVersion = drawVersion;
  return cloudCall('setFixtureSlot', body);
}
// cfg：一键排场用的单场时长、场次间隔、场地类型、是否严格不连打，跟活动一起存（draws.slotCfg），重新进来改单场也按它校验
function setFixtureSlots(id, slots, drawVersion, cfg) {
  const body = { drawId: id, slots };
  if (cfg) body.cfg = cfg;
  if (drawVersion !== undefined) body.drawVersion = drawVersion;
  return cloudCall('setFixtureSlot', body);
}

/* ---------- 报名 ---------- */
async function fetchSignups(drawId) {
  const since = memo.epoch();
  const list = await fetchAll('signups', [['createdAt', 'asc']], { drawId });
  if (since === memo.epoch()) keepSignups(drawId, list); // 报名 / 取消后重新读到的名单也记下来
  return list;
}

// 我报过名的活动（自己报的，或被搭档带上的）：活动页「我的活动」和活动详情首帧预判报名按钮用
// 云函数 mySignups 1 次调用；云函数还是旧版本（未知操作）时分开读；同步缓存一份到本机
const MY_SIGNUPS_KEY = 'cache_my_signups';
async function fetchMySignups() {
  const me = await myOpenid();
  return memo.get('mySignups:' + me, 'signups', async () => {
    const since = memo.epoch('signups');
    let list;
    try { list = (await require('./cloud').call('mySignups')).list || []; } catch (e) {
      if (!/未知操作/.test((e && e.message) || '')) throw e;
      const [own, asPartner] = await Promise.all([fetchAll('signups', [], { _openid: me }), fetchAll('signups', [], { partnerId: me })]);
      list = own.concat(asPartner);
    }
    if (since === memo.epoch('signups')) cacheSetLater(MY_SIGNUPS_KEY, { uid: me, list }); // 读的期间刚报名 / 取消过：这份是旧的，不存
    return list;
  });
}
function cachedMySignups() {
  const me = cachedOpenid();
  if (!me) return null;
  const hit = memo.peek('mySignups:' + me);
  if (Array.isArray(hit)) return hit;
  const c = cacheGet(MY_SIGNUPS_KEY, null);
  return c && c.uid === me && Array.isArray(c.list) ? c.list : null;
}

async function mySignup(drawId) {
  const me = await myOpenid();
  const res = await db().collection('signups').where({ drawId, _openid: me }).limit(1).get();
  return res.data[0] || null;
}
// 报名经云函数 signUp：参赛名取本人当前资料，搭档只传用户 ID，由服务端校验（partner 为空表示还没有搭档，由发起人配对）
async function signUp(drawId, partner) {
  const r = await require('./cloud').call('signUp', { drawId, partnerId: (partner && partner.uid) || '' });
  try { wx.removeStorageSync(MY_SIGNUPS_KEY); } catch (e) {}
  return r;
}
async function cancelSignup(drawId) {
  await require('./cloud').call('cancelSignup', { drawId });
  try { wx.removeStorageSync(MY_SIGNUPS_KEY); } catch (e) {}
}

module.exports = {
  myOpenid,
  fetchMatches, cachedMatches, cachedMatchesOrNull, cachedMatchesAll, matchesShared, matchesAllShared, playersShared, profilesOf, drawsShared, getVerified, getMatch,
  fetchPlayersFull, cachedPlayersFull, cachedProfiles, peekShared, sharedNow, firstMatchesOrNull, firstDraws, cachedHome, keepHome, dropHome,
  getMyProfile, cachedProfile, cachedOpenid, saveMyProfile, setShown,
  cachedDraws, getDraw, fetchDrawDetail, prefetchDrawDetail, peekDrawDetail, prefetchMatchState, fetchMatchState, cachedDrawSignups, addDraw, generateDraw, updateDrawInfo, updateDrawSettings, removeDraw, restoreDraw, pinDraw, setFillByes, closeDraw, recentRemoved, dismissRemoved, withoutRemoved, setFixtureSlot, setFixtureSlots, setBout,
  fetchSignups, fetchMySignups, cachedMySignups, mySignup, signUp, cancelSignup,
  _setCachePartBytes,
};
