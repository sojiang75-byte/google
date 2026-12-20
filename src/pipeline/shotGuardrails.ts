import type {
  AssetLockCard,
  DialogueDeliveryMode,
  PipelineShot,
} from './types';

export interface ShotGuardrailDraft {
  sceneId: string;
  characterIds: string[];
  speakerCharacterId: string | null;
  propIds?: string[];
  deliveryMode?: DialogueDeliveryMode;
  shotSize: string;
  cameraAngle: string;
  cameraMovement: string;
  focalLength: string;
  durationSec: number;
  trimStartSec?: number;
  trimEndSec?: number;
  blocking: string;
  actionDescription: string;
  dialogue: string;
}

export interface LockCardAnchorReadiness {
  rasterCharacterCount: number;
  svgCharacterTags: string[];
  rasterSceneCount: number;
  svgSceneNames: string[];
  rasterPropCount: number;
  svgPropNames: string[];
  totalAssets: number;
  totalRasterLocked: number;
  allVisualAnchorsLocked: boolean;
}

const RASTER_DATA_URL_PREFIX_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,/i;
const OUTDOOR_SCENE_RE = /(雨巷|街道|老街外|骑楼外|门外|巷口|街心|室外|外景|公园|广场|天台|马路|街头)/;
const INDOOR_FURNITURE_HALLUCINATION_RE = /(室内修表柜台|玻璃展柜|修表工作台|室内餐桌椅|修表柜台)/g;
const NEGATIVE_CLUTTER_PAREN_RE =
  /[（(][^（）()]*(?:绝无|严禁|不要|禁止|无任何)[^（）()]*(?:筷筒|调料|瓶罐|醋瓶|碗碟|不锈钢锅|卡式炉|砂锅|水槽|金属盆|杂物)[^（）()]*[）)]/g;
const NEGATIVE_CLUTTER_CLAUSE_RE =
  /[，,；;]\s*(?:台面上?|桌面|下沿|画面中?)?(?:绝无|严禁|不要|禁止|无任何)[^，。；;（）()]*(?:筷筒|调料|瓶罐|醋瓶|多余碗碟|不锈钢锅|卡式炉|砂锅|水槽|金属盆)/g;
const ISOLATED_NON_TABLETOP_ZONE_RE =
  /(煮面锅|煮面汤锅|沸水锅|灶台前|蒸汽面灶前|推门走出店外|走入青石板|走向雨巷深处)/;
const TABLETOP_SURFACE_MENTION_RE = /(面台|台面|桌面|桌前|柜台)/;

