// WASM engine loader: one cached instance for the whole Host process.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { vendorRoot } from './paths.js';

const entry = path.join(vendorRoot, 'lib', 'index.mjs');

let engine = null;
let loading = null;

export async function getEngine() {
  if (engine) return engine;
  if (!loading) {
    loading = (async () => {
      const module = await import(pathToFileURL(entry).href);
      engine = await module.loadSculta();
      return engine;
    })().catch((error) => {
      loading = null;
      throw new Error(`sculta engine failed to load: ${error && error.message ? error.message : error}`);
    });
  }
  return loading;
}

/** Drop the cached instance so the next call re-instantiates the WASM module. */
export function releaseEngine() {
  engine = null;
  loading = null;
}

export async function specText(options = {}) {
  const instance = await getEngine();
  return instance.spec(options);
}

export async function specTopicText(topic) {
  const instance = await getEngine();
  return instance.specTopic(topic);
}
