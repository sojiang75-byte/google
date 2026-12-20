import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileEpisodeMaterialSegments,
  compileShotConsistencyPayload,
} from './consistencyEngine';
import { createDefaultEpisodeProject } from './orchestrator';
import { rewriteNegativeToPositiveKeep } from './promptDialects';
import type { PipelineShot } from './types';

test('rewriteNegativeToPositiveKeep strips reverse-trigger visual defect words into positive skin invariance', () => {
  const res = rewriteNegativeToPositiveKeep(
    '不要画面内嵌文字和字幕，不要背景音乐，不要过曝塑料蜡像皮肤，不要油光反光与手指变形'
  );

  assert.equal(res.rewrittenAnyVisualNegatives, true);
  assert.ok(res.functionalExclusions.includes('不要字幕和画面文字'));
  assert.ok(res.functionalExclusions.includes('不要背景音乐'));
  // Ensure visual defect words are never echoed in functionalExclusions or positiveVisualKeep
  const combined = `${res.functionalExclusions.join(' ')} ${res.positiveVisualKeep}`;
  assert.ok(!combined.includes('塑料'));
  assert.ok(!combined.includes('蜡像'));
  assert.ok(!combined.includes('油光'));
  assert.ok(res.positiveVisualKeep.includes('真人肤色稳定'));
  assert.ok(res.positiveVisualKeep.includes('毛孔与皮肤质感每一帧一致'));
});

test('compileShotConsistencyPayload produces all 4 prompt dialects with H3 <Subject>/<Picture> & Seedance 2.5 locks', () => {
  const project = createDefaultEpisodeProject();
  const shot1 = project.shots[0]; // CH-001 speaks to CH-002 with PR-001 in SC-001

  const payloadDefault = compileShotConsistencyPayload(
    shot1,
    project.lockCard,
    'offline-simulator'
  );
  assert.ok(payloadDefault.dialectPrompts);
  assert.ok(payloadDefault.positiveKeepClause?.includes('真人肤色稳定'));

  // 1) Universal 7-layer
  const dialectA = payloadDefault.dialectPrompts['universal-7layer'];
  assert.ok(dialectA.includes('【参考】@图片1'));
  assert.ok(dialectA.includes('【保持】'));
  assert.ok(!dialectA.includes('塑料'));

  // 2) Seedance 2.5 Full Continuity Framework
  const dialectB = payloadDefault.dialectPrompts['seedance-2.5'];
  assert.ok(dialectB.includes('【目标模型】Seedance 2.5'));
  assert.ok(dialectB.includes('【开场承接】'));
  assert.ok(dialectB.includes('【分镜头描述】'));
  assert.ok(dialectB.includes('【结束帧交接】'));
  assert.ok(dialectB.includes('小周嘴巴闭着在旁倾听'));

  // 3) Seedance 2.5 Short
  const dialectBShort = payloadDefault.dialectPrompts['seedance-2.5-short'];
  assert.ok(dialectBShort.includes('【风格】'));
  assert.ok(dialectBShort.includes('【排除】不生成任何可读文字与字幕，不生成背景音乐。'));
  assert.ok(dialectBShort.length < dialectB.length);

  // 4) H3 Official Structured English
  const dialectH3 = payloadDefault.dialectPrompts['h3-official'];
  assert.ok(dialectH3.includes('subject_definitions:'));
  assert.ok(dialectH3.includes('<Subject 1>'));
  assert.ok(dialectH3.includes('<Picture 1>'));
  assert.ok(dialectH3.includes('retention_analysis:'));
  assert.ok(
    dialectH3.includes(`<d>[Chinese] ${shot1.dialogue.trim()}</d>`)
  );
  assert.ok(dialectH3.includes('keep their mouths strictly closed and listen'));
  assert.ok(dialectH3.includes('non_diegetic_music:\nNone.'));

  // Switching dialect option updates compiledVideoPrompt accordingly
  const payloadH3 = compileShotConsistencyPayload(
    shot1,
    project.lockCard,
    'gemini-hybrid',
    { promptDialect: 'h3-official', visualQualityTier: 'multimodal-pro' }
  );
  assert.equal(payloadH3.compiledVideoPrompt, dialectH3);

  // Inner monologue enforces closed-mouth instruction in H3 & Seedance dialects
  const monoShot: PipelineShot = {
    ...shot1,
    deliveryMode: 'inner_monologue',
  };
  const monoPayload = compileShotConsistencyPayload(
    monoShot,
    project.lockCard,
    'offline-simulator'
  );
  assert.ok(
    monoPayload.dialectPrompts?.['h3-official'].includes(
      'lips remain completely closed without mouth movement'
    )
  );
});

