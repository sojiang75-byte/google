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
