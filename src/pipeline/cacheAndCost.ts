import fs from 'node:fs';
import path from 'node:path';
import type {
  AdapterProviderId,
  CostLedgerEntry,
  PipelineStageName,
} from './types.ts';

export interface CachedMediaRecord {
  fileName: string;
  filePath: string;
  mimeType: string;
  extension: string;
  standardCostUsd: number;
  summary: string;
  byteSize: number;
  createdAt: string;
}

export class ContentAddressableMediaCache {
  private readonly cacheDir: string;

  constructor(runtimeRootDir: string) {
    this.cacheDir = path.join(runtimeRootDir, 'media_cache');
    fs.mkdirSync(this.cacheDir, { recursive: true });
  }

  public get directory(): string {
    return this.cacheDir;
  }

  private metaPathFor(stage: PipelineStageName, inputHash: string): string {
    const safeHash = inputHash.replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.cacheDir, `${stage}_${safeHash}.meta.json`);
  }

  public lookup(
    stage: PipelineStageName,
    inputHash: string
  ): CachedMediaRecord | null {
    const metaPath = this.metaPathFor(stage, inputHash);
    if (!fs.existsSync(metaPath)) return null;
    try {
      const meta = JSON.parse(
        fs.readFileSync(metaPath, 'utf8')
      ) as CachedMediaRecord;
      const fullPath = path.join(this.cacheDir, path.basename(meta.fileName));
      if (!fs.existsSync(fullPath)) return null;
      const stat = fs.statSync(fullPath);
      if (stat.size <= 0) return null;
      return { ...meta, filePath: fullPath, byteSize: stat.size };
    } catch {
      return null;
    }
  }

  public put(params: {
    stage: PipelineStageName;
    inputHash: string;
    buffer: Buffer;
    mimeType: string;
    extension: string;
    standardCostUsd: number;
    summary: string;
  }): CachedMediaRecord {
    const safeHash = params.inputHash.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeExt = params.extension.replace(/[^a-zA-Z0-9]/g, '') || 'bin';
    const fileName = `${params.stage}_${safeHash}.${safeExt}`;
    const fullPath = path.join(this.cacheDir, fileName);

    const tmpFile = `${fullPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpFile, params.buffer);
    fs.renameSync(tmpFile, fullPath);

    const record: CachedMediaRecord = {
      fileName,
      filePath: fullPath,
      mimeType: params.mimeType,
      extension: safeExt,
      standardCostUsd: params.standardCostUsd,
      summary: params.summary,
      byteSize: params.buffer.length,
      createdAt: new Date().toISOString(),
    };

    const metaPath = this.metaPathFor(params.stage, params.inputHash);
    fs.writeFileSync(metaPath, JSON.stringify(record, null, 2), 'utf8');
    return record;
  }

  public resolveMediaFile(fileName: string): {
    filePath: string;
    mimeType: string;
  } | null {
    const safe = path.basename(fileName);
    const baseDir = path.resolve(this.cacheDir);
    const fullPath = path.resolve(baseDir, safe);
    if (!fullPath.startsWith(baseDir + path.sep)) {
      return null;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return null;
    }
    const lower = safe.toLowerCase();
    let mimeType: string | null = null;
    if (lower.endsWith('.svg')) mimeType = 'image/svg+xml';
    else if (lower.endsWith('.png')) mimeType = 'image/png';
    else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mimeType = 'image/jpeg';
    else if (lower.endsWith('.mp4')) mimeType = 'video/mp4';
    else if (lower.endsWith('.wav')) mimeType = 'audio/wav';
    else if (lower.endsWith('.srt')) mimeType = 'text/plain; charset=utf-8';
    if (!mimeType) {
      return null;
    }
    return { filePath: fullPath, mimeType };
  }
}

export class AsyncSemaphore {
  private readonly maxPermits: number;
  private activeCount = 0;
  private maxObservedConcurrency = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(maxPermits: number) {
    this.maxPermits = Math.max(1, Math.floor(maxPermits));
  }

  public get peakConcurrency(): number {
    return this.maxObservedConcurrency;
  }

  public async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.activeCount >= this.maxPermits) {
      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve);
      });
    }
    this.activeCount += 1;
    if (this.activeCount > this.maxObservedConcurrency) {
      this.maxObservedConcurrency = this.activeCount;
    }
    try {
      return await task();
    } finally {
      this.activeCount -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }
}

export function createCostLedgerEntry(params: {
  shotNumber: number;
  stage: CostLedgerEntry['stage'];
  providerId: AdapterProviderId;
  inputHash: string;
  cacheHit: boolean;
  standardCostUsd: number;
  latencyMs: number;
}): CostLedgerEntry {
  return {
    id: `cost-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    shotNumber: params.shotNumber,
    stage: params.stage,
    providerId: params.providerId,
    inputHash: params.inputHash,
    cacheHit: params.cacheHit,
    chargedUsd: params.cacheHit ? 0 : Number(params.standardCostUsd.toFixed(4)),
    savedUsd: params.cacheHit ? Number(params.standardCostUsd.toFixed(4)) : 0,
    latencyMs: Math.max(0, Math.round(params.latencyMs)),
  };
}

export interface EpisodeCostSummary {
  totalChargedUsd: number;
  totalSavedUsd: number;
  totalCalls: number;
  cacheHits: number;
  cacheHitRatePercent: number;
  byStageUsd: Record<string, number>;
}

export function summarizeEpisodeCostLedger(
  ledger: CostLedgerEntry[]
): EpisodeCostSummary {
  let totalCharged = 0;
  let totalSaved = 0;
  let cacheHits = 0;
  const byStageUsd: Record<string, number> = {
    image: 0,
    video: 0,
    tts: 0,
    synthesis: 0,
  };

  for (const item of ledger) {
    totalCharged += item.chargedUsd;
    totalSaved += item.savedUsd;
    if (item.cacheHit) cacheHits += 1;
    byStageUsd[item.stage] = Number(
      ((byStageUsd[item.stage] ?? 0) + item.chargedUsd).toFixed(4)
    );
  }

  const totalCalls = ledger.length;
  const cacheHitRatePercent =
    totalCalls > 0 ? Math.round((cacheHits / totalCalls) * 100) : 0;

  return {
    totalChargedUsd: Number(totalCharged.toFixed(4)),
    totalSavedUsd: Number(totalSaved.toFixed(4)),
    totalCalls,
    cacheHits,
    cacheHitRatePercent,
    byStageUsd,
  };
}