test('compileEpisodeMaterialSegments merges shots into <=15s same-scene speak/listen segments with deduplicated @image1..K slots', () => {
  const project = createDefaultEpisodeProject();

  // Default 5-shot sample has 3 spoken shots in SC-001 (4s + 3s + 3s, 3 spoken lines -> splits after 2 spoken lines!)
  // and 2 spoken shots in SC-002 (4s + 3s = 7s, 2 spoken lines -> 1 segment).
  const segments = compileEpisodeMaterialSegments(
    project.shots,
    project.lockCard
  );

  assert.equal(segments.length, 3);
  // Segment 1: Shot #1 + Shot #2 (SC-001, 7s, 2 spoken lines)
  assert.deepEqual(segments[0].shotNumbers, [1, 2]);
  assert.equal(segments[0].sceneId, 'SC-001');
  assert.equal(segments[0].totalDurationSec, 7);
  assert.equal(segments[0].spokenLineCount, 2);
  // Deduplicated reference slots: CH-001, CH-002, SC-001, PR-001 => 4 unique slots numbered @image1..@image4
  assert.deepEqual(
    segments[0].referenceSlots.map((s) => s.slotLabel),
    ['@image1', '@image2', '@image3', '@image4']
  );
  assert.ok(segments[0].dialectPrompts['seedance-2.5'].includes('老何说完后，小周说'));

  // Segment 2: Shot #3 split due to >2 spoken lines cap in same scene, with continuity bridge from #02!
  assert.deepEqual(segments[1].shotNumbers, [3]);
  assert.ok(segments[1].splitReason.includes('2 句上限'));
  assert.ok(
    segments[1].dialectPrompts['seedance-2.5'].includes('顺接上一段第 #02 镜结尾')
  );

  // Segment 3: Shot #4 + Shot #5 (new scene SC-002, 7s, 2 spoken lines)
  assert.deepEqual(segments[2].shotNumbers, [4, 5]);
  assert.equal(segments[2].sceneId, 'SC-002');
  assert.equal(segments[2].totalDurationSec, 7);
  assert.ok(segments[2].splitReason.includes('切换新场景'));

  // Verify mouth-mode conflict split (spoken -> inner_monologue splits even within <=15s & <=2 lines)
  const conflictShots: PipelineShot[] = [
    { ...project.shots[0], durationSec: 4, deliveryMode: 'spoken' },
    {
      ...project.shots[1],
      durationSec: 4,
      deliveryMode: 'inner_monologue',
    },
  ];
  const conflictSegs = compileEpisodeMaterialSegments(
    conflictShots,
    project.lockCard
  );
  assert.equal(conflictSegs.length, 2);
  assert.ok(conflictSegs[1].splitReason.includes('说/听口型模式切换'));
});

