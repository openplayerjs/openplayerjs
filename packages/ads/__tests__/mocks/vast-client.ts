export const vastGetMock = jest.fn();
export const vastParseMock = jest.fn();
export const trackerCtorMock = jest.fn();
/** Every tracker constructed, in order; tests clear it themselves. */
export const trackerInstances: VASTTracker[] = [];

export class VASTClient {
  get = vastGetMock;
  parseVAST = vastParseMock;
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
  skip = jest.fn();
  setDuration = jest.fn();
  setProgress = jest.fn();
  setExpand = jest.fn();
  setFullscreen = jest.fn();
  close = jest.fn();
  constructor() {
    trackerCtorMock();
    trackerInstances.push(this);
  }
}
