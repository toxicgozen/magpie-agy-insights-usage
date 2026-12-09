# magpie-agy-insights-usage

极简、纯只读的 Magpie 插件：直接在 **观测 / 用量 / 概览** 的「额度」卡片区显示本机 Google Antigravity (`agy`) 用量，不新增左侧独立插件面板，不包含 T3 Code 或多实例功能。

> 所有 Google Antigravity 合规与防封号规则均写死在代码中，详见 [COMPLIANCE.md](./COMPLIANCE.md)（含官方条款原文与链接）。

## 特性

* **原生概览卡片**：直接复用 Magpie `观测 / 用量 / 概览` 原生额度卡片（进度条、已用/剩余切换、重置倒计时、配速估算、剩余额度走势图）。
* **零侧栏污染**：不声明 `magpie.page`，不在左侧栏增加独立页面或本地 HTTP 端口。
* **100% 合规写死**：
  * 仅执行本机未修改的官方 `agy usage --json`（`shell: false`）。
  * 零凭据触碰、零模型暴露（`models: {}`）、零推理代理（`loader: () => ({})`）。
  * 强制 **120 秒** 最小刷新间隔（即使概览页 5 秒自动刷新也只读缓存）、并发去重与失败指数退避（最高 10 分钟）。
* **零第三方依赖**：仅使用 Node.js 内置模块。

## 前置条件

本机已安装并登录官方 `agy` CLI，且命令行执行以下命令能正常返回 JSON：

```bash
agy usage --json
```

## 安装与启用

1. 从 GitHub 安装（或在 Magpie 桌面端 **插件 → 发现 → 非官方（GitHub）** 中搜索 `magpie-agy-insights-usage` 安装）：

   ```bash
   magpie plugin add github:toxicgozen/magpie-agy-insights-usage
   ```

   也可以从本地目录开发安装：

   ```bash
   magpie plugin add ./magpie-agy-insights-usage
   ```

2. 激活只读本地用量卡片（只需一次）：

   ```bash
   magpie plugin login agy-usage
   ```

   或在 Magpie 桌面端进入 **模型 → 供应商 → Antigravity**，点击 **连接本机 agy CLI（仅只读查询用量）**。

3. 打开 **观测 → 用量 → 概览** 即可看到 Antigravity 额度卡片。

> 注：如果之前安装过其他侧栏版插件（例如 `magpie-agy-usage@latest`），可以通过 `magpie plugin rm magpie-agy-usage` 卸载，避免左侧栏保留多余入口。

## 测试

```bash
npm test
```

## 许可

MIT
