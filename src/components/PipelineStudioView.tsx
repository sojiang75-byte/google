import React, { useCallback, useEffect, useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FilePlus2,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { EpisodeCostSummary } from '../pipeline/cacheAndCost';
import { formatNextEpisodeTitle, inferEpisodeNumber } from '../pipeline/continuityHandoff';
import type { ShotRerunMode } from '../pipeline/orchestrator';
import { PROMPT_DIALECT_LABELS } from '../pipeline/promptDialects';
import { computeEffectiveShotTrimWindow } from '../pipeline/shotGuardrails';
import type {
  AdapterProviderId,
  AssetLockCard,
  CompiledConsistencyPayload,
  ContinuityHandoffPack,
  EpisodeProject,
  EpisodeSummaryMeta,
  MaterialSegmentGroup,
  PipelineConfig,
  PipelineShot,
  PipelineStageName,
  PostProductionConfig,
  PromptDialectId,
  ShotStageState,
  StoryboardDiagnosticIssue,
  VisualQualityTier,
} from '../pipeline/types';
import { triggerIframeSafeDownload } from '../utils/chunkedMediaDownload';
import { PipelineEpisodePlayer } from './PipelineEpisodePlayer';
import { PipelineLockCardPanel } from './PipelineLockCardPanel';
import { PipelineShotDrawer } from './PipelineShotDrawer';

interface ProjectSnapshotResponse {
  project: EpisodeProject;
  episodes?: EpisodeSummaryMeta[];
  continuityHandoff?: ContinuityHandoffPack;
  compiledByShotId: Record<string, CompiledConsistencyPayload>;
  materialSegments?: MaterialSegmentGroup[];
  storyboardDiagnostics?: StoryboardDiagnosticIssue[];
  costSummary: EpisodeCostSummary;
}

export interface IncomingScriptHandoff {
  id: string;
  title: string;
  scriptText: string;
}

interface PipelineStudioViewProps {
  incomingScriptPayload?: IncomingScriptHandoff | null;
  onConsumeIncomingScript?: () => void;
  crossModuleNotice?: string | null;
  onDismissCrossModuleNotice?: () => void;
}

const STAGE_STATUS_TEXT: Record<
  ShotStageState['status'],
  { label: string; colorClass: string }
> = {
  idle: { label: '待运行', colorClass: 'text-slate-500' },
  queued: { label: '排队中', colorClass: 'text-slate-600' },
  running: { label: '生成中', colorClass: 'text-blue-700 font-medium' },
  retrying: { label: '退避重试中', colorClass: 'text-amber-700 font-medium' },
  cached: { label: '缓存复用', colorClass: 'text-teal-700 font-medium' },
  succeeded: { label: '已完成', colorClass: 'text-emerald-700 font-medium' },
  failed: { label: '失败待续跑', colorClass: 'text-red-700 font-medium' },
  skipped: { label: '已跳过', colorClass: 'text-slate-400' },
};

export const PipelineStudioView: React.FC<PipelineStudioViewProps> = ({
  incomingScriptPayload,
  onConsumeIncomingScript,
  crossModuleNotice,
  onDismissCrossModuleNotice,
}) => {
  const [snapshot, setSnapshot] = useState<ProjectSnapshotResponse | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scriptOpen, setScriptOpen] = useState(false);
  const [scriptDraft, setScriptDraft] = useState('');
  const [parsingScript, setParsingScript] = useState(false);
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});
  const [matrixTab, setMatrixTab] = useState<'per-shot' | 'material-segments'>(
    'per-shot'
  );
  const [copiedSegmentKey, setCopiedSegmentKey] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  // Multi-Episode & Continuity Handoff Pack (四本小账) UI state
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffTab, setHandoffTab] = useState<
    'facts' | 'states' | 'knowledge' | 'foreshadow' | 'markdown'
  >('states');
  const [copiedHandoff, setCopiedHandoff] = useState(false);
  const [createNextOpen, setCreateNextOpen] = useState(false);
  const [nextEpTitleDraft, setNextEpTitleDraft] = useState('');
  const [nextEpScriptDraft, setNextEpScriptDraft] = useState('');
  const [creatingEpisode, setCreatingEpisode] = useState(false);
  const [glmDirectorHint, setGlmDirectorHint] = useState('');
  const [glmGeneratingMode, setGlmGeneratingMode] = useState<
    'continue-next' | 'expand-or-polish' | null
  >(null);
  const [glmHookFeedback, setGlmHookFeedback] = useState<string | null>(null);
  const [fixingStoryboard, setFixingStoryboard] = useState(false);

  const fetchSnapshot = useCallback(async () => {
    const res = await fetch('/api/pipeline/project');
    if (!res.ok) {
      throw new Error(`读取流水线工程失败 (${res.status})`);
    }
    const data = (await res.json()) as ProjectSnapshotResponse;
    setSnapshot(data);
    return data;
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchSnapshot()
      .then((data) => {
        if (!cancelled) {
          setScriptDraft((prev) => prev || data.project.scriptText);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setActionError(
            err instanceof Error ? err.message : '加载流水线状态异常'
          );
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSnapshot]);

  // Subscribe to Server-Sent Events (/api/pipeline/events) for real-time stage progress
  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }
    const es = new EventSource('/api/pipeline/events');
    const onSnapshot = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as ProjectSnapshotResponse;
        setSnapshot(parsed);
        setLoading(false);
      } catch {
        // Ignore malformed frame
      }
    };
    es.addEventListener('snapshot', onSnapshot);
    es.onopen = () => {
      setSseConnected(true);
    };
    es.onerror = () => {
      setSseConnected(false);
    };
    return () => {
      es.removeEventListener('snapshot', onSnapshot);
      es.close();
    };
  }, []);

  // Fallback polling only if SSE stream is disconnected during an active run
  useEffect(() => {
    if (!snapshot?.project.isRunning || sseConnected) return;
    const timer = setInterval(() => {
      void fetchSnapshot().catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [snapshot?.project.isRunning, sseConnected, fetchSnapshot]);

  // Receive one-click script handoff from PackExplorerView
  useEffect(() => {
    if (!incomingScriptPayload) return;
    setScriptDraft(incomingScriptPayload.scriptText);
    setScriptOpen(true);
    onConsumeIncomingScript?.();
  }, [incomingScriptPayload, onConsumeIncomingScript]);

  const postApi = async (
    url: string,
    body?: Record<string, unknown> | AssetLockCard
  ): Promise<ProjectSnapshotResponse> => {
    setActionError(null);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : '{}',
    });
    const json = (await res.json()) as ProjectSnapshotResponse & {
      error?: string;
    };
    if (!res.ok) {
      throw new Error(json.error || `请求失败 (${res.status})`);
    }
    setSnapshot(json);
    return json;
  };

  const handleUpdateConfig = async (partial: Partial<PipelineConfig>) => {
    try {
      await postApi('/api/pipeline/config', partial as Record<string, unknown>);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '更新引擎配置失败');
    }
  };

  const handleSaveLockCard = async (nextCard: AssetLockCard) => {
    await postApi('/api/pipeline/lock-card', nextCard);
  };

  const handleParseScript = async () => {
    if (!scriptDraft.trim()) {
      setActionError('剧本文本不能为空，请输入场次与角色对白后再拆解');
      return;
    }
    setParsingScript(true);
    try {
      const updated = await postApi('/api/pipeline/parse-script', {
        scriptText: scriptDraft,
      });
      setScriptDraft(updated.project.scriptText);
      setScriptOpen(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '拆解剧本失败');
    } finally {
      setParsingScript(false);
    }
  };

  const handleGenerateScriptWithGlm = async (
    mode: 'continue-next' | 'expand-or-polish'
  ) => {
    setActionError(null);
    setGlmHookFeedback(null);
    setGlmGeneratingMode(mode);
    try {
      const res = await fetch('/api/pipeline/llm/generate-script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          premiseOrDraft:
            mode === 'continue-next' ? nextEpScriptDraft : scriptDraft,
          directorHint: glmDirectorHint,
        }),
      });
      const json = (await res.json()) as {
        episodeTitle?: string;
        scriptText?: string;
        hookSummary?: string;
        modelId?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || `GLM-5.4 剧本生成失败 (${res.status})`);
      }
      if (mode === 'continue-next') {
        if (json.episodeTitle) setNextEpTitleDraft(json.episodeTitle);
        if (json.scriptText) setNextEpScriptDraft(json.scriptText);
      } else if (json.scriptText) {
        setScriptDraft(json.scriptText);
      }
      setGlmHookFeedback(
        `GLM-5.4（${json.modelId ?? 'zai-org/GLM-5.4'}）已完成创作：${
          json.hookSummary ?? '前 3 秒钩子与集尾卡点已就位'
        }`
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '调用 GLM-5.4 智能编剧失败'
      );
    } finally {
      setGlmGeneratingMode(null);
    }
  };

  const handleStartRun = async (forceAll = false) => {
    try {
      await postApi('/api/pipeline/run', { forceAll });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '启动流水线失败');
    }
  };

  const handleResetProject = async () => {
    try {
      const updated = await postApi('/api/pipeline/reset');
      setScriptDraft(updated.project.scriptText);
      setBrokenThumbs({});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '重置工程失败');
    }
  };

  const handleSubmitShotUpdate = async (
    shotId: string,
    patch: Omit<Partial<PipelineShot>, 'trimStartSec' | 'trimEndSec'> & {
      trimStartSec?: number | null;
      trimEndSec?: number | null;
    },
    rerunMode: ShotRerunMode
  ) => {
    await postApi(`/api/pipeline/shots/${encodeURIComponent(shotId)}`, {
      patch,
      rerunMode,
    });
  };

  const handleAutoFixStoryboard = async () => {
    setFixingStoryboard(true);
    try {
      await postApi('/api/pipeline/fix-storyboard');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '自动修整分镜表失败'
      );
    } finally {
      setFixingStoryboard(false);
    }
  };

  const handleAutoTrimShot = async (shotId: string): Promise<string | void> => {
    setActionError(null);
    const res = await fetch(
      `/api/pipeline/shots/${encodeURIComponent(shotId)}/auto-trim`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }
    );
    const data = (await res.json()) as ProjectSnapshotResponse & {
      error?: string;
      trimReason?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `智能精剪失败 (${res.status})`);
    }
    setSnapshot(data);
    return data.trimReason;
  };

  const handlePromoteShotAnchor = async (params: {
    shotId: string;
    targetType: 'character' | 'scene' | 'prop';
    targetId: string;
  }) => {
    await postApi(
      `/api/pipeline/shots/${encodeURIComponent(params.shotId)}/promote-anchor`,
      {
        targetType: params.targetType,
        targetId: params.targetId,
      }
    );
  };

  const handleSelectVersion = async (
    shotId: string,
    stage: PipelineStageName,
    versionId: string
  ) => {
    await postApi(
      `/api/pipeline/shots/${encodeURIComponent(shotId)}/select-version`,
      {
        stage,
        versionId,
      }
    );
  };

  const handleApplyPostProduction = async (
    nextPostConfig: PostProductionConfig
  ) => {
    try {
      await postApi('/api/pipeline/post-production', {
        postProduction: nextPostConfig,
        remasterNow: true,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '应用母带调色与混音失败'
      );
    }
  };

  const handleAutoTrimAllShots = async () => {
    try {
      await postApi('/api/pipeline/auto-trim-all');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '全集智能精剪失败'
      );
    }
  };

  const handleResetAllShotTrims = async () => {
    try {
      await postApi('/api/pipeline/reset-trims');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : '恢复全集原片时长失败'
      );
    }
  };

  const handleSwitchEpisode = async (targetEpisodeId: string) => {
    try {
      const updated = await postApi('/api/pipeline/episodes/switch', {
        episodeId: targetEpisodeId,
      });
      setScriptDraft(updated.project.scriptText);
      setEditingShotId(null);
      setBrokenThumbs({});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '切换剧集失败');
    }
  };

  const handleOpenCreateNext = () => {
    if (!snapshot) return;
    const episodesList = snapshot.episodes ?? [];
    const maxNum = episodesList.reduce(
      (m, ep) => Math.max(m, ep.episodeNumber),
      inferEpisodeNumber(snapshot.project)
    );
    setNextEpTitleDraft(
      formatNextEpisodeTitle(snapshot.project.lockCard.episodeTitle, maxNum + 1)
    );
    setNextEpScriptDraft('');
    setCreateNextOpen((prev) => !prev);
  };

  const handleCreateNextEpisode = async () => {
    setCreatingEpisode(true);
    try {
      const updated = await postApi('/api/pipeline/episodes/create-next', {
        episodeTitle: nextEpTitleDraft.trim(),
        scriptText: nextEpScriptDraft.trim(),
      });
      setScriptDraft(updated.project.scriptText);
      setCreateNextOpen(false);
      setEditingShotId(null);
      setBrokenThumbs({});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '新建下一集失败');
    } finally {
      setCreatingEpisode(false);
    }
  };

  const handleDeleteCurrentEpisode = async () => {
    if (!snapshot || snapshot.project.id === 'default-episode') return;
    try {
      const updated = await postApi('/api/pipeline/episodes/delete', {
        episodeId: snapshot.project.id,
      });
      setScriptDraft(updated.project.scriptText);
      setEditingShotId(null);
      setBrokenThumbs({});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '删除当前剧集失败');
    }
  };

  const handleCopyHandoffMarkdown = async (markdown: string) => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopiedHandoff(true);
      setTimeout(() => setCopiedHandoff(false), 1800);
    } catch {
      setActionError('剪贴板复制受限，请切换至「交接包 Markdown」标签框选复制');
    }
  };

  const handleDownloadHandoffMarkdown = (
    markdown: string,
    seriesName: string,
    epNum: number
  ) => {
    const blob = new Blob([markdown], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${seriesName}_第${epNum}集_续写交接包.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (loading || !snapshot) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-24 bg-white border border-slate-200 rounded-lg" />
        <div className="h-44 bg-white border border-slate-200 rounded-lg" />
        <div className="h-72 bg-white border border-slate-200 rounded-lg" />
      </div>
    );
  }

  const {
    project,
    episodes = [],
    continuityHandoff,
    compiledByShotId,
    materialSegments = [],
    storyboardDiagnostics = [],
    costSummary,
  } = snapshot;
  const { config, lockCard, shots } = project;
  const currentEpisodeNumber = inferEpisodeNumber(project);
  const activePromptDialect: PromptDialectId =
    config.promptDialect ?? 'universal-7layer';
  const activeVisualTier: VisualQualityTier =
    config.visualQualityTier ?? 'draft-economy';

  const handleCopySegmentPrompt = async (segmentId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSegmentKey(`${segmentId}:${activePromptDialect}`);
      setTimeout(() => {
        setCopiedSegmentKey((prev) =>
          prev === `${segmentId}:${activePromptDialect}` ? null : prev
        );
      }, 1800);
    } catch {
      setActionError('浏览器剪贴板写入受限，请手动框选提示词复制');
    }
  };

  const completedShotsCount = shots.filter((s) => {
    const imgDone =
      s.stages.image.status === 'succeeded' ||
      s.stages.image.status === 'cached';
    const vidDone =
      s.stages.video.status === 'succeeded' ||
      s.stages.video.status === 'cached';
    const ttsDone =
      !s.dialogue.trim() ||
      s.stages.tts.status === 'succeeded' ||
      s.stages.tts.status === 'cached' ||
      s.stages.tts.status === 'skipped';
    return imgDone && vidDone && ttsDone;
  }).length;

  const failedStagesCount = shots.reduce((acc, s) => {
    return (
      acc +
      (['image', 'video', 'tts', 'subtitle'] as const).filter(
        (k) => s.stages[k].status === 'failed'
      ).length
    );
  }, 0);

  const hasPartialProgress =
    (completedShotsCount > 0 && completedShotsCount < shots.length) ||
    failedStagesCount > 0;

  const totalPlannedSec = Number(
    shots
      .reduce(
        (sum, s) => sum + computeEffectiveShotTrimWindow(s).trimmedDurationSec,
        0
      )
      .toFixed(1)
  );
  const activeEditingShot =
    shots.find((s) => s.id === editingShotId) ?? null;

  return (
    <div className="space-y-6">
      {crossModuleNotice && (
        <div
          role="status"
          className="bg-white border border-emerald-200 rounded-lg px-5 py-3.5 text-xs text-emerald-900 flex items-center justify-between gap-4"
        >
          <span>{crossModuleNotice}</span>
          {onDismissCrossModuleNotice && (
            <button
              type="button"
              onClick={onDismissCrossModuleNotice}
              className="text-xs font-medium text-emerald-800 underline whitespace-nowrap shrink-0"
            >
              知道了
            </button>
          )}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="bg-white border border-red-200 rounded-lg px-5 py-3.5 text-xs text-red-700 flex items-center justify-between gap-4"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs font-medium text-red-800 underline whitespace-nowrap shrink-0"
          >
            关闭提示
          </button>
        </div>
      )}

      {/* 0. Multi-Episode Engineering & Continuity Handoff Strip (四本连续性小账) */}
      <section
        aria-label="多集连续制片与续写交接包"
        className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200"
      >
        <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0 flex-1">
            <div className="min-w-0 sm:w-80">
              <label htmlFor="pipeline-episode-select" className="sr-only">
                切换当前剧集工程
              </label>
              <select
                id="pipeline-episode-select"
                aria-label="切换当前剧集工程"
                disabled={project.isRunning}
                value={project.id}
                onChange={(e) => void handleSwitchEpisode(e.target.value)}
                className="w-full px-3 py-2 text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              >
                {(episodes.length > 0
                  ? episodes
                  : [
                      {
                        id: project.id,
                        episodeNumber: currentEpisodeNumber,
                        episodeTitle: lockCard.episodeTitle,
                        shotCount: shots.length,
                        completedShotCount: completedShotsCount,
                        hasSynthesis: Boolean(project.synthesis),
                        updatedAt: project.updatedAt,
                      },
                    ]
                ).map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    第 {ep.episodeNumber} 集 · {ep.episodeTitle}（{ep.completedShotCount}/{ep.shotCount} 镜）
                  </option>
                ))}
              </select>
            </div>

            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 tabular-nums">
              <span>共 {Math.max(1, episodes.length)} 集工程</span>
              <span aria-hidden="true">·</span>
              <span>当前第 {currentEpisodeNumber} 集</span>
              {project.incomingHandoff && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700 font-medium">
                    已承接第 {project.incomingHandoff.fromEpisodeNumber} 集锁定卡与尾钩
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setHandoffOpen((prev) => !prev)}
              aria-expanded={handoffOpen}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <BookMarked className="h-3.5 w-3.5" />
              <span>续写交接包（四本小账）</span>
              {handoffOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              disabled={project.isRunning}
              onClick={handleOpenCreateNext}
              aria-expanded={createNextOpen}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>新建下一集（继承锁定卡）</span>
            </button>

            {project.id !== 'default-episode' && (
              <button
                type="button"
                disabled={project.isRunning}
                onClick={() => void handleDeleteCurrentEpisode()}
                aria-label="删除当前测试剧集并切回第 1 集"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-red-700 bg-white border border-slate-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除本集</span>
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Create Next Episode Panel */}
        {createNextOpen && (
          <div className="p-5 bg-slate-50 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  新建下一集工程（自动 100% 继承本集角色身份板、服装、声纹、固定场景光位与道具尺寸）
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  剧本框留空时，系统会自动依据本集最后一镜的场景与卡点台词生成无缝衔接的下一集开场分镜。
                </div>
              </div>
              <button
                type="button"
                disabled={project.isRunning || creatingEpisode}
                onClick={() => void handleCreateNextEpisode()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>
                  {creatingEpisode ? '正在建集并拆镜...' : '确认创建并切换至新集'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-4">
                <label
                  htmlFor="next-episode-title"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  新集标题
                </label>
                <input
                  id="next-episode-title"
                  type="text"
                  disabled={creatingEpisode}
                  value={nextEpTitleDraft}
                  onChange={(e) => setNextEpTitleDraft(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-slate-400"
                />
              </div>
              <div className="lg:col-span-8 space-y-1.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label
                    htmlFor="next-episode-script"
                    className="block text-xs font-medium text-slate-700"
                  >
                    下一集分场剧本（选填，也可一键调用 GLM-5.4 按四本小账智能续写）
                  </label>
                  <button
                    type="button"
                    disabled={creatingEpisode || glmGeneratingMode !== null}
                    onClick={() =>
                      void handleGenerateScriptWithGlm('continue-next')
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {glmGeneratingMode === 'continue-next'
                        ? 'GLM-5.4 正在续写下一集...'
                        : 'GLM-5.4 按四本小账智能续写'}
                    </span>
                  </button>
                </div>
                <textarea
                  id="next-episode-script"
                  rows={4}
                  disabled={creatingEpisode || glmGeneratingMode !== null}
                  placeholder="例如：# 老何家餐桌 · 晨&#10;阿兰追问小周：“你到底瞒了我什么？”（或直接点击右上方 GLM-5.4 按四本小账智能续写）"
                  value={nextEpScriptDraft}
                  onChange={(e) => setNextEpScriptDraft(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-slate-400"
                />
                {glmHookFeedback && createNextOpen && (
                  <div className="text-xs text-emerald-800">
                    {glmHookFeedback}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Collapsible 4-Ledger Continuity Handoff Pack Viewer */}
        {handoffOpen && continuityHandoff && (
          <div className="p-5 bg-slate-50/70 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  《{continuityHandoff.seriesName}》续写交接包 · 更新至第 {continuityHandoff.fromEpisodeNumber} 集（源自《06-连续性与续写交接》四本小账）
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  锁定事实账、本集结尾状态账、角色知识防穿帮账、未回收伏笔账，可直接复制发给编剧或新建下一集自动携带。
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyHandoffMarkdown(
                      continuityHandoff.markdownDocument
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedHandoff ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                      <span className="text-emerald-700">已复制交接包</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制交接包 (.md)</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleDownloadHandoffMarkdown(
                      continuityHandoff.markdownDocument,
                      continuityHandoff.seriesName,
                      continuityHandoff.fromEpisodeNumber
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>下载交接包 (.md)</span>
                </button>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="四本连续性小账切换"
              className="flex flex-wrap items-center gap-1"
            >
              {(
                [
                  { id: 'states', label: '1. 状态账（本集结尾位置与道具）' },
                  { id: 'knowledge', label: '2. 知识账（谁知道什么 · 防穿帮）' },
                  { id: 'foreshadow', label: '3. 伏笔账与下集开场尾钩' },
                  { id: 'facts', label: '4. 事实账与原样资产表' },
                  { id: 'markdown', label: '交接包 Markdown 全文' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={handoffTab === tab.id}
                  onClick={() => setHandoffTab(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    handoffTab === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {handoffTab === 'states' && (
              <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-3.5 py-2.5 whitespace-nowrap">角色</th>
                      <th className="px-3.5 py-2.5 whitespace-nowrap">本集结尾所在场景</th>
                      <th className="px-3.5 py-2.5">站位与手里道具</th>
                      <th className="px-3.5 py-2.5">锁定造型编号</th>
                      <th className="px-3.5 py-2.5">结尾情绪与处境</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {continuityHandoff.characterStateLedger.map((row) => (
                      <tr key={row.characterId}>
                        <td className="px-3.5 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                          {row.characterTag}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700 whitespace-nowrap">
                          {row.lastSceneName}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700">
                          {row.lastBlockingAndProps}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-600">
                          {row.wardrobeLock}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700">
                          {row.moodAndSituation}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {handoffTab === 'knowledge' && (
              <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-3.5 py-2.5 whitespace-nowrap">角色</th>
                      <th className="px-3.5 py-2.5">剧内已知事实</th>
                      <th className="px-3.5 py-2.5">未知 / 误信边界（防未见先知）</th>
                      <th className="px-3.5 py-2.5 whitespace-nowrap">在场获知依据</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {continuityHandoff.knowledgeLedger.map((row) => (
                      <tr key={row.characterId}>
                        <td className="px-3.5 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                          {row.characterTag}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700">
                          {row.knownFacts}
                        </td>
                        <td className="px-3.5 py-2.5 text-amber-900">
                          {row.unknownOrMisbelieved}
                        </td>
                        <td className="px-3.5 py-2.5 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                          {row.sourceEvidence}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {handoffTab === 'foreshadow' && (
              <div className="bg-white border border-slate-200 rounded-md divide-y divide-slate-200 text-xs">
                <div className="p-4 space-y-2">
                  <div className="font-semibold text-slate-900">
                    未回收伏笔与结尾卡点清单
                  </div>
                  {continuityHandoff.foreshadowLedger.map((f, idx) => (
                    <div
                      key={idx}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-slate-700"
                    >
                      <span>{f.hookSummary}</span>
                      <span className="text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
                        第 {f.plantedInEpisode} 集埋 → {f.expectedPayoffEpisode}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="p-4 space-y-1.5">
                  <div className="font-semibold text-slate-900">
                    下一集开场必须接住的交接要求
                  </div>
                  {continuityHandoff.nextEpisodeQuestions.map((q, idx) => (
                    <div key={idx} className="text-slate-700 leading-relaxed">
                      {idx + 1}. {q}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {handoffTab === 'facts' && (
              <div className="bg-white border border-slate-200 rounded-md divide-y divide-slate-200 text-xs">
                <div className="p-4 space-y-1.5">
                  <div className="font-semibold text-slate-900">
                    锁定的硬事实（后续集不可推翻）
                  </div>
                  {continuityHandoff.lockedFactsLedger.map((fact, idx) => (
                    <div key={idx} className="text-slate-700 leading-relaxed">
                      · {fact}
                    </div>
                  ))}
                </div>
                <div className="p-4 space-y-1.5">
                  <div className="font-semibold text-slate-900">
                    跨集原样复制资产编号（人物 / 声纹 / 场景光 / 道具尺寸）
                  </div>
                  {continuityHandoff.assetRegistrySummary.characters.map(
                    (line, idx) => (
                      <div key={`c-${idx}`} className="text-slate-700">
                        人物：{line}
                      </div>
                    )
                  )}
                  {continuityHandoff.assetRegistrySummary.scenes.map(
                    (line, idx) => (
                      <div key={`s-${idx}`} className="text-slate-700">
                        场景：{line}
                      </div>
                    )
                  )}
                  {continuityHandoff.assetRegistrySummary.props.map(
                    (line, idx) => (
                      <div key={`p-${idx}`} className="text-slate-700">
                        道具：{line}
                      </div>
                    )
                  )}
                </div>
              </div>
            )}

            {handoffTab === 'markdown' && (
              <pre className="p-4 bg-white border border-slate-200 rounded-md text-xs font-mono text-slate-800 leading-relaxed whitespace-pre-wrap break-words max-h-80 overflow-y-auto">
                {continuityHandoff.markdownDocument}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* 1. High-Density Unboxed KPI Strip (Single Bordered Surface with Hairline Dividers) */}
      <section
        aria-label="全集效率、成本与稳定性指标"
        className="bg-slate-200 border border-slate-200 rounded-lg overflow-hidden grid grid-cols-2 lg:grid-cols-4 gap-px"
      >
        <div className="bg-white p-4 sm:p-5">
          <div className="text-xs text-slate-500">本集累计实际花费</div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 font-mono tabular-nums whitespace-nowrap mt-1">
            ${costSummary.totalChargedUsd.toFixed(4)}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            累计记账 {costSummary.totalCalls} 次阶段执行
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5">
          <div className="text-xs text-slate-500">SHA-256 缓存复用省下</div>
          <div className="text-xl sm:text-2xl font-bold text-emerald-700 font-mono tabular-nums whitespace-nowrap mt-1">
            ${costSummary.totalSavedUsd.toFixed(4)}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            命中 {costSummary.cacheHits} 次 · 命中率 {costSummary.cacheHitRatePercent}%
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5">
          <div className="text-xs text-slate-500">镜头完成度与断点状态</div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 font-mono tabular-nums whitespace-nowrap mt-1">
            {completedShotsCount} / {shots.length} 镜
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            {failedStagesCount > 0
              ? `${failedStagesCount} 个阶段异常（支持断点续跑）`
              : project.isRunning
                ? '并发队列执行中...'
                : '磁盘检查点已实时落盘'}
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5">
          <div className="text-xs text-slate-500">全集时长与一致性锚点</div>
          <div className="text-xl sm:text-2xl font-bold text-slate-900 font-mono tabular-nums whitespace-nowrap mt-1">
            {project.synthesis
              ? `${Number(project.synthesis.totalDurationSec.toFixed(2))}s`
              : `${totalPlannedSec}s`}{' '}
            · {lockCard.aspectRatio}
          </div>
          <div className="text-xs text-slate-500 mt-1 tabular-nums">
            锁定 {lockCard.characters.length} 角色 · {lockCard.scenes.length} 场景 ·{' '}
            {(lockCard.props ?? []).length} 道具
          </div>
        </div>
      </section>

      {/* 2. Engine Adapter, Concurrency, Retry & Master Run Controls */}
      <section
        aria-label="流水线引擎与并发控制栏"
        className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200"
      >
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="pipeline-provider"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                可插拔模型适配器
              </label>
              <select
                id="pipeline-provider"
                disabled={project.isRunning}
                value={config.providerId}
                onChange={(e) => {
                  const nextProvider = e.target.value as AdapterProviderId;
                  void handleUpdateConfig({
                    providerId: nextProvider,
                    ...(nextProvider === 'minimax-h3' &&
                    activePromptDialect === 'universal-7layer'
                      ? { promptDialect: 'h3-official' as PromptDialectId }
                      : {}),
                  });
                }}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              >
                <option value="offline-simulator">
                  离线确定性模拟引擎（FFmpeg 实片 + 零成本联调）
                </option>
                <option value="gemini-hybrid">
                  Gemini 混合云端引擎（多模态锁脸出片 + 真实角色配音）
                </option>
                <option value="minimax-h3">
                  MiniMax H3 云端视频引擎（ai&amp; · MiniMaxH3 真视频直出）
                </option>
                <option value="custom-http">
                  自定义 HTTP 工作流网关（RunningHub / ComfyUI）
                </option>
              </select>
            </div>

            <div>
              <label
                htmlFor="pipeline-prompt-dialect"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                提示词方言编译器（写法 A / Seedance 2.5 / H3）
              </label>
              <select
                id="pipeline-prompt-dialect"
                disabled={project.isRunning}
                value={activePromptDialect}
                onChange={(e) =>
                  void handleUpdateConfig({
                    promptDialect: e.target.value as PromptDialectId,
                  })
                }
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              >
                {(
                  Object.keys(PROMPT_DIALECT_LABELS) as PromptDialectId[]
                ).map((dKey) => (
                  <option key={dKey} value={dKey}>
                    {PROMPT_DIALECT_LABELS[dKey].fullLabel}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="pipeline-visual-tier"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                视觉出片档位（Gemini 多模态锁脸 / 省钱草稿）
              </label>
              <select
                id="pipeline-visual-tier"
                disabled={project.isRunning}
                value={activeVisualTier}
                onChange={(e) =>
                  void handleUpdateConfig({
                    visualQualityTier: e.target.value as VisualQualityTier,
                  })
                }
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              >
                <option value="draft-economy">
                  省钱草稿档（$0 本地秒出构图预演 + 云端真实配音）
                </option>
                <option value="multimodal-pro">
                  多模态锁脸出片档（参考图生图 + 首帧生视频，免费层自动回退）
                </option>
              </select>
            </div>

            <div>
              <label
                htmlFor="pipeline-conc-img"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                阶段并发池上限（生图 / 生视频 / 配音）
              </label>
              <div className="grid grid-cols-3 gap-2">
                <select
                  id="pipeline-conc-img"
                  aria-label="生图并发上限"
                  disabled={project.isRunning}
                  value={config.concurrency.image}
                  onChange={(e) =>
                    void handleUpdateConfig({
                      concurrency: {
                        ...config.concurrency,
                        image: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                >
                  {[1, 2, 3, 4, 6].map((n) => (
                    <option key={n} value={n}>
                      生图 ×{n}
                    </option>
                  ))}
                </select>
                <select
                  id="pipeline-conc-vid"
                  aria-label="生视频并发上限"
                  disabled={project.isRunning}
                  value={config.concurrency.video}
                  onChange={(e) =>
                    void handleUpdateConfig({
                      concurrency: {
                        ...config.concurrency,
                        video: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      视频 ×{n}
                    </option>
                  ))}
                </select>
                <select
                  id="pipeline-conc-tts"
                  aria-label="配音并发上限"
                  disabled={project.isRunning}
                  value={config.concurrency.tts}
                  onChange={(e) =>
                    void handleUpdateConfig({
                      concurrency: {
                        ...config.concurrency,
                        tts: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                >
                  {[1, 2, 3, 4, 6].map((n) => (
                    <option key={n} value={n}>
                      配音 ×{n}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="pipeline-retry-max"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                失败自动重试上限（指数退避）
              </label>
              <select
                id="pipeline-retry-max"
                disabled={project.isRunning}
                value={config.retryPolicy.maxAttempts}
                onChange={(e) =>
                  void handleUpdateConfig({
                    retryPolicy: {
                      ...config.retryPolicy,
                      maxAttempts: Number(e.target.value),
                    },
                  })
                }
                className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
              >
                <option value={1}>最多 1 次（不自动重试）</option>
                <option value={2}>最多 2 次（退避 1 轮）</option>
                <option value={3}>最多 3 次（推荐 · 退避 2 轮）</option>
                <option value={4}>最多 4 次（高容错 · 退避 3 轮）</option>
              </select>
            </div>

            {config.providerId === 'custom-http' ? (
              <div>
                <label
                  htmlFor="pipeline-custom-url"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  公网工作流网关 URL
                </label>
                <input
                  id="pipeline-custom-url"
                  type="url"
                  disabled={project.isRunning}
                  placeholder="https://api.example.com/workflow"
                  value={config.customHttpEndpoint}
                  onChange={(e) =>
                    void handleUpdateConfig({
                      customHttpEndpoint: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>
            ) : (
              <div className="flex flex-col justify-end">
                <div className="text-xs text-slate-500 leading-relaxed py-1">
                  当前方言目标：{PROMPT_DIALECT_LABELS[activePromptDialect].targetModels}
                  {' · '}
                  正向皮肤与光影守恒已开启
                </div>
              </div>
            )}
          </div>

          {/* Primary Pipeline Execution Controls Row */}
          <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setScriptOpen((prev) => !prev)}
              aria-expanded={scriptOpen}
              className="inline-flex items-center justify-center sm:justify-start gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>剧本输入与重新拆镜</span>
              {scriptOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={project.isRunning}
                onClick={() => void handleResetProject()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重置示例工程</span>
              </button>

              <button
                type="button"
                disabled={project.isRunning}
                onClick={() => void handleStartRun(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>全量重跑（验证缓存）</span>
              </button>

              <button
                type="button"
                disabled={project.isRunning}
                onClick={() => void handleStartRun(false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5" />
                <span>
                  {project.isRunning
                    ? '并发流水线运行中...'
                    : hasPartialProgress
                      ? '从断点续跑未完成镜头'
                      : '启动全集流水线'}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Script Input & Auto-Breakdown Drawer */}
        {scriptOpen && (
          <div className="p-5 bg-slate-50 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label
                htmlFor="episode-script-input"
                className="text-xs font-semibold text-slate-800"
              >
                分场剧本文本（使用 # 标注场景名，引号内为角色台词，拆镜时自动匹配锁定卡角色与固定机位）
              </label>
              <button
                type="button"
                disabled={
                  project.isRunning ||
                  parsingScript ||
                  glmGeneratingMode !== null
                }
                onClick={() => void handleParseScript()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>
                  {parsingScript
                    ? '正在拆解分镜...'
                    : '按锁定卡拆解剧本为分镜'}
                </span>
              </button>
            </div>

            {/* Nebius GLM-5.4 Screenwriter Assist Row */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                id="glm-director-hint"
                type="text"
                aria-label="GLM-5.4 编剧扩写或润色指令"
                disabled={
                  project.isRunning ||
                  parsingScript ||
                  glmGeneratingMode !== null
                }
                placeholder="选填导演创作要求（例如：强化前 3 秒身份破绽压迫感，集尾停在手机来电反转）"
                value={glmDirectorHint}
                onChange={(e) => setGlmDirectorHint(e.target.value)}
                className="flex-1 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-slate-400"
              />
              <button
                type="button"
                disabled={
                  project.isRunning ||
                  parsingScript ||
                  glmGeneratingMode !== null
                }
                onClick={() =>
                  void handleGenerateScriptWithGlm('expand-or-polish')
                }
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {glmGeneratingMode === 'expand-or-polish'
                    ? 'GLM-5.4 正在扩写润色...'
                    : 'GLM-5.4 扩写 / 润色本集剧本'}
                </span>
              </button>
            </div>

            {glmHookFeedback && scriptOpen && (
              <div className="text-xs text-emerald-800">{glmHookFeedback}</div>
            )}

            <textarea
              id="episode-script-input"
              rows={6}
              disabled={
                project.isRunning ||
                parsingScript ||
                glmGeneratingMode !== null
              }
              value={scriptDraft}
              onChange={(e) => setScriptDraft(e.target.value)}
              className="w-full p-3 text-xs leading-relaxed bg-white border border-slate-200 rounded-md focus:outline-none focus:border-slate-400"
            />
          </div>
        )}

        <div className="px-5 py-2.5 bg-slate-50/70 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <span>最近执行摘要：{project.lastRunSummary}</span>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums">
            工程 ID：{project.id}
          </span>
        </div>
      </section>

      {/* Master Episode Player surfaced right above-the-fold as soon as a rendered MP4 is ready */}
      {Boolean(project.synthesis?.ffmpegRenderedMp4Url) && (
        <PipelineEpisodePlayer
          episodeTitle={lockCard.episodeTitle}
          aspectRatio={lockCard.aspectRatio}
          synthesis={project.synthesis}
          postProduction={config.postProduction}
          ledger={project.ledger}
          costSummary={costSummary}
          isPipelineRunning={project.isRunning}
          onApplyPostProduction={handleApplyPostProduction}
          onAutoTrimAllShots={handleAutoTrimAllShots}
          onResetAllShotTrims={handleResetAllShotTrims}
        />
      )}

      {/* 3. Asset Lock Card Panel (P0 Character, Wardrobe & Scene Consistency) */}
      <PipelineLockCardPanel
        lockCard={lockCard}
        disabled={project.isRunning}
        onSaveLockCard={handleSaveLockCard}
      />

      {/* 4. Shot Execution Matrix (P1 Retry/Resume + P2 Cache + P3 Single-Shot Redo) */}
      <section
        aria-label="分镜流水线执行矩阵"
        className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200"
      >
        <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              分镜并发执行矩阵（生图 → 生视频 ∥ 配音 → 字幕）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              支持逐镜独立精修与《短剧分镜师 / 抽卡师》5–15s 说/听分离素材段归并出词，一键切换写法 A / Seedance 2.5 / H3 官方方言
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="text-xs text-slate-500 tabular-nums">
              共 {shots.length} 镜 · 归并 {materialSegments.length} 段 · 计划 {totalPlannedSec}s
              {project.synthesis
                ? ` · 成片 ${Number(project.synthesis.totalDurationSec.toFixed(2))}s`
                : ''}
            </div>
            <div
              role="tablist"
              aria-label="分镜矩阵与素材段归并视图切换"
              className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            >
              <button
                type="button"
                role="tab"
                aria-selected={matrixTab === 'per-shot'}
                onClick={() => setMatrixTab('per-shot')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  matrixTab === 'per-shot'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                逐镜执行视图 ({shots.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={matrixTab === 'material-segments'}
                onClick={() => setMatrixTab('material-segments')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  matrixTab === 'material-segments'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                5–15s 素材段归并 ({materialSegments.length})
              </button>
            </div>
          </div>
        </div>

        {/* Storyboard 7-Rule Diagnostics Strip (from《短剧分镜师》Step 4) */}
        <div className="px-5 py-3 bg-slate-50/70 space-y-2">
          {storyboardDiagnostics.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-emerald-700">
                  分镜师七条防乱铁律自检通过
                </span>
                <span className="text-slate-500">
                  无连续 3 镜同景别 · 单镜 ≤10s 防尾帧僵立 · 特写单人隔离防抢嘴 · 开口对白均锁死机位
                </span>
              </div>
              <button
                type="button"
                disabled={project.isRunning || fixingStoryboard}
                onClick={() => void handleAutoFixStoryboard()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>
                  {fixingStoryboard
                    ? '正在修整分镜...'
                    : '一键按短剧铁律自动修整分镜'}
                </span>
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-amber-800 tabular-nums">
                  分镜师规则体检发现 {storyboardDiagnostics.length} 项可优化节奏点
                </div>
                <button
                  type="button"
                  disabled={project.isRunning || fixingStoryboard}
                  onClick={() => void handleAutoFixStoryboard()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  <span>
                    {fixingStoryboard
                      ? '正在修整分镜...'
                      : '一键按短剧铁律自动修整分镜'}
                  </span>
                </button>
              </div>
              <div className="divide-y divide-slate-200/80">
                {storyboardDiagnostics.map((diag, idx) => {
                  const firstShotNum = diag.shotNumbers[0];
                  const targetShot = shots.find(
                    (s) => s.shotNumber === firstShotNum
                  );
                  return (
                    <div
                      key={`${diag.code}-${idx}`}
                      className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div
                          className={
                            diag.severity === 'warning'
                              ? 'text-amber-800 font-medium'
                              : 'text-slate-800 font-medium'
                          }
                        >
                          {diag.message}
                        </div>
                        <div className="text-slate-500">{diag.suggestion}</div>
                      </div>
                      {targetShot && (
                        <button
                          type="button"
                          disabled={project.isRunning}
                          onClick={() => setEditingShotId(targetShot.id)}
                          className="self-start sm:self-center px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                        >
                          跳转第 #{firstShotNum} 镜调整
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {matrixTab === 'per-shot' ? (
          <div className="divide-y divide-slate-200">
            {shots.map((shot) => {
              const compiled = compiledByShotId[shot.id];
              const scene = lockCard.scenes.find((s) => s.id === shot.sceneId);
              const activeImgVer = shot.stages.image.versions.find(
                (v) => v.versionId === shot.stages.image.activeVersionId
              );
              const activeVidVer = shot.stages.video.versions.find(
                (v) => v.versionId === shot.stages.video.activeVersionId
              );
              const activeTtsVer = shot.stages.tts.versions.find(
                (v) => v.versionId === shot.stages.tts.activeVersionId
              );

              const thumbBroken = Boolean(brokenThumbs[shot.id]);
              const trimWin = computeEffectiveShotTrimWindow(shot);
              const posterUrl =
                activeImgVer?.mediaUrl &&
                activeImgVer.mimeType !== 'image/svg+xml' &&
                !thumbBroken
                  ? activeImgVer.mediaUrl
                  : undefined;
              const refText = compiled
                ? compiled.referenceSlots
                    .map((r) => `${r.slotLabel}:${r.assetId}`)
                    .join(' · ')
                : '';
              const warnings =
                compiled?.issues.filter((i) => i.severity === 'warning') ?? [];

              return (
                <div
                  key={shot.id}
                  className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start hover:bg-slate-50/40 transition-colors"
                >
                  {/* Inline Video or Keyframe Visual Preview */}
                  <div className="lg:col-span-2">
                    <div className="w-full aspect-[16/10] lg:aspect-[3/4] bg-slate-950 rounded-md overflow-hidden flex items-center justify-center">
                      {activeVidVer?.mediaUrl &&
                      activeVidVer.mimeType === 'video/mp4' ? (
                        <video
                          key={activeVidVer.mediaUrl}
                          src={activeVidVer.mediaUrl}
                          poster={posterUrl}
                          controls
                          playsInline
                          preload="metadata"
                          aria-label={`第 ${shot.shotNumber} 镜视频预览`}
                          className="w-full h-full object-contain"
                        />
                      ) : activeImgVer?.mediaUrl && !thumbBroken ? (
                        <img
                          src={activeImgVer.mediaUrl}
                          alt={`第 ${shot.shotNumber} 镜首帧构图`}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenThumbs((prev) => ({
                              ...prev,
                              [shot.id]: true,
                            }))
                          }
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="px-2 text-center">
                          <div className="text-xs font-mono font-semibold text-slate-200 tabular-nums">
                            SHOT #{String(shot.shotNumber).padStart(2, '0')}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-1">
                            {shot.shotSize} · {trimWin.trimmedDurationSec}s
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Shot Metadata, Consistency Locks & Dialogue */}
                  <div className="lg:col-span-5 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 tabular-nums">
                      <span className="font-mono font-bold text-slate-900">
                        #{String(shot.shotNumber).padStart(2, '0')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-slate-800">
                        {scene?.name ?? shot.sceneId}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{shot.shotSize}</span>
                      <span aria-hidden="true">·</span>
                      <span>{shot.cameraAngle}</span>
                      <span aria-hidden="true">·</span>
                      <span>{shot.cameraMovement}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">
                        {shot.focalLength} /{' '}
                        {trimWin.isTrimmed
                          ? `精剪 ${trimWin.trimmedDurationSec}s (原 ${shot.durationSec}s)`
                          : `${shot.durationSec}s`}{' '}
                        / Seed {shot.seed}
                      </span>
                    </div>

                    <div className="text-xs text-slate-800 leading-relaxed">
                      <span className="text-slate-500">调度：</span>
                      {compiled?.normalizedAction || shot.actionDescription}
                    </div>

                    <div className="text-xs leading-relaxed">
                      <span className="text-slate-500">台词：</span>
                      {shot.dialogue.trim() ? (
                        <span className="font-medium text-slate-900">
                          {compiled?.speakerTag ? `${compiled.speakerTag}：` : ''}
                          “{shot.dialogue.trim()}”
                        </span>
                      ) : (
                        <span className="text-slate-400">无对白纯画面镜头</span>
                      )}
                    </div>

                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      锁定参考槽：{refText || '无'}
                      {compiled?.issues.some(
                        (i) => i.code === 'COSTAR_CLOSED_MOUTH_LOCKED'
                      )
                        ? ' · 同框旁听闭口锁已激活'
                        : ''}
                    </div>

                    {warnings.map((w, idx) => (
                      <div
                        key={`${w.code}-${idx}`}
                        className="text-xs text-amber-700 font-medium"
                      >
                        一致性提示：{w.message}
                      </div>
                    ))}
                  </div>

                  {/* 4-Stage Pipeline Status Matrix & Inline Media */}
                  <div className="lg:col-span-3 space-y-2 text-xs">
                    {(
                      [
                        { key: 'image', name: '1. 首帧生图' },
                        { key: 'video', name: '2. 动态视频' },
                        { key: 'tts', name: '3. 角色配音' },
                        { key: 'subtitle', name: '4. 字幕对齐' },
                      ] as const
                    ).map(({ key, name }) => {
                      const st = shot.stages[key];
                      const meta = STAGE_STATUS_TEXT[st.status];
                      const tlSeg = project.synthesis?.shotTimeline.find(
                        (t) => t.shotId === shot.id
                      );
                      const measuredVoiceSec =
                        key === 'tts'
                          ? (activeTtsVer?.mediaDurationSec ??
                            tlSeg?.audioDurationSec ??
                            null)
                          : null;
                      return (
                        <div key={key} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-2 tabular-nums">
                            <span className="text-slate-600">{name}</span>
                            <span className={meta.colorClass}>
                              {meta.label}
                              {measuredVoiceSec
                                ? ` · ${measuredVoiceSec.toFixed(2)}s`
                                : ''}
                              {st.attempts > 1 ? ` (重试 ${st.attempts} 次)` : ''}
                              {st.versions.length > 1
                                ? ` · ${st.versions.length}版`
                                : ''}
                            </span>
                          </div>
                          {key === 'subtitle' && tlSeg?.durationExtendedByTts && (
                            <div className="text-[11px] text-teal-700 tabular-nums">
                              配音超长自动延展至{' '}
                              {Number((tlSeg.endSec - tlSeg.startSec).toFixed(2))}s
                              防切字
                            </div>
                          )}
                          {st.lastError && (
                            <div className="text-[11px] text-red-700 break-words">
                              {st.lastError}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {activeTtsVer?.mediaUrl &&
                      shot.dialogue.trim() &&
                      !activeTtsVer.summary?.includes('母带直通保留原声') && (
                        <div className="pt-1">
                          <audio
                            controls
                            preload="none"
                            src={activeTtsVer.mediaUrl}
                            aria-label={`第 ${shot.shotNumber} 镜角色配音试听`}
                            className="w-full h-7"
                          />
                        </div>
                      )}

                    {activeVidVer?.mediaUrl && (
                      <div className="pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            const dlName = `shot_${String(
                              shot.shotNumber
                            ).padStart(2, '0')}_${shot.durationSec}s.mp4`;
                            void triggerIframeSafeDownload(
                              `${activeVidVer.mediaUrl}?download=1&filename=${encodeURIComponent(
                                dlName
                              )}`,
                              dlName,
                              activeVidVer.mimeType || 'video/mp4'
                            ).catch((err) => {
                              setActionError(
                                err instanceof Error
                                  ? err.message
                                  : '下载单镜视频失败'
                              );
                            });
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:text-slate-950 underline cursor-pointer"
                        >
                          <Download className="h-3 w-3" />
                          <span>下载第 {shot.shotNumber} 镜视频 ({shot.durationSec}s)</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Independent Single-Shot Refinement Trigger */}
                  <div className="lg:col-span-2 flex lg:justify-end">
                    <button
                      type="button"
                      disabled={project.isRunning}
                      onClick={() => setEditingShotId(shot.id)}
                      className="w-full lg:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>精修第 {shot.shotNumber} 镜</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            <div className="px-5 py-3 bg-white flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
              <div className="text-slate-600 min-w-0">
                已按同场景轴线、单段 ≤15 秒、开口台词 ≤2 句、说/听口型不冲突四条铁律自动归并为{' '}
                <span className="font-semibold text-slate-900 tabular-nums">
                  {materialSegments.length}
                </span>{' '}
                个素材段；当前输出方言为{' '}
                <span className="font-semibold text-slate-900">
                  {PROMPT_DIALECT_LABELS[activePromptDialect].shortLabel}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1 shrink-0">
                {(
                  Object.keys(PROMPT_DIALECT_LABELS) as PromptDialectId[]
                ).map((dKey) => (
                  <button
                    key={dKey}
                    type="button"
                    disabled={project.isRunning}
                    onClick={() =>
                      void handleUpdateConfig({ promptDialect: dKey })
                    }
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      activePromptDialect === dKey
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {PROMPT_DIALECT_LABELS[dKey].shortLabel}
                  </button>
                ))}
              </div>
            </div>

            {materialSegments.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                当前尚无分镜数据，请先拆解剧本生成分镜表。
              </div>
            ) : (
              materialSegments.map((seg) => {
                const activePromptText =
                  seg.dialectPrompts[activePromptDialect];
                const isCopied =
                  copiedSegmentKey === `${seg.segmentId}:${activePromptDialect}`;
                const mergedRefSummary = seg.referenceSlots
                  .map(
                    (s, idx) =>
                      `@图片${idx + 1}:${s.assetId}(${
                        s.assetType === 'character'
                          ? '角色身份板'
                          : s.assetType === 'scene'
                            ? '固定场景'
                            : '关键道具'
                      })`
                  )
                  .join(' · ');

                return (
                  <div
                    key={seg.segmentId}
                    className="p-5 space-y-3 hover:bg-slate-50/40 transition-colors"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-700 tabular-nums">
                          <span className="font-mono font-bold text-slate-900">
                            素材段 {String(seg.segmentIndex).padStart(2, '0')}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-900">
                            {seg.summaryLine}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{seg.sceneName}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            开口台词 {seg.spokenLineCount} 句 / 共{' '}
                            {seg.shotNumbers.length} 镜
                          </span>
                        </div>

                        <div className="text-xs text-slate-500 leading-relaxed">
                          切段依据：{seg.splitReason} · {seg.speakListenNote}
                        </div>

                        <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                          去重参考槽（{seg.referenceSlots.length} 槽）：
                          {mergedRefSummary || '无'}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          void handleCopySegmentPrompt(
                            seg.segmentId,
                            activePromptText
                          )
                        }
                        className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-700" />
                            <span className="text-emerald-700">
                              已复制本段提示词
                            </span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>复制本段提示词</span>
                          </>
                        )}
                      </button>
                    </div>

                    <pre className="p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-800 font-mono leading-relaxed whitespace-pre-wrap break-words overflow-x-auto">
                      {activePromptText}
                    </pre>

                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {seg.platformHint}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      {/* 5. Episode Synthesis Player (shown at bottom only before an MP4 is synthesized) */}
      {!project.synthesis?.ffmpegRenderedMp4Url && (
        <PipelineEpisodePlayer
          episodeTitle={lockCard.episodeTitle}
          aspectRatio={lockCard.aspectRatio}
          synthesis={project.synthesis}
          postProduction={config.postProduction}
          ledger={project.ledger}
          costSummary={costSummary}
          isPipelineRunning={project.isRunning}
          onApplyPostProduction={handleApplyPostProduction}
          onAutoTrimAllShots={handleAutoTrimAllShots}
          onResetAllShotTrims={handleResetAllShotTrims}
        />
      )}

      {/* 6. Single-Shot Refinement & Incremental Redo Slide-Over Drawer */}
      <PipelineShotDrawer
        shot={activeEditingShot}
        episodeShots={shots}
        lockCard={lockCard}
        providerId={config.providerId}
        promptDialect={activePromptDialect}
        visualQualityTier={activeVisualTier}
        isPipelineRunning={project.isRunning}
        onClose={() => setEditingShotId(null)}
        onSubmitShotUpdate={handleSubmitShotUpdate}
        onSelectVersion={handleSelectVersion}
        onSaveLockCard={handleSaveLockCard}
        onAutoTrimShot={handleAutoTrimShot}
        onPromoteFrameToAnchor={handlePromoteShotAnchor}
      />
    </div>
  );
};