test('H3 official dialect wires <Subject K> inline for co-present props and enforces tabletop object permanence on close-ups', () => {
  const project = createDefaultEpisodeProject();
  project.lockCard.scenes[0].surfaceLock =
    '深色旧木台面除锁定道具外完全净空，无筷筒瓶罐或锅具';
  project.lockCard.props = [
    {
      id: 'PR-001',
      name: '泛黄旧折纸借条',
      aliases: ['借条', '条子'],
      materialAndScale: '7×10厘米旧纸借条',
      defaultOwnerId: 'CH-002',
      entryShotNumber: 1,
      referenceImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    },
    {
      id: 'PR-002',
      name: '青花瓷碗热气阳春面',
      aliases: ['青花瓷碗', '阳春面'],
      materialAndScale: '18厘米白底青花瓷碗',
      defaultOwnerId: 'CH-001',
      entryShotNumber: 2,
      referenceImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    },
  ];

  const shotA: PipelineShot = {
    ...project.shots[0],
    shotNumber: 1,
    characterIds: ['CH-002'],
    speakerCharacterId: null,
    shotSize: '中景',
    blocking: '小周站在木面台前将借条按在台面上',
    actionDescription: '压住借条',
    dialogue: '',
  };
  const shotB: PipelineShot = {
    ...project.shots[1],
    shotNumber: 2,
    characterIds: ['CH-002'],
    speakerCharacterId: null,
    shotSize: '近景',
    blocking: '小周在木面台前展开借条，旁边放着青花瓷碗阳春面',
    actionDescription: '翻看借条背面',
    dialogue: '',
  };

  const compiledB = compileShotConsistencyPayload(
    shotB,
    project.lockCard,
    'minimax-h3',
    {
      promptDialect: 'h3-official',
      episodeShots: [shotA, shotB],
    }
  );

  // On minimax-h3 close-up ('近景'), wide scene plate is omitted -> @image1=CH-002, @image2=PR-001, @image3=PR-002
  assert.deepEqual(
    compiledB.referenceSlots.map((s) => `${s.slotLabel}:${s.assetId}`),
    ['@image1:CH-002', '@image2:PR-001', '@image3:PR-002']
  );

  const h3 = compiledB.compiledVideoPrompt;
  assert.ok(h3.includes('with locked props <Subject 2>'));
  assert.ok(h3.includes('and <Subject 3>'));
  assert.ok(h3.includes('STRICT TABLETOP & OBJECT PERMANENCE:'));
  assert.ok(
    h3.includes(
      'keep the exact same vessel/object shape and bare surface across every frame'
    )
  );
  // Pink-elephant negative nouns ("筷筒瓶罐或锅具") are stripped from diffusion prompt
  assert.ok(!h3.includes('筷筒'));
  assert.ok(h3.includes('Shallow depth-of-field background strictly preserves the exact same cozy narrow layout'));
  // Adjacent alias tokens "青花瓷碗" + "阳春面" collapse cleanly into a single <Subject 3> tag
  assert.ok(h3.includes('<Subject 3> (青花瓷碗阳春面)'));
});

