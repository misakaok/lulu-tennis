// 活动天气（2026-12-10，和风天气）：哪些活动显示、显示哪种预报；云函数 drawWeather 的权限、缓存、每日上限和出错时的处理
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const createEnv = require('./mock-cloud');
const E = require('../utils/event');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const ok = (r) => { assert.ok(r && r.ok, JSON.stringify(r)); return r; };
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const H = 3600 * 1000, CST = 8 * H;
const LOC = { latitude: 30.27, longitude: 120.16 };
// 北京时间 → 毫秒
const at = (s) => Date.parse(s + '+08:00');
// 毫秒 → 北京时间的日期 / 时:分
const ymd = (ms) => new Date(ms + CST).toISOString().slice(0, 10);
const hm = (ms) => new Date(ms + CST).toISOString().slice(11, 16);

test('天气：只给没删、没提前结束、选了地图位置、还没开打、7 天内的活动；离开打 22 小时内按小时，更早按天', () => {
  const now = at('2026-12-10T10:00');
  const d = (x) => Object.assign({ date: '2026-12-13', startTime: '14:00', location: LOC }, x);
  assert.deepStrictEqual(E.weatherPlan(d(), now), { kind: 'daily', date: '2026-12-13', night: false });
  assert.strictEqual(E.weatherPlan(d({ startTime: '19:30' }), now).night, true, '晚上开打看夜间预报');
  // 7 天内（今天算第 1 天）：12-16 还算，12-17 不算
  assert.ok(E.weatherPlan(d({ date: '2026-12-16' }), now));
  assert.strictEqual(E.weatherPlan(d({ date: '2026-12-17' }), now), null);
  // 不显示的几种
  assert.strictEqual(E.weatherPlan(d({ location: null }), now), null, '没选地图位置');
  assert.strictEqual(E.weatherPlan(d({ endedAt: 1 }), now), null, '提前结束');
  assert.strictEqual(E.weatherPlan(d({ deleted: true }), now), null, '已删除');
  assert.strictEqual(E.weatherPlan(d({ date: '2026-12-10', startTime: '09:00' }), now), null, '今天已经开打');
  assert.strictEqual(E.weatherPlan(d({ date: '2026-12-09' }), now), null, '昨天的');
  assert.strictEqual(E.weatherPlan(d({ date: '12月13日' }), now), null, '日期格式不对');
  // 没写开打时间：当天过完才算开打，只按天
  assert.deepStrictEqual(E.weatherPlan(d({ date: '2026-12-10', startTime: '' }), now), { kind: 'daily', date: '2026-12-10', night: false });
  // 22 小时内：开打那一小时起 3 个整点（北京时间），跨午夜照样接上
  assert.deepStrictEqual(E.weatherPlan(d({ date: '2026-12-10', startTime: '14:30' }), now),
    { kind: 'hourly', date: '2026-12-10', hours: ['2026-12-10T14', '2026-12-10T15', '2026-12-10T16'], night: false });
  assert.deepStrictEqual(E.weatherPlan(d({ date: '2026-12-10', startTime: '23:00' }), now).hours, ['2026-12-10T23', '2026-12-11T00', '2026-12-11T01']);
  assert.strictEqual(E.weatherPlan(d({ date: '2026-12-11', startTime: '08:00' }), now).kind, 'hourly', '22 小时整也按小时');
  assert.strictEqual(E.weatherPlan(d({ date: '2026-12-11', startTime: '08:30' }), now).kind, 'daily');
  // 按北京时间算「今天」：北京时间 12-11 01:00（UTC 还是 12-10）时 12-17 已经在 7 天内
  assert.ok(E.weatherPlan(d({ date: '2026-12-17' }), at('2026-12-11T01:00')));
});

