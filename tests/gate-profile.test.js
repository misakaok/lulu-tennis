// 用邀请码加入后：还没设置资料的先去资料页（昵称预填、性别必选，可以稍后再设置），完成后回到原来要去的页面
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const T = [];
const test = (name, fn) => T.push({ name, fn });
const plain = (v) => JSON.parse(JSON.stringify(v));
// 虚拟时间（tests/fake-clock.js）：保存后延时返回等不用真的等；页面上下文里的 setTimeout 也用它
const clock = require('./fake-clock')();
const { setTimeout, clearTimeout } = clock;
const tick = (ms) => clock.wait(ms || 0);

function load(file, wx, deps, globals) {
  const filename = path.resolve(__dirname, '..', file);
  let def;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), Object.assign({
    require: (id) => (deps && deps[id]) || createRequire(filename)(id), wx, Page: (d) => { def = d; }, setTimeout, clearTimeout, console,
  }, globals));
  return Object.assign({}, def, { data: plain(def.data), setData(p) { Object.keys(p).forEach((k) => { this.data[k] = p[k]; }); } });
}

// modal：{ titles: [] 记下弹过的标题, consent: 资料页「是否开启公开展示？」点哪个（true 开启 / false 暂不开启 / 'fail' 关掉） }
function wxStub(store, nav, modal) {
  modal = modal || { titles: [], consent: false };
  return {
    getStorageSync: (k) => store[k] || '', removeStorageSync: (k) => { delete store[k]; }, setStorageSync: (k, v) => { store[k] = v; },
    reLaunch: (o) => nav.push(o.url), switchTab: (o) => nav.push('tab:' + o.url), navigateBack: () => nav.push('back'),
    showToast() {},
    showModal(o) {
      modal.titles.push(o.title);
      if (o.title === '是否开启公开展示？') {
        assert.deepStrictEqual([o.confirmText, o.cancelText], ['开启展示', '暂不开启']);
        assert.ok([...o.confirmText].length <= 4 && [...o.cancelText].length <= 4, '按钮最多 4 个字');
        if (modal.consent === 'fail') { if (o.fail) o.fail({}); } else if (o.success) o.success({ confirm: modal.consent === true, cancel: modal.consent !== true });
        if (o.complete) o.complete({});
        return;
      }
      if (modal.cancel && modal.cancel.includes(o.title)) { (o.complete || o.success || (() => {}))({ confirm: false, cancel: true }); return; }
      (o.complete || o.success || (() => {}))({ confirm: true });
    },
    showLoading() {}, hideLoading() {}, showActionSheet() {}, hideShareMenu() {},
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }),
  };
}

function gate(state, store, nav) {
  return load('pages/gate/gate.js', wxStub(store, nav), {
    '../../utils/cloud': { call: async (action) => { assert.strictEqual(action, 'acceptInvite'); state.status = 'active'; return {}; } },
    '../../utils/member': { clearProtected() {}, status: async () => ({ status: state.status, hasProfile: state.hasProfile, name: '小林', uid: 'lin' }) },
  });
}

test('准入页：打开时不清本机数据（正式成员点开邀请链接不丢训练打卡、赛季目标等）；不是正式成员时由 member.status 清（2026-12-03）', async () => {
  const store = { growth_season_goals_v1: { 'lin:2026': { matches: 50 } } }, nav = [];
  let cleared = 0, hidShare = 0;
  const wx = Object.assign(wxStub(store, nav), { hideShareMenu() { hidShare++; } });
  const g = load('pages/gate/gate.js', wx, {
    '../../utils/cloud': { call: async () => ({}) },
    '../../utils/member': { clearProtected() { cleared++; }, status: async () => ({ status: 'active', hasProfile: true, name: '小林', uid: 'lin' }) },
  });
  g.onLoad({ invite: 'abc123' });
  await g.load();
  assert.strictEqual(hidShare, 1, '准入页 onLoad 调用 wx.hideShareMenu');
  assert.strictEqual(g.onShareAppMessage, undefined, '准入页已关闭分享，邀请统一由成员管理发出');
  const gateCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '../pages/gate/gate.json'), 'utf8'));
  assert.strictEqual(gateCfg.enableShareAppMessage, false);
  assert.strictEqual(gateCfg.enableShareTimeline, false);
  const drawXml = fs.readFileSync(path.join(__dirname, '../pages/draw/draw.wxml'), 'utf8');
  assert.ok(/实用网球工具/.test(drawXml) && /球队成员登录/.test(drawXml) && !/记录比赛|私人网球活动管理|用邀请码加入/.test(drawXml), '访客首页默认开放纯本机网球实用工具，不含「记录比赛 / 邀请码」等易误判字眼');
  const gateJs = fs.readFileSync(path.join(__dirname, '../pages/gate/gate.js'), 'utf8').replace(/\/\/.*$/gm, '');
  const gateXml = fs.readFileSync(path.join(__dirname, '../pages/gate/gate.wxml'), 'utf8');
  assert.ok(/球队成员验证/.test(gateJs) && !/私人网球活动管理|成员资格已取消/.test(gateJs));
  assert.ok(/输入球队口令/.test(gateXml) && !/邀请码/.test(gateXml.replace(/<!--[\s\S]*?-->/g, '')));
  const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/.*$/gm, '');
  const membersXml = fs.readFileSync(path.join(__dirname, '../pkg-manage/members/members.wxml'), 'utf8');
  const membersJs = fs.readFileSync(path.join(__dirname, '../pkg-manage/members/members.js'), 'utf8');
  const cloudSrc = fs.readFileSync(path.join(__dirname, '../cloudfunctions/tennis/index.js'), 'utf8');
  assert.ok(/生成球队口令/.test(membersXml) && !/邀请码/.test(noComments(membersXml)) && !/邀请码/.test(noComments(membersJs)) && !/deny\([^)]*邀请/.test(cloudSrc), '成员管理、验证页和云端报错统一叫「球队口令」');
  assert.ok(!/申请加入|提交申请|bindtap="apply"/.test(noComments(gateXml)) && !/applyMember/.test(gateJs), '验证页不提供自助申请（没有口令找管理员要）');
  assert.strictEqual(cleared, 0, '正式成员打开准入页：不清');
  assert.ok(store.growth_season_goals_v1, '本机的赛季目标还在');
  const mem = require('fs').readFileSync(require('path').join(__dirname, '..', 'utils/member.js'), 'utf8');
  assert.ok(/if \(r\.status === 'active'\) wx\.setStorageSync\('member_ok_at', Date\.now\(\)\); else clearOnLeave\(\);/.test(mem), '云端说不是正式成员：照样清');
  assert.ok(/function kickout\(status\) \{\s*clearOnLeave\(\);/.test(mem), '被拦下去准入页：先清');
});

