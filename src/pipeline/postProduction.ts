import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import {
  readArchiveEntryBuffer,
  scanAllSkillPacks,
} from '../utils/archiveParser';
import {
  buildTitleCardSvg,
  parseEbur128Stderr,
  populateTitleCardHtml,
} from './postProductionShared';
import type {
  AssetLockCard,
  EpisodeSynthesisResult,
  LoudnessTelemetry,
  PostProductionConfig,
} from './types';

export {
  buildHouqiPlanObject,
  buildTitleCardSvg,
  convertSrtToWebVtt,
  createDefaultPostProductionConfig,
  deriveTitleCardDefaultsFromEpisodeTitle,
  escapeXmlHtml,
  formatSrtTimecode,
  parseEbur128Stderr,
  populateTitleCardHtml,
  sanitizePostProductionConfig,
  shiftSrtTimestamps,
} from './postProductionShared';

const execFileAsync = promisify(execFile);

export interface HouqiSkillPackAssets {
  warmLutCubeBuffer: Buffer;
  houqiRenderPy: string;
  loudnessReportPy: string;
  titleCardHtmlTemplate: string;
}

const cachedPackAssetsByRoot = new Map<string, HouqiSkillPackAssets>();

const FALLBACK_IDENTITY_CUBE = [
  'TITLE "Fallback Warm Short-Drama 3D LUT"',
  'LUT_3D_SIZE 2',
  'DOMAIN_MIN 0.0 0.0 0.0',
  'DOMAIN_MAX 1.0 1.0 1.0',
  '0.020000 0.015000 0.012000',
  '1.000000 0.025000 0.015000',
  '0.020000 0.985000 0.015000',
  '1.000000 0.990000 0.020000',
  '0.015000 0.015000 0.950000',
  '1.000000 0.025000 0.955000',
  '0.020000 0.985000 0.955000',
  '1.000000 0.985000 0.960000',
  '',
].join('\n');