// —— 云函数 ——
function setup() {
  const env = createEnv();
  env.load();
  env.members([['alice', 'Alice'], ['owner', 'Owner']]);
  return env;
}
// 3 天后 14:00 开打（按天）；5 小时后开打（按小时）
function draws(env) {
  const now = Date.now();
  env.put('draws', { _id: 'later', _openid: 'owner', title: 'T', status: 'signup', type: 'single', mode: 'bracket', size: 8, date: ymd(now + 3 * 24 * H), startTime: '14:00', location: LOC });
  const soon = now + 5 * H;
  env.put('draws', { _id: 'soon', _openid: 'owner', title: 'S', status: 'signup', type: 'single', mode: 'bracket', size: 8, date: ymd(soon), startTime: hm(soon), location: LOC });
  return { soon };
}
// 和风天气 v1 的返回格式（照官方文档的示例）：时间是 UTC（…Z），温度 { value, unit }，风向是英文方位 + 角度，降水概率 0～1
const META = { tag: 'x', attributions: ['https://developer.qweather.com/attribution.html'] };
const utc = (ms) => new Date(ms).toISOString().slice(0, 16) + 'Z';
const part = (text, deg, compass, scale, prob, x) => Object.assign({ condition: { text, code: '1' }, wind: { direction: { degree: deg, compass }, speed: { value: 2, unit: 'm/s' }, scale }, precipitation: { amount: { value: 0, unit: 'mm' }, probability: prob, type: prob ? 'rain' : 'none' }, humidity: 0.5 }, x);
function daily(date, x) { // date 是北京时间那一天：那天北京时间 0 点 = 前一天 16:00Z
  const start = Date.parse(date + 'T00:00+08:00');
  return { metadata: META, days: [Object.assign({
    forecastStartTime: utc(start), forecastEndTime: utc(start + 24 * H), astro: { sunrise: utc(start + 7 * H) },
    temperatureMax: { value: 24.6, unit: '°C' }, temperatureMin: { value: 17.9, unit: '°C' }, uvIndexMax: 3,
    daytime: part('多云', 50, 'ne', 2, 0), nighttime: part('小雨', 350, 'n', 3, 0.64),
  }, x)] };
}
function hourly(fromMs, texts) { // 从这一整点起 24 小时
  const base = Math.floor(fromMs / H) * H;
  return { metadata: META, hours: Array.from({ length: 24 }, (_x, i) => ({
    forecastTime: utc(base + i * H), condition: { text: texts[i] || '多云', code: '101' }, temperature: { value: 20.4 - i, unit: '°C' },
    wind: { direction: { degree: 0, compass: 'n' }, scale: 2 }, precipitation: { amount: { value: 0, unit: 'mm' }, probability: Math.min(1, i * 0.2), type: 'rain' },
  })) };
}

test('天气 · 云函数：谁都能看（12-17）；删除的活动拒绝；不该显示的活动、没配置都回 null，不调接口', async () => {
  const env = setup();
  draws(env);
  env.weather = () => daily('2000-01-01');
  env.put('draws', { _id: 'gone', _openid: 'owner', deleted: true, date: ymd(Date.now() + 24 * H), startTime: '14:00', location: LOC });
  assert.strictEqual((await env.call('alice', 'drawWeather', { drawId: 'gone' })).ok, false);
  env.put('draws', { _id: 'nowhere', _openid: 'owner', date: ymd(Date.now() + 24 * H), startTime: '14:00' });
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'nowhere' })).weather, null);
  env.weatherOff = true;
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather, null);
  assert.strictEqual(env.weatherCalls.length, 0);
  assert.ok(!Object.keys(env.coll('weather_cache')).length, '没调接口也不记次数');
  // 12-17 起不看成员记录：新用户照样能看
  env.weatherOff = false;
  ok(await env.call('stranger', 'drawWeather', { drawId: 'later' }));
});