test('邀请码加入：还没设置资料 → 先去资料页；已有资料（例如重新被邀请的老成员）→ 照常进小程序', async () => {
  const store = {}, nav = [];
  const state = { status: 'none', hasProfile: false };
  const g = gate(state, store, nav);
  g.onLoad({});
  await g.load();
  g.setData({ code: 'abc123', name: '小林' });
  await g.accept();
  assert.deepStrictEqual(nav, ['/pkg-manage/profile/profile?from=gate']);

  const nav2 = [], store2 = { after_gate: '/pages/draw-view/draw-view?id=d1' };
  const g2 = gate({ status: 'none', hasProfile: true }, store2, nav2);
  g2.onLoad({});
  await g2.load();
  g2.setData({ code: 'abc123', name: '小林' });
  await g2.accept();
  assert.deepStrictEqual(nav2, ['/pages/draw-view/draw-view?id=d1'], '有资料：直接回到分享的活动');

  // 老成员回到准入页（状态已经是正式成员，不是刚用邀请码加入）：不强行带去资料页
  const nav3 = [];
  const g3 = gate({ status: 'active', hasProfile: false }, {}, nav3);
  g3.onLoad({});
  await g3.load();
  g3.enter();
  assert.deepStrictEqual(nav3, ['/pages/draw/draw']);
});

function profile(store, nav, saved, modal, existing) {
  return load('pkg-manage/profile/profile.js', wxStub(store, nav, modal), {
    '../../utils/db': {
      cachedProfile: () => null, getMyProfile: async () => existing || null, myOpenid: async () => 'lin', setShown: async () => {},
      saveMyProfile: async (p) => { saved.push(plain(p)); },
    },
    '../../utils/cloud': { call: async () => ({}) },
    '../../utils/photo': { ownSrc: () => '', peek: () => '', fileOf: () => '', applyMine() {} },
    '../../utils/member': { statusCached: async () => ({ name: '小林' }) },
  }, { getCurrentPages: () => [{}] });
}

test('刚加入的资料页：昵称预填准入时的昵称、性别必选；保存或「稍后再设置」后回到原来要去的页面', async () => {
  const store = { after_gate: '/pages/draw-view/draw-view?id=d1' }, nav = [], saved = [];
  const p = profile(store, nav, saved);
  p.onLoad({ from: 'gate' });
  await tick();
  assert.strictEqual(p.data.fromGate, true);
  assert.match(p.data.tip, /性别/);
  assert.strictEqual(p.data.name, '小林', '昵称预填准入时填的');
  await p.save();
  assert.deepStrictEqual(saved, [], '没选性别不保存');
  p.pickGender({ currentTarget: { dataset: { v: 'f' } } });
  await p.save();
  assert.strictEqual(saved.length, 1); assert.strictEqual(saved[0].gender, 'f'); assert.strictEqual(saved[0].shown, false, '公开展示不默认勾选（问了一次，选了「暂不开启」）');
  await tick(650);
  assert.deepStrictEqual(nav, ['/pages/draw-view/draw-view?id=d1']);
  assert.strictEqual(store.after_gate, undefined);

  // 稍后再设置：不保存，直接进小程序（不强制）
  const nav2 = [], saved2 = [];
  const q = profile({}, nav2, saved2);
  q.onLoad({ from: 'gate' });
  q.later();
  assert.deepStrictEqual(nav2, ['/pages/draw/draw']); assert.deepStrictEqual(saved2, []);

  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{fromGate\}\}"[^>]*bindtap="later">稍后再设置</.test(xml));

  // 平时从「我的」进来编辑：保存后照旧返回
  const nav3 = [];
  const r = profile({}, nav3, []);
  r.onLoad({});
  await tick();
  r.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  await r.save();
  await tick(650);
  assert.deepStrictEqual(nav3, ['tab:/pages/me/me']);
});

test('资料页：第一次建资料没碰过公开展示勾选项，点「完成」温和问一次；开启 / 暂不开启 / 关掉弹窗都照常保存（不强制）', async () => {
  const C = require('../utils/consent');
  const run = async (consent) => {
    const saved = [], modal = { titles: [], consent };
    const p = profile({}, [], saved, modal);
    p.onLoad({});
    await tick();
    assert.strictEqual(p.data.isNew, true); assert.strictEqual(p.data.shown, false, '仍然不默认勾选');
    p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
    await p.save();
    return { p, saved, modal };
  };
  const yes = await run(true);
  assert.deepStrictEqual(yes.modal.titles.slice(0, 1), ['是否开启公开展示？']);
  assert.deepStrictEqual([yes.saved.length, yes.saved[0].shown, yes.p.data.shown], [1, true, true], '选「开启展示」：按同意保存');
  const no = await run(false);
  assert.deepStrictEqual([no.saved.length, no.saved[0].shown, no.p.data.shown], [1, false, false], '选「暂不开启」：照常保存，不拦住');
  const closed = await run('fail');
  assert.deepStrictEqual([closed.saved.length, closed.saved[0].shown], [1, false], '弹窗没弹出来 / 关掉：照常保存');
  assert.strictEqual(no.p.edited.shown, true, '问过了：记为已选择');
  // 说明文字就是完整的知情说明
  const src = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.js'), 'utf8');
  assert.ok(/title: '是否开启公开展示？', content: C\.TEXT, confirmText: '开启展示', cancelText: '暂不开启'/.test(src));
  assert.ok(C.TEXT.length > 20);
});

