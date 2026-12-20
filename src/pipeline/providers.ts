import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import {
  PipelinePermanentError,
  PipelineTransientError,
} from './retryAndState.ts';
import { parseScriptWithNebiusGlm } from './nebiusGlmClient.ts';
import { enforceShortDramaShotGuardrails } from './shotGuardrails.ts';
import type {
  AdapterProviderId,
  AssetLockCard,
  CompiledConsistencyPayload,
  DialogueDeliveryMode,
  PipelineShot,
  PromptDialectId,
  ReferenceBindingSlot,
  VisualQualityTier,
} from './types.ts';

const execFileAsync = promisify(execFile);

export interface ParsedShotDraft {
  sceneId: string;
  characterIds: string[];
  propIds?: string[];
  speakerCharacterId: string | null;
  deliveryMode?: DialogueDeliveryMode;
  shotSize: string;
  cameraAngle: string;
  cameraMovement: string;
  focalLength: string;
  durationSec: number;
  blocking: string;
  actionDescription: string;
  dialogue: string;
}

export interface GeneratedMediaResult {
  buffer: Buffer;
  mimeType: string;
  extension: string;
  estimatedCostUsd: number;
  summary: string;
}

export interface MediaGenerationContext {
  shot: PipelineShot;
  lockCard: AssetLockCard;
  compiled: CompiledConsistencyPayload;
  workDir: string;
  customHttpEndpoint?: string;
  promptDialect?: PromptDialectId;
  visualQualityTier?: VisualQualityTier;
}

export interface MediaPipelineProvider {
  readonly id: AdapterProviderId;
  parseScriptToShots(
    scriptText: string,
    lockCard: AssetLockCard
  ): Promise<ParsedShotDraft[]>;
  generateKeyframeImage(ctx: MediaGenerationContext): Promise<GeneratedMediaResult>;
  generateShotVideo(
    ctx: MediaGenerationContext,
    keyframeBuffer: Buffer
  ): Promise<GeneratedMediaResult>;
  generateDialogueAudio(ctx: MediaGenerationContext): Promise<GeneratedMediaResult>;
}

let cachedFfmpegSupport: boolean | null = null;
export async function checkFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpegSupport !== null) return cachedFfmpegSupport;
  try {
    await execFileAsync('ffmpeg', ['-version']);
    cachedFfmpegSupport = true;
  } catch {
    cachedFfmpegSupport = false;
  }
  return cachedFfmpegSupport;
}

/**
 * Parses RIFF/WAVE sub-chunks (`fmt ` byteRate and `data` chunkSize) to measure exact
 * spoken audio duration in seconds, remaining 100% accurate even when cloud TTS appends
 * trailing C2PA / JUMBF metadata chunks after the PCM `data` payload.
 */
export function parseWavDurationSec(buffer: Buffer): number | null {
  if (!buffer || buffer.length < 44) return null;
  if (
    buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buffer.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    return null;
  }

  let byteRate = 0;
  let dataBytes: number | null = null;
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === 'fmt ' && payloadStart + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(payloadStart + 8);
    } else if (chunkId === 'data') {
      const available = Math.max(0, buffer.length - payloadStart);
      dataBytes =
        chunkSize > 0 && chunkSize <= available ? chunkSize : available;
      if (byteRate > 0) break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    if (paddedSize < 0 || payloadStart + paddedSize <= offset) {
      break;
    }
    offset = payloadStart + paddedSize;
  }

  if (byteRate <= 0 || dataBytes === null || dataBytes <= 0) {
    return null;
  }
  return Number((dataBytes / byteRate).toFixed(3));
}

/**
 * Generates a valid 24kHz 16-bit mono WAV buffer paced by actual spoken syllable count
 * and speakingRate so simulated dubbing reflects real speech duration and exercises
 * downstream anti-clipping / SRT alignment accurately.
 */
export function synthesizeDeterministicWav(
  dialogue: string,
  plannedDurationSec: number,
  voiceId: string,
  speakingRate = 1.0
): Buffer {
  const sampleRate = 24000;
  const spokenChars = dialogue.replace(
    /[\s，。！？、；：“”‘’「」『』（）()…—,.!?;:'"-]/g,
    ''
  ).length;
  const safeRate = Math.max(0.7, Math.min(1.5, Number(speakingRate) || 1.0));
  const naturalSpeechSec =
    spokenChars > 0
      ? Number((spokenChars / (5.2 * safeRate) + 0.25).toFixed(2))
      : Math.min(2.0, Math.max(1.0, plannedDurationSec - 0.5));
  const clampedSec = Math.max(0.9, Math.min(18, naturalSpeechSec));
  const numSamples = Math.floor(sampleRate * clampedSec);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF WAVE header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  const baseFreqMap: Record<string, number> = {
    Charon: 135,
    Fenrir: 150,
    Puck: 195,
    Kore: 230,
    Zephyr: 210,
  };
  const f0 = baseFreqMap[voiceId] ?? 175;
  const syllables = Math.max(2, Math.min(28, spokenChars || 2));

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const progress = t / clampedSec;
    // Syllable cadence envelope
    const sylEnv = Math.max(0, Math.sin(Math.PI * syllables * progress));
    const fadeEnv =
      t < 0.04 ? t / 0.04 : clampedSec - t < 0.06 ? (clampedSec - t) / 0.06 : 1;
    const pitchMod = 1 + 0.06 * Math.sin(2 * Math.PI * 2.2 * t);
    const wave =
      0.65 * Math.sin(2 * Math.PI * f0 * pitchMod * t) +
      0.25 * Math.sin(2 * Math.PI * f0 * 2 * pitchMod * t);
    const sample = Math.round(wave * sylEnv * fadeEnv * 5500);
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, sample)), 44 + i * 2);
  }

  return buffer;
}

