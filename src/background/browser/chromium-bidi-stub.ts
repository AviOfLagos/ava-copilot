// Stands in for `chromium-bidi` in the extension build, like puppeteer-browsers-stub.ts.
// puppeteer-core only reaches it through BidiOverCdp, for `protocol: 'webDriverBiDi'`. Every connect() here passes
// `protocol: 'cdp'`, so the real package (~170 KB of the background) never ran. BidiOverCdp subclasses
// EventEmitter when its module loads, so that one has to be a class.
const unsupported = (): never => {
  throw new Error('WebDriver BiDi is not available in the extension');
};

class EventEmitter {
  on(): this {
    return this;
  }
  off(): this {
    return this;
  }
  once(): this {
    return this;
  }
  emit(): void {}
}

export const BidiMapper = {
  EventEmitter,
  BidiServer: { createAndStart: unsupported },
};
