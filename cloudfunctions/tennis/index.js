// 网球小程序云函数：成员名单、管理员发布活动、报名、对阵、录分、比分纠错和正式战绩。
// 身份只来自 cloud.getWXContext().OPENID，所有权限在服务端校验。
// 日常比赛的录入已停用（2026-12-08，大家都在活动里打）：以前录的照常显示、计入战绩，只有管理员能更正、撤销。
// 评价、简介、关注、相册等内容功能接口已删除；旧数据仅由既有删除／清理流程处理。
// 球员照片：本人上传，经微信异步图片检测（消息推送 wxa_media_check）明确通过后才公开。
// 集合权限均为「仅管理端可读写」，客户端通过本云函数访问业务数据。
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
// 和小程序端共用的纯逻辑（由 scripts/sync-shared.sh 从 utils/ 复制过来）
const E = require('./shared/event');
const RULES = require('./shared/rules');
const OF = require('./shared/official');
const G = require('./shared/growth');
const K = require('./shared/racket');
const CUP = require('./shared/cup');
const WAPI = require('./weather-api'); // 和风天气（活动天气）：只有这里发外网请求

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database({ throwOnNotFound: false });
const _ = db.command;

const SEC_TIMEOUT_MS = 4000; // 内容安全检测超时（云函数超时时间请在控制台调到 10 秒）
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');
// 今天的日期（北京时间）：云函数运行在 UTC，直接 toISOString 在早上 8 点前会变成前一天
const today = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

class Deny extends Error {}
const deny = (msg) => { throw new Deny(msg); };

/* ---------- 读取 ---------- */
const isNotFoundErr = (e) => {
  if (!e) return false;
  const code = e.errCode !== undefined ? e.errCode : e.code;
  if (code === 'DATABASE_DOCUMENT_NOT_EXIST' || code === -502005 || String(code) === '-502005') return true;
  return /cannot find document|document.*(not exist|not found)|does not exist|DATABASE_DOCUMENT_NOT_EXIST/i.test(String(e.errMsg || e.message || e));
};
// 只有文档真的不在才返回 null；超时、网络错误照常抛出。以前一律当成「不存在」，读超时一次就会跳过锁定、改分申请这些检查
async function getDoc(col, id) {
  if (typeof id !== 'string' || !id) return null;
  try { const r = await db.collection(col).doc(id).get(); return (r && r.data) || null; }
  catch (e) { if (isNotFoundErr(e)) return null; throw e; }
}
// 按一组值批量查（每批 100 个值，结果超过 1000 条自动翻页）
async function byIds(col, values, field) {
  const f = field || '_id';
  const list = Array.from(new Set((values || []).filter((x) => typeof x === 'string' && x)));
  const chunks = [];
  for (let i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100));
  // 各批同时查（结果仍按批次顺序拼接，每批里按 _id 排）
  const parts = await Promise.all(chunks.map((chunk) => allDocs(col, { [f]: _.in(chunk) })));
  return [].concat(...parts);
}
// 先查缓存里已有的文档（null 表示确认过不存在），没有再查数据库
async function cget(cache, col, id) {
  const d = cache && cache.docs && cache.docs[col];
  if (d && Object.prototype.hasOwnProperty.call(d, id)) return d[id];
  return getDoc(col, id);
}
const tsOf = (d) => { const t = d && d.createdAt; if (!t) return 0; const v = typeof t === 'number' ? t : new Date(t).getTime(); return isNaN(v) ? 0 : v; };

// 用户 ID → 本人资料（只用来显示当前昵称）
async function profileOf(uid) {
  if (!uid) return null;
  const r = await db.collection('players').where({ _openid: uid, self: true }).get();
  return r.data.sort((a, b) => tsOf(a) - tsOf(b))[0] || null;
}
async function nameOf(uid, fallback, cache) {
  if (!uid) return fallback || '';
  const c = cache || {};
  if (!(uid in c)) { const p = await profileOf(uid); c[uid] = p ? p.name : ''; }
  return c[uid] || fallback || '';
}

// 比分指纹：确认后比分再被改动，原来的确认就作废
const sigOf = (m) => md5(JSON.stringify({ a: m.a || [], b: m.b || [], aIds: m.aIds || [], bIds: m.bIds || [], winner: m.winner, sets: m.sets || [] }));
// 比赛记录的版本（rev，2026-12-04）：每加一条确认（confirmResult）、活动每写一次比分（writeFixture）、日常每直接改一次都加一。
//   确认和改分提交时都在事务里核对「比分指纹 + 版本」：读完之后对方刚确认了、或者比分刚被改了，后提交的拒绝，
//   不会出现「对方已经确认成功，在途的改分又把胜方翻过来」。只在云端用，不下发
const revOf = (m) => (m && Number.isInteger(m.rev) ? m.rev : 0);
// 下发的比赛记录不带版本（确认不改比分，带上的话每确认一次所有人都要重新下载战绩）；比赛详情、dataset、网关分页读取都走这里，结果一致
const publicMatch = (m) => { const o = E.publicMatch(m); if (o) { delete o.rev; delete o.recordedAt; delete o.adminEntry; } return o; };
// 一场活动比分现在的样子（比分、双方、正常 / 弃权 / 退赛、裁定锁定）；还没录分是 ''。录分时用来核对期间有没有别人录过、改过、确认过
const resultSig = (m) => (m ? [sigOf(m), m.outcome || 'normal', m.rulingSig || ''].join('|') : '');
const fixtureSig = (m) => (m ? resultSig(m) + '|' + revOf(m) : '');
// 一次「交手」：活动里同一场改过比分仍算同一次；普通比赛就是这条记录

// 活动里「参赛名 → 用户 ID」：签表快照，再用报名记录覆盖（和前端 utils/ident.js 规则相同）
async function drawUidMap(drawId, cache) {
  const c = cache || {};
  if (!c['draw:' + drawId]) {
    const [draw, su] = await Promise.all([getDoc('draws', drawId), db.collection('signups').where({ drawId }).limit(1000).get()]);
    const out = E.mergeSafeMap(draw && draw.uidOf, draw && draw.uidEntries);
    su.data.forEach((s) => { if (s.partner && s.partnerId) out[s.partner] = s.partnerId; });
    su.data.forEach((s) => { if (s.name && s._openid) out[s.name] = s._openid; });
    c['draw:' + drawId] = out;
  }
  return c['draw:' + drawId];
}

// 比赛双方的用户 ID（'' = 未绑定）。活动比赛在服务端重新计算，普通比赛用记录里的 ID
async function sidesOf(m, cache) {
  if (m.drawId && m.drawKey) {
    const map = await drawUidMap(m.drawId, cache);
    return { a: (m.a || []).map((n) => map[n] || ''), b: (m.b || []).map((n) => map[n] || '') };
  }
  const pick = (k) => (m[k] || []).map((n, i) => (typeof (m[k + 'Ids'] || [])[i] === 'string' ? m[k + 'Ids'][i] : ''));
  return { a: pick('a'), b: pick('b') };
}
const sideOf = (ids, uid) => (!uid ? '' : ids.a.indexOf(uid) >= 0 ? 'a' : ids.b.indexOf(uid) >= 0 ? 'b' : '');

// 比赛已结束：有胜者、双方都有人、至少一盘合法局分，且不是弃权 / 取消
function finishedReason(m) {
  if (!m) return '比赛记录不存在（可能已被撤销）';
  if (m.cancelled || m.walkover || (m.outcome && m.outcome !== 'normal')) return '弃权、中途退赛或取消的比赛不开放确认';
  if (!(m.a || []).length || !(m.b || []).length) return '比赛双方不完整';
  if (m.winner !== 'a' && m.winner !== 'b') return '比赛还没有结果';
  const sets = m.sets || [];
  if (!sets.length || sets.some((s) => typeof s.a !== 'number' || typeof s.b !== 'number' || s.a === s.b)) return '没有有效局分';
  return '';
}

/* ---------- 正式战绩 ---------- */
async function verifiedMap(ids) {
  const out = {}, chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const parts = await Promise.all(chunks.map((chunk) => db.collection('verified').where({ _id: _.in(chunk) }).limit(100).get())); // 各批同时查
  parts.forEach((r) => r.data.forEach((v) => { out[v._id] = v; }));
  return out;
}
async function statusOfMatch(m, cache) {
  const d = cache && cache.docs && cache.docs.verified;
  if (d && Object.prototype.hasOwnProperty.call(d, m._id)) return OF.statusOf(m, d[m._id] ? { [m._id]: d[m._id] } : {});
  return OF.statusOf(m, m.drawId && m._openid ? await verifiedMap([m._id]) : {}); // 只有小程序端写的活动旧记录才看快照
}

// 活动的正式比分（云函数写入的，或升级前的旧记录），同一场只取最新
// 传 cache 时同一次请求里每个活动只查一次（只给只读的列表接口用；写入流程不传，保证读到最新）
async function officialEventMatches(drawId, cache) {
  const key = 'oem:' + drawId;
  if (cache && cache[key]) return cache[key];
  const rows = await allDocs('matches', { drawId });
  const v = await verifiedMap(rows.filter((m) => m._openid).map((m) => m._id)); // 云函数写的记录（没有 _openid）不看快照
  const out = E.dedupe(rows.filter((m) => OF.statusOf(m, v) === 'official'));
  if (cache) cache[key] = out;
  return out;
}

// 日常比赛双方确认后：写比分快照，从此计入正式战绩（已有且一致就不重复写）
async function markVerified(m, cache) {
  if (m.drawId) return;
  const snap = OF.snapOf(m);
  const v = await cget(cache, 'verified', m._id);
  if (v && v.snap === snap) return;
  await db.collection('verified').doc(m._id).set({ data: { snap, at: db.serverDate() } });
  if (cache && cache.docs && cache.docs.verified) cache.docs.verified[m._id] = { _id: m._id, snap };
}

// 录入人：云函数写入的记录看 recordedBy（服务端填的）；小程序端写入的记录只认系统写的 _openid
// （小程序端记录里的 recordedBy 可以随便填，不能相信）
const recorderOf = (m) => (m._openid ? m._openid : m.recordedBy || '');

// 旧记录迁移：升级后云函数第一次运行时，给当时已有的全部比赛记录写快照，照常计入战绩
let migrated = false;
async function ensureMigrated() {
  if (migrated) return;
  if (await getDoc('verified', OF.META_ID)) { migrated = true; return; }
  let skip = 0, count = 0;
  for (;;) {
    const r = await db.collection('matches').orderBy('createdAt', 'asc').skip(skip).limit(100).get();
    const v = await verifiedMap(r.data.map((m) => m._id));
    for (const m of r.data) {
      if ((m.drawId && !m._openid) || v[m._id]) continue;
      await db.collection('verified').doc(m._id).set({ data: { snap: OF.snapOf(m), legacy: true, at: db.serverDate() } });
      count++;
    }
    skip += r.data.length;
    if (r.data.length < 100) break;
  }
  await db.collection('verified').doc(OF.META_ID).set({ data: { at: db.serverDate(), count } });
  migrated = true;
}

// 活动里同一场被重新录过：只看正式记录，只有最新那条有效
async function supersededBy(m, cache) {
  if (!m.drawId || !m.drawKey) return null;
  const latest = (await officialEventMatches(m.drawId, cache)).find((x) => x.drawKey === m.drawKey);
  return latest && latest._id !== m._id ? latest._id : null;
}

// 录完多久没人改就自动锁定（confirmState）
const AUTO_LOCK_MS = 3 * 24 * 3600 * 1000;
// 这条比分是什么时候录的：writeFixture 写的 recordedAt（毫秒）；之前的旧记录用数据库写入时间 createdAt
//   （云数据库返回的是时间对象；测试里的内存库是自增的小整数，不当成时间）
const recordedAtOf = (m) => (typeof m.recordedAt === 'number' ? m.recordedAt : m.createdAt && typeof m.createdAt !== 'number' ? tsOf(m) : 0);

// 确认状态：每一方至少有一人「录入或确认」了当前比分，才算双方确认（都按用户 ID）
async function confirmState(m, ids, cache) {
  const sig = sigOf(m);
  const recorder = recorderOf(m);
  const recorderSide = sideOf(ids, recorder);
  const pre = cache && cache.confirms && cache.confirms[m._id];
  const rows = pre || (await db.collection('confirms').where({ matchId: m._id, sig }).get()).data;
  const valid = rows.filter((c) => c.sig === sig && sideOf(ids, c.openid) === c.side);
  const sides = {};
  if (recorderSide) sides[recorderSide] = { by: 'recorder', uid: recorder };
  // 活动发起人裁定过的比分：双方都算确认（只认云函数写入的活动记录，小程序端记录里填这个字段无效）
  if (!m._openid && m.rulingSig && m.rulingSig === sig) {
    const by = m.lastChange && m.lastChange.how === 'admin' ? 'admin' : 'ruling'; // 管理员更正的活动比分也记在这里
    sides.a = sides.a || { by, uid: m.ruledBy || '' }; sides.b = sides.b || { by, uid: m.ruledBy || '' };
  }
  // 管理员更正过的日常比分：双方都算确认。只认 verified 里云函数写的 adminSig（比赛记录里的 lastChange 只用来决定要不要查）
  if (!m.drawId && m.lastChange && m.lastChange.how === 'admin') {
    const v = await cget(cache, 'verified', m._id);
    if (v && v.adminSig === sig) { sides.a = sides.a || { by: 'admin', uid: '' }; sides.b = sides.b || { by: 'admin', uid: '' }; }
  }
  // 先读球员确认（包括发起人代录后经双方球员申请改分并同意的新比分），避免 organizer 锁覆盖双方球员确认锁
  valid.forEach((c) => { if (!sides[c.side]) sides[c.side] = { by: 'confirm', uid: c.openid }; });
  // 发起人 / 管理员录的活动比分（录入人不是这场的球员）：录完就算双方确认、直接锁定（2026-12-09 用户要求）。
  //   只认云函数写的活动记录（没有 _openid 时 recordedBy 才可信）；发起人按活动的 _openid 认，管理员看录分时记下的 adminEntry
  //   （以后不当管理员了，以前录的照样锁着），没有这个标记的旧记录按现在的 ADMIN_OPENIDS。
  //   球员自己录的照旧：录入方算确认，等对方确认才锁定。organizer 标出「是因为发起人 / 管理员录入才锁定的」：
  //   这种锁只挡球员，活动发起人自己还能直接改（recordEventMatch）
  let organizer = '';
  if (!recorderSide && recorder && m.drawId && !m._openid && !sides.a && !sides.b) {
    const dr = await cget(cache, 'draws', m.drawId);
    organizer = dr && dr._openid === recorder ? 'owner' : m.adminEntry === true || isAdmin(recorder) ? 'adminEntry' : '';
    if (organizer) { sides.a = { by: organizer, uid: recorder }; sides.b = { by: organizer, uid: recorder }; }
  }
  // 球员自己录的活动比分：录完 3 天没人改（期间没有重新录过），对方没确认也自动锁定（2026-12-13 用户要求）。
  //   和对方确认一样是真的锁：球员要改走申请，发起人也不能直接改（撤销或管理员更正）
  if (recorderSide && m.drawId && !m._openid && !(sides.a && sides.b)) {
    const at = recordedAtOf(m);
    if (at && Date.now() - at >= AUTO_LOCK_MS) sides[recorderSide === 'a' ? 'b' : 'a'] = { by: 'auto', uid: '' };
  }
  return { sig, recorderSide, sides, organizer, confirmed: !!(sides.a && sides.b) };
}

// 加载一场比赛并做所有通用校验；返回调用者在这场里的身份
async function loadMatch(matchId, uid, cache) {
  if (!matchId || typeof matchId !== 'string') deny('缺少比赛');
  const m = await cget(cache, 'matches', matchId);
  let fin = finishedReason(m), gone = false;
  if (m && m.drawId) {
    const dr = await cget(cache, 'draws', m.drawId);
    gone = !!(dr && dr.deleted);
    if (gone && !fin) fin = '所属活动已删除';
  }
  if (!fin && (await statusOfMatch(m, cache)) === 'invalid') fin = '这条活动比分不是从活动录分写入的，不予认可';
  const ids = m ? await sidesOf(m, cache) : { a: [], b: [] };
  return { m, fin, gone, ids, side: sideOf(ids, uid) };
}

// 这场比赛的比分修改记录（比赛详情页显示）：直接改 / 重新录、申请通过、发起人裁定、管理员更正。
// 只返回谁、什么时候、从多少改成多少；申请和裁定里填的原因不下发（原因只给相关的人）
async function changeLog(m) {
  const rows = (await db.collection('requests').where({ matchId: m._id }).limit(100).get()).data;
  const out = [];
  const text = (x) => E.scoreText((x && x.sets) || []) || (x && x.outcome === 'walkover' ? '弃权' : x && x.outcome === 'retired' ? '中途退赛' : '无局分');
  for (const q of rows) {
    if (!q.from || !q.to) continue;
    let how = '', by = '', at = tsOf(q);
    if (q.type === 'edit') { how = 'edit'; by = q.by; }
    else if (q.type === 'adminScore') how = 'admin';
    else if (q.type === 'score' && q.status === 'accepted') { how = 'request'; by = q.requesterId; at = tsOf({ createdAt: q.handledAt }) || at; }
    else if (q.type === 'score' && q.status === 'ruled') { how = 'rule'; at = tsOf({ createdAt: q.handledAt }) || at; }
    else continue;
    out.push({ at, how, by, from: text(q.from), to: text(q.to) });
  }
  const names = {}; // 改过的人的当前昵称一次查齐，取法和 profileOf 一样（最早的那条本人资料）
  (await byIds('players', out.map((x) => x.by), '_openid')).filter((p) => p.self === true).sort((a, b) => tsOf(a) - tsOf(b))
    .forEach((p) => { if (!(p._openid in names)) names[p._openid] = p.name; });
  return out.sort((x, y) => x.at - y.at)
    .map(({ at, how, by, from, to }) => ({ at, how, who: how === 'admin' ? '管理员' : how === 'rule' ? '活动发起人' : names[by] || '球友', from, to }));
}

/* ---------- 赛果确认 ---------- */
// detail: true（比赛详情页用）时顺带返回比赛记录和它的状态（official / pending / invalid），页面不用再分开读
async function matchState({ matchId, detail }, uid, cache) {
  cache = cache || {};
  const { m, fin, gone, ids, side } = await loadMatch(matchId, uid, cache);
  if (gone) return Object.assign({ matchId, mySide: '', finished: false, reason: fin }, detail === true ? { match: null, status: '', changes: [] } : {}); // 活动已删除：比分和修改记录都不下发（和 dataset、网关一致）
  const base = { matchId, mySide: side, finished: !fin, reason: fin, drawId: (m && m.drawId) || '', drawKey: (m && m.drawKey) || '', outcome: (m && (m.outcome || (m.walkover ? 'walkover' : 'normal'))) || '' };
  // 拿到比赛之后，互不依赖的只读查询一起发（2026-11-25 提速）：活动、记录状态和修改记录（detail）、
  // 是否被新记录取代、确认情况、改分申请。只有确认后的 markVerified 会写，放在这些读完之后，顺序和原来一样。
  // 原来在「已取代」时不查的确认情况 / 改分申请这里也一起查了，但出错只在真正用到时才抛（和原来一样）
  const kept = (p) => p.then((v) => ({ v }), (e) => ({ e }));
  const use = (r) => { if (r.e) throw r.e; return r.v; };
  const [dr, status, changes, sup, stR, reqR] = await Promise.all([
    m && m.drawId ? cget(cache, 'draws', m.drawId) : null,
    detail === true && m ? statusOfMatch(m, cache) : '',
    detail === true && m ? changeLog(m) : [],
    fin ? null : supersededBy(m, cache),
    fin ? null : kept(confirmState(m, ids, cache)),
    fin ? null : kept(requestView(m, ids, uid, cache)),
  ]);
  if (m && m.drawId) base.isOwner = !!dr && dr._openid === uid;
  if (m && isAdmin(uid)) base.canAdminRevoke = true; // 管理员可以撤销任何一场（包括弃权 / 退赛的）
  if (detail === true) Object.assign(base, { match: publicMatch(m) || null, status, changes });
  if (fin) return base;
  if (sup) return Object.assign(base, { finished: false, reason: '这条比分已被新的记录取代', supersededBy: sup });
  const st = use(stR);
  if (st.confirmed) {
    await markVerified(m, cache); // 日常比赛：双方确认后计入正式战绩
    if (detail === true && !m.drawId) base.status = 'official'; // 返回本次补齐快照后的状态
  }
  const names = cache.names = cache.names || {};
  const ROLE = { recorder: '录入', ruling: '发起人裁定', admin: '管理员更正', owner: '发起人录入', adminEntry: '管理员录入', auto: '3 天自动锁定' };
  const textOf = async (s) => (!s ? '' : ROLE[s.by] || nameOf(s.uid, '已确认', names));
  const [ta, tb] = await Promise.all([textOf(st.sides.a), textOf(st.sides.b)]); // 两方的名字一起查
  const sideText = { a: ta, b: tb };
  const out = Object.assign(base, {
    confirmed: st.confirmed, sides: sideText, daily: !m.drawId,
    canConfirm: !!m.drawId && !!side && !st.sides[side], // 日常比赛录入后直接生效，不需要确认
    unbound: ids.a.concat(ids.b).some((x) => !x),
  });
  // 改分：活动比赛已确认后参赛者只能提交申请；有待处理申请时显示出来。以前的日常比赛只有管理员能更正
  out.request = use(reqR);
  out.canRequestChange = st.confirmed && !!side && !out.request && !!m.drawId;
  out.canAdminFix = isAdmin(uid); // 管理员可以直接更正任何一场的正常比分（日常比赛、活动比赛）
  if (!side) out.reason = '你不是这场比赛的参加者（按账号判断，不看昵称）';
  else if (!st.confirmed && m.drawId) out.reason = st.sides[side] ? '等待对方确认比分' : '请先确认比分';
  return out;
}

async function confirmResult({ matchId }, uid) {
  const cache = {};
  const { m, fin, ids, side } = await loadMatch(matchId, uid, cache);
  if (fin) deny(fin);
  if (!side) deny('只有这场比赛的参加者本人可以确认比分');
  if (await supersededBy(m)) deny('这条比分已被新的记录取代，请确认最新比分');
  const st = await confirmState(m, ids);
  const autoLocked = ['a', 'b'].some((x) => st.sides[x] && st.sides[x].by === 'auto');
  if (st.sides[side]) deny(autoLocked ? '录完 3 天没人改，比分已经自动锁定；如果比分有误，请「申请修改比分」'
    : st.recorderSide === side ? '比分是你这一方录入的，需要对方确认' : '你这一方已经确认过了');
  // 确认和改分核对同一份版本（2026-12-04）：事务里再读一次比赛记录，读完之后比分刚被改过 / 撤销了就不确认旧比分；
  //   确认写进去的同时版本加一，在途的改分提交时发现版本变了就拒绝
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('matches').doc(matchId);
    const cur = await readOptionalDoc(ref);
    if (!cur) deny('这场比分刚被撤销，请返回刷新后查看');
    if (sigOf(cur) !== st.sig || revOf(cur) !== revOf(m)) deny('比分刚有变动，请返回刷新后查看最新比分再确认');
    const cref = tx.collection('confirms').doc(md5(`${matchId}|${uid}|${st.sig}`));
    if (await readOptionalDoc(cref)) deny('你已经确认过了');
    await cref.set({ data: { matchId, sig: st.sig, side, openid: uid, createdAt: db.serverDate() } });
    await ref.update({ data: { rev: revOf(cur) + 1 } });
  });
  return matchState({ matchId }, uid, cache);
}

/* ---------- 文字内容安全（名称、业务申请，以及停用功能的兼容操作共用） ---------- */
// 文字必须通过微信内容安全检测才能保存：只有明确「pass」才放行；
// 违规、需人工复核、接口无权限、超时、异常，一律不保存文字
async function checkText(text, uid) {
  let timer;
  const timeout = new Promise((_r, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { timeout: true })), SEC_TIMEOUT_MS); });
  try {
    const r = await Promise.race([cloud.openapi.security.msgSecCheck({ openid: uid, scene: 1, version: 2, content: text }), timeout]);
    const code = r && (r.errCode !== undefined ? r.errCode : r.errcode);
    if (code && code !== 0) return code === 87014 ? 'risky' : 'error';
    const suggest = r && r.result && r.result.suggest;
    if (suggest === 'pass') return 'pass';
    if (suggest === 'risky' || suggest === 'review') return 'risky';
    return 'error'; // 返回格式不认识，也不放行
  } catch (e) {
    const code = e && (e.errCode !== undefined ? e.errCode : e.errcode);
    if (code === 87014) return 'risky';
    console.error('内容安全检测失败', e && (e.errMsg || e.message), code);
    return 'error';
  } finally { clearTimeout(timer); }
}

async function requireSafeText(text, uid, label) {
  if (!text) return;
  const res = await checkText(text, uid);
  if (res === 'risky') deny(`${label}包含不合适的内容，请修改后再提交`);
  if (res !== 'pass') deny(`${label}暂时无法完成安全检测，请稍后再试`);
}

// 地图地点名称和地址：有坐标才要；先过内容检测，只有明确 pass 才保存，否则只存坐标（placeDropped 让前端提示一句）。
// 和已经保存过的一样（检测过）就不再检测
async function checkedPlace(value, loc, uid, saved) {
  const p = loc ? E.placeOf(value) : null;
  if (!p) return { place: null };
  if (saved && saved.name === p.name && saved.address === p.address) return { place: p };
  const res = await checkText([p.name, p.address].filter(Boolean).join(' '), uid);
  return res === 'pass' ? { place: p } : { place: null, placeDropped: true };
}

async function checkedTitle(value, uid) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title) deny('请填写比赛名称');
  if (title.length > E.TITLE_MAX) deny(`比赛名称最多 ${E.TITLE_MAX} 个字`);
  if (/[\u0000-\u001f\u007f]/.test(title)) deny('比赛名称里有不支持的字符');
  await requireSafeText(title, uid, '比赛名称');
  return title;
}

/* ---------- 撤销赛果 ---------- */
// 以前的日常比赛（录入已停用）：只有管理员能撤销。
// 活动比赛：参赛的录入人只能撤销「还没双方确认、不影响后续场次」的正常比分；
//   其他情况（已确认、弃权 / 退赛、会推翻后续已录分场次）只有发起人能撤销，必须填原因，受影响的场次一并作废。
// 所有撤销都写处理记录，被删的比分快照留档。
// 需要原因 / 确认影响时返回 { needReason: true, impact }，前端填写后带 reason（和 confirmImpact）再提交。
// 管理员：可以撤销任何一场（日常比赛、活动比赛，包括已锁定的和弃权 / 退赛的），不用填原因，照样留档；
//   会推翻后续已录分场次时返回 { needConfirm: true, impact }，带 confirmImpact 再提交；这场待处理的改分申请随之失效。
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const snapRemoved = (m) => ({ id: m._id, drawKey: m.drawKey || '', a: m.a, b: m.b, sets: m.sets, winner: m.winner, outcome: m.outcome || 'normal' });
const groupVerOf = (x) => (x && Number.isInteger(x.groupVersion) ? x.groupVersion : (x && x.drawVersion) || 0);

async function revokeMatch({ matchId, reason, confirmImpact }, uid) {
  if (typeof matchId !== 'string' || !matchId) deny('缺少比赛');
  const m = await getDoc('matches', matchId);
  if (!m) deny('比赛记录不存在');
  const draw = m.drawId ? await getDoc('draws', m.drawId) : null;
  const admin = isAdmin(uid);
  if (draw && draw.deleted && !admin) deny('所属活动已删除'); // 管理员能撤销任何一场，活动删除了也一样
  const owner = !!draw && draw._openid === uid;
  const recorder = recorderOf(m) === uid;
  const daily = !(m.drawId && m.drawKey);
  if (daily && !admin) deny('日常比赛只有管理员可以撤销');
  if (!owner && !recorder && !admin) deny('只有录入人、活动发起人或管理员可以撤销');
  const ids = await sidesOf(m, {});
  const pend = await getDoc('requests', 'sc_' + m._id);
  let open = isOpenReq(pend);
  if (open && pend.baseSig && pend.baseSig !== sigOf(m)) {
    await finish(pend._id, { status: 'stale' }).catch(() => {});
    open = false;
  }
  if (open && !admin) deny('这场有待处理的改分申请，处理完之前不能撤销');
  if (open && isBusyClaim(pend)) deny('这场的改分申请正在处理中，请稍后再试');
  const normal = (m.outcome || 'normal') === 'normal' && !m.walkover;
  // 发起人 / 管理员录入才锁定的比分，发起人撤销时和没锁定一样（这种锁只挡球员，见 confirmState）
  const cs = finishedReason(m) ? null : await confirmState(m, ids);
  const confirmed = !!cs && cs.confirmed && !(owner && cs.organizer);
  const baseSig = fixtureSig(m);

  if (daily) {
    if (open && !(await claim(pend._id, uid))) deny('这场的改分申请正在处理中，请稍后再试');
    const cIds = (await db.collection('confirms').where({ matchId: m._id }).limit(100).get()).data.map((x) => x._id);
    let removed = [];
    try {
      await db.runTransaction(async (tx) => {
        const mref = tx.collection('matches').doc(m._id);
        const cur = await readOptionalDoc(mref);
        if (!cur) deny('比赛记录不存在');
        if (fixtureSig(cur) !== baseSig) deny('比分刚有变动，请返回刷新后再撤销');
        const rref = tx.collection('requests').doc('sc_' + m._id);
        const rcur = await readOptionalDoc(rref);
        if (rcur && isOpenReq(rcur) && (!rcur.baseSig || rcur.baseSig === sigOf(cur))) {
          if (!open) deny('这场刚收到改分申请，请刷新后再试');
          if (rcur.status === 'processing' && rcur.claimedBy !== uid && !isStaleClaim(rcur)) deny('这场的改分申请正在处理中，请稍后再试');
        }
        removed = [snapRemoved(cur)];
        await mref.remove();
        const vref = tx.collection('verified').doc(m._id);
        if (await readOptionalDoc(vref)) await vref.remove();
        for (const cid of cIds) {
          const cref = tx.collection('confirms').doc(cid);
          if (await readOptionalDoc(cref)) await cref.remove();
        }
        if (rcur && isOpenReq(rcur)) await rref.update({ data: { status: 'stale', handledBy: uid, handleNote: '管理员已撤销这场比赛', handledAt: db.serverDate() } });
      });
    } catch (e) {
      if (open) await releaseHeld(pend._id);
      throw e;
    }
    await db.collection('confirms').where({ matchId: m._id }).remove().catch(() => {});
    await logAction({ type: 'revoke', matchId: m._id, by: uid, reason: cleanReason(reason), removed, byAdmin: true });
    return { removed: removed.length, voided: [] };
  }

  // 活动比赛：同一场的所有记录（含升级前的旧记录）一起撤销；只有正式记录才会影响签表晋级
  const recs = (await db.collection('matches').where({ drawId: m.drawId, drawKey: m.drawKey }).get()).data;
  const listBefore = await officialEventMatches(m.drawId);
  const live = listBefore.find((x) => x.drawKey === m.drawKey);
  // 同一场有更新的正式记录：不能从旧的重复记录撤销，不然连同最新的（可能已经锁定）一起删掉
  if (live && live._id !== m._id) deny('这条比分已被新的记录取代，请到最新的比分里撤销');
  let impact = [];
  if (draw) {
    draw._id = m.drawId;
    if (live) impact = E.impactOf(draw, listBefore, draw, listBefore.filter((x) => x.drawKey !== m.drawKey), m.drawKey);
  }
  if (!owner && !admin) {
    if (!normal) deny('这场已由发起人按弃权 / 退赛处理，如有异议请联系发起人');
    if (confirmed) deny('比分已经双方确认，不能撤销；如果比分有误，请「申请修改比分」');
    if (impact.length) deny(`撤销会改变后续已录分的比赛（${impact.map((x) => x.stage + ' ' + x.a + ' vs ' + x.b).join('、')}），需由活动发起人处理`);
  }
  const needReason = owner && (confirmed || !normal || impact.length > 0);
  const why = cleanReason(reason);
  if (needReason && (why.length < 2 || (impact.length && !confirmImpact))) return { needReason: true, impact, confirmed };
  if (!owner && admin && impact.length && !confirmImpact) return { needConfirm: true, impact, confirmed };
  if (open && !(await claim(pend._id, uid))) deny('这场的改分申请正在处理中，请稍后再试');

  const recIds = Array.from(new Set([m._id].concat(recs.map((r) => r._id))));
  const impIds = impact.map((x) => x.recordId).filter((x) => x && recIds.indexOf(x) < 0);
  const allIds = recIds.concat(impIds);
  const confirmRows = allIds.length ? await byIds('confirms', allIds, 'matchId') : [];
  const goneKeys = new Set([m.drawKey].concat(impact.map((x) => x.key)));
  const afterMatches = listBefore.filter((x) => !goneKeys.has(x.drawKey));
  let removed = [], voided = [];
  try {
    await db.runTransaction(async (tx) => {
      let dref = null, curDraw = null;
      if (draw) {
        dref = tx.collection('draws').doc(m.drawId);
        curDraw = await readOptionalDoc(dref);
        if (!curDraw || (curDraw.deleted && !admin)) deny('所属活动已删除');
        if ((curDraw.drawVersion || 0) !== (draw.drawVersion || 0) || (curDraw.fixtureVersion || 0) !== (draw.fixtureVersion || 0)) {
          deny('活动对阵或比分刚有变动，请返回刷新后再试');
        }
      }
      const mref = tx.collection('matches').doc(m._id);
      const cur = await readOptionalDoc(mref);
      if (!cur) deny('这场比分刚被撤销，请返回刷新后查看');
      if (fixtureSig(cur) !== baseSig) deny('比分刚有变动，请返回刷新后再撤销');
      const rref = tx.collection('requests').doc('sc_' + m._id);
      const rcur = await readOptionalDoc(rref);
      if (rcur && isOpenReq(rcur) && (!rcur.baseSig || rcur.baseSig === sigOf(cur))) {
        if (!open) deny('这场刚收到改分申请，请刷新后再试');
        if (rcur.status === 'processing' && rcur.claimedBy !== uid && !isStaleClaim(rcur)) deny('这场的改分申请正在处理中，请稍后再试');
      }
      const rm = [], vd = [];
      const dropDoc = async (id, bucket, mainReqHandled) => {
        const ref = tx.collection('matches').doc(id);
        const doc = id === m._id ? cur : await readOptionalDoc(ref);
        if (!doc) return;
        bucket.push(snapRemoved(doc));
        await ref.remove();
        const vref = tx.collection('verified').doc(id);
        if (await readOptionalDoc(vref)) await vref.remove();
        if (!mainReqHandled) {
          const pref = tx.collection('requests').doc('sc_' + id);
          const pdoc = await readOptionalDoc(pref);
          if (pdoc && isOpenReq(pdoc)) await pref.update({ data: { status: 'stale', handleNote: '比赛记录已作废', handledAt: db.serverDate() } });
        }
      };
      for (const id of recIds) await dropDoc(id, rm, id === m._id);
      for (const id of impIds) await dropDoc(id, vd, false);
      for (const c of confirmRows) {
        const cref = tx.collection('confirms').doc(c._id);
        if (await readOptionalDoc(cref)) await cref.remove();
      }
      if (rcur && isOpenReq(rcur)) {
        await rref.update({ data: { status: 'stale', handledBy: uid, handleNote: '管理员已撤销这场比赛', handledAt: db.serverDate() } });
      }
      if (dref && curDraw) {
        const luPatch = staleLineupPatch(Object.assign({ _id: m.drawId }, curDraw), afterMatches);
        await dropStaleLineups(tx, m.drawId, curDraw, luPatch);
        await dref.update({ data: Object.assign({ fixtureVersion: (curDraw.fixtureVersion || 0) + 1 }, luPatch || {}) });
      }
      removed = rm;
      voided = vd;
    });
  } catch (e) {
    if (open) await releaseHeld(pend._id);
    throw e;
  }
  for (const id of allIds) await db.collection('confirms').where({ matchId: id }).remove().catch(() => {});
  await logAction(Object.assign({ type: 'revoke', drawId: m.drawId, drawKey: m.drawKey, matchId: m._id, by: uid, reason: why, removed, voided }, !owner && admin ? { byAdmin: true } : {}));
  return { removed: removed.length, voided };
}

