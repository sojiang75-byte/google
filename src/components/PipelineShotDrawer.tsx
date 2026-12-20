import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Dices,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { compileShotConsistencyPayload } from '../pipeline/consistencyEngine';
import type { ShotRerunMode } from '../pipeline/orchestrator';
import { PROMPT_DIALECT_LABELS } from '../pipeline/promptDialects';
import { computeEffectiveShotTrimWindow } from '../pipeline/shotGuardrails';
import type {
  AdapterProviderId,
  AssetLockCard,
  DialogueDeliveryMode,
  PipelineShot,
  PipelineStageName,
  PromptDialectId,
  VisualQualityTier,
} from '../pipeline/types';
import {
  WASTE_CLIP_DIAGNOSTIC_RULES,
  WASTE_LAYER_FILTER_TABS,
  type WastePromptLayerId,
} from '../pipeline/wasteClipDiagnostics';

interface PipelineShotDrawerProps {
  shot: PipelineShot | null;
  episodeShots?: PipelineShot[];
  lockCard: AssetLockCard;
  providerId: AdapterProviderId;
  promptDialect?: PromptDialectId;
  visualQualityTier?: VisualQualityTier;
  isPipelineRunning: boolean;
  onClose: () => void;
  onSubmitShotUpdate: (
    shotId: string,
    patch: Omit<Partial<PipelineShot>, 'trimStartSec' | 'trimEndSec'> & {
      trimStartSec?: number | null;
      trimEndSec?: number | null;
    },
    rerunMode: ShotRerunMode
  ) => Promise<void>;
  onSelectVersion: (
    shotId: string,
    stage: PipelineStageName,
    versionId: string
  ) => Promise<void>;
  onSaveLockCard?: (nextCard: AssetLockCard) => Promise<void>;
  onAutoTrimShot?: (shotId: string) => Promise<string | void>;
  onPromoteFrameToAnchor?: (params: {
    shotId: string;
    targetType: 'character' | 'scene' | 'prop';
    targetId: string;
  }) => Promise<void>;
}

const SHOT_SIZES = ['大远景', '全景', '中景', '近景', '面部特写', '局部特写'];
const CAMERA_ANGLES = [
  '平视机位',
  '过肩机位',
  '微仰拍机位',
  '微俯拍机位',
  '侧面机位',
];
const CAMERA_MOVEMENTS = [
  '固定镜头',
  '手持呼吸感微晃',
  '缓慢推镜头',
  '缓慢拉镜头',
  '横向摇镜',
];
const FOCAL_LENGTHS = ['24mm', '35mm', '50mm', '85mm', '105mm'];

