// Four model-facing tools, mirroring sculta-mcp's eval/inspect/tx/export.
import { runEval, runExport, runInspect, runTx } from './run.js';
import { specText, specTopicText } from './engine.js';
import { apply as applyUpdate, check as checkUpdate, dismiss as dismissUpdate, status as updateStatus, updateNotice } from './updater.js';

/** The host supplies @deepseek-ai/dsh-tools; fall back to building JSON Schema ourselves. */
let defineTool;
try {
  ({ defineTool } = await import('@deepseek-ai/dsh-tools'));
} catch {
  defineTool = (definition) => ({ ...definition, parameters: parametersToJsonSchema(definition.parameters) });
}

function parametersToJsonSchema(parameters = {}) {
  const properties = {};
  const required = [];
  for (const [key, spec] of Object.entries(parameters ?? {})) {
    const property = {};
    if (spec?.type && spec.type !== 'json') property.type = spec.type;
    if (spec?.description) property.description = spec.description;
    if (Array.isArray(spec?.enum)) property.enum = spec.enum;
    properties[key] = Object.keys(property).length ? property : {};
    if (spec?.required) required.push(key);
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

const text = (value) => ({ schema: { type: 'string' }, render: (_args, result) => [{ type: 'text', text: result }] });

export function buildTools(ctx, settings) {
  const cfg = () => settings();
  const tool = (definition) => defineTool(definition);

  return [
    tool({
      name: 'sculta_eval',
      description:
        'Run Sculta-Pipe 3D code in this session (watertight polyhedral modeler). ' +
        'Strict by default: a non-manifold result or a shifted Boolean rolls back and writes nothing. ' +
        'out[] exports files to SCULTA/<name>/out (.glb/.step/.3mf/.stl/.obj/.png/.svg). ' +
        'Always check WT=ok and NM=0 in the returned observation. Default unit is metres; start physical parts with units("mm").',
      parameters: {
        code: { type: 'string', required: true, description: 'Sculta-Pipe script.' },
        name: { type: 'string', description: 'Project name under SCULTA/ (default "default").' },
        strict: { type: 'boolean', description: 'Reject non-manifold results and roll back (default true).' },
        unit: { type: 'string', description: 'm|cm|mm|um|in|ft; overrides the session unit.' },
        scene: { type: 'boolean', description: 'Export/render all named parts instead of the last one.' },
        out: { type: 'array', items: { type: 'string' }, description: 'Export paths, e.g. ["preview.png","part.glb"].' },
        view: { type: 'string', enum: ['quad', 'front', 'back', 'right', 'left', 'top', 'iso'], description: 'PNG camera view.' },
        size: { type: 'number', description: 'PNG size in pixels (default 512).' },
      },
      output: text(),
      timeoutMs: settings().timeoutMs,
      async execute(args, exec) {
        const { observation, project, files } = await runEval({
          ctx, agent: exec?.agent, config: cfg(), code: args.code,
          name: args.name, strict: args.strict !== false, unit: args.unit,
          scene: Boolean(args.scene), outputs: Array.isArray(args.out) ? args.out : [],
          view: args.view, size: args.size,
        });
        const lines = [observation.text.trim()];
        if (files.length) {
          lines.push('files:');
          for (const file of files) lines.push(`- ${file.path} (${file.bytes} B)${file.previewable ? '' : ' [not previewable]'}`);
        } else if (observation.ok) {
          lines.push(`project: ${project.dir}`);
        }
        for (const warning of observation.warnings ?? []) lines.push(`warn: ${warning}`);
        const notice = await updateNotice();
        if (notice) lines.push(notice);
        return lines.join('\n');
      },
    }),

    tool({
      name: 'sculta_inspect',
      description:
        'Inspect the current scene without mutating it: invariants, one part\'s CAD facts (planes, bores, wall thickness), ' +
        'craftsmanship lint plus assembly contacts, or the Sculta-Pipe language reference (spec).',
      parameters: {
        part: { type: 'string', description: 'Drill into one named part.' },
        lint: { type: 'boolean', description: 'Run geometric lint and the pairwise contact graph.' },
        spec: { type: 'string', description: 'Return the language reference: "pipe" | "compact" | "gbnf" | a topic (deform/curves/uv/remesh/scene).' },
      },
      output: text(),
      timeoutMs: settings().timeoutMs,
      async execute(args, exec) {
        if (args.spec) {
          if (args.spec === 'gbnf') return specText({ gbnf: true });
          if (args.spec === 'compact') return specText({ dialect: 'compact' });
          if (args.spec === 'pipe' || args.spec === 'dsl') return specText();
          return specTopicText(String(args.spec));
        }
        const { text: result } = await runInspect({
          ctx, agent: exec?.agent, config: cfg(), part: args.part, lint: Boolean(args.lint),
        });
        const notice = await updateNotice();
        return notice ? `${result}\n${notice}` : result;
      },
    }),

    tool({
      name: 'sculta_tx',
      description: 'Copy-on-write scene snapshots: checkpoint, rollback, undo or reset. Strict eval already rolls back failed edits, so use this only before exploratory changes.',
      parameters: {
        action: { type: 'string', required: true, enum: ['checkpoint', 'rollback', 'undo', 'reset'] },
        tag: { type: 'string', description: 'Label for a checkpoint.' },
      },
      output: text(),
      timeoutMs: settings().timeoutMs,
      async execute(args, exec) {
        return runTx({ agent: exec?.agent, action: args.action, tag: args.tag });
      },
    }),

    tool({
      name: 'sculta_export',
      description:
        'Export the current scene to SCULTA/<name>/out: .glb/.step/.3mf/.stl/.obj/.png/.svg. ' +
        'GLB keeps materials and is the only format the previewer opens.',
      parameters: {
        paths: { type: 'array', items: { type: 'string' }, required: true, description: 'Output paths, e.g. ["part.glb","blueprint.svg"].' },
        name: { type: 'string', description: 'Project name (default "default").' },
        scene: { type: 'boolean', description: 'Export all named parts.' },
        view: { type: 'string', enum: ['quad', 'front', 'back', 'right', 'left', 'top', 'iso'], description: 'PNG camera view.' },
        size: { type: 'number', description: 'PNG size in pixels.' },
      },
      output: text(),
      timeoutMs: settings().timeoutMs,
      async execute(args, exec) {
        const paths = Array.isArray(args.paths) ? args.paths : [];
        if (!paths.length) throw new Error('paths is required');
        const { project, files } = await runExport({
          ctx, agent: exec?.agent, config: cfg(), name: args.name,
          outputs: paths, scene: Boolean(args.scene), view: args.view, size: args.size,
        });
        const lines = [`exported to ${project.dir}/out:`, ...files.map((f) => `- ${f.path} (${f.bytes} B)`)];
        const notice = await updateNotice();
        if (notice) lines.push(notice);
        return lines.join('\n');
      },
    }),

    tool({
      name: 'sculta_update',
      description:
        'Check for, install, or dismiss a newer sculta engine. check/status are read-only. ' +
        'apply downloads the release from the npm registry, verifies it and swaps the vendored engine; ' +
        'if the network fails the current engine stays and the error explains why. Ask the user before applying.',
      parameters: {
        action: { type: 'string', required: true, enum: ['check', 'apply', 'dismiss', 'status'] },
      },
      output: text(),
      timeoutMs: 120_000,
      async execute(args) {
        const action = String(args.action || '');
        const stamp = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : 'never');

        if (action === 'status') {
          const info = await updateStatus();
          return [
            `current: ${info.current}`,
            `latest : ${info.latest || '(unknown)'}`,
            `error  : ${info.error || 'none'}`,
            `checked: ${stamp(info.checkedAt)}`,
            info.dismissed ? `dismissed: ${info.dismissed}` : '',
          ].filter(Boolean).join('\n');
        }

        if (action === 'check') {
          const info = await checkUpdate({ force: true });
          if (info.error) return `更新检查失败：${info.error}\n继续使用当前版本 sculta ${info.current}。`;
          if (!info.available) return `已是最新：sculta ${info.current}（检查于 ${stamp(info.checkedAt)}）。`;
          return `发现新版本：sculta ${info.current} → ${info.latest}。请先问用户是否更新，确认后再调用 sculta_update action=apply。`;
        }

        if (action === 'dismiss') {
          const version = await dismissUpdate();
          return `已忽略 ${version || '当前'} 的更新提示。`;
        }

        if (action === 'apply') {
          const result = await applyUpdate();
          if (!result.changed) return `已是最新 sculta ${result.version}，无需更新。`;
          return `已更新 sculta ${result.previous} → ${result.version}。引擎会在下一次调用时重新加载。`;
        }

        throw new Error(`unknown action: ${action}`);
      },
    }),
  ];
}
