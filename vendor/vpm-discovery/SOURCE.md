# 来源与许可

本目录下的文件来自上游，**未经修改地逐字复制**：

- 上游：https://github.com/kurotu/vpm-catalog
- 主管：Apache License 2.0（见同目录 LICENSE-APACHE-2.0）
- 取用路径：`master` 分支（该仓库没有 release，技能与它过滤的数据是一起演进的）

| 文件 | 上游路径 | 说明 |
|---|---|---|
| `SKILL.md` | `.claude/skills/vpm-discovery/SKILL.md` | 技能本体，日文原文 |
| `repositories.txt` | `repositories.txt` | **已收录**的 VPM 仓库 URL 清单，技能用它做「排除」而非「发现」 |

## 本仓库做了什么改动

**对文件内容：没有改动。** 逐字复制，包括日文原文与格式。

**对使用方式：改了。** 上游技能默认在同仓库里跑、直接读相对路径下的
`repositories.txt`；本仓库把它作为**冷技能**分发，并额外提供
`tools/sync-vpm-discovery.mjs` 负责拉取更新。刷新命令：

```bash
node tools/sync-vpm-discovery.mjs          # 拉取并写入
node tools/sync-vpm-discovery.mjs --check  # 只报告是否过期
```

不随包冻结这份快照，是因为它是 371 行且还在增长的清单：冻结的副本会静默过期，
而这正是本仓库在别处一直删掉的那类问题（一份手工维护的清单紧挨着一份生成的清单）。