test('天气 · 云函数：按天的只取活动那一天（UTC 换成北京时间）；按小时的取开打起 3 个整点；风向换成中文；降水用「可能下雨」提醒；原样带上和风天气的署名', async () => {
  const env = setup();
  const { soon } = draws(env);
  const date = env.coll('draws').later.date;
  env.weather = (p) => (/\/daily\//.test(p) ? daily(date) : hourly(Date.now(), { 6: '小雨', 7: '中雨' }));
  const w = ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather;
  assert.deepStrictEqual(Object.assign({}, w, { updated: '' }), {
    kind: 'daily', text: '多云', icon: 'cloudy', temp: '18～25°', sub: '东北风 2 级 · 预计无降水', rain: '', updated: '',
    attr: ['https://developer.qweather.com/attribution.html'],
  });
  assert.match(w.updated, /^\d{2}:\d{2}$/);
  assert.strictEqual(env.weatherCalls[0], '/weather/v1/daily/30.3/120.2?days=7&lang=zh', 'v1 接口，纬度在前，坐标取到 0.1 度（同一城市共用一份）');
  const h = ok(await env.call('alice', 'drawWeather', { drawId: 'soon' })).weather;
  assert.strictEqual(env.weatherCalls[1], '/weather/v1/hourly/30.3/120.2?hours=24&lang=zh');
  assert.strictEqual(h.kind, 'hourly');
  const first = Math.floor((soon + CST) / H) * H - CST;
  assert.deepStrictEqual(h.cells.map((c) => c.t), [0, 1, 2].map((i) => hm(first + i * H)), '整点按北京时间');
  assert.ok(h.cells.every((c) => /^降水 \d+%$/.test(c.pop) && /^-?\d+°$/.test(c.temp) && c.text), '一小时一行：每行带天气字');
  assert.strictEqual(h.rain, '可能下雨', '降水概率 ≥ 50% 的整点');
  assert.ok(h.cells.some((c) => c.wet));
  assert.deepStrictEqual(h.attr, ['https://developer.qweather.com/attribution.html']);
  // 晚上开打看夜间：小雨、北风、降水概率
  env.coll('draws').later.startTime = '19:00';
  delete env.store.weather_cache;
  const n = ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather;
  assert.deepStrictEqual([n.text, n.icon, n.rain, n.sub], ['小雨', 'rain', '可能下雨', '北风 3 级 · 降水概率 64%']);
  // 下雪、风向不定
  delete env.store.weather_cache;
  env.weather = () => daily(date, { nighttime: part('小雪', null, 'vrb', 1, 0.3, { precipitation: { probability: 0.3, type: 'snow' } }) });
  const s = ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather;
  assert.deepStrictEqual([s.icon, s.rain, s.sub], ['snow', '可能下雪', '风向不定 1 级 · 降水概率 30%']);
});

test('天气 · 云函数：3 小时内不重复查，同一城市的活动共用；出错后先停 15 分钟再试、12 小时内的旧结果照用；每天最多调用 1000 次', async () => {
  const env = setup();
  draws(env);
  const date = env.coll('draws').later.date;
  env.weather = () => daily(date);
  ok(await env.call('alice', 'drawWeather', { drawId: 'later' }));
  env.put('draws', { _id: 'near', _openid: 'owner', date, startTime: '09:00', location: { latitude: 30.26, longitude: 120.18 } });
  assert.ok(ok(await env.call('owner', 'drawWeather', { drawId: 'near' })).weather);
  ok(await env.call('alice', 'drawWeather', { drawId: 'later' }));
  assert.strictEqual(env.weatherCalls.length, 1, '3 小时内、同一城市只查一次');
  const docs = () => Object.values(env.coll('weather_cache'));
  assert.strictEqual(docs().find((x) => /^quota_/.test(x._id)).n, 1);
  // 过了 3 小时：重新查；这次接口出错，用旧的，并且 15 分钟内不再查
  const cacheDoc = docs().find((x) => x.kind === 'daily');
  cacheDoc.at -= 4 * H;
  env.weather = () => { throw Object.assign(new Error('401'), { status: 401 }); };
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather.temp, '18～25°');
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather.temp, '18～25°');
  assert.strictEqual(env.weatherCalls.length, 2, '出错后先停一阵，不连着打失败的请求');
  const state = env.coll('weather_cache').state;
  assert.strictEqual(state.fails, 1);
  assert.ok(Math.abs(state.until - Date.now() - 15 * 60 * 1000) < 5000);
  // 停够了再试，又错：停 30 分钟（翻倍）
  state.until = Date.now() - 1;
  ok(await env.call('alice', 'drawWeather', { drawId: 'later' }));
  assert.strictEqual(env.weatherCalls.length, 3);
  assert.ok(Math.abs(env.coll('weather_cache').state.until - Date.now() - 30 * 60 * 1000) < 5000);
  // 好了：清掉出错记录
  env.coll('weather_cache').state.until = Date.now() - 1;
  env.weather = () => daily(date);
  assert.ok(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather);
  assert.strictEqual(env.coll('weather_cache').state.fails, 0);
  // 超过 12 小时的旧结果不再用
  env.coll('weather_cache').state.until = Date.now() + H;
  docs().find((x) => x.kind === 'daily').at -= 13 * H;
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather, null);
  // 当天次数用完：不再调接口
  env.coll('weather_cache').state.until = 0;
  docs().find((x) => /^quota_/.test(x._id)).n = 1000;
  const calls = env.weatherCalls.length;
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather, null);
  assert.strictEqual(env.weatherCalls.length, calls);
});

