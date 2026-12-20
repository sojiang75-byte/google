import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultSceneSvgDataUrl,
  buildDefaultTurnaroundSvgDataUrl,
  compileShotConsistencyPayload,
} from './consistencyEngine';
import type { AssetLockCard, PipelineShot, ShotStageState } from './types';

function emptyStage(stage: ShotStageState['stage']): ShotStageState {
  return {
    stage,
    status: 'idle',
    inputHash: '',
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    activeVersionId: null,
    versions: [],
    updatedAt: '2026-12-16T00:00:00Z',
  };
}

const sampleLockCard: AssetLockCard = {
  id: 'lock-ep1',
  episodeTitle: '《借我一天》第一集',
  aspectRatio: '9:16',
  globalStyleLock: '写实真人电影质感，35mm 胶片颗粒，低饱和克制色调，真实皮肤纹理',
  negativeGuardLock: '不要内嵌字幕，不要背景音乐，不要平光塑料皮肤',
  updatedAt: '2026-12-16T00:00:00Z',
  characters: [
    {
      id: 'CH-001',
      tag: '老何',
      aliases: ['何师傅', '老何头'],
      wardrobeLock: '深蓝旧工装夹克内搭灰白圆领衫',
      appearanceNote: '55岁仓库管理员',
      paletteHex: '#1e3a8a',
      referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl(
        '老何',
        '深蓝旧工装夹克',
        '#1e3a8a'
      ),
      voiceConfig: {
        voiceId: 'Charon',
        speakingRate: 0.95,
        stylePrompt: '55岁沉稳略带疲惫男声',
      },
    },
    {
      id: 'CH-002',
      tag: '小周',
      aliases: ['替活店员'],
      wardrobeLock: '浅灰连帽卫衣配黑色工装裤',
      appearanceNote: '25岁年轻店员',
      paletteHex: '#0f766e',
      referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl(
        '小周',
        '浅灰连帽卫衣',
        '#0f766e'
      ),
      voiceConfig: {
        voiceId: 'Puck',
        speakingRate: 1.05,
        stylePrompt: '25岁干脆利落青年男声',
      },
    },
  ],
  scenes: [
    {
      id: 'SC-001',
      name: '公园棋摊 · 日',
      lightingLock: '午后暖色侧光从画面右侧斜射，色温 3400K 树影斑驳',
      axisLock: '摄影机固定在棋桌南侧，老何在画面左、小周在画面右，严禁越轴',
      backdropHex: '#78350f',
      referenceImageDataUrl: buildDefaultSceneSvgDataUrl(
        '公园棋摊 · 日',
        '午后暖色侧光右侧斜射',
        '#78350f'
      ),
    },
  ],
  props: [],
};

const sampleShot: PipelineShot = {
  id: 'shot-1',
  shotNumber: 1,
  sceneId: 'SC-001',
  characterIds: ['CH-001'], // Only CH-001 is in this shot!
  speakerCharacterId: 'CH-001',
  shotSize: '近景',
  cameraAngle: '平视机位',
  cameraMovement: '固定镜头',
  focalLength: '50mm',
  durationSec: 4,
  blocking: '何师傅坐在石凳左侧看向对面',
  actionDescription: '何师傅把工单和现金递过去，眼神犹豫',
  dialogue: '一天，就一天，单子上的活你替我干了。',
  seed: 101,
  stages: {
    image: emptyStage('image'),
    video: emptyStage('video'),
    tts: emptyStage('tts'),
    subtitle: emptyStage('subtitle'),
  },
};

test('Module 1: binds only appearing character reference + single scene reference and normalizes aliases', () => {
  const compiled = compileShotConsistencyPayload(
    sampleShot,
    sampleLockCard,
    'offline-simulator'
  );

  // CH-002 is not in shot.characterIds, so only CH-001 (@image1) and SC-001 (@image2) should be mounted
  assert.equal(compiled.referenceSlots.length, 2);
  assert.equal(compiled.referenceSlots[0].slotLabel, '@image1');
  assert.equal(compiled.referenceSlots[0].assetId, 'CH-001');
  assert.equal(compiled.referenceSlots[1].slotLabel, '@image2');
  assert.equal(compiled.referenceSlots[1].assetId, 'SC-001');

  // Alias "何师傅" normalized to canonical "老何"
  assert.equal(compiled.normalizedBlocking.includes('何师傅'), false);
  assert.ok(compiled.normalizedBlocking.includes('老何'));
  assert.ok(compiled.issues.some((i) => i.code === 'ALIAS_NORMALIZED'));

  // Verbatim lock sentences present
  assert.ok(compiled.compiledImagePrompt.includes(sampleLockCard.globalStyleLock));
  assert.ok(compiled.compiledImagePrompt.includes(sampleLockCard.scenes[0].lightingLock));
  assert.ok(compiled.compiledImagePrompt.includes('深蓝旧工装夹克内搭灰白圆领衫'));
});

