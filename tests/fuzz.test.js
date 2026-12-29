// 随机模糊测试：随机选赛制和规则，在内存数据库里跑真实云函数，把一个活动从报名打到完赛（中间随机改分、撤销、退赛、重新分组、排场、删除撤回……），
//   每一步之后检查一遍「不管怎么操作都该成立」的事（Game.check）。发现问题时打印种子、第几轮和动作轨迹。
//   随 node tests/run.js 跑固定种子的 ROUNDS 轮；也可以单独跑：
//     FUZZ_ROUNDS=1000 node tests/fuzz.test.js                 放大轮数（第 i 轮的种子 = FUZZ_SEED + i）
//     FUZZ_SEED=20261300 FUZZ_ROUNDS=1 node tests/fuzz.test.js 复现某一轮（失败信息里会给出这一行）
//     FUZZ_KEEP=1                                              遇到失败接着跑，最后按错误归类
//   时间和 Math.random 都换成受种子控制的，同一个种子每次跑的动作一样；改了这个文件里的抽签顺序，旧种子对应的场景就变了，
//   所以跑出来的真实问题要另写成固定用例（文件末尾「回归」）。
const assert = require('assert');
const crypto = require('crypto');
const createEnv = require('./mock-cloud');
const E = require('../utils/event');
const D = require('../utils/draw');
const RULES = require('../utils/rules');
const OF = require('../utils/official');
const CUP = require('../utils/cup');
const ID = require('../utils/ident');
const R = require('../utils/rating');
const S = require('../utils/stats');
const CA = require('../utils/career');
const PV = require('../utils/player');
const CP = require('../utils/court-plan');
const WV = require('../utils/withdraw-view');
const AS = require('../pkg-manage/utils/auto-slot');
const SC = require('../pkg-manage/utils/slot-conflict');
const DP = require('../pkg-tools/utils/draw-poster');

const DEFAULT_ROUNDS = 20;
const DEFAULT_SEED = 20261228;
const BASE_SEED = Number(process.env.FUZZ_SEED) || DEFAULT_SEED;
const ROUNDS = Number(process.env.FUZZ_ROUNDS) || DEFAULT_ROUNDS;

const T = [];
const test = (name, fn) => T.push({ name, fn });
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');
const clone = (v) => JSON.parse(JSON.stringify(v));

/* ---------- 可复现的随机数 ---------- */
function rng(seed) {
  let s = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ seed) >>> 0; // 相邻的种子先打散
  const next = () => { // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const chance = (p) => next() < p;
  const pick = (list) => list[Math.floor(next() * list.length)];
  const shuffle = (list) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const weighted = (rows) => { // [[权重, 值]]
    let k = next() * rows.reduce((t, x) => t + x[0], 0);
    for (const [w, v] of rows) { k -= w; if (k < 0) return v; }
    return rows[rows.length - 1][1];
  };
  return { next, int, chance, pick, shuffle, weighted };
}

/* ---------- 随机比分 ---------- */
// 一盘：赢家视角 [赢, 输]，3:3（6:6）的有时按「3:3 + 小分」录，云端要记成 4:3（7:6）。返回 { raw, clean }，w 是赢的一方
function genSet(r, rule, w) {
  const sg = rule.setGames, T0 = sg === 4 ? 3 : 6;
  const [x, y] = r.pick(sg === 4 ? [[4, 0], [4, 1], [4, 2], [4, 3], [4, 3]] : [[6, 0], [6, 1], [6, 2], [6, 3], [6, 4], [7, 5], [7, 6], [7, 6]]);
  const o = w === 'a' ? 'b' : 'a', clean = { [w]: x, [o]: y }, raw = Object.assign({}, clean);
  if (y === T0) {
    const l = rule.noAd ? r.int(0, 6) : r.chance(0.6) ? r.int(0, 5) : r.int(6, 12);
    const tb = [rule.noAd ? 7 : Math.max(7, l + 2), l];
    [clean, raw].forEach((s) => { s[w === 'a' ? 'tbA' : 'tbB'] = tb[0]; s[w === 'a' ? 'tbB' : 'tbA'] = tb[1]; });
    if (r.chance(0.3)) raw[w] = T0;
  }
  return { raw, clean };
}
function genScore(r, rule, winner) {
  const w = winner || r.pick(['a', 'b']), o = w === 'a' ? 'b' : 'a';
  const order = rule.bestOf === 3 ? r.pick([[w, w], [w, o, w], [o, w, w]]) : [w];
  const list = order.map((x) => genSet(r, rule, x));
  return { winner: w, sets: list.map((x) => x.raw), clean: list.map((x) => x.clean) };
}
// 中途退赛：没打完的一盘停在半路，三盘两胜还可能是盘间退赛（最后一盘是打完的）
function genRetired(r, rule) {
  const done = rule.bestOf === 3 ? r.pick([[], [], ['a'], ['b'], ['a', 'b'], ['b', 'a']]) : [];
  const sets = done.map((w) => genSet(r, rule, w).clean);
  if (!sets.length || r.chance(0.6)) {
    const top = rule.setGames === 4 ? 3 : 6;
    let a, b;
    do { a = r.int(0, top); b = r.int(0, top); } while (!(a + b) || (top === 6 && Math.max(a, b) === 6 && Math.abs(a - b) > 1));
    sets.push({ a, b });
  }
  return sets;
}

// 规则的另一份独立写法（不用 E.gamesOf）：弃权打满，中途退赛的一方保留已打局数、对手补到赢下比赛
function ownGames(x, rule) {
  const N = rule.setGames, need = rule.bestOf === 3 ? 2 : 1, w = x.winner, o = w === 'a' ? 'b' : 'a';
  const g = { a: 0, b: 0 };
  let won = 0;
  (x.sets || []).forEach((s) => {
    g.a += s.a; g.b += s.b;
    const hi = Math.max(s.a, s.b), lo = Math.min(s.a, s.b);
    const over = N === 4 ? hi === 4 : (hi === 6 && lo <= 4) || hi === 7;
    if (over) { if (s[w] > s[o]) won++; return; }
    assert.strictEqual(x.outcome, 'retired', '只有中途退赛会有没打完的盘');
    g[w] += (N === 4 ? 4 : s[o] >= 5 ? 7 : 6) - s[w];
    won++;
  });
  if (x.outcome !== 'normal') g[w] += Math.max(0, need - won) * N;
  return [g.a, g.b];
}

/* ---------- 随机赛制 ---------- */
// 种子对这张表取余，保证默认那几十轮每种形式都跑到；其余设置在这一轮里随机
const PLANS = [
  { mode: 'bracket', type: 'single' },
  { mode: 'groups', type: 'single' },
  { mode: 'groups_ko', type: 'single' },
  { mode: 'redblue', kind: 'mixed' },
  { mode: 'groups_ko', type: 'team' },
  { mode: 'groups_ko', type: 'double' },
  { mode: 'groups_ko', type: 'single', cup: true },
  { mode: 'bracket', type: 'team' },
  { mode: 'groups', type: 'single', oneGroup: true },
  { mode: 'bracket', type: 'double', pairing: 'random' },
  { mode: 'groups_ko', type: 'single', advance: 1, fill: true },
  { mode: 'groups_ko', type: 'double', pairing: 'random', category: 'mixed' },
  { mode: 'bracket', type: 'double', cup: true },
  { mode: 'redblue', kind: 'double' },
  { mode: 'groups', type: 'team' },
  { mode: 'groups', type: 'double', cup: true, floorOnly: true },
  { mode: 'groups_ko', type: 'single', advance: 2, fill: true },
];
const genRule = (r) => ({ setGames: r.pick([4, 4, 6]), noAd: r.chance(0.6), bestOf: r.pick([1, 1, 3]) });

const DAY0 = '2026-12-20'; // 活动日期；「今天」从第二天开始走，积分能结算
const NOW0 = Date.UTC(2026, 11, 21, 2, 0, 0);
const ADMINS = 'admin,boss'; // admin 建活动（发起人），boss 是另一位管理员
const NAMES = '阿宝 小林 Coco 大卫 Ella 飞飞 Gina 海明 Ivy 健一 Kiki 老李 Mona 南南 Owen 芃芃 秋子 Rex 珊珊 Tom 小优 Vera 文文 Xena 阳阳 子墨'.split(' ');

const SHARED = createEnv(); // 只加载一次云函数，每一轮把数据清空重来
SHARED.load();

class World {
  constructor(seed) {
    this.seed = seed;
    this.r = rng(seed);
    this.trail = [];
    this.errors = [];
    this.stat = {};
    this.now = NOW0;
    const env = this.env = SHARED;
    Object.assign(env, { store: {}, clock: 1000, textChecks: [], mediaChecks: [] });
    const { r } = this;
    this.people = NAMES.map((name, i) => ({ uid: 'u' + i, name, gender: i % 2 ? 'f' : 'm', level: r.pick(E.LEVELS.concat([null, 3, 3.5])), shown: r.chance(0.7) }));
    this.people[3].name = 'J.R'; this.people[8].name = '$Kim'; // 老昵称：不能直接当数据库字段名
    env.members([['admin', '管理员'], ['boss', '管理员二'], ['other', '路人']].concat(this.people.map((p) => [p.uid, p.name])));
    this.people.forEach((p) => Object.assign(env.coll('players')['p_' + p.uid], { gender: p.gender, shown: p.shown }, p.level === null ? {} : { level: p.level }));
    this.who = {}; this.people.forEach((p) => { this.who[p.uid] = p; });
  }
  coll(n) { return this.env.coll(n); }
  rows(n, f) { return Object.values(this.coll(n)).filter(f || (() => true)); }
  // 除申请 / 留档外的全部数据：操作没成功时应该一点没变
  core() { return JSON.stringify(['draws', 'signups', 'matches', 'confirms', 'verified', 'lineups', 'cup_stops', 'players'].map((n) => this.coll(n))); }
  // 云函数里非业务拒绝的错误都会 console.error，一条都不该有
  fail(msg) { throw new assert.AssertionError({ message: msg }); }

