import type { AssetLockCard, PipelineShot } from './types.ts';

export type WastePromptLayerId =
  | 'reference'
  | 'style'
  | 'blocking'
  | 'camera'
  | 'performance'
  | 'audio'
  | 'keep';

export interface ShotPrescriptionResult {
  patch: Partial<
    Pick<
      PipelineShot,
      | 'sceneId'
      | 'characterIds'
      | 'speakerCharacterId'
      | 'propIds'
      | 'deliveryMode'
      | 'shotSize'
      | 'cameraAngle'
      | 'cameraMovement'
      | 'focalLength'
      | 'durationSec'
      | 'blocking'
      | 'actionDescription'
      | 'dialogue'
      | 'seed'
    >
  >;
  appliedLayer: string;
  changeNote: string;
}

export interface LockCardWritebackResult {
  nextLockCard: AssetLockCard;
  targetSection: string;
  writebackNote: string;
  alreadyPresent: boolean;
}

export interface WasteClipDiagnosticRule {
  id: string;
  index: number;
  primaryLayerGroup: WastePromptLayerId;
  symptom: string;
  targetLayersLabel: string;
  skillDiagnosisGuide: string;
  buildShotPrescription: (
    shot: PipelineShot,
    lockCard: AssetLockCard
  ) => ShotPrescriptionResult;
  buildLockCardWriteback: (
    shot: PipelineShot,
    lockCard: AssetLockCard
  ) => LockCardWritebackResult;
}

export const WASTE_LAYER_FILTER_TABS: Array<{
  id: 'all' | WastePromptLayerId;
  label: string;
}> = [
  { id: 'all', label: '全部 22 类' },
  { id: 'reference', label: '参考与身份层' },
  { id: 'style', label: '画风与光影层' },
  { id: 'blocking', label: '站位与道具层' },
  { id: 'camera', label: '镜头与运镜层' },
  { id: 'performance', label: '表演与动作层' },
  { id: 'audio', label: '声音与口型层' },
  { id: 'keep', label: '保持与防崩层' },
];

const FACIAL_REDUNDANCY_REGEX =
  /(大眼睛|双眼皮|高鼻梁|瓜子脸|鹅蛋脸|浓眉|长发披肩|短发|白皙皮肤|小麦色皮肤|五官端正|英俊|漂亮)/g;

const VISUAL_DEFECT_NEGATIVE_WORDS_REGEX =
  /，?(不要|禁止|杜绝|避免)(塑料皮肤|塑料蜡像皮肤|过曝塑料蜡像皮肤|油光|皮肤发油|皮肤油光|脸上高光|手指变形|崩脸)/g;

function appendClauseOnce(existing: string, clause: string): {
  updated: string;
  alreadyPresent: boolean;
} {
  const trimmed = existing.trim();
  const cleanClause = clause.trim();
  if (trimmed.includes(cleanClause)) {
    return { updated: trimmed, alreadyPresent: true };
  }
  const sep = trimmed.length === 0 ? '' : trimmed.endsWith('。') ? '' : '，';
  return {
    updated: `${trimmed}${sep}${cleanClause}`,
    alreadyPresent: false,
  };
}

function closerShotSize(current: string): string {
  const ladder = ['大远景', '全景', '中景', '近景', '面部特写'];
  const idx = ladder.indexOf(current);
  if (idx === -1) return '近景';
  return ladder[Math.min(ladder.length - 1, idx + 1)];
}