test('Module 1: editing only dialogue changes ttsInputHash while keeping imageInputHash identical', () => {
  const before = compileShotConsistencyPayload(
    sampleShot,
    sampleLockCard,
    'offline-simulator'
  );
  const after = compileShotConsistencyPayload(
    { ...sampleShot, dialogue: '早上六点起，晚上六点回，今天的工钱归你。' },
    sampleLockCard,
    'offline-simulator'
  );

  assert.equal(before.hashes.imageInputHash, after.hashes.imageInputHash);
  assert.equal(before.hashes.videoInputHash, after.hashes.videoInputHash);
  assert.notEqual(before.hashes.ttsInputHash, after.hashes.ttsInputHash);
});

test('Module 1: warns on conflicting facial keywords and non-static dialogue camera movement', () => {
  const risky = compileShotConsistencyPayload(
    {
      ...sampleShot,
      cameraMovement: '缓慢推镜头',
      actionDescription: '大眼睛高鼻梁的老何猛地抬头',
    },
    sampleLockCard,
    'offline-simulator'
  );

  assert.ok(risky.issues.some((i) => i.code === 'APPEARANCE_REDUNDANCY'));
  assert.ok(risky.issues.some((i) => i.code === 'DIALOGUE_CAMERA_MOTION'));
});

test('Module 1+: locks silent co-star mouths closed on multi-character shots and supports inner monologue / offscreen locks', () => {
  const twoCharShot: PipelineShot = {
    ...sampleShot,
    characterIds: ['CH-001', 'CH-002'],
    speakerCharacterId: 'CH-001',
  };

  const compiledSpoken = compileShotConsistencyPayload(
    twoCharShot,
    sampleLockCard,
    'offline-simulator'
  );
  assert.ok(
    compiledSpoken.compiledVideoPrompt.includes('同一时刻仅老何一人开口说话')
  );
  assert.ok(
    compiledSpoken.compiledVideoPrompt.includes('同框的小周在旁倾听，全程嘴巴闭着不抢口型')
  );
  assert.ok(
    compiledSpoken.issues.some((i) => i.code === 'COSTAR_CLOSED_MOUTH_LOCKED')
  );

  const innerShot: PipelineShot = {
    ...twoCharShot,
    deliveryMode: 'inner_monologue',
  };
  const compiledInner = compileShotConsistencyPayload(
    innerShot,
    sampleLockCard,
    'offline-simulator'
  );
  assert.ok(
    compiledInner.compiledVideoPrompt.includes('人物嘴唇全程闭合不动，严禁张嘴念出声')
  );

  const voShot: PipelineShot = {
    ...twoCharShot,
    deliveryMode: 'offscreen',
  };
  const compiledVo = compileShotConsistencyPayload(
    voShot,
    sampleLockCard,
    'offline-simulator'
  );
  assert.ok(
    compiledVo.compiledVideoPrompt.includes('画面里没有人张嘴说这句，入镜角色全程嘴巴闭着')
  );
});