export const PipelineShotDrawer: React.FC<PipelineShotDrawerProps> = ({
  shot,
  episodeShots,
  lockCard,
  providerId,
  promptDialect = 'universal-7layer',
  visualQualityTier = 'draft-economy',
  isPipelineRunning,
  onClose,
  onSubmitShotUpdate,
  onSelectVersion,
  onSaveLockCard,
  onAutoTrimShot,
  onPromoteFrameToAnchor,
}) => {
  const [sceneId, setSceneId] = useState('');
  const [characterIds, setCharacterIds] = useState<string[]>([]);
  const [speakerCharacterId, setSpeakerCharacterId] = useState<string>('');
  const [propIds, setPropIds] = useState<string[] | undefined>(undefined);
  const [deliveryMode, setDeliveryMode] =
    useState<DialogueDeliveryMode>('spoken');
  const [shotSize, setShotSize] = useState('近景');
  const [cameraAngle, setCameraAngle] = useState('平视机位');
  const [cameraMovement, setCameraMovement] = useState('固定镜头');
  const [focalLength, setFocalLength] = useState('50mm');
  const [durationSec, setDurationSec] = useState(3);
  const [seed, setSeed] = useState(1001);
  const [blocking, setBlocking] = useState('');
  const [actionDescription, setActionDescription] = useState('');
  const [dialogue, setDialogue] = useState('');
  const [injectTransientFault, setInjectTransientFault] = useState(false);
  const [submittingMode, setSubmittingMode] = useState<ShotRerunMode | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewDialect, setPreviewDialect] =
    useState<PromptDialectId>(promptDialect);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // 21-Class Waste-Clip Layer Diagnostic & Lock-Card Writeback State
  const [wasteLayerFilter, setWasteLayerFilter] = useState<
    'all' | WastePromptLayerId
  >('all');
  const [selectedWasteRuleId, setSelectedWasteRuleId] = useState<string>(
    WASTE_CLIP_DIAGNOSTIC_RULES[0].id
  );
  const [diagnosticFeedback, setDiagnosticFeedback] = useState<string | null>(
    null
  );
  const [writingLockCard, setWritingLockCard] = useState(false);
  const [polishingWithGlm, setPolishingWithGlm] = useState(false);
  const [glmPolishNote, setGlmPolishNote] = useState<string | null>(null);

  // $0 Non-Destructive In/Out Clip Trimming & Visual Anchor Promotion State
  const [trimInSec, setTrimInSec] = useState<number>(0);
  const [trimOutSec, setTrimOutSec] = useState<number>(3);
  const [autoTrimming, setAutoTrimming] = useState(false);
  const [promotingAnchor, setPromotingAnchor] = useState(false);
  const [anchorTargetKey, setAnchorTargetKey] = useState<string>('');
  const [postTrimFeedback, setPostTrimFeedback] = useState<string | null>(null);

  useEffect(() => {
    setPreviewDialect(promptDialect);
  }, [promptDialect]);

  useEffect(() => {
    if (!shot) return;
    setSceneId(shot.sceneId);
    setCharacterIds(shot.characterIds);
    setGlmPolishNote(null);
    setSpeakerCharacterId(shot.speakerCharacterId ?? '');
    setPropIds(shot.propIds);
    setDeliveryMode(shot.deliveryMode ?? 'spoken');
    setShotSize(shot.shotSize);
    setCameraAngle(shot.cameraAngle);
    setCameraMovement(shot.cameraMovement);
    setFocalLength(shot.focalLength);
    setDurationSec(shot.durationSec);
    const effTrim = computeEffectiveShotTrimWindow(shot);
    setTrimInSec(effTrim.trimStartSec);
    setTrimOutSec(effTrim.trimEndSec);
    setAnchorTargetKey(`scene:${shot.sceneId}`);
    setPostTrimFeedback(null);
    setSeed(shot.seed);
    setBlocking(shot.blocking);
    setActionDescription(shot.actionDescription);
    setDialogue(shot.dialogue);
    setInjectTransientFault((shot.simulateTransientFailures ?? 0) > 0);
    setErrorMsg(null);
    setCopiedPrompt(false);
    setDiagnosticFeedback(null);
  }, [shot]);

  const liveDraftShot: PipelineShot | null = useMemo(() => {
    if (!shot) return null;
    return {
      ...shot,
      sceneId,
      characterIds,
      speakerCharacterId: dialogue.trim()
        ? speakerCharacterId || characterIds[0] || null
        : null,
      propIds,
      deliveryMode,
      shotSize,
      cameraAngle,
      cameraMovement,
      focalLength,
      durationSec,
      seed,
      blocking,
      actionDescription,
      dialogue,
    };
  }, [
    shot,
    sceneId,
    characterIds,
    speakerCharacterId,
    propIds,
    deliveryMode,
    shotSize,
    cameraAngle,
    cameraMovement,
    focalLength,
    durationSec,
    seed,
    blocking,
    actionDescription,
    dialogue,
  ]);

  const liveCompiled = useMemo(() => {
    if (!liveDraftShot) return null;
    const draftEpisodeShots =
      episodeShots && episodeShots.length > 0
        ? episodeShots.map((s) => (s.id === liveDraftShot.id ? liveDraftShot : s))
        : undefined;
    return compileShotConsistencyPayload(liveDraftShot, lockCard, providerId, {
      promptDialect,
      visualQualityTier,
      episodeShots: draftEpisodeShots,
    });
  }, [
    liveDraftShot,
    episodeShots,
    lockCard,
    providerId,
    promptDialect,
    visualQualityTier,
  ]);

  if (!shot || !liveDraftShot || !liveCompiled) return null;

  const displayedVideoPrompt =
    liveCompiled.dialectPrompts?.[previewDialect] ??
    liveCompiled.compiledVideoPrompt;

  const handleCopyVideoPrompt = async () => {
    try {
      await navigator.clipboard.writeText(displayedVideoPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      setErrorMsg('剪贴板复制受限，请手动框选提示词文本复制');
    }
  };

  const imageDirty =
    shot.stages.image.inputHash !== liveCompiled.hashes.imageInputHash ||
    (shot.stages.image.status !== 'succeeded' &&
      shot.stages.image.status !== 'cached');
  const videoDirty =
    imageDirty ||
    shot.stages.video.inputHash !== liveCompiled.hashes.videoInputHash ||
    (shot.stages.video.status !== 'succeeded' &&
      shot.stages.video.status !== 'cached');
  const ttsDirty =
    dialogue.trim().length > 0 &&
    (shot.stages.tts.inputHash !== liveCompiled.hashes.ttsInputHash ||
      (shot.stages.tts.status !== 'succeeded' &&
        shot.stages.tts.status !== 'cached'));

  const toggleCharacter = (cid: string) => {
    setCharacterIds((prev) => {
      if (prev.includes(cid)) {
        const next = prev.filter((id) => id !== cid);
        if (speakerCharacterId === cid) {
          setSpeakerCharacterId(next[0] ?? '');
        }
        return next;
      }
      return [...prev, cid];
    });
  };

  const toggleProp = (pid: string) => {
    const baseList = propIds ?? liveCompiled.activePropIds;
    if (baseList.includes(pid)) {
      setPropIds(baseList.filter((id) => id !== pid));
    } else {
      setPropIds([...baseList, pid]);
    }
  };

  const handleAction = async (mode: ShotRerunMode, randomizeSeed = false) => {
    setSubmittingMode(mode);
    setErrorMsg(null);
    const nextSeed = randomizeSeed
      ? Math.floor(1000 + Math.random() * 8999)
      : seed;
    if (randomizeSeed) setSeed(nextSeed);

    try {
      await onSubmitShotUpdate(
        shot.id,
        {
          sceneId,
          characterIds,
          speakerCharacterId: dialogue.trim()
            ? speakerCharacterId || characterIds[0] || null
            : null,
          propIds,
          deliveryMode,
          shotSize,
          cameraAngle,
          cameraMovement,
          focalLength,
          durationSec: Math.max(1, Math.min(12, Number(durationSec) || 3)),
          seed: nextSeed,
          blocking,
          actionDescription,
          dialogue,
          simulateTransientFailures: injectTransientFault ? 1 : 0,
        },
        mode
      );
      if (mode !== 'save-only') {
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '单镜重做执行失败');
    } finally {
      setSubmittingMode(null);
    }
  };

  const busy =
    isPipelineRunning ||
    submittingMode !== null ||
    writingLockCard ||
    polishingWithGlm ||
    autoTrimming ||
    promotingAnchor;

  const activeVidVer = shot.stages.video.versions.find(
    (v) => v.versionId === shot.stages.video.activeVersionId
  );
  const activeImgVer = shot.stages.image.versions.find(
    (v) => v.versionId === shot.stages.image.activeVersionId
  );
  const hasMp4Video = Boolean(
    activeVidVer?.mediaUrl && activeVidVer.mimeType === 'video/mp4'
  );
  const hasExtractableRaster =
    hasMp4Video ||
    Boolean(
      activeImgVer?.mediaUrl &&
        activeImgVer.mimeType !== 'image/svg+xml'
    );

  const liveTrimPreview = computeEffectiveShotTrimWindow({
    durationSec,
    trimStartSec: trimInSec,
    trimEndSec: trimOutSec,
  });

  const handleApplyTrimRemaster = async (resetFull = false) => {
    setSubmittingMode('remaster-trim-only');
    setErrorMsg(null);
    setPostTrimFeedback(null);
    try {
      const nextIn = resetFull ? null : liveTrimPreview.trimStartSec;
      const nextOut = resetFull ? null : liveTrimPreview.trimEndSec;
      await onSubmitShotUpdate(
        shot.id,
        {
          trimStartSec: nextIn,
          trimEndSec: nextOut,
        },
        'remaster-trim-only'
      );
      if (resetFull) {
        setTrimInSec(0);
        setTrimOutSec(durationSec);
        setPostTrimFeedback('已恢复本镜完整原片时长，并完成全集母带与字幕 $0 同步重混。');
      } else {
        setPostTrimFeedback(
          `已应用无损精剪（保留 ${liveTrimPreview.trimStartSec}s – ${liveTrimPreview.trimEndSec}s，净长 ${liveTrimPreview.trimmedDurationSec}s），母带与字幕已 $0 同步更新。`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '应用出入点精剪失败');
    } finally {
      setSubmittingMode(null);
    }
  };

  const handleSmartAutoTrim = async () => {
    if (!onAutoTrimShot) return;
    setAutoTrimming(true);
    setErrorMsg(null);
    setPostTrimFeedback(null);
    try {
      const reason = await onAutoTrimShot(shot.id);
      setPostTrimFeedback(
        reason
          ? `FFmpeg 静帧/静音扫描完成（$0）：${reason}`
          : 'FFmpeg 静帧/静音扫描与母带重混已完成（$0）。'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '智能静帧/静音检测失败');
    } finally {
      setAutoTrimming(false);
    }
  };

  const handlePromoteAnchor = async () => {
    if (!onPromoteFrameToAnchor || !anchorTargetKey) return;
    const [rawType, rawId] = anchorTargetKey.split(':');
    const targetType: 'character' | 'scene' | 'prop' =
      rawType === 'character'
        ? 'character'
        : rawType === 'prop'
          ? 'prop'
          : 'scene';
    if (!rawId) return;
    setPromotingAnchor(true);
    setErrorMsg(null);
    setPostTrimFeedback(null);
    try {
      await onPromoteFrameToAnchor({
        shotId: shot.id,
        targetType,
        targetId: rawId,
      });
      const label =
        targetType === 'scene'
          ? lockCard.scenes.find((s) => s.id === rawId)?.name ?? rawId
          : targetType === 'prop'
            ? (lockCard.props ?? []).find((p) => p.id === rawId)?.name ?? rawId
            : lockCard.characters.find((c) => c.id === rawId)?.tag ?? rawId;
      const typeName =
        targetType === 'scene'
          ? '场景'
          : targetType === 'prop'
            ? '关键道具'
            : '角色';
      setPostTrimFeedback(
        `已提取本镜实拍高清帧并锁入${typeName}「${label}」，后续同场/同角色/同道具镜头将自动使用该实拍参考图！`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '提取实拍帧锁入资产卡失败');
    } finally {
      setPromotingAnchor(false);
    }
  };

  const handlePolishWithGlm = async () => {
    if (!shot) return;
    setErrorMsg(null);
    setGlmPolishNote(null);
    setPolishingWithGlm(true);
    try {
      const res = await fetch('/api/pipeline/llm/polish-shot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shotId: shot.id,
          draft: {
            shotSize,
            cameraAngle,
            cameraMovement,
            blocking,
            actionDescription,
            dialogue,
          },
        }),
      });
      const json = (await res.json()) as {
        blocking?: string;
        actionDescription?: string;
        directorNote?: string;
        modelId?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || `GLM-5.4 精修失败 (${res.status})`);
      }
      if (json.blocking) setBlocking(json.blocking);
      if (json.actionDescription) setActionDescription(json.actionDescription);
      setGlmPolishNote(
        `GLM-5.4（${json.modelId ?? 'zai-org/GLM-5.4'}）已精修：${
          json.directorNote ?? '已强化轴线走位与克制微表情细节'
        }`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '调用 GLM-5.4 精修单镜失败'
      );
    } finally {
      setPolishingWithGlm(false);
    }
  };

  const filteredWasteRules =
    wasteLayerFilter === 'all'
      ? WASTE_CLIP_DIAGNOSTIC_RULES
      : WASTE_CLIP_DIAGNOSTIC_RULES.filter(
          (r) => r.primaryLayerGroup === wasteLayerFilter
        );

  const activeWasteRule =
    filteredWasteRules.find((r) => r.id === selectedWasteRuleId) ??
    filteredWasteRules[0] ??
    WASTE_CLIP_DIAGNOSTIC_RULES[0];

  const handleApplyShotPrescription = () => {
    const res = activeWasteRule.buildShotPrescription(liveDraftShot, lockCard);
    const p = res.patch;
    if (p.sceneId !== undefined) setSceneId(p.sceneId);
    if (p.characterIds !== undefined) setCharacterIds(p.characterIds);
    if (p.speakerCharacterId !== undefined) {
      setSpeakerCharacterId(p.speakerCharacterId ?? '');
    }
    if (p.propIds !== undefined) setPropIds(p.propIds);
    if (p.deliveryMode !== undefined) setDeliveryMode(p.deliveryMode);
    if (p.shotSize !== undefined) setShotSize(p.shotSize);
    if (p.cameraAngle !== undefined) setCameraAngle(p.cameraAngle);
    if (p.cameraMovement !== undefined) setCameraMovement(p.cameraMovement);
    if (p.focalLength !== undefined) setFocalLength(p.focalLength);
    if (p.durationSec !== undefined) setDurationSec(p.durationSec);
    if (p.blocking !== undefined) setBlocking(p.blocking);
    if (p.actionDescription !== undefined) {
      setActionDescription(p.actionDescription);
    }
    if (p.dialogue !== undefined) setDialogue(p.dialogue);
    if (p.seed !== undefined) setSeed(p.seed);

    setDiagnosticFeedback(
      `单镜按层处方已填入（只改 ${res.appliedLayer}）：${res.changeNote}。可直接在上方检查或点击底部「保存并智能增量重做」。`
    );
  };

  const handleWritebackToLockCard = async () => {
    if (!onSaveLockCard) return;
    setWritingLockCard(true);
    setErrorMsg(null);
    try {
      const wb = activeWasteRule.buildLockCardWriteback(liveDraftShot, lockCard);
      await onSaveLockCard(wb.nextLockCard);
      setDiagnosticFeedback(
        wb.alreadyPresent
          ? `本集锁定卡「${wb.targetSection}」已包含该防崩条款，无需重复追加。`
          : `已沉淀补回本集锁定卡（${wb.targetSection}）：${wb.writebackNote}。本集全部镜头与新建下一集将自动继承！`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '回写本集锁定卡失败'
      );
    } finally {
      setWritingLockCard(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/45 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shot-drawer-title"
    >
      <div className="w-full max-w-2xl bg-white h-full flex flex-col border-l border-slate-200 shadow-xl">
        {/* Drawer Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2
              id="shot-drawer-title"
              className="text-base font-semibold text-slate-900 tabular-nums"
            >
              单镜头独立精修与增量重做 · 第 #{String(shot.shotNumber).padStart(2, '0')} 镜
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              DAG 脏节点自动推导：仅修改台词时只重跑配音与字幕，不破坏已有画面与视频缓存
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭单镜头精修抽屉"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
          {errorMsg && (
            <div className="px-6 py-3 bg-red-50 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          {/* Section 1: Asset Binding */}
          <div className="p-6 space-y-4">
            <div className="text-xs font-semibold text-slate-900">
              01. 场景与出场角色锚点绑定
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="drawer-scene"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  绑定固定场景资产
                </label>
                <select
                  id="drawer-scene"
                  disabled={busy}
                  value={sceneId}
                  onChange={(e) => setSceneId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                >
                  {lockCard.scenes.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.id} · {sc.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="drawer-speaker"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  开口说话角色（决定锁定音色）
                </label>
                <select
                  id="drawer-speaker"
                  disabled={busy || dialogue.trim().length === 0}
                  value={speakerCharacterId}
                  onChange={(e) => setSpeakerCharacterId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                >
                  <option value="">自动匹配首位出场角色</option>
                  {lockCard.characters.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.tag}（音色：{ch.voiceConfig.voiceId}）
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-700 mb-1.5">
                本镜实际同框角色（未勾选角色不会注入参考图，防止串脸）
              </div>
              <div className="flex flex-wrap gap-2">
                {lockCard.characters.map((ch) => {
                  const checked = characterIds.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      disabled={busy}
                      onClick={() => toggleCharacter(ch.id)}
                      aria-pressed={checked}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        checked
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {ch.id} · {ch.tag}
                    </button>
                  );
                })}
              </div>
            </div>

            {(lockCard.props ?? []).length > 0 && (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-medium text-slate-700">
                    本镜台面/手持关键道具（
                    {propIds === undefined
                      ? '跨镜台面驻留自动继承'
                      : propIds.length === 0
                        ? '已设为无道具净空区'
                        : '已手动锁定在场道具'}
                    ）
                  </span>
                  <div className="flex items-center gap-2">
                    {!(Array.isArray(propIds) && propIds.length === 0) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setPropIds([])}
                        className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline whitespace-nowrap"
                      >
                        设为无道具净空区
                      </button>
                    )}
                    {propIds !== undefined && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setPropIds(undefined)}
                        className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline whitespace-nowrap"
                      >
                        恢复跨镜自动继承
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(lockCard.props ?? []).map((pr) => {
                    const checked = liveCompiled.activePropIds.includes(pr.id);
                    return (
                      <button
                        key={pr.id}
                        type="button"
                        disabled={busy}
                        onClick={() => toggleProp(pr.id)}
                        aria-pressed={checked}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                          checked
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {pr.id} · {pr.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Section 2: Camera, Blocking, Action & Dialogue */}
          <div className="p-6 space-y-4">
            <div className="text-xs font-semibold text-slate-900">
              02. 摄影机规格、调度与对白修改
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="drawer-shot-size"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  景别
                </label>
                <select
                  id="drawer-shot-size"
                  disabled={busy}
                  value={shotSize}
                  onChange={(e) => setShotSize(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md"
                >
                  {SHOT_SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="drawer-angle"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  机位角度
                </label>
                <select
                  id="drawer-angle"
                  disabled={busy}
                  value={cameraAngle}
                  onChange={(e) => setCameraAngle(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md"
                >
                  {CAMERA_ANGLES.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="drawer-movement"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  运镜方式
                </label>
                <select
                  id="drawer-movement"
                  disabled={busy}
                  value={cameraMovement}
                  onChange={(e) => setCameraMovement(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md"
                >
                  {CAMERA_MOVEMENTS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="drawer-focal"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  镜头焦段
                </label>
                <select
                  id="drawer-focal"
                  disabled={busy}
                  value={focalLength}
                  onChange={(e) => setFocalLength(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md"
                >
                  {FOCAL_LENGTHS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="drawer-duration"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  时长（秒）
                </label>
                <input
                  id="drawer-duration"
                  type="number"
                  min={1}
                  max={12}
                  disabled={busy}
                  value={durationSec}
                  onChange={(e) => setDurationSec(Number(e.target.value) || 3)}
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="drawer-seed"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  抽卡种子 (Seed)
                </label>
                <input
                  id="drawer-seed"
                  type="number"
                  disabled={busy}
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value) || 1001)}
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>
            </div>

            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-1.5">
                <label
                  htmlFor="drawer-blocking"
                  className="block text-xs font-medium text-slate-700"
                >
                  人物站位与画面构图
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePolishWithGlm()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {polishingWithGlm
                      ? 'GLM-5.4 正在精修调度...'
                      : 'GLM-5.4 精修本镜走位与微表情'}
                  </span>
                </button>
              </div>
              <input
                id="drawer-blocking"
                type="text"
                disabled={busy}
                value={blocking}
                onChange={(e) => setBlocking(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              />
              {glmPolishNote && (
                <div className="text-xs text-emerald-800 mt-1.5">
                  {glmPolishNote}
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="drawer-action"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                动作与微表情调度（无需重复描写五官，五官由身份板接管）
              </label>
              <textarea
                id="drawer-action"
                rows={2}
                disabled={busy}
                value={actionDescription}
                onChange={(e) => setActionDescription(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              />
            </div>

            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-1">
                <label
                  htmlFor="drawer-dialogue"
                  className="block text-xs font-medium text-slate-700"
                >
                  角色对白台词（仅改文本时，智能增量重做不会重跑画面与视频）
                </label>
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="drawer-delivery-mode"
                    className="text-[11px] text-slate-500 whitespace-nowrap"
                  >
                    口型模式
                  </label>
                  <select
                    id="drawer-delivery-mode"
                    disabled={busy || dialogue.trim().length === 0}
                    value={deliveryMode}
                    onChange={(e) =>
                      setDeliveryMode(e.target.value as DialogueDeliveryMode)
                    }
                    className="px-2 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md"
                  >
                    <option value="spoken">当面说（自动锁死同框旁听闭嘴）</option>
                    <option value="inner_monologue">内心独白（全程闭嘴不动）</option>
                    <option value="offscreen">画外音 VO（画面内无人张嘴）</option>
                  </select>
                </div>
              </div>
              <textarea
                id="drawer-dialogue"
                rows={2}
                disabled={busy}
                placeholder="留空代表无台词纯画面叙事镜头"
                value={dialogue}
                onChange={(e) => setDialogue(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                id="drawer-fault-inject"
                type="checkbox"
                disabled={busy}
                checked={injectTransientFault}
                onChange={(e) => setInjectTransientFault(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
              />
              <label
                htmlFor="drawer-fault-inject"
                className="text-xs text-slate-600 cursor-pointer"
              >
                稳定性演练：在下次生图时注入 1 次模拟 HTTP 429 临时限流故障，验证指数退避自动重试
              </label>
            </div>
          </div>

          {/* Section 2B: $0 Non-Destructive In/Out Clip Trim, Freeze Detection & Visual Anchor Promotion */}
          <div className="p-6 space-y-3.5 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                02B. 无损掐头去尾精剪与实拍视觉锚点提取（$0 本地精修）
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-600">
                净保留 {liveTrimPreview.trimmedDurationSec}s / 原片 {durationSec}s
              </span>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              无需花钱重抽视频：可一键用 FFmpeg 扫描并裁掉尾帧僵立蜡像感或开头迟疑静音，也可以将本镜满意的实拍画面一键锁入场景/角色卡供全集复用。
            </p>

            {hasMp4Video && activeVidVer && (
              <div className="bg-slate-950 rounded-md overflow-hidden max-h-56 flex items-center justify-center">
                <video
                  key={activeVidVer.mediaUrl}
                  src={activeVidVer.mediaUrl}
                  poster={
                    activeImgVer?.mediaUrl &&
                    activeImgVer.mimeType !== 'image/svg+xml'
                      ? activeImgVer.mediaUrl
                      : undefined
                  }
                  controls
                  playsInline
                  preload="metadata"
                  aria-label={`第 ${shot.shotNumber} 镜精剪预览播放器`}
                  className="max-h-56 w-auto object-contain"
                />
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label
                  htmlFor="drawer-trim-in"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  入点 In（秒）
                </label>
                <input
                  id="drawer-trim-in"
                  type="number"
                  step="0.1"
                  min={0}
                  max={Math.max(0, durationSec - 1)}
                  disabled={busy}
                  value={trimInSec}
                  onChange={(e) => setTrimInSec(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="drawer-trim-out"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  出点 Out（秒）
                </label>
                <input
                  id="drawer-trim-out"
                  type="number"
                  step="0.1"
                  min={0.5}
                  max={durationSec}
                  disabled={busy}
                  value={trimOutSec}
                  onChange={(e) =>
                    setTrimOutSec(
                      Math.max(0.5, Math.min(durationSec, Number(e.target.value) || durationSec))
                    )
                  }
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md"
                />
              </div>

              <div className="col-span-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !hasMp4Video}
                  onClick={() => void handleApplyTrimRemaster(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 transition-colors whitespace-nowrap shrink-0"
                >
                  <Scissors className="h-3.5 w-3.5" />
                  <span>
                    {submittingMode === 'remaster-trim-only'
                      ? '正在重混母带...'
                      : '应用精剪并重混母带 ($0)'}
                  </span>
                </button>

                {liveTrimPreview.isTrimmed && (
                  <button
                    type="button"
                    disabled={busy || !hasMp4Video}
                    onClick={() => void handleApplyTrimRemaster(true)}
                    className="px-2.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    恢复原长
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
              {onAutoTrimShot && (
                <button
                  type="button"
                  disabled={busy || !hasMp4Video}
                  onClick={() => void handleSmartAutoTrim()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Scissors className="h-3.5 w-3.5" />
                  <span>
                    {autoTrimming
                      ? '正在扫描静帧与尾段静音...'
                      : '智能检测并裁除僵立/静音废帧 ($0)'}
                  </span>
                </button>
              )}

              {onPromoteFrameToAnchor && (
                <div className="flex items-center gap-1.5 min-w-0">
                  <label htmlFor="drawer-promote-target" className="sr-only">
                    选择要锁入实拍帧的目标资产
                  </label>
                  <select
                    id="drawer-promote-target"
                    disabled={busy || !hasExtractableRaster}
                    value={anchorTargetKey}
                    onChange={(e) => setAnchorTargetKey(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md truncate max-w-44"
                  >
                    {lockCard.scenes.map((sc) => (
                      <option key={`scene:${sc.id}`} value={`scene:${sc.id}`}>
                        场景：{sc.name}
                      </option>
                    ))}
                    {lockCard.characters.map((ch) => (
                      <option key={`character:${ch.id}`} value={`character:${ch.id}`}>
                        角色：{ch.tag}
                      </option>
                    ))}
                    {(lockCard.props ?? []).map((pr) => (
                      <option key={`prop:${pr.id}`} value={`prop:${pr.id}`}>
                        道具：{pr.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy || !hasExtractableRaster}
                    onClick={() => void handlePromoteAnchor()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>{promotingAnchor ? '提取中...' : '取实拍帧锁入资产卡'}</span>
                  </button>
                </div>
              )}
            </div>

            {postTrimFeedback && (
              <div
                role="status"
                className="p-2.5 bg-emerald-50/80 border border-emerald-200 rounded-md text-xs text-emerald-900 leading-relaxed"
              >
                {postTrimFeedback}
              </div>
            )}
          </div>

          {/* Section 3: Live DAG Dirty Stage Preview & Compiled Reference Division */}
          <div className="p-6 space-y-3 bg-slate-50/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                03. 实时一致性体检与增量脏节点推导
              </span>
              <span className="text-xs text-slate-600 font-mono tabular-nums">
                生图:{imageDirty ? '待重算' : '复用缓存'} · 生视频:
                {videoDirty ? '待重算' : '复用缓存'} · 配音:
                {dialogue.trim()
                  ? ttsDirty
                    ? '待重算'
                    : '复用缓存'
                  : '无台词跳过'}
              </span>
            </div>

            {liveCompiled.issues.length > 0 && (
              <div className="space-y-1.5">
                {liveCompiled.issues.map((iss, i) => (
                  <div
                    key={`${iss.code}-${i}`}
                    className={`text-xs ${
                      iss.severity === 'warning'
                        ? 'text-amber-700 font-medium'
                        : 'text-slate-600'
                    }`}
                  >
                    {iss.severity === 'warning' ? '提示：' : '归一化：'}
                    {iss.message}
                  </div>
                ))}
              </div>
            )}

            <div className="text-xs text-slate-600 space-y-1">
              <div className="font-medium text-slate-700">
                参考图槽位分工（共 {liveCompiled.referenceSlots.length} 槽）：
              </div>
              {liveCompiled.referenceSlots.map((slot) => (
                <div key={slot.slotLabel} className="font-mono text-[11px] text-slate-600">
                  {slot.roleInstruction}
                </div>
              ))}
            </div>

            <div className="space-y-1">
              <div className="text-xs font-medium text-slate-700">
                7 层锁定编译生图提示词（Hash {liveCompiled.hashes.imageInputHash.slice(0, 10)}）：
              </div>
              <div className="p-2.5 bg-white border border-slate-200 rounded-md text-[11px] text-slate-700 leading-relaxed break-words">
                {liveCompiled.compiledImagePrompt}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-700 tabular-nums">
                  模型方言视频提示词（含口型与防串嘴锁 · Hash{' '}
                  {liveCompiled.hashes.videoInputHash.slice(0, 10)}）：
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyVideoPrompt()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedPrompt ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-700" />
                      <span className="text-emerald-700">已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>复制视频提示词</span>
                    </>
                  )}
                </button>
              </div>

              <div
                role="tablist"
                aria-label="单镜提示词方言预览切换"
                className="flex flex-wrap items-center gap-1"
              >
                {(
                  Object.keys(PROMPT_DIALECT_LABELS) as PromptDialectId[]
                ).map((dKey) => (
                  <button
                    key={dKey}
                    type="button"
                    role="tab"
                    aria-selected={previewDialect === dKey}
                    onClick={() => setPreviewDialect(dKey)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      previewDialect === dKey
                        ? 'bg-slate-900 text-white'
                        : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {PROMPT_DIALECT_LABELS[dKey].shortLabel}
                  </button>
                ))}
              </div>

              {liveCompiled.positiveKeepClause && (
                <div className="text-[11px] text-emerald-700">
                  正向画质守恒已激活（防负面词反触发）：{liveCompiled.positiveKeepClause}
                </div>
              )}

              <pre className="p-2.5 bg-white border border-slate-200 rounded-md text-[11px] text-slate-700 font-mono leading-relaxed whitespace-pre-wrap break-words overflow-x-auto">
                {displayedVideoPrompt}
              </pre>
            </div>
          </div>

          {/* Section 4: 21-Class Waste-Clip Layer Diagnostic & One-Click Lock-Card Writeback */}
          <div className="p-6 space-y-3.5 bg-white">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  04. 21 类废片按层诊断与一键补回锁定卡（抽卡师飞轮）
                </span>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  当前分类 {filteredWasteRules.length} / 共 21 类症状
                </span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                遵循《短剧抽卡师》第 5–6 步：两次废在同处属提示词问题，一次只改对应那一层；有效经验一键沉淀回本集锁定卡，让后续集少抽废卡。
              </p>
            </div>

            <div
              role="tablist"
              aria-label="废片诊断层级筛选"
              className="flex flex-wrap items-center gap-1"
            >
              {WASTE_LAYER_FILTER_TABS.map((tab) => {
                const active = wasteLayerFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setWasteLayerFilter(tab.id);
                      const nextList =
                        tab.id === 'all'
                          ? WASTE_CLIP_DIAGNOSTIC_RULES
                          : WASTE_CLIP_DIAGNOSTIC_RULES.filter(
                              (r) => r.primaryLayerGroup === tab.id
                            );
                      if (
                        nextList.length > 0 &&
                        !nextList.some((r) => r.id === selectedWasteRuleId)
                      ) {
                        setSelectedWasteRuleId(nextList[0].id);
                      }
                      setDiagnosticFeedback(null);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div>
              <label
                htmlFor="drawer-waste-symptom"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                选择抽卡废片症状（定位唯一改动层）
              </label>
              <select
                id="drawer-waste-symptom"
                disabled={busy}
                value={activeWasteRule.id}
                onChange={(e) => {
                  setSelectedWasteRuleId(e.target.value);
                  setDiagnosticFeedback(null);
                }}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              >
                {filteredWasteRules.map((rule) => (
                  <option key={rule.id} value={rule.id}>
                    {String(rule.index).padStart(2, '0')}. {rule.symptom}（先改：{rule.targetLayersLabel}）
                  </option>
                ))}
              </select>
            </div>

            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 text-slate-600 tabular-nums">
                <span className="font-semibold text-slate-900">
                  诊断 #{String(activeWasteRule.index).padStart(2, '0')} · {activeWasteRule.symptom}
                </span>
                <span aria-hidden="true">·</span>
                <span>优先改动层：{activeWasteRule.targetLayersLabel}</span>
              </div>
              <div className="text-slate-700 leading-relaxed">
                抽卡师改法：{activeWasteRule.skillDiagnosisGuide}
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleApplyShotPrescription}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  <span>一键应用单镜处方（只改该层）</span>
                </button>

                {onSaveLockCard && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleWritebackToLockCard()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {writingLockCard
                        ? '正在写入锁定卡...'
                        : '一键沉淀补回本集锁定卡'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {diagnosticFeedback && (
              <div
                role="status"
                className="p-3 bg-emerald-50/80 border border-emerald-200 rounded-md text-xs text-emerald-900 leading-relaxed"
              >
                {diagnosticFeedback}
              </div>
            )}
          </div>

          {/* Section 5: Historical Gacha Versions */}
          <div className="p-6 space-y-3">
            <div className="text-xs font-semibold text-slate-900">
              05. 历史抽卡版本记录与一键回滚
            </div>

            {(['image', 'video', 'tts'] as const).map((stKey) => {
              const st = shot.stages[stKey];
              const stageTitle =
                stKey === 'image'
                  ? '首帧生图'
                  : stKey === 'video'
                    ? '动态生视频'
                    : '角色配音';
              if (st.versions.length === 0) return null;
              return (
                <div key={stKey} className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-700">
                    {stageTitle}（共 {st.versions.length} 个历史版本）
                  </div>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                    {st.versions.slice(0, 4).map((ver) => {
                      const isActive = st.activeVersionId === ver.versionId;
                      return (
                        <div
                          key={ver.versionId}
                          className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-800 truncate font-mono tabular-nums">
                              Seed {ver.seed} · Hash {ver.inputHash.slice(0, 8)} · $
                              {ver.costUsd.toFixed(3)} ·{' '}
                              {ver.fromCache ? '缓存复用' : '实算生成'}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {ver.summary}
                            </div>
                          </div>
                          {isActive ? (
                            <span className="text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
                              当前采用
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                onSelectVersion(shot.id, stKey, ver.versionId)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 hover:text-slate-950 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>回滚采用</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Drawer Footer Actions */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleAction('save-only')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            <Save className="h-3.5 w-3.5" />
            <span>仅保存参数</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleAction('force-image-video', true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Dices className="h-3.5 w-3.5" />
              <span>换种子重抽画面</span>
            </button>

            <button
              type="button"
              disabled={busy || dialogue.trim().length === 0}
              onClick={() => handleAction('force-tts-only')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>仅重配音字幕</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleAction('smart-incremental')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              <span>
                {submittingMode === 'smart-incremental'
                  ? '增量执行中...'
                  : '保存并智能增量重做'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
