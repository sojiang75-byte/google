export interface LightDirectionItem {
  id: string;
  name: string;
  effect: string;
  bestFor: string;
  promptEn: string;
  promptZh: string;
}

export interface PortraitLightPattern {
  id: string;
  name: string;
  visualFeature: string;
  mood: string;
  promptEn: string;
  promptZh: string;
}

export interface SceneLightPreset {
  id: string;
  name: string;
  feel: string;
  sceneType: string;
  promptEn: string;
  promptZh: string;
}

export interface ShotSizeItem {
  id: string;
  name: string;
  framing: string;
  purpose: string;
  durationSec: string;
  promptZh: string;
}

export interface CameraAngleItem {
  id: string;
  name: string;
  position: string;
  psychology: string;
  promptZh: string;
}

export interface CameraMovementItem {
  id: string;
  name: string;
  motion: string;
  usage: string;
  safeForDialogue: boolean;
  promptZh: string;
}

export interface FocalLengthItem {
  id: string;
  mm: string;
  scenario: string;
  character: string;
}

export interface ShotComboTemplate {
  id: string;
  title: string;
  steps: string[];
  note: string;
}

export interface TroubleshootEntry {
  id: string;
  category: '光影' | '摄影机' | '提示词';
  symptom: string;
  rootCause: string;
  fix: string;
  recommendedKeywords: string;
}

export const LIGHT_DIRECTIONS: LightDirectionItem[] = [
  {
    id: 'side',
    name: '侧光（45°/90°）',
    effect: '强立体、有质感、明暗层次分明',
    bestFor: '人物塑造、情绪戏、质感叙事',
    promptEn: 'side light',
    promptZh: '侧光照明，明暗过渡有立体层次',
  },
  {
    id: 'rembrandt',
    name: '伦勃朗光',
    effect: '暗侧颧骨处呈现倒三角光斑，电影感强',
    bestFor: '人物特写、严肃对峙、悬疑深沉',
    promptEn: 'Rembrandt lighting',
    promptZh: '伦勃朗光，暗侧颧骨三角光斑，暗部保留细节',
  },
  {
    id: 'rim',
    name: '逆光 / 轮廓光',
    effect: '勾勒人物发丝与肩线轮廓，画面通透',
    bestFor: '意境开场、回忆杀、唯美情绪',
    promptEn: 'backlight, rim light',
    promptZh: '侧逆轮廓光勾出边缘，画面通透有纵深',
  },
  {
    id: 'three-point',
    name: '影棚三点布光',
    effect: '正左主光、正右辅光、后右轮廓光，干净统一',
    bestFor: '角色三视图、定妆图、锁定卡基准',
    promptEn: 'clean studio three-point lighting, neutral gray backdrop',
    promptZh: '干净统一的摄影棚三点式打光，正左主光、正右辅光、后右轮廓光',
  },
  {
    id: 'top',
    name: '顶光',
    effect: '眼窝与鼻下形成重影，压抑神秘',
    bestFor: '反派登场、审讯室、诡异危机',
    promptEn: 'top light, overhead shadow',
    promptZh: '顶光直射，眼窝鼻下压出深影，压抑肃杀',
  },
  {
    id: 'under',
    name: '底光（脚光）',
    effect: '由下往上反常受光，威胁感强',
    bestFor: '惊悚反转、恐怖夜戏、瞬间变脸',
    promptEn: 'under light, uplight',
    promptZh: '低位底光向上投射，反常阴影制造惊悚张力',
  },
  {
    id: 'front',
    name: '顺光（正面平光）',
    effect: '平、干净、少阴影、缺立体（易显 AI 假感）',
    bestFor: '仅限高调干净日常，常规戏慎用',
    promptEn: 'front light, flat',
    promptZh: '正面柔顺均匀受光，干净日常',
  },
];

export const PORTRAIT_PATTERNS: PortraitLightPattern[] = [
  {
    id: 'loop',
    name: '环形光',
    visualFeature: '光源略偏一侧，鼻侧短影成小环',
    mood: '自然、通用、日常对话最稳',
    promptEn: 'loop lighting, catchlight in eyes',
    promptZh: '自然环形人像光，眼神光清晰',
  },
  {
    id: 'rembrandt-p',
    name: '伦勃朗光',
    visualFeature: '暗侧颧骨下一块倒三角光斑',
    mood: '电影感、情绪浓度、人物深度',
    promptEn: 'Rembrandt lighting, catchlight in eyes',
    promptZh: '伦勃朗人像光，暗侧颧骨三角光，眼神光清晰',
  },
  {
    id: 'butterfly',
    name: '蝴蝶光',
    visualFeature: '光源正上方偏前，鼻下呈蝴蝶状短影',
    mood: '优雅、精致、女主特写魅力',
    promptEn: 'butterfly lighting, soft diffused beauty light',
    promptZh: '蝴蝶光修饰面部轮廓，柔和细腻有眼神光',
  },
  {
    id: 'split',
    name: '分割光',
    visualFeature: '90° 正侧受光，脸部一半亮一半暗',
    mood: '强烈戏剧张力、善恶对立、内心撕裂',
    promptEn: 'split lighting, high contrast half shadow',
    promptZh: '90度正侧分割光，半脸明半脸暗，戏剧反差强烈',
  },
];

