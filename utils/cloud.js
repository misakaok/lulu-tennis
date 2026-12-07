// 调用云函数 tennis（赛果确认等需要服务端校验的操作）
const NAME = 'tennis';

async function call(action, data) {
  let r;
  try {
    r = await wx.cloud.callFunction({ name: NAME, data: Object.assign({ action }, data || {}) });
  } catch (e) {
    const msg = String((e && (e.errMsg || e.message)) || e);
    if (/FUNCTION_NOT_FOUND|FunctionName|not found|-501000|-504002/i.test(msg)) {
      // 给开发者看的原因只打在控制台，用户只看到通用提示
      console.error('云函数 tennis 还没有部署：请在开发者工具里右键 cloudfunctions/tennis →「上传并部署：云端安装依赖」', msg);
      throw new Error('服务暂时不可用，请稍后再试');
    }
    console.error('[云函数调用失败]', action, msg);
    throw new Error('网络异常，请稍后再试');
  }
  const res = (r && r.result) || {};
  if (res.code === 'NOT_MEMBER') {
    require('./member').kickout(res.status);
    const err = new Error(res.error || '请先验证后使用');
    // 已经送去准入页、不是网络问题：页面的「网络异常」轻提示看到 notMember 就不弹（2026-12-05：新用户第一次打开，
    //   活动首页读取被拦下，「网络异常，显示的是缓存数据」跟着带到准入页上）
    err.notMember = true;
    throw err;
  }
  if (!res.ok) throw new Error(res.error || '操作失败');
  invalidateAfter(action, data);
  return res;
}

// 写操作成功后作废前端内存缓存（utils/memo.js），保证自己刚改的数据马上能看到。
// 只读操作不作废；未列出的操作一律当作写操作（宁可多拉一次，也不显示旧数据）
const READ_ONLY = {
  memberStatus: 1, ping: 1, matchState: 1,
  drawRequests: 1, listMembers: 1, opsDroppedDraws: 1, auditSignups: 1, dataset: 1, drawDetail: 1, mySignups: 1,
  myPhoto: 1, photoUrls: 1, growthList: 1, courtList: 1, trainingList: 1, racketList: 1, cupList: 1, cupFromDraw: 1,
};
const GW_WRITE_OPS = { add: 1, update: 1, remove: 1 };
// 明确只改动这些集合的写操作：只作废相关缓存（ANY 的只读结果照样作废），战绩、球员不用重新拉
const WRITES = {
  updateDrawSettings: ['draws', 'requests'],
  updateDrawCupKind: ['draws', 'requests'],
  setDrawCup: ['draws', 'requests'], // 补选计入 LULU 积分：只改活动的 cup
  removeDraw: ['draws', 'signups', 'requests', 'matches'], // 软删除活动、作废申请；这个活动的比赛不再计入战绩，战绩要重新拉
  pinDraw: ['draws', 'requests'], // 置顶 / 取消置顶：只改活动的 pinnedAt
  closeDraw: ['draws', 'requests'], // 提前结束 / 恢复活动：只改 endedAt / endReason 与挂起的退赛申请
  restoreDraw: ['draws', 'signups', 'requests', 'matches'], // 撤回删除：活动、被作废的申请和这个活动的战绩恢复
};
function invalidateAfter(action, data) {
  const memo = require('./memo');
  if (action === 'data') { if (data && GW_WRITE_OPS[data.op]) memo.invalidate([data.coll]); return; }
  if (WRITES[action]) { memo.invalidate(WRITES[action]); return; }
  if (!READ_ONLY[action]) memo.invalidate();
}

// 只读操作的结果在内存里缓存 60 秒（utils/memo.js）：切换 tab、从子页面返回时不重复调用。
// 自己的任何写操作、下拉刷新都会作废；别人的操作最长晚 60 秒看到。只能用于 READ_ONLY 里的操作
const keyOf = (action, data) => 'call:' + action + ':' + JSON.stringify(data || {});
function cached(action, data) {
  if (!READ_ONLY[action]) throw new Error('只有只读操作可以缓存：' + action);
  const memo = require('./memo');
  return memo.get(keyOf(action, data), memo.ANY, () => call(action, data));
}
// 先显示用：同步取 cached / fresh 留下、还在 60 秒内的结果（复制版）；没有返回 undefined。之后仍要实时读一次再更正
function peek(action, data) {
  const memo = require('./memo');
  const v = memo.peek(keyOf(action, data));
  return v === undefined ? undefined : memo.clone(v);
}
// 实时读一次（不用缓存），结果留给 cached / peek：别的页面 60 秒内直接用
// 点入口时先发出 fresh（利用页面切换动画的时间）：紧接着页面里的 fresh 接过这个请求，不再另发。
// 只接一次；期间有写操作 / 清除缓存（epoch 变了）或超过 PREFETCH_MS 没被接走的不用（和 db.prefetchDrawDetail 同一套）
const PREFETCH_MS = 10 * 1000;
let prefetched = {};
function prefetch(action, data) {
  if (!READ_ONLY[action]) throw new Error('只有只读操作可以预读：' + action);
  const memo = require('./memo');
  const k = keyOf(action, data), cur = prefetched[k];
  if (cur && cur.epoch === memo.epoch() && Date.now() - cur.at < PREFETCH_MS) return; // 连点两次：已经在读
  const task = freshNow(action, data);
  task.catch(() => {}); // 失败不提示：页面接过来时自己处理
  prefetched[k] = { epoch: memo.epoch(), at: Date.now(), task };
}
function fresh(action, data) {
  const memo = require('./memo');
  const k = keyOf(action, data), p = prefetched[k];
  delete prefetched[k];
  if (p && p.epoch === memo.epoch() && Date.now() - p.at < PREFETCH_MS) return p.task;
  return freshNow(action, data);
}
async function freshNow(action, data) {
  if (!READ_ONLY[action]) throw new Error('只有只读操作可以缓存：' + action);
  const memo = require('./memo');
  const since = memo.epoch(); // 读的过程中有写操作 / 清除缓存：这份结果可能是旧的，不留给别的页面
  const r = await call(action, data);
  memo.put(keyOf(action, data), memo.ANY, r, since);
  return memo.clone(r);
}

module.exports = { call, cached, peek, fresh, prefetch };
