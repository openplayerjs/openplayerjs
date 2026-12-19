/**
 * @openplayerjs/ui
 *
 * UI layer: player wrapper, center overlay, controls grid, and all built-in controls.
 * Peer dependency: @openplayerjs/core
 *
 * Stylesheet: import the CSS separately –
 *   import '@openplayerjs/player/openplayer.css';      // bundler
 *   <link rel="stylesheet" href="openplayer.css"> // CDN / <link>
 */

// ─── Main UI factory ─────────────────────────────────────────────────────────
export { createUI } from './ui.js';
export type { PlayerUIContext } from './ui.js';

// ─── Configuration ───────────────────────────────────────────────────────────
export { defaultLabels, defaultUIConfiguration, resolveUIConfig } from './configuration.js';
export type { PlayerUIConfig, ResolvedUIConfig } from './configuration.js';

// ─── Control system ──────────────────────────────────────────────────────────
export {
  buildControls,
  createControlGrid,
  normalizeControlsConfig,
  registerControl,
  DEFAULT_CONTROLS,
} from './control.js';
export type { Control, ControlPlacement, HorizontalSlot, VerticalSlot } from './control.js';

// ─── Instance-level extensions (adds player.controls) ────────────────────────
export { extendControls } from './extend.js';

// ─── Built-in control factories ──────────────────────────────────────────────
export { BaseControl } from './controls/base.js';
export { default as createCaptionsControl } from './controls/captions.js';
export { default as createCurrentTimeControl } from './controls/currentTime.js';
export { default as createDurationControl } from './controls/duration.js';
export { default as createFullscreenControl } from './controls/fullscreen.js';
export { default as createPlayControl } from './controls/play.js';
export { default as createProgressControl } from './controls/progress.js';
export { default as createSettingsControl } from './controls/settings.js';
export { default as createTimeControl } from './controls/time.js';
export { default as createVolumeControl } from './controls/volume.js';

// Auto-register built-in controls so buildControls() works in ESM without
// manual registerControl() calls (UMD does this lazily in Player.init).
import createCaptionsControlImpl from './controls/captions.js';
import createCurrentTimeControlImpl from './controls/currentTime.js';
import createDurationControlImpl from './controls/duration.js';
import createFullscreenControlImpl from './controls/fullscreen.js';
import createPlayControlImpl from './controls/play.js';
import createProgressControlImpl from './controls/progress.js';
import createSettingsControlImpl from './controls/settings.js';
import createTimeControlImpl from './controls/time.js';
import createVolumeControlImpl from './controls/volume.js';
import { registerControl } from './control.js';

registerControl('captions', createCaptionsControlImpl);
registerControl('currentTime', createCurrentTimeControlImpl);
registerControl('duration', createDurationControlImpl);
registerControl('fullscreen', createFullscreenControlImpl);
registerControl('play', createPlayControlImpl);
registerControl('progress', createProgressControlImpl);
registerControl('settings', createSettingsControlImpl);
registerControl('time', createTimeControlImpl);
registerControl('volume', createVolumeControlImpl);

// ─── Built-in Accessibility utilities ────────────────────────────────────────
export { setA11yLabel } from './a11y.js';
