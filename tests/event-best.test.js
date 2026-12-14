// 活动详情「本场之最」：从这个活动的正式战绩里挑之最（utils/event-best.js），活动打完或提前结束后才显示
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const EB = require('../utils/event-best');
const T = [];
const test = (name, fn) => T.push({ name, fn });

let seq = 0;
const M = (a, b, sets, winner, extra) => Object.assign({ _id: 'm' + (++seq), a: [].concat(a), b: [].concat(b), sets, winner, date: '2026-12-06', createdAt: seq * 1000 }, extra);
const pick = (list, k) => list.find((x) => x.k === k);

test('本场之最（2026-12-08）：最大冷门、最长一场、送蛋王、吃蛋王、逆转王、大心脏，按这个顺序；每项一句固定的调侃', () => {
  seq = 0;
  const ms = [
    M('张三', '李四', [{ a: 6, b: 0 }, { a: 6, b: 0 }], 'a'), // 张三送 2 个蛋
    M('王五', '张三', [{ a: 3, b: 6 }, { a: 7, b: 6, tbA: 7, tbB: 5 }, { a: 1, b: 0, tbA: 10, tbB: 8, mtb: true }], 'a'), // 王五逆转、抢七赢 1 盘（抢十不算）
    M('李四', '王五', [{ a: 6, b: 4 }, { a: 6, b: 3 }], 'a'),
  ];
  const ratings = { pre: { m3: { a: 3.0, b: 3.6, prov: false } } }; // 李四赛前低 0.6 赢了：爆冷
  const best = EB.bestOf(ms, ratings);
  assert.deepStrictEqual(best.map((x) => x.k), ['upset', 'long', 'give', 'take', 'comeback', 'tb']);
  assert.deepStrictEqual([pick(best, 'upset').n, pick(best, 'upset').unit, pick(best, 'upset').who], ['3.00', '胜 3.60', '李四']);
  assert.deepStrictEqual([pick(best, 'long').n, pick(best, 'long').who, pick(best, 'long').line], ['23', '王五 对 张三', '腿还在吗']);
  // 最长一场的调侃按局数换（2026-12-08：短盘活动 8 局配「腿还在吗」太夸张）
  assert.deepStrictEqual([EB.longLine(8), EB.longLine(12), EB.longLine(13), EB.longLine(19), EB.longLine(20)],
    ['打得最久的一场', '打得最久的一场', '来回拉锯最久的一场', '来回拉锯最久的一场', '腿还在吗']);
  assert.deepStrictEqual([pick(best, 'give').n, pick(best, 'give').who, pick(best, 'give').face], ['2', '张三', 'give2']);
  assert.deepStrictEqual([pick(best, 'take').n, pick(best, 'take').who, pick(best, 'take').face], ['2', '李四', 'take2']);
  assert.deepStrictEqual([pick(best, 'comeback').n, pick(best, 'comeback').who], ['1', '王五']);
  assert.deepStrictEqual([pick(best, 'tb').n, pick(best, 'tb').who], ['1', '王五'], '抢十不算抢七');
  best.forEach((x) => assert.ok(x.title && x.line && x.unit, x.k));
});

