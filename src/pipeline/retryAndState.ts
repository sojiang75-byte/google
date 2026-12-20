import fs from 'node:fs';
import path from 'node:path';
import { inferEpisodeNumber } from './continuityHandoff.ts';
import type {
  CompiledConsistencyPayload,
  EpisodeProject,
  EpisodeSummaryMeta,
  PipelineShot,
  PipelineStageName,
} from './types.ts';

export class PipelineTransientError extends Error {
  public readonly retryable = true;
  public readonly statusCode?: number;
  public readonly retryAfterMs?: number;

  constructor(message: string, statusCode?: number, retryAfterMs?: number) {
    super(message);
    this.name = 'PipelineTransientError';
    this.statusCode = statusCode;
    this.retryAfterMs = retryAfterMs;
  }
}

export class PipelinePermanentError extends Error {
  public readonly retryable = false;
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'PipelinePermanentError';
    this.statusCode = statusCode;
  }
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof PipelinePermanentError) return false;
  if (err instanceof PipelineTransientError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('400') ||
      msg.includes('401') ||
      msg.includes('403') ||
      msg.includes('api_key_invalid') ||
      msg.includes('permission_denied') ||
      msg.includes('invalid_argument')
    ) {
      return false;
    }
    if (
      msg.includes('429') ||
      msg.includes('500') ||
      msg.includes('502') ||
      msg.includes('503') ||
      msg.includes('504') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('econnreset') ||
      msg.includes('fetch failed') ||
      msg.includes('resource_exhausted') ||
      msg.includes('service_unavailable') ||
      msg.includes('high demand')
    ) {
      return true;
    }
  }
  return true;
}

export interface RetryExecutionOptions {
  maxAttempts: number;
  baseDelayMs: number;
  jitterRatio?: number;
  onRetry?: (attempt: number, nextDelayMs: number, error: Error) => void;
}

export async function executeWithExponentialBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryExecutionOptions
): Promise<{ result: T; attempts: number }> {
  const maxAttempts = Math.max(1, options.maxAttempts);
  const baseDelayMs = Math.max(5, options.baseDelayMs);
  const jitterRatio = options.jitterRatio ?? 0.2;

  let attempt = 0;
  let lastError: Error = new Error('Unknown execution error');

  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      const result = await operation(attempt);
      return { result, attempts: attempt };
    } catch (rawErr) {
      const err =
        rawErr instanceof Error ? rawErr : new Error(String(rawErr));
      lastError = err;

      if (attempt >= maxAttempts || !isRetryableError(err)) {
        throw Object.assign(err, { attemptsMade: attempt });
      }

      const expDelay = baseDelayMs * 2 ** (attempt - 1);
      const jitter = Math.round(expDelay * jitterRatio * Math.random());
      const hintDelayMs =
        err instanceof PipelineTransientError &&
        typeof err.retryAfterMs === 'number' &&
        Number.isFinite(err.retryAfterMs) &&
        err.retryAfterMs > 0
          ? err.retryAfterMs
          : 0;
      const delayMs = Math.max(expDelay + jitter, hintDelayMs);

      options.onRetry?.(attempt, delayMs, err);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}

/**
 * Determines which stages of a shot need execution during a full or resumed run,
 * skipping stages whose status is already succeeded/cached with a matching inputHash.
 */
export function determineDirtyOrPendingStages(
  shot: PipelineShot,
  compiled: CompiledConsistencyPayload,
  forceStages?: PipelineStageName[]
): PipelineStageName[] {
  const forced = new Set<PipelineStageName>(forceStages ?? []);
  const needed: PipelineStageName[] = [];

  const hasDialogue = shot.dialogue.trim().length > 0;

  const isCompletedWithHash = (stage: PipelineStageName, targetHash: string) => {
    if (forced.has(stage)) return false;
    const st = shot.stages[stage];
    const doneStatus = st.status === 'succeeded' || st.status === 'cached';
    return doneStatus && st.inputHash === targetHash && Boolean(st.activeVersionId);
  };

  const imageClean = isCompletedWithHash('image', compiled.hashes.imageInputHash);
  if (!imageClean) {
    needed.push('image');
  }

  // Video depends on image; if image is re-running or video hash changed, run video
  const videoClean =
    imageClean && isCompletedWithHash('video', compiled.hashes.videoInputHash);
  if (!videoClean) {
    needed.push('video');
  }

  // TTS is independent of visual changes! Only runs if dialogue exists & ttsInputHash changed or forced
  if (hasDialogue) {
    const ttsClean = isCompletedWithHash('tts', compiled.hashes.ttsInputHash);
    if (!ttsClean) {
      needed.push('tts');
    }
  }

  // Subtitle refreshes whenever dialogue/duration or TTS changes
  const subHash = `${compiled.hashes.ttsInputHash}:${shot.durationSec}`;
  if (!isCompletedWithHash('subtitle', subHash)) {
    needed.push('subtitle');
  }

  return needed;
}

const SAFE_EPISODE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidEpisodeId(projectId: unknown): projectId is string {
  return typeof projectId === 'string' && SAFE_EPISODE_ID_REGEX.test(projectId);
}

