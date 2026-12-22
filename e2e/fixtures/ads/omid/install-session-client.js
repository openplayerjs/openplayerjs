/**
 * Loads IAB's OMID JS Session Client into the page from its unmodified sources.
 *
 * Upstream compiles the sources with Closure Compiler into one bundle. Here each file is
 * evaluated as a Closure module (goog.module / goog.require) in dependency order, and the
 * exports are published the way the bundle's UMD wrapper does: frozen, under a version key
 * and under 'default' on window.OmidSessionClient.
 */

const FILES = [
  'client/common/internal-message.js',
  'client/common/constants.js',
  'client/common/communication.js',
  'client/common/args-checker.js',
  'client/common/exporter.js',
  'client/session-client/partner.js',
  'client/session-client/verification-script-resource.js',
  'client/session-client/universal-ad-id.js',
  'client/session-client/context.js',
  'client/common/omid-global-provider.js',
  'client/session-client/omid-js-session-interface.js',
  'client/common/rectangle.js',
  'client/common/guid.js',
  'client/common/logger.js',
  'client/common/event-typedefs.js',
  'client/common/version-utils.js',
  'client/common/args-serde.js',
  'client/common/service-method-utils.js',
  'client/common/window-utils.js',
  'client/common/direct-communication.js',
  'client/common/post-message-communication.js',
  'client/common/detect-omid.js',
  'client/common/service-communication.js',
  'client/session-client/ad-session.js',
  'client/common/vast-properties.js',
  'client/session-client/ad-events.js',
  'client/session-client/constants-exports.js',
  'client/session-client/media-events.js',
  'client/session-client/omid-version.js',
  'client/session-client/service-communication.js',
  'client/session-client/vast-properties-exports.js',
  'client/session-client/verification-vendor.js',
  'client/common/version.js',
];

const base = new URL('./', import.meta.url);

/** Evaluates the sources and returns each Closure module's exports by module name. */
async function loadModules() {
  const sources = await Promise.all(
    FILES.map(async (file) => {
      const response = await fetch(new URL(file, base));
      if (!response.ok) throw new Error(`Could not load ${file}: ${response.status}`);
      return response.text();
    })
  );

  const modules = new Map();
  for (const source of sources) {
    const name = /goog\.module\('([^']+)'\)/.exec(source)?.[1];
    if (!name) throw new Error('A source file is not a goog.module');
    const requires = [...source.matchAll(/goog\.require\('([^']+)'\)/g)].map((match) => match[1]);
    modules.set(name, { source, requires });
  }

  const exportsByName = {};
  const omidExports = {};
  const goog = {
    module() {},
    require(name) {
      if (!(name in exportsByName)) throw new Error(`goog.require('${name}') before it was loaded`);
      return exportsByName[name];
    },
  };

  const loading = new Set();
  const load = (name) => {
    if (name in exportsByName) return;
    const entry = modules.get(name);
    if (!entry) throw new Error(`No source for module ${name}`);
    if (loading.has(name)) throw new Error(`Circular goog.require at ${name}`);
    loading.add(name);
    entry.requires.forEach(load);
    // The bundle's wrapper defines omidGlobal and omidExports around every module; a module may
    // still declare its own omidGlobal, so they live one scope out.
    const run = new Function(
      'goog',
      'globalScope',
      'exportsScope',
      `const omidGlobal = globalScope, omidExports = exportsScope;
      return (function () {
        let exports = {};
        ${entry.source}
        return exports;
      })();`
    );
    exportsByName[name] = run(goog, window, omidExports);
    loading.delete(name);
  };
  [...modules.keys()].forEach(load);

  return { exportsByName, omidExports };
}

function deepFreeze(object) {
  if (typeof object === 'string') return object;
  for (const key of Object.keys(object)) object[key] = deepFreeze(object[key]);
  return Object.freeze(object);
}

/** Publishes window.OmidSessionClient and returns the loaded modules for the stand-in service. */
export async function installSessionClient() {
  const { exportsByName, omidExports } = await loadModules();
  const version = exportsByName['omid.common.version'].Version;
  for (const [key, value] of Object.entries(omidExports)) {
    const frozen = deepFreeze(value);
    Object.defineProperty(window, key, { value: {} });
    for (const name of [version, 'default']) {
      Object.defineProperty(window[key], name, { get: () => frozen, enumerable: true });
    }
  }
  return exportsByName;
}
