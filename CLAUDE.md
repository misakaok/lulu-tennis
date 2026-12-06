# CLAUDE.md · LULU 网球（微信小程序 + 云开发）

和用户交流用中文。版本状态、发版步骤、集合与权限见 `docs/项目进度.md`。

这里只写现行规则和约束，每条都是用户确认过的：要改先问用户；写着「不要改回 / 不要加回」的不要再主动提。具体做法看代码和对应测试；决定的经过看 git 历史（`git log -p -- CLAUDE.md`）。

## 审核红线（个人主体）

- **不能有用户生成内容**：个人主体不允许「用户自己写文字、传图片给别人看」（社交-笔记类目，被拒过）。不要加新的自由文字或图片展示；例外只有过了图片检测的球员照片（见「球员照片」）。没照片的显示首字圆（`initialOf` / `colorOf`）；球拍只画示意图；`players.avatar`（没检测过的旧照片）不显示，`saveMyProfile` 原样带回。
- **原因只能选**：改分、拒绝改分、裁定、退赛、弃权、拒绝退赛、撤销、影响后续场次、删除活动、拒绝 / 移除成员、撤下积分站的原因，只从 `E.REASONS` 选（`utils/pick.js` 的 `pick.reason(组名)`，每组最多 6 项）；云端 `cleanReason` 拒绝手写；旧的手写原因下发前过 `E.reasonOf`。小程序里不能有 `<textarea>` 和可输入弹窗（`editable: true`）（`tests/review-surface.test.js`）。
- **内容安全**：比赛名称、地点名称和地址、昵称（资料、准入、邀请）、签表名单都经云端 `msgSecCheck`，只认明确 `pass`；失败、超时、接口无权限一律不保存、不公开。照片走 `mediaCheckAsync`。
- **活动名称与地点**：比赛名称由管理员手动填（界面叫「比赛名称」，默认「M月D日 内部赛」，必填、最多 20 字，云端 `checkedTitle` 检测）；不要改成固定选项、不要按组别 / 形式自动覆盖、不要替换旧名称（都试过，用户要求还原）；手动名称仍可能被认定为用户生成内容，检测通过不等于类目过审；缺名称时 `E.titleOf` 显示「网球活动」。场地只从 `E.COURTS`（1～30 号场）选；坐标存 `draws.location`；地点名称和地址只来自地图选点，`checkedPlace` 检测通过才写 `draws.place`（没通过只存坐标、返回 `placeDropped`），旧的 `location.name` / `address` 不下发。不手写街道地址、场地名称、联系人。创建页「最近使用的地点」（`pkg-manage/utils/places.js`）只从已有活动里取，不建地点表。
- **准入和资料**：准入页只填昵称（最多 10 字，`acceptInvite` 先检测再占用邀请码），没有申请说明，邀请不带备注；资料昵称和 `members.name` 同步。用邀请码刚加入、没资料的先进 `profile?from=gate`（不强制，不要去掉「稍后再设置」）。前端不能添加球员（网关 `players/add` 拒绝）；唯一例外是管理员用成员加入时的昵称替 TA 建资料（见「性别」）。
- **登录规范**（2026-12-04 被拒过：准入页点取消 / 返回无效）：不是正式成员被拦到准入页后，点左上角主页回到活动首页的访客介绍（`member.isGuest()`：和朋友圈单页同一张固定介绍卡 + 「用邀请码加入」，藏起标签栏，不读缓存、不调受保护的云函数），不能再被弹回准入页；访客首页用 `navigateTo` 打开准入页，左上角返回有效；确认是正式成员后恢复标签栏（`tests/gate-profile.test.js`）。
- **申请原因的可见范围**：退赛名单只显示状态和处理方式；改分申请原因只给本场参赛者、申请人和发起人，退赛申请只给本人和发起人（`E.publicDraw` / `E.publicMatch` 不下发原因，前端也防着旧云函数）。原因、处理人和时间在云端留档。
- **分享范围**：能分享的只有活动详情（含「发给球友报名」）、准入页和成员管理的邀请、活动首页 `pages/draw`。活动首页「转发给朋友」和朋友圈都是固定标题和封面（`images/share-home.jpg` / `share-timeline.jpg`），不带活动名、人名。其他页面（球员主页、战绩 / 排行 / 球拍 / 我的 4 个 tab）都关掉：没有 `onShareAppMessage`，`onLoad` 里 `wx.hideShareMenu()`，页面配置关分享（`tests/review-surface.test.js`）。从朋友圈点开是单页模式（场景 1154，`utils/timeline.js`）：`app.js` 不校验成员，首页只显示固定介绍卡，不读缓存、不调云函数；以后给别的页面开朋友圈也照此处理。
- **存图和复制文字**：会离开小程序的只有对阵 / 战果长图（`pkg-tools/draw-poster`）、年度战报图（`pkg-tools/report`，只有本人能生成）、双打排班和升降级冲场的复制文字；存相册（`saveImageToPhotosAlbum` / `showShareImageMenu`）只允许这两个页面。这些地方的名字一律经 `pkg-tools/utils/mask.js`（`Mask.masker`）：没同意最新版公开展示说明的（`C.latest`：`shown === true` 且 `shownVer >= 2`）、认不出账号的旧名字、资料还没读到的都写「球友」（几位时编号「球友1」「球友2」），本人照常。授权只认这次启动后从云端读到的资料（不信本机缓存，核对完才能存，读不到按都没同意）；对阵长图从活动详情点进来时，内存里 60 秒内刚读到的活动、球员资料直接算核对过，马上画带照片的图、能存，后台再核对、有变才重画（2026-12-04 用户选的，不要改回每次先画占位版）。长图里同意了的人画缩略图照片（`<pl-av>` 之外唯一画照片的地方；本人检测中的新照片不外传），整批最多等 `PHOTO_WAIT_MS`。页面上照常显示真名，只换外传的那份；管理员运营统计的 CSV 写真名，用户说先不动。新加存图或复制带名字的文字都照此处理（`tests/review-surface.test.js`、`tests/tools.test.js`）。
- **界面用语**（个人主体不能办赛事，审核会看文字）：用「分组循环、单淘汰、循环＋淘汰、对阵 / 对阵表、场次、进入下一轮、最后一轮 / N 强、规则、参加」，不写「小组赛、淘汰赛、签表、赛程、抽签、出线 / 晋级、决赛 / 半决赛、赛制、参赛、赛事」，也不用「球友圈、圈子、社区、社群、交友」（「加入球友圈」没过审）。形式名用 `E.MODES`、轮次名 `D.roundName`、旧比分的阶段名经 `E.stageText`。「种子」只用在种子设置，说法限「种子选手 / 种子队伍 / N 号种子 / 种子优先轮空 / 种子号」，只出现在 `pkg-manage/draw-new`、`pages/draw-view`、`components/draw-board`，不用「分开排位」。代码、注释、数据字段可以用旧叫法（`tests/review-surface.test.js` 扫描界面文字）。
- **不推送**：不加订阅消息，提醒只在小程序里（tab 角标、卡片标签，见「提醒」）；唯一例外是用户自己点「加到手机日历」写入本机日历。

