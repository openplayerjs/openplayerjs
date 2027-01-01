import type {
  AdVerification,
  CaptionResource,
  NormalizedMediaFile,
  PodAd,
  VastClosedCaption,
  VastInput,
  VastParsed,
  XmlNonLinearItem,
} from './types';
import { applyRequestMacros } from './ad-tag';

/** A namespace-aware DOM query root. `ParentNode` alone lacks `getElementsByTagName*` in the TS lib. */
type DOMQuerier = ParentNode & {
  getElementsByTagNameNS?(ns: string, name: string): HTMLCollectionOf<Element>;
  getElementsByTagName(name: string): HTMLCollectionOf<Element>;
};

// ─── Utility ─────────────────────────────────────────────────────────────────

export function isXmlString(src: string): boolean {
  return src.trim().startsWith('<');
}

export function toXmlDocument(xml: string): XMLDocument {
  return new DOMParser().parseFromString(String(xml || ''), 'text/xml');
}

export function buildParsedForNonLinearFromXml(xmlText: string): XMLDocument {
  return toXmlDocument(xmlText);
}

export async function getVastXmlText(input: VastInput): Promise<string> {
  if (input.kind === 'xml') {
    if (typeof input.value === 'string') return input.value;
    try {
      return new XMLSerializer().serializeToString(input.value);
    } catch {
      return String(input.value);
    }
  }
  const url = applyRequestMacros(input.value);
  const res = await (input.headers ? fetch(url, { headers: input.headers }) : fetch(url));
  if (!res.ok) throw new Error(`VAST request failed: ${res.status}`);
  return res.text();
}

export function parseTimecodeToSeconds(s: string): number | null {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(String(s).trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  if (![hh, mm, ss].every((x) => Number.isFinite(x))) return null;
  return hh * 3600 + mm * 60 + ss;
}

export function computeSkipAtSeconds(skipOffset: string | undefined, duration: number): number | undefined {
  if (!skipOffset) return undefined;
  const s = skipOffset.trim();
  if (!s) return undefined;

  if (s.endsWith('%')) {
    const p = Number(s.slice(0, -1));
    if (Number.isFinite(p) && p >= 0 && p <= 100 && Number.isFinite(duration) && duration > 0) {
      return (p / 100) * duration;
    }
    return undefined;
  }

  const tc = parseTimecodeToSeconds(s);
  if (tc != null) return tc;

  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) return n;
  return undefined;
}

// ─── Media file selection ─────────────────────────────────────────────────────

/** VPAID, JavaScript and Flash "media files" are code, which a `<video>` element cannot play. */
const NOT_VIDEO_TYPE = /^(application\/(x-)?javascript|text\/javascript|application\/x-shockwave-flash)$/i;

function isPlayableMediaFile(m: VastParsed): boolean {
  if (String(m?.apiFramework || '').toUpperCase() === 'VPAID') return false;
  return !NOT_VIDEO_TYPE.test(String(m?.mimeType || m?.type || '').trim());
}

/** What the player can render, for choosing among an ad's media files. */
export type MediaFileEnv = {
  /** Whether a media type can be played here (e.g. `canPlayType`, or an HLS engine for `m3u8`). */
  canPlay?: (type: string) => boolean;
  /** Rendered width in device pixels; the narrowest rendition at least this wide wins. */
  targetWidth?: number;
};

/** The rendition for a player `targetWidth` wide: the narrowest at least that wide, else the widest. */
function pickForWidth(candidates: NormalizedMediaFile[], targetWidth: number): NormalizedMediaFile {
  const byBitrate = (a: NormalizedMediaFile, b: NormalizedMediaFile) => (b.bitrate || 0) - (a.bitrate || 0);
  const sized = candidates.filter((m) => m.width > 0);
  if (!sized.length) return [...candidates].sort(byBitrate)[0];
  const wideEnough = sized.filter((m) => m.width >= targetWidth);
  if (wideEnough.length) {
    const narrowest = Math.min(...wideEnough.map((m) => m.width));
    return wideEnough.filter((m) => m.width === narrowest).sort(byBitrate)[0];
  }
  const widest = Math.max(...sized.map((m) => m.width));
  return sized.filter((m) => m.width === widest).sort(byBitrate)[0];
}

