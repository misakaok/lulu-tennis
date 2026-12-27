// 对阵表组件的冠军卡和冠军路线（2026-12-09）：最后一轮比分按冠军这边写、弃权 / 退赛只写标签、双打两个头像、
// 冠军没决出不画；冠军赢下的每一场标黄绿路线；轮次胶囊只在三轮以上或双打时显示
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');

const T = [];
const test = (name, fn) => T.push({ name, fn });
const root = path.resolve(__dirname, '..');
const file = path.join(root, 'components/draw-board/draw-board.js');

function board() {
  let def;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { require: Module.createRequire(file), Component: (d) => { def = d; }, console });
  const inst = Object.assign({ data: JSON.parse(JSON.stringify(def.data)), setData(o) { Object.assign(this.data, o); } }, def.methods);
  return (draw, matches) => { def.observers['draw, matches, me, genders, picks'].call(inst, draw, matches, '', {}); return inst.data; };
}

const d4 = { _id: 'cd', mode: 'bracket', size: 4, status: 'drawn', lines: [{ name: '小雨', seed: 1 }, { name: '阿哲' }, { name: '林晨' }, { name: '大维' }] };
const semis = [
  { _id: 'm1', drawId: 'cd', drawKey: '0-0', ea: '小雨', eb: '阿哲', winner: 'a', sets: [{ a: 4, b: 1 }], outcome: 'normal' },
  { _id: 'm2', drawId: 'cd', drawKey: '0-1', ea: '林晨', eb: '大维', winner: 'a', sets: [{ a: 4, b: 2 }], outcome: 'normal' },
];
const fin = (o) => Object.assign({ _id: 'm3', drawId: 'cd', drawKey: '1-0', ea: '小雨', eb: '林晨', outcome: 'normal' }, o);

test('冠军卡：最后一轮比分按冠军这边写，带种子号；冠军没决出不显示', () => {
  const run = board();
  assert.strictEqual(run(d4, semis).champion, null, '最后一轮没打不显示冠军卡');
  let c = run(d4, semis.concat(fin({ winner: 'b', sets: [{ a: 6, b: 7, tbA: 5, tbB: 7 }, { a: 6, b: 3 }, { a: 4, b: 6 }] }))).champion;
  assert.deepStrictEqual([c.name, c.finalOpp, c.finalScore, c.finalTag], ['林晨', '小雨', '7–6 3–6 6–4', ''], '冠军在 b 边也按冠军这边写');
  c = run(d4, semis.concat(fin({ winner: 'a', sets: [{ a: 6, b: 2 }] }))).champion;
  assert.deepStrictEqual([c.name, c.seed, c.finalOpp, c.finalScore, c.avs.map((x) => x.name)], ['小雨', 1, '林晨', '6–2', ['小雨']]);
});

test('冠军卡：弃权不编局分，退赛写已打的比分加标签', () => {
  const run = board();
  let c = run(d4, semis.concat(fin({ winner: 'a', sets: [], outcome: 'walkover' }))).champion;
  assert.deepStrictEqual([c.finalOpp, c.finalScore, c.finalTag], ['林晨', '', '对手弃权']);
  c = run(d4, semis.concat(fin({ winner: 'a', sets: [{ a: 3, b: 1 }], outcome: 'retired' }))).champion;
  assert.deepStrictEqual([c.finalOpp, c.finalScore, c.finalTag], ['林晨', '3–1', '对手退赛']);
});

test('冠军卡：双打冠军两个头像，对手写队名', () => {
  const run = board();
  const teams = { 小雨组: ['小雨', '阿哲'], 林晨组: ['林晨', '大维'], 甲组: ['甲', '乙'], 丙组: ['丙', '丁'] };
  const dd = Object.assign({}, d4, { type: 'double', teams, lines: [{ name: '小雨组' }, { name: '甲组' }, { name: '林晨组' }, { name: '丙组' }] });
  const ms = [
    { drawId: 'cd', drawKey: '0-0', ea: '小雨组', eb: '甲组', winner: 'a', sets: [{ a: 4, b: 1 }], outcome: 'normal' },
    { drawId: 'cd', drawKey: '0-1', ea: '林晨组', eb: '丙组', winner: 'a', sets: [{ a: 4, b: 2 }], outcome: 'normal' },
    { drawId: 'cd', drawKey: '1-0', ea: '小雨组', eb: '林晨组', winner: 'a', sets: [{ a: 6, b: 4 }], outcome: 'normal' },
  ];
  const data = run(dd, ms);
  assert.deepStrictEqual([data.champion.avs.map((x) => x.name), data.champion.finalOpp, data.champion.finalScore], [['小雨', '阿哲'], '林晨组', '6–4']);
  assert.strictEqual(data.isDouble, true);
});