test('资料页：自己点勾过又取消、已有资料的老成员保存，都不再问；连点「完成」只问一次', async () => {
  // 第一次建资料，自己点勾（弹授权说明，同意）又点掉
  const saved = [], modal = { titles: [], consent: true };
  const p = profile({}, [], saved, modal);
  p.onLoad({}); await tick();
  p.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  await p.toggleShown(); await p.toggleShown();
  assert.strictEqual(p.data.shown, false);
  modal.titles.length = 0;
  await p.save();
  assert.deepStrictEqual(modal.titles.filter((t) => t === '是否开启公开展示？'), [], '主动选过不同意：不再问');
  assert.strictEqual(saved[0].shown, false);
  // 老成员改资料（云端已有资料、没同意）
  const saved2 = [], modal2 = { titles: [], consent: true };
  const q = profile({}, [], saved2, modal2, { name: '小林', gender: 'f', level: 3, shown: false });
  q.onLoad({}); await tick();
  assert.strictEqual(q.data.isNew, false);
  await q.save();
  assert.deepStrictEqual(modal2.titles.filter((t) => t === '是否开启公开展示？'), []);
  assert.deepStrictEqual([saved2.length, saved2[0].shown], [1, undefined], '老成员保存不带授权');
  // 连点「完成」：弹窗还开着时第二次点无效，只问一次、只保存一次
  let answer;
  const saved3 = [], titles3 = [];
  const w = wxStub({}, [], { titles: titles3 });
  w.showModal = (o) => { titles3.push(o.title); if (o.title === '是否开启公开展示？') answer = () => o.success({ confirm: false }); else (o.complete || o.success || (() => {}))({ confirm: true }); };
  const r = load('pkg-manage/profile/profile.js', w, {
    '../../utils/db': { cachedProfile: () => null, getMyProfile: async () => null, myOpenid: async () => 'lin', saveMyProfile: async (x) => { saved3.push(plain(x)); } },
    '../../utils/cloud': { call: async () => ({}) },
    '../../utils/photo': { ownSrc: () => '', peek: () => '', fileOf: () => '', applyMine() {} },
    '../../utils/member': { statusCached: async () => ({ name: '小林' }) },
  }, { getCurrentPages: () => [{}] });
  r.onLoad({}); await tick();
  r.pickGender({ currentTarget: { dataset: { v: 'm' } } });
  const first = r.save(), second = r.save();
  await second;
  assert.deepStrictEqual(titles3, ['是否开启公开展示？'], '只弹一个框');
  answer(); await first;
  assert.strictEqual(saved3.length, 1);
});

test('资料页：只同意过旧版说明的老成员显示「说明已更新 · 查看并确认」，确认后记新版、这一行消失；已同意新版、新成员都看不到', async () => {
  const mk = (existing, sets, opt) => {
    const modal = Object.assign({ titles: [] }, opt && opt.modal);
    const saved = (opt && opt.saved) || [];
    const p = load('pkg-manage/profile/profile.js', wxStub({}, [], modal), {
      '../../utils/db': {
        cachedProfile: () => null, getMyProfile: async () => existing, myOpenid: async () => 'lin',
        setShown: async (v) => { if (opt && opt.fail) throw new Error('网络异常'); sets.push(v); }, saveMyProfile: async (x) => { saved.push(plain(x)); }, fetchPlayersFull: async () => [],
      },
      '../../utils/cloud': { call: async () => ({}) },
      '../../utils/photo': { ownSrc: () => '', peek: () => '', fileOf: () => '', applyMine() {} },
      '../../utils/member': { statusCached: async () => ({ name: '小林' }) },
    }, { getCurrentPages: () => [{}] });
    return { p, modal };
  };
  const sets = [];
  const { p, modal } = mk({ name: '小林', gender: 'm', shown: true }, sets);
  p.onLoad({});
  await tick();
  assert.deepStrictEqual([p.data.shown, p.data.shownOld], [true, true]);
  await p.confirmNew();
  assert.deepStrictEqual(modal.titles, ['公开展示说明更新']);
  assert.deepStrictEqual(sets, [true], '确认：按新版说明写入（db.setShown 带上版本）');
  assert.deepStrictEqual([p.data.shown, p.data.shownOld], [true, false]);
  for (const ex of [{ name: '小林', gender: 'm', shown: true, shownVer: 2 }, { name: '小林', gender: 'm', shown: false }, null]) {
    const r = mk(ex, []);
    r.p.onLoad({});
    await tick();
    assert.strictEqual(r.p.data.shownOld, false, JSON.stringify(ex));
  }
  // 点「取消」、网络失败：什么都不改，这一行还在（小程序里照常展示）
  const v1 = { name: '小林', gender: 'm', shown: true };
  for (const opt of [{ modal: { cancel: ['公开展示说明更新'] } }, { fail: true }]) {
    const s2 = [];
    const r = mk(v1, s2, opt);
    r.p.onLoad({});
    await tick();
    assert.strictEqual(await r.p.confirmNew(), false);
    assert.deepStrictEqual([s2, r.p.data.shown, r.p.data.shownOld], [[], true, true], JSON.stringify(opt));
  }
  // 老成员没点「查看并确认」、只改了昵称保存：不带授权（不会被悄悄记成新版）
  const saved = [];
  const e = mk(v1, [], { saved });
  e.p.onLoad({});
  await tick();
  e.p.setData({ name: '小林2' });
  await e.p.save();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].shown, undefined);
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{shown && shownOld\}\}" class="cs-new"/.test(xml) && /bindtap="confirmNew">查看并确认</.test(xml));
});

