/** @jest-environment jsdom */

import { Core } from '@openplayerjs/core';
import { AdsPlugin } from '../src/ads';
import { vastGetMock } from './mocks/vast-client';

// vast-client lists companions as their own creative, next to the linear one.
const parsed = {
  ads: [
    {
      creatives: [
        {
          type: 'linear',
          mediaFiles: [{ type: 'video/mp4', fileURL: 'https://example.com/ad.mp4' }],
        },
        {
          type: 'companion',
          variations: [{ staticResources: [{ url: 'https://example.com/banner.png', creativeType: 'image/png' }] }],
        },
      ],
    },
  ],
};

test('a linear ad shows the companion that ships with it', async () => {
  document.body.innerHTML = '';
  const video = document.createElement('video');
  const companions = document.createElement('div');
  companions.id = 'companions';
  document.body.append(video, companions);
  vastGetMock.mockResolvedValue(parsed);
  const plugin = new AdsPlugin({ breaks: [], companionSelector: '#companions' });
  new Core(video, { plugins: [plugin] });

  void plugin.playAds('https://ads.example.com/vast');
  for (let i = 0; i < 25; i++) await Promise.resolve();

  expect(companions.querySelector('img')?.getAttribute('src')).toBe('https://example.com/banner.png');
});

test('an iframe companion renders from the field vast-client uses', () => {
  const plugin = new AdsPlugin();
  const el = plugin.renderCompanion({ iframeResources: ['https://example.com/companion.html'] });
  expect(el?.querySelector('iframe')?.src).toBe('https://example.com/companion.html');
});

test.each([
  ['the ad has none, the closest wrapper', ['outer', 'inner'], [], 'inner'],
  ['the ad has its own, the ad', ['outer', 'inner'], ['own', 'second'], 'own'],
])('with companions in wrappers, when %s wins', async (_, wrappers, own, shown) => {
  document.body.innerHTML = '';
  const video = document.createElement('video');
  const companions = document.createElement('div');
  companions.id = 'companions';
  document.body.append(video, companions);
  const companion = (id: string) => ({
    type: 'companion',
    variations: [{ staticResources: [{ url: `https://example.com/${id}.png`, creativeType: 'image/png' }] }],
  });
  const [linear] = parsed.ads[0].creatives;
  // As vast-client merges them.
  vastGetMock.mockResolvedValue({
    ads: [{ creatives: [...wrappers.map(companion), linear, ...own.map(companion)] }],
  });
  const plugin = new AdsPlugin({ breaks: [], companionSelector: '#companions' });
  new Core(video, { plugins: [plugin] });

  void plugin.playAds('https://ads.example.com/vast');
  for (let i = 0; i < 25; i++) await Promise.resolve();

  expect(companions.querySelector('img')?.src).toBe(`https://example.com/${shown}.png`);
});
