// 年度网球战报海报绘制（纯本机 Canvas 2D，整张淡紫硬地，不上传云端、不走微信转发接口）
const W = 750;
const H = 1220;
const FONT = '"PingFang SC", "Helvetica Neue", sans-serif';
// 大数字和页面 .num 同一套字体（iOS 自带 DIN Alternate；安卓没有就退回系统字体）
const NUM = '"DIN Alternate", "Avenir Next Condensed", "Roboto Condensed", "PingFang SC", sans-serif';
const COURT_SRC = '/images/bg-card.jpg'; // 主包里的淡紫硬地纹理，不占分包体积
const NET_SRC = '/images/bg-mine.jpg'; // 主包里的球网和球（战绩页「我的战绩」卡同一张），画在头部
const NET_Y = 312; // 网带上沿；网下面接硬地纹理

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function fitText(ctx, text, maxW) {
  const s = String(text || '');
  if (!maxW || ctx.measureText(s).width <= maxW) return s;
  let out = s;
  while (out.length > 1 && ctx.measureText(out + '…').width > maxW) out = out.slice(0, -1);
  return out + '…';
}

// 五维雷达（白线画在紫色场地上，和球风数据页的雷达同一套：半透白网格、白色数据面、网球黄绿顶点，最强一维的分数用亮黄绿）
function drawRadar(ctx, cx, cy, R, style) {
  const axes = (style && style.axes && style.axes.length === 5)
    ? style.axes
    : [
      { l: '局分压制', v: 0 }, { l: '关键分', v: 0 },
      { l: '硬仗韧性', v: 0 }, { l: '稳定发挥', v: 0 }, { l: '出勤活跃', v: 0 },
    ];
  const unlocked = !!(style && style.unlocked);
  let top = 0;
  for (let i = 1; i < 5; i++) if ((Number(axes[i].v) || 0) > (Number(axes[top].v) || 0)) top = i;
  const pt = (idx, ratio) => {
    const ang = (-90 + idx * 72) * Math.PI / 180;
    return [cx + Math.cos(ang) * R * ratio, cy + Math.sin(ang) * R * ratio];
  };
  const poly = (rs) => {
    ctx.beginPath();
    let on = false;
    rs.forEach((r, i) => { if (r === null) return; const [x, y] = pt(i, r); if (on) ctx.lineTo(x, y); else ctx.moveTo(x, y); on = true; });
    ctx.closePath();
  };
  poly([1, 1, 1, 1, 1]);
  ctx.fillStyle = 'rgba(56, 54, 108, 0.14)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
  ctx.lineWidth = 2;
  ctx.stroke();
  [0.66, 0.33].forEach((r) => {
    poly([r, r, r, r, r]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });
  for (let i = 0; i < 5; i++) {
    const [x, y] = pt(i, 1);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  const rs = unlocked
    ? axes.map((a) => (a.v === null ? null : Math.max(0.18, Math.min(1, (Number(a.v) || 0) / 100)))) // null：这一维没有数据，不画点
    : [0.52, 0.52, 0.52, 0.52, 0.52];
  poly(rs);
  ctx.fillStyle = unlocked ? 'rgba(255, 255, 255, 0.30)' : 'rgba(255, 255, 255, 0.08)';
  ctx.fill();
  ctx.strokeStyle = unlocked ? 'rgba(255, 255, 255, 0.96)' : 'rgba(255, 255, 255, 0.62)';
  ctx.lineWidth = unlocked ? 3 : 2;
  if (!unlocked && ctx.setLineDash) ctx.setLineDash([8, 7]);
  ctx.stroke();
  if (ctx.setLineDash) ctx.setLineDash([]);
  if (unlocked) {
    rs.forEach((r, i) => {
      if (r === null) return;
      const [x, y] = pt(i, r);
      if (i === top) {
        ctx.beginPath();
        ctx.arc(x, y, 13, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(201, 227, 58, 0.34)';
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(x, y, i === top ? 7.5 : 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#C9E33A';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.4;
      ctx.stroke();
    });
  }
  // 轴名和分数写在同一行；底下两个各往外挪 42，不然「稳定发挥 58」「硬仗韧性 71」会连成一串
  const off = [
    [0, -R - 32, 'center'],
    [R * 0.951 + 24, -R * 0.309, 'left'],
    [R * 0.588 + 42, R * 0.809 + 34, 'center'],
    [-(R * 0.588 + 42), R * 0.809 + 34, 'center'],
    [-(R * 0.951 + 24), -R * 0.309, 'right'],
  ];
  axes.forEach((a, i) => {
    const [dx, dy, align] = off[i];
    const tx = cx + dx, ty = cy + dy;
    const val = unlocked ? (a.v === null ? '—' : String(a.v)) : '';
    ctx.font = `600 24px ${FONT}`;
    const lw = ctx.measureText(a.l).width;
    ctx.font = `bold 30px ${NUM}`;
    const vw = val ? ctx.measureText(val).width + 10 : 0;
    const x0 = align === 'left' ? tx : align === 'right' ? tx - lw - vw : tx - (lw + vw) / 2;
    text(ctx, a.l, x0, ty, `600 24px ${FONT}`, 'rgba(255, 255, 255, 0.92)');
    if (val) text(ctx, val, x0 + lw + 10, ty + 1, `bold 30px ${NUM}`, i === top ? '#E2F86A' : '#FFFFFF');
  });
}

function text(ctx, s, x, y, font, color, align) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y);
}

// 2026-12-03 改版（三个方向里用户选的「一整块球场」）：整张图就是项目自己的淡紫硬地纹理（images/bg-card.jpg），
//   白字、白线像场地上的漆线；全图不套白卡片，只有一条烟熏紫玻璃数据条（和球风数据页紫色头卡同一套）。
//   纹理没读到就用品牌渐变 #A3A3CB → #8484B6 兜底。CLAUDE.md「界面配图」里写了战报图是整张铺图的例外
function paint(ctx, annual, genDate, avatarImg, courtImg, netImg) {
  const a = annual || {};
  const year = a.year || String(new Date().getFullYear());
  const M = 48;

  if (courtImg && courtImg.width && courtImg.height && typeof ctx.drawImage === 'function') {
    // 按比例铺满、裁中间（纹理是均匀的，裁哪里都一样）
    const s = Math.max(W / courtImg.width, H / courtImg.height);
    const sw = W / s, sh = H / s;
    ctx.drawImage(courtImg, (courtImg.width - sw) / 2, (courtImg.height - sh) / 2, sw, sh, 0, 0, W, H);
  } else {
    const g0 = ctx.createLinearGradient(0, 0, W, H);
    g0.addColorStop(0, '#A3A3CB');
    g0.addColorStop(1, '#8484B6');
    ctx.fillStyle = g0;
    ctx.fillRect(0, 0, W, H);
  }
  // 头部：球网和网前一颗球（12-03 用户在「现在 / 改后」对比里选的），只画到网的影子下沿；没读到图就画一道白色网带
  if (netImg && netImg.width && netImg.height && typeof ctx.drawImage === 'function') {
    const dw = 800, dh = dw * netImg.height / netImg.width;
    const oy = NET_Y - dh * (500 / 561); // 原图 1000×561，网带上沿在 y=500
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, NET_Y + 30);
    ctx.clip();
    ctx.drawImage(netImg, 0, 0, netImg.width, netImg.height, -25, oy, dw, dh);
    ctx.restore();
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.fillRect(0, NET_Y, W, 8);
  }
  // 光：上面亮一点，越往下越沉，白字更清楚
  const lg = ctx.createLinearGradient(0, 0, 0, H);
  lg.addColorStop(0, 'rgba(255, 255, 255, 0.12)');
  lg.addColorStop(0.32, 'rgba(255, 255, 255, 0)');
  lg.addColorStop(1, 'rgba(56, 54, 108, 0.34)'); // 下半张压深一点，上下有轻重
  ctx.fillStyle = lg;
  ctx.fillRect(0, 0, W, H);

  // 页眉
  text(ctx, 'LULU 网球', M, 58, `bold 26px ${FONT}`, '#FFFFFF');
  text(ctx, `${year} 年度球场战报`, W - M, 58, `600 24px ${FONT}`, 'rgba(255, 255, 255, 0.9)', 'right');

  // 身份。球风标签只在解锁后画（没解锁不画「正式完赛 N/5 场解锁球风」，下面五维球风写了已打几场）；
  //   没有标签那一行时头像、名字、等级整体下移 26，在页眉和球网之间居中
  const tags = (a.style && a.style.unlocked && a.style.tags) ? a.style.tags.slice(0, 3) : [];
  const dy = tags.length ? 0 : 26;
  const avX = M + 52, avY = 146 + dy, avR = 52;
  ctx.beginPath();
  ctx.arc(avX, avY, avR, 0, Math.PI * 2);
  const hexes = String(a.color || '').match(/#[0-9a-fA-F]{3,8}/g);
  if (hexes && hexes.length >= 2 && typeof ctx.createLinearGradient === 'function') {
    const ag = ctx.createLinearGradient(avX - avR, avY - avR, avX + avR, avY + avR);
    ag.addColorStop(0, hexes[0]);
    ag.addColorStop(1, hexes[1]);
    ctx.fillStyle = ag;
  } else {
    ctx.fillStyle = (hexes && hexes[0]) || '#C5C5DA';
  }
  ctx.fill();
  if (avatarImg && avatarImg.width && avatarImg.height && typeof ctx.drawImage === 'function') {
    const iw = avatarImg.width, ih = avatarImg.height;
    const side = Math.min(iw, ih);
    ctx.save();
    ctx.beginPath();
    ctx.arc(avX, avY, avR, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(avatarImg, (iw - side) / 2, (ih - side) / 2, side, side, avX - avR, avY - avR, avR * 2, avR * 2);
    ctx.restore();
  } else {
    text(ctx, a.initial || '球', avX, avY + 1, `bold 46px ${FONT}`, '#FFFFFF', 'center');
  }
  ctx.beginPath();
  ctx.arc(avX, avY, avR, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = 4;
  ctx.stroke();

  // 比赛等级：数字（2.50 / 3.67）用大号 DIN；「待定级」这类文字用小号；先量右列宽度，保证左列长昵称留出 24px 间距不贴边
  const lvStr = String(a.level || '待定级');
  const isNumLv = /^\d/.test(lvStr);
  ctx.font = isNumLv ? `bold 104px ${NUM}` : `bold 44px ${FONT}`;
  const lvW = ctx.measureText(lvStr).width;
  const nameMaxW = Math.max(180, Math.min(290, W - M - lvW - 24 - (M + 130)));

  ctx.font = `bold 44px ${FONT}`;
  text(ctx, fitText(ctx, a.name || 'LULU 球友', nameMaxW), M + 130, avY - 20, `bold 44px ${FONT}`, '#FFFFFF');
  ctx.font = `24px ${FONT}`;
  text(ctx, fitText(ctx, a.tier || a.headline || '', nameMaxW), M + 130, avY + 28, `24px ${FONT}`, 'rgba(255, 255, 255, 0.94)');

  if (isNumLv) text(ctx, lvStr, W - M, avY - 8, `bold 104px ${NUM}`, '#FFFFFF', 'right');
  else text(ctx, lvStr, W - M, avY + 6, `bold 44px ${FONT}`, '#FFFFFF', 'right'); // 文字比数字矮，往下靠近「比赛等级」
  text(ctx, '比赛等级', W - M, avY + 50, `24px ${FONT}`, 'rgba(255, 255, 255, 0.94)', 'right');

  // 球风标签（正向，网球黄绿）
  let tagX = M;
  tags.forEach((t) => {
    ctx.font = `bold 24px ${FONT}`;
    const tw = ctx.measureText(t).width + 40;
    if (tagX + tw > W - M) return;
    roundRect(ctx, tagX, 228, tw, 46, 23);
    ctx.fillStyle = '#C9E33A';
    ctx.fill();
    text(ctx, t, tagX + 20, 251, `bold 24px ${FONT}`, '#2E3600');
    tagX += tw + 12;
  });

  // 年度四个数字：全图唯一的玻璃数据条（烟熏冷紫 0.16，和页面头卡同款）
  const sy = 362, sh = 144, sw = W - 2 * M;
  roundRect(ctx, M, sy, sw, sh, 28);
  ctx.fillStyle = 'rgba(56, 54, 108, 0.16)';
  ctx.fill();
  const sg = ctx.createLinearGradient(0, sy, 0, sy + sh);
  sg.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
  sg.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  const cells = [
    { n: String(a.played || 0), l: '年度场数' },
    { n: a.rate || '—', l: '年度胜率', hi: !!a.played }, // 没打过的「—」不算正向，不给黄绿
    { n: String(a.days || 0), l: '出勤天数' },
    { n: String(a.bestStreak || 0), l: '最长连胜' },
  ];
  const cw = sw / 4;
  cells.forEach((c, i) => {
    const cx = M + cw * i + cw / 2;
    if (i) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fillRect(M + cw * i, sy + 38, 1.5, sh - 76);
    }
    text(ctx, c.n, cx, sy + 62, `bold 62px ${NUM}`, c.hi ? '#E2F86A' : '#FFFFFF', 'center');
    text(ctx, c.l, cx, sy + 112, `24px ${FONT}`, 'rgba(255, 255, 255, 0.94)', 'center');
  });

  // 分区只靠场地白线
  const courtLine = (y) => {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.fillRect(M, y - 2, W - 2 * M, 4);
  };

  courtLine(538);
  text(ctx, '五维球风', M, 578, `bold 30px ${FONT}`, '#FFFFFF');
  const stSub = a.style && a.style.unlocked
    ? `按 ${a.style.played} 场完赛计算`
    : `已打 ${(a.style && a.style.played) || 0} / ${(a.style && a.style.need) || 5} 场`;
  text(ctx, stSub, W - M, 578, `600 24px ${FONT}`, 'rgba(255, 255, 255, 0.94)', 'right');
  drawRadar(ctx, W / 2, 748, 108, a.style);

  // 年度亮点：两行两列，只用细线分格；名称和说明一行，数值单独一行（放不下被截断过）
  courtLine(898);
  text(ctx, `${year} 年度亮点`, M, 938, `bold 30px ${FONT}`, '#FFFFFF');
  text(ctx, `${a.win || 0} 胜 ${a.lose || 0} 负`, W - M, 938, `600 24px ${FONT}`, 'rgba(255, 255, 255, 0.94)', 'right');
  const tiles = [
    { k: '年度总得局', v: `${a.gamesWon || 0} 局`, s: `失 ${a.gamesLost || 0} 局` },
    { k: '最活跃月份', v: a.bestMonth || '待刷新', s: a.days ? `共出勤 ${a.days} 天` : '今年暂未出勤' },
    { k: '抢七表现', v: a.tbRate || '暂无', s: a.tbSub || '未打到抢七' },
    a.bestMate
      ? { k: '最佳拍档', v: a.bestMate.name, s: `搭档胜率 ${a.bestMate.rate}%` }
      : a.mostOpp
        ? { k: '常打对手', v: a.mostOpp.name, s: `${a.mostOpp.win} 胜 ${a.mostOpp.lose} 负` } // 原来写「交手 N 场 · W胜L负」，放不下被截断；场数就是胜负相加
        : { k: '球场节奏', v: `${a.played || 0} 场`, s: '继续保持手感' },
  ];
  const gy = 966, gw = W - 2 * M, rh = 86;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.fillRect(M + gw / 2, gy + 10, 1.5, rh * 2 - 20);
  ctx.fillRect(M, gy + rh, gw, 1.5);
  tiles.forEach((t, i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const x = M + col * (gw / 2) + (col ? 28 : 0), y = gy + row * rh;
    const cwid = gw / 2 - 28;
    text(ctx, t.k, x, y + 24, `22px ${FONT}`, 'rgba(255, 255, 255, 0.94)');
    ctx.font = `22px ${FONT}`;
    text(ctx, fitText(ctx, t.s, cwid - 130), x + cwid, y + 24, `22px ${FONT}`, 'rgba(255, 255, 255, 0.94)', 'right');
    ctx.font = `bold 32px ${FONT}`;
    text(ctx, fitText(ctx, t.v, cwid), x, y + 60, `bold 32px ${FONT}`, '#FFFFFF');
  });

  // 底线：全图最粗的一条线，页脚写在线下
  ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.fillRect(0, 1166, W, 6);
  text(ctx, `LULU 网球 · 正式比赛自动统计${genDate ? ' · ' + genDate : ''}`, W / 2, 1196, `22px ${FONT}`, 'rgba(255, 255, 255, 0.94)', 'center');
  ctx.textAlign = 'left';
}

function loadImage(canvas, src) {
  if (!src || !canvas || typeof canvas.createImage !== 'function') return Promise.resolve(null);
  return new Promise((ok) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); ok(v); } };
    const timer = setTimeout(() => finish(null), 3000);
    try {
      const img = canvas.createImage();
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      img.src = src;
    } catch (e) { finish(null); }
  });
}