test('资料页：未勾选公开展示时卡片和勾选框有淡紫描边提示，勾上后去掉', () => {
  const xml = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxml'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.wxss'), 'utf8');
  assert.ok(xml.indexOf(`<view class="card consent {{shown ? '' : 'cs-off'}}">`) >= 0);
  assert.ok(/\.consent\.cs-off \{[^}]*border/.test(css) && /\.cs-off \.cbox \{[^}]*border-color/.test(css));
});

test('资料页：第一次建资料、开了公开展示、没选照片，保存后轻轻问一次要不要加照片；不开展示、已有资料、带了照片都不问', async () => {
  const run = async (consent, addNow, existing) => {
    const saved = [], nav = [], modal = { titles: [], consent, cancel: addNow ? [] : ['资料已保存'] };
    const p = profile({}, nav, saved, modal, existing);
    let sheet = 0;
    p.photoMenu = () => { sheet++; };
    p.onLoad({});
    await tick();
    p.pickGender({ currentTarget: { dataset: { v: 'f' } } });
    await p.save();
    await tick(650);
    return { saved, nav, titles: modal.titles, sheet };
  };
  const later = await run(true, false);
  assert.ok(later.titles.includes('资料已保存'), '开了展示、没照片：问一次');
  assert.deepStrictEqual([later.saved.length, later.sheet, later.nav], [1, 0, ['tab:/pages/me/me']], '「以后再说」：照常保存、照常返回');
  const now = await run(true, true);
  assert.deepStrictEqual([now.saved.length, now.sheet, now.nav], [1, 1, []], '「添加照片」：资料照常保存，留在资料页打开选照片');
  const off = await run(false, true);
  assert.ok(!off.titles.includes('资料已保存'), '没开公开展示：不问（传了别人也看不到）');
  assert.deepStrictEqual(off.nav, ['tab:/pages/me/me']);
  const old = await run(true, true, { name: '小林', gender: 'f', shown: true, shownVer: 2 });
  assert.ok(!old.titles.includes('资料已保存'), '老成员改资料：不问');
  const src = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.js'), 'utf8');
  assert.ok(/confirmText: '添加照片', cancelText: '以后再说'/.test(src));
});

test('「我的」球员卡：缺照片提示条和其他页面同一个组件、同一个判断（Nudge.lacking），球员卡只挡住看别人的主页', () => {
  const src = fs.readFileSync(path.join(__dirname, '../components/player-home/player-home.js'), 'utf8');
  const xml = fs.readFileSync(path.join(__dirname, '../components/player-home/player-home.wxml'), 'utf8');
  assert.ok(/<photo-bar wx:if="\{\{isSelf\}\}" \/>/.test(xml));
  assert.ok(!/photoAsk|askPhoto|hasOwnPhoto/.test(src), '球员卡不另写一套判断');
});

