/**
 * tests/media.service.test.ts
 * ---------------------------
 * Zero-cost media resolver (Pass 2):
 *   - extracts the first playable YouTube videoId + title from
 *     ytInitialData, skipping ad slots (adSlotRenderer) and Shorts
 *     (reelItemRenderer)
 *   - Spotify short-circuits to the search-page fallback (no fetch)
 *   - YouTube lookup failure degrades to the results-page URL with
 *     embedId: null
 *
 * `fetch` is stubbed per-test — no network.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveMediaTrack } from '../src/services/media.service.js';

const fetchMock = vi.fn();

/** Compact ytInitialData: sponsored + Short first, then a real video. */
const YT_HTML = [
  '<html><head><title>lofi beats - YouTube</title></head><body>',
  '<script>var ytInitialData = {"contents":[',
  '{"adSlotRenderer":{"videoId":"ADVID12345X","title":{"runs":[{"text":"Sponsored Junk"}]}}}',
  ',{"reelItemRenderer":{"videoId":"SHRT1234567","title":{"runs":[{"text":"A Tiny Short"}]}}}',
  ',{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Real Song Title"}]},"lengthText":{"simpleText":"3:33"}}}',
  ']};</script></body></html>',
].join('');

function youtubeOk(html: string) {
  return { ok: true, status: 200, text: async () => html, json: async () => ({}) };
}

describe('resolveMediaTrack', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('extracts the first playable videoId and title, skipping ads and Shorts', async () => {
    fetchMock.mockResolvedValue(youtubeOk(YT_HTML));

    const track = await resolveMediaTrack('lofi beats');

    expect(track).toEqual({
      title: 'Real Song Title',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      embedId: 'dQw4w9WgXcQ',
      platform: 'youtube',
    });

    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toContain('youtube.com/results?search_query=lofi%20beats');
  });

  it('falls back to the YouTube results page when the lookup fails', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));

    const track = await resolveMediaTrack('some song');

    expect(track).toEqual({
      title: 'some song',
      url: 'https://www.youtube.com/results?search_query=some%20song',
      embedId: null,
      platform: 'youtube',
    });
  });

  it('falls back cleanly when the page has no ytInitialData / no playable video', async () => {
    fetchMock.mockResolvedValue(youtubeOk('<html>consent wall</html>'));

    const track = await resolveMediaTrack('some song');

    expect(track.embedId).toBeNull();
    expect(track.url).toContain('youtube.com/results?search_query=');
    expect(track.platform).toBe('youtube');
  });

  it('Spotify never fetches YouTube and returns the Spotify search URL', async () => {
    const track = await resolveMediaTrack('lofi beats', 'spotify');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(track).toEqual({
      title: 'lofi beats',
      url: 'https://open.spotify.com/search/lofi%20beats',
      embedId: null,
      platform: 'spotify',
    });
  });
});
