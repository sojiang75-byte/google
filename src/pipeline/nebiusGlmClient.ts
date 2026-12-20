import {
  PipelinePermanentError,
  PipelineTransientError,
} from './retryAndState.ts';
import type { ParsedShotDraft } from './providers.ts';
import { enforceShortDramaShotGuardrails } from './shotGuardrails.ts';
import type {
  AssetLockCard,
  ContinuityHandoffPack,
  PipelineShot,
} from './types.ts';

export interface NebiusTransportOverride {
  apiKey?: string;
  baseUrl?: string;
  modelId?: string;
  fetchFn?: typeof fetch;
}

export interface GlmGeneratedScriptResult {
  episodeTitle: string;
  scriptText: string;
  hookSummary: string;
  modelId: string;
}

export interface GlmPolishedShotResult {
  blocking: string;
  actionDescription: string;
  directorNote: string;
  modelId: string;
}

const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._/-]{2,120}$/;

function isPrivateOrLocalHostname(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80')
  );
}

export function resolveSafeNebiusBaseUrl(rawBaseUrl?: string | null): string {
  const candidate = (
    rawBaseUrl ??
    process.env.NEBIUS_API_BASE_URL ??
    'https://api.tokenfactory.eu-south1.nebius.com/v1'
  )
    .trim()
    .replace(/\/+$/, '');

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new PipelinePermanentError('Nebius 大模型 Base URL 格式无效', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new PipelinePermanentError(
      'Nebius 大模型 Base URL 必须使用 HTTPS 协议',
      400
    );
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new PipelinePermanentError(
      '出于安全隔离策略，Nebius Base URL 不允许指向本地或内网地址',
      400
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function resolveNebiusGlmModelId(rawModel?: string | null): string {
  const candidate = (rawModel ?? process.env.NEBIUS_LLM_MODEL ?? '').trim();
  const lower = candidate.toLowerCase();
  if (!lower || lower === 'glm-5.4' || lower === 'zai-org/glm-5.4') {
    return 'zai-org/GLM-5.4';
  }
  if (!SAFE_MODEL_ID_RE.test(candidate)) {
    throw new PipelinePermanentError('无效的 Nebius 语言模型名称配置', 400);
  }
  return candidate;
}

function resolveGlmTransport(override?: NebiusTransportOverride): {
  apiKey: string;
  baseUrl: string;
  modelId: string;
} {
  const nebiusOrOverrideKey = (
    override?.apiKey ??
    process.env.NEBIUS_API_KEY ??
    ''
  ).trim();
  if (nebiusOrOverrideKey) {
    return {
      apiKey: nebiusOrOverrideKey,
      baseUrl: resolveSafeNebiusBaseUrl(override?.baseUrl),
      modelId: resolveNebiusGlmModelId(override?.modelId),
    };
  }

  const aiandKey = (
    process.env.AIAND_API_KEY ??
    process.env.MINIMAX_VIDEO_API_KEY ??
    ''
  ).trim();
  if (aiandKey) {
    const rawAiandModel = (
      override?.modelId ??
      process.env.AIAND_LLM_MODEL ??
      'zai-org/glm-5.3'
    ).trim();
    if (!SAFE_MODEL_ID_RE.test(rawAiandModel)) {
      throw new PipelinePermanentError('无效的 ai& 语言模型名称配置', 400);
    }
    return {
      apiKey: aiandKey,
      baseUrl: resolveSafeNebiusBaseUrl(
        override?.baseUrl ??
          process.env.AIAND_API_BASE_URL ??
          'https://api.aiand.com/v1'
      ),
      modelId: rawAiandModel,
    };
  }

  throw new PipelinePermanentError(
    '未检测到服务端 AIAND_API_KEY 或 NEBIUS_API_KEY，请在右上角 Settings > Secrets 面板中配置 AIAND_API_KEY 后再使用 GLM 智能编剧与分镜大脑。',
    401
  );
}

function extractCleanJsonText(rawText: string): string {
  const trimmed = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = trimmed.search(/[\[{]/);
  if (firstBrace > 0) {
    const closingChar = trimmed[firstBrace] === '[' ? ']' : '}';
    const lastClose = trimmed.lastIndexOf(closingChar);
    if (lastClose > firstBrace) {
      return trimmed.slice(firstBrace, lastClose + 1);
    }
  }
  return trimmed;
}

export async function callNebiusGlmChat(
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  override?: NebiusTransportOverride
): Promise<{ content: string; modelId: string }> {
  const { apiKey, baseUrl, modelId } = resolveGlmTransport(override);
  const fetchImpl = override?.fetchFn ?? fetch;

  const isAiandOrGlm53 =
    baseUrl.toLowerCase().includes('aiand.com') ||
    modelId.toLowerCase().includes('glm-5.3');

  const res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelId,
      messages,
      ...(isAiandOrGlm53 ? { reasoning_effort: 'low' } : {}),
      // GLM-5.4 emits reasoning_content before content; 16384 max_tokens prevents reasoning truncation on long 2-minute stories
      max_tokens: 16384,
    }),
    redirect: 'error',
  });

  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    try {
      const body = await res.text();
      const parsed = JSON.parse(body) as {
        error?: { message?: string } | string;
        detail?: string;
      };
      if (parsed && typeof parsed.error === 'object' && parsed.error?.message) {
        errText = parsed.error.message;
      } else if (typeof parsed?.error === 'string') {
        errText = parsed.error;
      } else if (typeof parsed?.detail === 'string') {
        errText = parsed.detail;
      } else if (body.trim()) {
        errText = body.trim().slice(0, 220);
      }
    } catch {
      // keep HTTP status fallback
    }

    if (res.status === 429 || res.status >= 500) {
      throw new PipelineTransientError(
        `Nebius GLM-5.4 推理服务繁忙 (${res.status}): ${errText}`,
        res.status
      );
    }
    throw new PipelinePermanentError(
      `Nebius GLM-5.4 请求失败 (${res.status}): ${errText}`,
      res.status
    );
  }

  const json = (await res.json()) as {
    choices?: Array<{
      message?: { content?: string | null; reasoning_content?: string | null };
    }>;
  };
  const content = (json.choices?.[0]?.message?.content ?? '').trim();
  if (!content) {
    throw new PipelineTransientError(
      'Nebius GLM-5.4 未返回有效文本内容，请稍后重试',
      502
    );
  }
  return { content, modelId };
}

