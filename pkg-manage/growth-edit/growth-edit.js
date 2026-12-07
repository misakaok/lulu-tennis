// 成长档案 · 新增 / 编辑一条私人比赛记录（只有本人可见）。
//   比分用记分组件录入（utils/rules.js 校验），胜负由比分算出；备注只能从固定标签里选，没有文字输入。
//   计分方式：按局 / 抢7 / 抢10 / 抢11分（抢分只用于练习赛，可选先到即赢或领先 2 分）；三盘两胜可选决胜盘（正常打盘 / 抢7 / 抢10，抢分决胜要领先 2 分）；
//   比赛状态：正常完赛（按比分判断）/ 未打完 / 我方退赛 / 对方退赛（保存打到哪儿的实际比分），校验和胜负都在 G.scoreOf。
//   保存、删除都经云函数，云端按本人 OPENID 校验记录归属（utils/archive.js）。
const A = require('../../utils/archive');
const G = require('../../utils/growth');
const R = require('../../utils/rules');
const nav = require('../../utils/nav');

const pad = (n) => (n < 10 ? '0' + n : '' + n);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const CFG_KEY = 'growth_rules'; // 记住上次用的局制，只是本机的输入习惯
const pointsValue = (s) => /^\d+$/.test(s) ? Number(s) : NaN;

