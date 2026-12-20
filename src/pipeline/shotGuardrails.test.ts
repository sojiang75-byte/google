import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultEpisodeProject } from './orchestrator';
import {
  computeEffectiveShotTrimWindow,
  enforceShortDramaShotGuardrails,
  inspectLockCardAnchorReadiness,
  type ShotGuardrailDraft,
} from './shotGuardrails';

test('shotGuardrails: splits >10s multi-sentence shots, clamps <=10s, isolates close-up speaker, and breaks 3 identical shot sizes', () => {
  const project = createDefaultEpisodeProject();
  project.lockCard.scenes.push({
    id: 'SC-OUT',
    name: '修表铺门外雨巷 · 夜',
    lightingLock: '冷蓝路灯漫射',
    axisLock: '自北向南',
    backdropHex: '#0f172a',
    referenceImageDataUrl: '',
  });

  const rawDrafts: ShotGuardrailDraft[] = [
    {
      sceneId: 'SC-001',
      characterIds: ['CH-001'],
      speakerCharacterId: null,
      shotSize: '全景',
      cameraAngle: '平视机位',
      cameraMovement: '缓慢推镜头',
      focalLength: '24mm',
      durationSec: 20,
      blocking: '老何独自坐在桌前',
      actionDescription: '看着雨夜窗外',
      dialogue: '',
    },
    {
      sceneId: 'SC-001',
      characterIds: ['CH-001', 'CH-002', 'CH-003'],
      speakerCharacterId: 'CH-001',
      shotSize: '面部特写',
      cameraAngle: '平视机位',
      cameraMovement: '横向摇镜',
      focalLength: '85mm',
      durationSec: 20,
      blocking: '三人挤在特写画面里',
      actionDescription: '老何推过工单压低声音嘱咐',
      dialogue:
        '一天，就替我干这一天活，千万别让任何人看出破绽！等晚上六点钟声一响，你立刻把工牌放回原位！',
    },
    {
      sceneId: 'SC-OUT',
      characterIds: ['CH-002'],
      speakerCharacterId: null,
      shotSize: '近景',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '50mm',
      durationSec: 6,
      blocking: '小周站在雨巷中央的室内修表柜台前转身',
      actionDescription: '小周快步离开',
      dialogue: '',
    },
    {
      sceneId: 'SC-OUT',
      characterIds: ['CH-002'],
      speakerCharacterId: null,
      shotSize: '近景',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '50mm',
      durationSec: 5,
      blocking: '小周停步回头',
      actionDescription: '雨水顺着发梢滑落',
      dialogue: '',
    },
  ];

  const { shots, appliedFixes } = enforceShortDramaShotGuardrails(
    rawDrafts,
    project.lockCard
  );

  // 4 drafts -> 5 shots because draft #2 (>22 spoken chars, 20s) was split into 2 tight shots
  assert.equal(shots.length, 5);
  assert.ok(shots.every((s) => s.durationSec <= 10));
  // Shot #1 silent wide shot clamped to 4s opening hook rule
  assert.equal(shots[0].durationSec, 4);
  // Close-up speaker isolated to single character ['CH-001'] and locked to 固定镜头
  assert.deepEqual(shots[1].characterIds, ['CH-001']);
  assert.equal(shots[1].cameraMovement, '固定镜头');
  // Outdoor scene hallucinated indoor counter stripped
  assert.ok(!shots[3].blocking.includes('修表柜台'));
  // Consecutive 3 '近景' broken up automatically (shots[2], shots[3], shots[4])
  assert.notEqual(
    `${shots[2].shotSize}|${shots[3].shotSize}|${shots[4].shotSize}`,
    '近景|近景|近景'
  );
  assert.ok(appliedFixes.length >= 4);
});

test('shotGuardrails: inspectLockCardAnchorReadiness distinguishes SVG placeholders from raster PNG/JPEG anchors', () => {
  const project = createDefaultEpisodeProject();
  const initial = inspectLockCardAnchorReadiness(project.lockCard);
  assert.equal(initial.allVisualAnchorsLocked, false);
  assert.equal(initial.rasterCharacterCount, 0);
  assert.equal(initial.svgCharacterTags.length, 3);

  for (const ch of project.lockCard.characters) {
    ch.referenceImageDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  }
  for (const sc of project.lockCard.scenes) {
    sc.referenceImageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEA';
  }
  const locked = inspectLockCardAnchorReadiness(project.lockCard);
  assert.equal(locked.allVisualAnchorsLocked, true);
  assert.equal(locked.rasterCharacterCount, 3);
  assert.equal(locked.rasterSceneCount, 2);
});

test('shotGuardrails: computeEffectiveShotTrimWindow clamps non-destructive In/Out points safely', () => {
  const untouched = computeEffectiveShotTrimWindow({ durationSec: 8 });
  assert.equal(untouched.isTrimmed, false);
  assert.equal(untouched.trimmedDurationSec, 8);

  const trimmed = computeEffectiveShotTrimWindow({
    durationSec: 10,
    trimStartSec: 1.2,
    trimEndSec: 7.6,
  });
  assert.equal(trimmed.isTrimmed, true);
  assert.equal(trimmed.trimStartSec, 1.2);
  assert.equal(trimmed.trimEndSec, 7.6);
  assert.equal(trimmed.trimmedDurationSec, 6.4);
});

test('shotGuardrails: strips reverse-trigger tabletop clutter nouns and auto-isolates non-tabletop stove/alley zones with propIds=[]', () => {
  const project = createDefaultEpisodeProject();
  const drafts: ShotGuardrailDraft[] = [
    {
      sceneId: 'SC-001',
      characterIds: ['CH-002'],
      speakerCharacterId: 'CH-002',
      propIds: ['PR-001'],
      shotSize: '近景',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '85mm',
      durationSec: 5,
      blocking:
        '小周坐在净空实木面台前按着工单（绝无任何筷筒、调料瓶或不锈钢锅）',
      actionDescription: '小周轻推工单开口，台面严禁摆放卡式炉与多余碗碟',
      dialogue: '够了，成交。',
    },
    {
      sceneId: 'SC-001',
      characterIds: ['CH-001'],
      speakerCharacterId: 'CH-001',
      shotSize: '近景',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '85mm',
      durationSec: 5,
      blocking: '老何单人站在沸水煮面锅前捞面，背景大光圈虚化',
      actionDescription: '握着竹漏勺抖面入汤',
      dialogue: '先坐，马上好。',
    },
  ];

  const { shots, appliedFixes } = enforceShortDramaShotGuardrails(
    drafts,
    project.lockCard
  );
  assert.equal(shots.length, 2);
  assert.deepEqual(shots[0].propIds, ['PR-001']);
  assert.ok(!shots[0].blocking.includes('筷筒'));
  assert.ok(!shots[0].actionDescription.includes('卡式炉'));
  // Isolated boiling pot shot without tabletop or prop mention automatically receives propIds=[] opt-out
  assert.deepEqual(shots[1].propIds, []);
  assert.ok(
    appliedFixes.some((f) => f.includes('反向触发')) &&
      appliedFixes.some((f) => f.includes('非台面独立局部镜头'))
  );
});

