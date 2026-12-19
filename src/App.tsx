import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Clapperboard,
  Download,
  FolderKanban,
  Workflow,
} from 'lucide-react';
import { CheatsheetReferenceView } from './components/CheatsheetReferenceView';
import { PackExplorerView } from './components/PackExplorerView';
import {
  PipelineStudioView,
  type IncomingScriptHandoff,
} from './components/PipelineStudioView';
import { PromptWorkbenchView } from './components/PromptWorkbenchView';
import type { WorkbenchImportShotInput } from './pipeline/types';
import type {
  CheatsheetPdfMeta,
  ClientSkillPack,
  WorkspaceSection,
} from './types';
import { formatBytes } from './utils/formatters';

interface PacksApiResponse {
  packs: ClientSkillPack[];
  cheatsheetPdf: CheatsheetPdfMeta;
}

const SECTION_META: Record<
  WorkspaceSection,
  { label: string; breadcrumb: string; subtitle: string }
> = {
  pipeline: {
    label: '自动化制片流水线',
    breadcrumb: '剧组工作区 / 自动化制片流水线',
    subtitle:
      '剧本 → 分镜 → 生图 → 生视频 → 配音 → 字幕 → 合成全链路调度，内置角色资产锁定卡、断点续跑、内容哈希缓存与单镜增量重做',
  },
  packs: {
    label: '技能包与剧本库',
    breadcrumb: '剧组工作区 / 技能包与剧本库',
    subtitle: '浏览编剧、分镜师、抽卡师、剪辑师五大压缩包内的全部 SKILL.md、完整剧本、Excel 表格与自动化脚本',
  },
  workbench: {
    label: '光影与镜头工作台',
    breadcrumb: '剧组工作区 / 光影与镜头工作台',
    subtitle: '按六要素结构拼装电影质感视频提示词，内置台词防崩与景别呼吸节奏检测',
  },
  cheatsheet: {
    label: '翻车速查与 PDF 讲义',
    breadcrumb: '剧组工作区 / 翻车速查与 PDF 讲义',
    subtitle: '25 页《AI 仿真人 · 光影 & 摄影机专题》结构化诊断速查与原版课件查阅',
  },
};