export class ProjectCheckpointStore {
  private readonly dirPath: string;
  private readonly activePointerPath: string;

  constructor(runtimeRootDir: string) {
    this.dirPath = path.resolve(runtimeRootDir, 'checkpoints');
    this.activePointerPath = path.resolve(
      runtimeRootDir,
      'active_episode.json'
    );
    fs.mkdirSync(this.dirPath, { recursive: true });
  }

  private filePathFor(projectId: string): string {
    if (!isValidEpisodeId(projectId)) {
      throw new PipelinePermanentError('无效的剧集工程编号格式', 400);
    }
    const target = path.resolve(this.dirPath, `${projectId}.json`);
    if (!target.startsWith(this.dirPath + path.sep)) {
      throw new PipelinePermanentError('剧集工程路径越界访问被拒绝', 403);
    }
    return target;
  }

  public getActiveProjectId(): string {
    if (!fs.existsSync(this.activePointerPath)) {
      return 'default-episode';
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.activePointerPath, 'utf8')
      ) as { activeId?: unknown };
      if (isValidEpisodeId(parsed.activeId)) {
        const candidate = this.filePathFor(parsed.activeId);
        if (fs.existsSync(candidate)) {
          return parsed.activeId;
        }
      }
    } catch {
      // Fallback to default-episode
    }
    return 'default-episode';
  }

  public setActiveProjectId(projectId: string): void {
    if (!isValidEpisodeId(projectId)) {
      throw new PipelinePermanentError('无效的剧集工程编号格式', 400);
    }
    const tmp = `${this.activePointerPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(
      tmp,
      JSON.stringify(
        { activeId: projectId, updatedAt: new Date().toISOString() },
        null,
        2
      ),
      'utf8'
    );
    fs.renameSync(tmp, this.activePointerPath);
  }

  public save(project: EpisodeProject): void {
    const target = this.filePathFor(project.id);
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    const serialized = JSON.stringify(
      { ...project, updatedAt: new Date().toISOString() },
      null,
      2
    );
    fs.writeFileSync(tmp, serialized, 'utf8');
    fs.renameSync(tmp, target);
  }

  public load(projectId: string): EpisodeProject | null {
    if (!isValidEpisodeId(projectId)) return null;
    const target = this.filePathFor(projectId);
    if (!fs.existsSync(target)) return null;
    try {
      const raw = fs.readFileSync(target, 'utf8');
      const parsed = JSON.parse(raw) as EpisodeProject;
      // If server restarted while a run was mid-flight, mark interrupted running stages back to failed so resume picks them up
      let recovered = false;
      for (const shot of parsed.shots) {
        for (const stage of ['image', 'video', 'tts', 'subtitle'] as const) {
          const st = shot.stages[stage];
          if (
            st.status === 'running' ||
            st.status === 'queued' ||
            st.status === 'retrying'
          ) {
            st.status = 'failed';
            st.lastError = '上次运行中断，点击「从断点续跑」即可继续';
            recovered = true;
          }
        }
      }
      if (parsed.isRunning || recovered) {
        parsed.isRunning = false;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  public delete(projectId: string): boolean {
    if (projectId === 'default-episode') {
      throw new PipelinePermanentError('默认第一集主工程不可删除', 400);
    }
    const target = this.filePathFor(projectId);
    if (!fs.existsSync(target)) return false;
    fs.unlinkSync(target);
    if (this.getActiveProjectId() === projectId) {
      this.setActiveProjectId('default-episode');
    }
    return true;
  }

  public listSummaries(): EpisodeSummaryMeta[] {
    if (!fs.existsSync(this.dirPath)) return [];
    const files = fs
      .readdirSync(this.dirPath)
      .filter((f) => f.endsWith('.json') && !f.includes('.tmp.'));
    const summaries: EpisodeSummaryMeta[] = [];

    for (const file of files) {
      const projectId = file.slice(0, -5);
      if (!isValidEpisodeId(projectId)) continue;
      const loaded = this.load(projectId);
      if (!loaded) continue;

      const completedShotCount = loaded.shots.filter((s) => {
        const imgOk =
          s.stages.image.status === 'succeeded' ||
          s.stages.image.status === 'cached';
        const vidOk =
          s.stages.video.status === 'succeeded' ||
          s.stages.video.status === 'cached';
        const ttsOk =
          !s.dialogue.trim() ||
          s.stages.tts.status === 'succeeded' ||
          s.stages.tts.status === 'cached' ||
          s.stages.tts.status === 'skipped';
        return imgOk && vidOk && ttsOk;
      }).length;

      summaries.push({
        id: loaded.id,
        episodeNumber: inferEpisodeNumber(loaded),
        episodeTitle: loaded.lockCard.episodeTitle,
        shotCount: loaded.shots.length,
        completedShotCount,
        hasSynthesis: Boolean(loaded.synthesis),
        updatedAt: loaded.updatedAt,
      });
    }

    summaries.sort((a, b) => {
      if (a.episodeNumber !== b.episodeNumber) {
        return a.episodeNumber - b.episodeNumber;
      }
      if (a.id === 'default-episode') return -1;
      if (b.id === 'default-episode') return 1;
      return a.id.localeCompare(b.id);
    });

    return summaries;
  }
}