test('冠军路线：冠军赢下的每一场标 cp、冠军那一行标 cw，下一轮冠军所在格子标 cpIn；没决出冠军不标', () => {
  const run = board();
  const flags = (data) => data.rounds.map((rd) => rd.matches.map((m) => [!!m.cp, !!m.cpIn, !!m.a.cw, !!m.b.cw]));
  assert.deepStrictEqual(flags(run(d4, semis)), [[[false, false, false, false], [false, false, false, false]], [[false, false, false, false]]]);
  const data = run(d4, semis.concat(fin({ winner: 'b', sets: [{ a: 3, b: 6 }] })));
  assert.deepStrictEqual(flags(data), [[[false, false, false, false], [true, false, true, false]], [[true, true, false, true]]], '林晨：4 强 a 边、最后一轮 b 边');
  const xml = fs.readFileSync(path.join(root, 'components/draw-board/draw-board.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'components/draw-board/draw-board.wxss'), 'utf8');
  assert.ok(/\{\{m\.cp \? 'cp' : ''\}\}/.test(xml) && /\{\{m\.cpIn \? 'cp-in' : ''\}\}/.test(xml) && /\{\{m\.a\.cw \? 'cw' : ''\}\}/.test(xml) && /\{\{m\.b\.cw \? 'cw' : ''\}\}/.test(xml));
  assert.ok(/\.link\.cp \{[^}]*#A4C41B/.test(css) && /\.cell\.has-in\.cp-in::before \{[^}]*#A4C41B/.test(css) && /\.pl\.win\.cw::before \{[^}]*#A4C41B/.test(css), '冠军路线用黄绿');
  // 冠军连线交点严丝合缝：4rpx 线居中在 36rpx 列距的中轴（16..20rpx），上下支路和进线在交点完全重叠 4×4rpx 且 z-index 叠在普通线上方
  assert.ok(/\.link\.cp \{[^}]*z-index: 2;[^}]*right: -20rpx;[^}]*width: 20rpx;/.test(css), '冠军竖线居中对齐中轴并置顶');
  assert.ok(/\.link\.down\.cp \{[^}]*bottom: -2rpx;/.test(css) && /\.link\.up\.cp \{[^}]*top: -2rpx;/.test(css), '上下支路延伸过交点');
  assert.ok(/\.cell\.has-in\.cp-in::before \{[^}]*z-index: 2;[^}]*left: -20rpx;[^}]*width: 20rpx;/.test(css), '右侧进线水平重叠交点');
});

test('冠军卡：遭遇赛三人各自头像 + 名字并排，决赛结果单独占一行、不省略；单打双打照旧', () => {
  const xml = fs.readFileSync(path.join(root, 'components/draw-board/draw-board.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'components/draw-board/draw-board.wxss'), 'utf8');
  assert.ok(/wx:if="\{\{champion && isTeam\}\}" class="champ tm"/.test(xml) && /wx:elif="\{\{champion\}\}" class="champ"/.test(xml) && /class="champ-mn">\{\{av\.name\}\}/.test(xml));
  assert.ok(/\.champ-foot \.champ-final \{[^}]*white-space: normal;/.test(css));
});

test('轮次胶囊：三轮以上或双打才显示（单打两列一屏放得下）', () => {
  const xml = fs.readFileSync(path.join(root, 'components/draw-board/draw-board.wxml'), 'utf8');
  assert.ok(/<scroll-view wx:if="\{\{rounds\.length > 2 \|\| isDouble\}\}" scroll-x class="rd-nav"/.test(xml));
});

module.exports = T;
