import {
  compileDialectPromptsForSegment,
  groupShotsIntoMaterialSegments,
  rewriteNegativeToPositiveKeep,
  type SegmentShotCompileInput,
} from './promptDialects.ts';
import type {
  AdapterProviderId,
  AssetLockCard,
  CharacterAsset,
  CompiledConsistencyPayload,
  ConsistencyIssue,
  MaterialSegmentGroup,
  PipelineShot,
  PromptDialectId,
  PropAsset,
  ReferenceBindingSlot,
  SceneAsset,
  StoryboardDiagnosticIssue,
  VisualQualityTier,
} from './types.ts';

const REDUNDANT_FACIAL_KEYWORDS = [
  '双眼皮',
  '单眼皮',
  '高鼻梁',
  '瓜子脸',
  '圆脸',
  '国字脸',
  '金发',
  '白皮肤',
  '大眼睛',
  '浓眉',
];

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Pure isomorphic RFC 6234 SHA-256 (first 24 hex chars) so client live-preview
 * and server cache/DAG dirty-stage inference produce identical hashes with zero Node externalization.
 */
export function sha256Short(payload: string): string {
  const bytes = new TextEncoder().encode(payload);
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const hex = [h0, h1, h2]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
  return hex.slice(0, 24);
}

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_CHARS[b2 & 63] : '=';
  }
  return out;
}

export function computeCharacterFingerprint(char: CharacterAsset): string {
  return sha256Short(
    JSON.stringify({
      id: char.id,
      tag: char.tag.trim(),
      wardrobeLock: char.wardrobeLock.trim(),
      refHead: char.referenceImageDataUrl.slice(0, 256),
      refLen: char.referenceImageDataUrl.length,
    })
  );
}

export function computeSceneFingerprint(scene: SceneAsset): string {
  return sha256Short(
    JSON.stringify({
      id: scene.id,
      name: scene.name.trim(),
      lightingLock: scene.lightingLock.trim(),
      axisLock: scene.axisLock.trim(),
      refHead: scene.referenceImageDataUrl.slice(0, 256),
      refLen: scene.referenceImageDataUrl.length,
    })
  );
}

export function computePropFingerprint(prop: PropAsset): string {
  const ref = prop.referenceImageDataUrl ?? '';
  return sha256Short(
    JSON.stringify({
      id: prop.id,
      name: prop.name.trim(),
      materialAndScale: prop.materialAndScale.trim(),
      defaultOwnerId: prop.defaultOwnerId,
      refHead: ref.slice(0, 256),
      refLen: ref.length,
    })
  );
}

export function normalizeCharacterAliases(
  rawText: string,
  characters: CharacterAsset[]
): { normalized: string; replacedAliases: string[] } {
  let result = rawText;
  const replaced: string[] = [];

  for (const char of characters) {
    const canonical = char.tag.trim();
    if (!canonical) continue;
    for (const alias of char.aliases) {
      const cleanAlias = alias.trim();
      if (!cleanAlias || cleanAlias === canonical) continue;
      if (result.includes(cleanAlias)) {
        result = result.split(cleanAlias).join(canonical);
        replaced.push(`${cleanAlias} → ${canonical}`);
      }
    }
  }

  return { normalized: result, replacedAliases: replaced };
}

