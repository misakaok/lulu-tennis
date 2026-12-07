# LULU 网球

成员制的网球活动小程序（微信小程序 + 云开发，个人主体）：管理员发布活动，成员报名、看对阵、录比分，正式战绩算出水平分、排行和生涯成就，另有 LULU 积分、只给本人看的成长档案和球拍档案，以及场边记分、AA 算账、双打排班等本机工具。

- 规则和约束：[`CLAUDE.md`](CLAUDE.md)
- 当前版本、发版步骤、新环境配置：[`docs/项目进度.md`](docs/项目进度.md)

## 开发

```sh
node tests/run.js                     # 全部测试，约 2 秒
git config core.hooksPath .githooks   # 提交前自动跑测试
scripts/sync-shared.sh                # 改了共享文件后同步进云函数
```
