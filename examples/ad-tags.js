/**
 * examples/ad-tags.js
 *
 * Shared ad tags for the OpenPlayerJS examples, using JW Player's public test
 * ads. The examples double as E2E fixtures, so these must answer the same
 * way on every request: live ad servers (and ad blockers that sinkhole them)
 * made the ad tests fail intermittently.
 *
 * Usage (in any example's <script type="module">):
 *   import { vastPreroll, vmapPreMidPost } from './ad-tags.js';
 */

const BASE = 'https://playertest.longtailvideo.com';

/** Single linear VAST pre-roll (10s) — used in basic.html and youtube.html */
export function vastPreroll() {
  return `${BASE}/vast/preroll.xml`;
}

/**
 * VMAP pre/mid/post-roll schedule — used in ads.html. Kept next to this file: the
 * host's own VMAP sample spells its inline midroll `VASTData` (the spec element is
 * `VASTAdData`), so that break never plays.
 */
export function vmapPreMidPost() {
  return new URL('./vmap-pre-mid-post.xml', import.meta.url).href;
}