/* ---------- 报名 ---------- */
// 报名只能经云函数写入：参赛名取本人当前资料里的昵称，搭档按用户 ID 校验，客户端填的名字一律不用。
// （云函数会用「报名名 → 报名人 ID」来认定活动比赛的双方，名字能乱填就能冒充别人录分、确认、评价）
// 云函数写入的记录不会自动带 _openid，这里显式写入，和以前小程序端写的记录格式保持一致。
const suId = (drawId, uid) => 'su_' + md5(`${drawId}#${uid}`);

// 昵称是否只属于这个账号：别人正在用、以前用过的昵称都不行
async function nameOwnedBy(name, uid) {
  const [same, former] = await Promise.all([
    db.collection('players').where({ name, self: true }).limit(100).get(),
    db.collection('players').where({ formerNames: name, self: true }).limit(100).get(),
  ]);
  return !same.data.concat(former.data).some((p) => p._openid && p._openid !== uid);
}

async function signUp({ drawId, partnerId }, uid, addedBy, attempts = 0) {
  const draw = await loadDraw(drawId);
  if (draw.status && draw.status !== 'signup') deny('报名已截止');
  if (draw.endedAt) deny('这个活动已提前结束，不能再报名');
  const me = await profileOf(uid);
  if (!me || !me.name) deny('请先设置头像和昵称');
  if (!(await nameOwnedBy(me.name, uid))) deny('你的昵称和其他球友重复，请先到个人资料里改一个');
  const list = (await db.collection('signups').where({ drawId }).limit(1000).get()).data;
  if (list.some((s) => s._openid === uid)) return { already: true };
  if (list.some((s) => s.partnerId === uid)) deny('你的搭档已经帮你报名了');
  // 参赛名不能和名单里别人的名字重复（否则无法按名字区分是谁）
  const nameTaken = (n, id) => list.some((s) => (s.name === n && s._openid !== id) || (s.partner === n && s.partnerId !== id));
  if (nameTaken(me.name, uid)) deny('报名名单里已经有同名的球友，请先改昵称');

  const double = E.cfgOf(draw).type === 'double';
  if (E.soloSignup(draw) && partnerId) deny(E.isRedblue(draw) ? '红蓝对抗每人单独报名，不用选搭档' : '这个活动每人单独报名，搭档或队友在生成对阵时按水平分配');
  let partner = null;
  if (double && partnerId) {
    if (typeof partnerId !== 'string') deny('搭档不对');
    if (partnerId === uid) deny('不能选自己当搭档');
    if ((await memberOf(partnerId)).status !== 'active') deny('搭档还不是正式成员');
    const p = await profileOf(partnerId);
    if (!p || !p.name) deny('搭档还没有设置资料');
    if (!(await nameOwnedBy(p.name, partnerId))) deny(`搭档的昵称「${p.name}」和其他球友重复，请 TA 先改昵称`);
    if (list.some((s) => s._openid === partnerId || s.partnerId === partnerId)) deny(`${p.name} 已经报名了`);
    if (nameTaken(p.name, partnerId)) deny('报名名单里已经有和搭档同名的球友');
    partner = p;
  }
  // 组别：按个人资料里的性别校验（男子 / 女子组只收对应性别；混双的搭档必须一男一女）
  const cat = E.categoryOf(draw);
  if (cat) {
    const g = (p) => (p.gender === 'm' || p.gender === 'f' ? p.gender : '');
    const word = { m: '男', f: '女' };
    if (!g(me)) deny('这个活动按性别分组，请先在「编辑资料」里选择性别');
    if (cat !== 'mixed' && g(me) !== cat) deny(`这是${E.CATEGORIES[cat]}组活动，只有${word[cat]}球员可以报名`);
    if (partner) {
      if (!g(partner)) deny(`搭档「${partner.name}」还没有选择性别，请 TA 先在「编辑资料」里选择`);
      if (cat === 'mixed' && g(partner) === g(me)) deny('混双的搭档必须一男一女');
      if (cat !== 'mixed' && g(partner) !== cat) deny(`这是${E.CATEGORIES[cat]}组活动，搭档也要是${word[cat]}球员`);
    }
  }
  // 名额满了不拒绝：照常报名，排在名额之后的是候补（按报名先后，前面有人取消就自动递补）
  const newId = suId(drawId, uid);

  const data = {
    _id: newId, _openid: uid, drawId, name: me.name, level: typeof me.level === 'number' ? me.level : null,
    partner: partner ? partner.name : '', partnerId: partner ? partnerId : '',
    createdAt: db.serverDate(),
  };
  // 名单版本：每次报名 / 取消都递增，手动排对阵靠它发现名单变了；这里在事务里核对，期间名单变过就重新校验一遍
  let added;
  try {
    added = await db.runTransaction(async (tx) => {
      const drawRef = tx.collection('draws').doc(drawId);
      const current = await readOptionalDoc(drawRef);
      if (!current || current.deleted || (current.status && current.status !== 'signup')) deny('报名已截止');
      if (current.endedAt) deny('这个活动已提前结束，不能再报名'); // 读完活动之后刚被提前结束（提前结束不改 status）
      if ((current.settingsVersion || 0) !== (draw.settingsVersion || 0)) deny('活动规则刚有更新，请刷新后再试');
      if ((current.rosterVersion || 0) !== (draw.rosterVersion || 0)) {
        if (await readOptionalDoc(tx.collection('signups').doc(newId))) return false;
        return null;
      }
      await tx.collection('signups').add({ data });
      await drawRef.update({ data: { rosterVersion: (current.rosterVersion || 0) + 1 } });
      if (addedBy) await logAction({ type: 'adminAddSignup', drawId, by: addedBy, byAdmin: true, playerId: uid, partnerId: data.partnerId }, tx);
      return true;
    });
  } catch (e) { // 同一账号重复提交（_id 相同、事务冲突）：已经报上了就当「已报名」
    if (await readOptionalDoc(db.collection('signups').doc(newId))) return { already: true };
    throw e;
  }
  if (added === null) {
    if (attempts >= 2) deny('名单刚有更新，请刷新后再试');
    return signUp({ drawId, partnerId }, uid, addedBy, attempts + 1);
  }
  if (!added) return { already: true };
  // 写入后重新读名单，按库里的报名时间算是不是候补（两人同时抢最后一个名额时，提示和实际排队一致）
  const now = (await db.collection('signups').where({ drawId }).limit(1000).get()).data;
  return { ok: true, waiting: !!E.waitingOf(now, E.capacityOf(draw))[newId] };
}

async function adminAddSignup({ drawId, playerId, partnerId }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以添加球员');
  if (typeof playerId !== 'string' || (await memberOf(playerId)).status !== 'active') deny('请选择已加入的正式成员');
  return signUp({ drawId, partnerId }, playerId, uid);
}

// 管理员取消别人的报名（2026-12-01 用户要求，和代报名配套）：只在报名中、没提前结束时；按报名记录整条删（双打连同搭档），
//   一次可以取消多条，在同一个事务里删、递增名单版本，候补照旧按 E.waitingOf 自动递补。不用填原因，留档 type: 'adminRemoveSignup'。
//   已经删掉的（别人刚取消了）跳过，不算失败。
async function adminRemoveSignup({ drawId, signupIds }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以取消别人的报名');
  const ids = Array.isArray(signupIds) ? [...new Set(signupIds.filter((x) => typeof x === 'string' && x))] : [];
  if (!ids.length || ids.length > 200) deny('请选择要取消的报名');
  const draw = await loadDraw(drawId);
  if (draw.status && draw.status !== 'signup') deny('对阵表已经生成，不能直接取消报名；请按退赛处理');
  if (draw.endedAt) deny('这个活动已提前结束，不能再修改报名');
  const removed = await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const current = await readOptionalDoc(ref);
    if (!current || current.deleted || (current.status && current.status !== 'signup')) deny('对阵表已经生成，不能直接取消报名；请按退赛处理');
    if (current.endedAt) deny('这个活动已提前结束，不能再修改报名');
    const out = [];
    for (const id of ids) {
      const s = await readOptionalDoc(tx.collection('signups').doc(id));
      if (!s || s.drawId !== drawId) continue;
      await tx.collection('signups').doc(id).remove();
      out.push({ playerId: s._openid || '', partnerId: s.partnerId || '', name: s.name || '', partner: s.partner || '' });
    }
    if (out.length) {
      await ref.update({ data: { rosterVersion: (current.rosterVersion || 0) + 1 } });
      await logAction({ type: 'adminRemoveSignup', drawId, by: uid, byAdmin: true, removed: out }, tx);
    }
    return out;
  });
  return { removed: removed.length };
}

// 报名阶段可以直接取消（连同搭档）；签表生成后要走退赛申请
async function cancelSignup({ drawId }, uid) {
  const draw = await loadDraw(drawId);
  if (draw.status && draw.status !== 'signup') deny('对阵表已经生成，不能直接取消报名；请在活动页提交退赛申请');
  if (draw.endedAt) deny('这个活动已提前结束，不能再修改报名');
  const mine = (await db.collection('signups').where({ drawId, _openid: uid }).get()).data;
  if (!mine.length) {
    const asPartner = await db.collection('signups').where({ drawId, partnerId: uid }).limit(1).get();
    if (asPartner.data.length) deny('是搭档帮你报的名，请让 TA 取消');
    return { removed: 0 };
  }
  let removed = 0;
  await db.runTransaction(async (tx) => {
    removed = 0;
    const ref = tx.collection('draws').doc(drawId);
    const current = await readOptionalDoc(ref);
    if (!current || current.deleted || (current.status && current.status !== 'signup')) deny('对阵表已经生成，不能直接取消报名；请在活动页提交退赛申请');
    if (current.endedAt) deny('这个活动已提前结束，不能再修改报名'); // 读完活动之后刚被提前结束
    // 只删自己的报名、递增名单版本（让手动排对阵发现名单变了）；不要求版本没变，别人同时报名不影响取消
    for (const s of mine) {
      const sref = tx.collection('signups').doc(s._id);
      if (!(await readOptionalDoc(sref))) continue; // 连点两次 / 管理员刚移除：已经取消了，不报错
      await sref.remove();
      removed++;
    }
    if (removed) await ref.update({ data: { rosterVersion: (current.rosterVersion || 0) + 1 } });
  });
  return { removed };
}

/* ---------- 个人资料 ---------- */
// 只能经云函数保存：服务端检查昵称不和别人重复（正在用的、以前用过的都不行），照片只认本人 avatars/ 目录下的 fileID。
// 昵称会参与「参赛名 → 用户 ID」的对应，所以重名检查不能放在前端。
const NAME_MAX = 10;
const isOtherUser = (uid) => (p) => !!p._openid && p._openid !== uid;
// 公开展示授权（players.shown，2026-11-20 审核要求「获得用户知情及授权」后才向其他成员展示昵称和照片）：
//   true 本人同意在排行、战绩、活动名单、球员主页向其他成员展示昵称和照片；false / 没有 = 没同意。
//   没同意：照片不下发给任何人（dataset / 网关 / photoUrls 都去掉）、不能上传照片，排行榜里不显示（小程序端过滤）。
//   只能由本人经 saveProfile / setShown 写入，shownAt 记最近一次改动的时间。不强制：不同意也能设置资料、报名、录分，之后可以随时开关。
const isShown = (p) => !!p && p.shown === true;
// 公开展示说明的版本（players.shownVer）：2 = 2026-11-26 加了「成员保存的对阵图、复制的排班文字里也会有你的昵称和照片，可能被转发到小程序以外」。
//   只有同意了第 2 版的人，名字和照片才进可以存相册的图 / 复制出去的文字（小程序端 pkg-tools/utils/mask.js 判断）；小程序里的展示照旧只看 shown。
//   前端带上「给用户看的是第几版说明」，云端只认 2，其他（旧版小程序不带）一律记 1；同意过新版的不会被旧版小程序降回 1。不同意记 0。
const SHOWN_VER = 2;
const shownVerOf = (v) => (v === SHOWN_VER ? SHOWN_VER : 1);
const shownPatch = (mine, on, ver) => {
  if (on === false) return !mine || mine.shown !== false ? { shown: false, shownVer: 0, shownAt: db.serverDate() } : null;
  const want = Math.max(shownVerOf(ver), mine && mine.shown === true ? (mine.shownVer || 1) : 0);
  return !mine || mine.shown !== true || (mine.shownVer || 1) < want ? { shown: true, shownVer: want, shownAt: db.serverDate() } : null;
};

const DEFAULT_RATING_START = 2.5;
async function hasRatedMatch(uid, names) {
  const nameList = Array.from(new Set((Array.isArray(names) ? names : [names]).filter((x) => typeof x === 'string' && x)));
  const nameSet = new Set(nameList);
  const qs = [
    allDocs('matches', { aIds: uid }),
    allDocs('matches', { bIds: uid }),
  ];
  nameList.forEach((n) => {
    qs.push(allDocs('matches', { a: n }));
    qs.push(allDocs('matches', { b: n }));
  });
  const rs = await Promise.all(qs);
  const map = {};
  rs.forEach((rows) => rows.forEach((m) => { map[m._id] = m; }));
  const slotHit = (arr, ids) => (arr || []).some((n, i) => {
    const id = Array.isArray(ids) ? ids[i] : '';
    return id === uid || (!id && !!n && nameSet.has(n));
  });
  const cand = Object.values(map).filter((m) => {
    if (m.walkover || (m.outcome && m.outcome !== 'normal')) return false;
    return slotHit(m.a, m.aIds) || slotHit(m.b, m.bIds);
  });
  if (!cand.length) return false;
  const drawIds = [...new Set(cand.map((m) => m.drawId).filter(Boolean))];
  const [vmap, drawList] = await Promise.all([
    verifiedMap(cand.map((m) => m._id)),
    drawIds.length ? byIds('draws', drawIds) : Promise.resolve([]),
  ]);
  const del = new Set(drawList.filter((d) => d && d.deleted).map((d) => d._id));
  return cand.some((m) => (!m.drawId || !del.has(m.drawId)) && OF.statusOf(m, vmap) === 'official');
}

async function saveProfile({ name, avatar, level, gender, shown, shownVer, freeAt }, uid) {
  const nm = typeof name === 'string' ? name.trim() : '';
  if (!nm) deny('请填写昵称');
  if (nm.length > NAME_MAX) deny(`昵称最多 ${NAME_MAX} 个字`);
  if (/[\u0000-\u001f\u007f]/.test(nm)) deny('昵称里有不支持的字符');
  if (gender !== 'm' && gender !== 'f') deny('请选择性别'); // 性别必填（男 / 女），没有「不公开」
  const col = db.collection('players');
  const [same, former, mineR] = await Promise.all([
    col.where({ name: nm, self: true }).limit(100).get(),
    col.where({ formerNames: nm, self: true }).limit(100).get(),
    col.where({ _openid: uid, self: true }).limit(100).get(),
  ]);
  if (same.data.some(isOtherUser(uid))) deny('这个昵称已经被其他球友使用了，换一个吧');
  if (former.data.some(isOtherUser(uid))) deny('这个昵称是其他球友以前用过的，为避免混淆请换一个');
  const docs = mineR.data.sort((a, b) => tsOf(a) - tsOf(b));
  const mine = docs[0] || null;
  if (!mine || mine.name !== nm) {
    const nickErr = E.nickError(nm);
    if (nickErr) deny(nickErr);
    await requireSafeText(nm, uid, '昵称');
  }
  // 旧头像（没经过检测）只保留原值，不展示；旧版客户端不能借这里换照片。
  const av = mine && mine.avatar || '';
  if (typeof avatar === 'string' && avatar && avatar !== av) deny('请升级小程序后在资料页上传照片'); // 照片改走 setPhoto（要过图片检测）
  const lv = typeof level === 'number' && E.LEVELS.indexOf(level) >= 0 ? level : null;
  const data = { name: nm, avatar: av, level: lv, gender, updatedAt: db.serverDate() };
  // 已有正式计分比赛后再改自评等级（或改名）：锁定首次参赛时的起始等级快照（startLevel），避免事后改资料回溯篡改历史起点或反向炸鱼
  if (mine && typeof mine.startLevel !== 'number' && ((mine.level != null ? mine.level : null) !== lv || (mine.name && mine.name !== nm)) &&
      await hasRatedMatch(uid, [mine.name].concat(mine.formerNames || []))) {
    data.startLevel = typeof mine.level === 'number' ? mine.level : DEFAULT_RATING_START;
  }
  if (typeof shown === 'boolean') Object.assign(data, shownPatch(mine, shown, shownVer) || {});
  if (Array.isArray(freeAt)) data.freeAt = E.freeTimesOf(freeAt); // 常打时间：旧版小程序、没改过的不带，不动
  let savedDoc = mine;
  if (mine) {
    // 改名：旧昵称记进 formerNames，留给本人（历史记录按用户 ID 跟着走，昵称只是展示）
    if (mine.name && mine.name !== nm) {
      const fn = (mine.formerNames || []).filter((n) => n !== nm);
      if (fn.indexOf(mine.name) < 0) fn.push(mine.name);
      data.formerNames = fn.slice(-10);
    }
    await col.doc(mine._id).update({ data });
    for (const d of docs.slice(1)) await col.doc(d._id).remove().catch(() => {}); // 网络重试多出来的重复资料
  } else {
    const id = 'pf_' + md5('profile:' + uid).slice(0, 24);
    try {
      await col.add({ data: Object.assign({ _id: id, _openid: uid, self: true, createdAt: db.serverDate() }, data) });
      savedDoc = { _id: id, _openid: uid, self: true };
    } catch (e) { // 并发首次保存或管理员刚补建了资料：按已有记录更新，避免生成重复资料
      const now = await profileOf(uid);
      if (!now) throw e;
      await col.doc(now._id).update({ data });
      savedDoc = now;
    }
  }
  // 成员名单里的昵称跟着资料昵称走，两边保持一致；只更新已有的成员记录，不新建
  await db.collection('members').where({ _id: uid, name: _.neq(nm) }).update({ data: { name: nm } }).catch(() => {});
  return { profile: publicPlayer(Object.assign({}, savedDoc || {}, data, { updatedAt: Date.now() }), uid) };
}

// 公开展示授权：开启 / 关闭（启动时的授权弹窗、资料页的勾选）。关闭后照片保留但不再下发，重新开启后恢复显示
async function setShown({ on, ver }, uid) {
  if (typeof on !== 'boolean') deny('参数不对');
  const me = await profileOf(uid);
  if (!me) deny('请先设置昵称和性别');
  const patch = shownPatch(me, on, ver);
  if (patch) await db.collection('players').doc(me._id).update({ data: Object.assign(patch, { updatedAt: db.serverDate() }) });
  return { shown: on, shownVer: patch ? patch.shownVer : (on ? (me.shownVer || 1) : 0) };
}

/* ---------- 球员照片 ---------- */
// 本人上传 1080×1080 的正方形照片（小程序端裁剪、缩放），云存储路径 avatars/<用户 ID>/<文件名>.jpg。
// 交给微信异步图片检测（mediaCheckAsync，结果经消息推送 wxa_media_check 回到本云函数），只有明确 pass 才公开：
//   players.photo  服务端 player-photos/<用户 ID>/ 内已通过检测的不可变快照 fileID，其他球友只能看到这一张（经 photoUrls 换 30 分钟临时链接）
//   avatar_checks（仅管理端可读写）：_id = 检测的 trace_id
//     { uid, fileID, status: checking 检测中 / pass / reject 未通过 / error 检测出错 / replaced 被新照片取代, at, createdAt, checkedAt, label }
// 换照片：新照片通过检测后才替换，旧照片文件随即删除；没通过的照片文件直接删除。检测中、没通过的状态只有本人能看到。
// players.avatar 是以前上传、没经过检测的旧照片：保留原值，不再展示。
// 缩略图（2026-11-20）：服务端从检测用的那份快照缩出 320×320 的 JPG（player-photos/<用户 ID>/<快照名>-s.jpg，avatar_checks.thumb），
//   它是同一张图缩小出来的，跟着快照的检测结果一起公开 / 删除，不单独检测。通过后写 players.photoThumb（内部字段，不下发）。
//   photoUrls 默认发缩略图的链接（键仍是 players.photo），full 为 true 时发原图（点开看大图）；以前没有缩略图的照片在 photoUrls 里补做。
const PHOTO_DIR = 'avatars';
const PHOTO_URL_AGE = 30 * 60;      // 临时链接 30 分钟
const PHOTO_DAY_MAX = 10;           // 每人 24 小时内最多提交 10 次检测
const PHOTO_SCENE = 1;              // 检测场景：资料
const PHOTO_CHECK_MAX_MS = 60 * 60 * 1000; // 检测超过 1 小时还没结果（微信漏推、结果丢失）：判为出错，让本人重新上传
const EARLY = 'early-';             // 检测结果比检测记录先到时，先存在 avatar_checks 的 early-<trace_id>，setPhoto 写完记录后接着处理
const THUMB = 320;                  // 缩略图边长：头像最大显示 168rpx，最清晰的手机上约 290 像素
const THUMB_QUALITY = 85;
const THUMB_FILL_MAX = 3;           // 每次 photoUrls 最多给 3 张旧照片补做缩略图（其余先发原图，下次再补）
const thumbFailed = new Set();      // 解码失败的旧照片：本实例内不再重试
const escRe = (x) => String(x).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// anyEnv：检测推送里用。推送不是小程序端调用，上下文里可能没有环境 ID；检测记录里的 fileID 是服务端自己复制出来的，
// 提交时已经核对过环境，这里只核对目录和用户 ID（否则会把通过的照片当成路径不对而删掉）
function photoPathOk(fileID, uid, dir = PHOTO_DIR, anyEnv = false) {
  if (typeof fileID !== 'string') return false;
  const env = cloud.getWXContext().ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE || '';
  const m = new RegExp(`^cloud://([^./]+)\\.[^/]+/${dir}/${escRe(uid)}/[\\w-]{1,64}\\.jpg$`).exec(fileID);
  return !!m && (anyEnv || (!!env && m[1] === env));
}
async function removeFiles(list) {
  const ids = list.filter(Boolean);
  if (!ids.length) return;
  try { await cloud.deleteFile({ fileList: ids }); } catch (e) { console.error('删除照片文件失败', ids, e && (e.errMsg || e.message)); }
}
async function tempUrls(ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const r = await cloud.getTempFileURL({ fileList: ids.slice(i, i + 50).map((fileID) => ({ fileID, maxAge: PHOTO_URL_AGE })) });
    (r.fileList || []).forEach((f) => { if (f.status === 0 && f.tempFileURL) out[f.fileID] = f.tempFileURL; });
  }
  return out;
}
// 把 JPG 居中取正方形，按块平均缩成 THUMB×THUMB，再编码成 JPG（纯 JS，见 vendor/jpeg-js；解码失败抛错）
function makeThumb(buf) {
  const J = require('./vendor/jpeg-js');
  const img = J.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 12, maxMemoryUsageInMB: 128 });
  const { width: w, height: h, data } = img;
  if (!w || !h) throw new Error('empty image');
  const s = Math.min(w, h), x0 = Math.floor((w - s) / 2), y0 = Math.floor((h - s) / 2);
  const span = (i) => { const a = Math.floor(i * s / THUMB); return [a, Math.max(a + 1, Math.floor((i + 1) * s / THUMB))]; };
  const cols = Array.from({ length: THUMB }, (_x, i) => span(i));
  const out = Buffer.alloc(THUMB * THUMB * 4);
  for (let oy = 0; oy < THUMB; oy++) {
    const [ya, yb] = span(oy);
    for (let ox = 0; ox < THUMB; ox++) {
      const [xa, xb] = cols[ox];
      let r = 0, g = 0, b = 0;
      for (let y = ya; y < yb; y++) {
        let k = ((y0 + y) * w + x0 + xa) * 4;
        for (let x = xa; x < xb; x++, k += 4) { r += data[k]; g += data[k + 1]; b += data[k + 2]; }
      }
      const n = (yb - ya) * (xb - xa), o = (oy * THUMB + ox) * 4;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = 255;
    }
  }
  return J.encode({ data: out, width: THUMB, height: THUMB }, THUMB_QUALITY).data;
}
// 缩略图存到快照旁边（客户端不可读写的 player-photos/）；做不出来返回 ''，照常用原图
async function saveThumb(fileContent, uid, base) {
  let id = '';
  try {
    id = (await cloud.uploadFile({ cloudPath: `player-photos/${uid}/${base}-s.jpg`, fileContent: makeThumb(fileContent) })).fileID;
    if (photoPathOk(id, uid, 'player-photos')) return id;
    await removeFiles([id]);
  } catch (e) { console.warn('[照片] 缩略图生成失败', e && (e.errMsg || e.message)); }
  return '';
}
// 以前没有缩略图的已公开照片：补做一张，照片在这期间没换才记上（换了就删掉刚做的）
async function fillThumb(p) {
  const m = /\/([\w-]{1,62})\.jpg$/.exec(p.photo);
  if (!m || thumbFailed.has(p.photo)) return '';
  let id = '';
  try { id = await saveThumb((await cloud.downloadFile({ fileID: p.photo })).fileContent, p._openid, m[1]); } catch (e) {}
  if (!id) { thumbFailed.add(p.photo); return ''; }
  const kept = await photoTransaction(async (tx) => {
    const ref = tx.collection('players').doc(p._id);
    const cur = await readOptionalDoc(ref);
    if (!cur || cur.photo !== p.photo) return false;
    if (cur.photoThumb !== id) await ref.update({ data: { photoThumb: id } });
    return true;
  }).catch(() => null);
  // 只有确认照片已经换了 / 清了才删。事务失败（同时有人在补同一张）不删：几个请求补的是同一个路径，删了会把别人刚记上的缩略图删掉
  if (kept === false) await removeFiles([id]);
  return kept ? id : '';
}
// 所有照片状态转换在同一个球员文档上串行化；事务中只做数据库操作。
async function photoTransaction(fn) {
  let result;
  await db.runTransaction(async (tx) => { result = await fn(tx); });
  return result;
}
async function replacePending(tx, p) {
  if (!p || !p.photoTrace) return [];
  const ref = tx.collection('avatar_checks').doc(p.photoTrace);
  const c = await readOptionalDoc(ref);
  if (!c || c.status !== 'checking') return [];
  await ref.update({ data: { status: 'replaced', checkedAt: db.serverDate() } });
  return [c.fileID, c.thumb];
}
async function clearPhoto(p, actor) {
  const result = await photoTransaction(async (tx) => {
    const ref = tx.collection('players').doc(p._id);
    const current = await readOptionalDoc(ref);
    if (!current) return { files: [], removed: false }; // 资料已经不在了：没有照片可清
    const files = await replacePending(tx, current);
    await ref.update({ data: { photo: '', photoThumb: '', photoRequest: crypto.randomBytes(16).toString('hex'), photoTrace: '', updatedAt: db.serverDate() } });
    if (actor) {
      await tx.collection('requests').doc('photo-' + crypto.randomBytes(16).toString('hex')).set({ data: {
        type: 'adminPhoto', target: p._openid, by: actor, byAdmin: true, from: current.photo || '', status: 'done', createdAt: db.serverDate(), handledAt: db.serverDate(),
      } });
    }
    return { files: files.concat(current.photo || [], current.photoThumb || []), removed: !!(current.photo || files.some(Boolean)) };
  });
  await removeFiles(result.files);
  return { removed: result.removed };
}
async function submitMediaCheck(url, uid) {
  let timer;
  const timeout = new Promise((_r, reject) => { timer = setTimeout(() => reject(new Error('timeout')), SEC_TIMEOUT_MS); });
  try {
    const r = await Promise.race([cloud.openapi.security.mediaCheckAsync({ mediaUrl: url, mediaType: 2, version: 2, scene: PHOTO_SCENE, openid: uid }), timeout]);
    const code = r && (r.errCode !== undefined ? r.errCode : r.errcode);
    const trace = r && (r.traceId || r.trace_id);
    return (code && code !== 0) || typeof trace !== 'string' || !trace ? '' : trace;
  } catch (e) {
    console.error('图片检测提交失败', e && (e.errMsg || e.message), e && (e.errCode !== undefined ? e.errCode : e.errcode));
    return '';
  } finally { clearTimeout(timer); }
}

// 本人提交新照片（fileID 由小程序端上传后带来），或 fileID 为空表示删除照片、改回首字圆
async function setPhoto({ fileID }, uid) {
  const me = await profileOf(uid);
  if (!me) deny('请先设置昵称和性别，再上传照片');
  if (fileID === '') { await clearPhoto(me); return { state: '' }; }
  if (!isShown(me)) deny('照片会展示给其他成员，请先同意公开展示后再上传');
  if (!photoPathOk(fileID, uid)) deny('照片位置不对，请重新选择');
  const col = db.collection('avatar_checks');
  if ((await col.where({ sourceID: fileID }).count()).total) deny('这张照片已经提交过了');
  const request = crypto.randomBytes(16).toString('hex');
  const oldFiles = await photoTransaction(async (tx) => {
    const ref = tx.collection('players').doc(me._id);
    const p = await readOptionalDoc(ref);
    if (!p) deny('请先设置昵称和性别，再上传照片');
    const attempts = (p.photoAttempts || []).filter((x) => x.at > Date.now() - 24 * 3600 * 1000);
    if (attempts.some((x) => x.fileID === fileID)) deny('这张照片已经提交过了');
    if (attempts.length >= PHOTO_DAY_MAX) deny('今天换照片的次数太多了，明天再试');
    const files = await replacePending(tx, p);
    await ref.update({ data: { photoRequest: request, photoTrace: '', photoAttempts: attempts.concat({ fileID, at: Date.now() }) } });
    return files;
  }).catch(async (e) => {
    if (e instanceof Deny && /次数太多/.test(e.message)) await removeFiles([fileID]);
    throw e;
  });
  await removeFiles(oldFiles);
  let snapshot = '', thumb = '', trace = '';
  try {
    // 客户端可覆盖自己的上传文件，故先复制到客户端不可读写的目录，检测和发布始终使用这个不可变快照。
    const { fileContent } = await cloud.downloadFile({ fileID });
    snapshot = (await cloud.uploadFile({ cloudPath: `player-photos/${uid}/${request}.jpg`, fileContent })).fileID;
    if (!photoPathOk(snapshot, uid, 'player-photos')) throw new Error('invalid snapshot');
    thumb = await saveThumb(fileContent, uid, request); // 从同一份内容缩出来，跟着这次检测结果走
    const url = (await tempUrls([snapshot]))[snapshot];
    if (url) trace = await submitMediaCheck(url, uid);
    console.log('[照片检测提交]', JSON.stringify({ trace }));
    if (!trace) throw new Error('media check unavailable');
    const active = await photoTransaction(async (tx) => {
      const ref = tx.collection('players').doc(me._id);
      const p = await readOptionalDoc(ref);
      const current = !!p && p.photoRequest === request;
      await tx.collection('avatar_checks').doc(trace).set({ data: {
        uid, playerId: me._id, sourceID: fileID, fileID: snapshot, thumb, request,
        status: current ? 'checking' : 'replaced', at: Date.now(), createdAt: db.serverDate(),
      } });
      if (current) await ref.update({ data: { photoTrace: trace } });
      return current;
    });
    if (!active) await removeFiles([snapshot, thumb]);
    // 检测结果已经先到了（推送比上面的记录先写入）：现在补处理，结果不会丢（读出错再读一次）
    const early = await getPhotoCheck(EARLY + trace).catch(() => getPhotoCheck(EARLY + trace));
    if (early) {
      if (active) await settleCheck(trace, early.result, early.label);
      try { await db.collection('avatar_checks').doc(EARLY + trace).remove(); } catch (e) {}
      const now = await getPhotoCheck(trace);
      if (now && now.status === 'pass') return { state: '', pending: snapshot };
      if (now && now.status !== 'checking') return { state: now.status === 'replaced' ? '' : now.status };
    }
    return active ? { state: 'checking', pending: snapshot } : { state: '' }; // pending：通过后会成为 players.photo 的那份（只给本人，前端用来认出「这就是我刚传的」）
  } catch (e) {
    // 检测记录已经写进去了才出错的（比如接着查提前到的结果时超时）：结果照样会推送过来，文件不能删，不然通过后头像是坏的。
    // 连记录写没写进去都读不到时也不删：多留一个没人用的文件，好过头像打不开
    let rec = null, unknown = false;
    if (trace) { try { rec = await getPhotoCheck(trace); } catch (x) { unknown = true; } }
    console.error('[照片] 上传出错', JSON.stringify({ trace, state: rec ? rec.status : '', unknown }), e && (e.errMsg || e.message));
    if (rec && rec.status === 'checking') return { state: 'checking', pending: snapshot };
    if (rec && rec.status === 'pass') return { state: '', pending: snapshot };
    if (!unknown) await removeFiles([snapshot, thumb]);
    deny('照片暂时无法完成安全检测，请稍后再试');
  } finally { await removeFiles([fileID]); }
}

// 微信图片检测结果：状态、请求版本和公开照片在同一事务内更新，重复或过期回调不能恢复已清除的照片。
async function getPhotoCheck(trace) {
  try { const r = await db.collection('avatar_checks').doc(trace).get(); return (r && r.data) || null; }
  catch (e) {
    if (isNotFoundErr(e)) return null;
    throw e;
  }
}
// 处理一次检测结果（推送到达，或 setPhoto 发现结果已经先到）：只处理仍在 checking 的记录
async function settleCheck(trace, status, label) {
  const files = await photoTransaction(async (tx) => {
    const check = tx.collection('avatar_checks').doc(trace);
    const c = await readOptionalDoc(check);
    if (!c || c.status !== 'checking') return [];
    const ref = tx.collection('players').doc(c.playerId);
    const p = await readOptionalDoc(ref);
    const current = p && p.self && p._openid === c.uid && p.photoRequest === c.request && p.photoTrace === trace;
    const publish = current && status === 'pass' && photoPathOk(c.fileID, c.uid, 'player-photos', true);
    console.log('[照片检测处理]', JSON.stringify({ trace, status, current: !!current, publish: !!publish }));
    await check.update({ data: { status: current ? status : 'replaced', label: Number(label) || 0, checkedAt: db.serverDate() } });
    if (current) await ref.update({ data: Object.assign({ photoTrace: '', updatedAt: db.serverDate() }, publish ? { photo: c.fileID, photoThumb: c.thumb || '' } : {}) });
    return publish ? [p.photo, p.photoThumb].filter((f) => f && f !== c.fileID && f !== c.thumb) : [c.fileID, c.thumb];
  });
  await removeFiles(files);
}
async function onMediaCheck(ev) {
  const trace = ev.trace_id || ev.traceId;
  if (typeof trace !== 'string' || !trace || trace.indexOf(EARLY) === 0) return 'success';
  const res = ev.result || {};
  const code = ev.errcode !== undefined ? ev.errcode : ev.errCode;
  const status = code && code !== 0 ? 'error' : res.suggest === 'pass' ? 'pass' : 'reject';
  const label = Number(res.label) || 0;
  let rec = await getPhotoCheck(trace);
  console.log('[照片检测记录]', JSON.stringify({ trace, found: !!rec, state: rec ? rec.status : '' }));
  if (!rec) {
    // 记录还没写入（setPhoto 刚拿到 trace_id）：先把结果存下来，setPhoto 写完记录后会接着处理。
    // 存完再查一次：期间 setPhoto 已经写好记录的，这里直接处理（两边重复处理时，第二次因为不再是 checking 而跳过）
    await db.collection('avatar_checks').doc(EARLY + trace).set({ data: { status: 'early', result: status, label, at: Date.now(), createdAt: db.serverDate() } });
    rec = await getPhotoCheck(trace);
    if (!rec) return 'success';
  }
  if (rec.kind === 'banner') { await settleBanner(trace, status, label); return 'success'; }
  if (rec.status !== 'checking' || !rec.playerId || !rec.request) return 'success'; // 以前版本的球拍照片检测（kind: 'racket'，没有 playerId）不再处理
  await settleCheck(trace, status, label);
  return 'success';
}

