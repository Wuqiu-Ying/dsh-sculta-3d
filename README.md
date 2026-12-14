# dsh-sculta-3d

简体中文 | [English](README_EN.md)

这个插件基于[Sculta](https://github.com/wrong-nebula/sculta)开发，将Sculta封装进了一个DeepSeek Harness插件，以便能够在DSH里面使用Sculta。

这个插件封装了Sculta的四个工具，并且基于Sculta原有的MCP为DSH适配了接口

> 说明：Sculta 自带的是四个工具（对应上游 MCP 的 `eval` / `inspect` / `tx` / `export`）；当前版本还多注册了一个插件自有的 `sculta_update`，用来检查/更新插件内置的 sculta 引擎。

同时在DSH中添加了一个可通过斜杠命令"/scu3d"激活的浮动窗口，用于预览<code>.glb</code>文件

![Sculta 工作台](assets/workbench.png)

窗口里内嵌了完整的本地预览页：左侧模型列表、中间 3D 视图、右侧场景面板（背景颜色、网格上下平移、光源位置与亮度、旋转模型）、底部终端。关闭或最小化窗口不会停掉预览服务，下次打开仍是上次的模型、视角和窗口大小。

## 演示

以下是通过此插件分别使用照片和加工图纸建模的效果演示图：

1. 使用照片对耳塞进行建模

![耳塞照片](assets/demo-earplugs-photo.jpg)

![耳塞建模结果](assets/demo-earplugs.png)

只给了几张实物照片，模型自己量了比例、用旋转体母线重建了两枚耳塞：两个独立零件、约 11,264 个三角面、包围盒约 29 × 35 × 38 mm，校验 `WT=ok NM=0`。

2. 使用图纸对零件进行建模

![端盖加工图纸](assets/demo-end-cover-drawing.png)

![端盖建模结果](assets/demo-end-cover.png)

按端盖图纸建模：Φ200 法兰、Φ100 / Φ140 凸台、Φ67 通孔、Φ90H7 腔、Φ130 沉孔、10×Φ11 均布孔、2×Φ5；校验 `WT=ok NM=0`、`genus=13`、200 × 200 × 23 mm、体积 203,179 mm³，同时导出 STL / STEP / 3MF。

## 安装

| 方式 | 做法 |
| --- | --- |
| npm | `npm install dsh-sculta-3d`，或在 DSH 插件管理页按包名安装 |
| 本地目录 | 插件管理页 “Add plugin” → 选择本目录，或 `dsh plugin --profile <profile> add link:<绝对路径>` |

依赖：DeepSeek Harness（带插件系统）与 Node.js 18+。不需要 Rust 工具链、Blender 或 GPU。

启用时才挂载工具：五个工具、`/scu3d` 命令、浮窗与 WASM 会话都挂在插件生命周期上，禁用后不会留下后台进程或常驻提示，工具也不可再调用。与 Sculta 自带的 MCP 配置同时启用会出现两套工具，建议二选一。使用的时候记得明确告诉大肥鱼要用Sculta来建模。

## 能做什么

| 组件 | 作用 |
| --- | --- |
| `sculta_eval` | 执行 Sculta-Pipe 脚本；`strict` 默认开启，非流形或布尔位移会整体回滚且不落盘；`out[]` 可以一次导出多个文件 |
| `sculta_inspect` | 场景不变量、单零件 CAD 事实（平面 / 孔 / 壁厚）、工艺 lint 与装配接触图、语言手册 |
| `sculta_tx` | `checkpoint` / `rollback` / `undo` / `reset` |
| `sculta_export` | 导出 `.glb` `.step` `.3mf` `.stl` `.obj` `.png` `.svg` |
| `sculta_update`（插件新增） | 检查 / 安装 / 忽略内置 sculta 引擎的更新（`check` · `apply` · `dismiss` · `status`） |
| `/scu3d` | 无参数打开工作台浮窗；带参数直接执行一条命令，只回一行摘要 |

工具的名字、参数与返回语义与 `sculta-mcp` 同构（多一个工程名参数，PNG 改为落盘而不是内联图片）；产物落在会话工作区：

```
SCULTA/<工程>/
├─ main.sculta    脚本（会话重启后据此回放）
├─ session.json   最近一次不变量快照
└─ out/           导出物（.glb / .step / .3mf / .stl / .obj / .png / .svg）
```

一段最小的脚本（注意默认单位是米，实物件先声明 `units("mm")`）：

```text
units("mm")
flange = box(80, 40, 8)
  | cut(cyl(10, 20))
  | cut(cyl(3.2, 20), at=[(-30,-12,0), (-30,12,0), (30,-12,0), (30,12,0)])
  | bevel(vertical, 2.5)
```

命令行入口：

```text
/scu3d                                        打开工作台浮窗
/scu3d eval part.sculta --out out/part.glb   直接执行，结果显示在浮窗与 SCULTA/.run.log
/scu3d update                                 检查引擎更新（update apply 才安装）
```

## 工作原理

Sculta 自身有三个入口——MCP（stdio JSON-RPC）、CLI（argv / stdin）、WASM 库（`lib/edge.mjs`）——而 DSH 需要的是“工具”和“命令 + 界面”。插件没有重写建模逻辑，它只做了三层本地化：

| 层 | 上游 | 插件里的形态 | 本地化掉了什么 |
| --- | --- | --- | --- |
| 协议层 | `sculta-mcp` | 五个 Host 工具 | 进程与 JSON-RPC，保留 schema 与语义 |
| 交互层 | `sculta` CLI | `/scu3d` 命令 + 工作台浮窗 | 终端进程，保留子命令与参数 |
| 渲染层 | CLI 的 PNG/SVG、MCP 内联图 | 本地 three.js 预览页 | 内联 base64，改成可旋转缩放的本地页面 |

一次建模请求的路径：

```
你 → 模型 → sculta_eval ──► ScultaSession（进程内 WASM，单例引擎）
                              │  求值 / 水密校验 / 事务回滚
                              ├─► SCULTA/<工程>/main.sculta   （磁盘是真相）
                              └─► out/*.glb ──► 本地预览页 ──► /scu3d 浮窗（iframe）
```

### 状态与回滚

- 每个 agent 一个 `ScultaSession`，引擎是进程级单例；会话被插件重载释放后会自动重建。
- 成功求值后脚本会存进 `main.sculta`；会话重启（或 fork）时先回放这份脚本，磁盘是真相、内存只是缓存。
- `strict` 默认开启：非流形、零体积、布尔近似位移等会让整次求值回滚，返回 `ok:false` 与告警，**不写任何文件**（对应 CLI 退出码 3）。
- `sculta_tx` 的 `checkpoint` / `rollback` / `undo` / `reset` 直接走引擎的写时复制快照。

### 浮窗与本地预览服务

- `/scu3d` 在 `127.0.0.1:12779` 起一个只监听本机的 HTTP 服务（端口被占用会自动 +1），并把会话工作区交给它。
- 服务端只有：静态预览页、`/api/models`（扫描 `SCULTA/*/out/**/*.glb`）、`/model?path=`（只放行 `SCULTA/` 下的 `.glb`）、`/api/run`（把终端输入切成 argv 交给内置 CLI，不起 shell，30 秒超时、每流 200 KB 上限）。
- 浮窗本身是 DSH 客户端里的 `shell.overlay` 组件：标题栏 +「3D 工作台」/「命令」两个页签。3D 页签用 iframe 嵌入上面的页面。
- 窗口与服务是两件事：关闭 / 最小化只隐藏窗口；「关闭 3D 预览」才停服务；重开窗口只有在服务偏好为开且探活失败时才补发一次 `serve`。iframe 在窗口隐藏时保持挂载，所以模型选中、相机、面板开合都不会丢。
- 模型列表每 2.5 秒拉一次快照，新导出或删除的模型会自动出现在列表里，当前模型高亮；悬停显示可读的 Windows 路径。
- 若 DSH 的 CSP 阻止 iframe，可以退回「命令」页签（它直接走 Host 命令，不依赖本地服务）。

### 引擎更新

Sculta 在持续更新，插件会自己盯着：

- 启动时最多每 24 小时查一次 `registry.npmjs.org/sculta-3d/latest`（一次 HTTPS 请求，`updateCheck: false` 可关）。
- 发现新版本时只在工具结果末尾附一行提示；**模型会先问你是否更新**，你同意后才会 `sculta_update action=apply`。也可以直接 `/scu3d update` 查看、`/scu3d update apply` 安装。
- 安装流程：下载 npm tarball → 校验 `sha512` → 用 Node 内置 zlib/tar 解到临时目录 → 释放会话与引擎 → 原子替换 `vendor/sculta-3d`。任一步失败（断网、证书、校验不符、重命名失败）都会保留当前版本并说明原因。

### 安全与隐私

- 唯一的网络请求是上述更新检查；没有遥测，没有账号体系。
- 建模在 DSH 进程内的 WASM 里完成，不启动子进程；只有本地预览页的终端接口会按 argv 调用内置 CLI。
- 预览服务只监听 `127.0.0.1`，模型接口只允许 `SCULTA/` 下的 `.glb`。
- 脚本、快照和导出物都在会话工作区的 `SCULTA/` 目录下；禁用插件不会删除它们。

## 限制

- 默认单位是**米**：实物件请在脚本第一行写 `units("mm")`。
- 严格模式会整体回滚，`ok:false` 时不写任何文件。
- 预览只认 `.glb`；`.3mf` / `.step` / `.blend` 不能转着看（可以用 `sculta_export` 再导一份 glb）。
- 脚本注释与标识符必须是 ASCII（上游解析器限制）。
- 依赖照片 / 图纸建模时，尺寸只能按图估算，精确值需要你提供实测数据。

## 开发

```bash
node tests/smoke.mjs     # 引擎 → 求值 → 导出 → 不变量
node tests/commands.mjs  # /scu3d 解析、标记文件、serve / off
node tests/window.mjs    # 本地预览服务、模型列表、越权拦截、CLI 桥
node tests/host.mjs      # 工具与命令的注册路径
node tests/update.mjs    # 假注册表：检查 → 安装 → 失败保持当前版本
```

目录：

```
lib/       引擎加载、会话表、工程目录、执行入口、工具与命令、viewer 服务、更新器
client/    shell.overlay 工作台窗口
viewer/    预览页与 GLB 组件（three.js r147，本地 vendor）
vendor/    sculta-3d 运行时（wasm + lib + bin）
locale/    meta.title / description
docs/      插件详情页与设计说明
tests/     上述五组测试
assets/    README 截图
```

开发说明与设计取舍见 [docs/DESIGN.md](docs/DESIGN.md)，第三方组件与许可见 [NOTICE.md](NOTICE.md)。

## 许可与致谢

- 本插件：GPL-3.0-or-later。
- 内置的 [sculta](https://github.com/wrong-nebula/sculta) 运行时（0.4.6，未修改）：GPL-3.0-or-later，版权归 wrong-nebula；已取得作者关于本插件二次开发与再分发的确认。
- [three.js](https://threejs.org/) r147：MIT。
- 人工智能开发者：DeepSeek-V4.1-Flash