test('Module 1+: auto-matches PropAsset from shot text, allocates @image prop slot, and runs storyboard 7-rule diagnostics', () => {
  const lockWithProp: AssetLockCard = {
    ...sampleLockCard,
    props: [
      {
        id: 'PR-001',
        name: '替活工单与现金',
        aliases: ['工单', '现金'],
        materialAndScale: 'A5 折痕黄纸仓库工单与百元纸币',
        defaultOwnerId: 'CH-001',
        referenceImageDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
      },
    ],
  };

  const compiled = compileShotConsistencyPayload(
    sampleShot,
    lockWithProp,
    'offline-simulator'
  );
  assert.deepEqual(compiled.activePropIds, ['PR-001']);
  assert.equal(compiled.referenceSlots.length, 3);
  assert.equal(compiled.referenceSlots[2].slotLabel, '@image3');
  assert.equal(compiled.referenceSlots[2].assetType, 'prop');
  assert.ok(compiled.compiledImagePrompt.includes('关键道具锁定（替活工单与现金'));

  // Storyboard 7-rule diagnostics: 3 consecutive identical shotSize + >20-char dialogue + >10s duration
  const badShots: PipelineShot[] = [
    { ...sampleShot, id: 's1', shotNumber: 1, shotSize: '中景', durationSec: 12 },
    {
      ...sampleShot,
      id: 's2',
      shotNumber: 2,
      shotSize: '中景',
      dialogue: '这是一句专门用来测试超过二十个有效汉字长台词需要切听者反应镜头的对白文本。',
    },
    { ...sampleShot, id: 's3', shotNumber: 3, shotSize: '中景' },
  ];

  // Import evaluateStoryboardDiagnostics dynamically or test directly
  return import('./consistencyEngine').then(
    ({ evaluateStoryboardDiagnostics, resolveStatefulPropsForShot }) => {
      const diags = evaluateStoryboardDiagnostics(badShots, lockWithProp);
      assert.ok(diags.some((d) => d.code === 'CONSECUTIVE_SAME_SHOT_SIZE'));
      assert.ok(
        diags.some((d) => d.code === 'LONG_DIALOGUE_NEEDS_REACTION_CUT')
      );
      assert.ok(diags.some((d) => d.code === 'SHOT_DURATION_OVER_LIMIT'));

      // Stateful tabletop permanence test:
      // PR-001 (IOU note) enters at Shot #1 on SC-001 counter; PR-002 (Yangchun noodle bowl) enters at Shot #9 on SC-001 counter.
      const noodleLock: AssetLockCard = {
        ...sampleLockCard,
        scenes: [
          {
            ...sampleLockCard.scenes[0],
            id: 'SC-001',
            name: '深夜老面馆内',
            surfaceLock:
              '深色旧木面台台面保持净空，除当前已入场锁定道具外严禁摆放筷筒瓶罐或锅具',
          },
          {
            ...sampleLockCard.scenes[0],
            id: 'SC-002',
            name: '面馆门外青石街口',
          },
        ],
        props: [
          {
            id: 'PR-001',
            name: '泛黄旧折纸借条与折叠纸钞',
            aliases: ['借条', '条子', '钞票'],
            materialAndScale: '7×10厘米泛黄折纸借条',
            defaultOwnerId: 'CH-002',
            entryShotNumber: 1,
            exitShotNumber: 13,
            referenceImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          },
          {
            id: 'PR-002',
            name: '青花瓷碗热气阳春面',
            aliases: ['青花瓷碗', '阳春面', '面碗'],
            materialAndScale: '直径18厘米白底青花瓷碗',
            defaultOwnerId: 'CH-001',
            entryShotNumber: 9,
            referenceImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          },
        ],
      };

      const epShots: PipelineShot[] = [
        {
          ...sampleShot,
          id: 's1',
          shotNumber: 1,
          sceneId: 'SC-001',
          shotSize: '中景',
          propIds: ['PR-001'],
          blocking: '木面台前，林晚将借条放在空木台面上',
          actionDescription: '按住借条',
          dialogue: '',
        },
        {
          ...sampleShot,
          id: 's6',
          shotNumber: 6,
          sceneId: 'SC-001',
          shotSize: '全景',
          blocking: '木面台正面全景，两人在面台两侧',
          actionDescription: '把钞票轻轻推回',
          dialogue: '',
        },
        {
          ...sampleShot,
          id: 's8',
          shotNumber: 8,
          sceneId: 'SC-001',
          shotSize: '近景',
          propIds: [],
          blocking: '陈叔在蒸汽面灶前侧身捞面',
          actionDescription: '握竹漏勺捞面',
          dialogue: '面马上好。',
        },
        {
          ...sampleShot,
          id: 's9',
          shotNumber: 9,
          sceneId: 'SC-001',
          shotSize: '中景',
          blocking: '木面台中央，陈叔将青花瓷碗阳春面稳稳推至台面',
          actionDescription: '推碗上台面',
          dialogue: '',
        },
        {
          ...sampleShot,
          id: 's12',
          shotNumber: 12,
          sceneId: 'SC-001',
          shotSize: '近景',
          propIds: ['PR-001'],
          blocking: '林晚在木台上方展开泛黄旧折纸借条',
          actionDescription: '翻看借条背面',
          dialogue: '',
        },
        {
          ...sampleShot,
          id: 's16',
          shotNumber: 16,
          sceneId: 'SC-002',
          shotSize: '全景',
          blocking: '街口全景，走出木门',
          actionDescription: '走入雨巷',
          dialogue: '',
        },
      ];

      // Shot #6 (before #9): carries forward PR-001 on counter, blocks PR-002!
      assert.deepEqual(
        resolveStatefulPropsForShot(epShots[1], epShots, noodleLock).map(
          (p) => p.id
        ),
        ['PR-001']
      );
      // Shot #8 (explicit propIds: [] at stove): binds zero props
      assert.deepEqual(
        resolveStatefulPropsForShot(epShots[2], epShots, noodleLock),
        []
      );
      // Shot #9 (noodle bowl served onto counter): binds BOTH PR-001 and PR-002
      assert.deepEqual(
        resolveStatefulPropsForShot(epShots[3], epShots, noodleLock).map(
          (p) => p.id
        ),
        ['PR-001', 'PR-002']
      );
      // Shot #12 (unfolding PR-001 at counter after #9): co-present PR-002 is preserved so bowl never morphs into a metal pot!
      assert.deepEqual(
        resolveStatefulPropsForShot(epShots[4], epShots, noodleLock).map(
          (p) => p.id
        ),
        ['PR-001', 'PR-002']
      );
      // Shot #16 (outdoor SC-002): zero indoor tabletop props leak outdoors
      assert.deepEqual(
        resolveStatefulPropsForShot(epShots[5], epShots, noodleLock),
        []
      );
    }
  );
});
