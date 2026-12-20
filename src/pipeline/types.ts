export type PipelineStageName = 'image' | 'video' | 'tts' | 'subtitle';

export type StageRunStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'retrying'
  | 'cached'
  | 'succeeded'
  | 'failed'
  | 'skipped';

export type AdapterProviderId =
  | 'offline-simulator'
  | 'gemini-hybrid'
  | 'minimax-h3'
  | 'custom-http';

export interface VoicePersonaConfig {
  voiceId: 'Charon' | 'Kore' | 'Puck' | 'Fenrir' | 'Zephyr';
  speakingRate: number;
  stylePrompt: string;
}

export interface CharacterAsset {
  id: string;
  tag: string;
  aliases: string[];
  wardrobeLock: string;
  appearanceNote: string;
  paletteHex: string;
  referenceImageDataUrl: string;
  voiceConfig: VoicePersonaConfig;
  fingerprint?: string;
}

export interface SceneAsset {
  id: string;
  name: string;
  lightingLock: string;
  axisLock: string;
  surfaceLock?: string;
  backdropHex: string;
  referenceImageDataUrl: string;
  fingerprint?: string;
}

export type DialogueDeliveryMode = 'spoken' | 'inner_monologue' | 'offscreen';

export interface PropAsset {
  id: string;
  name: string;
  aliases?: string[];
  materialAndScale: string;
  defaultOwnerId: string;
  entryShotNumber?: number;
  exitShotNumber?: number;
  referenceImageDataUrl?: string;
  fingerprint?: string;
}

export interface AssetLockCard {
  id: string;
  episodeTitle: string;
  aspectRatio: '9:16' | '16:9';
  globalStyleLock: string;
  negativeGuardLock: string;
  characters: CharacterAsset[];
  scenes: SceneAsset[];
  props: PropAsset[];
  updatedAt: string;
}

export interface ReferenceBindingSlot {
  slotLabel: string;
  assetId: string;
  assetType: 'character' | 'scene' | 'prop';
  roleInstruction: string;
  imageDataUrl: string;
  fingerprint: string;
}

export interface ConsistencyIssue {
  code:
    | 'MISSING_CHARACTER_REF'
    | 'UNANCHORED_SVG_PLACEHOLDER'
    | 'MISSING_SCENE_LOCK'
    | 'MISSING_PROP_SCALE'
    | 'DIALOGUE_CAMERA_MOTION'
    | 'APPEARANCE_REDUNDANCY'
    | 'ALIAS_NORMALIZED'
    | 'COSTAR_CLOSED_MOUTH_LOCKED';
  severity: 'warning' | 'info';
  message: string;
}

export interface StoryboardDiagnosticIssue {
  code:
    | 'CONSECUTIVE_SAME_SHOT_SIZE'
    | 'LONG_DIALOGUE_NEEDS_REACTION_CUT'
    | 'SHOT_DURATION_OVER_LIMIT'
    | 'OPENING_HOOK_TOO_STATIC'
    | 'DIALOGUE_CAMERA_NOT_LOCKED'
    | 'INNER_MONOLOGUE_MOUTH_CONFLICT'
    | 'REVERSE_TRIGGER_TABLETOP_NEGATIVES'
    | 'FLASH_CUT_OVER_TRIMMED';
  severity: 'warning' | 'info';
  shotNumbers: number[];
  message: string;
  suggestion: string;
}

export type PromptDialectId =
  | 'universal-7layer'
  | 'seedance-2.5'
  | 'seedance-2.5-short'
  | 'h3-official';

export type VisualQualityTier = 'draft-economy' | 'multimodal-pro';

export interface DialectPromptBundle {
  'universal-7layer': string;
  'seedance-2.5': string;
  'seedance-2.5-short': string;
  'h3-official': string;
}

export interface MaterialSegmentGroup {
  segmentId: string;
  segmentIndex: number;
  sceneId: string;
  sceneName: string;
  shotIds: string[];
  shotNumbers: number[];
  totalDurationSec: number;
  spokenLineCount: number;
  summaryLine: string;
  splitReason: string;
  speakListenNote: string;
  referenceSlots: ReferenceBindingSlot[];
  platformHint: string;
  dialectPrompts: DialectPromptBundle;
}

export interface CompiledConsistencyPayload {
  shotId: string;
  normalizedBlocking: string;
  normalizedAction: string;
  positiveKeepClause?: string;
  activePropIds: string[];
  referenceSlots: ReferenceBindingSlot[];
  compiledImagePrompt: string;
  compiledVideoPrompt: string;
  dialectPrompts?: DialectPromptBundle;
  compiledTtsText: string;
  speakerVoice: VoicePersonaConfig | null;
  speakerTag: string | null;
  issues: ConsistencyIssue[];
  hashes: {
    imageInputHash: string;
    videoInputHash: string;
    ttsInputHash: string;
  };
}

export interface StageArtifactVersion {
  versionId: string;
  createdAt: string;
  inputHash: string;
  providerId: AdapterProviderId;
  seed: number;
  fromCache: boolean;
  costUsd: number;
  durationMs: number;
  mediaDurationSec?: number;
  mediaUrl: string;
  mimeType: string;
  summary: string;
}