  async call(uid, action, data, label) {
    this.now += 1000 * this.r.int(1, 12);
    const before = this.core();
    const res = await this.env.call(uid, action, data);
    const bad = !res.ok || res.needConfirm || res.needReason;
    if (action !== 'drawDetail' && action !== 'dataset' && action !== 'cupList' && action !== 'matchState') {
      this.trail.push(`${this.trail.length + 1}. ${uid} ${label || action} ${JSON.stringify(data).slice(0, 360)} → ${res.ok ? (bad ? '要确认影响' : '成功') : '拒绝：' + res.error}`);
      this.stat[action + (bad ? ':no' : '')] = (this.stat[action + (bad ? ':no' : '')] || 0) + 1;
    }
    if (this.errors.length) this.fail(`${action} 时云函数报错：${this.errors.join('\n')}`);
    if (!res.ok) {
      assert.ok(typeof res.error === 'string' && res.error, '拒绝要有提示');
      assert.ok(!/服务器出错|未知操作/.test(res.error), `${action}：${res.error}`);
    }
    if (bad && this.core() !== before) this.fail(`${action} 没有成功，却改了数据`);
    return res;
  }
  async must(uid, action, data, label) {
    const res = await this.call(uid, action, data, label);
    assert.ok(res.ok && !res.needConfirm && !res.needReason, `${action} 应该成功：${JSON.stringify(res)}`);
    return res;
  }
  // 会推翻后续场次的先看影响，再带原因确认（一定概率到此为止，不改）
  async confirmable(uid, action, data, reason, always) {
    const res = await this.call(uid, action, data);
    if (!res.ok || (!res.needConfirm && !res.needReason)) return res;
    this.stat.impact = (this.stat.impact || 0) + 1;
    if (!always && this.r.chance(0.25)) return res;
    return this.must(uid, action, Object.assign({}, data, { reason, confirmImpact: true }), action + '（确认影响）');
  }

  /* ---------- 小程序端看到的数据 ---------- */
  async dataset() {
    const ds = await this.call('other', 'dataset', { chunked: true });
    assert.ok(ds.ok && ds.parts === 1, '这点数据一段就能下发');
    const byUid = {};
    const players = ds.players.map((p) => {
      const x = { uid: p._openid, name: p.name, gender: p.gender || '', self: true, level: typeof p.level === 'number' ? p.level : null, formerNames: p.formerNames || [], photo: '', shown: p.shown === true };
      if (typeof p.startLevel === 'number') x.startLevel = p.startLevel;
      byUid[x.uid] = x;
      return x;
    });
    return { hash: ds.hash, raw: ds.matches, players, profiles: byUid };
  }
  // 一份战绩算出来的全部统计（转成文字好比较）
  statsOf(raw, ds, uids) {
    const ms = ID.normalizeMatches(E.dedupe(raw), ds.players);
    const rt = R.computeRatings(ms, R.startLevelsFrom(ds.players));
    const out = { ordered: R.ordered(ms).map((m) => m._id), ratings: rt };
    ['all', 'single', 'double'].forEach((t) => { out['boards_' + t] = S.boards(ms, rt, t, DAY0.slice(0, 7)); out['tally_' + t] = S.tally(ms, t); });
    out.pairs = S.pairRank(ms, 1).sort((x, y) => (x.key < y.key ? -1 : 1));
    uids.forEach((u) => {
      const p = ds.profiles[u];
      out['career_' + u] = CA.career(ms, u, p.name, (rt.players[u] || {}).history || [], rt.pre);
      out['view_' + u] = PV.playerView(ds.profiles, ds.players, ms, u);
    });
    return out;
  }
  same(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b) && OF.canon(a) !== OF.canon(b)) assert.deepStrictEqual(a, b, what); }
  // 打乱比赛记录的顺序，统计结果必须一样
  async checkStats() {
    const { r } = this, ds = await this.dataset();
    if (!ds.raw.length) return;
    const uids = r.shuffle(Object.keys(ds.profiles).filter((u) => ds.raw.some((m) => m.aIds.concat(m.bIds).includes(u)))).slice(0, 2);
    const base = this.statsOf(ds.raw, ds, uids);
    const got = this.statsOf(r.chance(0.5) ? ds.raw.slice().reverse() : r.shuffle(ds.raw), ds, uids);
    Object.keys(base).forEach((k) => this.same(got[k], base[k], `比赛记录换了顺序，${k} 就不一样`));
    this.stat.stats = (this.stat.stats || 0) + 1;
  }
}

/* ---------- 一个活动 ---------- */
class Game {
  constructor(w, plan, date) { this.w = w; this.r = w.r; this.plan = plan; this.date = date; this.id = ''; this.tiers = {}; }
  get d() { return Object.assign({}, this.w.coll('draws')[this.id]); } // 复制一份：操作之后还要拿它当「操作前」比
  get ms() { return this.w.rows('matches', (m) => m.drawId === this.id); }
  get signups() { return this.w.rows('signups', (s) => s.drawId === this.id).sort((x, y) => x.createdAt - y.createdAt); }
  get uidOf() { return ID.drawUids(this.d, this.signups); }
  get items() { return E.scheduleOf(this.d, this.ms); }
  call(uid, action, data, label) { return this.w.call(uid, action, Object.assign({ drawId: this.id }, data), label); }
  must(uid, action, data, label) { return this.w.must(uid, action, Object.assign({ drawId: this.id }, data), label); }
  uidsOf(names) { const map = this.uidOf; return names.map((n) => map[n]).filter(Boolean); }
  rec(f) { return this.w.coll('matches')[f.recordId]; }
  levelOf(uid) { return (this.w.who[uid] || {}).level || 2.5; }

  /* ---------- 建活动、报名 ---------- */
  settings() {
    const { r, plan } = this, unit = plan.type === 'team' ? 3 : plan.type === 'double' ? 2 : 1;
    const max = Math.floor((plan.category ? 26 : 25) / unit);
    this.unit = unit;
    const s = { mode: plan.mode, type: plan.type, rules: { group: genRule(r), ko: genRule(r), rounds: {} } };
    if (plan.pairing) s.pairing = plan.pairing;
    if (plan.category) s.category = plan.category;
    else if (plan.mode !== 'redblue' && plan.type !== 'team' && r.chance(0.15)) s.category = r.pick(plan.type === 'double' ? ['mixed', 'm'] : ['m', 'f']);
    ['2', '4', '8'].forEach((k) => { if (r.chance(0.3)) s.rules.rounds[k] = genRule(r); });
    // units：打算有几个参加者（单打按人、双打和遭遇赛按队）
    const room = s.category === 'm' || s.category === 'f' ? Math.floor(13 / unit) : max;
    if (plan.mode === 'redblue') { this.units = r.pick([4, 5, 6, 7, 8, 9]); if (r.chance(0.5)) s.limit = Math.max(4, this.units - r.int(0, 2)); } else if (plan.mode === 'bracket') {
      s.size = r.pick(plan.type === 'team' ? [4, 8] : [4, 8, 8, 12, 16]);
      this.units = r.int(2, Math.min(room, s.size + 2));
    } else {
      s.groupCount = plan.oneGroup ? 1 : r.int(1, Math.min(4, Math.floor(room / 2)));
      if (plan.mode === 'groups_ko') { s.advance = plan.advance || r.pick([1, 2]); if (plan.fill) s.groupCount = Math.min(3, Math.floor(room / 2)); s.fillByes = !!plan.fill || r.chance(0.4); }
      this.units = r.int(s.groupCount * 2, Math.min(room, s.groupCount * 4 + 1));
      if (r.chance(0.4)) s.limit = Math.max(s.groupCount * 2, this.units - r.int(0, 1));
    }
    return s;
  }
  async create() {
    const { r, plan, w } = this;
    const s = this.settings();
    if (plan.cup) s.cup = { kind: r.pick(['weekly', 'quarterly', 'yearFinal']), pointGroup: r.pick(['open', '3.0', '3.5']), floorOnly: !!plan.floorOnly || r.chance(0.2) };
    const info = { title: r.pick(['周末赛', '12月20日 内部赛']), date: this.date, startTime: r.pick(['', '09:00', '14:00']), venue: r.pick(['', '3 号场']), level: r.pick([null, { min: 2.5, max: 3.5 }]) };
    assert.strictEqual((await w.call('other', 'createDraw', { draw: Object.assign({}, s, info) })).ok, false, '只有管理员能建活动');
    this.id = (await w.must('admin', 'createDraw', { draw: Object.assign({}, s, info) })).id;
    this.check();
    await this.signupPhase();
    await this.generate();
  }
  pool() { // 还没报名、性别对得上的人
    const { category } = this.d, taken = new Set(this.signups.flatMap((s) => [s._openid, s.partnerId]));
    return this.r.shuffle(this.w.people.filter((p) => !taken.has(p.uid) && (!category || category === 'mixed' || p.gender === category)));
  }
  async addOne() {
    const { r } = this, free = this.pool(), d = this.d;
    if (!free.length) return false;
    const me = free[0];
    let partnerId = '';
    if (d.type === 'double' && !E.soloSignup(d) && r.chance(0.7)) {
      const p = free.slice(1).find((x) => d.category !== 'mixed' || x.gender !== me.gender);
      if (p) partnerId = p.uid;
    }
    const res = await (r.chance(0.7) ? this.must(me.uid, 'signUp', { partnerId }) : this.must('boss', 'adminAddSignup', { playerId: me.uid, partnerId }));
    this.check();
    // 候补：按报名先后占名额，放不下的那条起后面都是候补（这里另写一遍，不用 E.waitingOf）
    const cap = (d.mode === 'bracket' ? d.size : d.limit || 0) * (E.isTeam(d) ? 3 : d.type === 'double' ? 2 : 1);
    let used = 0, full = false;
    this.signups.forEach((s) => {
      const n = s.partnerId ? 2 : 1;
      if (cap && (full || used + n > cap)) full = true; else used += n;
      if (s._openid === me.uid) assert.strictEqual(!!res.waiting, full, '报名时告诉的候补，和按先后排队算的不一样');
    });
    return true;
  }
  async signupPhase() {
    const { r } = this;
    const want = this.units * this.unit + r.int(0, 2);
    const count = () => this.signups.reduce((n, s) => n + (s.partnerId ? 2 : 1), 0);
    for (let i = 0; i < 60 && count() < want; i++) {
      if (!(await this.addOne())) break;
      if (r.chance(0.1)) {
        const s = r.pick(this.signups);
        if (s.partnerId) assert.strictEqual((await this.call(s.partnerId, 'cancelSignup', {})).ok, false, '搭档帮报的要让搭档取消');
        await this.must(s._openid, 'cancelSignup', {});
      } else if (r.chance(0.06)) await this.must('boss', 'adminRemoveSignup', { signupIds: r.shuffle(this.signups).slice(0, r.int(1, 2)).map((s) => s._id) });
      else if (r.chance(0.1)) await this.editSettings();
      else if (r.chance(0.06)) { // 报名中提前结束又恢复、删除又撤回
        await this.must('admin', 'closeDraw', { closed: true, reason: '天气原因' });
        assert.strictEqual((await this.call('other', 'signUp', {})).ok, false);
        await this.must('admin', 'closeDraw', { closed: false });
      } else if (r.chance(0.05)) { await this.must('boss', 'removeDraw', { reason: '创建错了' }); await this.must('admin', 'restoreDraw', {}); }
      if (E.isTeam(this.d) && this.signups.length && r.chance(0.3)) await this.tier(r.pick(this.signups)._openid, r.pick(['A', 'B', 'C', '']));
      this.check();
    }
  }
  async tier(uid, tier) { await this.must('admin', 'setPoolTier', { targetUid: uid, tier }); }
  // 报名中改规则：随机换形式、组数、签数、上限；不合规矩的要被拒绝，不能存进去
  async editSettings(fixed) {
    const { r } = this, d = this.d;
    const next = Object.assign({ mode: d.mode, type: d.type, size: d.size, groupCount: d.groupCount, advance: d.advance, limit: d.limit, fillByes: d.fillByes === true, rules: d.rules }, fixed || {
      rules: { group: genRule(r), ko: genRule(r), rounds: r.chance(0.5) ? { 2: genRule(r) } : {} },
    });
    if (!fixed && !E.isRedblue(d)) {
      if (r.chance(0.3)) { next.mode = r.pick(['bracket', 'groups', 'groups_ko']); }
      next.size = next.size || r.pick([8, 16]);
      next.groupCount = r.int(1, 4); next.advance = r.pick([1, 2]); next.fillByes = r.chance(0.5);
      next.limit = r.pick([undefined, r.int(2, 20)]);
    }
    const res = await this.call('boss', 'updateDrawSettings', { settings: next, settingsVersion: d.settingsVersion || 0 });
    if (fixed) assert.ok(res.ok, res.error);
    this.check();
  }

