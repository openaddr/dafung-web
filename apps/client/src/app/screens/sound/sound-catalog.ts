import { ORIGINAL_CLIPS, soundClipFile, soundClipGain, type SoundEvent } from "@app/fx/sound-clips";

const groups = [
  ["opening", "界面与开局"],
  ["movement", "行军与拼点"],
  ["cities", "城池攻防"],
  ["cash", "银两与交割"],
  ["cards", "锦囊与应答"],
  ["finale", "破产与终局"],
] as const;

type Group = (typeof groups)[number][0];

interface SoundRecording {
  readonly label: string;
  readonly file: string;
  /** 对照版本的绝对试听音量，按最响的 100 ms 与对局成品配平。 */
  readonly volume: number;
}

export interface SoundRow {
  group: Group;
  label: string;
  when: string;
  recordings?: readonly SoundRecording[];
}

function original(event: keyof typeof ORIGINAL_CLIPS, label: string): SoundRecording {
  const clip = ORIGINAL_CLIPS[event];
  return { label, file: soundClipFile(clip), volume: soundClipGain(clip) };
}

/** 手机导入的录音保留各条目原有试听音量，独立于成品的裁剪、混制与调音。 */
export function localCandidateVolume(event: SoundEvent): number {
  switch (event) {
    case "diceLand":
    case "stamp":
    case "bankrupt":
      return 0.3;
    case "coin":
      return 0.8;
    case "coinsBox":
      return 0.26;
    default:
      return 1;
  }
}