## 身份、权限与数据

- **身份**只用云端 openid（`cloud.getWXContext().OPENID`），不用昵称、不信客户端传来的身份。管理员只来自环境变量 `ADMIN_OPENIDS`（不做「第一个注册的成为管理员」之类），管理员操作放进 `ADMIN_ONLY`；云函数新操作默认要求正式成员，不随便加进 `PUBLIC`。
- **数据访问**：小程序端不调 `wx.cloud.database()`，一律 `utils/db.js` → `utils/gateway.js` → 云函数 `data` 操作。新集合「仅管理端可读写」，并登记到 `docs/项目进度.md` 的集合表（`tests/cloud.test.js`）；要给前端读写的加进网关白名单（`GW_READ` / `GW_WRITE` / `GW_OPS`）。网关的写只剩 `matches` 新增日常比赛（`players` 一律拒绝），报名、资料、活动、撤销等都走专门的云函数操作、服务端校验字段，不要再开放给网关。
- **可信写入**：云函数写的活动记录没有 `_openid`；`recordedBy`、`rulingSig` 只在记录没有 `_openid` 时可信。
- **成员**：「清空列表」（`clearMemberHistory`）只写 `members.archived` 收起，不删成员记录。不是正式成员的资料带 `left: true`（`markLeft`），所有选人入口都要过滤掉（历史战绩、名字照常显示），云端同样拦（记一场双方、`cleanStructure` 靠资料认出来的人）；已有的报名不动（`tests/cloud.test.js`）。选人一律用底部弹层 `components/member-sheet`，不用系统滚轮列全部成员。
- **文件**：库里只存 fileID，不存临时链接；图片链接由云函数校验资格后发放，30 分钟有效。文档和代码里不写密码、密钥、管理员 openid、临时链接。

## 活动

