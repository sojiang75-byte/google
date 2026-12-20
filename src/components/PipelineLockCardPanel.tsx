import React, { useEffect, useState } from 'react';
import { Check, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import {
  buildDefaultPropSvgDataUrl,
  buildDefaultSceneSvgDataUrl,
  buildDefaultTurnaroundSvgDataUrl,
  computeCharacterFingerprint,
  computePropFingerprint,
  computeSceneFingerprint,
} from '../pipeline/consistencyEngine';
import {
  hasReverseTriggerNegativeClutter,
  sanitizeAffirmativeAssetLockText,
} from '../pipeline/promptDialects';
import {
  inspectLockCardAnchorReadiness,
  isRasterImageDataUrl,
} from '../pipeline/shotGuardrails';
import type {
  AssetLockCard,
  CharacterAsset,
  PropAsset,
  SceneAsset,
  VoicePersonaConfig,
} from '../pipeline/types';

interface PipelineLockCardPanelProps {
  lockCard: AssetLockCard;
  disabled?: boolean;
  onSaveLockCard: (nextCard: AssetLockCard) => Promise<void>;
}

type LockTab = 'characters' | 'scenes' | 'props' | 'global';

const VOICE_OPTIONS: Array<{
  id: VoicePersonaConfig['voiceId'];
  label: string;
}> = [
  { id: 'Charon', label: 'Charon（沉稳中老年男声）' },
  { id: 'Puck', label: 'Puck（干脆青年男声）' },
  { id: 'Kore', label: 'Kore（温和成熟女声）' },
  { id: 'Zephyr', label: 'Zephyr（清亮青年女声）' },
  { id: 'Fenrir', label: 'Fenrir（低沉硬朗男声）' },
];

const PALETTE_PRESETS = ['#1e3a8a', '#0f766e', '#9a3412', '#334155', '#3f6212'];

export const PipelineLockCardPanel: React.FC<PipelineLockCardPanelProps> = ({
  lockCard,
  disabled = false,
  onSaveLockCard,
}) => {
  const [activeTab, setActiveTab] = useState<LockTab>('characters');
  const [draft, setDraft] = useState<AssetLockCard>(lockCard);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [brokenImgIds, setBrokenImgIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setDraft(lockCard);
  }, [lockCard]);

  const isDirty = JSON.stringify(draft) !== JSON.stringify(lockCard);
  const anchorReadiness = inspectLockCardAnchorReadiness(draft);

  const handleSave = async () => {
    setSaving(true);
    setUploadError(null);
    try {
      await onSaveLockCard(draft);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2000);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '保存锁定卡失败');
    } finally {
      setSaving(false);
    }
  };

  const updateCharacter = (index: number, patch: Partial<CharacterAsset>) => {
    setDraft((prev) => {
      const nextChars = [...prev.characters];
      nextChars[index] = { ...nextChars[index], ...patch };
      return { ...prev, characters: nextChars };
    });
  };

  const handleAddCharacter = () => {
    const nextNum = draft.characters.length + 1;
    const id = `CH-${String(nextNum).padStart(3, '0')}`;
    const paletteHex = PALETTE_PRESETS[(nextNum - 1) % PALETTE_PRESETS.length];
    const tag = `新角色${nextNum}`;
    const wardrobeLock = '深灰简约常服外套内搭纯白T恤';
    const newChar: CharacterAsset = {
      id,
      tag,
      aliases: [],
      wardrobeLock,
      appearanceNote: '神态自然克制',
      paletteHex,
      referenceImageDataUrl: buildDefaultTurnaroundSvgDataUrl(
        tag,
        wardrobeLock,
        paletteHex
      ),
      voiceConfig: {
        voiceId: 'Zephyr',
        speakingRate: 1.0,
        stylePrompt: '自然平稳现代短剧对白声线',
      },
    };
    setDraft((prev) => ({
      ...prev,
      characters: [...prev.characters, newChar],
    }));
  };

  const handleRemoveCharacter = (id: string) => {
    if (draft.characters.length <= 1) return;
    setDraft((prev) => ({
      ...prev,
      characters: prev.characters.filter((c) => c.id !== id),
    }));
  };

  const handleUploadImage = (
    file: File | undefined,
    onLoaded: (dataUrl: string) => void
  ) => {
    if (!file) return;
    setUploadError(null);
    const allowed = [
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/svg+xml',
    ];
    if (!allowed.includes(file.type)) {
      setUploadError('仅支持上传 PNG、JPG、WebP 或 SVG 格式参考图');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setUploadError('单张定妆参考图请控制在 2MB 以内');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onLoaded(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const updateScene = (index: number, patch: Partial<SceneAsset>) => {
    setDraft((prev) => {
      const nextScenes = [...prev.scenes];
      nextScenes[index] = { ...nextScenes[index], ...patch };
      return { ...prev, scenes: nextScenes };
    });
  };

  const handleAddScene = () => {
    const nextNum = draft.scenes.length + 1;
    const id = `SC-${String(nextNum).padStart(3, '0')}`;
    const name = `新增内景 ${nextNum} · 日`;
    const lightingLock = '自然侧窗漫射主光从画面左侧进入，色温 4600K';
    const newScene: SceneAsset = {
      id,
      name,
      lightingLock,
      axisLock: '摄影机锁定房间南侧轴线，严禁越轴跳切',
      surfaceLock: '桌面与台面全程保持平整净空，仅呈现当前镜头在场锁定道具原貌',
      backdropHex: '#1e293b',
      referenceImageDataUrl: buildDefaultSceneSvgDataUrl(
        name,
        lightingLock,
        '#1e293b'
      ),
    };
    setDraft((prev) => ({
      ...prev,
      scenes: [...prev.scenes, newScene],
    }));
  };

  const updateProp = (index: number, patch: Partial<PropAsset>) => {
    setDraft((prev) => {
      const nextProps = [...(prev.props ?? [])];
      nextProps[index] = { ...nextProps[index], ...patch };
      return { ...prev, props: nextProps };
    });
  };

  const handleAddProp = () => {
    const curProps = draft.props ?? [];
    const nextNum = curProps.length + 1;
    const id = `PR-${String(nextNum).padStart(3, '0')}`;
    const name = `关键道具 ${nextNum}`;
    const materialAndScale = '标准手持尺寸，真实自然使用痕迹材质';
    const newProp: PropAsset = {
      id,
      name,
      aliases: [],
      materialAndScale,
      defaultOwnerId: draft.characters[0]?.id ?? '',
      referenceImageDataUrl: buildDefaultPropSvgDataUrl(name, materialAndScale),
    };
    setDraft((prev) => ({
      ...prev,
      props: [...(prev.props ?? []), newProp],
    }));
  };

  const handleRemoveProp = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      props: (prev.props ?? []).filter((p) => p.id !== id),
    }));
  };

  return (
    <section
      aria-label="本集资产锁定卡"
      className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200"
    >
      {/* Header & Tab Switcher */}
      <div className="p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-slate-900">
            本集资产锁定卡（跨镜头角色 · 服装 · 场景锚点 · 道具）
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            每个镜头编译提示词时自动绑定出镜角色、场景与关键道具参考槽（@image1..N），归一化别名并施加多人同框旁听闭口锁
          </p>
          <div className="mt-1.5 text-xs tabular-nums">
            {anchorReadiness.allVisualAnchorsLocked ? (
              <span className="text-emerald-700 font-medium">
                实拍位图锚点已全量锁定（角色 {anchorReadiness.rasterCharacterCount}/
                {draft.characters.length} · 场景 {anchorReadiness.rasterSceneCount}/
                {draft.scenes.length} · 道具 {anchorReadiness.rasterPropCount}/
                {(draft.props ?? []).length}）
              </span>
            ) : (
              <span className="text-amber-700 font-medium">
                视觉锚点提示：尚有矢量示意占位（
                {[
                  ...anchorReadiness.svgCharacterTags,
                  ...anchorReadiness.svgSceneNames,
                ].join('、')}
                ）——可上传实拍图，或直接启动流水线由首波镜头自动提取实拍帧回填锁定
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
          <div
            role="tablist"
            aria-label="资产锁定卡分类"
            className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'characters'}
              onClick={() => setActiveTab('characters')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'characters'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              角色锁定 ({draft.characters.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'scenes'}
              onClick={() => setActiveTab('scenes')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'scenes'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              场景与轴线 ({draft.scenes.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'props'}
              onClick={() => setActiveTab('props')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'props'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              关键道具 ({(draft.props ?? []).length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'global'}
              onClick={() => setActiveTab('global')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'global'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              全局画风锁
            </button>
          </div>

          <button
            type="button"
            disabled={disabled || saving || !isDirty}
            onClick={handleSave}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              isDirty
                ? 'bg-slate-900 text-white hover:bg-slate-800'
                : 'bg-slate-100 text-slate-400 cursor-not-allowed'
            }`}
          >
            <Check className="h-3.5 w-3.5" />
            <span>
              {saving
                ? '正在保存...'
                : savedToast
                  ? '已更新指纹'
                  : '保存锁定卡变更'}
            </span>
          </button>
        </div>
      </div>

      {uploadError && (
        <div className="px-5 py-3 bg-red-50 text-xs text-red-700">
          {uploadError}
        </div>
      )}

      {/* Tab 1: Characters */}
      {activeTab === 'characters' && (
        <div className="divide-y divide-slate-200">
          {draft.characters.map((char, idx) => {
            const fp = computeCharacterFingerprint(char);
            const imgBroken = Boolean(brokenImgIds[char.id]);
            return (
              <div
                key={char.id}
                className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
              >
                {/* Turnaround Reference Plate Preview */}
                <div className="lg:col-span-4 space-y-2">
                  <div className="aspect-[16/9] w-full bg-slate-100 rounded-md overflow-hidden flex items-center justify-center">
                    {char.referenceImageDataUrl && !imgBroken ? (
                      <img
                        src={char.referenceImageDataUrl}
                        alt={`${char.tag} 定妆三视图参考板`}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImgIds((prev) => ({ ...prev, [char.id]: true }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="text-xs text-slate-500 px-4 text-center">
                        {char.tag} · 未绑定有效定妆图
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span
                      title={`资产指纹 ${fp}`}
                      className="font-mono tabular-nums whitespace-nowrap"
                    >
                      {char.id} ·{' '}
                      {isRasterImageDataUrl(char.referenceImageDataUrl) ? (
                        <span className="font-sans font-medium text-emerald-700">
                          实拍位图已锁
                        </span>
                      ) : (
                        <span className="font-sans font-medium text-amber-700">
                          矢量示意占位
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <label
                        htmlFor={`upload-char-${char.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 cursor-pointer whitespace-nowrap"
                      >
                        <Upload className="h-3 w-3" />
                        <span>上传定妆图</span>
                        <input
                          id={`upload-char-${char.id}`}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          disabled={disabled}
                          onChange={(e) =>
                            handleUploadImage(e.target.files?.[0], (dataUrl) => {
                              setBrokenImgIds((prev) => ({
                                ...prev,
                                [char.id]: false,
                              }));
                              updateCharacter(idx, {
                                referenceImageDataUrl: dataUrl,
                              });
                            })
                          }
                          className="sr-only"
                        />
                      </label>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          setBrokenImgIds((prev) => ({ ...prev, [char.id]: false }));
                          updateCharacter(idx, {
                            referenceImageDataUrl:
                              buildDefaultTurnaroundSvgDataUrl(
                                char.tag,
                                char.wardrobeLock,
                                char.paletteHex
                              ),
                          });
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>刷新三视图</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Character Consistency Fields */}
                <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor={`char-tag-${char.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      标准角色代号（全集唯一称呼）
                    </label>
                    <input
                      id={`char-tag-${char.id}`}
                      type="text"
                      disabled={disabled}
                      value={char.tag}
                      onChange={(e) =>
                        updateCharacter(idx, { tag: e.target.value })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`char-alias-${char.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      自动归一化别名（逗号分隔）
                    </label>
                    <input
                      id={`char-alias-${char.id}`}
                      type="text"
                      disabled={disabled}
                      placeholder="例如：何师傅, 老何头"
                      value={char.aliases.join(', ')}
                      onChange={(e) =>
                        updateCharacter(idx, {
                          aliases: e.target.value
                            .split(/[,，]/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor={`char-wardrobe-${char.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      服装与造型强锁定描述（跨镜头自动注入一致性守恒层）
                    </label>
                    <input
                      id={`char-wardrobe-${char.id}`}
                      type="text"
                      disabled={disabled}
                      value={char.wardrobeLock}
                      onChange={(e) =>
                        updateCharacter(idx, { wardrobeLock: e.target.value })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`char-voice-${char.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      锁定配音音色（TTS 声纹锚定）
                    </label>
                    <select
                      id={`char-voice-${char.id}`}
                      disabled={disabled}
                      value={char.voiceConfig.voiceId}
                      onChange={(e) =>
                        updateCharacter(idx, {
                          voiceConfig: {
                            ...char.voiceConfig,
                            voiceId: e.target
                              .value as VoicePersonaConfig['voiceId'],
                          },
                        })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    >
                      {VOICE_OPTIONS.map((vo) => (
                        <option key={vo.id} value={vo.id}>
                          {vo.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-end justify-between gap-2">
                    <div className="flex-1">
                      <label
                        htmlFor={`char-vstyle-${char.id}`}
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        台词语气基调
                      </label>
                      <input
                        id={`char-vstyle-${char.id}`}
                        type="text"
                        disabled={disabled}
                        value={char.voiceConfig.stylePrompt}
                        onChange={(e) =>
                          updateCharacter(idx, {
                            voiceConfig: {
                              ...char.voiceConfig,
                              stylePrompt: e.target.value,
                            },
                          })
                        }
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    {draft.characters.length > 1 && (
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`移除角色 ${char.tag}`}
                        onClick={() => handleRemoveCharacter(char.id)}
                        className="px-2.5 py-2 text-xs text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors shrink-0"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          <div className="px-5 py-3.5 bg-slate-50 flex items-center justify-between">
            <span className="text-xs text-slate-500">
              单镜头仅挂载该镜实际出场角色（建议单镜不超过 3 名角色 + 1 张场景参考图）
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={handleAddCharacter}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增锁定角色</span>
            </button>
          </div>
        </div>
      )}

      {/* Tab 2: Scenes */}
      {activeTab === 'scenes' && (
        <div className="divide-y divide-slate-200">
          {draft.scenes.map((scene, idx) => {
            const fp = computeSceneFingerprint(scene);
            const imgBroken = Boolean(brokenImgIds[scene.id]);
            return (
              <div
                key={scene.id}
                className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
              >
                <div className="lg:col-span-4 space-y-2">
                  <div className="aspect-[16/9] w-full bg-slate-900 rounded-md overflow-hidden flex items-center justify-center">
                    {scene.referenceImageDataUrl && !imgBroken ? (
                      <img
                        src={scene.referenceImageDataUrl}
                        alt={`${scene.name} 场景光位参考图`}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImgIds((prev) => ({
                            ...prev,
                            [scene.id]: true,
                          }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="text-xs text-slate-300">{scene.name}</div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span
                      title={`资产指纹 ${fp}`}
                      className="font-mono tabular-nums whitespace-nowrap"
                    >
                      {scene.id} ·{' '}
                      {isRasterImageDataUrl(scene.referenceImageDataUrl) ? (
                        <span className="font-sans font-medium text-emerald-700">
                          实拍位图已锁
                        </span>
                      ) : (
                        <span className="font-sans font-medium text-amber-700">
                          矢量示意占位
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <label
                        htmlFor={`upload-scene-${scene.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 cursor-pointer whitespace-nowrap"
                      >
                        <Upload className="h-3 w-3" />
                        <span>上传场景图</span>
                        <input
                          id={`upload-scene-${scene.id}`}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          disabled={disabled}
                          onChange={(e) =>
                            handleUploadImage(e.target.files?.[0], (dataUrl) => {
                              setBrokenImgIds((prev) => ({
                                ...prev,
                                [scene.id]: false,
                              }));
                              updateScene(idx, {
                                referenceImageDataUrl: dataUrl,
                              });
                            })
                          }
                          className="sr-only"
                        />
                      </label>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          setBrokenImgIds((prev) => ({
                            ...prev,
                            [scene.id]: false,
                          }));
                          updateScene(idx, {
                            referenceImageDataUrl: buildDefaultSceneSvgDataUrl(
                              scene.name,
                              scene.lightingLock,
                              scene.backdropHex
                            ),
                          });
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>刷新场景板</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-8 space-y-3">
                  <div>
                    <label
                      htmlFor={`scene-name-${scene.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      场景标准名称（对应剧本 # 场次标题）
                    </label>
                    <input
                      id={`scene-name-${scene.id}`}
                      type="text"
                      disabled={disabled}
                      value={scene.name}
                      onChange={(e) =>
                        updateScene(idx, { name: e.target.value })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`scene-light-${scene.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      主光方向与色温锁定（防止正反打光线忽左忽右）
                    </label>
                    <input
                      id={`scene-light-${scene.id}`}
                      type="text"
                      disabled={disabled}
                      value={scene.lightingLock}
                      onChange={(e) =>
                        updateScene(idx, { lightingLock: e.target.value })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`scene-axis-${scene.id}`}
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      180° 机位轴线与空间方位锁（防止双人对戏越轴穿帮）
                    </label>
                    <input
                      id={`scene-axis-${scene.id}`}
                      type="text"
                      disabled={disabled}
                      value={scene.axisLock}
                      onChange={(e) =>
                        updateScene(idx, { axisLock: e.target.value })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>

                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                      <label
                        htmlFor={`scene-surface-${scene.id}`}
                        className="block text-xs font-medium text-slate-700"
                      >
                        台面与固定陈设恒定锁（正向净空守恒，防止跨镜桌面多出瓶罐、锅具或器皿乱变）
                      </label>
                      {hasReverseTriggerNegativeClutter(scene.surfaceLock) && (
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() =>
                            updateScene(idx, {
                              surfaceLock:
                                sanitizeAffirmativeAssetLockText(
                                  scene.surfaceLock
                                ) ||
                                '桌面与台面全程保持平整净空，仅呈现当前镜头在场锁定道具原貌',
                            })
                          }
                          className="text-[11px] font-medium text-amber-800 underline hover:text-amber-950"
                        >
                          一键转为正向净空描述（剥离反向触发杂物词）
                        </button>
                      )}
                    </div>
                    <input
                      id={`scene-surface-${scene.id}`}
                      type="text"
                      disabled={disabled}
                      placeholder="例如：深色旧实木面台全程保持平整净空，仅呈现当前镜头在场锁定道具原貌"
                      value={scene.surfaceLock ?? ''}
                      onChange={(e) =>
                        updateScene(idx, { surfaceLock: e.target.value })
                      }
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                    />
                  </div>
                </div>
              </div>
            );
          })}

          <div className="px-5 py-3.5 bg-slate-50 flex items-center justify-between">
            <span className="text-xs text-slate-500">
              同一场戏的所有镜头自动继承主光方向与 180° 轴线约束
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={handleAddScene}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增固定场景</span>
            </button>
          </div>
        </div>
      )}

      {/* Tab 2.5: Key Props */}
      {activeTab === 'props' && (
        <div className="divide-y divide-slate-200">
          {(draft.props ?? []).length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <div className="text-xs font-medium text-slate-700">
                当前尚未登记跨镜头关键道具
              </div>
              <p className="text-xs text-slate-500">
                将剧情中反复出现的手持物（如工单、手机、风筝、信物）锁入道具卡后，出现该道具的镜头会自动分配 @image 道具参考槽并锁死尺寸比例
              </p>
            </div>
          ) : (
            (draft.props ?? []).map((prop, idx) => {
              const fp = computePropFingerprint(prop);
              const imgBroken = Boolean(brokenImgIds[prop.id]);
              return (
                <div
                  key={prop.id}
                  className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
                >
                  <div className="lg:col-span-4 space-y-2">
                    <div className="aspect-[16/9] w-full bg-slate-100 rounded-md overflow-hidden flex items-center justify-center">
                      {prop.referenceImageDataUrl && !imgBroken ? (
                        <img
                          src={prop.referenceImageDataUrl}
                          alt={`${prop.name} 关键道具尺寸材质参考板`}
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setBrokenImgIds((prev) => ({
                              ...prev,
                              [prop.id]: true,
                            }))
                          }
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="text-xs text-slate-500 px-4 text-center">
                          {prop.name} · 未绑定道具参考图
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span
                        title={`资产指纹 ${fp}`}
                        className="font-mono tabular-nums whitespace-nowrap"
                      >
                        {prop.id} ·{' '}
                        {isRasterImageDataUrl(prop.referenceImageDataUrl) ? (
                          <span className="font-sans font-medium text-emerald-700">
                            实拍位图已锁
                          </span>
                        ) : (
                          <span className="font-sans font-medium text-amber-700">
                            矢量示意占位
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <label
                          htmlFor={`upload-prop-${prop.id}`}
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 cursor-pointer whitespace-nowrap"
                        >
                          <Upload className="h-3 w-3" />
                          <span>上传道具图</span>
                          <input
                            id={`upload-prop-${prop.id}`}
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/svg+xml"
                            disabled={disabled}
                            onChange={(e) =>
                              handleUploadImage(
                                e.target.files?.[0],
                                (dataUrl) => {
                                  setBrokenImgIds((prev) => ({
                                    ...prev,
                                    [prop.id]: false,
                                  }));
                                  updateProp(idx, {
                                    referenceImageDataUrl: dataUrl,
                                  });
                                }
                              )
                            }
                            className="sr-only"
                          />
                        </label>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            setBrokenImgIds((prev) => ({
                              ...prev,
                              [prop.id]: false,
                            }));
                            updateProp(idx, {
                              referenceImageDataUrl: buildDefaultPropSvgDataUrl(
                                prop.name,
                                prop.materialAndScale
                              ),
                            });
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>刷新道具板</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label
                        htmlFor={`prop-name-${prop.id}`}
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        关键道具标准名称
                      </label>
                      <input
                        id={`prop-name-${prop.id}`}
                        type="text"
                        disabled={disabled}
                        value={prop.name}
                        onChange={(e) =>
                          updateProp(idx, { name: e.target.value })
                        }
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`prop-alias-${prop.id}`}
                        className="block text-xs font-medium text-slate-700 mb-1"
                      >
                        剧本触发词 / 简称（逗号分隔，自动识别绑定）
                      </label>
                      <input
                        id={`prop-alias-${prop.id}`}
                        type="text"
                        disabled={disabled}
                        placeholder="例如：工单, 现金, 手机"
                        value={(prop.aliases ?? []).join(', ')}
                        onChange={(e) =>
                          updateProp(idx, {
                            aliases: e.target.value
                              .split(/[,，]/)
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <label
                          htmlFor={`prop-scale-${prop.id}`}
                          className="block text-xs font-medium text-slate-700"
                        >
                          实际尺寸比例与材质锚点（防止道具在模型里忽大忽小或变形）
                        </label>
                        {hasReverseTriggerNegativeClutter(
                          prop.materialAndScale
                        ) && (
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              const cleaned = sanitizeAffirmativeAssetLockText(
                                prop.materialAndScale
                              );
                              if (cleaned) {
                                updateProp(idx, { materialAndScale: cleaned });
                              }
                            }}
                            className="text-[11px] font-medium text-amber-800 underline hover:text-amber-950"
                          >
                            一键剥离否定杂物词
                          </button>
                        )}
                      </div>
                      <input
                        id={`prop-scale-${prop.id}`}
                        type="text"
                        disabled={disabled}
                        placeholder="例如：约 15 厘米深蓝磨砂壳直板手机 / A5 黄纸工单"
                        value={prop.materialAndScale}
                        onChange={(e) =>
                          updateProp(idx, { materialAndScale: e.target.value })
                        }
                        className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                      />
                    </div>

                    <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                      <div className="sm:col-span-5">
                        <label
                          htmlFor={`prop-owner-${prop.id}`}
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          默认持有人 / 归属角色
                        </label>
                        <select
                          id={`prop-owner-${prop.id}`}
                          disabled={disabled}
                          value={prop.defaultOwnerId}
                          onChange={(e) =>
                            updateProp(idx, { defaultOwnerId: e.target.value })
                          }
                          className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                        >
                          <option value="">场景公共台面道具（跨镜驻留）</option>
                          {draft.characters.map((ch) => (
                            <option key={ch.id} value={ch.id}>
                              {ch.id} · {ch.tag}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-3">
                        <label
                          htmlFor={`prop-entry-${prop.id}`}
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          入场镜号（防提前穿帮）
                        </label>
                        <input
                          id={`prop-entry-${prop.id}`}
                          type="number"
                          min={1}
                          disabled={disabled}
                          placeholder="自动推导"
                          value={prop.entryShotNumber ?? ''}
                          onChange={(e) => {
                            const val = e.target.value.trim();
                            updateProp(idx, {
                              entryShotNumber:
                                val === ''
                                  ? undefined
                                  : Math.max(1, Math.round(Number(val))),
                            });
                          }}
                          className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label
                          htmlFor={`prop-exit-${prop.id}`}
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          退场镜号（驻留截止）
                        </label>
                        <input
                          id={`prop-exit-${prop.id}`}
                          type="number"
                          min={1}
                          disabled={disabled}
                          placeholder="至本场结束"
                          value={prop.exitShotNumber ?? ''}
                          onChange={(e) => {
                            const val = e.target.value.trim();
                            updateProp(idx, {
                              exitShotNumber:
                                val === ''
                                  ? undefined
                                  : Math.max(1, Math.round(Number(val))),
                            });
                          }}
                          className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
                        />
                      </div>

                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`移除道具 ${prop.name}`}
                          onClick={() => handleRemoveProp(prop.id)}
                          className="px-2.5 py-2 text-xs text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors shrink-0"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}

          <div className="px-5 py-3.5 bg-slate-50 flex items-center justify-between">
            <span className="text-xs text-slate-500">
              《短剧抽卡师》规范：写明实际厘米尺寸与持握归属，可显著降低道具忽大忽小、换手或凭空消失概率
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={handleAddProp}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增锁定道具</span>
            </button>
          </div>
        </div>
      )}

      {/* Tab 3: Global Style & Negative Guard */}
      {activeTab === 'global' && (
        <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="lock-ep-title"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              剧集标题
            </label>
            <input
              id="lock-ep-title"
              type="text"
              disabled={disabled}
              value={draft.episodeTitle}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, episodeTitle: e.target.value }))
              }
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
            />
          </div>

          <div>
            <label
              htmlFor="lock-aspect-ratio"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              成片画幅规格
            </label>
            <select
              id="lock-aspect-ratio"
              disabled={disabled}
              value={draft.aspectRatio}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  aspectRatio: e.target.value === '16:9' ? '16:9' : '9:16',
                }))
              }
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
            >
              <option value="9:16">9:16 竖屏短剧（抖音 / 红果标准画幅）</option>
              <option value="16:9">16:9 横屏精品漫剧</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="lock-global-style"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              全集摄影机与胶片质感基调锁
            </label>
            <textarea
              id="lock-global-style"
              rows={2}
              disabled={disabled}
              value={draft.globalStyleLock}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  globalStyleLock: e.target.value,
                }))
              }
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
            />
          </div>

          <div className="md:col-span-2">
            <label
              htmlFor="lock-negative-guard"
              className="block text-xs font-medium text-slate-700 mb-1"
            >
              全局负向防崩守恒约束（自动附加至每镜末尾）
            </label>
            <textarea
              id="lock-negative-guard"
              rows={2}
              disabled={disabled}
              value={draft.negativeGuardLock}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  negativeGuardLock: e.target.value,
                }))
              }
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
            />
          </div>
        </div>
      )}
    </section>
  );
};
