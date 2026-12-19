import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import iconv from 'iconv-lite';

export type ArchiveFileKind =
  | 'markdown'
  | 'code'
  | 'json'
  | 'docx'
  | 'xlsx'
  | 'image'
  | 'cube'
  | 'zip'
  | 'binary';

export interface ArchiveEntryMeta {
  id: string;
  archiveName: string;
  virtualPath: string;
  displayName: string;
  parentNestedZip: string | null;
  sizeBytes: number;
  kind: ArchiveFileKind;
}

export interface SkillPackSummary {
  archiveName: string;
  title: string;
  roleBadge: string;
  stageOrder: number;
  description: string;
  sizeBytes: number;
  entryCount: number;
  skillMdCount: number;
  entries: ArchiveEntryMeta[];
}

export interface XlsxSheetPreview {
  sheetName: string;
  rows: string[][];
}

export interface ArchiveFileContentResponse {
  id: string;
  archiveName: string;
  virtualPath: string;
  displayName: string;
  kind: ArchiveFileKind;
  sizeBytes: number;
  textContent?: string;
  sheets?: XlsxSheetPreview[];
  imageDataUrl?: string;
  truncated?: boolean;
}

const PACK_METADATA: Record<
  string,
  { title: string; roleBadge: string; stageOrder: number; description: string }
> = {
  'AI短剧剧本技能包.zip': {
    title: 'AI 短剧剧本技能包',
    roleBadge: '岗位 01 · 编剧',
    stageOrder: 1,
    description:
      '包含短剧总编剧、电影短片编剧、H3 剧本与分镜三套核心技能，以及《借我一天》与《铁血人生》1-69 集完整剧本样本。',
  },
  '短剧分镜师.zip': {
    title: '短剧分镜师技能包',
    roleBadge: '岗位 02 · 分镜师',
    stageOrder: 2,
    description:
      '五步分镜工作流：问清规格、锁定全场站位与轴线、按切镜规则拆镜头算时长、自检并合成 5-15 秒视频素材段落。',
  },
  'AI短剧抽卡技能包.zip': {
    title: 'AI 短剧抽卡技能包',
    roleBadge: '岗位 03 · 抽卡师',
    stageOrder: 3,
    description:
      '跨模型（H3 / Seedance 2.5 / 可灵）七层视频提示词写法、本剧锁定卡机制、废片按层诊断与抽卡记录统计表。',
  },
  'AI短剧后期剪辑技能包.zip': {
    title: 'AI 短剧后期剪辑技能包',
    roleBadge: '岗位 04 · 剪辑师',
    stageOrder: 4,
    description:
      '素材体检、响度拉齐与混音、剪映操作对照、暖调 LUT 调色文件、片名卡模板及 Python 批量裁切渲染脚本。',
  },
  'AI短剧技能包-文章版.zip': {
    title: 'AI 短剧技能包（文章实战版）',
    roleBadge: '全流程 · 快速跑通',
    stageOrder: 5,
    description:
      '配套《用 Claude + H3 一个人拍 AI 短剧》实战教程的三步闭环技能：定画风写剧本、拆资产提示词、H3 工作流出片。',
  },
};

function isValidUtf8(buf: Buffer): boolean {
  let i = 0;
  while (i < buf.length) {
    const byte = buf[i];
    if (byte <= 0x7f) {
      i += 1;
    } else if (byte >= 0xc2 && byte <= 0xdf) {
      if (i + 1 >= buf.length || (buf[i + 1] & 0xc0) !== 0x80) return false;
      i += 2;
    } else if (byte >= 0xe0 && byte <= 0xef) {
      if (
        i + 2 >= buf.length ||
        (buf[i + 1] & 0xc0) !== 0x80 ||
        (buf[i + 2] & 0xc0) !== 0x80
      ) {
        return false;
      }
      i += 3;
    } else if (byte >= 0xf0 && byte <= 0xf4) {
      if (
        i + 3 >= buf.length ||
        (buf[i + 1] & 0xc0) !== 0x80 ||
        (buf[i + 2] & 0xc0) !== 0x80 ||
        (buf[i + 3] & 0xc0) !== 0x80
      ) {
        return false;
      }
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

export function decodeZipEntryName(entry: AdmZip.IZipEntry): string {
  const raw = entry.rawEntryName;
  if (!raw || raw.length === 0) {
    return entry.entryName;
  }
  if ((entry.header.flags & 0x800) !== 0 || isValidUtf8(raw)) {
    return raw.toString('utf8');
  }
  return iconv.decode(raw, 'gbk');
}

export function detectFileKind(filePath: string): ArchiveFileKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'markdown';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.py') || lower.endsWith('.html') || lower.endsWith('.js') || lower.endsWith('.ts') || lower.endsWith('.sh')) {
    return 'code';
  }
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp')) {
    return 'image';
  }
  if (lower.endsWith('.cube')) return 'cube';
  if (lower.endsWith('.zip')) return 'zip';
  return 'binary';
}