export function sanitizeShotTabletopPromptClutter(text: string): {
  cleaned: string;
  removedAny: boolean;
} {
  if (!text) return { cleaned: '', removedAny: false };
  const cleaned = text
    .replace(NEGATIVE_CLUTTER_PAREN_RE, '')
    .replace(NEGATIVE_CLUTTER_CLAUSE_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return {
    cleaned,
    removedAny: cleaned !== text.trim(),
  };
}

export function isRasterImageDataUrl(dataUrl?: string | null): boolean {
  if (!dataUrl || typeof dataUrl !== 'string') return false;
  return RASTER_DATA_URL_PREFIX_RE.test(dataUrl.trim());
}

export function isSvgPlaceholderDataUrl(dataUrl?: string | null): boolean {
  return !isRasterImageDataUrl(dataUrl);
}

export function inspectLockCardAnchorReadiness(
  lockCard: AssetLockCard
): LockCardAnchorReadiness {
  const svgCharacterTags: string[] = [];
  let rasterCharacterCount = 0;
  for (const ch of lockCard.characters) {
    if (isRasterImageDataUrl(ch.referenceImageDataUrl)) {
      rasterCharacterCount += 1;
    } else {
      svgCharacterTags.push(ch.tag);
    }
  }

  const svgSceneNames: string[] = [];
  let rasterSceneCount = 0;
  for (const sc of lockCard.scenes) {
    if (isRasterImageDataUrl(sc.referenceImageDataUrl)) {
      rasterSceneCount += 1;
    } else {
      svgSceneNames.push(sc.name);
    }
  }

  const props = lockCard.props ?? [];
  const svgPropNames: string[] = [];
  let rasterPropCount = 0;
  for (const pr of props) {
    if (isRasterImageDataUrl(pr.referenceImageDataUrl)) {
      rasterPropCount += 1;
    } else {
      svgPropNames.push(pr.name);
    }
  }

  const totalAssets =
    lockCard.characters.length + lockCard.scenes.length + props.length;
  const totalRasterLocked =
    rasterCharacterCount + rasterSceneCount + rasterPropCount;

  return {
    rasterCharacterCount,
    svgCharacterTags,
    rasterSceneCount,
    svgSceneNames,
    rasterPropCount,
    svgPropNames,
    totalAssets,
    totalRasterLocked,
    allVisualAnchorsLocked:
      svgCharacterTags.length === 0 && svgSceneNames.length === 0,
  };
}

export function computeEffectiveShotTrimWindow(
  shot: Pick<PipelineShot, 'durationSec' | 'trimStartSec' | 'trimEndSec'>,
  maxMediaDurationSec?: number
): {
  rawDurationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  trimmedDurationSec: number;
  isTrimmed: boolean;
} {
  const plannedSec = Math.max(1, Number(shot.durationSec) || 4);
  const explicitOut =
    typeof shot.trimEndSec === 'number' &&
    Number.isFinite(shot.trimEndSec) &&
    shot.trimEndSec > 0
      ? shot.trimEndSec
      : 0;
  const probedSec =
    typeof maxMediaDurationSec === 'number' &&
    Number.isFinite(maxMediaDurationSec) &&
    maxMediaDurationSec > 0
      ? maxMediaDurationSec
      : 0;
  const rawDurationSec = Number(
    Math.max(plannedSec, explicitOut, probedSec).toFixed(2)
  );
  const MIN_CLIP_SEC = Math.min(1.2, rawDurationSec);
  const rawIn =
    typeof shot.trimStartSec === 'number' && Number.isFinite(shot.trimStartSec)
      ? shot.trimStartSec
      : 0;
  const clampedIn = Number(
    Math.max(0, Math.min(rawDurationSec - MIN_CLIP_SEC, rawIn)).toFixed(2)
  );

  const rawOut = explicitOut > 0 ? explicitOut : plannedSec;
  const clampedOut = Number(
    Math.max(clampedIn + MIN_CLIP_SEC, Math.min(rawDurationSec, rawOut)).toFixed(
      2
    )
  );

  const trimmedDurationSec = Number((clampedOut - clampedIn).toFixed(2));
  const isTrimmed =
    clampedIn > 0.04 || Math.abs(plannedSec - clampedOut) > 0.04;

  return {
    rawDurationSec,
    trimStartSec: clampedIn,
    trimEndSec: clampedOut,
    trimmedDurationSec: Math.max(0.5, trimmedDurationSec),
    isTrimmed,
  };
}

function countSpokenChars(text: string): number {
  return text.replace(/[\s，。！？、；：“”‘’「」『』（）()…—,.!?;:'"-]/g, '')
    .length;
}

function splitLongDialogueIntoTwoClauses(dialogue: string): [string, string] | null {
  const clean = dialogue.trim();
  if (countSpokenChars(clean) <= 22) return null;

  // Split near midpoint along sentence/clause punctuation
  const parts = clean
    .split(/(?<=[。！？!?；;，,])/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  const totalLen = clean.length;
  let acc = '';
  let splitIdx = 0;
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc += parts[i];
    splitIdx = i + 1;
    if (acc.length >= totalLen * 0.42) {
      break;
    }
  }

  const first = parts.slice(0, splitIdx).join('').replace(/[，,；;]$/, '。');
  const second = parts.slice(splitIdx).join('').trim();
  if (countSpokenChars(first) < 4 || countSpokenChars(second) < 4) {
    return null;
  }
  return [first, second];
}

function alternateShotSize(size: string): { shotSize: string; focalLength: string } {
  const trimmed = size.trim();
  if (trimmed === '全景' || trimmed.includes('远景')) {
    return { shotSize: '中景', focalLength: '35mm' };
  }
  if (trimmed === '中景') {
    return { shotSize: '近景', focalLength: '50mm' };
  }
  if (trimmed === '近景') {
    return { shotSize: '面部特写', focalLength: '85mm' };
  }
  return { shotSize: '近景', focalLength: '50mm' };
}

/**
 * Enforces hard short-drama guardrails on any storyboard draft list (LLM or manual):
 * 1) Hard <=10s single-shot duration cap + automatic splitting of long multi-sentence shots (eliminates 20s wax-statue freezes)
 * 2) Speak/listen co-star isolation on close-ups & max-2 co-stars on dialogue shots (eliminates mid-shot mouth swaps)
 * 3) Static camera lock on spoken dialogue shots
 * 4) Automatic alternation when 3 consecutive shots share identical shotSize
 * 5) Outdoor scene indoor-counter sanitizer & 3-second opening hook tightening
 */
export function enforceShortDramaShotGuardrails<T extends ShotGuardrailDraft>(
  drafts: T[],
  lockCard: AssetLockCard,
  options?: { allowSplit?: boolean }
): { shots: T[]; appliedFixes: string[] } {
  const allowSplit = options?.allowSplit ?? true;
  const fixes = new Set<string>();
  const expanded: T[] = [];

  const allPropTokens = (lockCard.props ?? []).flatMap((p) =>
    [p.name.trim(), ...(p.aliases ?? []).map((a) => a.trim())].filter(
      (t) => t.length >= 2
    )
  );

  for (let idx = 0; idx < drafts.length; idx += 1) {
    const item = {
      ...drafts[idx],
      characterIds: [...(drafts[idx].characterIds ?? [])],
      ...(Array.isArray(drafts[idx].propIds)
        ? { propIds: [...drafts[idx].propIds!] }
        : {}),
    };

    const sanBlocking = sanitizeShotTabletopPromptClutter(item.blocking);
    const sanAction = sanitizeShotTabletopPromptClutter(item.actionDescription);
    if (sanBlocking.removedAny || sanAction.removedAny) {
      item.blocking = sanBlocking.cleaned;
      item.actionDescription = sanAction.cleaned;
      fixes.add('已净化站位/动作中的反向触发杂物否定词，改由正向净空台面守恒接管');
    }

    if (
      item.propIds === undefined &&
      (lockCard.props ?? []).length > 0 &&
      ISOLATED_NON_TABLETOP_ZONE_RE.test(
        `${item.blocking} ${item.actionDescription}`
      ) &&
      !TABLETOP_SURFACE_MENTION_RE.test(
        `${item.blocking} ${item.actionDescription}`
      )
    ) {
      const combinedText = `${item.blocking} ${item.actionDescription} ${item.dialogue}`;
      const mentionsAnyProp = allPropTokens.some((tok) =>
        combinedText.includes(tok)
      );
      if (!mentionsAnyProp) {
        item.propIds = [];
        fixes.add('煮面灶/户外等非台面独立局部镜头已自动设为无台面道具净空区');
      }
    }

    const scene = lockCard.scenes.find((s) => s.id === item.sceneId);
    if (scene && OUTDOOR_SCENE_RE.test(scene.name)) {
      if (INDOOR_FURNITURE_HALLUCINATION_RE.test(item.blocking)) {
        item.blocking = item.blocking
          .replace(INDOOR_FURNITURE_HALLUCINATION_RE, '街巷空旷地面')
          .trim();
        fixes.add('清理了室外场景站位中误混入的室内柜台描述');
      }
    }

    const cleanDialogue = (item.dialogue ?? '').trim();
    const delivery = item.deliveryMode ?? 'spoken';

    // Speak/Listen Co-Star Isolation
    if (cleanDialogue && item.speakerCharacterId) {
      if (
        (item.shotSize.includes('特写') || item.shotSize === '面部特写') &&
        item.characterIds.length > 1
      ) {
        item.characterIds = [item.speakerCharacterId];
        fixes.add('特写台词镜已自动隔离为单人入镜以防抢口型串音');
      } else if (item.characterIds.length > 2) {
        const others = item.characterIds.filter(
          (id) => id !== item.speakerCharacterId
        );
        item.characterIds = [item.speakerCharacterId, others[0]];
        fixes.add('多人对话单镜已收敛至最多双人同框（说话人+主听者）');
      }
    }

    // Spoken Dialogue Camera Lock
    if (
      cleanDialogue &&
      delivery === 'spoken' &&
      !item.cameraMovement.includes('固定') &&
      !item.cameraMovement.includes('手持')
    ) {
      item.cameraMovement = '固定镜头';
      fixes.add('开口对白镜头已自动锁定为固定镜头防口型崩坏');
    }

    // Auto-split overly long (>12s or >22 spoken chars) dialogue shots when allowed
    const splitPair =
      allowSplit && cleanDialogue && (item.durationSec > 10 || countSpokenChars(cleanDialogue) > 22)
        ? splitLongDialogueIntoTwoClauses(cleanDialogue)
        : null;

    if (splitPair) {
      const [partA, partB] = splitPair;
      const durA = Math.max(
        4,
        Math.min(8, Math.ceil(countSpokenChars(partA) / 3.4) + 1)
      );
      const durB = Math.max(
        4,
        Math.min(8, Math.ceil(countSpokenChars(partB) / 3.4) + 1)
      );
      const alt = alternateShotSize(item.shotSize);
      const secondCharIds =
        alt.shotSize.includes('特写') && item.speakerCharacterId
          ? [item.speakerCharacterId]
          : [...item.characterIds];

      expanded.push({
        ...item,
        dialogue: partA,
        durationSec: durA,
        trimStartSec: undefined,
        trimEndSec: undefined,
      });
      expanded.push({
        ...item,
        characterIds: secondCharIds,
        shotSize: alt.shotSize,
        focalLength: alt.focalLength,
        dialogue: partB,
        durationSec: durB,
        trimStartSec: undefined,
        trimEndSec: undefined,
      });
      fixes.add('超长台词镜已按短剧节奏拆分为 2 个 4–8s 紧凑景别递进单镜');
      continue;
    }

    // Clamp single-shot duration strictly to [3s, 10s]
    const minSpeechSec = cleanDialogue
      ? Math.min(9, Math.max(4, Math.ceil(countSpokenChars(cleanDialogue) / 3.5) + 1))
      : 3;
    const rawDur = Number(item.durationSec) || 4;
    if (rawDur > 10) {
      item.durationSec = Math.max(minSpeechSec, 10);
      fixes.add('超 10 秒长镜头已自动收敛至 ≤10 秒黄金单镜上限，杜绝尾帧僵立');
    } else {
      item.durationSec = Math.max(minSpeechSec, Math.min(10, Number(rawDur.toFixed(1))));
    }

    expanded.push(item);
  }

  // Opening 3s hook check on Shot #1
  if (expanded.length > 0) {
    const first = expanded[0];
    if (
      !first.dialogue.trim() &&
      first.durationSec > 4 &&
      (first.shotSize === '全景' || first.shotSize.includes('远景'))
    ) {
      first.durationSec = 4;
      fixes.add('开场无台词全景已收紧至 4.0s 以强化前 3 秒叙事节奏');
    }
  }

  // Break consecutive 3 shots with identical shotSize
  for (let i = 0; i <= expanded.length - 3; i += 1) {
    const a = expanded[i];
    const b = expanded[i + 1];
    const c = expanded[i + 2];
    if (
      a.shotSize.trim() &&
      a.shotSize.trim() === b.shotSize.trim() &&
      b.shotSize.trim() === c.shotSize.trim()
    ) {
      const nextAlt = alternateShotSize(b.shotSize);
      b.shotSize = nextAlt.shotSize;
      b.focalLength = nextAlt.focalLength;
      if (
        b.shotSize.includes('特写') &&
        b.speakerCharacterId &&
        b.characterIds.length > 1
      ) {
        b.characterIds = [b.speakerCharacterId];
      }
      fixes.add('连续 3 镜同景别段落已自动插入景别落差');
    }
  }

  return {
    shots: expanded,
    appliedFixes: Array.from(fixes),
  };
}