/* ---------- 活动首页轮播图（2026-12-27 用户要求） ---------- */
// 只有管理员能传、换冠军、排顺序、删除；所有人只看得到检测通过的。文件和球员照片同一套：客户端传到 avatars/<本人>/，
//   服务端复制到客户端不可读写的 banners/<本人>/ 再检测，只认明确 pass。
//   banners（仅管理端可读写）：{ uid, fileID, trace, status: checking / pass / reject / error, drawId 显示哪个活动的冠军（可空）, order 大的在前, at }
//   冠军名字不存：小程序按活动现在的对阵算，改了比分、删了活动自动跟着变
const BANNERS = 'banners', BANNER_MAX = 6;
async function settleBanner(trace, status, label) {
  const files = await photoTransaction(async (tx) => {
    const check = tx.collection('avatar_checks').doc(trace);
    const c = await readOptionalDoc(check);
    if (!c || c.kind !== 'banner' || c.status !== 'checking') return [];
    const ref = tx.collection(BANNERS).doc(c.bannerId);
    const b = await readOptionalDoc(ref);
    const current = !!b && b.trace === trace && b.status === 'checking';
    const pass = current && status === 'pass' && photoPathOk(c.fileID, c.uid, BANNERS, true);
    await check.update({ data: { status: current ? status : 'replaced', label: Number(label) || 0, checkedAt: db.serverDate() } });
    if (current) await ref.update({ data: pass ? { status: 'pass' } : { status: status === 'error' ? 'error' : 'reject', fileID: '' } });
    return pass ? [] : [c.fileID];
  });
  await removeFiles(files);
}
async function bannerDraw(drawId) {
  if (drawId === undefined || drawId === '') return '';
  const d = typeof drawId === 'string' ? await getDoc('draws', drawId) : null;
  if (!d || d.deleted) deny('这个活动已经不在了，请重新选择');
  return drawId;
}
async function bannerOf(id) {
  const b = typeof id === 'string' && id ? await getDoc(BANNERS, id) : null;
  if (!b) deny('这张照片已经不在了，请刷新');
  return b;
}
async function bannerAdd({ fileID, drawId }, uid) {
  if (!photoPathOk(fileID, uid)) deny('照片位置不对，请重新选择');
  let snapshot = '', id = '', saved = false;
  try {
    const link = await bannerDraw(drawId);
    const live = (await allDocs(BANNERS, {})).filter((b) => b.status === 'pass' || b.status === 'checking');
    if (live.length >= BANNER_MAX) deny(`最多放 ${BANNER_MAX} 张，请先删掉一张`);
    id = crypto.randomBytes(16).toString('hex');
    const { fileContent } = await cloud.downloadFile({ fileID });
    snapshot = (await cloud.uploadFile({ cloudPath: `${BANNERS}/${uid}/${id}.jpg`, fileContent })).fileID;
    if (!photoPathOk(snapshot, uid, BANNERS)) throw new Error('invalid snapshot');
    const url = (await tempUrls([snapshot]))[snapshot];
    const trace = url ? await submitMediaCheck(url, uid) : '';
    if (!trace) throw new Error('media check unavailable');
    const now = Date.now();
    await db.collection(BANNERS).doc(id).set({ data: { uid, fileID: snapshot, trace, status: 'checking', drawId: link, order: now, at: now, createdAt: db.serverDate() } });
    // 两位管理员同时传：写进去之后再数一次，超了就撤掉自己这张（都先写后数，至少有一方数得到）
    if ((await allDocs(BANNERS, {})).filter((b) => b.status === 'pass' || b.status === 'checking').length > BANNER_MAX) deny(`最多放 ${BANNER_MAX} 张，请先删掉一张`);
    await db.collection('avatar_checks').doc(trace).set({ data: { kind: 'banner', bannerId: id, uid, fileID: snapshot, status: 'checking', at: now, createdAt: db.serverDate() } });
    saved = true;
    // 检测结果已经先到了：现在补处理（读出错再读一次）
    const early = await getPhotoCheck(EARLY + trace).catch(() => getPhotoCheck(EARLY + trace));
    if (early) {
      await settleBanner(trace, early.result, early.label);
      try { await db.collection('avatar_checks').doc(EARLY + trace).remove(); } catch (e) {}
    }
    return { id };
  } catch (e) {
    // 照片和检测记录都写好了才出错的：照常等推送，不撤（和 setPhoto 一样；一直等不到的 1 小时后判为出错）
    if (saved) { console.error('[轮播图] 查提前到的结果出错', e && (e.errMsg || e.message)); return { id }; }
    await removeFiles([snapshot]);
    if (snapshot) { try { await db.collection(BANNERS).doc(id).remove(); } catch (x) {} }
    if (e instanceof Deny) throw e;
    console.error('[轮播图] 上传失败', e && (e.errMsg || e.message));
    return deny('照片暂时无法完成安全检测，请稍后再试');
  } finally { await removeFiles([fileID]); }
}
async function bannerSet({ id, drawId }) {
  const b = await bannerOf(id);
  if (b.status !== 'pass' && b.status !== 'checking') deny('这张照片没通过检测，请重新上传');
  await db.collection(BANNERS).doc(id).update({ data: { drawId: await bannerDraw(drawId) } });
  return {};
}
// 往前挪一位：和前面那张换 order
async function bannerMove({ id }) {
  const list = (await allDocs(BANNERS, {})).sort(bannerOrder);
  const i = list.findIndex((b) => b._id === id);
  if (i < 0) deny('这张照片已经不在了，请刷新');
  if (i === 0) return {};
  const [a, b] = [list[i - 1], list[i]];
  await photoTransaction(async (tx) => {
    const ra = tx.collection(BANNERS).doc(a._id), rb = tx.collection(BANNERS).doc(b._id);
    const ca = await readOptionalDoc(ra), cb = await readOptionalDoc(rb); // 按事务里读到的换：另一位管理员可能刚挪过
    if (!ca || !cb) deny('照片刚有变化，请刷新');
    if (bannerOrder(ca, cb) > 0) return; // 已经在前面了
    await ra.update({ data: { order: cb.order } });
    await rb.update({ data: { order: ca.order === cb.order ? ca.order + 1 : ca.order } });
  });
  return {};
}
async function bannerRemove({ id }, uid) {
  const b = await bannerOf(id);
  await db.collection(BANNERS).doc(id).remove();
  await removeFiles([b.fileID]);
  await logAction({ type: 'bannerRemove', target: id, by: uid, byAdmin: true });
  return {};
}
const bannerOrder = (a, b) => (b.order || 0) - (a.order || 0) || (a._id < b._id ? -1 : 1);
// 所有人：检测通过的；管理员带 manage: true：连检测中、没通过的一起（检测超过 1 小时没结果的判为出错）
async function bannerList({ manage }, uid) {
  if (manage === true && !isAdmin(uid)) deny('只有管理员可以操作');
  const all = manage === true;
  let list = (await allDocs(BANNERS, all ? {} : { status: 'pass' })).sort(bannerOrder);
  if (all) {
    const late = list.filter((b) => b.status === 'checking' && Date.now() - (b.at || 0) > PHOTO_CHECK_MAX_MS);
    for (const b of late) await settleBanner(b.trace, 'error', 0);
    if (late.length) list = (await allDocs(BANNERS, {})).sort(bannerOrder);
  }
  const urls = await tempUrls(list.map((b) => b.fileID).filter(Boolean));
  return { list: list.filter((b) => all || urls[b.fileID]).map((b) => Object.assign({ id: b._id, drawId: b.drawId || '', url: urls[b.fileID] || '' }, all ? { status: b.status } : {})), max: BANNER_MAX };
}

// 检测中超过 PHOTO_CHECK_MAX_MS 还没结果：判为出错，删掉检测用的副本（晚到的结果因为不再是 checking 被忽略）
async function expireCheck(c) {
  const files = await photoTransaction(async (tx) => {
    const check = tx.collection('avatar_checks').doc(c._id);
    const cur = await readOptionalDoc(check);
    if (!cur || cur.status !== 'checking') return [];
    await check.update({ data: { status: 'error', timedOut: true, checkedAt: db.serverDate() } });
    const ref = tx.collection('players').doc(cur.playerId);
    const p = await readOptionalDoc(ref);
    if (p && p.photoTrace === c._id) await ref.update({ data: { photoTrace: '', updatedAt: db.serverDate() } });
    return [cur.fileID, cur.thumb];
  });
  await removeFiles(files);
}

// 本人看自己的照片和最近一次提交的检测状态。pendingUrl 只给线上旧版（2.0.1）用：新版先审后显，检测中连本人也不显示
async function myPhoto(_d, uid) {
  const me = await profileOf(uid);
  const photo = (me && me.photo) || '';
  let last = (await db.collection('avatar_checks').where({ uid, request: (me && me.photoRequest) || '' }).orderBy('at', 'desc').orderBy('createdAt', 'desc').limit(1).get()).data[0] || null;
  if (last && last.status === 'checking' && Date.now() - (last.at || 0) > PHOTO_CHECK_MAX_MS) {
    await expireCheck(last);
    last = await getPhotoCheck(last._id);
  }
  const state = last && (last.status === 'checking' || last.status === 'reject' || last.status === 'error') ? last.status : '';
  const pending = state === 'checking' ? last.fileID : '';
  const urls = await tempUrls([photo, pending].filter(Boolean));
  return { photo, url: urls[photo] || '', state, pending, pendingUrl: urls[pending] || '' };
}

// 球员照片临时链接：只发放同意公开展示的球员当前已通过检测的照片（players.photo），其他文件一律不给。
//   默认发 320 缩略图（thumbs[照片] = 1 表示这条是缩略图，小程序端只把缩略图存到本机）；没有缩略图的先补做，做不出来发原图。
//   full 为 true：发原图（点开看大图）。键一律是 players.photo，缩略图的 fileID 不下发。
// check: true（2026-12-04）：小程序本机已经存着缩略图，只问「这些照片现在还公开吗」，回 { shown: { fileID: 1 } }；
//   不换临时链接、不补做缩略图，启动时确认得快。公开的判断和发链接时同一套
async function photoUrls({ fileIDs, full, check }) {
  const list = Array.from(new Set((Array.isArray(fileIDs) ? fileIDs : []).filter((x) => typeof x === 'string' && /^cloud:\/\//.test(x)))).slice(0, 100);
  if (!list.length) return check ? { shown: {} } : { files: {}, thumbs: {} };
  const owners = await byIds('players', list, 'photo');
  const publicOf = (p) => p.self && p._openid && isShown(p) && photoPathOk(p.photo, p._openid, 'player-photos');
  if (check) {
    const shown = {};
    owners.forEach((p) => { if (list.indexOf(p.photo) >= 0 && publicOf(p)) shown[p.photo] = 1; });
    return { shown };
  }
  const src = {}, isThumb = {}, legacy = [];
  owners.forEach((p) => {
    if (src[p.photo] || !publicOf(p)) return;
    if (!full && photoPathOk(p.photoThumb, p._openid, 'player-photos')) { src[p.photo] = p.photoThumb; isThumb[p.photo] = 1; return; }
    src[p.photo] = p.photo;
    if (!full) legacy.push(p);
  });
  for (const p of legacy.slice(0, THUMB_FILL_MAX)) {
    const t = await fillThumb(p);
    if (t) { src[p.photo] = t; isThumb[p.photo] = 1; }
  }
  const urls = await tempUrls(Array.from(new Set(Object.values(src))));
  const files = {}, thumbs = {};
  Object.keys(src).forEach((k) => { if (urls[src[k]]) { files[k] = urls[src[k]]; if (isThumb[k]) thumbs[k] = 1; } });
  return { files, thumbs };
}

// 管理员移除某位成员的照片（不合适的照片兜底处理）：改回首字圆，删文件，留档
async function adminClearPhoto({ uid: target }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  if (typeof target !== 'string' || !target) deny('缺少成员');
  const p = await profileOf(target);
  if (!p) deny('这位成员还没有设置资料');
  return clearPhoto(p, uid);
}

/* ---------- 活动：创建、生成签表、编辑信息、删除 ---------- */
// draws 不再允许小程序端直接写：字段由服务端逐个校验，withdrawals 等只能由对应流程写入，
// 参赛名 → 用户 ID（uidOf）只接受报名记录或本人资料能证明的对应关系。
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const intOr = (v, lo, hi) => { const n = int(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : undefined; };
const plainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function cleanInfo(i) {
  i = i || {};
  return {
    date: isDate(i.date) ? i.date : today(), startTime: typeof i.startTime === 'string' && /^\d{2}:\d{2}$/.test(i.startTime) ? i.startTime : '',
    venue: E.courtOf(i.venue), location: E.locationOf(i.location),
  };
}

// 建议水平（只作参考，不限制报名）：undefined = 没传（旧客户端编辑时保留原值），null / '' = 明确清空，
// 其他必须是 E.LEVELS 里的两个值且最低不高于最高，否则拒绝（不悄悄丢掉，免得管理员以为设置上了）
function cleanLevel(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const err = plainObj(v) ? E.levelError(v) : '建议水平只能从选项里选';
  if (err) deny(err);
  return { min: v.min, max: v.max };
}

// 建活动、报名中改规则：淘汰赛要有签数（没有就成了不限名额），小组赛要有组数、报名上限要够每组 2 个
function checkLayout(s) {
  if (s.mode === 'bracket' && !s.size) deny('请选择签数');
  if (E.hasGroups(s) && (!s.groupCount || (s.limit && s.groupCount * 2 > s.limit))) deny('每组至少需要 2 位球员或 2 支队伍，请调整组数或报名上限');
}

function cleanSettings(s) {
  s = s || {};
  if (!E.MODES[s.mode]) deny('请选择活动形式');
  // 遭遇赛（team，三人一队）；双打可选随机搭档（pairing: 'random'，每人单独报名、生成对阵时按档配对）
  const redblue = s.mode === 'redblue'; // 红蓝对抗：每人单独报名，单双打在排场时一场一场定
  const out = { mode: s.mode, type: redblue ? 'single' : s.type === 'double' ? 'double' : s.type === 'team' ? 'team' : 'single' };
  if (s.pairing === 'random' && out.type === 'double') out.pairing = 'random';
  const size = intOr(s.size, 2, 128), gc = intOr(s.groupCount, 1, 16), adv = intOr(s.advance, 1, 2);
  if (size !== undefined) out.size = size;
  if (gc !== undefined) out.groupCount = gc;
  if (adv !== undefined) out.advance = adv;
  if (out.mode === 'groups_ko' && out.groupCount === 1) out.advance = 2; // 只分 1 组：前 2 名打决赛
  if (s.fillByes === true && E.canFillByes(out)) out.fillByes = true; // 淘汰赛空位由最佳第 N 名补上（见 E.koLines）
  if (redblue) { delete out.size; delete out.groupCount; delete out.advance; }
  // 组别（按性别限制报名）和报名上限（小组赛用；淘汰赛的上限就是签数）
  if (s.category === 'm' || s.category === 'f' || (s.category === 'mixed' && out.type === 'double')) out.category = s.category;
  const lim = intOr(s.limit, 2, 128);
  if (lim !== undefined && out.mode !== 'bracket') out.limit = redblue ? Math.max(E.REDBLUE_MIN, lim) : lim;
  const r = plainObj(s.rules) ? s.rules : {};
  const legacy = E.normRule(s);
  const ko = E.normRule(r.ko, legacy);
  const rounds = {};
  Object.keys(plainObj(r.rounds) ? r.rounds : {}).forEach((k) => { if (/^\d{1,3}$/.test(k) && plainObj(r.rounds[k])) rounds[k] = E.normRule(r.rounds[k], ko); });
  out.rules = { group: E.normRule(r.group, legacy), ko, rounds };
  return Object.assign(out, legacy);
}

// 签表结构：参赛者、搭档、种子、签位 / 分组、参赛名 → 用户 ID
async function cleanStructure(drawId, settings, p, uid, priorUids = {}, priorPoolTiers = null, prior = null) {
  p = p || {};
  const ents = Array.isArray(p.entrants) ? p.entrants : [];
  if (settings.mode === 'redblue') return cleanRedblue(drawId, ents, p, uid, priorUids, prior);
  if (ents.length < 2 || ents.length > 128 || ents.some((e) => typeof e !== 'string' || !e || e.length > 70)) deny('参加名单不对');
  if (new Set(ents).size !== ents.length) deny('参加名单里有重复的名字');
  const isEnt = (n) => ents.indexOf(n) >= 0;
  const teams = {};
  const team = settings.type === 'team'; // 遭遇赛：每队正好 3 人
  if (settings.type === 'double' || team) {
    ents.forEach((e) => {
      const t = plainObj(p.teams) ? p.teams[e] : null;
      if (!Array.isArray(t) || !t.length || t.length > (team ? E.TEAM_SIZE : 2) || (team && t.length !== E.TEAM_SIZE) ||
        t.some((n) => typeof n !== 'string' || !n || n.length > 20)) deny(team ? `「${e}」不是三人一队` : `「${e}」的搭档不对`);
      if (e !== E.teamLabel(t)) deny('双打队伍名必须由队员名字组成');
      teams[e] = t.slice();
    });
  }
  const people = settings.type === 'double' || team ? [].concat(...Object.values(teams)) : ents.slice();
  if (new Set(people).size !== people.length) deny('同一名球员不能出现在两个位置');
  const seeds = (Array.isArray(p.seeds) ? p.seeds : []).filter(isEnt);
  const memberSlot = (x) => {
    if (plainObj(x) && isEnt(x.name)) return Number.isInteger(x.seed) ? { name: x.name, seed: x.seed } : { name: x.name };
    return deny('签位不对');
  };
  const koSlot = (x) => {
    if (plainObj(x) && x.bye === true && x.name === undefined) return { bye: true }; // 轮空签位
    return memberSlot(x);
  };
  const out = { entrants: ents.slice(), seeds, teams, results: {} };
  if (E.hasGroups(settings)) {
    if (!Array.isArray(p.groups) || !p.groups.length || p.groups.length > 16) deny('分组不对');
    if (settings.groupCount !== undefined && p.groups.length !== settings.groupCount) deny('分组数量和对阵表不一致');
    out.groups = p.groups.map((g, i) => {
      if (!plainObj(g) || !Array.isArray(g.members)) deny('分组不对');
      if (g.members.length < 2) deny('每组至少需要 2 位球员或 2 支队伍'); // 只有 1 个的组没有场次，永远算没打完，淘汰赛会卡住
      return { name: `${String.fromCharCode(65 + i)} 组`, members: g.members.map(memberSlot) };
    });
    const placed = [].concat(...out.groups.map((g) => g.members.map((x) => x.name)));
    if (placed.length !== ents.length || new Set(placed).size !== ents.length) deny('每位参加者必须恰好在一个小组里');
  } else {
    if (!Array.isArray(p.lines) || p.lines.length < 2 || p.lines.length > 128 || (p.lines.length & (p.lines.length - 1))) deny('对阵表不对');
    if (settings.size && ents.length > settings.size) deny(`参加人数超过了 ${settings.size} 签`);
    if (settings.size && p.lines.length !== E.koSize({ mode: 'bracket', size: settings.size })) deny('签位数和对阵表不一致');
    out.lines = p.lines.map(koSlot);
    const placed = out.lines.filter((x) => x && x.name).map((x) => x.name);
    if (placed.length !== ents.length || new Set(placed).size !== ents.length) deny('每位参加者必须恰好有一个签位');
  }
  // 只接受报名记录、当前资料或该活动已保存的账号绑定。
  const want = plainObj(p.uidOf) ? p.uidOf : {};
  const pairs = Object.keys(want).filter((n) => people.indexOf(n) >= 0 && typeof want[n] === 'string' && want[n]).map((n) => [n, want[n]]);
  const [su, profs] = await Promise.all([
    drawId ? db.collection('signups').where({ drawId }).limit(1000).get().then((r) => r.data) : [],
    byIds('players', pairs.map((x) => x[1]), '_openid'),
  ]);
  const nameNow = {};
  profs.filter((x) => x.self).sort((a, b) => tsOf(a) - tsOf(b)).forEach((x) => { if (!(x._openid in nameNow)) nameNow[x._openid] = x.name; });
  const proven = (n, u) => nameNow[u] === n || priorUids[n] === u ||
    su.some((s) => (s.name === n && s._openid === u) || (s.partner === n && s.partnerId === u));
  out.uidOf = {};
  const used = {};
  pairs.forEach(([n, u]) => {
    if (!proven(n, u)) return;
    if (used[u]) deny(`同一个账号不能同时是「${used[u]}」和「${n}」`);
    used[u] = n; out.uidOf[n] = u;
  });
  // 只靠「当前资料」认出来的（不是报名记录、也不是这个活动原来就有的）必须是正式成员：选人建活动、生成对阵时另外点选的人
  const picked = Object.keys(out.uidOf).filter((n) => priorUids[n] !== out.uidOf[n] &&
    !su.some((s) => (s.name === n && s._openid === out.uidOf[n]) || (s.partner === n && s.partnerId === out.uidOf[n])));
  if (picked.length) {
    const active = await activeSet(picked.map((n) => out.uidOf[n]));
    const gone = picked.find((n) => !active[out.uidOf[n]]);
    if (gone) deny(`「${gone}」已不是正式成员，请从名单里去掉`);
  }
  // 前端手动添加球员不是唯一入口；绕过前端直接发名单也必须先检测。
  const batches = [''];
  people.forEach((name) => {
    if (batches[batches.length - 1].length + name.length + 1 > 2000) batches.push('');
    batches[batches.length - 1] += name + '\n';
  });
  await Promise.all(batches.map((text) => requireSafeText(text.trim(), uid, '参加名单')));
  // 遭遇赛 ABC 选手池档位（可选保存）：合并已存 poolTiers，只保留合法的 uid → A/B/C；若覆盖全员则服务端再校验每队必须符合 A+B+C / B+B+C / B+B+B
  if (team && (plainObj(p.poolTiers) || plainObj(priorPoolTiers))) {
    const rawPt = Object.assign({}, plainObj(priorPoolTiers) ? priorPoolTiers : {}, plainObj(p.poolTiers) ? p.poolTiers : {});
    const validUids = new Set(Object.values(out.uidOf));
    const pt = {};
    Object.keys(rawPt).forEach((k) => {
      const t = E.normPoolTier(rawPt[k]);
      if (t && validUids.has(k) && !/^\$|\./.test(k)) pt[k] = t;
    });
    if (Object.keys(pt).length) {
      if (people.every((n) => out.uidOf[n] && pt[out.uidOf[n]])) {
        ents.forEach((e) => {
          const combo = E.teamComboOf(teams[e].map((n) => pt[out.uidOf[n]]));
          if (!combo.valid) deny(`「${e}」的档位配比（${combo.combo}）不符合 A+B+C、B+B+C 或 B+B+B`);
        });
      }
      out.poolTiers = pt;
    }
  }
  return out;
}

async function ownDraw(drawId, uid) {
  const d = await loadDraw(drawId);
  if (d._openid !== uid) deny('只有活动发起人可以操作');
  return d;
}
// 活动管理入口按操作另行校验管理员（环境变量 ADMIN_OPENIDS）和发起人身份。
async function manageDraw(drawId, uid) {
  const d = await loadDraw(drawId);
  const owner = d._openid === uid;
  if (!owner && !isAdmin(uid)) deny('只有活动发起人或管理员可以操作');
  return { d, owner, asAdmin: !owner };
}

// 新生成的对阵是否带三四名（2026-11-29 用户要求）：淘汰赛和小组赛＋淘汰赛，只要淘汰阶段有 4 强那一轮（签数 >= 4）
// 第 3、4 名：2026-12-06 起新对阵不再生成（用户要求），旧活动的见 E.thirdOn

// MongoDB 对象键禁止含「.」或以「$」开头：含特殊字符的老昵称拆入 *Entries 数组，避免写入云库报错
function packDrawMaps(s, forUpdate, cur) {
  const out = {};
  const put = (key, eKey, raw) => {
    const sp = E.splitSafeMap(raw);
    out[key] = forUpdate ? _.set(sp.map) : sp.map;
    if (sp.entries.length) out[eKey] = forUpdate ? _.set(sp.entries) : sp.entries;
    else if (forUpdate && cur && cur[eKey]) out[eKey] = _.remove();
  };
  put('teams', 'teamEntries', s.teams);
  put('uidOf', 'uidEntries', s.uidOf);
  // 以前存在活动里的照片（没核对公开授权）：不再收、不再下发，重新排对阵时一并清掉
  if (forUpdate && cur) ['avatars', 'avatarEntries'].forEach((k) => { if (cur[k] !== undefined) out[k] = _.remove(); });
  return out;
}

// 新建活动：只有设置（开放报名），或连同签表一起（直接生成）
async function createDraw({ draw }, uid) {
  const p = plainObj(draw) ? draw : {};
  const settings = cleanSettings(p);
  checkLayout(settings);
  const doc = Object.assign({}, settings, cleanInfo(p), { results: {}, slots: {} });
  const level = cleanLevel(p.level);
  if (level) doc.level = level;
  // 计入 LULU 积分（默认不计）：活动形式要有决赛（小组赛＋淘汰赛或淘汰赛，签数不限），见 CUP.drawCupError
  if (p.cup !== undefined && p.cup !== null && p.cup !== false) {
    const kind = plainObj(p.cup) ? p.cup.kind : '';
    const floorOnly = plainObj(p.cup) && p.cup.floorOnly === true; // 只记参加保底（2026-12-06）：不用推名次
    const err = CUP.drawCupError(settings, kind, floorOnly);
    if (err) deny(err);
    const pointGroup = CUP.pointGroupOf(kind, p.cup.pointGroup);
    if (p.cup.pointGroup && !pointGroup) deny('积分组别不正确');
    // 只记参加保底不分组别（组别不影响分数）
    doc.cup = Object.assign({ kind, pointGroup: (!floorOnly && pointGroup) || 'open', scoreVersion: CUP.SCORE_VERSION }, floorOnly ? { floorOnly: true } : {});
  }
  const [title, pl] = await Promise.all([checkedTitle(p.title, uid), checkedPlace(p.place, doc.location, uid)]);
  doc.title = title;
  doc.place = pl.place;
  if (Array.isArray(p.entrants)) {
    const s = await cleanStructure('', settings, p, uid);
    Object.assign(doc, s, packDrawMaps(s, false), { status: 'drawn' });
  } else doc.status = 'signup';
  const r = await db.collection('draws').add({ data: Object.assign(doc, { _openid: uid, createdAt: db.serverDate() }) });
  return { id: r._id, placeDropped: !!pl.placeDropped };
}

// 红蓝对抗：名单分成红蓝两队 + 逐场安排（E.redblueError 前后端同一套）。名单、账号绑定、内容检测照小组赛那套。
// 场次编号（key）由云端发：重新分队 / 调整时带着原来 key 的沿用（单场安排跟着留下），新加的往后排，不复用用过的编号
async function cleanRedblue(drawId, ents, p, uid, priorUids, prior) {
  const sides = E.sidesOf(p);
  const list = (Array.isArray(p.bouts) ? p.bouts : []).map((x) => (plainObj(x) ? x : {}));
  const err = E.redblueError(ents, sides, list);
  if (err) deny(err);
  const s = await cleanStructure(drawId, { type: 'single', mode: 'groups' }, { entrants: ents, groups: [{ members: ents.map((name) => ({ name })) }], uidOf: p.uidOf }, uid, priorUids);
  const known = new Set(E.boutsOf(prior).map((x) => x.key));
  let seq = (prior && prior.boutSeq) || 0;
  const bouts = list.map((x) => {
    const key = known.delete(x.key) ? x.key : `rb${++seq}`;
    return { key, a: x.a.slice(), b: x.b.slice() };
  });
  return { entrants: ents.slice(), seeds: [], teams: {}, results: {}, uidOf: s.uidOf, sides, bouts, boutSeq: seq };
}

// 红蓝对抗加一场 / 改一场 / 删一场（发起人或管理员，活动没提前结束时随时可以；只能动没录分的场次，至少留 1 场）。
//   改了上场的人或删掉场次才递增 drawVersion（开着的旧录分页要重新打开）；加场不影响正在录分的人
async function setBout({ drawId, key, bout, remove, drawVersion }, uid) {
  const { d, asAdmin } = await manageDraw(drawId, uid);
  if (!E.isRedblue(d)) deny('只有红蓝对抗可以单独加场、改场');
  if (d.status === 'signup') deny('分好红蓝队之后才能安排场次');
  const isNew = key === undefined || key === null || key === '';
  if (!isNew && !E.isBoutKey(key)) deny('找不到这场比赛');
  if (isNew && remove) deny('找不到这场比赛');
  const raw = plainObj(bout) ? bout : {};
  const next = { a: Array.isArray(raw.a) ? raw.a.slice() : [], b: Array.isArray(raw.b) ? raw.b.slice() : [] };
  return db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const cur = await readOptionalDoc(ref);
    if (!cur || cur.deleted) deny('活动不存在，可能已被删除');
    if (cur.endedAt) deny('这个活动已提前结束，如需继续请先恢复活动');
    if (cur.status === 'signup') deny('分好红蓝队之后才能安排场次');
    if (!isNew && drawVersion !== undefined && drawVersion !== (cur.drawVersion || 0)) deny('对阵已有更新，请刷新后再试');
    const list = E.boutsOf(cur), at = isNew ? -1 : list.findIndex((x) => x.key === key), old = list[at] || null;
    if (!isNew) {
      if (!old) deny('这场已经被删除，请刷新后查看');
      if (await readOptionalDoc(tx.collection('matches').doc(evId(drawId, key)))) deny('这场已经录了比分，不能再改；要改先撤销赛果');
    }
    if (remove === true) {
      if (list.length < 2) deny('至少留 1 场');
      list.splice(at, 1);
    } else {
      const err = E.boutError(E.sidesOf(cur), next);
      if (err) deny(err);
      if (isNew && list.length >= E.BOUT_MAX) deny(`最多排 ${E.BOUT_MAX} 场`);
      if (isNew) list.push(Object.assign({ key: `rb${(cur.boutSeq || 0) + 1}` }, next));
      else list[at] = Object.assign({ key }, next);
    }
    const now = remove === true ? null : isNew ? list[list.length - 1] : list[at];
    const moved = !isNew && (!now || E.teamLabel(now.a) !== E.teamLabel(old.a) || E.teamLabel(now.b) !== E.teamLabel(old.b));
    const data = { bouts: _.set(list) };
    if (isNew) data.boutSeq = (cur.boutSeq || 0) + 1;
    if (moved) data.drawVersion = (cur.drawVersion || 0) + 1;
    if (remove === true && plainObj(cur.slots) && cur.slots[key]) data['slots.' + key] = _.remove();
    await ref.update({ data });
    await logAction({ type: 'setBout', drawId, drawKey: now ? now.key : key, by: uid, byAdmin: asAdmin, before: old, after: now }, tx);
    return { key: now ? now.key : key, removed: remove === true };
  });
}

// 报名截止后生成签表；已经开始录分、登记过退赛的活动不能重新生成（会让已有比分对不上）
async function generateDraw({ drawId, draw, manual }, uid) {
  const d = manual === true ? (await manageDraw(drawId, uid)).d : await ownDraw(drawId, uid);
  if (d.endedAt) deny('这个活动已提前结束，如需继续请先恢复活动');
  const p = plainObj(draw) ? draw : {};
  const version = d.settingsVersion || 0;
  const manualDraw = manual === true;
  const rosterVersion = d.rosterVersion || 0;
  if (p.rosterVersion !== undefined && p.rosterVersion !== rosterVersion) deny('名单已有更新，请重新打开页面再排对阵');
  if (manualDraw && (p.drawVersion || 0) !== (d.drawVersion || 0)) deny('对阵已有更新，请重新打开页面再排对阵');
  if (E.isRedblue(d) && d.status !== 'signup' && (p.boutSeq || 0) !== (d.boutSeq || 0)) deny('对阵已有更新，请重新打开页面再排对阵'); // 期间有人加了场
  if (d.status === 'signup' && (p.settingsVersion || 0) !== version) deny('活动规则已有更新，请重新打开页面再排对阵');
  if (d.status !== 'signup') {
    if ((d.withdrawals || []).length) deny('已经登记过退赛，不能重新生成对阵表');
    if (Object.keys(d.results || {}).length || (await officialEventMatches(drawId)).length) deny('已经有比赛录分了，不能重新生成对阵表');
  }
  const baseSettings = cleanSettings(d);
  const settings = Object.assign({}, baseSettings);
  let layoutChanged = false;
  // 已生成对阵、未开打前（0 录分、0 退赛、未结算积分）：允许管理员改组数 / 签数 / 每组进入人数 / 淘汰赛空位并重新分组或排对阵（2026-12-14 方案 A）；
  // 活动形式、单双打、搭档方式、组别、计分规则、LULU 积分设置保持不变
  if (d.status !== 'signup') {
    if (E.hasGroups(d)) {
      if (p.groupCount !== undefined) {
        const gc = intOr(p.groupCount, 1, 16);
        if (gc === undefined) deny('分组数量不对');
        settings.groupCount = gc;
      }
      if (d.mode === 'groups_ko') {
        if (p.advance !== undefined) {
          const adv = intOr(p.advance, 1, 2);
          if (adv === undefined) deny('每组进入人数不对');
          settings.advance = adv;
        }
        if (settings.groupCount === 1) settings.advance = 2; // 只分 1 组：前 2 名打决赛
      }
      if (!Array.isArray(p.groups) || p.groups.length !== settings.groupCount) deny('分组数量和对阵表不一致');
      if (p.groups.some((g) => !plainObj(g) || !Array.isArray(g.members) || g.members.length < 2)) deny('每组至少需要 2 位球员或 2 支队伍');
      layoutChanged = settings.groupCount !== baseSettings.groupCount ||
        (d.mode === 'groups_ko' && settings.advance !== baseSettings.advance);
    } else if (d.mode === 'bracket' && p.size !== undefined) {
      const sz = intOr(p.size, 2, 128);
      if (sz === undefined) deny('签位数不对');
      settings.size = sz;
      if (Array.isArray(p.entrants) && p.entrants.length > sz) deny(`参加人数超过了 ${sz} 签`);
      if (!Array.isArray(p.lines) || p.lines.length !== E.koSize({ mode: 'bracket', size: sz })) deny('签位数和对阵表不一致');
      layoutChanged = settings.size !== baseSettings.size;
    }
  }
  const wasDrawn = d.status !== 'signup';
  const s = await cleanStructure(drawId, settings, p, uid, (manualDraw || wasDrawn) ? E.mergeSafeMap(d.uidOf, d.uidEntries) : {}, d.poolTiers, d);
  const nextVer = (d.drawVersion || 0) + 1;
  const data = Object.assign({}, s, packDrawMaps(s, true, d), { status: 'drawn', thirdPlace: false, results: _.set({}), drawVersion: nextVer, groupVersion: nextVer });
  if (s.poolTiers) data.poolTiers = _.set(s.poolTiers);
  let nextFill = d.fillByes === true;
  if (d.status !== 'signup') {
    if (E.hasGroups(d)) {
      if (settings.groupCount !== baseSettings.groupCount) data.groupCount = settings.groupCount;
      if (d.mode === 'groups_ko' && settings.advance !== baseSettings.advance) data.advance = settings.advance;
      if (d.mode === 'groups_ko') {
        const wantFill = p.fillByes !== undefined ? p.fillByes === true : d.fillByes === true;
        nextFill = wantFill && E.canFillByes(Object.assign({}, settings, { groups: s.groups }));
        if (nextFill !== (d.fillByes === true)) {
          data.fillByes = nextFill ? true : _.remove();
          layoutChanged = true;
        }
      }
    } else if (d.mode === 'bracket' && settings.size !== baseSettings.size) {
      data.size = settings.size;
    }
  }
  // 结构或各组人数变化后，旧单场时间安排的场次 key 已对不上，一并清空；原结构内微调位置时保留
  const sameShape = !layoutChanged && (
    E.hasGroups(d)
      ? Array.isArray(d.groups) && Array.isArray(s.groups) && d.groups.length === s.groups.length &&
        d.groups.every((g, i) => (g.members || []).length === (s.groups[i].members || []).length)
      : Array.isArray(d.lines) && Array.isArray(s.lines) && d.lines.length === s.lines.length
  );
  if (!manualDraw || d.status === 'signup' || !sameShape) { data.slots = _.set({}); data.slotCfg = _.remove(); } // 安排清空，排场设置一起清
  if (s.groups) { data.groups = _.set(s.groups); data.lines = _.remove(); } else if (s.lines) { data.lines = _.set(s.lines); data.groups = _.remove(); } else { data.lines = _.remove(); data.groups = _.remove(); }
  if (s.bouts) { data.sides = _.set(s.sides); data.bouts = _.set(s.bouts); } // 红蓝对抗：没有签位和分组
  // 重新排过之后已经不在名单里的（换了搭档、换了人）：TA 们之前的退赛申请一起作废，免得挂着处理不了
  const oldWd = wasDrawn ? (await allDocs('requests', { drawId, type: 'withdraw' })).filter((r) => isOpenReq(r) && s.entrants.indexOf(r.entrant) < 0) : [];
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const current = await readOptionalDoc(ref);
    if (!current || current.deleted || current.status !== d.status || (current.settingsVersion || 0) !== version ||
        (current.rosterVersion || 0) !== rosterVersion || (current.drawVersion || 0) !== (d.drawVersion || 0) ||
        (current.fixtureVersion || 0) !== (d.fixtureVersion || 0) || (current.boutSeq || 0) !== (d.boutSeq || 0) || (current.withdrawals || []).length) {
      deny('活动已有更新，请重新打开页面再排对阵');
    }
    if (current.endedAt) deny('这个活动已提前结束，如需继续请先恢复活动'); // 读完活动之后刚被提前结束（提前结束不改上面这些版本）
    if (d.status !== 'signup' && CUP.drawCupOf(current) &&
        await readOptionalDoc(tx.collection(CUP_STOPS).doc(cupKeyOfDraw(drawId)))) deny('已有关联的积分结算，不能调整对阵');
    const writeData = Object.assign({}, data);
    if (s.bouts && d.status !== 'signup') { // 红蓝对抗：沿用原编号的场次，排好的时间场地也留着
      const kept = {};
      s.bouts.forEach((x) => { if (plainObj(current.slots) && current.slots[x.key]) kept[x.key] = current.slots[x.key]; });
      writeData.slots = _.set(kept);
      if (Object.keys(kept).length) delete writeData.slotCfg;
    }
    // 遭遇赛重新排对阵：按事务内最新快照清理已公布的阵容（不依赖事务外快照 d.lineups，防与 revealLineups 竞态残留旧阵容）
    if (current.lineups !== undefined) writeData.lineups = _.remove();
    if (current.koVersion !== undefined) writeData.koVersion = _.remove();
    await ref.update({ data: writeData });
    for (const r of oldWd) {
      const rref = tx.collection('requests').doc(r._id);
      const now = await readOptionalDoc(rref);
      if (now && isOpenReq(now) && now.entrant === r.entrant) await rref.update({ data: { status: 'stale', handledBy: uid, handleNote: WD_GONE, handledAt: db.serverDate(), claimedBy: '', claimedMs: 0 } });
    }
    if (manualDraw || wasDrawn) {
      const log = { type: 'manualDraw', drawId, by: uid, byAdmin: true };
      if (layoutChanged) {
        log.before = E.hasGroups(d)
          ? Object.assign({ groupCount: baseSettings.groupCount }, d.mode === 'groups_ko' ? { advance: baseSettings.advance, fillByes: d.fillByes === true } : {})
          : { size: baseSettings.size };
        log.after = E.hasGroups(d)
          ? Object.assign({ groupCount: settings.groupCount }, d.mode === 'groups_ko' ? { advance: settings.advance, fillByes: nextFill } : {})
          : { size: settings.size };
      }
      await logAction(log, tx);
    }
  });
  return { id: drawId };
}

