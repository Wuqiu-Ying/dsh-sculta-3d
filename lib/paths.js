// Shared paths. The vendor root is overridable so the updater can be tested
// against a throwaway copy of the engine.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const packageRoot = path.resolve(here, '..');
export const vendorRoot = process.env.SCULTA_VENDOR_ROOT
  ? path.resolve(process.env.SCULTA_VENDOR_ROOT)
  : path.join(packageRoot, 'vendor', 'sculta-3d');
export const viewerRoot = path.join(packageRoot, 'viewer');