export const SCENE_LIGHT_PRESETS: SceneLightPreset[] = [
  {
    id: 'golden-hour',
    name: '黄金时段暖光',
    feel: '温暖、氛围感、治愈通透',
    sceneType: '日常外景、情感升温戏',
    promptEn: 'golden hour, warm soft light',
    promptZh: '黄金时段暖阳斜射，柔和暖调，暗部柔和有层次',
  },
  {
    id: 'soft-portrait',
    name: '柔光人像',
    feel: '干净、高级、皮肤质感自然',
    sceneType: '女主特写、抒情对话戏',
    promptEn: 'soft diffused light, low contrast',
    promptZh: '大面积柔光漫射，明暗柔和过渡，眼神光清亮',
  },
  {
    id: 'noon-courtyard',
    name: '午后书院硬光',
    feel: '硬朗、通透、青石板锐利光斑',
    sceneType: '日戏公开对决、外景冲突',
    promptEn: 'hard afternoon sunlight, crisp shadows, high-key warm',
    promptZh: '明亮的午后阳光斜射，硬光，地面反光，暖色调高调通透',
  },
  {
    id: 'low-key-night',
    name: '冷低调悬疑夜戏',
    feel: '冷峻、紧张、大面积暗部阴影',
    sceneType: '夜戏潜行、悬疑对峙',
    promptEn: 'low-key, cool tone, 6500K night shadow',
    promptZh: '冷调低调夜戏，冷蓝月光侧逆勾边，大光比暗部留有细节',
  },
  {
    id: 'candle-night',
    name: '暖低调烛光 / 火光',
    feel: '暖橙摇曳、亲密暧昧或暗藏危机',
    sceneType: '古装夜戏、室内密谈、红帐婚床',
    promptEn: 'candlelight, warm flickering, 2800K low-key',
    promptZh: '低照度暖橙烛光摇曳，侧逆边光勾出轮廓，暗部有层次不过曝',
  },
  {
    id: 'lightning-flash',
    name: '雷光 / 冷闪',
    feel: '冷蓝短促、惊悚突变',
    sceneType: '情绪爆点、惊变反转瞬间',
    promptEn: 'cold blue lightning flash, dramatic rim',
    promptZh: '低照度环境中冷蓝雷光短暂扫过脸部，冷暖强烈反差',
  },
];

export const SHOT_SIZES: ShotSizeItem[] = [
  {
    id: 'extreme-long',
    name: '远景',
    framing: '大环境为主、人物占比很小',
    purpose: '交代时空环境、开场气势、空镜收尾',
    durationSec: '3-4 秒',
    promptZh: '远景',
  },
  {
    id: 'full',
    name: '全景',
    framing: '人物全身完整入画 + 空间关系',
    purpose: '交代人物走位、肢体动作、双方距离',
    durationSec: '3-4 秒',
    promptZh: '全景',
  },
  {
    id: 'medium',
    name: '中景',
    framing: '人物膝盖或腰部以上',
    purpose: '对话主力景别、推进叙事与手势互动',
    durationSec: '2-3 秒',
    promptZh: '中景',
  },
  {
    id: 'medium-close',
    name: '近景',
    framing: '人物胸部以上',
    purpose: '捕捉情绪变化、微表情与对手反应',
    durationSec: '2-3 秒',
    promptZh: '近景',
  },
  {
    id: 'close-up',
    name: '特写',
    framing: '面部或关键道具占满主要画面',
    purpose: '强情绪爆发、关键线索细节',
    durationSec: '2-3 秒',
    promptZh: '面部特写',
  },
  {
    id: 'extreme-close-up',
    name: '大特写',
    framing: '眼睛、嘴角或手指局部细节',
    purpose: '极致情绪冲击、每集结尾悬念钩子',
    durationSec: '2-3 秒',
    promptZh: '眼部大特写',
  },
];