export async function parseScriptWithNebiusGlm(
  scriptText: string,
  lockCard: AssetLockCard,
  override?: NebiusTransportOverride
): Promise<ParsedShotDraft[]> {
  if (!scriptText.trim()) {
    throw new PipelinePermanentError('剧本文本不能为空', 400);
  }

  const charCatalog = lockCard.characters
    .map((c) => `${c.id}:${c.tag}(别名:${c.aliases.join('/')})`)
    .join('; ');
  const sceneCatalog = lockCard.scenes
    .map(
      (s) =>
        `${s.id}:${s.name}(轴线:${s.axisLock}${s.surfaceLock ? `, 台面恒定:${s.surfaceLock}` : ''})`
    )
    .join('; ');
  const propCatalog = lockCard.props
    .map(
      (p) =>
        `${p.id}:${p.name}(外观:${p.materialAndScale}${typeof p.entryShotNumber === 'number' ? `, 第${p.entryShotNumber}镜起入场` : ''})`
    )
    .join('; ');

  const { content } = await callNebiusGlmChat(
    [
      {
        role: 'system',
        content:
          '你是专业 AI 竖屏短剧分镜导演。将输入短剧剧本拆解为 6 到 16 个分镜的 JSON 数组。必须遵循短剧分镜师与 H3 出片铁律：1) 单镜黄金时长 6-10 秒（严格整数 5-12，严禁生成超过 12 秒的超长呆滞镜头；2 分钟短片应拆为 12 个左右 10 秒紧凑单拍）；2) 说听分离与一段一事：对白镜头尽量采用单人近景/特写或双人过肩机位，一镜只发生一个清晰动作与最多一句台词，避免三人扎堆同框抢口型；3) 景别交替呼吸（全景/中景/近景/面部特写，严禁连续 3 镜相同景别）；4) 凡有开口对白的镜头 cameraMovement 必须填"固定镜头"，无对白动作/反应镜可填缓慢推镜头/缓慢拉镜头；5) 台面与道具跨镜守恒：同一场景内的桌面/柜台必须保持净空恒定，仅正面描写台面现有的固定陈设与已入场锁定道具，不要罗列多余杂物名词，道具未到出场镜号严禁提前入画，一旦摆上台面在后续同台面镜头中须保持材质位置一致（非台面局部特写可填 propIds: [] 隔离）；6) 每项必须严格包含字段：sceneId (如 SC-001)、characterIds (本镜实际入镜角色ID数组，单人特写只填 1 个角色ID以防串嘴)、propIds (可选，本镜入画锁定道具ID数组；非台面灶台/门口局部填 [])、speakerCharacterId (开口角色ID或空字符串 "")、shotSize、cameraAngle (平视机位/过肩机位/微仰拍机位/微俯拍机位)、cameraMovement、focalLength (24mm/35mm/50mm/85mm)、durationSec (整数 5-12)、blocking (空间站位构图，室外场景严禁出现室内柜台家具)、actionDescription (单一连贯肢体动作与微表情)、dialogue (纯台词文本，无对白填 "")。只输出合法 JSON 数组。',
      },
      {
        role: 'user',
        content: `锁定角色表：[${charCatalog}]\n锁定场景表：[${sceneCatalog}]\n锁定道具表：[${propCatalog}]\n待拆镜剧本文本：\n${scriptText}`,
      },
    ],
    override
  );

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(extractCleanJsonText(content));
  } catch {
    throw new PipelineTransientError(
      'GLM-5.4 返回的分镜 JSON 解析异常，请重试',
      502
    );
  }

  const drafts: ParsedShotDraft[] = Array.isArray(parsedRaw)
    ? (parsedRaw as ParsedShotDraft[])
    : parsedRaw &&
        typeof parsedRaw === 'object' &&
        Array.isArray((parsedRaw as { shots?: unknown }).shots)
      ? (parsedRaw as { shots: ParsedShotDraft[] }).shots
      : [];

  if (drafts.length === 0) {
    throw new PipelineTransientError('GLM-5.4 未拆解出有效分镜条目', 502);
  }

  const resolveCharId = (raw?: string | null): string | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const found = lockCard.characters.find(
      (c) =>
        c.id === trimmed ||
        c.tag === trimmed ||
        trimmed.includes(c.id) ||
        trimmed.includes(c.tag) ||
        c.aliases.some((al) => Boolean(al) && trimmed.includes(al))
    );
    return found?.id ?? null;
  };

  const resolveSceneId = (raw?: string | null): string => {
    const fallback = lockCard.scenes[0]?.id ?? 'SC-001';
    if (!raw) return fallback;
    const trimmed = raw.trim();
    const found = lockCard.scenes.find(
      (s) =>
        s.id === trimmed ||
        trimmed.includes(s.id) ||
        s.name.includes(trimmed) ||
        trimmed.includes(s.name.split('·')[0].trim())
    );
    return found?.id ?? fallback;
  };

  const resolvePropId = (raw?: string | null): string | null => {
    if (!raw) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    const found = lockCard.props.find(
      (p) =>
        p.id === trimmed ||
        trimmed.includes(p.id) ||
        p.name.includes(trimmed) ||
        trimmed.includes(p.name)
    );
    return found?.id ?? null;
  };

  const normalizedDrafts: ParsedShotDraft[] = drafts.slice(0, 20).map((d) => {
    const normalizedChars = Array.from(
      new Set(
        (Array.isArray(d.characterIds) ? d.characterIds : [])
          .map((cid) => resolveCharId(cid))
          .filter((cid): cid is string => Boolean(cid))
      )
    );
    const finalCharIds =
      normalizedChars.length > 0
        ? normalizedChars
        : lockCard.characters[0]
          ? [lockCard.characters[0].id]
          : [];
    const normalizedProps = Array.isArray(d.propIds)
      ? Array.from(
          new Set(
            d.propIds
              .map((pid) => resolvePropId(pid))
              .filter((pid): pid is string => Boolean(pid))
          )
        )
      : undefined;
    const cleanDialogue = (d.dialogue ?? '').trim();
    const resolvedSpeaker = cleanDialogue
      ? resolveCharId(d.speakerCharacterId) ?? finalCharIds[0] ?? null
      : null;
    const minSpeechSec = cleanDialogue
      ? Math.max(4, Math.ceil(cleanDialogue.length / 3.5) + 1)
      : 4;

    return {
      sceneId: resolveSceneId(d.sceneId),
      characterIds: finalCharIds,
      ...(normalizedProps !== undefined ? { propIds: normalizedProps } : {}),
      speakerCharacterId: resolvedSpeaker,
      ...(d.deliveryMode ? { deliveryMode: d.deliveryMode } : {}),
      shotSize: (d.shotSize || '中景').trim(),
      cameraAngle: (d.cameraAngle || '平视机位').trim(),
      cameraMovement: cleanDialogue
        ? '固定镜头'
        : (d.cameraMovement || '缓慢推镜头').trim(),
      focalLength: (d.focalLength || '50mm').trim(),
      blocking: (d.blocking || '主体位于画面视觉中心').trim(),
      actionDescription: (d.actionDescription || '神态自然克制').trim(),
      dialogue: cleanDialogue,
      durationSec: Math.max(
        minSpeechSec,
        Math.min(16, Number(d.durationSec) || 5)
      ),
    };
  });

  return enforceShortDramaShotGuardrails(normalizedDrafts, lockCard).shots;
}

