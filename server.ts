import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  readArchiveEntryBuffer,
  readArchiveEntryContent,
  scanAllSkillPacks,
} from './src/utils/archiveParser.ts';

const ROOT_DIR = process.cwd();
const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.use(express.json());

  let cachedPacks = scanAllSkillPacks(ROOT_DIR);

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
    const targetPath = path.join(ROOT_DIR, safeName);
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
