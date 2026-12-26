import type { SoundEvent } from "@app/fx/sound-clips";

const groups = [
  ["opening", "界面与开局"],
  ["movement", "行军与拼点"],
  ["cities", "城池攻防"],
  ["cash", "银两与交割"],
  ["cards", "锦囊与响应窗"],
  ["finale", "破产与终局"],
] as const;

type Group = (typeof groups)[number][0];

interface SoundRecording {
  readonly label: string;
  readonly file: string;
  /** 原录音的绝对试听音量，按最响的 100 ms 与对局成品配平。 */
  readonly volume: number;
}

export interface SoundRow {
  group: Group;
  label: string;
  when: string;
  recordings?: readonly SoundRecording[];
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
  stamp: { group: "opening", label: "石印", when: "定都「筑」章、探宝成功「得」印及通用印章" },
  gameStart: { group: "opening", label: "起兵短号", when: "全员定都正式起兵，配乐暂时放轻" },
  diceLand: { group: "movement", label: "骰签落定", when: "骰签定面，或拼点签面依次落定" },
  verdictChime: {
    group: "movement",
    label: "判词磬·中性",
    when: "中缝印落下时，旁观或打平的玩家听见单音",
  },
  verdictChimeWin: {
    group: "movement",
    label: "判词磬·己胜",
    when: "中缝印落下时，拼点获胜的本座听见上行双音",
  },
  verdictChimeLose: {
    group: "movement",
    label: "判词磬·己败",
    when: "中缝印落下时，拼点失利的本座听见下行双音",
  },
  buy: { group: "cities", label: "购地成交", when: "购地成功，「据」章钤定" },
  upgrade: { group: "cities", label: "城防升级", when: "城防升级或公道买卖实际提升城池等级" },
  cityHit: {
    group: "cities",
    label: "城池受击",
    when: "火攻扣防。同次火烧连营只响最重城损",
    recordings: [{ label: "石击录音", file: "audio-stone-impact.ogg", volume: 0.2 }],
  },
  cityBreach: { group: "cities", label: "破防", when: "城池被打至降级，或都城防御打空" },
  cityConquest: { group: "cities", label: "攻陷", when: "非都城被攻陷，随易主或归无主落定" },
  coin: {
    group: "cash",
    label: "银两归账",
    when: "同拨普通收入在首枚铜钱抵达时合响一次，轮末守城收益每轮只响一次",
    recordings: [{ label: "硬币落木地板录音", file: "coin-drop.ogg", volume: 0.035 }],
  },
  pay: { group: "cash", label: "失去银子", when: "独立扣掉银两，负向金额出现" },
  cashTransfer: {
    group: "cash",
    label: "铜钱交接",
    when: "玩家转账或珍宝交割，收款方的铜钱抵达席位",
  },
  ledgerClose: {
    group: "cash",
    label: "账册合拢",
    when: "出售资产后清偿债务。同次珍宝交割由交接声承接",
  },
  jinnangDraw: {
    group: "cards",
    label: "锦囊入手",
    when: "本座实际摸牌，同一段行军只响一次",
    recordings: [{ label: "卷纸录音", file: "scroll-unroll.ogg", volume: 1 }],
  },
  jinnangCountered: { group: "cards", label: "识破铜扣", when: "识破的结果确定生效" },
  jinnangRestored: { group: "cards", label: "反识破回音", when: "反识破最终恢复原锦囊的效果" },
  reactionOpen: { group: "cards", label: "开窗轻叩", when: "本座首次出现可应答的响应窗" },
  reactionTick: { group: "cards", label: "末段提醒", when: "响应窗剩 3 秒，本座仍可应答" },
  bankrupt: { group: "finale", label: "倒旗起锣", when: "确认破产出局，倒旗起拍" },
  coinsBox: { group: "finale", label: "撒币短响", when: "破产出局仪式中的撒币拍" },
  victoryDrum: { group: "finale", label: "终局单鼓", when: "正常终局的胜利卷轴登场" },
  victory: {
    group: "finale",
    label: "称帝落印与短号",
    when: "胜利卷轴朱印落定，接起兵时的短号",
  },
};

const entries = Object.entries(rows) as [SoundEvent, SoundRow][];
export const soundGroups = groups.map(([key, label]) => ({
  key,
  label,
  rows: entries.filter(([, row]) => row.group === key),
}));

/** 客户端随包提供的试听原录音。 */
export function auditionRecordingFiles() {
  return entries.flatMap(([, { recordings }]) =>
    recordings ? recordings.map(({ file }) => file) : [],
  );
}
