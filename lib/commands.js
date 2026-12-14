// /scu3d: a thin CLI for humans. No args opens the floating console; args run
// the line immediately and answer with one summary line (full text goes to
// SCULTA/.run.log).
import fs from 'node:fs/promises';
import path from 'node:path';
import { runEval, runExport } from './run.js';
import { markOpen, sessionCwd, projectsRoot, projectDir, safeName } from './projects.js';
import { specText, specTopicText } from './engine.js';
import { sessionFor } from './sessions.js';
import { ensureViewerServer, stopViewerServer } from './viewer-server.js';
import { apply as applyUpdate, check as checkUpdate } from './updater.js';

const VALUE_FLAGS = new Set(['--out', '--render', '--draw', '--size', '--view', '--unit', '--name', '--topic', '--file']);

export function tokenize(line) {
  const args = [];
  let current = '';
  let quote = null;
  for (const ch of String(line ?? '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ' ' || ch === '\t') {
      if (current) { args.push(current); current = ''; }
      continue;
    }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}

export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const name = token.slice(2);
      if (VALUE_FLAGS.has(token) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        const value = argv[++i];
        if (name === 'out' || name === 'render' || name === 'draw') {
          flags[name] = [...(flags[name] ?? []), ...value.split(',')];
        } else {
          flags[name] = value;
        }
      } else {
        flags[name] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

const HELP = [
  'sculta> 可用命令（省略 sculta 前缀）：',
  '  eval <file.sculta> [--out x.glb] [--render x.png] [--draw x.svg] [--scene] [--unit mm] [--size 512] [--view iso] [--no-strict] [--name p]',
  '  lint <file.sculta>',
  '  export <x.glb> [x.step ...] [--scene]',
  '  spec [--topic uv] [--gbnf]',
  '  update [apply]       检查引擎更新；apply 才会安装',
  '  help',
].join('\n');

function firstLine(observation) {
  return String(observation.text || '').split('\n').find((line) => line.trim()) || '';
}

async function readSource(cwd, positional) {
  const target = positional[0];
  if (!target) throw new Error('缺少脚本文件路径，例如 eval examples/flange.sculta');
  const resolved = path.isAbsolute(target) ? target : path.resolve(cwd, target);
  return { code: await fs.readFile(resolved, 'utf8'), file: resolved, name: safeName(path.basename(target, path.extname(target))) };
}

export function createHandler(ctx, settings) {
  return async (invocation) => {
    const raw = String(invocation?.rawInput ?? '').trim();
    const config = settings();
    const cwd = await sessionCwd(ctx, invocation?.agent, invocation?.signal);
    const root = projectsRoot(cwd, config.projectsDir);

    const portFile = path.join(root, '.viewer-port');
    const startViewer = async () => {
      const viewer = await ensureViewerServer(cwd);
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(portFile, String(viewer.port), 'utf8');
      return viewer;
    };

    if (!raw) {
      await markOpen(ctx, invocation?.agent, config);
      let hint = '';
      try { hint = (await startViewer()).url; } catch { /* window falls back */ }
      return {
        kind: 'success',
        text: `Sculta 工作台已打开${hint ? ` · 3D 预览服务 ${hint}` : '（3D 预览服务启动失败，可用「命令」页）'}`,
      };
    }

    const argv = tokenize(raw);
    const command = argv.shift();
    const { flags, positional } = parseArgs(argv);

    // Every command except the viewer switch itself keeps the local viewer
    // pointed at this session workspace.
    if (command !== 'serve' && command !== 'update') {
      try { await startViewer(); } catch { /* the window falls back to the console tab */ }
    }

    try {
      if (command === 'help') return { kind: 'success', text: HELP };

      if (command === 'update') {
        if (String(positional[0]).toLowerCase() === 'apply') {
          const result = await applyUpdate();
          return {
            kind: 'success',
            text: result.changed
              ? `sculta 引擎已更新：${result.previous} → ${result.version}（下次调用重新加载）`
              : `已是最新 sculta ${result.version}`,
          };
        }
        const info = await checkUpdate({ force: true });
        if (info.error) return { kind: 'error', text: `更新检查失败：${info.error}（继续使用 ${info.current}）` };
        return {
          kind: 'success',
          text: info.available
            ? `发现新版本 ${info.current} → ${info.latest}。确认后运行 /scu3d update apply`
            : `已是最新 sculta ${info.current}`,
        };
      }

      if (command === 'serve') {
        if (String(positional[0]).toLowerCase() === 'off') {
          stopViewerServer();
          await fs.rm(portFile, { force: true }).catch(() => {});
          return { kind: 'success', text: '3D 预览服务已关闭' };
        }
        const viewer = await startViewer();
        return { kind: 'success', text: `3D 预览已就绪：${viewer.url}` };
      }

      if (command === 'spec') {
        const text = flags.gbnf ? await specText({ gbnf: true }) : flags.topic ? await specTopicText(String(flags.topic)) : await specText();
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(path.join(root, '.run.log'), text, 'utf8');
        return { kind: 'success', text: `Sculta 语言手册已写入 SCULTA/.run.log（${text.length} 字符）` };
      }

      if (command === 'eval' || command === 'lint') {
        const source = await readSource(cwd, positional);
        const outputs = [...(flags.out ?? []), ...(flags.render ?? []), ...(flags.draw ?? [])];
        const { observation, files } = await runEval({
          ctx, agent: invocation?.agent, config,
          code: source.code,
          name: flags.name || source.name,
          strict: !flags['no-strict'],
          unit: flags.unit,
          scene: Boolean(flags.scene),
          outputs,
          view: flags.view,
          size: flags.size ? Number(flags.size) : undefined,
        });

        const logLines = [observation.text.trim()];
        if (observation.warnings?.length) logLines.push('', ...observation.warnings.map((w) => `warn: ${w}`));
        if (files.length) logLines.push('', ...files.map((f) => `file: ${f.path} (${f.bytes} B)`));
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(path.join(root, '.run.log'), logLines.join('\n'), 'utf8');

        if (command === 'lint' && observation.ok) {
          const session = await sessionFor(invocation?.agent);
          const report = session.lint();
          await fs.writeFile(path.join(root, '.run.log'), `${observation.text}\n\n${report.text}`, 'utf8');
        }

        const head = firstLine(observation);
        const summary = `${observation.ok ? 'OK' : 'FAIL'} ${head.replace(/^\w+\s*/, '')}${files.length ? ` · ${files.length} 个文件` : ''}`;
        return { kind: observation.ok ? 'success' : 'error', text: summary };
      }

      if (command === 'export') {
        const outputs = [...positional, ...(flags.out ?? [])];
        if (!outputs.length) throw new Error('用法：export <x.glb> [x.step ...]');
        const active = await fs.readFile(path.join(root, '.active'), 'utf8').catch(() => 'default');
        const name = flags.name || safeName(active.trim() || 'default');
        const { files } = await runExport({
          ctx, agent: invocation?.agent, config, name, outputs,
          scene: Boolean(flags.scene), view: flags.view,
          size: flags.size ? Number(flags.size) : undefined,
        });
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(path.join(root, '.run.log'), files.map((f) => `file: ${f.path} (${f.bytes} B)`).join('\n'), 'utf8');
        return { kind: 'success', text: `已导出 ${files.length} 个文件到 ${path.basename(files[0]?.path ? path.dirname(files[0].path) : 'out')}/` };
      }

      return { kind: 'error', text: `未知命令 "${command}"\n\n${HELP}` };
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      await fs.mkdir(root, { recursive: true }).catch(() => {});
      await fs.writeFile(path.join(root, '.run.log'), `✖ ${message}`, 'utf8').catch(() => {});
      return { kind: 'error', text: message };
    }
  };
}
