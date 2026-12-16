import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Search } from 'lucide-react';
import {
  CAMERA_ANGLES,
  CAMERA_MOVEMENTS,
  FOCAL_LENGTHS,
  LIGHT_DIRECTIONS,
  SCENE_LIGHT_PRESETS,
  SHOT_COMBO_TEMPLATES,
  SHOT_SIZES,
  TROUBLESHOOT_ENTRIES,
} from '../data/cheatsheetData';
import type { CheatsheetPdfMeta } from '../types';
import { formatBytes } from '../utils/formatters';

interface CheatsheetReferenceViewProps {
  pdfMeta: CheatsheetPdfMeta | null;
}

export const CheatsheetReferenceView: React.FC<CheatsheetReferenceViewProps> = ({
  pdfMeta,
}) => {
  const [subTab, setSubTab] = useState<'troubleshoot' | 'tables' | 'pdf'>('troubleshoot');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'全部' | '光影' | '摄影机' | '提示词'>('全部');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const filteredTroubleshoot = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TROUBLESHOOT_ENTRIES.filter((item) => {
      if (categoryFilter !== '全部' && item.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.symptom.toLowerCase().includes(q) ||
        item.rootCause.toLowerCase().includes(q) ||
        item.fix.toLowerCase().includes(q) ||
        item.recommendedKeywords.toLowerCase().includes(q)
      );
    });
  }, [query, categoryFilter]);

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(id);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedKey(id);
      window.setTimeout(() => setCopiedKey(null), 1600);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation & PDF Action Bar */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span>AI 仿真人专题速查手册</span>
            {pdfMeta && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{pdfMeta.fileName}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatBytes(pdfMeta.sizeBytes)}</span>
              </>
            )}
          </div>
          <h2 className="text-lg font-semibold text-slate-900">
            光影 & 摄影机翻车速查与镜头套路
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div
            role="tablist"
            aria-label="速查视图切换"
            className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-md w-full sm:w-auto"
          >
            {(
              [
                { id: 'troubleshoot', label: '废片诊断' },
                { id: 'tables', label: '参数速查表' },
                { id: 'pdf', label: 'PDF 讲义' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={subTab === tab.id}
                onClick={() => setSubTab(tab.id)}
                className={`px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 text-center ${
                  subTab === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <a
            href="/api/raw/light-camera-cheatsheet.pdf?download=1"
            download="light-camera-cheatsheet.pdf"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>下载 PDF</span>
          </a>
        </div>
      </section>

      {subTab === 'troubleshoot' && (
        <div className="space-y-6">
          {/* Search & Category Filter */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <label htmlFor="troubleshoot-search" className="sr-only">
                搜索翻车症状或解法
              </label>
              <input
                id="troubleshoot-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索症状：塑料感、平光、台词崩、像监控、拼凑感..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-slate-900 focus:bg-white"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md self-start">
              {(['全部', '光影', '摄影机', '提示词'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === cat
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Diagnostic Cards */}
          {filteredTroubleshoot.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-3">
              <p className="text-sm text-slate-600">未找到匹配的翻车症状条目。</p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setCategoryFilter('全部');
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                清除搜索条件
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredTroubleshoot.map((item) => (
                <div
                  key={item.id}
                  className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="text-xs text-slate-500 flex items-center gap-1.5">
                      <span>{item.category}诊断</span>
                      <span aria-hidden="true">·</span>
                      <span>按层精准修改</span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-900">
                      症状：{item.symptom}
                    </h3>
                    <p className="text-xs text-slate-500">
                      成因：{item.rootCause}
                    </p>
                    <p className="text-sm text-slate-700 leading-relaxed pt-1">
                      解法：{item.fix}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                    <code className="text-xs font-mono text-slate-800 bg-slate-50 px-2.5 py-1.5 rounded truncate flex-1">
                      {item.recommendedKeywords}
                    </code>
                    <button
                      type="button"
                      aria-label={`复制「${item.symptom}」修正词`}
                      onClick={() => handleCopy(item.recommendedKeywords, item.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors whitespace-nowrap shrink-0"
                    >
                      {copiedKey === item.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>复制参考词</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 4 Ready-to-Use Shot Combos */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="p-5 border-b border-slate-100">
              <h3 className="text-base font-semibold text-slate-900">
                4 套标准分镜组合模板（直接套用）
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                箭头即为切镜点；套进分镜表即可消除平铺直叙
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 divide-y divide-slate-100 md:[&>*:nth-child(odd)]:border-r md:[&>*:nth-child(odd)]:border-slate-100">
              {SHOT_COMBO_TEMPLATES.map((combo) => (
                <div key={combo.id} className="p-5 space-y-2">
                  <div className="text-sm font-semibold text-slate-900">
                    {combo.title}
                  </div>
                  <div className="text-xs font-medium text-slate-800 leading-relaxed">
                    {combo.steps.join('  →  ')}
                  </div>
                  <p className="text-xs text-slate-500 leading-relaxed">{combo.note}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {subTab === 'tables' && (
        <div className="space-y-6">
          {/* Light Directions & Scene Presets */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  光源方向对照表（同一张脸的 7 种光位）
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">光位</th>
                      <th className="px-4 py-2.5">画面效果</th>
                      <th className="px-4 py-2.5">适合戏份</th>
                      <th className="px-4 py-2.5">英文提示词</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {LIGHT_DIRECTIONS.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                          {l.name}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{l.effect}</td>
                        <td className="px-4 py-2.5 text-slate-600">{l.bestFor}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-800">
                          {l.promptEn}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  场景光影速查表（一部片先锁一个主光基调）
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">光影类型</th>
                      <th className="px-4 py-2.5">画面感觉</th>
                      <th className="px-4 py-2.5">适用场景</th>
                      <th className="px-4 py-2.5">英文参考</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {SCENE_LIGHT_PRESETS.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                          {s.name}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{s.feel}</td>
                        <td className="px-4 py-2.5 text-slate-600">{s.sceneType}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-800">
                          {s.promptEn}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {/* Shot Sizes, Angles & Focal Lengths */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  6 种景别与建议单镜时长
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">景别</th>
                      <th className="px-4 py-2.5">画面范围</th>
                      <th className="px-4 py-2.5">叙事作用</th>
                      <th className="px-4 py-2.5 text-right">建议时长</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {SHOT_SIZES.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                          {s.name}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{s.framing}</td>
                        <td className="px-4 py-2.5 text-slate-600">{s.purpose}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-right text-slate-800 whitespace-nowrap">
                          {s.durationSec}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">
                  焦段语言与机位心理速查
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-4 py-2.5">参数</th>
                      <th className="px-4 py-2.5">适用场景 / 机位高度</th>
                      <th className="px-4 py-2.5">画面气质与观众心理</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {FOCAL_LENGTHS.map((f) => (
                      <tr key={f.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {f.mm}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{f.scenario}</td>
                        <td className="px-4 py-2.5 text-slate-600">{f.character}</td>
                      </tr>
                    ))}
                    {CAMERA_ANGLES.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                          {a.name}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{a.position}</td>
                        <td className="px-4 py-2.5 text-slate-600">{a.psychology}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {/* Camera Movements */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                运镜纪律对照表（一镜一种运镜 · 台词期固定不推拉）
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                  <tr>
                    <th className="px-4 py-2.5">运镜名称</th>
                    <th className="px-4 py-2.5">镜头运动方式</th>
                    <th className="px-4 py-2.5">叙事效果与适用段落</th>
                    <th className="px-4 py-2.5">台词期安全性</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {CAMERA_MOVEMENTS.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                        {m.name}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{m.motion}</td>
                      <td className="px-4 py-2.5 text-slate-600">{m.usage}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {m.safeForDialogue ? (
                          <span className="text-emerald-700 font-medium">适合说台词</span>
                        ) : (
                          <span className="text-amber-700">仅限无台词动作/气口</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {subTab === 'pdf' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-slate-900">
              light-camera-cheatsheet.pdf（共 25 页原版课件）
            </span>
            <a
              href="/api/raw/light-camera-cheatsheet.pdf"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap shrink-0"
            >
              <span>新标签页打开</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
          <iframe
            title="AI 仿真人光影与摄影机专题 PDF"
            src="/api/raw/light-camera-cheatsheet.pdf"
            className="w-full h-[760px] bg-slate-100"
          />
        </section>
      )}
    </div>
  );
};
