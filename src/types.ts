export type ClientFileKind =
  | 'markdown'
  | 'code'
  | 'json'
  | 'docx'
  | 'xlsx'
  | 'image'
  | 'cube'
  | 'zip'
  | 'binary';

export interface ClientArchiveEntryMeta {
  id: string;
  archiveName: string;
  virtualPath: string;
  displayName: string;
  parentNestedZip: string | null;
  sizeBytes: number;
  kind: ClientFileKind;
}

export interface ClientSkillPack {
  archiveName: string;
  title: string;
  roleBadge: string;
  stageOrder: number;
  description: string;
  sizeBytes: number;
  entryCount: number;
  skillMdCount: number;
  entries: ClientArchiveEntryMeta[];
}

export interface ClientXlsxSheet {
  sheetName: string;
  rows: string[][];
}

export interface ClientEntryContent {
  id: string;
  archiveName: string;
  virtualPath: string;
  displayName: string;
  kind: ClientFileKind;
  sizeBytes: number;
  textContent?: string;
  sheets?: ClientXlsxSheet[];
  imageDataUrl?: string;
  truncated?: boolean;
}

export interface CheatsheetPdfMeta {
  fileName: string;
  title: string;
  sizeBytes: number;
}

export type WorkspaceSection = 'pipeline' | 'packs' | 'workbench' | 'cheatsheet';