export function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#(\d+);/g, (match, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : match;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : match;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function extractDocxText(buffer: Buffer, maxChars = 65000): {
  text: string;
  truncated: boolean;
} {
  const zip = new AdmZip(buffer);
  const docEntry = zip.getEntry('word/document.xml');
  if (!docEntry) {
    return { text: '无法解析 Word 文档内容（未找到 word/document.xml）。', truncated: false };
  }
  const xml = docEntry.getData().toString('utf8');
  const paragraphs: string[] = [];
  const pRegex = /<w:p[\s>][\s\S]*?<\/w:p>/g;
  let pMatch: RegExpExecArray | null = pRegex.exec(xml);
  while (pMatch !== null) {
    const pBlock = pMatch[0];
    const tRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
    let line = '';
    let tMatch: RegExpExecArray | null = tRegex.exec(pBlock);
    while (tMatch !== null) {
      line += decodeXmlEntities(tMatch[1]);
      tMatch = tRegex.exec(pBlock);
    }
    if (line.trim().length > 0) {
      paragraphs.push(line.trim());
    }
    pMatch = pRegex.exec(xml);
  }
  const full = paragraphs.join('\n\n');
  if (full.length > maxChars) {
    return { text: full.slice(0, maxChars), truncated: true };
  }
  return { text: full, truncated: false };
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

export function extractXlsxPreview(buffer: Buffer): XlsxSheetPreview[] {
  const zip = new AdmZip(buffer);
  const sharedStrings: string[] = [];
  const ssEntry = zip.getEntry('xl/sharedStrings.xml');
  if (ssEntry) {
    const ssXml = ssEntry.getData().toString('utf8');
    const siRegex = /<si[\s>]([\s\S]*?)<\/si>/g;
    let siMatch: RegExpExecArray | null = siRegex.exec(ssXml);
    while (siMatch !== null) {
      const block = siMatch[1];
      const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
      let cellStr = '';
      let tMatch: RegExpExecArray | null = tRegex.exec(block);
      while (tMatch !== null) {
        cellStr += decodeXmlEntities(tMatch[1]);
        tMatch = tRegex.exec(block);
      }
      sharedStrings.push(cellStr);
      siMatch = siRegex.exec(ssXml);
    }
  }

  const sheetNames: string[] = [];
  const wbEntry = zip.getEntry('xl/workbook.xml');
  if (wbEntry) {
    const wbXml = wbEntry.getData().toString('utf8');
    const shRegex = /<sheet\b[^>]*\bname="([^"]+)"[^>]*\/?>/g;
    let shMatch: RegExpExecArray | null = shRegex.exec(wbXml);
    while (shMatch !== null) {
      sheetNames.push(decodeXmlEntities(shMatch[1]));
      shMatch = shRegex.exec(wbXml);
    }
  }

  const previews: XlsxSheetPreview[] = [];
  const sheetEntries = zip
    .getEntries()
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.entryName))
    .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));

  sheetEntries.forEach((entry, sIdx) => {
    const xml = entry.getData().toString('utf8');
    const rows: string[][] = [];
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rMatch: RegExpExecArray | null = rowRegex.exec(xml);
    while (rMatch !== null && rows.length < 60) {
      const rowBlock = rMatch[1];
      const rowCells: string[] = [];
      const cRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cMatch: RegExpExecArray | null = cRegex.exec(rowBlock);
      while (cMatch !== null) {
        const attrs = cMatch[1];
        const inner = cMatch[2];
        const refMatch = /\br="([A-Z]+)\d+"/.exec(attrs);
        const typeMatch = /\bt="([^"]+)"/.exec(attrs);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : rowCells.length;
        let val = '';

        if (typeMatch && typeMatch[1] === 'inlineStr') {
          const tMatch = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(inner);
          val = tMatch ? decodeXmlEntities(tMatch[1]) : '';
        } else {
          const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
          const rawVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          if (typeMatch && typeMatch[1] === 's') {
            const strIdx = Number.parseInt(rawVal, 10);
            val = Number.isNaN(strIdx) ? rawVal : (sharedStrings[strIdx] ?? rawVal);
          } else {
            val = rawVal;
          }
        }

        while (rowCells.length <= colIdx && colIdx < 20) {
          rowCells.push('');
        }
        if (colIdx < 20) {
          rowCells[colIdx] = val.trim();
        }
        cMatch = cRegex.exec(rowBlock);
      }

      if (rowCells.some((c) => c.length > 0)) {
        rows.push(rowCells);
      }
      rMatch = rowRegex.exec(xml);
    }

    previews.push({
      sheetName: sheetNames[sIdx] ?? `工作表 ${sIdx + 1}`,
      rows,
    });
  });

  return previews;
}

