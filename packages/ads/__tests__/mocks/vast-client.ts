export const vastGetMock = jest.fn();
export const vastParseMock = jest.fn();
export const trackerCtorMock = jest.fn();

export class VASTClient {
  get = vastGetMock;
  parseVAST = vastParseMock;
}

export class VASTTracker {
  // Mirrors the @dailymotion/vast-client 6.x VASTTracker surface used by the plugin.
  trackImpression = jest.fn();
  track = jest.fn();
  trackURLs = jest.fn();
  errorWithCode = jest.fn();
  click = jest.fn();
  complete = jest.fn();
  skip = jest.fn();
  setDuration = jest.fn();
  setProgress = jest.fn();
  setExpand = jest.fn();
  constructor() {
    trackerCtorMock();
  }
}