async function updateDrawSettings({ drawId, settings, settingsVersion }, uid) {
  await manageDraw(drawId, uid);
  const input = plainObj(settings) ? settings : {};
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const d = await readOptionalDoc(ref);
    if (!d || d.deleted || d.status !== 'signup') deny('对阵生成后不能修改活动规则');
    if (d.endedAt) deny('这个活动已提前结束，不能修改规则');
    const version = d.settingsVersion || 0;
    if (settingsVersion !== version) deny('活动规则已有更新，请重新打开页面后修改');
    if (E.isRedblue(d) !== (input.mode === 'redblue')) deny('红蓝对抗建好后不能和其他形式互换');
    const next = cleanSettings(Object.assign({}, input, { type: d.type, category: d.category, pairing: d.pairing })); // 单双打、遭遇赛、搭档方式建好就固定
    // 旧版小程序不带 fillByes：保留原来的选择（新版总会带 true / false）
    if (input.fillByes === undefined && d.fillByes === true && E.canFillByes(next)) next.fillByes = true;
    checkLayout(next);
    const cup = CUP.drawCupOf(d);
    const error = cup && CUP.drawCupError(next, cup.kind, !!cup.floorOnly);
    if (error) deny(error);
    const data = Object.assign({}, next, {
      rules: _.set(next.rules), limit: next.limit || _.remove(), fillByes: next.fillByes || _.remove(), settingsVersion: version + 1,
      updatedAt: db.serverDate(), updatedBy: uid,
    });
    await ref.update({ data });
    await logAction({ type: 'editDrawSettings', drawId, by: uid, byAdmin: true, before: cleanSettings(d), after: next }, tx);
  });
  return {};
}

// 小组赛＋淘汰赛已出对阵：改「淘汰赛空位轮空 / 由最佳第 N 名补上」（管理员，2026-12-06 用户要求）。
// 淘汰赛阶段还没有录分、还没结算积分才能改；改了递增 drawVersion（开着的旧录分页要重新打开），留档
async function setFillByes({ drawId, on }, uid) {
  const { d } = await manageDraw(drawId, uid);
  if (d.status === 'signup') deny('报名中请在修改规则里设置');
  if (d.mode !== 'groups_ko') deny('这个活动的淘汰赛没有空位');
  if (d.endedAt) deny('这个活动已提前结束');
  const want = on === true;
  if ((d.fillByes === true) === want) return { fillByes: want };
  // 打开要真有人能补（空位不超过组数、有的组够 advance + 1 人）；关掉随时可以
  if (want && !E.canFillByes(d)) {
    deny(E.canFillByes(Object.assign({}, d, { groups: null })) ? `各组人数不够，没有第 ${(d.advance === 1 ? 1 : 2) + 1} 名可以补` : '这个活动的淘汰赛没有空位');
  }
  const ms = await officialEventMatches(drawId);
  const started = ms.some((m) => /^k/.test(m.drawKey || '')) ||
    Object.keys(d.results || {}).some((k) => /^k/.test(k));
  if (started) deny('淘汰赛已经开始录分，不能再改');
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const cur = await readOptionalDoc(ref);
    // 期间有人录了分（fixtureVersion 变了）就重来：可能正好是淘汰赛的第一场
    if (!cur || cur.deleted || cur.endedAt || (cur.drawVersion || 0) !== (d.drawVersion || 0) ||
        (cur.fixtureVersion || 0) !== (d.fixtureVersion || 0)) deny('活动刚有更新，请刷新后再试');
    if (CUP.drawCupOf(cur) && await readOptionalDoc(tx.collection(CUP_STOPS).doc(cupKeyOfDraw(drawId)))) deny('已有关联的积分结算，不能调整对阵');
    // 保留小组赛版本（groupVersion），避免切换补位时误丢弃遭遇赛已锁定的小组赛固定出战方案；
    // 同时递增 drawVersion 与 koVersion 使旧淘汰赛未公布阵容失效，并清理不再匹配的淘汰赛已公布阵容
    const nextDraw = Object.assign({ _id: drawId }, cur);
    if (want) nextDraw.fillByes = true; else delete nextDraw.fillByes;
    const luPatch = staleLineupPatch(nextDraw, ms);
    await ref.update({
      data: Object.assign({
        fillByes: want ? true : _.remove(),
        drawVersion: (cur.drawVersion || 0) + 1,
        groupVersion: groupVerOf(cur),
        koVersion: (cur.koVersion || 0) + 1,
        updatedAt: db.serverDate(),
        updatedBy: uid,
      }, luPatch || {}),
    });
    await logAction({ type: 'fillByes', drawId, by: uid, byAdmin: true, on: want }, tx);
  });
  return { fillByes: want };
}

async function updateDrawInfo({ drawId, info }, uid) {
  const { d, asAdmin } = await manageDraw(drawId, uid);
  const i = plainObj(info) ? info : {};
  const c = cleanInfo(i);
  const level = cleanLevel(i.level); // 没传（旧客户端）就不动原来的建议水平
  const [title, pl] = await Promise.all([checkedTitle(i.title, uid), checkedPlace(i.place, c.location, uid, E.placeOf(d.place))]);
  const data = Object.assign({ title }, c, {
    location: c.location ? _.set(c.location) : null, place: pl.place ? _.set(pl.place) : null, updatedAt: db.serverDate(), updatedBy: uid,
  });
  if (level !== undefined) data.level = level ? _.set(level) : _.remove();
  await db.collection('draws').doc(drawId).update({ data });
  if (asAdmin) {
    const pick = (x) => ({ title: x.title || '', date: x.date || '', startTime: x.startTime || '', venue: x.venue || '', place: (E.placeOf(x.place) || {}).name || '', level: E.levelRangeText(x) });
    await logAction({ type: 'adminEditDraw', drawId, by: uid, before: pick(d), after: pick(Object.assign({ title, place: pl.place, level: level === undefined ? d.level : level }, c)) });
  }
  return { placeDropped: !!pl.placeDropped };
}

// 单场 / 批量安排：这一场（或一键排场的一批场次）具体哪天、几点、哪片场地（draws.slots，按场次位置存）。只有发起人能排；
// 对阵还没确定的场次也可以先排。三项都清空 = 取消这一场的安排（沿用活动的日期、时间和场地）
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const cleanSlot = (slot) => {
  const s = plainObj(slot) ? slot : {};
  const c = { date: isDate(s.date) ? s.date : '', time: typeof s.time === 'string' && TIME_RE.test(s.time) ? s.time : '', court: E.courtOf(s.court) };
  return (c.date || c.time || c.court) ? c : null;
};
// 一键排场的设置（draws.slotCfg）：单场时长、场次间隔、固定单打 / 双打场地、是否严格不连打（旧版小程序不带，按严格算），只用来预填面板和改单场时校验；不合法的整份不存
const cleanSlotCfg = (cfg) => {
  if (!plainObj(cfg)) return null;
  const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!whole(cfg.stepMins, 10, 180) || !whole(cfg.gapMins, 0, 60)) return null;
  const courtTypes = {};
  Object.entries(plainObj(cfg.courtTypes) ? cfg.courtTypes : {}).forEach(([c, t]) => { if (c && E.courtOf(c) === c && (t === 's' || t === 'd')) courtTypes[c] = t; });
  const strict = typeof cfg.strictNoBackToBack === 'boolean' ? { strictNoBackToBack: cfg.strictNoBackToBack } : {};
  return Object.assign({ stepMins: cfg.stepMins, gapMins: cfg.gapMins, courtTypes }, strict);
};
async function setFixtureSlot({ drawId, key, slot, slots, cfg, drawVersion }, uid) {
  const d = await ownDraw(drawId, uid);
  if (d.status === 'signup') deny('对阵表生成后才能安排比赛');
  if (d.endedAt) deny('这个活动已提前结束，不能再安排时间场地');
  if (drawVersion !== undefined && Number(d.drawVersion || 0) !== Number(drawVersion)) {
    deny('对阵表刚被调整过，请刷新后重新排场');
  }
  const ms = await officialEventMatches(drawId);
  // 写之前在事务里再核对一次活动：读完之后刚重新分组 / 调整对阵、提前结束或删除的，不把旧安排写到新对阵上
  const write = (saved, slotCfg) => db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const cur = await readOptionalDoc(ref);
    if (!cur || cur.deleted) deny('活动不存在，可能已被删除');
    if (cur.endedAt) deny('这个活动已提前结束，不能再安排时间场地');
    if (cur.status === 'signup' || (cur.drawVersion || 0) !== (d.drawVersion || 0)) deny('对阵表刚被调整过，请刷新后重新排场');
    // 只改这几场（slots.<key>），不覆盖整个 slots：两人同时排不同场次不会互相冲掉（旧活动缺少 slots 字段也一样走点路径，仅当 slots 为非对象异常值时整体重写）
    const data = {};
    if (cur.slots === undefined || plainObj(cur.slots)) Object.keys(saved).forEach((k) => { data['slots.' + k] = saved[k] ? _.set(saved[k]) : _.remove(); });
    else data.slots = _.set(Object.fromEntries(Object.entries(saved).filter(([, v]) => v)));
    if (slotCfg) data.slotCfg = _.set(slotCfg);
    await ref.update({ data });
  });
  if (slots !== undefined) {
    if (!plainObj(slots)) deny('安排数据无效');
    const keys = Object.keys(slots);
    if (!keys.length) deny('没有可安排的比赛');
    // 场数不另设上限：每一场都要在对阵表里，最多就是这个活动的全部场次（大组单循环有两百多场）
    const valid = new Set(E.scheduleOf(d, ms).map((x) => x.key));
    const saved = {};
    for (const k of keys) {
      if (!/^[\w-]{1,40}$/.test(k) || !valid.has(k)) deny('找不到这场比赛，对阵表可能已经重新生成');
      saved[k] = cleanSlot(slots[k]);
    }
    const slotCfg = cleanSlotCfg(cfg); // 旧版小程序不带，保留原来的
    await write(saved, slotCfg);
    return Object.assign({ slots: saved, count: keys.length }, slotCfg ? { cfg: slotCfg } : {});
  }
  if (typeof key !== 'string' || !key) deny('缺少比赛');
  if (!E.findFixture(d, ms, key)) deny('找不到这场比赛，对阵表可能已经重新生成');
  if (!/^[\w-]{1,40}$/.test(key)) deny('找不到这场比赛，对阵表可能已经重新生成'); // 只用作 slots 下的字段名
  const clean = cleanSlot(slot);
  await write({ [key]: clean });
  return { slot: clean };
}

// 删除活动：仅管理员可删，软删除（签表从所有列表消失；已录比分的记录不删，但 dataset 不再下发，不计入战绩，5 分钟内撤回删除后照常计入）；
// 结算过的 LULU 积分同样不删，活动删除期间不进榜（cupList 只看活动的 deleted）。
// 无论管理员是否是发起人，删除原因均必填且限定在 E.REASONS.drop；还没处理的申请作废；留档。
// 旧的联系人 / 相册集合（event_contacts、event_photos）2026-11-23 已整个删除，这里不再访问
const DRAW_UNDO_MS = 5 * 60 * 1000;
async function removeDraw({ drawId, reason }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  await loadDraw(drawId);
  const why = cleanReason(reason, true);
  if (E.REASONS.drop.indexOf(why) < 0) deny('删除原因只能从固定选项里选择');
  await db.collection('draws').doc(drawId).update({ data: { deleted: true, deletedBy: uid, deletedAt: Date.now(), deleteReason: why, deletedByAdmin: true } });
  await db.collection('requests').where({ drawId, status: 'pending' }).update({ data: { status: 'cancelled', handleNote: '活动已删除', handledAt: db.serverDate() } });
  await logAction({ type: 'deleteDraw', drawId, by: uid, byAdmin: true, reason: why });
  return { deleted: true };
}

// 置顶（2026-11-24 用户要求）：管理员把活动置顶到活动列表最前面（draws.pinnedAt = 置顶时间，越晚置顶越靠前），
// 可以取消；不限个数；留档。只改这一个字段，不影响报名、对阵和比分
async function pinDraw({ drawId, pinned }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以置顶活动');
  const d = await loadDraw(drawId);
  const on = pinned === true;
  if (on === !!d.pinnedAt) return { pinned: on, same: true };
  await db.collection('draws').doc(drawId).update({ data: { pinnedAt: on ? Date.now() : _.remove() } });
  await logAction({ type: 'pinDraw', drawId, by: uid, pinned: on });
  return { pinned: on };
}

// 撤回删除：仅管理员在删除后 5 分钟内可撤回，不用填原因、留档。
// 活动恢复原样（报名、对阵、比分、结算过的 LULU 积分本来就没动）；删除时作废的申请（handleNote「活动已删除」）恢复成待处理。已经恢复过的再撤回什么都不改
async function restoreDraw({ drawId }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const d = await getDoc('draws', drawId);
  if (!d) deny('活动不存在');
  if (!d.deleted) return { restored: true, same: true };
  const delAt = typeof d.deletedAt === 'number' ? d.deletedAt : d.deletedAt ? new Date(d.deletedAt).getTime() : 0;
  if (!(delAt > 0) || Date.now() - delAt > DRAW_UNDO_MS) deny('删除已超过 5 分钟，不能再撤回');
  // 这个活动结算过积分，删除期间又补录了同一天的一站：撤回会变成同一天两站
  const stop = await getDoc(CUP_STOPS, cupKeyOfDraw(drawId));
  if (stop && !stop.deleted && await sameDayStop(stop, stop._id)) deny('删除后已经补录了同一天的 LULU 积分，请先撤下补录的那一站，再撤回删除');
  await db.collection('draws').doc(drawId).update({ data: { deleted: _.remove(), deletedBy: _.remove(), deletedAt: _.remove(), deleteReason: _.remove(), deletedByAdmin: _.remove() } });
  if (stop && !stop.deleted && await sameDayStop(stop, stop._id)) {
    const rb = { deleted: true, deletedBy: d.deletedBy || uid, deletedAt: delAt, deleteReason: d.deleteReason || '活动取消', deletedByAdmin: true };
    await db.collection('draws').doc(drawId).update({ data: rb }).catch(() => {});
    deny('删除后已经补录了同一天的 LULU 积分，请先撤下补录的那一站，再撤回删除');
  }
  // 删除期间管理员撤销过的比分：那场的改分申请不能再恢复，不然比赛没了、谁也处理不了
  const held = (await allDocs('requests', { drawId, status: 'cancelled', handleNote: '活动已删除' })).filter((q) => q.type === 'score');
  const sigs = {};
  (await byIds('matches', held.map((q) => q.matchId))).forEach((m) => { sigs[m._id] = sigOf(m); });
  for (const q of held) if (!sigs[q.matchId] || (q.baseSig && q.baseSig !== sigs[q.matchId])) await finish(q._id, { status: 'stale', handleNote: '比赛记录已作废' });
  await db.collection('requests').where({ drawId, status: 'cancelled', handleNote: '活动已删除' }).update({ data: { status: 'pending', handleNote: '' } });
  await logAction({ type: 'restoreDraw', drawId, by: uid, byAdmin: true, deletedBy: d.deletedBy || '', deleteReason: d.deleteReason || '' });
  return { restored: true };
}

// 提前结束 / 恢复活动（2026-11-25 用户要求：下雨、时间到了或中途商议不打了，可直接结束；已录比分完整保留，未打场次不再继续，可随时恢复；提前结束时自动取消置顶）
async function closeDraw({ drawId, closed, reason }, uid) {
  const { d, asAdmin } = await manageDraw(drawId, uid);
  const on = closed === true;
  if (on) {
    if (d.endedAt) return { ended: true, endReason: d.endReason || '', same: true };
    const why = cleanReason(reason, true);
    if (E.REASONS.close.indexOf(why) < 0) deny('结束原因只能从固定选项里选择');
    const at = Date.now();
    const unpinned = !!d.pinnedAt;
    const patch = { endedAt: at, endReason: why, endedBy: uid };
    if (unpinned) patch.pinnedAt = _.remove();
    await db.collection('draws').doc(drawId).update({ data: patch });
    await db.collection('requests').where({ drawId, type: 'withdraw', status: 'pending' }).update({ data: { status: 'cancelled', handleNote: '活动已提前结束', handledAt: db.serverDate() } });
    await logAction({ type: 'closeDraw', drawId, by: uid, byAdmin: asAdmin, closed: true, reason: why, unpinned });
    return { ended: true, endedAt: at, endReason: why, unpinned };
  }
  if (!d.endedAt) return { ended: false, same: true };
  await db.collection('draws').doc(drawId).update({ data: { endedAt: _.remove(), endReason: _.remove(), endedBy: _.remove() } });
  await db.collection('requests').where({ drawId, type: 'withdraw', status: 'cancelled', handleNote: '活动已提前结束' }).update({ data: { status: 'pending', handleNote: '' } });
  await logAction({ type: 'closeDraw', drawId, by: uid, byAdmin: asAdmin, closed: false, prevReason: d.endReason || '' });
  return { ended: false };
}

/* ---------- 共用：审计记录、作废记录、局分校验 ---------- */
// requests 集合（仅管理端可读写）：改分申请、退赛申请，以及发起人的裁定 / 弃权 / 退赛处理记录
//   状态 pending → processing（领取，原子操作防并发）→ accepted / rejected / ruled / cancelled / stale / done
// 原因只能是固定选项（E.REASONS），不接受手写文字；所以也不需要内容检测
const cleanReason = (r, need) => {
  const t = typeof r === 'string' ? r.trim() : '';
  if (!t) { if (need) deny('请选择原因'); return ''; }
  const ok = E.reasonOf(t);
  if (!ok) deny('原因只能从固定选项里选择');
  return ok;
};
async function logAction(data, store = db) {
  await store.collection('requests').add({ data: Object.assign({ status: 'done', createdAt: db.serverDate(), handledAt: db.serverDate() }, data) });
}
// 领取一条待处理的申请：只有一个人能领到（where + update 是原子的），重复点击 / 两人同时处理都只生效一次。
// 领取后云函数超时 / 崩溃，申请会一直停在 processing：领取时间（claimedMs）超过 CLAIM_STALE_MS 就算上次执行已中断，
// 可以重新领取（云函数最长只跑 60 秒，到这个时间上一次一定已经结束）。重新领取按上一次的领取标记比对，两人同时回收也只有一个成功。
// 以前领取的（没有 claimedMs）一律当作已中断。
const CLAIM_STALE_MS = 60 * 1000;
const isStaleClaim = (r) => !!r && r.status === 'processing' && !(typeof r.claimedMs === 'number' && r.claimedMs > Date.now() - CLAIM_STALE_MS);
const isBusyClaim = (r) => !!r && r.status === 'processing' && !isStaleClaim(r); // 正在被别人处理（还没超时）
const isOpenReq = (r) => !!r && (r.status === 'pending' || r.status === 'processing'); // 还没处理完（包括处理中断的）
async function claim(id, uid) {
  const data = () => ({ status: 'processing', claimedBy: uid, claimedAt: db.serverDate(), claimedMs: Date.now() });
  const col = db.collection('requests');
  const r = await col.where({ _id: id, status: 'pending' }).update({ data: data() });
  if (r && r.stats && r.stats.updated) return true;
  const cur = await getDoc('requests', id);
  if (!isStaleClaim(cur)) return false;
  const w = { _id: id, status: 'processing' };
  if (typeof cur.claimedMs === 'number') w.claimedMs = cur.claimedMs; else if (cur.claimedAt !== undefined) w.claimedAt = cur.claimedAt;
  const r2 = await col.where(w).update({ data: data() });
  const ok = !!(r2 && r2.stats && r2.stats.updated);
  if (ok) console.warn('[申请重新领取]', JSON.stringify({ id, from: cur.claimedBy || '', to: uid }));
  return ok;
}
const release = (id) => db.collection('requests').doc(id).update({ data: { status: 'pending', claimedBy: '', claimedMs: 0 } });
// 处理中途失败：还停在处理中的申请放回待处理。放回失败只记日志，不盖掉原来的错误（60 秒后可以重新领取）
async function releaseHeld(id) {
  try { if (((await getDoc('requests', id)) || {}).status === 'processing') await release(id); }
  catch (e) { console.error('[申请放回失败]', id, e && (e.errMsg || e.message)); }
}
const finish = (id, data) => db.collection('requests').doc(id).update({ data: Object.assign({ handledAt: db.serverDate() }, data) });
// 同一个锁 id 上一次的申请已经处理完：先归档，再给新申请用。读、归档、删除在同一个事务里：
// 两人同时提交不会重复归档；读完到删除之间别人刚放进来的新申请也不会被误删（事务冲突时整体失败）。
// 归档编号由原记录内容算出，同一条记录只会归档成一份
async function freeLock(id, curSig) {
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('requests').doc(id);
    const old = await readOptionalDoc(ref);
    if (!old) return;
    const stale = !!(curSig && old.baseSig && old.baseSig !== curSig);
    if (isOpenReq(old) && !stale) deny('已经有一条待处理的申请，请等对方处理');
    const copy = Object.assign({}, old, stale ? { status: 'stale' } : {}); delete copy._id;
    const archiveId = id + '_ar_' + md5(JSON.stringify(copy)).slice(0, 16);
    if (!(await readOptionalDoc(tx.collection('requests').doc(archiveId)))) {
      await tx.collection('requests').doc(archiveId).set({ data: Object.assign(copy, { archivedFrom: id }) });
    }
    await ref.remove();
  });
}

// 受影响的后续比赛记录：删除（连同确认、快照及待处理改分申请），快照写进处理记录里留底
async function voidRecords(ids) {
  const out = [];
  for (const id of ids) {
    // 这里都在主要的写入成功之后：读失败记日志、跳过这一条，不把已经成功的操作报成失败
    const m = await getDoc('matches', id).catch((e) => { console.error('[作废记录读取失败]', id, e && (e.errMsg || e.message)); return null; });
    if (!m) continue;
    out.push({ id, drawKey: m.drawKey || '', a: m.a, b: m.b, sets: m.sets, winner: m.winner, outcome: m.outcome || 'normal' });
    await db.collection('matches').doc(id).remove();
    await db.collection('confirms').where({ matchId: id }).remove();
    await db.collection('verified').doc(id).remove().catch(() => {});
    const pend = await getDoc('requests', 'sc_' + id).catch(() => null);
    if (pend && (pend.status === 'pending' || pend.status === 'processing')) {
      await finish(pend._id, { status: 'stale', handleNote: '比赛记录已作废' }).catch(() => {});
    }
  }
  return out;
}

// 遭遇赛改分 / 撤销后，后续对抗若已换对手或变成待定，把不再匹配的已公布阵容一并清掉
function staleLineupPatch(draw, afterMatches) {
  if (!draw || !E.isTeam(draw) || !plainObj(draw.lineups)) return null;
  const keys = Object.keys(draw.lineups);
  if (!keys.length) return null;
  const valid = {};
  E.tiesOf(draw, afterMatches).forEach((t) => { if (t.ready && !t.void && E.lineupOf(draw, t.key, t.a, t.b)) valid[t.key] = 1; });
  const patch = {};
  keys.forEach((k) => { if (!valid[k]) patch['lineups.' + k] = _.remove(); });
  return Object.keys(patch).length ? patch : null;
}

// 清掉的是已经公布过的阵容（两边都看到了）：当时交的那两份也一起删，不然比分改回来、又是这两队时会直接算「已交」，要重新交。
// 只删这几次对抗的，别的对抗已经交了的不受影响；小组赛固定方案（key = 'group'）照留
async function dropStaleLineups(tx, drawId, draw, patch) {
  for (const p of Object.keys(patch || {})) {
    const key = p.slice('lineups.'.length), l = draw.lineups[key];
    for (const team of (l && Array.isArray(l.teams) ? l.teams : [])) {
      const ref = tx.collection(LINEUPS).doc(luId(drawId, key, team));
      if (await readOptionalDoc(ref)) await ref.remove();
    }
  }
}

function parseSets(sets, partial) {
  if (!Array.isArray(sets) || sets.length > 3 || (!partial && !sets.length)) deny('请填写局分');
  return sets.map((x) => {
    const o = { a: int(x && x.a), b: int(x && x.b), tbA: x && x.tbA !== undefined ? String(x.tbA) : '', tbB: x && x.tbB !== undefined ? String(x.tbB) : '' };
    if (!Number.isInteger(o.a) || !Number.isInteger(o.b) || o.a < 0 || o.b < 0 || o.a > 13 || o.b > 13) deny('局分不对');
    return o;
  });
}
function checkedScore(sets, rule) {
  const res = RULES.checkMatch(parseSets(sets), rule.bestOf, rule);
  if (!res.ok) deny(res.msg);
  return res;
}
// 一场比赛适用的规则：活动按阶段 / 轮次；以前的日常比赛就是录入时选的（管理员更正时用）
async function ruleOfMatch(m) {
  if (m.drawId && m.drawKey) { const d = await getDoc('draws', m.drawId); if (d) { d._id = m.drawId; return E.ruleFor(d, m.drawKey); } }
  const bestOf = m.bestOf === 3 ? 3 : 1;
  const setGames = m.setGames === 6 ? 6 : m.setGames === 8 ? 8 : 4;
  const mtb = m.mtb === true && bestOf === 3 && setGames !== 8;
  return Object.assign({ setGames, noAd: m.noAd !== false, bestOf, mtb }, mtb && m.mtbTo === RULES.TB_TO ? { mtbTo: RULES.TB_TO } : {});
}

/* ---------- 活动录分 ---------- */
// 双方和规则都由服务端按签表 / 赛程计算：前端只传「哪一场」和局分。
// 每一场固定一条记录（_id 由活动和场次决定），改比分就是覆盖这一条，不会出现两条。
const evId = (drawId, key) => 'ev_' + md5(`${drawId}#${key}`);
const int = (v) => (typeof v === 'number' ? v : parseInt(v, 10));

async function loadFixture(drawId, key) {
  if (typeof drawId !== 'string' || typeof key !== 'string') deny('缺少比赛');
  const draw = await getDoc('draws', drawId);
  if (!draw) deny('活动不存在');
  if (draw.deleted) deny('活动已删除');
  if (draw.status === 'signup') deny('活动还在报名，对阵表生成后才能录分');
  draw._id = drawId;
  const list = await officialEventMatches(drawId);
  const f = E.findFixture(draw, list, key);
  if (!f) deny('找不到这场比赛，对阵表可能已经重新生成');
  return { draw, list, f };
}

// 一场活动比分记录：双方、场次、阶段都由签表算出（map：参赛名 → 用户 ID），data 是比分本身
function fixtureDoc(draw, f, map, data) {
  return Object.assign({
    type: E.ruleFor(draw, f.key).type, a: f.aMembers, b: f.bMembers,
    aIds: f.aMembers.map((n) => map[n] || ''), bIds: f.bMembers.map((n) => map[n] || ''),
    drawId: draw._id, drawKey: f.key, ea: f.a, eb: f.b, drawTitle: E.titleOf(draw), stage: E.isRedblue(draw) ? E.MODES.redblue : f.stage, // 红蓝对抗的「第 N 场」会随删场变，不存
  }, data);
}

// 写入一场活动比分（正常 / 弃权 / 中途退赛）。会先算出对后续已录分场次的影响：
//   有影响时普通参赛者不能改；发起人要看过影响清单、带 confirmImpact 和原因再提交，受影响的记录会被作废并留档
async function writeFixture({ draw, list, f }, data, opts) {
  const id = evId(draw._id, f.key);
  const map = await drawUidMap(draw._id, {});
  const doc = fixtureDoc(draw, f, map, data);
  if (opts.ruledBy) {
    doc.rulingSig = sigOf(doc);
    doc.ruledBy = opts.ruledBy;
  }
  if (opts.adminRecorder) doc.adminEntry = true;
  const after = list.filter((m) => m.drawKey !== f.key).concat([Object.assign({ _id: id, createdAt: Date.now() }, doc)]);
  const impact = E.impactOf(draw, list, draw, after, f.key);
  if (impact.length) {
    if (!opts.owner) deny(`这场比分会改变后续已录分的比赛（${impact.map((x) => x.stage + ' ' + x.a + ' vs ' + x.b).join('、')}），需由活动发起人处理`);
    if (!opts.confirmImpact) return { needConfirm: true, impact };
    if (!opts.reason) deny('影响后续比赛时必须填写原因');
  }
  const old = list.find((m) => m.drawKey === f.key) || null;
  if (opts.expectMatch && (!old || fixtureSig(old) !== fixtureSig(opts.expectMatch))) {
    deny('比分刚有变动，请返回刷新后再试');
  }
  const base = old && old._id === id ? old : null; // 升级前的旧记录编号不同：这条固定编号上应该还没有记录
  const dependsOnUpstream = /^(k|[1-9]\d*-|k?p3)/.test(f.key);
  const checkFixtureVer = !!old || impact.length > 0 || dependsOnUpstream;
  const impIds = impact.map((x) => x.recordId).filter((x) => x && x !== id);
  const impConfirms = impIds.length ? await byIds('confirms', impIds, 'matchId') : [];
  // 这一场以前的确认：比分重写后作废，不然改回以前确认过的比分时旧确认又算数。读完之后才来的确认会让版本变，事务里会拒绝
  const oldConfirms = base ? await byIds('confirms', [id], 'matchId') : [];
  let voided = [];
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(draw._id);
    const current = await readOptionalDoc(ref);
    // 小组赛和淘汰赛首轮首次录分（!old 且不依赖上游赛果）只核对对阵版本与退赛/阵容，保留几块场地同时首次录分的并行能力；
    // 依赖上游晋级的后续轮次及改已有比分必须同时核对 fixtureVersion，防上游刚改分/撤销或退赛后写出孤儿战绩
    if (!current || current.deleted || (current.drawVersion || 0) !== (draw.drawVersion || 0)) deny('对阵已更新，请重新打开场次录分');
    if (JSON.stringify(current.withdrawals || []) !== JSON.stringify(draw.withdrawals || [])) {
      deny('刚有人登记退赛，请返回刷新后再试');
    }
    if (checkFixtureVer && (current.fixtureVersion || 0) !== (draw.fixtureVersion || 0)) {
      // 第一次录分：多半只是别的场地刚录了分，由 recordEventMatch / resolveFixture 重新读一遍再存；改已有比分的照旧让人刷新
      if (!old && !impact.length) throw new FixtureMoved('活动比分刚有变动，请再提交一次');
      deny('活动比分刚有变动，请返回刷新后再修改');
    }
    if (E.isTeam(current) && f.tie) {
      const curLu = E.lineupOf(Object.assign({ _id: draw._id }, current), f.tie.key, f.tie.a, f.tie.b);
      const subSide = (lu, idx) => E.teamLabel(f.tie.sub === 's' ? lu.s[idx] : lu.d[idx]);
      if (!curLu || subSide(curLu, 0) !== f.a || subSide(curLu, 1) !== f.b) {
        deny('这次对抗的阵容刚有变动，请返回刷新后再试');
      }
    }
    // 读完活动之后刚被提前结束：没打的场次不再录分 / 判弃权（录分、判弃权传 endedMsg；已打的场次照常能改）。
    // f.done 是读的时候算的，这一场的记录在下面核对过没变，所以提交时仍然成立
    if (opts.endedMsg && current.endedAt && !f.done) deny(opts.endedMsg);
    // 这一场本身在事务里再核对一次（2026-12-04）：两人同时第一次录分，或者读完之后别人刚录了 / 改了 / 撤销 / 锁定了 / 确认了，
    // 后提交的不能悄悄盖掉（也不会把改分当成第一次录分而漏记留档）。版本接着原来的加一，在途的确认会发现比分变了
    const mref = tx.collection('matches').doc(id);
    const latest = await readOptionalDoc(mref);
    if (fixtureSig(latest) !== fixtureSig(base)) {
      deny(!base ? '这场刚有人录了比分，请返回刷新后查看' : !latest ? '这场比分刚被撤销，请返回刷新后再录'
        : resultSig(latest) === resultSig(base) ? '这场比分刚被确认或重新录过，请返回刷新后查看' : '这场比分刚被别人改过，请返回刷新后查看');
    }
    const luPatch = staleLineupPatch(Object.assign({ _id: draw._id }, current), after);
    // 首次录分不核对 fixtureVersion：期间别的场地录了分的话，after 是旧的，可能把刚公布的阵容当成对不上，重新读一遍再算
    if (luPatch && (current.fixtureVersion || 0) !== (draw.fixtureVersion || 0)) throw new FixtureMoved('活动比分刚有变动，请再提交一次');
    const keptCreated = latest && latest.createdAt ? latest.createdAt : db.serverDate();
    await mref.set({ data: Object.assign({}, doc, { rev: revOf(latest) + 1, recordedAt: Date.now(), createdAt: keptCreated }) }); // recordedAt：3 天自动锁定从这时算；改分保留首次录入顺序 createdAt
    for (const c of oldConfirms) {
      const cref = tx.collection('confirms').doc(c._id);
      if (await readOptionalDoc(cref)) await cref.remove();
    }
    if (Array.isArray(opts.confirmUids) && opts.confirmUids.length) {
      const sig = sigOf(doc);
      const ids = { a: doc.aIds || [], b: doc.bIds || [] };
      for (const u of opts.confirmUids) {
        const sd = sideOf(ids, u);
        if (!sd) continue;
        await tx.collection('confirms').doc(md5(`${id}|${u}|${sig}`)).set({
          data: { matchId: id, sig, side: sd, openid: u, createdAt: db.serverDate() },
        });
      }
    }
    const vd = [];
    for (const impId of impIds) {
      const iref = tx.collection('matches').doc(impId);
      const im = await readOptionalDoc(iref);
      if (!im) continue;
      vd.push(snapRemoved(im));
      await iref.remove();
      const vref = tx.collection('verified').doc(impId);
      if (await readOptionalDoc(vref)) await vref.remove();
      const pref = tx.collection('requests').doc('sc_' + impId);
      const pm = await readOptionalDoc(pref);
      if (pm && isOpenReq(pm)) await pref.update({ data: { status: 'stale', handleNote: '比赛记录已作废', handledAt: db.serverDate() } });
    }
    for (const c of impConfirms) {
      const cref = tx.collection('confirms').doc(c._id);
      if (await readOptionalDoc(cref)) await cref.remove();
    }
    await dropStaleLineups(tx, draw._id, current, luPatch);
    await ref.update({ data: Object.assign({ fixtureVersion: (current.fixtureVersion || 0) + 1 }, luPatch || {}) });
    if (opts.adminRecorder) await logAction({ type: 'adminRecordEventMatch', drawId: draw._id, drawKey: f.key, matchId: id, by: opts.adminRecorder, byAdmin: true }, tx);
    voided = vd;
  });
  // 升级前小程序端写的同一场旧记录：删掉，保证一场只有一条
  const dup = (await db.collection('matches').where({ drawId: draw._id, drawKey: f.key }).get()).data.filter((m) => m._id !== id);
  const replaced = await voidRecords(dup.map((m) => m._id));
  for (const impId of impIds) await db.collection('confirms').where({ matchId: impId }).remove().catch(() => {});
  return { matchId: id, winner: doc.winner, replaced: replaced.length, voided, previous: old ? { sets: old.sets, winner: old.winner, outcome: old.outcome || 'normal' } : null };
}

