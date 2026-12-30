export const vastGetMock = jest.fn();
export const vastParseMock = jest.fn();
export const trackerCtorMock = jest.fn();
/** Every tracker constructed, in order; tests clear it themselves. */
export const trackerInstances: VASTTracker[] = [];

/** Every client constructed, in order: one per request. */
export const clientInstances: VASTClient[] = [];

class Parser {
  private handlers: { event: string; handler: (e: unknown) => void }[] = [];
  on(event: string, handler: (e: unknown) => void) {
    this.handlers.push({ event, handler });
    return this;
  }
  emit(event: string, payload: unknown) {
    for (const h of this.handlers) if (h.event === event) h.handler(payload);
  }
}

export class VASTClient {
  get = vastGetMock;
  parseVAST = vastParseMock;
  addURLTemplateFilter = jest.fn();
  /** The parser's events (`VAST-resolving`, `VAST-resolved`), for a `vastGetMock` that sends them. */
  private readonly parser = new Parser();
  getParser = () => this.parser;
  /** Stand-alone ads left out of the response, for `getNextAds()` to resolve one at a time. */
  remaining: unknown[] = [];
  hasRemainingAds = () => this.remaining.length > 0;
  getNextAds = jest.fn(async () => ({ ads: [this.remaining.shift()] }));
  constructor() {
    clientInstances.push(this);
  }
}

export class VASTTracker {
  // Mirrors the @dailymotion/vast-client 6.x VASTTracker surface used by the plugin.
  trackImpression = jest.fn();
  track = jest.fn();
  trackURLs = jest.fn();
  error = jest.fn();
  errorWithCode = jest.fn();
  click = jest.fn();
  complete = jest.fn();
  load = jest.fn();
  skip = jest.fn();
  setDuration = jest.fn();
  setProgress = jest.fn();
  setExpand = jest.fn();
  setFullscreen = jest.fn();
  close = jest.fn();
  overlayViewDuration = jest.fn();
  convertToTimecode = (seconds: number) => `${Math.round(seconds)} s`;
  trackViewableImpression = jest.fn();
  trackNotViewableImpression = jest.fn();
  trackUndeterminedImpression = jest.fn();
  constructor() {
    trackerCtorMock();
    trackerInstances.push(this);
  }
}
