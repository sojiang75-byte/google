import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  decodeXmlEntities,
  readArchiveEntryContent,
  scanAllSkillPacks,
} from './archiveParser';

test('decodeXmlEntities decodes decimal, hex, and standard XML entities without double-unescaping', () => {
  assert.equal(
    decodeXmlEntities('&#24223;&#29255;&#35786;&#26029;&#36895;&#26597;'),
    '废片诊断速查'
  );
  assert.equal(decodeXmlEntities('&#x5E9F;&#x7247; &amp; &lt;Shot 1&gt;'), '废片 & <Shot 1>');
  assert.equal(decodeXmlEntities('&amp;#24223;'), '&#24223;');
});

test('extractXlsxPreview decodes real Chinese workbooks in skill packs with zero leftover numeric entities', () => {
  const rootDir = process.cwd();
  const packs = scanAllSkillPacks(rootDir);
  assert.ok(packs.length >= 5);

  const gachaPack = packs.find((p) => p.archiveName === 'AI短剧抽卡技能包.zip');
  assert.ok(gachaPack);
  const gachaXlsxEntry = gachaPack.entries.find((e) =>
    e.displayName.endsWith('抽卡记录表.xlsx')
  );
  assert.ok(gachaXlsxEntry);

  const gachaContent = readArchiveEntryContent(rootDir, gachaXlsxEntry.id);
  assert.ok(gachaContent?.sheets && gachaContent.sheets.length >= 3);

  const allSheetNames = gachaContent.sheets.map((s) => s.sheetName).join(' | ');
  assert.ok(allSheetNames.includes('诊断速查'));
  assert.equal(/&#\d+;/.test(allSheetNames), false);

  const flatGachaCells = gachaContent.sheets
    .flatMap((s) => s.rows.flat())
    .join(' ');
  assert.equal(/&#\d+;/.test(flatGachaCells), false);
  assert.ok(flatGachaCells.includes('废片诊断速查'));
  assert.ok(flatGachaCells.includes('脸变了'));

  const houqiPack = packs.find((p) => p.archiveName === 'AI短剧后期剪辑技能包.zip');
  assert.ok(houqiPack);
  const houqiXlsxEntry = houqiPack.entries.find((e) =>
    e.displayName.endsWith('剪辑清单.xlsx')
  );
  assert.ok(houqiXlsxEntry);
  const houqiContent = readArchiveEntryContent(
    path.resolve(rootDir),
    houqiXlsxEntry.id
  );
  assert.ok(houqiContent?.sheets && houqiContent.sheets.length >= 3);
  const flatHouqi = houqiContent.sheets
    .map((s) => `${s.sheetName} ${s.rows.flat().join(' ')}`)
    .join(' ');
  assert.equal(/&#\d+;/.test(flatHouqi), false);
});