// 录分页打开时这一场的样子（seen，2026-12-04）：还没结果是 null；有结果是 { sets, winner, outcome }，和 E.findFixture 算的一样。
//   和现在的对不上，说明打开之后别人录了 / 改了 / 撤销了：不能拿没刷新的旧页面盖掉别人的比分
//   （两人都打开空白录分页，A 先保存，B 不刷新再提交，B 会被当成改分把 A 的比分换掉）。
//   旧版小程序不带 seen：照旧只核对服务端自己读到的（事务里那次）
const seenKey = (x) => OF.canon([x.sets || [], x.winner || '', x.outcome || 'normal']);
function checkSeen(seen, f) {
  if (seen === undefined) return;
  const was = seen && typeof seen === 'object' ? seenKey(seen) : '';
  const now = f.done ? seenKey(f) : '';
  if (was !== now) deny(!was ? '这场刚有人录了比分，请返回刷新后查看' : !now ? '这场比分刚被撤销，请返回刷新后再录' : '这场比分刚被别人改过，请返回刷新后查看');
}

// 自动重试（retryOnFixture）前后必须还是同一场：对手换了，或者这场刚有了结果（录分、退赛判胜），不能把比分记上去。first 由每次请求新建
function checkSameFixture(first, f) {
  const now = OF.canon([f.a, f.b, f.done ? seenKey(f) : '']);
  if (first.sig === undefined) first.sig = now;
  else if (first.sig !== now) deny('这场的对手或比分刚有变动，请返回刷新后再录');
}

function recordEventMatch(args, uid) { const first = {}; return retryOnFixture(() => recordEventMatchOnce(args || {}, uid, first)); }
async function recordEventMatchOnce({ drawId, key, date, sets, confirmImpact, reason, drawVersion, seen }, uid, first) {
  const ctx = await loadFixture(drawId, key);
  const { draw, f } = ctx;
  if (drawVersion !== undefined && drawVersion !== (draw.drawVersion || 0)) deny('对阵已更新，请重新打开场次录分');
  if (!f.ready) deny(f.void ? '这场比赛因退赛已取消' : E.lineupPending(f) ? '这次对抗的阵容还没公布，公布后再录分' : '对手还没确定，等上一轮打完再录分');
  checkSeen(seen, f);
  checkSameFixture(first, f);
  const ended = '这个活动已提前结束，未打场次不再录分';
  if (draw.endedAt && !f.done) deny(ended);
  const map = await drawUidMap(drawId, {});
  const owner = draw._openid === uid;
  const adminEntry = !f.done && isAdmin(uid);
  if (!owner && !adminEntry && f.aMembers.concat(f.bMembers).map((n) => map[n] || '').indexOf(uid) < 0) deny('只有这场的球员或活动发起人可以录分');
  // 淘汰赛对手退赛自动判的弃权胜（没有比赛记录）：球员不能录成正常比分，不然退赛的人又晋级了
  if (f.virtual && !owner) deny('这场有人退赛，已自动判胜，如有异议请联系发起人');
  // 已双方确认的比分不能直接覆盖，只能走「申请修改比分」；有待处理申请时也不能改
  const cur = f.recordId ? await getDoc('matches', f.recordId) : null;
  if (cur) {
    if ((cur.outcome || 'normal') !== 'normal' && !owner) deny('这场已由发起人按弃权 / 退赛处理，如有异议请联系发起人');
    if ((cur.outcome || 'normal') === 'normal') {
      const cs = await confirmState(cur, await sidesOf(cur, {}));
      // 发起人 / 管理员录入才锁定的：发起人自己照样能直接改；球员确认、裁定、更正锁定的谁都不能直接改
      if (cs.confirmed && !(owner && cs.organizer)) deny(owner ? '比分已经锁定，如需修改请在比赛详情里撤销赛果后重新录分，或找管理员更正' : '比分已经锁定，如需修改请在比赛详情里「申请修改比分」');
    }
    const pend = await getDoc('requests', 'sc_' + cur._id);
    if (pend && (pend.status === 'pending' || pend.status === 'processing')) {
      if (pend.baseSig && pend.baseSig !== sigOf(cur)) await finish(pend._id, { status: 'stale' }).catch(() => {});
      else deny('这场有待处理的改分申请，处理完之前不能改比分');
    }
  }
  const rule = E.ruleFor(draw, key);
  const res = checkedScore(sets, rule);
  const r = await writeFixture(ctx, {
    date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : today(),
    bestOf: rule.bestOf, setGames: rule.setGames, noAd: rule.noAd,
    sets: res.sets, winner: res.winner, setsWon: res.won, outcome: 'normal', recordedBy: uid,
  }, { owner, confirmImpact, reason: cleanReason(reason, !!confirmImpact), adminRecorder: adminEntry && !owner ? uid : '', endedMsg: ended });
  if (r.needConfirm) return r;
  if (r.voided.length) await logAction({ type: 'impact', drawId, drawKey: key, matchId: r.matchId, by: uid, reason: cleanReason(reason), voided: r.voided });
  // 改分留档：这一场原来已经有比分、这次改了（第一次录分不记）
  const prev = r.previous;
  if (prev && (OF.canon(prev.sets || []) !== OF.canon(res.sets) || prev.winner !== res.winner || prev.outcome !== 'normal')) {
    await logAction({ type: 'edit', drawId, drawKey: key, matchId: r.matchId, by: uid, from: prev, to: { sets: res.sets, winner: res.winner } });
  }
  return r;
}

// 发起人处理一场活动：赛前弃权（不填局分）/ 中途退赛（填实际已打局分）。必须填原因，留档
function resolveFixture(args, uid) { const first = {}; return retryOnFixture(() => resolveFixtureOnce(args || {}, uid, first)); }
async function resolveFixtureOnce({ drawId, key, kind, loser, reason, sets, date, confirmImpact, seen }, uid, first) {
  const ctx = await loadFixture(drawId, key);
  const { draw, f } = ctx;
  if (draw._openid !== uid) deny('只有活动发起人可以判弃权 / 退赛');
  if (!f.ready) deny(f.void ? '这场比赛因退赛已取消' : E.lineupPending(f) ? '这次对抗的阵容还没公布，不能处理' : '对手还没确定，不能处理');
  checkSeen(seen, f);
  checkSameFixture(first, f);
  const ended = '这个活动已提前结束，未打场次不再处理';
  if (draw.endedAt && !f.done) deny(ended);
  if (kind !== 'walkover' && kind !== 'retired') deny('请选择弃权或中途退赛');
  if (loser !== 'a' && loser !== 'b') deny('请选择弃权 / 退赛的一方');
  const why = cleanReason(reason, true);
  const rule = E.ruleFor(draw, key);
  let played = [];
  if (kind === 'retired') {
    const tb = (v) => (v === undefined || v === null || v === '' ? '' : v);
    played = parseSets((Array.isArray(sets) ? sets : []).map((x) => Object.assign({}, x, { tbA: tb(x && x.tbA), tbB: tb(x && x.tbB) })), true).map((x) => {
      const o = { a: x.a, b: x.b };
      if (x.tbA !== '' || x.tbB !== '') { // 抢七小分：两边都要填，而且是 0～99 的整数（不能是小数、负数、文字）
        const ta = /^\d{1,2}$/.test(x.tbA) ? Number(x.tbA) : NaN, tbB = /^\d{1,2}$/.test(x.tbB) ? Number(x.tbB) : NaN;
        if (!Number.isInteger(ta) || !Number.isInteger(tbB)) deny('抢七小分不对');
        o.tbA = ta; o.tbB = tbB;
      }
      return o;
    });
    if (!played.length) deny('中途退赛请填写实际已打的局分');
    if (played.length > rule.bestOf) deny(`这场最多打 ${rule.bestOf} 盘，请检查局分`);
  }
  const winner = loser === 'a' ? 'b' : 'a';
  const pendId = f.recordId ? 'sc_' + f.recordId : 'sc_' + evId(drawId, key);
  const pend = await getDoc('requests', pendId);
  if (isBusyClaim(pend)) deny('这场的改分申请正在处理中，请稍后再试');
  const r = await writeFixture(ctx, {
    date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : today(),
    bestOf: rule.bestOf, setGames: rule.setGames, noAd: rule.noAd,
    sets: played, winner, setsWon: { a: 0, b: 0 }, outcome: kind, recordedBy: uid,
    resolution: { type: kind, side: loser, reason: why, by: uid, at: Date.now() },
  }, { owner: true, confirmImpact, reason: why, endedMsg: ended });
  if (r.needConfirm) return r;
  if (pend && isOpenReq(pend)) await finish(pend._id, { status: 'stale', handledBy: uid, handleNote: '发起人已按弃权 / 退赛处理' }).catch(() => {});
  const curPend = 'sc_' + r.matchId;
  if (curPend !== pendId) {
    const p2 = await getDoc('requests', curPend).catch(() => null); // 结果已经写进去了，这里读失败不算失败
    if (p2 && isOpenReq(p2)) await finish(p2._id, { status: 'stale', handledBy: uid, handleNote: '发起人已按弃权 / 退赛处理' }).catch(() => {});
  }
  await logAction({ type: kind, drawId, drawKey: key, matchId: r.matchId, by: uid, side: loser, entrant: loser === 'a' ? f.a : f.b, reason: why, previous: r.previous, voided: r.voided });
  return r;
}

/* ---------- 比分纠错 ---------- */
// 管理员更正比分（日常比赛和活动比赛都可以）：不需要填原因，直接生效并留档（谁改的、改前改后的比分）。
// 更正后的比分算双方确认（锁定），这场待处理的改分申请随之失效。
// 活动比赛：会改变后续已录分的场次时先返回 { needConfirm, impact }，带 confirmImpact 再提交，受影响的比分作废并留档。
// 只改正常比分；弃权 / 退赛的处理、签表、退赛申请仍然只有发起人能做。
// 日常比赛：读到之后、写入之前别人改过 / 锁定 / 撤销了就拒绝，避免同时改分时后写的盖掉先写的（2026-11-29）。
async function adminFixScore({ matchId, sets, reason, confirmImpact }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  const { m, fin } = await loadMatch(matchId, uid, {});
  if (!m) deny('比赛记录不存在');
  if (fin) deny(fin);
  const event = !!m.drawId;
  if (event && !m.drawKey) deny('这条活动记录没有对应的场次，不能更正');
  if (await supersededBy(m)) deny('这条比分已被新的记录取代');
  const why = cleanReason(reason);
  const res = checkedScore(sets, await ruleOfMatch(m));
  if (OF.canon(res.sets) === OF.canon(m.sets || []) && res.winner === m.winner) deny('新比分和原比分一样');
  const ctx = event ? await loadFixture(m.drawId, m.drawKey) : null;
  const reqId = 'sc_' + m._id;
  const pend = await getDoc('requests', reqId);
  const open = isOpenReq(pend);
  if (open && !(await claim(reqId, uid))) deny('这场的改分申请正在处理中，请稍后再试');
  let newId = m._id, voided = [];
  try {
    const lastChange = { how: 'admin', by: uid, at: Date.now() };
    if (event) {
      const r = await writeFixture(ctx, {
        date: m.date, bestOf: m.bestOf, setGames: m.setGames, noAd: m.noAd, recordedBy: m.recordedBy || recorderOf(m),
        sets: res.sets, winner: res.winner, setsWon: res.won, outcome: 'normal', lastChange,
      }, { owner: true, confirmImpact, reason: why || '管理员更正比分', ruledBy: uid, expectMatch: m });
      if (r.needConfirm) { if (open) await release(reqId); return r; }
      newId = r.matchId; voided = r.voided || [];
    } else {
      const baseSig = sigOf(m);
      await db.runTransaction(async (tx) => {
        const ref = tx.collection('matches').doc(m._id);
        const cur = await readOptionalDoc(ref);
        if (!cur) deny('这场比赛已被撤销');
        if (sigOf(cur) !== baseSig) deny('比分刚被别人改过，请刷新后再更正');
        await ref.update({ data: { sets: res.sets, winner: res.winner, setsWon: res.won, editedAt: db.serverDate(), lastChange } });
        const nm = Object.assign({}, cur, { sets: res.sets, winner: res.winner, setsWon: res.won, lastChange });
        await tx.collection('verified').doc(m._id).set({ data: { snap: OF.snapOf(nm), adminSig: sigOf(nm), at: db.serverDate() } });
      });
    }
    if (open) await finish(reqId, { status: 'stale', handledBy: uid, handleNote: '管理员已更正比分' });
  } catch (e) { if (open) await releaseHeld(reqId); throw e; }
  await logAction({ type: 'adminScore', matchId: newId, drawId: m.drawId || '', drawKey: m.drawKey || '', by: uid, byAdmin: true, reason: why, from: { sets: m.sets || [], winner: m.winner }, to: { sets: res.sets, winner: res.winner }, voided });
  return { ok: true, matchId: newId, voided };
}

// 已双方确认的比分：参赛者提交修改申请（新比分 + 原因）；处理前正式战绩、排名、晋级都不变
async function requestScoreChange({ matchId, sets, reason }, uid) {
  const { m, fin, ids, side } = await loadMatch(matchId, uid, {});
  if (fin) deny(fin);
  if (!m.drawId) deny('日常比赛的比分有误请找管理员更正');
  if (!side) deny('只有这场比赛的参加者可以申请修改比分');
  if (await supersededBy(m)) deny('这条比分已被新的记录取代');
  const st = await confirmState(m, ids);
  if (!st.confirmed) deny('比分还没有双方确认，可以直接在场次里修改');
  const why = cleanReason(reason, true);
  const res = checkedScore(sets, await ruleOfMatch(m));
  if (OF.canon(res.sets) === OF.canon(m.sets || []) && res.winner === m.winner) deny('新比分和原比分一样');
  const id = 'sc_' + m._id;
  await freeLock(id, st.sig);
  try {
    await db.collection('requests').add({
      data: {
        _id: id, type: 'score', matchId: m._id, drawId: m.drawId || '', drawKey: m.drawKey || '', baseSig: st.sig,
        from: { sets: m.sets || [], winner: m.winner }, to: { sets: res.sets, winner: res.winner, setsWon: res.won },
        reason: why, requesterId: uid, requesterSide: side, status: 'pending', createdAt: db.serverDate(),
      },
    });
  } catch (e) { deny('已经有一条待处理的申请，请等对方处理'); }
  return { requestId: id };
}

// 把申请里的新比分写进比赛记录；活动比赛会检查对后续场次的影响
async function applyScoreChange(m, req, how, uid, opts) {
  const to = req.to;
  if (m.drawId && m.drawKey) {
    const ctx = await loadFixture(m.drawId, m.drawKey);
    return writeFixture(ctx, {
      date: m.date, bestOf: m.bestOf, setGames: m.setGames, noAd: m.noAd, recordedBy: m.recordedBy || recorderOf(m),
      sets: to.sets, winner: to.winner, setsWon: to.setsWon, outcome: 'normal',
      lastChange: { requestId: req._id, how, by: uid, at: Date.now() },
    }, Object.assign(
      { owner: how === 'rule', confirmImpact: opts.confirmImpact, reason: opts.reason, expectMatch: m },
      how === 'rule' ? { ruledBy: uid } : { confirmUids: [req.requesterId, uid] }
    ));
  }
  await db.collection('matches').doc(m._id).update({ data: { sets: to.sets, winner: to.winner, setsWon: to.setsWon, lastChange: { requestId: req._id, how, by: uid, at: Date.now() } } });
  const nm = await getDoc('matches', m._id);
  const ids = await sidesOf(nm, {});
  const sig = sigOf(nm);
  await addConfirms(nm, sig, ids, [req.requesterId, uid]);
  if ((await confirmState(nm, ids)).confirmed) await markVerified(nm); // 日常比赛：新比分双方认可，更新正式战绩快照
  return { matchId: nm._id, voided: [] };
}
async function addConfirms(m, sig, ids, uids) {
  for (const u of uids) {
    const sd = sideOf(ids, u);
    if (!sd) continue;
    await db.collection('confirms').add({ data: { _id: md5(`${m._id}|${u}|${sig}`), matchId: m._id, sig, side: sd, openid: u, createdAt: db.serverDate() } }).catch(() => {});
  }
}

async function loadRequest(requestId, type) {
  const req = typeof requestId === 'string' && requestId ? await getDoc('requests', requestId) : null;
  if (!req || req.type !== type) deny('申请不存在');
  if (isBusyClaim(req)) deny('这条申请正在处理中，请稍后再试');
  if (req.status !== 'pending' && !isStaleClaim(req)) deny('这条申请已经处理过了'); // 处理中断（超时）的可以重新处理
  return req;
}
// 比分在申请之后又变了：申请失效（避免拿旧申请覆盖新比分）；用 readOptionalDoc 区分「真被删了」和「数据库暂时超时」
async function stillSame(req) {
  const m = await readOptionalDoc(db.collection('matches').doc(req.matchId));
  if (!m || sigOf(m) !== req.baseSig) { await finish(req._id, { status: 'stale' }); return null; }
  return m;
}

// 对方同意 / 拒绝
async function respondScoreChange({ requestId, accept, note }, uid) {
  const req = await loadRequest(requestId, 'score');
  const m0 = await getDoc('matches', req.matchId);
  if (!m0) deny('比赛记录不存在');
  if (m0.drawId) {
    const dr = await getDoc('draws', m0.drawId);
    if (dr && dr.deleted) deny('所属活动已删除');
  }
  const ids = await sidesOf(m0, {});
  const my = sideOf(ids, uid);
  if (!my || my === req.requesterSide) deny('只有对方球员可以同意或拒绝这条申请');
  const noteText = cleanReason(note);
  if (!(await claim(requestId, uid))) deny('这条申请已经处理过了');
  try {
    const m = await stillSame(req);
    if (!m) deny('比分已经变动，这条申请失效了');
    if (!accept) {
      await finish(requestId, { status: 'rejected', handledBy: uid, handleNote: noteText });
      return { status: 'rejected' };
    }
    const r = await applyScoreChange(m, req, 'accept', uid, {});
    await finish(requestId, { status: 'accepted', handledBy: uid, handleNote: noteText, voided: r.voided || [] });
    return { status: 'accepted' };
  } catch (e) { await releaseHeld(requestId); throw e; }
}

// 活动发起人裁定（必须填原因）；日常比赛没有发起人，不能单方面裁定
async function ruleScoreChange({ requestId, accept, reason, confirmImpact }, uid) {
  const req = await loadRequest(requestId, 'score');
  if (!req.drawId) deny('日常比赛没有活动发起人，只能由对方同意或拒绝');
  const draw = await getDoc('draws', req.drawId);
  if (!draw || draw.deleted) deny('活动已删除');
  if (draw._openid !== uid) deny('只有活动发起人可以裁定');
  const why = cleanReason(reason, true);
  if (!(await claim(requestId, uid))) deny('这条申请已经处理过了');
  try {
    const m = await stillSame(req);
    if (!m) deny('比分已经变动，这条申请失效了');
    if (!accept) {
      await finish(requestId, { status: 'rejected', handledBy: uid, handleNote: why, ruling: true });
      return { status: 'rejected' };
    }
    const r = await applyScoreChange(m, req, 'rule', uid, { confirmImpact, reason: why });
    if (r.needConfirm) { await release(requestId); return r; }
    await finish(requestId, { status: 'ruled', handledBy: uid, handleNote: why, ruling: true, voided: r.voided || [] });
    return { status: 'ruled', voided: r.voided || [] };
  } catch (e) { await releaseHeld(requestId); throw e; }
}

async function cancelScoreChange({ requestId }, uid) {
  const req = await loadRequest(requestId, 'score');
  if (req.requesterId !== uid) deny('只有申请人可以撤回');
  if (!(await claim(requestId, uid))) deny('这条申请已经处理过了');
  await finish(requestId, { status: 'cancelled', handledBy: uid });
  return { status: 'cancelled' };
}

// 比赛详情里显示的申请状态
async function requestView(m, ids, uid, cache) {
  const req = await cget(cache, 'requests', 'sc_' + m._id);
  if (!req || (req.status !== 'pending' && req.status !== 'processing')) return null;
  if (req.baseSig && req.baseSig !== sigOf(m)) return null;
  const draw = m.drawId ? await cget(cache, 'draws', m.drawId) : null;
  const my = sideOf(ids, uid);
  const canSeeReason = req.requesterId === uid || !!my || (!!draw && draw._openid === uid);
  return {
    id: req._id, reason: canSeeReason ? E.reasonOf(req.reason) : '', from: E.scoreText(req.from.sets), to: E.scoreText(req.to.sets), toWinner: req.to.winner,
    requester: await nameOf(req.requesterId, '球友', (cache && cache.names) || {}), mine: req.requesterId === uid,
    canRespond: !!my && my !== req.requesterSide, canRule: !!draw && draw._openid === uid, canCancel: req.requesterId === uid,
    daily: !m.drawId,
  };
}

/* ---------- 退赛 ---------- */
// 报名阶段：直接取消报名（小程序端 cancelSignup）。签表生成后：球员提交申请，由发起人处理；发起人也可以直接登记
async function entrantsOf(draw, uid) {
  const map = await drawUidMap(draw._id, {});
  return (draw.entrants || []).filter((e) => E.membersOf(draw, e).some((n) => map[n] === uid));
}
const WD_GONE = '对阵已调整';
const wdReqId = (drawId, entrant) => 'wd_' + md5(`${drawId}#${entrant}`); // 同一位参加者同时只有一条退赛申请
// 遭遇赛、红蓝对抗不登记退赛：有人来不了，只在 TA 要打的那场判弃权
const noWithdraw = (d) => (E.isTeam(d) ? '遭遇赛不登记整队退赛，有人来不了请发起人在那一场判弃权'
  : E.isRedblue(d) ? '红蓝对抗不登记退赛，有人来不了请发起人在那一场判弃权，还没打的也可以换人' : '');
async function requestWithdraw({ drawId, reason }, uid) {
  const draw = await loadDraw(drawId);
  if (draw.status === 'signup') deny('还在报名阶段，直接「取消报名」即可');
  if (noWithdraw(draw)) deny(noWithdraw(draw));
  if (draw.endedAt) deny('这个活动已提前结束');
  const ents = await entrantsOf(draw, uid);
  if (!ents.length) deny('你不在这个活动的参加名单里');
  const wd = E.withdrawalsOf(draw);
  const entrant = ents.find((e) => !wd[e]);
  if (!entrant) deny('你已经退赛了');
  const why = cleanReason(reason, true);
  const id = wdReqId(drawId, entrant);
  await freeLock(id);
  try {
    await db.collection('requests').add({ data: { _id: id, type: 'withdraw', drawId, entrant, requesterId: uid, reason: why, status: 'pending', createdAt: db.serverDate() } });
  } catch (e) { deny('已经提交过退赛申请，请等发起人处理'); }
  return { requestId: id };
}

// 发起人处理退赛（审批申请，或直接登记）：必须填原因；小组赛必须明确选择处理方式
async function handleWithdraw({ drawId, entrant, requestId, approve, policy, reason, confirmImpact }, uid) {
  const draw = await loadDraw(drawId);
  if (draw._openid !== uid) deny('只有活动发起人可以处理退赛');
  if (noWithdraw(draw)) deny(noWithdraw(draw));
  if (draw.endedAt) deny('这个活动已提前结束');
  const why = cleanReason(reason, true);
  let req = null;
  if (requestId) {
    req = await loadRequest(requestId, 'withdraw');
    if (req.drawId !== drawId) deny('申请不属于这个活动');
    entrant = req.entrant;
    if (!(await claim(requestId, uid))) deny('这条申请已经处理过了');
  }
  try {
    if (!approve) {
      if (!req) deny('请选择要处理的申请');
      await finish(requestId, { status: 'rejected', handledBy: uid, handleNote: why });
      return { status: 'rejected' };
    }
    if (!entrant || (draw.entrants || []).indexOf(entrant) < 0) {
      if (!req) deny('参加者不存在');
      // 申请之后对阵重新排过，这一队已经不在了：把申请结掉，不然一直挂着处理不了
      await finish(requestId, { status: 'stale', handledBy: uid, handleNote: WD_GONE });
      deny(`对阵已经调整过，「${entrant}」不在现在的参加名单里，这条申请已作废；还要退赛的请 TA 重新申请，或直接登记退赛`);
    }
    const wd = E.withdrawalsOf(draw);
    if (wd[entrant]) {
      if (!req) deny('已经登记过退赛');
      // 退赛早就直接登记过、申请还挂着（以前留下的）：点同意只把申请结掉，不重复登记、不改处理方式（already 让页面说清楚）
      const { stage = '', policy: done = '' } = wd[entrant];
      await finish(requestId, { status: 'accepted', handledBy: uid, handleNote: why, stage, policy: done });
      return { status: 'accepted', already: true, stage, policy: done, walkovers: 0, voided: [] };
    }
    const list = await officialEventMatches(drawId);
    // 在哪个阶段退赛：还没进淘汰赛对阵 → 小组赛退赛（必须选处理方式），进了的按淘汰赛处理（对阵和已录比分不动）
    const sched = E.scheduleOf(draw, list);
    const stage = E.withdrawStage(draw, sched, entrant);
    if (stage === 'group' && policy !== 'walkover' && policy !== 'void') deny('小组赛阶段退赛请选择处理方式：未赛场次判对手弃权胜，或取消该球员全部小组成绩');
    const entry = { entrant, stage, policy: stage === 'group' ? policy : 'walkover', reason: why, by: uid, at: Date.now(), requestId: requestId || '' };
    if (stage === 'ko') entry.keepSeat = true;
    const draw2 = Object.assign({}, draw, { withdrawals: (draw.withdrawals || []).concat([entry]) });
    // 小组赛「未赛判弃权」：把 TA 没打的小组赛写成弃权记录（每场一条，不伪造局分）
    const woRecords = [];
    if (stage === 'group' && policy === 'walkover') {
      sched.filter((x) => /^g/.test(x.key) && !x.done && (x.a === entrant || x.b === entrant)).forEach((x) => {
        const loser = x.a === entrant ? 'a' : 'b';
        woRecords.push({ x, loser });
      });
    }
    const fake = woRecords.map(({ x, loser }) => ({ _id: evId(drawId, x.key), drawId, drawKey: x.key, ea: x.a, eb: x.b, a: x.aMembers, b: x.bMembers, winner: loser === 'a' ? 'b' : 'a', sets: [], outcome: 'walkover', createdAt: Date.now() }));
    const impact = E.impactOf(draw, list, draw2, list.concat(fake));
    if (impact.length && !confirmImpact) { if (req) await release(requestId); return { needConfirm: true, impact }; }
    // 没打的场次判弃权的记录先算好（字段和 writeFixture 写的一样），下面和登记退赛在同一个事务里写
    const map = woRecords.length ? await drawUidMap(drawId, {}) : {};
    const wos = woRecords.map(({ x, loser }) => {
      const f = E.findFixture(draw2, list, x.key) || x;
      const rule = E.ruleFor(draw2, x.key);
      const id = evId(drawId, x.key);
      const old = list.find((m) => m.drawKey === x.key);
      return {
        id, key: x.key, base: old && old._id === id ? old : null,
        doc: fixtureDoc(draw2, f, map, {
          date: today(), bestOf: rule.bestOf, setGames: rule.setGames, noAd: rule.noAd,
          sets: [], winner: loser === 'a' ? 'b' : 'a', setsWon: { a: 0, b: 0 }, outcome: 'walkover', recordedBy: uid,
          resolution: { type: 'withdraw', side: loser, reason: why, by: uid, at: Date.now() },
        }),
      };
    });
    const wosIds = new Set(wos.map((w) => w.id));
    const impIds = Array.from(new Set(impact.map((x) => x.recordId).filter((x) => x && !wosIds.has(x))));
    const impConfirms = impIds.length ? await byIds('confirms', impIds, 'matchId') : [];
    let voided = [];
    // 登记退赛、没打场次的弃权记录和受影响后续场次的作废放在同一个事务里写，要么一起生效，要么都不写
    const registered = await db.runTransaction(async (tx) => {
      const ref = tx.collection('draws').doc(drawId);
      const current = await readOptionalDoc(ref);
      if (!current || current.deleted) deny('活动不存在，可能已被删除');
      if (current.endedAt) {
        const rref = req && tx.collection('requests').doc(requestId);
        const r = rref && await readOptionalDoc(rref);
        if (r && r.status === 'processing') await rref.update({ data: { status: 'cancelled', handleNote: '活动已提前结束', handledAt: db.serverDate(), claimedBy: '', claimedMs: 0 } });
        return false;
      }
      if (JSON.stringify(current.withdrawals || []) !== JSON.stringify(draw.withdrawals || [])) deny('刚登记了另一条退赛，需要重新计算，请刷新后重试');
      const again = '对阵或比分刚有变动，需要重新计算，请刷新后重试';
      if ((current.drawVersion || 0) !== (draw.drawVersion || 0) || (current.fixtureVersion || 0) !== (draw.fixtureVersion || 0)) deny(again);
      const mrefs = wos.map((w) => tx.collection('matches').doc(w.id));
      const latest = [];
      for (const r of mrefs) latest.push(await readOptionalDoc(r));
      if (wos.some((w, i) => fixtureSig(latest[i]) !== fixtureSig(w.base))) deny(again);
      for (let i = 0; i < wos.length; i++) await mrefs[i].set({ data: Object.assign(wos[i].doc, { rev: revOf(latest[i]) + 1, createdAt: db.serverDate() }) });
      const vd = [];
      for (const impId of impIds) {
        const iref = tx.collection('matches').doc(impId);
        const im = await readOptionalDoc(iref);
        if (!im) continue;
        vd.push(snapRemoved(im));
        await iref.remove();
        const vref = tx.collection('verified').doc(impId);
        if (await readOptionalDoc(vref)) await vref.remove();
        const pref = tx.collection('requests').doc('sc_' + impId);
        const pm = await readOptionalDoc(pref);
        if (pm && isOpenReq(pm)) await pref.update({ data: { status: 'stale', handleNote: '比赛记录已作废', handledAt: db.serverDate() } });
      }
      for (const c of impConfirms) {
        const cref = tx.collection('confirms').doc(c._id);
        if (await readOptionalDoc(cref)) await cref.remove();
      }
      // 发起人没点申请、直接登记的：TA 之前提交的退赛申请一起结掉，不然会一直挂着「待处理」
      if (!req) {
        const rref = tx.collection('requests').doc(wdReqId(drawId, entrant));
        const r = await readOptionalDoc(rref);
        if (r && isOpenReq(r)) await rref.update({ data: { status: 'accepted', handledBy: uid, handleNote: why, handledAt: db.serverDate(), stage, policy: entry.policy, claimedBy: '', claimedMs: 0 } });
      }
      await ref.update({ data: { withdrawals: draw2.withdrawals, fixtureVersion: (current.fixtureVersion || 0) + 1 } });
      voided = vd;
      return true;
    });
    if (!registered) deny('这个活动已提前结束');
    // 升级前小程序端写的同一场旧记录：删掉，保证一场只有一条（和 writeFixture 一样）
    for (const w of wos) {
      const dup = (await db.collection('matches').where({ drawId, drawKey: w.key }).get()).data.filter((m) => m._id !== w.id);
      if (dup.length) await voidRecords(dup.map((m) => m._id));
    }
    for (const impId of impIds) await db.collection('confirms').where({ matchId: impId }).remove().catch(() => {});
    if (req) await finish(requestId, { status: 'accepted', handledBy: uid, handleNote: why, stage, policy: entry.policy, voided });
    else await logAction({ type: 'withdraw', drawId, entrant, by: uid, reason: why, stage, policy: entry.policy, voided });
    return { status: 'accepted', stage, policy: entry.policy, walkovers: woRecords.length, voided };
  } catch (e) { if (req) await releaseHeld(requestId); throw e; }
}

// 活动详情：待处理的退赛申请（发起人看全部，球员看自己的）和处理记录
const DRAW_REQUEST_TYPES = ['withdraw', 'score'];
async function drawRequests({ drawId }, uid) {
  const draw = await loadDraw(drawId);
  const owner = draw._openid === uid;
  // 只查申请类记录（退赛 / 改分；发起人直接登记退赛的留档也是 withdraw），并分页读全：活动的审计留档（录分、改分、调整对阵…）
  // 也存在 requests 里，以前不排序取 200 条，留档多了会把新的退赛申请挤掉。普通成员只查自己发起的
  const w = Object.assign({ drawId, type: _.in(DRAW_REQUEST_TYPES) }, owner ? {} : { requesterId: uid });
  const rows = (await allDocs('requests', w)).sort((p, q) => tsOf(q) - tsOf(p));
  // 申请人昵称一次查齐（每个账号取最早的本人资料，和 profileOf 一致）
  const names = {};
  (await byIds('players', rows.map((x) => x.requesterId), '_openid')).filter((p) => p.self)
    .sort((a, b) => tsOf(a) - tsOf(b)).forEach((p) => { if (!(p._openid in names)) names[p._openid] = p.name || ''; });
  const list = rows.map((x) => ({
    id: x._id, type: x.type, status: x.status, entrant: x.entrant || '', reason: E.reasonOf(x.reason), note: E.reasonOf(x.handleNote),
    requester: x.requesterId ? names[x.requesterId] || '球友' : '', stage: x.stage || '', policy: x.policy || '',
    drawKey: x.drawKey || '', at: tsOf(x),
  }));
  return { owner, list, withdrawals: E.publicDraw(draw).withdrawals || [], myEntrants: await entrantsOf(draw, uid) };
}