async function loadAvatar(canvas, opt) {
  if (!opt || !canvas || typeof canvas.createImage !== 'function') return null;
  const src = typeof opt === 'string' ? opt : (opt.src || '');
  const fileID = typeof opt === 'object' ? (opt.fileID || '') : '';
  if (src) {
    const img = await loadImage(canvas, src);
    if (img) return img;
    // 部分旧基础库不支持直接用远程 https 链接画布渲染，尝试转本机临时文件
    if (/^https?:\/\//i.test(src) && typeof wx !== 'undefined' && typeof wx.downloadFile === 'function') {
      const tmp = await new Promise((ok) => {
        wx.downloadFile({
          url: src,
          success: (r) => ok(r && r.statusCode === 200 ? r.tempFilePath : ''),
          fail: () => ok(''),
        });
      });
      if (tmp) {
        const img2 = await loadImage(canvas, tmp);
        if (img2) return img2;
      }
    }
  }
  if (fileID && /^cloud:\/\//i.test(fileID) && typeof wx !== 'undefined' && wx.cloud && typeof wx.cloud.downloadFile === 'function') {
    const tmp = await new Promise((ok) => {
      wx.cloud.downloadFile({
        fileID,
        success: (r) => ok((r && r.tempFilePath) || ''),
        fail: () => ok(''),
      });
    });
    if (tmp) return loadImage(canvas, tmp);
  }
  return null;
}

async function render(canvas, annual, genDate, avatarOpt) {
  const [avatarImg, courtImg, netImg] = await Promise.all([loadAvatar(canvas, avatarOpt), loadImage(canvas, COURT_SRC), loadImage(canvas, NET_SRC)]);
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  paint(ctx, annual, genDate, avatarImg, courtImg, netImg);
  const r = await new Promise((ok, bad) => wx.canvasToTempFilePath({
    canvas, x: 0, y: 0, width: W, height: H, destWidth: W, destHeight: H,
    fileType: 'jpg', quality: 0.92, success: ok, fail: bad,
  }));
  return r.tempFilePath;
}

module.exports = { W, H, paint, render, loadAvatar };