test('本场之最：只看正常完赛；没有的项不写；只打了一场不写最长一场；定级中的比赛不算爆冷；并列都写上，多于两位写「等 N 位」', () => {
  seq = 0;
  // 弃权、退赛不算（就算比分里有 6:0）
  assert.deepStrictEqual(EB.bestOf([M('甲', '乙', [{ a: 6, b: 0 }], 'a', { outcome: 'walkover' })], null), []);
  assert.deepStrictEqual(EB.bestOf([], null), []);
  // 只有一场普通比赛：没有蛋、逆转、抢七、爆冷，也不写最长一场
  assert.deepStrictEqual(EB.bestOf([M('甲', '乙', [{ a: 6, b: 4 }], 'a')], null), []);
  // 定级中（prov）不算爆冷
  seq = 0;
  const one = [M('甲', '乙', [{ a: 6, b: 4 }], 'a'), M('丙', '丁', [{ a: 6, b: 2 }], 'a')];
  assert.ok(!pick(EB.bestOf(one, { pre: { m1: { a: 2.5, b: 3.5, prov: true } } }), 'upset'));
  assert.ok(pick(EB.bestOf(one, { pre: { m1: { a: 2.5, b: 3.5, prov: false } } }), 'upset'));
  // 并列
  seq = 0;
  const tie = [M('甲', '乙', [{ a: 6, b: 0 }], 'a'), M('丙', '丁', [{ a: 6, b: 0 }], 'a'), M('戊', '己', [{ a: 6, b: 0 }], 'a')];
  assert.strictEqual(pick(EB.bestOf(tie, null), 'give').who, '甲、丙 等 3 位');
  assert.strictEqual(EB.whoOf(['甲', '乙']), '甲、乙');
  // 双打按一队算
  seq = 0;
  const dbl = [M(['甲', '乙'], ['丙', '丁'], [{ a: 6, b: 0 }], 'a'), M(['丙', '丁'], ['甲', '乙'], [{ a: 6, b: 2 }], 'a')];
  assert.strictEqual(pick(EB.bestOf(dbl, null), 'give').who, '甲 / 乙');
  assert.strictEqual(pick(EB.bestOf(dbl, null), 'long').who, '丙 / 丁 对 甲 / 乙');
  // 按统计身份累计（代码审查 2026-12-08）：同名的两个账号各送 1 个蛋，是两个人并列，不是一个人 2 个
  seq = 0;
  const same = [
    M('小王', '甲', [{ a: 6, b: 0 }], 'a', { aKeys: ['u1'], bKeys: ['u3'] }),
    M('小王', '乙', [{ a: 6, b: 0 }], 'a', { aKeys: ['u2'], bKeys: ['u4'] }),
  ];
  const g = pick(EB.bestOf(same, null), 'give');
  assert.deepStrictEqual([g.n, g.who], ['1', '小王、小王']);
  // 同一个账号改过名：按 ID 算一个人，写现在的名字（比赛读出来时已换成当前昵称）
  seq = 0;
  const renamed = [M('阿杰', '甲', [{ a: 6, b: 0 }], 'a', { aKeys: ['u1'] }), M('阿杰', '乙', [{ a: 6, b: 0 }], 'a', { aKeys: ['u1'] })];
  assert.deepStrictEqual([pick(EB.bestOf(renamed, null), 'give').n, pick(EB.bestOf(renamed, null), 'give').who], ['2', '阿杰']);
});

test('本场之最的表情蛋和排行页吃蛋榜、送蛋榜同一套门槛（utils/egg-face.js 的 faceFor）', () => {
  const EF = require('../utils/egg-face');
  assert.deepStrictEqual([1, 2, 3, 4, 9].map((n) => EF.faceFor('give', n)), ['give1', 'give2', 'give2', 'give4', 'give4']);
  assert.deepStrictEqual([1, 3, 5].map((n) => EF.faceFor('take', n)), ['take1', 'take2', 'take4']);
  assert.strictEqual(EF.faceFor('give', 0), '');
  // 排行页每个称号门槛都有对应的脸
  const src = fs.readFileSync(path.join(__dirname, '../pages/rank/rank.js'), 'utf8');
  const titles = src.match(/(take|give): \[\[(\d+), '[^']+'\], \[(\d+), '[^']+'\], \[(\d+), '[^']+'\]\]/g);
  assert.strictEqual(titles.length, 2);
  titles.forEach((line) => {
    const [, k, a, b, c] = line.match(/(take|give): \[\[(\d+), '[^']+'\], \[(\d+), '[^']+'\], \[(\d+), '[^']+'\]\]/);
    [a, b, c].forEach((n) => assert.strictEqual(EF.faceFor(k, Number(n)), k + n, `${k} ${n}`));
  });
});

test('本场之最：活动详情页打完（冠军决出或全部完赛）或提前结束后才算；送蛋、吃蛋带表情蛋图；卡片只在有内容时出现', () => {
  const js = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.js'), 'utf8');
  const xml = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.wxml'), 'utf8');
  assert.ok(/if \(!signing && \(naturallyDone \|\| ended\)\) \{/.test(js));
  // 水平分（爆冷用）只在拿到共享的战绩和球员时算（云端读完，或这次启动内存里已有、预览直接拿到的就是共享数组）；
  //   本机缓存画的预览、共享数据还在路上时不算（本机缓存每次是新数组，会整库重算），这页算过完整的就沿用
  assert.ok(/const full = !!\(fresh && !fresh\.early && fresh\.players && fresh\.players\.shared\) \|\| !!\(now && all === now\.official && gPlayers === now\.players\);/.test(js));
  assert.ok(/if \(full\) this\.bestFull = \{ id: d\._id, best: bestView\(matches, require\('\.\.\/\.\.\/utils\/rating'\)\.ratingsOf\(all, /.test(js));
  assert.ok(/top\.best = this\.bestFull && this\.bestFull\.id === d\._id \? this\.bestFull\.best : bestView\(matches, null\);/.test(js));
  assert.ok(/faceUri: x\.face \? faces\[x\.face\] : ''/.test(js));
  assert.ok(/<view wx:if="\{\{best\.length\}\}" class="card best">/.test(xml) && /本场之最/.test(xml));
});

module.exports = T;