function buildKeyframeSvgBuffer(ctx: MediaGenerationContext): Buffer {
  const { shot, lockCard, compiled } = ctx;
  const isVertical = lockCard.aspectRatio === '9:16';
  const W = isVertical ? 540 : 800;
  const H = isVertical ? 960 : 450;

  const scene = lockCard.scenes.find((s) => s.id === shot.sceneId);
  const bgHex = scene?.backdropHex ?? '#1e293b';
  const chars = shot.characterIds
    .map((id) => lockCard.characters.find((c) => c.id === id))
    .filter((c) => Boolean(c));

  const esc = (s: string) => s.replace(/[<>&"']/g, '').slice(0, 38);

  const charFigures = chars
    .map((c, idx) => {
      if (!c) return '';
      const cx = Math.round((W / (chars.length + 1)) * (idx + 1));
      const cy = Math.round(H * 0.48);
      const scale =
        shot.shotSize.includes('特写')
          ? 1.55
          : shot.shotSize.includes('近景')
            ? 1.2
            : shot.shotSize.includes('全景')
              ? 0.78
              : 1.0;
      const r = Math.round(38 * scale);
      const bw = Math.round(92 * scale);
      const bh = Math.round(150 * scale);
      return `
        <g>
          <circle cx="${cx}" cy="${cy - Math.round(52 * scale)}" r="${r}" fill="${c.paletteHex}" stroke="#f8fafc" stroke-width="2"/>
          <rect x="${cx - bw / 2}" y="${cy - Math.round(8 * scale)}" width="${bw}" height="${bh}" rx="14" fill="${c.paletteHex}" opacity="0.9" stroke="#e2e8f0" stroke-width="1.5"/>
          <text x="${cx}" y="${cy + Math.round(45 * scale)}" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#ffffff">${esc(c.tag)}</text>
          <text x="${cx}" y="${cy + Math.round(66 * scale)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#e2e8f0">${esc(c.wardrobeLock).slice(0, 12)}</text>
        </g>`;
    })
    .join('');

  const refBadges = compiled.referenceSlots
    .map((slot) => `${slot.slotLabel}:${slot.assetId}`)
    .join(' · ');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs>
      <linearGradient id="g" x1="1" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${bgHex}"/>
        <stop offset="100%" stop-color="#090d16"/>
      </linearGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <circle cx="${Math.round(W * 0.82)}" cy="${Math.round(H * 0.16)}" r="72" fill="#fde68a" opacity="0.22"/>
    <rect x="20" y="20" width="${W - 40}" height="58" rx="6" fill="#0f172a" opacity="0.78"/>
    <text x="36" y="45" font-family="sans-serif" font-size="15" font-weight="700" fill="#f8fafc">SHOT #${shot.shotNumber} · ${esc(shot.shotSize)} · ${esc(shot.cameraAngle)} · ${esc(shot.focalLength)}</text>
    <text x="36" y="66" font-family="monospace" font-size="11" fill="#94a3b8">LOCK REFS: ${esc(refBadges || 'NONE')} · SEED ${shot.seed}</text>
    ${charFigures}
    <rect x="20" y="${H - 120}" width="${W - 40}" height="100" rx="6" fill="#0f172a" opacity="0.82"/>
    <text x="36" y="${H - 92}" font-family="sans-serif" font-size="13" font-weight="600" fill="#e2e8f0">${esc(scene?.name ?? '未定场景')} ｜ ${esc(shot.cameraMovement)}</text>
    <text x="36" y="${H - 68}" font-family="sans-serif" font-size="12" fill="#cbd5e1">${esc(compiled.normalizedAction)}</text>
    <text x="36" y="${H - 42}" font-family="sans-serif" font-size="13" fill="#fde68a">${shot.dialogue ? `“${esc(shot.dialogue)}”` : '（纯画面叙事镜头）'}</text>
  </svg>`;

  return Buffer.from(svg, 'utf8');
}

async function renderRealMp4ClipWithFfmpeg(
  ctx: MediaGenerationContext
): Promise<Buffer | null> {
  const ok = await checkFfmpegAvailable();
  if (!ok) return null;

  const isVertical = ctx.lockCard.aspectRatio === '9:16';
  const W = isVertical ? 360 : 640;
  const H = isVertical ? 640 : 360;
  const dur = Math.max(1, Math.min(12, ctx.shot.durationSec));
  const scene = ctx.lockCard.scenes.find((s) => s.id === ctx.shot.sceneId);
  const rawHex =
    (scene?.backdropHex ?? '#1e293b').replace(/[^0-9a-fA-F]/g, '').slice(0, 6) ||
    '1e293b';
  const primaryChar = ctx.lockCard.characters.find((c) =>
    ctx.shot.characterIds.includes(c.id)
  );
  const charHex =
    (primaryChar?.paletteHex ?? '#334155').replace(/[^0-9a-fA-F]/g, '').slice(0, 6) ||
    '334155';

  const outFile = path.join(
    ctx.workDir,
    `tmp_vid_${ctx.shot.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`
  );

  // Subtle moving subject box representing camera push/pull/static motion
  const boxW = Math.round(W * 0.34);
  const boxH = Math.round(H * 0.42);
  const xExpr = ctx.shot.cameraMovement.includes('摇')
    ? `${Math.round(W * 0.25)}+t*18`
    : `${Math.round((W - boxW) / 2)}`;
  const yExpr = `${Math.round((H - boxH) / 2)}`;

  const vf = `drawbox=x='${xExpr}':y='${yExpr}':w=${boxW}:h=${boxH}:color=0x${charHex}@0.88:t=fill,drawbox=x=16:y=16:w=${W - 32}:h=${H - 32}:color=0xffffff@0.25:t=2,format=yuv420p`;

  try {
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x${rawHex}:s=${W}x${H}:r=24:d=${dur}`,
      '-vf',
      vf,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-movflags',
      '+faststart',
      outFile,
    ]);
    const data = fs.readFileSync(outFile);
    fs.unlinkSync(outFile);
    return data;
  } catch {
    if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    return null;
  }
}