export const App: React.FC = () => {
  const [activeSection, setActiveSection] =
    useState<WorkspaceSection>('pipeline');
  const [packs, setPacks] = useState<ClientSkillPack[]>([]);
  const [selectedPackName, setSelectedPackName] = useState<string>('');
  const [pdfMeta, setPdfMeta] = useState<CheatsheetPdfMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [incomingScriptPayload, setIncomingScriptPayload] =
    useState<IncomingScriptHandoff | null>(null);
  const [crossModuleNotice, setCrossModuleNotice] = useState<string | null>(
    null
  );

  const handleSendScriptToPipeline = useCallback(
    (title: string, scriptText: string) => {
      setIncomingScriptPayload({
        id: `handoff-${Date.now()}`,
        title,
        scriptText,
      });
      setCrossModuleNotice(
        `已从技能包导入「${title}」内容至剧本拆镜框，核对后点击「按锁定卡拆解剧本为分镜」即可生成分镜表。`
      );
      setActiveSection('pipeline');
    },
    []
  );

  const handleConsumeIncomingScript = useCallback(() => {
    setIncomingScriptPayload(null);
  }, []);

  const handleImportShotsFromWorkbench = useCallback(
    async (
      shotsToImport: WorkbenchImportShotInput[],
      mode: 'append' | 'replace'
    ) => {
      const res = await fetch('/api/pipeline/import-workbench-shots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shots: shotsToImport, mode }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `导入失败 (${res.status})`);
      }
      setCrossModuleNotice(
        `已从光影与镜头工作台导入 ${shotsToImport.length} 个六要素镜头至当前剧集分镜矩阵，可直接启动并发流水线或单镜精修。`
      );
      setActiveSection('pipeline');
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch('/api/packs')
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`加载工作区资源失败 (${res.status})`);
        }
        return (await res.json()) as PacksApiResponse;
      })
      .then((data) => {
        if (!cancelled) {
          setPacks(data.packs);
          setPdfMeta(data.cheatsheetPdf);
          if (data.packs.length > 0) {
            setSelectedPackName(data.packs[0].archiveName);
          }
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : '加载异常');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const totalFilesCount = packs.reduce((sum, p) => sum + p.entryCount, 0);
  const totalSkillsCount = packs.reduce((sum, p) => sum + p.skillMdCount, 0);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Sidebar Navigation (260px) */}
      <aside className="w-full lg:w-64 lg:shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col justify-between">
        <div>
          <div className="px-5 py-4 border-b border-slate-200">
            <div className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
              AI 短剧技能工作台
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              自动化流水线 · {packs.length || 5} 套技能包 · {totalSkillsCount || 9} 份 SKILL
            </div>
          </div>

          <nav
            aria-label="主工作区导航"
            className="p-2.5 lg:p-3 grid grid-cols-2 sm:grid-cols-4 lg:flex lg:flex-col gap-1"
          >
            <button
              type="button"
              onClick={() => setActiveSection('pipeline')}
              className={`flex items-center justify-center lg:justify-start gap-1.5 lg:gap-2.5 px-2 lg:px-3 py-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'pipeline'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Workflow className="h-3.5 w-3.5 lg:h-4 lg:w-4 shrink-0" />
              <span className="truncate">自动化流水线</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('packs')}
              className={`flex items-center justify-center lg:justify-start gap-1.5 lg:gap-2.5 px-2 lg:px-3 py-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'packs'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <FolderKanban className="h-3.5 w-3.5 lg:h-4 lg:w-4 shrink-0" />
              <span className="truncate">技能包与剧本</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('workbench')}
              className={`flex items-center justify-center lg:justify-start gap-1.5 lg:gap-2.5 px-2 lg:px-3 py-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'workbench'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5 lg:h-4 lg:w-4 shrink-0" />
              <span className="truncate">光影镜头台</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('cheatsheet')}
              className={`flex items-center justify-center lg:justify-start gap-1.5 lg:gap-2.5 px-2 lg:px-3 py-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'cheatsheet'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 lg:h-4 lg:w-4 shrink-0" />
              <span className="truncate">翻车速查表</span>
            </button>
          </nav>

          {/* Direct Pack Quick Jump on Desktop */}
          {packs.length > 0 && (
            <div className="hidden lg:block px-4 pt-4 pb-2">
              <div className="text-xs font-semibold text-slate-500 px-2 mb-2">
                按剧组岗位直达
              </div>
              <div className="space-y-0.5">
                {packs.map((pack) => {
                  const isCurrent =
                    activeSection === 'packs' && pack.archiveName === selectedPackName;
                  return (
                    <button
                      key={pack.archiveName}
                      type="button"
                      onClick={() => {
                        setSelectedPackName(pack.archiveName);
                        setActiveSection('packs');
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded-md text-xs transition-colors flex items-center justify-between gap-2 ${
                        isCurrent
                          ? 'bg-slate-100 text-slate-950 font-semibold'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <span className="truncate">{pack.title}</span>
                      <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                        {pack.entryCount}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Quiet Repository Summary Footer in Sidebar */}
        <div className="hidden lg:block p-4 border-t border-slate-200 text-xs text-slate-500 space-y-1.5">
          <div className="font-medium text-slate-700">仓库资源完整性</div>
          <div className="tabular-nums">
            已索引 {totalFilesCount} 项内部文件
          </div>
          {pdfMeta && (
            <div className="tabular-nums">
              速查讲义：{formatBytes(pdfMeta.sizeBytes)}
            </div>
          )}
        </div>
      </aside>

      {/* Main Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on Left, 1 Primary Action on Right */}
        <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between gap-8">
          <div className="text-sm font-medium text-slate-700 truncate">
            {SECTION_META[activeSection].breadcrumb}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <a
              href="/api/raw/light-camera-cheatsheet.pdf?download=1"
              download="light-camera-cheatsheet.pdf"
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>下载光影速查手册</span>
            </a>
          </div>
        </header>

        {/* Main Workspace Container */}
        <main className="flex-1 p-6 max-w-7xl w-full mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {SECTION_META[activeSection].label}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {SECTION_META[activeSection].subtitle}
            </p>
          </div>

          {activeSection === 'pipeline' ? (
            <PipelineStudioView
              incomingScriptPayload={incomingScriptPayload}
              onConsumeIncomingScript={handleConsumeIncomingScript}
              crossModuleNotice={crossModuleNotice}
              onDismissCrossModuleNotice={() => setCrossModuleNotice(null)}
            />
          ) : loading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 animate-pulse">
              <div className="h-28 bg-white border border-slate-200 rounded-lg" />
              <div className="h-28 bg-white border border-slate-200 rounded-lg" />
              <div className="h-28 bg-white border border-slate-200 rounded-lg" />
            </div>
          ) : loadError ? (
            <div className="bg-white border border-red-200 rounded-lg p-6 text-sm text-red-700">
              {loadError}
            </div>
          ) : activeSection === 'packs' ? (
            <PackExplorerView
              packs={packs}
              selectedPackName={selectedPackName}
              onSelectPack={setSelectedPackName}
              onSendToPipeline={handleSendScriptToPipeline}
            />
          ) : activeSection === 'workbench' ? (
            <PromptWorkbenchView
              onImportShotsToPipeline={handleImportShotsFromWorkbench}
            />
          ) : (
            <CheatsheetReferenceView pdfMeta={pdfMeta} />
          )}
        </main>
      </div>
    </div>
  );
};

export default App;
