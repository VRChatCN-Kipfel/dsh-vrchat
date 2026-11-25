---
name: unitymcp-package-preference-lists
description: |-
  VRChat 工程要接 Unity 侧 MCP 桥时，按什么顺序选安装方式、每家桥的包名与可用性、
  以及哪一步会静默装不全。当任务涉及「给这个工程装个 MCP」「agent 要能操作 Unity」、
  怀疑某个桥没装上、或者要判断某家的 UPM/VPM 包能不能进 VCC 时使用。
  也用于回答「为什么 manifest.json 改了但 Unity 里没生效」这类问题。
  不适用：Udon/Shader 代码、Avatar 改模、VPM 包的一般性安装（那用 vrc-get-cli 技能）。
---

# Unity MCP 桥：装哪个、怎么装、哪里会装不全

**核心事实先说：这个品类整体没走 VPM。** 11 个已知实现里，只有 2 个发布过 VPM 索引；
其余能装的都靠 UPM 包根 + 本地装载。所以「从注册表一条命令装完」在这里是例外，不是常态。

## 安装方式的优先顺序

按**可追踪性**排序，而非按省事程度排。

| 顺序 | 方式 | 什么时候用 | 代价 |
|---|---|---|---|
| 1 | **VPM 注册表** `vrc-get repo add` + `install` | 该桥发布了 VPM 索引 | 无。有版本、有 `locked`、`outdated`/`upgrade` 有效 |
| 2 | **本地 UPM 包** `user-package add <路径>` + `install` | 有合法 `package.json` 但没有索引（**大多数**） | 版本记进 `locked`、能 `remove`；但**追踪不到更新**，换版要重新拉 |
| 3 | **本地目录引用** `"包名": "file:../../path"` | 以上都不行，且路径稳定 | 无版本漂移保护，路径断了就没了 |
| 4 | **git URL** `"包名": "https://github.com/…"` | 用户明确要求跟分支 | 无版本、无 lock，跟分支漂移 |
| 5 | **整目录拷进 `Assets/`** | **最后手段** | 无版本、无 lock、卸载靠删目录，且 `.meta` 会与用户资产混在一起 |

**为什么 1 优于 2**：`outdated` / `upgrade` 只认识注册表里的包。走本地装载的桥，
上游发新版你不会被告知。**为什么 2 优于 3/4**：只有它同时拿到版本号、`locked` 条目和
`vrc-get remove` 的可撤销性。

⚠️ **`user-package add` 不幂等**：同一个路径加第二次是 `package already added` + `exit 1`。
它不是"已存在，继续"。

## 已知实现的包坐标

**扫描口径**：仓库里存在含反向域名 `name` 与 `version` 的 `package.json`。
路径是**包根**，可直接喂给 `vrc-get user-package add <路径>`。

| 项目 | 包根路径 | 包名 | 版本 | unity | VPM 索引 |
|---|---|---|---|---|---|
| **IvanMurzak/Unity-MCP** | `Unity-MCP-Plugin/Packages/com.ivanmurzak.unity.mcp/` | `com.ivanmurzak.unity.mcp` | 1.14.3 | 2022.3 | ❌ |
| **TunaSync-Studio/UnityMCP-VCC** | `package/com.tunasync.unity-mcp/` | `com.tunasync.unity-mcp` | 2.6.10 | 2022.3 | ✅ `gh-pages` 的 `vpm/index.json` |
| **dpwgc/vrchat-project-mcp** | 仓库根 | `com.vrchat-project.mcp` | 0.1.0 | 2022.3 | ❌ |
| **CoplayDev/unity-mcp** | `MCPForUnity/` | `com.coplaydev.unity-mcp` | 10.3.x | 2021.3 | ❌ |
| **GNimrodG/unity-vrc-mcp** | 仓库根 | `com.data-unknown.unity-vrc-mcp` | 1.3.1 | 2022.3 | ✅ **`vpm` 分支**的 `index.json` |
| **isuzu-shiranui/UnityMCP** | `jp.shiranui-isuzu.unity-mcp/` | `jp.shiranui-isuzu.unity-mcp` | 4.4.2 | 2022.3 | ❌ |
| **FunplayAI/funplay-unity-mcp** | 仓库根 | `com.gamebooom.unity.mcp` | 0.7.x | 2022.3 | ❌ |
| **AnkleBreaker-Studio/unity-mcp-plugin** | 仓库根 | `com.anklebreaker.unity-mcp` | 2.41.x | 2021.3 | ❌ |
| **quazaai/UnityMCPIntegration** | 仓库根 | `com.quaza.unitymcp` | 0.0.1 | 2021.3 | ❌ |
| **CHOCK1337/vrchat-avatar-acceptance-workflow** | **无** | — | — | — | ❌ |

