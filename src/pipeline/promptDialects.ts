import type {
  AssetLockCard,
  CharacterAsset,
  DialectPromptBundle,
  DialogueDeliveryMode,
  MaterialSegmentGroup,
  PipelineShot,
  PromptDialectId,
  PropAsset,
  ReferenceBindingSlot,
  SceneAsset,
} from './types.ts';

export const PROMPT_DIALECT_LABELS: Record<
  PromptDialectId,
  { shortLabel: string; fullLabel: string; targetModels: string }
> = {
  'universal-7layer': {
    shortLabel: '写法 A · 通用七层',
    fullLabel: '写法 A：通用七层分块（可灵 / 即梦 / 通用视频模型）',
    targetModels: '可灵 Kling / 即梦 / Runway / 通用图生视频',
  },
  'seedance-2.5': {
    shortLabel: '写法 B · Seedance 2.5',
    fullLabel: '写法 B：Seedance 2.5 完整连续性框架（含首尾帧交接）',
    targetModels: '豆包 Seedance 2.5 多镜连续长段落',
  },
  'seedance-2.5-short': {
    shortLabel: '写法 B · 短写法',
    fullLabel: '写法 B 短写法：Seedance 2.5 精简段落（120–320 字）',
    targetModels: 'Seedance 2.5 简单单拍 / 快速试卡',
  },
  'h3-official': {
    shortLabel: '写法 C · H3 官方英文',
    fullLabel: '写法 C：H3 官方 <Subject> 锚点 + <d>[Chinese]</d> 原声锁',
    targetModels: 'RunningHub H3 / Vidu / 多主体参考视频模型',
  },
};

/**
 * Strips negative visual defect descriptions that cause reverse-trigger artifacts
 * (verified on H3 benchmark: mentioning "不要油光/塑料感/过曝" triggers glossy/plastic skin on head turns)
 * and rewrites them into positive physical invariance locks while preserving functional exclusions
 * ("不要字幕和画面文字", "不要背景音乐").
 */
export function rewriteNegativeToPositiveKeep(rawNegativeLock: string): {
  functionalExclusions: string[];
  positiveVisualKeep: string;
  rewrittenAnyVisualNegatives: boolean;
} {
  const clauses = rawNegativeLock
    .split(/[，,；;。.\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const functionalExclusions: string[] = [];
  let rewrittenAnyVisualNegatives = false;

  const VISUAL_DEFECT_PATTERN =
    /(过曝|塑料|蜡像|油光|反光|高光|手指|崩坏|畸形|变形|模糊|扭曲|假脸|僵硬|平光)/;
  const SUBTITLE_TEXT_PATTERN = /(字幕|文字|水印|logo|台标)/i;
  const BGM_PATTERN = /(背景音乐|配乐|bgm)/i;

  for (const clause of clauses) {
    if (SUBTITLE_TEXT_PATTERN.test(clause)) {
      if (!functionalExclusions.includes('不要字幕和画面文字')) {
        functionalExclusions.push('不要字幕和画面文字');
      }
    } else if (BGM_PATTERN.test(clause)) {
      if (!functionalExclusions.includes('不要背景音乐')) {
        functionalExclusions.push('不要背景音乐');
      }
    } else if (VISUAL_DEFECT_PATTERN.test(clause)) {
      rewrittenAnyVisualNegatives = true;
    } else if (/^(不要|禁止|不生成|无)/.test(clause)) {
      functionalExclusions.push(clause);
    }
  }

  if (!functionalExclusions.includes('不要字幕和画面文字')) {
    functionalExclusions.push('不要字幕和画面文字');
  }
  if (!functionalExclusions.includes('不要背景音乐')) {
    functionalExclusions.push('不要背景音乐');
  }

  const positiveVisualKeep =
    '真人肤色稳定，毛孔与皮肤质感每一帧一致，柔和漫射光曝光恒定，手部与肢体动作自然连贯';

  return {
    functionalExclusions,
    positiveVisualKeep,
    rewrittenAnyVisualNegatives,
  };
}

const REVERSE_TRIGGER_NEG_PREFIX_RE =
  /(严禁|不要|绝无|禁止|切勿|不得|不可|无任何|此时无|不放|不摆)/;
const REVERSE_TRIGGER_CLUTTER_NOUN_RE =
  /(筷筒|调料|醋瓶|酱油|碗碟|多余|不锈钢|砂锅|卡式炉|炉架|托盘|水槽|杂物|锅具|瓶罐|面碗|茶杯|酒瓶|餐具)/;

/**
 * Detects whether an asset lock string (SceneAsset.surfaceLock or PropAsset.materialAndScale)
 * contains negative clutter noun lists ("严禁摆放筷筒/醋瓶", "绝无不锈钢锅") that cause
 * diffusion video cross-attention ("pink elephant" effect) to spawn those exact items on tabletops.
 */
export function hasReverseTriggerNegativeClutter(raw?: string | null): boolean {
  if (!raw || !raw.trim()) return false;
  return (
    REVERSE_TRIGGER_NEG_PREFIX_RE.test(raw) &&
    REVERSE_TRIGGER_CLUTTER_NOUN_RE.test(raw)
  );
}

/**
 * Strips reverse-trigger negative clutter clauses and parenthetical exclusions from
 * SceneAsset.surfaceLock and PropAsset.materialAndScale across ALL prompt dialects
 * (including h3-official `subject_definitions`), preserving only affirmative physical/material locks.
 */
export function sanitizeAffirmativeAssetLockText(raw?: string | null): string {
  if (!raw) return '';
  let out = raw.trim();
  if (!out) return '';

  // 1. Remove parenthetical negative clutter notes e.g. （绝无不锈钢锅、砂锅、炉架或托盘） / （台面此时无任何面碗）
  out = out.replace(
    /[（(][^（）()]*(?:严禁|不要|绝无|禁止|切勿|不得|不可|无任何|此时无|不放|不摆)[^（）()]*[）)]/g,
    ''
  );

  // 2. Remove clause-level negative clutter enumerations e.g. ：除当前镜头...外，严禁在台面摆放筷筒...
  out = out.replace(
    /[：:；;，,]?\s*(?:除当前镜头[^。；;）)]*[，,]\s*)?(?:严禁|不要|绝无|禁止|切勿|不得|不可|无任何|台面此时无|此时无|无)[^。；;）)]*/g,
    ''
  );

  out = out
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,；;：:\s]+|[，,；;：:\s]+$/g, '')
    .trim();

  return out;
}

