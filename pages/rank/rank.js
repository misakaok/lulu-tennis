const db = require('../../utils/db');
const R = require('../../utils/rating');
const S = require('../../utils/stats');
const { computeRank } = require('../../utils/rules');
const ID = require('../../utils/ident');
const SE = require('../../utils/season');
const { segSwitch } = require('../../utils/seg'); // 分段切换：先移滑块，这一帧画完再换内容（安卓上不顿）

const EF = require('../../utils/egg-face');
// 档位称号（固定文案，2026-12-07 用户选的趣味内容）：盘数到了 n 就叫这个，从多到少找第一个够的。
//   每个称号一张表情蛋（utils/egg-face.js 的 take1 / take2 / take4 …，键是 k + 门槛）
//   驴棚（2026-12-17 用户要求）：打到抢七叫「磨叽」，5 头以上「驴主」；驴脸是 donkey1 / donkey5
const EGG_TITLES = {
  take: [[4, '蛋王'], [2, '常客'], [1, '尝鲜']],
  give: [[4, '蛋农大户'], [2, '养鸡场'], [1, '开张']],
  donkey: [[5, '驴主'], [1, '磨叽']],
};
const EGG_UNIT = { take: '个', give: '个', donkey: '头' };
const eggTier = (k, n) => (EGG_TITLES[k] || []).find((x) => n >= x[0]) || [0, ''];
const eggTitle = (k, n) => eggTier(k, n)[1];
// 离下一个称号还差几个（两张榜上每一档都写，大家都看得到）：「再吃 1 个封『蛋王』」「再送 2 个升『蛋农大户』」
const eggNext = (k, n) => EGG_TITLES[k].slice().reverse().find((x) => x[0] > n);
const eggHint = (k, n) => {
  const up = eggNext(k, n);
  if (!up) return '已经是最高称号';
  if (k === 'donkey') return `再磨 ${up[0] - n} 头就是「${up[1]}」`;
  return `再${k === 'take' ? '吃' : '送'} ${up[0] - n} 个${up[1] === '蛋王' ? '封' : '升'}「${up[1]}」`;
};
// 称号图鉴（每张榜头上一排）：三张脸 + 门槛（1 个 / 2～3 个 / 4 个以上）
const eggLegend = (k) => EGG_TITLES[k].slice().reverse().map(([min, t], i, a) => {
  const nx = a[i + 1];
  const u = EGG_UNIT[k];
  const range = !nx ? `${min} ${u}以上` : nx[0] - min === 1 ? `${min} ${u}` : `${min}～${nx[0] - 1} ${u}`;
  return { t, face: k + min, range };
});
const EGG_LEGEND = { take: eggLegend('take'), give: eggLegend('give'), donkey: eggLegend('donkey') };
const EGG_AXIS = 5; // 我的蛋账：「净吃 ↔ 净送」轴两头各 5 个，再多停在头上
// 我的蛋账（只给本人看）：净额结算（送出 - 吃下）；一句话标题、称号进度和表情按净额算，底部轴照旧保留原始吃下 / 送出数
function eggMeOf(give, take) {
  const diff = give - take;
  const d = Math.max(-EGG_AXIS, Math.min(EGG_AXIS, diff));
  const pos = 50 + (d / EGG_AXIS) * 50;
  let head, line, face;
  if (!give && !take) { head = '还没碰过蛋'; line = '干干净净，继续保持'; face = 'none'; }
  else if (!diff) { head = '蛋差打平'; line = '吃送抵消，收支平衡'; face = 'even'; }
  else if (diff < 0) {
    const net = -diff;
    const up = eggNext('take', net);
    head = `净吃 ${net} 个蛋`; line = up ? `离「${up[1]}」还差 ${up[0] - net} 个，稳住` : `已经是「${eggTitle('take', net)}」了`; face = 'minus';
  } else {
    const net = diff;
    const up = eggNext('give', net);
    head = `净送 ${net} 个蛋`; line = up ? `再送 ${up[0] - net} 个，升级「${up[1]}」` : `已经是「${eggTitle('give', net)}」了`; face = 'plus';
  }
  return {
    give, take, diff: diff > 0 ? '+' + diff : String(diff), cls: diff > 0 ? 'up' : diff < 0 ? 'down' : '',
    head, line, face, pos, fillL: Math.min(pos, 50), fillW: Math.abs(pos - 50),
  };
}
const PAGE = 10; // 榜单默认显示 10 名，上拉触底每次再加载 10 名
const MORE_MS = 600; // 上拉后先显示跳动的小点，约 0.6 秒再出下一批（2026-12-03 用户嫌一下就出来；成员管理同样）

