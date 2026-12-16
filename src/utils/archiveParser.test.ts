import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  readArchiveEntryContent,
  scanAllSkillPacks,
} from './archiveParser';

const ROOT_DIR = path.resolve(process.cwd());

test('scans all 5 AI short drama zip packs with properly decoded Chinese filenames', () => {
  const packs = scanAllSkillPacks(ROOT_DIR);
  assert.equal(packs.length, 5);
  assert.equal(packs[0].archiveName, 'AI短剧剧本技能包.zip');

  const totalSkillMds = packs.reduce((sum, p) => sum + p.skillMdCount, 0);
  assert.ok(totalSkillMds >= 8, `Expected at least 8 SKILL.md files across packs, got ${totalSkillMds}`);
});

test('reads nested SKILL.md inside AI短剧剧本技能包.zip -> duanju-zongbianju.zip', () => {
  const packs = scanAllSkillPacks(ROOT_DIR);
  const scriptPack = packs.find((p) => p.archiveName === 'AI短剧剧本技能包.zip');
  assert.ok(scriptPack);

  const zongbianjuSkill = scriptPack.entries.find(
    (e) => e.virtualPath.includes('duanju-zongbianju') && e.displayName === 'SKILL.md'
  );
  assert.ok(zongbianjuSkill, 'Expected nested duanju-zongbianju SKILL.md entry');

  const content = readArchiveEntryContent(ROOT_DIR, zongbianjuSkill.id);
  assert.ok(content);
  assert.equal(content.kind, 'markdown');
  assert.ok(content.textContent && content.textContent.length > 200);
});

test('extracts readable screenplay text from .docx and table rows from .xlsx', () => {
  const packs = scanAllSkillPacks(ROOT_DIR);
  const scriptPack = packs.find((p) => p.archiveName === 'AI短剧剧本技能包.zip');
  assert.ok(scriptPack);

  const docxEntry = scriptPack.entries.find((e) => e.kind === 'docx');
  assert.ok(docxEntry);
  const docxContent = readArchiveEntryContent(ROOT_DIR, docxEntry.id);
  assert.ok(docxContent?.textContent && docxContent.textContent.length > 500);

  const gachaPack = packs.find((p) => p.archiveName === 'AI短剧抽卡技能包.zip');
  assert.ok(gachaPack);
  const xlsxEntry = gachaPack.entries.find((e) => e.kind === 'xlsx');
  assert.ok(xlsxEntry);
  const xlsxContent = readArchiveEntryContent(ROOT_DIR, xlsxEntry.id);
  assert.ok(xlsxContent?.sheets && xlsxContent.sheets.length >= 1);
  assert.ok(xlsxContent.sheets[0].rows.length >= 1);
});