/**
 * Isolates the active character's spatial zone from `scene.axisLock` and prevents
 * opposite-side kitchen/stove pot keywords from bleeding into customer-side reverse-angle close-ups.
 */
export function deriveSceneContextForCharacters(
  scene: SceneAsset | null,
  activeCharacters: CharacterAsset[],
  allCharacters: CharacterAsset[]
): {
  effectiveAxisLock: string;
  effectiveLightingLock: string;
} {
  if (!scene) {
    return {
      effectiveAxisLock: '',
      effectiveLightingLock: '主光方向与色温全段恒定',
    };
  }
  const rawAxis = scene.axisLock.trim();
  let effectiveLightingLock = scene.lightingLock.trim();

  if (activeCharacters.length !== 1 || allCharacters.length < 2) {
    return {
      effectiveAxisLock: rawAxis,
      effectiveLightingLock,
    };
  }

  const soloChar = activeCharacters[0];
  const otherChars = allCharacters.filter((c) => c.id !== soloChar.id);
  const soloTokens = [soloChar.tag, ...soloChar.aliases].filter(
    (t) => t && t.trim().length >= 1
  );
  const otherTokens = otherChars.flatMap((c) =>
    [c.tag, ...c.aliases].filter((t) => t && t.trim().length >= 1)
  );

  const axisClauses = rawAxis
    .split(/[，,；;。]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let droppedOtherKitchenSide = false;
  const keptClauses = axisClauses.filter((clause) => {
    const mentionsSolo = soloTokens.some((tok) => clause.includes(tok));
    const mentionsOther = otherTokens.some((tok) => clause.includes(tok));
    if (mentionsOther && !mentionsSolo) {
      if (/(台内|灶|厨|锅)/.test(clause)) {
        droppedOtherKitchenSide = true;
      }
      return false;
    }
    return true;
  });

  const soloClauseText = keptClauses.join('，');
  if (
    droppedOtherKitchenSide ||
    (/(木凳|台外|门侧|客侧)/.test(soloClauseText) &&
      !/(台内|灶|煮面|锅)/.test(soloClauseText))
  ) {
    effectiveLightingLock = effectiveLightingLock
      .replace(/(?:与|及|、|和)?蒸汽锅口/g, '')
      .replace(/(?:与|及|、|和)?煮面锅口?/g, '')
      .trim();
  }

  return {
    effectiveAxisLock: keptClauses.join('，') || rawAxis,
    effectiveLightingLock: effectiveLightingLock || scene.lightingLock.trim(),
  };
}

function toPictureIndex(slotLabel: string, fallbackIdx: number): number {
  const m = /(\d+)/.exec(slotLabel);
  return m ? Number(m[1]) : fallbackIdx + 1;
}

function toChineseSlotLabel(slotLabel: string, fallbackIdx: number): string {
  return `@图片${toPictureIndex(slotLabel, fallbackIdx)}`;
}

function translateShotSizeToEn(shotSize: string): string {
  if (shotSize.includes('大远景')) return 'Extreme wide shot';
  if (shotSize.includes('全景')) return 'Wide full shot';
  if (shotSize.includes('中景')) return 'Medium shot';
  if (shotSize.includes('面部特写') || shotSize.includes('大特写')) {
    return 'Extreme close-up on face';
  }
  if (shotSize.includes('局部特写') || shotSize.includes('特写')) {
    return 'Close-up detail shot';
  }
  if (shotSize.includes('近景')) return 'Medium close-up';
  return 'Medium shot';
}

function translateAngleToEn(angle: string): string {
  if (angle.includes('过肩')) return 'over-the-shoulder angle';
  if (angle.includes('仰')) return 'subtle low-angle';
  if (angle.includes('俯')) return 'subtle high-angle';
  if (angle.includes('侧')) return 'side profile angle at eye level';
  return 'eye-level angle';
}

function translateMovementToEn(movement: string): string {
  if (movement.includes('固定')) return 'locked-off static camera';
  if (movement.includes('手持')) return 'subtle handheld breathing camera';
  if (movement.includes('推')) return 'slow dolly-in push';
  if (movement.includes('拉')) return 'slow pull-back dolly';
  if (movement.includes('摇')) return 'smooth horizontal pan';
  return 'locked-off static camera';
}

export interface SegmentShotCompileInput {
  shot: PipelineShot;
  normalizedBlocking: string;
  normalizedAction: string;
  activeCharacters: CharacterAsset[];
  speaker: CharacterAsset | null;
  silentCoStars: CharacterAsset[];
  activeProps: PropAsset[];
  scene: SceneAsset | null;
}

function formatTimeRangeSec(startSec: number, endSec: number): string {
  const fmt = (n: number) =>
    Number.isInteger(Number(n.toFixed(1)))
      ? String(Math.round(n))
      : n.toFixed(1);
  return `${fmt(startSec)}–${fmt(endSec)} 秒`;
}

function formatH3Timestamp(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )}.${String(ms).padStart(3, '0')}`;
}

function buildAudioClauseForShotChinese(
  item: SegmentShotCompileInput,
  prevSpeakerTag: string | null
): string {
  const cleanDialogue = item.shot.dialogue.trim();
  if (!cleanDialogue || !item.speaker) {
    return item.activeCharacters.length > 0
      ? `${item.activeCharacters.map((c) => c.tag).join('、')}嘴巴闭着，无对白`
      : '无人物开口对白';
  }
  const delivery: DialogueDeliveryMode = item.shot.deliveryMode ?? 'spoken';
  const style = item.speaker.voiceConfig.stylePrompt;
  const orderPrefix =
    prevSpeakerTag && prevSpeakerTag !== item.speaker.tag
      ? `${prevSpeakerTag}说完后，`
      : '';

  if (delivery === 'inner_monologue') {
    return `${orderPrefix}${item.speaker.tag}内心独白：「${cleanDialogue}」（${style}；画面人物嘴唇全程闭合不动，严禁张嘴念出声）`;
  }
  if (delivery === 'offscreen') {
    return `${orderPrefix}${item.speaker.tag}画外音：「${cleanDialogue}」（${style}；画面内无人张嘴说这句，入镜角色全程闭嘴）`;
  }
  if (item.silentCoStars.length > 0) {
    return `${orderPrefix}${item.speaker.tag}说：「${cleanDialogue}」（${style}）；同框的${item.silentCoStars
      .map((c) => c.tag)
      .join('、')}嘴巴闭着在旁倾听，不抢口型`;
  }
  return `${orderPrefix}${item.speaker.tag}说：「${cleanDialogue}」（${style}）`;
}

/**
 * Compiles all 4 model prompt dialect variants (写法 A, 写法 B 完整版, 写法 B 短写法, 写法 C H3 官方英文)
 * for either a single shot or a merged 5–15s multi-shot material segment.
 */
export function compileDialectPromptsForSegment(params: {
  segmentIndex: number;
  items: SegmentShotCompileInput[];
  referenceSlots: ReferenceBindingSlot[];
  lockCard: AssetLockCard;
  prevShotHint?: string;
  nextShotHint?: string;
}): DialectPromptBundle {
  const {
    segmentIndex,
    items,
    referenceSlots,
    lockCard,
    prevShotHint,
    nextShotHint,
  } = params;

  const totalDurationSec = Number(
    items.reduce((acc, it) => acc + it.shot.durationSec, 0).toFixed(1)
  );
  const primaryScene = items[0]?.scene ?? null;
  const keepInfo = rewriteNegativeToPositiveKeep(lockCard.negativeGuardLock);

  const uniqueChars = Array.from(
    new Map(
      items.flatMap((it) => it.activeCharacters).map((c) => [c.id, c])
    ).values()
  );
  const uniqueProps = Array.from(
    new Map(items.flatMap((it) => it.activeProps).map((p) => [p.id, p])).values()
  );

  // 1. Reference Mapping Lines (@图片1 .. @图片K)
  const cnRefLines = referenceSlots.map((slot, idx) => {
    const picLabel = toChineseSlotLabel(slot.slotLabel, idx);
    if (slot.assetType === 'character') {
      const ch = lockCard.characters.find((c) => c.id === slot.assetId);
      return `${picLabel} 是「${ch?.tag ?? slot.assetId}」角色身份板（只用上部头像锁面部五官与发型，下部三视图锁身材比例与「${
        ch?.wardrobeLock ?? '锁定服装'
      }」，白底分栏排版绝不进入画面）`;
    }
    if (slot.assetType === 'scene') {
      const sc = lockCard.scenes.find((s) => s.id === slot.assetId);
      const cleanScSurface = sanitizeAffirmativeAssetLockText(sc?.surfaceLock);
      const surfaceNote = cleanScSurface
        ? `；固定台面陈设：${cleanScSurface}`
        : '';
      return `${picLabel} 是「${sc?.name ?? slot.assetId}」唯一场景参考图（只用空间布局、陈设与主光方向${surfaceNote}，忽略参考图内原有杂物人物）`;
    }
    const pr = (lockCard.props ?? []).find((p) => p.id === slot.assetId);
    const cleanPrSpec = sanitizeAffirmativeAssetLockText(pr?.materialAndScale);
    return `${picLabel} 是关键道具「${pr?.name ?? slot.assetId}」参考图（锁定形状材质与尺寸：${
      cleanPrSpec || '恒定比例'
    }，忽略白底）`;
  });

  const sceneCtx = deriveSceneContextForCharacters(
    primaryScene,
    uniqueChars,
    lockCard.characters
  );
  const cleanPrimarySurfaceLock = sanitizeAffirmativeAssetLockText(
    primaryScene?.surfaceLock
  );

  // 2. Shared Style, Blocking & Keep Clauses
  const styleBlock = `${lockCard.globalStyleLock.trim()}。${
    primaryScene
      ? `${primaryScene.name}，${sceneCtx.effectiveLightingLock}。`
      : '主光方向与色温全段恒定。'
  }`;

  const propClause =
    uniqueProps.length > 0
      ? `关键道具：${uniqueProps
          .map((p) => {
            const owner = lockCard.characters.find(
              (c) => c.id === p.defaultOwnerId
            )?.tag;
            const cleanSpec = sanitizeAffirmativeAssetLockText(
              p.materialAndScale
            );
            return `${p.name}（${cleanSpec || '尺寸恒定'}${
              owner ? `，归属${owner}` : ''
            }，不忽大忽小、不无故换手）`;
          })
          .join('；')}。`
      : '';

  const surfaceLockClause = cleanPrimarySurfaceLock
    ? `台面与陈设守恒：${cleanPrimarySurfaceLock}。`
    : uniqueProps.length > 0
      ? `台面与陈设守恒：平整空旷的桌面/台面上仅保留在场锁定道具（${uniqueProps.map((p) => p.name).join('、')}）原貌。`
      : '';

  const blockingSummary = `${
    sceneCtx.effectiveAxisLock ? `${sceneCtx.effectiveAxisLock}。` : ''
  }${surfaceLockClause}${items
    .map((it) => it.normalizedBlocking.trim())
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .join('；')}。${propClause}`;

  // 3. Per-Shot Timeline Windows (0–X 秒 / 切 + 景别)
  let cursor = 0;
  const universalVisualSlices: string[] = [];
  const universalAudioSlices: string[] = [];
  const seedanceShotBlocks: string[] = [];
  const seedanceShortSlices: string[] = [];

  let prevSpeakerTag: string | null = null;
  items.forEach((item, idx) => {
    const start = cursor;
    const end = Number((cursor + item.shot.durationSec).toFixed(1));
    cursor = end;

    const cutPrefix = idx === 0 ? '' : `切${item.shot.shotSize}，`;
    const firstSpec =
      idx === 0
        ? `${item.shot.shotSize}，${item.shot.cameraAngle}，${item.shot.cameraMovement}，${item.shot.focalLength}`
        : `${cutPrefix}${item.shot.cameraAngle}，${item.shot.cameraMovement}，${item.shot.focalLength}`;

    const closedMouthVisualNote =
      (item.shot.deliveryMode === 'inner_monologue' ||
        item.shot.deliveryMode === 'offscreen' ||
        !item.shot.dialogue.trim()) &&
      item.activeCharacters.length > 0
        ? '，入镜人物嘴巴保持闭合'
        : item.silentCoStars.length > 0
          ? `，${item.silentCoStars.map((c) => c.tag).join('、')}嘴巴闭着倾听`
          : '';

    universalVisualSlices.push(
      `${formatTimeRangeSec(start, end)}：${firstSpec}。${
        item.normalizedAction.trim() || '神情克制自然'
      }${closedMouthVisualNote}。`
    );

    const audioClause = buildAudioClauseForShotChinese(item, prevSpeakerTag);
    universalAudioSlices.push(audioClause);

    const inlineShortAudio = item.shot.dialogue.trim() && item.speaker
      ? `，${audioClause}`
      : '';
    seedanceShortSlices.push(
      `${formatTimeRangeSec(start, end)}：${
        idx === 0 ? item.shot.shotSize : `切${item.shot.shotSize}`
      }，${item.shot.cameraAngle}，${item.shot.cameraMovement}，${
        item.normalizedAction.trim() || '自然呼吸'
      }${closedMouthVisualNote}${inlineShortAudio}。`
    );

    seedanceShotBlocks.push(
      `镜头${idx + 1}（${start.toFixed(2)}—${end.toFixed(2)}秒）：【${
        idx === 0 ? item.shot.shotSize : `切${item.shot.shotSize}`
      }／${item.shot.cameraMovement}】${item.shot.focalLength} 镜头，${
        item.shot.cameraAngle
      }，焦点锁定${
        item.speaker?.tag ?? item.activeCharacters[0]?.tag ?? '画面主体'
      }眼部与手部动作；${item.normalizedBlocking.trim()}；${
        item.normalizedAction.trim() || '微表情克制自然'
      }${closedMouthVisualNote}。声音调度：${audioClause}。`
    );

    if (item.shot.dialogue.trim() && item.speaker) {
      prevSpeakerTag = item.speaker.tag;
    }
  });

  const charOnlyClause =
    uniqueChars.length > 0
      ? `画面里只有${uniqueChars.map((c) => c.tag).join('、')}，同一角色不要复制成多人；`
      : '';
  const wardrobeKeepClause =
    uniqueChars.length > 0
      ? `服装锁定（${uniqueChars
          .map((c) => `${c.tag}：${c.wardrobeLock}`)
          .join('；')}）；`
      : '';
  const keepBlock = `${charOnlyClause}${wardrobeKeepClause}${
    keepInfo.positiveVisualKeep
  }；${keepInfo.functionalExclusions.join('，')}。`;

  // === Dialect A: 通用七层分块 (universal-7layer) ===
  const universal7Layer = [
    `【素材段落 ${segmentIndex}】${totalDurationSec} 秒（含镜号 ${items
      .map((it) => `#${String(it.shot.shotNumber).padStart(2, '0')}`)
      .join('、')}）`,
    cnRefLines.length > 0 ? `【参考】${cnRefLines.join('；')}。` : '',
    `【风格】${styleBlock}`,
    `【站位】${blockingSummary}`,
    `【画面】${universalVisualSlices.join(' ')}`,
    `【声音】${universalAudioSlices.join('；')}。`,
    `【保持】${keepBlock}`,
  ]
    .filter(Boolean)
    .join('\n');

  // === Dialect B1: Seedance 2.5 完整连续性框架 (seedance-2.5) ===
  const voiceRoster =
    uniqueChars.length > 0
      ? uniqueChars
          .map((c) => `${c.tag}（${c.voiceConfig.stylePrompt}）`)
          .join('；')
      : '仅自然现场环境音';
  const focalSet = Array.from(
    new Set(items.map((it) => it.shot.focalLength))
  ).join(' / ');
  const purposeText = items
    .map(
      (it) =>
        `${it.normalizedAction.trim()}${
          it.shot.dialogue.trim() ? `（“${it.shot.dialogue.trim()}”）` : ''
        }`
    )
    .join(' → ')
    .slice(0, 96);

  const openingBridge =
    prevShotHint ??
    `首帧直接落入「${primaryScene?.name ?? '本场空间'}」锁定轴线站位：${
      items[0]?.normalizedBlocking.trim() || '主体就位'
    }，光线与色温自第 0.00 秒即稳定锁定。`;
  const endingHandoff =
    nextShotHint ??
    `结束帧停在${
      items[items.length - 1]?.normalizedAction.trim() || '动作落定余韵'
    }，人物朝向与轴线保持不变，供下一段顺接切入。`;

  const seedanceFull = [
    `【段落目的】${purposeText || '推进本场人物关系与戏剧动作'}`,
    `【目标模型】Seedance 2.5 ｜ 【总时长】${totalDurationSec}秒 ｜ 【画幅】${lockCard.aspectRatio} ｜ 【目标分辨率】1080p 24fps`,
    `【全局风格与技术参数】`,
    `- 视觉引擎与美学：${lockCard.globalStyleLock.trim()}${
      uniqueChars.length > 0 ? `；${keepInfo.positiveVisualKeep}` : ''
    }`,
    `- 画质与摄影：${lockCard.aspectRatio} 电影构图，24fps，焦段组 ${focalSet}，有开口台词镜头严格固定机位`,
    `- 光影与环境：${
      primaryScene
        ? `${primaryScene.name}，${sceneCtx.effectiveLightingLock}`
        : '统一自然主光与柔和漫射补光'
    }`,
    `- 音频与字幕：角色音色锁定（${voiceRoster}）；${keepInfo.functionalExclusions.join('，')}`,
    `- 连续性与物理逻辑：${blockingSummary}${charOnlyClause}${wardrobeKeepClause}`,
    cnRefLines.length > 0 ? `【参考素材】${cnRefLines.join('；')}。` : '',
    `【开场承接】${openingBridge}`,
    `【分镜头描述】\n${seedanceShotBlocks.join('\n')}`,
    `【结束帧交接】${endingHandoff}`,
  ]
    .filter(Boolean)
    .join('\n');

  // === Dialect B2: Seedance 2.5 短写法 (seedance-2.5-short, ~120-320 chars) ===
  const shortRefSummary = referenceSlots
    .map((slot, idx) => {
      const picLabel = toChineseSlotLabel(slot.slotLabel, idx);
      if (slot.assetType === 'character') {
        const ch = lockCard.characters.find((c) => c.id === slot.assetId);
        return `${picLabel} 锁定${ch?.tag ?? slot.assetId}长相与${
          ch?.wardrobeLock ?? '服装'
        }`;
      }
      if (slot.assetType === 'scene') {
        const sc = lockCard.scenes.find((s) => s.id === slot.assetId);
        return `${picLabel} 锁定${sc?.name ?? slot.assetId}空间与主光`;
      }
      const pr = (lockCard.props ?? []).find((p) => p.id === slot.assetId);
      return `${picLabel} 锁定道具${pr?.name ?? slot.assetId}`;
    })
    .join('；');

  const seedanceShort = [
    `【风格】${lockCard.globalStyleLock.trim()}，${
      primaryScene ? sceneCtx.effectiveLightingLock : '自然漫射光'
    }。`,
    shortRefSummary ? `【参考】${shortRefSummary}。` : '',
    `${totalDurationSec} 秒，${items.length} 个镜头。${seedanceShortSlices.join(' ')}`,
    `【排除】不生成任何可读文字与字幕，不生成背景音乐。`,
  ]
    .filter(Boolean)
    .join('\n');

  // === Dialect C: H3 官方结构化英文版 (h3-official) ===
  // Build <Subject N> <-> <Picture N> map
  const assetIdToSubjectTag = new Map<string, { subjectIdx: number; tag: string }>();
  const subjectDefLines: string[] = [];
  const retentionLines: string[] = [];

  referenceSlots.forEach((slot, idx) => {
    const picNum = toPictureIndex(slot.slotLabel, idx);
    const subjTag = `<Subject ${picNum}>`;
    const picTag = `<Picture ${picNum}>`;
    assetIdToSubjectTag.set(slot.assetId, {
      subjectIdx: picNum,
      tag: subjTag,
    });

    if (slot.assetType === 'character') {
      const ch = lockCard.characters.find((c) => c.id === slot.assetId);
      subjectDefLines.push(
        `${subjTag} is character "${ch?.tag ?? slot.assetId}" defined by ${picTag} (${
          ch?.appearanceNote ?? 'locked appearance'
        }). Preserve exact face identity, hairstyle, age, skin pores, and locked wardrobe (${
          ch?.wardrobeLock ?? 'locked costume'
        }). The plain studio portrait backdrop in ${picTag} is reference-only and never appears in the scene.`
      );
      retentionLines.push(
        `${picTag} -> ${subjTag}: fully_preserved (face identity, hairstyle, body proportions, wardrobe)`
      );
    } else if (slot.assetType === 'scene') {
      const sc = lockCard.scenes.find((s) => s.id === slot.assetId);
      const scCtx = deriveSceneContextForCharacters(
        sc ?? null,
        uniqueChars,
        lockCard.characters
      );
      const cleanScSurface = sanitizeAffirmativeAssetLockText(sc?.surfaceLock);
      const surfaceEn = cleanScSurface
        ? `; fixed bare tabletop & set-dressing lock: ${cleanScSurface}`
        : '';
      subjectDefLines.push(
        `${subjTag} is the ONLY setting for this clip "${sc?.name ?? slot.assetId}" defined by ${picTag}: ${
          scCtx.effectiveAxisLock || 'locked camera axis'
        }; lighting lock: ${scCtx.effectiveLightingLock || 'constant key light'}${surfaceEn}. Never import indoor counters or furniture into outdoor streets.`
      );
      retentionLines.push(
        `${picTag} -> ${subjTag}: partially_preserved (spatial layout, architectural environment, bare fixed tabletop surface, key-light direction)`
      );
    } else {
      const pr = (lockCard.props ?? []).find((p) => p.id === slot.assetId);
      const cleanPrSpec = sanitizeAffirmativeAssetLockText(
        pr?.materialAndScale
      );
      subjectDefLines.push(
        `${subjTag} is the key prop "${pr?.name ?? slot.assetId}" defined by ${picTag}, with constant geometry, material texture, and physical scale (${
          cleanPrSpec || 'fixed scale'
        }) in every frame — keep this exact object shape invariant.`
      );
      retentionLines.push(
        `${picTag} -> ${subjTag}: fully_preserved (exact prop geometry, material texture, pattern, physical scale)`
      );
    }
  });

  const inferVoicePersonaEn = (ch: CharacterAsset): string => {
    const bio = `${ch.appearanceNote} ${ch.voiceConfig.stylePrompt} ${ch.voiceConfig.voiceId}`;
    const isFemale =
      /(女|姑娘|小姐|苏|Kore|Aoede|Zephyr|Leda)/i.test(bio) &&
      !/(男|老汉|伯|叔|爷|警官|刑警)/.test(ch.appearanceNote);
    const isElderly = /(6\d岁|7\d岁|老|银白|白发|沧桑|伯|爷)/.test(bio);
    if (isFemale) {
      return '26-year-old clear expressive Mandarin female voice';
    }
    if (isElderly) {
      return '62-year-old warm weathered elderly Mandarin male voice';
    }
    return '32-year-old steady low-baritone Mandarin male voice';
  };

  const escapeRegex = (raw: string): string =>
    raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const replaceNamesWithSubjects = (cnText: string): string => {
    let out = cnText;
    for (const ch of uniqueChars) {
      const mapped = assetIdToSubjectTag.get(ch.id);
      if (mapped && ch.tag) {
        out = out.split(ch.tag).join(`${mapped.tag} (${ch.tag})`);
      }
    }
    for (const pr of uniqueProps) {
      const mapped = assetIdToSubjectTag.get(pr.id);
      if (!mapped) continue;
      const tokens = Array.from(
        new Set(
          [pr.name.trim(), ...(pr.aliases ?? []).map((a) => a.trim())].filter(
            (t) => t.length >= 2
          )
        )
      ).sort((a, b) => b.length - a.length);
      if (tokens.length === 0) continue;
      const tokenRe = new RegExp(tokens.map(escapeRegex).join('|'), 'g');
      out = out.replace(tokenRe, (matched) => `${mapped.tag} (${matched})`);
      const collapseRe = new RegExp(
        `${escapeRegex(mapped.tag)} \\(([^)]+)\\)\\s*${escapeRegex(mapped.tag)} \\(([^)]+)\\)`,
        'g'
      );
      out = out.replace(collapseRe, `${mapped.tag} ($1$2)`);
    }
    return out;
  };

  let h3Cursor = 0;
  const h3ShotParagraphs = items.map((item, idx) => {
    const startTs = formatH3Timestamp(h3Cursor);
    h3Cursor = Number((h3Cursor + item.shot.durationSec).toFixed(3));

    const camEn = `${translateShotSizeToEn(item.shot.shotSize)}, ${translateAngleToEn(
      item.shot.cameraAngle
    )}, ${item.shot.focalLength} lens, ${translateMovementToEn(
      item.shot.cameraMovement
    )}`;

    const isSingleTake = items.length === 1;
    const timeLead = isSingleTake
      ? 'One continuous unbroken single-camera shot from 0.0s to the final frame (already framed in the target shot size on frame 1; STRICTLY ZERO mid-clip camera cuts, ZERO wide-to-closeup jumps, and ZERO tabletop insert cuts): '
      : idx === 0
        ? '[Shot 1] Single continuous unbroken camera take: '
        : `[Shot ${idx + 1}] At ${startTs}, Hard cut to `;
    const itemPropHoldClause =
      item.activeProps.length > 0
        ? `（台面/手中锁定在场道具：${item.activeProps
            .map((p) => {
              const mapped = assetIdToSubjectTag.get(p.id);
              return mapped ? `${mapped.tag} (${p.name})` : p.name;
            })
            .join('、')}）`
        : '';
    const blockingAndAction = `${replaceNamesWithSubjects(
      `${item.normalizedBlocking.trim()}；${item.normalizedAction.trim()}`
    )}${itemPropHoldClause}`;

    let dialogueEn =
      'Silent action/reaction beat: ALL appearing subjects keep their lips completely closed with natural breathing, zero spoken words.';
    const cleanText = item.shot.dialogue.trim();
    if (cleanText && item.speaker) {
      const spSubj = assetIdToSubjectTag.get(item.speaker.id);
      const spLabel = spSubj
        ? `${spSubj.tag} (${item.speaker.tag})`
        : item.speaker.tag;
      const voicePersonaEn = inferVoicePersonaEn(item.speaker);
      const delivery: DialogueDeliveryMode = item.shot.deliveryMode ?? 'spoken';

      if (delivery === 'inner_monologue') {
        dialogueEn = `Internal monologue voice-over by ${spLabel} (${voicePersonaEn}, ${item.speaker.voiceConfig.stylePrompt}), lips remain completely closed without mouth movement: <d>[Chinese] ${cleanText}</d>`;
      } else if (delivery === 'offscreen') {
        dialogueEn = `Off-screen voice-over by ${spLabel} (${voicePersonaEn}, ${item.speaker.voiceConfig.stylePrompt}), nobody on screen opens their mouth: <d>[Chinese] ${cleanText}</d>`;
      } else {
        const coStarSilence =
          item.silentCoStars.length > 0
            ? ` Strictly ONLY ${spLabel} moves their lips to speak; ${item.silentCoStars
                .map((c) => assetIdToSubjectTag.get(c.id)?.tag ?? c.tag)
                .join(', ')} keep their mouths strictly closed and listen attentively.`
            : ` Strictly ONLY ${spLabel} speaks on camera.`;
        dialogueEn = `${spLabel} begins speaking promptly within the first 0.5 seconds in ${voicePersonaEn} (${item.speaker.voiceConfig.stylePrompt}) with natural lip-sync: <d>[Chinese] ${cleanText}</d>${coStarSilence}`;
      }
    }

    return `${timeLead}${camEn}. ${blockingAndAction}. ${dialogueEn}`;
  });

  const sceneSubj = primaryScene
    ? assetIdToSubjectTag.get(primaryScene.id)?.tag ?? `"${primaryScene.name}"`
    : 'the locked interior/exterior set';
  const charSubjectsText =
    uniqueChars.length > 0
      ? uniqueChars
          .map((c) => assetIdToSubjectTag.get(c.id)?.tag ?? c.tag)
          .join(' and ')
      : 'the main subject';
  const propSubjectsList = uniqueProps.map((p) => {
    const mapped = assetIdToSubjectTag.get(p.id);
    return mapped ? `${mapped.tag} ("${p.name}")` : `"${p.name}"`;
  });
  const propSummaryClause =
    propSubjectsList.length > 0
      ? ` with locked props ${propSubjectsList.join(' and ')}`
      : '';
  const closeUpSceneContextClause =
    primaryScene && !assetIdToSubjectTag.has(primaryScene.id)
      ? ` Shallow depth-of-field background strictly preserves the exact same cozy narrow layout of "${primaryScene.name}" (${sceneCtx.effectiveAxisLock}) — NEVER morph the room into a large multi-table dining hall.`
      : '';
  const cleanSurfaceLockText = cleanPrimarySurfaceLock;
  const tabletopPermanenceEn =
    propSubjectsList.length > 0
      ? ` STRICT TABLETOP & OBJECT PERMANENCE: Every table, counter, or desk surface remains clean, bare, uncluttered solid material holding ONLY ${propSubjectsList.join(', ')} in their exact <Picture> geometry, material texture, pattern, and physical scale${
          cleanSurfaceLockText ? ` (${cleanSurfaceLockText})` : ''
        } — keep the exact same vessel/object shape and bare surface across every frame without substituting or adding any unscripted items.`
      : cleanSurfaceLockText
        ? ` STRICT TABLETOP & OBJECT PERMANENCE: ${cleanSurfaceLockText} — every table or counter surface stays completely bare, smooth, and uncluttered across every frame with zero unscripted items.`
        : ` STRICT TABLETOP & OBJECT PERMANENCE: Keep fixed furniture and tabletop surfaces bare, clean, and invariant across shots with zero unscripted items.`;

  const h3Official = [
    `subject_definitions:`,
    subjectDefLines.length > 0
      ? subjectDefLines.join('\n')
      : '<Subject 1> is the primary subject in frame with consistent wardrobe and facial identity.',
    '',
    `summary:`,
    `[reference generation] In ${sceneSubj}${propSummaryClause} (${totalDurationSec}s, ${lockCard.aspectRatio}), ${charSubjectsText} perform a focused ${items.length === 1 ? 'single continuous unbroken take' : `${items.length}-shot dramatic beat`}: ${purposeText || 'locked continuity performance'}.`,
    '',
    `retention_analysis:`,
    retentionLines.length > 0
      ? retentionLines.join('\n')
      : '<Picture 1> -> <Subject 1>: fully_preserved (identity and wardrobe)',
    '',
    `detailed_description:`,
    `Live-action 35mm Chinese cinema look (${lockCard.globalStyleLock.trim()}). Lighting stays constant across the entire clip (${
      sceneCtx.effectiveLightingLock || 'soft natural directional key light'
    }).${closeUpSceneContextClause} Every human subject keeps a stable neutral complexion, fine natural pores, bare natural hands (no unscripted gloves), consistent exposure, and the exact same spatial layout.${tabletopPermanenceEn} Empty private late-night setting with STRICTLY ZERO background strangers, ZERO unscripted diners, ZERO extra cooks, and ZERO passersby — ONLY ${charSubjectsText} may appear anywhere in frame. STRICTLY NO subtitles, NO captions, NO burned-in Chinese or English text overlays, NO watermarks, and NO duplicate characters anywhere in the frame.`,
    ...h3ShotParagraphs,
    '',
    `overall_soundscape:`,
    `Quiet authentic room/ambient tone matching ${
      primaryScene?.name ?? 'the scene'
    }, subtle natural cloth and prop movement Foley.`,
    '',
    `non_diegetic_music:`,
    `None.`,
  ].join('\n');

  return {
    'universal-7layer': universal7Layer,
    'seedance-2.5': seedanceFull,
    'seedance-2.5-short': seedanceShort,
    'h3-official': h3Official,
  };
}

/**
 * Groups consecutive episode shots into 5–15s Material Segments (素材段落) per《短剧分镜师》Step 5
 * and《短剧抽卡师》speak/listen separation discipline:
 * - Same sceneId & axis only
 * - Total duration <= 15s (max 4 shots per segment)
 * - At most 2 spoken dialogue lines per segment (prevents lip-sync drift)
 * - Separates conflicting mouth-mode transitions (e.g. spoken multi-person shot vs inner_monologue)
 *   or annotates explicit sequential mouth-close rules when two characters exchange 1-1 dialogue.
 */
export function groupShotsIntoMaterialSegments(params: {
  shots: PipelineShot[];
  lockCard: AssetLockCard;
  resolveShotInput: (shot: PipelineShot) => {
    item: SegmentShotCompileInput;
    referenceSlots: ReferenceBindingSlot[];
  };
}): MaterialSegmentGroup[] {
  const { shots, lockCard, resolveShotInput } = params;
  if (shots.length === 0) return [];

  const resolvedList = shots.map((shot) => ({
    shot,
    ...resolveShotInput(shot),
  }));

  interface RawBucket {
    items: Array<{
      shot: PipelineShot;
      item: SegmentShotCompileInput;
      referenceSlots: ReferenceBindingSlot[];
    }>;
    splitReason: string;
  }

  const buckets: RawBucket[] = [];
  let current: RawBucket = {
    items: [],
    splitReason: '开场起始素材段',
  };

  const countSpokenInBucket = (b: RawBucket) =>
    b.items.filter(
      (x) =>
        x.shot.dialogue.trim().length > 0 &&
        (x.shot.deliveryMode ?? 'spoken') === 'spoken'
    ).length;

  for (const entry of resolvedList) {
    if (current.items.length === 0) {
      current.items.push(entry);
      continue;
    }

    const firstInBucket = current.items[0];
    const prevInBucket = current.items[current.items.length - 1];
    const curDur = current.items.reduce((s, x) => s + x.shot.durationSec, 0);
    const nextDur = curDur + entry.shot.durationSec;

    const entryHasSpoken =
      entry.shot.dialogue.trim().length > 0 &&
      (entry.shot.deliveryMode ?? 'spoken') === 'spoken';
    const nextSpokenCount =
      countSpokenInBucket(current) + (entryHasSpoken ? 1 : 0);

    const prevDelivery = prevInBucket.shot.deliveryMode ?? 'spoken';
    const entryDelivery = entry.shot.deliveryMode ?? 'spoken';

    // Speak/Listen separation check:
    // If previous shot had multi-person spoken dialogue and current shot switches to inner_monologue/offscreen
    // (or vice-versa), split into separate segments so the video model never mixes mouth-open and mouth-locked VO!
    const mouthModeConflict =
      prevInBucket.shot.dialogue.trim().length > 0 &&
      entry.shot.dialogue.trim().length > 0 &&
      prevDelivery !== entryDelivery;

    let reasonToSplit: string | null = null;
    if (entry.shot.sceneId !== firstInBucket.shot.sceneId) {
      reasonToSplit = '切换新场景与光位轴线，独立成段防串景';
    } else if (nextDur > 15) {
      reasonToSplit = '单段超过 15 秒模型稳定上限，自动切段';
    } else if (current.items.length >= 4) {
      reasonToSplit = '单段已满 4 个镜头上限，自动切段';
    } else if (nextSpokenCount > 2) {
      reasonToSplit = '单段开口台词超过 2 句上限，自动切段防口型漂移';
    } else if (mouthModeConflict) {
      reasonToSplit = '说/听口型模式切换（开口对白 vs 心声/画外音），独立成段防串嘴';
    }

    if (reasonToSplit) {
      buckets.push(current);
      current = {
        items: [entry],
        splitReason: reasonToSplit,
      };
    } else {
      current.items.push(entry);
    }
  }

  if (current.items.length > 0) {
    buckets.push(current);
  }

  return buckets.map((bucket, idx) => {
    const segmentIndex = idx + 1;
    const firstShot = bucket.items[0].shot;
    const scene =
      lockCard.scenes.find((s) => s.id === firstShot.sceneId) ?? null;

    // Deduplicate reference slots across all shots in this segment in strict order:
    // 1) Characters -> 2) Scene -> 3) Props, re-numbering @image1..@imageK cleanly (max 9)
    const dedupAssets = new Map<string, ReferenceBindingSlot>();
    for (const assetType of ['character', 'scene', 'prop'] as const) {
      for (const bItem of bucket.items) {
        for (const slot of bItem.referenceSlots) {
          if (
            slot.assetType === assetType &&
            !dedupAssets.has(`${slot.assetType}:${slot.assetId}`) &&
            dedupAssets.size < 9
          ) {
            dedupAssets.set(`${slot.assetType}:${slot.assetId}`, slot);
          }
        }
      }
    }

    const mergedSlots: ReferenceBindingSlot[] = Array.from(
      dedupAssets.values()
    ).map((slot, sIdx) => ({
      ...slot,
      slotLabel: `@image${sIdx + 1}`,
      roleInstruction: slot.roleInstruction.replace(
        /^@image\d+/,
        `@image${sIdx + 1}`
      ),
    }));

    const totalDurationSec = Number(
      bucket.items.reduce((sum, x) => sum + x.shot.durationSec, 0).toFixed(1)
    );
    const spokenLineCount = countSpokenInBucket(bucket);

    const speakersInSeg = Array.from(
      new Set(
        bucket.items
          .map((x) => x.item.speaker?.tag)
          .filter((t): t is string => Boolean(t))
      )
    );

    const speakListenNote =
      speakersInSeg.length >= 2
        ? `段内含 ${speakersInSeg.join(' → ')} 先后开口：已自动写入“前一人说完后一人再开口 + 旁听者全程闭嘴”防串嘴时序锁`
        : spokenLineCount === 1
          ? `单角色开口（${speakersInSeg[0] ?? '主角'}）：已锁定固定机位与同框旁听闭口`
          : '纯反应 / 心声 / 空镜段落：已锁定全员嘴唇闭合';

    const prevBucket = idx > 0 ? buckets[idx - 1] : null;
    const nextBucket = idx + 1 < buckets.length ? buckets[idx + 1] : null;
    const prevLastItem = prevBucket
      ? prevBucket.items[prevBucket.items.length - 1]
      : null;
    const nextFirstItem = nextBucket ? nextBucket.items[0] : null;

    const prevShotHint =
      prevLastItem && prevLastItem.shot.sceneId === firstShot.sceneId
        ? `顺接上一段第 #${String(prevLastItem.shot.shotNumber).padStart(
            2,
            '0'
          )} 镜结尾（${prevLastItem.item.normalizedAction.trim()}），保持同一场景光线与人物左右轴线不跳变。`
        : undefined;

    const nextShotHint =
      nextFirstItem && nextFirstItem.shot.sceneId === firstShot.sceneId
        ? `画面停在本段末镜动作落点，为下一段第 #${String(
            nextFirstItem.shot.shotNumber
          ).padStart(2, '0')} 镜（${nextFirstItem.shot.shotSize}）预留顺畅切入位。`
        : undefined;

    const dialectPrompts = compileDialectPromptsForSegment({
      segmentIndex,
      items: bucket.items.map((x) => x.item),
      referenceSlots: mergedSlots,
      lockCard,
      prevShotHint,
      nextShotHint,
    });

    const summaryLine = bucket.items
      .map((x) => x.item.normalizedAction.trim())
      .join(' → ')
      .slice(0, 56);

    const shotNums = bucket.items.map((x) => x.shot.shotNumber);
    const rangeText =
      shotNums.length === 1
        ? `#${String(shotNums[0]).padStart(2, '0')}`
        : `#${String(shotNums[0]).padStart(2, '0')} ～ #${String(
            shotNums[shotNums.length - 1]
          ).padStart(2, '0')}`;

    return {
      segmentId: `seg-${segmentIndex}`,
      segmentIndex,
      sceneId: firstShot.sceneId,
      sceneName: scene?.name ?? firstShot.sceneId,
      shotIds: bucket.items.map((x) => x.shot.id),
      shotNumbers: shotNums,
      totalDurationSec,
      spokenLineCount,
      summaryLine: `${rangeText}（${totalDurationSec} 秒）｜${summaryLine}`,
      splitReason: bucket.splitReason,
      speakListenNote,
      referenceSlots: mergedSlots,
      platformHint: `平台参数建议：参考图按 @图片1..@图片${mergedSlots.length} 顺序上传 ｜ 画幅 ${lockCard.aspectRatio} ｜ 时长 ${Math.ceil(
        totalDurationSec
      )}s ｜ 分辨率 1080p ｜ Seed ${firstShot.seed}`,
      dialectPrompts,
    };
  });
}