- **只有管理员发布**：`createDraw` / `generateDraw` / `updateDrawInfo` 在 `ADMIN_ONLY`，旧活动的发起人也不能绕过，不要恢复所有成员发布。只有管理员能改活动信息、删除活动（原因必选），都留档。随机生成对阵要管理员且是发起人；判弃权 / 退赛、裁定改分、处理退赛、单场安排（`setFixtureSlot`）由发起人做。管理员可以代报名（`adminAddSignup`，可多选）、移除报名（`adminRemoveSignup`：只在报名中，一个事务里删并递增 `rosterVersion`，候补自动递补，留档）；补录外部活动时可以在首场录分、登记退赛、积分结算前手动调整对阵（`manageDraw`）。
- **入口先显示**：只决定显示的入口（创建活动、记一场、球员卡、成员管理、积分榜管理员按钮）和创建活动、记一场页：本机 24 小时内确认过身份（`member.knownActive()`，管理员再加 `isAdminLocal()`）就先显示，云端校验在后台、不通过再收起；不要改回等云端才显示（用户嫌慢）。
- **报名中改规则**（`updateDrawSettings`）：保留报名、搭档和积分设置，候补按新名额重算，留档并递增版本；生成对阵时校验版本，对阵生成后规则锁定。
- **组别、名额、候补**：组别 `draws.category`（`m` / `f` / `mixed`）在 `signUp` 按资料性别校验（`E.categoryOf`）；名额 `E.capacityOf`，满了照样能报，候补不存状态、由 `E.waitingOf` 按报名先后实时算（取消后自动递补）；报名情况文字用 `E.signupStatus`（有人候补时空名额不算「还差」）。前后端用同一套函数，不要各写一套。
- **建议水平**（`draws.level`）只作参考、**不限制报名**；选项 `E.LEVELS` 必须和 `utils/rating.js` 的 `SELF_LEVELS` 一致；`updateDrawInfo` 没传 `level`（旧客户端）保留原值、传 `null` 才清空。
- **删除、撤回、置顶**：删除是软删除（`deleted: true`），已录比分保留；5 分钟内活动首页可以撤回（`restoreDraw`，删除的人或管理员，删除时作废的申请恢复）。置顶（`pinDraw`，管理员）只写 `draws.pinnedAt`；按钮用白色、不用红色（红色只给删除、撤销这类危险操作）。
- **单场安排**：`draws.slots[key]` 只由 `setFixtureSlot` 按 `slots.<key>` 单独写；冲突（同一天同一开打时间的同场地 / 同球员）只提示不拦截（`utils/slot-conflict.js`）。活动详情「场地」标签（`utils/court-plan.js`）只读展示，开打时间只认单场 `time`、不拿活动开始时间顶替，至少一场单独排过时间或场地才显示（`tests/court-plan.test.js`）。
- **四人轮转双打**（`mode: 'rotation'`，2026-12-05 由「四人轮换」改名，旧记录的阶段名经 `E.stageText` 换掉）：普通活动，不出冠军、不计积分；4 个个人名额，只能公开报名、每人单独报名；生成时云端 `cleanRotation` 按名单用 `E.rotationPairs` 排三轮，不收前端分队；退赛后没打的轮次判弃权（`tests/rotation.test.js`）。
- **三四名**：2026-12-06 起不再生成（用户要求：活动不需要决出第 3、4 名，不要加回，也不做「去掉 / 恢复」按钮），冠军决出就算打完，4 强负者都算四强。旧活动带着的（`draws.thirdPlace`）只有真打过、有比分的才显示（`E.thirdOn`），照常计入战绩和水平分，但不算最后一轮、不算冠军场；没打的不显示、不算待赛；界面写「第 3、4 名 / 第 3 名 / 第 4 名」，不写「三四名」「季军」（旧记录存的「三四名」显示时经 `E.stageText` 换掉）（`tests/third-place.test.js`）。
- **退赛／弃权筛选**（`utils/withdraw-view.js`）只整理现有退赛名单和场次影响，不新增字段（不做伤病之类）、不显示原因。
- **活动首页卡片**（`pages/draw`）：名称下一行小标签（置顶、组别单双打、积分类别或活动形式），一行时间地点；底部一行叠放前 4 位头像 + 人数：报名中写「11/12 人」，右边只放「✓ 已报名 / 候补中 / 候补 N 人」之一；已出对阵的写「参加中 / 参加过」，不显示冠军；例外是 LULU 积分活动决出冠军后，这一行最右边加黄绿小块「冠军 名字」（2026-12-06 用户要求：有仪式感；不放冠军头像、奖牌），左边照旧是参加的人，「参加过」在它左边。报满右上角状态写「已满」，活动详情头卡也不写「报名中」（第一帧就定好，不要先写再去掉）；提前结束只写在右上角状态。不放报名按钮、「+N」、「还差 N 人」。数据来自云端 `attachSignBrief` 附的 `signBrief`（不下发报名记录本身）（`tests/event-info.test.js`）。
- **我的下一场**：首页选项卡固定「全部活动 / 我的活动 / 我的下一场」，不要加回日历视图。`utils/next-match.js` 只在首页已有数据上算（不逐个请求详情）：上面是下一场（开打时间只认单场 `time`），下面是「我报名的活动」（最多 5 个，生成对阵后换成下一场）；只有报名的活动时不放插画、提示和小标题；有数据没读到时提示网络异常，不显示「暂无下一场」。「加到手机日历」（`buildCal` + `wx.addPhoneCalendar`）由用户确认写入，标题和备注不带人名、用户 ID，不读改删系统日历（`tests/next-match.test.js`）。

## 比分与统计

- **只有一套正式战绩**（`utils/official.js`）：不要新增第二套统计；弃权、退赛、轮空用 `isNormal` 排除。榜单、搭档、交手、等级走势、亮点、赛季（比赛日期的自然年，等级分不分赛季）、生涯成就都是这套战绩上的实时展示，不存库，场数胜负要和 `computeRank` 一致（`tests/career.test.js`）。亮点标签和徽章共用 `utils/highlight.js` 的判断，不要各写一套。
- **统计身份**（`utils/ident.js` 的 `aKeys` / `bKeys`）：有账号按用户 ID，旧记录名字唯一对应账号的算到该账号，否则是 `'n:' + 名字`。查统计按 ID 取（`stats.map[uid]`），只有名字时用 `stats.keyOf(名字)` / `R.levelOf` / `R.ratingOf`，不要直接按名字取。
- **录分即生效**：一个人录了就计入，不要加回「待确认才计入」；确认只用来锁定比分。每次改分都留档（`requests` 里 `type: 'edit'`，活动重新录分也算），新加改分入口不要漏；比分修改记录（`changeLog`）只下发操作人和比分。
- **日常比赛**：正式成员只能录自己参加的（网关校验 `aIds` / `bIds` 含本人），不要去掉这一条；字段由 `cleanDailyMatch` 白名单重建，`winner` 等由服务端算。没锁定的，录入人和参加者能直接改（`editMatchScore`）、能撤销；锁定的不能撤销，改分要对方同意。以前只给管理员录是为审核主动收紧的，现在放开了；活动发布不要跟着放开。
- **活动比分**只经 `recordEventMatch` / `resolveFixture` 写，每场一条；会推翻后续已录分场次的改动要发起人确认影响并选原因。
- **管理员更正和撤销**：`adminFixScore` 更正后锁定（日常比赛在 `verified` 写 `adminSig`、活动比赛写 `rulingSig`，`confirmState` 只认这两个），`revokeMatch` 能撤销任何一场；都不用填原因、都留档。会推翻后续已录分场次时先返回 `needConfirm` 和影响清单，带 `confirmImpact` 才执行。
- **水平分算法**（`utils/rating.js`，按得局率对比赛前预期）：没有「高出对手 0.5 以上赢球不加分」（2026-12-04 去掉：只跌不涨，强手会被一路压低，不要加回）；同场有人还在定级期时，定级完成的一方按「赛前预期里没定级的部分」少算（定级进度 = 已打场数 / 5；搭档按 1/本队人数、每位对手按 1/对方人数计；单打对手第 1 场、双打两位对手都是第 1 场时这场不变化，只有一位新人时按一半），免得新人自评不准抬高对手、拉低搭档；定级中的一方照常全额。战绩列表箭头、走势和「为什么涨分」都用实际变化（到了上下限按没变）（`tests/rating-why.test.js`）。
- **等级显示**：内部按两位小数算，界面一律经 `R.fmt`（0.5 一档）和 `R.fmtDelta`（只显示 ↑ / ↓），不要直接 `toFixed`。
- **名次口径**：球员卡、报名名单、战绩页「我的」的名次都用 `S.playerStats` 的 `boardRank`，和排行榜默认榜一致：只在同意公开展示的账号里排，没同意的显示「未公开」；`map[..].rank` 只作内部排序、不要显示。「按水平」只看水平、再看胜场（`S.rankOrder`），定级中的照样有名次，只标「定级中」。「定级完成的排前面」和「定级中不给名次」都试过，不要改回（`tests/player-card.test.js`）。
- **这场为什么涨分 / 掉分**：只给本人看自己参加的正式比赛；数据只来自 `R.computeRatings` 记的 `explain`（不改公式，不按今天的等级倒推），文字由 `R.whyOf` 生成、只说确实起作用的原因；不计入水平分的场次说明用 `R.unratedOf`（`tests/rating-why.test.js`）。
- **比赛详情**：「比分状态」（`match-social`）只给参加者、录入人、发起人、管理员、改分申请相关的人看；所有人都看「双方数据」（`utils/match-compare.js`：等级、胜率、场数、近 5 场的对比条；不写两人交手记录，2026-12-05 用户嫌那一行排版不好看，不要加回）；旁观的人看不到比分状态，「双方数据」里也不写「已计入战绩」（2026-12-05 去掉：晚一步插进来像弹出来，不要加回）（`tests/match-social.test.js`、`tests/match-compare.test.js`）。
- **球员卡和主页**（`components/player-home`）：卡面不写「LULU 球员卡」之类的标题；比赛等级和自评等级分开标，缺的写「待定级」；只在站内展示，不加分享、存图。等级走势的刻度和柱子用同一把尺（0.5 一档，不要改回「最低画 18%、最高画 100%」），涨淡紫、跌淡砖红，不用红绿或黄绿（`tests/stats.test.js`）。赛前预览和模拟（`simulateMatch` / `matchupPreview`）只显示 0.5 档和箭头。球风、热力图等深度统计放在 `pkg-tools/report`，主页只留入口卡；不用「用户画像」的说法。