  /* ---------- 生成对阵（照创建页的做法拼提交的内容） ---------- */
  // 正选里能组成几个参加者就组几个
  makeUnits() {
    const { r } = this, d = this.d, wait = E.waitingOf(this.signups, E.capacityOf(d));
    const list = this.signups.filter((s) => !wait[s._id]);
    const uidOf = {}, teams = {}, ents = [];
    const add = (names) => { const e = E.teamLabel(names); teams[e] = names; ents.push(e); };
    const ppl = list.map((s) => { uidOf[s.name] = s._openid; if (s.partner) uidOf[s.partner] = s.partnerId; return { name: s.name, uid: s._openid, s }; });
    const gender = (n) => (this.w.who[uidOf[n]] || {}).gender;
    if (E.isRedblue(d)) return { ents: ppl.map((p) => p.name), uidOf };
    if (E.isTeam(d)) {
      const use = r.shuffle(ppl).slice(0, ppl.length - (ppl.length % 3));
      let people = use.map((p) => ({ name: p.name, tier: this.tierOf(p.uid) }));
      if (!E.teamPoolCheck(people).ok) { // 配不齐：管理员把人重新分档
        const tiers = [].concat(...Array.from({ length: use.length / 3 }, () => r.pick([['A', 'B', 'C'], ['B', 'B', 'C'], ['B', 'B', 'B']])));
        people = r.shuffle(use).map((p, i) => ({ name: p.name, tier: tiers[i] }));
      }
      const poolTiers = {};
      people.forEach((p) => { poolTiers[uidOf[p.name]] = p.tier; });
      const tierBy = {}; people.forEach((p) => { tierBy[p.name] = p.tier; });
      if (people.length) E.tierTeamsABC(people, D.shuffle).forEach((t) => { assert.ok(E.TEAM_COMBOS.includes(t.map((n) => tierBy[n]).sort().join('+'))); add(t); });
      return { ents, uidOf, teams, poolTiers };
    }
    if (d.type !== 'double') return { ents: ppl.map((p) => p.name), uidOf };
    if (E.isRandomPair(d)) {
      const tiered = ppl.map((p) => ({ name: p.name, tier: E.tierOf(this.levelOf(p.uid)) }));
      if (d.category === 'mixed') {
        const men = tiered.filter((p) => gender(p.name) === 'm'), women = tiered.filter((p) => gender(p.name) === 'f'), n = Math.min(men.length, women.length);
        E.mixedPairs(men.slice(0, n), women.slice(0, n), D.shuffle).forEach(add);
      } else E.tierTeams(tiered.slice(0, tiered.length - (tiered.length % 2)), 2, D.shuffle).forEach(add);
      return { ents, uidOf, teams };
    }
    ppl.filter((p) => p.s.partner).forEach((p) => add([p.name, p.s.partner]));
    const solo = r.shuffle(ppl.filter((p) => !p.s.partner).map((p) => p.name));
    while (solo.length > 1) {
      const a = solo.shift(), i = solo.findIndex((b) => d.category !== 'mixed' || gender(a) !== gender(b));
      if (i >= 0) add([a, solo.splice(i, 1)[0]]);
    }
    return { ents, uidOf, teams };
  }
  tierOf(uid) { return (this.d.poolTiers || {})[uid] || E.poolTierOf(this.levelOf(uid)); }
  payload(u, over) {
    const { r } = this, d = Object.assign(this.d, over);
    const ver = { settingsVersion: d.settingsVersion || 0, rosterVersion: d.rosterVersion || 0, drawVersion: d.drawVersion || 0 };
    if (E.isRedblue(d)) {
      const people = u.ents.map((n) => ({ name: n, level: this.levelOf(u.uidOf[n]), g: (this.w.who[u.uidOf[n]] || {}).gender || '' }));
      const sides = E.splitSides(people, r.pick(['level', 'random']));
      assert.strictEqual(E.sidesError(u.ents, sides), '', '分队结果不合规矩');
      const bouts = E.autoBouts(sides, r.chance(0.3) ? r.pick(['single', 'mixed', 'double']) : this.plan.kind, (n) => this.levelOf(u.uidOf[n]), r.pick([1, 2, 2, 3]));
      return Object.assign(ver, { entrants: u.ents, sides, bouts, uidOf: u.uidOf, boutSeq: d.boutSeq || 0 });
    }
    const base = Object.assign(ver, { entrants: u.ents, teams: u.teams || {}, uidOf: u.uidOf }, u.poolTiers ? { poolTiers: u.poolTiers } : {});
    const cap = D.maxSeeds(d.mode === 'bracket' ? 'bracket' : 'groups', d.mode === 'bracket' ? d.size : d.groupCount, u.ents.length);
    base.seeds = r.shuffle(u.ents).slice(0, r.int(0, cap));
    if (d.mode === 'bracket') base.lines = D.makeBracket(u.ents, base.seeds, d.size); else base.groups = D.makeGroups(u.ents, base.seeds, d.groupCount);
    return base;
  }
  async generate() {
    const { r } = this;
    const min = E.isRedblue(this.d) ? 4 : 2;
    for (let i = 0; i < 80 && this.makeUnits().ents.length < min; i++) {
      const cap = E.capacityOf(this.d);
      if (cap && cap <= min * this.unit * 2) await this.editSettings({ size: 8, limit: undefined, groupCount: 1 });
      if (!(await this.addOne())) this.w.fail('凑不够人');
    }
    let u = this.makeUnits();
    if (E.hasGroups(this.d) && u.ents.length < this.d.groupCount * 2) { await this.editSettings({ groupCount: Math.floor(u.ents.length / 2), limit: undefined }); u = this.makeUnits(); }
    if (this.plan.type === 'single' && !this.plan.cup && this.d.mode !== 'bracket' && r.chance(0.12)) u.ents.push('临时来的'); // 没有账号的人（管理员手动加的老数据）
    const draw = this.payload(u);
    if (r.chance(0.2)) assert.strictEqual((await this.call('admin', 'generateDraw', { draw: Object.assign({}, draw, { rosterVersion: draw.rosterVersion + 1 }) })).ok, false, '名单变过的不能提交');
    await this.must('admin', 'generateDraw', { draw, manual: r.chance(0.3) });
    this.check();
  }
  // 还没开打：换个分法重新来
  async regroup() {
    const { r } = this, d = this.d;
    if (d.endedAt || this.ms.length || (d.withdrawals || []).length || this.w.coll('cup_stops')[this.cupKey]) return;
    const u = r.chance(0.5) || (E.isTeam(d) && !d.poolTiers) ? this.makeUnits() : { ents: d.entrants, uidOf: E.publicDraw(d).uidOf, teams: E.publicDraw(d).teams, poolTiers: d.poolTiers };
    if (u.ents.length < (E.isRedblue(d) ? 4 : 2)) return;
    const over = {};
    if (E.hasGroups(d)) {
      over.groupCount = r.int(1, Math.min(4, Math.floor(u.ents.length / 2)));
      if (d.mode === 'groups_ko') { over.advance = r.pick([1, 2]); over.fillByes = r.chance(0.5); }
    } else if (d.mode === 'bracket') over.size = r.pick([4, 8, 16].filter((n) => n >= u.ents.length));
    const p = Object.assign(this.payload(u, over), over);
    if (E.isRedblue(d) && r.chance(0.5)) E.boutsOf(d).slice(0, p.bouts.length).forEach((x, i) => { p.bouts[i] = Object.assign({ key: x.key }, p.bouts[i]); }); // 沿用原来的场次编号
    await this.must('admin', 'generateDraw', { draw: p, manual: true }, '调整对阵');
    const now = this.d;
    assert.ok(!now.lineups, '重新分组后不留旧阵容');
    if (E.hasGroups(now)) assert.strictEqual(now.groups.length, over.groupCount);
    this.stat('regroup');
  }
  stat(k) { this.w.stat[k] = (this.w.stat[k] || 0) + 1; }

