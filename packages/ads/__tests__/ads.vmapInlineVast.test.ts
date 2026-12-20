/** @jest-environment jsdom */

import type { PluginContext } from '@openplayerjs/core';
import { EventBus } from '@openplayerjs/core';
import { AdScheduler } from '../src/schedule';

// VMAP allows VASTAdData to hold the VAST document as child elements (no CDATA). The DOM
// fallback parser must hand that document on as XML, not as the elements' text content.
describe('VMAP DOM fallback parser: inline VASTAdData', () => {
  const vast = `<VAST version="3.0"><Ad id="a1"><InLine><AdSystem>sys</AdSystem><AdTitle>title</AdTitle></InLine></Ad></VAST>`;

  // The mocked VMAP library returns no breaks, so the scheduler uses its DOM fallback.
  async function loadSource(vastAdData: string) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0">
        <vmap:AdBreak breakType="linear" timeOffset="start" breakId="pre">
          <vmap:AdSource>
            <vmap:VASTAdData>${vastAdData}</vmap:VASTAdData>
          </vmap:AdSource>
        </vmap:AdBreak>
      </vmap:VMAP>`;
    (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({ ok: true, text: async () => xml }));

    const scheduler = new AdScheduler(
      {} as ConstructorParameters<typeof AdScheduler>[0],
      { events: new EventBus() } as unknown as PluginContext,
      jest.fn(),
      jest.fn()
    );
    await scheduler.loadVmapAndMerge([], 'https://example.com/vmap.xml');
    return scheduler.resolvedBreaks[0]?.source;
  }

  test.each([
    ['child elements', vast],
    ['child elements surrounded by whitespace and a comment', `\n  <!-- inline -->\n  ${vast}\n  `],
    ['a CDATA section', `<![CDATA[${vast}]]>`],
  ])('keeps the VAST markup when it is written as %s', async (_form, vastAdData) => {
    const source = await loadSource(vastAdData);

    expect(source?.type).toBe('VAST');
    const doc = new DOMParser().parseFromString(source?.src ?? '', 'text/xml');
    expect(doc.documentElement.localName).toBe('VAST');
    expect(doc.getElementsByTagName('AdTitle')[0]?.textContent).toBe('title');
    expect(source?.src.startsWith('<VAST')).toBe(true);
  });
});
