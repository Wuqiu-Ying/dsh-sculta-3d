# Sculta 3D 建模 · 插件详情

## 这是什么

把 sculta（1.9 MB WASM、纯 Rust、无头三维建模引擎）接进 DSH：

- **给模型**：四个工具，语义与 sculta 自带的 MCP server 一致（eval / inspect / tx / export）
- **给人**：`/scu3d` 打开一个控制台浮窗，跑 sculta CLI 命令、看输出与产物预览
- **给两者同一套引擎**：同一进程内的 WASM 实例，无子进程、无网络

## 工具

| 工具 | 用途 |
| --- | --- |
| `sculta_eval` | 执行 Sculta-Pipe 脚本；`strict` 默认开启，失败整体回滚、不落文件；`out[]` 直接导出 |
| `sculta_inspect` | 不改变场景：不变量、单零件 CAD 事实（平面/孔/壁厚）、lint、语言手册 |
| `sculta_tx` | `checkpoint` / `rollback` / `undo` / `reset` |
| `sculta_export` | 导出 `.glb` `.step` `.3mf` `.stl` `.obj` `.png` `.svg` |
| `sculta_update` | 检查/安装/忽略引擎更新；新版本会先询问用户 |

典型回路：`sculta_eval`（看 `WT=ok NM=0`）→ `sculta_export(["part.glb","preview.png"])` → 用 `read_image` 看预览。

## /scu3d

- 不带参数：打开浮窗（2 秒内出现），可在里面逐条执行
- 带参数：直接执行并把摘要写进会话（完整输出在 `SCULTA/.run.log`）

```
/scu3d
/scu3d eval examples/flange.sculta --out out/flange.glb --render out/flange.png
/scu3d lint examples/flange.sculta
/scu3d spec --topic uv
```

## 引擎更新

启动时最多每 24 小时查询一次 npm 注册表。发现新版时，工具结果末尾会出现一行提示，
由模型询问用户后再执行安装；下载的 tarball 会校验 sha512 并原子替换 `vendor/sculta-3d`。
网络失败或校验失败时不改变当前版本。

## 目录约定

```
<会话工作区>/SCULTA/
├─ .open        浮窗触发标记
├─ .active      当前工程
├─ .run.log     最近一次执行的完整输出
└─ <工程>/
   ├─ main.sculta   脚本（会话重启后据此回放）
   ├─ session.json  最近一次不变量快照
   └─ out/          导出物（.glb/.png/.svg/...）
```

## 重要限制

1. **单位默认是米**。`box(4,2,0.4)` 是 4 米；做实物件请在脚本第一行写 `units("mm")`。
2. **严格模式会整体回滚**：非流形或布尔近似时 `sculta_eval` 返回 `ok:false` 且不写文件（对应 CLI 退出码 3）。
3. **预览只支持 `.glb`**：`.3mf/.step/.blend` 是导出格式，不能在窗口里转着看；需要预览就同时导一份 glb。
4. **浮窗执行会留日志**：每次运行在会话里留一行摘要；完整输出在 `.run.log`。
5. **与 MCP 版不要同时开**：会同时出现 `sculta_*` 和 `mcp__sculta__*` 两套工具，建议二选一。
6. **GPL-3.0-or-later**：vendored 的 sculta 是 GPL；自用无碍，对外分发本插件需遵守 GPL。
7. 浮窗里的 `.png/.svg` 可直接预览，`.glb` 目前只提示路径（用独立的 `viewer/` 页面拖入查看）。

## 卸载

在插件管理页禁用或移除即可。禁用后工具、`/scu3d`、浮窗与 WASM 会话全部归还；已生成的
`SCULTA/` 目录不会被删除。
