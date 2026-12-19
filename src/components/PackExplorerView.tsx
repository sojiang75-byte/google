import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  Image as ImageIcon,
  Search,
  Wand2,
} from 'lucide-react';
import type {
  ClientArchiveEntryMeta,
  ClientEntryContent,
  ClientSkillPack,
} from '../types';
import {
  describeFileKind,
  formatBytes,
  parseMarkdownBlocks,
  stripYamlFrontmatter,
} from '../utils/formatters';

interface PackExplorerViewProps {
  packs: ClientSkillPack[];
  selectedPackName: string;
  onSelectPack: (archiveName: string) => void;
  onSendToPipeline?: (title: string, scriptText: string) => void;
}

function renderInlineEmphasis(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[13px] text-slate-800"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const PackExplorerView: React.FC<PackExplorerViewProps> = ({
  packs,
  selectedPackName,
  onSelectPack,
  onSendToPipeline,
}) => {
  const [fileQuery, setFileQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'skill' | 'docs' | 'assets'>('all');
  const [selectedEntryId, setSelectedEntryId] = useState<string>('');
  const [entryContent, setEntryContent] = useState<ClientEntryContent | null>(null);
  const [loadingEntry, setLoadingEntry] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [rawViewMode, setRawViewMode] = useState(false);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activePack = useMemo(
    () => packs.find((p) => p.archiveName === selectedPackName) ?? packs[0],
    [packs, selectedPackName]
  );

  const filteredEntries = useMemo(() => {
    if (!activePack) return [];
    const q = fileQuery.trim().toLowerCase();
    return activePack.entries.filter((entry) => {
      if (kindFilter === 'skill' && !entry.displayName.toLowerCase().endsWith('skill.md')) {
        return false;
      }
      if (
        kindFilter === 'docs' &&
        entry.kind !== 'markdown' &&
        entry.kind !== 'docx' &&
        entry.kind !== 'xlsx'
      ) {
        return false;
      }
      if (
        kindFilter === 'assets' &&
        entry.kind !== 'code' &&
        entry.kind !== 'json' &&
        entry.kind !== 'cube' &&
        entry.kind !== 'image' &&
        entry.kind !== 'zip'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.virtualPath.toLowerCase().includes(q) ||
        entry.displayName.toLowerCase().includes(q)
      );
    });
  }, [activePack, fileQuery, kindFilter]);

  useEffect(() => {
    if (!activePack || activePack.entries.length === 0) return;
    const stillExists = activePack.entries.some((e) => e.id === selectedEntryId);
    if (!stillExists) {
      const preferred =
        activePack.entries.find((e) => e.displayName === '先读我.md') ??
        activePack.entries.find((e) => e.displayName.toLowerCase() === 'skill.md') ??
        activePack.entries[0];
      setSelectedEntryId(preferred.id);
    }
  }, [activePack, selectedEntryId]);

  useEffect(() => {
    if (!selectedEntryId) return;
    let cancelled = false;
    setLoadingEntry(true);
    setEntryError(null);
    setActiveSheetIdx(0);

    fetch(`/api/entry?id=${encodeURIComponent(selectedEntryId)}`)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`读取文件失败 (${res.status})`);
        }
        return (await res.json()) as ClientEntryContent;
      })
      .then((data) => {
        if (!cancelled) {
          setEntryContent(data);
          setLoadingEntry(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setEntryError(err instanceof Error ? err.message : '读取文件异常');
          setLoadingEntry(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedEntryId]);

  const handleCopyText = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(tag);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Fallback textarea copy
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedId(tag);
      window.setTimeout(() => setCopiedId(null), 1800);
    }
  };

  const renderEntryIcon = (entry: ClientArchiveEntryMeta) => {
    if (entry.kind === 'xlsx') return <FileSpreadsheet className="h-4 w-4 text-slate-500 shrink-0" />;
    if (entry.kind === 'code' || entry.kind === 'json') {
      return <FileCode className="h-4 w-4 text-slate-500 shrink-0" />;
    }
    if (entry.kind === 'image') return <ImageIcon className="h-4 w-4 text-slate-500 shrink-0" />;
    if (entry.kind === 'zip') return <FolderArchive className="h-4 w-4 text-slate-500 shrink-0" />;
    return <FileText className="h-4 w-4 text-slate-500 shrink-0" />;
  };

  const parsedMd = useMemo(() => {
    if (!entryContent?.textContent || entryContent.kind !== 'markdown') return null;
    const { frontmatter, body } = stripYamlFrontmatter(entryContent.textContent);
    return {
      frontmatter,
      blocks: parseMarkdownBlocks(body),
    };
  }, [entryContent]);

  if (!activePack) {
    return (
      <div className="border border-slate-200 bg-white p-8 rounded-lg text-sm text-slate-600">
        当前工作区未检测到技能包压缩文件。
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Five Skill Packs Selector Grid */}
      <section aria-label="技能包列表">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {packs.map((pack) => {
            const isSelected = pack.archiveName === activePack.archiveName;
            return (
              <button
                key={pack.archiveName}
                type="button"
                onClick={() => onSelectPack(pack.archiveName)}
                className={`text-left p-4 rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${
                  isSelected
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300 hover:bg-slate-50/70'
                }`}
              >
                <div
                  className={`text-xs flex items-center gap-1.5 ${
                    isSelected ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  <span>{pack.roleBadge}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatBytes(pack.sizeBytes)}</span>
                </div>
                <div className="mt-1.5 text-sm font-semibold leading-snug line-clamp-1">
                  {pack.title}
                </div>
                <div
                  className={`mt-2 text-xs flex items-center gap-1.5 tabular-nums ${
                    isSelected ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  <span>{pack.skillMdCount} 份 SKILL</span>
                  <span aria-hidden="true">·</span>
                  <span>共 {pack.entryCount} 项文件</span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Pack Header Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{activePack.roleBadge}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{activePack.archiveName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatBytes(activePack.sizeBytes)}</span>
          </div>
          <h2 className="text-lg font-semibold text-slate-900">{activePack.title}</h2>
          <p className="text-sm text-slate-600 leading-relaxed">{activePack.description}</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <a
            href={`/api/raw/${encodeURIComponent(activePack.archiveName)}`}
            download={activePack.archiveName}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>下载完整压缩包 (.zip)</span>
          </a>
        </div>
      </section>

      {/* Split Workspace: File Tree + Inspector */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left File Tree (4 cols) */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <label htmlFor="pack-file-search" className="sr-only">
                搜索包内文件
              </label>
              <input
                id="pack-file-search"
                type="search"
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
                placeholder="筛选 SKILL.md、剧本、脚本或表格..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-900 focus:bg-white"
              />
            </div>

            <div
              role="tablist"
              aria-label="文件类型筛选"
              className="flex items-center gap-1 p-1 bg-slate-100 rounded-md"
            >
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'skill', label: '核心 SKILL' },
                  { id: 'docs', label: '剧本与文档' },
                  { id: 'assets', label: '脚本与素材' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={kindFilter === tab.id}
                  onClick={() => setKindFilter(tab.id)}
                  className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    kindFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[640px] overflow-y-auto divide-y divide-slate-100">
            {filteredEntries.length === 0 ? (
              <div className="p-6 text-center space-y-3">
                <p className="text-sm text-slate-500">没有匹配当前筛选条件的包内文件。</p>
                <button
                  type="button"
                  onClick={() => {
                    setFileQuery('');
                    setKindFilter('all');
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  重置筛选条件
                </button>
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const active = entry.id === selectedEntryId;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedEntryId(entry.id)}
                    className={`w-full text-left px-4 py-3 flex items-start gap-3 transition-colors ${
                      active ? 'bg-slate-100/90 text-slate-950' : 'hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="mt-0.5">{renderEntryIcon(entry)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">{entry.displayName}</div>
                      <div className="mt-0.5 text-xs text-slate-500 truncate font-mono">
                        {entry.virtualPath}
                      </div>
                      <div className="mt-1 text-xs text-slate-500 flex items-center gap-1.5">
                        <span>{describeFileKind(entry.kind)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatBytes(entry.sizeBytes)}</span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right File Content Viewer (8 cols) */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden min-h-[540px] flex flex-col">
          {loadingEntry ? (
            <div className="p-8 space-y-4 animate-pulse">
              <div className="h-5 w-48 bg-slate-200 rounded" />
              <div className="h-4 w-80 bg-slate-100 rounded" />
              <div className="h-64 bg-slate-100 rounded mt-6" />
            </div>
          ) : entryError ? (
            <div className="p-8 text-sm text-red-700 space-y-2">
              <p className="font-medium">文件加载失败</p>
              <p>{entryError}</p>
            </div>
          ) : entryContent ? (
            <>
              {/* Viewer Toolbar */}
              <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    {entryContent.displayName}
                  </div>
                  <div className="text-xs text-slate-500 flex items-center gap-1.5 font-mono truncate">
                    <span className="truncate">{entryContent.virtualPath}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums shrink-0">
                      {formatBytes(entryContent.sizeBytes)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {entryContent.kind === 'markdown' && entryContent.textContent && (
                    <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md">
                      <button
                        type="button"
                        onClick={() => setRawViewMode(false)}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          !rawViewMode
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        排版视图
                      </button>
                      <button
                        type="button"
                        onClick={() => setRawViewMode(true)}
                        className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          rawViewMode
                            ? 'bg-white text-slate-900 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Markdown 源码
                      </button>
                    </div>
                  )}

                  {entryContent.textContent && onSendToPipeline && (
                    <button
                      type="button"
                      onClick={() => {
                        const raw = entryContent.textContent ?? '';
                        const bodyText =
                          entryContent.kind === 'markdown'
                            ? stripYamlFrontmatter(raw).body.trim()
                            : raw.trim();
                        onSendToPipeline(entryContent.displayName, bodyText || raw);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      <span>送入流水线拆镜</span>
                    </button>
                  )}

                  {entryContent.textContent && (
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyText(entryContent.textContent ?? '', entryContent.id)
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {copiedId === entryContent.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          <span>已复制全文</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>复制全文</span>
                        </>
                      )}
                    </button>
                  )}

                  <a
                    href={`/api/entry/download?id=${encodeURIComponent(entryContent.id)}`}
                    download={entryContent.displayName}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>下载单文件</span>
                  </a>
                </div>
              </div>

              {/* Viewer Body */}
              <div className="p-6 flex-1 overflow-auto max-h-[680px]">
                {entryContent.kind === 'markdown' && entryContent.textContent && !rawViewMode && parsedMd ? (
                  <article className="space-y-4 max-w-3xl text-[15px] leading-relaxed text-slate-700">
                    {parsedMd.frontmatter && (
                      <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1">
                        {Object.entries(parsedMd.frontmatter).map(([k, v]) => (
                          <div key={k} className="flex items-baseline gap-2">
                            <span className="font-mono font-semibold text-slate-800 shrink-0">
                              {k}:
                            </span>
                            <span>{v}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {parsedMd.blocks.map((block, bIdx) => {
                      if (block.type === 'heading') {
                        if (block.level === 1) {
                          return (
                            <h1
                              key={bIdx}
                              className="text-2xl font-bold text-slate-900 pt-2 tracking-tight"
                            >
                              {block.content}
                            </h1>
                          );
                        }
                        if (block.level === 2) {
                          return (
                            <h2
                              key={bIdx}
                              className="text-lg font-semibold text-slate-900 pt-4 pb-1 border-b border-slate-100"
                            >
                              {block.content}
                            </h2>
                          );
                        }
                        return (
                          <h3 key={bIdx} className="text-base font-semibold text-slate-900 pt-2">
                            {block.content}
                          </h3>
                        );
                      }

                      if (block.type === 'hr') {
                        return <hr key={bIdx} className="border-slate-200 my-4" />;
                      }

                      if (block.type === 'code') {
                        return (
                          <pre
                            key={bIdx}
                            className="p-4 rounded-md bg-slate-900 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto whitespace-pre-wrap"
                          >
                            {block.content}
                          </pre>
                        );
                      }

                      if (block.type === 'blockquote') {
                        return (
                          <blockquote
                            key={bIdx}
                            className="p-3.5 rounded-md bg-slate-50 border border-slate-200 text-sm text-slate-700 whitespace-pre-line"
                          >
                            {renderInlineEmphasis(block.content ?? '')}
                          </blockquote>
                        );
                      }

                      if (block.type === 'list' && block.items) {
                        return (
                          <ul key={bIdx} className="list-disc pl-5 space-y-1.5">
                            {block.items.map((item, iIdx) => (
                              <li key={iIdx}>{renderInlineEmphasis(item)}</li>
                            ))}
                          </ul>
                        );
                      }

                      if (block.type === 'table' && block.headers && block.rows) {
                        return (
                          <div
                            key={bIdx}
                            className="overflow-x-auto border border-slate-200 rounded-md"
                          >
                            <table className="min-w-full text-left text-xs">
                              <thead className="bg-slate-50 border-b border-slate-200 text-slate-900 font-semibold">
                                <tr>
                                  {block.headers.map((h, hIdx) => (
                                    <th key={hIdx} className="px-3 py-2.5">
                                      {h}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {block.rows.map((r, rIdx) => (
                                  <tr key={rIdx} className="hover:bg-slate-50/70">
                                    {r.map((cell, cIdx) => (
                                      <td key={cIdx} className="px-3 py-2 text-slate-700 align-top">
                                        {renderInlineEmphasis(cell)}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                      }

                      return (
                        <p key={bIdx} className="leading-relaxed">
                          {renderInlineEmphasis(block.content ?? '')}
                        </p>
                      );
                    })}
                  </article>
                ) : entryContent.textContent ? (
                  <div className="space-y-3">
                    {entryContent.truncated && (
                      <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
                        当前为长文件在线预览片段，如需查阅完整内容可点击右上角「下载单文件」。
                      </div>
                    )}
                    <pre className="p-4 rounded-md bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-x-auto whitespace-pre-wrap">
                      {entryContent.textContent}
                    </pre>
                  </div>
                ) : entryContent.kind === 'xlsx' && entryContent.sheets ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3">
                      {entryContent.sheets.map((sheet, idx) => (
                        <button
                          key={sheet.sheetName}
                          type="button"
                          onClick={() => setActiveSheetIdx(idx)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeSheetIdx === idx
                              ? 'bg-slate-900 text-white'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          }`}
                        >
                          {sheet.sheetName}
                        </button>
                      ))}
                    </div>

                    {entryContent.sheets[activeSheetIdx] && (
                      <div className="overflow-x-auto border border-slate-200 rounded-md">
                        <table className="min-w-full text-left text-xs tabular-nums">
                          <tbody className="divide-y divide-slate-100">
                            {entryContent.sheets[activeSheetIdx].rows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className={
                                  rIdx === 0
                                    ? 'bg-slate-50 font-semibold text-slate-900'
                                    : 'hover:bg-slate-50/70 text-slate-700'
                                }
                              >
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="px-3 py-2 border-r border-slate-100 last:border-r-0 max-w-xs align-top"
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ) : entryContent.kind === 'image' && entryContent.imageDataUrl ? (
                  <div className="flex flex-col items-center justify-center p-4 bg-slate-50 border border-slate-200 rounded-md">
                    <img
                      src={entryContent.imageDataUrl}
                      alt={entryContent.displayName}
                      referrerPolicy="no-referrer"
                      className="max-h-[480px] w-auto rounded shadow-xs object-contain"
                    />
                  </div>
                ) : (
                  <div className="p-8 text-center space-y-3 border border-slate-200 rounded-md bg-slate-50">
                    <p className="text-sm font-medium text-slate-900">
                      {entryContent.displayName}（可下载子技能包或二进制资产）
                    </p>
                    <p className="text-xs text-slate-600 max-w-md mx-auto">
                      如果是 Claude 技能压缩包（.zip），可直接下载后在 claude.ai「自定义 → 技能」里单独上传，无需再次解压外层文件。
                    </p>
                    <div>
                      <a
                        href={`/api/entry/download?id=${encodeURIComponent(entryContent.id)}`}
                        download={entryContent.displayName}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>立即下载 {entryContent.displayName}</span>
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
};
