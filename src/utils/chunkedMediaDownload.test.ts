import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchBinaryInRangeChunks } from './chunkedMediaDownload';

test('fetchBinaryInRangeChunks reassembles multi-part 206 Partial Content slices accurately and reports progress', async () => {
  const source = new Uint8Array(2_500_000);
  for (let i = 0; i < source.length; i += 1) {
    source[i] = (i * 31 + 7) & 0xff;
  }

  const progressSteps: number[] = [];
  let rangeCalls = 0;

  const mockFetch: typeof fetch = async (_input, init) => {
    rangeCalls += 1;
    const headers = new Headers(init?.headers);
    const rangeHeader = headers.get('range') ?? '';
    const m = /bytes=(\d+)-(\d+)/.exec(rangeHeader);
    assert.ok(m, `Expected Range header, got ${rangeHeader}`);
    const start = Number(m[1]);
    const end = Math.min(source.length - 1, Number(m[2]));
    const slice = source.slice(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${source.length}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  };

  const blob = await fetchBinaryInRangeChunks(
    '/api/pipeline/media/episode_test.mp4',
    'video/mp4',
    {
      chunkSizeBytes: 1_000_000,
      fetchFn: mockFetch,
      onProgress: (pct) => progressSteps.push(pct),
    }
  );

  assert.equal(rangeCalls, 3);
  assert.equal(blob.size, source.length);
  assert.equal(blob.type, 'video/mp4');
  assert.equal(progressSteps[progressSteps.length - 1], 100);

  const output = new Uint8Array(await blob.arrayBuffer());
  assert.equal(output.length, source.length);
  assert.equal(output[0], source[0]);
  assert.equal(output[999_999], source[999_999]);
  assert.equal(output[1_000_000], source[1_000_000]);
  assert.equal(output[source.length - 1], source[source.length - 1]);
});
