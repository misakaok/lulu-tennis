// 球员主页（看别人）：和「我的」共用 components/player-home。按用户 ID 打开：/pages/player/player?uid=xxx
// 打开的是自己时直接跳到「我的」，保证自己的主页只有一个入口和一份数据。
const db = require('../../utils/db');
const nav = require('../../utils/nav');

Page({
  data: { uid: '' },
  onLoad(o) {
    wx.hideShareMenu(); // 球员主页默认不能转发；用户要开放时，名字和照片照样要按公开展示授权来
    const uid = decodeURIComponent(o.uid || '');
    // 第一帧就把 uid 交给 player-home（2026-11-25 用户嫌点球友主页先白一下）：本机记得自己的用户 ID 就同步判断是不是自己，
    // 不等 myOpenid；本机不记得的先照常显示，后台确认是自己再跳「我的」
    const cachedMe = (db.cachedOpenid && db.cachedOpenid()) || '';
    if (uid && cachedMe && uid === cachedMe) { wx.switchTab({ url: '/pages/me/me' }); return; }
    this.setData({ uid });
    const p = (db.cachedProfiles ? db.cachedProfiles() : {})[uid];
    const title = (x) => { if (x && x.name && x.name !== this.shownName) { this.shownName = x.name; wx.setNavigationBarTitle({ title: x.name + ' 的主页' }); } };
    title(p);
    // 本机没有这个人、或昵称改过：云端资料读到后补上（和 player-home 是同一次请求）
    if (uid && db.playersShared) db.playersShared().then((ps) => { if (nav.stillHere(this)) title(db.profilesOf(ps)[uid]); }).catch(() => {});
    if (!cachedMe && uid && db.myOpenid) {
      db.myOpenid().then((me) => { if (me && me === uid && nav.stillHere(this)) wx.switchTab({ url: '/pages/me/me' }); }).catch(() => {});
    }
  },
  onPullDownRefresh() { require('../../utils/memo').invalidate(); // 下拉刷新：不用内存缓存
    const c = this.selectComponent('#home');
    Promise.resolve(c ? c.load() : null).then(() => wx.stopPullDownRefresh());
  },
});