export const CAMERA_ANGLES: CameraAngleItem[] = [
  {
    id: 'eye-level',
    name: '平视',
    position: '摄影机与角色视线齐平',
    psychology: '客观、自然、平等对话（最稳常用）',
    promptZh: '平视机位',
  },
  {
    id: 'over-shoulder',
    name: '过肩',
    position: '越过一方肩膀拍对面角色',
    psychology: '对话戏标配，锁死轴线与双方空间位置',
    promptZh: '过肩机位',
  },
  {
    id: 'low-angle',
    name: '仰拍',
    position: '摄影机在低处往上拍',
    psychology: '强化强大、威严、压迫感（反派 / 觉醒高光）',
    promptZh: '微仰拍机位',
  },
  {
    id: 'high-angle',
    name: '俯拍',
    position: '摄影机在高处往下拍',
    psychology: '突显弱小、孤立无援、被压制或全局审视',
    promptZh: '俯拍机位',
  },
  {
    id: 'pov',
    name: '主观（POV）',
    position: '代表角色的双眼第一视角',
    psychology: '极强代入感、步步逼近的紧张临场感',
    promptZh: '第一人称主观视角',
  },
  {
    id: 'dutch',
    name: '斜角（荷兰角）',
    position: '摄影机水平线刻意倾斜',
    psychology: '传达心理失衡、震惊崩塌、危机失控',
    promptZh: '斜角构图机位',
  },
];

export const CAMERA_MOVEMENTS: CameraMovementItem[] = [
  {
    id: 'static',
    name: '固定',
    motion: '机位完全不动',
    usage: '稳定客观，聚焦微表情与口型 —— 台词戏首选',
    safeForDialogue: true,
    promptZh: '固定镜头',
  },
  {
    id: 'push-in',
    name: '缓慢推镜',
    motion: '镜头平稳缓慢靠近主体',
    usage: '聚焦情绪递进、起势强调（无台词停顿处更稳）',
    safeForDialogue: false,
    promptZh: '缓慢推镜头',
  },
  {
    id: 'pull-out',
    name: '缓慢拉镜',
    motion: '镜头平稳缓慢远离主体',
    usage: '揭示整体环境、从喧闹转肃杀、场尾留白收束',
    safeForDialogue: false,
    promptZh: '缓慢拉镜头',
  },
  {
    id: 'pan',
    name: '平稳摇镜',
    motion: '机位不动，镜头缓慢左右转向',
    usage: '扫视空间环境、跟随角色视线转移',
    safeForDialogue: false,
    promptZh: '镜头平稳横摇',
  },
  {
    id: 'track',
    name: '平移 / 跟镜',
    motion: '摄影机平移或跟随人物行走',
    usage: '建立陪伴感、交代人物移动动线与追随',
    safeForDialogue: false,
    promptZh: '平稳跟拍镜头',
  },
  {
    id: 'orbit',
    name: '微环绕',
    motion: '围绕主体缓慢弧线运动',
    usage: '高光亮相、核心道具展示、宿命仪式感',
    safeForDialogue: false,
    promptZh: '围绕主体缓慢微环绕',
  },
  {
    id: 'crane',
    name: '平稳升降',
    motion: '机位垂直缓慢上升或下降',
    usage: '烘托宏大气势、情绪起伏收尾',
    safeForDialogue: false,
    promptZh: '机位平稳缓升',
  },
  {
    id: 'handheld',
    name: '轻微手持',
    motion: '克制的呼吸感微晃',
    usage: '纪实粗粝感、追逐窒息感、争执临场感',
    safeForDialogue: true,
    promptZh: '轻微手持呼吸感镜头',
  },
];

export const FOCAL_LENGTHS: FocalLengthItem[] = [
  {
    id: '24mm',
    mm: '24mm',
    scenario: '开场空间关系、双人全身走位、动作追逐纵深',
    character: '视角广、空间纵深强、清晰交代环境',
  },
  {
    id: '35mm',
    mm: '35mm',
    scenario: '常规中近景、人物关系互动、日常对手戏',
    character: '自然耐看、透视真实、全剧最百搭焦段',
  },
  {
    id: '50mm',
    mm: '50mm',
    scenario: '人物近景、正反打对话、情绪反应镜头',
    character: '接近人眼自然透视、面部比例真实不变形',
  },
  {
    id: '85mm',
    mm: '85mm',
    scenario: '眼神特写、强情绪顶点、每集结尾悬念钩子',
    character: '背景柔和虚化、剥离杂乱环境、极致突出人物眼神',
  },
];

