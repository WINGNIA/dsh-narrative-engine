# 参与

这个插件是个小项目，欢迎 Issue 和 PR。

## 报 bug

用仓库的 **Bug report** 模板，写清楚：

- DSH 版本（例如 `0.3.0-rc.4`）、插件版本（`package.json` 的 `version`）、操作系统
- 复现步骤（越短越好）
- 预期什么、实际什么
- 相关日志或截图

**不要**把 API key、token 或 `.narrative/` 里的个人存档贴出来。

## 改代码

- 先开个 Issue 聊一下要改什么，再开 PR 更好。
- 一个 PR 只做一件事，说明「改了什么」「怎么验证的」。
- 提交前跑一遍：

  ```powershell
  node --test --test-isolation=none tests/engine.test.mjs tests/packs.test.mjs tests/runtime.test.mjs tests/version.test.mjs
  ```

  或者 `npm test`。测试用的是 Node.js 24；不需要外网、不需要调用模型。

- 改版本号时四处要一起改：`package.json`、`index.js`、`engine.js`、两个 `locale/*.json` 的 `meta.title`；`node scripts/check-version.mjs` 会查。
- 不要提交 `.narrative/`（运行数据、存档）或个人会话内容——`.gitignore` 已经挡住了它们。
- 行为变了就同步改 `README.md` 和 `CHANGELOG.md`。

## 许可

提交 PR 即表示你同意以 MIT 许可证发布你的贡献。
