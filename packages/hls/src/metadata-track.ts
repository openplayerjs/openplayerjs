import type Hls from 'hls.js';

/** What hls.js uses of the `<track>` its `createTrack()` returns. */
type MetadataTrack = { track: TextTrack; remove(): void };
/** `createTrack` is private in the types of hls.js. */
type MetadataController = new (hls: Hls) => { createTrack(media: HTMLMediaElement): MetadataTrack };

const LABEL = 'id3';

/** Tracks no hls.js instance uses. A track from `addTextTrack()` cannot be removed, so the next one takes it. */
const freeTracks = new WeakMap<HTMLMediaElement, TextTrack[]>();

function takeTrack(media: HTMLMediaElement): MetadataTrack {
  const free = freeTracks.get(media) ?? [];
  freeTracks.set(media, free);
  const track = free.pop() ?? media.addTextTrack('metadata', LABEL);
  track.mode = 'hidden';
  let taken = true;
  return {
    track,
    remove: () => {
      if (!taken) return;
      taken = false;
      // A disabled track does not list its cues.
      track.mode = 'hidden';
      for (const cue of [...(track.cues ?? [])]) track.removeCue(cue);
      free.push(track);
    },
  };
}

/**
 * hls.js 1.7 adds its metadata cues (`EXT-X-DATERANGE`, ID3) to a `<track>` element. Chrome and Safari empty the track once
 * that element has loaded its (empty) file, which is after hls.js has added the cues of the playlist. This gives it a
 * track from `addTextTrack()` instead, which loads nothing.
 *
 * Each hls.js instance needs its own: while an interstitial plays, the content's and the asset's share a `<video>`.
 */
export function metadataTrackConfig(HlsClass: typeof Hls): Partial<typeof Hls.DefaultConfig> {
  const Base = HlsClass.DefaultConfig?.id3TrackController as unknown as MetadataController | undefined;
  // Mocks, and custom builds of hls.js without the controller.
  if (!Base) return {};
  class MetadataTrackController extends Base {
    override createTrack(media: HTMLMediaElement): MetadataTrack {
      return takeTrack(media);
    }
  }
  return {
    id3TrackController: MetadataTrackController as unknown as typeof Hls.DefaultConfig.id3TrackController,
  };
}
