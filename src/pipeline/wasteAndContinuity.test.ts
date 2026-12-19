import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildContinuityHandoffPack,
  convertWorkbenchShotsToPipelineShots,
} from './continuityHandoff.ts';
import {
  createDefaultEpisodeProject,
  PipelineOrchestrator,
} from './orchestrator.ts';
import { isValidEpisodeId } from './retryAndState.ts';
import { WASTE_CLIP_DIAGNOSTIC_RULES } from './wasteClipDiagnostics.ts';

test('21-class waste-clip diagnostic rules cover all 21 skill symptoms and produce idempotent lock-card writebacks', () => {
  assert.equal(WASTE_CLIP_DIAGNOSTIC_RULES.length, 21);

  const project = createDefaultEpisodeProject();
  const sampleShot = project.shots[0];

  WASTE_CLIP_DIAGNOSTIC_RULES.forEach((rule, idx) => {
    assert.equal(rule.index, idx + 1);
    assert.ok(rule.symptom.length > 0);

    const shotRes = rule.buildShotPrescription(sampleShot, project.lockCard);
    assert.ok(Object.keys(shotRes.patch).length > 0);
    assert.ok(shotRes.changeNote.length > 0);

    const wb1 = rule.buildLockCardWriteback(sampleShot, project.lockCard);
    assert.equal(wb1.alreadyPresent, false, `Rule ${rule.id} first writeback`);
    assert.ok(wb1.writebackNote.length > 0);

    const wb2 = rule.buildLockCardWriteback(sampleShot, wb1.nextLockCard);
    assert.equal(
      wb2.alreadyPresent,
      true,
      `Rule ${rule.id} second writeback should be idempotent`
    );
  });

  // Targeted check: inner monologue locks closed mouth without mutating sceneId or seed
  const innerRule = WASTE_CLIP_DIAGNOSTIC_RULES.find(
    (r) => r.id === 'inner-monologue-open-mouth'
  )!;
  const innerPatch = innerRule.buildShotPrescription(
    sampleShot,
    project.lockCard
  );
  assert.equal(innerPatch.patch.deliveryMode, 'inner_monologue');
  assert.equal(innerPatch.patch.sceneId, undefined);
  assert.equal(innerPatch.patch.seed, undefined);

  // Targeted check: oily/plastic skin removes reverse-trigger negative skin phrase & adds positive skin stability
  const skinRule = WASTE_CLIP_DIAGNOSTIC_RULES.find(
    (r) => r.id === 'oily-plastic-skin'
  )!;
  const skinWb = skinRule.buildLockCardWriteback(sampleShot, project.lockCard);
  assert.equal(
    skinWb.nextLockCard.negativeGuardLock.includes('塑料蜡像皮肤'),
    false
  );
  assert.equal(
    skinWb.nextLockCard.globalStyleLock.includes('肤色稳定，毛孔自然'),
    true
  );
});

test('Continuity handoff pack builds 4 ledgers and tracks character knowledge boundaries', () => {
  const project = createDefaultEpisodeProject();
  const handoff = buildContinuityHandoffPack(project);

  assert.equal(handoff.seriesName, '借我一天');
  assert.equal(handoff.fromEpisodeNumber, 1);
  assert.equal(handoff.characterStateLedger.length, 3);
  assert.equal(handoff.knowledgeLedger.length, 3);
  assert.ok(handoff.foreshadowLedger.length >= 1);
  assert.ok(
    handoff.markdownDocument.includes('# 《借我一天》续写交接包（更新到第 1 集）')
  );

  // 阿兰 (CH-003) only appeared in shot #4 at 老何家餐桌, so she must NOT know the 公园棋摊 deal
  const alanKnowledge = handoff.knowledgeLedger.find(
    (k) => k.characterId === 'CH-003'
  )!;
  assert.ok(alanKnowledge.unknownOrMisbelieved.includes('公园棋摊'));
  assert.ok(alanKnowledge.sourceEvidence.includes('#4'));
});