export async function generateOrContinueDramaScriptWithGlm(
  options: {
    mode: 'continue-next' | 'expand-or-polish';
    lockCard: AssetLockCard;
    continuityHandoff?: ContinuityHandoffPack | null;
    premiseOrDraft?: string;
    directorHint?: string;
    nextEpisodeNumber?: number;
  },
  override?: NebiusTransportOverride
): Promise<GlmGeneratedScriptResult> {
  const { lockCard, continuityHandoff, mode } = options;
  const charsSummary = lockCard.characters
    .map(
      (c) =>
        `- ${c.tag}（${c.id}）：造型「${c.wardrobeLock}」；声线性格「${c.voiceConfig.stylePrompt}」`
    )
    .join('\n');
  const scenesSummary = lockCard.scenes
    .map((s) => `- ${s.name}（${s.id}）：轴线「${s.axisLock}」`)
    .join('\n');
  const propsSummary = (lockCard.props ?? [])
    .map((p) => `- ${p.name}（${p.materialAndScale}）`)
    .join('\n');

  const systemPrompt = [
    '你是资深爆款竖屏 AI 短剧总编剧（严格执行《AI短剧剧本技能包》规范）：',
    '1. 黄金前 3 秒钩子：第 1 句动作或台词必须直接引爆冲突、破绽或利益博弈，绝不寒暄铺垫。',
    '2. 对白短促有潜台词：单句台词控制在 18 字以内，口语化、带动作支点，方便 AI 视频口型同步。',
    '3. 严格防“未见先知”：不在场角色绝不能提前知道未亲历的秘密；严格继承已有角色名、场景名与关键道具。',
    '4. 剧本格式（供拆镜引擎直接解析）：用 `# 场景标准名` 标记场次切换；每行写 `角色名动作神态：“台词”` 或纯无台词动作反应行，单集控制在 4 到 6 个紧凑镜头段落（总时长约 20–35 秒）。',
    '5. 集尾强卡点：最后一镜必须停在悬念反转、身份破绽或两难抉择瞬间。',
    '只输出合法 JSON 对象，格式严格为：{"episodeTitle": "剧集标题", "scriptText": "# 场景名\\n...", "hookSummary": "一句话总结本集核心冲突与结尾卡点"}。',
  ].join('\n');

  const userParts: string[] = [
    `当前剧集名称：${lockCard.episodeTitle}`,
    `可用锁定角色：\n${charsSummary}`,
    `可用锁定场景（# 场次标题请优先使用这些场景名）：\n${scenesSummary}`,
    propsSummary ? `可用关键道具：\n${propsSummary}` : '',
  ];

  if (mode === 'continue-next' && continuityHandoff) {
    const epNum =
      options.nextEpisodeNumber ?? continuityHandoff.fromEpisodeNumber + 1;
    userParts.push(
      `任务：请基于上集《续写交接包（四本连续性小账）》续写第 ${epNum} 集完整分场短剧剧本，开场第 1 镜必须直接接住上集结尾卡点！`,
      `四本连续性小账全文：\n${continuityHandoff.markdownDocument}`
    );
  } else {
    userParts.push(
      '任务：请将下方剧本草稿或一句话故事梗概扩写/润色为高张力、强节奏的标准分场短剧剧本。'
    );
  }

  if (options.premiseOrDraft?.trim()) {
    userParts.push(`当前草稿或故事梗概：\n${options.premiseOrDraft.trim()}`);
  }
  if (options.directorHint?.trim()) {
    userParts.push(`导演额外创作指令：${options.directorHint.trim()}`);
  }

  const { content, modelId } = await callNebiusGlmChat(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userParts.filter(Boolean).join('\n\n') },
    ],
    override
  );

  let parsed: {
    episodeTitle?: string;
    scriptText?: string;
    hookSummary?: string;
  } = {};
  try {
    parsed = JSON.parse(extractCleanJsonText(content)) as typeof parsed;
  } catch {
    // Fallback if model returned plain script markdown instead of JSON
    return {
      episodeTitle: lockCard.episodeTitle,
      scriptText: content,
      hookSummary: '已由 GLM-5.4 生成分场剧本',
      modelId,
    };
  }

  const scriptText = (parsed.scriptText ?? '').trim();
  if (!scriptText) {
    throw new PipelineTransientError('GLM-5.4 返回的剧本内容为空，请重试', 502);
  }

  return {
    episodeTitle: (parsed.episodeTitle ?? lockCard.episodeTitle).trim(),
    scriptText,
    hookSummary: (parsed.hookSummary ?? '前 3 秒钩子与集尾悬念卡点已就位').trim(),
    modelId,
  };
}