export const WASTE_CLIP_DIAGNOSTIC_RULES: WasteClipDiagnosticRule[] = [
  {
    id: 'face-drift',
    index: 1,
    primaryLayerGroup: 'reference',
    symptom: '脸变了，不像同一个人',
    targetLayersLabel: '参考 → 镜头',
    skillDiagnosisGuide:
      '身份板干净、一人一张；删掉文字里的长相描述；转头、转身的幅度改小，或者拆成两个镜头；景别拉近一档；光的方向和冷暖全段不变；时长缩短。',
    buildShotPrescription: (shot) => {
      const cleanedAction = shot.actionDescription
        .replace(FACIAL_REDUNDANCY_REGEX, '')
        .replace(/大幅度转头|猛地转身|快速转头/g, '头只微微转向一侧、主要靠眼神看过去')
        .trim();
      const nextAction =
        cleanedAction === shot.actionDescription.trim()
          ? `${cleanedAction || '角色保持正面稳定角度'}，头部仅轻微转动、主要靠眼神变化传递情绪`
          : cleanedAction;
      const nextSize = closerShotSize(shot.shotSize);
      const nextDur = Math.min(shot.durationSec, 4);
      return {
        patch: {
          shotSize: nextSize,
          cameraMovement: '固定镜头',
          durationSec: nextDur,
          actionDescription: nextAction,
        },
        appliedLayer: '参考层 + 镜头层',
        changeNote: `已剔除五官冗余词、收小转头幅度，并将景别拉近至「${nextSize}」、锁定固定镜头与 ${nextDur}s 时长`,
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const clause = '人物五官发型完全由身份板接管，单镜严禁大幅度180度转头导致重绘漂脸';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      void shot;
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局画风锁定句',
        writebackNote: `已在全局锁定句补入防漂脸规范：「${clause}」`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'character-cloning',
    index: 2,
    primaryLayerGroup: 'reference',
    symptom: '一个角色变成两个，或多出人',
    targetLayersLabel: '参考 / 保持',
    skillDiagnosisGuide:
      '只放出场角色的图；三视图写明是同一个人；写「画面里只有某某和某某」「同一角色不要复制成多人」。',
    buildShotPrescription: (shot, lockCard) => {
      const activeChars = lockCard.characters.filter((c) =>
        shot.characterIds.includes(c.id)
      );
      const names =
        activeChars.map((c) => c.tag).join('与') ||
        lockCard.characters[0]?.tag ||
        '主角';
      const guardText = `画面里只有${names}，无路人入镜`;
      const { updated } = appendClauseOnce(shot.blocking, guardText);
      return {
        patch: {
          blocking: updated,
        },
        appliedLayer: '参考层 + 保持层',
        changeNote: `已在站位与人数边界中锁死：「${guardText}」，未勾选角色绝不注入参考槽`,
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '同一角色三视图为同一人严禁分身复制成多人，严禁出现未点名的多余路人';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.negativeGuardLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, negativeGuardLock: updated },
        targetSection: '全片固定排除项',
        writebackNote: `已补回全片防分身铁律：「${clause}」`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'left-right-flip',
    index: 3,
    primaryLayerGroup: 'blocking',
    symptom: '左右颠倒、人物瞬移',
    targetLayersLabel: '站位',
    skillDiagnosisGuide:
      '写清谁在左谁在右、摄影机在哪一侧；放站位全景；动作接上一段的结尾。',
    buildShotPrescription: (shot, lockCard) => {
      const chars = lockCard.characters.filter((c) =>
        shot.characterIds.includes(c.id)
      );
      const scene = lockCard.scenes.find((s) => s.id === shot.sceneId);
      const leftRightSpec =
        chars.length >= 2
          ? `${chars[0].tag}固定在画面左侧，${chars[1].tag}固定在画面右侧，摄影机锁定轴线同侧不越轴`
          : `${chars[0]?.tag ?? '主体'}固定在画面三分点位置，摄影机不越轴`;
      const base = scene?.axisLock ? `${leftRightSpec}` : leftRightSpec;
      return {
        patch: {
          blocking: base,
          cameraMovement: '固定镜头',
        },
        appliedLayer: '站位层',
        changeNote: `已显式写死左右站位与机位轴线：「${base}」`,
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const chars = lockCard.characters.filter((c) =>
        shot.characterIds.includes(c.id)
      );
      const clause =
        chars.length >= 2
          ? `镜头在正面轴线时固定${chars[0].tag}在左、${chars[1].tag}在右，跨镜严禁换边越轴`
          : '摄影机严格固定主轴线机位，跨镜严禁左右镜像翻转';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const res = appendClauseOnce(sc.axisLock, clause);
        alreadyPresent = res.alreadyPresent;
        return { ...sc, axisLock: res.updated };
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes },
        targetSection: `场景 ${shot.sceneId} 轴线锁`,
        writebackNote: `已将左右轴线纪律补回场景锁定卡：「${clause}」`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'scene-background-chaos',
    index: 4,
    primaryLayerGroup: 'reference',
    symptom: '场景变样、背景乱',
    targetLayersLabel: '参考',
    skillDiagnosisGuide: '只放一张场景图；场景图里不能有人。',
    buildShotPrescription: (shot, lockCard) => {
      const validSceneId =
        lockCard.scenes.find((s) => s.id === shot.sceneId)?.id ??
        lockCard.scenes[0]?.id ??
        shot.sceneId;
      const sceneName =
        lockCard.scenes.find((s) => s.id === validSceneId)?.name ?? '固定场景';
      const { updated } = appendClauseOnce(
        shot.blocking,
        `背景严格沿用${sceneName}唯一空镜空间布局`
      );
      return {
        patch: {
          sceneId: validSceneId,
          cameraMovement: '固定镜头',
          blocking: updated,
        },
        appliedLayer: '参考层',
        changeNote: `已锁定唯一空镜场景槽 ${validSceneId}（${sceneName}）并固定机位防止背景重绘`,
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const clause = '仅采用单一无人空镜空间布局与窗户陈设方位，背景家具陈设跨镜零增删';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const res = appendClauseOnce(sc.axisLock, clause);
        alreadyPresent = res.alreadyPresent;
        return { ...sc, axisLock: res.updated };
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes },
        targetSection: `场景 ${shot.sceneId} 空间锁`,
        writebackNote: `已在当前场景卡补入单一空镜背景约束：「${clause}」`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'camera-wild-drift',
    index: 5,
    primaryLayerGroup: 'camera',
    symptom: '镜头乱动、景别不对',
    targetLayersLabel: '镜头',
    skillDiagnosisGuide:
      '先改摄影机：写死「固定镜头」，或写在哪、离多远、怎么动、最后停在哪。',
    buildShotPrescription: (shot) => {
      const focalMap: Record<string, string> = {
        大远景: '24mm',
        全景: '24mm',
        中景: '35mm',
        近景: '50mm',
        面部特写: '85mm',
        局部特写: '85mm',
      };
      const matchedFocal = focalMap[shot.shotSize] ?? '50mm';
      return {
        patch: {
          cameraMovement: '固定镜头',
          cameraAngle: '平视机位',
          focalLength: matchedFocal,
        },
        appliedLayer: '镜头层',
        changeNote: `已将运镜锁死为「固定镜头 + 平视机位」，并校准景别「${shot.shotSize}」对应物理焦段为 ${matchedFocal}`,
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const clause = '常规叙事与对话优先采用三脚架固定机位，景别与物理焦段严格一一对应';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const res = appendClauseOnce(sc.axisLock, clause);
        alreadyPresent = res.alreadyPresent;
        return { ...sc, axisLock: res.updated };
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes },
        targetSection: `场景 ${shot.sceneId} 机位规范`,
        writebackNote: `已将三脚架固定机位与焦段匹配规范补回场景卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'unwanted-or-missing-cut',
    index: 6,
    primaryLayerGroup: 'camera',
    symptom: '想切没切，或不该切的切了',
    targetLayersLabel: '镜头',
    skillDiagnosisGuide:
      '要切写「切 + 景别」，新镜头开头写清景别、角度和画面里有什么；一镜到底删掉所有「切」。',
    buildShotPrescription: (shot) => {
      const cleanedAction = shot.actionDescription
        .replace(/切到|切至|转到|来到|变成|切换镜头/g, '顺势衔接')
        .replace(/切(全景|中景|近景|特写)/g, '保持当前景别')
        .trim();
      const cleanedBlocking = shot.blocking
        .replace(/切到|切至|转到|来到|变成/g, '位于')
        .trim();
      return {
        patch: {
          actionDescription: cleanedAction,
          blocking: cleanedBlocking,
        },
        appliedLayer: '镜头层',
        changeNote:
          '已清理单镜内易误导模型连续变形的「转到/来到/变成/切」歧义词，确保单镜一镜到底干净利落',
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '单镜内保持单一连续景别不乱跳切，多镜切换统一由归并层以「切+景别」硬切指令控制';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局镜头衔接规范',
        writebackNote: `已将「一镜一景别、硬切用切+景别」规范沉淀入全局锁定卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'wrong-or-extra-action',
    index: 7,
    primaryLayerGroup: 'performance',
    symptom: '动作做错、多了动作',
    targetLayersLabel: '表演',
    skillDiagnosisGuide:
      '一拍一个动作；大动作拆成准备、执行、结果；写清用哪只手。',
    buildShotPrescription: (shot) => {
      const firstClause =
        shot.actionDescription
          .split(/[；;。]/)
          .map((s) => s.trim())
          .filter(Boolean)[0] ?? '角色动作克制';
      const handExplicit =
        firstClause.includes('左手') || firstClause.includes('右手')
          ? firstClause
          : `${firstClause}（右手单手完成单一动作，其余肢体保持稳定）`;
      return {
        patch: {
          actionDescription: handExplicit,
        },
        appliedLayer: '表演层',
        changeNote: `已收敛为「一拍单一动作 + 明确左右手」：「${handExplicit}」`,
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '表演遵循一拍单一可见动作与明确左右手原则，严禁单镜堆叠多重连续大动作';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局表演调度规范',
        writebackNote: `已在全局锁定卡补入「一拍一动作、明确左右手」表演约束`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'wooden-mannequin-acting',
    index: 8,
    primaryLayerGroup: 'performance',
    symptom: '人物木，像假人',
    targetLayersLabel: '表演',
    skillDiagnosisGuide:
      '拆成手、呼吸、身体、视线：说话前先吸一口气，说到一半移开视线。',
    buildShotPrescription: (shot) => {
      const hasLine = shot.dialogue.trim().length > 0;
      const microBeat = hasLine
        ? '开口前微吸一口气，手指轻扣桌面边缘，说到后半句眼神微垂移开半寸再收住'
        : '胸口有自然轻微呼吸起伏，指尖微收紧，眼神从凝视微微闪动后定住';
      const base = shot.actionDescription
        .replace(/很难过|很生气|很紧张|很震惊|很开心/g, '')
        .trim();
      const merged = base ? `${base}；${microBeat}` : microBeat;
      return {
        patch: {
          actionDescription: merged,
        },
        appliedLayer: '表演层',
        changeNote:
          '已把抽象情绪拆解为「呼吸 + 手指 + 眼神落点」三拍可见微表演，消除木偶感',
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '人物保留真实自然胸腔呼吸、眨眼频率与眼神微焦点变化，克制生活化表演';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局表演质感锁',
        writebackNote: `已将自然呼吸与微表情生理细节补入全局画风锁定句`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'crowd-multi-person-chaos',
    index: 9,
    primaryLayerGroup: 'blocking',
    symptom: '多人的戏乱成一团',
    targetLayersLabel: '站位 / 表演',
    skillDiagnosisGuide:
      '先写最显眼的人；同一时间只让一个人做大动作。',
    buildShotPrescription: (shot, lockCard) => {
      const leadId = shot.speakerCharacterId || shot.characterIds[0];
      const leadTag =
        lockCard.characters.find((c) => c.id === leadId)?.tag ?? '主焦点角色';
      const others = lockCard.characters
        .filter((c) => shot.characterIds.includes(c.id) && c.id !== leadId)
        .map((c) => c.tag);
      const othersNote =
        others.length > 0
          ? `；同框${others.join('、')}保持静止旁听注视，不抢戏不做大动作`
          : '';
      return {
        patch: {
          blocking: `视觉主焦点锁定${leadTag}在前景显眼位${othersNote}`,
          actionDescription: `${leadTag}单独完成主动作：${shot.actionDescription.trim()}${othersNote}`,
        },
        appliedLayer: '站位层 + 表演层',
        changeNote: `已按「一人动、众人看」重构主次调度：锁定 ${leadTag} 为唯一动作焦点`,
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const clause = '多人同框遵循「一人动、旁人静看」主次调度，严禁多人同时做大幅度肢体动作';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const res = appendClauseOnce(sc.axisLock, clause);
        alreadyPresent = res.alreadyPresent;
        return { ...sc, axisLock: res.updated };
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes },
        targetSection: `场景 ${shot.sceneId} 群戏调度锁`,
        writebackNote: `已在场景卡补入多人同框「一人动、旁人看」纪律`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'frame-too-static-dead',
    index: 10,
    primaryLayerGroup: 'camera',
    symptom: '画面太死',
    targetLayersLabel: '镜头 / 表演',
    skillDiagnosisGuide:
      '加一点环境在动：风、烟、灯光、窗外的车。',
    buildShotPrescription: (shot) => {
      const hasLine = shot.dialogue.trim().length > 0;
      const ambientMotion =
        '空气中微风轻拂衣角发丝，背景光斑与环境微尘轻轻浮动';
      const { updated } = appendClauseOnce(
        shot.actionDescription,
        ambientMotion
      );
      return {
        patch: {
          cameraMovement: hasLine ? '固定镜头' : '手持呼吸感微晃',
          actionDescription: updated,
        },
        appliedLayer: '镜头层 + 表演层',
        changeNote: hasLine
          ? '已保留对白固定机位防崩口型，并在表演层注入微风衣角与环境光斑动态'
          : '已切换为「手持呼吸感微晃」并注入微风衣角与环境光影微动态',
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const clause = '环境保留自然微风、窗外树影或室内空气浮尘等细微真实动态';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const res = appendClauseOnce(sc.lightingLock, clause);
        alreadyPresent = res.alreadyPresent;
        return { ...sc, lightingLock: res.updated };
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes },
        targetSection: `场景 ${shot.sceneId} 环境光影动态`,
        writebackNote: `已在场景光影锁定句中补入真实环境微动态`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'lip-sync-wrong-character',
    index: 11,
    primaryLayerGroup: 'audio',
    symptom: '嘴对错了人、台词串人',
    targetLayersLabel: '声音',
    skillDiagnosisGuide:
      '同一时刻一个人开口，写清先后（「小猫说完，女主才……」）；没说话的人写明嘴巴闭着。',
    buildShotPrescription: (shot, lockCard) => {
      const resolvedSpeaker =
        shot.speakerCharacterId || shot.characterIds[0] || null;
      const speakerTag =
        lockCard.characters.find((c) => c.id === resolvedSpeaker)?.tag ?? '说话人';
      const listeners = lockCard.characters
        .filter((c) => shot.characterIds.includes(c.id) && c.id !== resolvedSpeaker)
        .map((c) => c.tag);
      const closeMouthClause =
        listeners.length > 0
          ? `仅${speakerTag}一人开口说话，同框${listeners.join('、')}全程双唇闭合安静倾听`
          : `仅${speakerTag}一人清晰开口说话`;
      const { updated } = appendClauseOnce(
        shot.actionDescription,
        closeMouthClause
      );
      return {
        patch: {
          speakerCharacterId: resolvedSpeaker,
          deliveryMode: 'spoken',
          cameraMovement: '固定镜头',
          actionDescription: updated,
        },
        appliedLayer: '声音层',
        changeNote: `已显式锁定唯一开口角色为「${speakerTag}」，并强制写入同框旁听角色双唇闭合`,
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '同一时刻仅限唯一点名说话人张嘴，其余同框角色必须全程闭唇倾听严禁串嘴';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.negativeGuardLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, negativeGuardLock: updated },
        targetSection: '全片防串嘴锁定规矩',
        writebackNote: `已将多人同框「唯一说话人开口、旁听闭嘴」规则写入全片锁定卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'inner-monologue-open-mouth',
    index: 12,
    primaryLayerGroup: 'audio',
    symptom: '心里话张着嘴念出来',
    targetLayersLabel: '声音',
    skillDiagnosisGuide: '改成「内心独白」，写明嘴唇不动。',
    buildShotPrescription: (shot) => {
      const cleaned = shot.actionDescription
        .replace(/开口说|张嘴说|说道/g, '神色微动')
        .trim();
      const { updated } = appendClauseOnce(
        cleaned,
        '角色双唇全程自然紧闭不动，仅靠眼神与微表情演绎内心独白'
      );
      return {
        patch: {
          deliveryMode: 'inner_monologue',
          actionDescription: updated,
        },
        appliedLayer: '声音层',
        changeNote:
          '已将口型模式切换为「内心独白（全程闭嘴不动）」，并在表演层同步写入双唇紧闭',
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '凡内心独白与画外音段落，画面内角色嘴唇一律保持闭合不动';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.negativeGuardLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, negativeGuardLock: updated },
        targetSection: '全片心声闭嘴规则',
        writebackNote: `已将内心独白/画外音闭嘴规则补入全片锁定卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'voice-timbre-changed',
    index: 13,
    primaryLayerGroup: 'audio',
    symptom: '声音换了人',
    targetLayersLabel: '声音',
    skillDiagnosisGuide:
      '声音描述从锁定卡原样复制；拿满意的一段，剪 3–5 秒干净的人声当音频参考。',
    buildShotPrescription: (shot, lockCard) => {
      const resolvedSpeaker =
        shot.speakerCharacterId ||
        shot.characterIds[0] ||
        lockCard.characters[0]?.id ||
        null;
      const ch = lockCard.characters.find((c) => c.id === resolvedSpeaker);
      return {
        patch: {
          speakerCharacterId: resolvedSpeaker,
        },
        appliedLayer: '声音层',
        changeNote: ch
          ? `已重新绑定 ${ch.tag} 的锁定声纹（${ch.voiceConfig.voiceId} · ${ch.voiceConfig.stylePrompt}），确保原样复用锁定卡声音描述`
          : '已校准说话角色声纹绑定',
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const targetId = shot.speakerCharacterId || shot.characterIds[0];
      let alreadyPresent = false;
      const nextChars = lockCard.characters.map((ch) => {
        if (ch.id !== targetId) return ch;
        const res = appendClauseOnce(
          ch.voiceConfig.stylePrompt,
          '跨镜保持固定音色共鸣与稳定语速'
        );
        alreadyPresent = res.alreadyPresent;
        return {
          ...ch,
          voiceConfig: {
            ...ch.voiceConfig,
            stylePrompt: res.updated,
          },
        };
      });
      const tag =
        lockCard.characters.find((c) => c.id === targetId)?.tag ?? '当前角色';
      return {
        nextLockCard: { ...lockCard, characters: nextChars },
        targetSection: `角色「${tag}」声纹描述锁`,
        writebackNote: `已加固角色「${tag}」锁定卡声音描述，后续每镜一字不差原样注入`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'lip-sync-out-of-sync',
    index: 14,
    primaryLayerGroup: 'audio',
    symptom: '口型对不上',
    targetLayersLabel: '声音 / 镜头',
    skillDiagnosisGuide:
      '台词减到 5 秒一两句；写清语气；说话时镜头固定。',
    buildShotPrescription: (shot) => {
      const charCount = shot.dialogue.replace(/\s+/g, '').length;
      const recommendedSec = Math.min(
        10,
        Math.max(shot.durationSec, Math.ceil(charCount / 4.5) + 1)
      );
      return {
        patch: {
          cameraMovement: '固定镜头',
          shotSize:
            shot.shotSize === '大远景' || shot.shotSize === '全景'
              ? '近景'
              : shot.shotSize,
          durationSec: recommendedSec,
        },
        appliedLayer: '声音层 + 镜头层',
        changeNote: `已将说话镜头锁死为「固定镜头」，并按台词字数校准时长至 ${recommendedSec}s 留足发音口型空间`,
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '凡有角色当面开口说台词的镜头一律固定机位不推不拉，每5秒控制在1至2句短台词内';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局对白机位铁律',
        writebackNote: `已将「开口说话必锁固定镜头」铁律写入全局锁定卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'oily-plastic-skin',
    index: 15,
    primaryLayerGroup: 'keep',
    symptom: '皮肤发油、反光、塑料感',
    targetLayersLabel: '保持 / 风格',
    skillDiagnosisGuide:
      '删掉所有描述这些毛病的词（包括「不要……」）；改写成肤色稳定、毛孔自然、柔和漫射光、曝光不变。',
    buildShotPrescription: (shot) => {
      const cleanedAction = shot.actionDescription
        .replace(VISUAL_DEFECT_NEGATIVE_WORDS_REGEX, '')
        .trim();
      const { updated } = appendClauseOnce(
        cleanedAction,
        '面部受柔和漫射光照明，肤色稳定毛孔自然'
      );
      return {
        patch: {
          actionDescription: updated,
        },
        appliedLayer: '保持层 + 风格层',
        changeNote:
          '已清除反向触发油光的负面皮肤词，改为正向「柔和漫射光、肤色稳定毛孔自然」',
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const cleanedNeg = lockCard.negativeGuardLock
        .replace(VISUAL_DEFECT_NEGATIVE_WORDS_REGEX, '')
        .replace(/^，+|，+$/g, '')
        .trim();
      const positiveSkin =
        '肤色稳定，毛孔自然，皮肤质感每一帧一致，柔和漫射光，曝光恒定不变';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        positiveSkin
      );
      const negChanged = cleanedNeg !== lockCard.negativeGuardLock.trim();
      return {
        nextLockCard: {
          ...lockCard,
          globalStyleLock: updated,
          negativeGuardLock:
            cleanedNeg || '不要画面内嵌文字和字幕，不要背景音乐',
        },
        targetSection: '全局画风与正向皮肤守恒锁',
        writebackNote:
          '已从排除栏剥离「不要塑料皮肤/油光」等易反触发负面词，并在全局风格锁补入正向皮肤守恒句',
        alreadyPresent: alreadyPresent && !negChanged,
      };
    },
  },
  {
    id: 'garbled-onscreen-subtitles',
    index: 16,
    primaryLayerGroup: 'keep',
    symptom: '出字幕、乱码字',
    targetLayersLabel: '保持',
    skillDiagnosisGuide: '写「不要字幕和画面文字」。',
    buildShotPrescription: (shot) => {
      const cleanedBlocking = shot.blocking
        .replace(/招牌写着|屏幕上显示文字|纸上写着大字/g, '无文字纯视觉图案')
        .trim();
      return {
        patch: {
          blocking: cleanedBlocking,
          seed: ((shot.seed + 137) % 8999) + 1000,
        },
        appliedLayer: '保持层',
        changeNote:
          '已清理构图中的可读文字诱因并轮换新抽卡种子，配合保持层强制屏蔽内嵌字幕与乱码',
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '不要任何内嵌字幕、水印、角标和画面可读文字';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.negativeGuardLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, negativeGuardLock: updated },
        targetSection: '全片固定排除项',
        writebackNote: `已加固全片无字净版锁定项：「${clause}」（字幕统一由后期 SRT 轨挂载）`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'unwanted-bgm',
    index: 17,
    primaryLayerGroup: 'keep',
    symptom: '冒出背景音乐',
    targetLayersLabel: '保持',
    skillDiagnosisGuide:
      '写「不要背景音乐」；写法 C 的 non_diegetic_music 写 None。',
    buildShotPrescription: (shot) => {
      const cleanedAction = shot.actionDescription
        .replace(/配乐响起|BGM|背景音乐|悲伤的音乐|激昂音乐/gi, '仅保留现场干净环境声')
        .trim();
      return {
        patch: {
          actionDescription: cleanedAction,
        },
        appliedLayer: '保持层',
        changeNote:
          '已移除提示词中的音乐联想词，锁死仅输出干净现场音与干声（H3 non_diegetic_music: None）',
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '不要任何生成的背景音乐与配乐旋律（仅保留干净现场环境声，配乐留到后期剪辑统一铺设）';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.negativeGuardLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, negativeGuardLock: updated },
        targetSection: '全片固定排除项',
        writebackNote: `已在锁定卡强化禁生成 BGM 规则，保障后期混音轨干净无底噪干扰`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'style-color-mismatch',
    index: 18,
    primaryLayerGroup: 'style',
    symptom: '画风、色调和上一段对不上',
    targetLayersLabel: '风格',
    skillDiagnosisGuide: '风格句和场景光从锁定卡原样复制。',
    buildShotPrescription: (shot, lockCard) => {
      const cleanedAction = shot.actionDescription
        .replace(/赛博朋克|高饱和霓虹|冷蓝滤镜|黑白风|动漫风|油画风/g, '')
        .trim();
      const validSceneId =
        lockCard.scenes.find((s) => s.id === shot.sceneId)?.id ??
        lockCard.scenes[0]?.id ??
        shot.sceneId;
      return {
        patch: {
          sceneId: validSceneId,
          actionDescription: cleanedAction || shot.actionDescription,
        },
        appliedLayer: '风格层',
        changeNote:
          '已剔除单镜私自夹带的冲突色调词，100% 原样继承锁定卡全局画风句与当前场景固定光位',
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const clause = '全段色温、光比与阴影冷暖方向全程恒定，跨镜头严禁跳色温';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const res = appendClauseOnce(sc.lightingLock, clause);
        alreadyPresent = res.alreadyPresent;
        return { ...sc, lightingLock: res.updated };
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes },
        targetSection: `场景 ${shot.sceneId} 光线锁定句`,
        writebackNote: `已在场景光线句补入色温光比恒定约束，后续各镜一字不差复制`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'prop-scale-or-hand-swap',
    index: 19,
    primaryLayerGroup: 'blocking',
    symptom: '道具忽大忽小、换手、消失',
    targetLayersLabel: '站位',
    skillDiagnosisGuide: '写尺寸、在谁手里、哪只手；放道具图。',
    buildShotPrescription: (shot, lockCard) => {
      const allProps = lockCard.props ?? [];
      const activeIds =
        shot.propIds && shot.propIds.length > 0
          ? shot.propIds
          : allProps.length > 0
            ? [allProps[0].id]
            : [];
      const firstProp = allProps.find((p) => p.id === activeIds[0]);
      const owner =
        lockCard.characters.find(
          (c) =>
            c.id ===
            (firstProp?.defaultOwnerId ||
              shot.speakerCharacterId ||
              shot.characterIds[0])
        )?.tag ?? '持有人';
      const propClause = firstProp
        ? `${owner}右手稳持${firstProp.name}（固定尺寸：${firstProp.materialAndScale}，全程不换手不消失）`
        : `${owner}右手持握关键道具且全程尺寸固定不换手`;
      const { updated } = appendClauseOnce(shot.blocking, propClause);
      return {
        patch: {
          propIds: activeIds,
          blocking: updated,
        },
        appliedLayer: '站位层',
        changeNote: `已显式挂载道具参考图槽并锁死持有人、左右手与物理尺寸：「${propClause}」`,
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const allProps = lockCard.props ?? [];
      if (allProps.length === 0) {
        const newPropId = 'PR-AUTO-01';
        return {
          nextLockCard: {
            ...lockCard,
            props: [
              {
                id: newPropId,
                name: '本场核心手持道具',
                aliases: ['道具'],
                materialAndScale: '固定真实物理比例（右手持握不换手）',
                defaultOwnerId:
                  shot.speakerCharacterId ||
                  shot.characterIds[0] ||
                  lockCard.characters[0]?.id ||
                  'CH-001',
              },
            ],
          },
          targetSection: '关键道具锁定表',
          writebackNote: '已在锁定卡新增关键道具尺寸与默认持有人条目',
          alreadyPresent: false,
        };
      }
      const targetPropId = shot.propIds?.[0] ?? allProps[0].id;
      let alreadyPresent = false;
      const nextProps = allProps.map((pr) => {
        if (pr.id !== targetPropId) return pr;
        const res = appendClauseOnce(
          pr.materialAndScale,
          '全程固定右手持握严禁忽大忽小或凭空消失'
        );
        alreadyPresent = res.alreadyPresent;
        return { ...pr, materialAndScale: res.updated };
      });
      const propName =
        allProps.find((p) => p.id === targetPropId)?.name ?? targetPropId;
      return {
        nextLockCard: { ...lockCard, props: nextProps },
        targetSection: `道具「${propName}」尺寸与持握锁`,
        writebackNote: `已将固定持握与物理尺寸防缩水规则补回道具卡「${propName}」`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'action-cut-off-early',
    index: 20,
    primaryLayerGroup: 'camera',
    symptom: '动作没做完就结束了',
    targetLayersLabel: '镜头',
    skillDiagnosisGuide: '内容太多，拆成两段，或者减台词。',
    buildShotPrescription: (shot) => {
      const nextDur = Math.min(10, shot.durationSec + 2);
      const firstAction =
        shot.actionDescription
          .split(/[；;。]/)
          .map((s) => s.trim())
          .filter(Boolean)[0] ?? shot.actionDescription;
      return {
        patch: {
          durationSec: nextDur,
          actionDescription: `${firstAction}，动作落定后停顿半秒收帧`,
        },
        appliedLayer: '镜头层',
        changeNote: `已精简本镜冗余次要动作、保留核心一拍落点，并将单镜时长延展至 ${nextDur}s 留足收帧余量`,
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause = '每镜只承载单一核心动作落点并在末尾预留0.5秒静止收帧余量';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局镜头节奏锁',
        writebackNote: `已将「单镜单落点 + 0.5s 收帧余量」补回全局锁定卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'flat-no-cinematic-depth',
    index: 21,
    primaryLayerGroup: 'style',
    symptom: '画面平，没有电影感',
    targetLayersLabel: '风格 → 镜头 → 表演 → 环境',
    skillDiagnosisGuide:
      '按这个顺序升级：风格换成具体参照；机位、距离、落点写清；表演拆细；最后加环境动态。别靠堆「电影感、高级感」。',
    buildShotPrescription: (shot) => {
      const nextAngle =
        shot.cameraAngle === '平视机位' && shot.characterIds.length >= 2
          ? '过肩机位'
          : shot.cameraAngle === '平视机位'
            ? '微仰拍机位'
            : shot.cameraAngle;
      const nextFocal =
        shot.shotSize === '面部特写' || shot.shotSize === '近景'
          ? '85mm'
          : shot.focalLength;
      const cleanedBlocking = shot.blocking
        .replace(/电影感|高级感|氛围感|质感拉满/g, '')
        .trim();
      const { updated: nextBlocking } = appendClauseOnce(
        cleanedBlocking,
        '前景带轻微失焦遮挡层次，主光在侧脸形成明暗立体过渡与清晰眼神光'
      );
      return {
        patch: {
          cameraAngle: nextAngle,
          focalLength: nextFocal,
          blocking: nextBlocking,
        },
        appliedLayer: '风格 → 镜头 → 站位光影层',
        changeNote: `已剔除空洞形容词，升级为「${nextAngle} + ${nextFocal} 浅景深 + 前景虚化遮挡与侧脸明暗眼神光」`,
      };
    },
    buildLockCardWriteback: (_shot, lockCard) => {
      const clause =
        '侧逆主光塑造3:1明暗立体光比与清晰眼神光，前后景浅景深层次分明，严禁平光满打';
      const { updated, alreadyPresent } = appendClauseOnce(
        lockCard.globalStyleLock,
        clause
      );
      return {
        nextLockCard: { ...lockCard, globalStyleLock: updated },
        targetSection: '全局摄影与光比参照锁',
        writebackNote: `已将「3:1 侧逆立体光比 + 前后景浅景深 + 清晰眼神光」具体摄影参照补回全局锁定卡`,
        alreadyPresent,
      };
    },
  },
  {
    id: 'tabletop-clutter-morph',
    index: 22,
    primaryLayerGroup: 'blocking',
    symptom: '桌台面上的东西乱变、多出瓶罐锅具',
    targetLayersLabel: '站位 / 场景台面锁 / 道具驻留',
    skillDiagnosisGuide:
      '场景图台面必须净空无杂物；删掉站位里的「绝无筷筒/不锈钢锅/卡式炉」等反向触发否定词，改写为正向「空旷平整台面仅保留在场锁定道具」；已上桌道具跨镜持续勾选绑定，灶台/擦桌等非道具区显式设为无道具净空区。',
    buildShotPrescription: (shot, lockCard) => {
      const cleanedBlocking = shot.blocking
        .replace(
          /[（(][^（）()]*(?:绝无|严禁|不要|禁止|无任何)[^（）()]*[）)]/g,
          ''
        )
        .trim();
      const matchedProps = (lockCard.props ?? []).filter((p) => {
        if (Array.isArray(shot.propIds)) return shot.propIds.includes(p.id);
        const text = `${shot.blocking} ${shot.actionDescription} ${shot.dialogue}`;
        return [p.name, ...(p.aliases ?? [])].some(
          (tok) => Boolean(tok) && text.includes(tok)
        );
      });
      const propClause =
        matchedProps.length > 0
          ? `平整净空的桌面/台面上仅保留${matchedProps.map((p) => p.name).join('与')}原貌`
          : '桌面与台面全程平整空旷净空';
      const { updated: nextBlocking } = appendClauseOnce(
        cleanedBlocking,
        propClause
      );
      return {
        patch: {
          blocking: nextBlocking,
          propIds: matchedProps.map((p) => p.id),
        },
        appliedLayer: '站位与道具驻留层',
        changeNote:
          matchedProps.length > 0
            ? `已剔除反向触发杂物词并显式锁定台面在场道具（${matchedProps.map((p) => p.name).join('、')}）`
            : '已剔除反向触发杂物词并将本镜显式设为「无道具净空台面区」',
      };
    },
    buildLockCardWriteback: (shot, lockCard) => {
      const stripToxicNeg = (raw?: string) =>
        (raw ?? '')
          .replace(
            /[（(][^（）()]*(?:严禁|不要|绝无|禁止|切勿|不得|不可|无任何|此时无)[^（）()]*[）)]/g,
            ''
          )
          .replace(
            /[：:；;，,]?\s*(?:除当前镜头[^。；;）)]*[，,]\s*)?(?:严禁|不要|绝无|禁止|切勿|不得|不可|无任何|台面此时无|此时无)[^。；;）)]*/g,
            ''
          )
          .replace(/^[，,；;：:\s]+|[，,；;：:\s]+$/g, '')
          .trim();

      const clause =
        '桌面与台面全程保持平整净空，仅呈现当前镜头在场锁定道具原貌';
      let alreadyPresent = false;
      const nextScenes = lockCard.scenes.map((sc) => {
        if (sc.id !== shot.sceneId) return sc;
        const purified = stripToxicNeg(sc.surfaceLock);
        const strippedChanged = purified !== (sc.surfaceLock ?? '').trim();
        const res = appendClauseOnce(purified, clause);
        alreadyPresent = res.alreadyPresent && !strippedChanged;
        return { ...sc, surfaceLock: res.updated };
      });
      const nextProps = (lockCard.props ?? []).map((pr) => {
        const purifiedSpec = stripToxicNeg(pr.materialAndScale);
        if (purifiedSpec && purifiedSpec !== pr.materialAndScale.trim()) {
          alreadyPresent = false;
          return { ...pr, materialAndScale: purifiedSpec };
        }
        return pr;
      });
      return {
        nextLockCard: { ...lockCard, scenes: nextScenes, props: nextProps },
        targetSection: `场景 ${shot.sceneId} 台面陈设恒定锁 + 道具材质正向化`,
        writebackNote: `已剔除锁定卡内易触发模型凭空生成瓶罐锅具的否定杂物词，并写入「${shot.sceneId}」正向台面净空恒定锁`,
        alreadyPresent,
      };
    },
  },
];

