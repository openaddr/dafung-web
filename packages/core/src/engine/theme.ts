// 古风设计系统:玄墨鎏金色板(漆黑为纸/鎏金为骨)、朱砂/青绿/黛青/靛青、地产分组色、玩家色、动效时长/缓动。
// 改这里即全局换肤/换动效节奏。
//
// 配色与动效唯一源:本文件 Theme / Motion 对象。Tailwind token 由
// scripts/generate-theme-tokens.ts 自动生成 src/app/styles/tokens.css(bun run gen:theme),
// 改色改节奏只改这里——旧「与 style.css 双源人工同步」的约定已随 React/Tailwind 迁移作废。
import type { CityTier } from "./economy";

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const hex = (h: string): Rgb => {
  const s = h.replace("#", "");
  return {
    r: parseInt(s.slice(0, 2), 16),
    g: parseInt(s.slice(2, 4), 16),
    b: parseInt(s.slice(4, 6), 16),
  };
};

export const rgba = (c: Rgb, a = 1): string => `rgba(${c.r},${c.g},${c.b},${a})`;

export const Theme = {
  // 玄墨鎏金核心配色(方向 D #489/ADR-0026,值换血 #509:漆黑为纸,鎏金为骨——
  // 纸系=玄墨深底阶,纸色文字阶(原 ink 系,改名对齐值,git 考古:ADR-0038),金系=漆金阶;详见 docs/design/DESIGN.md §3 方向 D)
  bg: hex("1f1a13"), // 玄墨底(全局底·案头漆黑)
  bgDeep: hex("16110c"), // 玄墨底之深(远山/阴影衬,比底更沉)
  panel: hex("2b2317"), // 墨面板(笺纸面→墨面)
  panelHi: hex("3d3325"), // 墨面板衬里/hover
  paperHi: hex("3b3222"), // 卷轴体渐变亮端(ScrollShell/ConfirmDialog 深纸面)
  paperLo: hex("241d13"), // 卷轴体渐变暗端
  paper: hex("f4ecd8"), // 纸色(正文/标题;深底上的纸色字,由 ink 改名对齐值,git 考古:ADR-0038)
  paperDim: hex("c6b491"), // 淡纸(次级文字,对 panelHi 仍 ≥4.5:1;由 inkDim 改名,git 考古:ADR-0038)
  lacquer: hex("332a1e"), // 浓墨漆木(主按钮底/卷轴杆)——墨=落子无悔,主行动色
  matchWoodShade: hex("27180c"), // V27 案几木纹压色
  matchWoodSurface: hex("543d2b"), // 案几上的交易方式与次级按钮
  matchWoodRim: hex("966f4a"), // 案几暖褐收边
  seatCandidateSurface: hex("f7e6bc"), // V27 可选席位格的浅金底
  seatPickedSurface: hex("ead3ac"), // V27 草选席位格的压印底
  pawnPickedEdge: hex("13736c"), // V27 草选圆棋的青绿内环
  pawnPickedRing: hex("a0e6cc"), // V27 草选圆棋的浅青外环
  lacquerGold: hex("d9b95c"), // 漆底金字(墨钮文字/杆箍线)
  gold: hex("d9b95c"), // 鎏金(轮次/能量/金印/描边,不再作按钮底)
  goldBright: hex("ecd28a"), // 亮金(行军拖影/高亮)
  goldDeep: hex("c8a13a"), // 熟金(金字可读档:对 panel/paperHi 各底 ≥5:1,小字红线优先;
  // #509 就地调值——票面建议 #8a6a1c 对深底仅 ≈3.3:1 不达 4.5,故取亮一档)
  money: hex("79a965"), // 青绿(收入,深底提亮档)
  danger: hex("e2634d"), // 朱砂(危险/破产/朱钮/扣减文字;语义收窄 #506,
  // 值取「深底小字 ≥4.5」与「朱钮纸白字 ≈2.9(过渡,S4/S9 印章漆金化后重形)」的平衡点)
  // 在线/成功(深底提亮档:对 panel 4.9:1)
  success: hex("35a374"),
  sealQing: hex("76aaa5"), // 黛青(次级印章,中性事件;深底提亮档)
  jishi: hex("82a4cc"), // 靛青(即时族,#281 反应锦囊标签章/族色:与朱砂标签章、金底技章
  // 区分的第三种章色;深底面板上 ≈6:1 达 AA,生成 token --color-jishi)
  defenseShield: hex("7aa2d4"), // 防御盾的蓝色描边与填充，详情防御数值共用

  // 驿道
  roadMain: hex("8a6c44"), // 主路褐(深底提亮一档,S6 棋盘深底化可再调)
  roadSide: hex("c07f47"), // 支路赭石(深底提亮一档)

  // 暗金饰线(远山/书法;由 inkwash 改名 goldWash,git 考古:ADR-0038——色相归金族、低亮度装饰线)
  goldWash: hex("9c8a5e"),

  groupNames: {
    a: "中原",
    b: "荆楚",
    c: "岭南",
    d: "巴蜀",
    e: "西凉",
    f: "幽燕",
    g: "青徐",
    h: "江东",
  } as Record<string, string>,

  // 城池档位两字名(ADR-0042 决策 6/7:读数场合缀「名城」式两字名,板上不立文字牌)。
  // 单字 tier 唯一源 = economy.CityTier;上游 UI 直接取用,不各写各的对照。
  cityTierNames: {
    县: "县城",
    郡: "郡城",
    奇: "奇城",
    名: "名城",
  } as Record<CityTier, string>,

  // ── 属性色变体(#253 布局骨架)──
  // 一属性一色;每属性两档:无后缀 = 墨面档(#509 换血后宣纸面已是深底,此档按
  // panel/panelHi 深底调亮,小字 ≥4.5:1),Bright = 漆木深底(仪表条)亮变体(值沿用)。
  // 徽章/数值一律吃 --color-attr-* token,组件零硬编码色值。
  // 生成器(gen:theme)只认顶层 Rgb，属性色平铺为 attr* 键。
  attrCash: hex("7cab66"), // 现金 = 青绿(重要数字最高优先,brush 加大)
  attrCashBright: hex("8fbf77"), // 现金·漆底亮档
  attrCity: hex("76aaa5"), // 城池 = 黛青(同 sealQing)
  attrCityBright: hex("7fb0ad"), // 城池·漆底亮档(黛青提亮,原型无此件,按同族推导)
  attrGem: hex("d89a55"), // 珍宝 = 橙金
  attrGemBright: hex("e09a52"), // 珍宝·漆底亮档
  attrSkillBright: hex("e07a6a"), // 玩家持技·漆底亮档

  // V27 高区分八色，始终按房间 colorIndex 取色。第八席深梅紫。
  playerColors: [
    hex("083098"),
    hex("ac333c"),
    hex("3ca08c"),
    hex("ce7a1a"),
    hex("e4ce65"),
    hex("7b5db0"),
    hex("6fccf5"),
    hex("5b2147"),
  ],

  // 深墨背景上的次级国号印用浅字。
  playerSealTexts: [
    hex("aab8ea"),
    hex("eda4a4"),
    hex("9ad0bf"),
    hex("f3bd82"),
    hex("eee0a8"),
    hex("c3b1e4"),
    hex("a7def3"),
    hex("deaecb"),
  ],

  cityArt: {
    // 五阶由暗至亮。屋面色阶与 playerColors 席序一致，朱、青和烟灰取自 #1905 原件。
    roofs: [
      ["151f3b", "263a68", "405d94", "6b83b0", "9aafd1"].map(hex),
      ["351c1a", "6e3530", "9d5245", "ba7863", "d5a07f"].map(hex),
      ["173b35", "2c6253", "4c8f79", "77b39b", "b0d2b7"].map(hex),
      ["392715", "704d28", "a47238", "c59561", "ddbb93"].map(hex),
      ["3d3517", "79682d", "ad963f", "c7b36c", "dfce98"].map(hex),
      ["302443", "51406e", "785fa1", "a18abf", "c5b5d6"].map(hex),
      ["1a3643", "2d6177", "4d91ad", "78b4ce", "a6d2e5"].map(hex),
      ["341f2d", "663952", "935476", "b77999", "d3a5bf"].map(hex),
    ],
    neutral: ["37342e", "6c675c", "969184", "bab4a6", "d9d2c3"].map(hex),
    focusedPlinth: hex("bed3d7"),
    focusedPlinthEdge: hex("2f6477"),
    focusedPlaque: hex("e8f3f3"),
    firePlinth: hex("f0b268"),
    firePlinthEdge: hex("9f4d12"),
    firePlinthHalo: hex("d87926"),
    friendlyFireLight: hex("ffe2a0"),
    friendlyFireDark: hex("b65b24"),
    burnFill: hex("bd542d"),
    // #1905 锁定原型的「数值在下」图稿。
    plinthBase: {
      shadow: hex("58402b"),
      shadowOpacity: 0x37 / 0xff,
      top: hex("ccb48d"),
      leftSide: hex("7c6248"),
      rightSide: hex("81664a"),
      front: hex("4b3c30"),
      upperRim: hex("ac906a"),
      lowerRim: hex("3a2f25"),
    },
    levelStone: {
      recess: hex("332920"),
      top: hex("faf0dc"),
      side: hex("a59072"),
      faceTop: hex("f5ecd9"),
      faceBottom: hex("e3d2ad"),
    },
    capitalFlag: {
      socket: hex("55402d"),
      timberDark: hex("493125"),
      timberLight: hex("a17952"),
      clothStart: hex("c6883b"),
      clothMiddle: hex("f4d380"),
      clothEnd: hex("e6b454"),
      clothEdge: hex("563923"),
    },
    nameplate: {
      ink: hex("222c35"),
      defense: hex("82abc6"),
      shield: hex("f3f0e8"),
      empty: hex("b4b4ad"),
      frame: hex("5c5953"),
      neutralFrame: hex("604b37"),
      neutralFill: hex("efe2c8"),
      readoutStroke: hex("f1e3c7"),
      divider: hex("565b60"),
    },
    burning: {
      flame: hex("8c3624"),
      ink: hex("fff0d4"),
    },
    road: hex("eae0cc"),
    roadEdge: hex("998264"),
    roadArrow: hex("7c674b"),
  },
} as const;

