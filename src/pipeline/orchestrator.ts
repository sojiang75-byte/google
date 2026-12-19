import fs from 'node:fs';
import path from 'node:path';
import {
  AsyncSemaphore,
  ContentAddressableMediaCache,
  createCostLedgerEntry,
  summarizeEpisodeCostLedger,
  type EpisodeCostSummary,
} from './cacheAndCost.ts';
import {
  buildDefaultPropSvgDataUrl,
  buildDefaultSceneSvgDataUrl,
  buildDefaultTurnaroundSvgDataUrl,
  compileEpisodeMaterialSegments,
  compileShotConsistencyPayload,
  evaluateStoryboardDiagnostics,
} from './consistencyEngine.ts';
import {
  buildContinuityHandoffPack,
  convertWorkbenchShotsToPipelineShots,
  formatNextEpisodeTitle,
  inferEpisodeNumber,
} from './continuityHandoff.ts';
import {
  buildHouqiPlanObject,
  buildPostProductionZipBuffer,
  createDefaultPostProductionConfig,
  renderMasterEpisodeWithFfmpeg,
  sanitizePostProductionConfig,
  shiftSrtTimestamps,
  type MasterSegmentInput,
} from './postProduction.ts';
import {
  checkFfmpegAvailable,
  parseWavDurationSec,
  resolvePipelineProvider,
} from './providers.ts';
import {
  determineDirtyOrPendingStages,
  executeWithExponentialBackoff,
  isValidEpisodeId,
  ProjectCheckpointStore,
} from './retryAndState.ts';
import type {
  AssetLockCard,
  CompiledConsistencyPayload,
  ContinuityHandoffPack,
  EpisodeProject,
  EpisodeSummaryMeta,
  EpisodeSynthesisResult,
  LoudnessTelemetry,
  MaterialSegmentGroup,
  PipelineConfig,
  PipelineShot,
  PipelineStageName,
  PostProductionConfig,
  PromptDialectId,
  ShotStageState,
  StageArtifactVersion,
  StoryboardDiagnosticIssue,
  VisualQualityTier,
  WorkbenchImportShotInput,
} from './types.ts';

export interface PipelineSnapshotPayload {
  project: EpisodeProject;
  episodes: EpisodeSummaryMeta[];
  continuityHandoff: ContinuityHandoffPack;
  compiledByShotId: Record<string, CompiledConsistencyPayload>;
  materialSegments: MaterialSegmentGroup[];
  storyboardDiagnostics: StoryboardDiagnosticIssue[];
  costSummary: EpisodeCostSummary;
}

export type ShotRerunMode =
  | 'save-only'
  | 'smart-incremental'
  | 'force-image-video'
  | 'force-video-only'
  | 'force-tts-only';

const DEFAULT_SCRIPT_SAMPLE = `# 公园棋摊 · 日
老何把工单和一沓现金递给小周：“一天，就一天。早上六点起，晚上六点回，单子上的活你替我干了。”
小周接过钱低头清点，干脆抬头：“够了，成交。”
旁边棋友头也不抬问了一句，老何张了张嘴愣住：“……明天去哪，再说吧。”
# 老何家餐桌 · 晨
清晨小周坐在餐桌前喝粥，阿兰端着碗看他：“昨天说的事，你考虑好了没有？”
小周一脸茫然抬起头：“啊？考虑什么？”`;