const FALLBACK_TITLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>片名卡模板</title>
<style>
html,body{margin:0;height:100%;background:#000}
.wrap{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.series{font-family:"Songti SC","STSong","SimSun","Noto Serif CJK SC",serif;font-weight:300;font-size:2.6vw;letter-spacing:.38em;margin-right:-.38em;color:rgba(238,229,214,.66)}
.title{font-family:"Songti SC","STSong","SimSun","Noto Serif CJK SC",serif;font-weight:600;font-size:8.6vw;letter-spacing:.14em;margin-right:-.14em;color:#F3ECE1;margin-top:3vw;line-height:1.1}
.ep{display:flex;align-items:center;gap:2.4vw;margin-top:3.2vw;font-family:"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;font-weight:300;font-size:2.3vw;letter-spacing:.5em;color:rgba(238,229,214,.58)}
.ep span{margin-right:-.5em}
.ep i{display:block;width:5.8vw;height:1px;background:rgba(238,229,214,.38)}
[contenteditable]{outline:none}
</style>
</head>
<body>
<div class="wrap">
  <div class="series" contenteditable>系列名</div>
  <div class="title" contenteditable>这一集的片名</div>
  <div class="ep"><i></i><span contenteditable>第一集</span><i></i></div>
</div>
</body>
</html>`;

export function loadHouqiSkillPackAssets(rootDir: string): HouqiSkillPackAssets {
  const resolvedRoot = path.resolve(rootDir);
  const cached = cachedPackAssetsByRoot.get(resolvedRoot);
  if (cached) {
    return cached;
  }

  let warmLutCubeBuffer: Buffer = Buffer.from(FALLBACK_IDENTITY_CUBE, 'utf8');
  let houqiRenderPy = '# houqi_render.py unavailable in current directory\n';
  let loudnessReportPy = '# loudness_report.py unavailable in current directory\n';
  let titleCardHtmlTemplate = FALLBACK_TITLE_HTML;

  try {
    const packs = scanAllSkillPacks(resolvedRoot);
    const houqiPack = packs.find(
      (p) =>
        p.archiveName === 'AI短剧后期剪辑技能包.zip' ||
        p.archiveName.includes('后期剪辑')
    );
    if (houqiPack) {
      const lutEntry = houqiPack.entries.find(
        (e) => e.displayName === 'duanju_warm_80.cube'
      );
      if (lutEntry) {
        const buf = readArchiveEntryBuffer(resolvedRoot, lutEntry.id);
        if (buf && buf.buffer.length > 64) {
          warmLutCubeBuffer = buf.buffer;
        }
      }

      const renderEntry = houqiPack.entries.find(
        (e) => e.displayName === 'houqi_render.py'
      );
      if (renderEntry) {
        const buf = readArchiveEntryBuffer(resolvedRoot, renderEntry.id);
        if (buf) houqiRenderPy = buf.buffer.toString('utf8');
      }

      const loudEntry = houqiPack.entries.find(
        (e) => e.displayName === 'loudness_report.py'
      );
      if (loudEntry) {
        const buf = readArchiveEntryBuffer(resolvedRoot, loudEntry.id);
        if (buf) loudnessReportPy = buf.buffer.toString('utf8');
      }

      const htmlEntry = houqiPack.entries.find(
        (e) => e.displayName === '片名卡模板.html'
      );
      if (htmlEntry) {
        const buf = readArchiveEntryBuffer(resolvedRoot, htmlEntry.id);
        if (buf) titleCardHtmlTemplate = buf.buffer.toString('utf8');
      }
    }
  } catch {
    // Fallback assets remain active in isolated test sandboxes
  }

  const assets: HouqiSkillPackAssets = {
    warmLutCubeBuffer,
    houqiRenderPy,
    loudnessReportPy,
    titleCardHtmlTemplate,
  };
  cachedPackAssetsByRoot.set(resolvedRoot, assets);
  return assets;
}

export interface MasterSegmentInput {
  shotNumber: number;
  videoFile: string;
  audioFile: string | null;
  trimStartSec?: number;
  plannedVideoSec: number;
  effectiveDurationSec: number;
  extendedByTts: boolean;
}

function sha256Short16(data: string): string {
  return crypto.createHash('sha256').update(data).digest('hex').slice(0, 20);
}

async function probeVideoStreamMeta(filePath: string): Promise<{
  width: number | null;
  height: number | null;
  hasAudio: boolean;
}> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,width,height',
      '-of',
      'json',
      filePath,
    ]);
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
      }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const hasAudio = streams.some((s) => s.codec_type === 'audio');
    return {
      width:
        typeof vStream?.width === 'number' && vStream.width > 0
          ? vStream.width
          : null,
      height:
        typeof vStream?.height === 'number' && vStream.height > 0
          ? vStream.height
          : null,
      hasAudio,
    };
  } catch {
    return { width: null, height: null, hasAudio: false };
  }
}

export async function extractPosterPngFromVideoMp4(
  videoFilePath: string,
  runtimeDir: string,
  seekSec = 0.6
): Promise<Buffer | null> {
  if (!fs.existsSync(videoFilePath)) return null;
  const tmpPng = path.join(
    path.resolve(runtimeDir),
    `poster_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`
  );
  try {
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-ss',
      String(Math.max(0, seekSec)),
      '-i',
      videoFilePath,
      '-frames:v',
      '1',
      tmpPng,
    ]);
    if (fs.existsSync(tmpPng)) {
      const buf = fs.readFileSync(tmpPng);
      if (buf.length > 0) return buf;
    }
    return null;
  } catch {
    return null;
  } finally {
    try {
      if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function pruneIsolatedLeadingFoleyBursts(
  bursts: Array<{ start: number; end: number }>
): Array<{ start: number; end: number }> {
  const out = [...bursts];
  while (
    out.length >= 2 &&
    out[0].end - out[0].start < 0.24 &&
    out[1].start - out[0].end >= 1.6
  ) {
    out.shift();
  }
  return out;
}

export async function detectSpeechWindowSec(
  videoFilePath: string,
  clipDurationSec: number,
  expectedTextLength = 12,
  trimStartSec = 0
): Promise<{ startOffsetSec: number; endOffsetSec: number }> {
  const safeDur = Math.max(1, Number(clipDurationSec) || 6);
  const safeTrimStart = Math.max(0, Number(trimStartSec) || 0);
  const estSpeechLen = Math.min(
    safeDur - 0.2,
    Math.max(1.2, Number((expectedTextLength * 0.23 + 0.5).toFixed(2)))
  );
  const fallback = {
    startOffsetSec: Number(Math.min(0.25, safeDur * 0.15).toFixed(3)),
    endOffsetSec: Number(
      Math.min(safeDur - 0.1, Math.min(0.25, safeDur * 0.15) + estSpeechLen).toFixed(3)
    ),
  };
  if (!fs.existsSync(videoFilePath)) return fallback;

  try {
    let stderrText = '';
    try {
      const seekArgs =
        safeTrimStart > 0.02
          ? ['-ss', String(safeTrimStart), '-t', String(safeDur)]
          : ['-t', String(safeDur)];
      const { stderr } = await execFileAsync('ffmpeg', [
        '-nostats',
        ...seekArgs,
        '-i',
        videoFilePath,
        '-vn',
        '-af',
        'highpass=f=140,lowpass=f=3600,silencedetect=noise=-38dB:d=0.24',
        '-f',
        'null',
        '-',
      ]);
      stderrText = stderr;
    } catch (e) {
      stderrText =
        e && typeof e === 'object' && 'stderr' in e
          ? String((e as { stderr?: unknown }).stderr ?? '')
          : '';
    }
    if (!stderrText) return fallback;

    const silences: Array<{ start: number; end: number }> = [];
    let pendingStart: number | null = null;
    for (const line of stderrText.split('\n')) {
      const ms = /silence_start:\s*([0-9.]+)/.exec(line);
      if (ms) {
        pendingStart = Number(ms[1]);
        continue;
      }
      const me = /silence_end:\s*([0-9.]+)/.exec(line);
      if (me) {
        const endVal = Number(me[1]);
        silences.push({
          start:
            pendingStart !== null && Number.isFinite(pendingStart)
              ? pendingStart
              : 0,
          end: Number.isFinite(endVal) ? endVal : safeDur,
        });
        pendingStart = null;
      }
    }
    if (pendingStart !== null && Number.isFinite(pendingStart)) {
      silences.push({ start: pendingStart, end: safeDur });
    }

    const rawActive: Array<{ start: number; end: number }> = [];
    let cursor = 0;
    for (const sil of silences) {
      const s = Math.max(0, Math.min(safeDur, sil.start));
      const e = Math.max(s, Math.min(safeDur, sil.end));
      if (s - cursor >= 0.22) {
        rawActive.push({ start: cursor, end: s });
      }
      cursor = Math.max(cursor, e);
    }
    if (safeDur - cursor >= 0.22) {
      rawActive.push({ start: cursor, end: safeDur });
    }
    const active = pruneIsolatedLeadingFoleyBursts(rawActive);
    if (active.length === 0) return fallback;

    const firstStart = Math.max(0.08, Number(active[0].start.toFixed(3)));
    const lastEnd = Math.min(
      safeDur - 0.08,
      Number(
        Math.max(firstStart + 0.85, active[active.length - 1].end + 0.16).toFixed(3)
      )
    );
    return {
      startOffsetSec: firstStart,
      endOffsetSec: Math.max(Number((firstStart + 0.75).toFixed(3)), lastEnd),
    };
  } catch {
    return fallback;
  }
}

/**
 * Inspects a rendered MP4 clip with FFmpeg `scdet` (internal jump-cut detector) +
 * `freezedetect` + `silencedetect` (-30dB vocal bursts) to eliminate mid-shot jump cuts,
 * 3-4s silent wax-statue staring before speech, and truncated trailing syllables at $0 cost.
 */
export async function detectSmartClipTrimWindow(
  videoFilePath: string,
  fallbackDurationSec: number,
  hasDialogue: boolean
): Promise<{
  rawDurationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  trimmedDurationSec: number;
  reason: string;
}> {
  let rawDur = Math.max(1.5, Number(fallbackDurationSec) || 6);
  if (fs.existsSync(videoFilePath)) {
    try {
      const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        videoFilePath,
      ]);
      const probed = Number(stdout.trim());
      if (Number.isFinite(probed) && probed >= 1.2) {
        rawDur = Number(probed.toFixed(2));
      }
    } catch {
      // keep fallbackDurationSec
    }
  } else {
    return {
      rawDurationSec: rawDur,
      trimStartSec: 0,
      trimEndSec: rawDur,
      trimmedDurationSec: rawDur,
      reason: '未找到本地视频文件，保持原片完整时长',
    };
  }

  let stderrText = '';
  try {
    const { stderr } = await execFileAsync('ffmpeg', [
      '-nostats',
      '-i',
      videoFilePath,
      '-vf',
      'scdet=threshold=8.5,freezedetect=n=-50dB:d=0.9',
      '-af',
      'highpass=f=140,lowpass=f=3600,silencedetect=noise=-38dB:d=0.24',
      '-f',
      'null',
      '-',
    ]);
    stderrText = stderr;
  } catch (e) {
    stderrText =
      e && typeof e === 'object' && 'stderr' in e
        ? String((e as { stderr?: unknown }).stderr ?? '')
        : '';
  }

  const sceneCutsRaw: number[] = [];
  const freezeStarts: number[] = [];
  const silenceIntervals: Array<{ start: number; end: number }> = [];
  let pendingSilStart: number | null = null;

  for (const line of stderrText.split('\n')) {
    const mc = /lavfi\.scd\.time:\s*([0-9.]+)/.exec(line);
    if (mc) {
      const t = Number(mc[1]);
      if (Number.isFinite(t) && t >= 0.35 && t <= rawDur - 0.35) {
        if (
          sceneCutsRaw.length === 0 ||
          Math.abs(t - sceneCutsRaw[sceneCutsRaw.length - 1]) >= 0.35
        ) {
          sceneCutsRaw.push(t);
        }
      }
    }
    const mf = /lavfi\.freezedetect\.freeze_start:\s*([0-9.]+)/.exec(line);
    if (mf) {
      const v = Number(mf[1]);
      if (Number.isFinite(v)) freezeStarts.push(v);
    }
    const ms = /silence_start:\s*([0-9.]+)/.exec(line);
    if (ms) {
      pendingSilStart = Number(ms[1]);
      continue;
    }
    const me = /silence_end:\s*([0-9.]+)/.exec(line);
    if (me) {
      const endVal = Number(me[1]);
      silenceIntervals.push({
        start:
          pendingSilStart !== null && Number.isFinite(pendingSilStart)
            ? pendingSilStart
            : 0,
        end: Number.isFinite(endVal) ? endVal : rawDur,
      });
      pendingSilStart = null;
    }
  }
  if (pendingSilStart !== null && Number.isFinite(pendingSilStart)) {
    silenceIntervals.push({ start: pendingSilStart, end: rawDur });
  }

  // Invert silenceIntervals into active vocal bursts (>= 0.22s)
  const allBursts: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const sil of silenceIntervals) {
    const s = Math.max(0, Math.min(rawDur, sil.start));
    const e = Math.max(s, Math.min(rawDur, sil.end));
    if (s - cursor >= 0.22) {
      allBursts.push({ start: cursor, end: s });
    }
    cursor = Math.max(cursor, e);
  }
  if (rawDur - cursor >= 0.22) {
    allBursts.push({ start: cursor, end: rawDur });
  }

  // Partition [0, rawDur] into unbroken single-camera sub-takes separated by sceneCutsRaw
  const cutPoints = [0, ...sceneCutsRaw, rawDur];
  const rawSubTakes: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < cutPoints.length - 1; i += 1) {
    const segStart = i === 0 ? 0 : Number((cutPoints[i] + 0.08).toFixed(2));
    const segEnd =
      i === cutPoints.length - 2
        ? rawDur
        : Number((cutPoints[i + 1] - 0.08).toFixed(2));
    if (segEnd - segStart >= 1.25) {
      rawSubTakes.push({ start: segStart, end: segEnd });
    }
  }
  const subTakes =
    rawSubTakes.length > 0 ? rawSubTakes : [{ start: 0, end: rawDur }];

  const reasons: string[] = [];
  let chosenSeg = subTakes[0];

  if (hasDialogue) {
    // Choose the unbroken sub-take containing the highest active vocal burst duration
    let bestVocalScore = -1;
    for (const seg of subTakes) {
      let vocalSum = 0;
      for (const b of allBursts) {
        const ovStart = Math.max(seg.start, b.start);
        const ovEnd = Math.min(seg.end, b.end);
        if (ovEnd - ovStart >= 0.18) {
          vocalSum += ovEnd - ovStart;
        }
      }
      const score = vocalSum + (seg.end - seg.start) * 0.01;
      if (score > bestVocalScore) {
        bestVocalScore = score;
        chosenSeg = seg;
      }
    }
  } else {
    // For silent action shots, choose the longest unbroken sub-take
    for (const seg of subTakes) {
      if (seg.end - seg.start > chosenSeg.end - chosenSeg.start) {
        chosenSeg = seg;
      }
    }
  }

  if (sceneCutsRaw.length > 0 && (chosenSeg.start > 0 || chosenSeg.end < rawDur)) {
    reasons.push(
      `检测到片内跳切点 (${sceneCutsRaw.map((t) => `${t.toFixed(2)}s`).join('/')})，已锁定连续单镜区间 ${chosenSeg.start.toFixed(2)}s..${chosenSeg.end.toFixed(2)}s`
    );
  }

  let nextIn = chosenSeg.start;
  let nextOut = chosenSeg.end;

  if (hasDialogue) {
    const segBurstsRaw = allBursts
      .map((b) => ({
        start: Math.max(chosenSeg.start, b.start),
        end: Math.min(chosenSeg.end, b.end),
      }))
      .filter((b) => b.end - b.start >= 0.2);
    const segBursts = pruneIsolatedLeadingFoleyBursts(segBurstsRaw);

    if (segBursts.length > 0) {
      const speechStart = segBursts[0].start;
      const speechEnd = segBursts[segBursts.length - 1].end;
      const minSpokenClipSec = Math.min(
        chosenSeg.end - chosenSeg.start,
        2.75
      );

      const candidateOut = Number(
        Math.min(
          chosenSeg.end,
          Math.max(chosenSeg.start + minSpokenClipSec, speechEnd + 0.48)
        ).toFixed(2)
      );
      if (chosenSeg.end - candidateOut >= 0.4) {
        nextOut = candidateOut;
        reasons.push(`台词于 ${speechEnd.toFixed(2)}s 结束，收紧尾段静音`);
      } else {
        nextOut = chosenSeg.end;
      }

      const maxAllowedIn = Number(
        Math.max(chosenSeg.start, nextOut - minSpokenClipSec).toFixed(2)
      );
      const candidateIn = Number(
        Math.min(
          maxAllowedIn,
          Math.max(chosenSeg.start, speechStart - 0.55)
        ).toFixed(2)
      );
      if (candidateIn - chosenSeg.start >= 0.42) {
        nextIn = candidateIn;
        reasons.push(
          `裁去开口前 ${(nextIn - chosenSeg.start).toFixed(2)}s 静音等待并保留反应呼吸`
        );
      }

      if (nextOut > fallbackDurationSec + 0.05) {
        reasons.push(
          `保留原片完整尾音至 ${nextOut.toFixed(2)}s 防止吞字`
        );
      }
    }
  } else {
    const tailFreeze = freezeStarts.find(
      (fsSec) => fsSec >= nextIn + 1.8 && nextOut - fsSec >= 0.9
    );
    if (tailFreeze !== undefined) {
      const candidateOut = Number(
        Math.min(nextOut, tailFreeze + 0.4).toFixed(2)
      );
      if (nextOut - candidateOut >= 0.45) {
        nextOut = candidateOut;
        reasons.push(`检测到 ${tailFreeze.toFixed(1)}s 起画面静帧，已自动切尾`);
      }
    }
  }

  // Hard short-drama rhythmic ceiling (<= 10.0s)
  if (nextOut - nextIn > 10.5) {
    nextOut = Number((nextIn + 10.0).toFixed(2));
    reasons.push('已将超长单镜收敛至 10.0s 紧凑短剧节奏');
  }

  const trimmedDurationSec = Number(Math.max(1.2, nextOut - nextIn).toFixed(2));
  return {
    rawDurationSec: rawDur,
    trimStartSec: nextIn,
    trimEndSec: Number((nextIn + trimmedDurationSec).toFixed(2)),
    trimmedDurationSec,
    reason:
      reasons.length > 0
        ? reasons.join('；')
        : '经跳切、静帧与人声波形检测，本镜节奏紧凑无废帧',
  };
}

export async function renderMasterEpisodeWithFfmpeg(params: {
  rootDir: string;
  runtimeDir: string;
  mediaCacheDir: string;
  aspectRatio: '9:16' | '16:9';
  postConfig: PostProductionConfig;
  segments: MasterSegmentInput[];
  shiftedSrtContent: string;
}): Promise<{
  finalFileName: string | null;
  loudnessReport: LoudnessTelemetry;
  perShotMuxedFiles: string[];
}> {
  const {
    aspectRatio,
    postConfig,
    segments,
    shiftedSrtContent,
  } = params;
  const rootDir = path.resolve(params.rootDir);
  const runtimeDir = path.resolve(params.runtimeDir);
  const mediaCacheDir = path.resolve(params.mediaCacheDir);

  const probedMetas = await Promise.all(
    segments.map((s) => probeVideoStreamMeta(s.videoFile))
  );
  const firstValidDim = probedMetas.find(
    (m) => Boolean(m.width && m.height)
  );
  const width =
    firstValidDim?.width ?? (aspectRatio === '9:16' ? 540 : 960);
  const height =
    firstValidDim?.height ?? (aspectRatio === '9:16' ? 960 : 540);
  const anyEmbeddedAudio = probedMetas.some((m) => m.hasAudio);
  const packAssets = loadHouqiSkillPackAssets(rootDir);

  // Ensure deterministic per-shot muxed MP4s exist in mediaCacheDir (reused by both master render & Jianying ZIP export!)
  const perShotMuxedFiles: string[] = [];
  const muxWorkDir = path.join(
    runtimeDir,
    `master_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  );
  fs.mkdirSync(muxWorkDir, { recursive: true });

  const defaultLoudness: LoudnessTelemetry = {
    integratedLufs: null,
    truePeakDb: null,
    targetLufs: postConfig.targetLufs,
    limiterCeilingDb: -1.0,
    withinSpec: true,
  };

  try {
    const anyExtended = segments.some((s) => s.extendedByTts);
    const anyTrimStart = segments.some((s) => (s.trimStartSec ?? 0) > 0.03);
    const forceUniformReencode = anyExtended || anyTrimStart;

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const segHasEmbeddedAudio = probedMetas[i]?.hasAudio ?? false;
      const trimStart = Math.max(0, Number(seg.trimStartSec) || 0);
      const shotHash = sha256Short16(
        JSON.stringify({
          v: path.basename(seg.videoFile),
          a: seg.audioFile
            ? path.basename(seg.audioFile)
            : segHasEmbeddedAudio
              ? 'embedded_0a'
              : null,
          ts: trimStart,
          p: seg.plannedVideoSec,
          e: seg.effectiveDurationSec,
          ext: forceUniformReencode,
          w: width,
          h: height,
        })
      );
      const shotMuxName = `shotmux_${String(seg.shotNumber).padStart(2, '0')}_${shotHash}.mp4`;
      const shotMuxPath = path.join(mediaCacheDir, shotMuxName);

      if (!fs.existsSync(shotMuxPath)) {
        const padSec = Math.max(
          0,
          Number((seg.effectiveDurationSec - seg.plannedVideoSec + 0.25).toFixed(3))
        );
        const fadeOutSt = Math.max(
          0,
          Number((seg.effectiveDurationSec - 0.03).toFixed(3))
        );
        const seekInputFlags =
          trimStart > 0.03 ? ['-ss', String(trimStart)] : [];

        if (!forceUniformReencode) {
          // Fast lossless video stream-copy when all shots start at 0s and fit within planned video duration
          if (seg.audioFile && fs.existsSync(seg.audioFile)) {
            await execFileAsync('ffmpeg', [
              '-v',
              'error',
              '-y',
              '-i',
              seg.videoFile,
              '-i',
              seg.audioFile,
              '-filter_complex',
              `[1:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.02,apad,atrim=0:${seg.effectiveDurationSec},afade=t=out:st=${fadeOutSt}:d=0.03[aout]`,
              '-map',
              '0:v:0',
              '-map',
              '[aout]',
              '-c:v',
              'copy',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-t',
              String(seg.effectiveDurationSec),
              shotMuxPath,
            ]);
          } else if (segHasEmbeddedAudio) {
            await execFileAsync('ffmpeg', [
              '-v',
              'error',
              '-y',
              '-i',
              seg.videoFile,
              '-filter_complex',
              `[0:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.02,apad,atrim=0:${seg.effectiveDurationSec},afade=t=out:st=${fadeOutSt}:d=0.03[aout]`,
              '-map',
              '0:v:0',
              '-map',
              '[aout]',
              '-c:v',
              'copy',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-t',
              String(seg.effectiveDurationSec),
              shotMuxPath,
            ]);
          } else {
            await execFileAsync('ffmpeg', [
              '-v',
              'error',
              '-y',
              '-i',
              seg.videoFile,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=r=48000:cl=stereo',
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:v',
              'copy',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-t',
              String(seg.effectiveDurationSec),
              shotMuxPath,
            ]);
          }
        } else {
          const baseScale = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=24,format=yuv420p`;
          const vf =
            padSec > 0
              ? `[0:v]${baseScale},tpad=stop_mode=clone:stop_duration=${padSec}[vout]`
              : `[0:v]${baseScale}[vout]`;

          if (seg.audioFile && fs.existsSync(seg.audioFile)) {
            await execFileAsync('ffmpeg', [
              '-v',
              'error',
              '-y',
              ...seekInputFlags,
              '-i',
              seg.videoFile,
              '-i',
              seg.audioFile,
              '-filter_complex',
              `${vf};[1:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.02,apad,atrim=0:${seg.effectiveDurationSec},afade=t=out:st=${fadeOutSt}:d=0.03[aout]`,
              '-map',
              '[vout]',
              '-map',
              '[aout]',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-crf',
              '22',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-t',
              String(seg.effectiveDurationSec),
              shotMuxPath,
            ]);
          } else if (segHasEmbeddedAudio) {
            await execFileAsync('ffmpeg', [
              '-v',
              'error',
              '-y',
              ...seekInputFlags,
              '-i',
              seg.videoFile,
              '-filter_complex',
              `${vf};[0:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:st=0:d=0.02,apad,atrim=0:${seg.effectiveDurationSec},afade=t=out:st=${fadeOutSt}:d=0.03[aout]`,
              '-map',
              '[vout]',
              '-map',
              '[aout]',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-crf',
              '22',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-t',
              String(seg.effectiveDurationSec),
              shotMuxPath,
            ]);
          } else {
            await execFileAsync('ffmpeg', [
              '-v',
              'error',
              '-y',
              ...seekInputFlags,
              '-i',
              seg.videoFile,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=r=48000:cl=stereo',
              '-filter_complex',
              `${vf};[1:a]atrim=0:${seg.effectiveDurationSec}[aout]`,
              '-map',
              '[vout]',
              '-map',
              '[aout]',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-crf',
              '22',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-t',
              String(seg.effectiveDurationSec),
              shotMuxPath,
            ]);
          }
        }
      }

      perShotMuxedFiles.push(shotMuxPath);
    }

    const masterHash = sha256Short16(
      JSON.stringify({
        v: 'main40_faststart_noto_v3',
        shots: perShotMuxedFiles.map((f) => path.basename(f)),
        postConfig,
        srt: postConfig.subtitleMode === 'burned' ? shiftedSrtContent : '',
      })
    );
    const finalFileName = `episode_${masterHash}.mp4`;
    const finalPath = path.join(mediaCacheDir, finalFileName);
    const sidecarLoudnessPath = path.join(
      mediaCacheDir,
      `episode_${masterHash}.loudness.json`
    );

    if (fs.existsSync(finalPath)) {
      let cachedLoudness = defaultLoudness;
      if (fs.existsSync(sidecarLoudnessPath)) {
        try {
          cachedLoudness = JSON.parse(
            fs.readFileSync(sidecarLoudnessPath, 'utf8')
          ) as LoudnessTelemetry;
        } catch {
          // Ignore malformed sidecar
        }
      }
      return {
        finalFileName,
        loudnessReport: cachedLoudness,
        perShotMuxedFiles,
      };
    }

    // 1. Concatenate uniform per-shot clips into raw story stream
    const storyConcatTxt = path.join(muxWorkDir, 'story_concat.txt');
    fs.writeFileSync(
      storyConcatTxt,
      perShotMuxedFiles
        .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
        .join('\n'),
      'utf8'
    );
    const storyRawMp4 = path.join(muxWorkDir, 'story_raw.mp4');
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      storyConcatTxt,
      '-c',
      'copy',
      storyRawMp4,
    ]);

    // 2. Unified single-pass H.264 Main@L4.0 + EBU R128 -16 LUFS + optional Black Title Card + optional burned subtitles
    // Encoding title card and story in a single continuous libx264 pass guarantees ONE uniform avcC SPS/PPS header
    // and monotonic PTS/DTS across all hardware decoders (Safari / macOS VideoToolbox / Windows / iOS / Chrome).
    const storyTotalSec = segments.reduce(
      (sum, s) => sum + s.effectiveDurationSec,
      0
    );
    const hasSpokenAudio =
      anyEmbeddedAudio ||
      segments.some((s) => Boolean(s.audioFile && fs.existsSync(s.audioFile)));

    const storyVf: string[] = [
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
      'setsar=1',
    ];
    if (postConfig.enableSharpenAndGrain) {
      storyVf.push('unsharp=5:5:0.35:5:5:0');
    }
    if (postConfig.lutPreset === 'duanju_warm_80') {
      fs.writeFileSync(
        path.join(muxWorkDir, 'grade.cube'),
        packAssets.warmLutCubeBuffer
      );
      storyVf.push('lut3d=file=grade.cube:interp=trilinear');
    }
    if (postConfig.enableSharpenAndGrain) {
      storyVf.push('noise=c0s=3:c0f=t');
    }
    if (postConfig.enableFadeInOut && storyTotalSec >= 1.2) {
      const fi = Number(Math.min(1.2, storyTotalSec * 0.25).toFixed(3));
      const fo = Number(Math.min(1.5, storyTotalSec * 0.25).toFixed(3));
      const foStart = Math.max(0, Number((storyTotalSec - fo).toFixed(3)));
      storyVf.push(`fade=t=in:st=0:d=${fi}`);
      storyVf.push(`fade=t=out:st=${foStart}:d=${fo}`);
    }
    storyVf.push('fps=24', 'format=yuv420p');

    const storyAf = hasSpokenAudio
      ? `loudnorm=I=${postConfig.targetLufs}:TP=-1.5:LRA=11,alimiter=limit=0.794:attack=5:release=50:level=disabled,aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo`
      : 'aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo';

    const wantBurnedSubtitles =
      postConfig.subtitleMode === 'burned' &&
      shiftedSrtContent.trim().length > 0;
    if (wantBurnedSubtitles) {
      fs.writeFileSync(
        path.join(muxWorkDir, 'burn.srt'),
        shiftedSrtContent,
        'utf8'
      );
    }
    const fontSize = aspectRatio === '9:16' ? 13 : 16;
    const bundledFontsDir = path.join(rootDir, 'assets', 'fonts');
    const fontsDirOpt = fs.existsSync(bundledFontsDir)
      ? `:fontsdir=${bundledFontsDir.replace(/:/g, '\\:').replace(/'/g, "\\'")}`
      : '';
    const burnSubFilter = wantBurnedSubtitles
      ? `,subtitles=burn.srt${fontsDirOpt}:force_style='FontName=Noto Sans SC,FontSize=${fontSize},PrimaryColour=&H00E1ECF3,OutlineColour=&H00000000,BorderStyle=1,Outline=1.4,Shadow=0,MarginV=34'`
      : '';

    const commonEncodeFlags = [
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-profile:v',
      'main',
      '-level',
      '4.0',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '24',
      '-maxrate',
      '1400k',
      '-bufsize',
      '2800k',
      '-r',
      '24',
      '-g',
      '48',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
    ];

    if (postConfig.titleCard.enabled) {
      const tSec = postConfig.titleCard.durationSec;
      const tFade = Number(Math.min(0.6, tSec * 0.3).toFixed(3));
      const tFadeOutSt = Math.max(0, Number((tSec - tFade).toFixed(3)));
      const titleSvg = buildTitleCardSvg(postConfig.titleCard, width, height);
      fs.writeFileSync(path.join(muxWorkDir, 'title.svg'), titleSvg, 'utf8');

      const filterComplex = [
        `[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=24,fade=t=in:st=0:d=${tFade},fade=t=out:st=${tFadeOutSt}:d=${tFade},format=yuv420p[tv]`,
        `[1:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo[ta]`,
        `[2:v]${storyVf.join(',')}[sv]`,
        `[2:a]${storyAf}[sa]`,
        `[tv][ta][sv][sa]concat=n=2:v=1:a=1[vcat][afinal]`,
        `[vcat]format=yuv420p${burnSubFilter}[vfinal]`,
      ].join(';');

      await execFileAsync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-loop',
          '1',
          '-t',
          String(tSec),
          '-i',
          'title.svg',
          '-f',
          'lavfi',
          '-t',
          String(tSec),
          '-i',
          'anullsrc=r=48000:cl=stereo',
          '-i',
          'story_raw.mp4',
          '-filter_complex',
          filterComplex,
          '-map',
          '[vfinal]',
          '-map',
          '[afinal]',
          ...commonEncodeFlags,
          finalPath,
        ],
        { cwd: muxWorkDir }
      );
    } else {
      await execFileAsync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-y',
          '-i',
          'story_raw.mp4',
          '-vf',
          `${storyVf.join(',')}${burnSubFilter}`,
          '-af',
          storyAf,
          ...commonEncodeFlags,
          finalPath,
        ],
        { cwd: muxWorkDir }
      );
    }

    // 5. Measure actual rendered loudness & true peak via EBU R128
    let loudnessReport = defaultLoudness;
    try {
      const { stderr } = await execFileAsync('ffmpeg', [
        '-nostats',
        '-i',
        finalPath,
        '-vn',
        '-af',
        'ebur128=peak=true',
        '-f',
        'null',
        '-',
      ]);
      loudnessReport = parseEbur128Stderr(stderr, postConfig.targetLufs, -1.0);
    } catch (probeErr) {
      const stderrText =
        probeErr && typeof probeErr === 'object' && 'stderr' in probeErr
          ? String((probeErr as { stderr?: unknown }).stderr ?? '')
          : '';
      if (stderrText) {
        loudnessReport = parseEbur128Stderr(
          stderrText,
          postConfig.targetLufs,
          -1.0
        );
      }
    }

    fs.writeFileSync(
      sidecarLoudnessPath,
      JSON.stringify(loudnessReport, null, 2),
      'utf8'
    );

    return {
      finalFileName,
      loudnessReport,
      perShotMuxedFiles,
    };
  } finally {
    fs.rmSync(muxWorkDir, { recursive: true, force: true });
  }
}

export function buildPostProductionZipBuffer(params: {
  rootDir: string;
  lockCard: AssetLockCard;
  postConfig: PostProductionConfig;
  synthesis: EpisodeSynthesisResult;
  perShotMuxedFiles: Array<{ shotNumber: number; filePath: string }>;
  perShotRawWavFiles: Array<{ shotNumber: number; filePath: string }>;
  masterMp4Path: string | null;
}): Buffer {
  const {
    rootDir,
    lockCard,
    postConfig,
    synthesis,
    perShotMuxedFiles,
    perShotRawWavFiles,
    masterMp4Path,
  } = params;

  const packAssets = loadHouqiSkillPackAssets(rootDir);
  const zip = new AdmZip();

  // 1. plan.json (ready for python3 scripts/houqi_render.py plan.json)
  zip.addFile('plan.json', Buffer.from(synthesis.houqiPlanJson, 'utf8'));

  // 2. LUT & pre-populated HTML Title Card template
  zip.addFile('assets/duanju_warm_80.cube', packAssets.warmLutCubeBuffer);
  const populatedHtml = populateTitleCardHtml(
    packAssets.titleCardHtmlTemplate,
    postConfig.titleCard
  );
  zip.addFile('assets/片名卡模板.html', Buffer.from(populatedHtml, 'utf8'));

  // 3. Official post-production Python scripts from AI短剧后期剪辑技能包.zip
  zip.addFile(
    'scripts/houqi_render.py',
    Buffer.from(packAssets.houqiRenderPy, 'utf8')
  );
  zip.addFile(
    'scripts/loudness_report.py',
    Buffer.from(packAssets.loudnessReportPy, 'utf8')
  );

  // 4. Dual SRT subtitle tracks (0-based story SRT + master shifted SRT)
  const storySrt = synthesis.storySrtContent ?? synthesis.srtContent;
  zip.addFile('字幕/story_正片时间轴.srt', Buffer.from(storySrt, 'utf8'));
  zip.addFile(
    '字幕/episode_成片时间轴.srt',
    Buffer.from(synthesis.srtContent, 'utf8')
  );

  // 5. Per-shot muxed MP4 clips (素材/shot_01.mp4 ...) & raw WAV voice tracks (配音/shot_01.wav ...)
  for (const item of perShotMuxedFiles) {
    if (fs.existsSync(item.filePath)) {
      zip.addFile(
        `素材/shot_${String(item.shotNumber).padStart(2, '0')}.mp4`,
        fs.readFileSync(item.filePath)
      );
    }
  }
  for (const wav of perShotRawWavFiles) {
    if (fs.existsSync(wav.filePath)) {
      zip.addFile(
        `配音/shot_${String(wav.shotNumber).padStart(2, '0')}.wav`,
        fs.readFileSync(wav.filePath)
      );
    }
  }

  // 6. Rendered Master MP4
  if (masterMp4Path && fs.existsSync(masterMp4Path)) {
    zip.addFile('成片/episode_master.mp4', fs.readFileSync(masterMp4Path));
  }

  // 7. Auto-generated Jianying & houqi_render.py Delivery Guide + Loudness Report
  const lr = synthesis.loudnessReport;
  const lufsText =
    lr && lr.integratedLufs !== null
      ? `${lr.integratedLufs} LUFS（目标 ${lr.targetLufs} LUFS）`
      : '纯画面无有声对白';
  const peakText =
    lr && lr.truePeakDb !== null
      ? `${lr.truePeakDb} dBTP（限幅上限 ${lr.limiterCeilingDb} dBTP）`
      : '无峰值';

  const guideLines = [
    `# ${lockCard.episodeTitle} · 后期母带与剪映工程交接说明`,
    '',
    '## 一、母带规格与响度体检读数',
    `- 画幅与帧率：${lockCard.aspectRatio} · 24fps`,
    `- 成片总时长：${synthesis.totalDurationSec} 秒${
      (synthesis.titleCardDurationSec ?? 0) > 0
        ? `（含开头黑底片名卡 ${synthesis.titleCardDurationSec} 秒）`
        : ''
    }`,
    `- 调色与质感：${
      postConfig.lutPreset === 'duanju_warm_80'
        ? 'duanju_warm_80.cube 暖调短剧 LUT'
        : '原片直出'
    }${postConfig.enableSharpenAndGrain ? ' + 微锐化 0.35 + 轻颗粒 3' : ''}`,
    `- 综合响度（EBU R128）：${lufsText}`,
    `- 真峰值（True Peak）：${peakText}`,
    `- 字幕交付模式：${
      postConfig.subtitleMode === 'burned' ? '硬字幕已烧录进成片' : '外挂零漂移软字幕'
    }`,
    '',
    '## 二、剪映专业版三步精修对照（对应《剪映操作对照.md》）',
    '1. **导入分镜素材**：将 `素材/shot_01.mp4 ...` 按编号拖入剪映主轨道（已对齐真实配音时长，无尾字截断；如需单独调人声轨道可使用 `配音/` 下的独立 `.wav`）。',
    '2. **挂载统一调色 LUT**：在剪映「调节 → LUT → 导入」中选择 `assets/duanju_warm_80.cube`，铺满整条调整图层（LUT 本身已按 80% 浓度烘焙，强度保持 100% 即可）。',
    '3. **导入零漂移字幕与片名卡**：在「文本 → 本地字幕」导入 `字幕/story_正片时间轴.srt`（无片头时）或 `字幕/episode_成片时间轴.srt`（含片头时）；如需微调片名卡排版，用浏览器直接打开 `assets/片名卡模板.html` 点击文字即可编辑截图。',
    '',
    '## 三、命令行一键重渲染（对应《AI短剧后期剪辑技能包》）',
    '解压本工程包后，在工程根目录直接运行：',
    '```bash',
    'python3 scripts/loudness_report.py 素材',
    'python3 scripts/houqi_render.py plan.json',
    '```',
    '',
    '## 四、分镜时间轴明细',
    '| 镜号 | 起点(s) | 终点(s) | 实测配音(s) | 尾帧延展 | 台词摘要 |',
    '|---|---|---|---|---|---|',
    ...synthesis.shotTimeline.map(
      (t) =>
        `| #${String(t.shotNumber).padStart(2, '0')} | ${t.startSec.toFixed(
          2
        )} | ${t.endSec.toFixed(2)} | ${
          t.audioDurationSec ? t.audioDurationSec.toFixed(2) : '-'
        } | ${t.durationExtendedByTts ? '已克隆延展' : '原长'} | ${(
          t.dialogue || '（无台词）'
        ).replace(/\|/g, '｜')} |`
    ),
    '',
  ];

  zip.addFile(
    '剪映与后期导入说明.md',
    Buffer.from(guideLines.join('\n'), 'utf8')
  );

  return zip.toBuffer();
}