export interface ShotStageState {
  stage: PipelineStageName;
  status: StageRunStatus;
  inputHash: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  activeVersionId: string | null;
  versions: StageArtifactVersion[];
  updatedAt: string;
}

export interface PipelineShot {
  id: string;
  shotNumber: number;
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
  seed: number;
  simulateTransientFailures?: number;
  stages: Record<PipelineStageName, ShotStageState>;
}

export interface CostLedgerEntry {
  id: string;
  timestamp: string;
  shotNumber: number;
  stage: PipelineStageName | 'script-parse' | 'synthesis';
  providerId: AdapterProviderId;
  inputHash: string;
  cacheHit: boolean;
  chargedUsd: number;
  savedUsd: number;
  latencyMs: number;
}

export type LutPresetId = 'duanju_warm_80' | 'neutral_clean';

export type SubtitleDeliveryMode = 'soft' | 'burned';

export interface TitleCardConfig {
  enabled: boolean;
  seriesName: string;
  episodeName: string;
  episodeLabel: string;
  durationSec: number;
}

export interface PostProductionConfig {
  lutPreset: LutPresetId;
  enableSharpenAndGrain: boolean;
  enableFadeInOut: boolean;
  targetLufs: number;
  subtitleMode: SubtitleDeliveryMode;
  titleCard: TitleCardConfig;
}

export interface LoudnessTelemetry {
  integratedLufs: number | null;
  truePeakDb: number | null;
  targetLufs: number;
  limiterCeilingDb: number;
  withinSpec: boolean;
}

export interface EpisodeSynthesisResult {
  completedAt: string;
  totalDurationSec: number;
  srtContent: string;
  storySrtContent?: string;
  titleCardDurationSec?: number;
  appliedPostProduction?: PostProductionConfig;
  loudnessReport?: LoudnessTelemetry;
  houqiPlanJson: string;
  ffmpegRenderedMp4Url: string | null;
  ffmpegAvailable: boolean;
  shotTimeline: Array<{
    shotId: string;
    shotNumber: number;
    startSec: number;
    endSec: number;
    plannedDurationSec?: number;
    audioDurationSec?: number | null;
    durationExtendedByTts?: boolean;
    imageUrl: string;
    videoUrl: string;
    audioUrl: string | null;
    dialogue: string;
    speakerTag: string | null;
  }>;
}

export interface PipelineConfig {
  providerId: AdapterProviderId;
  promptDialect?: PromptDialectId;
  visualQualityTier?: VisualQualityTier;
  customHttpEndpoint: string;
  concurrency: {
    image: number;
    video: number;
    tts: number;
  };
  retryPolicy: {
    maxAttempts: number;
    baseDelayMs: number;
  };
  postProduction?: PostProductionConfig;
}

export interface EpisodeSummaryMeta {
  id: string;
  episodeNumber: number;
  episodeTitle: string;
  shotCount: number;
  completedShotCount: number;
  hasSynthesis: boolean;
  updatedAt: string;
}

export interface ContinuityCharacterStateRow {
  characterId: string;
  characterTag: string;
  lastSceneName: string;
  lastBlockingAndProps: string;
  wardrobeLock: string;
  moodAndSituation: string;
}

export interface ContinuityKnowledgeRow {
  characterId: string;
  characterTag: string;
  knownFacts: string;
  unknownOrMisbelieved: string;
  sourceEvidence: string;
}

export interface ContinuityForeshadowRow {
  hookSummary: string;
  plantedInEpisode: number;
  expectedPayoffEpisode: string;
}

export interface ContinuityHandoffPack {
  seriesName: string;
  fromEpisodeId: string;
  fromEpisodeNumber: number;
  fromEpisodeTitle: string;
  generatedAt: string;
  lockedFactsLedger: string[];
  characterStateLedger: ContinuityCharacterStateRow[];
  knowledgeLedger: ContinuityKnowledgeRow[];
  foreshadowLedger: ContinuityForeshadowRow[];
  nextEpisodeQuestions: string[];
  assetRegistrySummary: {
    characters: string[];
    scenes: string[];
    props: string[];
  };
  recentLockUpdatesNote: string;
  markdownDocument: string;
}

export interface WorkbenchImportShotInput {
  shotSizeLabel: string;
  angleLabel: string;
  movementLabel: string;
  focalLength: string;
  durationSec: number;
  hasDialogue: boolean;
  prompt: string;
  notes: string;
}

export interface EpisodeProject {
  id: string;
  episodeNumber?: number;
  parentEpisodeId?: string | null;
  incomingHandoff?: ContinuityHandoffPack | null;
  scriptText: string;
  config: PipelineConfig;
  lockCard: AssetLockCard;
  shots: PipelineShot[];
  ledger: CostLedgerEntry[];
  isRunning: boolean;
  lastRunSummary: string;
  synthesis: EpisodeSynthesisResult | null;
  updatedAt: string;
}

