const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const T = [];
const test = (name, fn) => T.push({ name, fn });
function component(call) {
  let def;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.js'), 'utf8'), {
    Component: (d) => { def = d; }, require: () => ({ call }),
  });
  const c = Object.assign({ data: Object.assign({ matchId: '', preset: null }, def.data), setData(p) { Object.assign(this.data, p); } }, def.methods);
  c.update = (p) => { Object.assign(c.data, p); return def.observers['matchId, preset'].call(c); };
  return { c, def };
}
test('match-social：同批 matchId/preset 使用预取状态；同 ID 新 preset 生效，主动刷新仍查询云端', async () => {
  let calls = 0;
  const { c } = component(async () => { calls++; return { matchId: 'm1', confirmed: true }; });
  c.update({ matchId: 'm1', preset: { matchId: 'm1', confirmed: false } });
  assert.strictEqual(c.data.st.confirmed, false); assert.strictEqual(calls, 0);
  c.update({ preset: { matchId: 'm1', confirmed: true } });
  assert.strictEqual(c.data.st.confirmed, true); assert.strictEqual(calls, 0);
  await c.load(); assert.strictEqual(calls, 1);
});
test('match-social：切换比赛后，不使用错配 preset，旧请求不能覆盖新状态', async () => {
  let resolve;
  const { c } = component(() => new Promise((r) => { resolve = r; }));
  c.update({ matchId: 'old' });
  c.update({ matchId: 'new', preset: { matchId: 'new', confirmed: true } });
  resolve({ matchId: 'old', confirmed: false });
  await Promise.resolve(); await Promise.resolve();
  assert.strictEqual(c.data.st.matchId, 'new');
  assert.strictEqual(c.data.st.confirmed, true);
});
test('比分状态：没确认的一方写「未锁定」，不写「待确认」（录了就生效，确认只用来锁定，2026-12-08）', () => {
  const { c } = component(async () => ({}));
  const side = (sides) => { c.update({ matchId: 'x', preset: { matchId: 'x', finished: true, mySide: 'a', sides } }); return [c.data.st.sideA, c.data.st.sideB]; };
  assert.deepStrictEqual(side({ a: '录入' }), ['录入方', '未锁定']);
  assert.deepStrictEqual(side({ b: '李子' }), ['未锁定', '李子 已确认']);
  assert.deepStrictEqual(side({}), ['未锁定', '未锁定']);
  const src = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.js'), 'utf8')
    + fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  assert.ok(!/'待确认'|>待确认</.test(src));
});
test('比分状态只给和这场有关的人看：旁观的成员不显示卡片（2026-12-02）；「双方数据」里也不写「已计入战绩」（2026-12-05）', () => {
  const { c } = component(async () => ({}));
  const seen = [];
  c.triggerEvent = (n, d) => seen.push([n, d.show, d.locked]);
  const show = (st, revocable) => { c.data.revocable = !!revocable; c.update({ matchId: 'm' + seen.length, preset: Object.assign({ matchId: 'm' + seen.length, finished: true }, st) }); return c.data.show; };
  assert.strictEqual(show({ mySide: '', confirmed: true }), false, '旁观');
  assert.deepStrictEqual(seen[0], ['state', false, true]);
  assert.strictEqual(show({ mySide: 'a' }), true, '参加者');
  assert.strictEqual(show({ canAdminFix: true, canAdminRevoke: true }), true, '管理员');
  assert.strictEqual(show({ isOwner: true }), true, '活动发起人');
  assert.strictEqual(show({}, true), true, '录入人（不在场上）');
  assert.strictEqual(show({ request: { canRule: true } }), true, '要裁定改分申请的人');
  assert.strictEqual(show({ finished: false, reason: '已撤销' }), true, '没结束的照常写原因');
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  assert.ok(/<view wx:if="\{\{show \|\| err\}\}" class="card ms">/.test(xml));
  assert.ok(!/不是这场比赛的参加者/.test(fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.js'), 'utf8')), '不再写「你不是参加者（按账号判断）」');
  const page = fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.wxml'), 'utf8');
  // 旁观的人：「双方数据」里不再写「已计入战绩」（2026-12-05 用户要求去掉：晚一步插进来，看着像弹出来）
  assert.ok(!/已计入战绩|cd-st|onSocial/.test(page.replace(/<!--[\s\S]*?-->/g, '')) && !/onSocial|social: null/.test(fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.js'), 'utf8')), '旁观的人不显示「已计入战绩」');
  assert.ok(page.indexOf('class="card cd"') < page.indexOf('<match-social'), '双方数据在比分状态上面');
});
test('撤销按钮：发起人、录入人、其他人；确认前后和弃权退赛', () => {
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  const expr = xml.match(/wx:if="{{([^"\n]+)}}" class="ms-revoke"/)[1];
  const show = new Function('st', 'revocable', 'return !!(' + expr + ')');
  assert.strictEqual(show(null, true), false, '状态未到位不提前显示');
  for (const confirmed of [false, true]) {
    for (const outcome of ['normal', 'walkover', 'retired']) {
      assert.strictEqual(show({ isOwner: true, confirmed, drawId: 'd', outcome }, false), true);
      assert.strictEqual(show({ confirmed, drawId: 'd', outcome }, true), !confirmed && outcome === 'normal');
      assert.strictEqual(show({ confirmed, drawId: 'd', outcome }, false), false);
    }
    assert.strictEqual(show({ confirmed, drawId: '' }, true), !confirmed);
  }
});
test('旧云函数的改分原因：前端只给参赛者、申请人或发起人展示', () => {
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  const expr = xml.match(/wx:if="{{([^"\n]+)}}" class="ms-req-r"/)[1];
  const show = new Function('st', 'return !!(' + expr + ')');
  assert.strictEqual(show({ request: { reason: '私密原因' } }), false);
  assert.strictEqual(show({ mySide: 'a', request: { reason: '私密原因' } }), true);
  assert.strictEqual(show({ request: { reason: '私密原因', mine: true } }), true);
  assert.strictEqual(show({ request: { reason: '私密原因', canRule: true } }), true);
  assert.strictEqual(show({ mySide: 'b', request: { reason: '' } }), false);
});
module.exports = T;