export function pickBestMediaFile(
  mediaFiles: VastParsed[],
  preferredMediaTypes: string[],
  env: MediaFileEnv = {}
): NormalizedMediaFile | null {
  if (!Array.isArray(mediaFiles) || mediaFiles.length === 0) return null;

  const normalized = mediaFiles
    .filter(isPlayableMediaFile)
    .map((m) => ({
      type: String(m?.mimeType || m?.type || ''),
      fileURL: String(m?.fileURL || m?.url || m?.src || ''),
      bitrate: Number(m?.bitrate || m?.bitRate || 0),
      width: Number(m?.width || 0),
      height: Number(m?.height || 0),
      raw: m,
    }))
    .filter((m) => Boolean(m.fileURL))
    .filter((m) => !m.type || !env.canPlay || env.canPlay(m.type));

  if (normalized.length === 0) return null;

  const choose = (candidates: NormalizedMediaFile[]) =>
    env.targetWidth && env.targetWidth > 0
      ? pickForWidth(candidates, env.targetWidth)
      : [...candidates].sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];

  for (const t of preferredMediaTypes) {
    const candidates = normalized.filter((m) => (m.type || '').toLowerCase() === t.toLowerCase());
    if (candidates.length) return choose(candidates);
  }

  return choose(normalized);
}

export function extractSkipOffsetFromCreative(creative: VastParsed): string | undefined {
  const linear = creative?.linear || creative?.Linear || creative;

  const skipDelay = linear?.skipDelay ?? linear?.skipdelay;
  if (typeof skipDelay === 'number' && Number.isFinite(skipDelay) && skipDelay >= 0) return String(skipDelay);

  const candidates: unknown[] = [
    linear?.skipOffset,
    linear?.skipoffset,
    linear?.attributes?.skipOffset,
    linear?.attributes?.skipoffset,
    linear?.attributes?.skipOffset?.value,
    linear?.attributes?.skipoffset?.value,
    linear?.attributes?.skipOffset?.['#text'],
    linear?.attributes?.skipoffset?.['#text'],
  ];

  if (linear && typeof linear === 'object') {
    for (const k of ['skipOffset', 'skipoffset', 'skipDelay', 'skipdelay']) {
      candidates.push((linear as VastParsed)[k]);
      candidates.push((linear as VastParsed)?.attributes?.[k]);
    }
  }

  const normalize = (raw: unknown): string | undefined => {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return String(raw);
    if (typeof raw === 'string') {
      const s = raw.trim();
      return s ? s : undefined;
    }
    if (raw && typeof raw === 'object') {
      const obj = raw as { value?: unknown; '#text'?: unknown; text?: unknown };
      const v = obj.value ?? obj['#text'] ?? obj.text;
      if (typeof v === 'string') {
        const s = v.trim();
        return s ? s : undefined;
      }
    }
    return undefined;
  };

  for (const c of candidates) {
    const v = normalize(c);
    if (v) return v;
  }
  return undefined;
}

// ─── SIMID detection ──────────────────────────────────────────────────────────

/**
 * The part of a raw VAST document that belongs to `creative`, so that raw-XML
 * fallbacks don't read a neighbouring ad's elements. A single-ad document is returned
 * whole; `null` means the creative's ad cannot be identified.
 */
export function findAdElement(rawDoc: XMLDocument, creative: VastParsed): XMLDocument | Element | null {
  const ads = Array.from(rawDoc.getElementsByTagName('Ad'));
  if (ads.length <= 1) return rawDoc;

  const mediaFiles: VastParsed[] = creative?.mediaFiles || creative?.linear?.mediaFiles || [];
  const urls = new Set(mediaFiles.map((mf) => String(mf?.fileURL || mf?.url || '').trim()).filter(Boolean));
  return (
    ads.find((ad) =>
      Array.from(ad.getElementsByTagName('MediaFile')).some((el) => urls.has((el.textContent || '').trim()))
    ) ?? null
  );
}

