import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AsyncSemaphore,
  ContentAddressableMediaCache,
  createCostLedgerEntry,
  summarizeEpisodeCostLedger,
} from './cacheAndCost';

test('Module 3: content-addressable cache stores, validates, and reuses media blobs by hash', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duanju-cache-'));
  const cache = new ContentAddressableMediaCache(tmp);

  assert.equal(cache.lookup('image', 'abc123hash'), null);

  const stored = cache.put({
    stage: 'image',
    inputHash: 'abc123hash',
    buffer: Buffer.from('<svg>frame</svg>', 'utf8'),
    mimeType: 'image/svg+xml',
    extension: 'svg',
    standardCostUsd: 0.02,
    summary: '首帧图',
  });

  assert.equal(stored.fileName, 'image_abc123hash.svg');
  const hit = cache.lookup('image', 'abc123hash');
  assert.ok(hit);
  assert.equal(hit.standardCostUsd, 0.02);
  assert.ok(hit.byteSize > 0);

  const resolved = cache.resolveMediaFile('image_abc123hash.svg');
  assert.ok(resolved);
  assert.equal(resolved.mimeType, 'image/svg+xml');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Module 3: AsyncSemaphore strictly enforces max concurrency cap across parallel tasks', async () => {
  const sem = new AsyncSemaphore(2);
  const jobs = Array.from({ length: 7 }, (_, idx) =>
    sem.run(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return idx;
    })
  );
  const results = await Promise.all(jobs);
  assert.equal(results.length, 7);
  assert.equal(sem.peakConcurrency, 2);
});

test('Module 3: cost ledger charges fresh executions and records savings on cache hits', () => {
  const entries = [
    createCostLedgerEntry({
      shotNumber: 1,
      stage: 'image',
      providerId: 'offline-simulator',
      inputHash: 'h1',
      cacheHit: false,
      standardCostUsd: 0.02,
      latencyMs: 45,
    }),
    createCostLedgerEntry({
      shotNumber: 1,
      stage: 'video',
      providerId: 'offline-simulator',
      inputHash: 'h2',
      cacheHit: false,
      standardCostUsd: 0.12,
      latencyMs: 180,
    }),
    createCostLedgerEntry({
      shotNumber: 2,
      stage: 'image',
      providerId: 'offline-simulator',
      inputHash: 'h1',
      cacheHit: true,
      standardCostUsd: 0.02,
      latencyMs: 1,
    }),
  ];

  const summary = summarizeEpisodeCostLedger(entries);
  assert.equal(summary.totalChargedUsd, 0.14);
  assert.equal(summary.totalSavedUsd, 0.02);
  assert.equal(summary.cacheHits, 1);
  assert.equal(summary.cacheHitRatePercent, 33);
  assert.equal(summary.byStageUsd.video, 0.12);
});
