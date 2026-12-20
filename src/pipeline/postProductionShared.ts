import type {
  AssetLockCard,
  LoudnessTelemetry,
  LutPresetId,
  PipelineShot,
  PostProductionConfig,
  SubtitleDeliveryMode,
  TitleCardConfig,
} from './types';

export function escapeXmlHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanSingleLineText(value: unknown, fallback: string, maxLen = 48): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned.slice(0, maxLen) : fallback;
}

export function deriveTitleCardDefaultsFromEpisodeTitle(episodeTitle?: string): {
  seriesName: string;
  episodeName: string;
  episodeLabel: string;
} {
  const raw = (episodeTitle ?? '').trim();
  if (!raw) {
    return {
      seriesName: '借我一天',
      episodeName: '替活工单',
      episodeLabel: '第 一 集',
    };
  }

  const bookMatch = /《([^》]+)》/.exec(raw);
  const seriesName = bookMatch ? bookMatch[1].trim() : '借我一天';

  const dotParts = raw
    .split(/[·｜|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const episodeName =
    dotParts.length >= 2
      ? dotParts[dotParts.length - 1]
      : raw.replace(/《[^》]+》/, '').trim() || '替活工单';

  const epNumMatch = /第\s*0*(\d+|[一二三四五六七八九十]+)\s*集/.exec(raw);
  const zhDigits: Record<string, string> = {
    '1': '一',
    '2': '二',
    '3': '三',
    '4': '四',
    '5': '五',
    '6': '六',
    '7': '七',
    '8': '八',
    '9': '九',
    '10': '十',
  };
  const epNum = epNumMatch
    ? (zhDigits[epNumMatch[1]] ?? epNumMatch[1])
    : '一';

  return {
    seriesName: seriesName.slice(0, 36),
    episodeName: episodeName.slice(0, 36),
    episodeLabel: `第 ${epNum} 集`,
  };
}

export function createDefaultPostProductionConfig(
  episodeTitle?: string
): PostProductionConfig {
  const derived = deriveTitleCardDefaultsFromEpisodeTitle(episodeTitle);
  return {
    lutPreset: 'duanju_warm_80',
    enableSharpenAndGrain: true,
    enableFadeInOut: true,
    targetLufs: -16,
    subtitleMode: 'soft',
    titleCard: {
      enabled: false,
      seriesName: derived.seriesName,
      episodeName: derived.episodeName,
      episodeLabel: derived.episodeLabel,
      durationSec: 3.5,
    },
  };
}

export function sanitizePostProductionConfig(
  raw: unknown,
  fallback: PostProductionConfig
): PostProductionConfig {
  if (!raw || typeof raw !== 'object') {
    return fallback;
  }
  const obj = raw as Record<string, unknown>;
  const allowedLuts: LutPresetId[] = ['duanju_warm_80', 'neutral_clean'];
  const allowedSubs: SubtitleDeliveryMode[] = ['soft', 'burned'];

  const lutPreset: LutPresetId = allowedLuts.includes(obj.lutPreset as LutPresetId)
    ? (obj.lutPreset as LutPresetId)
    : fallback.lutPreset;

  const subtitleMode: SubtitleDeliveryMode = allowedSubs.includes(
    obj.subtitleMode as SubtitleDeliveryMode
  )
    ? (obj.subtitleMode as SubtitleDeliveryMode)
    : fallback.subtitleMode;

  const enableSharpenAndGrain =
    typeof obj.enableSharpenAndGrain === 'boolean'
      ? obj.enableSharpenAndGrain
      : fallback.enableSharpenAndGrain;

  const enableFadeInOut =
    typeof obj.enableFadeInOut === 'boolean'
      ? obj.enableFadeInOut
      : fallback.enableFadeInOut;

  const targetLufs =
    typeof obj.targetLufs === 'number' && Number.isFinite(obj.targetLufs)
      ? Math.max(-24, Math.min(-12, Number(obj.targetLufs.toFixed(1))))
      : fallback.targetLufs;

  const rawTitle =
    obj.titleCard && typeof obj.titleCard === 'object'
      ? (obj.titleCard as Record<string, unknown>)
      : {};

  const titleCard: TitleCardConfig = {
    enabled:
      typeof rawTitle.enabled === 'boolean'
        ? rawTitle.enabled
        : fallback.titleCard.enabled,
    seriesName: cleanSingleLineText(
      rawTitle.seriesName,
      fallback.titleCard.seriesName,
      36
    ),
    episodeName: cleanSingleLineText(
      rawTitle.episodeName,
      fallback.titleCard.episodeName,
      36
    ),
    episodeLabel: cleanSingleLineText(
      rawTitle.episodeLabel,
      fallback.titleCard.episodeLabel,
      24
    ),
    durationSec:
      typeof rawTitle.durationSec === 'number' &&
      Number.isFinite(rawTitle.durationSec)
        ? Math.max(1.5, Math.min(6.0, Number(rawTitle.durationSec.toFixed(2))))
        : fallback.titleCard.durationSec,
  };

  return {
    lutPreset,
    enableSharpenAndGrain,
    enableFadeInOut,
    targetLufs,
    subtitleMode,
    titleCard,
  };
}

export function formatSrtTimecode(sec: number): string {
  const clamped = Math.max(0, sec);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(
    2,
    '0'
  )}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function shiftSrtTimestamps(srtContent: string, offsetSec: number): string {
  if (!srtContent.trim() || offsetSec === 0) {
    return srtContent;
  }
  return srtContent.replace(
    /(\d{2}):(\d{2}):(\d{2}),(\d{3})/g,
    (_full, hh: string, mm: string, ss: string, mmm: string) => {
      const totalSec =
        Number(hh) * 3600 +
        Number(mm) * 60 +
        Number(ss) +
        Number(mmm) / 1000 +
        offsetSec;
      return formatSrtTimecode(totalSec);
    }
  );
}

export function convertSrtToWebVtt(srtContent: string): string {
  const trimmed = srtContent.trim();
  if (!trimmed) {
    return 'WEBVTT\n\n';
  }
  const vttBody = trimmed.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${vttBody}\n`;
}

export function buildTitleCardSvg(
  titleCard: TitleCardConfig,
  width: number,
  height: number
): string {
  const cx = Math.round(width / 2);
  const isVertical = height >= width;
  const seriesFontSize = isVertical
    ? Math.round(width * 0.042)
    : Math.round(height * 0.036);
  const mainFontSize = isVertical
    ? Math.round(width * 0.088)
    : Math.round(height * 0.095);
  const epFontSize = isVertical
    ? Math.round(width * 0.035)
    : Math.round(height * 0.032);

  const seriesY = Math.round(height * 0.41);
  const mainY = Math.round(height * 0.505);
  const epY = Math.round(height * 0.605);
  const ruleY = epY - Math.round(epFontSize * 0.34);
  const ruleHalfGap = Math.round(
    Math.max(
      epFontSize * (titleCard.episodeLabel.length * 0.65 + 0.9),
      width * 0.11
    )
  );
  const ruleLen = Math.round(width * 0.1);

  const safeSeries = escapeXmlHtml(titleCard.seriesName);
  const safeEpisodeName = escapeXmlHtml(titleCard.episodeName);
  const safeEpLabel = escapeXmlHtml(titleCard.episodeLabel);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <rect width="${width}" height="${height}" fill="#000000"/>`,
    `  <text x="${cx}" y="${seriesY}" text-anchor="middle" fill="#EEE5D6" fill-opacity="0.72" font-family="Noto Serif SC, Noto Serif CJK SC, Unifont, serif" font-size="${seriesFontSize}" letter-spacing="6">${safeSeries}</text>`,
    `  <text x="${cx}" y="${mainY}" text-anchor="middle" fill="#F5EFE6" font-family="Noto Serif SC, Noto Serif CJK SC, Unifont, serif" font-size="${mainFontSize}" font-weight="600" letter-spacing="4">${safeEpisodeName}</text>`,
    `  <line x1="${cx - ruleHalfGap - ruleLen}" y1="${ruleY}" x2="${cx - ruleHalfGap}" y2="${ruleY}" stroke="#EEE5D6" stroke-opacity="0.38" stroke-width="1"/>`,
    `  <text x="${cx}" y="${epY}" text-anchor="middle" fill="#EEE5D6" fill-opacity="0.62" font-family="Noto Sans SC, Noto Sans CJK SC, Unifont, sans-serif" font-size="${epFontSize}" letter-spacing="5">${safeEpLabel}</text>`,
    `  <line x1="${cx + ruleHalfGap}" y1="${ruleY}" x2="${cx + ruleHalfGap + ruleLen}" y2="${ruleY}" stroke="#EEE5D6" stroke-opacity="0.38" stroke-width="1"/>`,
    `</svg>`,
  ].join('\n');
}

export function populateTitleCardHtml(
  templateHtml: string,
  titleCard: TitleCardConfig
): string {
  const safeSeries = escapeXmlHtml(titleCard.seriesName);
  const safeTitle = escapeXmlHtml(titleCard.episodeName);
  const safeEp = escapeXmlHtml(titleCard.episodeLabel);

  return templateHtml
    .replace(
      /<div class="series"([^>]*)>[\s\S]*?<\/div>/,
      `<div class="series"$1>${safeSeries}</div>`
    )
    .replace(
      /<div class="title"([^>]*)>[\s\S]*?<\/div>/,
      `<div class="title"$1>${safeTitle}</div>`
    )
    .replace(
      /<div class="ep"><i><\/i><span([^>]*)>[\s\S]*?<\/span><i><\/i><\/div>/,
      `<div class="ep"><i></i><span$1>${safeEp}</span><i></i></div>`
    );
}

export function parseEbur128Stderr(
  stderrText: string,
  targetLufs = -16,
  limiterCeilingDb = -1.0
): LoudnessTelemetry {
  const iMatches = [...stderrText.matchAll(/I:\s+([-\d.inf]+)\s+LUFS/gi)];
  const pMatches = [...stderrText.matchAll(/Peak:\s+([-\d.inf]+)\s+dBFS/gi)];

  const rawI =
    iMatches.length > 0
      ? Number.parseFloat(iMatches[iMatches.length - 1][1])
      : Number.NaN;
  const rawP =
    pMatches.length > 0
      ? Number.parseFloat(pMatches[pMatches.length - 1][1])
      : Number.NaN;

  const integratedLufs =
    Number.isFinite(rawI) && rawI > -68 ? Number(rawI.toFixed(1)) : null;
  const truePeakDb =
    Number.isFinite(rawP) && rawP > -90 ? Number(rawP.toFixed(1)) : null;

  const lufsOk =
    integratedLufs === null || Math.abs(integratedLufs - targetLufs) <= 2.2;
  const peakOk = truePeakDb === null || truePeakDb <= limiterCeilingDb + 0.3;

  return {
    integratedLufs,
    truePeakDb,
    targetLufs,
    limiterCeilingDb,
    withinSpec: lufsOk && peakOk,
  };
}

export function buildHouqiPlanObject(params: {
  lockCard: AssetLockCard;
  postConfig: PostProductionConfig;
  readyShots: PipelineShot[];
  storyDurationsSec: number[];
}) {
  const { lockCard, postConfig, readyShots, storyDurationsSec } = params;
  return {
    output: '成片/episode_master.mp4',
    fps: 24,
    aspect: lockCard.aspectRatio,
    lut:
      postConfig.lutPreset === 'duanju_warm_80'
        ? 'assets/duanju_warm_80.cube'
        : null,
    sharpen: postConfig.enableSharpenAndGrain ? 0.35 : 0,
    grain: postConfig.enableSharpenAndGrain ? 3 : 0,
    trim_frames: 0,
    fade_in: postConfig.enableFadeInOut ? 1.2 : 0,
    fade_out: postConfig.enableFadeInOut ? 1.5 : 0,
    tail_black: 0,
    audio_edge: 0.03,
    dialogue_lufs: postConfig.targetLufs,
    final_lufs: postConfig.targetLufs,
    limit_db: -2.0,
    title: postConfig.titleCard.enabled
      ? {
          series: postConfig.titleCard.seriesName,
          name: postConfig.titleCard.episodeName,
          ep: postConfig.titleCard.episodeLabel,
          seconds: postConfig.titleCard.durationSec,
        }
      : null,
    story_srt: '字幕/story_正片时间轴.srt',
    clips: readyShots.map((s, idx) => ({
      shot_number: s.shotNumber,
      file: `素材/shot_${String(s.shotNumber).padStart(2, '0')}.mp4`,
      in: 0,
      out: storyDurationsSec[idx] ?? s.durationSec,
      shot_size: s.shotSize,
      movement: s.cameraMovement,
      transition_out: 'cut',
    })),
  };
}
