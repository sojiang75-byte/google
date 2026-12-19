import type {
  AssetLockCard,
  ContinuityCharacterStateRow,
  ContinuityForeshadowRow,
  ContinuityHandoffPack,
  ContinuityKnowledgeRow,
  EpisodeProject,
  PipelineShot,
  ShotStageState,
  WorkbenchImportShotInput,
} from './types.ts';

function extractSeriesName(episodeTitle: string): string {
  const bracketMatch = episodeTitle.match(/《([^》]+)》/);
  if (bracketMatch?.[1]) {
    return bracketMatch[1].trim();
  }
  const clean = episodeTitle.split(/[·｜|-]/)[0]?.trim();
  return clean || '未命名短剧';
}

export function inferEpisodeNumber(
  project: Pick<EpisodeProject, 'id' | 'episodeNumber' | 'lockCard'>
): number {
  if (
    typeof project.episodeNumber === 'number' &&
    Number.isFinite(project.episodeNumber) &&
    project.episodeNumber >= 1
  ) {
    return Math.round(project.episodeNumber);
  }
  const title = project.lockCard.episodeTitle;
  const arabic = title.match(/第\s*(\d+)\s*集/);
  if (arabic?.[1]) return Math.max(1, Number(arabic[1]));
  const cnMap: Record<string, number> = {
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };
  const cn = title.match(/第([一二三四五六七八九十])集/);
  if (cn?.[1] && cnMap[cn[1]]) return cnMap[cn[1]];
  const idMatch = project.id.match(/ep(?:isode)?[-_]?(\d+)/i);
  if (idMatch?.[1]) return Math.max(1, Number(idMatch[1]));
  return 1;
}

export function formatNextEpisodeTitle(
  currentTitle: string,
  nextEpisodeNumber: number
): string {
  const series = extractSeriesName(currentTitle);
  return `《${series}》第 ${nextEpisodeNumber} 集 · 承接尾钩篇`;
}

/**
 * Generates the 4 Continuity Ledgers (事实账 / 谁知道什么知识账 / 结尾状态账 / 未回收伏笔账)
 * and the formatted Markdown 续写交接包 directly grounded in 06-lianxu-jiaojie.md.
 */