Page({
  data: {
    id: '', ready: false, error: '', today: '', date: '', type: 'single', kind: 'practice',
    rule: { setGames: 4, noAd: true, bestOf: 1 }, init: [], tags: [], tagOpts: [],
    race: 0, by2: false, decider: 'set', finish: 'normal', points: { a: '', b: '' },
    raceOpts: G.RACE_TO, deciderOpts: Object.keys(G.DECIDERS).map((k) => ({ k, t: G.DECIDERS[k] })),
    finishOpts: Object.keys(G.FINISHES).map((k) => ({ k, t: G.FINISHES[k] })),
    raceHint: '', mtb: false, mtbTo: 10,
    check: { ok: false, msg: '请填写比分' }, saving: false, removing: false,
    maxTags: G.MAX_TAGS,
  },

  onLoad(o) {
    wx.hideShareMenu();
    const id = decodeURIComponent((o && o.id) || '');
    const t = today();
    if (!id) {
      let last = {};
      try { last = wx.getStorageSync(CFG_KEY) || {}; } catch (e) {}
      const cfg = R.normCfg(last);
      this.setData({ today: t, date: t, rule: { setGames: cfg.setGames, noAd: cfg.noAd, bestOf: last.bestOf === 3 ? 3 : 1 }, decider: G.DECIDERS[last.decider] ? last.decider : 'set', ready: true });
      this.syncMode();
      this.refreshTags();
      return;
    }
    wx.setNavigationBarTitle({ title: '编辑记录' });
    this.setData({ id, today: t });
    // 从成长档案点进来：60 秒内存里刚读过的列表（A.peek，不读本机存储）里有这条就直接填好，不等云端
    const pre = A.peek ? A.peek() : null;
    const hit = pre && pre.find((x) => x.id === id);
    if (hit) { this.fill(hit); return; }
    A.list().then((list) => {
      const r = list.find((x) => x.id === id);
      if (!r) { this.setData({ error: '记录不存在，可能已被删除' }); return; }
      this.fill(r);
    }).catch((e) => this.setData({ error: e.message || '读取失败' }));
  },
  fill(r) {
    const race = G.raceOf(r);
    const score = race && r.sets && r.sets[0];
    this.setData({
      date: r.date, type: r.type, kind: r.kind, tags: r.tags || [],
      rule: { setGames: r.setGames === 6 ? 6 : 4, noAd: r.noAd !== false, bestOf: r.bestOf === 3 ? 3 : 1 },
      race: race ? race.to : 0, by2: !!(race && race.by2), decider: G.DECIDERS[r.decider] ? r.decider : 'set',
      finish: G.FINISHES[r.finish] ? r.finish : 'normal',
      points: score ? { a: String(score.a), b: String(score.b) } : { a: '', b: '' },
      init: race ? [] : r.sets || [], ready: true,
    });
    if (!race) this.raw = (r.sets || []).map((s) => Object.assign({}, s));
    this.syncMode();
    this.refreshTags();
    this.refreshCheck();
  },
  // 计分方式、决胜盘变了：比分卡的说明、记分组件的决胜盘
  syncMode() {
    const d = this.data, mtb = !d.race && d.rule.bestOf === 3 && d.decider !== 'set';
    this.setData({
      raceHint: d.race ? `先到 ${d.race} 分${d.by2 ? '并领先 2 分' : ''}的一方获胜` : '',
      mtb, mtbTo: d.decider === 'tb7' ? 7 : 10,
    });
  },

  refreshTags() {
    const on = this.data.tags;
    this.setData({ tagOpts: G.NOTE_TAGS.map((t) => ({ t, on: on.indexOf(t) >= 0 })) });
  },

  onDate(e) { this.setData({ date: e.detail.value }); },
  setType(e) { this.setData({ type: e.currentTarget.dataset.v }); },
  setKind(e) {
    const kind = e.currentTarget.dataset.v;
    this.setData({ kind, race: kind === 'practice' ? this.data.race : 0 });
    this.syncMode();
    this.refreshCheck();
  },
  // data-v：0 = 按局，7 / 10 / 11 = 抢分
  setRace(e) {
    const v = Number(e.currentTarget.dataset.v);
    this.setData({ race: this.data.kind === 'practice' && G.RACE_TO.indexOf(v) >= 0 ? v : 0 });
    this.syncMode();
    this.refreshCheck();
  },
  setBy2(e) { this.setData({ by2: e.currentTarget.dataset.v === '1' }); this.syncMode(); this.refreshCheck(); },
  setDecider(e) { this.setData({ decider: e.currentTarget.dataset.v }); this.syncMode(); this.refreshCheck(); },
  setFinish(e) { this.setData({ finish: e.currentTarget.dataset.v }); this.refreshCheck(); },
  onPoints(e) {
    const points = Object.assign({}, this.data.points, { [e.currentTarget.dataset.side]: e.detail.value });
    this.setData({ points });
    this.refreshCheck();
  },
  onRule(e) { this.setData({ rule: e.detail }); this.syncMode(); },
  onSets(e) { this.raw = e.detail.raw || []; this.refreshCheck(); },
  // 这一页现在的选择（交给 G.scoreOf / G.clean 的字段）
  form() {
    const d = this.data;
    const sets = d.race ? [{ a: pointsValue(d.points.a), b: pointsValue(d.points.b) }] : this.raw || [];
    return {
      setGames: d.rule.setGames, noAd: d.rule.noAd, bestOf: d.rule.bestOf,
      race: d.race || undefined, by2: d.race ? d.by2 : undefined,
      decider: !d.race && d.rule.bestOf === 3 ? d.decider : undefined, finish: d.finish, sets,
    };
  },
  scoreResult() { return G.scoreOf(this.form()); },
  refreshCheck() {
    const res = this.scoreResult();
    if (!res.ok) { this.setData({ check: { ok: false, msg: res.msg } }); return; }
    const f = this.data.finish;
    const sets = !this.data.race && res.won ? `盘分 ${res.won.a}:${res.won.b}，` : '';
    const msg = f === 'unfinished' ? '未打完'
      : f === 'retiredMe' ? '我方退赛，记为我输了'
        : f === 'retiredOpp' ? '对方退赛，记为我赢了'
          : sets + (res.result === 'win' ? '我赢了' : '我输了');
    this.setData({ check: { ok: true, tone: res.result === 'win' ? 'win' : res.result === 'lose' ? 'lose' : '', msg } });
  },
  toggleTag(e) {
    const t = e.currentTarget.dataset.t, tags = this.data.tags.slice(), i = tags.indexOf(t);
    if (i >= 0) tags.splice(i, 1);
    else if (tags.length >= G.MAX_TAGS) { wx.showToast({ title: `最多选 ${G.MAX_TAGS} 个`, icon: 'none' }); return; }
    else tags.push(t);
    this.setData({ tags });
    this.refreshTags();
  },

  async save() {
    if (this.data.saving) return;
    const d = this.data;
    const res = this.scoreResult();
    if (!res.ok) { wx.showToast({ title: res.msg, icon: 'none' }); return; }
    const c = G.clean(Object.assign(this.form(), { date: d.date, type: d.type, kind: d.kind, sets: res.sets, tags: d.tags }), d.today);
    if (!c.ok) { wx.showToast({ title: c.msg, icon: 'none' }); return; }
    this.setData({ saving: true });
    try {
      await A.save(d.id, c.rec);
      try { wx.setStorageSync(CFG_KEY, Object.assign({ decider: d.decider }, d.rule)); } catch (e) {}
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => { if (nav.stillHere(this)) wx.navigateBack(); }, 500); // 这期间自己先返回了就不再多退一层
    } catch (e) {
      wx.showToast({ title: e.message || '保存失败', icon: 'none' });
      this.setData({ saving: false });
    }
  },

  remove() {
    if (!this.data.id || this.data.removing) return;
    wx.showModal({
      title: '删除这条记录？', content: '删除后无法恢复，统计会同步更新。', confirmText: '删除', confirmColor: '#b34d4d',
      success: (r) => {
        if (!r.confirm) return;
        this.setData({ removing: true });
        A.remove(this.data.id).then(() => {
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => { if (nav.stillHere(this)) wx.navigateBack(); }, 500);
        }).catch((e) => { wx.showToast({ title: e.message || '删除失败', icon: 'none' }); this.setData({ removing: false }); });
      },
    });
  },
});
