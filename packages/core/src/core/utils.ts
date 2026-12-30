import type { MediaEnginePlugin, MediaSource } from './media';

/** For errors of plugins and listeners: they reach `window.onerror` without interrupting the player. */
export function reportFailure(error: unknown): void {
  if (typeof reportError === 'function') reportError(error);
  else
    queueMicrotask(() => {
      throw error;
    });
}

export function formatTime(seconds: number, frameRate?: number): string {
  const f = Math.floor((seconds % 1) * (frameRate || 0));
  let s = Math.floor(seconds);
  let m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const wrap = (value: number): string => {
    const formattedVal = value.toString();
    if (value < 10) {
      if (value <= 0) {
        return '00';
      }
      return `0${formattedVal}`;
    }
    return formattedVal;
  };
  m %= 60;
  s %= 60;
  return `${h > 0 ? `${wrap(h)}:` : ''}${wrap(m)}:${wrap(s)}${f ? `:${wrap(f)}` : ''}`;
}

export const generateISODateTime = (d: number) => {
  const duration = Number.isFinite(d) ? Math.max(0, d) : 0;
  const totalSeconds = Math.floor(duration);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds}S`;
};

export function offset(el: HTMLElement): { left: number; top: number } {
  const rect = el.getBoundingClientRect();
  return {
    left: rect.left + window.scrollX,
    top: rect.top + window.scrollY,
  };
}

export function isAudio(element: HTMLMediaElement): boolean {
  return element instanceof HTMLAudioElement;
}

export function isMobile(): boolean {
  const { userAgent, maxTouchPoints } = window.navigator;
  return (
    (/ipad|iphone|ipod/i.test(userAgent) && !(window as { MSStream?: unknown }).MSStream) ||
    /android/i.test(userAgent) ||
    // iPadOS passes for a Mac by default, but no Mac has a touch screen.
    (/macintosh/i.test(userAgent) && maxTouchPoints > 1)
  );
}

export function predictMimeType(media: HTMLMediaElement, url: string): string {
  let pathname: string;
  try {
    // The base is only there for relative URLs to parse. A bare video ID parses too, without an extension.
    pathname = new URL(url, 'https://example.com').pathname;
  } catch {
    return isAudio(media) ? 'audio/mp3' : 'video/mp4';
  }
  const fragments = pathname.split('.');
  const extension = fragments.length > 1 ? fragments.pop()!.toLowerCase() : '';

  // If no extension found, check if media is a vendor iframe
  if (!extension) return isAudio(media) ? 'audio/mp3' : 'video/mp4';

  // Check native media types
  switch (extension) {
    case 'm3u8':
    case 'm3u':
      return 'application/x-mpegURL';
    case 'mpd':
      return 'application/dash+xml';
    case 'mp4':
      return isAudio(media) ? 'audio/mp4' : 'video/mp4';
    case 'mp3':
      return 'audio/mp3';
    case 'webm':
      return isAudio(media) ? 'audio/webm' : 'video/webm';
    case 'ogg':
      // May hold audio only. Firefox and Safari refuse `video/ogg`, but play that in a `<video>`.
      return isAudio(media) ? 'audio/ogg' : 'application/ogg';
    case 'ogv':
      return 'video/ogg';
    case 'oga':
      return 'audio/ogg';
    case '3gp':
      // Chromium refuses `audio/3gpp`.
      return 'video/3gpp';
    case 'wav':
      return 'audio/wav';
    case 'aac':
      return 'audio/aac';
    case 'flac':
      return 'audio/flac';
    default:
      return isAudio(media) ? 'audio/mp3' : 'video/mp4';
  }
}

export function readMediaSources(media: HTMLMediaElement): MediaSource[] {
  const sources: MediaSource[] = [];

  if (media.src) {
    sources.push({ src: media.src, type: predictMimeType(media, media.src) });
  }

  try {
    media.querySelectorAll('source').forEach((el) => {
      // Browsers go on to the next one too. `el.src` would be the address of the page if the attribute is empty.
      if (!el.getAttribute('src')) return;
      if (el.media && window.matchMedia?.(el.media).matches === false) return;
      sources.push({ src: el.src, type: el.type || predictMimeType(media, el.src) });
    });
  } catch {
    // ignore
  }

  return sources;
}

export function resolveMediaEngine(
  engines: MediaEnginePlugin[],
  sources: MediaSource[]
): { engine: MediaEnginePlugin; source: MediaSource } {
  if (sources.length === 0) throw new Error('Player cannot resolve media with an empty source');

  for (const source of sources) {
    for (const engine of engines) {
      if (engine.canPlay?.(source)) {
        return { engine, source };
      }
    }
  }

  throw new Error('No compatible media engine found');
}