Page({
  data: {
    // filterSeg / viewSeg 只给选中的样子用（分段的滑块、全部 / 单打 / 双打 / 搭档；点了先动，这一帧画完再换内容，见 utils/seg.js）
    filter: 'all', filterSeg: 'all', sort: 'level', gender: 'all', board: false, seasonless: false, colLbl: '水平', emptyText: '',
    isPair: false, pairSort: 'rate', pairGender: 'all', pairMin: S.PAIR_MIN,
    sorts: [{ label: '按水平', value: 'level' }, { label: '按胜场', value: 'win' }, { label: '冠军', value: 'champ' }, { label: '本月活跃', value: 'active' }, { label: '连胜', value: 'streak' }, { label: '本月进步', value: 'gain' }],
    pairSorts: [{ label: '按胜率', value: 'rate' }, { label: '按胜场', value: 'win' }, { label: '按场次', value: 'played' }],
    genders: [{ label: '不限', value: 'all' }, { label: '男', value: '男' }, { label: '女', value: '女' }],
    pairGenders: [{ label: '不限', value: 'all' }, { label: '男双', value: 'mm' }, { label: '女双', value: 'ff' }, { label: '混双', value: 'mf' }],
    types: [{ label: '全部', value: 'all' }, { label: '单打', value: 'single' }, { label: '双打', value: 'double' }, { label: '搭档', value: 'pair' }],
    eggTypes: [{ label: '全部', value: 'all' }, { label: '单打', value: 'single' }, { label: '双打', value: 'double' }],
    top: [], lead: null, runners: [], stageScope: '生涯 · 全部', ranked: [], more: false, moreLoading: false, totalCount: 0, loading: true, myKey: '',
    season: SE.ALL, seasons: [{ label: '生涯', value: SE.ALL }],
    view: 'level', viewSeg: 'level', cupTick: 0, // 水平排行 / LULU 农场（吃蛋 · 送蛋）/ LULU 积分；cupTick 加一让积分组件重新读取
    eggBoards: [], eggNone: false, eggNoneText: '', eggFlt: '', eggMe: null, // 吃蛋榜、送蛋榜（中间那一栏，两张名单卡，按净额结算，不用领奖台）；eggMe 我的蛋账
    eggFaces: null, eggTicks: Array.from({ length: 2 * EGG_AXIS + 1 }, (x, i) => i * 50 / EGG_AXIS), // 表情蛋图（第一次进这一栏才传，约 15KB）；蛋账轴上的刻度（%）
    fltOpen: false, fltText: '按水平', // 生涯 / 赛季、排序、性别收在「筛选」弹层里，按钮上写当前的选择
  },

  onLoad() {
    wx.hideShareMenu({ fail() {} }); // 战绩、排行、我的（带昵称和战绩）不能转发，菜单里不显示转发；只有活动首页能分享
    this.limit = PAGE;
    // 这次启动已经读到过战绩：直接用内存里的共享数据画（和 load 拿到的同一批数组，没变就不再重算水平分、不再重画），
    //   还没读到过才读本机缓存（2026-12-08 提速）
    const now = db.sharedNow ? db.sharedNow() : null;
    const cm = now ? now.official : db.cachedMatchesOrNull();
    this.matchesKnown = !!cm; // 本机还没有比赛缓存：先不画「我的蛋账」，免得读到之前写「还没碰过蛋」
    this.setSource(cm || [], now ? now.players : db.cachedPlayersFull(), (db.cachedOpenid && db.cachedOpenid()) || (db.cachedProfile() || {})._openid || '');
    this.render();
  },
  onShow() {
    require('../../utils/tabbar').sync(this, 2);
    require('../../utils/alerts').applyBadges(true); // 从非 tab 页回来时补设角标（在非 tab 页设会失败）
    if (this.data.view === 'cup') this.setData({ cupTick: this.data.cupTick + 1 }); // 从补录页回来：积分马上更新
    this.load();
  },
  onPullDownRefresh() { require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    // LULU 积分：只刷新积分，等积分组件读完（onCupLoaded）才停下拉
    if (this.data.view === 'cup') { this.cupPulling = true; this.setData({ cupTick: this.data.cupTick + 1 }); return; }
    this.limit = PAGE; this.stopMore();
    this.load().then(() => { const pool = this.rest || []; this.setData({ ranked: pool.slice(0, this.limit), more: pool.length > this.limit }); wx.stopPullDownRefresh(); }); },
  onCupLoaded() { if (this.cupPulling) { this.cupPulling = false; wx.stopPullDownRefresh(); } },
  setView(e) {
    const v = ['egg', 'cup'].indexOf(e.currentTarget.dataset.v) >= 0 ? e.currentTarget.dataset.v : 'level';
    if (v === this.data.view) return;
    segSwitch(this, { viewSeg: v }, () => {
      const patch = { view: v };
      // LULU 农场按个人吃/送蛋计，不支持「搭档」：若之前在搭档榜切过来，自动切回「全部」
      if (v === 'egg' && this.data.filter === 'pair') { patch.filter = 'all'; patch.filterSeg = 'all'; }
      this.setData(patch);
      if (v !== 'cup') this.render();
    });
  },
  onReachBottom() {
    if (this.data.view !== 'level' || !this.data.more) return;
    this.loadMore();
  },
  loadMore() {
    const pool = this.rest || [];
    if (!this.data.more || !pool.length || this.moreTimer) return; // 正在加载这一批：不重复触发
    this.setData({ moreLoading: true });
    this.moreTimer = setTimeout(() => {
      this.moreTimer = null;
      const cur = this.rest || [];
      if (!cur.length) return;
      const from = this.limit || PAGE;
      this.limit = from + PAGE;
      const patch = { moreLoading: false, more: cur.length > this.limit };
      // 只传新加的这一批（ranked[10]、ranked[11]…），已经显示的名次不再重传；对不上（刚换过数据）就整段重传
      if (this.data.ranked.length === Math.min(from, cur.length)) {
        cur.slice(from, this.limit).forEach((row, k) => { patch['ranked[' + (from + k) + ']'] = row; });
      } else patch.ranked = cur.slice(0, this.limit);
      this.setData(patch);
    }, MORE_MS);
  },
  // 切筛选、下拉刷新回到前 10 名：还没出来的那一批不要了
  stopMore() {
    if (this.moreTimer) { clearTimeout(this.moreTimer); this.moreTimer = null; }
    if (this.data.moreLoading) this.setData({ moreLoading: false });
  },

  async load() {
    const seq = this.loadSeq = (this.loadSeq || 0) + 1;
    try {
      // 只需要自己的用户 ID（本机有缓存），不用每次读一遍个人资料
      // 共享数据（不复制，只读）：数据没变时是同一个数组
      const [m, p, myId] = await Promise.all([db.matchesShared(), db.playersShared(), db.myOpenid().catch(() => this.myId)]);
      if (seq !== this.loadSeq) return;
      // 数据和上次一样（切换 tab、缓存命中）就不重算、不重新渲染
      const wasKnown = this.matchesKnown;
      this.matchesKnown = true;
      if (this.setSource(m, p, myId) || wasKnown === false) this.render();
    } catch (e) {
      if (seq !== this.loadSeq) return;
      console.error(e);
      wx.showToast({ title: '网络异常，显示的是缓存数据', icon: 'none' });
    }
    if (seq === this.loadSeq && this.data.loading) this.setData({ loading: false });
  },

  // 换数据源：水平分只在数据变化时算一次（切换筛选 / 排序、翻页都不重算）。
  // 比较的是数组引用（db.*Shared 数据没变时返回同一个数组）。返回是否有变化
  setSource(matches, players, myId) {
    const src = this.srcRef;
    if (src && src.m === matches && src.p === players && src.id === (myId || '')) return false;
    this.srcRef = { m: matches, p: players, id: myId || '' };
    this.all = matches || []; this.players = players || []; this.myId = myId || '';
    // 水平分始终用全部比赛（单打 + 双打）计算
    this.ratings = R.ratingsOf(this.all, this.players); // 和球员主页、报名名单共用同一次计算（共享数据，只读）
    // 赛季（自然年）：胜负、胜率只看这个赛季的比赛；水平分不分赛季。
    //   只有一个赛季（比赛全在今年）时它和生涯完全一样：不列年份，筛选里也不显示「范围」；选过的赛季没了就回到生涯
    const ys = SE.seasonsIn(this.all);
    const seasons = [{ label: '生涯', value: SE.ALL }].concat(ys.length > 1 ? ys.map((s) => ({ label: s, value: s })) : []);
    if (JSON.stringify(seasons) !== JSON.stringify(this.data.seasons)) {
      const patch = { seasons };
      if (!seasons.some((x) => x.value === this.data.season)) patch.season = SE.ALL;
      this.setData(patch);
    }
    return true;
  },

  // 筛选 / 排序切换
  pick(key, e) { const v = e.currentTarget.dataset.v; this.limit = PAGE; this.stopMore(); this.setData({ [key]: v }); this.render(); },
  setFilter(e) { const v = e.currentTarget.dataset.v; segSwitch(this, { filterSeg: v }, () => { this.limit = PAGE; this.stopMore(); this.setData({ filter: v }); this.render(); }); },
  setSort(e) { this.pick('sort', e); },
  setGender(e) { this.pick('gender', e); },
  setPairSort(e) { this.pick('pairSort', e); },
  setPairGender(e) { this.pick('pairGender', e); },
  setSeason(e) { this.pick('season', e); },
  openFlt() { this.setData({ fltOpen: true }); },
  closeFlt() { this.setData({ fltOpen: false }); },
  noop() {},
  // 「筛选」按钮上的文字：趣味榜单（本月活跃 / 连胜 / 本月进步）不分赛季，不写范围；只有一个赛季（范围只有生涯，弹层里不显示）也不写；
  //   性别不限时不写；LULU 农场没有排序（什么都没选时按钮上只有「筛选 ›」）
  fltTextOf(seasonless, noSort) {
    const d = this.data, label = (list, v) => (list.find((x) => x.value === v) || {}).label || '';
    const season = seasonless || d.seasons.length < 2 ? '' : d.season === SE.ALL ? '生涯' : d.season + ' 赛季';
    if (!noSort && d.view !== 'egg' && d.filter === 'pair') {
      return [season, label(d.pairSorts, d.pairSort), d.pairGender === 'all' ? '' : label(d.pairGenders, d.pairGender)].filter(Boolean).join(' · ');
    }
    return [season, noSort ? '' : label(d.sorts, d.sort), d.gender === 'all' ? '' : d.gender].filter(Boolean).join(' · ');
  },

  // 性别读个人资料：有账号按用户 ID 找，没有账号的按名字；没填（不公开）就不显示
  genderOf() {
    const gUid = {}, gName = {};
    (this.players || []).forEach((x) => { if (x.uid) gUid[x.uid] = x.gender; if (!(x.name in gName)) gName[x.name] = x.gender; });
    return (p) => S.GENDER[String(p.key).indexOf('n:') === 0 ? gName[p.name] : gUid[p.key]] || '';
  },
  // 只显示同意公开展示的球员（players.shown，本人授权；没有账号的旧名字没法授权，也不显示）
  shownOf() {
    const prof = db.profilesOf(this.players || []);
    const shown = (uid) => !!uid && !!prof[uid] && prof[uid].shown === true;
    return { shown, meHidden: !!this.myId && !!prof[this.myId] && !shown(this.myId) };
  },

  // 吃蛋榜、送蛋榜（中间那一栏）：按赛季、单双打、性别筛选，按净额（送出 - 吃下，S.eggNet）抵消结算；
  //   净送 > 0 进送蛋榜、净吃 > 0 进吃蛋榜，打平不上榜；净额一样的放在同一档（表情蛋 + 称号 + 大数字 + 还差几个升级，下面一排名字胶囊），
  //   不用领奖台和奖牌，也不写一串并列名次；每张榜头上一排称号图鉴，这张榜上还没人拿到的称号淡着
  renderEgg() {
    const pool = SE.inSeason(this.all || [], this.data.season);
    const t = S.tally(pool, this.data.filter);
    const net = S.eggNet(t);
    const gender = this.genderOf(), { shown, meHidden } = this.shownOf();
    const people = computeRank(pool, this.data.filter).map((p) => {
      const uid = String(p.key).indexOf('n:') === 0 ? '' : p.key;
      return { key: p.key, uid, name: p.name, gender: gender(p), played: p.played };
    }).filter((p) => shown(p.uid) && (this.data.gender === 'all' || p.gender === this.data.gender));
    // 同一档里场数少的在前（蛋的比例高）
    const rows = (val) => people.filter((p) => val[p.key] > 0).map((p) => Object.assign({}, p, { n: val[p.key] }))
      .sort((x, y) => y.n - x.n || x.played - y.played);
    const groupsOf = (k, list) => {
      const out = [];
      list.forEach((p) => {
        const g = out[out.length - 1];
        if (g && g.n === p.n) g.people.push(p);
        else {
          const [min, tt] = eggTier(k, p.n);
          out.push({ n: p.n, tt, face: k + min, hint: eggHint(k, p.n), people: [p] });
        }
      });
      return out;
    };
    const take = rows(net.take), give = rows(net.give), donkey = rows(S.donkeyNet(t));
    const tb = t.tb || {};
    const rawEgg = people.some((p) => (t.egg[p.key] || 0) > 0 || (t.bagel[p.key] || 0) > 0), rawTb = people.some((p) => (tb[p.key] || 0) > 0);
    const scope = this.data.season === SE.ALL ? '' : '这个赛季';
    // k：take 吃蛋（淡砖红系，色板里给「输」用）/ give 送蛋（黄绿系，赢下一盘算正向）：只给称号、大数字和每档的浅底上色，名字胶囊白底
    //   donkey 驴棚（淡紫系，磨叽不算输也不算赢）：头上多一行规则
    const card = (k, title, list, none, rule) => {
      const groups = groupsOf(k, list);
      const legend = EGG_LEGEND[k].map((x) => Object.assign({ got: groups.some((g) => g.tt === x.t) }, x));
      return { k, t: title, groups, legend, n: list.length, none: scope + none, rule: rule || '', pre: { take: '净吃', give: '净送', donkey: '净' }[k], unit: EGG_UNIT[k] };
    };
    // 我的蛋账：只给本人看自己的（不看公开展示授权和性别筛选），跟着赛季、单双打走；比赛数据读到前不画
    const me = this.myId;
    const eggMe = me && this.matchesKnown !== false ? eggMeOf((t.bagel[me]) || 0, (t.egg[me]) || 0) : null;
    const eggNone = !take.length && !give.length && !donkey.length;
    // 三张榜都空：有驴也被蛋抵掉了 / 只有蛋打平了 / 什么都还没有
    const eggNoneText = scope + (rawTb ? '大家的蛋和驴都抵消打平了' : rawEgg ? '大家的蛋都抵消打平了' : '还没有人吃过蛋，也没人打过抢七');
    const sig = {
      eggBoards: [card('take', '吃蛋榜', take, '暂时没有人净吃蛋'), card('give', '送蛋榜', give, '暂时没有人净送蛋'),
        card('donkey', '驴棚', donkey, '暂时没有人养驴', '打到抢七一盘得一头驴 · 送一个蛋抵一头')],
      eggNone, eggNoneText, eggFlt: this.fltTextOf(false, true), eggMe, meHidden, myKey: this.myId || '',
    };
    const json = JSON.stringify(sig);
    if (json === this.eggSig && this.data.eggFaces) return;
    this.eggSig = json;
    if (!this.data.eggFaces) sig.eggFaces = EF.uris(); // 表情蛋图只在第一次进这一栏时传（只看水平排行的不传）
    this.setData(sig);
  },

  // 黄金搭档榜（双打组合排行，方案 A）：满 3 场入榜，双人都开启公开展示才参与排行
  renderPairs() {
    const pool = SE.inSeason(this.all || [], this.data.season);
    const genderOf = this.genderOf();
    const prof = db.profilesOf(this.players || []);
    const { shown, meHidden } = this.shownOf();
    const pSort = this.data.pairSort || 'rate';
    const pGender = this.data.pairGender || 'all';
    const myId = this.myId || '';

    let list = S.pairRank(pool, S.PAIR_MIN)
      .filter((x) => shown(x.p1.uid) && shown(x.p2.uid))
      .map((x) => {
        const g1 = genderOf(x.p1), g2 = genderOf(x.p2);
        const n1 = (prof[x.p1.uid] && prof[x.p1.uid].name) || x.p1.name;
        const n2 = (prof[x.p2.uid] && prof[x.p2.uid].name) || x.p2.name;
        const kind = g1 && g2 ? (g1 === g2 ? (g1 === '男' ? 'mm' : 'ff') : 'mf') : '';
        return Object.assign({}, x, {
          p1: Object.assign({}, x.p1, { name: n1, gender: g1 }),
          p2: Object.assign({}, x.p2, { name: n2, gender: g2 }),
          label: `${n1} / ${n2}`,
          kind,
          hasMe: !!myId && (x.p1.key === myId || x.p2.key === myId),
        });
      });

    if (pGender !== 'all') list = list.filter((x) => x.kind === pGender);

    if (pSort === 'win') {
      list.sort((a, b) => b.win - a.win || b.rate - a.rate || b.diff - a.diff || b.played - a.played);
    } else if (pSort === 'played') {
      list.sort((a, b) => b.played - a.played || b.rate - a.rate || b.win - a.win || b.diff - a.diff);
    } else {
      list.sort((a, b) => b.rate - a.rate || b.win - a.win || b.diff - a.diff || b.played - a.played);
    }

    list.forEach((x, i) => {
      x.rank = i + 1;
      if (pSort === 'win') { x.mainText = `${x.win} 胜`; x.mainLbl = '搭档胜场'; }
      else if (pSort === 'played') { x.mainText = `${x.played} 场`; x.mainLbl = '搭档场次'; }
      else { x.mainText = `${x.rate}%`; x.mainLbl = '搭档胜率'; }
    });

    const top = list.slice(0, 3);
    const lead = top[0] || null;
    const runners = top.slice(1);
    const rest = list.slice(3);
    const seasonLbl = this.data.season === SE.ALL ? '生涯' : this.data.season + ' 赛季';
    const gLbl = pGender === 'all' ? '' : (this.data.pairGenders.find((g) => g.value === pGender) || {}).label || '';
    const stageScope = [seasonLbl, '黄金搭档', gLbl].filter(Boolean).join(' · ');
    const limit = this.limit || PAGE;
    const scope = this.data.season === SE.ALL ? '' : '这个赛季';
    const emptyText = pGender !== 'all'
      ? `还没有符合条件的${gLbl}搭档（满 ${S.PAIR_MIN} 场入榜）`
      : `${scope}还没有搭档满 ${S.PAIR_MIN} 场的双打组合`;

    this.apply(list, rest, {
      isPair: true,
      top, lead, runners, stageScope,
      ranked: rest.slice(0, limit), more: rest.length > limit, totalCount: list.length,
      myKey: myId, none: !list.length, board: pSort !== 'rate', seasonless: false, meHidden,
      fltText: this.fltTextOf(false),
      colLbl: pSort === 'win' ? '胜场' : pSort === 'played' ? '场次' : '胜率',
      emptyText,
    });
  },

  render() {
    if (this.data.view === 'egg') { this.renderEgg(); return; }
    if (this.data.filter === 'pair') { this.renderPairs(); return; }
    const genderOf = this.genderOf();
    // 趣味榜单（本月活跃 / 连胜 / 本月进步）不分赛季：人从生涯战绩里取，再按榜单数值排
    // 冠军（count）按赛季数次数；它们和趣味榜单一样第一列显示榜单数值、只列数值大于 0 的人
    const sort = this.data.sort, seasonless = sort === 'active' || sort === 'streak' || sort === 'gain';
    const count = sort === 'champ', board = seasonless || count;
    const pool = seasonless ? this.all || [] : SE.inSeason(this.all || [], this.data.season);
    let list = computeRank(pool, this.data.filter).map((p) => {
      const r = this.ratings.players[p.key];
      const level = r ? r.level : R.DEFAULT_LEVEL;
      return Object.assign(p, {
        level, levelText: R.fmt(level), provisional: !r || r.provisional,
        uid: String(p.key).indexOf('n:') === 0 ? '' : p.key,
        gender: genderOf(p),
      });
    });
    if (sort === 'level') {
      // 按水平从高到低（定级中的也一样排；排行页上不标「定级中」）
      list.splice(0, list.length, ...S.rankOrder(list)); // 和报名列表里的「排名」用同一个排序
    }
    if (board) {
      const d = new Date();
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const val = count ? S.tally(pool, this.data.filter)[sort] : S.boards(this.all || [], this.ratings, this.data.filter, month)[sort];
      list.forEach((p) => { p.val = val[p.key] || 0; });
      list = list.filter((p) => p.val > 0).sort((x, y) => y.val - x.val || y.level - x.level);
    }
    // 只显示同意公开展示的球员：名次在过滤后重新排
    const { shown, meHidden } = this.shownOf();
    list = list.filter((p) => shown(p.uid));
    // 按性别筛选（个人资料里填的）：名次在筛选后的榜单里重新排
    if (this.data.gender !== 'all') list = list.filter((p) => p.gender === this.data.gender);
    list.forEach((p, i) => {
      p.rank = i + 1;
      // 领奖台和榜单第一列显示什么：随排序 / 榜单变化
      if (sort === 'active') { p.mainText = p.val + ' 场'; p.mainLbl = '本月'; }
      else if (sort === 'streak') { p.mainText = p.val + ' 连胜'; p.mainLbl = '当前'; }
      else if (sort === 'gain') { p.mainText = R.fmtDelta(p.val); p.mainLbl = '本月'; }
      else if (sort === 'champ') { p.mainText = p.val + ' 次'; p.mainLbl = '冠军'; }
      else if (sort === 'level') { p.mainText = p.levelText; p.mainLbl = '水平'; }
      else { p.mainText = p.rate + '%'; p.mainLbl = '胜率'; }
      p.colText = board ? p.mainText : p.levelText;
    });
    const top = list.slice(0, 3);
    const lead = top[0] || null;
    const runners = top.slice(1);
    const rest = list.slice(3);
    // 顶部播报卡的范围标签：赛季（多赛季时标出；趣味榜不分赛季）· 全部/单打/双打（· 性别）
    const typeLbl = (this.data.types.find((x) => x.value === this.data.filter) || {}).label || '全部';
    const seasonLbl = seasonless ? '' : (this.data.season === SE.ALL ? '生涯' : this.data.season + ' 赛季');
    const genderLbl = this.data.gender === 'all' ? '' : this.data.gender;
    const stageScope = [seasonLbl, typeLbl, genderLbl].filter(Boolean).join(' · ');
    // 榜单从第 4 名起排（前三名在上方紧凑播报台展示，零重复）；先显示前 limit 名，滑到底再加载
    const limit = this.limit || PAGE;
    const scope = this.data.season === 'all' ? '' : '这个赛季';
    const emptyText = sort === 'active' ? '这个月还没有比赛' : sort === 'streak' ? '现在没有人在连胜' : sort === 'gain' ? '这个月还没有人涨分'
      : sort === 'champ' ? scope + '还没有人拿过冠军'
      : scope ? '这个赛季还没有比赛' : '还没有比赛数据';
    this.apply(list, rest, {
      isPair: false,
      top, lead, runners, stageScope,
      ranked: rest.slice(0, limit), more: rest.length > limit, totalCount: list.length, myKey: this.myId || '', none: !list.length, board, seasonless, meHidden,
      fltText: this.fltTextOf(seasonless),
      colLbl: sort === 'active' ? '本月' : sort === 'streak' ? '连胜' : sort === 'gain' ? '涨幅' : sort === 'champ' ? '冠军' : '水平',
      emptyText: this.data.gender !== 'all' && !list.length ? '没有符合条件的球员' : emptyText,
    });
  },

  // 把算好的榜单画上去：内容和已经画着的一样就不再 setData（2026-12-05 安卓打开排行页「卡一下」）。
  //   播报台不做入场动画（2026-12-06），云端结果变了马上画
  apply(list, rest, payload) {
    this.list = list;
    this.rest = rest;
    const sig = JSON.stringify(payload);
    if (sig === this.appliedSig) return;
    this.appliedSig = sig;
    this.setData(payload);
  },

  // 本人没开启公开展示：点提示条弹出授权说明，同意后马上出现在榜单里
  async openShown() {
    if (await require('../../utils/consent').ask({ cancelText: '暂不', keepOnCancel: true })) this.load();
  },

  // 点球员 → 球员主页（只展示比赛统计）
  // 排行按统计身份：key 不是 'n:' 开头的就是用户 ID
  openPlayer(key) {
    const uid = key && key.indexOf(ID.NAME_KEY) !== 0 ? key : '';
    if (uid && uid === this.myId) { wx.switchTab({ url: '/pages/me/me' }); return; }
    if (!uid) { wx.showToast({ title: '这位球员没有绑定账号', icon: 'none' }); return; }
    wx.navigateTo({ url: '/pages/player/player?uid=' + encodeURIComponent(uid) });
  },
  tapPlayer(e) {
    this.openPlayer(e.currentTarget.dataset.key || '');
  },
  // 点双打组合 → 选择查看哪位搭档的主页
  tapPair(e) {
    const key = e.currentTarget.dataset.key || '';
    const item = (this.list || []).find((x) => x.key === key);
    if (!item || !item.p1 || !item.p2) return;
    const ps = [item.p1, item.p2];
    const items = ps.map((p) => (p.uid && p.uid === this.myId ? '我的主页' : `查看 ${p.name} 的主页`));
    wx.showActionSheet({
      itemList: items,
      success: (r) => {
        const pick = ps[r.tapIndex];
        if (pick) this.openPlayer(pick.key);
      },
    });
  },
});
