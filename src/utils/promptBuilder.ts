import {
  CAMERA_ANGLES,
  CAMERA_MOVEMENTS,
  FOCAL_LENGTHS,
  LIGHT_DIRECTIONS,
  PORTRAIT_PATTERNS,
  SCENE_LIGHT_PRESETS,
  SHOT_SIZES,
} from '../data/cheatsheetData';

export type VisualStyleMode = 'live-action' | '3d-guoman' | '2d-anime';

export interface PromptDraftInput {
  styleMode: VisualStyleMode;
  movementId: string;
  shotSizeId: string;
  angleId: string;
  focalLengthId: string;
  subjectDescription: string;
  motionDescription: string;
  hasDialogue: boolean;
  dialogueText: string;
  lightDirectionId: string;
  portraitPatternId: string;
  sceneLightId: string;
  includeFilmRecipe: boolean;
  includeAntiPlasticGuard: boolean;
}

export interface ShotRecord {
  id: string;
  shotNumber: number;
  shotSizeId: string;
  shotSizeLabel: string;
  angleLabel: string;
  movementLabel: string;
  focalLength: string;
  durationSec: number;
  hasDialogue: boolean;
  prompt: string;
  notes: string;
}

export interface PromptDiagnosticWarning {
  code: 'DIALOGUE_CAMERA_MOTION' | 'FLAT_FRONT_LIGHT' | 'EMPTY_SUBJECT';
  severity: 'warning' | 'info';
  message: string;
}

export const CINEMATIC_LIVE_ACTION_RECIPE =
  'ARRI Alexa 35 电影机质感，Cooke S4/i 镜头，35mm Kodak Vision3 胶片颗粒，低对比，低饱和，真实皮肤纹理，暗部保留层次';

export const STYLIZED_ANIMATION_RECIPE =
  '电影级光影层次，色彩统一克制，暗部保留细节，边缘干净不闪烁';

export const ANTI_PLASTIC_SUFFIX =
  '眼神光清晰，面部清晰不变形，不要平光、不要过曝、不要塑料皮肤';

export function buildSixElementPrompt(input: PromptDraftInput): {
  prompt: string;
  warnings: PromptDiagnosticWarning[];
} {
  const movement =
    CAMERA_MOVEMENTS.find((m) => m.id === input.movementId) ?? CAMERA_MOVEMENTS[0];
  const shotSize =
    SHOT_SIZES.find((s) => s.id === input.shotSizeId) ?? SHOT_SIZES[3];
  const angle =
    CAMERA_ANGLES.find((a) => a.id === input.angleId) ?? CAMERA_ANGLES[0];
  const focal =
    FOCAL_LENGTHS.find((f) => f.id === input.focalLengthId) ?? FOCAL_LENGTHS[2];
  const lightDir =
    LIGHT_DIRECTIONS.find((l) => l.id === input.lightDirectionId) ?? LIGHT_DIRECTIONS[0];
  const portrait =
    PORTRAIT_PATTERNS.find((p) => p.id === input.portraitPatternId) ?? PORTRAIT_PATTERNS[0];
  const sceneLight =
    SCENE_LIGHT_PRESETS.find((s) => s.id === input.sceneLightId) ?? SCENE_LIGHT_PRESETS[0];

  const warnings: PromptDiagnosticWarning[] = [];

  if (input.hasDialogue && !movement.safeForDialogue) {
    warnings.push({
      code: 'DIALOGUE_CAMERA_MOTION',
      severity: 'warning',
      message: `当前勾选了含台词镜头，但运镜选择了「${movement.name}」。按摄影机纪律，台词时段建议改用「固定」镜头，推拉摇移极易导致口型与面部崩坏。`,
    });
  }

  if (lightDir.id === 'front') {
    warnings.push({
      code: 'FLAT_FRONT_LIGHT',
      severity: 'info',
      message: '当前光源为「顺光（正面平光）」，容易缺少立体阴影而显得像生成图；若追求电影感可切换为侧光或伦勃朗光。',
    });
  }

  const cleanSubject = input.subjectDescription.trim();
  const cleanMotion = input.motionDescription.trim();

  if (!cleanSubject) {
    warnings.push({
      code: 'EMPTY_SUBJECT',
      severity: 'warning',
      message: '请填写主体描述（人物身份、神态、衣着或站位方位），避免模型自行猜测。',
    });
  }

  const cameraSegment = `${movement.promptZh}，${shotSize.promptZh}，${angle.promptZh}`;
  const subjectSegment = cleanSubject || '主角位于画面视觉中心，神情克制专注';
  const motionSegment = cleanMotion || '动作幅度克制自然，呼吸平稳';
  const dialogueSegment =
    input.hasDialogue && input.dialogueText.trim()
      ? `，口型自然清晰说出对白：“${input.dialogueText.trim()}”`
      : '';

  const isClosePortrait =
    shotSize.id === 'close-up' ||
    shotSize.id === 'extreme-close-up' ||
    shotSize.id === 'medium-close';

  const lightParts = [sceneLight.promptZh, lightDir.promptZh];
  if (isClosePortrait) {
    lightParts.push(portrait.promptZh);
  }
  if (shotSize.id === 'close-up' || shotSize.id === 'extreme-close-up') {
    lightParts.push('背景自然虚化');
  }

  const tailParts: string[] = [focal.mm];
  if (input.includeFilmRecipe) {
    if (input.styleMode === 'live-action') {
      tailParts.push(CINEMATIC_LIVE_ACTION_RECIPE);
    } else if (input.styleMode === '3d-guoman') {
      tailParts.push(`3D 国漫电影渲染质感，${STYLIZED_ANIMATION_RECIPE}`);
    } else {
      tailParts.push(`高品质 2D 动画赛璐璐光影，${STYLIZED_ANIMATION_RECIPE}`);
    }
  }

  if (input.includeAntiPlasticGuard) {
    if (input.styleMode === 'live-action') {
      tailParts.push(ANTI_PLASTIC_SUFFIX);
    } else {
      tailParts.push('五官线条稳定不变形，不要平光过曝');
    }
  }

  const prompt = `${cameraSegment}，${subjectSegment}，${motionSegment}${dialogueSegment}；${lightParts.join('，')}；${tailParts.join('，')}。`;

  return { prompt, warnings };
}

export function evaluateShotSequenceRhythm(shots: ShotRecord[]): {
  totalDurationSec: number;
  consecutiveSameSizeIndices: number[];
  summary: string;
} {
  const totalDurationSec = shots.reduce((acc, item) => acc + item.durationSec, 0);
  const consecutiveSameSizeIndices: number[] = [];

  for (let i = 2; i < shots.length; i += 1) {
    if (
      shots[i].shotSizeId === shots[i - 1].shotSizeId &&
      shots[i].shotSizeId === shots[i - 2].shotSizeId
    ) {
      consecutiveSameSizeIndices.push(i);
    }
  }

  if (shots.length === 0) {
    return {
      totalDurationSec: 0,
      consecutiveSameSizeIndices: [],
      summary: '尚未加入分镜段落',
    };
  }

  if (consecutiveSameSizeIndices.length > 0) {
    const humanShots = consecutiveSameSizeIndices.map((idx) => `#${shots[idx].shotNumber}`).join('、');
    return {
      totalDurationSec,
      consecutiveSameSizeIndices,
      summary: `检测到连续 3 个相同景别（出现在镜头 ${humanShots}），建议按“远—全—中—近—特”交替调整呼吸感。`,
    };
  }

  return {
    totalDurationSec,
    consecutiveSameSizeIndices: [],
    summary: '景别交替节奏健康，无连续三镜同景别平铺。',
  };
}
