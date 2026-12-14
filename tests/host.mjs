// Verifies activation wiring: four tools, and /scu3d registered even when the
// commands service mounts after this plugin.
import assert from 'node:assert/strict';

const module = await import('../lib/index.js');
assert.deepEqual(module.inject, ['tools']);

const makeCtx = (withCommands) => {
  const tools = [];
  const commands = [];
  const injected = [];
  const commandService = { register: (definition) => { commands.push(definition.name); return () => {}; } };
  const ctx = {
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {}; },
    inject: (services, callback) => {
      injected.push(services.join(','));
      callback({ commands: commandService, effect: (fn) => fn() });
    },
    tools: { register: (definition) => { tools.push(definition.name); return () => {}; } },
    get: (name) => {
      if (name === 'workingDirectory') return { ensure: async () => process.cwd(), defaultDirectory: process.cwd() };
      if (name === 'commands' && withCommands) return commandService;
      return undefined;
    },
    logger: { warn() {} },
  };
  return { ctx, tools, commands, injected };
};

const eager = makeCtx(true);
module.apply(eager.ctx, {});
assert.deepEqual(eager.tools.sort(), ['sculta_eval', 'sculta_export', 'sculta_inspect', 'sculta_tx', 'sculta_update']);
assert.deepEqual(eager.commands, ['scu3d']);
assert.equal((await import('../lib/tools.js')).buildTools(eager.ctx, () => ({ timeoutMs: 1000 })).length, 5);

const lazy = makeCtx(false);
module.apply(lazy.ctx, {});
assert.deepEqual(lazy.tools.length, 5);
assert.deepEqual(lazy.injected, ['commands']);
assert.deepEqual(lazy.commands, ['scu3d']);

console.log('HOST OK: 5 tools, /scu3d registered both eagerly and after inject');
