<!-- NOTICE — third-party components bundled in this repository -->

# 第三方组件与再分发说明

本仓库包含（并依赖）第三方作品。发布、分发或修改前请阅读本节。

## 1. sculta 运行时（GPL-3.0-or-later）

| 项 | 值 |
| --- | --- |
| 上游 | <https://github.com/wrong-nebula/sculta> |
| 包 | `sculta-3d@0.4.6`（npm） |
| 上游 commit（开发时对照） | `e6abfe4393e367d77213e9663e30d0542ac92b38` |
| 内置路径 | `vendor/sculta-3d/`（`wasm/`、`lib/`、`bin/`、原 `package.json`） |
| 修改情况 | **未修改**，逐字节复制的发布产物 |
| 版权 | wrong-nebula 及其贡献者 |
| 许可 | GNU General Public License v3.0 or later |

校验值（SHA-256）：

```
sculta.wasm   1,303,392 B   ecc2059dc9b40a2a5a0be4de0147a12227dbd45405714ecfccac6bb23f4513d3
lib/edge.mjs     18,889 B   4c73b5e9549e013d5504ea6e3fe70de6c7cf0b5a159bd4196a613e59f2d7ee1f
```

因为内置了 GPL 代码，**本插件整体按 GPL-3.0-or-later 分发**（见 [LICENSE](LICENSE)）。

## 2. three.js r147（MIT）

| 项 | 值 |
| --- | --- |
| 上游 | <https://github.com/mrdoob/three.js> |
| 内置路径 | `viewer/vendor/three.min.js`、`GLTFLoader.js`、`OrbitControls.js` |
| 版权 | three.js authors |
| 许可 | MIT |

```
three.min.js   607,784 B   f34446bf875b5fb0dcd93819ffe1d9e182d46634ee855f5d904c6c4ac7cdbc95
```

## 3. 网络访问

除更新检查外，本插件不发起任何网络请求。更新检查在插件启动时最多每 24 小时访问一次
`https://registry.npmjs.org/sculta-3d/latest`；安装新版本时再下载该版本的 tarball。
两者都可用 `config.updateCheck: false` 关闭。失败时保持当前内置版本。

## 4. 发布状态

上游为 GPL 项目，GPL 本身允许再分发（需保留版权与许可声明、提供对应源码）。
维护者已取得 sculta 作者关于本插件二次开发与再分发的授权（2026-12-14，由维护者确认）；本仓库按
GPL-3.0-or-later 发布。

发布时保留的义务：

1. 在仓库根保留 [LICENSE](LICENSE) 与本 NOTICE；
2. 发布包中提供 `vendor/sculta-3d/` 的对应源码获取方式（上游仓库地址：<https://github.com/wrong-nebula/sculta>）；
3. 若作者后续对署名或条款有新的要求，按作者要求调整。