  /* ---------- 每一步之后都要成立的事 ---------- */
  check() {
    const { w } = this, d = this.d, mine = this.ms, items = E.scheduleOf(d, mine);
    // 库里：一场最多一条记录；没有对不上的确认 / 快照；没有卡住的申请
    const all = w.coll('matches'), seen = {};
    w.rows('matches').forEach((m) => { const k = m.drawId + '#' + m.drawKey; assert.ok(!seen[k], `同一场有两条记录：${m.drawKey}`); seen[k] = 1; });
    w.rows('verified', (v) => v._id !== OF.META_ID).forEach((v) => assert.ok(all[v._id], `快照对应的比赛已经不在了：${v._id}`));
    w.rows('confirms').forEach((c) => assert.ok(all[c.matchId], `确认对应的比赛已经不在了：${c.matchId}`));
    w.rows('requests').forEach((q) => {
      assert.notStrictEqual(q.status, 'processing', `申请卡在处理中：${q._id}`);
      if (q.status !== 'pending') return;
      const qd = w.coll('draws')[q.drawId];
      assert.ok(qd && !qd.deleted, '已删除的活动还留着待处理的申请');
      if (q.type === 'score') {
        const m = all[q.matchId];
        assert.ok(m, `改分申请的比赛已经不在了，没人能处理：${q.drawKey}`);
        assert.strictEqual(q.baseSig, sigOf(m), `改分申请对着的是旧比分：${q.drawKey}`);
        assert.strictEqual(m.outcome, 'normal', '弃权 / 退赛的场次还挂着改分申请');
      } else {
        assert.ok(!qd.endedAt && qd.status !== 'signup', '提前结束的活动还留着退赛申请');
        assert.ok(qd.entrants.includes(q.entrant), `退赛申请的参加者已经不在名单里：${q.entrant}`);
        assert.ok(!E.withdrawalsOf(qd)[q.entrant], `已经登记退赛，申请还挂着：${q.entrant}`);
      }
    });
    if (d.status === 'signup') { assert.strictEqual(items.length, 0); return; }

    // 每条比分都对应现在对阵表里的一场，双方一致（对手已经变了的下游比分必须清掉）
    const byKey = {};
    items.forEach((x) => { assert.ok(!byKey[x.key], '场次重复：' + x.key); byKey[x.key] = x; });
    mine.forEach((m) => {
      const x = byKey[m.drawKey];
      assert.ok(x, `有比分、对阵表里却没有这一场：${m.drawKey}`);
      assert.strictEqual(x.recordId, m._id, `${m.drawKey} 的对手已经变了，旧比分（${m.ea} vs ${m.eb}）没有清掉，现在是 ${x.a} vs ${x.b}`);
      assert.deepStrictEqual([m.a, m.b], m.ea === x.a ? [x.aMembers, x.bMembers] : [x.bMembers, x.aMembers]);
      if (m.outcome === 'normal') assert.ok(RULES.checkMatch(m.sets, x.rule.bestOf, x.rule).ok, '存进去的比分不合规则');
    });
    if (E.hasGroups(d)) this.checkGroups(d, mine);
    if (E.isTeam(d)) this.checkTeam(d, mine);
    if (E.isRedblue(d)) this.checkRedblue(d, mine);
    if (E.hasKo(d)) {
      const v = d.mode === 'groups_ko' ? E.knockoutFor(d, mine) : E.bracketFor(d, mine);
      v.rounds.forEach((rd) => { const on = rd.matches.flatMap((m) => [m.a.name, m.b.name]).filter(Boolean); assert.strictEqual(new Set(on).size, on.length, `${rd.name} 里有人出现两次`); });
      const p = E.progressOf(d, mine);
      if (p.done === p.total && !v.rounds.every((rd) => rd.matches.every((m) => m.a.bye && m.b.bye))) assert.ok(p.champion, '全部打完了却没有冠军');
    }
    if (this.r.chance(0.3)) this.render(d, mine, items);
  }
  checkGroups(d, ms) {
    const groups = E.groupsFor(d, ms), wd = E.withdrawalsOf(d);
    const sum = (rows, k) => rows.reduce((t, x) => t + x[k], 0);
    groups.forEach((g) => {
      [['win', 'lose'], ['gameW', 'gameL']].concat(E.isTeam(d) ? [['dblWin', 'dblLose'], ['dblGameW', 'dblGameL']] : [['setW', 'setL']])
        .forEach(([x, y]) => assert.strictEqual(sum(g.table, x), sum(g.table, y), `${g.name}：${x} 和 ${y} 合计不相等`));
      const counted = g.fixtures.filter((f) => f.done && !f.void);
      if (!E.isTeam(d)) assert.strictEqual(sum(g.table, 'win'), counted.length, `${g.name} 胜场数和打完的场数对不上`);
      const ranks = g.table.filter((x) => !x.withdrawn).map((x) => x.rank);
      assert.deepStrictEqual(ranks, ranks.map((_, i) => i + 1));
      g.table.forEach((x) => {
        const gone = wd[x.name] && !wd[x.name].keepSeat;
        assert.strictEqual(!!x.withdrawn, !!gone);
        if (gone && wd[x.name].policy === 'void') assert.strictEqual(x.played, 0, `${x.name} 的成绩已取消，还算在积分榜里`);
      });
    });
    if (d.mode !== 'groups_ko') return;
    const { lines, complete, wild } = E.koLines(d, groups), adv = d.advance === 1 ? 1 : 2;
    const names = lines.filter((x) => x.name).map((x) => x.name);
    assert.strictEqual(new Set(names).size, names.length, '晋级名单里有人重复');
    names.forEach((n) => assert.ok(!wd[n] || wd[n].keepSeat, `小组赛退赛的 ${n} 还在晋级名单里`));
    groups.forEach((g) => {
      if (g.done !== g.fixtures.length || (adv === 1 && E.koFill(d) && !complete)) return;
      const top = g.table.filter((x) => !x.withdrawn).slice(0, adv).map((x) => x.name);
      assert.deepStrictEqual(g.members.map((m) => m.name).filter((n) => names.includes(n) && !wild.includes(n)).sort(), top.slice().sort(), `${g.name} 晋级的人不对`);
    });
    if (complete) {
      assert.ok(!lines.some((x) => x.tbd), '小组都打完了，淘汰赛还有占位');
      assert.strictEqual(wild.length, E.koFill(d), '补位人数不对');
    }
  }
  checkTeam(d, ms) {
    const idx = {}, by = (k) => ms.find((m) => m.drawKey === k);
    ms.forEach((m) => { idx[m.drawKey] = m; });
    E.tiesOf(d, ms).forEach((t) => {
      const lu = t.ready ? E.lineupOf(d, t.key, t.a, t.b) : null, s = by(t.key + 's'), b = by(t.key + 'd');
      if (!lu) { assert.ok(!s && !b, `${t.key} 阵容没公布却有比分`); assert.ok(!t.done); return; }
      const side = (m, k) => ({ winner: m.ea === E.teamLabel(lu[k][0]) ? m.winner : m.winner === 'a' ? 'b' : 'a', games: m.ea === E.teamLabel(lu[k][0]) ? ownGames(m, m) : ownGames(m, m).reverse() });
      assert.strictEqual(!!t.done, !!(s && b));
      if (!s || !b) return;
      const x = side(s, 's'), y = side(b, 'd'), g = [x.games[0] + y.games[0], x.games[1] + y.games[1]];
      const want = x.winner === y.winner ? x.winner : g[0] !== g[1] ? (g[0] > g[1] ? 'a' : 'b') : y.winner;
      assert.strictEqual(t.winner, want, `${t.key} 对抗胜负算错：单打 ${x.winner}、双打 ${y.winner}、局数 ${g.join(':')}`);
      assert.deepStrictEqual(t.tie.games, g);
    });
    // 已公布的阵容都对得上现在的对抗
    const ties = E.tiesOf(d, ms);
    Object.keys(d.lineups || {}).forEach((k) => { const t = ties.find((x) => x.key === k); assert.ok(t && t.ready && E.lineupOf(d, k, t.a, t.b), `${k} 换了对手，旧阵容还公布着`); });
  }
  checkRedblue(d, ms) {
    const v = E.redblueFor(d, ms), g = [0, 0], n = [0, 0];
    ms.forEach((m) => { const x = E.boutOf(d, m.drawKey); assert.ok(x, '场次已经删了，比分还在'); const y = ownGames(m, m); g[0] += y[0]; g[1] += y[1]; n[m.winner === 'a' ? 0 : 1]++; assert.strictEqual(m.ea, E.teamLabel(x.a)); });
    assert.deepStrictEqual([v.red.score, v.blue.score, v.red.games, v.blue.games, v.done], [n[0], n[1], g[0], g[1], ms.length], '红蓝比分和逐场加起来不一样');
    const sides = E.sidesOf(d);
    E.boutsOf(d).forEach((x) => assert.strictEqual(E.boutError(sides, x), ''));
    const diff = n[0] - n[1] || g[0] - g[1], over = ms.length > 0 && (ms.length === v.total || !!d.endedAt);
    assert.strictEqual(v.winner, !over ? '' : diff > 0 ? 'red' : diff < 0 ? 'blue' : 'draw');
  }
  // 页面、长图、冲突提示在任何中间状态都算得出来
  render(d, ms, items) {
    const { r } = this, pd = E.publicDraw(d);
    CP.courtPlan(pd, items, r.pick(['', this.date]), DAY0);
    const v = WV.withdrawView(pd, items, () => false);
    assert.strictEqual(v.rows.length, items.filter((x) => x.done && ['walkover', 'retired', 'void'].includes(x.outcome)).length);
    ['full', 'compact'].forEach((mode) => DP.buildModel(pd, ms, { mode, nameOf: r.chance(0.5) ? (n) => n : undefined }));
    CUP.fromDraw(d, ms, this.uidOf);
    if (items.length) SC.slotConflicts(pd, ms, this.uidOf, r.pick(items).key, { date: r.pick(['', this.date]), time: r.pick(['', '10:00', '10:20']), court: r.pick(['', '1 号场']) }, r.chance(0.7) ? { stepMins: 30, gapMins: 5, courtTypes: { '1 号场': 's' } } : undefined);
  }

