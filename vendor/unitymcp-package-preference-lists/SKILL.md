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

## 两家的"从零装一套"路径

上面那张表是**在已有 VRChat 工程里装包**用的。如果用户手上什么都没有、要从零配一套
"agent 能操作 Unity"，只有两家值得推荐，判据是**用户能不能配合**，不是哪个更"好"。

### IvanMurzak/Unity-MCP —— 工具面最全，首选 **Custom（本地）模式**

**Cloud 是它的默认，但在国内这是最差的选择。** 官方自己写着 Cloud 需要登录
`ai-game.dev`、工具调用经其无状态中继；Local（Custom 模式）不需要账号、数据不出本机、
可完全离线。**默认值不等于该用的值。**

| | **Custom（本地）** ← 用这个 | Cloud（默认，别用） |
|---|---|---|
| 服务器 | 本机 `127.0.0.1`，插件自己起 | `https://ai-game.dev/mcp` |
| 账号 | **不需要** | 要登录 ai-game.dev |
| 网络 | 可完全离线 | 依赖该站点可达 |
| 项目数据 | **不出本机** | 经无状态中继 |

Custom 模式不碰浏览器、不碰 OAuth。三个环境变量就能定死：

```
UNITY_MCP_CONNECTION_MODE=Custom
UNITY_MCP_CLOUD_URL=http://127.0.0.1:<port>
UNITY_MCP_AUTH_OPTION=none        ← 本地服务器默认就是 none
```

`UNITY_MCP_AUTH_OPTION` 的取值是 **`none` / `oauth` / `token`**。本地用 `none` 或 `token`，
**`oauth` 只属于 Cloud 那条路**。

⚠️ **唯一必须用户做的是 Cloud 模式的 `login`。** 走 Custom 就一步都不用。


70+ 内置工具（含运行时、反射、自定义工具），自带 `unity-mcp-cli`：

```
npm install -g unity-mcp-cli                  ← 你能做
unity-mcp-cli install-unity 2022.3.22f1        ← 你能做（Hub 没装会自己装）
unity-mcp-cli create-project ./MyGame --unity 2022.3.22f1
unity-mcp-cli install-plugin ./MyGame         ← 你能做（等价于改 manifest.json）
unity-mcp-cli configure ./MyGame --enable-all-tools
unity-mcp-cli open ./MyGame --headless         ← 你能做（无头启动编辑器）
unity-mcp-cli wait-for-ready ./MyGame          ← 你能做（等就绪，再做后续）
unity-mcp-cli exec 'Application.unityVersion'  ← 你能做（直接跑 C# 拿返回值）
```

⚠️ **`--unity` 必须填 VRChat 绑定的版本，不能跟着 CLI 的通用示例走。**
SDK 3.5.0+ 对应 **2022.3.22f1**；SDK 3.4.2 及更早对应 2019.4.31f1。
README 里出现的 `6000.3.1f1` 是 Unity 6 时代的通用示例——用它会建出一个**上传不了的工程**。

⚠️ **项目路径不能含空格**，这是它的硬要求。要求 Node.js ≥20.19。

**`login` 只在走 Cloud 时才需要。** 上面的命令列表里保留它只是为了完整——
**走 Custom 模式就不执行它**。

⚠️ **它的 Editor 程序集不是自包含的。** `com.IvanMurzak.Unity.MCP.Editor.asmdef`
的 `references` 里有 `Extensions.Unity.PlayerPrefsEx`，来自 OpenUPM 的
`extensions.unity.playerprefsex`；同时它还有一个 `DependencyResolver` 会
**在构建时直接连 `nuget.org` 下载十几个 DLL**。

这意味着：

- 只往 `manifest.json` 写一条依赖**装不全**（`vrc-get` 不会拉 OpenUPM 的依赖）
- Unity 第一次打开工程时**需要能访问 nuget.org**

实测本机直连：`api.nuget.org` → **302** 跳 `nuget.azure.cn` → **200**，2.4 MB 的包
（`newtonsoft.json` 13.0.3）确实下得下来。**国内这条路是通的**，不需要代理。

⚠️ **Unity 开着的时候装包，它不会热加载。** 包目录和 `vpm-manifest.json` 会立刻写进去，
但编辑器要重启才会解析并载入插件。判据：`UserSettings/AI-Game-Developer-Config.json`
与 `Library/PackageCache/` 下的条目出现，才算真的载入。

### CoplayDev/unity-mcp —— 步骤更少，但最后一步在 Unity GUI 里

不需要登录，要求 **Python 3.10+（via uv）**。装法是往 `Packages/manifest.json` 加一条
git 依赖——这一步你能做：

```
https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity
```

但接着要在 Unity 里点 `Window → MCP for Unity → Configure All Detected Clients`，
**这一下必须用户点**。

用户答不上技术问题、不想碰 OAuth 时选它。

**两者都比"全手动"省得多：你能改 manifest，能跑 CLI。真正卡住的只有 OAuth（IvanMurzak）
或那一记菜单点击（CoplayDev）。**

## 这两条路都是"改清单"，不是"装包"

上面九条命令里的 `install-plugin`、以及 CoplayDev 那条 git 依赖，**都是往
`Packages/manifest.json` 写一行**，不走 VPM 的 `locked`。这意味着：

- 没有版本号锁定，Upm 每次解析可能拿到不同的提交
- `vrc-get upgrade` / `outdated` 不认识它
- 卸载要手动删键，而不是 `vrc-get remove`

**能走包的方式（上面那张坐标表）就走包**，因为那条路有三样东西：版本、`locked`、
可撤销。只有在真的从零配一套、而对方没有 VPM 索引时才用这两条。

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