async function loadDraw(drawId) {
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const d = await getDoc('draws', drawId);
  if (!d) deny('活动不存在');
  if (d.deleted) deny('活动已删除');
  d._id = drawId;
  return d;
}
// 活动详情页一次取齐（只读）：活动、报名名单、我的资料、退赛申请。
/* ---------- 遭遇赛选手池调档（2026-12-15 用户要求） ---------- */
// 管理员在报名中随时调整任意已报名选手的 A / B / C 档位（传 '' 或 null 恢复按水平自动分档），存入 draws.poolTiers[uid]
async function setPoolTier({ drawId, targetUid, tier }, uid) {
  await manageDraw(drawId, uid);
  const d = await loadDraw(drawId);
  if (!E.isTeam(d)) deny('只有遭遇赛支持 ABC 选手池分档');
  if (d.status !== 'signup') deny('对阵生成后不能在选手池调档');
  if (d.endedAt) deny('这个活动已提前结束');
  if (typeof targetUid !== 'string' || !targetUid || targetUid.length > 64 || /^\$|\./.test(targetUid)) deny('选手信息不对');
  const cleanTier = tier === '' || tier === null || tier === undefined ? '' : E.normPoolTier(tier);
  if (tier !== '' && tier !== null && tier !== undefined && !cleanTier) deny('档位只能选 A、B 或 C');
  const su = await db.collection('signups').where({ drawId, _openid: targetUid }).limit(1).get().then((r) => r.data);
  if (!su.length) deny('这位球友不在当前报名名单里');
  let nextTiers = {}, nextRosterVer = 0;
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const cur = await readOptionalDoc(ref);
    if (!cur || cur.deleted || cur.status !== 'signup' || cur.endedAt) deny('活动状态已变化，请刷新后再试');
    const pt = plainObj(cur.poolTiers) ? Object.assign({}, cur.poolTiers) : {};
    if (cleanTier) pt[targetUid] = cleanTier; else delete pt[targetUid];
    nextTiers = pt;
    nextRosterVer = (cur.rosterVersion || 0) + 1;
    await ref.update({
      data: {
        poolTiers: Object.keys(pt).length ? _.set(pt) : _.remove(),
        rosterVersion: nextRosterVer,
        updatedAt: db.serverDate(), updatedBy: uid,
      },
    });
    await logAction({ type: 'setPoolTier', drawId, targetUid, tier: cleanTier, by: uid, byAdmin: true }, tx);
  });
  return { poolTiers: nextTiers, rosterVersion: nextRosterVer };
}

/* ---------- 遭遇赛阵容（2026-12-13；2026-12-15 升级：小组赛排阵锁定、淘汰赛每轮可改） ---------- */
// 小组赛阶段：每支队伍只交 1 套出战方案（key = 'group'，谁打单打、另外两人打双打），全小组赛通用且一经提交即锁定不可更改；
// 淘汰赛阶段：每轮对抗按具体 key（如 'k0-0' / '0-0'）各自提交，统一公布前随时可以修改，公布后该轮锁定，下一轮可重新排阵。
// 所有未公布的阵容存在 lineups（仅管理端，不进网关），公布前只有本队看得到自己交的；发起人或管理员「统一公布」后写入 draws.lineups。
const LINEUPS = 'lineups';
const luId = (drawId, key, team) => 'lu_' + md5(`${drawId}#${key}#${team}`);
async function teamDraw(drawId) {
  const d = await loadDraw(drawId);
  if (!E.isTeam(d)) deny('只有遭遇赛要交阵容');
  if (d.status === 'signup') deny('对阵生成后才能交阵容');
  if (d.endedAt) deny('这个活动已提前结束');
  return d;
}
function groupTeamNames(d) {
  const set = {};
  ((d && d.groups) || []).forEach((g) => ((g && g.members) || []).forEach((m) => { if (m && m.name) set[m.name] = 1; }));
  return set;
}
function groupRevealedSingle(d, team, ties) {
  for (const t of (ties || [])) {
    if (!E.isGroupTieKey(t.key) || (t.a !== team && t.b !== team)) continue;
    const lu = E.lineupOf(d, t.key, t.a, t.b);
    if (lu) return lu.s[t.a === team ? 0 : 1][0];
  }
  return '';
}
function pickSingleFor(d, docs, ties, t, team) {
  if (E.isGroupTieKey(t.key)) {
    const g = docs.find((x) => x.key === E.GROUP_LINEUP_KEY && x.team === team);
    if (g) return g.single || '';
    const rev = groupRevealedSingle(d, team, ties);
    if (rev) return rev;
  }
  const hit = docs.find((x) => x.key === t.key && x.team === team);
  return (hit && hit.single) || '';
}
// 交阵容 / 公布阵容 / 淘汰赛第一次录分期间别的场地录了分（只有 fixtureVersion 变了）：不让人刷新，重新读一遍再试（最多 3 次）。
//   对抗的两队按重新读到的比分算：前一轮比分改了、对手换了，照样按新对阵拒绝；对阵 / 淘汰赛版本变了照旧让人刷新
class FixtureMoved extends Deny {}
async function retryOnFixture(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (!(e instanceof FixtureMoved) || i >= 2) throw e; }
  }
}
function submitLineup(args, uid) { return retryOnFixture(() => submitLineupOnce(args || {}, uid)); }
async function submitLineupOnce({ drawId, key, single }, uid) {
  const d = await teamDraw(drawId);
  if (typeof key !== 'string' || !key || typeof single !== 'string' || !single) deny('请选择打单打的球员');
  const [list, map] = await Promise.all([officialEventMatches(drawId), drawUidMap(drawId, {})]);
  const ties = E.tiesOf(d, list);
  const isGroup = key === E.GROUP_LINEUP_KEY || E.isGroupTieKey(key);
  if (isGroup) {
    if (!E.hasGroups(d)) deny('这个活动没有小组赛阶段');
    let team = '';
    if (E.isGroupTieKey(key)) {
      const t = ties.find((x) => x.key === key);
      if (!t) deny('找不到这次对抗，对阵表可能已经重新生成');
      if (E.lineupOf(d, key, t.a, t.b)) deny('小组赛出战方案已确定，不得更改');
      team = [t.a, t.b].find((e) => E.membersOf(d, e).some((n) => map[n] === uid)) || '';
      if (!team) deny('只有这次对抗两队的球员可以交阵容');
    } else {
      const gNames = Object.keys(groupTeamNames(d));
      team = gNames.find((e) => E.membersOf(d, e).some((n) => map[n] === uid)) || '';
      if (!team) deny('只有参加小组赛的球员可以提交出战方案');
    }
    if (E.membersOf(d, team).indexOf(single) < 0) deny('打单打的球员要是本队的');
    if (groupRevealedSingle(d, team, ties)) deny('小组赛出战方案已确定，不得更改');
    const gv = groupVerOf(d);
    await db.runTransaction(async (tx) => {
      const cur = await readOptionalDoc(tx.collection('draws').doc(drawId));
      if (!cur || cur.deleted || cur.endedAt || groupVerOf(cur) !== gv) deny('对阵刚有更新，请刷新后再提交');
      if (groupRevealedSingle(cur, team, ties)) deny('小组赛出战方案已确定，不得更改');
      const ref = tx.collection(LINEUPS).doc(luId(drawId, E.GROUP_LINEUP_KEY, team));
      const prev = await readOptionalDoc(ref);
      if (prev && groupVerOf(prev) === gv) deny('小组赛出战方案已确定，不得更改');
      await ref.set({ data: { drawId, key: E.GROUP_LINEUP_KEY, team, vs: '', single, by: uid, drawVersion: cur.drawVersion || 0, groupVersion: gv, at: db.serverDate() } });
    });
    return { key: E.GROUP_LINEUP_KEY, team, single, locked: true };
  }
  const t = ties.find((x) => x.key === key);
  if (!t) deny('找不到这次对抗，对阵表可能已经重新生成');
  if (!t.ready) deny('对手还没确定，等上一轮打完再交阵容');
  if (E.lineupOf(d, key, t.a, t.b)) deny('这次对抗的阵容已经公布，不能再改');
  const team = [t.a, t.b].find((e) => E.membersOf(d, e).some((n) => map[n] === uid));
  if (!team) deny('只有这次对抗两队的球员可以交阵容');
  if (E.membersOf(d, team).indexOf(single) < 0) deny('打单打的球员要是本队的');
  const vs = team === t.a ? t.b : t.a;
  await db.runTransaction(async (tx) => {
    const cur = await readOptionalDoc(tx.collection('draws').doc(drawId));
    if (!cur || cur.deleted || cur.endedAt || (cur.drawVersion || 0) !== (d.drawVersion || 0) ||
        (cur.koVersion || 0) !== (d.koVersion || 0)) {
      deny('对阵或比分刚有更新，请刷新后再提交');
    }
    if ((cur.fixtureVersion || 0) !== (d.fixtureVersion || 0)) throw new FixtureMoved('对阵或比分刚有更新，请刷新后再提交');
    if (E.lineupOf(cur, key, t.a, t.b)) deny('这次对抗的阵容已经公布，不能再改');
    await tx.collection(LINEUPS).doc(luId(drawId, key, team)).set({
      data: { drawId, key, team, vs, single, by: uid, drawVersion: cur.drawVersion || 0, koVersion: cur.koVersion || 0, at: db.serverDate() },
    });
  });
  return { key, team, single, locked: false };
}
// 这个活动现在有效的阵容记录：
//   - 小组赛方案（key = 'group'）：分组版本（groupVersion）匹配、队伍在分组内、单打球员在本队（切换淘汰赛补位不失效）
//   - 淘汰赛方案（key = 对抗 key，及兼容旧数据）：对阵 / 淘汰赛版本匹配、这次对抗现在还是这两队、还没公布、单打球员在本队
async function lineupDocs(d, list, rawDocs) {
  const [docs, matches] = await Promise.all([rawDocs || allDocs(LINEUPS, { drawId: d._id }), list || officialEventMatches(d._id)]);
  const ties = E.tiesOf(d, matches);
  const open = {};
  ties.forEach((t) => { if (t.ready && !t.void && !E.lineupOf(d, t.key, t.a, t.b)) open[t.key] = t; });
  const gMap = groupTeamNames(d);
  const gVer = groupVerOf(d), dVer = d.drawVersion || 0, kVer = d.koVersion || 0;
  return docs.filter((x) => {
    if (E.membersOf(d, x.team).indexOf(x.single) < 0) return false;
    if (x.key === E.GROUP_LINEUP_KEY) return groupVerOf(x) === gVer && E.hasGroups(d) && !!gMap[x.team];
    if (E.isGroupTieKey(x.key)) {
      if (groupVerOf(x) !== gVer) return false;
    } else if ((x.drawVersion || 0) !== dVer || (x.koVersion || 0) !== kVer) {
      return false;
    }
    const t = open[x.key];
    return !!t && [t.a, t.b].sort().join('\n') === [x.team, x.vs].sort().join('\n');
  });
}
// 活动详情用：
//   sent { 对抗 key: [已交的队名] }（大家都能看到）；mine { 对抗 key: 本队交的单打 }（只有本队的人）；
//   group（有小组赛时）：{ submitted: [已定阵队名], total, myTeam, mine, locked, hasOpen }
async function lineupState(d, uid) {
  const [rawDocs, matches, map] = await Promise.all([allDocs(LINEUPS, { drawId: d._id }), officialEventMatches(d._id), drawUidMap(d._id, {})]);
  const docs = await lineupDocs(d, matches, rawDocs);
  const ties = E.tiesOf(d, matches);
  const myTeams = (d.entrants || []).filter((e) => E.membersOf(d, e).some((n) => map[n] === uid));
  const sent = {}, mine = {};
  ties.forEach((t) => {
    if (!t.ready || t.void || E.lineupOf(d, t.key, t.a, t.b)) return;
    [t.a, t.b].forEach((team) => {
      const s = pickSingleFor(d, docs, ties, t, team);
      if (!s) return;
      (sent[t.key] = sent[t.key] || []).push(team);
      if (myTeams.indexOf(team) >= 0) mine[t.key] = s;
    });
  });
  let group = null;
  if (E.hasGroups(d)) {
    const gNames = Object.keys(groupTeamNames(d));
    const singleOfTeam = (team) => {
      const doc = docs.find((x) => x.key === E.GROUP_LINEUP_KEY && x.team === team);
      return (doc && doc.single) || groupRevealedSingle(d, team, ties) || '';
    };
    const submitted = gNames.filter((team) => !!singleOfTeam(team));
    const myTeam = gNames.find((team) => myTeams.indexOf(team) >= 0) || '';
    const mySingle = myTeam ? singleOfTeam(myTeam) : '';
    const hasOpen = !!myTeam && ties.some((t) => E.isGroupTieKey(t.key) && t.ready && !t.void && !E.lineupOf(d, t.key, t.a, t.b) && (t.a === myTeam || t.b === myTeam));
    group = { submitted, total: gNames.length, myTeam, mine: mySingle, locked: !!mySingle, hasOpen };
  }
  return { sent, mine, group };
}
function revealLineups(args, uid) { return retryOnFixture(() => revealLineupsOnce(args || {}, uid)); }
async function revealLineupsOnce({ drawId }, uid) {
  await manageDraw(drawId, uid);
  const d = await teamDraw(drawId);
  const list = await officialEventMatches(drawId);
  const docs = await lineupDocs(d, list);
  const ties = E.tiesOf(d, list);
  const open = ties.filter((t) => t.ready && !t.void && !E.lineupOf(d, t.key, t.a, t.b));
  const go = open.filter((t) => pickSingleFor(d, docs, ties, t, t.a) && pickSingleFor(d, docs, ties, t, t.b));
  if (!go.length) deny(open.length ? '还没有两队都交了阵容的对抗' : '现在没有要公布的阵容');
  if (d.lineups !== undefined && !plainObj(d.lineups)) deny('活动数据不对，请联系管理员');
  let revealed = 0, waiting = 0;
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const cur = await readOptionalDoc(ref);
    // 改了对阵 / 补位：让人刷新；期间有人录了 / 改了比分（fixtureVersion 变了）：淘汰赛的对手可能换了，自动重新读一遍再公布
    if (!cur || cur.deleted || cur.endedAt || (cur.drawVersion || 0) !== (d.drawVersion || 0) ||
        (cur.koVersion || 0) !== (d.koVersion || 0)) {
      deny('对阵或比分刚有更新，请刷新后再公布');
    }
    if ((cur.fixtureVersion || 0) !== (d.fixtureVersion || 0)) throw new FixtureMoved('对阵或比分刚有更新，请刷新后再公布');
    if (cur.lineups !== undefined && !plainObj(cur.lineups)) deny('活动数据不对，请联系管理员');
    const todo = go.filter((t) => !E.lineupOf(cur, t.key, t.a, t.b));
    if (!todo.length) deny('阵容刚刚已经公布，请刷新查看');
    const data = { lineupVersion: (cur.lineupVersion || 0) + 1, updatedAt: db.serverDate() };
    for (const t of todo) {
      let sa = pickSingleFor(cur, docs, ties, t, t.a);
      let sb = pickSingleFor(cur, docs, ties, t, t.b);
      if (!E.isGroupTieKey(t.key)) {
        const da = await readOptionalDoc(tx.collection(LINEUPS).doc(luId(drawId, t.key, t.a)));
        const dbDoc = await readOptionalDoc(tx.collection(LINEUPS).doc(luId(drawId, t.key, t.b)));
        const valid = (doc, team, vs) => doc && (doc.drawVersion || 0) === (cur.drawVersion || 0) &&
          (doc.koVersion || 0) === (cur.koVersion || 0) && doc.team === team && doc.vs === vs &&
          E.membersOf(cur, team).indexOf(doc.single) >= 0;
        if (valid(da, t.a, t.b)) sa = da.single;
        if (valid(dbDoc, t.b, t.a)) sb = dbDoc.single;
      }
      data['lineups.' + t.key] = _.set({ teams: [t.a, t.b], singles: [sa, sb] });
    }
    await ref.update({ data });
    await logAction({ type: 'revealLineups', drawId, by: uid, keys: todo.map((t) => t.key) }, tx);
    revealed = todo.length;
    waiting = open.filter((t) => !E.lineupOf(cur, t.key, t.a, t.b)).length - todo.length;
  });
  return { revealed, waiting };
}

async function drawDetail({ drawId }, uid) {
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const draw = await getDoc('draws', drawId);
  if (!draw || draw.deleted) deny('活动不存在，可能已被删除');
  const soft = (p) => p.then((v) => ({ v }), (e) => {
    if (!(e instanceof Deny)) console.error(e);
    return { err: e instanceof Deny ? e.message : '服务器出错，请稍后再试' };
  });
  draw._id = drawId;
  const [signups, profs, requests, cup, lineup] = await Promise.all([
    allDocs('signups', { drawId }).then((rows) => rows.sort((a, b) => tsOf(a) - tsOf(b))),
    db.collection('players').where({ _openid: uid, self: true }).limit(100).get().then((r) => r.data),
    draw.status === 'signup' ? null : soft(drawRequests({ drawId }, uid)),
    draw.status === 'signup' || !isAdmin(uid) || !CUP.drawCupOf(draw) ? null : soft(cupFromDraw({ drawId }, uid, draw)),
    draw.status === 'signup' || !E.isTeam(draw) ? null : soft(lineupState(draw, uid)),
  ]);
  return {
    draw: E.publicDraw(draw), signups: signups.map(publicSignup),
    profile: (profs.sort((a, b) => tsOf(a) - tsOf(b)).map((p) => publicPlayer(p, uid)))[0] || null, // 和前端一样：取最早的那条本人资料
    requests: (requests && requests.v) || null,
    cup: (cup && cup.v) || null,
    lineup: (lineup && lineup.v) || null, // 遭遇赛：哪些队交了阵容、本队交的单打
  };
}

/* ---------- 活动天气（2026-12-10，和风天气） ---------- */
// 活动详情「时间地点」卡的天气：只读，查不查、查哪种看 E.weatherPlan（和前端同一套）。用和风天气 v1 接口（v7 要停用）。
//   同一城市共用一份：坐标取到 0.1 度（约 10 公里）去查，结果存在 weather_cache（仅管理端可读写），3 小时内不重复查；
//   按小时的预报只到查的时候往后 24 小时，存着的那份不到这次要的最后一个整点就重查（同一个钟点内查过的不重查，查了也一样）；
//   接口出错时 12 小时内的旧结果照用。每天最多真正调用 WEATHER_DAILY_CAP 次接口（计数也在 weather_cache），
//   超了当天就不显示，保证不出免费额度（每月 5 万次）。接口出错后先停一阵再试（15 分钟起翻倍，最长 6 小时；
//   和风天气说连续出错的请求可能被当成攻击、冻结账号）。没配置、查不到都只回 weather: null，不报错
const WEATHER = 'weather_cache';
const WEATHER_FRESH_MS = 3 * 3600 * 1000, WEATHER_STALE_MS = 12 * 3600 * 1000, WEATHER_DAILY_CAP = 1000;
const WEATHER_BACKOFF_MS = 15 * 60 * 1000, WEATHER_BACKOFF_MAX_MS = 6 * 3600 * 1000;
async function drawWeather({ drawId }) {
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const draw = await getDoc('draws', drawId);
  if (!draw || draw.deleted) deny('活动不存在，可能已被删除');
  const plan = E.weatherPlan(draw, Date.now());
  if (!plan || !WAPI.configured()) return { weather: null };
  const loc = E.locationOf(draw.location);
  const raw = await weatherRaw(plan.kind, loc.latitude.toFixed(1), loc.longitude.toFixed(1), plan.kind === 'hourly' ? plan.hours[plan.hours.length - 1] : '');
  return { weather: raw ? weatherView(plan, raw.json || {}, raw.at) : null };
}

const wFind = async (id) => (await db.collection(WEATHER).where({ _id: id }).limit(1).get()).data[0] || null;
// lastHour：按小时的这次要用到的最后一个整点（'YYYY-MM-DDTHH'，北京时间）；maxAge：存着的那份多久以内直接用（定时预热用得短一些）
async function weatherRaw(kind, lat, lon, lastHour, maxAge) {
  const id = `w_${kind}_${lat}_${lon}`.replace(/-/g, 'm').replace(/\./g, '_');
  const now = Date.now();
  const [hit, state] = await Promise.all([wFind(id), wFind('state')]);
  const covers = (doc) => !lastHour || (doc.json && Array.isArray(doc.json.hours) && doc.json.hours.some((h) => h && h.t === lastHour))
    || Math.floor(doc.at / 3600000) === Math.floor(now / 3600000); // 同一个钟点内重查结果一样，不重查
  if (hit && now - hit.at < (maxAge || WEATHER_FRESH_MS) && covers(hit)) return hit;
  const old = hit && now - hit.at < WEATHER_STALE_MS ? hit : null;
  if (state && state.until > now) return old; // 刚出过错，先停一阵
  // 只有接口本身出错才停一阵；记次数、存结果这些数据库读写出错不算（不然数据库偶尔出错也会让所有人停掉天气）
  try { if (!(await weatherQuota())) return old; } catch (e) { console.error('[天气] 记调用次数失败，这次不查', e); return old; }
  let json;
  try {
    json = await WAPI.get(kind === 'hourly'
      ? `/weather/v1/hourly/${lat}/${lon}?hours=24&lang=zh`
      : `/weather/v1/daily/${lat}/${lon}?days=7&lang=zh`);
  } catch (e) {
    const fails = ((state && state.fails) || 0) + 1;
    const wait = Math.min(WEATHER_BACKOFF_MAX_MS, WEATHER_BACKOFF_MS * Math.pow(2, fails - 1));
    console.warn('[天气] 查询失败', e && e.message, `，${Math.round(wait / 60000)} 分钟后再试`);
    try { await db.collection(WEATHER).doc('state').set({ data: { fails, until: now + wait, error: String((e && e.message) || '').slice(0, 120) } }); } catch (e2) { console.error(e2); }
    return old;
  }
  const doc = { kind, json: weatherSlim(kind, json), at: now };
  try {
    await db.collection(WEATHER).doc(id).set({ data: doc });
    if (state && state.fails) await db.collection(WEATHER).doc('state').set({ data: { fails: 0, until: 0 } });
  } catch (e) { console.error('[天气] 存缓存失败', e); } // 这次照样显示，下次再查
  return doc;
}

// 当天的接口调用次数（北京时间）：先读后加，几个人同时查最多多出几次，只是一道保险
async function weatherQuota() {
  const day = today(), id = 'quota_' + day;
  const q = await wFind(id);
  if (q && q.n >= WEATHER_DAILY_CAP) return false;
  if (q) await db.collection(WEATHER).doc(id).update({ data: { n: _.inc(1) } });
  else await db.collection(WEATHER).doc(id).set({ data: { day, n: 1 } });
  return true;
}

// 定时预热（2026-12-10）：触发器 weatherWarm 每小时跑一次（config.json），把 7 天内要显示天气的活动所在城市提前查好，
//   看活动的人直接用存着的那份，不用等接口。存着的超过 90 分钟就重查（触发早晚几秒也不会拖到 3 小时）；
//   一小时内就要改成按小时显示的活动，按小时的也先查好。和 drawWeather 同一份缓存、同一个每天上限、出错照样先停一阵。
//   云函数 10 秒超时：跑满 WEATHER_WARM_BUDGET_MS 就不再查新的，剩下的下次再查（已查好的下次直接跳过，轮得到）
const WEATHER_WARM_AGE_MS = 90 * 60 * 1000, WEATHER_WARM_EVERY_MS = 3600 * 1000, WEATHER_WARM_BUDGET_MS = 5000;
async function weatherWarm() {
  if (!WAPI.configured()) return { warmed: 0 };
  const now = Date.now();
  const from = new Date(now + 8 * 3600 * 1000 - 24 * 3600 * 1000).toISOString().slice(0, 10); // 北京时间昨天：只读还没过的活动
  const list = await allDocs('draws', { date: _.gt(from), deleted: _.neq(true) });
  const jobs = {};
  list.forEach((d) => {
    const loc = E.locationOf(d.location);
    if (!loc) return;
    const lat = loc.latitude.toFixed(1), lon = loc.longitude.toFixed(1);
    // 现在要显示的（按小时的要盖住最后一个整点），和一小时后要显示的（只要先有一份）
    [[now, true], [now + WEATHER_WARM_EVERY_MS, false]].forEach(([t, need]) => {
      const plan = E.weatherPlan(d, t);
      if (!plan) return;
      const k = `${plan.kind}|${lat}|${lon}`, last = need && plan.kind === 'hourly' ? plan.hours[plan.hours.length - 1] : '';
      if (!jobs[k]) jobs[k] = { kind: plan.kind, lat, lon, last };
      else if (last > jobs[k].last) jobs[k].last = last;
    });
  });
  let warmed = 0, skipped = 0;
  for (const j of Object.values(jobs)) { // 一个一个查，不并发打接口
    if (Date.now() - now > WEATHER_WARM_BUDGET_MS) { skipped++; continue; }
    const raw = await weatherRaw(j.kind, j.lat, j.lon, j.last, WEATHER_WARM_AGE_MS);
    if (raw && raw.at >= now) warmed++; // 只数这次真查到的（出错停着、次数用完时回的旧结果不算）
  }
  if (skipped) console.warn('[天气预热] 时间不够，这次跳过', skipped, '个');
  return { warmed, cities: Object.keys(jobs).length, skipped };
}

// 第三方数据只留要用的几项：文字去掉控制字符、限长，数字取有限值；时间换成北京时间（接口回的是 UTC，形如 2024-08-10T22:00Z）
const wText = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n || 8) : '');
const wNum = (v) => { const x = v && typeof v === 'object' ? v.value : v; return x !== '' && x !== null && Number.isFinite(Number(x)) ? Number(x) : null; };
const wCst = (iso) => { const ms = typeof iso === 'string' ? Date.parse(iso) : NaN; return Number.isFinite(ms) ? new Date(ms + 8 * 3600 * 1000).toISOString() : ''; };
// 按天预报的日期：开始时间（北京时间 0 点）再加 12 小时取日期，开始时间差几个小时也不会算到前后一天
const wNoon = (iso) => { const ms = typeof iso === 'string' ? Date.parse(iso) : NaN; return Number.isFinite(ms) ? new Date(ms + 20 * 3600 * 1000).toISOString().slice(0, 10) : ''; };
const wPart = (x) => {
  const w = (x && x.wind) || {}, pr = (x && x.precipitation) || {};
  return {
    text: wText(x && x.condition && x.condition.text), deg: wNum(w.direction && w.direction.degree), compass: wText(w.direction && w.direction.compass, 4),
    scale: wNum(w.scale), prob: wNum(pr.probability), amount: wNum(pr.amount), type: wText(pr.type, 8),
  };
};
function weatherSlim(kind, json) {
  const attr = (Array.isArray(json && json.metadata && json.metadata.attributions) ? json.metadata.attributions : [])
    .map((x) => wText(x, 120)).filter(Boolean).slice(0, 3);
  if (kind === 'hourly') {
    return { attr, hours: (Array.isArray(json && json.hours) ? json.hours : []).slice(0, 48).map((h) => Object.assign(wPart(h), {
      t: wCst(h && h.forecastTime).slice(0, 13), temp: wNum(h && h.temperature),
    })) };
  }
  return { attr, days: (Array.isArray(json && json.days) ? json.days : []).slice(0, 10).map((d) => ({
    date: wNoon(d && d.forecastStartTime), // 那天的北京时间日期
    min: wNum(d && d.temperatureMin), max: wNum(d && d.temperatureMax), day: wPart(d && d.daytime), night: wPart(d && d.nighttime),
  })) };
}

// 卡片上显示的几项
const W_DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const W_COMPASS = { n: 0, nne: 0, ne: 1, ene: 1, e: 2, ese: 2, se: 3, sse: 3, s: 4, ssw: 4, sw: 5, wsw: 5, w: 6, wnw: 6, nw: 7, nnw: 7 };
function wWind(p) {
  if (p.compass === 'vrb') return p.scale === null ? '风向不定' : `风向不定 ${Math.round(p.scale)} 级`;
  const i = p.deg !== null && p.compass !== 'none' ? Math.round((((p.deg % 360) + 360) % 360) / 45) % 8 : W_COMPASS[p.compass];
  if (i === undefined || p.scale === null) return '';
  return `${W_DIRS[i]}风 ${Math.round(p.scale)} 级`;
}
const wIcon = (t, type) => (/雪/.test(t) || type === 'snow' ? 'snow' : /雨/.test(t) ? 'rain' : /阴|雾|霾|沙|尘/.test(t) ? 'overcast' : /晴/.test(t) && !/云/.test(t) ? 'sunny' : 'cloudy');
const wWet = (p) => /雨|雪/.test(p.text) || (p.prob !== null && p.prob >= 0.5);
const wRain = (ps) => (ps.some((p) => /雪/.test(p.text) || p.type === 'snow') ? '可能下雪' : '可能下雨');
const wPct = (prob) => Math.round(prob * 100);
const wClock = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(11, 16);
function weatherView(plan, json, at) {
  const attr = Array.isArray(json.attr) ? json.attr : [];
  if (plan.kind === 'hourly') {
    const by = {};
    (Array.isArray(json.hours) ? json.hours : []).forEach((h) => { if (h && h.t) by[h.t] = h; });
    const rows = plan.hours.map((k) => by[k]).filter((h) => h && h.temp !== null && h.text);
    if (!rows.length) return null;
    const cells = rows.map((h) => ({
      t: h.t.slice(11, 13) + ':00', icon: wIcon(h.text, h.type), text: h.text, temp: Math.round(h.temp) + '°',
      pop: h.prob === null ? '' : `降水 ${wPct(h.prob)}%`, wet: wWet(h),
    }));
    const first = rows[0].text, last = rows[rows.length - 1].text;
    return { kind: 'hourly', title: first === last ? first : `${first}转${last}`, rain: rows.some(wWet) ? wRain(rows) : '', cells, updated: wClock(at), attr };
  }
  const day = (Array.isArray(json.days) ? json.days : []).find((x) => x && x.date === plan.date);
  if (!day || day.min === null || day.max === null) return null;
  const p = plan.night ? day.night : day.day;
  if (!p || !p.text) return null;
  const rain = p.prob !== null && p.prob > 0 ? `降水概率 ${wPct(p.prob)}%` : '预计无降水';
  return {
    kind: 'daily', text: p.text, icon: wIcon(p.text, p.type), temp: `${Math.round(day.min)}～${Math.round(day.max)}°`,
    sub: [wWind(p), rain].filter(Boolean).join(' · '), rain: wWet(p) ? wRain([p]) : '', updated: wClock(at), attr,
  };
}

// 我报过名的活动（自己报的，或被搭档带上的）：活动页「我的活动」用。前端原来要分 2～4 次读
// 每条报名带 waiting（2026-11-27，1.3.0「不漏消息」用来提示「已递补 / 进入候补」）：只算还在报名中的活动，
// 按这个活动的完整名单和名额实时算（和活动详情、signUp 同一套 E.waitingOf / E.capacityOf），不下发别人的报名
async function mySignups(_d, uid) {
  const [own, asPartner] = await Promise.all([allDocs('signups', { _openid: uid }), allDocs('signups', { partnerId: uid })]);
  const list = own.concat(asPartner);
  // 只查还在报名中的活动（老成员报过很多活动，已生成对阵 / 已结束的不读整份文档、不查名单）；每批 100 个一起查
  const ids = Array.from(new Set(list.map((s) => s.drawId).filter((x) => typeof x === 'string' && x)));
  const chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const draws = [].concat(...await Promise.all(chunks.map((c) => allDocs('draws', { _id: _.in(c), status: 'signup', deleted: _.neq(true) }))))
    .filter((d) => !d.deleted && !d.endedAt);
  if (draws.length) {
    const all = await byIds('signups', draws.map((d) => d._id), 'drawId');
    const byDraw = {};
    all.forEach((s) => { (byDraw[s.drawId] = byDraw[s.drawId] || []).push(s); });
    const wait = {};
    draws.forEach((d) => Object.assign(wait, E.waitingOf(byDraw[d._id] || [], E.capacityOf(d)))); // 不设上限：没有候补
    const open = new Set(draws.map((d) => d._id));
    list.forEach((s) => { if (open.has(s.drawId)) s.waiting = !!wait[s._id]; });
  }
  return { list: list.map(publicSignup) };
}

// 一次返回前端统计要用的全部数据（只读）：比赛记录（已在服务端判定 official / pending，不认可的 invalid 不返回）+ 球员资料。
// 前端原来要分别 count + 分页读三个集合（约 9 次调用），现在 1 次。
// 云函数返回的数据有大小上限（DATASET_MAX_BYTES）。球员资料只返回前端要用的字段（utils/db.js 的 buildPlayers）；比赛记录原样返回（很多页面直接用）。
// 返回内容的指纹 hash：前端带上次的指纹（have），内容没变就只回 same，不再下发整份数据。
// 分段（2026-11-29，战绩约 1300 场会超过上限）：新版小程序带 chunked: true，超过上限时按大小切成几段，
//   第 0 段带球员和第一批比赛，后面的段只有比赛；回 { hash, part, parts, matches[, players] }。前端拿到第 0 段后带 { part, hash } 并行取其余段，
//   期间内容变了（指纹对不上）回 { changed: true }，前端整体重取。段数超过 DATASET_MAX_PARTS 照旧 tooLarge（前端改回分页读取）。
//   旧版小程序不带 chunked：超过上限照旧回 tooLarge，不会只拿到半份数据。
const DATASET_MAX_BYTES = 900 * 1024;
const datasetMax = () => Number(process.env.DATASET_MAX_BYTES_TEST) || DATASET_MAX_BYTES; // 测试里调小上限用，线上不设
const DATASET_MAX_PARTS = 8;
const DATASET_PLAYER_FIELDS = ['_id', '_openid', 'name', 'photo', 'gender', 'level', 'startLevel', 'formerNames', 'self', 'createdAt', 'shown', 'shownVer'];
// 切好的分段在这个云函数实例里留一份（2026-12-04）：第 0 段每次都重新读库、重新算指纹；后面几段带着第 0 段的指纹来取，
//   指纹对得上、还在 DATASET_KEEP_MS 内就直接从这份里取，不再把 4 个集合全部重读一遍。按指纹取的一定是第 0 段那一刻的同一份内容，
//   拼起来和整包一次下发一样新（比分修改、成员移除、撤回公开展示在下一次第 0 段就生效；照片只在第 0 段里）。
//   并行的请求可能落到别的实例上：那里没有这份就照旧重新读库（内容变了回 changed），结果一样。只留最近一份，不按人区分（内容和是谁取的无关）
const DATASET_KEEP_MS = 60 * 1000;
let datasetCut = null; // { hash, at, cuts }
async function dataset({ have, chunked, part, hash: want }) {
  const kept = datasetCut;
  if (chunked && Number.isInteger(part) && part > 0 && kept && typeof want === 'string' && want === kept.hash && Date.now() - kept.at < DATASET_KEEP_MS) {
    if (part >= kept.cuts.length) deny('参数不对');
    return { hash: kept.hash, part, parts: kept.cuts.length, matches: kept.cuts[part] };
  }
  const [matches, players, verified, members, gone] = await Promise.all([allDocs('matches'), allDocs('players'), allDocs('verified').catch((e) => { if (isNotFoundErr(e)) return null; throw e; }), allDocs('members'), allDocs('draws', { deleted: true })]);
  const active = await activeSet(players.map((p) => p._openid).filter(Boolean), members);
  const vmap = {};
  (verified || []).forEach((v) => { if (v._id !== OF.META_ID) vmap[v._id] = v; });
  // 已删除活动的比赛不下发（2026-12-07 用户要求：删掉的活动不再算进胜负、水平分、排行和生涯）；比分记录不删，撤回删除后照常计入
  const deleted = new Set(gone.map((d) => d._id));
  const tagged = [];
  matches.forEach((m) => {
    if (m.drawId && deleted.has(m.drawId)) return;
    const status = verified ? OF.statusOf(m, vmap) : 'official';
    if (status !== 'invalid') tagged.push(Object.assign(m, { status }));
  });
  // 顺序和原来的分页读取一致：比赛按日期、录入时间从新到旧；球员按创建时间从早到晚
  tagged.sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')) || tsOf(y) - tsOf(x));
  players.sort((a, b) => tsOf(a) - tsOf(b));
  const slim = players.map((p) => {
    const o = {};
    DATASET_PLAYER_FIELDS.forEach((k) => { if (p[k] !== undefined) o[k] = p[k]; });
    if (!isShown(p)) delete o.photo; // 没同意公开展示：照片不下发（本人也一样，本人看自己的照片走 myPhoto）
    return markLeft(o, active);
  });
  const out = { matches: tagged.map(publicMatch), players: slim };
  const json = JSON.stringify(out);
  const size = Buffer.byteLength(json);
  if (!chunked) { // 旧版小程序：整包下发，超过上限就让它改回分页读取
    if (size > datasetMax()) return { tooLarge: true };
    const hash = md5(json);
    if (typeof have === 'string' && have === hash) return { same: true, hash };
    return Object.assign(out, { hash });
  }
  const hash = md5(json); // 指纹和整包下发时一样（同一份内容），换版本前后的 have 照样能比
  const idx = part === undefined ? 0 : part;
  if (!Number.isInteger(idx) || idx < 0) deny('参数不对');
  if (idx > 0 && want !== hash) return { changed: true, hash }; // 取后面几段期间内容变了：前端整体重取
  if (idx === 0 && typeof have === 'string' && have === hash) return { same: true, hash };
  if (size <= datasetMax()) return idx === 0 ? Object.assign(out, { hash, part: 0, parts: 1 }) : deny('参数不对');
  // 按序列化后的大小切段：每段（含外层字段）不超过上限，顺序和整包一样
  const room = datasetMax() - 1024; // 留出 hash、part 等外层字段
  const cuts = [];
  let cur = [], used = Buffer.byteLength(JSON.stringify(out.players));
  if (used > room) return { tooLarge: true };
  out.matches.forEach((m) => {
    const n = Buffer.byteLength(JSON.stringify(m)) + 1;
    // 第 0 段的球员资料已经快满时，这一段可以不带比赛
    if (used && used + n > room) { cuts.push(cur); cur = []; used = 0; }
    cur.push(m);
    used += n;
  });
  cuts.push(cur);
  if (cuts.length > DATASET_MAX_PARTS) return { tooLarge: true };
  datasetCut = { hash, at: Date.now(), cuts };
  if (idx >= cuts.length) deny('参数不对');
  return Object.assign({ hash, part: idx, parts: cuts.length, matches: cuts[idx] }, idx === 0 ? { players: out.players } : {});
}

