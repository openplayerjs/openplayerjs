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
 * Runs targeting, then `adTagResolver`, then `requestInterceptor`. Returns `null` when a hook
 * asks for the request to be dropped.
 */
export async function resolveAdTagUrl(
  rawUrl: string,
  cfg: AdTagHooks,
  request: { breakId?: string; at: BreakAt; adType: AdsSourceType; contentSrc?: string }
): Promise<string | null> {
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
    url = intercepted.url;
  }

  return url;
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