export function buildContinuityHandoffPack(
  project: EpisodeProject
): ContinuityHandoffPack {
  const { lockCard, shots } = project;
  const epNum = inferEpisodeNumber(project);
  const seriesName = extractSeriesName(lockCard.episodeTitle);
  const generatedAt = new Date().toISOString();

  const lastShot = shots[shots.length - 1] ?? null;
  const firstScene = lockCard.scenes[0]?.name ?? '主场景';
  const lastScene =
    lockCard.scenes.find((s) => s.id === lastShot?.sceneId)?.name ?? firstScene;

  // 1. 事实账（锁定的事：世界规则、已拍范围、场景与道具硬事实）
  const lockedFactsLedger: string[] = [
    `剧集画幅与全局视觉基调锁定：${lockCard.aspectRatio} 竖屏制式 · ${lockCard.globalStyleLock}`,
    `已拍定剧情与台词范围：第 1–${epNum} 集（当前第 ${epNum} 集共 ${shots.length} 镜，场次跨「${lockCard.scenes.map((s) => s.name).join(' → ')}」）`,
  ];
  for (const pr of lockCard.props ?? []) {
    const ownerTag =
      lockCard.characters.find((c) => c.id === pr.defaultOwnerId)?.tag ??
      pr.defaultOwnerId;
    lockedFactsLedger.push(
      `关键道具事实锁定：${pr.id}「${pr.name}」（${pr.materialAndScale}），默认归属 ${ownerTag}`
    );
  }

  // 2. 状态账（第 N 集结尾人物位置、手里道具、造型编号、情绪/处境）
  const characterStateLedger: ContinuityCharacterStateRow[] =
    lockCard.characters.map((ch) => {
      const lastAppearance = [...shots]
        .reverse()
        .find((s) => s.characterIds.includes(ch.id));
      const sceneName = lastAppearance
        ? (lockCard.scenes.find((s) => s.id === lastAppearance.sceneId)?.name ??
          lastAppearance.sceneId)
        : '本集未入画（沿用既有设定）';

      const heldProps = (lockCard.props ?? [])
        .filter((p) => {
          if (lastAppearance?.propIds?.includes(p.id)) return true;
          if (!lastAppearance) return p.defaultOwnerId === ch.id;
          const text = `${lastAppearance.blocking} ${lastAppearance.actionDescription} ${lastAppearance.dialogue}`;
          return [p.name, ...(p.aliases ?? [])].some(
            (kw) => kw && text.includes(kw)
          );
        })
        .map((p) => `${p.name}(${p.id})`);

      const lastBlockingAndProps = lastAppearance
        ? `${lastAppearance.blocking}${
            heldProps.length > 0 ? ` · 手持/关联：${heldProps.join('、')}` : ''
          }`
        : heldProps.length > 0
          ? `场外待命 · 默认持有：${heldProps.join('、')}`
          : '场外待命 · 空手';

      const moodAndSituation = lastAppearance
        ? `${lastAppearance.actionDescription}${
            lastAppearance.dialogue.trim() &&
            lastAppearance.speakerCharacterId === ch.id
              ? `（尾句：“${lastAppearance.dialogue.trim()}”）`
              : ''
          }`
        : ch.appearanceNote;

      return {
        characterId: ch.id,
        characterTag: ch.tag,
        lastSceneName: sceneName,
        lastBlockingAndProps,
        wardrobeLock: `${ch.id} 锁定造型：${ch.wardrobeLock}`,
        moodAndSituation,
      };
    });

  // 3. 知识账（谁知道什么 — 防角色未见先知穿帮）
  const knowledgeLedger: ContinuityKnowledgeRow[] = lockCard.characters.map(
    (ch) => {
      const presentShots = shots.filter((s) => s.characterIds.includes(ch.id));
      const absentShots = shots.filter((s) => !s.characterIds.includes(ch.id));

      const witnessedLines = presentShots
        .filter((s) => s.dialogue.trim().length > 0)
        .slice(0, 2)
        .map((s) => {
          const sp =
            lockCard.characters.find((c) => c.id === s.speakerCharacterId)
              ?.tag ?? '同场角色';
          return `#${s.shotNumber} 亲历 ${sp} 所说“${s.dialogue.trim()}”`;
        });

      const unseenLines = absentShots
        .filter((s) => s.dialogue.trim().length > 0)
        .slice(0, 2)
        .map((s) => {
          const scName =
            lockCard.scenes.find((sc) => sc.id === s.sceneId)?.name ??
            s.sceneId;
          return `不知晓「${scName}」#${s.shotNumber} 镜场内对话与私下交易细节`;
        });

      return {
        characterId: ch.id,
        characterTag: ch.tag,
        knownFacts:
          witnessedLines.length > 0
            ? witnessedLines.join('；')
            : '仅知晓自身初始设定，本集尚未亲历对白现场',
        unknownOrMisbelieved:
          unseenLines.length > 0
            ? unseenLines.join('；')
            : '本集全勤在场，但尚未获知他人未说出口的隐瞒动机',
        sourceEvidence:
          presentShots.length > 0
            ? `在场镜头：${presentShots.map((s) => `#${s.shotNumber}`).join('、')}`
            : '本集 0 镜在场（下集开口引用前情前必须先安排获知镜头）',
      };
    }
  );

  // 4. 伏笔账（没回收的伏笔 & 下一集开头必须接住的卡点）
  const foreshadowLedger: ContinuityForeshadowRow[] = [];
  if (lastShot) {
    const speakerTag =
      lockCard.characters.find((c) => c.id === lastShot.speakerCharacterId)
        ?.tag ?? '主角';
    const hookText = lastShot.dialogue.trim()
      ? `结尾卡点镜头 #${lastShot.shotNumber}（${lastScene}）：${speakerTag}说“${lastShot.dialogue.trim()}”（${lastShot.actionDescription}）`
      : `结尾卡点镜头 #${lastShot.shotNumber}（${lastScene}）：${lastShot.actionDescription}`;
    foreshadowLedger.push({
      hookSummary: hookText,
      plantedInEpisode: epNum,
      expectedPayoffEpisode: `第 ${epNum + 1} 集开场 0–3 秒直接承接兑现`,
    });
  }

  const questionShots = shots.filter(
    (s) =>
      s !== lastShot &&
      (s.dialogue.includes('？') ||
        s.dialogue.includes('?') ||
        s.dialogue.includes('……'))
  );
  for (const qs of questionShots.slice(0, 2)) {
    const sp =
      lockCard.characters.find((c) => c.id === qs.speakerCharacterId)?.tag ??
      '角色';
    foreshadowLedger.push({
      hookSummary: `镜头 #${qs.shotNumber} 悬念台词（${sp}）：“${qs.dialogue.trim()}”`,
      plantedInEpisode: epNum,
      expectedPayoffEpisode: `第 ${epNum + 1}–${epNum + 2} 集逐步揭晓`,
    });
  }

  const nextEpisodeQuestions: string[] = [
    lastShot
      ? `第 ${epNum + 1} 集第 1 镜必须无缝接住「${lastScene}」结尾站位（${lastShot.blocking}），立刻回应镜头 #${lastShot.shotNumber} 的当场危机`
      : `第 ${epNum + 1} 集开场 0–3 秒建立核心冲突暴击点`,
    '核对角色知识边界：上一集不在场的角色，严禁在未演获知过程前直接说出跨场秘密',
  ];

  const assetRegistrySummary = {
    characters: lockCard.characters.map(
      (c) =>
        `${c.id} ${c.tag} · 造型：${c.wardrobeLock} · 声音：${c.voiceConfig.stylePrompt}（${c.voiceConfig.voiceId}）`
    ),
    scenes: lockCard.scenes.map(
      (s) => `${s.id} ${s.name} · 光线句：${s.lightingLock} · 轴线：${s.axisLock}`
    ),
    props: (lockCard.props ?? []).map(
      (p) => `${p.id} ${p.name}（${p.materialAndScale}）`
    ),
  };

  const recentLockUpdatesNote = `锁定卡最近更新于 ${lockCard.updatedAt.slice(
    0,
    19
  )}；新建第 ${epNum + 1} 集时将原样继承全部角色身份板、服装、声纹、固定场景光线句与关键道具尺寸。`;

  const mdLines: string[] = [
    `# 《${seriesName}》续写交接包（更新到第 ${epNum} 集）`,
    '',
    '## 一、锁定的事（事实账 · 不能改）',
    ...lockedFactsLedger.map((item) => `- ${item}`),
    '',
    `## 二、人物状态（状态账 · 第 ${epNum} 集结尾）`,
    '| 角色 | 在哪 | 站位与手里道具 | 锁定造型编号 | 结尾情绪与处境 |',
    '|---|---|---|---|---|',
    ...characterStateLedger.map(
      (r) =>
        `| ${r.characterTag} | ${r.lastSceneName} | ${r.lastBlockingAndProps} | ${r.wardrobeLock} | ${r.moodAndSituation} |`
    ),
    '',
    '## 三、谁知道什么（知识账 · 防未见先知穿帮）',
    '| 角色 | 已知事实 | 未知 / 误信边界 | 剧内获知依据 |',
    '|---|---|---|---|',
    ...knowledgeLedger.map(
      (k) =>
        `| ${k.characterTag} | ${k.knownFacts} | ${k.unknownOrMisbelieved} | ${k.sourceEvidence} |`
    ),
    '',
    '## 四、没回收的伏笔（伏笔账）',
    '| 伏笔与尾钩卡点 | 埋设集数 | 计划回收节点 |',
    '|---|---|---|',
    ...foreshadowLedger.map(
      (f) =>
        `| ${f.hookSummary} | 第 ${f.plantedInEpisode} 集 | ${f.expectedPayoffEpisode} |`
    ),
    '',
    '## 五、下一集开头要回答的问题（集与集交接）',
    ...nextEpisodeQuestions.map((q) => `- ${q}`),
    '',
    '## 六、原样继承资产编号表',
    ...assetRegistrySummary.characters.map((c) => `- 人物：${c}`),
    ...assetRegistrySummary.scenes.map((s) => `- 场景：${s}`),
    ...assetRegistrySummary.props.map((p) => `- 道具：${p}`),
    '',
    `## 七、最近一次锁定卡同步说明`,
    `- ${recentLockUpdatesNote}`,
  ];

  return {
    seriesName,
    fromEpisodeId: project.id,
    fromEpisodeNumber: epNum,
    fromEpisodeTitle: lockCard.episodeTitle,
    generatedAt,
    lockedFactsLedger,
    characterStateLedger,
    knowledgeLedger,
    foreshadowLedger,
    nextEpisodeQuestions,
    assetRegistrySummary,
    recentLockUpdatesNote,
    markdownDocument: mdLines.join('\n'),
  };
}