/* ========== 成员名单（12-17 起谁打开都直接用，见 register） ========== */
// members（仅管理端可读写）：_id = 用户 ID（openid）
//   status: active 在名单里 / removed 被管理员移出名单（照样能用，只是不能被选进报名、活动、积分）；以前的 pending、rejected 下次打开自动变成 active
// invites：以前的邀请码，12-17 起不再读写
// 管理员：云函数环境变量 ADMIN_OPENIDS（逗号分隔的 openid），只能在云开发控制台配置，前端改不了；
//   管理员默认是成员。活动权限：管理员可以编辑任何活动的信息（名称、时间、场地、联系人）和删除活动（必须填原因），都会留档；生成签表、录分、裁定改分、处理退赛仍然只有发起人能做（manageDraw）。
// 分隔符兼容英文 / 中文逗号、分号、空格和换行，去掉误加的引号
const adminTokens = () => String(process.env.ADMIN_OPENIDS || '').split(/[,，;；、\s]+/).map((x) => x.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')).filter(Boolean);
const ADMINS = () => adminTokens();
const isAdmin = (uid) => ADMINS().indexOf(uid) >= 0;
// 确认没有成员记录才算没加入（status: 'none'）。读取超时 / 出错直接抛出（回「服务器出错」），不能当成没加入（2026-12-04）。
//   按 _id 查列表而不是 doc().get()：文档不存在时 doc().get() 也是抛错，只能靠错误文字区分，对不上就会把所有新人挡在门外
async function memberOf(uid) {
  if (isAdmin(uid)) return { status: 'active', admin: true };
  const r = await db.collection('members').where({ _id: uid }).limit(1).get();
  return (r.data || [])[0] || { status: 'none' };
}

// 谁打开都直接进小程序（12-17 用户要求）：云函数入口不看成员记录、不拦人。
//   成员记录只用来列成员名单、选人（报名搭档、代报名、建活动、积分名次只能选名单里的人）：小程序每次启动 / 回到前台查状态（memberStatus）时顺手登记——
//   没记录 / 以前申请了还没确认 / 申请没通过的写成正式成员（source: 'open'）；管理员「移除」的不再登记回来（只是不在名单里，照样能用）。
//   同一个人几个请求同时到，各写一遍同样的内容，不冲突
async function register(uid) {
  const m = await memberOf(uid);
  if (m.status === 'active' || m.status === 'removed') return m;
  const { _id, ...rest } = m;
  const data = Object.assign(m.status === 'none' ? {} : rest, { status: 'active', name: m.name || '', source: 'open', decidedAt: db.serverDate(), reason: '', archived: false });
  if (m.status !== 'none') data.history = (m.history || []).concat([{ status: m.status, reason: m.reason || '', at: Date.now() }]).slice(-10);
  await db.collection('members').doc(uid).set({ data });
  return Object.assign({}, data, { status: 'active', decidedAt: new Date() });
}
// 这些账号里哪些现在是正式成员（管理员算）：{ 用户 ID: true }。members 不传就按 ID 查
async function activeSet(ids, members) {
  const out = {};
  (members || await byIds('members', ids)).forEach((m) => { if (m.status === 'active') out[m._id] = true; });
  (ids || []).forEach((id) => { if (isAdmin(id)) out[id] = true; });
  return out;
}
// 本人资料带上 left（2026-12-01）：已不是正式成员（被移除 / 申请没通过 / 没加入）的，选人的地方（
// 选搭档、选人建活动）不再列出；历史战绩、名字照常显示
function markLeft(p, active) {
  if (p && p.self && p._openid && !active[p._openid]) p.left = true;
  return p;
}
// 管理员替成员补填 / 更正性别（有些老成员没在编辑资料里选，各页面就不显示）：只改性别这一项，留档。
// 成员要先设置过资料；本人之后仍然可以在编辑资料里自己改
// 管理员替成员补选性别（只改性别、留档 adminGender）。
// 还没设置过资料的正式成员（2026-11-24 用户要求）：用 TA 加入时填的昵称（members.name）替 TA 建好资料，
//   只写昵称和性别（不替 TA 选公开展示授权、不填自评水平），留档 adminProfile；昵称照常要唯一、再过一次内容检测。
//   资料 _id 按用户 ID 固定，两位管理员同时点也只建一份；TA 之后在编辑资料里改的就是这一份。
async function setMemberGender({ uid: target, gender }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  if (typeof target !== 'string' || !target) deny('缺少成员');
  if (gender !== 'm' && gender !== 'f') deny('请选择男或女');
  const p = await profileOf(target);
  if (!p) return createMemberProfile(target, gender, uid);
  const from = p.gender === 'm' || p.gender === 'f' ? p.gender : '';
  if (from === gender) return { ok: true };
  await db.collection('players').doc(p._id).update({ data: { gender, updatedAt: db.serverDate() } });
  await logAction({ type: 'adminGender', target, by: uid, byAdmin: true, from, to: gender });
  return { ok: true };
}

async function createMemberProfile(target, gender, uid) {
  const m = await memberOf(target);
  if (m.status !== 'active' && !isAdmin(target)) deny('只能给正式成员设置');
  const nm = typeof m.name === 'string' ? m.name.trim() : '';
  if (!nm || nm.length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(nm)) deny('这位成员加入时没有留下可用的昵称，请让 TA 自己在编辑资料里设置');
  const nickErr = E.nickError(nm);
  if (nickErr) deny(`TA 加入时留的昵称「${nm}」不能用：${nickErr}。请让 TA 自己在编辑资料里设置`);
  if (!(await nameOwnedBy(nm, target))) deny(`昵称「${nm}」已经被其他球友使用了，请让 TA 自己在编辑资料里换一个昵称`);
  await requireSafeText(nm, uid, '昵称');
  const id = 'pf_' + md5('profile:' + target).slice(0, 24);
  try {
    await db.collection('players').add({ data: { _id: id, _openid: target, self: true, name: nm, avatar: '', level: null, gender, createdAt: db.serverDate(), updatedAt: db.serverDate() } });
  } catch (e) { // 另一位管理员刚刚建好了，或者 TA 刚好自己设置了：按已有资料改性别
    const now = await profileOf(target);
    if (!now) throw e;
    return setMemberGender({ uid: target, gender }, uid);
  }
  await logAction({ type: 'adminProfile', target, by: uid, byAdmin: true, name: nm, gender });
  return { ok: true, created: true };
}

const ADMIN_ONLY = { createDraw: 1, generateDraw: 1, adminAddSignup: 1, adminRemoveSignup: 1, updateDrawInfo: 1, updateDrawSettings: 1, removeDraw: 1, restoreDraw: 1, setMemberGender: 1, adminClearPhoto: 1, adminFixScore: 1, listMembers: 1, opsDroppedDraws: 1, freeCounts: 1, reviewMember: 1, removeMember: 1, clearMemberHistory: 1, cupSave: 1, cupRemove: 1, cupFromDraw: 1, updateDrawCupKind: 1, setDrawCup: 1, pinDraw: 1, setFillByes: 1, setPoolTier: 1, bannerAdd: 1, bannerSet: 1, bannerMove: 1, bannerRemove: 1 };

// 本人状态：谁都能用，status 一律回 active（旧版小程序据此不进准入页）；顺手登记进成员名单（register）
async function memberStatus(_d, uid) {
  const [m, me] = await Promise.all([register(uid), profileOf(uid)]);
  const out = { uid, status: 'active', isAdmin: isAdmin(uid), name: m.name || '' };
  // 公开展示授权状态（hasProfile 已设置资料；shown true 同意 / false 不同意 / null 还没选，小程序启动时弹窗询问）
  out.hasProfile = !!me;
  out.shown = me && typeof me.shown === 'boolean' ? me.shown : null;
  out.shownVer = me && me.shown === true ? (me.shownVer || 1) : 0; // 同意的是第几版说明（旧的没有记 1）
  // 加入时间（「我的」头卡写「加入 LULU 第 N 天」）：第一次打开（以前的邀请加入、审核通过）的时间；没有（管理员、老记录）就用申请时间，再没有用建资料的时间
  out.joinedAt = tsOf({ createdAt: m.decidedAt || m.appliedAt }) || tsOf(me);
  return out;
}

// 管理员看：正式成员、已移除。「历史球友」导入（importMembers）2026-12-03 删掉了；待审核和球队口令 12-17 随准入页一起删掉了
// 运营统计的成局率：因「报名人数不够」删除的活动算没成局（网关不下发已删除的活动）。
//   只给管理员，只回日期、开打时间、建议水平；「重复创建」「创建错了」「活动取消」删除的不算，撤回删除的不在内
async function opsDroppedDraws() {
  const rows = await allDocs('draws', { deleted: true, deleteReason: '报名人数不够' });
  return { list: rows.map((d) => ({ date: d.date || '', startTime: d.startTime || '', level: d.level || null })) };
}

// 常打时间各有几个人（发活动选日期时看）、分别是谁（挑人时标出来，只回用户 ID）：只给管理员；已移除的成员不算
async function freeCounts() {
  const rows = await allDocs('players', { self: true });
  const free = {};
  rows.sort((a, b) => tsOf(a) - tsOf(b)).forEach((p) => { if (p._openid && !free[p._openid]) free[p._openid] = E.freeTimesOf(p.freeAt); }); // 多条资料取最早的，和 profileOf 一样
  const ids = Object.keys(free).filter((id) => free[id].length);
  const active = ids.length ? await activeSet(ids) : {};
  const counts = {}, who = {};
  E.FREE_TIMES.forEach(({ v }) => { who[v] = ids.filter((id) => active[id] && free[id].indexOf(v) >= 0); counts[v] = who[v].length; });
  return { counts, who };
}

async function listMembers() {
  // 成员、本人资料两次查询一起发（2026-11-25 提速）；都用 allDocs，满 1000 条自动翻页、不截断
  const [all, profiles] = await Promise.all([allDocs('members'), allDocs('players', { self: true })]);
  const by = {};
  all.forEach((m) => { by[m._id] = m; });
  const nameOf = {}, genderOf = {}, photoOf = {}, hiddenOf = {};
  // 和 profileOf 一样取每个账号最早的那条本人资料（有重复资料时，各页面显示的昵称才一致）
  profiles.sort((a, b) => tsOf(a) - tsOf(b)).forEach((p) => { if (p._openid && !nameOf[p._openid]) { nameOf[p._openid] = p.name; genderOf[p._openid] = p.gender === 'm' || p.gender === 'f' ? p.gender : ''; photoOf[p._openid] = !!p.photo; hiddenOf[p._openid] = !!p.photo && !isShown(p); } });
  // photoHidden：有照片、但本人没同意公开展示。照片不下发给任何人（管理员也一样），成员列表只显示首字圆并写一行说明，「移除照片」照常可用
  // uidTail：ID 尾号，只给管理员看，用来核对环境变量里的 openid 是不是本人
  const row = (m) => ({ uid: m._id, uidTail: String(m._id).slice(-6), name: m.name || '', nickname: nameOf[m._id] || '', gender: genderOf[m._id] || '', hasPhoto: !!photoOf[m._id], photoHidden: !!hiddenOf[m._id], note: '', status: m.status, reason: E.reasonOf(m.reason), source: m.source || '', admin: isAdmin(m._id), at: tsOf({ createdAt: m.decidedAt || m.appliedAt }) });
  // 管理员一律算正式成员（和 memberOf 一致）：即使以前被移除过，也显示在「成员」里，不出现在已移除中。
  //   以前申请了还没确认 / 申请没通过的，下次打开就自动登记进名单（register），不再单独列出
  return {
    active: all.filter((m) => m.status === 'active' || isAdmin(m._id)).map((m) => Object.assign(row(m), { status: 'active' }))
      .concat(ADMINS().filter((u) => !by[u]).map((u) => ({ uid: u, uidTail: u.slice(-6), name: '', nickname: nameOf[u] || '', gender: genderOf[u] || '', hasPhoto: !!photoOf[u], photoHidden: !!hiddenOf[u], status: 'active', admin: true }))),
    others: all.filter((m) => m.status === 'removed' && !isAdmin(m._id) && !m.archived).map(row),
  };
}

// 恢复为成员：「已移除」里点「恢复为成员」，回到名单里。没有加入申请了（谁打开都直接用，12-17），旧版小程序的「拒绝」不再接收
async function reviewMember({ uid: target, approve }, uid) {
  if (typeof target !== 'string' || !target) deny('缺少成员');
  if (!approve) deny('现在打开小程序就是正式成员，没有要审核的申请');
  const m = await getDoc('members', target);
  if (!m) deny('没有这位成员');
  await db.collection('members').doc(target).update({ data: { status: 'active', reason: '', decidedBy: uid, decidedAt: db.serverDate(), archived: false } });
  return { status: 'active' };
}

// 移除：移出成员名单（选人的地方不再列出，资料带 left），TA 照样能打开小程序（12-17 起不拦人）；不删除 TA 的历史比分、报名和处理记录
async function removeMember({ uid: target, reason }, uid) {
  if (isAdmin(target)) deny('管理员不能在这里移除');
  const why = cleanReason(reason, true);
  const m = await getDoc('members', target);
  if (!m || m.status !== 'active') deny('不是正式成员');
  await db.collection('members').doc(target).update({ data: { status: 'removed', reason: why, removedBy: uid, removedAt: db.serverDate(), archived: false } });
  return { status: 'removed' };
}

// 「已移除」一键清空（2026-11-24 用户要求，人多了不好看）：只从列表里收起（archived），不删成员记录（移除的原因还在）。
//   收起后 TA 们照样不在名单里；管理员恢复（reviewMember）后照常出现在成员里，再被移除时重新显示
async function clearMemberHistory(_d, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  const rows = await allDocs('members', { status: 'removed' });
  const list = rows.filter((m) => !m.archived && !isAdmin(m._id));
  const uids = list.map((m) => m._id);
  const chunks = [];
  for (let i = 0; i < uids.length; i += 100) chunks.push(uids.slice(i, i + 100));
  await Promise.all(chunks.map((chunk) => db.collection('members').where({ _id: _.in(chunk) }).update({ data: { archived: true, archivedBy: uid, archivedAt: db.serverDate() } })));
  if (list.length) await logAction({ type: 'adminClearMembers', by: uid, byAdmin: true, count: list.length, uids });
  return { cleared: list.length };
}

// 读一个集合里符合条件的全部记录，按 _id 从小到大（服务端每次最多 1000 条）
//   不到 1000 条：只查这一次。满 1000 条才翻页：从第 1 页最后一条的 _id 往后，先数还剩多少条，再把剩下的几页同时读。
//   剩下的不止一页时先取每页最后一条的 _id 当分界，各页按「上一个分界 < _id <= 这个分界」读：不直接用 skip 翻，
//   因为几页同时读的时候有人写入或删除，skip 的位置会错开，可能漏掉或重复；按 _id 分段就不受影响
const PAGE_MAX = 1000;
async function allDocs(col, where) {
  const own = where && Object.keys(where).length ? [where] : [];
  // from 之后、到 to 为止（没有 to 就到最后）；原来的条件里可能已经有 _id，用 _.and 合并，不能覆盖
  const query = (from, to) => {
    const c = own.concat(from ? [{ _id: _.gt(from) }] : [], to ? [{ _id: _.lte(to) }] : []);
    return c.length ? db.collection(col).where(c.length > 1 ? _.and(c) : c[0]) : db.collection(col);
  };
  const page = async (from, to) => (await query(from, to).orderBy('_id', 'asc').limit(PAGE_MAX).get()).data;
  const first = await page();
  if (first.length < PAGE_MAX) return first;
  const start = first[first.length - 1]._id;
  const { total } = await query(start).count();
  if (!total) return first;
  const cuts = await Promise.all(Array.from({ length: Math.ceil(total / PAGE_MAX) - 1 }, (x, i) => query(start)
    .orderBy('_id', 'asc').skip((i + 1) * PAGE_MAX - 1).limit(1).field({ _id: true }).get()));
  const ends = Array.from(new Set([].concat(...cuts.map((r) => r.data.map((d) => d._id))))).sort();
  const parts = await Promise.all([start].concat(ends).map(async (from, i) => {
    let out = [];
    for (let at = from; ;) { // 一般一次读完；这一段里刚好有新写入、一次读不下的接着往后读
      const rows = await page(at, ends[i]);
      out = out.concat(rows);
      if (rows.length < PAGE_MAX) return out;
      at = rows[rows.length - 1]._id;
      if (at === ends[i]) return out;
    }
  }));
  return first.concat(...parts);
}

/* ========== 数据网关：小程序端所有数据库读写都经过这里 ========== */
// 所有集合在控制台都设为「仅管理端可读写」，小程序端不能直接访问。
// 这里按白名单只读：网关不再有任何写入（2026-12-08 日常比赛录入停用，原来唯一的写入也去掉了）。
// 写入都走专门的云函数操作：报名 signUp / cancelSignup，活动 createDraw / generateDraw / updateDrawInfo / removeDraw，
// 比分 recordEventMatch / resolveFixture / 改分申请 / revokeMatch，本人资料 saveProfile
const GW_READ = { matches: 1, players: 1, draws: 1, signups: 1, verified: 1 };
const GW_WHERE = {
  matches: { _id: 1, drawId: 1, drawKey: 1, date: 1, type: 1 },
  players: { _id: 1, _openid: 1, self: 1 },
  draws: { _id: 1, status: 1, date: 1, type: 1, mode: 1 },
  signups: { _id: 1, drawId: 1, _openid: 1, partnerId: 1 },
  verified: { _id: 1 },
};
const GW_ORDER = {
  matches: { _id: 1, date: 1, createdAt: 1 },
  players: { _id: 1, createdAt: 1 },
  draws: { _id: 1, createdAt: 1, date: 1 },
  signups: { _id: 1, createdAt: 1 },
  verified: { _id: 1 },
};
const isPlain = (v) => v === null || ['string', 'number', 'boolean'].indexOf(typeof v) >= 0;
// uid：正在看的人。常打时间（freeAt）这里只给本人，管理员走 freeCounts
function publicPlayer(d, uid) {
  if (!d) return d;
  const out = {};
  DATASET_PLAYER_FIELDS.forEach((k) => { if (d[k] !== undefined) out[k] = d[k]; });
  if (!isShown(d)) delete out.photo; // 没同意公开展示：照片不下发（和 dataset 一致）
  if (uid && d._openid === uid && d.freeAt !== undefined) out.freeAt = d.freeAt;
  return out;
}
function publicSignup(s) {
  if (!s) return s;
  const out = Object.assign({}, s);
  delete out.avatar;
  delete out.partnerAvatar;
  return out;
}
// 活动首页卡片的报名行（2026-12-01 用户要求，照别的小程序：叠放头像 + 「11/12 人」）：报名中、没提前结束的活动
//   附上 signBrief = { used, cap, waiting, people: [{ u, n }] }，people 是按报名先后（搭档跟在报名人后面）的前 BRIEF_AVS 位，
//   只用来画头像（照片照旧经 photoUrls 按公开展示授权发放）；不下发报名记录本身。名额 / 候补和活动详情同一套 E.signupStatus
const BRIEF_AVS = 4;
async function attachSignBrief(rows) {
  const open = rows.filter((d) => d && d.status === 'signup' && !d.endedAt);
  if (!open.length) return;
  const all = await byIds('signups', open.map((d) => d._id), 'drawId');
  const by = {};
  all.forEach((s) => { (by[s.drawId] = by[s.drawId] || []).push(s); });
  open.forEach((d) => {
    const list = (by[d._id] || []).slice().sort((x, y) => tsOf(x) - tsOf(y) || String(x._id).localeCompare(String(y._id)));
    const st = E.signupStatus(d, list);
    const people = [];
    list.forEach((s) => {
      if (people.length < BRIEF_AVS && s.name) people.push({ u: s._openid || '', n: s.name });
      if (people.length < BRIEF_AVS && s.partner) people.push({ u: s.partnerId || '', n: s.partner });
    });
    d.signBrief = { used: st.used, cap: st.cap, waiting: st.waiting, people };
  });
}
async function dataGateway({ op, coll, where, orders, skip, limit, id }, uid) {
  if (typeof coll !== 'string' || !own(GW_READ, coll)) deny('没有权限查看这些内容');
  const col = db.collection(coll);
  const visible = coll === 'draws' ? E.publicDraw : coll === 'matches' ? publicMatch : coll === 'players' ? (d) => publicPlayer(d, uid) : coll === 'signups' ? publicSignup : (d) => d;
  if (op === 'get' || op === 'count') {
    if (where !== undefined && !plainObj(where)) deny('查询条件不支持');
    if (skip !== undefined && (!Number.isInteger(skip) || skip < 0)) deny('查询条件不支持');
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) deny('查询条件不支持');
    const w = where || {};
    const allowW = GW_WHERE[coll];
    if (Object.keys(w).some((k) => k.indexOf('.') >= 0 || k[0] === '$' || !own(allowW, k) || !isPlain(w[k]))) deny('查询条件不支持');
    if (orders !== undefined && !Array.isArray(orders)) deny('查询条件不支持');
    const allowO = GW_ORDER[coll];
    const ord = orders || [];
    if (ord.length > 3 || ord.some((o) => !Array.isArray(o) || o.length !== 2 || typeof o[0] !== 'string' || o[0].indexOf('.') >= 0 || o[0][0] === '$' || !own(allowO, o[0]) || (o[1] !== 'asc' && o[1] !== 'desc'))) {
      deny('查询条件不支持');
    }
    let w2 = coll === 'draws' ? Object.assign({}, w, { deleted: _.neq(true) }) : w; // 已删除的活动不返回
    let memGoneSet = null;
    if (coll === 'matches' || coll === 'signups') {
      // 已软删除活动的比赛和报名不下发（和 dataset 一致，分页回退时也不能让已删战绩复活）
      const gone = await allDocs('draws', { deleted: true });
      if (gone.length) {
        const goneIds = gone.map((d) => d._id);
        const goneSet = new Set(goneIds);
        if (typeof w.drawId === 'string') {
          if (goneSet.has(w.drawId)) return op === 'count' ? { total: 0 } : { data: [] };
        } else if (w.drawId === undefined) {
          if (goneIds.length <= 100) w2 = Object.assign({}, w, { drawId: _.nin(goneIds) });
          else memGoneSet = goneSet;
        }
      }
    }
    if (memGoneSet) {
      const all = (await allDocs(coll, Object.keys(w2).length ? w2 : undefined)).filter((x) => !(x && x.drawId && memGoneSet.has(x.drawId)));
      if (op === 'count') return { total: all.length };
      const cmpOrd = ord.concat(ord.some((o) => o[0] === '_id') ? [] : [['_id', 'asc']]);
      all.sort((a, b) => {
        for (const [f, dir] of cmpOrd) {
          const av = a[f] === undefined ? '' : a[f], bv = b[f] === undefined ? '' : b[f];
          if (av < bv) return dir === 'asc' ? -1 : 1;
          if (av > bv) return dir === 'asc' ? 1 : -1;
        }
        return 0;
      });
      const s0 = skip || 0, lim = Math.min(100, Math.max(1, limit || 20));
      return { data: all.slice(s0, s0 + lim).map(visible) };
    }
    let q = Object.keys(w2).length ? col.where(w2) : col;
    if (op === 'count') return { total: (await q.count()).total };
    ord.forEach((o) => { q = q.orderBy(o[0], o[1]); });
    if (!ord.some((o) => o[0] === '_id')) q = q.orderBy('_id', 'asc'); // 兜底稳定排序，防止跨 100 条分页时漏读 / 重读
    if (skip > 0) q = q.skip(skip);
    const rows = (await q.limit(Math.min(100, Math.max(1, limit || 20))).get()).data.map(visible);
    if (coll === 'draws') await attachSignBrief(rows);
    if (coll === 'players') { // 和 dataset 一样带 left
      const ids = rows.filter((p) => p.self && p._openid).map((p) => p._openid);
      const active = ids.length ? await activeSet(ids) : {};
      rows.forEach((p) => markLeft(p, active));
    }
    return { data: rows };
  }
  if (op === 'doc') {
    const d = typeof id === 'string' ? await getDoc(coll, id) : null;
    if (!d || (coll === 'draws' && d.deleted)) deny('内容不存在，可能已被删除');
    if ((coll === 'signups' || coll === 'matches') && d.drawId) {
      const dr = await getDoc('draws', d.drawId);
      if (dr && dr.deleted) deny('内容不存在，可能已被删除');
    }
    if (coll === 'matches' && (await statusOfMatch(d)) === 'invalid') deny('内容不存在，可能已被删除');
    const out = visible(d);
    if (coll === 'players' && out && out.self && out._openid) {
      markLeft(out, await activeSet([out._openid]));
    }
    return { data: out };
  }
  if (coll === 'players') deny('手动新增球员功能已停用，请使用本人资料');
  if (coll === 'matches' && op === 'add') deny('日常比赛录入已停用，活动里的比赛请到对阵表录分');
  deny('没有权限修改这些内容');
}

/* ---------- 成长档案：私人比赛记录（只有本人可见） ----------
 * 集合 growth_matches（仅管理端可读写，不在网关白名单里）。owner = 记录主人的用户 ID，只由云端写入；
 * 所有读写都按 cloud.getWXContext().OPENID 过滤，客户端传来的 owner / id 以外的身份字段一律忽略。
 * 不进正式战绩、排行、等级分，也没有任何「看别人档案」的接口。 */
const GROWTH = 'growth_matches';
const growthView = (d) => ({
  id: d._id, date: d.date, type: d.type, kind: d.kind, setGames: d.setGames, noAd: d.noAd, bestOf: d.bestOf,
  ...(d.points11 === true ? { points11: true } : {}),
  ...(G.RACE_TO.indexOf(d.race) >= 0 ? { race: d.race } : {}), ...(d.by2 === true ? { by2: true } : {}),
  ...(G.DECIDERS[d.decider] ? { decider: d.decider } : {}), ...(G.FINISHES[d.finish] ? { finish: d.finish } : {}),
  sets: d.sets || [], result: d.result, tags: d.tags || [], createdAt: tsOf(d),
});
async function ownGrowth(id, uid) {
  const d = typeof id === 'string' && id ? await getDoc(GROWTH, id) : null;
  if (!d || d.owner !== uid) deny('记录不存在，可能已被删除'); // 别人的记录和不存在一样处理，不透露是否存在
  return d;
}
async function growthList(_d, uid) {
  return { list: (await allDocs(GROWTH, { owner: uid })).map(growthView) };
}
async function growthSave({ id, record, v }, uid) {
  const c = G.clean(record, today());
  if (!c.ok) deny(c.msg);
  if (id) {
    const old = await ownGrowth(id, uid);
    // 旧版小程序看不懂新规则（抢7 / 抢10、领先 2 分、抢分决胜、未打完 / 退赛），交上来的会改写胜负、丢掉规则
    if (v !== G.REC_VER && G.needsNewClient(old)) deny('这条记录用了新版的计分规则，请更新小程序后再修改');
    // 改记时，这次没有的计分标记从旧记录上清掉
    const opt = {};
    ['points11', 'race', 'by2', 'decider', 'finish'].forEach((k) => { opt[k] = c.rec[k] === undefined ? _.remove() : c.rec[k]; });
    await db.collection(GROWTH).doc(id).update({ data: Object.assign({}, c.rec, opt, {
      updatedAt: db.serverDate(),
    }) });
    return { id };
  }
  const n = (await db.collection(GROWTH).where({ owner: uid }).count()).total;
  if (n >= G.MAX_RECORDS) deny(`最多保存 ${G.MAX_RECORDS} 条记录，请先删除一些旧记录`);
  const r = await db.collection(GROWTH).add({ data: Object.assign({ owner: uid }, c.rec, { createdAt: db.serverDate() }) });
  return { id: r._id };
}
async function growthRemove({ id }, uid) {
  await ownGrowth(id, uid);
  await db.collection(GROWTH).doc(id).remove();
  return { removed: 1 };
}
// 清除本人的全部私人记录（不可恢复；正式战绩不受影响）：比赛记录、球场地图的打卡、训练打卡、赛季目标一起删
async function growthClear({ confirm }, uid) {
  if (confirm !== true) deny('请确认要清除全部记录');
  const n = (x) => (x && x.stats && x.stats.removed) || 0;
  const r = await db.collection(GROWTH).where({ owner: uid }).remove();
  const c = await db.collection(COURTS_COL).where({ owner: uid }).remove();
  const tr = await db.collection(TRAIN_COL).where({ owner: uid }).remove();
  const g = await db.collection(GOALS_COL).where({ owner: uid }).remove();
  return { removed: n(r), courts: n(c), training: n(tr), goals: n(g) };
}

/* ---------- 成长档案 · 球场地图：手动点亮的球场（只有本人可见） ----------
 * 集合 court_visits（仅管理端可读写，不在网关白名单里）。owner = 本人用户 ID，只由云端写入；别人的记录按「不存在」处理。
 * 坐标来自地图选点；地点名称和地址经 checkedPlace 检测，明确 pass 才保存，没通过只存坐标（返回 placeDropped）。
 * 参加过的活动由小程序按活动地点自动点亮，不写这里。没有查看别人、分享、排行的接口。 */
const COURTS_COL = 'court_visits';
const courtView = (d) => ({ id: d._id, date: d.date, location: E.locationOf(d.location), place: d.place ? E.placeOf(d.place) : null, createdAt: tsOf(d) });
async function courtList(_d, uid) {
  return { list: (await allDocs(COURTS_COL, { owner: uid })).map(courtView).filter((v) => v.location) };
}
async function courtSave({ visit }, uid) {
  const c = G.cleanCourt(visit, today());
  if (!c.ok) deny(c.msg);
  const mine = await allDocs(COURTS_COL, { owner: uid });
  if (mine.length >= G.MAX_COURT_VISITS) deny(`最多保存 ${G.MAX_COURT_VISITS} 次打卡，请先删除一些旧的`);
  const loc = c.rec.location;
  if (mine.some((d) => d.date === c.rec.date && E.locationOf(d.location) && G.distM(E.locationOf(d.location), loc) <= G.NEAR_M)) deny('这一天已经在这里点亮过了');
  const pl = await checkedPlace(c.rec.place, loc, uid);
  const data = { owner: uid, date: c.rec.date, location: loc, createdAt: db.serverDate() };
  if (pl.place) data.place = pl.place;
  const r = await db.collection(COURTS_COL).add({ data });
  return pl.placeDropped ? { id: r._id, placeDropped: true } : { id: r._id };
}
async function courtRemove({ id }, uid) {
  await ownDoc(COURTS_COL, id, uid, '打卡记录');
  await db.collection(COURTS_COL).doc(id).remove();
  return { removed: 1 };
}

/* ---------- 成长档案 · 训练打卡、赛季目标（只有本人可见） ----------
 * 集合 training_logs（一条 = 一次训练打卡）、season_goals（一人一年一条，文档 ID 由云端按本人用户 ID 和年份拼出）：
 *   都是仅管理端可读写，不在网关白名单里；owner 只由云端写，别人的记录按「不存在」处理。全部固定选项（G.cleanTraining / G.cleanGoals）。
 * 2026-12-04 以前只存在手机上：trainingImport 把手机上的旧记录传上来（按本机记录的编号去重，重复传不会多出来），
 *   每次最多 IMPORT_CHUNK 条，小程序分批调。 */
const TRAIN_COL = 'training_logs', GOALS_COL = 'season_goals';
const IMPORT_CHUNK = 20;
const trainView = (d) => ({ id: d._id, date: d.date, drill: d.drill, minutes: d.minutes, score: d.score, weakTags: d.weakTags || [], createdAt: tsOf(d) });
const goalView = (d) => ({ year: d.year, matches: d.matches || 0, hours: d.hours || 0, level: d.level || 0 });
const goalId = (uid, year) => `${uid}_${year}`;
async function trainingList(_d, uid) {
  const [logs, goals] = await Promise.all([allDocs(TRAIN_COL, { owner: uid }), allDocs(GOALS_COL, { owner: uid })]);
  return { logs: logs.map(trainView), goals: goals.map(goalView) };
}
async function trainingSave({ log }, uid) {
  const c = G.cleanTraining(log, today());
  if (!c.ok) deny(c.msg);
  const n = (await db.collection(TRAIN_COL).where({ owner: uid }).count()).total;
  if (n >= G.MAX_TRAINING) deny(`最多保存 ${G.MAX_TRAINING} 次训练打卡，请先删除一些旧的`);
  const r = await db.collection(TRAIN_COL).add({ data: Object.assign({ owner: uid }, c.rec, { createdAt: db.serverDate() }) });
  return { id: r._id };
}
async function trainingRemove({ id }, uid) {
  await ownDoc(TRAIN_COL, id, uid, '训练打卡');
  await db.collection(TRAIN_COL).doc(id).remove();
  return { removed: 1 };
}
async function goalSave({ year, goals }, uid) {
  const c = G.cleanGoals(year, goals, today());
  if (!c.ok) deny(c.msg);
  await db.collection(GOALS_COL).doc(goalId(uid, c.rec.year)).set({ data: Object.assign({ owner: uid }, c.rec, { updatedAt: db.serverDate() }) });
  return { goals: c.rec };
}
// 手机上的旧记录传上来：logs 每条带本机编号 localId（tr_ 开头），已经传过的跳过；目标只补云端还没有的年份（云端的为准）
async function trainingImport({ logs, goals }, uid) {
  const list = Array.isArray(logs) ? logs : [];
  if (list.length > IMPORT_CHUNK) deny('一次传的记录太多');
  const t = today();
  const [mine, myGoals] = await Promise.all([allDocs(TRAIN_COL, { owner: uid }), allDocs(GOALS_COL, { owner: uid })]);
  const seen = new Set(mine.map((d) => d.localId).filter(Boolean));
  const add = [];
  list.forEach((x) => {
    const lid = x && typeof x.localId === 'string' && /^tr_[0-9_]{1,40}$/.test(x.localId) ? x.localId : '';
    if (!lid || seen.has(lid)) return;
    const c = G.cleanTraining(x, t);
    if (!c.ok) return; // 旧记录不对的直接丢掉，不挡住别的
    seen.add(lid);
    add.push(Object.assign({ owner: uid }, c.rec, { localId: lid, createdAt: typeof x.createdAt === 'number' && x.createdAt > 0 ? new Date(x.createdAt) : db.serverDate() }));
  });
  if (mine.length + add.length > G.MAX_TRAINING) deny(`最多保存 ${G.MAX_TRAINING} 次训练打卡`);
  for (const data of add) await db.collection(TRAIN_COL).add({ data });
  const have = new Set(myGoals.map((d) => d.year));
  let goalsAdded = 0;
  for (const g of Array.isArray(goals) ? goals.slice(0, 10) : []) {
    const c = G.cleanGoals(g && g.year, g, t);
    if (!c.ok || have.has(c.rec.year) || !(c.rec.matches || c.rec.hours || c.rec.level)) continue;
    have.add(c.rec.year);
    await db.collection(GOALS_COL).doc(goalId(uid, c.rec.year)).set({ data: Object.assign({ owner: uid }, c.rec, { updatedAt: db.serverDate() }) });
    goalsAdded++;
  }
  return { added: add.length, goals: goalsAdded };
}

