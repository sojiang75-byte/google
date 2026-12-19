import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { PipelineOrchestrator } from './orchestrator';
import {
  buildTitleCardSvg,
  convertSrtToWebVtt,
  createDefaultPostProductionConfig,
  loadHouqiSkillPackAssets,
  parseEbur128Stderr,
  populateTitleCardHtml,
  sanitizePostProductionConfig,
  shiftSrtTimestamps,
} from './postProduction';

test('Post-Production pure helpers: SRT shifting, WebVTT conversion, EBU R128 parsing, and XSS escaping', () => {
  const storySrt = [
    '1',
    '00:00:00,000 --> 00:00:03,450',
    '老何：一天，就一天。',
    '',
    '2',
    '00:00:04,000 --> 00:00:05,800',
    '小周：够了，成交。',
  ].join('\n');

  const shifted = shiftSrtTimestamps(storySrt, 3.5);
  assert.ok(shifted.includes('00:00:03,500 --> 00:00:06,950'));
  assert.ok(shifted.includes('00:00:07,500 --> 00:00:09,300'));

  const vtt = convertSrtToWebVtt(shifted);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.ok(vtt.includes('00:00:03.500 --> 00:00:06.950'));

  const loudSpeech = parseEbur128Stderr(
    '[Parsed_ebur128_0 @ 0x1] Summary:\n  Integrated loudness:\n    I:         -16.1 LUFS\n  True peak:\n    Peak:       -1.4 dBFS',
    -16,
    -1.0
  );
  assert.equal(loudSpeech.integratedLufs, -16.1);
  assert.equal(loudSpeech.truePeakDb, -1.4);
  assert.equal(loudSpeech.withinSpec, true);

  const loudSilent = parseEbur128Stderr(
    'Summary:\n  I:         -70.0 LUFS\n  Peak:       -inf dBFS',
    -16,
    -1.0
  );
  assert.equal(loudSilent.integratedLufs, null);
  assert.equal(loudSilent.withinSpec, true);

  const def = createDefaultPostProductionConfig('《借我一天》第一集 · 替活契约');
  assert.equal(def.titleCard.seriesName, '借我一天');
  assert.equal(def.titleCard.episodeName, '替活契约');
  assert.equal(def.titleCard.episodeLabel, '第 一 集');

  const sanitized = sanitizePostProductionConfig(
    {
      lutPreset: 'invalid-lut',
      targetLufs: -99,
      subtitleMode: 'burned',
      titleCard: {
        enabled: true,
        seriesName: '<script>alert(1)</script>',
        episodeName: '替活"工单"',
        episodeLabel: '第 1 集',
        durationSec: 99,
      },
    },
    def
  );
  assert.equal(sanitized.lutPreset, 'duanju_warm_80');
  assert.equal(sanitized.targetLufs, -24);
  assert.equal(sanitized.subtitleMode, 'burned');
  assert.equal(sanitized.titleCard.durationSec, 6.0);

  const svg = buildTitleCardSvg(sanitized.titleCard, 540, 960);
  assert.equal(svg.includes('<script>'), false);
  assert.ok(svg.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

  const assets = loadHouqiSkillPackAssets(process.cwd());
  assert.ok(
    assets.warmLutCubeBuffer.length > 50_000,
    'Expected authentic duanju_warm_80.cube from AI短剧后期剪辑技能包.zip'
  );
  assert.ok(assets.houqiRenderPy.includes('loudnorm'));

  const html = populateTitleCardHtml(
    assets.titleCardHtmlTemplate,
    sanitized.titleCard
  );
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('Post-Production FFmpeg mastering: 3D LUT + -16 LUFS normalization + zero-cost Title Card remaster + Jianying ZIP export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postprod-test-'));
  try {
    const orchestrator = new PipelineOrchestrator(tmpDir, process.cwd());
    // Trim down to first 2 shots so full FFmpeg mastering + remastering runs fast (<3s)
    const snap0 = orchestrator.getSnapshot();
    await orchestrator.parseScriptAndRebuildShots(
      '# 公园棋摊 · 日\n老何把工单递给小周：“一天，单子上的活你替我干了。”\n小周干脆点头：“够了，成交。”'
    );
    void snap0;

    await orchestrator.runPipeline();
    const snap1 = orchestrator.getSnapshot();
    assert.ok(snap1.project.synthesis);
    const baseDuration = snap1.project.synthesis.totalDurationSec;
    const baseCharged = snap1.costSummary.totalChargedUsd;

    if (snap1.project.synthesis.ffmpegAvailable) {
      assert.ok(snap1.project.synthesis.ffmpegRenderedMp4Url);
      assert.ok(snap1.project.synthesis.loudnessReport);
      assert.notEqual(
        snap1.project.synthesis.loudnessReport.integratedLufs,
        null
      );
      assert.equal(snap1.project.synthesis.loudnessReport.withinSpec, true);
    }

    // Zero-cost remaster with 3.5s Black Title Card + Burned Hard Subtitles
    await orchestrator.updatePostProductionAndRemaster(
      {
        lutPreset: 'duanju_warm_80',
        enableSharpenAndGrain: true,
        enableFadeInOut: true,
        targetLufs: -16,
        subtitleMode: 'burned',
        titleCard: {
          enabled: true,
          seriesName: '借我一天',
          episodeName: '替活契约',
          episodeLabel: '第 一 集',
          durationSec: 3.5,
        },
      },
      true
    );

    const snap2 = orchestrator.getSnapshot();
    assert.equal(
      snap2.costSummary.totalChargedUsd,
      baseCharged,
      'Post-production remastering must incur $0.00 additional model cost'
    );
    assert.ok(snap2.project.synthesis);
    assert.equal(
      snap2.project.synthesis.totalDurationSec,
      Number((baseDuration + 3.5).toFixed(3))
    );
    assert.equal(snap2.project.synthesis.shotTimeline[0].startSec, 3.5);
    assert.ok(
      snap2.project.synthesis.storySrtContent?.includes('00:00:00,000 -->')
    );
    assert.ok(snap2.project.synthesis.srtContent.includes('00:00:03,500 -->'));

    // Export complete Jianying / houqi_render.py Post-Production ZIP package
    const exported = await orchestrator.exportPostProductionZip();
    assert.ok(exported.fileName.endsWith('_后期剪映工程包.zip'));
    const zip = new AdmZip(exported.buffer);
    const entryNames = zip.getEntries().map((e) => e.entryName);

    for (const expectedPath of [
      'plan.json',
      'assets/duanju_warm_80.cube',
      'assets/片名卡模板.html',
      'scripts/houqi_render.py',
      'scripts/loudness_report.py',
      '字幕/story_正片时间轴.srt',
      '字幕/episode_成片时间轴.srt',
      '素材/shot_01.mp4',
      '配音/shot_01.wav',
      '成片/episode_master.mp4',
      '剪映与后期导入说明.md',
    ]) {
      assert.ok(
        entryNames.includes(expectedPath),
        `Expected ${expectedPath} inside exported ZIP package`
      );
    }

    const planObj = JSON.parse(
      zip.getEntry('plan.json')!.getData().toString('utf8')
    ) as { lut: string; dialogue_lufs: number; title: { seconds: number } };
    assert.equal(planObj.lut, 'assets/duanju_warm_80.cube');
    assert.equal(planObj.dialogue_lufs, -16);
    assert.equal(planObj.title.seconds, 3.5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