// ── 动效 token(R3-C1 #88):时长 + 缓动唯一源,CSS 一律 var() 消费 ──
// 与 Theme 同走 gen:theme 管线生成 --dur-* / --ease-*。呼吸/脉冲类统一挂 --dur-ambient,
// 个体允许整数倍/半频特例(如 calc(var(--dur-ambient) / 2) = 1.3s 半频);
// dur 值为毫秒数:CSS 侧由生成器拼 ms 单位序列化,JS 侧(fx/timings.ts)直接取数,
// 数值恰等于某 token 的 FX/DICE 字段引用 Motion(单点同步),其余编排窗口保留字面量。
export const Motion = {
  /** 时长阶梯(毫秒):短→长依次承担 反馈 → 面板 → 大件 → 演出 → 常驻。 */
  dur: {
    /** 锦囊滑选要跟得上逐张掠过，回位稍缓，便于辨认原牌位。 */
    handRaise: 55,
    /** 按压/hover 即时反馈(80ms,一触即应)。 */
    instant: 80,
    handLower: 95,
    /** 遮罩、高亮等轻量快过渡(150ms;对齐旧 fast 0.15s 口径)。 */
    fast: 150,
    /** 面板入退场、屏幕切换(250ms;对齐旧 mid 0.25s 口径)。 */
    med: 250,
    /** 大件入场单拍(400ms;对齐旧 slow 0.4s 口径)。 */
    slow: 400,
    /** 胜利阶梯、镜头等揭晓感长拍(600ms)。 */
    reveal: 600,
    /** 浮字类瞬时演出(1300ms)。fx/timings.ts FX.floaterMs 与 --dur-fx 同源(经 Motion)。 */
    fx: 1300,
    /** 都城停条带飞行(1800ms):fx.css fx-banner-fly 消费 var(--dur-banner);
     *  JS 编排窗 FX.haltBannerMs = 本值 + 100ms 清理余量(fx/timings.ts 单点换算,
     *  #117 收编)。回合横幅已退役(#958),本 token 归条带独用。 */
    banner: 1800,
    /** 常驻呼吸基准(2600ms):旌旗摇曳/光晕脉动等 infinite 呼吸统一挂此,个体允许整数倍/半频。 */
    ambient: 2600,
  },
  /** 缓动四条:入场/退场/回弹/呼吸各一,替换全仓 8 种并存缓动。 */
  ease: {
    /** 入场/放大类默认:起快收慢(cubic-bezier(0.22,1,0.36,1),即旧 easeOutQuint 系手感)。 */
    out: "cubic-bezier(0.22, 1, 0.36, 1)",
    /** 退场/离场类:起慢收快(cubic-bezier(0.4,0,1,1)),元素加速离场不拖泥带水。 */
    in: "cubic-bezier(0.4, 0, 1, 1)",
    /** 回弹弹入(back 类统一此条):过冲再落定(cubic-bezier(0.34,1.56,0.64,1)),签面/标题弹跳用。 */
    outBack: "cubic-bezier(0.34, 1.56, 0.64, 1)",
    /** 呼吸/脉冲与行军/镜头:easeInOutSine(cubic-bezier(0.45,0,0.55,1)),两端缓中段匀。 */
    sine: "cubic-bezier(0.45, 0, 0.55, 1)",
  },
} as const;

