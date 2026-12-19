/**
 * @openplayerjs/core
 *
 * Public API for the OpenPlayerJS core package.
 * Re-exports everything plugin and engine authors need to build on top of the player.
 */

// ─── Core ──────────────────────────────────────────────────────────────────
export { Core } from './core/index.js';

// ─── Plugin system ───────────────────────────────────────────────────────────
export { PluginRegistry } from './core/plugin.js';
export type { PlayerPlugin, PluginContext } from './core/plugin.js';

// ─── Media engine interfaces (custom engine authors) ─────────────────────────
export type { MediaEngineContext, MediaEnginePlugin, MediaSource } from './core/media.js';

// ─── Built-in engines ────────────────────────────────────────────────────────
export { BaseMediaEngine } from './engines/base.js';
export type { IEngine } from './engines/base.js';
export { DefaultMediaEngine } from './engines/html5.js';

// ─── Event system ────────────────────────────────────────────────────────────
export { EventBus } from './core/events.js';
export type { Listener, PlayerEvent, PlayerEventPayloadMap } from './core/events.js';

// ─── Overlay management (needed by ad-type plugins) ──────────────────────────
export { getOverlayManager } from './core/overlay.js';
export type { OverlayEvent, OverlayManager, OverlayMode, OverlayState } from './core/overlay.js';

// ─── Configuration ───────────────────────────────────────────────────────────
export type { PlayerConfig } from './core/configuration.js';

// ─── Constants (plugin / engine authors rely on EVENT_OPTIONS) ───────────────
export { DVR_THRESHOLD, EVENT_OPTIONS } from './core/constants.js';

// ─── Utilities ───────────────────────────────────────────────────────────────
export { formatTime, generateISODateTime, isAudio, isMobile, offset } from './core/utils.js';

// ─── Disposable store (used by UI controls) ───────────────────────────────────
export { DisposableStore } from './core/dispose.js';
export type { Disposer } from './core/dispose.js';

// ─── Internals exposed for testing and advanced use ───────────────────────────
export { Lease } from './core/lease.js';
export { StateManager } from './core/state.js';

export { HtmlMediaSurface } from './core/surface.js';
export type { MediaSurface, MediaSurfaceEvent, MediaSurfaceEventMap } from './core/surface.js';

// ─── Iframe engine primitives (custom iframe-based engine authors) ────────────
export { IframeMediaSurface } from './engines/iframe.js';
export type {
  IframeMediaAdapter,
  IframeMediaAdapterEvents,
  IframePlaybackState,
  IframeSurfaceOptions,
} from './engines/iframe.js';

// ─── Caption track provider (iframe engine caption support) ───────────────────
export type { CaptionTrack, CaptionTrackProvider } from './core/captions.js';
export { getCaptionTrackProvider, setCaptionTrackProvider } from './core/captions.js';