// 试听与对局共用 SoundEvent，新增声音时编译检查是否补齐了游戏触发说明。
const rows: Record<SoundEvent, SoundRow> = {
  reconnectFailure: { group: "opening", label: "重连提示", when: "连接恢复失败，出现恢复操作" },
  stamp: {
    group: "opening",
    label: "石印",
    when: "定都、探宝成功、挟天子以令诸侯回旋落印及普通起签",
  },
  gameStart: { group: "opening", label: "起兵短号", when: "全员定都正式起兵，配乐暂时放轻" },
  diceLand: {
    group: "movement",
    label: "骰签落定",
    when: "骰签定面，或拼点签面依次落定",
    recordings: [original("diceLand", "旧版木块敲击")],
  },
  ambushClash: {
    group: "movement",
    label: "半路杀出",
    when: "行人被拦停，路口交枪时响一声",
  },
  verdictChime: {
    group: "movement",
    label: "拼点音效·旁观或平局",
    when: "旁观拼点或打成平局时，印章落下响一声",
  },
  verdictChimeWin: {
    group: "movement",
    label: "拼点音效·获胜",
    when: "你赢得拼点时，印章落下响两声，先低后高",
  },
  verdictChimeLose: {
    group: "movement",
    label: "拼点音效·落败",
    when: "你输掉拼点时，印章落下响两声，先高后低",
  },
  buy: { group: "cities", label: "购地成交", when: "购地成功，盖上「据」印" },
  upgrade: {
    group: "cities",
    label: "城防升级",
    when: "城防升级或公道买卖实际提升城池等级，木榫连扣两记",
    recordings: [original("upgrade", "旧版木榫扣合")],
  },
  stoneFlight: { group: "cities", label: "投石破空", when: "投石生效，石弹飞向城楼时响一声" },
  cityHit: {
    group: "cities",
    label: "投石落城",
    when: "投石或火烧连营扣防但未破防时，响一记短石击",
    recordings: [
      original("cityHit", "旧版短石击"),
      { label: "石击录音", file: "audio-stone-impact.ogg", volume: 0.137 },
    ],
  },
  ramRoll: { group: "cities", label: "冲车推进", when: "冲车生效，车架向城门推进时吱响" },
  ramHit: { group: "cities", label: "冲车撞门", when: "冲车扣防但未破防，撞木触门时响一声" },
  mend: { group: "cities", label: "修缮合砖", when: "修缮补回防御值时，随砖块合拢响一锤" },
  reinforce: { group: "cities", label: "增援入城", when: "增援补回防御值时，援旗短促一振" },
  fortify: { group: "cities", label: "布防立盾", when: "布防增加护盾时，甲片扣合一声" },
  shieldHit: {
    group: "cities",
    label: "护盾格挡",
    when: "直接攻击只扣护盾时响一声，火烧连营整张牌只扣盾时合响一次",
  },
  fireBlast: { group: "cities", label: "火攻爆燃", when: "火攻扣防但未破防时，城头响一记爆燃" },
  fireSweep: {
    group: "cities",
    label: "火烧连营",
    when: "至少一城扣盾或扣防，火头沿驿道展开时响一次",
  },
  purify: { group: "cities", label: "净化灭火", when: "净化清除燃烧时，随水浪响一声" },
  cityBreach: { group: "cities", label: "破防", when: "城池被打至降级，或都城防御打空" },
  cityConquest: { group: "cities", label: "攻陷", when: "非都城被攻陷，城池易主或变为无主" },
  coin: {
    group: "cash",
    label: "银两归账",
    when: "同一批收入在首枚铜钱抵达时只响一次，守城收益每轮只响一次",
    recordings: [
      original("coin", "旧版铜钱落木"),
      { label: "硬币落木地板录音", file: "coin-drop.ogg", volume: 0.035 },
    ],
  },
  pay: { group: "cash", label: "失去银子", when: "独立扣掉银两，负向金额出现" },
  cashTransfer: {
    group: "cash",
    label: "铜钱交接",
    when: "玩家转账或珍宝交割，收款方的铜钱抵达席位",
    recordings: [original("cashTransfer", "旧版铜钱交接")],
  },
  ledgerClose: {
    group: "cash",
    label: "账册合拢",
    when: "出售资产后清偿债务。同次珍宝交割由交接声承接",
  },
  stealTreasure: { group: "cards", label: "窃玉偷香", when: "珍宝易手，玉佩飞回得主时轻碰一下" },
  marchBonus: { group: "cards", label: "急行令", when: "每张增步生效，令箭向前掠过时响一次" },
  cityDamageBonus: {
    group: "cards",
    label: "临阵磨枪",
    when: "磨石沿刃划出火星，每张加成生效时响一次",
  },
  skipDraw: {
    group: "cards",
    label: "兵粮寸断",
    when: "粮袋斩开、断粮生效时响一次，跳过摸牌时不响",
  },
  jinnangDraw: {
    group: "cards",
    label: "锦囊入手",
    when: "你摸到锦囊或用草船借箭收牌时，一次入手多张也只响一声",
    recordings: [
      original("jinnangDraw", "旧版纸擦"),
      { label: "卷纸录音", file: "scroll-unroll.ogg", volume: 1 },
    ],
  },
  jinnangCountered: { group: "cards", label: "识破铜扣", when: "识破的结果确定生效" },
  jinnangRestored: { group: "cards", label: "反识破回音", when: "反识破后，原来的锦囊恢复生效" },
  reactionOpen: { group: "cards", label: "应答提示", when: "首次提示你可以应答" },
  reactionTick: { group: "cards", label: "倒计时提醒", when: "还剩 3 秒，你仍可应答" },
  bankrupt: {
    group: "finale",
    label: "倒旗起锣",
    when: "确认破产出局，旗帜开始倒下",
    recordings: [original("bankrupt", "旧版倒旗锣声")],
  },
  coinsBox: { group: "finale", label: "铜钱散落", when: "破产出局时，铜钱散落" },
  victoryDrum: {
    group: "finale",
    label: "终局单鼓",
    when: "正常终局的胜利卷轴登场",
    recordings: [original("victoryDrum", "旧版终局单鼓")],
  },
  victory: {
    group: "finale",
    label: "称帝落印与短号",
    when: "胜利卷轴朱印落定，接起兵时的短号",
  },
};

export function soundLabel(sound: SoundEvent): string {
  return rows[sound].label;
}

const entries = Object.entries(rows) as [SoundEvent, SoundRow][];
export const soundGroups = groups.map(([key, label]) => ({
  key,
  label,
  rows: entries.filter(([, row]) => row.group === key),
}));

/** 客户端随包提供的对照录音。 */
export function auditionRecordingFiles() {
  return entries.flatMap(([, { recordings }]) =>
    recordings ? recordings.map(({ file }) => file) : [],
  );
}
