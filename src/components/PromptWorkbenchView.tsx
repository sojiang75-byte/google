import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  Download,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  CAMERA_ANGLES,
  CAMERA_MOVEMENTS,
  FOCAL_LENGTHS,
  LIGHT_DIRECTIONS,
  PORTRAIT_PATTERNS,
  SCENE_LIGHT_PRESETS,
  SHOT_SIZES,
} from '../data/cheatsheetData';
import type { WorkbenchImportShotInput } from '../pipeline/types';
import {
  buildSixElementPrompt,
  evaluateShotSequenceRhythm,
  type PromptDraftInput,
  type ShotRecord,
  type VisualStyleMode,
} from '../utils/promptBuilder';

interface PromptWorkbenchViewProps {
  onImportShotsToPipeline?: (
    shots: WorkbenchImportShotInput[],
    mode: 'append' | 'replace'
  ) => Promise<void>;
}

const STORAGE_KEY = 'ai_duanju_shot_sequence_v1';

const INITIAL_SEED_SHOTS: ShotRecord[] = [
  {
    id: 'seed-10',
    shotNumber: 10,
    shotSizeId: 'full',
    shotSizeLabel: '全景',
    angleLabel: '平视',
    movementLabel: '缓慢拉镜',
    focalLength: '24mm',
    durationSec: 4,
    hasDialogue: false,
    prompt:
      '缓慢拉镜头，全景，平视机位，书院庭院众人渐渐安静退开、羊羊独立于画面视觉中心，衣袂微动神情沉静；明亮的午后阳光斜射，硬光，地面反光，暖色调高调通透，侧光照明，明暗过渡有立体层次；24mm，ARRI Alexa 35 电影机质感，Cooke S4/i 镜头，35mm Kodak Vision3 胶片颗粒，低对比，低饱和，真实皮肤纹理，暗部保留层次。',
    notes: '从喧闹转肃杀，拉开空间气势',
  },
  {
    id: 'seed-11',
    shotNumber: 11,
    shotSizeId: 'medium-close',
    shotSizeLabel: '近景',
    angleLabel: '平视',
    movementLabel: '缓慢推镜',
    focalLength: '50mm',
    durationSec: 3,
    hasDialogue: false,
    prompt:
      '缓慢推镜头，近景，平视机位，羊羊向前稳步迈出半步、气场骤然凌厉，眼神由沉静转为锐利直视前方；明亮的午后阳光斜射，硬光，地面反光，暖色调高调通透，侧光照明，自然环形人像光，眼神光清晰；50mm，ARRI Alexa 35 电影机质感，Cooke S4/i 镜头，35mm Kodak Vision3 胶片颗粒，低对比，低饱和，真实皮肤纹理，暗部保留层次。',
    notes: '推近 + 迈步起势',
  },
  {
    id: 'seed-12',
    shotNumber: 12,
    shotSizeId: 'close-up',
    shotSizeLabel: '特写',
    angleLabel: '平视',
    movementLabel: '固定',
    focalLength: '85mm',
    durationSec: 3,
    hasDialogue: true,
    prompt:
      '固定镜头，面部特写，平视机位，羊羊神情激昂直视前方，几乎不动、仅眼神发亮微扬下巴，口型自然清晰说出对白：“此句一出，诸君且听风声！”；黄金时段暖阳斜射，侧光照明，伦勃朗人像光，暗侧颧骨三角光，眼神光清晰，背景自然虚化；85mm，ARRI Alexa 35 电影机质感，Cooke S4/i 镜头，35mm Kodak Vision3 胶片颗粒，低对比，低饱和，真实皮肤纹理，暗部保留层次，眼神光清晰，面部清晰不变形，不要平光、不要过曝、不要塑料皮肤。',
    notes: '高潮情绪顶点，台词镜头固定不推拉',
  },
];