test('天气 · 云函数：按小时的存着那份不到这次要的最后一个整点就重查（同一个钟点内不重查）；存缓存、记次数出错不算接口出错、不停天气', async () => {
  const env = setup();
  const { soon } = draws(env);
  env.weather = () => hourly(Date.now(), {});
  ok(await env.call('alice', 'drawWeather', { drawId: 'soon' }));
  assert.strictEqual(env.weatherCalls.length, 1);
  // 存着的那份是 2 小时前查的、只到 7 点以后（假装少了后面几个整点）：盖不住这次要的最后一个整点，重查
  const doc = () => Object.values(env.coll('weather_cache')).find((x) => x.kind === 'hourly');
  const last = new Date(Math.floor((soon + CST) / H) * H + 2 * H).toISOString().slice(0, 13);
  doc().json.hours = doc().json.hours.filter((h) => h.t < last);
  doc().at -= 2 * H;
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'soon' })).weather.cells.length, 3);
  assert.strictEqual(env.weatherCalls.length, 2, '盖不住就重查');
  // 同一个钟点内查过的：盖不住也不重查（查了也一样），有几个整点显示几个
  doc().json.hours = doc().json.hours.filter((h) => h.t < last);
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'soon' })).weather.cells.length, 2);
  assert.strictEqual(env.weatherCalls.length, 2);
  // 存缓存出错：这次照样显示，不记成接口出错（不停天气）
  delete env.store.weather_cache;
  env.beforeDocWrite = (n, id) => { if (n === 'weather_cache' && /^w_/.test(id)) throw new Error('db busy'); };
  assert.ok(ok(await env.call('alice', 'drawWeather', { drawId: 'soon' })).weather);
  assert.ok(!env.coll('weather_cache').state, '数据库出错不让大家停掉天气');
  // 记次数出错：这次不查（保住额度），也不停天气
  env.beforeDocWrite = (n, id) => { if (n === 'weather_cache' && /^quota_/.test(id)) throw new Error('db busy'); };
  delete env.store.weather_cache;
  const calls = env.weatherCalls.length;
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'soon' })).weather, null);
  assert.deepStrictEqual([env.weatherCalls.length, !!env.coll('weather_cache').state], [calls, false]);
  env.beforeDocWrite = null;
});