test('sanitizeAffirmativeAssetLockText and deriveSceneContextForCharacters prevent pink-elephant clutter and 180-axis kitchen bleed across all dialects', async () => {
  const {
    deriveSceneContextForCharacters,
    hasReverseTriggerNegativeClutter,
    sanitizeAffirmativeAssetLockText,
  } = await import('./promptDialects');

  const dirtySurface =
    '深色油润旧木面台固定为画面中轴分界，除剧本显式点名道具外台面完全净空，严禁在台面摆放筷筒、调料瓶罐、醋瓶、多余碗碟或汤锅。';
  const dirtyProp =
    '口径18厘米的白底青花浅边瓷碗，盛清亮浅琥珀色面汤（绝无不锈钢锅、砂锅、炉架或托盘）。';

  assert.equal(hasReverseTriggerNegativeClutter(dirtySurface), true);
  assert.equal(hasReverseTriggerNegativeClutter(dirtyProp), true);

  const cleanSurface = sanitizeAffirmativeAssetLockText(dirtySurface);
  const cleanProp = sanitizeAffirmativeAssetLockText(dirtyProp);
  assert.equal(hasReverseTriggerNegativeClutter(cleanSurface), false);
  assert.equal(hasReverseTriggerNegativeClutter(cleanProp), false);
  assert.ok(!cleanSurface.includes('筷筒'));
  assert.ok(!cleanSurface.includes('醋瓶'));
  assert.ok(!cleanProp.includes('不锈钢锅'));
  assert.ok(!cleanProp.includes('砂锅'));

  const project = createDefaultEpisodeProject();
  project.lockCard.characters[0].tag = '陈叔';
  project.lockCard.characters[1].tag = '林晚';
  project.lockCard.scenes[0] = {
    ...project.lockCard.scenes[0],
    id: 'SC-001',
    name: '老陈记深夜面馆',
    axisLock: '陈叔固定在画面左侧面台内，林晚固定在画面右侧面台外圆凳处',
    lightingLock: '暖黄白炽吊灯主光，蒸汽锅口微弱暖白底光，门外深蓝冷色雨夜环境反差',
    surfaceLock: dirtySurface,
  };
  project.lockCard.props = [
    {
      id: 'PR-002',
      name: '青花瓷碗热气阳春面',
      aliases: ['阳春面'],
      materialAndScale: dirtyProp,
      defaultOwnerId: 'CH-001',
      entryShotNumber: 1,
      referenceImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    },
  ];

  // Single-character customer close-up (林晚 CH-002): strips opposite-side 陈叔 & 蒸汽锅口
  const ctxSingleCustomer = deriveSceneContextForCharacters(
    project.lockCard.scenes[0],
    [project.lockCard.characters[1]],
    project.lockCard.characters
  );
  assert.ok(ctxSingleCustomer.effectiveAxisLock.includes('林晚'));
  assert.ok(!ctxSingleCustomer.effectiveAxisLock.includes('陈叔'));
  assert.ok(!ctxSingleCustomer.effectiveLightingLock.includes('蒸汽锅口'));

  // Two-character shot preserves full 180-axis and lighting
  const ctxTwoShot = deriveSceneContextForCharacters(
    project.lockCard.scenes[0],
    [project.lockCard.characters[0], project.lockCard.characters[1]],
    project.lockCard.characters
  );
  assert.ok(ctxTwoShot.effectiveAxisLock.includes('陈叔'));
  assert.ok(ctxTwoShot.effectiveAxisLock.includes('林晚'));
  assert.ok(ctxTwoShot.effectiveLightingLock.includes('蒸汽锅口'));

  // Compile single-character 中近景 shot on minimax-h3: wide scene ref omitted & zero banned nouns in ANY dialect (including subject_definitions!)
  const customerMedCloseShot: PipelineShot = {
    ...project.shots[0],
    shotNumber: 12,
    sceneId: 'SC-001',
    characterIds: ['CH-002'],
    speakerCharacterId: 'CH-002',
    propIds: ['PR-002'],
    shotSize: '中近景',
    cameraAngle: '面台内向客人侧过肩机位',
    blocking: '林晚端坐在面台外看着青花瓷碗热气阳春面',
    actionDescription: '双手轻扶桌面',
    dialogue: '谢谢陈叔。',
  };

  const compiled = compileShotConsistencyPayload(
    customerMedCloseShot,
    project.lockCard,
    'minimax-h3',
    { promptDialect: 'h3-official', episodeShots: [customerMedCloseShot] }
  );

  assert.ok(!compiled.referenceSlots.some((s) => s.assetType === 'scene'));
  for (const [dialectName, text] of Object.entries(compiled.dialectPrompts ?? {})) {
    assert.ok(!text.includes('筷筒'), `${dialectName} leaked 筷筒`);
    assert.ok(!text.includes('醋瓶'), `${dialectName} leaked 醋瓶`);
    assert.ok(!text.includes('不锈钢锅'), `${dialectName} leaked 不锈钢锅`);
    assert.ok(!text.includes('蒸汽锅口'), `${dialectName} leaked 蒸汽锅口 onto customer shot`);
  }
  assert.ok(!compiled.compiledImagePrompt.includes('筷筒'));
  assert.ok(!compiled.compiledImagePrompt.includes('不锈钢锅'));
});


