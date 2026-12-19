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
