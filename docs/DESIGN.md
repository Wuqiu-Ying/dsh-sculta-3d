# 设计说明（简版）

完整的开发期设计见主工作区 `docs/ARCHITECTURE.md`；这里是发布仓库内的浓缩版。

## 1. 定位：三层本地化

| 层 | 上游 | 本插件 |
| --- | --- | --- |
| 协议层 | `sculta-mcp`（stdio JSON-RPC） | 四个 Host 工具，schema/语义同构，不跑 MCP 进程 |
| 交互层 | `sculta` CLI | `/scu3d` 命令 + 内嵌预览页的工作台 |
| 渲染层 | CLI 的 PNG/SVG、MCP 内联图 | 本地 three.js viewer（可旋转/缩放） |

不新增上游没有的操作；参数、错误语义（0/1/2/3）与 CLI 对齐。

## 2. 组件

```
lib/engine.js          loadSculta() 单例；加载失败可重试
lib/sessions.js        每 agent 一个 ScultaSession；被释放自动重建；禁用时全部 free
lib/projects.js        SCULTA/<name>/ 规划、脚本落盘、.open/.active 标记、路径校验
lib/run.js             唯一执行入口（工具与命令共用）
lib/tools.js           四个工具
lib/commands.js        /scu3d 解析 + serve 开关
lib/viewer-server.js   127.0.0.1 静态页 + 模型列表 + /model + /api/run
client/index.js        shell.overlay 工作台（iframe 内嵌预览页）
viewer/                预览页与 glb-viewer 组件（three r147）
vendor/sculta-3d/      上游 WASM 运行时
```

## 3. 状态

- **会话**：`Map<agent, ScultaSession>`，取用前探活；插件被禁用时 `freeAllSessions()` + 释放引擎
- **工程**：`SCULTA/<name>/main.sculta` 是真相，磁盘兜住重启；内存只是缓存
- **窗口**：位置/尺寸/服务偏好存 localStorage；关闭/最小化只隐藏，iframe 与两个 tab 保持挂载
- **服务**：与窗口解耦——关窗继续跑；`/scu3d serve off` 才停

## 4. 安全边界

- 服务只监听 `127.0.0.1`；`/model` 仅允许 `SCULTA/` 下的 `.glb`
- 终端走 argv（不起 shell），限长、限时、限输出
- 无网络请求、无子进程（预览服务在进程内）

## 5. 已知限制

- 单位默认米；严格模式整体回滚
- 预览只认 `.glb`
- 脚本注释/标识符必须 ASCII
- 与 sculta 的 MCP 配置二选一