  /* ---------- 随机动作 ---------- */
  players(f) { return this.uidsOf(f.aMembers.concat(f.bMembers)); }
  pickItem(test) { const l = this.items.filter(test); return l.length ? this.r.pick(l) : null; }
  async record() {
    const { r } = this, d = this.d, f = this.pickItem((x) => x.ready && !x.done);
    if (!f) return this.lineups();
    const s = genScore(r, f.rule), uid = r.chance(0.7) && this.players(f).length ? r.pick(this.players(f)) : r.pick(['admin', 'boss']);
    if (r.chance(0.05)) assert.strictEqual((await this.call('other', 'recordEventMatch', { key: f.key, sets: s.sets })).ok, false, '不是这场的人不能录分');
    if (r.chance(0.05)) assert.strictEqual((await this.call(uid, 'recordEventMatch', { key: f.key, sets: [{ a: f.rule.setGames, b: f.rule.setGames - 1 + (f.rule.setGames === 4 ? 1 : 0) }] })).ok, false, '不合规则的比分不能录');
    const args = Object.assign({ key: f.key, sets: s.sets, date: this.date }, r.chance(0.5) ? { drawVersion: d.drawVersion || 0, seen: null } : {});
    const res = await this.call(uid, 'recordEventMatch', args);
    if (d.endedAt) { assert.strictEqual(res.ok, false, '提前结束的活动不能录没打的场次'); return undefined; }
    assert.ok(res.ok && res.matchId, `双方都定了的场次应该能录：${JSON.stringify(res)}`);
    const m = this.w.coll('matches')[res.matchId];
    assert.deepStrictEqual([m.winner, m.sets, m.outcome], [s.winner, s.clean, 'normal']);
    return undefined;
  }
  async rerecord() { // 改已经录过的
    const { r } = this, f = this.pickItem((x) => x.recordId);
    if (!f) return;
    const m = this.rec(f), locked = (await this.w.call('other', 'matchState', { matchId: m._id })).confirmed;
    const uid = r.weighted([[4, m.recordedBy], [2, 'admin'], [2, (this.players(f).length && r.pick(this.players(f))) || 'boss'], [1, 'boss']]);
    const s = genScore(r, f.rule);
    const res = await this.w.confirmable(uid, 'recordEventMatch', { drawId: this.id, key: f.key, sets: s.sets }, '比分录错了');
    if (res.ok && !res.needConfirm) {
      if (locked) assert.strictEqual(uid, 'admin', '锁定的比分被直接改了');
      assert.deepStrictEqual(this.w.coll('matches')[m._id].sets, s.clean);
    }
  }
  async resolve() {
    const { r } = this, f = this.pickItem((x) => x.ready && (r.chance(0.8) ? !x.done : true));
    if (!f) return;
    const kind = r.pick(['walkover', 'retired']), loser = r.pick(['a', 'b']);
    const data = { drawId: this.id, key: f.key, kind, loser, reason: '受伤' };
    if (kind === 'retired') data.sets = genRetired(r, f.rule);
    assert.strictEqual((await this.w.call(r.pick(['boss', 'other']), 'resolveFixture', data)).ok, false, '只有发起人能判弃权');
    const res = await this.w.confirmable('admin', 'resolveFixture', data, '受伤');
    if (this.d.endedAt && !f.done) { assert.strictEqual(res.ok, false); return; }
    assert.ok(res.ok, res.error);
    if (!res.needConfirm) assert.strictEqual(this.w.coll('matches')[res.matchId].winner, loser === 'a' ? 'b' : 'a');
  }
  async confirm(on) {
    const f = on || this.pickItem((x) => x.recordId && x.outcome === 'normal');
    if (!f || !this.players(f).length) return;
    const uid = this.r.pick(this.players(f)), st = await this.w.call(uid, 'matchState', { matchId: f.recordId });
    const res = await this.w.call(uid, 'confirmResult', { matchId: f.recordId });
    assert.strictEqual(res.ok, st.canConfirm === true, `能不能确认，页面和云端说法不一：${res.error || ''}`);
    if (res.ok) assert.strictEqual(res.confirmed, true);
  }
  async askScore(on) {
    const { r } = this, f = on || this.pickItem((x) => x.recordId && x.outcome === 'normal');
    if (!f || !this.players(f).length) return;
    const uid = r.pick(this.players(f)), st = await this.w.call(uid, 'matchState', { matchId: f.recordId });
    const m = this.rec(f), s = genScore(r, f.rule);
    const res = await this.w.call(uid, 'requestScoreChange', { matchId: f.recordId, sets: s.sets, reason: '局数录错了' });
    const same = OF.canon(s.clean) === OF.canon(m.sets);
    assert.strictEqual(res.ok, st.canRequestChange === true && !same, `能不能申请改分，页面和云端说法不一：${res.error || ''}`);
  }
  pendings(type) { return this.w.rows('requests', (q) => q.drawId === this.id && q.type === type && q.status === 'pending'); }
  // 处理一条改分申请：总有人能处理掉（对方同意 / 拒绝、申请人撤回、发起人裁定）
  async answerScore(must) {
    const { r } = this, list = this.pendings('score');
    if (!list.length) return;
    const q = r.pick(list), m = this.w.coll('matches')[q.matchId], other = (q.requesterSide === 'a' ? m.bIds : m.aIds).filter(Boolean);
    const how = r.pick(['accept', 'reject', 'rule', 'ruleNo', 'cancel']);
    const done = () => assert.notStrictEqual(this.w.coll('requests')[q._id].status, 'pending');
    if (how === 'cancel') { await this.w.must(q.requesterId, 'cancelScoreChange', { requestId: q._id }); done(); return; }
    if ((how === 'accept' || how === 'reject') && other.length) {
      const res = await this.w.call(r.pick(other), 'respondScoreChange', { requestId: q._id, accept: how === 'accept', note: how === 'accept' ? '' : '新比分也不对' });
      if (res.ok) { done(); if (how === 'accept') assert.deepStrictEqual(this.w.coll('matches')[q.matchId].sets, q.to.sets); return; }
      assert.ok(how === 'accept' && /需由活动发起人处理/.test(res.error), `对方处理不了这条申请：${res.error}`);
      if (!must) return;
    }
    const yes = how !== 'ruleNo';
    const res = await this.w.confirmable('admin', 'ruleScoreChange', { requestId: q._id, accept: yes, reason: '核对后采用新比分' }, '核对后采用新比分', must);
    assert.ok(res.ok, `发起人裁定不了这条申请：${res.error}`);
    if (res.needConfirm) return;
    done();
    if (yes) assert.deepStrictEqual(this.w.coll('matches')[q.matchId].sets, q.to.sets);
  }
  async adminFix() {
    const { r } = this, f = this.pickItem((x) => x.recordId);
    if (!f) return;
    const s = genScore(r, f.rule), m = this.rec(f);
    const res = await this.w.confirmable('boss', 'adminFixScore', { matchId: f.recordId, sets: s.sets }, '比分录错了');
    if (m.outcome !== 'normal' || OF.canon(m.sets) === OF.canon(s.clean)) { assert.strictEqual(res.ok, false); return; }
    assert.ok(res.ok, res.error);
    if (res.needConfirm) return;
    assert.deepStrictEqual(this.rec(f).sets, s.clean);
    assert.strictEqual((await this.w.call('other', 'matchState', { matchId: f.recordId })).confirmed, true, '管理员更正后要锁定');
  }
  async revoke() {
    const { r } = this, f = this.pickItem((x) => x.recordId);
    if (!f) return;
    const m = this.rec(f), uid = r.pick(['admin', 'boss', m.recordedBy]);
    const res = await this.w.confirmable(uid, 'revokeMatch', { matchId: m._id }, '比赛没有打');
    if (uid === 'admin' || uid === 'boss') assert.ok(res.ok, res.error);
    if (res.ok && !res.needConfirm && !res.needReason) assert.ok(!this.w.coll('matches')[m._id]);
  }
  // 专门推翻上游：后面的轮次已经录分、或遭遇赛淘汰赛阵容已经公布时，把前面一场改成对方赢（或撤销），一定确认影响
  async upset() {
    const { r } = this, d = this.d, on = this.items.filter((x) => x.recordId || (x.tie && x.tie.shown)).map((x) => x.key).filter((k) => /^k?\d/.test(k));
    if (!on.length || !E.hasKo(d)) return this.record();
    const rank = (k) => { const m = /^k?(\d+)-/.exec(k); return m ? 1 + Number(m[1]) : 0; };
    const top = Math.max(...on.map(rank)), f = this.pickItem((x) => x.recordId && x.outcome === 'normal' && rank(x.key) < top);
    if (!f) return this.record();
    // 受影响的那场先挂上快照（升级迁移的旧记录才有）、确认和待处理的改分申请，推翻时要一起清干净（check 里核对）
    const down = this.pickItem((x) => x.recordId && x.outcome === 'normal' && rank(x.key) > rank(f.key) && this.players(x).some((u) => this.players(f).includes(u)));
    if (down) { if (r.chance(0.4)) this.w.env.put('verified', { _id: down.recordId, snap: OF.snapOf(this.rec(down)), legacy: true }); await this.confirm(down); await this.askScore(down); this.stat('upsetBusy'); }
    const m = this.rec(f);
    const res = r.chance(0.6)
      ? await this.w.confirmable('boss', 'adminFixScore', { matchId: m._id, sets: genScore(r, f.rule, m.winner === 'a' ? 'b' : 'a').sets }, '比分录错了', true)
      : await this.w.confirmable('admin', 'revokeMatch', { matchId: m._id }, '比赛没有打', true);
    assert.ok(res.ok, res.error);
    return undefined;
  }
  async askWithdraw() {
    const { r } = this, d = this.d, uid = r.pick(this.uidsOf(d.entrants.flatMap((e) => E.membersOf(d, e))));
    if (uid) await this.call(uid, 'requestWithdraw', { reason: r.pick(['受伤', '临时有事']) });
  }
  async withdraw(must) {
    const { r } = this, d = this.d;
    if (E.isTeam(d) || E.isRedblue(d)) { assert.strictEqual((await this.call('admin', 'handleWithdraw', { entrant: d.entrants[0], approve: true, policy: 'void', reason: '受伤' })).ok, false); return; }
    const q = r.pick(this.pendings('withdraw')), wd = E.withdrawalsOf(d);
    const free = d.entrants.filter((e) => !wd[e]);
    if (!q && (must || !free.length || Object.keys(wd).length >= 3)) return;
    const entrant = q ? q.entrant : r.pick(free), policy = r.pick(['walkover', 'void']);
    if (q && r.chance(0.3)) { await this.must('admin', 'handleWithdraw', { requestId: q._id, approve: false, reason: '已经开赛，请打完' }); return; }
    const stage = E.withdrawStage(d, this.items, entrant), before = JSON.stringify(this.ms);
    const res = await this.w.confirmable('admin', 'handleWithdraw', Object.assign({ drawId: this.id, approve: true, policy, reason: '受伤' }, q && r.chance(0.7) ? { requestId: q._id } : { entrant }), '受伤', must);
    if (d.endedAt) { assert.strictEqual(res.ok, false); return; }
    assert.ok(res.ok, `登记退赛应该成功：${res.error}`);
    if (res.needConfirm) return;
    assert.strictEqual(res.stage, stage);
    this.stat('withdraw_' + stage);
    if (stage === 'ko') assert.strictEqual(JSON.stringify(this.ms), before, '进了淘汰赛再退赛，已录的比分不能动');
    else {
      const own = this.items.filter((x) => /^g/.test(x.key) && (x.a === entrant || x.b === entrant));
      assert.ok(own.every((x) => x.done), '小组赛退赛后，TA 的场次都要有结果');
      if (policy === 'void') assert.ok(own.every((x) => x.void && !x.recordId));
    }
  }
  async bout() {
    const { r } = this, d = this.d;
    if (!E.isRedblue(d)) return;
    const sides = E.sidesOf(d), n = r.pick([1, 2]), bout = { a: r.shuffle(sides.red).slice(0, n), b: r.shuffle(sides.blue).slice(0, n) };
    const list = E.boutsOf(d), x = r.pick(list), played = this.ms.some((m) => m.drawKey === x.key), how = r.pick(['add', 'edit', 'remove']);
    const res = await this.call('boss', 'setBout', how === 'add' ? { bout } : how === 'edit' ? { key: x.key, bout } : { key: x.key, remove: true });
    const okay = !d.endedAt && (how === 'add' ? list.length < E.BOUT_MAX : !played && (how === 'edit' || list.length > 1));
    assert.strictEqual(res.ok, okay, `setBout ${how}：${res.error || ''}`);
    if (!res.ok) return;
    if (how === 'add') assert.ok(!list.some((y) => y.key === res.key), '场次编号重复用了');
    if (how === 'remove') assert.ok(!(this.d.slots || {})[x.key]);
  }
  // 遭遇赛：交阵容、统一公布
  async lineups(all) {
    const { r } = this, d = this.d;
    if (!E.isTeam(d) || d.endedAt) return;
    const lineDocs = () => this.w.rows('lineups', (x) => x.drawId === this.id);
    const submit = async (key, team) => {
      const uid = r.pick(this.uidsOf(E.membersOf(d, team)));
      return this.call(uid, 'submitLineup', { key, single: r.pick(E.membersOf(d, team)) });
    };
    if (E.hasGroups(d)) {
      for (const g of d.groups) for (const m of g.members) {
        const has = lineDocs().some((x) => x.key === 'group' && x.team === m.name && (x.groupVersion || 0) === (d.groupVersion || 0));
        if (!all && !r.chance(has ? 0.1 : 0.7)) continue;
        assert.strictEqual((await submit('group', m.name)).ok, !has, '小组赛方案交了就锁定，没交的要能交');
      }
    }
    for (const t of E.tiesOf(d, this.ms)) {
      if (E.isGroupTieKey(t.key) || !t.ready) continue;
      const shown = !!E.lineupOf(d, t.key, t.a, t.b);
      for (const team of [t.a, t.b]) {
        if (shown ? !r.chance(0.05) : !all && !r.chance(0.7)) continue;
        assert.strictEqual((await submit(t.key, team)).ok, !shown, '淘汰赛公布前能交能改，公布后锁定');
      }
    }
    const before = Object.keys(d.lineups || {}).length;
    const res = await this.call(r.pick(['admin', 'boss']), 'revealLineups', {});
    if (res.ok) assert.strictEqual(Object.keys(this.d.lineups).length, before + res.revealed);
    if (all) {
      const st = await this.call('admin', 'drawDetail', {});
      E.tiesOf(this.d, this.ms).forEach((t) => { if (t.ready && !E.lineupOf(this.d, t.key, t.a, t.b)) this.w.fail(`${t.key} 两队都交了却公布不了：${res.error || ''} ${JSON.stringify(st.lineup.sent)}`); });
    }
  }
  /* ---------- 排场 ---------- */
  async autoSlot() {
    const { r } = this, d = this.d, pd = E.publicDraw(d), ms = this.ms, uidOf = this.uidOf;
    if (d.endedAt) return;
    const courts = r.shuffle(AS.COURT_OPTS.slice(0, 8)).slice(0, r.int(1, 6)), zones = AS.zonesOf(pd, ms), courtTypes = {};
    if (E.isTeam(d) || E.isRedblue(d)) courts.forEach((c) => { if (r.chance(0.35)) courtTypes[c] = r.pick(['s', 'd']); });
    const o = {
      date: r.chance(0.8) ? d.date : r.pick(['2026-12-19', '2026-12-21']), startTime: r.pick(['08:00', '09:00', '13:30', '19:00', '22:00']), stepMins: r.pick(AS.STEP_OPTS), gapMins: r.pick(AS.GAP_OPTS),
      courts, courtTypes, strictNoBackToBack: r.chance(0.65), layout: r.pick(['mix', 'zone']), overwrite: r.chance(0.4),
    };
    o.zoneCourts = AS.splitCourts(pd, zones, courts, courtTypes);
    if (r.chance(0.3)) zones.forEach((z) => { o.zoneCourts[z.id] = r.shuffle(courts).slice(0, r.int(1, courts.length)); });
    const res = AS.autoSchedule(pd, ms, uidOf, o);
    this.w.trail.push(`   （一键排场 ${JSON.stringify(Object.assign({}, o, { zoneCourts: undefined }))} → 排了 ${res.count} 场）`);
    this.checkSlots(pd, ms, uidOf, o, res);
    if (!res.count) return;
    const slots = Object.assign({}, res.clearSlots, res.slots);
    await this.must('admin', 'setFixtureSlot', { slots, cfg: { stepMins: o.stepMins, gapMins: o.gapMins, courtTypes, strictNoBackToBack: o.strictNoBackToBack }, drawVersion: d.drawVersion || 0 });
    Object.keys(slots).forEach((k) => assert.deepStrictEqual((this.d.slots || {})[k], slots[k] || undefined));
    this.stat('autoSlot');
  }
  // 另写一遍排场的硬规矩，核对新排出来的每一场
  checkSlots(d, ms, uidOf, o, res) {
    const wave = o.stepMins + o.gapMins, all = E.scheduleOf(d, ms), added = res.slots;
    const rank = (x) => { const m = /^k?(\d+)-/.exec(x.key); return m && !E.isRedblue(d) ? 1 + Number(m[1]) : 0; };
    const people = (x) => {
      const t = x.tie && !x.tie.shown ? [x.tie.tbdA ? '' : x.tie.a, x.tie.tbdB ? '' : x.tie.b].filter(Boolean).flatMap((e) => E.membersOf(d, e)) : x.aMembers.concat(x.bMembers);
      return t.map((n) => uidOf[n] || 'n:' + n);
    };
    const rows = all.map((x) => {
      const old = x.slot || {}, mine = added[x.key];
      if (mine) { assert.ok(!x.done, '打完的场次不再排'); assert.ok(!(old.time && !o.overwrite) || (mine.time === old.time && !old.court), `${x.key} 手动填的时间被改了`); }
      const s = mine || (x.key in res.clearSlots ? {} : old);
      return { x, s, day: s.date || (s.time ? d.date : ''), at: AS.toMins(s.time), fresh: !!mine && !(old.time && !o.overwrite), ps: people(x), rank: rank(x), pin: !o.overwrite && !!old.court };
    });
    assert.strictEqual(Object.keys(added).length, res.count);
    rows.filter((y) => y.fresh).forEach((y) => {
      assert.strictEqual(y.day, o.date || d.date, `${y.x.key} 没排在选的那天`);
      assert.ok(y.at >= AS.toMins(o.startTime), '排在开打时间之前');
      if (!y.pin) {
        assert.ok(o.courts.includes(y.s.court), '用了没选的场地');
        const ct = o.courtTypes[y.s.court]; assert.ok(!ct || ct === AS.matchTypeOf(d, y.x), `${y.x.key} 排到了类型不对的场地`);
      }
      rows.forEach((z) => {
        if (z === y || (!z.day && !z.x.done)) return;
        const both = `${y.x.key}（${y.day} ${y.s.time} ${y.s.court}）和 ${z.x.key}（${z.day} ${z.s.time} ${z.s.court}）`;
        if (!z.x.done && z.day !== y.day) { assert.ok(z.rank === y.rank || (z.rank < y.rank) === (z.day < y.day), `${both} 跨天轮次倒了`); return; }
        if (z.day !== y.day || z.at < 0 || (z.x.done && ['walkover', 'void'].includes(z.x.outcome))) return;
        const gap = Math.abs(y.at - z.at), tie = y.x.tie && z.x.tie && y.x.tie.key === z.x.tie.key;
        assert.ok(!(gap < wave && y.s.court === z.s.court), `${both} 同一片场地撞场`);
        const meet = !tie && y.ps.some((p) => z.ps.includes(p));
        if (z.x.done && z.at > y.at) return; // 提前打完的不挡人
        assert.ok(!(meet && gap < wave), `${both} 同一个人撞场`);
        if (o.strictNoBackToBack) {
          assert.ok(!(meet && gap < 2 * wave), `${both} 同一个人连打`);
          if (!z.x.done) assert.ok(!(gap < 2 * wave && (AS.feedsInto(d, y.x, z.x) || AS.feedsInto(d, z.x, y.x))), `${both} 晋级的人会连打`);
        }
        if (!z.x.done && z.rank !== y.rank) assert.ok((z.rank < y.rank ? y.at - z.at : z.at - y.at) >= wave, `${both} 轮次倒了`);
      });
      rows.forEach((z) => { if (!z.x.done && z.rank < y.rank) assert.ok(z.s.time || z.s.date, `${z.x.key} 还没排，后面的 ${y.x.key} 先排了`); });
    });
  }
  async manualSlot() {
    const { r } = this, f = this.pickItem(() => true);
    if (!f) return;
    const slot = { date: r.pick(['', '', '2026-12-19', '2026-12-21']), time: r.pick(['', '09:00', '09:15', '10:30', '15:00']), court: r.pick(['', '1 号场', '2 号场', '9 号场']) };
    const res = await this.call('admin', 'setFixtureSlot', { key: f.key, slot });
    assert.strictEqual(res.ok, !this.d.endedAt, res.error);
  }

