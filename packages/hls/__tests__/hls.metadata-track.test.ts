/** @jest-environment jsdom */
/**
 * The TextTrack given to hls.js for its metadata cues. That Chrome and Safari empty the one hls.js makes by itself is
 * covered by `e2e/hls-metadata-cues.spec.ts`: jsdom does not load `<track>` elements.
 */

import type Hls from 'hls.js';
import { metadataTrackConfig } from '../src/metadata-track';

type Created = { track: TextTrack; remove(): void };

class BaseController {
  constructor(readonly hls: unknown) {}
  createTrack(): Created {
    throw new Error('hls.js would make a <track> element');
  }
}

function makeController(): { createTrack(media: HTMLMediaElement): Created } {
  const HlsClass = { DefaultConfig: { id3TrackController: BaseController } } as unknown as typeof Hls;
  const Controller = metadataTrackConfig(HlsClass).id3TrackController as unknown as new (
    hls: unknown
  ) => ReturnType<typeof makeController>;
  return new Controller({});
}

/** A `<video>` whose tracks hide their cues while disabled, as in browsers. */
function makeMedia() {
  const made: TextTrack[] = [];
  const media = {
    addTextTrack: jest.fn((kind: string, label: string) => {
      const cues: unknown[] = [];
      const track = {
        kind,
        label,
        mode: 'disabled',
        get cues(): unknown[] | null {
          return (this as unknown as TextTrack).mode === 'disabled' ? null : cues;
        },
        addCue: (cue: unknown) => cues.push(cue),
        removeCue: (cue: unknown) => cues.splice(cues.indexOf(cue), 1),
      } as unknown as TextTrack;
      made.push(track);
      return track;
    }),
  };
  return { media: media as unknown as HTMLMediaElement, made };
}

const cue = (id: string) => ({ id }) as unknown as TextTrackCue;

describe('metadataTrackConfig', () => {
  test('gives hls.js a hidden metadata track that is not a <track> element', () => {
    const { media, made } = makeMedia();
    const { track } = makeController().createTrack(media);
    expect(made).toEqual([track]);
    expect(track.kind).toBe('metadata');
    expect(track.mode).toBe('hidden');
  });

  test('a removed track is emptied, even when disabled, and used again', () => {
    const { media, made } = makeMedia();
    const first = makeController().createTrack(media);
    first.track.addCue(cue('a'));
    first.track.addCue(cue('b'));
    first.track.mode = 'disabled';
    first.remove();

    const second = makeController().createTrack(media);
    expect(second.track).toBe(first.track);
    expect(second.track.mode).toBe('hidden');
    expect(second.track.cues).toHaveLength(0);
    expect(made).toHaveLength(1);
  });

  test('two hls.js instances on one <video> never share a track', () => {
    const { media } = makeMedia();
    const content = makeController().createTrack(media);
    content.track.addCue(cue('content'));
    const asset = makeController().createTrack(media);
    expect(asset.track).not.toBe(content.track);
    asset.remove();
    asset.remove(); // must not put the track up for use twice
    expect(content.track.cues).toHaveLength(1);

    const next = makeController().createTrack(media);
    const other = makeController().createTrack(media);
    expect(next.track).toBe(asset.track);
    expect(other.track).not.toBe(next.track);
  });

  test('leaves an hls.js without the controller alone', () => {
    expect(metadataTrackConfig({ DefaultConfig: {} } as unknown as typeof Hls)).toEqual({});
    expect(metadataTrackConfig({} as unknown as typeof Hls)).toEqual({});
  });
});
