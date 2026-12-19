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
      return `${picLabel} 是「${sc?.name ?? slot.assetId}」唯一场景参考图（只用空间布局、陈设与主光方向，忽略参考图内原有杂物人物）`;
    }
    const pr = (lockCard.props ?? []).find((p) => p.id === slot.assetId);
    return `${picLabel} 是关键道具「${pr?.name ?? slot.assetId}」参考图（锁定形状材质与尺寸：${
      pr?.materialAndScale || '恒定比例'
    }，忽略白底）`;
  });

  // 2. Shared Style, Blocking & Keep Clauses
  const styleBlock = `${lockCard.globalStyleLock.trim()}。${
    primaryScene
      ? `${primaryScene.name}，${primaryScene.lightingLock.trim()}。`
      : '主光方向与色温全段恒定。'
  }`;

  const propClause =
    uniqueProps.length > 0
      ? `关键道具：${uniqueProps
          .map((p) => {
            const owner = lockCard.characters.find(
              (c) => c.id === p.defaultOwnerId
            )?.tag;
            return `${p.name}（${p.materialAndScale || '尺寸恒定'}${
              owner ? `，归属${owner}` : ''
            }，不忽大忽小、不无故换手）`;
          })
          .join('；')}。`
      : '';

  const blockingSummary = `${
    primaryScene?.axisLock ? `${primaryScene.axisLock.trim()}。` : ''
  }${items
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
        ? `${primaryScene.name}，${primaryScene.lightingLock.trim()}`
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
      primaryScene?.lightingLock.trim() ?? '自然漫射光'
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
        `${subjTag} is character "${ch?.tag ?? slot.assetId}" defined by ${picTag}. Use the upper portrait only for face identity, hairstyle, age and complexion. Use the lower front, side and back views only for body proportions and wardrobe (${
          ch?.wardrobeLock ?? 'locked costume'
        }). The white background, split layout and repeated bodies are reference-only and never appear in the video.`
      );
      retentionLines.push(
        `${picTag} -> ${subjTag}: fully_preserved (face identity, hairstyle, body proportions, wardrobe)`
      );
    } else if (slot.assetType === 'scene') {
      const sc = lockCard.scenes.find((s) => s.id === slot.assetId);
      subjectDefLines.push(
        `${subjTag} is the fixed scene "${sc?.name ?? slot.assetId}" defined by ${picTag}: ${
          sc?.axisLock ?? 'locked camera axis'
        }; lighting lock: ${sc?.lightingLock ?? 'constant key light'}.`
      );
      retentionLines.push(
        `${picTag} -> ${subjTag}: partially_preserved (spatial layout, architectural props, key-light direction)`
      );
    } else {
      const pr = (lockCard.props ?? []).find((p) => p.id === slot.assetId);
      subjectDefLines.push(
        `${subjTag} is the key prop "${pr?.name ?? slot.assetId}" defined by ${picTag}, with constant material and physical scale (${
          pr?.materialAndScale ?? 'fixed scale'
        }) in every frame. Ignore white reference background.`
      );
      retentionLines.push(
        `${picTag} -> ${subjTag}: fully_preserved (prop geometry, material texture, physical scale)`
      );
    }
  });

  const replaceNamesWithSubjects = (cnText: string): string => {
    let out = cnText;
    for (const ch of uniqueChars) {
      const mapped = assetIdToSubjectTag.get(ch.id);
      if (mapped && ch.tag) {
        out = out.split(ch.tag).join(`${mapped.tag} (${ch.tag})`);
      }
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

    const timeLead = idx === 0 ? '' : `At ${startTs}, Hard cut to `;
    const blockingAndAction = replaceNamesWithSubjects(
      `${item.normalizedBlocking.trim()}；${item.normalizedAction.trim()}`
    );

    let dialogueEn = 'All appearing subjects keep their mouths closed with natural breathing.';
    const cleanText = item.shot.dialogue.trim();
    if (cleanText && item.speaker) {
      const spSubj = assetIdToSubjectTag.get(item.speaker.id);
      const spLabel = spSubj
        ? `${spSubj.tag} (S${spSubj.subjectIdx} · ${item.speaker.tag})`
        : item.speaker.tag;
      const delivery: DialogueDeliveryMode = item.shot.deliveryMode ?? 'spoken';

      if (delivery === 'inner_monologue') {
        dialogueEn = `Internal monologue voice-over by ${spLabel} (${item.speaker.voiceConfig.stylePrompt}), lips remain completely closed without mouth movement: <d>[Chinese] ${cleanText}</d>`;
      } else if (delivery === 'offscreen') {
        dialogueEn = `Off-screen voice-over by ${spLabel} (${item.speaker.voiceConfig.stylePrompt}), nobody on screen opens their mouth: <d>[Chinese] ${cleanText}</d>`;
      } else {
        const coStarSilence =
          item.silentCoStars.length > 0
            ? ` While speaking, ${item.silentCoStars
                .map((c) => assetIdToSubjectTag.get(c.id)?.tag ?? c.tag)
                .join(', ')} keep their mouths strictly closed and listen.`
            : '';
        dialogueEn = `${spLabel} speaks (${item.speaker.voiceConfig.stylePrompt}): <d>[Chinese] ${cleanText}</d>${coStarSilence}`;
      }
    }

    return `[Shot ${idx + 1}] ${timeLead}${camEn}. ${blockingAndAction}. ${dialogueEn}`;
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

  const h3Official = [
    `subject_definitions:`,
    subjectDefLines.length > 0
      ? subjectDefLines.join('\n')
      : '<Subject 1> is the primary subject in frame with consistent wardrobe and facial identity.',
    '',
    `summary:`,
    `[reference generation] In ${sceneSubj} (${totalDurationSec}s, ${lockCard.aspectRatio}), ${charSubjectsText} perform a ${items.length}-shot dramatic sequence: ${purposeText || 'locked continuity performance'}.`,
    '',
    `retention_analysis:`,
    retentionLines.length > 0
      ? retentionLines.join('\n')
      : '<Picture 1> -> <Subject 1>: fully_preserved (identity and wardrobe)',
    '',
    `detailed_description:`,
    `Live-action cinema look (${lockCard.globalStyleLock.trim()}). Lighting stays constant across the entire clip (${
      primaryScene?.lightingLock.trim() ?? 'soft natural directional key light'
    }). Every human subject keeps a stable neutral complexion, fine natural pores, consistent exposure, and the exact same skin material at every angle. No on-screen text, no subtitles, no duplicate characters.`,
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