test('天气 · 定时预热：每小时把 7 天内有活动的城市先查好（一小时内要改成按小时的也先查），看的人直接用；小程序端调不了；存着不到 90 分钟的不重查', async () => {
  const env = setup();
  draws(env); // later：3 天后（按天）；soon：5 小时后（按小时）；同一城市
  const now = Date.now();
  const other = (lat, lon) => ({ latitude: lat, longitude: lon });
  env.put('draws', { _id: 'far', date: ymd(now + 10 * 24 * H), startTime: '10:00', location: other(31.2, 121.5) }); // 超过 7 天
  env.put('draws', { _id: 'gone', deleted: true, date: ymd(now + 2 * 24 * H), startTime: '10:00', location: other(39.9, 116.4) });
  env.put('draws', { _id: 'ended', endedAt: 5, date: ymd(now + 2 * 24 * H), startTime: '10:00', location: other(39.9, 116.4) });
  env.put('draws', { _id: 'past', date: ymd(now - 3 * 24 * H), startTime: '10:00', location: other(39.9, 116.4) });
  env.put('draws', { _id: 'noloc', date: ymd(now + 24 * H), startTime: '10:00' });
  const edge = now + 22.5 * H; // 现在按天，一小时后按小时
  env.put('draws', { _id: 'edge', date: ymd(edge), startTime: hm(edge), location: other(22.5, 114.1) });
  const days = () => Object.assign(daily(env.coll('draws').later.date), { days: daily(env.coll('draws').later.date).days.concat(daily(ymd(edge)).days) });
  env.weather = (p) => (/\/daily\//.test(p) ? days() : hourly(Date.now(), {}));
  const timer = async (source, name) => {
    env.openid = ''; env.source = source;
    try { return await env.fn.main({ Type: 'Timer', TriggerName: name || 'weatherWarm', Time: '2026-12-10T10:07:00Z' }); } finally { env.source = ''; }
  };
  for (const s of ['wx_client', 'wx_devtools']) assert.strictEqual((await timer(s)).ok, false, '小程序端、开发者工具调不了');
  assert.strictEqual((await timer('wx_trigger', 'other')).ok, false);
  assert.strictEqual(env.weatherCalls.length, 0);
  const r = ok(await timer('wx_trigger'));
  const paths = () => env.weatherCalls.map((p) => p.split('?')[0]).sort();
  assert.deepStrictEqual(paths(), ['/weather/v1/daily/22.5/114.1', '/weather/v1/daily/30.3/120.2', '/weather/v1/hourly/22.5/114.1', '/weather/v1/hourly/30.3/120.2'],
    '删除、提前结束、已过、超过 7 天、没选位置的不查；同一城市只查一次');
  assert.deepStrictEqual([r.warmed, r.cities], [4, 4]);
  // 看活动的人直接用存着的
  for (const id of ['later', 'soon', 'edge']) assert.ok(ok(await env.call('alice', 'drawWeather', { drawId: id })).weather, id);
  assert.strictEqual(env.weatherCalls.length, 4, '预热过的不用等接口');
  // 不到 90 分钟：再跑也不重查；超过 90 分钟：重查（触发早晚几秒也不会拖到 3 小时）
  Object.values(env.coll('weather_cache')).forEach((x) => { if (x.kind) x.at -= 85 * 60 * 1000; });
  ok(await timer('wx_trigger'));
  assert.strictEqual(env.weatherCalls.length, 4);
  Object.values(env.coll('weather_cache')).forEach((x) => { if (x.kind) x.at -= 10 * 60 * 1000; });
  assert.strictEqual(ok(await timer('wx_trigger')).warmed, 4);
  assert.strictEqual(env.weatherCalls.length, 8);
  // 接口出错停着时：回的是旧结果，不算查好了
  env.coll('weather_cache').state = { _id: 'state', fails: 1, until: Date.now() + H };
  Object.values(env.coll('weather_cache')).forEach((x) => { if (x.kind) x.at -= 2 * H; });
  assert.strictEqual(ok(await timer('wx_trigger')).warmed, 0);
  assert.strictEqual(env.weatherCalls.length, 8);
  delete env.coll('weather_cache').state;
  assert.strictEqual(Object.values(env.coll('weather_cache')).find((x) => /^quota_/.test(x._id)).n, 8, '算在每天上限里');
  // 没配置密钥：什么都不做
  env.weatherOff = true;
  Object.values(env.coll('weather_cache')).forEach((x) => { if (x.kind) x.at -= 3 * H; });
  assert.strictEqual(ok(await timer('wx_trigger')).warmed, 0);
  assert.strictEqual(env.weatherCalls.length, 8);
  // 触发器在 config.json 里：每小时一次
  const cfg = JSON.parse(read('cloudfunctions/tennis/config.json'));
  assert.deepStrictEqual(cfg.triggers, [{ name: 'weatherWarm', type: 'timer', config: '0 7 * * * * *' }]);
});

test('天气 · 云函数：第三方数据只留需要的字段，文字去掉控制字符、限长；缺数据就不显示', async () => {
  const env = setup();
  draws(env);
  const date = env.coll('draws').later.date;
  env.weather = () => daily(date, { daytime: part('多云\u0000<b>超长超长超长超长</b>', 90, 'e', 2, 0), astro: { moonPhase: 'x' } });
  const w = ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather;
  assert.ok(w.text.length <= 8 && !/\u0000/.test(w.text));
  const cached = Object.values(env.coll('weather_cache')).find((x) => x.kind === 'daily');
  assert.deepStrictEqual(Object.keys(cached.json.days[0]).sort(), ['date', 'day', 'max', 'min', 'night']);
  assert.strictEqual(cached.json.days[0].date, date);
  delete env.store.weather_cache;
  env.weather = () => daily('2000-01-01');
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather, null, '预报里没有活动那天');
  delete env.store.weather_cache;
  env.weather = () => daily(date, { temperatureMax: { unit: '°C' } });
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather, null);
  delete env.store.weather_cache;
  env.weather = () => daily(date, { forecastStartTime: 'bad' });
  assert.strictEqual(ok(await env.call('alice', 'drawWeather', { drawId: 'later' })).weather, null, '时间格式不对也不报错');
});

