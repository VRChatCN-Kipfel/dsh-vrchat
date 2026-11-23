# Avatar 域核心约束（Animator / 性能 / 参数 / Shader 规则）

## Animator — Playable Layers 播放顺序

```
Base → Additive → Gesture → Action → FX（最后，优先级最高）
```

## Animator 关键规则

```
1. 前四层（Base/Additive/Gesture/Action）只控制 Transform 和 GameObject 开关
2. Blendshape / 材质替换 / 着色器动画 → 必须在 FX 层
3. 禁止同一控制器内混用 Write Defaults On/Off
4. WD Off 状态必须有填充动画（空属性 + 至少 2 帧）
5. FX 层用 WD Off 控制 Transform → 会覆盖 Gesture 层所有 Transform
6. Direct Blend Tree → 必须 Write Defaults On
7. 单 State 的 Direct BT 例外，可单独使用任意 WD
```

## Quest / Android 性能硬约束

```
□ 面数 ≤ 20,000（Poor 线），推荐 ≤ 10,000
□ 材质内存 ≤ 40 MB（Poor 线）
□ 骨骼 ≤ 150（Medium 线），推荐 ≤ 75
□ PhysBone 组件 ≤ 8（Poor 线）
□ 粒子系统 ≤ 2（Poor 线）
□ 只能使用 VRChat/Mobile/ 目录下的 Shader
□ 只能使用 VRChat Constraints（Unity Constraints 禁用）
☆ Very Poor 评级未来可能被完全删除
```

**Avatar 端在 Quest 上按"完全禁用"处理的组件**（不是"能用但性能差"，是根本不允许）：

```
✗ Cameras              ← 这条最容易误判，见下方专门说明
✗ Cloth
✗ Lights
✗ Dynamic Bones（旧版，非 PhysBone）
✗ 屏幕后处理（Post-Processing）
```

World 端是另一回事：相机、灯光在 World 里**可用**，只是要注意性能。两边规则不同，
不要拿 World 的结论套到 Avatar 上。

## Expression 参数

**配额**：synced 合计 **256 bits**（含 unsynced 合计 8192 个）。超过 256 会加载失败；第三方工具通常需要预留 8–16 bit 缓冲。

Animator ↔ Expression 类型转换：

| Animator \ Expression | Bool | Int | Float |
|---|---|---|---|
| Bool → | 直接传递 | 0/1 | 0.0/1.0 |
| Int → | >0 = True | 直接传递 | 直接转换 |
| Float → | >0 = True | 四舍五入 | 直接传递 |

## Avatar Mask 行为

- 启用 Humanoid Muscle → 可修改该值；禁用 → 不能修改
- 启用 Transform → 可改位置/旋转/缩放 + 替换第一材质球；禁用 → 不能修改
- 有 Avatar Mask → 不能控制除第一个以外的材质球

## 换装后缺腿 / 缺腰：身体遮罩残留

**机制**：Avatar 用身体上的形态键把被衣服盖住的皮肤藏起来（小腿、脚、脚趾、腰各自一组）。
这些键在穿上原装衣物时被设成"隐藏"，换装时**不会自动复位**。

**典型故障**：新加一个衣柜项，它把原装衣物隐藏了，但身体上给那件原生衣物准备的遮罩
形态键仍然生效。结果新衣服穿上之后**没有小腿 / 没有腰**——而所有其它静态检查都是绿的。

**怎么找配对**：不要问作者，从**作者自己的开关动画**反推——脱掉这件衣物时把哪些形态键
归零，那些键就是这件衣物的遮罩；MA Shape Changer 里设的键同样算。

**怎么查**：逐菜单状态（参数默认值 + 该选择 + 它落到的 FX 层 + 它启用的 MA 反应组件）
列出"这个状态隐藏了哪些衣物、哪些遮罩键还在生效"，再回到实际画面确认腿脚。
静态推算只能指出**哪个状态、哪些键**，贴不贴合仍以实际切换的画面为准。

**修法**：在该状态的菜单项上加 MA Shape Changer（Set，值归零），别全局关掉组件——
那会把其它状态的遮罩一起弄坏。

## 第三方工具链兼容性

| 工具 | VRCSDK 最低 | MA 最低 | 表情参数 |
|---|---|---|---|
| VRCFury / AAO | 与 SDK 一致 | N/A（AAO 需 1.x） | N/A |
| VirtualLens2 | 3.7.0+ | 1.8.0+ | 8 bit |
| VRCLens | 3.0.8+ | 集成 AV3Manager | 8 bit |

工具设计哲学：Non-Destructive（VRCFury / MA / VirtualLens2）vs Invasive（VRCLens）—— 选择取决于 Avatar 复用场景。

**Shader Locking**：上传时 VRChat 自动 Lock 材质（剥离未用功能、烘焙常量、属性不可动画）。Poiyomi 有 `Animated` / `Renamed` 标记可保持属性可动画；lilToon 无内置机制需手动 Lock；d4rkAvatarOptimizer **不支持** Poiyomi Renamed 模式。

## Avatar 相机已知问题（官方 tracked，未解决）

> **⚠️ 这一节只适用于 PC 端的 Avatar 相机工具，别拿它推断 Quest 能不能用。**
> Quest 上 Avatar 端相机是**完全禁用**的，不是"有这些 bug 所以体验差"。如果你手上是
> Quest 项目，正确结论是「不能用」——这一节里的 bug 根本轮不到发生。

```
1. Avatar Camera 不响应 DepthTextureMode → DoF 与 shader 行为异常
2. DoF 噪声无法关闭 → 视频录制与后期降噪困难
3. Avatar 相机使用 stale depth texture → 深度相关效果失效
```

这些是**PC 上仍然能做、但要注意的**问题。典型用途是 VirtualLens2 / VRCLens 这类
玩家本地相机工具（见上表）。World 端的相机是另一套规则——World 相机在 Quest 上可用。
