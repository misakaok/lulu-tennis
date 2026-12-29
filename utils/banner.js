// 活动首页的轮播照片（管理员在 pkg-manage/banners 上传，云端检测通过才下发）
//   本机存照片文件（USER_DATA_PATH/bn/）和清单（banner_files），不存临时链接；24 小时内云端确认过的，启动第一帧直接用，
//   后台照样再问一次，撤下的马上删。没读到云端时保留手上的。
//   管理页改完照片拿到新名单就 adopt()：停在后台的首页（subs）马上换好，切回去不会先闪一下旧照片
const E = require('./event');
const KEY = 'banner_files';
const FRESH_MS = 24 * 3600 * 1000;
const dir = () => ((typeof wx !== 'undefined' && wx.env && wx.env.USER_DATA_PATH) || '') + '/bn';
const nameOf = (id) => String(id).replace(/[^\w-]/g, '_').slice(0, 64) + '.jpg';
const fsm = () => { try { return wx.getFileSystemManager(); } catch (e) { return null; } };
const unlink = (id) => { const fs = fsm(); if (fs) try { fs.unlinkSync(dir() + '/' + nameOf(id)); } catch (e) {} };

let rec = null; // { at, list: [{ id, drawId, ok 本机文件已存好 }] }
function read() {
  if (rec) return rec;
  let v = null;
  try { v = wx.getStorageSync(KEY); } catch (e) {}
  rec = v && Array.isArray(v.list) ? v : { at: 0, list: [] };
  return rec;
}
const write = () => { try { wx.setStorageSync(KEY, rec); } catch (e) {} };
const localOf = (id) => dir() + '/' + nameOf(id);

// 启动第一帧：全部照片本机都有才用（缺一张就等云端，免得张数变来变去）
function first() {
  const r = read();
  if (!r.list.length || Date.now() - (r.at || 0) > FRESH_MS || r.list.some((b) => !b.ok)) return [];
  return r.list.map((b) => ({ id: b.id, drawId: b.drawId, src: localOf(b.id) }));
}

const subs = new Set(); // 活动首页：名单换了就调 fn(新名单)
let ver = 0;            // 管理页给过更新的名单：之前发出去、还没回来的读取不用
let stale = false;      // 管理页给过名单：60 秒缓存里的可能更旧，下次直接问云端

// 读云端：返回 [{ id, drawId, src }]；读不到返回 null。force：不用 60 秒缓存（链接过期时）
async function load(force) {
  let list;
  const v = ver;
  try {
    const cloud = require('./cloud');
    list = (await (force || stale ? cloud.fresh('bannerList') : cloud.cached('bannerList'))).list || [];
  } catch (e) { console.warn('[轮播图] 读取失败', e && e.message); return null; }
  if (v !== ver) return null;
  stale = false;
  return take(list);
}
// 管理页刚读到的名单（只传检测通过的）；local：{ id: 本机文件 }，刚传的那几张直接用，不等下载
function adopt(list, local) {
  ver++;
  stale = true;
  const out = take(list, local);
  subs.forEach((fn) => { try { fn(out); } catch (e) { console.error(e); } });
}
// 换成这份名单：记到本机、删掉撤下的文件、下载新的
function take(list, local) {
  const old = {};
  read().list.forEach((b) => { old[b.id] = b; });
  const next = list.map((b) => ({ id: b.id, drawId: b.drawId || '', ok: !!(old[b.id] && old[b.id].ok) }));
  const keep = new Set(next.map((b) => b.id));
  Object.keys(old).forEach((id) => { if (!keep.has(id)) unlink(id); });
  rec = { at: Date.now(), list: next };
  write();
  const out = list.map((b, i) => ({ id: b.id, drawId: next[i].drawId, src: next[i].ok ? localOf(b.id) : (local && local[b.id]) || b.url }));
  list.forEach((b, i) => { if (!next[i].ok) save(b.id, b.url); });
  return out;
}

const busy = new Set();
function save(id, url) {
  const fs = fsm();
  if (!fs || !url || busy.has(id) || !wx.downloadFile) return;
  busy.add(id);
  wx.downloadFile({
    url,
    success(r) {
      if (r.statusCode !== 200 || !r.tempFilePath) { busy.delete(id); return; }
      try { fs.mkdirSync(dir(), true); } catch (e) {} // 已经有了会报错，不管
      unlink(id);
      fs.saveFile({
        tempFilePath: r.tempFilePath, filePath: localOf(id),
        success() {
          busy.delete(id);
          const b = read().list.find((x) => x.id === id);
          if (!b) { unlink(id); return; } // 期间撤下了
          b.ok = true;
          write();
        },
        fail() { busy.delete(id); },
      });
    },
    fail() { busy.delete(id); },
  });
}
// 本机文件坏了：删掉，下次重新下载
function drop(id) {
  const b = read().list.find((x) => x.id === id);
  if (b && b.ok) { b.ok = false; unlink(id); write(); }
}

// 这个活动的冠军（双打、遭遇赛写全队员）；还没决出返回 ''
function champOf(d, matches) {
  if (!d || d.status === 'signup') return '';
  const c = E.progressOf(d, matches).champion;
  return c ? ((d.teams && d.teams[c]) || [c]).join(' / ') : '';
}
// 两个人以上的冠军：名字长，照片上写小一号
const isTeam = (champ) => champ.includes(' / ');

// 管理员上传：先传到本人目录，云函数复制一份再检测；返回照片编号
async function upload(filePath, uid) {
  let fileID;
  try { fileID = (await wx.cloud.uploadFile({ cloudPath: `avatars/${uid}/bn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`, filePath })).fileID; } catch (e) {
    console.error('[轮播图] 上传失败', e);
    throw new Error('照片上传失败，请检查网络后重试');
  }
  return (await require('./cloud').call('bannerAdd', { fileID })).id;
}

module.exports = { first, load, adopt, subs, drop, champOf, isTeam, upload };
