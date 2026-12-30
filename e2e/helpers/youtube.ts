import type { Page } from '@playwright/test';

/** The players the page has created, for tests to look into. */
export type YouTubeWindow = {
  yt: {
    volume: number;
    silent: boolean;
    state: number;
    opts: { events: { onError(e: { data: number }): void } };
  }[];
};

/**
 * Stands in for YouTube's IFrame API: a player with a clock, that reports its states later, as the real one does.
 * `blocked` is an API that cannot be loaded; `readyAfter` is how many milliseconds its player takes to load.
 */
export async function serveYouTube(
  page: Page,
  options: { blocked?: boolean; duration?: number; readyAfter?: number } = {}
): Promise<void> {
  await page.route('https://www.youtube.com/**', (route) => {
    if (options.blocked) return route.abort('blockedbyclient');
    return route.fulfill({
      contentType: 'text/javascript',
      body: `(${fakeApi.toString()})(${options.duration ?? 20}, ${options.readyAfter ?? 200})`,
    });
  });
}

function fakeApi(duration: number, readyAfter: number) {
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
      private opts: { videoId: string; events: Record<string, (e: unknown) => void> }
    ) {
      this.frame.title = opts.videoId;
      el.replaceWith(this.frame);
      setTimeout(() => {
        this.ready = true;
        opts.events.onReady({ target: this });
      }, readyAfter);
      this.timer = window.setInterval(() => {
        if (this.state === 1 && this.getCurrentTime() >= duration) this.set(0, duration);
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
      setTimeout(() => this.state === 3 && this.set(1), 100);
    }
    pauseVideo() {
      if (this.state === 1 || this.state === 3) this.set(2);
    }
    seekTo(s: number) {
      const { state } = this;
      this.at = s;
      this.since = performance.now();
      if (state !== 2) this.set(1, s);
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
    setPlaybackRate(r: number) {
      this.at = this.getCurrentTime();
      this.since = performance.now();
      this.rate = r;
      this.opts.events.onPlaybackRateChange?.({ data: r });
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
  const w = window as unknown as { YT: unknown; yt: Player[]; onYouTubeIframeAPIReady?: () => void };
  w.yt = [];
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