  /* ---------- 活动本身 ---------- */
  async close() {
    const on = !this.d.endedAt;
    await this.must(this.r.pick(['admin', 'boss']), 'closeDraw', on ? { closed: true, reason: '时间到了' } : { closed: false });
  }
  // 删除再撤回：删除期间战绩、积分里都没有这个活动，撤回后和删除前一模一样
  async removeRestore() {
    const { r, w } = this, before = await w.dataset(), cups = await w.call('boss', 'cupList', {});
    const uids = this.uidsOf(this.d.entrants.flatMap((e) => E.membersOf(this.d, e))).slice(0, 1).filter((u) => before.profiles[u]);
    const pend = this.pendings('score').concat(this.pendings('withdraw')).map((q) => q._id).sort();
    await this.must('boss', 'removeDraw', { reason: '活动取消' });
    const during = await w.dataset(), rest = before.raw.filter((m) => m.drawId !== this.id);
    assert.ok(!during.raw.some((m) => m.drawId === this.id), '活动删了，战绩里还有');
    const x = w.statsOf(during.raw, during, uids), y = w.statsOf(rest, before, uids);
    Object.keys(y).forEach((k) => w.same(x[k], y[k], `活动删除期间 ${k} 还受影响`));
    assert.ok(!(await w.call('boss', 'cupList', {})).list.some((s) => s.drawId === this.id), '活动删了，积分还在榜里');
    assert.strictEqual((await this.call('admin', 'drawDetail', {})).ok, false);
    let touched = false;
    if (r.chance(0.4)) { // 删除期间：管理员照样能撤销比分，别的都做不了
      const m = r.pick(this.ms);
      if (m) {
        assert.strictEqual((await this.call('admin', 'recordEventMatch', { key: m.drawKey, sets: [{ a: 4, b: 0 }] })).ok, false);
        assert.strictEqual((await w.call('boss', 'adminFixScore', { matchId: m._id, sets: [{ a: 4, b: 0 }] })).ok, false);
        const res = await w.confirmable('boss', 'revokeMatch', { matchId: m._id }, '比赛没有打');
        assert.ok(res.ok, res.error);
        touched = !res.needConfirm;
      }
    }
    await this.must('admin', 'restoreDraw', {});
    this.stat('removeRestore');
    if (touched) return;
    const after = await w.dataset();
    assert.strictEqual(after.hash, before.hash, '撤回后的战绩和删除前不一样');
    assert.deepStrictEqual((await w.call('boss', 'cupList', {})).list, cups.list, '撤回后的积分和删除前不一样');
    assert.deepStrictEqual(this.pendings('score').concat(this.pendings('withdraw')).map((q) => q._id).sort(), pend, '撤回后待处理的申请和删除前不一样');
  }
  async misc() {
    const { r, w } = this, d = this.d;
    const how = r.pick(['fill', 'info', 'pin', 'time', 'rename', 'detail', 'junk']);
    if (how === 'fill' && d.mode === 'groups_ko') await this.call('boss', 'setFillByes', { on: r.chance(0.5) });
    else if (how === 'info') await this.must('boss', 'updateDrawInfo', { info: { title: '改了名字', date: d.date, startTime: r.pick(['', '10:00']), venue: r.pick(['', '2 号场']) } });
    else if (how === 'pin') await this.must('boss', 'pinDraw', { pinned: r.chance(0.5) });
    else if (how === 'time') w.now += r.pick([3600e3, 3 * 86400e3 + 1000]); // 3 天没人改会自动锁定
    else if (how === 'rename') { // 打到一半改昵称：战绩跟着账号走
      const p = r.pick(w.people), nm = ('新' + p.name).slice(0, 10);
      if (!E.nickError(nm)) { const res = await w.call(p.uid, 'saveProfile', { name: nm, gender: p.gender, level: r.pick(E.LEVELS), shown: p.shown, shownVer: 2 }); if (res.ok) p.name = nm; }
    } else if (how === 'junk') {
      const res = await this.call(r.pick(['admin', 'other']), r.pick(['recordEventMatch', 'resolveFixture', 'submitLineup', 'setFixtureSlot', 'setBout', 'handleWithdraw', 'generateDraw']), r.pick([{}, { key: 'g9-0-1', sets: [] }, { key: '__proto__', kind: 'walkover', loser: 'a', reason: '受伤' }, { key: null, slots: [], draw: [], bout: 1 }]));
      assert.strictEqual(res.ok, false, '乱传的参数要被拒绝');
    }
    for (const uid of ['admin', 'other', r.pick(w.people).uid]) assert.ok((await this.call(uid, 'drawDetail', {})).ok);
  }
  // 做一个动作并核对。遭遇赛另外核对交上来的阵容：小组赛固定阵容一直留着；公布过又作废的淘汰赛阵容，当时交的那两份也要删掉
  async run(act) {
    const team = E.isTeam(this.d), shown = team ? clone(this.d.lineups || {}) : {};
    const docs = () => this.w.rows('lineups', (x) => x.drawId === this.id);
    const fixed = team ? docs().filter((x) => x.key === 'group' && x.groupVersion === this.d.groupVersion) : []; // 重新分组前交的已经作废，不算
    await this[act]();
    if (team && act !== 'regroup') {
      const left = docs(), now = this.d.lineups || {};
      fixed.forEach((g) => assert.ok(left.some((x) => x._id === g._id && x.single === g.single), '小组赛固定阵容丢了'));
      Object.keys(shown).filter((k) => !now[k]).forEach((k) => {
        this.stat('lineupVoid');
        assert.ok(!left.some((x) => x.key === k && shown[k].teams.includes(x.team)), `${k} 的旧阵容作废了，交的那份还在`);
      });
    }
    this.check();
  }
  step() {
    const { r } = this;
    return this.run(r.weighted([
      [40, 'record'], [6, 'rerecord'], [8, 'resolve'], [9, 'confirm'], [7, 'askScore'], [9, 'answerScore'], [4, 'adminFix'], [6, 'revoke'],
      [3, 'askWithdraw'], [3, 'withdraw'], [E.isRedblue(this.d) ? 10 : 0, 'bout'], [E.isTeam(this.d) ? 14 : 0, 'lineups'], [E.hasKo(this.d) ? 6 : 0, 'upset'], [5, 'autoSlot'], [4, 'manualSlot'],
      [this.d.endedAt ? 25 : 1, 'close'], [2, 'removeRestore'], [6, 'misc'], [this.ms.length ? 0 : 6, 'regroup'],
    ]));
  }
  async play() {
    const { r } = this;
    for (let i = r.int(0, 2); i > 0; i--) { if (r.chance(0.4)) await this.askWithdraw(); if (r.chance(0.5)) await this.autoSlot(); await this.regroup(); this.check(); }
    const total = Math.max(6, this.items.length);
    for (let i = 0, n = Math.min(70, r.int(total, total * 2)); i < n; i++) await this.step();
    if (r.chance(0.6)) await this.w.checkStats();
    await this.finish();
  }
  // 收尾：恢复活动、把申请都处理掉、剩下的打完。任何时候都不能出现「没打完、又没有一场能打」
  async finish() {
    const { r } = this;
    if (this.d.endedAt) await this.close();
    for (let i = 0; i < 40 && this.pendings('score').length; i++) { await this.answerScore(true); this.check(); }
    for (let i = 0; i < 40 && this.pendings('withdraw').length; i++) { await this.withdraw(true); this.check(); }
    assert.strictEqual(this.pendings('score').length + this.pendings('withdraw').length, 0, '还有处理不掉的申请');
    let upsets = E.hasKo(this.d) ? r.int(1, 3) : 0; // 快打完时再推翻几次前面的结果
    for (let i = 0; i < 400 && this.items.some((x) => !x.done); i++) {
      if (!this.items.some((x) => x.ready && !x.done)) {
        await this.lineups(true);
        assert.ok(this.items.some((x) => x.ready && !x.done), `没打完，却没有一场能打：${this.items.filter((x) => !x.done).map((x) => x.key).join('、')}`);
      }
      if (upsets && r.chance(0.3)) { upsets--; await this.run('upset'); } else await this.run(r.chance(0.08) ? 'resolve' : 'record');
    }
    this.render(this.d, this.ms, this.items);
    await this.settle();
    if (r.chance(0.35)) { await this.removeRestore(); this.check(); }
  }
  get cupKey() { return 'd' + md5('draw:' + this.id).slice(0, 24); }
  async settle() {
    const { r, w } = this, d = this.d, cup = CUP.drawCupOf(d);
    if (!cup) return;
    const { fresh, manual, stop } = await this.must('boss', 'cupFromDraw', {});
    assert.ok(fresh.done && !manual && !stop, JSON.stringify([fresh.done, manual, stop]));
    // 预填的名次里没人重复、都是这个活动的人；没账号的空位管理员手选
    const p = clone(fresh.places), used = new Set([].concat(p.champion, p.runnerUp, ...p.semis, ...p.floor).filter(Boolean));
    assert.strictEqual([].concat(p.champion, p.runnerUp, ...p.semis, ...p.floor).filter(Boolean).length, used.size, '预填名次里有人重复');
    if (!cup.floorOnly) {
      const v = d.mode === 'groups_ko' ? E.knockoutFor(d, this.ms) : E.bracketFor(d, this.ms);
      const fin = v.rounds.length ? v.rounds[v.rounds.length - 1].matches[0] : null;
      if (fin && fin.ready) assert.deepStrictEqual(p.champion, this.uidsOf(E.membersOf(d, v.champion.name)), '冠军和对阵表不一致');
      else assert.ok(!p.champion.some(Boolean) && fresh.notes.some((x) => /推不出冠军/.test(x)), '没有打决赛（对手退赛、轮空）的留给管理员选，并写明原因');
    }
    const free = w.people.map((x) => x.uid).filter((u) => !used.has(u) && !Object.values(this.uidOf).includes(u)).concat(['admin', 'boss', 'other']);
    const fill = (ids) => ids.map((x) => x || free.shift());
    p.champion = fill(p.champion); p.runnerUp = fill(p.runnerUp);
    const stopIn = { date: d.date, kind: fresh.kind, format: fresh.format, places: p };
    assert.strictEqual((await this.call('u0', 'cupSave', { stop: stopIn, publish: true })).ok, false, '球友不能结算');
    const res = await this.call('boss', 'cupSave', { stop: stopIn, publish: true });
    if (!res.ok) { // 只有这两种情况结算不了：没人真打过球（只记保底），或同一天已经有同类别的一站
      assert.ok((cup.floorOnly && !p.floor.length && /请选择参加的球员/.test(res.error)) || /这一天已经有一站/.test(res.error), `结算不了：${res.error}`);
      return;
    }
    this.stat('settle');
    const { results } = w.coll('cup_stops')[this.cupKey], half = fresh.format === 'double' && !cup.floorOnly ? 2 : 1, base = { champion: 10, runnerUp: 8, semi: 6, floor: 2 };
    const extra = cup.floorOnly ? 0 : { weekly: 0, quarterly: 2, yearFinal: 10 }[cup.kind];
    results.forEach((x) => {
      const girl = half === 1 && fresh.format === 'single' && !cup.floorOnly && cup.pointGroup === '3.5' && (w.coll('players')['p_' + x.key] || {}).gender === 'f' ? { champion: 5, runnerUp: 3, semi: 1 }[x.tier] || 0 : 0;
      assert.strictEqual(x.total, base[x.tier] / half + extra + girl, `${x.key} 的积分不对`);
    });
    assert.strictEqual(new Set(results.map((x) => x.key)).size, results.length, '一个人一站只能拿一份');
    assert.strictEqual((await this.call('boss', 'cupSave', { stop: stopIn, publish: true })).same, true, '重复发布什么都不改');
  }
}
const sigOf = (m) => md5(JSON.stringify({ a: m.a || [], b: m.b || [], aIds: m.aIds || [], bIds: m.bIds || [], winner: m.winner, sets: m.sets || [] }));