见 `vrc-get-cli` 技能的同名条目——那是 CLI 的通用陷阱，不在这里重复。
接 MCP 桥时它具体表现为：**你以为「没有可升级的桥」，其实是没查到。**

## 工具默认只开 13 个，另有 8 个关着

装好并连上之后，`tools/list` 默认返回 **13 个**。插件总共注册 21 个，
其余 8 个是**默认不可见**的：

| 默认关闭 | 干什么 |
|---|---|
| `script-read` | **读脚本内容** |
| `script-update-or-create` | **改脚本** |
| `script-delete` | 删脚本 |
| `screenshot-scene-view` / `screenshot-game-view` / `screenshot-camera` | 三种截图 |
| `tool-set-visibility` | 开关其他工具 |
| `tool-set-enabled-state` | **已废弃**，是上一个的旧名 |

**「读脚本」和「改脚本」默认是关的，只留了 `script-execute`。** 需要改代码时必须先开它们。

### 怎么开：调 `tool-set-visibility`

参数是**数组**，不是字符串。三种猜法里只有第一种对：

```jsonc
// ✅ 对
{"tools": [{"name": "script-read", "visible": true},
           {"name": "script-update-or-create", "visible": true}]}

// ❌ 报 expected ToolVisibilityInput[]
{"tools": "all", "visible": true}

// ❌ 报 expected an expression, found '*'
{"tools": "*", "visible": true}
```

返回里逐个工具给 `{"<name>": true}`。设完再调一次 `tools/list` 复核数量。

⚠️ **`tool-set-enabled-state` 已废弃**，标题里直接写着
`(deprecated: tool-set-visibility)`，参数是 `{Name, Enabled}` 而不是 `{Name, Visible}`。
**用新的那个**，旧名保留到下一个大版本。

### 先看清单再决定开什么

**`unity-tool-list` 返回全部 21 个及各自的可见状态**（`Name|Visible` 两列），
不需要猜有哪些工具、也不需要靠 `tools/list` 的返回数反推。

调它的时机：要确认某个能力在不在、或者开完之后复核。

### 按需开，不要一次全开

21 个全开约 20K tokens，13 个约 12K——**每次会话都要付**。所以：

| 要做什么 | 开哪些 |
|---|---|
| 查工程/包状态 | 默认 13 个够 |
| 改脚本 | 加 `script-read` + `script-update-or-create` |
| 看画面 | 加对应的 `screenshot-*` |

**这两个工具是给运行时 agent 自己用的**，不是给用户配的：先 `unity-tool-list` 看清现状，
再 `tool-set-visibility` 开需要的，比全开更省。

设置会写进 `UserSettings/AI-Game-Developer-Config.json` 的 `tools` 字段，**重启 Unity 保持**。

## 在国内无代理环境下载服务端二进制

**`releases/download/<tag>/<file>` 这条链接在国内基本不通**，而同一个资产的
**API 端点能直连**。实测（本机，无代理）：

| 路径 | 结果 |
|---|---|
| `https://github.com/<owner>/<repo>/releases/download/<tag>/<file>` | ❌ 反复 `000`，`connect ... Timed out` |
| `https://api.github.com/repos/<owner>/<repo>/releases/assets/<asset-id>` | ✅ `206`，**286 KB/s 直连** |

```bash
# 1. 用 gh 拿 asset id（走 API，本来就能连）
gh api repos/IvanMurzak/GameDev-MCP-Server/releases/latest \
  --jq '.assets[] | select(.name|contains("win-x64")) | "\(.id) \(.name) \(.size)"'

# 2. 从 API 端点下（-L 与 Accept 都不能省）
curl -L -H "Accept: application/octet-stream" \
  -o gamedev-mcp-server-win-x64.zip \
  "https://api.github.com/repos/IvanMurzak/GameDev-MCP-Server/releases/assets/<id>"
```

**直连比走代理快**：同一资产直连 286 KB/s，走代理 151 KB/s。47 MB 的服务端直连约 3 分钟。

**两个别踩的坑**：

- **必须带 `-L`**。漏了只拿到 `302` + 0 字节，看起来像"下载失败"。
- **必须带 `Accept: application/octet-stream`**。否则 API 返回 JSON 描述而不是文件本体。

⚠️ **不要用「同一 URL 试一次失败」下结论。** `github.com` 的直连是**抖动**的：同一命令
6 次里 1 次成功，DNS 每次解析到不同 IP。判"通不通"要看多条路径对比，不能看单次成败。

## 装完怎么确认真的装上了

三层都要看，缺一层就可能误判：

1. **`vpm_status`** —— 这个工程「要求了什么、装了什么」。`missing` 非空就是没装成。
2. **`vrc-get info project`** —— `Locked Packages` 里出现它，才算进了 `locked`。
   只有 `dependencies` 里有、`locked` 里没有，Unity 打开时加载不了。
3. **Unity 里**：Console 无编译错误，MCP 相关的菜单/面板能打开。前两层全过也可能
   因为上面那个「依赖被跳过」而挂在第三层。

⚠️ **Unity 开着的时候装包，它不会自动加载。** `Packages/<id>/` 会立刻出现、
`vpm-manifest.json` 的 `locked` 也会写进去，但**编辑器要重新解析才会把插件载入**。
判据是包自己的运行期痕迹（例如 IvanMurzak 的 `UserSettings/AI-Game-Developer-Config.json`、
`Library/PackageCache/` 下的条目）——这三样不出现，说明只是"写进了清单"，没"装上"。
**这一步必须重启 Unity**，没有热加载。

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