export function buildDefaultTurnaroundSvgDataUrl(
  tag: string,
  wardrobe: string,
  paletteHex: string
): string {
  const safeTag = tag.replace(/[<>&"']/g, '');
  const safeWardrobe = wardrobe.replace(/[<>&"']/g, '').slice(0, 26);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="420" viewBox="0 0 720 420">
    <rect width="720" height="420" fill="#e2e8f0"/>
    <rect x="16" y="16" width="688" height="388" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2"/>
    <text x="36" y="52" font-family="sans-serif" font-size="18" font-weight="700" fill="#0f172a">角色定妆三视图锁定板 · ${safeTag}</text>
    <text x="36" y="76" font-family="sans-serif" font-size="13" fill="#475569">影棚三点布光 · 服装锁定：${safeWardrobe}</text>
    <rect x="36" y="100" width="200" height="270" rx="6" fill="#ffffff" stroke="#cbd5e1"/>
    <circle cx="136" cy="182" r="46" fill="${paletteHex}"/>
    <rect x="88" y="242" width="96" height="106" rx="14" fill="${paletteHex}" opacity="0.88"/>
    <text x="136" y="358" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#ffffff">面部特写主锚点</text>
    <rect x="256" y="100" width="136" height="270" rx="6" fill="#ffffff" stroke="#cbd5e1"/>
    <circle cx="324" cy="148" r="22" fill="${paletteHex}"/>
    <rect x="296" y="176" width="56" height="140" rx="10" fill="${paletteHex}" opacity="0.85"/>
    <text x="324" y="352" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#475569">正面全身</text>
    <rect x="408" y="100" width="136" height="270" rx="6" fill="#ffffff" stroke="#cbd5e1"/>
    <circle cx="476" cy="148" r="22" fill="${paletteHex}"/>
    <rect x="454" y="176" width="44" height="140" rx="10" fill="${paletteHex}" opacity="0.75"/>
    <text x="476" y="352" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#475569">侧面 90°</text>
    <rect x="560" y="100" width="124" height="270" rx="6" fill="#ffffff" stroke="#cbd5e1"/>
    <circle cx="622" cy="148" r="22" fill="#334155"/>
    <rect x="594" y="176" width="56" height="140" rx="10" fill="${paletteHex}" opacity="0.65"/>
    <text x="622" y="352" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#475569">背面造型</text>
  </svg>`;
  return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
}

export function buildDefaultSceneSvgDataUrl(
  name: string,
  lightingLock: string,
  backdropHex: string
): string {
  const safeName = name.replace(/[<>&"']/g, '');
  const safeLight = lightingLock.replace(/[<>&"']/g, '').slice(0, 38);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="405" viewBox="0 0 720 405">
    <defs>
      <linearGradient id="bg" x1="1" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${backdropHex}"/>
        <stop offset="100%" stop-color="#0f172a"/>
      </linearGradient>
    </defs>
    <rect width="720" height="405" fill="url(#bg)"/>
    <circle cx="610" cy="88" r="56" fill="#fde68a" opacity="0.28"/>
    <rect x="24" y="295" width="672" height="86" rx="6" fill="#0f172a" opacity="0.76"/>
    <text x="44" y="330" font-family="sans-serif" font-size="18" font-weight="700" fill="#f8fafc">固定场景资产 · ${safeName}</text>
    <text x="44" y="358" font-family="sans-serif" font-size="13" fill="#cbd5e1">光影锁：${safeLight}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
}

export function buildDefaultPropSvgDataUrl(
  name: string,
  materialAndScale: string,
  accentHex = '#334155'
): string {
  const safeName = name.replace(/[<>&"']/g, '');
  const safeScale = materialAndScale.replace(/[<>&"']/g, '').slice(0, 38);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="405" viewBox="0 0 720 405">
    <rect width="720" height="405" fill="#f1f5f9"/>
    <rect x="20" y="20" width="680" height="365" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>
    <text x="40" y="56" font-family="sans-serif" font-size="18" font-weight="700" fill="#0f172a">关键道具尺寸材质锚点 · ${safeName}</text>
    <text x="40" y="80" font-family="sans-serif" font-size="13" fill="#475569">比例与材质：${safeScale || '待补充实际尺寸与材质'}</text>
    <rect x="220" y="120" width="280" height="190" rx="12" fill="${accentHex}" opacity="0.14" stroke="${accentHex}" stroke-width="2"/>
    <rect x="260" y="150" width="200" height="130" rx="8" fill="${accentHex}" opacity="0.86"/>
    <text x="360" y="222" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#ffffff">${safeName.slice(0, 14)}</text>
    <line x1="220" y1="335" x2="500" y2="335" stroke="#64748b" stroke-width="1.5"/>
    <text x="360" y="356" text-anchor="middle" font-family="monospace" font-size="12" fill="#475569">SCALE LOCK · 白底纯道具特写参考板</text>
  </svg>`;
  return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
}

export function resolveActivePropsForShot(
  shot: PipelineShot,
  lockCard: AssetLockCard
): PropAsset[] {
  const allProps = Array.isArray(lockCard.props) ? lockCard.props : [];
  if (allProps.length === 0) return [];

  if (Array.isArray(shot.propIds)) {
    return shot.propIds
      .map((pid) => allProps.find((p) => p.id === pid))
      .filter((p): p is PropAsset => Boolean(p));
  }

  const combinedShotText = `${shot.blocking} ${shot.actionDescription} ${shot.dialogue}`;
  return allProps.filter((prop) => {
    const tokens = [
      prop.name.trim(),
      ...(prop.aliases ?? []).map((a) => a.trim()),
      ...prop.name
        .split(/[与和及、，,/\s·]+/)
        .map((s) => s.replace(/^(一沓|一张|一只|一部|一个|替活|老旧)/, '').trim()),
    ].filter((t) => t.length >= 2);

    return tokens.some((tok) => combinedShotText.includes(tok));
  });
}

function countSpokenCharacters(dialogue: string): number {
  return dialogue.replace(/[\s，。！？、；：“”‘’「」『』（）()…—,.!?;:'"-]/g, '')
    .length;
}

/**
 * Evaluates the entire episode shot table against the 7 rules from《短剧分镜师》Step 4.
 */
export function evaluateStoryboardDiagnostics(
  shots: PipelineShot[],
  lockCard: AssetLockCard
): StoryboardDiagnosticIssue[] {
  const diagnostics: StoryboardDiagnosticIssue[] = [];
  if (shots.length === 0) return diagnostics;

  // 1. Opening 3s hook check (Shot #1)
  const firstShot = shots[0];
  if (
    firstShot &&
    !firstShot.dialogue.trim() &&
    firstShot.durationSec > 4 &&
    (firstShot.shotSize.includes('远景') || firstShot.shotSize === '全景')
  ) {
    diagnostics.push({
      code: 'OPENING_HOOK_TOO_STATIC',
      severity: 'warning',
      shotNumbers: [firstShot.shotNumber],
      message: `开场第 #${firstShot.shotNumber} 镜为 ${firstShot.durationSec}s 无台词${firstShot.shotSize}，前 3 秒悬念/冲突偏弱。`,
      suggestion: '《短剧分镜师》建议“先近后远”：开场 3 秒内用近景/特写先给冲突动作或首句悬念台词，再切全景交代空间。',
    });
  }

  // 2. Consecutive 3 shots with identical shotSize
  for (let i = 0; i <= shots.length - 3; i += 1) {
    const a = shots[i];
    const b = shots[i + 1];
    const c = shots[i + 2];
    if (
      a.shotSize.trim() &&
      a.shotSize.trim() === b.shotSize.trim() &&
      b.shotSize.trim() === c.shotSize.trim()
    ) {
      diagnostics.push({
        code: 'CONSECUTIVE_SAME_SHOT_SIZE',
        severity: 'warning',
        shotNumbers: [a.shotNumber, b.shotNumber, c.shotNumber],
        message: `第 #${a.shotNumber}、#${b.shotNumber}、#${c.shotNumber} 镜连续 3 镜均为「${a.shotSize}」，视觉节奏易平淡跳帧。`,
        suggestion: '按《短剧分镜师》切镜规则第 6 条，将中间一镜调整为近景/特写或过肩反打以拉开景别落差。',
      });
    }
  }

  // 3. Per-shot dialogue length, 10s ceiling, camera lock, and inner monologue mouth conflict
  for (const shot of shots) {
    const spokenCount = countSpokenCharacters(shot.dialogue);
    const delivery = shot.deliveryMode ?? 'spoken';

    if (spokenCount > 20 && delivery === 'spoken') {
      diagnostics.push({
        code: 'LONG_DIALOGUE_NEEDS_REACTION_CUT',
        severity: 'info',
        shotNumbers: [shot.shotNumber],
        message: `第 #${shot.shotNumber} 镜单镜有效台词达 ${spokenCount} 字（超过 20 字阈值），一直怼着说话人易显得呆板且口型易漂。`,
        suggestion: '《短剧分镜师》切镜规则第 1 条：超过 20 字台词建议中途插入 1~1.5s 听者反应镜头（台词不断，反应段标为画外音）。',
      });
    }

    if (shot.durationSec > 10) {
      diagnostics.push({
        code: 'SHOT_DURATION_OVER_LIMIT',
        severity: 'warning',
        shotNumbers: [shot.shotNumber],
        message: `第 #${shot.shotNumber} 镜计划时长 ${shot.durationSec}s 超过单镜 10 秒上限。`,
        suggestion: '《短剧分镜师》时长规范：单镜不超过 10 秒，大动作建议按“准备 → 执行 → 结果”拆为 2~3 个短镜。',
      });
    }

    if (
      shot.dialogue.trim().length > 0 &&
      delivery === 'spoken' &&
      !shot.cameraMovement.includes('固定') &&
      !shot.cameraMovement.includes('手持')
    ) {
      diagnostics.push({
        code: 'DIALOGUE_CAMERA_NOT_LOCKED',
        severity: 'warning',
        shotNumbers: [shot.shotNumber],
        message: `第 #${shot.shotNumber} 镜含开口台词但运镜为「${shot.cameraMovement}」。`,
        suggestion: '《短剧抽卡师》第 4 步自检：有开口台词的镜头默认用“固定镜头”，避免推拉摇移导致口型与脸部重绘变形。',
      });
    }

    if (
      delivery === 'inner_monologue' &&
      /(开口|张嘴|大喊|说道|念道)/.test(shot.actionDescription)
    ) {
      diagnostics.push({
        code: 'INNER_MONOLOGUE_MOUTH_CONFLICT',
        severity: 'warning',
        shotNumbers: [shot.shotNumber],
        message: `第 #${shot.shotNumber} 镜设为「内心独白」，但动作描述中出现了开口/张嘴词。`,
        suggestion: '内心独白镜头画面人物须保持嘴唇闭合，仅给眼神与手部微动作。',
      });
    }
  }

  void lockCard;
  return diagnostics;
}

export interface CompileConsistencyOptions {
  promptDialect?: PromptDialectId;
  visualQualityTier?: VisualQualityTier;
}

export function compileShotConsistencyPayload(
  shot: PipelineShot,
  lockCard: AssetLockCard,
  providerId: AdapterProviderId,
  options?: CompileConsistencyOptions
): CompiledConsistencyPayload {
  const issues: ConsistencyIssue[] = [];
  const activeDialect: PromptDialectId =
    options?.promptDialect ?? 'universal-7layer';
  const visualQualityTier: VisualQualityTier =
    options?.visualQualityTier ?? 'draft-economy';

  // 1. Only bind characters actually appearing in this shot (prevent cross-character bleed)
  const activeCharacters = shot.characterIds
    .map((cid) => lockCard.characters.find((c) => c.id === cid))
    .filter((c): c is CharacterAsset => Boolean(c));

  const scene = lockCard.scenes.find((s) => s.id === shot.sceneId) ?? null;
  const activeProps = resolveActivePropsForShot(shot, lockCard);

  // 2. Normalize aliases in blocking & action text so every shot uses identical canonical tag
  const normBlock = normalizeCharacterAliases(shot.blocking, lockCard.characters);
  const normAction = normalizeCharacterAliases(
    shot.actionDescription,
    lockCard.characters
  );

  const allReplaced = [...normBlock.replacedAliases, ...normAction.replacedAliases];
  if (allReplaced.length > 0) {
    issues.push({
      code: 'ALIAS_NORMALIZED',
      severity: 'info',
      message: `已自动将角色别名统一为锁定卡标准代号：${Array.from(new Set(allReplaced)).join('，')}`,
    });
  }

  // 3. Build @image1 .. @imageK strict reference division table (max 9 image slots per H3 workflow rule)
  const MAX_IMAGE_SLOTS = 9;
  const referenceSlots: ReferenceBindingSlot[] = [];

  activeCharacters.forEach((char) => {
    const fp = computeCharacterFingerprint(char);
    if (!char.referenceImageDataUrl) {
      issues.push({
        code: 'MISSING_CHARACTER_REF',
        severity: 'warning',
        message: `角色「${char.tag} (${char.id})」尚未绑定定妆参考图，跨镜头面部容易漂移。`,
      });
    } else if (referenceSlots.length < MAX_IMAGE_SLOTS) {
      const slotIndex = referenceSlots.length + 1;
      referenceSlots.push({
        slotLabel: `@image${slotIndex}`,
        assetId: char.id,
        assetType: 'character',
        roleInstruction: `@image${slotIndex} 为「${char.tag}」角色身份板（仅提取大头像面部五官、发型与「${char.wardrobeLock}」服装造型；白底、分栏与无头三视图均为排版，严禁带入背景）`,
        imageDataUrl: char.referenceImageDataUrl,
        fingerprint: fp,
      });
    }
  });

  if (!scene) {
    issues.push({
      code: 'MISSING_SCENE_LOCK',
      severity: 'warning',
      message: '当前镜头未绑定锁定卡中的场景资产，色温与主光方向可能与前后镜头脱节。',
    });
  } else if (scene.referenceImageDataUrl && referenceSlots.length < MAX_IMAGE_SLOTS) {
    const slotIndex = referenceSlots.length + 1;
    const sFp = computeSceneFingerprint(scene);
    referenceSlots.push({
      slotLabel: `@image${slotIndex}`,
      assetId: scene.id,
      assetType: 'scene',
      roleInstruction: `@image${slotIndex} 为「${scene.name}」唯一场景参考图（仅锁定空间布局、陈设与主光方向，忽略参考图内原有杂物人物）`,
      imageDataUrl: scene.referenceImageDataUrl,
      fingerprint: sFp,
    });
  }

  activeProps.forEach((prop) => {
    if (!prop.materialAndScale.trim()) {
      issues.push({
        code: 'MISSING_PROP_SCALE',
        severity: 'warning',
        message: `关键道具「${prop.name} (${prop.id})」未填写实际尺寸与材质描述，跨镜头容易忽大忽小。`,
      });
    }
    if (prop.referenceImageDataUrl && referenceSlots.length < MAX_IMAGE_SLOTS) {
      const slotIndex = referenceSlots.length + 1;
      const pFp = computePropFingerprint(prop);
      referenceSlots.push({
        slotLabel: `@image${slotIndex}`,
        assetId: prop.id,
        assetType: 'prop',
        roleInstruction: `@image${slotIndex} 为关键道具「${prop.name}」参考图（仅锁定形状、材质与实际尺寸「${prop.materialAndScale.trim() || '标准比例'}」，忽略白底背景）`,
        imageDataUrl: prop.referenceImageDataUrl,
        fingerprint: pFp,
      });
    }
  });

  // 4. Audit redundant facial keywords when identity reference image is already bound
  const combinedFreeText = `${normBlock.normalized} ${normAction.normalized}`;
  if (activeCharacters.some((c) => Boolean(c.referenceImageDataUrl))) {
    const hitKeywords = REDUNDANT_FACIAL_KEYWORDS.filter((kw) =>
      combinedFreeText.includes(kw)
    );
    if (hitKeywords.length > 0) {
      issues.push({
        code: 'APPEARANCE_REDUNDANCY',
        severity: 'warning',
        message: `检测到手写外貌词（${hitKeywords.join('、')}）。已绑定角色身份板时，文字重复写五官极易与参考图冲突导致换脸，建议仅写表情与动作。`,
      });
    }
  }

  // 5. Dialogue + non-static camera movement check
  const hasDialogue = shot.dialogue.trim().length > 0;
  const deliveryMode = shot.deliveryMode ?? 'spoken';
  const isSafeDialogueCamera =
    shot.cameraMovement.includes('固定') || shot.cameraMovement.includes('手持');
  if (hasDialogue && deliveryMode === 'spoken' && !isSafeDialogueCamera) {
    issues.push({
      code: 'DIALOGUE_CAMERA_MOTION',
      severity: 'warning',
      message: `本镜包含开口台词，但运镜为「${shot.cameraMovement}」。台词镜头推拉摇移易引发嘴型崩坏，建议改为固定镜头。`,
    });
  }

  const propLockClause =
    activeProps.length > 0
      ? `；关键道具锁定（${activeProps
          .map((p) => {
            const ownerTag = lockCard.characters.find(
              (c) => c.id === p.defaultOwnerId
            )?.tag;
            return `${p.name}：${p.materialAndScale.trim() || '尺寸比例恒定'}${
              ownerTag ? `，归属${ownerTag}` : ''
            }，不忽大忽小、不无故换手或消失`;
          })
          .join('；')}）`
      : '';

  // 6. Assemble 7-Layer deterministic prompts
  const layer1Ref =
    referenceSlots.length > 0
      ? `【参考分工】${referenceSlots.map((s) => s.roleInstruction).join('；')}。`
      : '';
  const layer2StyleAndLight = `【画风与光位锁】${lockCard.globalStyleLock.trim()}；${
    scene ? `${scene.name}，${scene.lightingLock.trim()}` : '自然统一主光照明'
  }。`;
  const layer3Blocking = `【站位与轴线】${
    scene?.axisLock ? `${scene.axisLock.trim()}；` : ''
  }${normBlock.normalized.trim() || '主体位于视觉重心，空间方位锁定'}${propLockClause}。`;
  const layer4Camera = `【镜头规格】${shot.shotSize}，${shot.cameraAngle}，${shot.focalLength}，画幅 ${lockCard.aspectRatio}。`;
  const layer5Action = `【表演调度】${normAction.normalized.trim() || '表情克制自然'}。`;
  const coStarCountClause =
    activeCharacters.length > 0
      ? `画面中仅出现${activeCharacters.map((c) => c.tag).join('、')}，同一角色不复制成多人；`
      : '';
  const layer7Guard = `【一致性守恒】${coStarCountClause}人物服装严格锁定（${
    activeCharacters.map((c) => `${c.tag}：${c.wardrobeLock}`).join('；') || '延续上一镜'
  }）${propLockClause}；${lockCard.negativeGuardLock.trim()}。`;

  const compiledImagePrompt = [
    layer1Ref,
    layer2StyleAndLight,
    layer3Blocking,
    layer4Camera,
    layer5Action,
    layer7Guard,
  ]
    .filter(Boolean)
    .join('');

  const speaker =
    lockCard.characters.find((c) => c.id === shot.speakerCharacterId) ??
    activeCharacters[0] ??
    null;

  const silentCoStars =
    hasDialogue && speaker && deliveryMode === 'spoken'
      ? activeCharacters.filter((c) => c.id !== speaker.id)
      : [];

  if (silentCoStars.length > 0 && speaker) {
    issues.push({
      code: 'COSTAR_CLOSED_MOUTH_LOCKED',
      severity: 'info',
      message: `多人同框防串嘴已启用：已锁定旁听角色（${silentCoStars.map((c) => c.tag).join('、')}）全程闭嘴倾听，仅「${speaker.tag}」开口对口型。`,
    });
  }

  let layer6Audio = '【声音】无人物开口对白，保持闭口自然呼吸。';
  if (hasDialogue && speaker) {
    const cleanText = shot.dialogue.trim();
    if (deliveryMode === 'inner_monologue') {
      layer6Audio = `【内心独白口型锁】${speaker.tag}内心独白（${speaker.voiceConfig.stylePrompt}）：“${cleanText}”（人物嘴唇全程闭合不动，严禁张嘴念出声）。`;
    } else if (deliveryMode === 'offscreen') {
      layer6Audio = `【画外音口型锁】${speaker.tag}画外音（${speaker.voiceConfig.stylePrompt}）：“${cleanText}”（画面里没有人张嘴说这句，入镜角色全程嘴巴闭着）。`;
    } else if (silentCoStars.length > 0) {
      layer6Audio = `【对白与防串嘴口型锁】同一时刻仅${speaker.tag}一人开口说话（${speaker.voiceConfig.stylePrompt}）：“${cleanText}”；同框的${silentCoStars
        .map((c) => c.tag)
        .join('、')}在旁倾听，全程嘴巴闭着不抢口型。`;
    } else {
      layer6Audio = `【对白口型】${speaker.tag}开口说话（${speaker.voiceConfig.stylePrompt}）：“${cleanText}”。`;
    }
  }

  const baseVideoPrompt = [
    layer1Ref,
    layer2StyleAndLight,
    layer3Blocking,
    `【镜头与运镜】时长 ${shot.durationSec} 秒，${shot.cameraMovement}，${shot.shotSize}，${shot.cameraAngle}，${shot.focalLength}。`,
    layer5Action,
    layer6Audio,
    layer7Guard,
  ]
    .filter(Boolean)
    .join('');

  // Compile all 4 dialect variants (写法 A / 写法 B 完整框架 / 写法 B 短写法 / 写法 C H3 官方英文)
  const keepRewrite = rewriteNegativeToPositiveKeep(lockCard.negativeGuardLock);
  const singleShotInput: SegmentShotCompileInput = {
    shot,
    normalizedBlocking: normBlock.normalized,
    normalizedAction: normAction.normalized,
    activeCharacters,
    speaker,
    silentCoStars,
    activeProps,
    scene,
  };

  const dialectPrompts = compileDialectPromptsForSegment({
    segmentIndex: shot.shotNumber,
    items: [singleShotInput],
    referenceSlots,
    lockCard,
  });

  const compiledVideoPrompt =
    activeDialect === 'universal-7layer'
      ? baseVideoPrompt
      : dialectPrompts[activeDialect];

  const compiledTtsText = hasDialogue ? shot.dialogue.trim() : '';

  // 7. Compute fine-grained per-stage content hashes:
  // - Only include visualQualityTier when gemini-hybrid switches to 'multimodal-pro', preserving 100% cache hits on existing draft/offline runs!
  const tierSalt =
    providerId === 'gemini-hybrid' && visualQualityTier === 'multimodal-pro'
      ? { visualQualityTier: 'multimodal-pro' as const }
      : {};
  const dialectSalt =
    (providerId === 'custom-http' ||
      (providerId === 'gemini-hybrid' &&
        visualQualityTier === 'multimodal-pro')) &&
    activeDialect !== 'universal-7layer'
      ? { promptDialect: activeDialect }
      : {};

  const imageInputHash = sha256Short(
    JSON.stringify({
      stage: 'image',
      providerId,
      ...tierSalt,
      aspectRatio: lockCard.aspectRatio,
      prompt: compiledImagePrompt,
      refs: referenceSlots.map((r) => r.fingerprint),
      seed: shot.seed,
    })
  );

  const videoInputHash = sha256Short(
    JSON.stringify({
      stage: 'video',
      providerId,
      ...tierSalt,
      ...dialectSalt,
      upstreamImageHash: imageInputHash,
      movement: shot.cameraMovement,
      durationSec: shot.durationSec,
      action: normAction.normalized.trim(),
      hasDialogue,
      deliveryMode,
      seed: shot.seed,
    })
  );

  const ttsInputHash = sha256Short(
    JSON.stringify({
      stage: 'tts',
      providerId,
      text: compiledTtsText,
      voice: speaker?.voiceConfig ?? null,
    })
  );

  return {
    shotId: shot.id,
    normalizedBlocking: normBlock.normalized,
    normalizedAction: normAction.normalized,
    positiveKeepClause: keepRewrite.positiveVisualKeep,
    activePropIds: activeProps.map((p) => p.id),
    referenceSlots,
    compiledImagePrompt,
    compiledVideoPrompt,
    dialectPrompts,
    compiledTtsText,
    speakerVoice: hasDialogue && speaker ? speaker.voiceConfig : null,
    speakerTag: hasDialogue && speaker ? speaker.tag : null,
    issues,
    hashes: {
      imageInputHash,
      videoInputHash,
      ttsInputHash,
    },
  };
}

/**
 * Builds 5–15s Speak/Listen Material Segments (素材段落) across an entire episode shot list.
 */
export function compileEpisodeMaterialSegments(
  shots: PipelineShot[],
  lockCard: AssetLockCard
): MaterialSegmentGroup[] {
  return groupShotsIntoMaterialSegments({
    shots,
    lockCard,
    resolveShotInput: (shot) => {
      const compiled = compileShotConsistencyPayload(
        shot,
        lockCard,
        'offline-simulator'
      );
      const activeCharacters = shot.characterIds
        .map((cid) => lockCard.characters.find((c) => c.id === cid))
        .filter((c): c is CharacterAsset => Boolean(c));
      const scene = lockCard.scenes.find((s) => s.id === shot.sceneId) ?? null;
      const activeProps = resolveActivePropsForShot(shot, lockCard);
      const speaker =
        lockCard.characters.find((c) => c.id === shot.speakerCharacterId) ??
        activeCharacters[0] ??
        null;
      const deliveryMode = shot.deliveryMode ?? 'spoken';
      const silentCoStars =
        shot.dialogue.trim().length > 0 && speaker && deliveryMode === 'spoken'
          ? activeCharacters.filter((c) => c.id !== speaker.id)
          : [];

      return {
        item: {
          shot,
          normalizedBlocking: compiled.normalizedBlocking,
          normalizedAction: compiled.normalizedAction,
          activeCharacters,
          speaker,
          silentCoStars,
          activeProps,
          scene,
        },
        referenceSlots: compiled.referenceSlots,
      };
    },
  });
}