/* ---------- 跑 ---------- */
// 时间、Math.random、管理员名单和云函数日志都换成这一轮的，跑完恢复
async function sandbox(w, fn) {
  const saved = { Date: global.Date, random: Math.random, admins: process.env.ADMIN_OPENIDS, error: console.error, warn: console.warn, log: console.log };
  const own = rng(w.seed ^ 0x5bd1e995), RealDate = global.Date;
  global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(w.now); } static now() { return w.now; } };
  Math.random = own.next;
  process.env.ADMIN_OPENIDS = ADMINS;
  console.error = (...a) => { w.errors.push(a.map((x) => (x && x.stack) || String(x)).join(' ')); };
  console.warn = console.log = () => {};
  try { return await fn(); } finally {
    global.Date = saved.Date; Math.random = saved.random;
    Object.assign(console, { error: saved.error, warn: saved.warn, log: saved.log });
    if (saved.admins === undefined) delete process.env.ADMIN_OPENIDS; else process.env.ADMIN_OPENIDS = saved.admins;
  }
}
async function runRound(seed, n) {
  const w = new World(seed), games = [];
  try {
    await sandbox(w, async () => {
      const count = w.r.chance(0.3) ? 2 : 1; // 有时接着再办一场（同一天或第二天），战绩混在一起算
      for (let i = 0; i < count; i++) {
        const plan = PLANS[(seed + i * 5) % PLANS.length], g = new Game(w, plan, i ? w.r.pick([DAY0, '2026-12-21']) : DAY0);
        games.push(g);
        w.trail.push(`—— 活动 ${i + 1}：${JSON.stringify(plan)}`);
        await g.create();
        await g.play();
      }
      await w.checkStats();
    });
  } catch (e) {
    const err = new Error(`${e.message}\n    种子 ${seed}（第 ${n + 1} 轮），复现：FUZZ_SEED=${seed} FUZZ_ROUNDS=1 node tests/fuzz.test.js\n    动作轨迹：\n${w.trail.slice(-60).join('\n')}\n${e.stack}`);
    err.brief = e.message.split('\n')[0];
    throw err;
  }
  return { stat: w.stat, games: games.length, steps: w.trail.length, trail: md5(w.trail.join('\n')) };
}

