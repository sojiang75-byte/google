import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildDefaultSceneSvgDataUrl,
  buildDefaultTurnaroundSvgDataUrl,
  compileShotConsistencyPayload,
} from './consistencyEngine';
import {
  determineDirtyOrPendingStages,
  executeWithExponentialBackoff,
  PipelinePermanentError,
  PipelineTransientError,
  ProjectCheckpointStore,
} from './retryAndState';
import type { AssetLockCard, EpisodeProject, PipelineShot, ShotStageState } from './types';

function makeStage(
  stage: ShotStageState['stage'],
  status: ShotStageState['status'] = 'idle',
  inputHash = '',
  activeVersionId: string | null = null
): ShotStageState {
  return {
    stage,
    status,
    inputHash,
    attempts: status === 'succeeded' ? 1 : 0,
    maxAttempts: 3,
    lastError: null,
    activeVersionId,
    versions: [],
    updatedAt: '2026-12-16T00:00:00Z',
  };
}

test('Module 2: exponential backoff retries transient 429 failures and succeeds', async () => {
  let calls = 0;
  const retryLogs: number[] = [];

  const { result, attempts } = await executeWithExponentialBackoff(
    async (attempt) => {
      calls += 1;
      if (attempt < 3) {
        throw new PipelineTransientError('429 rate limited', 429);
      }
      return 'VIDEO_OK';
    },
    {
      maxAttempts: 3,
      baseDelayMs: 8,
      onRetry: (attempt) => retryLogs.push(attempt),
    }
  );

  assert.equal(result, 'VIDEO_OK');
  assert.equal(attempts, 3);
  assert.equal(calls, 3);
  assert.deepEqual(retryLogs, [1, 2]);
});

test('Module 2: permanent 400 validation errors fail fast without wasting retries', async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await executeWithExponentialBackoff(
        async () => {
          calls += 1;
          throw new PipelinePermanentError('400 invalid argument', 400);
        },
        { maxAttempts: 4, baseDelayMs: 5 }
      );
    },
    (err: Error) => err.message.includes('400')
  );
  assert.equal(calls, 1);
});

test('Module 2: checkpoint resume & DAG dirty-stage resolver skips completed stages and isolates dialogue edits', () => {
  const lockCard: AssetLockCard = {
    id: 'lc-1',
    episodeTitle: '测试剧集',
    aspectRatio: '9:16',
    globalStyleLock: '写实电影感',
    negativeGuardLock: '无字幕无塑料感',
    updatedAt: '2026-12-16T00:00:00Z',
    characters: [
      {
        id: 'CH-001',
        tag: '老何',
        aliases: [],
        wardrobeLock: '工装夹克',
        appearanceNote: '',
        paletteHex: '#1e3a8a',
        referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl('老何', '工装夹克', '#1e3a8a'),
        voiceConfig: { voiceId: 'Charon', speakingRate: 1, stylePrompt: '沉稳' },
      },
    ],
    scenes: [
      {
        id: 'SC-001',
        name: '仓库 · 日',
        lightingLock: '右侧硬光',
        axisLock: '固定南侧',
        backdropHex: '#334155',
        referenceImageDataUrl: buildDefaultSceneSvgDataUrl('仓库 · 日', '右侧硬光', '#334155'),
      },
    ],
    props: [],
  };

  const baseShot: PipelineShot = {
    id: 'shot-1',
    shotNumber: 1,
    sceneId: 'SC-001',
    characterIds: ['CH-001'],
    speakerCharacterId: 'CH-001',
    shotSize: '近景',
    cameraAngle: '平视机位',
    cameraMovement: '固定镜头',
    focalLength: '50mm',
    durationSec: 3,
    blocking: '老何站在桌前',
    actionDescription: '老何放下单子',
    dialogue: '今天不加班。',
    seed: 42,
    stages: {
      image: makeStage('image'),
      video: makeStage('video'),
      tts: makeStage('tts'),
      subtitle: makeStage('subtitle'),
    },
  };

  const compiled1 = compileShotConsistencyPayload(baseShot, lockCard, 'offline-simulator');

  // Mark image and video succeeded, while tts failed mid-run
  baseShot.stages.image = makeStage('image', 'succeeded', compiled1.hashes.imageInputHash, 'v1');
  baseShot.stages.video = makeStage('video', 'succeeded', compiled1.hashes.videoInputHash, 'v1');
  baseShot.stages.tts = makeStage('tts', 'failed', compiled1.hashes.ttsInputHash, null);

  // Resume check: ONLY tts and subtitle should be queued, image & video skipped!
  const resumeStages = determineDirtyOrPendingStages(baseShot, compiled1);
  assert.deepEqual(resumeStages, ['tts', 'subtitle']);

  // Now mark tts & subtitle succeeded too, then edit ONLY dialogue
  baseShot.stages.tts = makeStage('tts', 'succeeded', compiled1.hashes.ttsInputHash, 'v1');
  baseShot.stages.subtitle = makeStage(
    'subtitle',
    'succeeded',
    `${compiled1.hashes.ttsInputHash}:${baseShot.durationSec}`,
    'v1'
  );
  assert.deepEqual(determineDirtyOrPendingStages(baseShot, compiled1), []);

  const editedDialogueShot: PipelineShot = {
    ...baseShot,
    dialogue: '单子上的活干完我就走。',
  };
  const compiled2 = compileShotConsistencyPayload(
    editedDialogueShot,
    lockCard,
    'offline-simulator'
  );
  const incrementalStages = determineDirtyOrPendingStages(editedDialogueShot, compiled2);
  // Image & video are untouched; only tts and subtitle re-run!
  assert.deepEqual(incrementalStages, ['tts', 'subtitle']);

  // Verify atomic checkpoint disk persistence recovers mid-flight running stages
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duanju-ckpt-'));
  const store = new ProjectCheckpointStore(tmpDir);
  const project: EpisodeProject = {
    id: 'ep-test',
    scriptText: '测试剧本',
    config: {
      providerId: 'offline-simulator',
      customHttpEndpoint: '',
      concurrency: { image: 3, video: 2, tts: 3 },
      retryPolicy: { maxAttempts: 3, baseDelayMs: 20 },
    },
    lockCard,
    shots: [
      {
        ...baseShot,
        stages: {
          ...baseShot.stages,
          video: makeStage('video', 'running', compiled1.hashes.videoInputHash, null),
        },
      },
    ],
    ledger: [],
    isRunning: true,
    lastRunSummary: '',
    synthesis: null,
    updatedAt: '2026-12-16T00:00:00Z',
  };

  store.save(project);
  const loaded = store.load('ep-test');
  assert.ok(loaded);
  assert.equal(loaded.isRunning, false);
  assert.equal(loaded.shots[0].stages.video.status, 'failed');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
