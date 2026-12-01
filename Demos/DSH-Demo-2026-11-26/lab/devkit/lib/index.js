export { scanManifest, checkPackage, DEFAULT_SCOPES } from './scan.js';
export {
  CLIENT_MANIFEST_FILENAME,
  CLIENT_MANIFEST_SCHEMA_VERSION,
  ClientManifestError,
  normalizeClientManifest,
  readClientManifest,
  clientExportOf,
  capabilitySlotEntries,
  declaredSlotsOf,
  compareClientManifest,
  scanClientSlots,
  compareClientSource,
  checkClientManifest,
  checkSlotArtifacts,
} from './client-manifest.js';
export { startDevHost, connect, readDevConfig } from './dev-host.js';
export { createPlugin } from './create.js';