test('报名成功后提醒加照片：只问开了展示、没有照片的本人；每 7 天最多一次、一共 6 次；传过照片再也不问；资料页的询问也算一次；不在启动时弹', async () => {
  const filename = path.resolve(__dirname, '../utils/photo-nudge.js');
  const store = {}, titles = [];
  let own = false;
  const w = {
    getStorageSync: (k) => store[k] || '', setStorageSync: (k, v) => { store[k] = plain(v); },
    showModal(o) { titles.push(o.title); assert.deepStrictEqual([o.confirmText, o.cancelText], ['添加照片', '以后再说']); o.success({ confirm: true }); },
  };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: mod, exports: mod.exports, wx: w,
    require: (id) => (id === './photo' ? { hasOwnPhoto: () => own } : createRequire(filename)(id)),
  });
  const N = mod.exports, DAY = 86400000, T0 = 1e12;
  const me = { _openid: 'a', shown: true };
  assert.strictEqual(N.due({ _openid: 'a', shown: false }, T0), false, '没开公开展示：不问');
  assert.strictEqual(await N.ask(me, T0), true, '第一次：问，选「添加照片」');
  assert.strictEqual(await N.ask(me, T0 + 6 * DAY), false, '7 天内不再问');
  for (let i = 1; i < 6; i++) assert.strictEqual(await N.ask(me, T0 + i * 7 * DAY), true, `第 ${i + 1} 次`);
  assert.strictEqual(await N.ask(me, T0 + 400 * DAY), false, '一共最多 6 次');
  assert.strictEqual(titles.length, 6);

  // 传过照片：再也不问（之后删了照片也不问）
  assert.strictEqual(N.due({ _openid: 'b', shown: true }, T0), true, '换账号：重新计数');
  assert.strictEqual(N.due({ _openid: 'b', shown: true, photo: 'cloud://x' }, T0), false, '看到有照片');
  assert.strictEqual(N.due({ _openid: 'b', shown: true }, T0 + 100 * DAY), false, '删了照片也不再问');
  assert.strictEqual(N.due({ _openid: 'c', shown: true }, T0), true);
  own = true; assert.strictEqual(N.due({ _openid: 'c', shown: true }, T0), false, '照片在检测'); own = false;
  assert.strictEqual(N.due({ _openid: 'c', shown: true }, T0 + 100 * DAY), false, '检测中也算传过');
  N.done('d');
  assert.strictEqual(N.due({ _openid: 'd', shown: true }, T0), false, '资料页上传成功：再也不问');

  N.mark('e', T0);
  assert.strictEqual(N.due({ _openid: 'e', shown: true }, T0 + DAY), false, '资料页刚问过：7 天内报名不再问');
  assert.strictEqual(N.due({ _openid: 'e', shown: true }, T0 + 7 * DAY), true);
  // 退出成员身份时随 clearProtected 清掉（不在 KEEP 里）
  assert.ok(!/photo_nudge/.test(fs.readFileSync(path.join(__dirname, '../utils/member.js'), 'utf8')));
  // 接在报名成功之后、点了跳资料页并打开选照片；启动（app.js）不弹
  const dv = fs.readFileSync(path.join(__dirname, '../pages/draw-view/draw-view.js'), 'utf8');
  assert.ok(/await this\.loadSignups[^\n]*\n[\s\S]{0,200}Nudge\.due\(me\)[\s\S]{0,300}profile\?from=photo/.test(dv));
  assert.ok(!/photo-nudge/.test(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8')));
  const pf = fs.readFileSync(path.join(__dirname, '../pkg-manage/profile/profile.js'), 'utf8');
  assert.ok(/onReady\(\) \{ if \(this\.fromPhoto\) this\.photoMenu\(\); \}/.test(pf));
  assert.ok(/Nudge\.mark\(/.test(pf) && /Nudge\.done\(uid\)/.test(pf));
});

test('登录规范（公开工具模式）：非成员打开首页无缝展示公开网球工具箱而不弹拦截页；使用纯本机工具不被弹走；从受保护页被拦仍去验证页；成为成员后恢复 5 tab', async () => {
  // utils/member.js：受保护页被拦下跳验证页；在首页直接切换为公开工具箱（不弹验证页）；在纯本机工具页留在该页
  const nav = [], calls = [];
  let pages = [{ route: 'pages/index/index', options: {}, data: {} }];
  let st = 'none';
  const mwx = {
    getStorageInfoSync: () => ({ keys: [] }), removeStorageSync() {}, setStorageSync() {},
    reLaunch: (o) => { nav.push(o.url); if (o.complete) o.complete(); },
    hideTabBar: () => calls.push('hide'), showTabBar: (o) => { calls.push('show'); if (o.success) o.success(); },
    showTabBarRedDot() {}, hideTabBarRedDot() {},
  };
  const mfile = path.resolve(__dirname, '..', 'utils/member.js');
  const mod = { exports: {} };
  const mdeps = {
    './memo': { invalidate() {}, get: (k, a, fn) => fn(), put() { return true; }, epoch: () => 0, ANY: '*' }, './alerts': { reset() {}, refresh() {} }, './db': { forget() {} }, './rackets': { refreshBadge() {} },
    './cloud': { call: async () => ({ status: st, uid: 'x' }) },
  };
  vm.runInNewContext(fs.readFileSync(mfile, 'utf8'), { module: mod, exports: mod.exports, require: (id) => mdeps[id] || createRequire(mfile)(id), wx: mwx, getCurrentPages: () => pages, console });
  const M = mod.exports;
  assert.strictEqual(M.isGuest(), false);
  M.kickout('none');
  assert.deepStrictEqual([M.isGuest(), nav.pop()], [true, '/pages/gate/gate?status=none'], '从受保护页被拦下：记为访客、去验证页');
  let enteredGuest = 0;
  pages = [{ route: 'pages/draw/draw', options: {}, data: {}, enterGuest() { enteredGuest++; } }];
  M.kickout('removed');
  assert.deepStrictEqual([nav.length, enteredGuest], [0, 1], '在首页触发非成员校验：不弹去验证页，无缝切到公开网球工具页');
  pages = [{ route: 'pkg-manage/scorer/scorer', options: {}, data: {} }];
  M.kickout('none');
  assert.strictEqual(nav.length, 0, '访客正在使用纯本机工具页：切回前台也不弹走');
  M.showTabs();
  assert.ok(calls.every((c) => c === 'hide'), '访客时标签栏一直藏着');
  st = 'active';
  await M.status();
  assert.strictEqual(M.isGuest(), false, '确认是正式成员：不再是访客');
  calls.length = 0;
  M.showTabs(); M.showTabs();
  assert.deepStrictEqual(calls, ['show'], '进 tab 页时显示回来，只调一次');

  // pages/draw：访客直接显示纯本机网球工具箱，不读缓存、不调受保护的云函数；可直开记分器/排班/配重；「球队成员登录」打开验证页（左上角可返回）；成为成员后恢复正常首页
  const boom = () => { throw new Error('访客不应读取数据'); };
  const dnav = [];
  let guestStatus = 'none', hid = 0;
  const d = load('pages/draw/draw.js', { navigateTo: (o) => dnav.push('to:' + o.url), reLaunch: (o) => dnav.push('re:' + o.url), stopPullDownRefresh() {} }, {
    '../../utils/db': new Proxy({}, { get: () => boom }),
    '../../utils/next-match': new Proxy({}, { get: () => boom }),
    '../../utils/timeline': { isTimeline: () => false },
    '../../utils/member': { isGuest: () => true, hideTabs: () => { hid++; }, status: async () => ({ status: guestStatus }) },
  });
  d.onLoad(); d.onShow(); await tick();
  assert.deepStrictEqual([d.data.guest, d.data.loading, hid >= 1, dnav.length], [true, false, true, 0]);
  d.openTool({ currentTarget: { dataset: { id: 'scorer' } } });
  d.openTool({ currentTarget: { dataset: { id: 'lab' } } });
  d.joinNow();
  assert.deepStrictEqual(dnav, ['to:/pkg-manage/scorer/scorer', 'to:/pkg-tools/racket-lab/racket-lab?tab=tension', 'to:/pages/gate/gate'], '访客可直开工具，点球队成员登录用 navigateTo 可返回');
  guestStatus = 'active';
  d.onShow(); await tick();
  assert.strictEqual(dnav.pop(), 're:/pages/draw/draw', '验证通过了：重新打开正常首页');

  // 访客打开双打排班与装备实验室：不调受保护云函数，工具正常可用
  const mix = load('pkg-tools/mixer/mixer.js', { hideShareMenu() {} }, {
    '../../utils/member': { isGuest: () => true },
    '../../utils/db': new Proxy({}, { get: () => boom }),
  });
  mix.onLoad({ tab: 'mix' });
  mix.quickDemo({ currentTarget: { dataset: { n: '4' } } });
  assert.strictEqual(mix.data.res.count, 4, '访客在排班页可直接按编号速排，不碰云端');

  const lab = load('pkg-tools/racket-lab/racket-lab.js', { hideShareMenu() {} }, {
    '../../utils/member': { isGuest: () => true },
    '../../utils/rackets': new Proxy({}, { get: () => boom }),
    '../../utils/db': new Proxy({}, { get: () => boom }),
  });
  lab.onLoad({ tab: 'tension' });
  assert.deepStrictEqual(plain(lab.data.tabs.map((x) => x.value)), ['compare', 'tension'], '访客在装备实验室仅显示纯本机双拍对比与磅数参考');
  assert.strictEqual(lab.data.tab, 'tension');
  assert.ok(lab.data.tenRes && lab.data.cmp, '访客进入即可计算磅数参考与双拍对比');

  const xml = fs.readFileSync(path.resolve(__dirname, '..', 'pages/draw/draw.wxml'), 'utf8');
  assert.ok(/wx:if="\{\{guest\}\}"/.test(xml) && /bindtap="openTool"/.test(xml) && /bindtap="joinNow">球队成员登录</.test(xml));
  const al = fs.readFileSync(path.resolve(__dirname, '..', 'utils/alerts.js'), 'utf8');
  assert.ok(/const M = require\('\.\/member'\); M\.showTabs\(\); M\.refreshPending\(\);/.test(al), '5 个 tab 页 onShow 都调 applyBadges(true)，在那里显示回标签栏；管理员顺带查新的加入申请');
});

test('冷启动第一帧：本机 24 小时内没确认过是正式成员，首页和工具页直接走公开模式（不读受保护数据）；首页查到其实是正式成员时仅在栈顶才切回正常首页；刚失去成员资格停在工具页时销毁旧页面栈', async () => {
  const boom = () => { throw new Error('第一帧不应读取受保护数据'); };
  const nav = [];
  let st = 'none', hid = 0;
  const d = load('pages/draw/draw.js', { reLaunch: (o) => nav.push(o.url), stopPullDownRefresh() {} }, {
    '../../utils/db': new Proxy({}, { get: () => boom }),
    '../../utils/next-match': new Proxy({}, { get: () => boom }),
    '../../utils/timeline': { isTimeline: () => false },
    '../../utils/member': { isGuest: () => false, knownActive: () => false, hideTabs: () => { hid++; }, status: async () => ({ status: st }) },
  });
  d.onLoad(); d.onShow(); await tick();
  assert.deepStrictEqual([d.data.guest, d.data.loading, hid >= 1, nav.length], [true, false, true, 0], '第一帧就是公开工具页');

  // 1. 冷启动 memberStatus 尚未返回前（isGuest=false 且 knownActive=false），直点排班和装备实验室也不读受保护数据、不露出 3 Tab
  const unverifiedMember = { isGuest: () => false, knownActive: () => false };
  const mix = load('pkg-tools/mixer/mixer.js', { hideShareMenu() {} }, {
    '../../utils/member': unverifiedMember,
    '../../utils/db': new Proxy({}, { get: () => boom }),
  });
  mix.onLoad({ tab: 'mix' });
  mix.quickDemo({ currentTarget: { dataset: { n: '4' } } });
  assert.strictEqual(mix.data.res.count, 4, '冷启动未确认身份进排班：直接按编号速排，不发受保护云请求');

  const lab = load('pkg-tools/racket-lab/racket-lab.js', { hideShareMenu() {} }, {
    '../../utils/member': unverifiedMember,
    '../../utils/rackets': new Proxy({}, { get: () => boom }),
    '../../utils/db': new Proxy({}, { get: () => boom }),
  });
  lab.onLoad({ tab: 'tension' });
  assert.deepStrictEqual(plain(lab.data.tabs.map((x) => x.value)), ['compare', 'tension'], '冷启动未确认身份进装备实验室：只画 2 个纯本机 Tab，不发受保护云请求');
  assert.strictEqual(lab.data.tab, 'tension');

  // 2. 老成员在 guestCheck 返回前已点进子页：不强行拽回首页；返回首页后再切回正常首页
  const savedPages = global.getCurrentPages;
  try {
    st = 'active';
    global.getCurrentPages = () => [d, { route: 'pkg-manage/scorer/scorer' }];
    d.onShow(); await tick();
    assert.strictEqual(nav.length, 0, '已点进工具页时不被异步 guestCheck 硬拽回首页');
    global.getCurrentPages = () => [d];
    d.onShow(); await tick();
    assert.strictEqual(nav.pop(), '/pages/draw/draw', '回到首页栈顶时：重新打开正常首页');
  } finally { global.getCurrentPages = savedPages; }

  // 3. 正式成员停留在工具页（mixer）期间被管理员移除：完整走 check()（fetchStatus 先清 member_ok_at → kickout），必须销毁含受保护数据的旧页面栈并落到干净的公开工具首页
  const store = { member_ok_at: Date.now(), mixer_ladder_v1: { roster: [{ name: '真名' }] }, cache_players: [1], my_openid: 'u1' };
  const mnav = [];
  const pages = [{ route: 'pkg-tools/mixer/mixer', options: {}, data: {} }];
  const mwx = {
    getStorageSync: (k) => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: (k) => { delete store[k]; },
    getStorageInfoSync: () => ({ keys: Object.keys(store) }),
    reLaunch: (o) => { mnav.push(o.url); if (o.complete) o.complete(); },
    hideTabBar() {}, showTabBar() {}, showTabBarRedDot() {}, hideTabBarRedDot() {},
  };
  const mfile = path.resolve(__dirname, '..', 'utils/member.js');
  const mod = { exports: {} };
  const mdeps = {
    './memo': { invalidate() {}, get: (k, a, fn) => fn(), put() { return true; }, epoch: () => 0, ANY: '*' },
    './alerts': { reset() {}, refresh() {} }, './db': { forget() {} }, './rackets': { refreshBadge() {} },
    './cloud': { call: async () => ({ status: 'removed', uid: 'u1' }) },
  };
  vm.runInNewContext(fs.readFileSync(mfile, 'utf8'), { module: mod, exports: mod.exports, require: (id) => mdeps[id] || createRequire(mfile)(id), wx: mwx, getCurrentPages: () => pages, console });
  await mod.exports.check();
  assert.deepStrictEqual(Object.keys(store).sort(), ['my_openid'], '刚被移除的成员：连工具草稿一并清空');
  assert.deepStrictEqual(mnav, ['/pages/draw/draw'], '刚被移除时停在工具页：重开公开工具首页以销毁内存里的球队名单');
  // 之后已纯访客身份再次切回前台：留在工具页、保草稿、不再跳走
  store.mixer_ladder_v1 = { demo: true };
  mnav.length = 0;
  await mod.exports.check();
  assert.deepStrictEqual(Object.keys(store).sort(), ['mixer_ladder_v1', 'my_openid'], '转为纯访客后：工具草稿保留');
  assert.strictEqual(mnav.length, 0, '转为纯访客后：留在工具页不再跳走');
});


test('管理员及时看到新的加入申请（2026-12-05：成员被移除后重新申请，成员管理一直没数字）：tab 页显示时重新查（最多 20 秒一次、只管理员、只查成员状态）；「我的」页和红点用同一份', async () => {
  const store = { is_admin: true, member_ok_at: Date.now() };
  const had = Object.prototype.hasOwnProperty.call(global, 'wx'), old = global.wx;
  let calls = 0, cascade = 0, pending = 1;
  const dots = [];
  global.wx = {
    getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = v; }, removeStorageSync: (k) => { delete store[k]; },
  };
  const offTB = require('../utils/tabbar').watch((st, ev) => { if ('index' in ev) dots.push([ev.on ? 'show' : 'hide', ev.index]); }); // 自绘标签栏（12-13）
  const mp = require.resolve('../utils/member'), cp = require.resolve('../utils/cloud'), rp = require.resolve('../utils/rackets'), ap = require.resolve('../utils/alerts');
  const saved = [cp, rp, ap].map((k) => [k, require.cache[k]]);
  const fake = (k, exports) => { require.cache[k] = { id: k, filename: k, loaded: true, exports }; };
  delete require.cache[mp];
  fake(cp, { call: async () => { calls++; return { uid: 'admin', status: 'active', isAdmin: true, pendingApply: pending }; } });
  fake(rp, { refreshBadge() { cascade++; } });
  fake(ap, { refresh() { cascade++; }, reset() {} });
  const memo = require('../utils/memo');
  memo.invalidate();
  try {
    const M = require(mp);
    // 「我的」页 onShow：角标刷新和页面读取各调一次，只发一次请求
    const t1 = M.refreshPending(), t2 = M.refreshPending();
    assert.strictEqual(t1, t2);
    assert.strictEqual((await t1).pendingApply, 1);
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(dots.pop(), ['show', 4], '有待审核：「我的」红点');
    assert.strictEqual(cascade, 0, '只查成员状态，不顺带刷新球拍、活动 / 战绩角标');
    assert.strictEqual(M.refreshPending(), null, '20 秒内不重复查');
    pending = 2;
    assert.strictEqual((await M.statusCached()).pendingApply, 1, '没到时间：「我的」页用刚查到的那份，不另发请求');
    assert.strictEqual(calls, 1);
    store.is_admin = false;
  } finally {
    offTB();
    memo.invalidate();
    delete require.cache[mp];
    saved.forEach(([k, v]) => { if (v) require.cache[k] = v; else delete require.cache[k]; });
    if (had) global.wx = old; else delete global.wx;
  }
  const me = fs.readFileSync(path.resolve(__dirname, '..', 'pages/me/me.js'), 'utf8');
  assert.ok(/\(await member\.refreshPending\(\)\) \|\| \(await member\.statusCached\(\)\)/.test(me), '「我的」页：管理员的待审核数跟着 refreshPending');
});

