import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileShotConsistencyPayload } from './consistencyEngine';
import { createDefaultEpisodeProject } from './orchestrator';
import {
  detectRasterMimeTypeFromBuffer,
  extractRasterReferenceBlocks,
  GeminiHybridProvider,
} from './providers';
import { PipelinePermanentError, PipelineTransientError } from './retryAndState';

// Minimal valid 1x1 PNG bytes
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

test('detectRasterMimeTypeFromBuffer and extractRasterReferenceBlocks accept PNG/JPEG/WebP and filter out SVG placeholders', () => {
  assert.equal(detectRasterMimeTypeFromBuffer(ONE_PIXEL_PNG), 'image/png');
  assert.equal(
    detectRasterMimeTypeFromBuffer(
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1])
    ),
    'image/jpeg'
  );
  assert.equal(
    detectRasterMimeTypeFromBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    null
  );

  const project = createDefaultEpisodeProject();
  // Default lock card uses built-in SVG turnaround placeholders -> 0 raster blocks
  const svgCompiled = compileShotConsistencyPayload(
    project.shots[0],
    project.lockCard,
    'gemini-hybrid'
  );
  assert.equal(extractRasterReferenceBlocks(svgCompiled.referenceSlots).length, 0);

  // Inject real PNG reference image on CH-001 -> extracted cleanly while SC-001/CH-002 SVGs are skipped
  const cardWithPng = {
    ...project.lockCard,
    characters: project.lockCard.characters.map((c, idx) =>
      idx === 0
        ? {
            ...c,
            referenceImageDataUrl: `data:image/png;base64,${ONE_PIXEL_PNG.toString('base64')}`,
          }
        : c
    ),
  };
  const pngCompiled = compileShotConsistencyPayload(
    project.shots[0],
    cardWithPng,
    'gemini-hybrid'
  );
  const blocks = extractRasterReferenceBlocks(pngCompiled.referenceSlots);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].assetId, 'CH-001');
  assert.equal(blocks[0].mime_type, 'image/png');
});