## LULU 积分

- **独立存储**：不写 `matches`，不进正式战绩、水平分和排行榜。排行页「LULU 积分」看榜（`components/cup-board`），管理员在 `pkg-manage/cup-edit` 补录、更正、结算，个人明细在 `pkg-manage/cup-mine`。普通活动、日常比赛不产生积分；外部平台的比赛用「补录一站」。
- **计分**（`utils/cup.js`，共享文件；现行 `scoreVersion: 2`）：冠军 10、亚军 8、四强 6、参加保底 2；3.5 组女子单打另加 5 / 3 / 1（云端按资料 `gender === 'f'` 算，双打不加）；季度、半年、年终另加 2 / 5 / 10。每人每站只取一个档位，保底只给实际打过球的人。**只记参加保底**（`floorOnly`，2026-12-06 用户要求：没按名次打的一站）：补录一站、创建积分活动时在「积分方式」里选，选了就不显示积分组别、一律存「不分组」（组别不影响分数；已发布的站更正时组别照旧固定），不录冠军、亚军、四强，参加的人每人 2 分，不加季度 / 半年 / 年终加分，双打也是每人 2 分（不平分，2026-12-06 用户要求）；这种积分活动分组循环也能建（四人轮转双打不行），提前结束也能结算。**双打两人平分**（一队的分每人一半，保留小数，各记一条，带 `split: 2`）。组别（`open` / `3.0` / `3.5`）建站时固定，只影响这一站怎么算分；**榜单不分组别**（2026-12-06 用户确认，以前是各取最高组）：每人这一榜所有站的分直接累计，榜上写「N 站」，「我的积分」不再分组小计。**只有这一套规则**（2026-12-05 用户确认：旧海报规则「周赛冠军 30」等删掉了，线上没有旧站）；类别有周赛、月赛、季度赛、半年赛、年终总决赛、遭遇赛，遭遇赛也按这一套算、不另加分，单独一个榜（单打、双打都记在里面），不进年终榜。不要加回旧规则和三人团队。
- **补录和更正**：名次只从正式成员里选（`member-sheet`）。集合 `cup_stops`（仅管理端，不进网关白名单），一站一条；同一天同类别同形式同组别只能有一站。已发布的再保存就是更正（`fixes` 加一；原有的人即使不再是成员也保留；事务里核对有没有被别的管理员改过），每次都留档（`requests` 里 `type: 'cup'`）。撤下（`cupRemove`，原因从 `E.REASONS.cup` 选）是软删除，撤下的编号不能再存回。`cupSave` / `cupRemove` 只给管理员，成员只经 `cupList` 看已发布的。
- **积分活动**：创建时可以选「计入 LULU 积分」（默认不计，不记住上次的选择），存在 `draws.cup`；形式只能「循环＋淘汰」或「单淘汰」（`C.drawCupError`）；切换类别不改已选的形式和签数，推不出名次只提示、不自动改成单淘汰；还没结算时可以用 `updateDrawCupKind` 改类别；建活动时忘了选的，管理员在活动详情点「计入 LULU 积分」补选（`setDrawCup`：选类别、积分方式、组别，只能补一次，撤下过积分的不行，留档）。活动标签只写「LULU 积分 · 类别」，不写「只记保底」。全部完赛后管理员「结算 LULU 积分」：`cupFromDraw` 用 `C.fromDraw` 从对阵推名次预填，核对后发布。一个活动只有一站（编号由云端 `cupKeyOfDraw` 算，几位管理员同时发布只有一个成功）；赛果改了会提示重新带入（`C.placesDiffer`）；撤下后不能再结算。任何管理员都能结算（这是积分操作，不算扩大活动权限）。旧积分活动（没有 `scoreVersion`）按不分组结算；同一年、同形式、冠亚军都一样的补录站算已补录，不要求同一天（`tests/cup.test.js`）。
- **授权**：年度榜（`C.board`，实时累加，不存累计分）、各站明细、双打搭档里，没同意公开展示的显示「球友」，不显示性别和照片，名次照常。普通成员拿到的 `cupList` 已由 `cupMask` 匿名（本人除外），管理员拿真实 ID。「我的 LULU 积分」只给本人看，按用户 ID 认（`C.mine`），没开公开展示也能看自己，不能分享。
- **先显示**：积分榜和「我的」积分卡在本机各存一份（`cache_cup_board` / `cache_cup_mine`，只认同一账号），打开先画、云端读完更正，随 `clearProtected` 清掉。

