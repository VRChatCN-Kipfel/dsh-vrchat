# AGENTS.md

给在本仓库工作的 agent 的**坑位清单**。不是风格指南，只写"不知道就一定会做错"的事。

## 这个仓库的硬约束

### Typert Remote 服务里不能用 `#private`

`lib/vrchat-service.js` 的服务方法由 Typert Gateway 通过**继承原型但并非原实例**的 receiver 调用。任何 `#private` 成员在该 receiver 上都会 brand 检查失败，抛：

```
gateway/internal: Receiver must be an instance of class DshVrchatService
```

**症状具有欺骗性**：只碰普通属性（`this.deps`、`this.env`、`this.jobs`）的方法完全正常，只有调到 `#private` 的方法崩。所以 `status()` 好、`installVrcGet()` 炸，很容易误判成环境问题。

`tools/vrchat-service-selftest.cjs` 里有回归测试（`网关式 receiver 下 installVrcGet 返回 jobId`），改动服务方法后必须跑。

### client.js 改动要重启整个 harness

只刷新设置页不生效——Client 模块在启动时装载。验证 UI 改动必须：重启 harness → 进设置页 → 看效果。别指望热重载。

### client 的 `console.error` 不落盘

只出现在渲染进程 devtools，`harness/logs/` 里没有。所以：

- 排查桥接错误时，**让 UI 把真实 error 原文显示出来**
- **不要**用关键字正则猜原因（曾用 `/404|gateway/` 猜「宿主版本较旧」，把真实失败吞掉并说反了）

### 检测文本只有一个真源

`lib/vrcget.js` 的 `renderDetection()` 是 `PATH:` / `LINK:` 的**唯一**生产者，`vcc_status` 工具和设置面板共用。Client 侧只做展示（加列表符号、抽行做同行布局），**不要重新格式化内容**，否则两边会漂移。

### 工具只报告事实，不替用户决定

装 VPM 包是 `vrc-get install`，装桥是 `vrc-get install` / `npm install`——这些 agent 自己能做，插件不该代劳。`install_mcp` 工具因此被删除（见 `index.js` 的对应注释）。加"一键安装"按钮前先确认它符合这条。

## 子模块维护（克隆用户依赖这节）

三个子模块（`VRChat-Agent-Creator-Library`、`vendor/vrchat-world-codex-skills`、`vendor/vrchat-editor-skill`）的版本被**钉了两处**，必须同步：

| 位置 | 管什么 |
|---|---|
| `.gitmodules` | path 和 url（唯一真源） |
| `tools/prepare.js` 的 `PINS` | 每个子模块的 commit（唯一真源） |

**为什么钉两处**：从 git URL 安装时走 codeload，产物像 `git archive`——gitlink 在，但子模块内容和 `.git`、`.gitmodules` 都不在。所以 `prepare.js` 读不到 gitlink，只能把 commit 硬编码；而 path/url 仍从 `.gitmodules` 读，避免两处重复。

**升级子模块的正确流程**：

1. `cd <submodule> && git fetch && git checkout <新 commit>`
2. 回主仓库 `git add <submodule>`（更新 gitlink）
3. **同步改 `tools/prepare.js` 的 `PINS`** —— 漏这步，克隆用户拿到旧版本
4. 若知识根目录的版本段变了，`PINS` 下方的 `EXPECT` 也要改
5. 跑 `node tools/corpus-root-selftest.cjs`（它从外部校验 pin 与布局一致）

`prepare.js` 里 clone 失败是**致命错误**，不要改成容错——半成品包能装上却加载不了，比装不上更糟。

## 怎么验证

改完必须全绿：

```bash
node tools/selftest.cjs                  # 34
node tools/guard-check.cjs               # 6
node tools/vrchat-service-selftest.cjs   # 81
node tools/settings-wire-check.mjs       # 49
node tools/vrcget-selftest.cjs           # 59
node tools/typert-manifest-check.mjs     # 16
node tools/updates-selftest.cjs          # 10
```

只跑一个就说"通过"是常见错误——这些 harness 覆盖的是不同层（wire 契约、渲染器行为、面板形状、服务桥接），互相不替代。

## 提交

- `commit.gpgsign=true`，可能弹 Windows Hello PIN，长时间阻塞多半在等这个
- 不要 `--amend` 或改写已推历史，除非用户明确说可以
- 提交信息里不放真实姓名、邮箱、token、完整 commit hash、本机路径