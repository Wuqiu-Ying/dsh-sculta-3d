# dsh-sculta-3d

[简体中文](README.md) | English

This plugin is built on [Sculta](https://github.com/wrong-nebula/sculta). It wraps Sculta in a DeepSeek Harness plugin so that Sculta can be used inside DSH.

It packages Sculta's four tools and adapts the existing Sculta MCP interface for DSH.

> Note: Sculta ships four tools (`eval` / `inspect` / `tx` / `export` in the upstream MCP). This version additionally registers a plugin-owned `sculta_update` tool to check for and update the bundled sculta engine.

It also adds a floating window in DSH, opened with the slash command `/scu3d`, for previewing `.glb` files.

![Sculta workbench](assets/workbench.png)

The window embeds a full local preview page: a model list on the left, the 3D view in the middle, a scene panel on the right (background colour, grid offset, light position and brightness, model rotation), and a terminal at the bottom. Closing or minimising the window does not stop the preview service; reopening keeps the last model, camera and window size.

## Demo

The following screenshots show modeling from a photo and from an engineering drawing with this plugin:

1. Modeling earplugs from a photo

![earplugs photo](assets/demo-earplugs-photo.jpg)

![earplugs model](assets/demo-earplugs.png)

Given only a few photos of the real object, the model measured the proportions itself and rebuilt the two earplugs from revolved profiles: two independent parts, about 11,264 triangles, bounding box roughly 29 × 35 × 38 mm, checked `WT=ok NM=0`.

2. Modeling a part from a drawing

![end cover drawing](assets/demo-end-cover-drawing.png)

![end cover model](assets/demo-end-cover.png)

Built as an end cover from the drawing: Φ200 flange, Φ100 / Φ140 bosses, Φ67 through bore, Φ90H7 cavity, Φ130 counterbore, 10×Φ11 holes on a bolt circle, 2×Φ5; checked `WT=ok NM=0`, `genus=13`, 200 × 200 × 23 mm, volume 203,179 mm³, exported as STL / STEP / 3MF.

## Installation

| Option | How |
| --- | --- |
| npm | `npm install dsh-sculta-3d`, or install by package name from the DSH plugin manager |
| Local folder | Plugin manager → “Add plugin” → choose this folder, or `dsh plugin --profile <profile> add link:<absolute path>` |

Requires DeepSeek Harness (with the plugin system) and Node.js 18+. No Rust toolchain, Blender or GPU needed.

Tools are mounted only while the plugin is enabled: the five tools, the `/scu3d` command, the window and the WASM sessions all hang off the plugin lifecycle. Once disabled nothing stays behind — no background process, no resident prompt, and the tools can no longer be called. Don't enable it alongside Sculta's own MCP configuration: you would get two sets of tools and should pick one. When using it, remember to explicitly tell 大肥鱼 (the assistant) to use Sculta for modeling.

## What it can do

| Component | Purpose |
| --- | --- |
| `sculta_eval` | Run Sculta-Pipe scripts; `strict` is on by default, non-manifold results or shifted Boolean operations roll back and write nothing; `out[]` exports several files in one call |
| `sculta_inspect` | Scene invariants, one part's CAD facts (planes / bores / wall thickness), craftsmanship lint and assembly contact graph, language reference |
| `sculta_tx` | `checkpoint` / `rollback` / `undo` / `reset` |
| `sculta_export` | Export `.glb` `.step` `.3mf` `.stl` `.obj` `.png` `.svg` |
| `sculta_update` (added by this plugin) | Check / install / dismiss updates of the bundled sculta engine (`check` · `apply` · `dismiss` · `status`) |
| `/scu3d` | No arguments opens the workbench window; with arguments runs one command and returns a one-line summary |

Tool names, arguments and result semantics mirror `sculta-mcp` (plus one project-name parameter; PNGs are written to disk instead of returned as inline images). Output lands in the session workspace:

```
SCULTA/<project>/
├─ main.sculta    script (replayed when the session restarts)
├─ session.json   snapshot of the last invariants
└─ out/           exports (.glb / .step / .3mf / .stl / .obj / .png / .svg)
```

A minimal script (note that the default unit is metres; declare `units("mm")` for physical parts):

```text
units("mm")
flange = box(80, 40, 8)
  | cut(cyl(10, 20))
  | cut(cyl(3.2, 20), at=[(-30,-12,0), (-30,12,0), (30,-12,0), (30,12,0)])
  | bevel(vertical, 2.5)
```

Command-line entry:

```text
/scu3d                                         open the workbench window
/scu3d eval part.sculta --out out/part.glb    run immediately; output goes to the window and SCULTA/.run.log
/scu3d update                                 check for an engine update (only `update apply` installs)
```

## How it works

Sculta has three entry points — MCP (stdio JSON-RPC), CLI (argv / stdin) and the WASM library (`lib/edge.mjs`) — while DSH wants “tools” and “commands + a UI”. The plugin does not rewrite the modeling logic; it only localises the three layers:

| Layer | Upstream | In the plugin | What was localised away |
| --- | --- | --- | --- |
| Protocol | `sculta-mcp` | five host tools | the process and JSON-RPC; schema and semantics kept |
| Interaction | `sculta` CLI | `/scu3d` command + workbench window | the terminal process; subcommands and arguments kept |
| Rendering | PNG/SVG files, inline MCP images | local three.js preview page | inline base64, replaced by a local page that can rotate and zoom |

Path of one modeling request:

```
you → model → sculta_eval ──► ScultaSession (in-process WASM, single engine)
                               │  evaluate / watertight check / rollback
                               ├─► SCULTA/<project>/main.sculta   (disk is the source of truth)
                               └─► out/*.glb ──► local preview page ──► /scu3d window (iframe)
```

### State and rollback

- One `ScultaSession` per agent; the engine is a process-wide singleton; a session released by a plugin reload is recreated automatically.
- After a successful evaluation the script is saved to `main.sculta`; on session restart (or fork) it is replayed first — disk is the source of truth, memory is only a cache.
- `strict` is on by default: non-manifold results, zero volume, shifted Boolean operations and similar roll back the whole evaluation, return `ok:false` with warnings and **write no files** (CLI exit code 3).
- `checkpoint` / `rollback` / `undo` / `reset` use the engine's copy-on-write snapshots directly.

### The window and the local preview service

- `/scu3d` starts a loopback-only HTTP service on `127.0.0.1:12779` (the port increments if busy) and hands it the session workspace.
- The server offers only: the static preview page, `/api/models` (scans `SCULTA/*/out/**/*.glb`), `/model?path=` (only `.glb` under `SCULTA/`), and `/api/run` (splits terminal input into argv for the bundled CLI, no shell, 30 s timeout, 200 KB per stream).
- The window itself is a `shell.overlay` component in the DSH client: title bar + two tabs, “3D workbench” and “Commands”. The 3D tab embeds the page above in an iframe.
- Window and service are separate: closing / minimising only hides the window; “Close 3D preview” stops the service. Reopening sends one `serve` only when the service preference is on and the health probe fails. The iframe stays mounted while the window is hidden, so model selection, camera and panel open/closed state survive.
- The model list polls every 2.5 s; newly exported or deleted models appear automatically and the current one is highlighted; hovering shows a readable Windows path.
- If DSH's CSP blocks the iframe, fall back to the “Commands” tab (it goes straight through the Host command and does not need the local service).

### Engine updates

Sculta is actively developed, so the plugin keeps an eye on it:

- At startup, at most once every 24 h, it asks `registry.npmjs.org/sculta-3d/latest` (one HTTPS request; turn it off with `updateCheck: false`).
- When a new version exists it only appends one notice line to tool results; **the model asks you first**, and only after you agree runs `sculta_update action=apply`. You can also use `/scu3d update` to check and `/scu3d update apply` to install.
- Install flow: download the npm tarball → verify `sha512` → extract to a temporary directory with Node's built-in zlib/tar → release sessions and engine → atomically replace `vendor/sculta-3d`. Any failure (network, certificate, integrity mismatch, rename) keeps the current version and explains why.

### Security and privacy

- The only network request is the update check above; no telemetry, no accounts.
- Modeling runs in WASM inside the DSH process; no child processes. Only the terminal endpoint of the local preview page invokes the bundled CLI by argv.
- The preview service only listens on `127.0.0.1`; the model endpoint only allows `.glb` under `SCULTA/`.
- Scripts, snapshots and exports stay under `SCULTA/` in the session workspace; disabling the plugin does not delete them.

## Limitations

- The default unit is **metres**: write `units("mm")` on the first line for physical parts.
- Strict mode rolls back the whole evaluation; an `ok:false` result writes no files.
- Only `.glb` is previewable; `.3mf` / `.step` / `.blend` cannot be viewed in the window (export another glb with `sculta_export`).
- Script comments and identifiers must be ASCII (upstream parser limit).
- When modeling from photos / drawings, dimensions are estimates from the reference; exact values need measurements from you.

## Development

```bash
node tests/smoke.mjs     # engine → evaluation → export → invariants
node tests/commands.mjs  # /scu3d parsing, marker files, serve / off
node tests/window.mjs    # local preview service, model list, access guard, CLI bridge
node tests/host.mjs      # tool and command registration paths
node tests/update.mjs    # fake registry: check → install → keep current version on failure
```

Layout:

```
lib/       engine loading, session table, project folders, run entry, tools & commands, viewer service, updater
client/    shell.overlay workbench window
viewer/    preview page and GLB component (three.js r147, vendored locally)
vendor/    sculta-3d runtime (wasm + lib + bin)
locale/    meta.title / description
docs/      plugin detail page and design notes
tests/     the five test suites above
assets/    README screenshots
```

Design notes and trade-offs: [docs/DESIGN.md](docs/DESIGN.md); third-party components and licences: [NOTICE.md](NOTICE.md).

## License and acknowledgements

- This plugin: GPL-3.0-or-later.
- Bundled [sculta](https://github.com/wrong-nebula/sculta) runtime (0.4.6, unmodified): GPL-3.0-or-later, copyright wrong-nebula; the author has confirmed secondary development and redistribution for this plugin.
- [three.js](https://threejs.org/) r147: MIT.
- AI developer: DeepSeek-V4.1-Flash