export async function polishShotBlockingAndActionWithGlm(
  options: {
    shot: PipelineShot;
    lockCard: AssetLockCard;
    directorHint?: string;
  },
  override?: NebiusTransportOverride
): Promise<GlmPolishedShotResult> {
  const { shot, lockCard, directorHint } = options;
  const scene = lockCard.scenes.find((s) => s.id === shot.sceneId);
  const appearing = lockCard.characters.filter((c) =>
    shot.characterIds.includes(c.id)
  );
  const speaker = lockCard.characters.find(
    (c) => c.id === shot.speakerCharacterId
  );

  const systemPrompt = [
    '你是 AI 仿真人短剧摄影指导与抽卡精修师。请在不改变既定剧情台词、场景与角色身份的前提下，精修当前单镜头的 `blocking`（人物站位与空间轴线构图）和 `actionDescription`（肢体动作与克制微表情调度）。',
    '严守四条铁律：',
    '1. 严禁重复描写人物五官长相或服装颜色（五官与服装由参考图身份板接管，重复写会导致撞词变脸）。',
    '2. 动作必须具体、物理可拍、单镜只做 1 个清晰主动作 + 1 个眼神/手部微细节，禁止抽象情绪空话。',
    '3. 若多人同框且有人开口说话，必须明确旁听角色保持闭嘴倾听反应；若为内心独白或无台词，全员保持嘴巴自然闭合。',
    '4. 严格贴合本镜景别、机位角度与场景轴线；台面/桌面保持净空守恒，除当前已在场的锁定道具外严禁添加未锁定的瓶罐碗碟或锅具杂物。',
    '只输出合法 JSON 对象：{"blocking": "精修后的站位构图（20-45字）", "actionDescription": "精修后的动作与微表情（20-55字）", "directorNote": "一句话说明优化点"}。',
  ].join('\n');

  const userPrompt = [
    `镜号：#${shot.shotNumber}（${shot.shotSize} · ${shot.cameraAngle} · ${shot.cameraMovement} · ${shot.focalLength} · ${shot.durationSec}秒）`,
    `所在场景：${scene?.name ?? shot.sceneId}（锁定轴线：${scene?.axisLock ?? '默认轴线'}）`,
    `入镜角色：${appearing.map((c) => c.tag).join('、') || '无'}`,
    `说话角色：${speaker?.tag ?? '无开口台词'}（模式：${shot.deliveryMode ?? 'spoken'}）`,
    `本镜台词：${shot.dialogue.trim() || '（无对白纯表演镜）'}`,
    `当前站位：${shot.blocking}`,
    `当前动作：${shot.actionDescription}`,
    directorHint?.trim() ? `导演精修要求：${directorHint.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const { content, modelId } = await callNebiusGlmChat(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    override
  );

  let parsed: {
    blocking?: string;
    actionDescription?: string;
    directorNote?: string;
  };
  try {
    parsed = JSON.parse(extractCleanJsonText(content)) as typeof parsed;
  } catch {
    throw new PipelineTransientError('GLM-5.4 单镜精修 JSON 解析异常，请重试', 502);
  }

  const nextBlocking = (parsed.blocking ?? '').trim();
  const nextAction = (parsed.actionDescription ?? '').trim();
  if (!nextBlocking || !nextAction) {
    throw new PipelineTransientError('GLM-5.4 未返回完整的站位与动作描述', 502);
  }

  return {
    blocking: nextBlocking.slice(0, 180),
    actionDescription: nextAction.slice(0, 240),
    directorNote: (parsed.directorNote ?? '已按仿真人短剧微表情与轴线规范完成精修').trim(),
    modelId,
  };
}
