// 和风天气接口（2026-12-10）：只在这里发外网请求，测试里整份换成假的（tests/mock-cloud.js）。
// 身份认证用 JWT（Ed25519 签名；2027-01-01 起 API KEY 方式要限请求量）。云函数环境变量（都在和风天气控制台里查）：
//   QWEATHER_HOST        API Host（控制台「设置」，形如 xxx.re.qweatherapi.com）
//   QWEATHER_ISS         开发者 ID（控制台「设置」，Q 开头的 10 位）
//   QWEATHER_PROJECT     项目 ID（控制台「项目管理」）
//   QWEATHER_KID         凭据 ID（上传公钥后在「项目管理」里显示）
//   QWEATHER_PRIVATE_KEY Ed25519 私钥：整段 PEM，或只填 BEGIN / END 中间那一行
// 密钥只放环境变量，不写进代码和文档。接口响应一律 gzip 压缩；出错时 HTTP 状态码不是 2xx
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');

const TIMEOUT_MS = 4000; // 云函数超时 10 秒，天气查不到就不显示，不拖着
const TOKEN_TTL_S = 900; // 和文档示例一样 15 分钟

const env = (k) => String(process.env[k] || '').trim();
const configured = () => ['QWEATHER_HOST', 'QWEATHER_ISS', 'QWEATHER_PROJECT', 'QWEATHER_KID', 'QWEATHER_PRIVATE_KEY'].every((k) => !!env(k));

// 环境变量里的私钥 → PEM：控制台里填多行不方便，整段（换行被吞成空格或写成 \n 都行）或只填中间那一行都认。
//   Ed25519 私钥中间那一行固定 64 个字符、以 MC4C 开头，没有空格：里面的空格是保存时「+」被换成的（2026-12-10 线上遇到），换回来
const ED25519_PKCS8 = '302e020100300506032b657004220420', ED25519_SPKI = '302a300506032b6570032100';
//   首尾的空格也不去掉（「+」在最后一个字符时也会被换成空格）；整段 PEM 的话 BEGIN 后、END 前只去掉一个分隔的空白
function privateKeyBody(v) {
  return String(v || '').replace(/\\n/g, '\n')
    .replace(/^\s*-----BEGIN [A-Z ]*KEY-----\s?/, '').replace(/\s?-----END [A-Z ]*KEY-----\s*$/, '')
    .replace(/[\r\n\t]+/g, '').replace(/ /g, '+');
}
function privateKeyPem(v) {
  return `-----BEGIN PRIVATE KEY-----\n${privateKeyBody(v)}\n-----END PRIVATE KEY-----\n`;
}
// 填错时说清楚是哪种（只说长度和开头 4 个字符，不把私钥写进日志）
function privateKeyProblem(v) {
  const body = privateKeyBody(v);
  const der = /^[A-Za-z0-9+/]+=*$/.test(body) ? Buffer.from(body, 'base64') : null;
  if (der && der.length === 48 && der.slice(0, 16).toString('hex') === ED25519_PKCS8) return '';
  if (der && der.slice(0, 12).toString('hex') === ED25519_SPKI) return '填的是公钥（MCow 开头），要填私钥（MC4C 开头）那一行';
  return `应为 64 个字符、以 MC4C 开头，现在是 ${body.length} 个字符、以 ${body.slice(0, 4) || '（空）'} 开头`;
}
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

// JWT：header { alg: EdDSA, kid: 凭据 ID }，payload { iss: 开发者 ID, sub: 项目 ID, iat: 现在 - 30 秒, exp: iat + 15 分钟 }。
//   同一个实例里没过期（留 60 秒余量）就接着用
let cachedToken = null;
function token(nowMs) {
  const now = Math.floor((nowMs || Date.now()) / 1000);
  if (cachedToken && cachedToken.exp - 60 > now && cachedToken.key === env('QWEATHER_KID')) return cachedToken.jwt;
  const iat = now - 30, exp = iat + TOKEN_TTL_S;
  const head = b64url(JSON.stringify({ alg: 'EdDSA', kid: env('QWEATHER_KID') }));
  const body = b64url(JSON.stringify({ iss: env('QWEATHER_ISS'), sub: env('QWEATHER_PROJECT'), iat, exp }));
  const raw = String(process.env.QWEATHER_PRIVATE_KEY || ''); // 不 trim：末尾的空格可能是「+」
  const problem = privateKeyProblem(raw);
  if (problem) throw new Error(problem);
  const key = crypto.createPrivateKey(privateKeyPem(raw));
  const jwt = `${head}.${body}.${b64url(crypto.sign(null, Buffer.from(`${head}.${body}`), key))}`;
  cachedToken = { jwt, exp, key: env('QWEATHER_KID') };
  return jwt;
}

// 响应体 → JSON：gzip 的先解压
function parse(buf, encoding) {
  const raw = /gzip/i.test(encoding || '') ? zlib.gunzipSync(buf) : buf;
  return JSON.parse(raw.toString('utf8'));
}

// path 带查询参数，如 '/weather/v1/daily/30.3/120.2?days=7&lang=zh'。成功返回 JSON；失败抛错，err.status 是 HTTP 状态码（网络错误没有）
function get(path) {
  const host = env('QWEATHER_HOST').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!configured()) return Promise.reject(new Error('天气接口没有配置'));
  return new Promise((resolve, reject) => {
    let auth;
    try { auth = token(); } catch (e) { reject(Object.assign(new Error('天气接口私钥不对：' + e.message), { status: 401 })); return; }
    let settled = false, hardTimer = null;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (hardTimer) clearTimeout(hardTimer);
      fn(val);
    };
    const req = https.get({
      host, path, headers: { Authorization: 'Bearer ' + auth, 'Accept-Encoding': 'gzip' }, timeout: TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = parse(Buffer.concat(chunks), res.headers['content-encoding']); } catch (e) { json = null; }
        if (res.statusCode >= 200 && res.statusCode < 300 && json) finish(resolve, json);
        else {
          const why = json && json.error ? `${json.error.title || ''} ${json.error.detail || ''}`.trim() : '';
          finish(reject, Object.assign(new Error(`天气接口返回 ${res.statusCode}${why ? '：' + why : ''}`), { status: res.statusCode }));
        }
      });
      res.on('error', (err) => finish(reject, err));
    });
    hardTimer = setTimeout(() => { req.destroy(new Error('天气接口超时')); }, TIMEOUT_MS + 500);
    req.on('timeout', () => req.destroy(new Error('天气接口超时')));
    req.on('error', (err) => finish(reject, err));
  });
}

module.exports = { configured, get, parse, token, privateKeyPem, privateKeyProblem };
