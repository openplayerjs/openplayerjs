import type { Page } from '@playwright/test';

/** The players the page has created, for tests to look into. */
export type YouTubeWindow = {
  yt: {
    volume: number;
    silent: boolean;
    state: number;
    rate: number;
    opts: { videoId: string; host?: string; events: { onError(e: { data: number }): void } };
    /** Runs out of data for a moment. */
    buffer(): void;
  }[];
  /** The browser refuses to start sound, as it does until the viewer has used the page. */
  refusesSound: boolean;
};

type Options = {
  blocked?: boolean;
  duration?: number;
  readyAfter?: number;
  refusesSound?: boolean;
  live?: boolean;
};

/**
 * Stands in for YouTube's IFrame API: a player with a clock, that reports its states later, as the real one does.
 * `blocked` is an API that cannot be loaded; `readyAfter` is how many milliseconds its player takes to load;
 * `refusesSound` is a browser that blocks autoplay with sound.
 */
export async function serveYouTube(page: Page, options: Options = {}): Promise<void> {
  await page.route('https://www.youtube.com/**', (route) => {
    if (options.blocked) return route.abort('blockedbyclient');
    return route.fulfill({
      contentType: 'text/javascript',
      body: `(${fakeApi.toString()})(${options.duration ?? 20}, ${options.readyAfter ?? 200}, ${!!options.refusesSound}, ${!!options.live})`,
    });
  });
}

function fakeApi(duration: number, readyAfter: number, refusesSound: boolean, live: boolean) {
  class Player {
    state = -1;
    at = 0;
    since = 0;
    rate = 1;
    volume = 100;
    silent = false;
    frame = document.createElement('iframe');
    ready = false;
    timer = 0;
    constructor(
      private el: HTMLElement,
      private opts: {
        videoId: string;
        playerVars?: Record<string, number>;
        events: Record<string, (e?: unknown) => void>;
      }
    ) {
      this.frame.title = opts.videoId;
      this.at = Number(opts.playerVars?.start ?? 0);
      el.replaceWith(this.frame);
      setTimeout(() => {
        this.ready = true;
        opts.events.onReady({ target: this });
      }, readyAfter);
      this.timer = window.setInterval(() => {
        const end = Math.min(duration, Number(opts.playerVars?.end) || duration);
        if (this.state === 1 && this.getCurrentTime() >= end) this.set(0, end);
      }, 50);
    }
    set(state: number, at = this.getCurrentTime()) {
      this.at = at;
      this.since = performance.now();
      this.state = state;
      setTimeout(() => this.opts.events.onStateChange({ data: state }), 30);
    }
    playVideo() {
      if (this.state === 1) return;
      this.set(3);
      setTimeout(() => {
        if (w.refusesSound && !this.silent) this.opts.events.onAutoplayBlocked?.();
        else if (this.state === 3) this.set(1);
      }, 100);
    }
    buffer() {
      this.set(3);
      setTimeout(() => this.set(1), 100);
    }
    pauseVideo() {
      if (this.state === 1 || this.state === 3) this.set(2);
    }
    seekTo(s: number) {
      const { state } = this;
      // Not documented, but what the real one does.
      const to = s > duration ? 0 : s;
      this.at = to;
      this.since = performance.now();
      // From the end, the real one says that it paused before it plays.
      if (state === 0) setTimeout(() => this.opts.events.onStateChange({ data: 2 }), 5);
      if (state !== 2) this.set(1, to);
    }
    getCurrentTime() {
      return this.state === 1
        ? Math.min(duration, this.at + ((performance.now() - this.since) / 1000) * this.rate)
        : this.at;
    }
    getDuration() {
      return duration;
    }
    getPlayerState() {
      return this.state;
    }
    setVolume(v: number) {
      this.volume = v;
    }
    getVolume() {
      return this.volume;
    }
    mute() {
      this.silent = true;
    }
    unMute() {
      this.silent = false;
    }
    isMuted() {
      return this.silent;
    }
    setPlaybackRate(suggested: number) {
      // A speed that is not available gives the nearest one towards 1.
      const r = Math.min(2, Math.max(0.25, suggested));
      if (r === this.rate) return;
      this.at = this.getCurrentTime();
      this.since = performance.now();
      this.rate = r;
      this.opts.events.onPlaybackRateChange?.({ data: r });
    }
    getVideoData() {
      return { isLive: live };
    }
    getPlaybackRate() {
      return this.rate;
    }
    getIframe() {
      return this.frame;
    }
    destroy() {
      clearInterval(this.timer);
      this.frame.replaceWith(this.el);
    }
  }
  const w = window as unknown as {
    YT: unknown;
    yt: Player[];
    refusesSound: boolean;
    onYouTubeIframeAPIReady?: () => void;
  };
  w.yt = [];
  w.refusesSound = refusesSound;
  w.YT = {
    PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
    Player: function (el: HTMLElement, opts: never) {
      const p = new Player(el, opts);
      w.yt.push(p);
      return p;
    },
  };
  w.onYouTubeIframeAPIReady?.();
}
