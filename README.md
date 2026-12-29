# LULU 网球

球友一起用的网球活动小程序（微信小程序 + 云开发，个体工商户主体），打开就能用：管理员发布活动，球友报名、看对阵、录比分，正式战绩算出水平分、排行和生涯成就，另有 LULU 积分，和只给本人看的成长档案、球拍档案。

- 规则和约束：[`CLAUDE.md`](CLAUDE.md)
- 当前版本、发版步骤、新环境配置：[`docs/项目进度.md`](docs/项目进度.md)

## 开发

```sh
node tests/run.js                     # 全部测试，约 2 秒
git config core.hooksPath .githooks   # 提交前自动跑测试
scripts/sync-shared.sh                # 改了共享文件后同步进云函数
```