export function scanAllSkillPacks(rootDir: string): SkillPackSummary[] {
  const files = fs
    .readdirSync(rootDir)
    .filter((f) => f.endsWith('.zip') && fs.statSync(path.join(rootDir, f)).isFile());

  const packs: SkillPackSummary[] = files.map((archiveName) => {
    const fullPath = path.join(rootDir, archiveName);
    const stat = fs.statSync(fullPath);
    const zip = new AdmZip(fullPath);
    const entries: ArchiveEntryMeta[] = [];

    const topEntries = zip.getEntries();
    const topFolderNames = new Set<string>();
    for (const entry of topEntries) {
      const decoded = decodeZipEntryName(entry);
      if (entry.isDirectory || decoded.endsWith('/')) {
        const parts = decoded.split('/').filter(Boolean);
        if (parts.length >= 2) {
          topFolderNames.add(parts[1]);
        }
      }
    }

    for (const entry of topEntries) {
      const decodedPath = decodeZipEntryName(entry);
      if (entry.isDirectory || decodedPath.endsWith('/') || decodedPath.includes('__MACOSX')) {
        continue;
      }

      const kind = detectFileKind(decodedPath);
      const baseName = path.posix.basename(decodedPath);

      if (kind === 'zip') {
        const zipStem = baseName.replace(/\.zip$/i, '');
        // Always list the downloadable nested zip itself
        entries.push({
          id: `${archiveName}::${decodedPath}`,
          archiveName,
          virtualPath: decodedPath,
          displayName: baseName,
          parentNestedZip: null,
          sizeBytes: entry.header.size,
          kind: 'zip',
        });

        // If this nested zip is NOT already unpacked as a sibling folder (e.g. duanju-zongbianju.zip),
        // inspect its internal files so users can read SKILL.md & references directly!
        if (!topFolderNames.has(zipStem)) {
          try {
            const nestedBuf = entry.getData();
            const nestedZip = new AdmZip(nestedBuf);
            for (const nEntry of nestedZip.getEntries()) {
              const nDecoded = decodeZipEntryName(nEntry);
              if (
                nEntry.isDirectory ||
                nDecoded.endsWith('/') ||
                nDecoded.includes('__MACOSX')
              ) {
                continue;
              }
              entries.push({
                id: `${archiveName}::${decodedPath}::${nDecoded}`,
                archiveName,
                virtualPath: `${baseName}/${nDecoded}`,
                displayName: path.posix.basename(nDecoded),
                parentNestedZip: decodedPath,
                sizeBytes: nEntry.header.size,
                kind: detectFileKind(nDecoded),
              });
            }
          } catch {
            // Skip malformed nested zip
          }
        }
      } else {
        entries.push({
          id: `${archiveName}::${decodedPath}`,
          archiveName,
          virtualPath: decodedPath,
          displayName: baseName,
          parentNestedZip: null,
          sizeBytes: entry.header.size,
          kind,
        });
      }
    }

    const meta = PACK_METADATA[archiveName] ?? {
      title: archiveName.replace(/\.zip$/i, ''),
      roleBadge: '技能资源包',
      stageOrder: 99,
      description: 'AI 短剧制作技能与参考模板压缩包。',
    };

    const skillMdCount = entries.filter((e) =>
      e.displayName.toLowerCase().endsWith('skill.md')
    ).length;

    return {
      archiveName,
      title: meta.title,
      roleBadge: meta.roleBadge,
      stageOrder: meta.stageOrder,
      description: meta.description,
      sizeBytes: stat.size,
      entryCount: entries.length,
      skillMdCount,
      entries,
    };
  });

  return packs.sort((a, b) => a.stageOrder - b.stageOrder);
}

