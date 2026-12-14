// dsh-sculta-3d: mounts sculta's four tools and the /scu3d console.
// Nothing is registered outside ctx.effect: disabling the plugin gives it all back.
import { buildTools } from './tools.js';
import { createHandler } from './commands.js';
import { getEngine, releaseEngine } from './engine.js';
import { freeAllSessions } from './sessions.js';
import { stopViewerServer } from './viewer-server.js';
import { autoCheck } from './updater.js';

export const name = 'dsh-sculta-3d';
export const inject = ['tools'];

export function apply(ctx, config = {}) {
  const settings = () => ({
    projectsDir: config.projectsDir || 'SCULTA',
    defaultUnit: config.defaultUnit || 'm',
    timeoutMs: Number(config.timeoutMs) || 30_000,
    updateCheck: config.updateCheck !== false,
    updateCheckHours: Number(config.updateCheckHours) || 24,
  });

  // Warm the WASM instance without holding up activation; the tools exist already.
  void getEngine().catch((error) => {
    ctx.logger?.warn?.(`dsh-sculta-3d: engine warmup failed: ${error && error.message ? error.message : error}`);
  });

  // Stale-cache engine check: one background request at most every N hours.
  // A failure is recorded and ignored; the current engine keeps working.
  if (settings().updateCheck) {
    void autoCheck({ hours: settings().updateCheckHours }).catch((error) => {
      ctx.logger?.warn?.(`dsh-sculta-3d: update check failed: ${error && error.message ? error.message : error}`);
    });
  }

  for (const definition of buildTools(ctx, settings)) {
    ctx.effect(() => ctx.tools.register(definition));
  }

  const definition = () => ({
    name: 'scu3d',
    description: '打开 Sculta 工作台浮窗；带参数则直接执行一条命令',
    input: { hint: '[eval <file.sculta> --out out/x.glb]' },
    handler: createHandler(ctx, settings),
  });

  // Commands may mount after this plugin: wait for the service instead of
  // silently skipping registration (the /scu3d "no reaction" bug).
  const commands = ctx.get?.('commands');
  if (commands?.register) {
    ctx.effect(() => commands.register(definition()));
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['commands'], (inner) => {
      const effect = typeof inner.effect === 'function' ? inner.effect.bind(inner) : ctx.effect.bind(ctx);
      effect(() => inner.commands.register(definition()));
    });
  } else {
    ctx.logger?.warn?.('dsh-sculta-3d: commands service unavailable; /scu3d is disabled');
  }

  // Hand the WASM resources back when the plugin is disabled.
  ctx.effect(() => () => {
    freeAllSessions();
    releaseEngine();
    stopViewerServer();
  });
}
