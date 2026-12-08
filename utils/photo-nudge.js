// 报名成功后提醒加照片（2026-12-01 用户要求：很多人没传照片，名单、对阵表全是首字圆）
//   只提醒、不强制：「添加照片 / 以后再说」，选什么都不影响报名。不在启动时弹（启动已有隐私指引、公开展示说明）。
//   只问开了公开展示、还没有照片（检测中的也算有）的本人；每 7 天最多一次，同一账号一共最多 6 次（第一次建资料后资料页的询问也算一次）。
//   传过照片（看到有照片、或在资料页上传成功）就记 done，之后删了照片也不再问。
//   记录存在本机 photo_nudge_v1（{ uid, n, at, done }，按账号，不在 member.js 的 KEEP 里，退出成员身份时随 clearProtected 清掉）。
const KEY = 'photo_nudge_v1';
const GAP_MS = 7 * 86400000;
const MAX = 6;

const save = (v) => { try { wx.setStorageSync(KEY, v); } catch (e) {} };
function record(uid) {
  let r = null;
  try { r = wx.getStorageSync(KEY) || null; } catch (e) {}
  return r && r.uid === uid ? r : { uid, n: 0, at: 0 };
}

// me：本人资料（db.getMyProfile 的结果）；now 可传入（测试用）
function due(me, now) {
  const uid = me && me._openid;
  if (!uid) return false;
  const r = record(uid);
  if (r.done) return false;
  if (me.photo || require('./photo').hasOwnPhoto(uid)) { save(Object.assign({}, r, { done: true })); return false; } // 传过照片：再也不问
  if (me.shown !== true) return false;
  return r.n < MAX && (now || Date.now()) - (r.at || 0) >= GAP_MS;
}

// 记一次「问过了」：资料页第一次建资料后的询问也记在这里，免得刚问完一去报名又问
function mark(uid, now) {
  if (!uid) return;
  const r = record(uid);
  save(Object.assign({}, r, { uid, n: r.n + 1, at: now || Date.now() }));
}
// 本人传了照片（资料页上传成功）：再也不问
function done(uid) {
  if (uid) save(Object.assign({}, record(uid), { uid, done: true }));
}

// 该问就弹一次；选「添加照片」返回 true（由调用方打开资料页）
function ask(me, now) {
  if (!due(me, now)) return Promise.resolve(false);
  mark(me._openid, now); // 弹之前就记上：关掉、切走也算问过
  return new Promise((done) => wx.showModal({
    title: '加一张照片？',
    content: '报名名单、对阵表里大家会看到你，有照片更容易认出你。不加也不影响报名。',
    confirmText: '添加照片', cancelText: '以后再说',
    success: (x) => done(!!(x && x.confirm)), fail: () => done(false),
  }));
}

// 本人现在缺照片吗（components/photo-bar 提示条、「我的」小红点用；2026-12-08 用户要求一直提醒到传了为止，不限次数、关不掉）：
//   24 小时内确认过是正式成员、有资料、开了公开展示、没有照片（检测中的也算有）。没开公开展示的不提醒（传了别人也看不到）。
//   只看本机已有的数据（这次启动读到的球员资料，没读到过用本机缓存），不确定时不提醒。缺就返回 { uid, name }，否则 null
function lacking() {
  try {
    const M = require('./member');
    if (!M.knownActive() || M.isGuest()) return null;
    if (require('./timeline').isTimeline()) return null;
    const db = require('./db');
    const uid = db.cachedOpenid();
    if (!uid) return null;
    const now = db.sharedNow();
    const profiles = now ? db.profilesOf(now.players) : db.cachedProfiles();
    const p = profiles && profiles[uid];
    if (!p || p.shown !== true || p.photo || require('./photo').hasOwnPhoto(uid)) return null;
    return { uid, name: p.name || '' };
  } catch (e) { return null; }
}

module.exports = { KEY, GAP_MS, MAX, due, ask, mark, done, lacking };