async function runAll(seed, rounds, keep) {
  const stat = {}, fails = {}, trails = [], sum = { games: 0, steps: 0 };
  for (let i = 0; i < rounds; i++) {
    try {
      const x = await runRound(seed + i, i);
      sum.games += x.games; sum.steps += x.steps; trails.push(x.trail);
      Object.keys(x.stat).forEach((k) => { stat[k] = (stat[k] || 0) + x.stat[k]; });
    } catch (e) {
      if (!keep) throw e;
      (fails[e.brief] = fails[e.brief] || []).push({ seed: seed + i, e });
    }
  }
  return Object.assign(sum, { stat, fails, trails });
}

// 默认这几十轮里每一类动作都要真的成功做到过，免得以后改了规则、随机动作悄悄全被拒绝，测试还显示通过
const COVER = ['recordEventMatch', 'resolveFixture', 'confirmResult', 'requestScoreChange', 'respondScoreChange', 'ruleScoreChange', 'cancelScoreChange', 'adminFixScore', 'revokeMatch', 'impact',
  'requestWithdraw', 'withdraw_group', 'withdraw_ko', 'upsetBusy', 'setBout', 'submitLineup', 'revealLineups', 'lineupVoid', 'regroup', 'autoSlot', 'closeDraw', 'removeRestore', 'settle', 'stats',
  'cancelSignup', 'adminRemoveSignup', 'updateDrawSettings', 'setPoolTier'];

test(`随机跑 ${ROUNDS} 轮活动（种子 ${BASE_SEED} 起）：报名、抽签、录分、改分、退赛、排场、删除撤回，每一步都核对`, async () => {
  const x = await runAll(BASE_SEED, ROUNDS);
  // 同一个种子单独跑一遍，动作和结果要一模一样，不然报出来的种子复现不了
  const last = Math.min(ROUNDS, DEFAULT_ROUNDS) - 1;
  assert.strictEqual((await runAll(BASE_SEED + last, 1)).trails[0], x.trails[last], '同一个种子两次跑的不一样');
  if (BASE_SEED === DEFAULT_SEED && ROUNDS >= DEFAULT_ROUNDS) assert.deepStrictEqual(COVER.filter((k) => !x.stat[k]), [], '这些动作一次都没成功过');
});

/* ---------- 回归：随机跑出来过的真实问题，写成固定场景（不受上面抽签顺序影响） ---------- */
// 种子 20261698：有人申请改分 → 删除活动 → 管理员撤销那场 → 撤回删除，申请跟着恢复成待处理，可比赛已经没了，谁也处理不掉
test('回归：活动删除期间撤销了比分，撤回后那场的改分申请不再恢复，别的申请照常恢复', async () => {
  const w = new World(1);
  await sandbox(w, async () => {
    const names = w.people.slice(0, 4).map((p) => p.name), uidOf = {}, env = w.env;
    w.people.slice(0, 4).forEach((p) => { uidOf[p.name] = p.uid; });
    const rule = { setGames: 4, noAd: true, bestOf: 1 };
    const { id } = await w.must('admin', 'createDraw', { draw: { title: '回归', mode: 'groups', type: 'single', groupCount: 1, date: DAY0, rules: { group: rule, ko: rule } } });
    for (const n of names) await w.must(uidOf[n], 'signUp', { drawId: id });
    const { rosterVersion } = env.coll('draws')[id];
    await w.must('admin', 'generateDraw', { drawId: id, draw: { entrants: names, seeds: [], groups: D.makeGroups(names, [], 1), uidOf, teams: {}, settingsVersion: 0, rosterVersion, drawVersion: 0 } });
    const ids = {}, reqs = {};
    for (const x of E.scheduleOf(Object.assign({ _id: id }, env.coll('draws')[id]), []).slice(0, 2)) {
      ids[x.key] = (await w.must('admin', 'recordEventMatch', { drawId: id, key: x.key, sets: [{ a: 4, b: 1 }], date: DAY0 })).matchId;
      reqs[x.key] = (await w.must(uidOf[x.b], 'requestScoreChange', { matchId: ids[x.key], sets: [{ a: 4, b: 2 }], reason: '局数录错了' })).requestId;
    }
    const [k1, k2] = Object.keys(ids);
    await w.must('boss', 'removeDraw', { drawId: id, reason: '活动取消' });
    await w.must('boss', 'revokeMatch', { matchId: ids[k1], reason: '比赛没有打', confirmImpact: true });
    await w.must('admin', 'restoreDraw', { drawId: id });
    assert.strictEqual(env.coll('requests')[reqs[k1]].status, 'stale');
    assert.strictEqual(env.coll('requests')[reqs[k2]].status, 'pending');
    await w.must('admin', 'ruleScoreChange', { requestId: reqs[k2], accept: true, reason: '核对后采用新比分' });
    // 那一场重新录、重新申请都不受影响
    const again = await w.must('admin', 'recordEventMatch', { drawId: id, key: k1, sets: [{ a: 4, b: 0 }], date: DAY0 });
    const m = env.coll('matches')[again.matchId];
    await w.must(m.bIds[0], 'requestScoreChange', { matchId: again.matchId, sets: [{ a: 4, b: 2 }], reason: '局数录错了' });
  });
});

// 种子 20261420：两个人胜场、胜率、净胜局全一样时，名次按比赛读出来的先后定，同一份战绩换个顺序就换名次
test('回归：成绩完全一样的人，名次不随比赛记录的读取顺序变', () => {
  const m = (a, b) => ({ _id: a + b, a: [a], b: [b], aIds: ['id_' + a], bIds: ['id_' + b], winner: 'a', sets: [{ a: 4, b: 1 }], date: DAY0, type: 'single' });
  const list = [m('甲', '乙'), m('丙', '丁')];
  const names = (ms) => RULES.computeRank(ms, 'all').map((x) => x.key);
  assert.strictEqual(names(list).length, 4);
  assert.deepStrictEqual(names(list.slice().reverse()), names(list));
});

module.exports = T;

if (require.main === module) {
  (async () => {
    const t0 = Date.now(), x = await runAll(BASE_SEED, ROUNDS, !!process.env.FUZZ_KEEP).catch((e) => { console.log(e.message); process.exit(1); });
    console.log(`${ROUNDS} 轮、${x.games} 场活动、${x.steps} 步，${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    console.log(JSON.stringify(x.stat));
    const kinds = Object.keys(x.fails).sort((a, b) => x.fails[b].length - x.fails[a].length);
    kinds.forEach((k) => console.log(`✗ ${x.fails[k].length} 次：${k}\n    种子 ${x.fails[k].slice(0, 6).map((f) => f.seed).join('、')}`));
    process.exit(kinds.length ? 1 : 0);
  })();
}