function createEmptyStageState(
  stage: PipelineStageName,
  maxAttempts = 3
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

export function createDefaultEpisodeProject(): EpisodeProject {
  const lockCard: AssetLockCard = {
    id: 'lock-borrow-one-day',
    episodeTitle: '《借我一天》第一集 · 替活契约',
    aspectRatio: '9:16',
    globalStyleLock:
      '写实真人电影质感，ARRI Alexa 35 宽容度，35mm Kodak Vision3 胶片颗粒，低饱和克制色调，真实皮肤纹理，暗部保留层次',
    negativeGuardLock:
      '不要画面内嵌文字和字幕，不要背景音乐，不要平光满打，不要过曝塑料蜡像皮肤',
    updatedAt: new Date().toISOString(),
    characters: [
      {
        id: 'CH-001',
        tag: '老何',
        aliases: ['何师傅', '老何头'],
        wardrobeLock: '深蓝旧工装夹克内搭灰白圆领衫',
        appearanceNote: '55岁仓库老员工，鬓角微白神态克制',
        paletteHex: '#1e3a8a',
        referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl(
          '老何',
          '深蓝旧工装夹克内搭灰白圆领衫',
          '#1e3a8a'
        ),
        voiceConfig: {
          voiceId: 'Charon',
          speakingRate: 0.95,
          stylePrompt: '55岁沉稳略带疲惫的中老年男声',
        },
      },
      {
        id: 'CH-002',
        tag: '小周',
        aliases: ['替活店员'],
        wardrobeLock: '浅灰连帽卫衣配深黑工装裤',
        appearanceNote: '26岁替活店青年店员，干脆冷静',
        paletteHex: '#0f766e',
        referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl(
          '小周',
          '浅灰连帽卫衣配深黑工装裤',
          '#0f766e'
        ),
        voiceConfig: {
          voiceId: 'Puck',
          speakingRate: 1.05,
          stylePrompt: '26岁干净利落平静青年男声',
        },
      },
      {
        id: 'CH-003',
        tag: '阿兰',
        aliases: ['老何妻子'],
        wardrobeLock: '米白针织开衫配深灰家常长裤',
        appearanceNote: '52岁温和隐忍的妻子',
        paletteHex: '#9a3412',
        referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl(
          '阿兰',
          '米白针织开衫配深灰家常长裤',
          '#9a3412'
        ),
        voiceConfig: {
          voiceId: 'Kore',
          speakingRate: 0.98,
          stylePrompt: '52岁温和克制略带失望女声',
        },
      },
    ],
    scenes: [
      {
        id: 'SC-001',
        name: '公园棋摊 · 日',
        lightingLock: '午后暖色侧光从画面右侧斜射，色温 3400K 树影层次分明',
        axisLock: '摄影机锁定棋桌南侧轴线，老何在左、小周在右，严禁越轴',
        backdropHex: '#78350f',
        referenceImageDataUrl: buildDefaultSceneSvgDataUrl(
          '公园棋摊 · 日',
          '午后暖色侧光从画面右侧斜射 3400K',
          '#78350f'
        ),
      },
      {
        id: 'SC-002',
        name: '老何家餐桌 · 晨',
        lightingLock: '清晨柔和窗光从画面左侧漫射，色温 4800K 柔和通透',
        axisLock: '摄影机固定餐桌正面偏右，小周坐左侧餐椅、阿兰站右侧门边',
        backdropHex: '#1e293b',
        referenceImageDataUrl: buildDefaultSceneSvgDataUrl(
          '老何家餐桌 · 晨',
          '清晨柔和窗光从画面左侧漫射 4800K',
          '#1e293b'
        ),
      },
    ],
    props: [
      {
        id: 'PR-001',
        name: '替活工单与一沓现金',
        aliases: ['工单', '现金', '钞票', '单子'],
        materialAndScale: 'A5 折痕黄纸仓库工单与折叠百元纸币（约 15×21 厘米）',
        defaultOwnerId: 'CH-001',
        referenceImageDataUrl: buildDefaultPropSvgDataUrl(
          '替活工单与一沓现金',
          'A5 折痕黄纸仓库工单与折叠百元纸币（约 15×21 厘米）',
          '#1e3a8a'
        ),
      },
      {
        id: 'PR-002',
        name: '老旧智能手机',
        aliases: ['手机'],
        materialAndScale: '15 厘米深蓝磨砂保护壳直板手机',
        defaultOwnerId: 'CH-001',
        referenceImageDataUrl: buildDefaultPropSvgDataUrl(
          '老旧智能手机',
          '15 厘米深蓝磨砂保护壳直板手机',
          '#334155'
        ),
      },
    ],
  };

  const config: PipelineConfig = {
    providerId: 'offline-simulator',
    promptDialect: 'universal-7layer',
    visualQualityTier: 'draft-economy',
    customHttpEndpoint: '',
    concurrency: {
      image: 3,
      video: 2,
      tts: 3,
    },
    retryPolicy: {
      maxAttempts: 3,
      baseDelayMs: 120,
    },
    postProduction: createDefaultPostProductionConfig(lockCard.episodeTitle),
  };

  const provider = resolvePipelineProvider('offline-simulator');
  // Synchronously build initial shots from sample script
  const lines = DEFAULT_SCRIPT_SAMPLE.split('\n');
  void lines;
  const shots: PipelineShot[] = [
    {
      id: 'shot-1',
      shotNumber: 1,
      sceneId: 'SC-001',
      characterIds: ['CH-001', 'CH-002'],
      speakerCharacterId: 'CH-001',
      shotSize: '中景',
      cameraAngle: '过肩机位',
      cameraMovement: '固定镜头',
      focalLength: '35mm',
      durationSec: 4,
      blocking: '老何坐在棋桌左侧，小周站在右侧接单',
      actionDescription: '老何把工单和现金推到小周面前，手指微紧',
      dialogue: '一天，就一天。单子上的活你替我干了。',
      seed: 1001,
      stages: {
        image: createEmptyStageState('image'),
        video: createEmptyStageState('video'),
        tts: createEmptyStageState('tts'),
        subtitle: createEmptyStageState('subtitle'),
      },
    },
    {
      id: 'shot-2',
      shotNumber: 2,
      sceneId: 'SC-001',
      characterIds: ['CH-002'],
      speakerCharacterId: 'CH-002',
      shotSize: '近景',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '50mm',
      durationSec: 3,
      blocking: '小周位于画面右侧三分点看向左侧',
      actionDescription: '小周迅速点完钞票折好放进口袋，干脆点头',
      dialogue: '够了，成交。',
      seed: 1002,
      stages: {
        image: createEmptyStageState('image'),
        video: createEmptyStageState('video'),
        tts: createEmptyStageState('tts'),
        subtitle: createEmptyStageState('subtitle'),
      },
    },
    {
      id: 'shot-3',
      shotNumber: 3,
      sceneId: 'SC-001',
      characterIds: ['CH-001'],
      speakerCharacterId: 'CH-001',
      shotSize: '面部特写',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '85mm',
      durationSec: 3,
      blocking: '老何面部居中略偏左，背景棋摊虚化',
      actionDescription: '老何张了张嘴眼神一时茫然，微微垂下视线',
      dialogue: '明天休息去哪……再说吧。',
      seed: 1003,
      stages: {
        image: createEmptyStageState('image'),
        video: createEmptyStageState('video'),
        tts: createEmptyStageState('tts'),
        subtitle: createEmptyStageState('subtitle'),
      },
    },
    {
      id: 'shot-4',
      shotNumber: 4,
      sceneId: 'SC-002',
      characterIds: ['CH-002', 'CH-003'],
      speakerCharacterId: 'CH-003',
      shotSize: '全景',
      cameraAngle: '平视机位',
      cameraMovement: '固定镜头',
      focalLength: '24mm',
      durationSec: 4,
      blocking: '小周坐餐桌左侧喝粥，阿兰端碗站在右侧桌边',
      actionDescription: '阿兰停下脚步看着埋头吃早饭的背影，欲言又止',
      dialogue: '昨天说的事，你考虑好了没有？',
      seed: 1004,
      stages: {
        image: createEmptyStageState('image'),
        video: createEmptyStageState('video'),
        tts: createEmptyStageState('tts'),
        subtitle: createEmptyStageState('subtitle'),
      },
    },
    {
      id: 'shot-5',
      shotNumber: 5,
      sceneId: 'SC-002',
      characterIds: ['CH-002'],
      speakerCharacterId: 'CH-002',
      shotSize: '面部特写',
      cameraAngle: '微仰拍机位',
      cameraMovement: '固定镜头',
      focalLength: '85mm',
      durationSec: 3,
      blocking: '小周坐在餐椅上抬头看向右上方',
      actionDescription: '小周拿着勺子的手停在半空，眼神瞬间露出破绽',
      dialogue: '啊？考虑什么？',
      seed: 1005,
      stages: {
        image: createEmptyStageState('image'),
        video: createEmptyStageState('video'),
        tts: createEmptyStageState('tts'),
        subtitle: createEmptyStageState('subtitle'),
      },
    },
  ];
  void provider;

  return {
    id: 'default-episode',
    episodeNumber: 1,
    parentEpisodeId: null,
    incomingHandoff: null,
    scriptText: DEFAULT_SCRIPT_SAMPLE,
    config,
    lockCard,
    shots,
    ledger: [],
    isRunning: false,
    lastRunSummary: '就绪：已载入《借我一天》5 镜资产锁定工程，点击「启动全集流水线」即可并发生成。',
    synthesis: null,
    updatedAt: new Date().toISOString(),
  };
}

export function formatSrtTimestamp(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(
    2,
    '0'
  )}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

/**
 * Calibrates segment mux duration and SRT subtitle disappearance timestamp from
 * actual measured TTS WAV duration so slow speech is never clipped by FFmpeg `atrim`
 * and fast speech does not leave stale subtitles lingering during reaction beats.
 */
export function calibrateSegmentDurationSec(
  plannedDurationSec: number,
  actualAudioDurationSec: number | null
): {
  effectiveDurationSec: number;
  subtitleEndOffsetSec: number;
  extendedByTts: boolean;
} {
  const safePlanned = Math.max(1, Number(plannedDurationSec) || 3);
  if (!actualAudioDurationSec || actualAudioDurationSec <= 0) {
    return {
      effectiveDurationSec: safePlanned,
      subtitleEndOffsetSec: Math.max(
        0.5,
        Number((safePlanned - 0.1).toFixed(3))
      ),
      extendedByTts: false,
    };
  }

  const REACTION_TAIL_SEC = 0.45;
  const minRequiredSec = Number(
    (actualAudioDurationSec + REACTION_TAIL_SEC).toFixed(3)
  );
  const extendedByTts = minRequiredSec > safePlanned + 0.02;
  const effectiveDurationSec = extendedByTts
    ? Number(minRequiredSec.toFixed(2))
    : safePlanned;

  const subtitleEndOffsetSec = Math.max(
    0.4,
    Math.min(
      Number((effectiveDurationSec - 0.08).toFixed(3)),
      Number((actualAudioDurationSec + 0.16).toFixed(3))
    )
  );

  return {
    effectiveDurationSec,
    subtitleEndOffsetSec,
    extendedByTts,
  };
}

const ALLOWED_PROMPT_DIALECTS: PromptDialectId[] = [
  'universal-7layer',
  'seedance-2.5',
  'seedance-2.5-short',
  'h3-official',
];

export function sanitizePromptDialect(
  raw: unknown,
  fallback: PromptDialectId = 'universal-7layer'
): PromptDialectId {
  return typeof raw === 'string' &&
    ALLOWED_PROMPT_DIALECTS.includes(raw as PromptDialectId)
    ? (raw as PromptDialectId)
    : fallback;
}

export function sanitizeVisualQualityTier(
  raw: unknown,
  fallback: VisualQualityTier = 'draft-economy'
): VisualQualityTier {
  return raw === 'multimodal-pro' || raw === 'draft-economy' ? raw : fallback;
}

export class PipelineOrchestrator {
  private readonly runtimeDir: string;
  private readonly workspaceRootDir: string;
  private readonly checkpointStore: ProjectCheckpointStore;
  public readonly mediaCache: ContentAddressableMediaCache;
  private project: EpisodeProject;
  private activeRunPromise: Promise<EpisodeProject> | null = null;
  private readonly snapshotListeners = new Set<
    (snapshot: PipelineSnapshotPayload) => void
  >();

  constructor(runtimeRootDir: string, workspaceRootDir = process.cwd()) {
    this.runtimeDir = runtimeRootDir;
    this.workspaceRootDir = workspaceRootDir;
    fs.mkdirSync(this.runtimeDir, { recursive: true });
    this.checkpointStore = new ProjectCheckpointStore(this.runtimeDir);
    this.mediaCache = new ContentAddressableMediaCache(this.runtimeDir);

    // Ensure default-episode checkpoint always exists
    let defaultProj = this.checkpointStore.load('default-episode');
    if (!defaultProj) {
      defaultProj = createDefaultEpisodeProject();
      this.checkpointStore.save(defaultProj);
    }

    const activeId = this.checkpointStore.getActiveProjectId();
    const activeLoaded =
      activeId === 'default-episode'
        ? defaultProj
        : (this.checkpointStore.load(activeId) ?? defaultProj);

    this.project = this.normalizeLoadedProject(activeLoaded);
  }

  private normalizeLoadedProject(project: EpisodeProject): EpisodeProject {
    project.episodeNumber = inferEpisodeNumber(project);
    project.lockCard.props = (project.lockCard.props ?? []).map((p) => ({
      ...p,
      aliases:
        p.aliases ??
        (p.id === 'PR-001' ? ['工单', '现金', '钞票', '单子'] : []),
      referenceImageDataUrl:
        p.referenceImageDataUrl ||
        buildDefaultPropSvgDataUrl(p.name, p.materialAndScale),
    }));
    project.config.promptDialect = sanitizePromptDialect(
      project.config.promptDialect
    );
    project.config.visualQualityTier = sanitizeVisualQualityTier(
      project.config.visualQualityTier
    );
    project.config.postProduction = sanitizePostProductionConfig(
      project.config.postProduction,
      createDefaultPostProductionConfig(project.lockCard.episodeTitle)
    );
    return project;
  }

  public subscribeSnapshots(
    listener: (snapshot: PipelineSnapshotPayload) => void
  ): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  private broadcastSnapshot(): void {
    if (this.snapshotListeners.size === 0) return;
    const snap = this.getSnapshot();
    for (const listener of this.snapshotListeners) {
      try {
        listener(snap);
      } catch {
        // Ignore broken client stream listener
      }
    }
  }

  private saveAndBroadcast(): void {
    this.checkpointStore.save(this.project);
    this.broadcastSnapshot();
  }

  public getPostProductionConfig(): PostProductionConfig {
    const fallback = createDefaultPostProductionConfig(
      this.project.lockCard.episodeTitle
    );
    return sanitizePostProductionConfig(
      this.project.config.postProduction,
      fallback
    );
  }

  public getSnapshot(): PipelineSnapshotPayload {
    const compiledByShotId: Record<string, CompiledConsistencyPayload> = {};
    const compileOpts = {
      promptDialect: sanitizePromptDialect(this.project.config.promptDialect),
      visualQualityTier: sanitizeVisualQualityTier(
        this.project.config.visualQualityTier
      ),
    };
    for (const shot of this.project.shots) {
      compiledByShotId[shot.id] = compileShotConsistencyPayload(
        shot,
        this.project.lockCard,
        this.project.config.providerId,
        compileOpts
      );
    }
    return {
      project: this.project,
      episodes: this.checkpointStore.listSummaries(),
      continuityHandoff: buildContinuityHandoffPack(this.project),
      compiledByShotId,
      materialSegments: compileEpisodeMaterialSegments(
        this.project.shots,
        this.project.lockCard
      ),
      storyboardDiagnostics: evaluateStoryboardDiagnostics(
        this.project.shots,
        this.project.lockCard
      ),
      costSummary: summarizeEpisodeCostLedger(this.project.ledger),
    };
  }

  public listEpisodes(): EpisodeSummaryMeta[] {
    return this.checkpointStore.listSummaries();
  }

  public switchEpisode(episodeId: string): EpisodeProject {
    if (this.project.isRunning) {
      throw new Error('当前剧集流水线正在运行中，请等待本轮执行完成后再切换集数');
    }
    if (!isValidEpisodeId(episodeId)) {
      throw new Error('无效的剧集编号');
    }
    const target = this.checkpointStore.load(episodeId);
    if (!target) {
      throw new Error(`未找到剧集工程 ${episodeId}`);
    }
    this.project = this.normalizeLoadedProject(target);
    this.checkpointStore.setActiveProjectId(this.project.id);
    this.broadcastSnapshot();
    return this.project;
  }

  public async createNextEpisode(options?: {
    episodeTitle?: string;
    scriptText?: string;
  }): Promise<EpisodeProject> {
    if (this.project.isRunning) {
      throw new Error('当前剧集流水线正在运行中，请等待完成后再创建下一集');
    }

    const handoff = buildContinuityHandoffPack(this.project);
    const summaries = this.checkpointStore.listSummaries();
    const highestNum = summaries.reduce(
      (max, item) => Math.max(max, item.episodeNumber),
      inferEpisodeNumber(this.project)
    );
    const nextNum = highestNum + 1;
    const nextId = `episode-${nextNum}-${Date.now().toString(36).slice(-4)}`;

    const nextTitle =
      options?.episodeTitle?.trim() ||
      formatNextEpisodeTitle(this.project.lockCard.episodeTitle, nextNum);

    const inheritedLockCard: AssetLockCard = JSON.parse(
      JSON.stringify({
        ...this.project.lockCard,
        episodeTitle: nextTitle,
        updatedAt: new Date().toISOString(),
      })
    ) as AssetLockCard;

    const lastShot =
      this.project.shots[this.project.shots.length - 1] ?? null;
    const tailSceneName =
      inheritedLockCard.scenes.find((s) => s.id === lastShot?.sceneId)?.name ??
      inheritedLockCard.scenes[0]?.name ??
      '主场景 · 续场';
    const leadTag = inheritedLockCard.characters[0]?.tag ?? '老何';
    const secondTag = inheritedLockCard.characters[1]?.tag ?? '小周';
    const thirdTag =
      inheritedLockCard.characters[2]?.tag ?? secondTag;

    const defaultContinuationScript = `# ${tailSceneName}
${thirdTag}盯着${secondTag}手里的碗，追问了一句：“昨天刚签好的事，你怎么连眼神都变了？”
${secondTag}迅速放下勺子低头掩饰，指尖攥紧口袋里的工单：“昨晚没睡好，我这就出门上工。”
# ${inheritedLockCard.scenes[0]?.name ?? tailSceneName}
${leadTag}站在远处树影后看着手机未接来电，神情凝重低声自语：“才过半天……千万别露馅。”`;

    const nextScript =
      options?.scriptText?.trim() || defaultContinuationScript;

    const basePost = this.getPostProductionConfig();
    const defaultNextPost = createDefaultPostProductionConfig(nextTitle);
    const nextConfig: PipelineConfig = {
      ...JSON.parse(JSON.stringify(this.project.config)),
      postProduction: {
        ...basePost,
        titleCard: {
          ...defaultNextPost.titleCard,
          enabled: basePost.titleCard.enabled,
          episodeLabel: `第 ${nextNum} 集`,
        },
      },
    };

    // Scaffold initial continuation shots deterministically & locally (same as createDefaultEpisodeProject)
    // while preserving nextConfig.providerId for subsequent cloud AI breakdown and pipeline execution.
    const scaffoldProvider = resolvePipelineProvider('offline-simulator');
    const drafts = await scaffoldProvider.parseScriptToShots(
      nextScript,
      inheritedLockCard
    );

    const nextShots: PipelineShot[] = drafts.map((d, idx) => ({
      id: `shot-${idx + 1}`,
      shotNumber: idx + 1,
      sceneId: d.sceneId,
      characterIds: d.characterIds,
      speakerCharacterId: d.speakerCharacterId,
      shotSize: d.shotSize,
      cameraAngle: d.cameraAngle,
      cameraMovement: d.cameraMovement,
      focalLength: d.focalLength,
      durationSec: d.durationSec,
      blocking: d.blocking,
      actionDescription: d.actionDescription,
      dialogue: d.dialogue,
      seed: nextNum * 1000 + idx + 1,
      stages: {
        image: createEmptyStageState(
          'image',
          nextConfig.retryPolicy.maxAttempts
        ),
        video: createEmptyStageState(
          'video',
          nextConfig.retryPolicy.maxAttempts
        ),
        tts: createEmptyStageState('tts', nextConfig.retryPolicy.maxAttempts),
        subtitle: createEmptyStageState(
          'subtitle',
          nextConfig.retryPolicy.maxAttempts
        ),
      },
    }));

    const nextProject: EpisodeProject = {
      id: nextId,
      episodeNumber: nextNum,
      parentEpisodeId: this.project.id,
      incomingHandoff: handoff,
      scriptText: nextScript,
      config: nextConfig,
      lockCard: inheritedLockCard,
      shots: nextShots,
      ledger: [],
      isRunning: false,
      lastRunSummary: `已新建第 ${nextNum} 集工程：100% 继承上集 ${inheritedLockCard.characters.length} 名角色身份板/声纹、${inheritedLockCard.scenes.length} 处固定场景光位与四本连续性小账，并自动拆解 ${nextShots.length} 镜。`,
      synthesis: null,
      updatedAt: new Date().toISOString(),
    };

    this.project = nextProject;
    this.checkpointStore.save(this.project);
    this.checkpointStore.setActiveProjectId(this.project.id);
    this.broadcastSnapshot();
    return this.project;
  }

  public deleteEpisode(episodeId: string): EpisodeProject {
    if (this.project.isRunning) {
      throw new Error('当前剧集流水线正在运行中，请稍后再删除剧集');
    }
    this.checkpointStore.delete(episodeId);
    if (this.project.id === episodeId) {
      const fallback =
        this.checkpointStore.load('default-episode') ??
        createDefaultEpisodeProject();
      this.project = this.normalizeLoadedProject(fallback);
      this.checkpointStore.setActiveProjectId(this.project.id);
    }
    this.broadcastSnapshot();
    return this.project;
  }

  public importWorkbenchShots(
    records: WorkbenchImportShotInput[],
    mode: 'append' | 'replace' = 'append'
  ): EpisodeProject {
    if (this.project.isRunning) {
      throw new Error('流水线正在运行中，请等待完成后再导入光影工作台镜头');
    }
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('待导入的光影镜头列表为空');
    }
    const startNumber = mode === 'replace' ? 1 : this.project.shots.length + 1;
    const converted = convertWorkbenchShotsToPipelineShots(
      records,
      this.project.lockCard,
      startNumber,
      this.project.config.retryPolicy.maxAttempts
    );
    const merged =
      mode === 'replace' ? converted : [...this.project.shots, ...converted];
    this.project.shots = merged.map((s, idx) => ({
      ...s,
      shotNumber: idx + 1,
    }));
    this.project.synthesis = null;
    this.project.lastRunSummary =
      mode === 'replace'
        ? `已使用光影镜头台导入的 ${converted.length} 个六要素镜头替换当前分镜表。`
        : `已从光影镜头台追加导入 ${converted.length} 个六要素镜头（当前共 ${this.project.shots.length} 镜）。`;
    this.saveAndBroadcast();
    return this.project;
  }

  public resetToDefault(): EpisodeProject {
    if (this.project.isRunning) {
      throw new Error('流水线正在运行中，请等待当前批次完成后再重置');
    }
    this.project = createDefaultEpisodeProject();
    this.checkpointStore.setActiveProjectId(this.project.id);
    this.saveAndBroadcast();
    return this.project;
  }

  public updateConfig(partial: Partial<PipelineConfig>): EpisodeProject {
    const nextPost = partial.postProduction
      ? sanitizePostProductionConfig(
          partial.postProduction,
          this.getPostProductionConfig()
        )
      : this.getPostProductionConfig();
    const nextDialect =
      partial.promptDialect !== undefined
        ? sanitizePromptDialect(partial.promptDialect)
        : sanitizePromptDialect(this.project.config.promptDialect);
    const nextVisualTier =
      partial.visualQualityTier !== undefined
        ? sanitizeVisualQualityTier(partial.visualQualityTier)
        : sanitizeVisualQualityTier(this.project.config.visualQualityTier);
    this.project.config = {
      ...this.project.config,
      ...partial,
      promptDialect: nextDialect,
      visualQualityTier: nextVisualTier,
      concurrency: {
        ...this.project.config.concurrency,
        ...(partial.concurrency ?? {}),
      },
      retryPolicy: {
        ...this.project.config.retryPolicy,
        ...(partial.retryPolicy ?? {}),
      },
      postProduction: nextPost,
    };
    this.saveAndBroadcast();
    return this.project;
  }

  public async updatePostProductionAndRemaster(
    rawPostConfig: unknown,
    remasterNow = true
  ): Promise<EpisodeProject> {
    if (this.project.isRunning) {
      throw new Error('流水线正在执行中，请等待当前任务完成后再调整后期母带');
    }
    this.project.config.postProduction = sanitizePostProductionConfig(
      rawPostConfig,
      this.getPostProductionConfig()
    );
    if (remasterNow) {
      await this.synthesizeEpisode();
      const post = this.project.config.postProduction;
      const lutDesc =
        post.lutPreset === 'duanju_warm_80'
          ? '暖调短剧 3D LUT'
          : '原片直出色彩';
      this.project.lastRunSummary = `母带后期精修完成：已应用 ${lutDesc}、${post.targetLufs} LUFS 响度标准化${
        post.titleCard.enabled ? `与 ${post.titleCard.durationSec}s 黑底片名卡` : ''
      }（零模型调用花费）。`;
    }
    this.saveAndBroadcast();
    return this.project;
  }

  public updateLockCard(nextCard: AssetLockCard): EpisodeProject {
    this.project.lockCard = {
      ...nextCard,
      updatedAt: new Date().toISOString(),
    };
    this.saveAndBroadcast();
    return this.project;
  }

  public async parseScriptAndRebuildShots(
    scriptText: string
  ): Promise<EpisodeProject> {
    if (this.project.isRunning) {
      throw new Error('流水线正在运行中，请稍后再拆解新剧本');
    }
    const provider = resolvePipelineProvider(this.project.config.providerId);
    const drafts = await provider.parseScriptToShots(
      scriptText,
      this.project.lockCard
    );

    this.project.scriptText = scriptText;
    this.project.shots = drafts.map((d, idx) => ({
      id: `shot-${idx + 1}`,
      shotNumber: idx + 1,
      sceneId: d.sceneId,
      characterIds: d.characterIds,
      speakerCharacterId: d.speakerCharacterId,
      shotSize: d.shotSize,
      cameraAngle: d.cameraAngle,
      cameraMovement: d.cameraMovement,
      focalLength: d.focalLength,
      durationSec: d.durationSec,
      blocking: d.blocking,
      actionDescription: d.actionDescription,
      dialogue: d.dialogue,
      seed: 1001 + idx,
      stages: {
        image: createEmptyStageState(
          'image',
          this.project.config.retryPolicy.maxAttempts
        ),
        video: createEmptyStageState(
          'video',
          this.project.config.retryPolicy.maxAttempts
        ),
        tts: createEmptyStageState(
          'tts',
          this.project.config.retryPolicy.maxAttempts
        ),
        subtitle: createEmptyStageState(
          'subtitle',
          this.project.config.retryPolicy.maxAttempts
        ),
      },
    }));
    this.project.synthesis = null;
    this.project.lastRunSummary = `已根据本剧锁定卡拆解为 ${this.project.shots.length} 个标准分镜。`;
    this.saveAndBroadcast();
    return this.project;
  }

  public async updateSingleShot(
    shotId: string,
    patch: Partial<
      Pick<
        PipelineShot,
        | 'sceneId'
        | 'characterIds'
        | 'speakerCharacterId'
        | 'propIds'
        | 'deliveryMode'
        | 'shotSize'
        | 'cameraAngle'
        | 'cameraMovement'
        | 'focalLength'
        | 'durationSec'
        | 'blocking'
        | 'actionDescription'
        | 'dialogue'
        | 'seed'
        | 'simulateTransientFailures'
      >
    >,
    rerunMode: ShotRerunMode = 'save-only'
  ): Promise<EpisodeProject> {
    const shot = this.project.shots.find((s) => s.id === shotId);
    if (!shot) {
      throw new Error(`未找到镜头 ${shotId}`);
    }
    if (this.project.isRunning) {
      throw new Error('流水线正在执行中，请等待当前任务完成');
    }

    Object.assign(shot, patch);
    this.saveAndBroadcast();

    if (rerunMode === 'save-only') {
      return this.project;
    }

    let forceStages: PipelineStageName[] | undefined;
    if (rerunMode === 'force-image-video') {
      forceStages = ['image', 'video'];
    } else if (rerunMode === 'force-video-only') {
      forceStages = ['video'];
    } else if (rerunMode === 'force-tts-only') {
      forceStages = ['tts', 'subtitle'];
    }

    await this.runPipeline({ targetShotId: shotId, forceStages });
    return this.project;
  }

  public async selectStageVersion(
    shotId: string,
    stage: PipelineStageName,
    versionId: string
  ): Promise<EpisodeProject> {
    const shot = this.project.shots.find((s) => s.id === shotId);
    if (!shot) throw new Error(`未找到镜头 ${shotId}`);
    const st = shot.stages[stage];
    const found = st.versions.find((v) => v.versionId === versionId);
    if (!found) throw new Error(`未找到历史抽卡版本 ${versionId}`);

    st.activeVersionId = found.versionId;
    st.inputHash = found.inputHash;
    st.status = found.fromCache ? 'cached' : 'succeeded';
    st.updatedAt = new Date().toISOString();

    await this.synthesizeEpisode();
    this.saveAndBroadcast();
    return this.project;
  }

  public startBackgroundRun(options?: {
    targetShotId?: string;
    forceStages?: PipelineStageName[];
    forceAll?: boolean;
  }): boolean {
    if (this.project.isRunning || this.activeRunPromise) {
      return false;
    }
    this.activeRunPromise = this.runPipeline(options).finally(() => {
      this.activeRunPromise = null;
    });
    return true;
  }

  public async runPipeline(options?: {
    targetShotId?: string;
    forceStages?: PipelineStageName[];
    forceAll?: boolean;
  }): Promise<EpisodeProject> {
    if (this.project.isRunning) {
      return this.project;
    }

    this.project.isRunning = true;
    this.project.lastRunSummary = options?.targetShotId
      ? `正在增量重做镜头 #${
          this.project.shots.find((s) => s.id === options.targetShotId)?.shotNumber ?? ''
        }...`
      : '正在并发执行制片流水线...';
    this.saveAndBroadcast();

    const provider = resolvePipelineProvider(this.project.config.providerId);
    const imgSem = new AsyncSemaphore(this.project.config.concurrency.image);
    const vidSem = new AsyncSemaphore(this.project.config.concurrency.video);
    const ttsSem = new AsyncSemaphore(this.project.config.concurrency.tts);

    const targetShots = options?.targetShotId
      ? this.project.shots.filter((s) => s.id === options.targetShotId)
      : this.project.shots;

    const forceList: PipelineStageName[] | undefined = options?.forceAll
      ? ['image', 'video', 'tts', 'subtitle']
      : options?.forceStages;

    let executedStages = 0;
    let cacheHitStages = 0;
    let failedStages = 0;

    try {
      const activeDialect = sanitizePromptDialect(
        this.project.config.promptDialect
      );
      const activeVisualTier = sanitizeVisualQualityTier(
        this.project.config.visualQualityTier
      );

      await Promise.all(
        targetShots.map(async (shot) => {
          const compiled = compileShotConsistencyPayload(
            shot,
            this.project.lockCard,
            this.project.config.providerId,
            {
              promptDialect: activeDialect,
              visualQualityTier: activeVisualTier,
            }
          );

          const dirty = determineDirtyOrPendingStages(shot, compiled, forceList);
          if (dirty.length === 0) {
            return;
          }

          for (const stName of dirty) {
            shot.stages[stName].status = 'queued';
            shot.stages[stName].lastError = null;
            shot.stages[stName].maxAttempts =
              this.project.config.retryPolicy.maxAttempts;
          }
          this.saveAndBroadcast();

          // Visual branch (Image -> Video) and Audio branch (TTS -> Subtitle) run concurrently!
          const visualBranch = async () => {
            let keyframeBuffer: Buffer | null = null;

            if (dirty.includes('image')) {
              const res = await this.executeMediaStage({
                shot,
                stage: 'image',
                inputHash: compiled.hashes.imageInputHash,
                semaphore: imgSem,
                forceBypassCache: Boolean(
                  forceList?.includes('image') && options?.forceAll !== true && options?.targetShotId
                ),
                generator: () =>
                  provider.generateKeyframeImage({
                    shot,
                    lockCard: this.project.lockCard,
                    compiled,
                    workDir: this.runtimeDir,
                    customHttpEndpoint: this.project.config.customHttpEndpoint,
                    promptDialect: activeDialect,
                    visualQualityTier: activeVisualTier,
                  }),
              });
              if (!res.ok) {
                failedStages += 1;
                if (dirty.includes('video')) {
                  shot.stages.video.status = 'skipped';
                  shot.stages.video.lastError = '上游首帧生图未完成，已暂停本镜生视频';
                }
                return;
              }
              if (res.fromCache) cacheHitStages += 1;
              else executedStages += 1;
              keyframeBuffer = res.buffer;
            } else {
              // Load existing cached keyframe buffer for downstream video stage
              const hit = this.mediaCache.lookup('image', shot.stages.image.inputHash);
              if (hit && fs.existsSync(hit.filePath)) {
                keyframeBuffer = fs.readFileSync(hit.filePath);
              }
            }

            if (dirty.includes('video')) {
              const kf = keyframeBuffer ?? Buffer.from('<svg/>', 'utf8');
              const res = await this.executeMediaStage({
                shot,
                stage: 'video',
                inputHash: compiled.hashes.videoInputHash,
                semaphore: vidSem,
                forceBypassCache: false,
                generator: () =>
                  provider.generateShotVideo(
                    {
                      shot,
                      lockCard: this.project.lockCard,
                      compiled,
                      workDir: this.runtimeDir,
                      customHttpEndpoint: this.project.config.customHttpEndpoint,
                      promptDialect: activeDialect,
                      visualQualityTier: activeVisualTier,
                    },
                    kf
                  ),
              });
              if (!res.ok) {
                failedStages += 1;
                return;
              }
              if (res.fromCache) cacheHitStages += 1;
              else executedStages += 1;
            }
          };

          const audioBranch = async () => {
            const hasDialogue = shot.dialogue.trim().length > 0;
            if (!hasDialogue) {
              shot.stages.tts.status = 'skipped';
              shot.stages.tts.inputHash = compiled.hashes.ttsInputHash;
              shot.stages.tts.lastError = null;
            } else if (dirty.includes('tts')) {
              const res = await this.executeMediaStage({
                shot,
                stage: 'tts',
                inputHash: compiled.hashes.ttsInputHash,
                semaphore: ttsSem,
                forceBypassCache: false,
                generator: () =>
                  provider.generateDialogueAudio({
                    shot,
                    lockCard: this.project.lockCard,
                    compiled,
                    workDir: this.runtimeDir,
                    customHttpEndpoint: this.project.config.customHttpEndpoint,
                  }),
              });
              if (!res.ok) {
                failedStages += 1;
                return;
              }
              if (res.fromCache) cacheHitStages += 1;
              else executedStages += 1;
            }

            if (dirty.includes('subtitle')) {
              const subHash = `${compiled.hashes.ttsInputHash}:${shot.durationSec}`;
              const subVersion: StageArtifactVersion = {
                versionId: `v-sub-${Date.now()}`,
                createdAt: new Date().toISOString(),
                inputHash: subHash,
                providerId: this.project.config.providerId,
                seed: shot.seed,
                fromCache: false,
                costUsd: 0,
                durationMs: 1,
                mediaUrl: '',
                mimeType: 'text/plain',
                summary: hasDialogue
                  ? `字幕对齐：${shot.dialogue.trim()}`
                  : '无台词空镜时间轴占位',
              };
              shot.stages.subtitle.status = 'succeeded';
              shot.stages.subtitle.inputHash = subHash;
              shot.stages.subtitle.attempts = 1;
              shot.stages.subtitle.lastError = null;
              shot.stages.subtitle.versions.unshift(subVersion);
              shot.stages.subtitle.activeVersionId = subVersion.versionId;
              shot.stages.subtitle.updatedAt = new Date().toISOString();
            }
          };

          await Promise.all([visualBranch(), audioBranch()]);
          this.saveAndBroadcast();
        })
      );

      await this.synthesizeEpisode();

      if (failedStages > 0) {
        this.project.lastRunSummary = `执行结束：新生成 ${executedStages} 项，缓存复用 ${cacheHitStages} 项，仍有 ${failedStages} 项失败（可排查后点击「从断点续跑」）。`;
      } else {
        this.project.lastRunSummary = `流水线完成：新生成 ${executedStages} 项，SHA-256 缓存秒级复用 ${cacheHitStages} 项，全集字幕与成片已同步合成。`;
      }
    } finally {
      this.project.isRunning = false;
      this.saveAndBroadcast();
    }

    return this.project;
  }

  private async executeMediaStage(params: {
    shot: PipelineShot;
    stage: 'image' | 'video' | 'tts';
    inputHash: string;
    semaphore: AsyncSemaphore;
    forceBypassCache: boolean;
    generator: () => Promise<{
      buffer: Buffer;
      mimeType: string;
      extension: string;
      estimatedCostUsd: number;
      summary: string;
    }>;
  }): Promise<{ ok: boolean; fromCache: boolean; buffer: Buffer | null }> {
    const { shot, stage, inputHash, semaphore, forceBypassCache, generator } = params;
    const st = shot.stages[stage];

    return semaphore.run(async () => {
      const t0 = Date.now();

      if (!forceBypassCache) {
        const hit = this.mediaCache.lookup(stage, inputHash);
        if (hit && fs.existsSync(hit.filePath)) {
          const buf = fs.readFileSync(hit.filePath);
          const measuredSec =
            stage === 'tts' ? (parseWavDurationSec(buf) ?? undefined) : undefined;
          const mediaUrl = `/api/pipeline/media/${encodeURIComponent(hit.fileName)}`;
          const existingVer = st.versions.find((v) => v.inputHash === inputHash);
          if (existingVer && measuredSec && !existingVer.mediaDurationSec) {
            existingVer.mediaDurationSec = measuredSec;
          }
          const ver: StageArtifactVersion = existingVer ?? {
            versionId: `v-${stage}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            createdAt: new Date().toISOString(),
            inputHash,
            providerId: this.project.config.providerId,
            seed: shot.seed,
            fromCache: true,
            costUsd: 0,
            durationMs: Date.now() - t0,
            mediaDurationSec: measuredSec,
            mediaUrl,
            mimeType: hit.mimeType,
            summary: `缓存命中复用 · ${hit.summary}`,
          };
          if (!existingVer) {
            st.versions.unshift(ver);
          }
          st.activeVersionId = ver.versionId;
          st.inputHash = inputHash;
          st.status = 'cached';
          st.attempts = 1;
          st.lastError = null;
          st.updatedAt = new Date().toISOString();

          this.project.ledger.unshift(
            createCostLedgerEntry({
              shotNumber: shot.shotNumber,
              stage,
              providerId: this.project.config.providerId,
              inputHash,
              cacheHit: true,
              standardCostUsd: hit.standardCostUsd,
              latencyMs: Date.now() - t0,
            })
          );
          this.saveAndBroadcast();
          return { ok: true, fromCache: true, buffer: buf };
        }
      }

      st.status = 'running';
      st.attempts = 1;
      st.lastError = null;
      st.updatedAt = new Date().toISOString();
      this.saveAndBroadcast();

      try {
        const { result, attempts } = await executeWithExponentialBackoff(
          async (attempt) => {
            st.attempts = attempt;
            if (attempt > 1) {
              st.status = 'retrying';
            }
            return generator();
          },
          {
            maxAttempts: this.project.config.retryPolicy.maxAttempts,
            baseDelayMs: this.project.config.retryPolicy.baseDelayMs,
            onRetry: (attempt, nextDelayMs, err) => {
              st.status = 'retrying';
              st.attempts = attempt;
              st.lastError = `第 ${attempt} 次尝试遇到临时异常（${err.message}），${nextDelayMs}ms 后自动重试...`;
              st.updatedAt = new Date().toISOString();
              this.saveAndBroadcast();
            },
          }
        );

        const stored = this.mediaCache.put({
          stage,
          inputHash,
          buffer: result.buffer,
          mimeType: result.mimeType,
          extension: result.extension,
          standardCostUsd: result.estimatedCostUsd,
          summary: result.summary,
        });

        const latencyMs = Date.now() - t0;
        const measuredSec =
          stage === 'tts'
            ? (parseWavDurationSec(result.buffer) ?? undefined)
            : undefined;
        const mediaUrl = `/api/pipeline/media/${encodeURIComponent(stored.fileName)}`;
        const ver: StageArtifactVersion = {
          versionId: `v-${stage}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          createdAt: new Date().toISOString(),
          inputHash,
          providerId: this.project.config.providerId,
          seed: shot.seed,
          fromCache: false,
          costUsd: result.estimatedCostUsd,
          durationMs: latencyMs,
          mediaDurationSec: measuredSec,
          mediaUrl,
          mimeType: result.mimeType,
          summary: result.summary,
        };

        st.versions.unshift(ver);
        st.activeVersionId = ver.versionId;
        st.inputHash = inputHash;
        st.status = 'succeeded';
        st.attempts = attempts;
        st.lastError = null;
        st.updatedAt = new Date().toISOString();

        this.project.ledger.unshift(
          createCostLedgerEntry({
            shotNumber: shot.shotNumber,
            stage,
            providerId: this.project.config.providerId,
            inputHash,
            cacheHit: false,
            standardCostUsd: result.estimatedCostUsd,
            latencyMs,
          })
        );
        this.saveAndBroadcast();
        return { ok: true, fromCache: false, buffer: result.buffer };
      } catch (rawErr) {
        const err = rawErr instanceof Error ? rawErr : new Error(String(rawErr));
        const attemptsMade =
          (err as Error & { attemptsMade?: number }).attemptsMade ?? st.attempts;
        st.status = 'failed';
        st.attempts = attemptsMade;
        st.lastError = err.message;
        st.updatedAt = new Date().toISOString();
        this.saveAndBroadcast();
        return { ok: false, fromCache: false, buffer: null };
      }
    });
  }

  public async synthesizeEpisode(): Promise<EpisodeSynthesisResult | null> {
    const readyShots = this.project.shots.filter((s) => {
      const imgOk =
        s.stages.image.status === 'succeeded' || s.stages.image.status === 'cached';
      const vidOk =
        s.stages.video.status === 'succeeded' || s.stages.video.status === 'cached';
      return imgOk && vidOk;
    });

    if (readyShots.length === 0) {
      return null;
    }

    const postConfig = this.getPostProductionConfig();
    const titleOffsetSec = postConfig.titleCard.enabled
      ? postConfig.titleCard.durationSec
      : 0;

    let storyCursorSec = 0;
    let srtIndex = 1;
    const storySrtBlocks: string[] = [];
    const storyDurationsSec: number[] = [];
    const timeline: EpisodeSynthesisResult['shotTimeline'] = [];
    const segmentMp4Files: MasterSegmentInput[] = [];

    for (const shot of readyShots) {
      const imgVer = shot.stages.image.versions.find(
        (v) => v.versionId === shot.stages.image.activeVersionId
      );
      const vidVer = shot.stages.video.versions.find(
        (v) => v.versionId === shot.stages.video.activeVersionId
      );
      const ttsVer = shot.stages.tts.versions.find(
        (v) => v.versionId === shot.stages.tts.activeVersionId
      );

      let aFile: string | null = null;
      let actualAudioSec: number | null = null;
      if (shot.dialogue.trim() && ttsVer?.mediaUrl) {
        const aName = decodeURIComponent(path.basename(ttsVer.mediaUrl));
        aFile = this.mediaCache.resolveMediaFile(aName)?.filePath ?? null;
        if (ttsVer.mediaDurationSec && ttsVer.mediaDurationSec > 0) {
          actualAudioSec = ttsVer.mediaDurationSec;
        } else if (aFile && fs.existsSync(aFile)) {
          actualAudioSec = parseWavDurationSec(fs.readFileSync(aFile));
          if (actualAudioSec && ttsVer) {
            ttsVer.mediaDurationSec = actualAudioSec;
          }
        }
      }

      const cal = calibrateSegmentDurationSec(shot.durationSec, actualAudioSec);
      storyDurationsSec.push(cal.effectiveDurationSec);

      const storyStartSec = storyCursorSec;
      const storyEndSec = Number(
        (storyCursorSec + cal.effectiveDurationSec).toFixed(3)
      );
      storyCursorSec = storyEndSec;

      const masterStartSec = Number(
        (storyStartSec + titleOffsetSec).toFixed(3)
      );
      const masterEndSec = Number((storyEndSec + titleOffsetSec).toFixed(3));

      const speaker =
        this.project.lockCard.characters.find(
          (c) => c.id === shot.speakerCharacterId
        )?.tag ?? null;

      if (shot.dialogue.trim()) {
        const delivery = shot.deliveryMode ?? 'spoken';
        const modeTag =
          delivery === 'inner_monologue'
            ? '（心声）'
            : delivery === 'offscreen'
              ? '（画外音）'
              : '';
        const prefix = speaker ? `${speaker}${modeTag}：` : '';
        const storySrtEndSec = Number(
          (storyStartSec + cal.subtitleEndOffsetSec).toFixed(3)
        );
        storySrtBlocks.push(
          `${srtIndex}\n${formatSrtTimestamp(
            storyStartSec
          )} --> ${formatSrtTimestamp(
            storySrtEndSec
          )}\n${prefix}${shot.dialogue.trim()}`
        );
        srtIndex += 1;
      }

      timeline.push({
        shotId: shot.id,
        shotNumber: shot.shotNumber,
        startSec: masterStartSec,
        endSec: masterEndSec,
        plannedDurationSec: shot.durationSec,
        audioDurationSec: actualAudioSec,
        durationExtendedByTts: cal.extendedByTts,
        imageUrl: imgVer?.mediaUrl ?? '',
        videoUrl: vidVer?.mediaUrl ?? '',
        audioUrl: shot.dialogue.trim() ? (ttsVer?.mediaUrl ?? null) : null,
        dialogue: shot.dialogue.trim(),
        speakerTag: speaker,
      });

      if (vidVer?.mediaUrl && vidVer.mimeType === 'video/mp4') {
        const vName = decodeURIComponent(path.basename(vidVer.mediaUrl));
        const vResolved = this.mediaCache.resolveMediaFile(vName);
        if (vResolved) {
          segmentMp4Files.push({
            shotNumber: shot.shotNumber,
            videoFile: vResolved.filePath,
            audioFile: aFile,
            plannedVideoSec: shot.durationSec,
            effectiveDurationSec: cal.effectiveDurationSec,
            extendedByTts: cal.extendedByTts,
          });
        }
      }
    }

    const storySrtContent = storySrtBlocks.join('\n\n');
    const srtContent = shiftSrtTimestamps(storySrtContent, titleOffsetSec);
    const totalDurationSec = Number(
      (storyCursorSec + titleOffsetSec).toFixed(3)
    );

    const houqiPlan = buildHouqiPlanObject({
      lockCard: this.project.lockCard,
      postConfig,
      readyShots,
      storyDurationsSec,
    });

    const ffmpegOk = await checkFfmpegAvailable();
    let ffmpegRenderedMp4Url: string | null = null;
    let loudnessReport: LoudnessTelemetry | undefined;

    if (ffmpegOk && segmentMp4Files.length === readyShots.length) {
      try {
        const rendered = await renderMasterEpisodeWithFfmpeg({
          rootDir: this.workspaceRootDir,
          runtimeDir: this.runtimeDir,
          mediaCacheDir: this.mediaCache.directory,
          aspectRatio: this.project.lockCard.aspectRatio,
          postConfig,
          segments: segmentMp4Files,
          shiftedSrtContent: srtContent,
        });
        loudnessReport = rendered.loudnessReport;
        if (rendered.finalFileName) {
          ffmpegRenderedMp4Url = `/api/pipeline/media/${encodeURIComponent(
            rendered.finalFileName
          )}`;
        }
      } catch {
        // Graceful fallback to timeline metadata if FFmpeg synthesis encounters an environment error
      }
    }

    const synthesis: EpisodeSynthesisResult = {
      completedAt: new Date().toISOString(),
      totalDurationSec,
      srtContent,
      storySrtContent,
      titleCardDurationSec: titleOffsetSec,
      appliedPostProduction: postConfig,
      loudnessReport,
      houqiPlanJson: JSON.stringify(houqiPlan, null, 2),
      ffmpegRenderedMp4Url,
      ffmpegAvailable: ffmpegOk,
      shotTimeline: timeline,
    };

    this.project.synthesis = synthesis;
    return synthesis;
  }

  public async exportPostProductionZip(): Promise<{
    buffer: Buffer;
    fileName: string;
  }> {
    if (!this.project.synthesis) {
      const generated = await this.synthesizeEpisode();
      if (!generated) {
        throw new Error('当前尚无已完成生图与生视频的镜头，请先启动流水线生成素材');
      }
      this.checkpointStore.save(this.project);
    }

    const synthesis = this.project.synthesis;
    if (!synthesis) {
      throw new Error('尚未生成可导出的成片工程');
    }

    const postConfig =
      synthesis.appliedPostProduction ?? this.getPostProductionConfig();

    const readyShots = this.project.shots.filter((s) => {
      const imgOk =
        s.stages.image.status === 'succeeded' || s.stages.image.status === 'cached';
      const vidOk =
        s.stages.video.status === 'succeeded' || s.stages.video.status === 'cached';
      return imgOk && vidOk;
    });

    const segments: MasterSegmentInput[] = [];
    const perShotRawWavFiles: Array<{ shotNumber: number; filePath: string }> = [];

    for (const shot of readyShots) {
      const vidVer = shot.stages.video.versions.find(
        (v) => v.versionId === shot.stages.video.activeVersionId
      );
      const ttsVer = shot.stages.tts.versions.find(
        (v) => v.versionId === shot.stages.tts.activeVersionId
      );

      let aFile: string | null = null;
      let actualAudioSec: number | null = null;
      if (shot.dialogue.trim() && ttsVer?.mediaUrl) {
        const aName = decodeURIComponent(path.basename(ttsVer.mediaUrl));
        aFile = this.mediaCache.resolveMediaFile(aName)?.filePath ?? null;
        if (aFile && fs.existsSync(aFile)) {
          perShotRawWavFiles.push({
            shotNumber: shot.shotNumber,
            filePath: aFile,
          });
          actualAudioSec =
            ttsVer.mediaDurationSec ?? parseWavDurationSec(fs.readFileSync(aFile));
        }
      }

      const cal = calibrateSegmentDurationSec(shot.durationSec, actualAudioSec);
      if (vidVer?.mediaUrl && vidVer.mimeType === 'video/mp4') {
        const vName = decodeURIComponent(path.basename(vidVer.mediaUrl));
        const vResolved = this.mediaCache.resolveMediaFile(vName);
        if (vResolved) {
          segments.push({
            shotNumber: shot.shotNumber,
            videoFile: vResolved.filePath,
            audioFile: aFile,
            plannedVideoSec: shot.durationSec,
            effectiveDurationSec: cal.effectiveDurationSec,
            extendedByTts: cal.extendedByTts,
          });
        }
      }
    }

    let perShotMuxedFiles: Array<{ shotNumber: number; filePath: string }> = [];
    const ffmpegOk = await checkFfmpegAvailable();
    if (ffmpegOk && segments.length === readyShots.length) {
      const rendered = await renderMasterEpisodeWithFfmpeg({
        rootDir: this.workspaceRootDir,
        runtimeDir: this.runtimeDir,
        mediaCacheDir: this.mediaCache.directory,
        aspectRatio: this.project.lockCard.aspectRatio,
        postConfig,
        segments,
        shiftedSrtContent: synthesis.srtContent,
      });
      perShotMuxedFiles = rendered.perShotMuxedFiles.map((fp, idx) => ({
        shotNumber: segments[idx].shotNumber,
        filePath: fp,
      }));
    } else {
      perShotMuxedFiles = segments.map((seg) => ({
        shotNumber: seg.shotNumber,
        filePath: seg.videoFile,
      }));
    }

    let masterMp4Path: string | null = null;
    if (synthesis.ffmpegRenderedMp4Url) {
      const mName = decodeURIComponent(
        path.basename(synthesis.ffmpegRenderedMp4Url)
      );
      masterMp4Path = this.mediaCache.resolveMediaFile(mName)?.filePath ?? null;
    }

    const zipBuffer = buildPostProductionZipBuffer({
      rootDir: this.workspaceRootDir,
      lockCard: this.project.lockCard,
      postConfig,
      synthesis,
      perShotMuxedFiles,
      perShotRawWavFiles,
      masterMp4Path,
    });

    const safeEpisodeSlug =
      this.project.lockCard.episodeTitle
        .replace(/[^\w\u4e00-\u9fa5_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'episode';

    return {
      buffer: zipBuffer,
      fileName: `${safeEpisodeSlug}_后期剪映工程包.zip`,
    };
  }
}