test('天气 · 接口模块：JWT 用 Ed25519 签名（header alg / kid，payload iss / sub / iat / exp）；私钥整段或只填中间一行都认；gzip 响应能解开', () => {
  const crypto = require('crypto');
  const zlib = require('zlib');
  const p = path.join(__dirname, '../cloudfunctions/tennis/weather-api.js');
  delete require.cache[p];
  const W = require(p);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const keys = ['QWEATHER_HOST', 'QWEATHER_ISS', 'QWEATHER_PROJECT', 'QWEATHER_KID', 'QWEATHER_PRIVATE_KEY'];
  const saved = keys.map((k) => process.env[k]);
  try {
    keys.forEach((k) => delete process.env[k]);
    assert.strictEqual(W.configured(), false);
    Object.assign(process.env, { QWEATHER_HOST: 'abc.re.qweatherapi.com', QWEATHER_ISS: 'Q123456789', QWEATHER_PROJECT: 'PROJ123', QWEATHER_KID: 'KID123' });
    // 控制台里只填中间那一行（BEGIN / END 去掉）
    process.env.QWEATHER_PRIVATE_KEY = pem.split('\n').filter((l) => l && !/-----/.test(l)).join('');
    assert.strictEqual(W.configured(), true);
    const now = Date.parse('2026-12-10T10:00:00Z');
    const jwt = W.token(now);
    const [h, b, sig] = jwt.split('.');
    assert.ok(!/[=+/]/.test(jwt), 'Base64URL，不带 =');
    const dec = (x) => JSON.parse(Buffer.from(x.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
    assert.deepStrictEqual(dec(h), { alg: 'EdDSA', kid: 'KID123' });
    assert.deepStrictEqual(dec(b), { iss: 'Q123456789', sub: 'PROJ123', iat: now / 1000 - 30, exp: now / 1000 - 30 + 900 });
    assert.ok(crypto.verify(null, Buffer.from(h + '.' + b), publicKey, Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64')), '签名能用公钥验过');
    assert.strictEqual(W.token(now + 60 * 1000), jwt, '没过期就接着用');
    // 整段 PEM（换行写成 \n）也认
    assert.strictEqual(W.privateKeyPem(pem.replace(/\n/g, '\\n')), pem);
    // 保存时「+」被换成空格（2026-12-10 线上遇到）：换回来照样能签
    const line = pem.split('\n').filter((l) => l && !/-----/.test(l)).join('');
    for (let i = 0; i < 40; i++) { // 随机私钥里「+」的位置不固定（可能在最后一个字符），多生成几把都要认得
      const l = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).split('\n')[1];
      assert.strictEqual(W.privateKeyProblem(l.replace(/\+/g, ' ')), '', l.indexOf('+'));
      assert.strictEqual(W.privateKeyProblem(`-----BEGIN PRIVATE KEY----- ${l.replace(/\+/g, ' ')} -----END PRIVATE KEY-----`), '');
    }
    assert.strictEqual(W.privateKeyPem('MC4C AB'), '-----BEGIN PRIVATE KEY-----\nMC4C+AB\n-----END PRIVATE KEY-----\n');
    // 填错时说清楚：填成公钥、少了字符
    const pub = publicKey.export({ type: 'spki', format: 'pem' }).split('\n').filter((l) => l && !/-----/.test(l)).join('');
    assert.match(W.privateKeyProblem(pub), /填的是公钥/);
    assert.strictEqual(W.privateKeyProblem(line.slice(0, 63)), `应为 64 个字符、以 MC4C 开头，现在是 63 个字符、以 MC4C 开头`);
    assert.strictEqual(W.privateKeyProblem(line), '');
    process.env.QWEATHER_PRIVATE_KEY = pub;
    process.env.QWEATHER_KID = 'KID456'; // 换了凭据，不用上一个令牌
    assert.throws(() => W.token(now), /填的是公钥/);
  } finally {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
  assert.deepStrictEqual(W.parse(zlib.gzipSync(Buffer.from('{"days":[]}')), 'gzip'), { days: [] });
  assert.deepStrictEqual(W.parse(Buffer.from('{"days":[]}'), ''), { days: [] });
  const src = read('cloudfunctions/tennis/weather-api.js').replace(/^const ED25519_PKCS8 = .*$/m, ''); // Ed25519 格式的固定前缀，不是密钥
  assert.ok(!/BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/]{20,}/.test(src) && !/[0-9a-f]{32}/i.test(src), '代码里不写密钥');
  assert.ok(!/X-QW-Api-Key/.test(src), '不用 API KEY 方式（2027 年起限量）');
  delete require.cache[p];
});

test('天气 · 活动详情：时间地点卡里一行，只读操作不清缓存；不推送；云端没回就不显示', () => {
  assert.ok(/drawWeather: 1/.test(read('utils/cloud.js')), 'drawWeather 是只读操作');
  const xml = read('pages/draw-view/draw-view.wxml');
  assert.ok(/<view wx:if="\{\{weather\}\}" class="in-row">\s*<text class="in-k">天气<\/text>/.test(xml));
  assert.ok(!/天气数据来自和风天气|weather\.attr/.test(xml), '数据来源不显示（2026-12-10 用户决定）');
  // 图标类名 wt-i-天气，不和别的 wt- 类撞名（以前 .wt-rain 同时是图标和「可能下雨」标签）
  const css = read('pages/draw-view/draw-view.wxss');
  ['sunny', 'cloudy', 'overcast', 'rain', 'snow'].forEach((k) => assert.ok(new RegExp(`\\.wt-i-${k} \\{ background-image`).test(css), k));
  assert.ok(!/class="[^"]*wt-\{\{/.test(xml) && /wt-i-\{\{weather\.icon\}\}/.test(xml) && /wt-i-\{\{item\.icon\}\}/.test(xml));
  const sel = (css.match(/^\.wt-[^{]+/gm) || []).map((x) => x.trim());
  assert.strictEqual(new Set(sel).size, sel.length, '天气的样式不重复定义：' + sel.join(' | '));
  const js = read('pages/draw-view/draw-view.js');
  assert.ok(/E\.weatherPlan\(d, Date\.now\(\)\)/.test(js) && /cloud\.cached\('drawWeather', \{ drawId: this\.id \}\)/.test(js));
  // 不该显示了：作废还在路上的请求（preview 按本机旧数据发出的），删掉记着的；退出成员身份后不把内存里的旧天气写回本机
  const lw = js.slice(js.indexOf('  async loadWeather('), js.indexOf('  openMap()'));
  assert.ok(/if \(!plan\) \{[^]*?this\.weatherSeq = \(this\.weatherSeq \|\| 0\) \+ 1;[^]*?wRemember\(this\.id, null\)/.test(lw));
  assert.ok(/const ep = require\('\.\.\/\.\.\/utils\/memo'\)\.epoch\(\);/.test(js));
  // 第一帧先画记着的天气：要同一份预报（种类、日期、整点、城市都一样），活动时间、地点改了不拿旧的先画
  assert.ok(/wm\.sig === weatherSig\(d, wp\)/.test(js) && /wRemember\(this\.id, w \? \{ at: Date\.now\(\), sig, w \} : null\)/.test(js));
  // 不等活动详情、不等战绩：本机有这个活动就在 preview 里发出；详情一到再调一次（接着同一个请求），不放在页面画完之后
  const pv = js.slice(js.indexOf('  preview() {'), js.indexOf('  ownerWithdraw('));
  const ld = js.slice(js.indexOf('  async loadNow() {'), js.indexOf('  async loadCupBox('));
  assert.ok(/this\.loadWeather\(d\);/.test(pv) && ld.indexOf('this.loadWeather(d)') > 0 && ld.indexOf('this.loadWeather(d)') < ld.indexOf('this.show('), '天气和详情一起读');
  assert.ok(!/requestSubscribeMessage/.test(js));
});

module.exports = T;
