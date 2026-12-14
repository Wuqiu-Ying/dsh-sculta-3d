// One ScultaSession per agent, like the MCP server's per-connection session.
// The registry heals itself: a plugin reload frees every WASM session, and the
// old WeakMap/Map entries must not be handed out again.
import { getEngine } from './engine.js';

const sessions = new Map();
const live = new Set();
let anonymous = null;

function isFreed(session) {
  try {
    session.syncStatus();
    return false;
  } catch {
    return true;
  }
}

function fresh(engine) {
  const session = engine.createSession();
  live.add(session);
  return session;
}

export async function sessionFor(agent) {
  const engine = await getEngine();
  if (!agent || typeof agent !== 'object') {
    if (!anonymous || isFreed(anonymous)) anonymous = fresh(engine);
    return anonymous;
  }
  let session = sessions.get(agent);
  if (!session || isFreed(session)) {
    session = fresh(engine);
    sessions.set(agent, session);
  }
  return session;
}

export function dropSession(session) {
  if (!session) return;
  try { session.free(); } catch { /* already gone */ }
  live.delete(session);
  anonymous = null;
}

/** Called from the plugin's own effect cleanup: give every WASM session back. */
export function freeAllSessions() {
  for (const session of live) {
    try { session.free(); } catch { /* ignore */ }
  }
  live.clear();
  sessions.clear();
  anonymous = null;
}
