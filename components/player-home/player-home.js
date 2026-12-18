// 球员主页（顶部是球员卡）：底部「我的」（自己）和报名名单 / 排行榜点进来的别人主页共用这一个组件和同一套数据。
//   uid：要看的球员的用户 ID。是不是本人由当前登录账号判断，只有本人看得到「编辑资料」。
//   统计数据都按正式战绩自动计算，页面上不能改。
const nav = require('../../utils/nav');
const db = require('../../utils/db');
const PV = require('../../utils/player');
const RT = require('../../utils/rating');
const { setChanged } = require('../../utils/set-changed'); // 云端读完只传变了的字段（安卓上少重画）

const RECENT = 5;
// 交手记录的行和近期比赛一样：亮点标签和对手同一行，最多 2 个（h2hView 每次返回新对象，可以直接改）
const h2hOf = (h) => { if (h) h.rows = PV.inlineTags(h.rows); return h; };

Component({
  options: { addGlobalClass: true },
  properties: {
    uid: { type: String, value: '', observer: 'load' },
    joined: { type: Number, value: 0, observer: 'setJoin' }, // 「我的」页：本人加入 LULU 的时间（memberStatus 的 joinedAt），头卡写「加入 LULU 第 N 天」
    mine: { type: Boolean, value: false }, // 「我的」页：不显示近期比赛（生涯成就里留一个「全部比赛」入口）；球风与年度数据的入口交给页面的入口列表（summary 事件）
  },
  data: {
    loaded: false, cached: false, isSelf: false, view: null, recent: [], form: [], total: 0, allBadges: false, h2h: null, rivals: null,
    badgeSheet: false, badgeOnlyGot: false, sheetBadges: [], // 「我的」页生涯成就底部弹层（按需传 21 枚徽章，平时不占 setData）
    joinDays: 0, // 「我的」页：加入 LULU 第几天
    statsKnown: false, // 比赛数据真的读到了（本机有缓存或云端读完）：才能断定「没打过正式比赛」，收起球员卡的数据框
    report: null, // 球风与年度数据二级页入口摘要
    simOpen: false, simGames: 6, simPresets: [], simIdx: 2, simRes: null, // 别人的主页：「如果和 TA 打一场」水平分模拟
  },
  lifetimes: { attached() { if (this.data.uid) this.load(); } },
  pageLifetimes: {
    show() { this.setJoin(); if (this.loadedOnce) this.load(); }, // 编辑资料后回来刷新；过了零点切回来天数跟着变
    hide() { if (this.data.badgeSheet) this.setData({ badgeSheet: false }); }, // 切走 tab 时收起弹层
  },

  methods: {
    // 加入第几天：按北京时间的日期算，加入当天是第 1 天
    setJoin() {
      const t = this.data.joined, day = (ms) => Math.floor((ms + 8 * 3600 * 1000) / 86400000);
      const n = t > 0 ? Math.max(1, day(Date.now()) - day(t) + 1) : 0;
      if (n !== this.data.joinDays) this.setData({ joinDays: n });
    },
    async load() {
      const seq = this.loadSeq = (this.loadSeq || 0) + 1;
      const uid = this.data.uid;
      if (!uid) return;
      this.loadedOnce = true;
      // 第一次打开（还没画过）先用本机缓存画出来；之后切回来不再读本机存储，直接用内存里的数据。
      // 本机有比赛缓存时，「还没有正式比赛」的生涯成就卡也马上显示（cached），不用等云端（2026-11-24 用户嫌「我的」页这块出来慢）；
      // 没有缓存（第一次打开）才等云端读完，免得有比赛的人先闪一下空卡
      // 这次启动已经读到过战绩：直接用内存里的共享数据画，和下面 load 拿到的是同一批数组，没变就不再重算、不再重画（2026-12-08 提速）；
      //   本人 ID 也先用本机记着的（和 myOpenid 读到的一样），交手记录、「编辑资料」第一帧就到位，云端回来不用因为 ID 变了再算一遍
      if (this.myId === undefined) this.myId = (db.cachedOpenid && db.cachedOpenid()) || '';
      if (this.viewUid !== uid) {
        const now = db.sharedNow ? db.sharedNow() : null;
        const cm = now ? now.official : db.cachedMatchesOrNull();
        if (now) this.render(db.profilesOf(now.players), now.players, cm, uid, true);
        else this.render(db.cachedProfiles(), db.cachedPlayersFull(), cm || [], uid, !!cm);
        if (cm && !this.data.cached) this.setData({ cached: true });
      }
      try {
        // 共享数据（不复制，只读）：数据没变时是同一个数组，render 里比较引用就跳过
        const [players, matches, myId] = await Promise.all([
          db.playersShared(), db.matchesShared(), db.myOpenid().catch(() => ''),
        ]);
        if (seq !== this.loadSeq || this.data.uid !== uid) return;
        if (myId) this.myId = myId;
        this.render(db.profilesOf(players), players, matches, uid, true);
      } catch (e) {
        if (seq !== this.loadSeq) return;
        console.error(e);
      }
      if (seq === this.loadSeq) this.setData({ loaded: true });
    },

    render(profiles, players, matches, uid, known) {
      // 数据和上次一样（切换 tab、从子页面返回）就不重算、不重新渲染：比较引用，不把全部数据序列化一遍
      const src = this.srcRef, myId = this.myId || '';
      if (src && src.pf === profiles && src.p === players && src.m === matches && src.uid === uid && src.me === myId) {
        return;
      }
      this.srcRef = { pf: profiles, p: players, m: matches, uid, me: myId };
      const v = PV.playerView(profiles, players, matches, uid);
      const tagsOf = v.tagsOf; delete v.tagsOf; // 全部比赛的亮点标签：只用来算交手记录，不放进 setData
      this.view = v; this.viewUid = uid;
      // 看别人的主页时：我和 TA 的交手记录（按用户 ID）+ 模拟交手底数
      const me = this.myId && this.myId !== uid && profiles ? profiles[this.myId] : null;
      this.simCtx = me && v.profile ? {
        ratings: RT.ratingsOf(matches || [], players || []),
        players: players || [],
        myId: this.myId, myName: me.name, oppId: uid, oppName: v.profile.name,
      } : null;
      const simPatch = this.simCtx ? this.buildSim(this.data.simGames, this.data.simIdx) : { simPresets: [], simRes: null };
      // 球员卡上的比赛等级、场数、胜率直接显示，不再从 0 滚上去（2026-12-06 安卓卡顿）
      // 渲染层只要真正展示的字段：全部比赛与深度图表（含等级走势）放在二级页 pages/report，减轻主页渲染体积；
      // 「我的」页不展示近期比赛与组件内球风卡，21 枚徽章留到点开弹层时再下发（this.careerBadges）
      const shown = Object.assign({}, v);
      delete shown.rows; delete shown.trend; delete shown.heatmap; delete shown.clutch; delete shown.relations; delete shown.partners; delete shown.style;
      // 「我的」页还没设资料：生涯成就照样准备空数据（徽章都没达成），和设了资料还没打比赛一样（2026-12-05 用户选的）
      const fullCareer = this.data.mine && !v.profile ? PV.careerView([], uid, '', [], {}) : shown.career;
      this.careerBadges = fullCareer ? (fullCareer.badges || []) : [];
      if (fullCareer) {
        const sc = Object.assign({}, fullCareer);
        delete sc.seasons;
        if (this.data.mine) delete sc.badges;
        shown.career = sc;
      }
      let report = null;
      if (v.profile && (v.rows.length > 0 || v.trend || v.heatmap || v.relations || v.partners)) {
        const bits = [];
        if (v.heatmap) bits.push(`${v.heatmap.year} 出勤 ${v.heatmap.days} 天`);
        if (v.clutch && v.clutch.tb.played) bits.push(`抢七 ${v.clutch.tb.rate}`);
        if (v.partners && v.partners.best) bits.push(`最佳拍档 ${v.partners.best.name}`);
        report = {
          sub: bits.join(' · '),
          tag: v.style && v.style.unlocked && v.style.tags[0] ? v.style.tags[0]
            : (v.style ? `${v.style.played}/${v.style.need} 场解锁球风` : ''),
          unlocked: !!(v.style && v.style.unlocked),
        };
      } else if (this.data.mine) {
        // 「我的」页：还没资料、还没比赛也显示球风数据入口，点进去是锁着的雷达（2026-12-05 用户选的）；看别人的主页照旧有数据才显示
        report = { sub: '', tag: `${v.style ? v.style.played : 0}/${PV.STYLE_MIN} 场解锁球风`, unlocked: false };
      }
      // 「我的」页球风数据卡：小雷达（白底浅色画法；没解锁是虚线）+ 五个维度的分数（没解锁只给名字，分数和条都空着）；
      //   同一次顺带把近 30 天上场点阵、当前比赛等级与今年场次交给「我的」页 Bento 卡片（零额外请求）
      if (report && this.data.mine) {
        const st = v.style, on = !!(st && st.unlocked);
        report.radar = PV.radarSvgUri(on ? st.axes.map((a) => a.v) : [50, 50, 50, 50, 50], on, true);
        report.axes = ((st && st.axes) || PV.styleView([], '', '').axes).map((a) => ({ k: a.k, l: a.l, v: on ? a.v : 0 }));
        let topAxis = -1, topV = 0;
        if (on) report.axes.forEach((a, i) => { if (a.v > topV) { topV = a.v; topAxis = i; } });
        report.topAxis = topAxis;
        const normalRows = (v.rows || []).filter((r) => r.outcome === 'normal');
        const now = new Date();
        const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
        const ymdOf = (dt) => `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
        const dayCnt = Object.create(null);
        normalRows.forEach((r) => { if (r.date) dayCnt[r.date] = (dayCnt[r.date] || 0) + 1; });
        const dots = [];
        let m30 = 0, d30 = 0;
        for (let i = 29; i >= 0; i--) {
          const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
          const cnt = dayCnt[ymdOf(dt)] || 0;
          if (cnt > 0) { m30 += cnt; d30++; }
          dots.push({ i: 29 - i, lv: cnt >= 2 ? 2 : cnt === 1 ? 1 : 0 });
        }
        const thisYear = String(now.getFullYear());
        const lvNum = v.level && v.level.match && v.level.match !== '待定级' ? Number(v.level.match) : null;
        report.recent30 = { dots, matches: m30, days: d30 };
        report.curLevel = typeof lvNum === 'number' && !isNaN(lvNum) ? lvNum : null;
        report.yearPlayed = normalRows.filter((r) => String(r.date || '').slice(0, 4) === thisYear).length;
      }
      const form = (v.rows || []).filter((r) => r.outcome === 'normal').slice(0, RECENT).map((r, i) => ({ i, w: r.win }));
      const isSelf = !!this.myId && this.myId === uid;
      // 克星 · 苦主：本人的写「你」，别人的写「TA」（和球风数据页同一个口径）
      const cv = v.profile ? v.career : null;
      const rivals = cv ? PV.rivalsView(cv.nemesis, cv.prey, profiles, isSelf ? '你' : 'TA') : null;
      const mine = !!this.data.mine;
      const recentSlice = mine ? [] : v.rows.slice(0, RECENT);
      const patch = Object.assign({
        rivals,
        h2h: me && v.profile ? h2hOf(PV.h2hView(matches, this.myId, me.name, uid, v.profile.name, tagsOf)) : null,
        view: shown, report: mine ? null : report, isSelf, statsKnown: !!known,
        recent: mine ? [] : PV.inlineTags(recentSlice), cols: mine ? { tag: 56, sc: 0 } : PV.rowCols(recentSlice), form, total: v.rows.length,
      }, simPatch);
      if (mine && this.data.badgeSheet) patch.sheetBadges = this.careerBadges;
      setChanged(this, patch);
      // 「我的」页：球风数据与生涯成就的入口在页面的 Bento 网格里（pages/me），把摘要交给页面；点了还是调这里的 openReport / openBadges。
      //   等这一轮更新完再交：第一次画是在组件 attached 里、页面还在初次渲染，这时让页面 setData 会报
      //   「recursive update detected」（2026-12-04 真机调试日志）
      if (mine && this.triggerEvent) {
        const sc = shown.career;
        const career = sc ? { has: !!sc.has, got: sc.got || 0, total: sc.total || 0, pct: sc.pct || 0, titles: (sc.titles || []).length } : null;
        const fire = () => this.triggerEvent('summary', { report, career });
        if (typeof wx !== 'undefined' && wx.nextTick) wx.nextTick(fire); else setTimeout(fire, 0);
      }
    },

    buildSim(setGames, idx) {
      const c = this.simCtx;
      if (!c) return { simPresets: [], simRes: null };
      const sg = setGames === 4 ? 4 : 6;
      const presets = RT.scorePresets(sg).map(([a, b]) => ({ a, b, label: `${a}:${b}` }));
      const i = idx >= 0 && idx < presets.length ? idx : 2;
      const p = presets[i];
      const res = RT.simulateMatch(c.ratings, c.players, {
        aKeys: [c.myId], bKeys: [c.oppId], aNames: [c.myName], bNames: [c.oppName],
        mySide: 'a', myKey: c.myId, gamesA: p.a, gamesB: p.b, setGames: sg,
      });
      return { simGames: sg, simPresets: presets, simIdx: i, simRes: res };
    },
    toggleSim() { this.setData({ simOpen: !this.data.simOpen }); },
    setSimGames(e) {
      const g = Number(e.currentTarget.dataset.g) === 4 ? 4 : 6;
      this.setData(this.buildSim(g, this.data.simIdx));
    },
    pickSim(e) {
      const i = Number(e.currentTarget.dataset.i);
      this.setData(this.buildSim(this.data.simGames, i));
    },
    openReport() {
      if (!this.data.uid) return;
      wx.navigateTo({ url: '/pkg-tools/report/report?uid=' + encodeURIComponent(this.data.uid) });
    },

    toggleBadges() { this.setData({ allBadges: !this.data.allBadges }); },
    openBadges() {
      if (!this.data.view || !this.data.view.career) return;
      this.setData({ badgeSheet: true, badgeOnlyGot: false, sheetBadges: this.careerBadges || [] });
    },
    closeBadges() { if (this.data.badgeSheet) this.setData({ badgeSheet: false }); },
    toggleSheetBadges() { this.setData({ badgeOnlyGot: !this.data.badgeOnlyGot }); },
    noop() {},
    badgeTip(e) {
      const list = this.data.mine ? (this.careerBadges || []) : ((this.data.view && this.data.view.career && this.data.view.career.badges) || []);
      const b = list[e.currentTarget.dataset.i];
      if (b) wx.showToast({ title: `${b.name}：${b.desc}${b.got ? '（已达成）' : '（' + b.progress + '）'}`, icon: 'none' });
    },

    edit() {
      if (!this.data.isSelf) return; // 只有本人能编辑
      wx.navigateTo({ url: '/pkg-manage/profile/profile' });
    },
    openMatch(e) { // 先发出比赛状态请求（比赛详情第一次读取接过去）
      const id = e.currentTarget.dataset.id;
      db.prefetchMatchState(id);
      nav.go('/pkg-manage/match/match?id=' + id);
    },
    // 克星 · 苦主：点了进对方主页（自己就回「我的」）；对方没有账号的不能点
    openRival(e) {
      const u = e.currentTarget.dataset.uid;
      if (!u) return;
      if (this.myId && u === this.myId) wx.switchTab({ url: '/pages/me/me' });
      else nav.go('/pages/player/player?uid=' + encodeURIComponent(u));
    },
    allHistory() { nav.go('/pkg-manage/history/history?uid=' + encodeURIComponent(this.data.uid)); },
  },
});