test('Workbench six-element shot converter binds characters and locks camera on spoken dialogue', () => {
  const project = createDefaultEpisodeProject();
  const converted = convertWorkbenchShotsToPipelineShots(
    [
      {
        shotSizeLabel: '特写',
        angleLabel: '微仰拍',
        movementLabel: '缓慢推镜',
        focalLength: '85mm',
        durationSec: 4,
        hasDialogue: true,
        prompt:
          '缓慢推镜头，面部特写，微仰拍机位，小周神情紧绷直视前方，口型自然清晰说出对白：“工单我接了，今晚六点准时回！”；黄金时段暖阳斜射；85mm。',
        notes: '高潮特写落点',
      },
    ],
    project.lockCard,
    6
  );

  assert.equal(converted.length, 1);
  assert.equal(converted[0].shotNumber, 6);
  assert.equal(converted[0].shotSize, '面部特写');
  assert.equal(converted[0].cameraAngle, '微仰拍机位');
  // Spoken dialogue automatically enforces locked camera
  assert.equal(converted[0].cameraMovement, '固定镜头');
  assert.deepEqual(converted[0].characterIds, ['CH-002']);
  assert.equal(converted[0].speakerCharacterId, 'CH-002');
  assert.equal(converted[0].dialogue, '工单我接了，今晚六点准时回！');
});

test('Multi-episode lifecycle, continuity inheritance, path confinement, and real-time snapshot pub-sub', async () => {
  const tmpRuntime = fs.mkdtempSync(
    path.join(os.tmpdir(), 'pipeline-multiep-test-')
  );

  try {
    const orchestrator = new PipelineOrchestrator(tmpRuntime);
    const pushedEvents: number[] = [];
    const unsubscribe = orchestrator.subscribeSnapshots((snap) => {
      pushedEvents.push(snap.project.shots.length);
    });

    // Reject path traversal IDs
    assert.equal(isValidEpisodeId('../etc/passwd'), false);
    assert.throws(() => orchestrator.switchEpisode('../evil'));
    assert.throws(() => orchestrator.deleteEpisode('default-episode'));

    // Switch Episode 1 to gemini-hybrid to ensure createNextEpisode scaffolds locally without requiring a cloud API key
    orchestrator.updateConfig({ providerId: 'gemini-hybrid' });

    // Create Episode 2 inheriting Episode 1 lock card, providerId & continuity handoff
    const ep2 = await orchestrator.createNextEpisode({
      episodeTitle: '《借我一天》第 2 集 · 餐桌破绽',
    });
    assert.equal(ep2.episodeNumber, 2);
    assert.equal(ep2.parentEpisodeId, 'default-episode');
    assert.equal(ep2.config.providerId, 'gemini-hybrid');
    assert.ok(ep2.incomingHandoff);
    assert.equal(ep2.incomingHandoff?.fromEpisodeNumber, 1);
    assert.equal(ep2.lockCard.characters.length, 3);
    assert.equal(
      ep2.lockCard.characters[0].voiceConfig.voiceId,
      'Charon'
    );
    assert.ok(ep2.shots.length >= 2);
    orchestrator.updateConfig({ providerId: 'offline-simulator' });

    // Import a workbench shot into Episode 2
    const beforeCount = ep2.shots.length;
    orchestrator.importWorkbenchShots(
      [
        {
          shotSizeLabel: '近景',
          angleLabel: '平视',
          movementLabel: '固定',
          focalLength: '50mm',
          durationSec: 3,
          hasDialogue: false,
          prompt: '固定镜头，近景，平视机位，老何站在树影下看手机；午后侧光；50mm。',
          notes: '补拍反应镜',
        },
      ],
      'append'
    );
    assert.equal(
      orchestrator.getSnapshot().project.shots.length,
      beforeCount + 1
    );

    // Run Episode 2 pipeline and verify real-time SSE subscriber received stage transition snapshots
    const eventsBeforeRun = pushedEvents.length;
    await orchestrator.runPipeline();
    assert.ok(
      pushedEvents.length > eventsBeforeRun + 2,
      'Expected multiple real-time stage transition broadcasts'
    );

    // Switch back to Episode 1 and verify Episode 1 remained 100% intact with 5 original shots
    const ep1 = orchestrator.switchEpisode('default-episode');
    assert.equal(ep1.id, 'default-episode');
    assert.equal(ep1.shots.length, 5);
    assert.equal(orchestrator.listEpisodes().length, 2);

    // Delete Episode 2 and confirm clean list
    orchestrator.deleteEpisode(ep2.id);
    assert.equal(orchestrator.listEpisodes().length, 1);

    unsubscribe();
  } finally {
    fs.rmSync(tmpRuntime, { recursive: true, force: true });
  }
});
