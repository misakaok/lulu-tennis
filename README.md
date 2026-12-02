# LULU 网球

成员制的网球活动小程序（微信小程序 + 云开发，个人主体）：管理员发布活动，成员报名、看对阵、录比分，正式战绩算出水平分、排行和生涯成就，另有 LULU 积分、只给本人看的成长档案和球拍档案，以及场边记分、AA 算账、双打排班等本机工具。

- 规则和约束（审核红线、权限、界面约定）：[`CLAUDE.md`](CLAUDE.md)
- 当前版本、发版步骤、集合与权限、新环境配置：[`docs/项目进度.md`](docs/项目进度.md)

## 开发

```sh
node tests/run.js                     # 全部测试，不用装依赖，约 2 秒
git config core.hooksPath .githooks   # 提交前自动跑测试，不通过不能提交
scripts/sync-shared.sh                # 改了共享文件后同步进云函数
```

共享文件：`utils/rules.js`、`draw.js`、`event.js`、`official.js`、`growth.js`、`racket.js`、`cup.js`，同步到 `cloudfunctions/tennis/shared/`，之后要重新部署云函数 `tennis`。

## 目录

| 目录 | 内容 |
|---|---|
| `pages/` | 主包：5 个 tab（`draw` 活动、`index` 战绩、`rank` 排行、`racket` 球拍、`me` 我的）和活动详情 `draw-view`、球员主页 `player`、准入页 `gate`、停用的挑战书 `challenge` |
| `pkg-manage/` | 分包：创建 / 编辑活动、录分、改分、比赛详情、记一场、场边记分、资料、成员管理、成长档案、LULU 积分补录和明细 |
| `pkg-tools/` | 分包：年度战报、球拍详情 / 编辑 / 记录、装备实验室、配重、AA 算账、双打排班、对阵长图 |
| `components/` | 头像 `pl-av`、球员卡和主页 `player-home`、对阵表 `draw-board`、选人弹层 `member-sheet`、积分榜 `cup-board`、球拍示意图 `rk-art` |
| `utils/` | 前端逻辑；读写一律经 `db.js` → `gateway.js` → 云函数 |
| `cloudfunctions/tennis/` | 唯一的云函数（全部操作和数据网关），`shared/` 是同步过来的共享文件 |
| `tests/` | `run.js` 在内存数据库里跑真实的云函数代码（`mock-cloud.js`） |
| `images/` | 主包图片；分包页用的图放在分包自己的 `images/` |