## 照片与公开展示

- **球员照片**：只在资料页上传（`utils/photo.js`：裁成 1:1、1080×1080 JPG → `avatars/<用户 ID>/` → 云函数 `setPhoto`）。云端复制到客户端不能读写的 `player-photos/` 后对这份快照做 `mediaCheckAsync`，只有推送回来明确 `pass` 才写 `players.photo`，其他结果一律不公开并删文件。
  - 推送在 `exports.main` 开头处理：只认 `SOURCE` 含 `wx_callback`（且不含 `wx_client` / `wx_devtools` / `wx_localdebug`）的调用，**不能按 `userInfo` 拒绝**（真推送也带，这样丢过全部结果）；推送比检测记录先到时先存 `early-<trace_id>`（不要改回「等几秒找不到就算成功」）；检测超过 1 小时没结果算出错，晚到的不生效。换照片、清除、回调都在事务里核对请求版本。`photoRequest` / `photoTrace` / `photoAttempts` / `photoThumb` 是内部字段，不下发。
  - 缩略图 320×320 用 `cloudfunctions/tennis/vendor/jpeg-js`（纯 JS，不要改成 npm 依赖，测试要不装依赖就能跑），跟原图一起公开、一起删。链接只经 `photoUrls` 发放（默认给缩略图，点开大图才要原图）。
  - 小程序只在本机缓存缩略图（`utils/photo-cache.js`，最多 200 张 / 20MB），不缓存临时链接。**24 小时内确认过还公开的本机缩略图，启动时直接用**（2026-12-05 用户选的：每次打开等确认要 1～3 秒），后台照样确认，不公开了删文件、头像换回首字；超过 24 小时没确认过的，要等这次启动确认过才用。确认来源：`photoUrls` 带 `check: true`（只回 `shown`，不换链接、不补做缩略图；启动时 `app.js` 调 `warm` 把本机存着的一次问完，只在 `knownActive` 且不是朋友圈单页时；旧版云函数回链接也算公开）或拿到云端最新资料，哪个先到用哪个，并删掉不再公开的；每次确认都记下时间（索引的 `ok`）。等的时候头像先显示不带字的淡色圆、照片到了直接显示（不淡入：2026-12-06 安卓上一屏十几个头像一起淡入会卡），拿不到才显示首字。本人上传后马上能看到（`setMine` / `ownSrc` / `myPhoto`），别人要等检测通过，不要改成先公开后检测。管理员可以移除照片（`adminClearPhoto`，留档）。
  - 显示一律用全局组件 `<pl-av>`，页面里不要直接写 `<image src="{{...}}">`，上传入口只在资料页（`tests/review-surface.test.js`）。
- **提醒加照片**：只提醒、不强制（强制提供头像算「强制授权」），只对开了公开展示、还没照片的本人：「我的」球员卡下面一行入口、第一次建资料后问一次、报名成功后弹窗（`utils/photo-nudge.js`：7 天最多一次，每个账号最多 6 次，传过照片就不再弹）。不要改成启动时弹，不要去掉次数限制（`tests/gate-profile.test.js`）。
- **公开展示授权**（`players.shown`，只由本人经 `saveProfile` / `setShown` 写）：**不强制**，不同意也能用全部功能（怕被认定「强制授权」），勾选项不默认勾；第一次建资料、完全没碰勾选项就点「完成」时温和问一次（「开启展示 / 暂不开启」）。没同意的：照片对谁都不下发（`dataset`、网关 `publicPlayer`、`photoUrls` 都按 `isShown` 过滤，本人也一样）、不能上传照片、不进排行榜、LULU 积分里显示「球友」；战绩、报名名单、对阵表、球员主页照常显示昵称（说明里写明了）；不要把照片或排行改回不看授权。说明有版本（`players.shownVer`，现在是 2；改说明时 `utils/consent.js` 的 `VER` 和云端 `SHOWN_VER` 一起加一，云端不把版本降回去）：只同意过旧版的照常展示，启动时问一次新版（`tests/gate-profile.test.js`）。
- **微信隐私保护指引**（`utils/privacy.js`）：冷启动查 `wx.getPrivacySetting`，需要时调官方的 `wx.requirePrivacyAuthorize`（不要注册 `wx.onNeedPrivacyAuthorization` 自己画弹窗）；没同意就停止这次需要授权的操作、只轻提示。和公开展示授权是两回事，两个都要弹时先等隐私指引（`tests/privacy.test.js`）。
- **性别**：资料里必填（男 / 女，没有「不公开」），一律用 `S.genderFinder` 取。管理员可以在成员管理补选（`setMemberGender`，留档）；还没资料的正式成员，用 TA 加入时的昵称建一份只有昵称和性别的资料（`createMemberProfile`：不替 TA 选公开展示、不填自评水平），不能借此改别人资料的其他字段。有头像的地方，性别显示成头像右下角的角标（`<pl-av gender>`），名字旁不再写「男 / 女」；没有头像的地方写淡色小字（`.gd`，不套框）。例外是成员管理的「成员」分页：头像只用来看照片（点开大图），性别仍是名字旁可点修改的「男 ›」，头像不加角标；没公开展示的照片对管理员也不下发，那一行写「未公开展示，照片不显示」（`listMembers` 的 `photoHidden`）（`tests/player-card.test.js`）。