export const SHOT_COMBO_TEMPLATES: ShotComboTemplate[] = [
  {
    id: 'dialogue',
    title: '对话戏标准四连',
    steps: ['正打近景（说话方）', '反打近景（倾听反应）', '手部 / 关键道具特写', '双人关系中景'],
    note: '所有机位保持在两人轴线同一侧，台词超 20 字中途切一次倾听反应。',
  },
  {
    id: 'crisis',
    title: '危机戏张力四连',
    steps: ['人物异样反应近景', '关键危机道具特写', '双人空间对峙中景', '情绪落点面部特写'],
    note: '用局部特写先埋炸弹，再拉回关系中景释放压迫感。',
  },
  {
    id: 'chase',
    title: '追赶戏动线四连',
    steps: ['动作爆发起点全景', '双人前后空间关系', '接触 / 阻拦动作瞬间', '喘息或惊愕反应落点'],
    note: '全程锁定移动方向（如统一从左向右跑），切镜才不会像迎头相撞。',
  },
  {
    id: 'cliffhanger',
    title: '结尾钩子三连',
    steps: ['反差反转台词近景', '对手瞬间沉默僵住', '85mm 眼神 / 手部大特写停住'],
    note: '最后一镜用固定 85mm 大特写定格 2-3 秒，把悬念留给下一集。',
  },
];

export const TROUBLESHOOT_ENTRIES: TroubleshootEntry[] = [
  {
    id: 'flat-face',
    category: '光影',
    symptom: '画面平、没立体感、像证件照大头贴',
    rootCause: '未写光源方向，模型默认给了正面顺光平光',
    fix: '禁用顺光/平光，明确写出侧光（45°）或伦勃朗光，标明主光从哪一侧打来。',
    recommendedKeywords: '侧光照明，伦勃朗光，暗部保留层次，不要平光',
  },
  {
    id: 'patchwork-cuts',
    category: '光影',
    symptom: '多镜头剪在一起像“好几部片拼的”，忽冷忽暖',
    rootCause: '单镜各写各的光，全片没锁死同一套主光源方向与色温',
    fix: '先建本剧锁定卡：同一场戏锁死同一主光方向 + 同一色温，后期用统一暖调/冷调 LUT 拉齐。',
    recommendedKeywords: '延续本场右侧暖色主光，色温一致，光位锁定',
  },
  {
    id: 'plastic-skin',
    category: '光影',
    symptom: '人物皮肤像塑料蜡像、面部过曝发白无细节',
    rootCause: '光打得太满太平，缺少暗部过渡、眼神光与胶片颗粒',
    fix: '留出一侧暗部阴影，补上眼神光（catchlight）、真实皮肤纹理与 35mm 胶片颗粒。',
    recommendedKeywords: '眼神光清晰，真实皮肤毛孔纹理，暗部有层次不过曝，35mm胶片颗粒',
  },
  {
    id: 'monotone-shots',
    category: '摄影机',
    symptom: '全片都是半身中景大头，看十秒就审美疲劳没重点',
    rootCause: '景别单一，缺少空间交代与特写重音',
    fix: '严守节奏铁律：禁止连续三个相同景别，按“远—全—中—近—特”呼吸交替。',
    recommendedKeywords: '全景交代空间 -> 近景对话 -> 85mm面部特写落点',
  },
  {
    id: 'cctv-angle',
    category: '摄影机',
    symptom: '人物没气势、对话像监控摄像头拍出来的',
    rootCause: '机位永远死守正平视，没用机位高度操控心理压迫感',
    fix: '按角色强弱势选角度：强者/反派用微仰拍，受压制用俯拍，对话切过肩机位。',
    recommendedKeywords: '微仰拍强化压迫气场 / 过肩机位交代对峙关系',
  },
  {
    id: 'broken-lipsync',
    category: '摄影机',
    symptom: '画面乱晃、人物说话时嘴型崩坏或脸部变形',
    rootCause: '一个镜头塞了多种运镜，或在说台词时做了大幅推拉摇移',
    fix: '严守运镜三纪律：① 一镜只用一种运镜；② 运镜必写“缓慢/平稳”；③ 台词时段用固定镜头不推拉。',
    recommendedKeywords: '固定镜头，机位稳定不动，面部清晰不变形',
  },
  {
    id: 'vague-cinematic',
    category: '提示词',
    symptom: '写了“电影感、高级感、氛围感”，出片依然很土很假',
    rootCause: '抽象形容词模型无法执行，必须拆解为具体摄影系统与光位参数',
    fix: '把“电影感”替换成具体四维光（方向+软硬+色温+影调）并附上真人摄影系统后缀配方。',
    recommendedKeywords: 'ARRI Alexa 35 电影机质感，Cooke S4/i 镜头，35mm Kodak Vision3 胶片颗粒，低对比低饱和',
  },
];