const QUICK_CASE_PRESETS: Array<{
  id: string;
  label: string;
  subtitle: string;
  draft: PromptDraftInput;
}> = [
  {
    id: 'case-climax-12',
    label: '案例 01 · 高潮吟诗特写（第 12 镜）',
    subtitle: '固定 + 面部特写 + 侧光伦勃朗 + 85mm',
    draft: {
      styleMode: 'live-action',
      movementId: 'static',
      shotSizeId: 'close-up',
      angleId: 'eye-level',
      focalLengthId: '85mm',
      subjectDescription: '羊羊神情激昂直视前方',
      motionDescription: '几乎不动、仅眼神发亮微扬下巴',
      hasDialogue: true,
      dialogueText: '此句一出，诸君且听风声！',
      lightDirectionId: 'side',
      portraitPatternId: 'rembrandt-p',
      sceneLightId: 'golden-hour',
      includeFilmRecipe: true,
      includeAntiPlasticGuard: true,
    },
  },
  {
    id: 'case-day-courtyard',
    label: '案例 02 · 日戏书院庭院对决',
    subtitle: '缓慢拉镜 + 全景 + 午后硬光 + 24mm',
    draft: {
      styleMode: 'live-action',
      movementId: 'pull-out',
      shotSizeId: 'full',
      angleId: 'eye-level',
      focalLengthId: '24mm',
      subjectDescription: '书院青石板庭院内众人退开两侧，主角独立中央',
      motionDescription: '衣摆随微风轻动，众人屏息静立',
      hasDialogue: false,
      dialogueText: '',
      lightDirectionId: 'side',
      portraitPatternId: 'loop',
      sceneLightId: 'noon-courtyard',
      includeFilmRecipe: true,
      includeAntiPlasticGuard: true,
    },
  },
  {
    id: 'case-night-candle',
    label: '案例 03 · 夜戏红帐婚床危机',
    subtitle: '固定 + 近景 + 微仰拍 + 烛光冷闪 + 50mm',
    draft: {
      styleMode: 'live-action',
      movementId: 'static',
      shotSizeId: 'medium-close',
      angleId: 'low-angle',
      focalLengthId: '50mm',
      subjectDescription: '红帐婚床前女主手持银簪冷眼回望',
      motionDescription: '指节微收紧，烛火光影在眼底摇曳',
      hasDialogue: false,
      dialogueText: '',
      lightDirectionId: 'rim',
      portraitPatternId: 'split',
      sceneLightId: 'candle-night',
      includeFilmRecipe: true,
      includeAntiPlasticGuard: true,
    },
  },
];