## 私人数据和本机工具

- **成长档案**（`pkg-manage/growth`）和**我的球拍**（`pages/racket` + `pkg-tools/racket-*`，入口是第 4 个 tab，「我的」里不放）只有本人可见：集合 `growth_matches`、`court_visits`、`training_logs`、`season_goals`、`rackets`、`racket_logs` 仅管理端、不进网关白名单，只经各自的云函数操作按 `OPENID` 读写，`owner` 只由云端写，别人的记录按「不存在」拒绝。不做查看他人、分享、排行、对比、交易的入口。全部固定选项、不加文字输入（成长档案备注 `G.NOTE_TAGS`，球拍品牌、型号、球线等 `K.*`，只有费用是数字）。
  - 成长档案和正式战绩分开统计、不相加，不进排行和等级分；私人比赛记录不存本机。记录列表首屏只画最近 20 条、上拉再加（只传新加的行），统计和月份标题按全部记录算；内存里的和云端读到的一样就不重画（`tests/growth.test.js`）。
  - **记录一场的规则**（2026-12-04 用户要求，校验和胜负都在 `G.scoreOf`）：计分方式按局 / 抢7 / 抢10 / 抢11分（抢分只用于练习赛，可选先到即赢或领先 2 分，存 `race` / `by2`；旧的 `points11` 就是抢11分先到即赢）；三盘两胜可选决胜盘（正常打盘 / 抢7决胜 / 抢10决胜，抢分决胜一律领先 2 分，存 `decider`，第三盘存法同正式战绩的 `mtb`）；比赛状态正常完赛 / 未打完 / 我方退赛 / 对方退赛（`finish`，后三种存实际比分、不能是已打完的比分）。未打完 `result: 'unfinished'`：算进场次，不算胜负、胜率、连胜（`tests/growth.test.js`）。
  - **训练打卡、赛季目标**存云端（2026-12-04 用户要求，以前只在手机上、换手机或退出成员身份会丢）：经 `trainingList` / `trainingSave` / `trainingRemove` / `goalSave` 读写，选项和校验在 `utils/growth.js`（`cleanTraining` / `cleanGoals`）；手机上的旧记录打开时经 `trainingImport` 分批传上去（按本机编号去重），全部传完才删本机的（`pkg-manage/utils/training.js` 的 `uploadLocal`）；「清除全部私人记录」云端一起删（`tests/growth.test.js`、`tests/lab-ops.test.js`）。成长档案三个入口格子上的数（球场数、本月训练次数、目标达成）在本机记一份 `cache_growth_tiles`（只存这几个数、同一账号同一个月才用），打开先画、云端读完更正。
  - **球场地图**（`pkg-manage/court-map`，入口在成长档案）：参加过的活动按活动地点自动点亮（正式战绩里本人参加、不是弃权的活动比赛，`pkg-manage/utils/courts.js` 只在前端算、不存库）；在外面打球用 `wx.chooseLocation` 自己点亮（集合 `court_visits`，只经 `courtList` / `courtSave` / `courtRemove`，地点名称过 `checkedPlace`，没通过只存坐标），相距不到 100 米算同一个球场。不用定位接口（`getLocation`）、不画自绘的省市地图，不能分享、存图；「清除全部私人记录」一起删（`tests/growth.test.js`）。
  - 球拍不上传照片、不用品牌产品图，按品牌配色画通用球拍（`<rk-art>`，SVG 画法在 `utils/racket-svg.js`；新品牌、型号要在 `utils/racket-art.js` 的 `ART` 补配色和涂装方式 `p`，拍面 `z`、拍框粗细 `w` 不写按 100、中等；`racketPhoto` 已删除）。本人的球拍按记录画（`look` 用 `K.lookOf`）：手柄画最近一次手胶的颜色、顶上露一圈底胶的颜色（底胶换得比手胶晚就当手胶拆了、整个画底胶；同一天算手胶在外面），拍线用最近一次穿线记的竖线 / 横线颜色，选中的那次没记就按默认画、不拿更早的顶替；颜色可选、只从 `K.GRIP_COLORS` / `K.STRING_COLORS` 选，旧版小程序不带颜色字段时保留原值。提醒只在小程序里（球拍 tab 数字）；按天和按打球时长（`kind: 'play'`，「这次球线」只按穿线日期划分）的提醒合成一条；旧版小程序不带 `hours` 时保留原值（`tests/racket.test.js`）。
- **场边记分**（`pkg-manage/scorer`）**只存在本机**：一份草稿 `scorer_draft`（规则 + 每一分谁赢，不含姓名、用户 ID），不读写正式战绩、不分享；局、盘、抢七何时结束全部交给 `utils/rules.js`。完赛后只是预填，本人核对后走原来的录分提交（日常比赛带回记一场，活动场次带回 `pkg-manage/score` 的那一场、仍走 `recordEventMatch`），提交成功才清草稿（`tests/scorer.test.js`）。8 局一盘、决胜盘抢十（`mtb`）日常录分也认；日常比赛和场边记分的决胜盘还能选抢七（2026-12-04，存 `mtbTo: 7`，金球 / 占先照抢七那一项，比分存法同抢十）；活动规则暂不开放（成长档案有自己的决胜盘选项，见上）。
- **本机工具**：AA 算账（`pkg-tools/aa`，每人保留到角，不接支付）、双打排班和升降级冲场（`pkg-tools/mixer`）、装备实验室和配重计算（`pkg-tools/racket-lab` / `racket-tune`）、管理员活动模板（`pkg-manage/utils/templates.js`）和运营统计（`pkg-manage/utils/ops.js`）。「复刻上次活动」和内置模板绝不自动勾选积分（手动存的模板会带上，用户说先不动）。
- 本机存的个人数据（草稿、工具、受保护的缓存）退出成员身份时都要随 `clearProtected` 清掉。

