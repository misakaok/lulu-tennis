// 内存版 wx-server-sdk：只实现云函数 tennis 用到的那部分接口，用来在 Node 里直接跑真实的云函数代码。
// 用法：const env = require('./mock-cloud')(); const fn = env.load(); await env.call(uid, 'action', data)
// 模拟故障 / 并发的钩子（都可以是 async，抛错就是这次读写失败）：
//   env.beforeDocGet(集合, id)：doc().get() 读之前；env.afterDocGet(集合, id)：读到之后、返回之前（这次读到的仍是之前的数据，
//   钩子里改的算「读完之后别人紧接着写的」）；env.beforeQuery(集合, 条件)：where().get() 之前；env.afterQuery(集合, 条件)：where().get() 读到之后、
//   返回之前（和 afterDocGet 一样，这次读到的仍是之前的数据）；env.beforeDocWrite(集合, id)：doc() 的 set / update / remove 之前
const Module = require('module');
const path = require('path');

const FN_PATH = path.resolve(__dirname, '../cloudfunctions/tennis/index.js');
const WEATHER_PATH = path.resolve(__dirname, '../cloudfunctions/tennis/weather-api.js');

module.exports = function createEnv() {
  const env = { store: {}, openid: '', queries: 0, clock: 1000, deletedFiles: [], deleteFails: [], textChecks: [], mediaChecks: [] };
  const IN = Symbol('in'), NIN = Symbol('nin'), NEQ = Symbol('neq'), GT = Symbol('gt'), LTE = Symbol('lte'), AND = Symbol('and'), REMOVE = Symbol('remove'), INC = Symbol('inc');
  const SD = { serverDate: true };
  const coll = (n) => (env.store[n] = env.store[n] || {});
  const clone = (o) => JSON.parse(JSON.stringify(o));
  // 模拟真实 MongoDB / 微信云数据库：嵌套对象键不能含「.」或以「$」开头
  const checkBson = (v) => {
    if (!v || typeof v !== 'object' || v === SD) return;
    if (Array.isArray(v)) { v.forEach(checkBson); return; }
    Object.keys(v).forEach((k) => {
      if (k.indexOf('.') >= 0 || k[0] === '$') throw new Error(`invalid key name: ${k}`);
      checkBson(v[k]);
    });
  };
  const match = (doc, w) => (w && w[AND] ? w.list.every((x) => match(doc, x)) : Object.keys(w || {}).every((k) => {
    const v = w[k], d = doc[k];
    if (v && v[IN]) return v.list.includes(d);
    if (v && v[NIN]) return !v.list.includes(d);
    if (v && v[NEQ]) return JSON.stringify(d) !== JSON.stringify(v.v);
    if (v && v[GT]) return (typeof d === 'number' || typeof d === 'string') && typeof d === typeof v.v && d > v.v;
    if (v && v[LTE]) return (typeof d === 'number' || typeof d === 'string') && typeof d === typeof v.v && d <= v.v;
    if (Array.isArray(d) && !Array.isArray(v)) return d.includes(v);
    return JSON.stringify(d) === JSON.stringify(v);
  }));
  const applyData = (doc, data) => {
    Object.keys(data).forEach((k) => {
      const v = data[k];
      // 'a.b' 和真实数据库一样只改嵌套字段（中间没有对象时建一个）
      const ks = k.split('.'); let t = doc;
      if (ks.some((x) => !x || x[0] === '$')) throw new Error(`invalid key name: ${k}`);
      ks.slice(0, -1).forEach((x) => { if (!t[x] || typeof t[x] !== 'object') t[x] = {}; t = t[x]; });
      const last = ks[ks.length - 1];
      if (v && v[REMOVE]) delete t[last];
      else if (v && v[INC]) t[last] = (typeof t[last] === 'number' ? t[last] : 0) + v.n;
      else {
        const val = v === SD ? ++env.clock : v && v.__set ? clone(v.v) : clone(v === undefined ? null : v);
        checkBson(val);
        t[last] = val;
      }
    });
    return doc;
  };
  const cmp = (x, y) => (x === y ? 0 : x === undefined || x === null ? -1 : y === undefined || y === null ? 1 : x < y ? -1 : 1);
  function query(n, st, throwOnNotFound = true) {
    const q = (m) => query(n, Object.assign({}, st, m), throwOnNotFound);
    const rows = () => {
      const r = Object.values(coll(n)).filter((d) => match(d, st.where));
      const orders = st.orders || [];
      if (orders.length) r.sort((x, y) => { for (const [f, dir] of orders) { const c = cmp(x[f], y[f]); if (c) return dir === 'desc' ? -c : c; } return 0; });
      return r;
    };
    return {
      where: (w) => q({ where: w }), orderBy: (f, d) => q({ orders: (st.orders || []).concat([[f, d]]) }), skip: (s) => q({ skip: s }), limit: (l) => q({ limit: l }),
      field: (f) => q({ field: f }), // 只支持 { 字段: true }，和真实数据库一样总带 _id
      get: async () => {
        env.queries++;
        if (st.limit > 1000) throw new Error('limit 最多 1000'); // 真实数据库也是
        if (env.beforeQuery) await env.beforeQuery(n, st.where || {});
        const data = clone(rows().slice(st.skip || 0, (st.skip || 0) + (st.limit || 100)));
        if (env.afterQuery) await env.afterQuery(n, st.where || {});
        return { data: st.field ? data.map((d) => Object.keys(d).reduce((o, k) => { if (k === '_id' || st.field[k]) o[k] = d[k]; return o; }, {})) : data };
      },
      count: async () => { env.queries++; return { total: rows().length }; },
      update: async ({ data }) => { const r = rows(); r.forEach((d) => applyData(d, data)); return { stats: { updated: r.length } }; },
      remove: async () => { const r = rows(); r.forEach((d) => delete coll(n)[d._id]); return { stats: { removed: r.length } }; },
      add: async ({ data }) => {
        const id = data._id || 'auto' + ++env.clock;
        if (coll(n)[id]) throw new Error('duplicate key');
        coll(n)[id] = applyData({ _id: id }, data);
        return { _id: id };
      },
      doc: (id) => ({
        get: async () => {
          env.queries++;
          if (env.beforeDocGet) await env.beforeDocGet(n, id);
          if (!coll(n)[id]) {
            if (!throwOnNotFound) return { data: null };
            throw new Error('document not exist');
          }
          const data = clone(coll(n)[id]);
          if (env.afterDocGet) await env.afterDocGet(n, id);
          return { data };
        },
        set: async ({ data }) => { if (env.beforeDocWrite) await env.beforeDocWrite(n, id); coll(n)[id] = applyData({ _id: id }, data); return {}; },
        update: async ({ data }) => { if (env.beforeDocWrite) await env.beforeDocWrite(n, id); if (!coll(n)[id]) throw new Error('document not exist'); applyData(coll(n)[id], data); return { stats: { updated: 1 } }; },
        remove: async () => { if (env.beforeDocWrite) await env.beforeDocWrite(n, id); if (!coll(n)[id]) throw new Error('document not exist'); delete coll(n)[id]; return { stats: { removed: 1 } }; },
      }),
    };
  }
  const command = {
    in: (list) => ({ [IN]: true, list }), nin: (list) => ({ [NIN]: true, list }), neq: (v) => ({ [NEQ]: true, v }), gt: (v) => ({ [GT]: true, v }), lte: (v) => ({ [LTE]: true, v }),
    and: (list) => ({ [AND]: true, list }), // 只支持放在 where 最外层：_.and([条件, 条件])
    set: (v) => ({ __set: 1, v }), remove: () => ({ [REMOVE]: true }), inc: (n) => ({ [INC]: true, n }),
  };
  let transactions = Promise.resolve();
  const runTransaction = (fn) => {
    const run = transactions.then(async () => {
      const before = clone(env.store);
      try { return await fn({ collection: (n) => query(n, {}, true) }); }
      catch (e) { env.store = before; throw e; }
    });
    transactions = run.catch(() => {});
    return run;
  };
  const sdk = {
    DYNAMIC_CURRENT_ENV: 'dyn', init() {},
    database: (opts) => {
      const throwOnNotFound = !(opts && opts.throwOnNotFound === false);
      return { collection: (n) => query(n, {}, throwOnNotFound), serverDate: () => SD, command, runTransaction };
    },
    getWXContext: () => ({ OPENID: env.openid, ENV: env.env === undefined ? 'env1' : env.env, SOURCE: env.source || '' }),
    downloadFile: async ({ fileID }) => ({ fileContent: Buffer.from((env.fileContents || {})[fileID] || fileID) }),
    uploadFile: async ({ cloudPath, fileContent }) => {
      const fileID = 'cloud://env1.x/' + cloudPath;
      (env.fileContents = env.fileContents || {})[fileID] = Buffer.from(fileContent); // 原样存二进制（照片缩略图要能解码）
      return { fileID };
    },
    getTempFileURL: async ({ fileList }) => ({ fileList: fileList.map((f) => ({ fileID: f.fileID, status: 0, tempFileURL: 'https://tmp/' + f.fileID })) }),
    // 删除文件：env.deleteFails 里的 fileID 返回失败，其余成功；删除记录在 env.deletedFiles
    deleteFile: async ({ fileList }) => ({ fileList: fileList.map((fileID) => {
      if ((env.deleteFails || []).indexOf(fileID) >= 0) return { fileID, status: -1, errMsg: 'mock fail' };
      env.deletedFiles.push(fileID); return { fileID, status: 0 };
    }) }),
    openapi: { security: {
      msgSecCheck: async (params) => {
        env.textChecks.push(params);
        return env.checkText ? env.checkText(params) : { errCode: 0, result: { suggest: 'pass' } };
      },
      // 异步图片检测：返回 traceId，结果由测试用 env.push(...) 模拟消息推送
      mediaCheckAsync: async (params) => {
        env.mediaChecks.push(params);
        return env.checkMedia ? env.checkMedia(params) : { errCode: 0, traceId: 'trace' + env.mediaChecks.length };
      },
    } },
  };

  // 和风天气接口（cloudfunctions/tennis/weather-api.js）不发外网请求：env.weatherOff 当作没配置密钥；
  //   env.weather(path) 返回接口的 JSON（抛错就是这次查询失败）；每次真正调用的 path 记在 env.weatherCalls
  env.weatherCalls = [];
  const weatherApi = {
    configured: () => !env.weatherOff,
    get: async (p) => {
      env.weatherCalls.push(p);
      if (!env.weather) throw new Error('mock：没有设置 env.weather');
      return env.weather(p);
    },
    parse: () => { throw new Error('mock'); },
  };
  env.coll = coll;
  env.put = (n, doc) => { coll(n)[doc._id] = clone(doc); return doc; };
  env.load = (file) => {
    const target = file || FN_PATH;
    const orig = Module._resolveFilename;
    Module._resolveFilename = function (req, ...a) { return req === 'wx-server-sdk' ? 'wx-server-sdk' : orig.call(this, req, ...a); };
    require.cache['wx-server-sdk'] = { id: 'wx-server-sdk', filename: 'wx-server-sdk', loaded: true, exports: sdk };
    require.cache[WEATHER_PATH] = { id: WEATHER_PATH, filename: WEATHER_PATH, loaded: true, exports: weatherApi };
    delete require.cache[target];
    try { env.fn = require(target); } finally { Module._resolveFilename = orig; }
    return env.fn;
  };
  // 直接测云函数里没有对外的内部函数（不为测试在正式代码里加导出）：env.inner('allDocs, _')；改写源码做对照时传 edit
  env.inner = (names, edit) => {
    env.load();
    const orig = Module._resolveFilename, m = new Module(FN_PATH, null);
    m.filename = FN_PATH; m.paths = [];
    Module._resolveFilename = function (req, ...a) { return req === 'wx-server-sdk' ? 'wx-server-sdk' : orig.call(this, req, ...a); };
    try { m._compile(`${(edit || ((s) => s))(require('fs').readFileSync(FN_PATH, 'utf8'))}\nmodule.exports = { ${names} };`, FN_PATH); } finally { Module._resolveFilename = orig; }
    return m.exports;
  };
  env.call = async (uid, action, data) => {
    env.openid = uid;
    env.queries = 0;
    return env.fn.main(Object.assign({ action }, data || {}));
  };
  // 模拟微信消息推送：和线上一致，SOURCE = wx_callback，事件里也带 userInfo，没有 action
  env.push = async (msg) => {
    const before = env.source;
    env.openid = ''; env.source = 'wx_callback';
    try { return await env.fn.main(Object.assign({ Event: 'wxa_media_check', MsgType: 'event', userInfo: { appId: 'wxapp' } }, msg)); }
    finally { env.source = before; }
  };
  // 常用初始数据：几位正式成员（含本人资料），并标记旧记录已迁移
  env.members = (list) => {
    env.put('verified', { _id: '__legacy_migrated__' });
    list.forEach(([uid, name], i) => {
      env.put('members', { _id: uid, status: 'active' });
      if (name) env.put('players', { _id: 'p_' + uid, _openid: uid, self: true, name, shown: true, createdAt: i + 1 }); // 测试成员默认已同意公开展示
    });
  };
  return env;
};