test('GeminiHybridProvider multimodal-pro sends raster reference images to gemini-3.1-flash-lite-image and chains keyframe PNG into gemini-omni-1.2-flash', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-mm-'));
  try {
    const project = createDefaultEpisodeProject();
    project.lockCard.characters[0].referenceImageDataUrl = `data:image/png;base64,${ONE_PIXEL_PNG.toString('base64')}`;
    const shot = project.shots[0];
    const compiled = compileShotConsistencyPayload(
      shot,
      project.lockCard,
      'gemini-hybrid',
      {
        promptDialect: 'h3-official',
        visualQualityTier: 'multimodal-pro',
      }
    );

    let capturedImgReq: Record<string, unknown> | null = null;
    let capturedVidReq: Record<string, unknown> | null = null;

    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    const provider = new GeminiHybridProvider({
      createImageInteraction: async (params) => {
        capturedImgReq = params;
        return {
          output_image: {
            data: ONE_PIXEL_PNG.toString('base64'),
            mime_type: 'image/png',
          },
        };
      },
      createVideoInteraction: async (params) => {
        capturedVidReq = params;
        return {
          status: 'completed',
          output_video: {
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/vid-123:download?alt=media',
            mime_type: 'video/mp4',
          },
        };
      },
      fetchVideoUri: async (uri) => {
        assert.equal(uri.hostname, 'generativelanguage.googleapis.com');
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () =>
            fakeMp4.buffer.slice(
              fakeMp4.byteOffset,
              fakeMp4.byteOffset + fakeMp4.byteLength
            ),
        };
      },
    });

    const imgRes = await provider.generateKeyframeImage({
      shot,
      lockCard: project.lockCard,
      compiled,
      workDir: tmpDir,
      promptDialect: 'h3-official',
      visualQualityTier: 'multimodal-pro',
    });

    assert.equal(imgRes.mimeType, 'image/png');
    assert.equal(imgRes.extension, 'png');
    assert.equal(imgRes.estimatedCostUsd, 0.039);
    assert.ok(capturedImgReq);
    assert.equal(
      (capturedImgReq as { model: string }).model,
      'gemini-3.1-flash-lite-image'
    );
    const imgInput = (
      capturedImgReq as { input: Array<{ type: string; mime_type?: string }> }
    ).input;
    assert.equal(Array.isArray(imgInput), true);
    assert.equal(imgInput[0].type, 'image');
    assert.equal(imgInput[0].mime_type, 'image/png');

    const vidRes = await provider.generateShotVideo(
      {
        shot,
        lockCard: project.lockCard,
        compiled,
        workDir: tmpDir,
        promptDialect: 'h3-official',
        visualQualityTier: 'multimodal-pro',
      },
      imgRes.buffer
    );

    assert.equal(vidRes.mimeType, 'video/mp4');
    assert.equal(vidRes.estimatedCostUsd, 0.16);
    assert.ok(capturedVidReq);
    assert.equal(
      (capturedVidReq as { model: string }).model,
      'gemini-omni-1.2-flash'
    );
    const vidInput = (
      capturedVidReq as { input: Array<{ type: string; text?: string }> }
    ).input;
    assert.equal(Array.isArray(vidInput), true);
    assert.equal(vidInput[0].type, 'image');
    assert.ok(vidInput[1].text?.includes('<Subject 1>'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GeminiHybridProvider seamlessly falls back at $0 on free-tier 429 quota, retries on 503, and blocks untrusted video URIs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-fb-'));
  try {
    const project = createDefaultEpisodeProject();
    const shot = project.shots[0];
    const compiled = compileShotConsistencyPayload(
      shot,
      project.lockCard,
      'gemini-hybrid',
      { visualQualityTier: 'multimodal-pro' }
    );

    // 1) Free-tier 429 RESOURCE_EXHAUSTED -> seamless $0 local fallback
    const quotaProvider = new GeminiHybridProvider({
      createImageInteraction: async () => {
        const err = new Error('429 RESOURCE_EXHAUSTED: paid tier required');
        Object.assign(err, { status: 429 });
        throw err;
      },
    });
    const fbImg = await quotaProvider.generateKeyframeImage({
      shot,
      lockCard: project.lockCard,
      compiled,
      workDir: tmpDir,
      visualQualityTier: 'multimodal-pro',
    });
    assert.equal(fbImg.estimatedCostUsd, 0);
    assert.ok(fbImg.summary.includes('免费层配额自动无感回退'));

    // 2) Upstream 503 SERVICE_UNAVAILABLE -> throws PipelineTransientError for backoff retry
    const busyProvider = new GeminiHybridProvider({
      createImageInteraction: async () => {
        const err = new Error('503 SERVICE_UNAVAILABLE: model overloaded');
        Object.assign(err, { status: 503 });
        throw err;
      },
    });
    await assert.rejects(
      () =>
        busyProvider.generateKeyframeImage({
          shot,
          lockCard: project.lockCard,
          compiled,
          workDir: tmpDir,
          visualQualityTier: 'multimodal-pro',
        }),
      (err: unknown) => err instanceof PipelineTransientError
    );

    // 3) Untrusted video download URI -> throws PipelinePermanentError (never leaks API key header)
    const ssrfGuardProvider = new GeminiHybridProvider({
      createVideoInteraction: async () => ({
        status: 'completed',
        output_video: {
          uri: 'https://evil.example.com/malicious.mp4',
          mime_type: 'video/mp4',
        },
      }),
    });
    await assert.rejects(
      () =>
        ssrfGuardProvider.generateShotVideo(
          {
            shot,
            lockCard: project.lockCard,
            compiled,
            workDir: tmpDir,
            visualQualityTier: 'multimodal-pro',
          },
          ONE_PIXEL_PNG
        ),
      (err: unknown) => err instanceof PipelinePermanentError
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MiniMaxH3Provider normalizes MiniMaxH3 model aliases, clamps >=4s duration, deduplicates /v1/files uploads, polls /v1/videos, and strips Authorization on cross-origin CDN redirects', async () => {
  const {
    MiniMaxH3Provider,
    resolveMiniMaxH3ModelId,
    resolveSafeAiandBaseUrl,
  } = await import('./providers');

  assert.equal(resolveMiniMaxH3ModelId('MiniMaxH3'), 'minimaxai/minimax-h3');
  assert.equal(resolveMiniMaxH3ModelId('minimax-h3'), 'minimaxai/minimax-h3');
  assert.equal(
    resolveMiniMaxH3ModelId('MiniMaxH3-Fast'),
    'minimaxai/minimax-h3-fast'
  );
  assert.equal(
    resolveSafeAiandBaseUrl('https://api.aiand.com/v1/'),
    'https://api.aiand.com/v1'
  );
  assert.throws(
    () => resolveSafeAiandBaseUrl('http://api.aiand.com/v1'),
    (err: unknown) => err instanceof PipelinePermanentError
  );
  assert.throws(
    () => resolveSafeAiandBaseUrl('https://127.0.0.1/v1'),
    (err: unknown) => err instanceof PipelinePermanentError
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-h3-'));
  try {
    const project = createDefaultEpisodeProject();
    // Shot #2 has durationSec: 3 and spoken dialogue -> must clamp seconds to 4 and wrap <d>...</d>
    const shot = project.shots[1];
    assert.equal(shot.durationSec, 3);

    const compiled = compileShotConsistencyPayload(
      shot,
      project.lockCard,
      'minimax-h3',
      { promptDialect: 'h3-official' }
    );

    let fileUploadCount = 0;
    let capturedCreateBody = null as Record<string, unknown> | null;
    let pollCalls = 0;
    let cdnAuthHeader: string | null = null;
    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);

      if (url === 'https://api.aiand.com/v1/files') {
        fileUploadCount += 1;
        assert.equal(headers.get('authorization'), 'Bearer test-aiand-token');
        return new Response(JSON.stringify({ id: 'file-first-frame-01' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://api.aiand.com/v1/videos' && init?.method === 'POST') {
        capturedCreateBody = JSON.parse(String(init.body)) as Record<
          string,
          unknown
        >;
        return new Response(
          JSON.stringify({
            id: 'video_job_1001',
            status: 'queued',
            cost: '0.220000',
            currency: 'usd',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://api.aiand.com/v1/videos/video_job_1001') {
        pollCalls += 1;
        const status = pollCalls >= 2 ? 'completed' : 'in_progress';
        return new Response(
          JSON.stringify({
            id: 'video_job_1001',
            status,
            cost: '0.220000',
            currency: 'usd',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://api.aiand.com/v1/videos/video_job_1001/content') {
        // Simulate 302 redirect to external signed CDN storage
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://cdn.storage-example.com/signed.mp4' },
        });
      }

      if (url === 'https://cdn.storage-example.com/signed.mp4') {
        cdnAuthHeader = headers.get('authorization');
        return new Response(fakeMp4, {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        });
      }

      throw new Error(`Unexpected URL in mockFetch: ${url}`);
    };

    const provider = new MiniMaxH3Provider({
      apiKey: 'test-aiand-token',
      baseUrl: 'https://api.aiand.com/v1',
      modelId: 'MiniMaxH3',
      pollIntervalMs: 5,
      fetchFn: mockFetch,
    });

    const res1 = await provider.generateShotVideo(
      {
        shot,
        lockCard: project.lockCard,
        compiled,
        workDir: tmpDir,
        promptDialect: 'h3-official',
      },
      ONE_PIXEL_PNG
    );

    assert.equal(res1.mimeType, 'video/mp4');
    assert.equal(res1.estimatedCostUsd, 0.22);
    assert.equal(fileUploadCount, 1);
    assert.equal(pollCalls, 2);
    // Verify API key was NOT leaked to cross-origin CDN on redirect
    assert.equal(cdnAuthHeader, null);
    assert.ok(capturedCreateBody);
    const createdReq = capturedCreateBody as Record<string, unknown>;
    assert.equal(createdReq.model, 'minimaxai/minimax-h3');
    assert.equal(createdReq.seconds, 4);
    assert.equal(createdReq.aspect_ratio, '9:16');
    assert.ok(
      String(createdReq.prompt).includes('<d>[Chinese] 够了，成交。</d>')
    );
    assert.deepEqual(createdReq.image_reference, [
      { file_id: 'file-first-frame-01', role: 'first_frame' },
    ]);

    // Second call with identical PNG reuses cached file_id without re-uploading
    await provider.generateShotVideo(
      {
        shot,
        lockCard: project.lockCard,
        compiled,
        workDir: tmpDir,
        promptDialect: 'h3-official',
      },
      ONE_PIXEL_PNG
    );
    assert.equal(fileUploadCount, 1);

    // Pure text mode (SVG keyframe + no raster reference images) embeds explicit character appearance & wardrobe without dangling <Picture N>
    const { buildMiniMaxH3VideoPrompt } = await import('./providers');
    const textPrompt = buildMiniMaxH3VideoPrompt(
      {
        shot,
        lockCard: project.lockCard,
        compiled,
        workDir: tmpDir,
        promptDialect: 'h3-official',
      },
      'text'
    );
    assert.equal(textPrompt.includes('<Picture 1>'), false);
    const appearingChar = project.lockCard.characters.find((c) =>
      shot.characterIds.includes(c.id)
    )!;
    assert.ok(textPrompt.includes(appearingChar.wardrobeLock));
    assert.ok(textPrompt.includes('<d>[Chinese] 够了，成交。</d>'));

    const refPrompt = buildMiniMaxH3VideoPrompt(
      {
        shot,
        lockCard: project.lockCard,
        compiled,
        workDir: tmpDir,
        promptDialect: 'h3-official',
      },
      'references'
    );
    assert.equal(refPrompt.includes('<Picture 1>'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MiniMaxH3Provider caps single-take video seconds <= 12 and preserves native H3 lip-sync audio on spoken shots even when GEMINI_API_KEY is set', async () => {
  const { MiniMaxH3Provider } = await import('./providers');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-h3-guard-'));
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'fake-gemini-key-must-not-override-spoken-h3';

  try {
    const project = createDefaultEpisodeProject();
    const longSpokenShot = {
      ...project.shots[0],
      durationSec: 20,
      deliveryMode: 'spoken' as const,
      dialogue: '一天，就一天，你替我把单子跑完。',
    };
    const compiled = compileShotConsistencyPayload(
      longSpokenShot,
      project.lockCard,
      'minimax-h3',
      { promptDialect: 'h3-official' }
    );

    let capturedSeconds = 0;
    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    const provider = new MiniMaxH3Provider({
      apiKey: 'test-aiand-token',
      baseUrl: 'https://api.aiand.com/v1',
      modelId: 'MiniMaxH3',
      pollIntervalMs: 5,
      fetchFn: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === 'https://api.aiand.com/v1/files') {
          return new Response(JSON.stringify({ id: 'file-ff-99' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url === 'https://api.aiand.com/v1/videos' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { seconds: number };
          capturedSeconds = body.seconds;
          return new Response(
            JSON.stringify({ id: 'vid_99', status: 'completed', cost: '0.24' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://api.aiand.com/v1/videos/vid_99') {
          return new Response(
            JSON.stringify({ id: 'vid_99', status: 'completed', cost: '0.24' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://api.aiand.com/v1/videos/vid_99/content') {
          return new Response(fakeMp4, {
            status: 200,
            headers: { 'Content-Type': 'video/mp4' },
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    await provider.generateShotVideo(
      {
        shot: longSpokenShot,
        lockCard: project.lockCard,
        compiled,
        workDir: tmpDir,
        promptDialect: 'h3-official',
      },
      ONE_PIXEL_PNG
    );
    assert.equal(capturedSeconds, 12);

    // Spoken shot MUST bypass external Gemini TTS so native H3 lip-sync audio is preserved
    const audioRes = await provider.generateDialogueAudio({
      shot: longSpokenShot,
      lockCard: project.lockCard,
      compiled,
      workDir: tmpDir,
    });
    assert.equal(audioRes.estimatedCostUsd, 0);
    assert.ok(audioRes.summary.includes('母带直通保留原声'));
  } finally {
    if (prevGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