## 提醒（小程序里不漏消息）

- 只用 tab 角标和卡片小标签：不推送、不加订阅消息、不做待办页 / 消息中心，改分 / 退赛申请不算进来（在比赛详情、活动详情里处理）。`utils/alerts.js` 在本机比较「现在」和「上次看过」（`alerts_seen_v1`，按账号）：活动 tab 数字（新活动、对阵已出、时间有变、递补 / 候补、提前结束，一张卡只标最重要的一个），战绩 tab 小红点（别人录了 / 改了我参加的比赛）。第一次用或换账号只记底、不提示；只用这次云端读到的数据算；我自己做的不提示。
- 5 个 tab 页 `onShow` 都调 `applyBadges(true)`；tab 下标 `ACT_TAB` / `MATCH_TAB` / `RACKET_TAB` / `ME_TAB` 增删 tab 时一起改（`tests/alerts.test.js`）。

## 前端读取与缓存

- **一次读取**：战绩和球员用云函数 `dataset`（带指纹，没变只回 `same`；数据多了分段下发；旧版云函数或太大时退回分页，两种结果必须一致，`tests/client.test.js`）。分段时第 0 段每次重新读库，后面几段按第 0 段的指纹从同一实例留着的那份取（`DATASET_KEEP_MS` 60 秒，取不到照旧重读）；`same` 请求照旧全量读、不加版本号（漏一处写入就会下发过期的授权和照片）。前端要用新的球员字段时加进 `DATASET_PLAYER_FIELDS`。活动详情用 `drawDetail` 一次取齐。
- **缓存**：列表读取在内存缓存 60 秒（`utils/memo.js`），写操作成功后由 `utils/cloud.js` 作废；新的**只读**云函数操作必须加进 `READ_ONLY`（不然每次调用都清缓存）。请求期间有过作废就不写回缓存（`memo.epoch()`）。`cloud.cached` 的结果别人的操作最长晚 60 秒看到，不要用在需要实时的地方。比赛的本机缓存超过约 900KB 分段存。
- **共享数据只读**：只读页面用 `matchesShared` / `playersShared` / `drawsShared` / `profilesOf`：数据没变返回同一个数组，按引用判断要不要重算，**不能修改**（要改的用 `fetchMatches` 等复制版）。水平分、球员统计、亮点标签按数组引用只算一次（`R.ratingsOf`、`S.playerStats`、`H.tagsOf`），结果同样只读（`tests/client.test.js`、`tests/perf.test.js`）。
- **先显示、后更正**（用户嫌打开慢）：本机有数据就先画，云端读完再更正；按钮和操作要等云端读完（`ready`）；云端结果没变就不重画（免得冲掉正在填的）；点列表时就预取详情（`prefetchDrawDetail` / `prefetchMatchState`）。各页的具体做法在代码里，`tests/fast-open.test.js` 守着。
- **读取期间不写提示**：等云端时不放「正在读取 / 加载中」之类的占位文字，读完直接出现（点按钮后的 `wx.showLoading` 不算）（`tests/review-surface.test.js`）。
- **防乱序**：会连着调 `load()` 的页面用 `loadSeq` 丢掉过期的结果；画过内容后刷新失败只轻提示、保留画面（`this.drawn`）（`tests/stability.test.js`）。

## 云函数写法

- 改了 `utils/rules.js` / `draw.js` / `event.js` / `official.js` / `growth.js` / `racket.js` / `cup.js` 要运行 `scripts/sync-shared.sh`（复制进 `cloudfunctions/tennis/shared/`），再重新部署云函数 `tennis`。
- 互不依赖的查询放进同一个 `Promise.all`，写操作不并进去，结果要和逐条查一样。列表要算比赛状态时先批量查齐、把 cache 传给 `matchState`，不要在循环里单独查库；写入流程不传预取的 cache。
- 申请用 `claim()` 原子领取（超过 `CLAIM_STALE_MS` 还在 `processing` 算上次中断，可以重新领取）；`freeLock` 的读、归档、删除在同一个事务里。
- 事务里读文档一律用 `readOptionalDoc`，不要直接 `(await ref.get()).data`（文档不在时真实环境会抛错，变成「服务器出错」）。

## 已删除，不要加回

- 评价、简介、关注、相册、活动联系人等内容功能（16 个旧操作和 `RETIRED_CONTENT`，旧操作名走「未知操作」，旧数据不迁移）。集合 `reviews`、`bios`、`follows`、`event_contacts`、`event_photos` 和存储目录 `event-photos/` 已在控制台删除，代码不能再访问；存储安全规则只放行 `avatars/`；云函数权限只有 `security.msgSecCheck` 和 `security.mediaCheckAsync`（`tests/cloud.test.js`）。
- 挑战书（`pages/challenge` 2026-12-04 整页删除，旧分享卡片经 `app.js` 的 `onPageNotFound` 进活动首页）、赛季总结页、球员主页的「赛季战绩」表、待办页和 `myTodos`、订阅消息、活动首页日历、球拍照片、前端添加球员。
- 实时比分（`liveSync` 等，集合 `live_scores`）：做了又整个去掉（`tests/match-compare.test.js`）。
- 界面：排行页的「比分」分段和整页深色、活动详情积分榜下的「组内对阵」卡片、高光扫过、球员卡斜放的球场线、领奖台头像的水纹光环和名次水印、比赛卡的底纹和胜方竖条、`bg-event.jpg`、球拍页顶部的 `racket-hero.png`、CSS 画的 `.empty-ball`、空状态里的小狗。

## 测试

- 运行 `node tests/run.js`：不用安装依赖，在内存数据库里跑真实的云函数代码（`tests/mock-cloud.js`），并检查共享文件已同步；全部约 2 秒。
- 改云函数的权限、业务规则时，在 `tests/cloud.test.js` 里补对应的用例。
- 要等计时器的测试一律用 `tests/fake-clock.js` 的虚拟时间（`clock.wait` / `clock.run`），不要真的 `setTimeout` 等。
- 提交前钩子：`git config core.hooksPath .githooks`，测试不通过就不能提交。

