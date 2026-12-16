import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSixElementPrompt,
  evaluateShotSequenceRhythm,
  type PromptDraftInput,
  type ShotRecord,
} from './promptBuilder';

const baseInput: PromptDraftInput = {
  styleMode: 'live-action',
  movementId: 'static',
  shotSizeId: 'close-up',
  angleId: 'eye-level',
  focalLengthId: '50mm',
  subjectDescription: '羊羊神情激昂直视前方',
  motionDescription: '几乎不动、仅眼神发亮微扬下巴',
  hasDialogue: false,
  dialogueText: '',
  lightDirectionId: 'side',
  portraitPatternId: 'rembrandt-p',
  sceneLightId: 'golden-hour',
  includeFilmRecipe: true,
  includeAntiPlasticGuard: true,
};

test('assembles six-element live-action prompt with ARRI recipe and focal length', () => {
  const result = buildSixElementPrompt(baseInput);
  assert.ok(result.prompt.includes('固定镜头，面部特写，平视机位'));
  assert.ok(result.prompt.includes('羊羊神情激昂直视前方'));
  assert.ok(result.prompt.includes('50mm'));
  assert.ok(result.prompt.includes('ARRI Alexa 35 电影机质感'));
  assert.equal(result.warnings.length, 0);
});

test('omits live-action camera brand names in 2D anime mode per PDF rule', () => {
  const result = buildSixElementPrompt({
    ...baseInput,
    styleMode: '2d-anime',
  });
  assert.equal(result.prompt.includes('ARRI Alexa 35'), false);
  assert.ok(result.prompt.includes('2D 动画'));
  assert.ok(result.prompt.includes('50mm'));
});

test('flags warning when dialogue is paired with push/pull camera motion', () => {
  const result = buildSixElementPrompt({
    ...baseInput,
    movementId: 'push-in',
    hasDialogue: true,
    dialogueText: '这一局，我接了。',
  });
  assert.ok(result.warnings.some((w) => w.code === 'DIALOGUE_CAMERA_MOTION'));
  assert.ok(result.prompt.includes('这一局，我接了。'));
});

test('detects three consecutive shots with identical shot size', () => {
  const makeShot = (n: number, sizeId: string): ShotRecord => ({
    id: `s-${n}`,
    shotNumber: n,
    shotSizeId: sizeId,
    shotSizeLabel: sizeId,
    angleLabel: '平视',
    movementLabel: '固定',
    focalLength: '50mm',
    durationSec: 3,
    hasDialogue: false,
    prompt: 'test',
    notes: '',
  });

  const badSequence = [
    makeShot(1, 'medium'),
    makeShot(2, 'medium'),
    makeShot(3, 'medium'),
  ];
  const badCheck = evaluateShotSequenceRhythm(badSequence);
  assert.equal(badCheck.totalDurationSec, 9);
  assert.deepEqual(badCheck.consecutiveSameSizeIndices, [2]);

  const healthySequence = [
    makeShot(1, 'full'),
    makeShot(2, 'medium-close'),
    makeShot(3, 'close-up'),
  ];
  const healthyCheck = evaluateShotSequenceRhythm(healthySequence);
  assert.equal(healthyCheck.totalDurationSec, 9);
  assert.deepEqual(healthyCheck.consecutiveSameSizeIndices, []);
});