**四条血统注意**：`swax/UnityMCP-VRC`、`Arodoid/UnityMCP`、`setohima/UnityMCP-VRC`、
`jackwrichards/UnityMCP` **共用同一个包名 `com.claude.unity-mcp`（都是 v1.0.0，
`unity: 2020.3`）**。它们是同一条 fork 链，**互斥**——同一个工程里挂两个会撞。

`CHOCK1337` 那个工作台没有包根：它把整个目录拷进 `Assets/`，所以它才需要自带
`install.py`。**它不是包，也不该按包的方式装。**

## 会静默装不全的两处

这两条都是实测出来的，而且**都不报错**。

### 一、`user-package` 会跳过 VPM 体系外的依赖

`IvanMurzak/Unity-MCP` 的主包声明了：

```json
"dependencies": {
  "com.unity.test-framework": "1.1.33",
  "com.unity.modules.uielements": "1.0.0",
  "extensions.unity.playerprefsex": "2.1.5"     ← 来自 OpenUPM
}
```

`user-package add` 接受它、`install` 成功、`locked` 里也写进去了——但

```json
"com.ivanmurzak.unity.mcp": { "version": "1.14.3", "dependencies": {} }
```

**`dependencies` 是空的**：`extensions.unity.playerprefsex` 根本没被拉进来。
`vrc-get` 只解析 VPM 体系内的依赖，OpenUPM 的它不管，也不报错。
结果包装上了，Unity 打开时会因为找不到那个包而编译失败。

**判据**：装完别只看 `install` 的退出码。看 `vpm-manifest.json` 的 `locked` 里
**该包的 `dependencies` 是否为空**——如果 `package.json` 里明明有依赖，而这里是空的，
说明有依赖被跳过了。这类包要先给工程加 SCR（scoped registry）再走 Unity 的 UPM 解析。

### 二、`outdated` 的假空结果

拿不到远端仓库时，`outdated --json-format 1` 往 stderr 报错，但 **stdout 仍是 `[]`、
退出码仍是 0**。不看 stderr 会读成「没有可升级的包」。判据：先看 stderr 有没有 `e:` 行。

## 装完怎么确认真的装上了

三层都要看，缺一层就可能误判：

1. **`vpm_status`** —— 这个工程「要求了什么、装了什么」。`missing` 非空就是没装成。
2. **`vrc-get info project`** —— `Locked Packages` 里出现它，才算进了 `locked`。
   只有 `dependencies` 里有、`locked` 里没有，Unity 打开时加载不了。
3. **Unity 里**：Console 无编译错误，MCP 相关的菜单/面板能打开。前两层全过也可能
   因为上面那个「依赖被跳过」而挂在第三层。

## 几条与安装无关但会让人误判的事

- **TunaSync 只支持 Unity 2022.3**，Unity 6 明确不支持。装之前看 `unity` 字段。
- **TunaSync 另需一个 Node server**（`npx -y tunasync-unity-mcp`），不在包里。
  包装好了 ≠ 桥能用。
- **`swax/UnityMCP-VRC` 是 CC BY-NC 4.0**，不进商业分发链，别拿它当默认。
- **同一个工程里两套 Editor 程序集同名会编译失败**（四个 `com.claude.unity-mcp` fork
  尤其容易）。装之前先看工程里有没有别的桥。

## 这个技能不做什么

不做安装。安装是 `vrc-get install`（见 `vrc-get-cli` 技能），或者 `user-package add`
之后 `install`。本技能只回答：**选哪条路、包在哪、哪一步会静默失败、怎么确认装对了。**