export function deterministicParseScript(
  scriptText: string,
  lockCard: AssetLockCard
): ParsedShotDraft[] {
  const lines = scriptText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let currentSceneId = lockCard.scenes[0]?.id ?? 'SC-001';
  const drafts: ParsedShotDraft[] = [];
  const sizeCycle = ['全景', '中景', '近景', '面部特写', '近景'];
  const focalCycle = ['24mm', '35mm', '50mm', '85mm', '50mm'];

  for (const line of lines) {
    if (line.startsWith('#')) {
      const headingText = line.replace(/^#+\s*/, '');
      const matchedScene = lockCard.scenes.find(
        (s) =>
          headingText.includes(s.name.split('·')[0].trim()) ||
          s.name.includes(headingText)
      );
      if (matchedScene) {
        currentSceneId = matchedScene.id;
      }
      continue;
    }

    // Detect appearing characters by tag or alias
    const matchedChars = lockCard.characters.filter(
      (c) =>
        line.includes(c.tag) || c.aliases.some((al) => al && line.includes(al))
    );
    const charIds =
      matchedChars.length > 0
        ? matchedChars.map((c) => c.id)
        : lockCard.characters[0]
          ? [lockCard.characters[0].id]
          : [];

    // Extract quoted dialogue if present
    const quoteMatch = /[“"「]([^”"」]+)[”"」]/.exec(line);
    const dialogue = quoteMatch ? quoteMatch[1].trim() : '';

    let speakerId: string | null = null;
    if (dialogue) {
      // Speaker is typically the character mentioned right before colon/quote
      const beforeQuote = line.slice(0, quoteMatch?.index ?? 0);
      const speaker =
        lockCard.characters.find(
          (c) =>
            beforeQuote.includes(c.tag) ||
            c.aliases.some((al) => al && beforeQuote.includes(al))
        ) ?? matchedChars[0];
      speakerId = speaker?.id ?? charIds[0] ?? null;
    }

    const actionPart = line
      .replace(/[“"「][^”"」]+[”"」]/g, '')
      .replace(/[：:]\s*$/, '')
      .trim();

    const idx = drafts.length;
    const hasDialogue = dialogue.length > 0;
    const shotSize =
      idx === 0
        ? '全景'
        : hasDialogue && dialogue.length > 14
          ? '近景'
          : sizeCycle[idx % sizeCycle.length];
    const focalLength =
      shotSize === '全景'
        ? '24mm'
        : shotSize === '面部特写'
          ? '85mm'
          : focalCycle[idx % focalCycle.length];

    const estSec = hasDialogue
      ? Math.max(3, Math.min(10, Math.ceil(dialogue.length / 4.5) + 1))
      : 3;

    drafts.push({
      sceneId: currentSceneId,
      characterIds: charIds,
      speakerCharacterId: speakerId,
      shotSize,
      cameraAngle: charIds.length >= 2 && hasDialogue ? '过肩机位' : '平视机位',
      cameraMovement: hasDialogue ? '固定镜头' : idx === 0 ? '缓慢拉镜头' : '缓慢推镜头',
      focalLength,
      durationSec: estSec,
      blocking:
        charIds.length >= 2
          ? '双人按本场锁定轴线左右站位对视'
          : '主体位于画面视觉重心',
      actionDescription: actionPart || '神情专注，细微呼吸与眼神变化',
      dialogue,
    });

    if (drafts.length >= 16) break;
  }

  return drafts;
}

export class OfflineSimulatorProvider implements MediaPipelineProvider {
  public readonly id: AdapterProviderId = 'offline-simulator';

  public async parseScriptToShots(
    scriptText: string,
    lockCard: AssetLockCard
  ): Promise<ParsedShotDraft[]> {
    if (!scriptText.trim()) {
      throw new PipelinePermanentError('剧本文本不能为空', 400);
    }
    return deterministicParseScript(scriptText, lockCard);
  }

  public async generateKeyframeImage(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    if (
      ctx.shot.simulateTransientFailures &&
      ctx.shot.simulateTransientFailures > 0
    ) {
      ctx.shot.simulateTransientFailures -= 1;
      throw new PipelineTransientError(
        '模拟上游生图节点 429 速率限制 / 临时超时（自动触发指数退避重试）',
        429
      );
    }
    await new Promise((r) => setTimeout(r, 40));
    const buf = buildKeyframeSvgBuffer(ctx);
    return {
      buffer: buf,
      mimeType: 'image/svg+xml',
      extension: 'svg',
      estimatedCostUsd: 0.02,
      summary: `已按锁定卡 ${ctx.compiled.referenceSlots.length} 项参考锚点生成首帧定妆构图`,
    };
  }

  public async generateShotVideo(
    ctx: MediaGenerationContext,
    keyframeBuffer: Buffer
  ): Promise<GeneratedMediaResult> {
    const mp4 = await renderRealMp4ClipWithFfmpeg(ctx);
    if (mp4) {
      return {
        buffer: mp4,
        mimeType: 'video/mp4',
        extension: 'mp4',
        estimatedCostUsd: 0.12,
        summary: `已生成 ${ctx.shot.durationSec}s ${ctx.lockCard.aspectRatio} 视频片段（${ctx.shot.cameraMovement}）`,
      };
    }
    return {
      buffer: keyframeBuffer,
      mimeType: 'image/svg+xml',
      extension: 'svg',
      estimatedCostUsd: 0.12,
      summary: `已生成 ${ctx.shot.durationSec}s 动态分镜帧序列`,
    };
  }

  public async generateDialogueAudio(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    await new Promise((r) => setTimeout(r, 25));
    const voiceId = ctx.compiled.speakerVoice?.voiceId ?? 'Charon';
    const rate = ctx.compiled.speakerVoice?.speakingRate ?? 1.0;
    const wav = synthesizeDeterministicWav(
      ctx.compiled.compiledTtsText,
      ctx.shot.durationSec,
      voiceId,
      rate
    );
    const measured = parseWavDurationSec(wav);
    return {
      buffer: wav,
      mimeType: 'audio/wav',
      extension: 'wav',
      estimatedCostUsd: 0.01,
      summary: `角色「${ctx.compiled.speakerTag ?? '旁白'}」锁定音色 ${voiceId} 配音完成${
        measured ? `（实测 ${measured.toFixed(2)}s）` : ''
      }`,
    };
  }
}

export function detectRasterMimeTypeFromBuffer(
  buf: Buffer | null | undefined
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (!buf || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface RasterReferenceImageBlock {
  slotLabel: string;
  assetId: string;
  mime_type: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string;
}

/**
 * Extracts supported raster base64 reference images (PNG / JPEG / WebP) from reference slots,
 * skipping built-in SVG turnaround placeholders (`image/svg+xml`) so Gemini Interactions API
 * never receives an unsupported vector MIME type while preserving textual slot instructions.
 */
export function extractRasterReferenceBlocks(
  slots: ReferenceBindingSlot[]
): RasterReferenceImageBlock[] {
  const blocks: RasterReferenceImageBlock[] = [];
  const DATA_URL_RE =
    /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

  for (const slot of slots) {
    const raw = (slot.imageDataUrl ?? '').trim();
    if (!raw) continue;
    const match = DATA_URL_RE.exec(raw);
    if (!match) continue;
    const rawMime = match[1].toLowerCase();
    const mime_type: 'image/png' | 'image/jpeg' | 'image/webp' =
      rawMime === 'image/jpg'
        ? 'image/jpeg'
        : (rawMime as 'image/png' | 'image/jpeg' | 'image/webp');
    const data = match[2].replace(/\s+/g, '');
    if (data.length > 0) {
      blocks.push({
        slotLabel: slot.slotLabel,
        assetId: slot.assetId,
        mime_type,
        data,
      });
    }
  }

  return blocks;
}

export function classifyCloudVisualError(
  err: unknown
): 'quota_or_tier_fallback' | 'transient_retry' | 'permanent' {
  if (err instanceof PipelinePermanentError) {
    return 'permanent';
  }
  if (err instanceof PipelineTransientError) {
    return 'transient_retry';
  }

  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : JSON.stringify(err ?? '');
  const msg = rawMsg.toLowerCase();
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (
    status === 401 ||
    msg.includes('api_key_invalid') ||
    msg.includes('未检测到服务端 gemini_api_key')
  ) {
    return 'permanent';
  }

  if (
    status === 429 ||
    status === 403 ||
    status === 404 ||
    status === 400 ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('403') ||
    msg.includes('permission_denied') ||
    msg.includes('billing') ||
    msg.includes('paid') ||
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('not supported')
  ) {
    return 'quota_or_tier_fallback';
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('service_unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('high demand') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed')
  ) {
    return 'transient_retry';
  }

  return 'quota_or_tier_fallback';
}

export interface GeminiVisualTransportOverride {
  createImageInteraction?: (
    params: Record<string, unknown>
  ) => Promise<{
    output_image?: { data?: string; mime_type?: string };
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; data?: string; mime_type?: string }>;
    }>;
  }>;
  createVideoInteraction?: (
    params: Record<string, unknown>
  ) => Promise<{
    status?: string;
    output_video?: { data?: string; uri?: string; mime_type?: string };
  }>;
  fetchVideoUri?: (
    uri: URL,
    apiKey: string
  ) => Promise<{ ok: boolean; status: number; arrayBuffer: () => Promise<ArrayBuffer> }>;
}

let sharedGeminiTextClient: GoogleGenAI | null = null;
let sharedGeminiAudioBetaClient: GoogleGenAI | null = null;
let sharedGeminiMediaBetaClient: GoogleGenAI | null = null;
let cachedGeminiClientKey: string | null = null;

function getGeminiClients(): {
  ai: GoogleGenAI;
  audioAi: GoogleGenAI;
  mediaBetaAi: GoogleGenAI;
  apiKey: string;
} {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new PipelinePermanentError(
      '未检测到服务端 GEMINI_API_KEY，请在 Settings > Secrets 配置密钥，或切换至「离线确定性模拟引擎」。',
      401
    );
  }
  if (cachedGeminiClientKey !== apiKey) {
    sharedGeminiTextClient = null;
    sharedGeminiAudioBetaClient = null;
    sharedGeminiMediaBetaClient = null;
    cachedGeminiClientKey = apiKey;
  }
  if (!sharedGeminiTextClient) {
    sharedGeminiTextClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  if (!sharedGeminiAudioBetaClient) {
    sharedGeminiAudioBetaClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  if (!sharedGeminiMediaBetaClient) {
    sharedGeminiMediaBetaClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 300_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return {
    ai: sharedGeminiTextClient,
    audioAi: sharedGeminiAudioBetaClient,
    mediaBetaAi: sharedGeminiMediaBetaClient,
    apiKey,
  };
}

export class GeminiHybridProvider implements MediaPipelineProvider {
  public readonly id: AdapterProviderId = 'gemini-hybrid';
  private readonly fallbackVisual = new OfflineSimulatorProvider();
  private readonly transportOverride?: GeminiVisualTransportOverride;

  constructor(transportOverride?: GeminiVisualTransportOverride) {
    this.transportOverride = transportOverride;
  }

  public async parseScriptToShots(
    scriptText: string,
    lockCard: AssetLockCard
  ): Promise<ParsedShotDraft[]> {
    if (!scriptText.trim()) {
      throw new PipelinePermanentError('剧本文本不能为空', 400);
    }
    const { ai } = getGeminiClients();
    const charCatalog = lockCard.characters
      .map((c) => `${c.id}:${c.tag}(别名:${c.aliases.join('/')})`)
      .join('; ');
    const sceneCatalog = lockCard.scenes
      .map((s) => `${s.id}:${s.name}`)
      .join('; ');

    const requestParams = {
      system_instruction:
        '你是专业 AI 短剧分镜导演。将输入剧本拆解为 4 到 6 个分镜的 JSON 数组。数组每项必须包含字段：sceneId (严格使用给定场景ID如 SC-001)、characterIds (字符串数组，严格使用给定角色ID如 CH-001)、speakerCharacterId (说话角色ID或空字符串 "")、shotSize (全景/中景/近景/面部特写交替)、cameraAngle (如平视机位/过肩机位/微仰拍机位)、cameraMovement (有台词必须填"固定镜头"，无台词可填缓慢推镜头/缓慢拉镜头)、focalLength (24mm/35mm/50mm/85mm)、durationSec (整数秒 3-8)、blocking (站位调度描述)、actionDescription (动作神态描述)、dialogue (纯台词文本，无对白填 "")。只输出合法 JSON 数组。',
      input: `可用角色：[${charCatalog}]\n可用场景：[${sceneCatalog}]\n剧本内容：\n${scriptText}`,
      store: false,
      response_format: {
        type: 'text' as const,
        mime_type: 'application/json',
      },
    };

    const candidates: Array<{
      model: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
      useLowThinking: boolean;
    }> = [
      { model: 'gemini-4-hydrogen', useLowThinking: true },
      { model: 'gemini-3.5-flash-lite', useLowThinking: false },
      { model: 'gemini-4-hydrogen', useLowThinking: true },
    ];

    let interaction = null;
    let lastErr: unknown = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      try {
        interaction = await ai.interactions.create(
          {
            model: candidate.model,
            ...requestParams,
            ...(candidate.useLowThinking
              ? { generation_config: { thinking_level: 'low' as const } }
              : {}),
          },
          {
            timeout_ms: 25_000,
            retries: { strategy: 'none' },
          }
        );
        break;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        const isTransient =
          msg.includes('503') ||
          msg.includes('service_unavailable') ||
          msg.includes('high demand') ||
          msg.includes('overloaded') ||
          msg.includes('timed out') ||
          msg.includes('timeout');
        if (!isTransient || i === candidates.length - 1) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
      }
    }
    if (!interaction) {
      throw lastErr instanceof Error
        ? lastErr
        : new PipelineTransientError('Gemini 分镜拆解暂时不可用', 503);
    }

    const rawText = (interaction.output_text ?? '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    let parsedRaw: unknown = [];
    try {
      parsedRaw = JSON.parse(rawText || '[]');
    } catch {
      parsedRaw = [];
    }
    const parsed: ParsedShotDraft[] = Array.isArray(parsedRaw)
      ? (parsedRaw as ParsedShotDraft[])
      : parsedRaw &&
          typeof parsedRaw === 'object' &&
          Array.isArray((parsedRaw as { shots?: unknown }).shots)
        ? ((parsedRaw as { shots: ParsedShotDraft[] }).shots)
        : [];
    if (parsed.length === 0) {
      return deterministicParseScript(scriptText, lockCard);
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

    const mapped = parsed.map((d) => {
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
      const cleanDialogue = (d.dialogue ?? '').trim();
      const resolvedSpeaker = cleanDialogue
        ? resolveCharId(d.speakerCharacterId) ?? finalCharIds[0] ?? null
        : null;
      const minSpeechSec = cleanDialogue
        ? Math.ceil(cleanDialogue.length / 3.2) + 1
        : 3;

      const normalizedProps = Array.isArray(d.propIds)
        ? Array.from(
            new Set(
              d.propIds
                .map((pid) => {
                  const trimmed = String(pid ?? '').trim();
                  if (!trimmed) return null;
                  const found = lockCard.props.find(
                    (p) =>
                      p.id === trimmed ||
                      trimmed.includes(p.id) ||
                      p.name.includes(trimmed) ||
                      trimmed.includes(p.name)
                  );
                  return found?.id ?? null;
                })
                .filter((pid): pid is string => Boolean(pid))
            )
          )
        : undefined;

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
          Math.min(12, Number(d.durationSec) || 4)
        ),
      };
    });
    return enforceShortDramaShotGuardrails(mapped, lockCard).shots;
  }

  public async generateKeyframeImage(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    const tier = ctx.visualQualityTier ?? 'draft-economy';
    if (tier !== 'multimodal-pro') {
      const draft = await this.fallbackVisual.generateKeyframeImage(ctx);
      return {
        ...draft,
        estimatedCostUsd: 0,
        summary: `省钱草稿档 · ${draft.summary}（$0 视觉预演）`,
      };
    }

    if (
      ctx.shot.simulateTransientFailures &&
      ctx.shot.simulateTransientFailures > 0
    ) {
      ctx.shot.simulateTransientFailures -= 1;
      throw new PipelineTransientError(
        '模拟上游多模态生图节点 429 临时限流（自动触发指数退避重试）',
        429
      );
    }

    const rasterRefs = extractRasterReferenceBlocks(ctx.compiled.referenceSlots);
    const positiveKeep =
      ctx.compiled.positiveKeepClause ??
      '真人肤色稳定，毛孔自然，柔和漫射光曝光恒定';
    const refAttachmentNote =
      rasterRefs.length > 0
        ? `已附带 ${rasterRefs.length} 张真实参考图（依次对应 ${rasterRefs
            .map((r) => `${r.slotLabel}:${r.assetId}`)
            .join('、')}），请严格锁定对应角色面部五官、服装与场景空间主光：`
        : '';

    const fullImagePrompt = `${refAttachmentNote}请生成单幅电影实拍定格首帧画面（严禁分栏排版、白底三视图或任何画面文字）：${ctx.compiled.compiledImagePrompt}【正向画质守恒】${positiveKeep}。`;

    try {
      const inputPayload =
        rasterRefs.length > 0
          ? [
              ...rasterRefs.map((ref) => ({
                type: 'image' as const,
                mime_type: ref.mime_type,
                data: ref.data,
              })),
              {
                type: 'text' as const,
                text: fullImagePrompt,
              },
            ]
          : fullImagePrompt;

      const interaction = this.transportOverride?.createImageInteraction
        ? await this.transportOverride.createImageInteraction({
            model: 'gemini-3.1-flash-lite-image',
            input: inputPayload,
            response_format: {
              type: 'image',
              aspect_ratio: ctx.lockCard.aspectRatio,
            },
            store: false,
          })
        : await getGeminiClients().ai.interactions.create(
            {
              model: 'gemini-3.1-flash-lite-image',
              input: inputPayload,
              response_format: {
                type: 'image',
                aspect_ratio: ctx.lockCard.aspectRatio,
              },
              store: false,
            },
            {
              timeout_ms: 60_000,
              retries: { strategy: 'none' },
            }
          );

      let imgData = interaction.output_image?.data;
      let imgMime = interaction.output_image?.mime_type;
      if (!imgData && Array.isArray(interaction.steps)) {
        for (const step of interaction.steps) {
          if (step.type === 'model_output' && Array.isArray(step.content)) {
            for (const block of step.content) {
              if (block.type === 'image' && block.data) {
                imgData = block.data;
                imgMime = block.mime_type;
                break;
              }
            }
          }
          if (imgData) break;
        }
      }

      if (!imgData) {
        throw new PipelineTransientError(
          'Gemini 多模态生图未返回图像数据块',
          502
        );
      }

      const buf = Buffer.from(imgData, 'base64');
      const detectedMime =
        detectRasterMimeTypeFromBuffer(buf) ??
        (imgMime === 'image/jpeg' ? 'image/jpeg' : 'image/png');
      const ext =
        detectedMime === 'image/jpeg'
          ? 'jpg'
          : detectedMime === 'image/webp'
            ? 'webp'
            : 'png';

      return {
        buffer: buf,
        mimeType: detectedMime,
        extension: ext,
        estimatedCostUsd: 0.039,
        summary: `Gemini 多模态锁脸首帧生图完成（挂载 ${rasterRefs.length} 张位图参考锚点 · gemini-3.1-flash-lite-image）`,
      };
    } catch (err) {
      const category = classifyCloudVisualError(err);
      if (category === 'permanent') {
        throw err instanceof PipelinePermanentError
          ? err
          : new PipelinePermanentError(
              err instanceof Error ? err.message : 'Gemini 密钥认证失败',
              401
            );
      }
      if (category === 'transient_retry') {
        throw err instanceof PipelineTransientError
          ? err
          : new PipelineTransientError(
              err instanceof Error
                ? err.message
                : 'Gemini 多模态生图节点临时繁忙',
              503
            );
      }
      // Seamless free-tier / paid-model quota fallback ($0 charge)
      const fallback = await this.fallbackVisual.generateKeyframeImage(ctx);
      return {
        ...fallback,
        estimatedCostUsd: 0,
        summary:
          '免费层配额自动无感回退：已生成本地锁定构图（在 Settings > Secrets 绑定付费项目密钥即可直出多模态锁脸真图）',
      };
    }
  }

  public async generateShotVideo(
    ctx: MediaGenerationContext,
    keyframeBuffer: Buffer
  ): Promise<GeneratedMediaResult> {
    const tier = ctx.visualQualityTier ?? 'draft-economy';
    if (tier !== 'multimodal-pro') {
      const draft = await this.fallbackVisual.generateShotVideo(
        ctx,
        keyframeBuffer
      );
      return {
        ...draft,
        estimatedCostUsd: 0,
        summary: `省钱草稿档 · ${draft.summary}（$0 视觉预演）`,
      };
    }

    const clampedSec = Math.max(
      3,
      Math.min(15, Math.round(ctx.shot.durationSec))
    );
    const keyframeRasterMime = detectRasterMimeTypeFromBuffer(keyframeBuffer);
    const activeVideoPrompt = ctx.compiled.compiledVideoPrompt;

    const videoInput = keyframeRasterMime
      ? [
          {
            type: 'image' as const,
            mime_type: keyframeRasterMime,
            data: keyframeBuffer.toString('base64'),
          },
          {
            type: 'text' as const,
            text: activeVideoPrompt,
          },
        ]
      : activeVideoPrompt;

    try {
      const apiKeyForDownload = this.transportOverride
        ? (process.env.GEMINI_API_KEY ?? 'test-key')
        : getGeminiClients().apiKey;

      const interaction = this.transportOverride?.createVideoInteraction
        ? await this.transportOverride.createVideoInteraction({
            model: 'gemini-omni-1.2-flash',
            input: videoInput,
            background: false,
            store: false,
            stream: false,
            response_format: {
              type: 'video',
              aspect_ratio: ctx.lockCard.aspectRatio,
              duration: `${clampedSec}s`,
              resolution: '720p',
            },
          })
        : await getGeminiClients().mediaBetaAi.interactions.create(
            {
              model: 'gemini-omni-1.2-flash',
              input: videoInput,
              background: false,
              store: false,
              stream: false,
              response_format: {
                type: 'video',
                aspect_ratio: ctx.lockCard.aspectRatio,
                duration: `${clampedSec}s`,
                resolution: '720p',
              },
            },
            {
              timeout_ms: 240_000,
              retries: { strategy: 'none' },
            }
          );

      const videoPart = interaction.output_video;
      let videoBuffer: Buffer | null = null;
      if (videoPart?.data) {
        videoBuffer = Buffer.from(videoPart.data, 'base64');
      } else if (videoPart?.uri) {
        const parsedUri = new URL(videoPart.uri);
        if (
          parsedUri.protocol !== 'https:' ||
          parsedUri.hostname !== 'generativelanguage.googleapis.com'
        ) {
          throw new PipelinePermanentError(
            `拒绝非官方视频下载源: ${parsedUri.origin}`,
            400
          );
        }
        const upstream = this.transportOverride?.fetchVideoUri
          ? await this.transportOverride.fetchVideoUri(
              parsedUri,
              apiKeyForDownload
            )
          : await fetch(parsedUri, {
              headers: { 'x-goog-api-key': apiKeyForDownload },
              redirect: 'error',
            });
        if (!upstream.ok) {
          throw new PipelineTransientError(
            `下载云端生成视频失败 (HTTP ${upstream.status})`,
            upstream.status
          );
        }
        videoBuffer = Buffer.from(await upstream.arrayBuffer());
      }

      if (!videoBuffer || videoBuffer.length === 0) {
        throw new PipelineTransientError(
          `Omni 视频生成未返回有效视频流 (status: ${interaction.status ?? 'unknown'})`,
          502
        );
      }

      return {
        buffer: videoBuffer,
        mimeType: 'video/mp4',
        extension: 'mp4',
        estimatedCostUsd: 0.16,
        summary: `Gemini Omni (${clampedSec}s · ${
          keyframeRasterMime ? '首帧图生视频锁脸' : '文本直出生视频'
        }) 生成完成`,
      };
    } catch (err) {
      const category = classifyCloudVisualError(err);
      if (category === 'permanent') {
        throw err instanceof PipelinePermanentError
          ? err
          : new PipelinePermanentError(
              err instanceof Error ? err.message : 'Gemini 视频服务请求被拒绝',
              400
            );
      }
      if (category === 'transient_retry') {
        throw err instanceof PipelineTransientError
          ? err
          : new PipelineTransientError(
              err instanceof Error ? err.message : 'Gemini 视频节点临时繁忙',
              503
            );
      }
      // Seamless free-tier / paid-model quota fallback ($0 charge)
      const fallback = await this.fallbackVisual.generateShotVideo(
        ctx,
        keyframeBuffer
      );
      return {
        ...fallback,
        estimatedCostUsd: 0,
        summary:
          '免费层配额自动无感回退：已生成本地 FFmpeg 运镜实片（在 Settings > Secrets 绑定付费项目密钥即可直出 Omni 首帧图生视频）',
      };
    }
  }

  public async generateDialogueAudio(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    const { audioAi } = getGeminiClients();
    const voice = ctx.compiled.speakerVoice?.voiceId ?? 'Charon';
    const style = ctx.compiled.speakerVoice?.stylePrompt ?? '自然清晰短剧对白';

    const interaction = await audioAi.interactions.create(
      {
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: ctx.compiled.compiledTtsText,
            annotations: [
              {
                type: 'speech_metadata',
                style,
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              voice,
            },
          ],
        },
        store: false,
      },
      {
        timeout_ms: 25_000,
        retries: { strategy: 'none' },
      }
    );

    const audioData = interaction.output_audio?.data;
    if (!audioData) {
      throw new PipelineTransientError('Gemini TTS 未返回音频数据块', 502);
    }

    const buf = Buffer.from(audioData, 'base64');
    const measured = parseWavDurationSec(buf);
    return {
      buffer: buf,
      mimeType: 'audio/wav',
      extension: 'wav',
      estimatedCostUsd: 0.015,
      summary: `Gemini TTS (${voice}) 真实角色配音生成完成${
        measured ? `（实测 ${measured.toFixed(2)}s）` : ''
      }`,
    };
  }
}

export class CustomHttpWorkflowProvider implements MediaPipelineProvider {
  public readonly id: AdapterProviderId = 'custom-http';

  private ensureEndpoint(url?: string): string {
    const trimmed = (url ?? '').trim();
    if (!trimmed) {
      throw new PipelinePermanentError(
        '选择「自定义 HTTP 工作流网关」时需填写有效的服务端点 URL（如 RunningHub 云端网关 HTTPS 地址）',
        400
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new PipelinePermanentError('自定义工作流网关 URL 格式无效', 400);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new PipelinePermanentError('自定义工作流网关仅支持 HTTP/HTTPS 协议', 400);
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isBlockedHost =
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
      host.startsWith('fe80');
    if (isBlockedHost) {
      throw new PipelinePermanentError(
        '出于安全隔离策略，自定义工作流网关不允许访问本地回环或内网元数据地址，请填写公网网关域名',
        400
      );
    }
    const allowlistEnv = (process.env.CUSTOM_WORKFLOW_ALLOWED_HOSTS ?? '').trim();
    if (allowlistEnv) {
      const allowedHosts = allowlistEnv
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      if (allowedHosts.length > 0 && !allowedHosts.includes(host)) {
        throw new PipelinePermanentError(
          `网关域名 ${host} 未在服务端 CUSTOM_WORKFLOW_ALLOWED_HOSTS 白名单中`,
          403
        );
      }
    }
    return parsed.toString();
  }

  public async parseScriptToShots(
    scriptText: string,
    lockCard: AssetLockCard
  ): Promise<ParsedShotDraft[]> {
    return deterministicParseScript(scriptText, lockCard);
  }

  private async postStage(
    endpoint: string,
    payload: Record<string, unknown>
  ): Promise<GeneratedMediaResult> {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
    });

    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        throw new PipelineTransientError(
          `外部工作流网关暂时不可用 (HTTP ${response.status})`,
          response.status
        );
      }
      throw new PipelinePermanentError(
        `外部工作流网关拒绝请求 (HTTP ${response.status})`,
        response.status
      );
    }

    const json = (await response.json()) as {
      base64Data?: string;
      mimeType?: string;
      extension?: string;
      costUsd?: number;
      summary?: string;
    };
    if (!json.base64Data) {
      throw new PipelineTransientError('外部工作流返回缺少 base64Data 字段', 502);
    }
    return {
      buffer: Buffer.from(json.base64Data, 'base64'),
      mimeType: json.mimeType ?? 'application/octet-stream',
      extension: json.extension ?? 'bin',
      estimatedCostUsd: Number(json.costUsd) || 0.05,
      summary: json.summary ?? '外部工作流节点生成完成',
    };
  }

  public async generateKeyframeImage(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    const endpoint = this.ensureEndpoint(ctx.customHttpEndpoint);
    return this.postStage(endpoint, {
      stage: 'image',
      aspectRatio: ctx.lockCard.aspectRatio,
      prompt: ctx.compiled.compiledImagePrompt,
      referenceSlots: ctx.compiled.referenceSlots,
      seed: ctx.shot.seed,
    });
  }

  public async generateShotVideo(
    ctx: MediaGenerationContext,
    keyframeBuffer: Buffer
  ): Promise<GeneratedMediaResult> {
    const endpoint = this.ensureEndpoint(ctx.customHttpEndpoint);
    return this.postStage(endpoint, {
      stage: 'video',
      aspectRatio: ctx.lockCard.aspectRatio,
      durationSec: ctx.shot.durationSec,
      prompt: ctx.compiled.compiledVideoPrompt,
      keyframeBase64: keyframeBuffer.toString('base64'),
      referenceSlots: ctx.compiled.referenceSlots,
      seed: ctx.shot.seed,
    });
  }

  public async generateDialogueAudio(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    const endpoint = this.ensureEndpoint(ctx.customHttpEndpoint);
    return this.postStage(endpoint, {
      stage: 'tts',
      text: ctx.compiled.compiledTtsText,
      speakerTag: ctx.compiled.speakerTag,
      voiceConfig: ctx.compiled.speakerVoice,
    });
  }
}

export interface MiniMaxH3TransportOverride {
  apiKey?: string;
  baseUrl?: string;
  modelId?: string;
  pollIntervalMs?: number;
  maxPollDurationMs?: number;
  fetchFn?: typeof fetch;
}

interface AiandVideoJobResponse {
  id: string;
  object?: string;
  model?: string;
  serving_tier?: 'quality' | 'fast' | null;
  seconds?: number;
  status: string;
  error?: { code?: string; message?: string } | null;
  cost?: string | null;
  currency?: 'usd' | 'jpy' | string | null;
}

const SAFE_REMOTE_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._/-]{2,120}$/;
const uploadedAiandVisionFileCache = new Map<string, string>();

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