## 界面约定

- **风格**是「记分牌 / 体育数据」：淡紫为主（不要改成深紫）、靠数字和图形出层次、克制少装饰。名称一律写「LULU 网球」（中间有空格，`tests/review-surface.test.js`）。
- **色板和规格**写在 `app.wxss` 开头，只从那里取值，不要再加相近的新颜色（样式里的颜色都要在色板里列着、圆角不超过 40rpx 除胶囊和写明的例外，`tests/review-surface.test.js`）。要点：网球黄绿 `#C9E33A` 只给胜、冠军、报名中这类正向状态；红色只给危险操作和警示；字号不小于 22rpx（户外看不清）、不用 900 字重；`.num` 窄体数字只给单独成块的数字，不要夹在中文句子里（真机上粗细、基线对不上）。三张紫色头卡的数据块是烟熏冷紫玻璃（底色 0.16，不要再加深）；紫色头卡里不套半透明框，分段用细分隔线。
- **按钮**只用 `.btn-primary`、`.btn-line`（浅紫底紫字、不描边）、`.btn-danger`，不用带下划线的文字链接；小操作用 `.btn-line mini`；小标签用 `.ui-tag`。整张卡能点进去的，卡里不放「查看 ›」按钮。新版组件样式（`style: v2`）下按钮居中用 `padding: 0` + flex。
- **标签栏** 5 个：活动、战绩、排行、球拍、我的（「排行」不改成「竞技」，像「赛事」）。
- **页面分工**：比赛都在战绩页；排行页只放「水平排行 / LULU 积分」两个榜单，不放最近一场、比分列表，不做整页深色，「生涯 / 赛季」「排序」「性别」收在「筛选」底部弹层里；双方对比只在比赛详情；活动详情的积分榜只放积分表，组内每一场在「场次」里看。
- **界面配图**：内置的背景图、插画是界面素材，可以用（审核拒的是用户上传的内容）。每页最多一张背景图（唯一例外是活动首页顶部 3 张轮播，不再加张数、不给别的页面做轮播），只放在原来的渐变头卡上；文字和按钮不做进图片；列表、表单、数据区不铺图。场地颜色要淡（平均接近 `#9696C2`，不要偏深偏蓝），纹理按 `hero-court.jpg` 的质感（不要抹成塑料纯色），导航栏和首页图片之间保留硬边、不加渐变过渡；单张不超过 80KB。写法 `.bg-host` + 第一个子元素 `.bg-img`。
  - 已有：活动首页 `hero-court.jpg` + 轮播 `hero-2.jpg` / `hero-3.jpg`；比赛详情记分牌 `pkg-manage/images/bg-score.jpg`；战绩页「我的战绩」卡 `bg-mine.jpg`；活动详情顶部和球员卡 `bg-card.jpg`；准入页 `bg-gate.jpg`；成长档案 `pkg-manage/images/bg-growth.jpg`；分享封面 `share-bg.jpg` / `share.jpg`；年度战报图整张铺 `bg-card.jpg` 硬地纹理、头部是 `bg-mine.jpg` 的球网和球（唯一整张铺图的例外，2026-12-03 用户从三版里选的：白字白线、一条玻璃数据条、不套白卡片；纹理读不到用品牌渐变，球网读不到画一道白网带）。空状态插画用 `.empty-art`（`art-ball` / `art-net` / `art-basket` / `art-trophy`）。
- **小狗**（小程序图标那只边境牧羊犬）是品牌形象，只放在准入页标题上方（`images/dog-smile.png`）、活动首页的转发封面（`images/share-home.jpg`）和球拍页右下角的颠球挂件（`images/art-lulu.png`，点了添加球拍，滑动时缩到右边），不要铺到空状态。
- **徽章和符号**：生涯成就徽章是统一的淡紫圆形章牌（`images/badges/<徽章 id>.png`），页面上不再套白色小圆，新增徽章要补同样风格的图标；界面不用彩色 emoji（奖牌用图片 `medal-1/2/3.png`），✓ ★ ✕ 这类单色符号可以用（`tests/player-card.test.js`）。
- **动画**：只留三处（2026-12-06 用户要求，其余不要加回）：活动首页顶部 3 张轮播的淡入淡出、「报名中」呼吸光点（`.pulse`）、球拍页右下角小狗颠球挂件（含滑动时缩到右边）。其余页面不做任何动画和过渡：没有入场滑入 / 淡入、数字滚动、进度条和柱子长出来、分段滑块滑动、按下渐变（`tap-on` 按下立刻变淡、不缩小）、抛硬币旋转（马上出结果）、页面平滑滚动（`pageScrollTo` 一律 `duration: 0`，`scroll-view` 不加 `scroll-with-animation`）、头像照片淡入、加载小点跳动。原因是安卓上卡（苹果没事）。活动首页的活动卡片、「我的下一场」卡片、战绩页比赛卡片不加按下反馈（`tap-on`）（`tests/anim.test.js`）。
- **不振动**：整个小程序不做触觉反馈（2026-12-06 用户要求全部去掉，含场边记分每一分、计时到点和报名、录分、复制、存图成功；`utils/haptic.js` 已删除），不调 `wx.vibrateShort` / `vibrateLong`，不要加回（`tests/anim.test.js`）。
- **样式写法**：卡片里列表行的分隔线写成 `.行 + .行 { border-top: … }`，不要用 `:first-of-type`；带上下内边距的再加 `.行:last-child { padding-bottom: 0; }`（`tests/review-surface.test.js`）。修饰类不要和 `app.wxss` 的全局类同名（比如 `.empty`），会被覆盖。