/* ---------- 我的球拍：球拍档案 + 穿线 / 维护 / 使用记录（只有本人可见） ----------
 * 集合 rackets、racket_logs（都是仅管理端可读写，不在网关白名单里）。owner = 本人用户 ID，只由云端写入；
 * 记录的 racketId 只能指向本人的球拍。别人的球拍 / 记录按「不存在」处理。
 * 使用记录（打球时长）也存在 racket_logs（kind: 'play'，只有 date + minutes），所以删除球拍、清除全部照常一起删。 */
const RACKETS = 'rackets', RLOGS = 'racket_logs';
const racketView = (d) => ({
  id: d._id, no: d.no || 0, brand: d.brand, model: d.model, bought: d.bought || '', status: d.status,
  tags: d.tags || [], remind: d.remind || {}, hours: d.hours || 0, createdAt: tsOf(d),
}); // hours：按打球时长换线的提醒（小时，0 = 关闭；以前的球拍没有这个字段）。以前版本留下的 photo / photoState / photoRequest / photoTrace 不下发（球拍改成按配色画的示意图，没有照片）
const rlogView = (d) => ({
  id: d._id, racketId: d.racketId, kind: d.kind, date: d.date, item: d.item || '', main: d.main || null, cross: d.cross || null,
  mains: d.mains || 0, crosses: d.crosses || 0, cost: typeof d.cost === 'number' ? d.cost : null, feel: d.feel || 0, tags: d.tags || [],
  minutes: d.minutes || 0, createdAt: tsOf(d), // minutes：使用记录（kind: 'play'）的打球分钟数
  color: d.color || '', crossColor: d.crossColor || '', // 手胶 / 底胶、竖线 / 横线的颜色（可选，以前的记录没有）
});
async function ownDoc(col, id, uid, what) {
  const d = typeof id === 'string' && id ? await getDoc(col, id) : null;
  if (!d || d.owner !== uid) deny(`${what}不存在，可能已被删除`);
  return d;
}
async function racketList(_d, uid) {
  const [rackets, logs] = await Promise.all([allDocs(RACKETS, { owner: uid }), allDocs(RLOGS, { owner: uid })]);
  return {
    rackets: rackets.map(racketView).sort((a, b) => a.no - b.no),
    logs: logs.map(rlogView),
  };
}
async function racketSave({ id, racket }, uid) {
  const c = K.cleanRacket(racket, today());
  if (!c.ok) deny(c.msg);
  if (id) {
    await ownDoc(RACKETS, id, uid, '球拍');
    await db.collection(RACKETS).doc(id).update({ data: Object.assign({}, c.rec, { remind: _.set(c.rec.remind), updatedAt: db.serverDate() }) });
    return { id };
  }
  const mine = await allDocs(RACKETS, { owner: uid });
  if (mine.length >= K.MAX_RACKETS) deny(`最多记录 ${K.MAX_RACKETS} 支球拍，请先删除不用的`);
  const no = mine.reduce((m, r) => Math.max(m, r.no || 0), 0) + 1; // 自动编号：「N 号拍」
  const r = await db.collection(RACKETS).add({ data: Object.assign({ owner: uid, no }, c.rec, { createdAt: db.serverDate() }) });
  return { id: r._id, no };
}
// 删除球拍：连同它的穿线 / 维护记录一起删除
async function racketRemove({ id }, uid) {
  const doc = await ownDoc(RACKETS, id, uid, '球拍');
  const r = await db.collection(RLOGS).where({ owner: uid, racketId: id }).remove();
  await db.collection(RACKETS).doc(id).remove();
  await removeFiles([doc.photo]); // 以前版本上传的球拍照片（现在没有照片了）一起删
  return { removed: 1, logs: (r && r.stats && r.stats.removed) || 0 };
}
async function racketLogSave({ id, racketId, log }, uid) {
  const c = K.cleanLog(log, today());
  if (!c.ok) deny(c.msg);
  if (id) {
    const old = await ownDoc(RLOGS, id, uid, '记录');
    if (old.kind !== c.rec.kind) deny('记录类型不能修改');
    await ownDoc(RACKETS, old.racketId, uid, '球拍');
    // 使用记录只有日期和分钟数；维护记录没有球线字段（以前也套了 _.set(undefined)，改维护记录会出错）；
    //   没带的颜色字段（旧版小程序）不写，保留原值
    const data = c.rec.kind === 'string' ? Object.assign({}, c.rec, { main: _.set(c.rec.main), cross: c.rec.cross ? _.set(c.rec.cross) : null, updatedAt: db.serverDate() })
      : Object.assign({}, c.rec, { updatedAt: db.serverDate() });
    await db.collection(RLOGS).doc(id).update({ data });
    return { id };
  }
  await ownDoc(RACKETS, racketId, uid, '球拍');
  const n = (await db.collection(RLOGS).where({ owner: uid }).count()).total;
  if (n >= K.MAX_LOGS) deny(`最多保存 ${K.MAX_LOGS} 条记录，请先删除一些旧记录`);
  const r = await db.collection(RLOGS).add({ data: Object.assign({ owner: uid, racketId }, c.rec, { createdAt: db.serverDate() }) });
  return { id: r._id };
}
async function racketLogRemove({ id }, uid) {
  await ownDoc(RLOGS, id, uid, '记录');
  await db.collection(RLOGS).doc(id).remove();
  return { removed: 1 };
}
/* ---------- LULU 积分：管理员按最终名次补录一站（比赛可能在其他平台打完），云端结算 ----------
 * 集合 cup_stops（仅管理端可读写，不在网关白名单里）。一站一条记录，名次和结算结果（results）都存在这一条里：
 * 重复保存 / 发布、更正名次都是更新同一条，年度榜按已发布的站实时累加，不会重复加分。
 * 只有管理员（ADMIN_OPENIDS）能新增、保存、发布、更正（cupSave 在 ADMIN_ONLY 里，函数里再校验一次）；正式成员只能看已发布的（cupList）。
 * 积分独立存储：不写 matches、不进正式战绩、水平分和排行口径。每次保存 / 发布 / 更正都留档（requests，type: 'cup'）。 */
const CUP_STOPS = 'cup_stops';
const CUP_KEY = /^[A-Za-z0-9_-]{8,40}$/;
const cupView = (d) => ({
  id: d._id, date: d.date, year: d.year, kind: d.kind, format: d.format, places: d.places, results: d.results || [],
  status: d.status, fixes: d.fixes || 0, updatedAt: tsOf({ createdAt: d.updatedAt }) || tsOf(d), drawId: d.drawId || '',
  pointGroup: CUP.pointGroupOf(d.kind, d.pointGroup),
  scoreVersion: d.scoreVersion || 0, floorOnly: d.floorOnly === true,
});
// 活动结算的那一站：编号由活动 ID 固定算出（重复点、几位管理员同时结算都落到同一条，数据库按编号只能新增一次）
const cupKeyOfDraw = (drawId) => 'd' + md5('draw:' + drawId).slice(0, 24);
// 从活动结算的站跟着活动走：活动删除了就不进榜、不占这一天的名额，撤回删除自动恢复（不另存状态，只看活动的 deleted）
const deletedDrawIds = async () => new Set((await allDocs('draws', { deleted: true })).map((d) => d._id));
// 同一天、同类别、同形式、同组别已经有的另一站（一天只能有一站；历史无组别按不分组）
async function sameDayStop(rec, key) {
  const rows = (await db.collection(CUP_STOPS).where({ date: rec.date, kind: rec.kind, format: rec.format }).get()).data
    .filter((d) => d._id !== key && !d.deleted && (d.pointGroup || 'open') === (rec.pointGroup || 'open'));
  if (!rows.some((d) => d.drawId)) return rows[0] || null;
  const gone = await deletedDrawIds();
  return rows.find((d) => !gone.has(d.drawId)) || null;
}
const DRAW_CUP_KEY = /^d[0-9a-f]{24}$/;
// 只有文档确实不存在才返回 null，其他错误不能当成没结算。
async function readOptionalDoc(ref) {
  try { const r = await ref.get(); return (r && r.data) || null; }
  catch (e) {
    if (isNotFoundErr(e)) return null;
    throw e;
  }
}

// 管理员只更正已标记积分的活动类别。和活动结算在同一组文档上做事务校验。
// 建活动时忘了选「计入 LULU 积分」：管理员在活动详情补选（2026-12-06 用户要求）。只能从不计改成计入，计入后改类别走 updateDrawCupKind；
// 撤下过积分的活动不能再补；留档。已经手动补录过同一天同类别的站，cupFromDraw 照旧认出来，不会重复结算
async function setDrawCup({ drawId, cup }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const c = plainObj(cup) ? cup : {};
  const kind = c.kind, floorOnly = c.floorOnly === true;
  if (!CUP.kindText(kind)) deny('请选择有效积分类别');
  const pointGroup = CUP.pointGroupOf(kind, c.pointGroup);
  if (c.pointGroup && !pointGroup) deny('积分组别不正确');
  const next = Object.assign({ kind, pointGroup: (!floorOnly && pointGroup) || 'open', scoreVersion: CUP.SCORE_VERSION }, floorOnly ? { floorOnly: true } : {}); // 只记保底不分组别
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const d = await readOptionalDoc(ref);
    if (!d || d.deleted) deny('活动不存在，可能已被删除');
    if (CUP.drawCupOf(d)) deny('这个活动已经计入 LULU 积分，请刷新后再看');
    const error = CUP.drawCupError(d, kind, floorOnly);
    if (error) deny(error);
    if (await readOptionalDoc(tx.collection(CUP_STOPS).doc(cupKeyOfDraw(drawId)))) deny('这个活动的积分撤下过，不能再计入；需要的话请补录一站');
    await ref.update({ data: { cup: _.set(next), updatedAt: db.serverDate(), updatedBy: uid } });
    await logAction({ type: 'addDrawCup', drawId, by: uid, byAdmin: true, cup: next }, tx);
  });
  return { cup: CUP.drawCupOf({ cup: next }) };
}
async function updateDrawCupKind({ drawId, kind, fromKind }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  let result;
  await db.runTransaction(async (tx) => {
    const ref = tx.collection('draws').doc(drawId);
    const d = await readOptionalDoc(ref);
    if (!d || d.deleted) deny('活动不存在，可能已被删除');
    const before = CUP.drawCupOf(d);
    if (!before) deny('这个活动没有设置计入 LULU 积分');
    if (kind === before.kind) { result = { cup: before, same: true }; return; }
    if (fromKind !== before.kind) deny('积分类别刚刚有变动，请刷新后再修改');
    if (!CUP.kindText(kind)) deny('请选择有效积分类别');
    const error = CUP.drawCupError(d, kind);
    if (error) deny(error);
    if (await readOptionalDoc(tx.collection(CUP_STOPS).doc(cupKeyOfDraw(drawId)))) {
      deny('这场活动已有积分结算记录，积分类别已锁定');
    }
    const cup = Object.assign({}, before, { kind });
    await ref.update({ data: { cup: _.set(cup) } });
    await logAction({ type: 'editCupKind', drawId, by: uid, byAdmin: true, before: before.kind, after: kind }, tx);
    result = { cup: CUP.drawCupOf({ cup }) };
  });
  return result;
}
// 积分活动：活动本身 + 从对阵推出来的名次（CUP.fromDraw）
async function drawCupCtx(drawId, prefetched) {
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const d = prefetched || await getDoc('draws', drawId);
  if (!d || d.deleted) deny('活动不存在，可能已被删除');
  if (!CUP.drawCupOf(d)) deny('这个活动没有设置计入 LULU 积分');
  d._id = drawId;
  const [matches, map] = await Promise.all([officialEventMatches(drawId), drawUidMap(drawId, {})]);
  return { d, fresh: CUP.fromDraw(d, matches, map) };
}
// 结算 LULU 积分（管理员，只读）：返回固定编号、预填名次和提示；已经结算过就带回原来那一站，
// 赛果改过、推出来的名次和已存的不一样时 stale = true（提示重新核对、发布更正，沿用原编号）；
// 如果尚未结算，且管理员此前已在「LULU 积分」手动补录过同一场（同一年同形式、未撤下、非活动结算的站，满足以下任一条）：
//   1. 同日且类别、组别一致；
//   2. 同日、已发布，且冠军或亚军与活动推出的一致；
//   3. 已发布、日期前后 3 天内，且冠军和亚军都与活动推出的一致（补录时日期填错的情况；2026-12-13 起不再全年都算：
//      种子两站决赛碰上同一对很常见，第 2 站被当成第 1 站的补录、结算卡被藏掉）；
// 则返回 manual，活动详情写明已补录、不再给结算按钮。
async function cupFromDraw({ drawId }, uid, prefetched) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  if (typeof drawId !== 'string' || !drawId) deny('缺少活动');
  const key = cupKeyOfDraw(drawId);
  const old = await readOptionalDoc(db.collection(CUP_STOPS).doc(key));
  const { d, fresh } = await drawCupCtx(drawId, prefetched);
  const live = old && !old.deleted ? old : null;
  let manual = null;
  const year = Number(String(fresh.date || '').slice(0, 4));
  if (!old && year && fresh.format) {
    const rows = await allDocs(CUP_STOPS, { year, format: fresh.format });
    const group = fresh.pointGroup || 'open';
    const teamOf = (ids) => (Array.isArray(ids) && ids.length && ids.every(Boolean) ? CUP.teamKey(ids) : '');
    const champ = fresh.done ? teamOf(fresh.places && fresh.places.champion) : '';
    const runner = fresh.done ? teamOf(fresh.places && fresh.places.runnerUp) : '';
    manual = rows.find((x) => {
      if (!x || x.deleted || x._id === key || x.drawId) return false;
      const sameDay = x.date === fresh.date;
      if (sameDay && x.kind === fresh.kind && (x.pointGroup || 'open') === group) return true;
      if (x.status !== 'published') return false;
      const xc = teamOf(x.places && x.places.champion);
      const xr = teamOf(x.places && x.places.runnerUp);
      if (sameDay && ((champ && xc === champ) || (runner && xr === runner))) return true;
      const near = Math.abs(Date.parse(x.date + 'T00:00:00Z') - Date.parse(fresh.date + 'T00:00:00Z')) <= 3 * 86400000;
      return !!(near && champ && runner && xc === champ && xr === runner);
    }) || null;
  }
  return {
    key, title: E.titleOf(d), fresh, stop: live ? cupView(live) : null, manual: manual ? cupView(manual) : null, removed: !!(old && old.deleted),
    stale: !!(live && fresh.done && CUP.placesDiffer(live.places, fresh.places)),
  };
}
// 内容是否没变：逐项取出来比（不依赖数据库返回的字段顺序）；名次里的每一队在 cleanStop 里已经排好序
const cupCanon = (d) => {
  const p = d.places || {};
  const t = (x) => (Array.isArray(x) ? x.slice() : []);
  return JSON.stringify([d.date, d.kind, d.format, d.scoreVersion || 0, CUP.pointGroupOf(d.kind, d.pointGroup), d.floorOnly === true, t(p.champion), t(p.runnerUp), (p.semis || []).map(t), (p.floor || []).map(t),
    (d.results || []).map((r) => [r.tier, r.key, r.base, r.bonus, r.total])]);
};
const cupSummary = (d) => (d ? { date: d.date, kind: d.kind, format: d.format, pointGroup: d.pointGroup || '', scoreVersion: d.scoreVersion || 0, floorOnly: d.floorOnly === true, places: d.places, results: (d.results || []).map((r) => ({ tier: r.tier, ids: r.ids, total: r.total })) } : null);

// 读到的那一份（old）在写入前有没有被别人改过：状态、更正次数、名次和结算结果任何一项变了都算
const cupChanged = (saved, old) => Boolean(saved) !== Boolean(old) ||
  (!!saved && (!!saved.deleted !== !!old.deleted || saved.status !== old.status || (saved.fixes || 0) !== (old.fixes || 0) || cupCanon(saved) !== cupCanon(old)));
async function writeLinkedCup(linked, key, old, data) {
  await db.runTransaction(async (tx) => {
    const d = await readOptionalDoc(tx.collection('draws').doc(linked.drawId));
    if (!d || d.deleted) deny('活动不存在，可能已被删除');
    const stops = tx.collection(CUP_STOPS);
    const ref = stops.doc(key);
    const saved = await readOptionalDoc(ref);
    if (saved && saved.deleted) deny('这个活动的积分已经撤下，不能再结算；需要的话请补录一站');
    const cup = CUP.drawCupOf(d);
    if (!cup || cup.kind !== linked.kind || cup.pointGroup !== linked.pointGroup || !!cup.floorOnly !== linked.floorOnly) {
      deny('活动的积分设置刚刚有变动，请重新打开结算页');
    }
    if (cupChanged(saved, old)) deny('这个活动的积分刚刚已由另一位管理员更新，请返回后重新打开');
    if (saved) await ref.update({ data: Object.assign({}, data, { places: _.set(data.places), results: _.set(data.results) }) });
    else await stops.add({ data: Object.assign({ _id: key }, data, { createdBy: data.updatedBy, createdAt: db.serverDate(), fixes: 0 }) });
  });
}
// 撤回刚写进去的这一次：新建的删掉，原来就有的整条换回写之前的样子。这中间又被别人改过就不动（那次保存自己也会查重）
async function undoCup(key, old, wrote) {
  await db.runTransaction(async (tx) => {
    const ref = tx.collection(CUP_STOPS).doc(key);
    const cur = await readOptionalDoc(ref);
    if (!cur || cupChanged(cur, wrote)) return;
    if (!old) { await ref.remove(); return; }
    const back = Object.assign({}, old);
    delete back._id;
    await ref.set({ data: back });
  });
}
// 手动补录的站更新（草稿再保存、发布、更正）：和活动结算一样在事务里核对，两位管理员同时改，后提交的不会把先提交的整条覆盖
async function updateManualCup(key, old, data) {
  await db.runTransaction(async (tx) => {
    const ref = tx.collection(CUP_STOPS).doc(key);
    const saved = await readOptionalDoc(ref);
    if (saved && saved.deleted) deny('这一站已经撤下，要重新录请补录一站');
    if (cupChanged(saved, old)) deny('这一站刚刚已由另一位管理员更新，请返回积分页刷新后再试');
    await ref.update({ data: Object.assign({}, data, { places: _.set(data.places), results: _.set(data.results) }) });
  });
}

// 录入的人：都必须是正式成员（管理员默认是成员），而且设置过资料；性别取本人资料（3.5 组女生名次奖励用）
// keep：更正已发布的站时，这一站原来就有的人（后来被移出成员、资料没了也照样保留，不能因为 TA 挡住更正其他名次）；
// 这些人的性别优先取现在的资料，没有资料时按原来的结算结果（拿过女生奖励就算女生），保证更正不会凭空改掉 TA 的分。
// 返回 { 用户 ID: { gender } }
async function cupPeople(ids, keep) {
  const prof = {};
  (await byIds('players', ids, '_openid')).filter((p) => p.self).sort((a, b) => tsOf(a) - tsOf(b))
    .forEach((p) => { if (!(p._openid in prof)) prof[p._openid] = p; });
  const mem = {};
  (await byIds('members', ids)).forEach((m) => { mem[m._id] = m; });
  const kept = keep || {};
  for (const id of ids) {
    if (kept[id]) { if (!prof[id]) prof[id] = { gender: kept[id] === 'f' ? 'f' : '' }; continue; }
    const ok = isAdmin(id) || (mem[id] && mem[id].status === 'active');
    if (!prof[id] || !ok) deny(`${prof[id] ? prof[id].name : '有一位球员'}不是正式成员，不能录入积分`);
  }
  return prof;
}
// 已发布的站原来有哪些人：{ 用户 ID: 'f' | true }
function cupKeep(old) {
  if (!old || old.status !== 'published') return {};
  const p = old.places || {}, out = {};
  [].concat(p.champion || [], p.runnerUp || [], ...(p.semis || []), ...(p.floor || [])).forEach((id) => { if (typeof id === 'string' && id) out[id] = true; });
  (old.results || []).forEach((r) => { if (/女生/.test(r.bonusText || '')) (r.ids || [r.key]).forEach((id) => { if (out[id]) out[id] = 'f'; }); });
  return out;
}

// key：这一站的编号（新建时由补录页生成，更正时就是原来那一站的编号）；同一个编号重复提交只会更新这一站。
// publish：true 发布（已发布的站再保存就是更正，立即生效）；false 只保存草稿（成员看不到、不进榜）
// drawId：从积分活动结算（编号由活动 ID 算出，不认前端传的 key）：活动要全部场次结束，类别、单双打必须和活动一致
async function cupSave({ key, stop, publish, drawId }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  let linked = null, old = null;
  if (drawId !== undefined && drawId !== null && drawId !== '') {
    if (typeof drawId !== 'string') deny('缺少活动');
    key = cupKeyOfDraw(drawId);
    old = await getDoc(CUP_STOPS, key);
    const { fresh } = await drawCupCtx(drawId, null);
    // 第一次结算要全部完赛；已经发布的站，活动后来有场次被撤销 / 重新打开也照样能更正（不然只能撤下）
    if (!fresh.done) {
      if (old && old.deleted) deny('这个活动的积分已经撤下，不能再结算；需要的话请补录一站');
      if (!old || old.status !== 'published') deny('这个活动还有场次没打完，全部结束后才能结算积分');
    }
    linked = { drawId, kind: fresh.kind, format: fresh.format, pointGroup: fresh.pointGroup, floorOnly: !!fresh.floorOnly, playedKeys: fresh.playedKeys, unboundSlots: fresh.unboundSlots || [], boundIds: fresh.boundIds || [] };
  } else if (typeof key === 'string' && DRAW_CUP_KEY.test(key)) deny('这一站是从活动结算的，请在活动详情里打开');
  if (typeof key !== 'string' || !CUP_KEY.test(key)) deny('缺少这一站的编号，请返回后重新打开补录页');
  if (!linked) old = await getDoc(CUP_STOPS, key);
  if (old && old.deleted) deny(linked ? '这个活动的积分已经撤下，不能再结算；需要的话请补录一站' : '这一站已经撤下，要重新录请补录一站');
  if (old && old.drawId && !linked) deny('这一站是从活动结算的，请在活动详情里打开');
  const input = plainObj(stop) ? stop : {};
  const wasPub = !!old && old.status === 'published';
  // 活动以创建时的组别为准；已发布的站组别固定，草稿可核对组别。
  let pointGroup = linked ? linked.pointGroup : old ? old.pointGroup : input.pointGroup;
  if (!linked && old && !wasPub && old.pointGroup && input.pointGroup) pointGroup = input.pointGroup;
  // 只记参加保底：活动结算的跟活动走；手动补录的按这次选的（更正时也能改）
  const floorOnly = linked ? linked.floorOnly : input.floorOnly === true;
  // 手动补录的只记保底不分组别（组别不影响分数）；已发布的照旧固定原组别
  if (!linked && !wasPub && floorOnly) pointGroup = 'open';
  const c = CUP.cleanStop(Object.assign({}, input, { pointGroup, floorOnly }), today());
  if (!c.ok) deny(c.error);
  const rec = c.rec;
  if (linked && (rec.kind !== linked.kind || rec.format !== linked.format)) deny(`这个活动是${CUP.kindText(linked.kind)} · ${CUP.formatText(linked.format)}，类别和单打 / 双打不能改`);
  const p = rec.places;
  if (linked && linked.playedKeys) {
    // 打过球、有账号的照名单认；其余每一项都要对上一个「打过球但缺账号」的空位（每个空位只用一次）：
    //   空位里已知的队友要都在，补上的人不能是这个活动里有账号的参加者（打过的已经在名单里，没打的不给保底）
    const slots = linked.unboundSlots.map((ids) => ({ known: ids.filter(Boolean), used: false }));
    const bound = new Set(linked.boundIds);
    for (const ids of p.floor) {
      if (linked.playedKeys.includes(CUP.teamKey(ids))) continue;
      const slot = slots.find((x) => !x.used && x.known.every((id) => ids.includes(id)) && ids.every((id) => x.known.includes(id) || !bound.has(id)));
      if (!slot) deny('参加保底只给有实际打球记录的球员或队伍，请核对名单');
      slot.used = true;
    }
  }
  const ids = [].concat(p.champion, p.runnerUp, ...p.semis, ...p.floor);
  const keep = cupKeep(old);
  if (linked) (linked.boundIds || []).forEach((id) => { if (id && !keep[id]) keep[id] = 'bound'; });
  const prof = await cupPeople(ids, keep);
  rec.results = CUP.results(rec, (id) => (prof[id] && prof[id].gender) || '');
  if (await sameDayStop(rec, key)) deny(`这一天已经有一站${CUP.kindText(rec.kind)} · ${CUP.formatText(rec.format)}的积分，请在那一站里更正`);
  const status = wasPub || publish === true ? 'published' : 'draft';
  // 内容和状态都没变（重复点了发布 / 保存）：什么都不改，也不留档
  if (old && old.status === status && cupCanon(old) === cupCanon(rec)) return { id: key, status, same: true, stop: cupView(old) };
  const how = !old ? (status === 'published' ? 'publish' : 'draft') : wasPub ? 'fix' : status === 'published' ? 'publish' : 'draft';
  const data = Object.assign({}, rec, { status, updatedBy: uid, updatedAt: db.serverDate() }, linked ? { drawId: linked.drawId } : {});
  if (old && old.pointGroup && !rec.pointGroup) data.pointGroup = '';
  if (old && old.floorOnly === true && !rec.floorOnly) data.floorOnly = false; // 改回按名次（update 不会自己去掉旧字段）
  if (how === 'fix') data.fixes = (old.fixes || 0) + 1;
  if (status === 'published' && !wasPub) data.publishedAt = db.serverDate();
  if (linked) await writeLinkedCup(linked, key, old, data);
  else if (old) await updateManualCup(key, old, data);
  else {
    // 新建：add 带编号，编号已存在就失败（不能用 set，否则两人同时新建会把已有的站整条覆盖、清掉更正次数）
    try { await db.collection(CUP_STOPS).add({ data: Object.assign({ _id: key }, data, { createdBy: uid, createdAt: db.serverDate(), fixes: 0 }) }); }
    catch (e) { deny('这一站刚刚没读到，请返回积分页刷新后再试'); }
  }
  // 两位管理员同时存成同一天同类别的两站（都补录、一边补录一边从活动结算、改旧站的日期或发布草稿）：写进去之后再查一次，查到就撤回自己这次的。
  //   都是先写后查，至少有一方查得到；不能只让编号靠后的撤，另一方可能早就查完了，两站都留下
  if (await sameDayStop(rec, key)) {
    await undoCup(key, old, Object.assign({}, old || {}, data));
    deny(`这一天刚刚有另一位管理员也录了一站${CUP.kindText(rec.kind)} · ${CUP.formatText(rec.format)}的积分，这次没有保存，请刷新后查看`);
  }
  await logAction(Object.assign({ type: 'cup', how, stopId: key, by: uid, byAdmin: true, from: cupSummary(old), to: cupSummary(rec) }, linked ? { drawId: linked.drawId } : {}));
  return { id: key, status, how, stop: cupView(Object.assign({ _id: key }, old || {}, data, { fixes: data.fixes || (old && old.fixes) || 0 })) };
}

// 撤下一站（管理员）：录了不该录的整站时用（名次录错用 cupSave 更正）。软删除：记录保留、留档，成员看不到、不进榜；
// 撤下后同一天同类同形式可以重新补录。原因只能从 E.REASONS.cup 里选；重复撤下不重复留档
async function cupRemove({ id, reason }, uid) {
  if (!isAdmin(uid)) deny('只有管理员可以操作');
  const why = cleanReason(reason, true);
  if (E.REASONS.cup.indexOf(why) < 0) deny('原因只能从固定选项里选择');
  const old = typeof id === 'string' && CUP_KEY.test(id) ? await getDoc(CUP_STOPS, id) : null;
  if (!old) deny('没找到这一站');
  if (old.deleted) return { id, same: true };
  await db.collection(CUP_STOPS).doc(id).update({ data: { deleted: true, deletedBy: uid, deletedAt: db.serverDate(), deleteReason: why, updatedAt: db.serverDate() } });
  await logAction({ type: 'cup', how: 'remove', stopId: id, by: uid, byAdmin: true, reason: why, from: cupSummary(old), to: null, wasStatus: old.status });
  return { id, removed: true };
}

// 积分列表：正式成员看已发布的站；管理员另外能看到自己这边保存的草稿（管理员要核对、更正，拿到的是真实用户 ID）。
// 公开展示授权：普通成员拿到的年度榜、各站明细、双打搭档里，没同意公开展示的人（自己除外）一律换成匿名编号，
// 前端显示「球友」。匿名编号只在这一次返回里稳定（每次调用换一个随机盐），同一个人的分照样累计在一行，但对不上是谁
async function cupMask(stops, uid) {
  const ids = [];
  stops.forEach((s) => (s.results || []).forEach((r) => ids.push(...r.ids, ...(r.team || []))));
  const shown = {};
  (await byIds('players', ids, '_openid')).filter((p) => p.self).sort((a, b) => tsOf(a) - tsOf(b))
    .forEach((p) => { if (!(p._openid in shown)) shown[p._openid] = isShown(p); });
  const salt = crypto.randomBytes(8).toString('hex');
  const m = (id) => (id === uid || shown[id] ? id : 'x' + md5(salt + id).slice(0, 16));
  const team = (t) => (Array.isArray(t) ? t.map(m) : t);
  return stops.map((s) => Object.assign({}, s, {
    places: { champion: team(s.places.champion), runnerUp: team(s.places.runnerUp), semis: (s.places.semis || []).map(team), floor: (s.places.floor || []).map(team) },
    results: (s.results || []).map((r) => Object.assign({}, r, { ids: team(r.ids), key: CUP.teamKey(team(r.ids)) }, r.team ? { team: team(r.team) } : {})),
  }));
}
async function cupList(_d, uid) {
  const admin = isAdmin(uid);
  const [stops, gone] = await Promise.all([allDocs(CUP_STOPS, admin ? {} : { status: 'published' }), deletedDrawIds()]);
  const list = stops.filter((d) => !d.deleted && (admin || d.status === 'published') && !(d.drawId && gone.has(d.drawId)));
  list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : tsOf(b) - tsOf(a)));
  // 对应的活动 ID 只给管理员（补录页打开、更正要用），成员的积分榜用不到
  const out = list.map((d) => { const v = cupView(d); if (!admin) delete v.drawId; return v; });
  return { list: admin ? out : await cupMask(out, uid), admin };
}

const ACTIONS = { data: dataGateway, cupSave, cupRemove, cupList, cupFromDraw, updateDrawCupKind, setDrawCup, memberStatus, listMembers, opsDroppedDraws, freeCounts, reviewMember, removeMember, clearMemberHistory, setMemberGender, resolveFixture, adminFixScore, requestScoreChange, respondScoreChange, ruleScoreChange, cancelScoreChange, requestWithdraw, handleWithdraw, drawRequests, submitLineup, revealLineups, setPoolTier, recordEventMatch, matchState, signUp, adminAddSignup, adminRemoveSignup, cancelSignup, saveProfile, setShown, createDraw, generateDraw, updateDrawInfo, updateDrawSettings, setFillByes, setBout, removeDraw, restoreDraw, pinDraw, closeDraw, dataset, drawDetail, drawWeather, mySignups, setFixtureSlot, confirmResult, revokeMatch, setPhoto, myPhoto, photoUrls, adminClearPhoto, bannerList, bannerAdd, bannerSet, bannerMove, bannerRemove, growthList, growthSave, growthRemove, growthClear, courtList, courtSave, courtRemove, trainingList, trainingSave, trainingRemove, goalSave, trainingImport, racketList, racketSave, racketRemove, racketLogSave, racketLogRemove };

exports.main = async (event) => {
  // 微信消息推送（图片检测结果）：只认平台标记的来源 SOURCE = wx_callback（客户端改不了）；
  // 真推送也带 userInfo（2026-11-18 线上日志：{"source":"wx_callback","userInfo":true}），不能按 userInfo 判断。
  // 小程序端 / 开发者工具调用的 SOURCE 是 wx_client / wx_devtools 等，一律拒绝；trace_id 也从不下发给小程序端
  if (event && event.Event === 'wxa_media_check') {
    const source = String(cloud.getWXContext().SOURCE || '');
    const tags = source.split(',').map((x) => x.trim());
    if (!tags.includes('wx_callback') || tags.some((x) => /^wx_(client|devtools|localdebug)$/.test(x))) {
      console.warn('[照片检测推送] 已拒绝：不是微信推送', JSON.stringify({ source, userInfo: Object.prototype.hasOwnProperty.call(event, 'userInfo') }));
      return { ok: false, error: '未知操作' };
    }
    // 排查用：只记 trace_id 和结果，不记用户 ID
    console.log('[照片检测推送]', JSON.stringify({ trace: event.trace_id || event.traceId || '', suggest: (event.result || {}).suggest || '', label: (event.result || {}).label || 0, errcode: event.errcode !== undefined ? event.errcode : event.errCode, source }));
    try { return await onMediaCheck(event); } // 数据库故障交由平台重试，不吞掉尚未提交的结果
    catch (e) { console.error('[照片检测处理出错]', e && (e.errMsg || e.message), e && e.stack); throw e; }
  }
  // 定时触发器（config.json 的 triggers）：事件里 Type = Timer。小程序端、开发者工具调用的 SOURCE 是 wx_client / wx_devtools 等，一律拒绝
  if (event && event.Type === 'Timer') {
    const tags = String(cloud.getWXContext().SOURCE || '').split(',').map((x) => x.trim());
    if (event.TriggerName !== 'weatherWarm' || tags.some((x) => /^wx_(client|devtools|localdebug)$/.test(x))) return { ok: false, error: '未知操作' };
    try { return Object.assign({ ok: true }, await weatherWarm()); } catch (e) { console.error('[天气预热] 出错', e && e.message); return { ok: false }; }
  }
  const { OPENID } = cloud.getWXContext();
  const fn = event && typeof event.action === 'string' && own(ACTIONS, event.action) ? ACTIONS[event.action] : null;
  if (!fn) return { ok: false, error: '未知操作' };
  if (!OPENID) return { ok: false, error: '无法识别用户' };
  try {
    // 不看成员记录、不拦人（12-17）：谁打开都直接用；只有管理员操作看环境变量 ADMIN_OPENIDS
    if (ADMIN_ONLY[event.action] && !isAdmin(OPENID)) return { ok: false, error: '只有管理员可以操作' };
    if (event.action !== 'memberStatus') { try { await ensureMigrated(); } catch (e) { console.error('旧记录迁移失败（请确认已建 verified 集合）', e); } }
    const data = await fn(event, OPENID);
    return Object.assign({ ok: true }, data);
  } catch (e) {
    if (e instanceof Deny) return { ok: false, error: e.message };
    console.error(e);
    return { ok: false, error: '服务器出错，请稍后再试' };
  }
};