/**
 * An ad tag's URL for an iframe, or undefined unless it is http(s): a `javascript:` URL would run
 * with the page's origin.
 */
export function frameUrl(raw: unknown): string | undefined {
  const url = String(raw ?? '').trim();
  if (!url) return undefined;
  try {
    const { href } = new URL(url, document.baseURI);
    return href.startsWith('https://') || href.startsWith('http://') ? href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Looks for a SIMID MediaFile in a VAST creative or raw XMLDocument.
 * SIMID MediaFiles have `apiFramework="SIMID"` and `type="text/html"`.
 * Returns the URL of the first SIMID creative found, or undefined.
 */
export function extractSimidUrl(creative: VastParsed, rawDoc?: XMLDocument | null): string | undefined {
  // Path 1: parsed library object
  // vast-client may expose InteractiveCreativeFile as interactiveCreativeFiles[] or inside mediaFiles[]
  const mediaFiles = [
    ...(creative?.mediaFiles ||
      creative?.MediaFiles ||
      creative?.linear?.mediaFiles ||
      creative?.linear?.MediaFiles ||
      []),
    ...(creative?.interactiveCreativeFiles ||
      creative?.linear?.interactiveCreativeFiles ||
      creative?.linear?.InteractiveCreativeFiles || [creative?.interactiveCreativeFile] || [
        creative?.InteractiveCreativeFile,
      ] ||
      []),
  ];

  for (const mf of mediaFiles) {
    const framework = String(mf?.apiFramework || mf?.APIFramework || '').toLowerCase();
    if (framework === 'simid') {
      const url = frameUrl(mf?.fileURL || mf?.url || mf?.src);
      if (url) return url;
    }
  }

  // Path 2: raw XML doc fallback
  // Real-world SIMID ads use <InteractiveCreativeFile apiFramework="SIMID"> (VAST 4.x),
  // but some older implementations may use <MediaFile apiFramework="SIMID">.
  const adDoc = rawDoc ? findAdElement(rawDoc, creative) : null;
  if (adDoc) {
    for (const tagName of ['InteractiveCreativeFile', 'MediaFile']) {
      const els = Array.from(adDoc.getElementsByTagName(tagName));
      for (const el of els) {
        const framework = (el.getAttribute('apiFramework') || '').toLowerCase();
        if (framework === 'simid') {
          const url = frameUrl(el.textContent);
          if (url) return url;
        }
      }
    }
  }

  return undefined;
}

// ─── Ad Verifications (OMID) ──────────────────────────────────────────────────

/**
 * Extracts AdVerification entries from a parsed VAST response or raw XMLDocument.
 * Returns an array of verification resources usable by OmidSession.
 */
const isOmid = (framework: unknown): boolean => !framework || /^omid$/i.test(String(framework).trim());

/** The script of a parsed `<Verification>` that OMID can run in a browser. `docs`: the responses it may come from. */
function omidScriptOf(verification: VastParsed, docs: XMLDocument[]): AdVerification | undefined {
  const [parsed] = extractAdVerifications({ ads: [{ adVerifications: [verification] }] });
  if (!parsed) return undefined;

  // vast-client keeps the last resource only, and not of which kind it was.
  const written = docs
    .flatMap((doc) => Array.from(doc.getElementsByTagNameNS('*', 'Verification')))
    .map((el) => Array.from(el.children))
    .find((children) =>
      children.some((c) => /Resource$/.test(c.localName) && (c.textContent || '').trim() === parsed.scriptUrl)
    );
  if (written) {
    const scripts = written.filter(
      (c) => c.localName === 'JavaScriptResource' && c.textContent?.trim() && isOmid(c.getAttribute('apiFramework'))
    );
    // In a browser, VAST prefers the one that was made for it.
    const script = scripts.find((c) => c.getAttribute('browserOptional') === 'false') ?? scripts[0];
    return script && { ...parsed, scriptUrl: script.textContent!.trim() };
  }

  // Only an `ExecutableResource` has a type.
  return verification.type || !isOmid(verification.apiFramework) ? undefined : parsed;
}

/** The verifications of an ad that OMID can run, each with what it was made of, and the others. */
export function sortAdVerifications(
  ad: VastParsed,
  docs: XMLDocument[]
): { runnable: { script: AdVerification; verification: VastParsed }[]; others: VastParsed[] } {
  const runnable: { script: AdVerification; verification: VastParsed }[] = [];
  const others: VastParsed[] = [];
  for (const verification of (ad?.adVerifications ?? []) as VastParsed[]) {
    const script = omidScriptOf(verification, docs);
    if (script) runnable.push({ script, verification });
    else others.push(verification);
  }
  return { runnable, others };
}

export function extractAdVerifications(parsed: VastParsed, rawDoc?: XMLDocument | Element | null): AdVerification[] {
  const out: AdVerification[] = [];

  // Path 1: library-parsed object
  const ads = extractAdsFromParsed(parsed);
  for (const ad of ads) {
    const verifications: VastParsed[] = ad?.adVerifications || ad?.AdVerifications || [];
    for (const v of verifications) {
      const vendor = String(v?.vendor || v?.Vendor || '');
      const resources: VastParsed[] =
        v?.resource ||
        v?.resources ||
        v?.JavaScriptResource ||
        v?.javaScriptResource ||
        (v?.javascriptResource ? [v.javascriptResource] : []);
      const resArr = Array.isArray(resources) ? resources : [resources];
      for (const r of resArr) {
        const scriptUrl = String(r?.uri || r?.url || r?.browserOptional?.value || r?.value || r || '').trim();
        if (!scriptUrl) continue;
        const params = String(v?.verificationParameters?.value || v?.parameters || v?.params || '');
        out.push({ vendor, scriptUrl, params });
      }
    }
  }

  if (out.length > 0) return out;

  // Path 2: raw XML fallback
  if (rawDoc) {
    const byTag = (root: DOMQuerier, tag: string): Element[] => {
      try {
        const ns = root.getElementsByTagNameNS?.('*', tag);
        if (ns) return Array.from(ns);
      } catch {
        /* ignore */
      }
      try {
        return Array.from(root.getElementsByTagName(tag));
      } catch {
        return [];
      }
    };

    const verEls = byTag(rawDoc, 'Verification');
    for (const el of verEls) {
      const vendor = el.getAttribute('vendor') || '';
      const jsEls = byTag(el, 'JavaScriptResource');
      for (const jsEl of jsEls) {
        const scriptUrl = (jsEl.textContent || '').trim();
        if (!scriptUrl) continue;
        const paramsEl = el.querySelector('VerificationParameters');
        const params = (paramsEl?.textContent || '').trim();
        out.push({ vendor, scriptUrl, params });
      }
    }
  }

  return out;
}

// ─── Pod ad collection ────────────────────────────────────────────────────────

export function extractAdsFromParsed(parsed: VastParsed): VastParsed[] {
  const direct = parsed?.ads || parsed?.vastResponse?.ads;
  if (Array.isArray(direct) && direct.length) return direct;

  const adPods = parsed?.adPods || parsed?.vastResponse?.adPods || parsed?.vastResponse?.adpods;
  if (Array.isArray(adPods) && adPods.length) {
    const flattened: VastParsed[] = [];
    for (const pod of adPods) {
      const ads = pod?.ads || pod?.Ads;
      if (Array.isArray(ads)) flattened.push(...ads);
    }
    if (flattened.length) return flattened;
  }

  const singlePod = parsed?.adPod || parsed?.vastResponse?.adPod || parsed?.vastResponse?.adpod;
  const singleAds = singlePod?.ads || singlePod?.Ads;
  if (Array.isArray(singleAds) && singleAds.length) return singleAds;

  return [];
}

/**
 * Ads with a linear creative that lists media files, none of which the player can play (VAST error 403).
 * One entry per ad, for its first such creative; an ad with any playable creative is not listed.
 */
export function collectUnplayableLinearAds(
  parsed: VastParsed,
  preferredMediaTypes: string[],
  env?: MediaFileEnv
): { ad: VastParsed; creative: VastParsed }[] {
  const out: { ad: VastParsed; creative: VastParsed }[] = [];
  for (const ad of extractAdsFromParsed(parsed)) {
    const creatives: VastParsed[] = ad?.creatives || ad?.Creatives || [];
    let unplayable: VastParsed | undefined;
    let playable = false;
    for (const creative of creatives) {
      const mediaFiles = creative?.mediaFiles || creative?.linear?.mediaFiles;
      if (!Array.isArray(mediaFiles) || mediaFiles.length === 0) continue;
      if (pickBestMediaFile(mediaFiles, preferredMediaTypes, env)) playable = true;
      else unplayable ??= creative;
    }
    if (unplayable && !playable) out.push({ ad, creative: unplayable });
  }
  return out;
}

/** Ads without a sequence come last. Equal ones keep the order they have in the document (the sort is stable). */
export function bySequence(a: PodAd, b: PodAd): number {
  return (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER);
}

export function sequenceOf(ad: VastParsed): number | undefined {
  const sequence = Number(ad?.sequence || ad?.attributes?.sequence || undefined);
  return Number.isFinite(sequence) ? sequence : undefined;
}

export function collectPodAds(parsed: VastParsed, preferredMediaTypes: string[], env?: MediaFileEnv): PodAd[] {
  const ads = extractAdsFromParsed(parsed);
  const out: PodAd[] = [];

  for (const ad of ads) {
    const creatives = ad?.creatives || ad?.Creatives || [];
    const sequence = sequenceOf(ad);

    for (let cidx = 0; cidx < creatives.length; cidx++) {
      const creative = creatives[cidx];
      const mediaFiles =
        creative?.mediaFiles ||
        creative?.MediaFiles ||
        creative?.linear?.mediaFiles ||
        creative?.Linear?.mediaFiles ||
        creative?.linear?.MediaFiles ||
        creative?.linear?.mediafiles ||
        [];
      const mf = pickBestMediaFile(mediaFiles, preferredMediaTypes, env);
      if (!mf) continue;

      const skipOffset = extractSkipOffsetFromCreative(creative);
      const companions = creative?.companionAds?.companions || creative?.companions || undefined;
      const nonLinears = creative?.nonLinearAds?.nonLinears || creative?.nonLinears || undefined;

      out.push({
        ad,
        creative,
        mediaFile: mf,
        sequence,
        creativeIndex: cidx,
        skipOffset,
        companions: Array.isArray(companions) ? companions : undefined,
        nonLinears: Array.isArray(nonLinears) ? nonLinears : undefined,
      });
    }
  }

  return out.sort(bySequence);
}

export function collectPodAdsFromXml(doc: XMLDocument, preferredMediaTypes: string[], env?: MediaFileEnv): PodAd[] {
  if (!doc) return [];
  const ads = Array.from(doc.getElementsByTagName('Ad'));
  const out: PodAd[] = [];

  for (const adEl of ads) {
    const seqAttr = adEl.getAttribute('sequence');
    const seq = seqAttr != null ? Number(seqAttr) : undefined;
    const creatives = Array.from(adEl.getElementsByTagName('Creative'));

    for (let cidx = 0; cidx < creatives.length; cidx++) {
      const cEl = creatives[cidx];
      const linearEl = cEl.getElementsByTagName('Linear')?.[0];
      if (!linearEl) continue;

      const skipOffset = linearEl.getAttribute('skipoffset') || linearEl.getAttribute('skipOffset') || undefined;
      const mediaFilesEl = linearEl.getElementsByTagName('MediaFiles')?.[0];
      if (!mediaFilesEl) continue;

      const mediaEls = Array.from(mediaFilesEl.getElementsByTagName('MediaFile'));
      const mediaFiles = mediaEls.map((m) => ({
        type: m.getAttribute('type') || '',
        mimeType: m.getAttribute('type') || '',
        bitrate: Number(m.getAttribute('bitrate') || 0),
        bitRate: Number(m.getAttribute('bitRate') || 0),
        width: Number(m.getAttribute('width') || 0),
        height: Number(m.getAttribute('height') || 0),
        fileURL: (m.textContent || '').trim(),
        url: (m.textContent || '').trim(),
        rawEl: m,
      }));

      const mf = pickBestMediaFile(mediaFiles, preferredMediaTypes, env);
      if (!mf) continue;

      out.push({
        ad: { id: adEl.getAttribute('id') || undefined },
        creative: { linear: { MediaFiles: mediaFiles } },
        mediaFile: mf,
        sequence: Number.isFinite(seq) ? seq : undefined,
        creativeIndex: cidx,
        skipOffset: skipOffset || undefined,
      });
    }
  }

  return out.sort(bySequence);
}

// ─── Non-linear collection ────────────────────────────────────────────────────

/**
 * The SIMID creative of a non-linear ad: a `<NonLinear apiFramework="SIMID">` whose
 * `<IFrameResource>` is the creative's URL. Undefined for any other non-linear.
 */
export function extractSimidNonLinear(nl: VastParsed): { url: string; adParameters: string } | undefined {
  if (String(nl?.apiFramework ?? '').toLowerCase() !== 'simid') return undefined;
  const resource = nl?.iframeResource ?? nl?.iFrameResource ?? nl?.IFrameResource;
  const url = frameUrl(typeof resource === 'object' ? (resource?.value ?? resource?.url ?? resource?.uri) : resource);
  if (!url) return undefined;
  const params = nl?.adParameters;
  return { url, adParameters: String((typeof params === 'object' ? params?.value : params) ?? '') };
}

const isTrue = (value: string | null): boolean => /^(true|1)$/i.test(value?.trim() ?? '');

/**
 * Whether a non-linear ad may lose its proportions when it is scaled: only if it says so. vast-client gives `false`
 * for a `maintainAspectRatio` that is not there too, so the responses are asked.
 */
export function mayStretch(nl: VastParsed, responses: string[]): boolean {
  const resource = displayResource(nl) ?? extractSimidNonLinear(nl);
  if (nl?.maintainAspectRatio !== false || !resource) return false;
  const content = 'url' in resource ? resource.url : resource.html;
  return responses
    .flatMap((xml) => Array.from(toXmlDocument(xml).getElementsByTagNameNS('*', 'NonLinear')))
    .some(
      (el) =>
        el.textContent?.includes(content) && /^(false|0)$/i.test(el.getAttribute('maintainAspectRatio')?.trim() ?? '')
    );
}

export type DisplayResource =
  { kind: 'image'; url: string } | { kind: 'iframe'; url: string } | { kind: 'html'; html: string };

/** Script, Flash or HTML in a `<StaticResource>` (VPAID, mostly): an `<img>` cannot show it. */
function isImageResource(url: string, type: unknown): boolean {
  const mime = String(type || '')
    .trim()
    .toLowerCase();
  if (mime.includes('/')) return mime.startsWith('image/');
  return !/\.(js|swf|html?)(?:[?#]|$)/i.test(url);
}

/** What a non-linear ad, companion or icon shows, its image first; undefined when it has nothing the player can display. */
export function displayResource(nl: VastParsed): DisplayResource | undefined {
  const first = (v: VastParsed) => (Array.isArray(v) ? v[0] : v);
  const urlOf = (v: VastParsed) => v?.url || v?.uri || v?.value || v;

  const statics = nl?.staticResource ?? nl?.StaticResource ?? nl?.staticResources ?? nl?.StaticResources;
  for (const image of Array.isArray(statics) ? statics : [statics]) {
    if (!image) continue;
    const url = String(urlOf(image));
    if (isImageResource(url, image?.creativeType ?? nl?.type)) return { kind: 'image', url };
  }
  const iframe = first(
    nl?.iframeResource ??
      nl?.iFrameResource ??
      nl?.IFrameResource ??
      nl?.iframeResources ??
      nl?.iFrameResources ??
      nl?.IFrameResources
  );
  const url = iframe && frameUrl(urlOf(iframe));
  if (url) return { kind: 'iframe', url };
  const html = first(nl?.htmlResource ?? nl?.HTMLResource ?? nl?.htmlResources ?? nl?.HTMLResources);
  return html ? { kind: 'html', html: String(html?.value || html) } : undefined;
}

/**
 * The `<NonLinear>` elements of a creative are alternatives, for the player to show the first one it
 * supports (VAST 3.0, 2.3.4). Undefined when it supports none.
 */
export function pickNonLinear(nonLinears: VastParsed[]): VastParsed | undefined {
  return nonLinears.find((nl) => extractSimidNonLinear(nl) || displayResource(nl));
}

/** One item per creative: the alternative that `pickNonLinear` chooses. */
export function pickNonLinearItems<T extends { nonLinear: VastParsed }>(
  items: T[],
  creativeOf: (i: T) => unknown
): T[] {
  const groups = new Map<unknown, T[]>();
  for (const item of items) {
    const key = creativeOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()].flatMap((group) => {
    const picked = pickNonLinear(group.map((i) => i.nonLinear));
    return group.filter((i) => i.nonLinear === picked);
  });
}

export function collectNonLinearCreatives(
  parsed: VastParsed
): { ad: VastParsed; creative: VastParsed; nonLinear: VastParsed; sequence?: number }[] {
  const ads = extractAdsFromParsed(parsed);
  const out: { ad: VastParsed; creative: VastParsed; nonLinear: VastParsed; sequence?: number }[] = [];

  for (const ad of ads) {
    const creatives = ad?.creatives || ad?.Creatives || [];
    for (const creative of creatives) {
      const raw =
        creative?.variations ??
        creative?.nonLinearAds?.nonLinears ??
        creative?.nonLinearAds?.nonLinear ??
        creative?.NonLinearAds?.NonLinear ??
        creative?.nonLinears ??
        creative?.NonLinears ??
        undefined;

      if (raw === creative?.variations && creative?.type !== 'nonlinear') continue;

      const nonLinears = Array.isArray(raw) ? raw : raw ? [raw] : [];
      if (nonLinears.length === 0) continue;

      const seqRaw = ad?.sequence || ad?.attributes?.sequence || undefined;
      const seq = seqRaw != null ? Number(seqRaw) : undefined;

      for (const nl of nonLinears) {
        out.push({ ad, creative, nonLinear: nl, sequence: Number.isFinite(seq) ? seq : undefined });
      }
    }
  }

  return out.sort((a, b) => {
    if (a.sequence == null && b.sequence == null) return 0;
    if (a.sequence == null) return 1;
    if (b.sequence == null) return -1;
    return a.sequence - b.sequence;
  });
}

export function collectNonLinearFromXml(doc: XMLDocument): XmlNonLinearItem[] {
  const out: XmlNonLinearItem[] = [];
  const pickText = (el: Element | null) => (el?.textContent || '').trim();

  const byLocalName = (root: DOMQuerier, localName: string): Element[] => {
    try {
      if (root.getElementsByTagNameNS) {
        const arr = Array.from(root.getElementsByTagNameNS('*', localName));
        if (arr.length) return arr;
      }
    } catch {
      /* ignore */
    }
    try {
      return Array.from(root.getElementsByTagName(localName));
    } catch {
      return [];
    }
  };

  const firstChildText = (root: Element, localName: string): string => {
    const els = byLocalName(root, localName);
    return pickText(els[0] ?? null);
  };

  const companions: VastParsed[] = [];
  try {
    const compEls = byLocalName(doc, 'Companion');
    for (const c of compEls) {
      const w = Number(c.getAttribute('width') || 0);
      const h = Number(c.getAttribute('height') || 0);
      const staticRes = firstChildText(c, 'StaticResource');
      const click = firstChildText(c, 'CompanionClickThrough');
      if (!staticRes) continue;
      companions.push({
        width: w || undefined,
        height: h || undefined,
        staticResource: { value: staticRes },
        clickThrough: click || undefined,
      });
    }
  } catch {
    /* ignore */
  }

  const nlEls = byLocalName(doc, 'NonLinear');
  for (const nl of nlEls) {
    const w = Number(nl.getAttribute('width') || 0);
    const h = Number(nl.getAttribute('height') || 0);
    const minSuggestedDuration = nl.getAttribute('minSuggestedDuration') || undefined;
    const staticRes = firstChildText(nl, 'StaticResource');
    const iframeRes = firstChildText(nl, 'IFrameResource');
    const htmlRes = firstChildText(nl, 'HTMLResource');
    const click = firstChildText(nl, 'NonLinearClickThrough');
    const adParameters = firstChildText(nl, 'AdParameters');

    const nonLinear: VastParsed = {
      apiFramework: nl.getAttribute('apiFramework') || undefined,
      adParameters: adParameters || undefined,
      width: w || undefined,
      height: h || undefined,
      minSuggestedDuration,
      expandedWidth: Number(nl.getAttribute('expandedWidth')) || undefined,
      expandedHeight: Number(nl.getAttribute('expandedHeight')) || undefined,
      scalable: isTrue(nl.getAttribute('scalable')),
      maintainAspectRatio: isTrue(nl.getAttribute('maintainAspectRatio')),
      staticResource: staticRes
        ? { value: staticRes, creativeType: byLocalName(nl, 'StaticResource')[0]?.getAttribute('creativeType') }
        : undefined,
      iFrameResource: iframeRes ? { value: iframeRes } : undefined,
      htmlResource: htmlRes ? { value: htmlRes } : undefined,
      nonLinearClickThrough: click || undefined,
    };
    out.push({ nonLinear, companions: companions.length ? companions : undefined, creative: nl.parentNode });
  }

  return out;
}

// ─── Caption helpers (pure) ───────────────────────────────────────────────────

export function extractClosedCaptions(mediaFileRaw: VastParsed): VastClosedCaption[] {
  if (!mediaFileRaw) return [];

  const cc =
    mediaFileRaw.closedCaptionFiles ??
    mediaFileRaw.ClosedCaptionFiles ??
    mediaFileRaw.closedCaptionFile ??
    mediaFileRaw.ClosedCaptionFile ??
    null;

  const arr: VastParsed[] = Array.isArray(cc)
    ? cc
    : Array.isArray(cc?.closedCaptionFiles)
      ? cc.closedCaptionFiles
      : Array.isArray(cc?.ClosedCaptionFile)
        ? cc.ClosedCaptionFile
        : Array.isArray(cc?.closedCaptionFile)
          ? cc.closedCaptionFile
          : [];

  return arr
    .map((x) => ({
      type: x?.type ?? x?.mimeType ?? x?.mime_type,
      language: x?.language ?? x?.lang,
      fileURL: x?.fileURL ?? x?.url ?? x?.src,
    }))
    .filter((x) => typeof x.fileURL === 'string' && x.fileURL.length > 0);
}

export function buildCaptionsFromVastMediaFileRaw(mediaFileRaw: VastParsed): CaptionResource[] {
  const ccFiles = extractClosedCaptions(mediaFileRaw);
  return ccFiles
    .map((f, i) => {
      const lang = f.language ? String(f.language) : '';
      const type = f.type ? String(f.type) : '';
      return {
        src: String(f.fileURL),
        kind: 'captions' as const,
        srclang: lang || undefined,
        label: lang ? lang.toUpperCase() : `CC ${i + 1}`,
        type: type || undefined,
      };
    })
    .filter((x) => !!x.src);
}
