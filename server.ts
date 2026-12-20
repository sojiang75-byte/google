import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  PipelineOrchestrator,
  sanitizePromptDialect,
  sanitizeVisualQualityTier,
  type ShotRerunMode,
} from './src/pipeline/orchestrator.ts';
import {
  generateOrContinueDramaScriptWithGlm,
  polishShotBlockingAndActionWithGlm,
} from './src/pipeline/nebiusGlmClient.ts';
import {
  isValidEpisodeId,
  PipelinePermanentError,
  PipelineTransientError,
} from './src/pipeline/retryAndState.ts';
import type {
  AdapterProviderId,
  AssetLockCard,
  PipelineStageName,
  WorkbenchImportShotInput,
} from './src/pipeline/types.ts';
import {
  readArchiveEntryBuffer,
  readArchiveEntryContent,
  scanAllSkillPacks,
} from './src/utils/archiveParser.ts';

const ROOT_DIR = process.cwd();
const PORT = Number(process.env.PORT) || 3000;

function isSafeImageDataUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  return /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/.test(
    value
  );
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  let cachedPacks = scanAllSkillPacks(ROOT_DIR);
  const orchestrator = new PipelineOrchestrator(
    path.join(ROOT_DIR, '.pipeline_runtime'),
    ROOT_DIR
  );

  app.get('/api/packs', (_req, res) => {
    try {
      if (cachedPacks.length === 0) {
        cachedPacks = scanAllSkillPacks(ROOT_DIR);
      }
      const pdfPath = path.join(ROOT_DIR, 'light-camera-cheatsheet.pdf');
      const pdfSize = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0;
      res.json({
        packs: cachedPacks,
        cheatsheetPdf: {
          fileName: 'light-camera-cheatsheet.pdf',
          title: 'AI 仿真人 · 光影 & 摄影机 专题速查手册（25 页）',
          sizeBytes: pdfSize,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to scan skill packs';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/entry', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!id) {
      res.status(400).json({ error: 'Missing entry id' });
      return;
    }
    try {
      const content = readArchiveEntryContent(ROOT_DIR, id);
      if (!content) {
        res.status(404).json({ error: 'Archive entry not found' });
        return;
      }
      res.json(content);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to read entry';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/entry/download', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!id) {
      res.status(400).json({ error: 'Missing entry id' });
      return;
    }
    const resolved = readArchiveEntryBuffer(ROOT_DIR, id);
    if (!resolved) {
      res.status(404).json({ error: 'Entry not found' });
      return;
    }
    const encodedName = encodeURIComponent(resolved.displayName);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodedName}`
    );
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(resolved.buffer);
  });

  app.get('/api/raw/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const allowedExt = safeName.endsWith('.zip') || safeName.endsWith('.pdf');
    if (!allowedExt) {
      res.status(403).json({ error: 'File type not permitted' });
      return;
    }
    const baseRoot = path.resolve(ROOT_DIR);
    const targetPath = path.resolve(baseRoot, safeName);
    if (!targetPath.startsWith(baseRoot + path.sep)) {
      res.status(403).json({ error: 'Invalid file path' });
      return;
    }
    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      res.status(404).json({ error: 'File not found' });
      return;
    }

    if (safeName.endsWith('.pdf')) {
      res.setHeader('Content-Type', 'application/pdf');
      if (req.query.download === '1') {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`
        );
      } else {
        res.setHeader('Content-Disposition', 'inline');
      }
    } else {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`
      );
    }

    fs.createReadStream(targetPath).pipe(res);
  });

  // Automated Short-Drama Production Pipeline API
  app.get('/api/pipeline/project', (_req, res) => {
    res.json(orchestrator.getSnapshot());
  });

  // Real-time Server-Sent Events (SSE) progress & stage status stream
  app.get('/api/pipeline/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeSnapshot = (payload: unknown) => {
      res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    // Initial full state sync immediately on connection
    writeSnapshot(orchestrator.getSnapshot());

    const unsubscribe = orchestrator.subscribeSnapshots((snap) => {
      writeSnapshot(snap);
    });

    const heartbeat = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // Multi-Episode Engineering & Continuity Handoff Endpoints
  app.post('/api/pipeline/episodes/switch', (req, res) => {
    try {
      const episodeId =
        typeof req.body?.episodeId === 'string' ? req.body.episodeId.trim() : '';
      if (!isValidEpisodeId(episodeId)) {
        res.status(400).json({ error: '无效的剧集编号参数' });
        return;
      }
      orchestrator.switchEpisode(episodeId);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '切换剧集失败',
      });
    }
  });

  app.post('/api/pipeline/episodes/create-next', async (req, res) => {
    try {
      const episodeTitle =
        typeof req.body?.episodeTitle === 'string'
          ? req.body.episodeTitle.trim().slice(0, 120)
          : '';
      const scriptText =
        typeof req.body?.scriptText === 'string'
          ? req.body.scriptText.slice(0, 60000)
          : '';
      await orchestrator.createNextEpisode({
        episodeTitle: episodeTitle || undefined,
        scriptText: scriptText || undefined,
      });
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '新建下一集失败',
      });
    }
  });

  app.post('/api/pipeline/episodes/delete', (req, res) => {
    try {
      const episodeId =
        typeof req.body?.episodeId === 'string' ? req.body.episodeId.trim() : '';
      if (!isValidEpisodeId(episodeId)) {
        res.status(400).json({ error: '无效的剧集编号参数' });
        return;
      }
      orchestrator.deleteEpisode(episodeId);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '删除剧集失败',
      });
    }
  });

  app.post('/api/pipeline/import-workbench-shots', (req, res) => {
    try {
      const rawShots = Array.isArray(req.body?.shots) ? req.body.shots : [];
      if (rawShots.length === 0 || rawShots.length > 50) {
        res.status(400).json({ error: '单次导入镜头数量需在 1 到 50 镜之间' });
        return;
      }
      const mode = req.body?.mode === 'replace' ? 'replace' : 'append';
      const sanitized: WorkbenchImportShotInput[] = rawShots.map(
        (item: Record<string, unknown>) => ({
          shotSizeLabel:
            typeof item?.shotSizeLabel === 'string'
              ? item.shotSizeLabel.slice(0, 32)
              : '近景',
          angleLabel:
            typeof item?.angleLabel === 'string'
              ? item.angleLabel.slice(0, 32)
              : '平视',
          movementLabel:
            typeof item?.movementLabel === 'string'
              ? item.movementLabel.slice(0, 32)
              : '固定',
          focalLength:
            typeof item?.focalLength === 'string'
              ? item.focalLength.slice(0, 16)
              : '50mm',
          durationSec:
            typeof item?.durationSec === 'number' &&
            Number.isFinite(item.durationSec)
              ? Math.max(1, Math.min(12, Math.round(item.durationSec)))
              : 3,
          hasDialogue: Boolean(item?.hasDialogue),
          prompt:
            typeof item?.prompt === 'string'
              ? item.prompt.slice(0, 4000)
              : '',
          notes:
            typeof item?.notes === 'string' ? item.notes.slice(0, 240) : '',
        })
      );
      orchestrator.importWorkbenchShots(sanitized, mode);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '导入光影镜头失败',
      });
    }
  });

  app.post('/api/pipeline/config', (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const allowedProviders: AdapterProviderId[] = [
        'offline-simulator',
        'gemini-hybrid',
        'minimax-h3',
        'custom-http',
      ];
      const providerId = allowedProviders.includes(body.providerId as AdapterProviderId)
        ? (body.providerId as AdapterProviderId)
        : undefined;
      const customHttpEndpoint =
        typeof body.customHttpEndpoint === 'string'
          ? body.customHttpEndpoint.trim().slice(0, 512)
          : undefined;

      const rawConc = (body.concurrency ?? {}) as Record<string, unknown>;
      const clampConc = (v: unknown, fallback: number) =>
        typeof v === 'number' && Number.isFinite(v)
          ? Math.max(1, Math.min(8, Math.round(v)))
          : fallback;

      const rawRetry = (body.retryPolicy ?? {}) as Record<string, unknown>;
      const cur = orchestrator.getSnapshot().project.config;
      const promptDialect =
        body.promptDialect !== undefined
          ? sanitizePromptDialect(body.promptDialect, cur.promptDialect)
          : undefined;
      const visualQualityTier =
        body.visualQualityTier !== undefined
          ? sanitizeVisualQualityTier(
              body.visualQualityTier,
              cur.visualQualityTier
            )
          : undefined;

      orchestrator.updateConfig({
        ...(providerId ? { providerId } : {}),
        ...(promptDialect ? { promptDialect } : {}),
        ...(visualQualityTier ? { visualQualityTier } : {}),
        ...(customHttpEndpoint !== undefined ? { customHttpEndpoint } : {}),
        concurrency: {
          image: clampConc(rawConc.image, cur.concurrency.image),
          video: clampConc(rawConc.video, cur.concurrency.video),
          tts: clampConc(rawConc.tts, cur.concurrency.tts),
        },
        retryPolicy: {
          maxAttempts:
            typeof rawRetry.maxAttempts === 'number'
              ? Math.max(1, Math.min(6, Math.round(rawRetry.maxAttempts)))
              : cur.retryPolicy.maxAttempts,
          baseDelayMs:
            typeof rawRetry.baseDelayMs === 'number'
              ? Math.max(50, Math.min(5000, Math.round(rawRetry.baseDelayMs)))
              : cur.retryPolicy.baseDelayMs,
        },
      });
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '配置更新失败',
      });
    }
  });

  app.post('/api/pipeline/lock-card', (req, res) => {
    try {
      const card = req.body as AssetLockCard | undefined;
      if (
        !card ||
        typeof card !== 'object' ||
        !Array.isArray(card.characters) ||
        !Array.isArray(card.scenes)
      ) {
        res.status(400).json({ error: '锁定卡格式无效' });
        return;
      }
      for (const ch of card.characters) {
        if (!isSafeImageDataUrl(ch.referenceImageDataUrl)) {
          res.status(400).json({
            error: `角色「${ch.tag}」的参考图格式不受支持，仅允许 PNG/JPG/WebP/SVG Base64 图片`,
          });
          return;
        }
      }
      for (const sc of card.scenes) {
        if (!isSafeImageDataUrl(sc.referenceImageDataUrl)) {
          res.status(400).json({
            error: `场景「${sc.name}」的参考图格式不受支持，仅允许 PNG/JPG/WebP/SVG Base64 图片`,
          });
          return;
        }
      }
      const safeProps = Array.isArray(card.props) ? card.props : [];
      for (const pr of safeProps) {
        if (
          pr.referenceImageDataUrl !== undefined &&
          !isSafeImageDataUrl(pr.referenceImageDataUrl)
        ) {
          res.status(400).json({
            error: `道具「${pr.name}」的参考图格式不受支持，仅允许 PNG/JPG/WebP/SVG Base64 图片`,
          });
          return;
        }
      }
      orchestrator.updateLockCard({
        ...card,
        aspectRatio: card.aspectRatio === '16:9' ? '16:9' : '9:16',
        props: safeProps,
      });
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '保存锁定卡失败',
      });
    }
  });

  app.post('/api/pipeline/parse-script', async (req, res) => {
    try {
      const scriptText =
        typeof req.body?.scriptText === 'string' ? req.body.scriptText : '';
      if (!scriptText.trim()) {
        res.status(400).json({ error: '请输入非空的剧本文本后再拆解分镜' });
        return;
      }
      await orchestrator.parseScriptAndRebuildShots(scriptText);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '拆解剧本失败',
      });
    }
  });

  // Nebius GLM-5.4 AI Screenwriter & Shot Director Endpoints
  app.post('/api/pipeline/llm/generate-script', async (req, res) => {
    try {
      const mode =
        req.body?.mode === 'continue-next'
          ? 'continue-next'
          : 'expand-or-polish';
      const premiseOrDraft =
        typeof req.body?.premiseOrDraft === 'string'
          ? req.body.premiseOrDraft.slice(0, 30000)
          : '';
      const directorHint =
        typeof req.body?.directorHint === 'string'
          ? req.body.directorHint.trim().slice(0, 1000)
          : '';

      if (mode === 'expand-or-polish' && !premiseOrDraft.trim() && !directorHint) {
        res
          .status(400)
          .json({ error: '请先输入剧本草稿、一句话故事梗概或导演创作指令' });
        return;
      }

      const snap = orchestrator.getSnapshot();
      const highestNum = snap.episodes.reduce(
        (max, item) => Math.max(max, item.episodeNumber),
        snap.project.episodeNumber ?? 1
      );

      const generated = await generateOrContinueDramaScriptWithGlm({
        mode,
        lockCard: snap.project.lockCard,
        continuityHandoff: snap.continuityHandoff,
        premiseOrDraft,
        directorHint,
        nextEpisodeNumber: highestNum + 1,
      });

      res.json(generated);
    } catch (err) {
      const status =
        err instanceof PipelinePermanentError
          ? err.statusCode || 400
          : err instanceof PipelineTransientError
            ? err.statusCode || 503
            : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'GLM-5.4 智能编剧请求失败',
      });
    }
  });

  app.post('/api/pipeline/llm/polish-shot', async (req, res) => {
    try {
      const shotId =
        typeof req.body?.shotId === 'string' ? req.body.shotId.trim() : '';
      const directorHint =
        typeof req.body?.directorHint === 'string'
          ? req.body.directorHint.trim().slice(0, 800)
          : '';

      const snap = orchestrator.getSnapshot();
      const baseShot = snap.project.shots.find((s) => s.id === shotId);
      if (!baseShot) {
        res.status(404).json({ error: '未找到指定镜头' });
        return;
      }

      // Allow live unsaved draft overrides from the drawer with bounded string lengths
      const draftOverride =
        req.body?.draft && typeof req.body.draft === 'object'
          ? (req.body.draft as Record<string, unknown>)
          : {};
      const mergedShot = {
        ...baseShot,
        ...(typeof draftOverride.shotSize === 'string'
          ? { shotSize: draftOverride.shotSize.slice(0, 32) }
          : {}),
        ...(typeof draftOverride.cameraAngle === 'string'
          ? { cameraAngle: draftOverride.cameraAngle.slice(0, 32) }
          : {}),
        ...(typeof draftOverride.cameraMovement === 'string'
          ? { cameraMovement: draftOverride.cameraMovement.slice(0, 32) }
          : {}),
        ...(typeof draftOverride.blocking === 'string'
          ? { blocking: draftOverride.blocking.slice(0, 240) }
          : {}),
        ...(typeof draftOverride.actionDescription === 'string'
          ? { actionDescription: draftOverride.actionDescription.slice(0, 320) }
          : {}),
        ...(typeof draftOverride.dialogue === 'string'
          ? { dialogue: draftOverride.dialogue.slice(0, 320) }
          : {}),
      };

      const polished = await polishShotBlockingAndActionWithGlm({
        shot: mergedShot,
        lockCard: snap.project.lockCard,
        directorHint,
      });

      res.json(polished);
    } catch (err) {
      const status =
        err instanceof PipelinePermanentError
          ? err.statusCode || 400
          : err instanceof PipelineTransientError
            ? err.statusCode || 503
            : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'GLM-5.4 单镜精修请求失败',
      });
    }
  });

  app.post('/api/pipeline/run', async (req, res) => {
    try {
      const forceAll = Boolean(req.body?.forceAll);
      const sync = Boolean(req.body?.sync);
      if (sync) {
        await orchestrator.runPipeline({ forceAll });
      } else {
        orchestrator.startBackgroundRun({ forceAll });
      }
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '启动流水线失败',
      });
    }
  });

  app.post('/api/pipeline/fix-storyboard', (_req, res) => {
    try {
      orchestrator.autoFixStoryboard();
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '自动修整分镜表失败',
      });
    }
  });

  app.post('/api/pipeline/shots/:shotId', async (req, res) => {
    try {
      const shotId = String(req.params.shotId || '');
      const patch =
        req.body?.patch && typeof req.body.patch === 'object'
          ? (req.body.patch as Record<string, unknown>)
          : {};
      const allowedModes: ShotRerunMode[] = [
        'save-only',
        'remaster-trim-only',
        'smart-incremental',
        'force-image-video',
        'force-video-only',
        'force-tts-only',
      ];
      const rerunMode: ShotRerunMode = allowedModes.includes(req.body?.rerunMode)
        ? req.body.rerunMode
        : 'save-only';

      await orchestrator.updateSingleShot(shotId, patch, rerunMode);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '更新单镜头失败',
      });
    }
  });

  app.post('/api/pipeline/shots/:shotId/auto-trim', async (req, res) => {
    try {
      const shotId = String(req.params.shotId || '');
      const { reason } = await orchestrator.autoTrimShotClip(shotId);
      res.json({
        ...orchestrator.getSnapshot(),
        trimReason: reason,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '智能静帧/静音检测失败',
      });
    }
  });

  app.post('/api/pipeline/auto-trim-all', async (_req, res) => {
    try {
      const result = await orchestrator.autoTrimAllShots();
      res.json({
        ...orchestrator.getSnapshot(),
        trimmedCount: result.trimmedCount,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '全集智能精剪失败',
      });
    }
  });

  app.post('/api/pipeline/reset-trims', async (_req, res) => {
    try {
      await orchestrator.resetAllShotTrims();
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '恢复原片时长失败',
      });
    }
  });

  app.post('/api/pipeline/shots/:shotId/promote-anchor', async (req, res) => {
    try {
      const shotId = String(req.params.shotId || '');
      const targetType: 'character' | 'scene' | 'prop' =
        req.body?.targetType === 'character'
          ? 'character'
          : req.body?.targetType === 'prop'
            ? 'prop'
            : 'scene';
      const targetId =
        typeof req.body?.targetId === 'string' ? req.body.targetId.trim() : '';
      const seekSec =
        typeof req.body?.seekSec === 'number' && Number.isFinite(req.body.seekSec)
          ? Math.max(0, Math.min(30, req.body.seekSec))
          : undefined;
      if (!targetId) {
        res.status(400).json({ error: '缺少目标角色或场景编号' });
        return;
      }
      await orchestrator.promoteShotFrameToLockAnchor({
        shotId,
        targetType,
        targetId,
        seekSec,
      });
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '提取实拍帧锁入资产卡失败',
      });
    }
  });

  app.post('/api/pipeline/shots/:shotId/select-version', async (req, res) => {
    try {
      const shotId = String(req.params.shotId || '');
      const stage = req.body?.stage as PipelineStageName;
      const versionId =
        typeof req.body?.versionId === 'string' ? req.body.versionId : '';
      const validStages: PipelineStageName[] = ['image', 'video', 'tts', 'subtitle'];
      if (!validStages.includes(stage) || !versionId) {
        res.status(400).json({ error: '缺少有效的阶段或版本号参数' });
        return;
      }
      await orchestrator.selectStageVersion(shotId, stage, versionId);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '切换历史抽卡版本失败',
      });
    }
  });

  app.post('/api/pipeline/post-production', async (req, res) => {
    try {
      const payload =
        req.body && typeof req.body === 'object' && 'postProduction' in req.body
          ? (req.body as { postProduction: unknown }).postProduction
          : req.body;
      const remasterNow =
        req.body && typeof req.body === 'object' && 'remasterNow' in req.body
          ? Boolean((req.body as { remasterNow?: unknown }).remasterNow)
          : true;
      await orchestrator.updatePostProductionAndRemaster(payload, remasterNow);
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '母带后期调色混音失败',
      });
    }
  });

  const streamFileWithBoundedRanges = (
    req: express.Request,
    res: express.Response,
    opts: {
      filePath: string;
      mimeType: string;
      downloadFileName?: string | null;
      cspHeader?: string | null;
    }
  ) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(opts.filePath);
    } catch {
      res.status(404).json({ error: 'Media artifact not found' });
      return;
    }

    const total = stat.size;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', opts.mimeType);
    if (opts.cspHeader) {
      res.setHeader('Content-Security-Policy', opts.cspHeader);
    }
    if (opts.downloadFileName) {
      const cleanName = opts.downloadFileName
        .replace(/[\r\n"]/g, '_')
        .slice(0, 140);
      const asciiFallback =
        cleanName.replace(/[^\w.-]/g, '_').replace(/_+/g, '_') || 'media.bin';
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(
          cleanName
        )}`
      );
    }

    const rangeHeader = req.headers.range;
    const OPEN_RANGE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB per open-ended video stream slice (well below Cloud Run 32 MiB limit)
    const MAX_EXPLICIT_CHUNK_BYTES = 16 * 1024 * 1024;

    if (rangeHeader && total > 0) {
      const match = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
      if (match) {
        const startStr = match[1];
        const endStr = match[2];
        let start = startStr ? Number(startStr) : 0;
        let end = endStr
          ? Math.min(total - 1, Number(endStr))
          : Math.min(total - 1, start + OPEN_RANGE_CHUNK_BYTES - 1);

        if (!startStr && endStr) {
          // Suffix range: bytes=-500
          const suffixLen = Number(endStr);
          start = Math.max(0, total - suffixLen);
          end = total - 1;
        } else if (end - start + 1 > MAX_EXPLICIT_CHUNK_BYTES) {
          end = start + MAX_EXPLICIT_CHUNK_BYTES - 1;
        }

        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          start >= total ||
          start > end
        ) {
          res.status(416);
          res.setHeader('Content-Range', `bytes */${total}`);
          res.end();
          return;
        }

        const chunkLen = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunkLen));
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(opts.filePath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
          else res.destroy();
        });
        stream.pipe(res);
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const fullStream = fs.createReadStream(opts.filePath);
    fullStream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    fullStream.pipe(res);
  };

  let cachedExportZipMeta: {
    cacheKey: string;
    zipPath: string;
    fileName: string;
  } | null = null;

  app.get('/api/pipeline/export-post-zip', async (req, res) => {
    try {
      const snap = orchestrator.getSnapshot();
      const cacheKey = `${snap.project.id}:${snap.project.updatedAt}:${
        snap.project.synthesis?.ffmpegRenderedMp4Url ?? ''
      }`;

      if (
        !cachedExportZipMeta ||
        cachedExportZipMeta.cacheKey !== cacheKey ||
        !fs.existsSync(cachedExportZipMeta.zipPath)
      ) {
        const { buffer, fileName } = await orchestrator.exportPostProductionZip();
        const safeEp = snap.project.id.replace(/[^a-zA-Z0-9_-]/g, '_');
        const zipPath = path.join(
          orchestrator.mediaCache.directory,
          `export_bundle_${safeEp}.zip`
        );
        fs.writeFileSync(zipPath, buffer);
        cachedExportZipMeta = { cacheKey, zipPath, fileName };
      }

      streamFileWithBoundedRanges(req, res, {
        filePath: cachedExportZipMeta.zipPath,
        mimeType: 'application/zip',
        downloadFileName: cachedExportZipMeta.fileName,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '导出后期剪映工程包失败',
      });
    }
  });

  app.post('/api/pipeline/reset', (_req, res) => {
    try {
      orchestrator.resetToDefault();
      res.json(orchestrator.getSnapshot());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '重置流水线失败',
      });
    }
  });

  app.get('/api/pipeline/media/:fileName', (req, res) => {
    const resolved = orchestrator.mediaCache.resolveMediaFile(
      req.params.fileName
    );
    if (!resolved) {
      res.status(404).json({ error: 'Media artifact not found' });
      return;
    }
    const wantDownload =
      req.query.download === '1' || req.query.download === 'true';
    const rawCustomName =
      typeof req.query.filename === 'string' ? req.query.filename.trim() : '';
    const downloadFileName = wantDownload
      ? rawCustomName || path.basename(resolved.filePath)
      : null;

    streamFileWithBoundedRanges(req, res, {
      filePath: resolved.filePath,
      mimeType: resolved.mimeType,
      downloadFileName,
      cspHeader:
        resolved.mimeType === 'image/svg+xml'
          ? "default-src 'none'; style-src 'unsafe-inline'"
          : null,
    });
  });

  const distPath = path.join(ROOT_DIR, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distPath);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.use((_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
