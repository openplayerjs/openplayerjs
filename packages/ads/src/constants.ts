/**
 * Named constants for the ads package.
 *
 * Centralising magic numbers here makes thresholds and limits easy to audit
 * and change without hunting through implementation files.
 */

// ─── Skip UI ──────────────────────────────────────────────────────────────────

/** Seconds before ad end at which the skip button becomes active. */
export const SKIP_NEAR_END_THRESHOLD_S = 0.05;

/** Delta used to seek the ad video to "near end" when skip is triggered. */
export const SEEK_NEAR_END_DELTA_S = 0.001;

// ─── Non-linear ads ───────────────────────────────────────────────────────────

/** Fallback display duration (seconds) when VAST provides no minSuggestedDuration. */
export const NON_LINEAR_DEFAULT_DURATION_S = 10;

/** Polling interval (ms) used by dismissNonLinear to check whether the overlay is empty. */
export const NON_LINEAR_POLL_INTERVAL_MS = 50;

/** Longest (seconds) a non-linear ad stays up, whatever its minSuggestedDuration says. */
export const NON_LINEAR_DISMISS_MAX_WAIT_S = 30;

/** Longest (seconds) a SIMID creative can keep a linear ad up after its media ends (`simidMaxExtension`). */
export const SIMID_MAX_EXTENSION_S = 30;

/** How long (seconds) an end-card stays up unless the viewer closes it (`endCardDuration`). */
export const END_CARD_DURATION_S = 10;

// ─── Viewability ──────────────────────────────────────────────────────────────

/** How long half of the ad must be on screen to count as viewable (MRC), for a video and for a banner. */
export const VIEWABLE_VIDEO_MS = 2000;
export const VIEWABLE_DISPLAY_MS = 1000;

// ─── SIMID ────────────────────────────────────────────────────────────────────

/** Default iframe width (px) used as fallback when DOM layout is unavailable. */
export const SIMID_DEFAULT_WIDTH_PX = 640;

/** Default iframe height (px) used as fallback when DOM layout is unavailable. */
export const SIMID_DEFAULT_HEIGHT_PX = 360;

/** VAST's codes for a companion that is not shown. The ad plays on. */
export const COMPANION_ERRORS = {
  601: 'Companion is wider than its slot',
  603: 'Companion failed to load',
  604: 'No supported companion resource',
} as const;

/** How long a finished ad waits for its SIMID creative to acknowledge before unloading it. */
export const SIMID_UNLOAD_TIMEOUT_MS = 500;

/** Default wait for a VAST response (`adRequestTimeout`); matches the common 8 s ad SDK default. */
export const AD_REQUEST_TIMEOUT_MS = 8000;
/** Default wait for an ad's media file to load (`mediaLoadTimeout`, VAST error 402). */
export const MEDIA_LOAD_TIMEOUT_MS = 8000;

/** How often the countdown updates while a SIMID creative keeps the ad up after its media ended. */
export const AD_DURATION_TICK_MS = 250;