export const playerColor = (index: number): Rgb =>
  Theme.playerColors[index % Theme.playerColors.length];

/** 淡化底色上的国号印用明字，席位实色底用 playerSealPaint。 */
export const playerSealText = (index: number): Rgb =>
  Theme.playerSealTexts[index % Theme.playerSealTexts.length];

// 按席色顺序给实色席印选择明字或墨字。
const playerSealUsesDarkInk = [false, false, true, true, true, false, true, false] as const;
const seatDarkInk = hex("140f0c");
// 深席色上的小字在叠加对局金光和纸纹后仍需足够亮，紫底余量最小。
const seatLightInk = hex("ffffff");

export function playerSealPaint(index: number) {
  const darkInk = playerSealUsesDarkInk[index % playerSealUsesDarkInk.length];
  return {
    fill: playerColor(index),
    ink: darkInk ? seatDarkInk : seatLightInk,
  };
}

/** 玩家可选国号字池(装饰用)。 */
export const GUOHAO_POOL = [
  "魏",
  "蜀",
  "吴",
  "燕",
  "齐",
  "楚",
  "韩",
  "赵",
  "秦",
  "晋",
  "凉",
  "雍",
  "徐",
  "豫",
  "青",
  "幽",
  "荆",
  "扬",
  "益",
  "交",
  "梁",
  "隋",
  "唐",
  "宋",
  "越",
  "巴",
  "黔",
  "滇",
  "陇",
  "衮",
];