test('缺照片一直提醒（2026-12-08 用户要求）：开了公开展示、没有照片的本人在活动首页、活动详情、战绩、排行、「我的」都看到提示条，「我的」tab 挂小红点，传了照片才消失', async () => {
  // lacking()：只看本机已有的数据，不确定时不提醒
  const filename = path.resolve(__dirname, '../utils/photo-nudge.js');
  const st = { active: true, guest: false, tl: false, uid: 'me', own: false, profiles: { me: { name: '阿炜', shown: true } } };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: mod, exports: mod.exports, wx: {},
    require: (id) => ({
      './member': { knownActive: () => st.active, isGuest: () => st.guest },
      './timeline': { isTimeline: () => st.tl },
      './db': { cachedOpenid: () => st.uid, sharedNow: () => null, cachedProfiles: () => st.profiles, profilesOf: () => st.profiles },
      './photo': { hasOwnPhoto: () => st.own },
    })[id] || createRequire(filename)(id),
  });
  const N = mod.exports;
  assert.deepStrictEqual(plain(N.lacking()), { uid: 'me', name: '阿炜' }, '开了展示、没照片：提醒');
  const off = (k, v, why) => { const o = st[k]; st[k] = v; assert.strictEqual(N.lacking(), null, why); st[k] = o; };
  off('own', true, '有照片在检测：不提醒');
  off('active', false, '没确认过成员身份：不提醒');
  off('guest', true, '访客：不提醒');
  off('tl', true, '朋友圈单页：不提醒');
  off('uid', '', '不知道是谁：不提醒');
  off('profiles', { me: { name: '阿炜', shown: true, photo: 'cloud://x' } }, '已有照片：不提醒');
  off('profiles', { me: { name: '阿炜', shown: false } }, '没开公开展示：不提醒（传了别人也看不到）');
  off('profiles', {}, '还没资料：不提醒');

  // 提示条组件：关不掉，传了照片（照片名单变了 / 回到页面）就收起；点了去资料页直接选照片
  const bf = path.resolve(__dirname, '../components/photo-bar/photo-bar.js');
  let def, lack = { uid: 'me', name: '阿炜' }, watched = null;
  const navs = [];
  vm.runInNewContext(fs.readFileSync(bf, 'utf8'), {
    Component: (d) => { def = d; }, console,
    wx: { navigateTo: (o) => { navs.push(o.url); o.complete && o.complete(); } },
    require: (id) => ({ '../../utils/photo-nudge': { lacking: () => lack }, '../../utils/photo': { watch: (fn) => { watched = fn; }, unwatch: (fn) => { if (watched === fn) watched = null; } } })[id],
  });
  const bar = Object.assign({}, def.methods, { data: plain(def.data), setData(o) { Object.assign(this.data, o); } });
  def.lifetimes.attached.call(bar);
  assert.deepStrictEqual([bar.data.on, bar.data.name], [true, '阿炜']);
  lack = null; watched();
  assert.strictEqual(bar.data.on, false, '照片名单变了：收起');
  lack = { uid: 'me', name: '阿炜' }; def.pageLifetimes.show.call(bar);
  assert.strictEqual(bar.data.on, true, '回到页面重新看');
  bar.go();
  assert.deepStrictEqual(navs, ['/pkg-manage/profile/profile?from=photo']);
  def.lifetimes.detached.call(bar);
  assert.strictEqual(watched, null);
  const bx = fs.readFileSync(path.resolve(__dirname, '../components/photo-bar/photo-bar.wxml'), 'utf8');
  assert.ok(/<pl-av class="pb-av" uid="\{\{uid\}\}" name="\{\{name\}\}" \/>/.test(bx), '左边是本人现在的样子');
  assert.ok(!/close|关闭|不再提醒|以后再说/.test(bx), '关不掉');
  assert.ok(/"photo-bar": "\/components\/photo-bar\/photo-bar"/.test(fs.readFileSync(path.resolve(__dirname, '../app.json'), 'utf8')));
  for (const f of ['pages/draw/draw.wxml', 'pages/draw-view/draw-view.wxml', 'pages/index/index.wxml', 'pages/rank/rank.wxml']) {
    assert.ok(/<photo-bar \/>/.test(fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8')), f);
  }

  // 「我的」小红点：缺照片时一直挂着（加入申请没有也挂），传了照片收起
  const store = { member_ok_at: Date.now() };
  const had = Object.prototype.hasOwnProperty.call(global, 'wx'), old = global.wx;
  const dots = [];
  global.wx = {
    getStorageSync: (k) => store[k], setStorageSync: (k, v) => { store[k] = v; }, removeStorageSync: (k) => { delete store[k]; },
  };
  const offTB = require('../utils/tabbar').watch((st, ev) => { if ('index' in ev) dots.push([ev.on ? 'show' : 'hide', ev.index]); }); // 自绘标签栏（12-13）
  const mp = require.resolve('../utils/member'), np = require.resolve('../utils/photo-nudge'), pp = require.resolve('../utils/photo');
  const saved = [mp, np, pp].map((k) => [k, require.cache[k]]);
  const fake = (k, exports) => { require.cache[k] = { id: k, filename: k, loaded: true, exports }; };
  let lacks = true, fn = null;
  delete require.cache[mp];
  fake(np, { lacking: () => (lacks ? { uid: 'me' } : null) });
  fake(pp, { watch: (f) => { fn = f; } });
  try {
    const M = require(mp);
    M.meDot(true);
    assert.deepStrictEqual(dots.pop(), ['show', 4], '缺照片：「我的」红点');
    M.meDot();
    assert.strictEqual(dots.length, 0, '没变化：不重复设');
    lacks = false; fn();
    assert.deepStrictEqual(dots.pop(), ['hide', 4], '传了照片：红点收起');
  } finally {
    offTB();
    delete require.cache[mp];
    saved.forEach(([k, v]) => { if (v) require.cache[k] = v; else delete require.cache[k]; });
    if (had) global.wx = old; else delete global.wx;
  }
  const mem = fs.readFileSync(path.resolve(__dirname, '../utils/member.js'), 'utf8');
  assert.ok(/function clearProtected\(keepTools\) \{[\s\S]*?pendingN = 0;[^\n]*\n  meDot\(true\);\n\}/.test(mem), '退出成员身份 / 换账号：上一个身份的待审核数清零');
  const al = fs.readFileSync(path.resolve(__dirname, '../utils/alerts.js'), 'utf8');
  assert.ok(/M\.meDot\(true\)/.test(al), 'tab 页 onShow 重设');

});

module.exports = T;
