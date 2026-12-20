import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PipelineOrchestrator } from './orchestrator';

test('Module 4: full pipeline run, cache reuse, transient auto-retry, and single-shot incremental redo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duanju-orch-'));
  const orchestrator = new PipelineOrchestrator(tmpDir);

  // Inject 1 simulated transient 429 failure on shot-1 so auto-retry is verified end-to-end
  await orchestrator.updateSingleShot(
    'shot-1',
    { simulateTransientFailures: 1 },
    'save-only'
  );

  await orchestrator.runPipeline();

  const snap1 = orchestrator.getSnapshot();
  assert.equal(snap1.project.shots.length, 5);
  assert.equal(snap1.project.shots[0].stages.image.status, 'succeeded');
  // Shot 1 image took 2 attempts due to the 1 transient failure!
  assert.equal(snap1.project.shots[0].stages.image.attempts, 2);

  for (const shot of snap1.project.shots) {
    assert.equal(shot.stages.video.status, 'succeeded');
    assert.equal(shot.stages.tts.status, 'succeeded');
    assert.equal(shot.stages.subtitle.status, 'succeeded');
  }

  assert.ok(snap1.project.synthesis);
  assert.equal(snap1.project.synthesis.totalDurationSec, 17);
  assert.ok(snap1.project.synthesis.srtContent.includes('00:00:00,000 -->'));
  assert.ok(snap1.project.synthesis.srtContent.includes('老何：一天，就一天。'));

  const firstRunCharged = snap1.costSummary.totalChargedUsd;
  assert.ok(firstRunCharged > 0);

  // Now modify ONLY dialogue on shot-2 and run smart-incremental redo!
  const shot2ImgHashBefore = snap1.project.shots[1].stages.image.inputHash;
  const shot2VidVerBefore = snap1.project.shots[1].stages.video.activeVersionId;
  const ledgerLenBefore = snap1.project.ledger.length;

  await orchestrator.updateSingleShot(
    'shot-2',
    { dialogue: '数清楚了，今天这活我接了。' },
    'smart-incremental'
  );

  const snap2 = orchestrator.getSnapshot();
  // Shot 2 image & video were NOT re-run (only 1 new TTS ledger entry added!)
  assert.equal(snap2.project.shots[1].stages.image.inputHash, shot2ImgHashBefore);
  assert.equal(snap2.project.shots[1].stages.video.activeVersionId, shot2VidVerBefore);
  assert.equal(snap2.project.ledger.length, ledgerLenBefore + 1);
  assert.equal(snap2.project.ledger[0].stage, 'tts');
  assert.ok(snap2.project.synthesis?.srtContent.includes('数清楚了，今天这活我接了。'));

  // Now verify anti-clipping: put a 30-char long sentence onto a 2-second planned shot
  await orchestrator.updateSingleShot(
    'shot-3',
    {
      durationSec: 2,
      dialogue:
        '我在这个仓库干了整整二十六年，今天只想借一天属于我自己的假，去湖边走走。',
    },
    'smart-incremental'
  );

  const snap3 = orchestrator.getSnapshot();
  const tl3 = snap3.project.synthesis?.shotTimeline.find(
    (t) => t.shotId === 'shot-3'
  );
  assert.ok(tl3);
  assert.ok(tl3.audioDurationSec && tl3.audioDurationSec > 4.5);
  assert.equal(tl3.durationExtendedByTts, true);
  // Effective segment duration expanded to audioDurationSec + 0.45s reaction tail (never clipped to 2s!)
  const actualSegLen = Number((tl3.endSec - tl3.startSec).toFixed(2));
  assert.ok(actualSegLen >= Number((tl3.audioDurationSec + 0.4).toFixed(2)));
  if (snap3.project.synthesis?.ffmpegAvailable) {
    assert.ok(snap3.project.synthesis.ffmpegRenderedMp4Url);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('WAV RIFF parser ignores trailing C2PA JUMBF metadata chunks and calibrateSegmentDurationSec prevents audio clipping', async () => {
  const { parseWavDurationSec, synthesizeDeterministicWav } = await import(
    './providers'
  );
  const { calibrateSegmentDurationSec } = await import('./orchestrator');

  const cleanWav = synthesizeDeterministicWav('醒醒，我饿了。', 4, 'Kore', 1.0);
  const cleanDur = parseWavDurationSec(cleanWav);
  assert.ok(cleanDur && cleanDur > 1.0 && cleanDur < 2.5);

  // Append a simulated 7716-byte trailing C2PA JUMBF chunk (matching real Gemini TTS WAV structure)
  const c2paChunk = Buffer.alloc(8 + 7708);
  c2paChunk.write('C2PA', 0, 'ascii');
  c2paChunk.writeUInt32LE(7708, 4);
  const wavWithC2pa = Buffer.concat([cleanWav, c2paChunk]);
  wavWithC2pa.writeUInt32LE(wavWithC2pa.length - 8, 4); // Update RIFF total size

  assert.equal(parseWavDurationSec(wavWithC2pa), cleanDur);

  // Short audio inside 4s shot -> keeps 4s planned duration, tightens SRT end to speech + 0.16s
  const calFit = calibrateSegmentDurationSec(4, 2.2);
  assert.equal(calFit.extendedByTts, false);
  assert.equal(calFit.effectiveDurationSec, 4);
  assert.equal(calFit.subtitleEndOffsetSec, 2.36);

  // Long 8.45s TTS inside 8.0s shot -> expands to 8.90s so last words are never clipped!
  const calOverflow = calibrateSegmentDurationSec(8, 8.45);
  assert.equal(calOverflow.extendedByTts, true);
  assert.equal(calOverflow.effectiveDurationSec, 8.9);
  assert.equal(calOverflow.subtitleEndOffsetSec, 8.61);
});

test('autoFixStoryboard repairs chaotic shots and remaster-trim-only trims In/Out at $0 without dirtying videoInputHash', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duanju-orch-trim-'));
  try {
    const orchestrator = new PipelineOrchestrator(tmpDir);

    // Inject chaotic 18s multi-person close-up with moving camera on shot-1
    await orchestrator.updateSingleShot(
      'shot-1',
      {
        shotSize: '面部特写',
        characterIds: ['CH-001', 'CH-002', 'CH-003'],
        speakerCharacterId: 'CH-001',
        cameraMovement: '缓慢推镜头',
        durationSec: 18,
        dialogue:
          '一天，就一天，早上六点起晚上六点回；你把仓库这份工单替我干完，钱全归你。',
      },
      'save-only'
    );

    const fixedProj = orchestrator.autoFixStoryboard();
    // Long multi-clause shot-1 was split into 2 compact <=10s shots, increasing total from 5 -> 6
    assert.equal(fixedProj.shots.length, 6);
    assert.ok(fixedProj.shots[0].durationSec <= 10);
    assert.deepEqual(fixedProj.shots[0].characterIds, ['CH-001']);
    assert.equal(fixedProj.shots[0].cameraMovement, '固定镜头');

    await orchestrator.runPipeline();
    const beforeTrimSnap = orchestrator.getSnapshot();
    const totalBefore = beforeTrimSnap.project.synthesis?.totalDurationSec ?? 0;
    const ledgerBefore = beforeTrimSnap.project.ledger.length;
    const vidHashBefore =
      beforeTrimSnap.project.shots[0].stages.video.inputHash;

    // Non-destructively trim empty silent shot or trim shot-1 (let's make shot-1 silent or trim shorter than planned while > TTS)
    const shot0Dur = beforeTrimSnap.project.shots[0].durationSec;
    await orchestrator.updateSingleShot(
      beforeTrimSnap.project.shots[0].id,
      {
        trimStartSec: 0.4,
        trimEndSec: Number((shot0Dur - 0.6).toFixed(2)),
      },
      'remaster-trim-only'
    );

    const afterTrimSnap = orchestrator.getSnapshot();
    // Zero model calls added ($0 local trim) and videoInputHash unchanged!
    assert.equal(afterTrimSnap.project.ledger.length, ledgerBefore);
    assert.equal(
      afterTrimSnap.project.shots[0].stages.video.inputHash,
      vidHashBefore
    );
    assert.equal(afterTrimSnap.project.shots[0].trimStartSec, 0.4);
    assert.ok(
      (afterTrimSnap.project.synthesis?.totalDurationSec ?? 0) <= totalBefore
    );

    // Verify trimEndSec > planned durationSec (e.g. 5.21s actual H3 clip on 5s planned shot) is preserved!
    const targetId = afterTrimSnap.project.shots[1].id;
    await orchestrator.updateSingleShot(
      targetId,
      { durationSec: 5, trimStartSec: 3.72, trimEndSec: 5.21 },
      'save-only'
    );
    const snapOverDuration = orchestrator.getSnapshot();
    const s1 = snapOverDuration.project.shots[1];
    assert.equal(s1.trimEndSec, 5.21);

    // Inject reverse-trigger clutter into lockCard & run autoFixStoryboard -> lockCard purified & 1.49s flash-cut widened to >=2.75s!
    const dirtyLock = structuredClone(snapOverDuration.project.lockCard);
    dirtyLock.scenes[0].surfaceLock =
      '深色旧木台面净空，严禁摆放筷筒、醋瓶、调料瓶罐或不锈钢锅';
    orchestrator.updateLockCard(dirtyLock);

    const repaired = orchestrator.autoFixStoryboard();
    assert.ok(!repaired.lockCard.scenes[0].surfaceLock?.includes('筷筒'));
    const widenedShot = repaired.shots.find((sh) => sh.id === targetId);
    assert.ok(widenedShot);
    const widenedSpan =
      (widenedShot.trimEndSec ?? widenedShot.durationSec) -
      (widenedShot.trimStartSec ?? 0);
    assert.ok(widenedSpan >= 2.74, `Expected widened clip >= 2.75s, got ${widenedSpan}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

