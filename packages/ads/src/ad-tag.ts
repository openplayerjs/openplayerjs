import type { AdsPluginConfig, AdsSourceType, AdTagResolverContext, BreakAt } from './types';

type AdTagHooks = Pick<AdsPluginConfig, 'targeting' | 'userId' | 'adTagResolver' | 'requestInterceptor'>;

export function hasAdTagHooks(cfg: AdTagHooks): boolean {
  return Boolean(cfg.targeting || cfg.userId != null || cfg.adTagResolver || cfg.requestInterceptor);
}

/**
 * Replaces `{USER_ID}` and `{KEY}` macros in an ad tag URL. Values with no matching macro are
 * appended as query parameters (the user ID as `ppid`).
 */
export function applyTargeting(url: string, targeting: Record<string, string>, userId?: string): string {
  const appended: string[] = [];
  let result = url;
  const apply = (macro: string, param: string, value: string) => {
    if (result.includes(macro)) result = result.split(macro).join(encodeURIComponent(value));
    else appended.push(`${encodeURIComponent(param)}=${encodeURIComponent(value)}`);
  };
  if (userId !== undefined) apply('{USER_ID}', 'ppid', userId);
  for (const [key, value] of Object.entries(targeting)) apply(`{${key}}`, key, value);
  if (appended.length) result += (result.includes('?') ? '&' : '?') + appended.join('&');
  return result;
}

/**
 * The URL and headers of an ad request: targeting, then `adTagResolver`, then `requestInterceptor`. `null` when a hook
 * asks for the request to be dropped.
 */
export async function resolveAdTag(
  rawUrl: string,
  cfg: AdTagHooks,
  request: { breakId?: string; at: BreakAt; adType: AdsSourceType; contentSrc?: string }
): Promise<{ url: string; headers?: Record<string, string> } | null> {
  const userId = typeof cfg.userId === 'function' ? await cfg.userId() : cfg.userId;
  let url = applyTargeting(rawUrl, cfg.targeting ?? {}, userId);

  if (cfg.adTagResolver) {
    const context: AdTagResolverContext = { url, breakId: request.breakId, at: request.at, adType: request.adType };
    url = await cfg.adTagResolver(context);
    if (!url) return null;
  }

  if (cfg.requestInterceptor) {
    const intercepted = await cfg.requestInterceptor({
      url,
      headers: {},
      adType: request.adType === 'VMAP' ? 'vmap' : 'vast',
      contentSrc: request.contentSrc,
    });
    if (!intercepted) return null;
    const { headers } = intercepted;
    return { url: intercepted.url, ...(headers && Object.keys(headers).length > 0 && { headers }) };
  }

  return { url };
}

/** The macros VAST 4.3 allows in an ad request. Those the player has no value for become `-1`, unknown. */
const REQUEST_MACROS = new Set(
  `ADCATEGORIES ADCOUNT ADTYPE APIFRAMEWORKS APPBUNDLE BLOCKEDADCATEGORIES BREAKMAXADLENGTH BREAKMAXADS BREAKMAXDURATION
  BREAKMINADLENGTH BREAKPOSITION CACHEBUSTING CLICKTYPE CLIENTUA CONTENTID CONTENTPLAYHEAD CONTENTURI DEVICEIP DEVICEUA DOMAIN
  EXTENSIONS GDPRCONSENT IFA IFATYPE INVENTORYSTATE LATLONG LIMITADTRACKING MEDIAMIME MEDIAPLAYHEAD OMIDPARTNER PAGEURL
  PLACEMENTTYPE PLAYERCAPABILITIES PLAYERSIZE REGULATIONS SERVERSIDE SERVERUA TIMESTAMP TRANSACTIONID VASTVERSIONS
  VERIFICATIONVENDORS`.split(/\s+/)
);

export type RequestMacros = Partial<Record<string, string | number | (string | number)[]>>;

/** The address of the top-level page, without its fragment. In an iframe of another site, what the browser tells of it. */
function topPageUrl(): string {
  try {
    return window.top!.location.href.split('#')[0];
  } catch {
    return document.referrer;
  }
}

/** What does not depend on the player. Creative subtypes are AdCOM's: VAST 2 to 4.3, with their wrappers. */
const PAGE_MACROS: Partial<Record<string, () => string | number | (string | number)[]>> = {
  CACHEBUSTING: () => String(Math.floor(Math.random() * 1e8)).padStart(8, '0'),
  TIMESTAMP: () => new Date().toISOString(),
  PAGEURL: topPageUrl,
  DOMAIN: () => (topPageUrl() ? new URL(topPageUrl()).hostname : ''),
  VASTVERSIONS: () => [2, 3, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16],
  EXTENSIONS: () => 'AdVerifications',
  SERVERSIDE: () => 0,
};

/**
 * Replaces the macros VAST allows in the URL of an ad request. vast-client only replaces those of tracking URLs.
 * A tag built with `URLSearchParams` has its brackets encoded. Anything else in brackets is left alone.
 */
export function applyRequestMacros(url: string, values: RequestMacros = {}): string {
  return url.replace(/(?:\[|%5B)([A-Z]+)(?:\]|%5D)/gi, (written, name: string) => {
    const macro = /^(cachebusting|timestamp)$/i.test(name) ? name.toUpperCase() : name;
    if (!REQUEST_MACROS.has(macro)) return written;
    const value = values[macro] ?? PAGE_MACROS[macro]?.();
    const encoded = [value ?? ''].flat().map(encodeURIComponent).join(',');
    return encoded || '-1';
  });
}

/** Requests a tracking URL that has no `VASTTracker` of its own. */
export function firePixel(url: string, errorCode = 900, errorMessage = ''): void {
  new Image().src = applyRequestMacros(
    url
      // `[ERRORCODE]` is VAST's name for it, the others are VMAP's.
      .replace(/\[ERROR_?CODE\]/g, String(errorCode))
      .replace(/\[ERROR_MESSAGE\]/g, () => encodeURIComponent(errorMessage))
  );
}

/**
 * Whether a failed ad request never reached a server (ad blocker, DNS block, offline).
 * vast-client re-wraps fetch's `TypeError` in a plain `Error`, so the browser's message is all
 * that is left: Chromium, Firefox and Safari each word it differently.
 */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  if (!(err instanceof Error)) return false;
  return /failed to fetch|network request failed|networkerror|load failed/i.test(err.message);
}

/**
 * After a request failed at the network level: true when something on the client blocked it.
 * Offline is not blocking. A `no-cors` probe of the same URL tells an ad blocker (the probe fails
 * too) from a server without CORS headers (the probe gets an opaque response).
 */
export async function isBlockedRequest(url: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (!url || typeof fetch !== 'function') return true;
  try {
    await fetch(url, { mode: 'no-cors', credentials: 'omit', cache: 'no-store' });
    return false;
  } catch {
    return true;
  }
}

/** The ad server did not answer within `adRequestTimeout`. */
export class AdRequestTimeoutError extends Error {
  constructor(ms: number) {
    super(`Ad request timed out after ${ms} ms`);
    this.name = 'AdRequestTimeoutError';
  }
}

/** Rejects with `AdRequestTimeoutError` if `p` has not settled within `ms` (0 or less: no limit). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  if (!(ms > 0)) return p;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AdRequestTimeoutError(ms)), ms);
    void p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
