import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Check,
  Copy,
  Download,
  Film,
  RotateCcw,
  Scissors,
  Sliders,
} from 'lucide-react';
import type { EpisodeCostSummary } from '../pipeline/cacheAndCost';
import {
  convertSrtToWebVtt,
  createDefaultPostProductionConfig,
} from '../pipeline/postProductionShared';
import type {
  CostLedgerEntry,
  EpisodeSynthesisResult,
  LutPresetId,
  PostProductionConfig,
  SubtitleDeliveryMode,
} from '../pipeline/types';
import { triggerIframeSafeDownload } from '../utils/chunkedMediaDownload';

interface PipelineEpisodePlayerProps {
  episodeTitle: string;
  aspectRatio: '9:16' | '16:9';
  synthesis: EpisodeSynthesisResult | null;
  postProduction?: PostProductionConfig;
  ledger: CostLedgerEntry[];
  costSummary: EpisodeCostSummary;
  isPipelineRunning?: boolean;
  onApplyPostProduction: (nextConfig: PostProductionConfig) => Promise<void>;
  onAutoTrimAllShots?: () => Promise<void>;
  onResetAllShotTrims?: () => Promise<void>;
}

type DeliverableTab = 'mastering' | 'ledger' | 'srt' | 'houqi';

const STAGE_LABELS: Record<string, string> = {
  image: '首帧生图',
  video: '动态生视频',
  tts: '角色配音',
  subtitle: '字幕对齐',
  'script-parse': '剧本拆解',
  synthesis: '全集合成',
};

function downloadTextBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const PipelineEpisodePlayer: React.FC<PipelineEpisodePlayerProps> = ({
  episodeTitle,
  aspectRatio,
  synthesis,
  postProduction,
  ledger,
  costSummary,
  isPipelineRunning = false,
  onApplyPostProduction,
  onAutoTrimAllShots,
  onResetAllShotTrims,
}) => {
  const [activeTab, setActiveTab] = useState<DeliverableTab>('mastering');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [remastering, setRemastering] = useState(false);
  const [remasterSaved, setRemasterSaved] = useState(false);
  const [trimmingAll, setTrimmingAll] = useState(false);
  const [resettingTrims, setResettingTrims] = useState(false);
  const [mp4DownloadPct, setMp4DownloadPct] = useState<number | null>(null);
  const [zipDownloadPct, setZipDownloadPct] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [videoStreamError, setVideoStreamError] = useState(false);
  const [videoReloadKey, setVideoReloadKey] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const resolvedConfig = useMemo(
    () =>
      postProduction ??
      synthesis?.appliedPostProduction ??
      createDefaultPostProductionConfig(episodeTitle),
    [postProduction, synthesis?.appliedPostProduction, episodeTitle]
  );

  const [draftPost, setDraftPost] =
    useState<PostProductionConfig>(resolvedConfig);

  useEffect(() => {
    setDraftPost(resolvedConfig);
  }, [resolvedConfig]);

  // Build live WebVTT track Blob URL when using soft subtitles so captions preview right inside <video>
  const appliedSubtitleMode =
    synthesis?.appliedPostProduction?.subtitleMode ?? resolvedConfig.subtitleMode;

  const [vttTrackUrl, setVttTrackUrl] = useState<string | null>(null);

  useEffect(() => {
    if (
      !synthesis?.srtContent?.trim() ||
      appliedSubtitleMode === 'burned'
    ) {
      setVttTrackUrl(null);
      return;
    }
    const vtt = convertSrtToWebVtt(synthesis.srtContent);
    const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setVttTrackUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [synthesis?.srtContent, appliedSubtitleMode]);

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard API unavailable fallback
    }
  };

  const seekToShot = (startSec: number) => {
    if (videoRef.current) {
      videoRef.current.currentTime = startSec;
      void videoRef.current.play().catch(() => {});
    }
  };

  const handleRemaster = async () => {
    setRemastering(true);
    setRemasterSaved(false);
    try {
      await onApplyPostProduction(draftPost);
      setRemasterSaved(true);
      setTimeout(() => setRemasterSaved(false), 2200);
    } finally {
      setRemastering(false);
    }
  };

  const handleDownloadMasterMp4 = async () => {
    if (!synthesis?.ffmpegRenderedMp4Url || mp4DownloadPct !== null) return;
    setDownloadError(null);
    setMp4DownloadPct(0);
    const safeTitle =
      episodeTitle.replace(/[^\w\u4e00-\u9fa5_-]/g, '_').replace(/_+/g, '_') ||
      'episode_master';
    try {
      await triggerIframeSafeDownload(
        `${synthesis.ffmpegRenderedMp4Url}?download=1&filename=${encodeURIComponent(
          `${safeTitle}.mp4`
        )}`,
        `${safeTitle}.mp4`,
        'video/mp4',
        {
          onProgress: (pct) => setMp4DownloadPct(pct),
        }
      );
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : '下载成片 MP4 失败，请重试'
      );
    } finally {
      setTimeout(() => setMp4DownloadPct(null), 600);
    }
  };

  const handleDownloadPostZip = async () => {
    if (!synthesis || zipDownloadPct !== null) return;
    setDownloadError(null);
    setZipDownloadPct(0);
    const safeTitle =
      episodeTitle.replace(/[^\w\u4e00-\u9fa5_-]/g, '_').replace(/_+/g, '_') ||
      'episode';
    try {
      await triggerIframeSafeDownload(
        '/api/pipeline/export-post-zip',
        `${safeTitle}_后期剪映工程包.zip`,
        'application/zip',
        {
          onProgress: (pct) => setZipDownloadPct(pct),
        }
      );
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : '导出剪映工程包失败，请重试'
      );
    } finally {
      setTimeout(() => setZipDownloadPct(null), 600);
    }
  };

  const loudness = synthesis?.loudnessReport;
  const appliedPost = synthesis?.appliedPostProduction ?? resolvedConfig;
  const titleOffsetSec = synthesis?.titleCardDurationSec ?? 0;

  return (
    <section
      aria-label="成片合成预览与成本账本"
      className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200"
    >
      <div className="p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-slate-900">
            全集母带调色混音、零漂移字幕与花费账本
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            内置《后期剪辑技能包》duanju_warm_80.cube 暖调 3D LUT、EBU R128 -16 LUFS 响度标准化、黑底片名卡与剪映标准工程包导出
          </p>
        </div>

        <div
          role="tablist"
          aria-label="交付物与账本视图切换"
          className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'mastering'}
            onClick={() => setActiveTab('mastering')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'mastering'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            母带后期精修
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ledger'}
            onClick={() => setActiveTab('ledger')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'ledger'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            花费账本 ({ledger.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'srt'}
            onClick={() => setActiveTab('srt')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'srt'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            SRT 字幕
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'houqi'}
            onClick={() => setActiveTab('houqi')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'houqi'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            后期 plan.json
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        {/* Left Column: Full-Episode Synthesized Master Video Preview */}
        <div className="lg:col-span-5 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-900">
              FFmpeg 母带合成成片（{aspectRatio} · 24fps）
            </div>
            {synthesis?.ffmpegRenderedMp4Url && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={mp4DownloadPct !== null}
                  onClick={() => void handleDownloadMasterMp4()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {mp4DownloadPct !== null
                      ? `下载成片中 ${mp4DownloadPct}%`
                      : '下载成片 MP4'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={zipDownloadPct !== null}
                  onClick={() => void handleDownloadPostZip()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Archive className="h-3.5 w-3.5" />
                  <span>
                    {zipDownloadPct !== null
                      ? `打包下载 ${zipDownloadPct}%`
                      : '导出剪映工程包 (.zip)'}
                  </span>
                </button>
              </div>
            )}
          </div>

          {downloadError && (
            <div
              role="alert"
              className="px-3 py-2 bg-red-50 border border-red-200 rounded-md text-xs text-red-800"
            >
              {downloadError}
            </div>
          )}

          {synthesis?.ffmpegRenderedMp4Url ? (
            <div className="space-y-3">
              <div className="bg-slate-950 rounded-md overflow-hidden flex flex-col items-center justify-center">
                <video
                  ref={videoRef}
                  key={`${synthesis.ffmpegRenderedMp4Url}-${appliedSubtitleMode}-${videoReloadKey}`}
                  src={synthesis.ffmpegRenderedMp4Url}
                  controls
                  playsInline
                  preload="metadata"
                  onLoadedData={() => setVideoStreamError(false)}
                  onError={() => setVideoStreamError(true)}
                  className={
                    aspectRatio === '9:16'
                      ? 'max-h-96 w-auto mx-auto'
                      : 'w-full aspect-video'
                  }
                >
                  {vttTrackUrl && (
                    <track
                      kind="subtitles"
                      src={vttTrackUrl}
                      srcLang="zh"
                      label="中文字幕"
                      default
                    />
                  )}
                </video>
                {videoStreamError && (
                  <div className="w-full px-3 py-2 bg-slate-900 text-slate-200 text-xs flex items-center justify-between gap-2">
                    <span>视频流连接波动，可重新加载分片流：</span>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoStreamError(false);
                        setVideoReloadKey((k) => k + 1);
                      }}
                      className="px-2.5 py-1 bg-white text-slate-900 font-medium rounded hover:bg-slate-100 shrink-0"
                    >
                      重新加载视频
                    </button>
                  </div>
                )}
              </div>

              {/* Unboxed Zero-Pill Loudness & Color Mastering Telemetry */}
              <div className="text-xs text-slate-500 font-mono tabular-nums flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span>
                  {appliedPost.lutPreset === 'duanju_warm_80'
                    ? '暖调 LUT duanju_warm_80'
                    : '原片直出色彩'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {loudness && loudness.integratedLufs !== null
                    ? `实测响度 ${loudness.integratedLufs.toFixed(1)} LUFS`
                    : `目标响度 ${appliedPost.targetLufs} LUFS`}
                </span>
                {loudness && loudness.truePeakDb !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>真峰值 {loudness.truePeakDb.toFixed(1)} dBTP</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>
                  {appliedPost.subtitleMode === 'burned'
                    ? '硬字幕已烧录'
                    : '外挂软字幕'}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs text-slate-500 tabular-nums">
                  总时长 {Number(synthesis.totalDurationSec.toFixed(2))}s
                  {titleOffsetSec > 0 ? `（含片头 ${titleOffsetSec}s）` : ''} · 点击分镜时间码跳转定位：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {titleOffsetSec > 0 && (
                    <button
                      type="button"
                      onClick={() => seekToShot(0)}
                      className="px-2.5 py-1 text-xs font-mono tabular-nums text-slate-800 bg-slate-200/80 hover:bg-slate-300/80 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      片头 0.0s
                    </button>
                  )}
                  {synthesis.shotTimeline.map((item) => (
                    <button
                      key={item.shotId}
                      type="button"
                      onClick={() => seekToShot(item.startSec)}
                      className="px-2.5 py-1 text-xs font-mono tabular-nums text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      #{String(item.shotNumber).padStart(2, '0')}{' '}
                      {item.startSec.toFixed(1)}s
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-14 px-4 bg-slate-50 rounded-md flex flex-col items-center justify-center text-center space-y-2">
              <Film className="h-7 w-7 text-slate-400" />
              <div className="text-xs font-medium text-slate-700">
                尚未生成全集母带视频
              </div>
              <p className="text-xs text-slate-500 max-w-xs">
                点击上方「启动全集流水线」完成各镜生图、生视频与配音后，FFmpeg 将自动应用 3D LUT 调色与 -16 LUFS 混音合成完整剧集 MP4。
              </p>
            </div>
          )}
        </div>

        {/* Right Column: Mastering Console / Cost Ledger / SRT / houqi plan.json */}
        <div className="lg:col-span-7 flex flex-col">
          {activeTab === 'mastering' && (
            <div className="flex-1 flex flex-col divide-y divide-slate-200">
              {/* Unboxed Loudness & Spec Inspection Strip */}
              <div className="px-5 py-3 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                <span>
                  响度体检：
                  <strong className="font-mono text-slate-900">
                    {loudness && loudness.integratedLufs !== null
                      ? `${loudness.integratedLufs.toFixed(1)} LUFS`
                      : '待测算'}
                  </strong>
                  {' · '}
                  真峰值：
                  <strong className="font-mono text-slate-900">
                    {loudness && loudness.truePeakDb !== null
                      ? `${loudness.truePeakDb.toFixed(1)} dBTP`
                      : '待测算'}
                  </strong>
                  {loudness && loudness.integratedLufs !== null && (
                    <>
                      {' · '}
                      <span
                        className={
                          loudness.withinSpec
                            ? 'text-emerald-700 font-medium'
                            : 'text-amber-700 font-medium'
                        }
                      >
                        {loudness.withinSpec
                          ? '符合短剧播出规范'
                          : '超出目标容差'}
                      </span>
                    </>
                  )}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  母带重混仅调用本地 FFmpeg · 模型记账 $0.0000
                </span>
              </div>

              <div className="p-5 space-y-4 flex-1">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label
                      htmlFor="post-lut-preset"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      3D LUT 调色预设
                    </label>
                    <select
                      id="post-lut-preset"
                      disabled={isPipelineRunning || remastering}
                      value={draftPost.lutPreset}
                      onChange={(e) =>
                        setDraftPost((prev) => ({
                          ...prev,
                          lutPreset: e.target.value as LutPresetId,
                        }))
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    >
                      <option value="duanju_warm_80">
                        暖调短剧 LUT（duanju_warm_80.cube）
                      </option>
                      <option value="neutral_clean">
                        原片直出（不挂载 3D LUT）
                      </option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="post-target-lufs"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      对白目标响度（EBU R128）
                    </label>
                    <select
                      id="post-target-lufs"
                      disabled={isPipelineRunning || remastering}
                      value={draftPost.targetLufs}
                      onChange={(e) =>
                        setDraftPost((prev) => ({
                          ...prev,
                          targetLufs: Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    >
                      <option value={-16}>-16 LUFS（短剧行业标准）</option>
                      <option value={-14}>-14 LUFS（移动端外放增强）</option>
                      <option value={-18}>-18 LUFS（电影宽动态）</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="post-subtitle-mode"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      成片字幕交付方式
                    </label>
                    <select
                      id="post-subtitle-mode"
                      disabled={isPipelineRunning || remastering}
                      value={draftPost.subtitleMode}
                      onChange={(e) =>
                        setDraftPost((prev) => ({
                          ...prev,
                          subtitleMode: e.target.value as SubtitleDeliveryMode,
                        }))
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    >
                      <option value="soft">
                        外挂软字幕（网页内嵌预览 + SRT）
                      </option>
                      <option value="burned">
                        硬字幕烧录进画面（适合直发审片）
                      </option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-0.5">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isPipelineRunning || remastering}
                      checked={draftPost.enableSharpenAndGrain}
                      onChange={(e) =>
                        setDraftPost((prev) => ({
                          ...prev,
                          enableSharpenAndGrain: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-300 text-slate-900"
                    />
                    <span>微锐化 0.35 + 电影轻颗粒 3（退去 AI 塑料感）</span>
                  </label>

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isPipelineRunning || remastering}
                      checked={draftPost.enableFadeInOut}
                      onChange={(e) =>
                        setDraftPost((prev) => ({
                          ...prev,
                          enableFadeInOut: e.target.checked,
                        }))
                      }
                      className="rounded border-slate-300 text-slate-900"
                    />
                    <span>正片首尾呼吸淡入淡出（开头 1.2s / 结尾 1.5s）</span>
                  </label>
                </div>

                {/* Black Title Card Configuration */}
                <div className="pt-3.5 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-900 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={isPipelineRunning || remastering}
                        checked={draftPost.titleCard.enabled}
                        onChange={(e) =>
                          setDraftPost((prev) => ({
                            ...prev,
                            titleCard: {
                              ...prev.titleCard,
                              enabled: e.target.checked,
                            },
                          }))
                        }
                        className="rounded border-slate-300 text-slate-900"
                      />
                      <span>
                        启用开头黑底片名卡（参照《片名卡模板.html》，自动顺延全集字幕与时间码）
                      </span>
                    </label>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label
                        htmlFor="post-title-series"
                        className="block text-[11px] text-slate-500 mb-1"
                      >
                        系列名 / 剧名
                      </label>
                      <input
                        id="post-title-series"
                        type="text"
                        disabled={isPipelineRunning || remastering}
                        value={draftPost.titleCard.seriesName}
                        onChange={(e) =>
                          setDraftPost((prev) => ({
                            ...prev,
                            titleCard: {
                              ...prev.titleCard,
                              seriesName: e.target.value,
                            },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="post-title-epname"
                        className="block text-[11px] text-slate-500 mb-1"
                      >
                        本集分集片名
                      </label>
                      <input
                        id="post-title-epname"
                        type="text"
                        disabled={isPipelineRunning || remastering}
                        value={draftPost.titleCard.episodeName}
                        onChange={(e) =>
                          setDraftPost((prev) => ({
                            ...prev,
                            titleCard: {
                              ...prev.titleCard,
                              episodeName: e.target.value,
                            },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="post-title-eplabel"
                        className="block text-[11px] text-slate-500 mb-1"
                      >
                        集数标记
                      </label>
                      <input
                        id="post-title-eplabel"
                        type="text"
                        disabled={isPipelineRunning || remastering}
                        value={draftPost.titleCard.episodeLabel}
                        onChange={(e) =>
                          setDraftPost((prev) => ({
                            ...prev,
                            titleCard: {
                              ...prev.titleCard,
                              episodeLabel: e.target.value,
                            },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="post-title-dur"
                        className="block text-[11px] text-slate-500 mb-1"
                      >
                        片名卡时长（秒）
                      </label>
                      <input
                        id="post-title-dur"
                        type="number"
                        min={1.5}
                        max={6}
                        step={0.25}
                        disabled={isPipelineRunning || remastering}
                        value={draftPost.titleCard.durationSec}
                        onChange={(e) =>
                          setDraftPost((prev) => ({
                            ...prev,
                            titleCard: {
                              ...prev.titleCard,
                              durationSec: Number(e.target.value) || 3.5,
                            },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-5 py-3.5 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-500">
                  工程包内含：分镜 MP4 + 独立 WAV + 双时间轴 SRT + duanju_warm_80.cube + 片名卡 HTML + houqi_render.py
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {synthesis && onAutoTrimAllShots && (
                    <button
                      type="button"
                      disabled={
                        isPipelineRunning ||
                        remastering ||
                        trimmingAll ||
                        resettingTrims
                      }
                      onClick={async () => {
                        setTrimmingAll(true);
                        try {
                          await onAutoTrimAllShots();
                        } finally {
                          setTrimmingAll(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Scissors className="h-3.5 w-3.5" />
                      <span>
                        {trimmingAll
                          ? '正在全集智能精剪...'
                          : '全集智能精剪 ($0)'}
                      </span>
                    </button>
                  )}
                  {synthesis && onResetAllShotTrims && (
                    <button
                      type="button"
                      disabled={
                        isPipelineRunning ||
                        remastering ||
                        trimmingAll ||
                        resettingTrims
                      }
                      onClick={async () => {
                        setResettingTrims(true);
                        try {
                          await onResetAllShotTrims();
                        } finally {
                          setResettingTrims(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>
                        {resettingTrims ? '正在恢复原片...' : '恢复原片时长'}
                      </span>
                    </button>
                  )}
                  {synthesis && (
                    <button
                      type="button"
                      disabled={zipDownloadPct !== null}
                      onClick={() => void handleDownloadPostZip()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Archive className="h-3.5 w-3.5" />
                      <span>
                        {zipDownloadPct !== null
                          ? `正在导出工程包 ${zipDownloadPct}%...`
                          : '导出后期 / 剪映工程包 (.zip)'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isPipelineRunning || remastering || !synthesis}
                    onClick={() => void handleRemaster()}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      !synthesis || isPipelineRunning || remastering
                        ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    {remasterSaved ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Sliders className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {remastering
                        ? '正在母带调色与混音...'
                        : remasterSaved
                          ? '已更新母带成片'
                          : '应用母带调色与重混'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'ledger' && (
            <div className="flex-1 flex flex-col divide-y divide-slate-200">
              <div className="px-5 py-3 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                <span>
                  本集实付：
                  <strong className="font-mono text-slate-900">
                    ${costSummary.totalChargedUsd.toFixed(4)}
                  </strong>
                  {' · '}
                  缓存省下：
                  <strong className="font-mono text-emerald-700">
                    ${costSummary.totalSavedUsd.toFixed(4)}
                  </strong>
                  {' · '}
                  缓存命中率：
                  <strong className="font-mono text-slate-900">
                    {costSummary.cacheHitRatePercent}%
                  </strong>
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  生图 ${(costSummary.byStageUsd.image ?? 0).toFixed(2)} · 视频 $
                  {(costSummary.byStageUsd.video ?? 0).toFixed(2)} · 配音 $
                  {(costSummary.byStageUsd.tts ?? 0).toFixed(2)}
                </span>
              </div>

              {ledger.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  暂无调用花费记录。运行流水线或单镜增量重做后，每一笔生图、生视频、配音调用与缓存命中节省金额都会实时记入此账本。
                </div>
              ) : (
                <div className="overflow-x-auto max-h-96 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                        <th className="py-2.5 px-4 font-medium">镜号</th>
                        <th className="py-2.5 px-3 font-medium">阶段</th>
                        <th className="py-2.5 px-3 font-medium">
                          内容指纹 (SHA-256)
                        </th>
                        <th className="py-2.5 px-3 font-medium">计费状态</th>
                        <th className="py-2.5 px-3 font-medium text-right">
                          耗时
                        </th>
                        <th className="py-2.5 px-4 font-medium text-right">
                          实付 / 节省
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ledger.slice(0, 50).map((entry) => (
                        <tr key={entry.id} className="hover:bg-slate-50/80">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-900">
                            #{String(entry.shotNumber).padStart(2, '0')}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                            {STAGE_LABELS[entry.stage] ?? entry.stage}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                            {entry.inputHash.slice(0, 12)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {entry.cacheHit ? (
                              <span className="text-teal-700 font-medium">
                                缓存复用
                              </span>
                            ) : (
                              <span className="text-slate-700">实算扣费</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                            {entry.latencyMs}ms
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                            {entry.cacheHit ? (
                              <span className="text-emerald-700 font-medium">
                                省 ${entry.savedUsd.toFixed(4)}
                              </span>
                            ) : (
                              <span className="text-slate-900">
                                ${entry.chargedUsd.toFixed(4)}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'srt' && (
            <div className="p-5 space-y-3 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">
                  零漂移全集字幕文件（按真实配音时长与片名卡偏移自动校准）
                </span>
                {synthesis?.srtContent && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy('srt', synthesis.srtContent)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      {copiedKey === 'srt' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedKey === 'srt' ? '已复制' : '复制 SRT'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextBlob(
                          'episode.srt',
                          synthesis.srtContent,
                          'text/plain;charset=utf-8'
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>下载 episode.srt</span>
                    </button>
                  </div>
                )}
              </div>

              <pre className="p-3.5 bg-slate-950 text-slate-100 rounded-md text-xs font-mono leading-relaxed overflow-x-auto max-h-80 overflow-y-auto">
                {synthesis?.srtContent ||
                  '运行流水线后将在此自动生成标准 SRT 时间码字幕...'}
              </pre>
            </div>
          )}

          {activeTab === 'houqi' && (
            <div className="p-5 space-y-3 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">
                  兼容《AI短剧后期剪辑技能包》houqi_render.py 的剪辑计划 JSON
                </span>
                {synthesis?.houqiPlanJson && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy('houqi', synthesis.houqiPlanJson)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      {copiedKey === 'houqi' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {copiedKey === 'houqi' ? '已复制' : '复制 JSON'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextBlob(
                          'plan.json',
                          synthesis.houqiPlanJson,
                          'application/json;charset=utf-8'
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>下载 plan.json</span>
                    </button>
                  </div>
                )}
              </div>

              <pre className="p-3.5 bg-slate-950 text-slate-100 rounded-md text-xs font-mono leading-relaxed overflow-x-auto max-h-80 overflow-y-auto">
                {synthesis?.houqiPlanJson ||
                  '运行流水线后将在此导出可直接交由 houqi_render.py 调色混音的 plan.json...'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
