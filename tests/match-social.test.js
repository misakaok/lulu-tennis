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
  assert.deepStrictEqual(side({ b: '李子' }), ['未锁定', '李子'], '确认过的只写名字，不加「已确认」');
  assert.deepStrictEqual(side({}), ['未锁定', '未锁定']);
  // 发起人 / 管理员录入、裁定、更正：两方照写（2026-12-09）
  assert.deepStrictEqual(side({ a: '发起人录入', b: '发起人录入' }), ['发起人录入', '发起人录入']);
  assert.deepStrictEqual(side({ a: '录入', b: '发起人裁定' }), ['录入方', '发起人裁定']);
  assert.deepStrictEqual(side({ a: '管理员录入', b: '管理员更正' }), ['管理员录入', '管理员更正']);
  const src = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.js'), 'utf8')
    + fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  assert.ok(!/'待确认'|>待确认</.test(src));
  // 战绩页比赛卡片也不写「待确认」（原来给日常比赛用，日常比赛已停用、旧记录已删，2026-12-09）
  assert.ok(!/待确认/.test(fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8')));
});
test('比分状态谁都能看（2026-12-18）；「双方数据」里不写「已计入战绩」（2026-12-05）', () => {
  const { c } = component(async () => ({}));
  c.update({ matchId: 'm1', preset: { matchId: 'm1', finished: true, mySide: '', confirmed: true, sides: { a: { by: 'owner' }, b: { by: 'owner' } } } });
  assert.ok(c.data.st && c.data.st.confirmed, '旁观的人也拿到锁定状态');
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  assert.ok(/<view class="card ms">/.test(xml) && !/show \|\| err/.test(xml), '卡片不再按身份隐藏');
  assert.ok(!/不是这场比赛的参加者/.test(fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.js'), 'utf8')), '不再写「你不是参加者（按账号判断）」');
  const page = fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.wxml'), 'utf8');
  // 旁观的人：「双方数据」里不再写「已计入战绩」（2026-12-05 用户要求去掉：晚一步插进来，看着像弹出来）
  assert.ok(!/已计入战绩|cd-st|onSocial/.test(page.replace(/<!--[\s\S]*?-->/g, '')) && !/onSocial|social: null/.test(fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.js'), 'utf8')), '旁观的人不显示「已计入战绩」');
  assert.ok(page.indexOf('class="card cd"') < page.indexOf('<match-social'), '双方数据在比分状态上面');
});
test('「管理员更正」「撤销赛果」谁都看得到，没权限的点了只轻提示、不跳转不弹确认（2026-12-18）', () => {
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.wxml'), 'utf8');
  const shown = (cls) => new Function('st', 'revocable', 'return !!(' + xml.match(new RegExp('wx:if="{{([^"\\n]+)}}" class="' + cls + '"'))[1] + ')');
  const fixShown = (st) => !!new Function('st', 'return ' + xml.match(/wx:if="{{([^"\n]+)}}" class="ms-act" bindtap="adminFix"/)[1])(st);
  assert.strictEqual(shown('ms-revoke')(null, true), false, '状态未到位不提前显示');
  assert.strictEqual(shown('ms-revoke')({ finished: true }, false), true, '旁观的人也看得到撤销');
  assert.strictEqual(fixShown({ finished: true }), true, '旁观的人也看得到管理员更正');
  assert.strictEqual(shown('ms-revoke')({ finished: false, canAdminRevoke: true }, false), true, '没结束的（弃权等）管理员照样能撤销');
  assert.strictEqual(shown('ms-revoke')({ finished: false }, false), false);
  // 点了：有权限才弹确认 / 跳转，没权限只轻提示
  let def;
  const modals = [], toasts = [], navs = [];
  const wx = { showModal: (o) => modals.push(o), showToast: (o) => toasts.push(o.title), navigateTo: (o) => navs.push(o.url) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.js'), 'utf8'), {
    Component: (d) => { def = d; }, require: () => ({ call: async () => ({}) }), wx, Promise,
  });
  const tap = (st, revocable) => {
    modals.length = 0; toasts.length = 0;
    const c = Object.assign({ data: Object.assign({}, def.data, { matchId: 'm1', st, revocable: !!revocable }), setData(p) { Object.assign(this.data, p); } }, def.methods);
    c.revoke();
    return Promise.resolve().then(() => Promise.resolve()).then(() => ({ modal: modals.length, toast: toasts.length }));
  };
  const c0 = Object.assign({ data: Object.assign({}, def.data, { matchId: 'm1', st: { finished: true } }), setData() {} }, def.methods);
  c0.adminFix();
  assert.deepStrictEqual(navs, [], '不是管理员：不跳更正页');
  assert.strictEqual(toasts.length, 1);
  c0.data.st = { finished: true, canAdminFix: true }; c0.adminFix();
  assert.deepStrictEqual(navs, ['/pkg-manage/correct/correct?matchId=m1&mode=admin']);
  const cases = [];
  for (const confirmed of [false, true]) {
    for (const outcome of ['normal', 'walkover', 'retired']) {
      cases.push([{ finished: true, isOwner: true, confirmed, drawId: 'd', outcome }, false, true]);
      cases.push([{ finished: true, canAdminRevoke: true, confirmed, drawId: 'd', outcome }, false, true]);
      cases.push([{ finished: true, confirmed, drawId: 'd', outcome }, true, !confirmed && outcome === 'normal']);
      cases.push([{ finished: true, confirmed, drawId: 'd', outcome }, false, false]);
    }
  }
  return cases.reduce((p, [st, rv, ok]) => p.then(() => tap(st, rv)).then((r) => {
    assert.deepStrictEqual(r, ok ? { modal: 1, toast: 0 } : { modal: 0, toast: 1 }, JSON.stringify([st, rv]));
  }), Promise.resolve());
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
test('点「比分无误，确认」先弹窗写出比分（胜方在前），点「确认无误」才提交，「再看看」不提交（2026-12-09）', async () => {
  let def, answer = false;
  const calls = [], modals = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pkg-manage/components/match-social/match-social.js'), 'utf8'), {
    Component: (d) => { def = d; },
    require: () => ({ call: async (action) => { calls.push(action); return { matchId: 'm1', confirmed: true, finished: true }; } }),
    wx: { showModal: (o) => { modals.push(o); if (o.success) o.success({ confirm: answer }); }, showToast() {} },
  });
  const c = Object.assign({ data: Object.assign({ matchId: 'm1', preset: null, board: null }, def.data), setData(p) { Object.assign(this.data, p); } }, def.methods);
  assert.ok(def.properties.board, '比赛详情页把记分牌数据传进来');
  const pl = (...n) => n.map((name) => ({ name }));
  c.data.board = { winner: 'a', a: pl('小明'), b: pl('阿杰'), sets: [{ a: 6, b: 4, tbA: '', tbB: '' }, { a: 6, b: 7, tbA: 5, tbB: 7 }, { mtb: true, a: 1, b: 0, tbA: 10, tbB: 7 }] };
  await c.confirm();
  assert.deepStrictEqual(calls, [], '点「再看看」不提交');
  const m = modals[0];
  assert.deepStrictEqual([m.title, m.cancelText, m.confirmText], ['确认这场比分？', '再看看', '确认无误']);
  assert.strictEqual(m.content, '小明 胜 阿杰\n6-4　6-7(5)　10-7\n确认后比分锁定，再改需要对方同意');
  assert.ok(m.confirmColor !== '#e5484d' && !/^#b34d4d$/i.test(m.confirmColor), '确认比分不是危险操作，不用红色');
  answer = true;
  c.data.board = { winner: 'b', a: pl('大力发球机', '阿豪'), b: pl('阿杰', '底线小王子'), sets: [{ a: 4, b: 6, tbA: '', tbB: '' }, { a: 6, b: 7, tbA: 3, tbB: 7 }] };
  await c.confirm();
  assert.strictEqual(calls[0], 'confirmResult', '点「确认无误」才提交（之后照常刷新状态）');
  assert.strictEqual(modals[1].content, '阿杰 / 底线小王子 胜 大力发球机 / 阿豪\n6-4　7-6(3)\n确认后比分锁定，再改需要对方同意', 'B 方胜：名字和比分都按胜方在前');
  c.data.board = null;
  answer = false;
  await c.confirm();
  assert.strictEqual(modals[2].content, '确认后比分锁定，再改需要对方同意', '录分页里没有记分牌数据：只写锁定说明');
  // 发起人 / 管理员录的分：两方都「未锁定」，本人确认了还要等对方，不能说「确认后比分锁定」
  c.data.board = { winner: 'a', a: pl('李子'), b: pl('九筒'), sets: [{ a: 6, b: 2, tbA: '', tbB: '' }] };
  c.data.st = { mySide: 'b', sides: { a: '', b: '' } };
  await c.confirm();
  assert.strictEqual(modals[3].content, '李子 胜 九筒\n6-2\n对方也确认后，比分才锁定');
  c.data.st = { mySide: 'b', sides: { a: '录入', b: '' } };
  await c.confirm();
  assert.strictEqual(modals[4].content, '李子 胜 九筒\n6-2\n确认后比分锁定，再改需要对方同意', '对方是录入方（或已确认）：这一下就锁定');
  const page = fs.readFileSync(path.join(__dirname, '../pkg-manage/match/match.wxml'), 'utf8');
  assert.ok(/<match-social [^>]*board="\{\{m\}\}"/.test(page));
});
test('改分申请：同意 / 裁定采用新比分后通知所在页面重读，拒绝不通知；录分页里不再放第二个「修改比分」', async () => {
  let def;
  const root = path.join(__dirname, '..');
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pkg-manage/components/match-social/match-social.js'), 'utf8'), {
    Component: (x) => { def = x; }, console, wx: { showToast() {}, showModal() {} },
    require: (id) => (/cloud$/.test(id) ? { call: async () => ({ matchId: 'm1', sides: {}, request: { id: 'r1' } }) } : { reason: async () => '原因' }),
  });
  const events = [];
  const c = Object.assign({ data: { matchId: 'm1', busy: false, st: { request: { id: 'r1' } } }, setData(p) { Object.assign(this.data, p); }, triggerEvent(n) { if (n !== 'state') events.push(n); } }, def.methods);
  const tap = (v) => ({ currentTarget: { dataset: { v } } });
  await c.respond(tap('0')); await c.rule(tap('0'));
  assert.deepStrictEqual(events, []);
  await c.respond(tap('1')); await c.rule(tap('1'));
  assert.deepStrictEqual(events, ['changed', 'changed']);
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  ['pkg-manage/match/match', 'pkg-manage/score/score'].forEach((f) => assert.ok(/<match-social [^>]*bind:changed="onChanged"/.test(read(f + '.wxml')) && /onChanged\(\)/.test(read(f + '.js')), f));
  assert.ok(/<match-social [^>]* in-score /.test(read('pkg-manage/score/score.wxml')));
  assert.ok(/!inScore && [^"]*"[^>]*>修改比分/.test(read('pkg-manage/components/match-social/match-social.wxml')));
});
module.exports = T;
