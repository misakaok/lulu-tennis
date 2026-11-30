// 管理员代报名 / 创建活动「先加入的球友」多选弹层的纯逻辑（不依赖 wx，两页共用）
//   单人模式：勾选多人，tag 显示选中顺序号（'1'、'2'…）；
//   配对模式（双打且非四人轮换）：选完一队回到主界面接着选，tag 显示「第 N 队」，点已选的人撤掉整队

function row(a, b) {
  const who = b ? [a, b] : [a];
  return {
    key: a.uid,
    ids: who.map((m) => m.uid),
    who: who.map((m) => m.name),
    playerId: a.uid,
    partnerId: b ? b.uid : '',
    text: who.map((m) => m.name).join(' / '),
    names: who.map((m) => m.name).join('、'),
  };
}

// 给主界面生成 member-sheet 的 list（保持 pool 顺序；同一条目的两人共享同一顺序号）
function listOf(pool, rows, pair) {
  const order = {};
  (rows || []).forEach((r, i) => (r.ids || []).forEach((id) => { order[id] = i + 1; }));
  return (pool || []).map((m) => {
    const n = order[m.uid] || 0;
    return {
      uid: m.uid,
      name: m.name,
      g: m.g || '',
      on: !!n,
      tag: n ? (pair ? `第 ${n} 队` : String(n)) : '',
    };
  });
}

// 去掉含 uid 的那一条；不含就原样返回同一数组引用，方便调用方判断原本是否选中
function without(rows, uid) {
  const list = rows || [];
  if (!list.some((r) => (r.ids || []).indexOf(uid) >= 0)) return list;
  return list.filter((r) => (r.ids || []).indexOf(uid) < 0);
}

// 搭档界面可选的人：排除已在队里的人和当前第一位（except）
function free(pool, rows, except) {
  const used = new Set((rows || []).flatMap((r) => r.ids || []));
  return (pool || []).filter((m) => !used.has(m.uid) && m.uid !== except);
}

function subOf(rows, pair, hint) {
  const n = (rows || []).length;
  if (!n) return hint;
  return pair ? `已选 ${n} 队` : `已选 ${n} 人`;
}

module.exports = { row, listOf, without, free, subOf };