export const PromptWorkbenchView: React.FC<PromptWorkbenchViewProps> = ({
  onImportShotsToPipeline,
}) => {
  const [draft, setDraft] = useState<PromptDraftInput>(QUICK_CASE_PRESETS[0].draft);
  const [durationSec, setDurationSec] = useState<number>(3);
  const [shotNotes, setShotNotes] = useState<string>('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [pushingPipeline, setPushingPipeline] = useState(false);

  const [shots, setShots] = useState<ShotRecord[]>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as ShotRecord[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage error
    }
    return INITIAL_SEED_SHOTS;
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(shots));
    } catch {
      // Ignore quota errors
    }
  }, [shots]);

  const built = useMemo(() => buildSixElementPrompt(draft), [draft]);
  const rhythm = useMemo(() => evaluateShotSequenceRhythm(shots), [shots]);

  const handleCopyCurrent = async () => {
    try {
      await navigator.clipboard.writeText(built.prompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      const el = document.createElement('textarea');
      el.value = built.prompt;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    }
  };

  const handleAddShot = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.subjectDescription.trim()) {
      setValidationError('请先填写「主体描述」，再将镜头加入分镜序列。');
      return;
    }
    setValidationError(null);

    const shotSizeObj =
      SHOT_SIZES.find((s) => s.id === draft.shotSizeId) ?? SHOT_SIZES[3];
    const angleObj =
      CAMERA_ANGLES.find((a) => a.id === draft.angleId) ?? CAMERA_ANGLES[0];
    const movementObj =
      CAMERA_MOVEMENTS.find((m) => m.id === draft.movementId) ?? CAMERA_MOVEMENTS[0];
    const focalObj =
      FOCAL_LENGTHS.find((f) => f.id === draft.focalLengthId) ?? FOCAL_LENGTHS[2];

    const nextNum =
      shots.length > 0 ? Math.max(...shots.map((s) => s.shotNumber)) + 1 : 1;

    const record: ShotRecord = {
      id: `shot-${Date.now()}`,
      shotNumber: nextNum,
      shotSizeId: shotSizeObj.id,
      shotSizeLabel: shotSizeObj.name,
      angleLabel: angleObj.name,
      movementLabel: movementObj.name,
      focalLength: focalObj.mm,
      durationSec: Math.min(15, Math.max(1, durationSec)),
      hasDialogue: draft.hasDialogue,
      prompt: built.prompt,
      notes: shotNotes.trim() || (draft.hasDialogue ? '台词镜头' : '叙事镜头'),
    };

    setShots((prev) => [...prev, record]);
    setShotNotes('');
  };

  const handleDeleteShot = (id: string) => {
    setShots((prev) => prev.filter((item) => item.id !== id));
  };

  const handleExportMarkdown = () => {
    const header = [
      '# AI 短剧分镜与光影提示词清单',
      '',
      `总镜头数：${shots.length} 镜 · 预计总时长：${rhythm.totalDurationSec} 秒`,
      '',
      '| 镜号 | 景别 | 机位 | 运镜 | 焦段 | 时长 | 设计备注 | 完整六要素提示词 |',
      '|---|---|---|---|---|---|---|---|',
    ];
    const rows = shots.map(
      (s) =>
        `| ${s.shotNumber} | ${s.shotSizeLabel} | ${s.angleLabel} | ${s.movementLabel} | ${s.focalLength} | ${s.durationSec}s | ${s.notes.replace(/\|/g, '/')} | ${s.prompt.replace(/\|/g, '/')} |`
    );
    const blob = new Blob([[...header, ...rows].join('\n')], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'duanju-storyboard-prompts.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePushCurrentDraftToPipeline = async () => {
    if (!onImportShotsToPipeline) return;
    if (!draft.subjectDescription.trim()) {
      setValidationError('请先填写「主体描述」，再推入制片流水线。');
      return;
    }
    setValidationError(null);
    const shotSizeObj =
      SHOT_SIZES.find((s) => s.id === draft.shotSizeId) ?? SHOT_SIZES[3];
    const angleObj =
      CAMERA_ANGLES.find((a) => a.id === draft.angleId) ?? CAMERA_ANGLES[0];
    const movementObj =
      CAMERA_MOVEMENTS.find((m) => m.id === draft.movementId) ?? CAMERA_MOVEMENTS[0];
    const focalObj =
      FOCAL_LENGTHS.find((f) => f.id === draft.focalLengthId) ?? FOCAL_LENGTHS[2];

    setPushingPipeline(true);
    try {
      await onImportShotsToPipeline(
        [
          {
            shotSizeLabel: shotSizeObj.name,
            angleLabel: angleObj.name,
            movementLabel: movementObj.name,
            focalLength: focalObj.mm,
            durationSec: Math.min(12, Math.max(1, durationSec)),
            hasDialogue: draft.hasDialogue,
            prompt: built.prompt,
            notes: shotNotes.trim() || draft.subjectDescription.trim(),
          },
        ],
        'append'
      );
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : '推入制片流水线失败'
      );
    } finally {
      setPushingPipeline(false);
    }
  };

  const handlePushSequenceToPipeline = async () => {
    if (!onImportShotsToPipeline || shots.length === 0) return;
    setValidationError(null);
    setPushingPipeline(true);
    try {
      await onImportShotsToPipeline(
        shots.map((s) => ({
          shotSizeLabel: s.shotSizeLabel,
          angleLabel: s.angleLabel,
          movementLabel: s.movementLabel,
          focalLength: s.focalLength,
          durationSec: s.durationSec,
          hasDialogue: s.hasDialogue,
          prompt: s.prompt,
          notes: s.notes,
        })),
        'append'
      );
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : '导入分镜序列至流水线失败'
      );
    } finally {
      setPushingPipeline(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Preset Case Selector */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              光影 × 摄影机六要素合成器
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              结构公式：运镜 + 景别 + 机位角度 + 主体描述 + 运动描述 + 光影氛围 + 焦段与质感后缀
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md self-start">
            {(
              [
                { id: 'live-action', label: '真人实拍 / 古装' },
                { id: '3d-guoman', label: '3D 国漫' },
                { id: '2d-anime', label: '2D 动漫' },
              ] as Array<{ id: VisualStyleMode; label: string }>
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setDraft((d) => ({ ...d, styleMode: mode.id }))}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  draft.styleMode === mode.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-100">
          {QUICK_CASE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setDraft(preset.draft);
                setValidationError(null);
              }}
              className="text-left px-5 py-3.5 hover:bg-slate-50 transition-colors"
            >
              <div className="text-xs font-semibold text-slate-900">{preset.label}</div>
              <div className="text-xs text-slate-500 mt-1">{preset.subtitle}</div>
            </button>
          ))}
        </div>
      </section>

      {/* Main Composer Split */}
      <form
        onSubmit={handleAddShot}
        className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
      >
        {/* Left Controls (7 cols) */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          {/* Group 1: Camera Three Elements + Focal Length */}
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              01. 摄影机参数（决定看多少、心理高低与节奏）
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3">
              <div>
                <label
                  htmlFor="select-movement"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  运镜方式（一镜只选一种）
                </label>
                <select
                  id="select-movement"
                  value={draft.movementId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, movementId: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {CAMERA_MOVEMENTS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} — {m.motion}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-shot-size"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  景别范围
                </label>
                <select
                  id="select-shot-size"
                  value={draft.shotSizeId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, shotSizeId: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {SHOT_SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}（{s.durationSec}）— {s.framing}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-angle"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  机位角度
                </label>
                <select
                  id="select-angle"
                  value={draft.angleId}
                  onChange={(e) => setDraft((d) => ({ ...d, angleId: e.target.value }))}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {CAMERA_ANGLES.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} — {a.psychology}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-focal"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  镜头焦段
                </label>
                <select
                  id="select-focal"
                  value={draft.focalLengthId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, focalLengthId: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {FOCAL_LENGTHS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.mm} — {f.character}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <hr className="border-slate-100" />

          {/* Group 2: Subject, Motion & Dialogue */}
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              02. 主体与表演调度（少让模型自己猜）
            </h3>
            <div className="space-y-3 mt-3">
              <div>
                <label
                  htmlFor="input-subject"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  主体描述（谁、在哪一侧、神态如何）
                </label>
                <input
                  id="input-subject"
                  type="text"
                  value={draft.subjectDescription}
                  onChange={(e) => {
                    setDraft((d) => ({ ...d, subjectDescription: e.target.value }));
                    if (validationError) setValidationError(null);
                  }}
                  placeholder="例如：羊羊神情激昂直视前方，位于画面中央"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>

              <div>
                <label
                  htmlFor="input-motion"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  运动描述（肢体或微表情变化）
                </label>
                <input
                  id="input-motion"
                  type="text"
                  value={draft.motionDescription}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, motionDescription: e.target.value }))
                  }
                  placeholder="例如：几乎不动、仅眼神发亮微扬下巴"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>

              <div className="pt-1 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.hasDialogue}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, hasDialogue: e.target.checked }))
                    }
                    className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>本镜包含人物开口台词（启用台词防崩校验）</span>
                </label>

                {draft.hasDialogue && (
                  <div>
                    <label htmlFor="input-dialogue" className="sr-only">
                      本镜角色台词
                    </label>
                    <input
                      id="input-dialogue"
                      type="text"
                      value={draft.dialogueText}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, dialogueText: e.target.value }))
                      }
                      placeholder="输入本镜角色说出的台词（建议单镜不超过 20 字）..."
                      className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900 focus:bg-white"
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          <hr className="border-slate-100" />

          {/* Group 3: Lighting 4 Dimensions */}
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              03. 光影氛围与去塑料配方（锁死全剧基调）
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-3">
              <div>
                <label
                  htmlFor="select-scene-light"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  场景主光基调
                </label>
                <select
                  id="select-scene-light"
                  value={draft.sceneLightId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, sceneLightId: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {SCENE_LIGHT_PRESETS.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-light-dir"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  光源方向
                </label>
                <select
                  id="select-light-dir"
                  value={draft.lightDirectionId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, lightDirectionId: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {LIGHT_DIRECTIONS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-portrait-pattern"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  人像光型（近景/特写生效）
                </label>
                <select
                  id="select-portrait-pattern"
                  value={draft.portraitPatternId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, portraitPatternId: e.target.value }))
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {PORTRAIT_PATTERNS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} — {p.mood}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 mt-4">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.includeFilmRecipe}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, includeFilmRecipe: e.target.checked }))
                  }
                  className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>附加电影摄影系统质感配方（ARRI / 胶片颗粒）</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.includeAntiPlasticGuard}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      includeAntiPlasticGuard: e.target.checked,
                    }))
                  }
                  className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>附加去塑料感与眼神光约束词</span>
              </label>
            </div>
          </div>
        </div>

        {/* Right Live Prompt Output + Add to Shot Table (5 cols) */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              生成结果（可直接粘贴至视频模型）
            </h3>
            <button
              type="button"
              onClick={handleCopyCurrent}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {copiedPrompt ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  <span>已复制提示词</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>复制提示词</span>
                </>
              )}
            </button>
          </div>

          <div
            data-testid="assembled-prompt-box"
            className="p-4 rounded-md bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed select-all"
          >
            {built.prompt}
          </div>

          {/* Live Diagnostic Warnings */}
          {built.warnings.length > 0 && (
            <div className="space-y-2" role="status" aria-live="polite">
              {built.warnings.map((w) => (
                <div
                  key={w.code}
                  className={`p-3 rounded-md border text-xs flex items-start gap-2.5 ${
                    w.severity === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{w.message}</span>
                </div>
              ))}
            </div>
          )}

          {validationError && (
            <div
              role="alert"
              className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800"
            >
              {validationError}
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="input-shot-duration"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  镜头时长（秒）
                </label>
                <input
                  id="input-shot-duration"
                  type="number"
                  min={1}
                  max={15}
                  value={durationSec}
                  onChange={(e) => setDurationSec(Number(e.target.value) || 3)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>
              <div className="col-span-2">
                <label
                  htmlFor="input-shot-notes"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  设计意图备注（选填）
                </label>
                <input
                  id="input-shot-notes"
                  type="text"
                  value={shotNotes}
                  onChange={(e) => setShotNotes(e.target.value)}
                  placeholder="例如：切对手瞳孔震惊反应落点"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>加入下方分镜序列</span>
              </button>

              {onImportShotsToPipeline && (
                <button
                  type="button"
                  disabled={pushingPipeline}
                  onClick={() => void handlePushCurrentDraftToPipeline()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <span>
                    {pushingPipeline ? '推入中...' : '推入流水线新增单镜'}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </form>

      {/* Shot Sequence Table & Rhythm Checker */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                本场分镜序列与景别呼吸检测
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">
                共 {shots.length} 镜 · 合计 {rhythm.totalDurationSec} 秒
              </span>
            </div>
            <p
              className={`text-xs mt-1 ${
                rhythm.consecutiveSameSizeIndices.length > 0
                  ? 'text-amber-800 font-medium'
                  : 'text-slate-600'
              }`}
            >
              {rhythm.summary}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {shots.length > 0 && onImportShotsToPipeline && (
              <button
                type="button"
                disabled={pushingPipeline}
                onClick={() => void handlePushSequenceToPipeline()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <span>本场序列追加至流水线</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
            {shots.length > 0 && (
              <button
                type="button"
                onClick={handleExportMarkdown}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出分镜表 (.md)</span>
              </button>
            )}
          </div>
        </div>

        {shots.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-sm text-slate-600">
              当前分镜序列为空。可在上方配置六要素后点击「加入下方分镜序列」，或恢复教程标准案例镜头。
            </p>
            <button
              type="button"
              onClick={() => setShots(INITIAL_SEED_SHOTS)}
              className="px-4 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              载入书院高潮戏示例序列
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                <tr>
                  <th className="px-4 py-3 w-16">镜号</th>
                  <th className="px-4 py-3 w-24">景别</th>
                  <th className="px-4 py-3 w-24">机位</th>
                  <th className="px-4 py-3 w-28">运镜</th>
                  <th className="px-4 py-3 w-20">焦段</th>
                  <th className="px-4 py-3 w-20 text-right">时长</th>
                  <th className="px-4 py-3">六要素提示词与设计意图</th>
                  <th className="px-4 py-3 w-16 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shots.map((shot, idx) => {
                  const isMonotoneWarning =
                    rhythm.consecutiveSameSizeIndices.includes(idx);
                  return (
                    <tr
                      key={shot.id}
                      className={
                        isMonotoneWarning ? 'bg-amber-50/60' : 'hover:bg-slate-50/70'
                      }
                    >
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900 tabular-nums align-top">
                        #{shot.shotNumber}
                      </td>
                      <td className="px-4 py-3 text-slate-900 font-medium align-top whitespace-nowrap">
                        {shot.shotSizeLabel}
                        {isMonotoneWarning && (
                          <div className="text-[11px] text-amber-800 font-normal mt-0.5">
                            连续三镜同景别
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-700 align-top whitespace-nowrap">
                        {shot.angleLabel}
                      </td>
                      <td className="px-4 py-3 text-slate-700 align-top whitespace-nowrap">
                        {shot.movementLabel}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 tabular-nums align-top whitespace-nowrap">
                        {shot.focalLength}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 tabular-nums text-right align-top whitespace-nowrap">
                        {shot.durationSec}s
                      </td>
                      <td className="px-4 py-3 align-top space-y-1 max-w-xl">
                        <div className="text-slate-900 font-medium">{shot.notes}</div>
                        <div className="text-slate-600 font-mono text-[11px] leading-relaxed">
                          {shot.prompt}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right align-top">
                        <button
                          type="button"
                          aria-label={`删除第 ${shot.shotNumber} 镜`}
                          onClick={() => handleDeleteShot(shot.id)}
                          className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
