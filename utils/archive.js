// 成长档案的数据读写（私人比赛记录，只有本人可见）：一律经云函数，身份由云端 OPENID 决定。
// 列表在内存里缓存 60 秒（cloud.cached）；保存、删除、清除都是写操作，成功后自动作废缓存（utils/cloud.js）。
// 不写本机存储：私人记录不落地到手机缓存里。
const cloud = require('./cloud');

// 云函数还是旧版本（没有这些操作）时返回「未知操作」：换成用户看得懂的提示
const friendly = (e) => { throw /未知操作/.test((e && e.message) || '') ? new Error('这个功能正在更新，请稍后再试') : e; };
const list = () => cloud.cached('growthList').then((r) => r.list || [], friendly);
// 同步取 60 秒内读过的列表（只在内存，cloud.peek；任何写操作、下拉刷新都会作废）：打开页面先画，没有返回 null。不读写本机存储
const peek = () => { const r = cloud.peek ? cloud.peek('growthList') : undefined; return r ? r.list || [] : null; };
// v：记录格式版本（G.REC_VER），云端据此拒绝旧版小程序改用了新规则的记录
const save = (id, record) => cloud.call('growthSave', { id: id || '', record, v: 2 }).then((r) => r.id);
const remove = (id) => cloud.call('growthRemove', { id });
const clear = () => cloud.call('growthClear', { confirm: true }).then((r) => r.removed || 0);
// 球场地图：手动点亮的球场（打卡）。同样只经云函数、只在内存缓存 60 秒
const courts = () => cloud.cached('courtList').then((r) => r.list || [], friendly);
const peekCourts = () => { const r = cloud.peek ? cloud.peek('courtList') : undefined; return r ? r.list || [] : null; };
const saveCourt = (visit) => cloud.call('courtSave', { visit }).catch(friendly);
const removeCourt = (id) => cloud.call('courtRemove', { id });
// 训练打卡和赛季目标（2026-12-04 从本机改成存云端）：{ logs, goals } 一次取齐，同样只在内存缓存 60 秒
const training = () => cloud.cached('trainingList').then((r) => ({ logs: r.logs || [], goals: r.goals || [] }), friendly);
const peekTraining = () => { const r = cloud.peek ? cloud.peek('trainingList') : undefined; return r ? { logs: r.logs || [], goals: r.goals || [] } : null; };
const saveTraining = (log) => cloud.call('trainingSave', { log }).catch(friendly);
const removeTraining = (id) => cloud.call('trainingRemove', { id });
const saveGoals = (year, goals) => cloud.call('goalSave', { year, goals }).then((r) => r.goals, friendly);
const importTraining = (logs, goals) => cloud.call('trainingImport', { logs, goals }).catch(friendly);

module.exports = { list, peek, save, remove, clear, courts, peekCourts, saveCourt, removeCourt,
  training, peekTraining, saveTraining, removeTraining, saveGoals, importTraining };