function createIdleStage(
  stage: 'image' | 'video' | 'tts' | 'subtitle',
  maxAttempts: number
): ShotStageState {
  return {
    stage,
    status: 'idle',
    inputHash: '',
    attempts: 0,
    maxAttempts,
    lastError: null,
    activeVersionId: null,
    versions: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizeWorkbenchShotSize(label: string): string {
  if (label.includes('大远')) return '大远景';
  if (label.includes('全景') || label.includes('远景')) return '全景';
  if (label.includes('中景') || label.includes('中近')) return '中景';
  if (label.includes('近景')) return '近景';
  if (label.includes('局部')) return '局部特写';
  if (label.includes('特写')) return '面部特写';
  return '近景';
}

function normalizeWorkbenchAngle(label: string): string {
  if (label.includes('过肩')) return '过肩机位';
  if (label.includes('仰')) return '微仰拍机位';
  if (label.includes('俯')) return '微俯拍机位';
  if (label.includes('侧')) return '侧面机位';
  return '平视机位';
}

function normalizeWorkbenchMovement(label: string): string {
  if (label.includes('推')) return '缓慢推镜头';
  if (label.includes('拉')) return '缓慢拉镜头';
  if (label.includes('摇')) return '横向摇镜';
  if (label.includes('手持')) return '手持呼吸感微晃';
  return '固定镜头';
}

function normalizeWorkbenchFocal(mm: string): string {
  const allowed = ['24mm', '35mm', '50mm', '85mm', '105mm'];
  return allowed.includes(mm) ? mm : '50mm';
}

/**
 * Converts six-element lighting & camera shots crafted in PromptWorkbenchView
 * directly into executable PipelineShot items bound to the active episode's AssetLockCard.
 */
export function convertWorkbenchShotsToPipelineShots(
  records: WorkbenchImportShotInput[],
  lockCard: AssetLockCard,
  startShotNumber: number,
  maxAttempts = 3
): PipelineShot[] {
  const defaultSceneId = lockCard.scenes[0]?.id ?? 'SC-001';
  const defaultCharId = lockCard.characters[0]?.id ?? 'CH-001';

  return records.map((rec, idx) => {
    const shotNumber = startShotNumber + idx;
    const rawPrompt = String(rec.prompt || '').trim();

    // Extract quoted dialogue if present
    const quoteMatch = rawPrompt.match(/[“"「]([^”"」]+)[”"」]/);
    const dialogue =
      rec.hasDialogue && quoteMatch?.[1] ? quoteMatch[1].trim() : '';

    // Match characters mentioned by tag or alias in prompt/notes
    const combinedText = `${rawPrompt} ${rec.notes || ''}`;
    const matchedChars = lockCard.characters
      .filter((ch) =>
        [ch.tag, ...ch.aliases].some((name) => name && combinedText.includes(name))
      )
      .map((ch) => ch.id);
    const characterIds =
      matchedChars.length > 0 ? matchedChars : [defaultCharId];

    // Match scene if mentioned
    const matchedScene = lockCard.scenes.find((sc) =>
      combinedText.includes(sc.name.split('·')[0].trim())
    );
    const sceneId = matchedScene?.id ?? defaultSceneId;

    // Extract core subject/action clause before semicolon lighting block
    const clauses = rawPrompt
      .split('；')
      .map((c) => c.trim())
      .filter(Boolean);
    const coreClause = clauses[0] ?? rawPrompt;
    const parts = coreClause.split('，').map((p) => p.trim());
    const actionBody =
      parts.length > 3 ? parts.slice(3).join('，') : coreClause;
    const cleanedAction = actionBody
      .replace(/，?口型自然清晰说出对白：[“"「][^”"」]+[”"」]/g, '')
      .trim();

    const shotSize = normalizeWorkbenchShotSize(rec.shotSizeLabel || '');
    const cameraAngle = normalizeWorkbenchAngle(rec.angleLabel || '');
    const cameraMovement = dialogue
      ? '固定镜头'
      : normalizeWorkbenchMovement(rec.movementLabel || '');
    const focalLength = normalizeWorkbenchFocal(rec.focalLength || '');
    const durationSec = Math.max(
      1,
      Math.min(12, Math.round(Number(rec.durationSec) || 3))
    );

    return {
      id: `shot-${shotNumber}-${Date.now().toString(36).slice(-4)}${idx}`,
      shotNumber,
      sceneId,
      characterIds,
      speakerCharacterId: dialogue ? characterIds[0] : null,
      deliveryMode: 'spoken',
      shotSize,
      cameraAngle,
      cameraMovement,
      focalLength,
      durationSec,
      blocking: rec.notes?.trim()
        ? `${rec.notes.trim()}（自光影镜头台导入）`
        : '主体位于画面黄金构图位（自光影镜头台导入）',
      actionDescription: cleanedAction || '角色神态专注完成镜头调度',
      dialogue,
      seed: 1000 + shotNumber,
      stages: {
        image: createIdleStage('image', maxAttempts),
        video: createIdleStage('video', maxAttempts),
        tts: createIdleStage('tts', maxAttempts),
        subtitle: createIdleStage('subtitle', maxAttempts),
      },
    };
  });
}
