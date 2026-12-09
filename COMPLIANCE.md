# 合规与防封号规则（Compliance Policy）

本仓库中的所有合规边界均在 [`compliance.mjs`](./compliance.mjs) 中以 `Object.freeze()` **写死**，不接受任何运行期配置、环境变量或外部参数放宽，并通过单元测试持续校验。

---

## 1. 参考官方条款链接（供复查）

* **Google Antigravity Additional Terms of Service**（核心条款）：
  https://antigravity.google/terms
* **Google Terms of Service（Universal Terms）**：
  https://policies.google.com/terms
* **Google Privacy Policy**：
  https://policies.google.com/privacy
* **Google Antigravity 官方讨论区**：
  https://discuss.ai.google.dev/c/antigravity/64

> 复查日期：`2026-12-09`（对应 [`compliance.mjs`](./compliance.mjs) 中的 `TERMS_REFERENCES.reviewedDate`）。

### 原文关键条款摘录（来自 `https://antigravity.google/terms`）

> Do not abuse, harm, interfere with, or disrupt the Service. This includes, but is not limited to:
> (a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime;
> (b) modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend; or
> (c) sharing, pooling, or reselling individual entitlements across multiple users.
> However, running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted. Violations may result in suspension of your Antigravity access with an appeal path for re-enablement. This will have no impact on your broader Google account.

---

## 2. 写死在代码中的合规规则对照表

| 风险项 | 条款依据 | 本仓库硬编码约束 | 对应代码位置 |
| --- | --- | --- | --- |
| 窃取/复用 OAuth Token | 条款 (a) 禁止在官方 runtime 外直接使用凭据 | **零凭据触碰**：绝不读取 `~/.gemini`、系统钥匙串（Keychain / DPAPI）、OAuth token 文件或敏感环境变量；本地缓存仅存用量百分比与时间戳 | [`usage.mjs`](./usage.mjs) |
| 模型代理 / 推理转发 | 条款 (b) 禁止将 Antigravity 改造成外部推理后端或 raw model proxy | **纯只读、零模型暴露**：`models` 永远返回冻结空对象 `{}`，`auth.loader()` 永远返回冻结空对象 `{}`，不提供任何 API 转发 | [`compliance.mjs`](./compliance.mjs), [`index.mjs`](./index.mjs) |
| 修改或绕过官方 CLI | 条款 (b) 仅允许运行未修改的官方接口 | **固定命令与参数**：仅通过 `execFile(..., ["usage", "--json"], { shell: false })` 调用本机未修改的官方 `agy` CLI，无 shell 拼接、无私有 HTTP 请求 | [`compliance.mjs`](./compliance.mjs), [`usage.mjs`](./usage.mjs) |
| 账号共享 / 多账号池化 | 条款 (c) 禁止共享、池化、转售个人额度 | **仅单机本人默认 CLI**：不支持多账号轮询、T3/ACP 多实例池化或远端共享 | [`index.mjs`](./index.mjs), [`usage.mjs`](./usage.mjs) |
| 高频轮询滥用 | "Do not abuse, harm, interfere with, or disrupt the Service" | **硬性冷却下限 + 并发去重 + 失败退避**：即使 Magpie 概览页设为 5 秒自动刷新，插件强制至少 **120 秒** 才允许再次执行 `agy usage --json`；并发请求自动复用同一进行中的 Promise；连续失败按 `120s -> 240s -> 480s -> 600s` 指数退避 | [`compliance.mjs`](./compliance.mjs), [`usage.mjs`](./usage.mjs) |

---

## 3. 非目标（永远不会加入的功能）

* 不支持读取/解析 Antigravity OAuth token 或模拟 Google 内部接口（例如抓取订阅等级名称）。
* 不支持 T3 Code、多实例/多账号切换或独立侧栏网页服务。
* 不支持把 Antigravity 接入 Magpie 模型路由或对外代理任何推理请求。