export function resolveSafeAiandBaseUrl(rawBaseUrl?: string | null): string {
  const candidate = (
    rawBaseUrl ??
    process.env.AIAND_API_BASE_URL ??
    process.env.MINIMAX_VIDEO_BASE_URL ??
    'https://api.aiand.com/v1'
  )
    .trim()
    .replace(/\/+$/, '');

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new PipelinePermanentError('MiniMax H3 视频服务 Base URL 格式无效', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new PipelinePermanentError(
      'MiniMax H3 视频服务 Base URL 必须使用 HTTPS 协议',
      400
    );
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new PipelinePermanentError(
      '出于安全隔离策略，视频服务 Base URL 不允许指向本地或内网地址',
      400
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function resolveMiniMaxH3ModelId(rawModel?: string | null): string {
  const candidate = (
    rawModel ??
    process.env.AIAND_VIDEO_MODEL ??
    process.env.MINIMAX_VIDEO_MODEL ??
    ''
  ).trim();
  const normalized = candidate.toLowerCase();
  if (
    !normalized ||
    normalized === 'minimaxh3' ||
    normalized === 'minimax-h3' ||
    normalized === 'minimax_h3' ||
    normalized === 'minimaxai/minimax-h3'
  ) {
    return 'minimaxai/minimax-h3';
  }
  if (
    normalized === 'minimaxh3-fast' ||
    normalized === 'minimax-h3-fast' ||
    normalized === 'minimax_h3_fast' ||
    normalized === 'minimaxai/minimax-h3-fast'
  ) {
    return 'minimaxai/minimax-h3-fast';
  }
  if (!SAFE_MODEL_ID_RE.test(candidate)) {
    throw new PipelinePermanentError('无效的 MiniMax 视频模型名称配置', 400);
  }
  return candidate;
}

export function buildMiniMaxH3VideoPrompt(
  ctx: MediaGenerationContext,
  conditioningMode: 'first_frame' | 'references' | 'text' = 'references'
): string {
  const cleanDialogue = (ctx.shot.dialogue ?? '').trim();
  const deliveryMode = ctx.shot.deliveryMode ?? 'spoken';

  if (conditioningMode === 'references') {
    const preferH3Dialect =
      !ctx.promptDialect || ctx.promptDialect === 'universal-7layer';
    const basePrompt = (
      preferH3Dialect
        ? ctx.compiled.dialectPrompts?.['h3-official'] ||
          ctx.compiled.compiledVideoPrompt
        : ctx.compiled.compiledVideoPrompt
    ).trim();

    const withDialogueTag =
      cleanDialogue &&
      deliveryMode === 'spoken' &&
      !basePrompt.includes('<d>')
        ? `${basePrompt} Spoken dialogue: <d>[Chinese] ${cleanDialogue}</d>`
        : basePrompt;

    return withDialogueTag.slice(0, 7000);
  }

  const scene = ctx.lockCard.scenes.find((s) => s.id === ctx.shot.sceneId);
  const appearingChars = ctx.shot.characterIds
    .map((cid) => ctx.lockCard.characters.find((c) => c.id === cid))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const charDescriptions =
    appearingChars.length > 0
      ? appearingChars
          .map(
            (c) =>
              `${c.tag}（${c.appearanceNote}，固定服装：${c.wardrobeLock}）`
          )
          .join('；')
      : '主视角电影实拍人物';

  const coStars = appearingChars.filter(
    (c) => c.id !== ctx.shot.speakerCharacterId
  );
  let dialogueClause = '无对白镜头，画面内人物嘴唇自然闭合不说话。';
  if (cleanDialogue && deliveryMode === 'spoken') {
    const speakerTag =
      ctx.compiled.speakerTag || appearingChars[0]?.tag || '说话角色';
    const coStarMute =
      coStars.length > 0
        ? `同框角色${coStars.map((c) => c.tag).join('、')}全程紧闭双唇专注倾听不张嘴；`
        : '';
    dialogueClause = `${coStarMute}仅${speakerTag}口型自然同步说出中文台词：<d>[Chinese] ${cleanDialogue}</d>`;
  } else if (
    cleanDialogue &&
    (deliveryMode === 'inner_monologue' || deliveryMode === 'offscreen')
  ) {
    dialogueClause =
      '内心独白/画外音镜头，画面内所有人物全程紧闭双唇不张嘴，仅以眼神与微表情传递情绪。';
  }

  const firstFrameNote =
    conditioningMode === 'first_frame'
      ? '严格延续首帧参考图的人物五官、服装材质、机位构图与空间主光；'
      : '';

  const positiveKeep =
    ctx.compiled.positiveKeepClause ||
    '真人电影实拍质感，肤色与毛孔自然，曝光恒定，单画面完整构图，严禁出现任何字幕、水印或分栏拼图';

  const activeProps = (ctx.lockCard.props ?? []).filter((p) =>
    ctx.compiled.activePropIds.includes(p.id)
  );
  const tabletopGuard =
    activeProps.length > 0
      ? `台面与道具守恒：台面仅保留锁定道具（${activeProps
          .map((p) => `${p.name}：${p.materialAndScale}`)
          .join('；')}）${scene?.surfaceLock?.trim() ? `，${scene.surfaceLock.trim()}` : ''}，严禁凭空变换锅碗容器或添加未锁定的筷筒瓶罐。`
      : scene?.surfaceLock?.trim()
        ? `台面与陈设守恒：${scene.surfaceLock.trim()}。`
        : '';

  const selfContainedPrompt = [
    `${ctx.lockCard.globalStyleLock}，${ctx.lockCard.aspectRatio} 电影实拍短剧单镜头。`,
    firstFrameNote,
    scene
      ? `场景：${scene.name}（光影锁定：${scene.lightingLock}；轴线规则：${scene.axisLock}）。`
      : '',
    tabletopGuard,
    `出镜人物锁定：${charDescriptions}。`,
    `摄影机位与运镜：${ctx.shot.shotSize}，${ctx.shot.cameraAngle}，${ctx.shot.focalLength} 镜头，${ctx.shot.cameraMovement}。`,
    `站位与动作微表情：${ctx.compiled.normalizedBlocking}；${ctx.compiled.normalizedAction}。`,
    dialogueClause,
    `画质守恒：${positiveKeep}。`,
  ]
    .filter(Boolean)
    .join(' ');

  return selfContainedPrompt.slice(0, 7000);
}

async function parseUpstreamErrorDetail(res: Response): Promise<{
  code: string;
  message: string;
}> {
  try {
    const text = await res.text();
    const parsed = JSON.parse(text) as {
      error?: { code?: string; message?: string } | string;
      message?: string;
    };
    if (parsed && typeof parsed.error === 'object' && parsed.error) {
      return {
        code: String(parsed.error.code ?? ''),
        message: String(parsed.error.message ?? `HTTP ${res.status}`),
      };
    }
    if (typeof parsed?.error === 'string') {
      return { code: '', message: parsed.error };
    }
    if (typeof parsed?.message === 'string') {
      return { code: '', message: parsed.message };
    }
    return { code: '', message: text.slice(0, 240) || `HTTP ${res.status}` };
  } catch {
    return { code: '', message: `HTTP ${res.status}` };
  }
}

export class MiniMaxH3Provider implements MediaPipelineProvider {
  public readonly id: AdapterProviderId = 'minimax-h3';
  private readonly offlineFallback = new OfflineSimulatorProvider();
  private readonly geminiHelper = new GeminiHybridProvider();
  private readonly transportOverride?: MiniMaxH3TransportOverride;

  constructor(transportOverride?: MiniMaxH3TransportOverride) {
    this.transportOverride = transportOverride;
  }

  private getApiKey(): string {
    const key = (
      this.transportOverride?.apiKey ??
      process.env.AIAND_API_KEY ??
      process.env.MINIMAX_VIDEO_API_KEY ??
      ''
    ).trim();
    if (!key) {
      throw new PipelinePermanentError(
        '未检测到服务端 AIAND_API_KEY，请在右上角 Settings > Secrets 面板中添加 AIAND_API_KEY 后再启动 MiniMax H3 视频生成。',
        401
      );
    }
    return key;
  }

  private getFetch(): typeof fetch {
    return this.transportOverride?.fetchFn ?? fetch;
  }

  public async parseScriptToShots(
    scriptText: string,
    lockCard: AssetLockCard
  ): Promise<ParsedShotDraft[]> {
    if (!scriptText.trim()) {
      throw new PipelinePermanentError('剧本文本不能为空', 400);
    }
    if (
      !this.transportOverride &&
      (process.env.NEBIUS_API_KEY ||
        process.env.AIAND_API_KEY ||
        process.env.MINIMAX_VIDEO_API_KEY)
    ) {
      return parseScriptWithNebiusGlm(scriptText, lockCard);
    }
    if (!this.transportOverride && process.env.GEMINI_API_KEY) {
      return this.geminiHelper.parseScriptToShots(scriptText, lockCard);
    }
    const apiKey = this.getApiKey();
    const baseUrl = resolveSafeAiandBaseUrl(this.transportOverride?.baseUrl);
    const fetchImpl = this.getFetch();

    const charCatalog = lockCard.characters
      .map((c) => `${c.id}:${c.tag}(别名:${c.aliases.join('/')})`)
      .join('; ');
    const sceneCatalog = lockCard.scenes
      .map((s) => `${s.id}:${s.name}`)
      .join('; ');

    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'deepseek-ai/deepseek-v4.1-flash-1214',
        messages: [
          {
            role: 'system',
            content:
              '你是专业 AI 短剧分镜导演。将输入剧本拆解为 4 到 6 个分镜的 JSON 数组。每项包含：sceneId、characterIds、speakerCharacterId、shotSize (全景/中景/近景/面部特写)、cameraAngle、cameraMovement (有台词必须填"固定镜头")、focalLength (24mm/35mm/50mm/85mm)、durationSec (整数 4-8)、blocking、actionDescription、dialogue。只输出合法 JSON 数组，不要包含 Markdown 代码块。',
          },
          {
            role: 'user',
            content: `可用角色：[${charCatalog}]\n可用场景：[${sceneCatalog}]\n剧本内容：\n${scriptText}`,
          },
        ],
      }),
      redirect: 'error',
    });

    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) {
        const detail = await parseUpstreamErrorDetail(res);
        throw new PipelineTransientError(
          `ai& 分镜拆解节点繁忙 (${res.status}): ${detail.message}`,
          res.status
        );
      }
      const detail = await parseUpstreamErrorDetail(res);
      throw new PipelinePermanentError(
        `ai& 分镜拆解请求失败 (${res.status}): ${detail.message}`,
        res.status
      );
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = (json.choices?.[0]?.message?.content ?? '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    let parsedRaw: unknown = [];
    try {
      parsedRaw = JSON.parse(rawText || '[]');
    } catch {
      parsedRaw = [];
    }
    const parsed: ParsedShotDraft[] = Array.isArray(parsedRaw)
      ? (parsedRaw as ParsedShotDraft[])
      : parsedRaw &&
          typeof parsedRaw === 'object' &&
          Array.isArray((parsedRaw as { shots?: unknown }).shots)
        ? (parsedRaw as { shots: ParsedShotDraft[] }).shots
        : [];
    if (parsed.length === 0) {
      return deterministicParseScript(scriptText, lockCard);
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

    const mapped = parsed.map((d) => {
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
      const cleanDialogue = (d.dialogue ?? '').trim();
      const resolvedSpeaker = cleanDialogue
        ? resolveCharId(d.speakerCharacterId) ?? finalCharIds[0] ?? null
        : null;
      const minSpeechSec = cleanDialogue
        ? Math.max(4, Math.ceil(cleanDialogue.length / 3.4) + 1)
        : 4;

      const normalizedProps = Array.isArray(d.propIds)
        ? Array.from(
            new Set(
              d.propIds
                .map((pid) => {
                  const trimmed = String(pid ?? '').trim();
                  if (!trimmed) return null;
                  const found = lockCard.props.find(
                    (p) =>
                      p.id === trimmed ||
                      trimmed.includes(p.id) ||
                      p.name.includes(trimmed) ||
                      trimmed.includes(p.name)
                  );
                  return found?.id ?? null;
                })
                .filter((pid): pid is string => Boolean(pid))
            )
          )
        : undefined;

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
    return enforceShortDramaShotGuardrails(mapped, lockCard).shots;
  }

  public async generateKeyframeImage(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    if (
      ctx.visualQualityTier === 'multimodal-pro' &&
      Boolean(process.env.GEMINI_API_KEY)
    ) {
      return this.geminiHelper.generateKeyframeImage(ctx);
    }
    const localFrame = await this.offlineFallback.generateKeyframeImage(ctx);
    return {
      ...localFrame,
      estimatedCostUsd: 0,
      summary: '本地分镜构图预演（$0 · 视频阶段直连 MiniMax H3 云端渲染）',
    };
  }

  private async uploadVisionReferenceIfNeeded(
    buffer: Buffer,
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp',
    label: string,
    baseUrl: string,
    apiKey: string
  ): Promise<string> {
    const keyFingerprint = crypto
      .createHash('sha256')
      .update(`${baseUrl}:${apiKey}`)
      .digest('hex')
      .slice(0, 12);
    const contentHash = crypto
      .createHash('sha256')
      .update(buffer)
      .digest('hex');
    const cacheKey = `${keyFingerprint}:${contentHash}`;
    const cachedId = uploadedAiandVisionFileCache.get(cacheKey);
    if (cachedId) {
      return cachedId;
    }

    const ext =
      mimeType === 'image/jpeg'
        ? 'jpg'
        : mimeType === 'image/webp'
          ? 'webp'
          : 'png';
    const form = new FormData();
    form.append('purpose', 'vision');
    form.append(
      'file',
      new Blob([new Uint8Array(buffer)], { type: mimeType }),
      `${label}.${ext}`
    );

    const res = await this.getFetch()(`${baseUrl}/files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
      redirect: 'error',
    });

    if (!res.ok) {
      const detail = await parseUpstreamErrorDetail(res);
      if (res.status === 429 || res.status >= 500) {
        throw new PipelineTransientError(
          `MiniMax H3 参考图上传临时失败 (${res.status}): ${detail.message}`,
          res.status
        );
      }
      throw new PipelinePermanentError(
        `MiniMax H3 参考图上传被拒绝 (${res.status}): ${detail.message}`,
        res.status
      );
    }

    const uploaded = (await res.json()) as { id?: string };
    const fileId = (uploaded.id ?? '').trim();
    if (!SAFE_REMOTE_ID_RE.test(fileId)) {
      throw new PipelineTransientError(
        'MiniMax H3 文件服务返回了无效的 file_id',
        502
      );
    }
    uploadedAiandVisionFileCache.set(cacheKey, fileId);
    return fileId;
  }

  public async generateShotVideo(
    ctx: MediaGenerationContext,
    keyframeBuffer: Buffer
  ): Promise<GeneratedMediaResult> {
    if (
      ctx.shot.simulateTransientFailures &&
      ctx.shot.simulateTransientFailures > 0
    ) {
      ctx.shot.simulateTransientFailures -= 1;
      throw new PipelineTransientError(
        '模拟上游 MiniMax H3 视频节点 429 临时限流（自动触发指数退避重试）',
        429
      );
    }

    const apiKey = this.getApiKey();
    const baseUrl = resolveSafeAiandBaseUrl(this.transportOverride?.baseUrl);
    const modelId = resolveMiniMaxH3ModelId(this.transportOverride?.modelId);
    // Hard short-drama anti-freeze ceiling: cap single H3 take to <=12s so characters never stall in wax-statue freezes
    const maxSeconds = 12;
    const requestedSeconds = Math.max(
      4,
      Math.min(maxSeconds, Math.round(ctx.shot.durationSec))
    );
    const fetchImpl = this.getFetch();

    const MAX_VISION_BYTES = 30 * 1024 * 1024;
    const keyframeMime = detectRasterMimeTypeFromBuffer(keyframeBuffer);

    let conditioningMode: 'first_frame' | 'references' | 'text' = 'text';
    const requestPayload: Record<string, unknown> = {
      model: modelId,
      seconds: requestedSeconds,
      aspect_ratio: ctx.lockCard.aspectRatio,
    };

    if (
      keyframeMime &&
      keyframeBuffer.length > 0 &&
      keyframeBuffer.length <= MAX_VISION_BYTES
    ) {
      const firstFrameFileId = await this.uploadVisionReferenceIfNeeded(
        keyframeBuffer,
        keyframeMime,
        `shot_${ctx.shot.shotNumber}_first_frame`,
        baseUrl,
        apiKey
      );
      requestPayload.image_reference = [
        {
          file_id: firstFrameFileId,
          role: 'first_frame',
        },
      ];
      conditioningMode = 'first_frame';
    } else {
      const rasterRefs = extractRasterReferenceBlocks(
        ctx.compiled.referenceSlots
      ).slice(0, 9);
      const refFileIds: string[] = [];
      for (const ref of rasterRefs) {
        const refBuf = Buffer.from(ref.data, 'base64');
        const verifiedMime = detectRasterMimeTypeFromBuffer(refBuf);
        if (
          verifiedMime &&
          refBuf.length > 0 &&
          refBuf.length <= MAX_VISION_BYTES
        ) {
          const fid = await this.uploadVisionReferenceIfNeeded(
            refBuf,
            verifiedMime,
            `ref_${ref.assetId}`,
            baseUrl,
            apiKey
          );
          refFileIds.push(fid);
        }
      }
      if (refFileIds.length > 0) {
        requestPayload.references = {
          images: refFileIds.map((file_id) => ({ file_id })),
        };
        conditioningMode = 'references';
      }
    }

    requestPayload.prompt = buildMiniMaxH3VideoPrompt(ctx, conditioningMode);

    const createRes = await fetchImpl(`${baseUrl}/videos`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestPayload),
      redirect: 'error',
    });

    if (!createRes.ok) {
      const detail = await parseUpstreamErrorDetail(createRes);
      if (createRes.status === 429 || createRes.status >= 500) {
        const headerRetrySec = Number(createRes.headers.get('retry-after') ?? '');
        const msgRetryMatch = /try again in\s+(\d+(?:\.\d+)?)\s*s/i.exec(
          detail.message
        );
        const parsedSec =
          Number.isFinite(headerRetrySec) && headerRetrySec > 0
            ? headerRetrySec
            : msgRetryMatch
              ? Number(msgRetryMatch[1])
              : 0;
        const isConcurrentSlotLimit =
          /(in progress|maximum for your plan)/i.test(detail.message);
        const retryAfterMs =
          parsedSec > 0
            ? Math.min(120_000, Math.ceil(parsedSec * 1000) + 1500)
            : isConcurrentSlotLimit
              ? 15_000
              : createRes.status === 429
                ? 4_000
                : undefined;
        throw new PipelineTransientError(
          `MiniMax H3 视频任务提交繁忙 (${createRes.status}): ${detail.message}`,
          createRes.status,
          retryAfterMs
        );
      }
      const agreementHint =
        detail.code === 'agreement_required'
          ? '（请先使用对应账号登录 aiand.com 控制台同意 Video Service Terms）'
          : '';
      throw new PipelinePermanentError(
        `MiniMax H3 视频任务被拒绝 (${createRes.status}): ${detail.message}${agreementHint}`,
        createRes.status
      );
    }

    let job = (await createRes.json()) as AiandVideoJobResponse;
    const jobId = (job.id ?? '').trim();
    if (!SAFE_REMOTE_ID_RE.test(jobId)) {
      throw new PipelineTransientError(
        'MiniMax H3 返回了无效的视频任务 ID',
        502
      );
    }

    const pollIntervalMs = Math.max(
      5,
      this.transportOverride?.pollIntervalMs ?? 3000
    );
    const maxPollDurationMs = Math.max(
      50,
      this.transportOverride?.maxPollDurationMs ?? 480_000
    );
    const deadline = Date.now() + maxPollDurationMs;

    while (job.status !== 'completed') {
      if (job.status === 'failed') {
        const errCode = job.error?.code ?? 'failed';
        const errMsg = job.error?.message ?? '上游渲染失败';
        if (errCode.includes('unavailable')) {
          throw new PipelineTransientError(
            `MiniMax H3 服务暂时不可用 (${errCode}): ${errMsg}`,
            503
          );
        }
        throw new PipelinePermanentError(
          `MiniMax H3 视频渲染失败 (${errCode}): ${errMsg}`,
          400
        );
      }
      if (job.status === 'canceled') {
        throw new PipelinePermanentError(
          `MiniMax H3 视频任务已取消 (${jobId})`,
          400
        );
      }
      if (Date.now() >= deadline) {
        throw new PipelineTransientError(
          `MiniMax H3 视频渲染等待超时 (${jobId}, 当前状态: ${job.status})`,
          504
        );
      }

      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      const pollRes = await fetchImpl(
        `${baseUrl}/videos/${encodeURIComponent(jobId)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
          redirect: 'error',
        }
      );
      if (!pollRes.ok) {
        const detail = await parseUpstreamErrorDetail(pollRes);
        if (pollRes.status === 429 || pollRes.status >= 500) {
          throw new PipelineTransientError(
            `MiniMax H3 状态轮询临时异常 (${pollRes.status}): ${detail.message}`,
            pollRes.status
          );
        }
        throw new PipelinePermanentError(
          `MiniMax H3 状态查询失败 (${pollRes.status}): ${detail.message}`,
          pollRes.status
        );
      }
      job = (await pollRes.json()) as AiandVideoJobResponse;
    }

    const contentUrl = `${baseUrl}/videos/${encodeURIComponent(jobId)}/content`;
    let downloadRes = await fetchImpl(contentUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      redirect: 'manual',
    });

    if ([301, 302, 303, 307, 308].includes(downloadRes.status)) {
      const location = downloadRes.headers.get('location');
      if (!location) {
        throw new PipelineTransientError(
          'MiniMax H3 视频下载重定向缺少 Location 头',
          502
        );
      }
      const redirectUrl = new URL(location, contentUrl);
      if (
        redirectUrl.protocol !== 'https:' ||
        isPrivateOrLocalHostname(redirectUrl.hostname)
      ) {
        throw new PipelinePermanentError(
          `拒绝不安全的视频下载重定向目标: ${redirectUrl.origin}`,
          400
        );
      }
      const sameOrigin = redirectUrl.origin === new URL(baseUrl).origin;
      downloadRes = await fetchImpl(redirectUrl.toString(), {
        method: 'GET',
        headers: sameOrigin ? { Authorization: `Bearer ${apiKey}` } : {},
        redirect: 'error',
      });
    }

    if (!downloadRes.ok) {
      throw new PipelineTransientError(
        `下载 MiniMax H3 成片失败 (HTTP ${downloadRes.status})`,
        downloadRes.status
      );
    }

    const videoBuffer = Buffer.from(await downloadRes.arrayBuffer());
    if (videoBuffer.length === 0) {
      throw new PipelineTransientError('MiniMax H3 下载的视频字节流为空', 502);
    }

    const fallbackPerSec = modelId.endsWith('-fast') ? 0.0125 : 0.055;
    const parsedJobCost =
      job.currency === 'usd' &&
      job.cost !== null &&
      job.cost !== undefined &&
      Number.isFinite(Number(job.cost))
        ? Number(job.cost)
        : Number((requestedSeconds * fallbackPerSec).toFixed(4));

    const modeLabel =
      conditioningMode === 'first_frame'
        ? '首帧锁脸图生视频'
        : conditioningMode === 'references'
          ? '参考图锁脸生视频'
          : 'H3 文本直出生视频';

    return {
      buffer: videoBuffer,
      mimeType: 'video/mp4',
      extension: 'mp4',
      estimatedCostUsd: parsedJobCost,
      summary: `MiniMax H3 (${modelId} · ${requestedSeconds}s · ${modeLabel}) 云端生成完成`,
    };
  }

  public async generateDialogueAudio(
    ctx: MediaGenerationContext
  ): Promise<GeneratedMediaResult> {
    const delivery = ctx.shot.deliveryMode ?? 'spoken';
    // MiniMax H3 natively synthesizes lip-synced spoken dialogue (<d>[Chinese] ...</d>) + ambient rain/foley.
    // Only synthesize an external TTS voiceover track for inner_monologue / offscreen VO shots where mouths stay closed.
    if (
      (delivery === 'inner_monologue' || delivery === 'offscreen') &&
      process.env.GEMINI_API_KEY
    ) {
      return this.geminiHelper.generateDialogueAudio(ctx);
    }
    const localWav = await this.offlineFallback.generateDialogueAudio(ctx);
    return {
      ...localWav,
      estimatedCostUsd: 0,
      summary: 'MiniMax H3 原生唇形同步人声与环境音轨（母带直通保留原声）',
    };
  }
}

export function resolvePipelineProvider(
  providerId: AdapterProviderId
): MediaPipelineProvider {
  if (providerId === 'gemini-hybrid') return new GeminiHybridProvider();
  if (providerId === 'minimax-h3') return new MiniMaxH3Provider();
  if (providerId === 'custom-http') return new CustomHttpWorkflowProvider();
  return new OfflineSimulatorProvider();
}