export function readArchiveEntryBuffer(
  rootDir: string,
  entryId: string
): {
  buffer: Buffer;
  archiveName: string;
  virtualPath: string;
  displayName: string;
  kind: ArchiveFileKind;
} | null {
  const parts = entryId.split('::');
  if (parts.length < 2) return null;

  const archiveName = path.basename(parts[0]);
  const fullArchivePath = path.join(rootDir, archiveName);
  if (!fs.existsSync(fullArchivePath) || !archiveName.endsWith('.zip')) {
    return null;
  }

  const outerZip = new AdmZip(fullArchivePath);

  if (parts.length === 2) {
    const targetPath = parts[1];
    const found = outerZip
      .getEntries()
      .find((e) => !e.isDirectory && decodeZipEntryName(e) === targetPath);
    if (!found) return null;
    return {
      buffer: found.getData(),
      archiveName,
      virtualPath: targetPath,
      displayName: path.posix.basename(targetPath),
      kind: detectFileKind(targetPath),
    };
  }

  if (parts.length === 3) {
    const [, nestedZipPath, innerTargetPath] = parts;
    const outerFound = outerZip
      .getEntries()
      .find((e) => !e.isDirectory && decodeZipEntryName(e) === nestedZipPath);
    if (!outerFound) return null;
    const nestedZip = new AdmZip(outerFound.getData());
    const innerFound = nestedZip
      .getEntries()
      .find((e) => !e.isDirectory && decodeZipEntryName(e) === innerTargetPath);
    if (!innerFound) return null;
    return {
      buffer: innerFound.getData(),
      archiveName,
      virtualPath: `${path.posix.basename(nestedZipPath)}/${innerTargetPath}`,
      displayName: path.posix.basename(innerTargetPath),
      kind: detectFileKind(innerTargetPath),
    };
  }

  return null;
}

export function readArchiveEntryContent(
  rootDir: string,
  entryId: string
): ArchiveFileContentResponse | null {
  const resolved = readArchiveEntryBuffer(rootDir, entryId);
  if (!resolved) return null;

  const { buffer, archiveName, virtualPath, displayName, kind } = resolved;
  const base: ArchiveFileContentResponse = {
    id: entryId,
    archiveName,
    virtualPath,
    displayName,
    kind,
    sizeBytes: buffer.length,
  };

  if (kind === 'markdown' || kind === 'code' || kind === 'json') {
    const str = isValidUtf8(buffer) ? buffer.toString('utf8') : iconv.decode(buffer, 'gbk');
    return { ...base, textContent: str };
  }

  if (kind === 'cube') {
    const str = buffer.toString('utf8');
    const previewLines = str.split(/\r?\n/).slice(0, 45).join('\n');
    return {
      ...base,
      textContent: `${previewLines}\n\n# ... (3D LUT 数据共 ${buffer.length.toLocaleString()} 字节，可点击右上角下载完整 .cube 调色文件导入剪映 / Premiere / DaVinci)`,
      truncated: true,
    };
  }

  if (kind === 'docx') {
    const extracted = extractDocxText(buffer);
    return {
      ...base,
      textContent: extracted.text,
      truncated: extracted.truncated,
    };
  }

  if (kind === 'xlsx') {
    return {
      ...base,
      sheets: extractXlsxPreview(buffer),
    };
  }

  if (kind === 'image') {
    const lower = displayName.toLowerCase();
    const mime = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/jpeg';
    return {
      ...base,
      imageDataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
    };
  }

  return base;
}
