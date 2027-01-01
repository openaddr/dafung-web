import type { TileDef } from "../engine/board";
import type { LoadedMap } from "../engine/board-loader";
import type { BroadcastRecord } from "../engine/broadcast-record";
import { capitalSupplyAmountOf, cityIncomeOf } from "../engine/city-income";
import { INITIAL_CITY_LEVEL } from "../engine/constants";
import { cityProtectionCooldown, fullDefenseOf } from "../engine/defense";
import { cityTradeTermsOf, type PropertyDef } from "../engine/economy";
import type { GameEvent } from "../engine/game-events";
import { GAMEPLAY_LOG_CATEGORIES, type CityBurning, type LogEvent } from "../engine/model";
import type { HoldingRecord } from "../engine/player-record";
import type { SeatPlayer } from "./seat-record";

export type WarlordDetails = Readonly<
  Pick<
    SeatPlayer,
    | "id"
    | "guohao"
    | "colorIndex"
    | "cash"
    | "position"
    | "capitalIndex"
    | "isBankrupt"
    | "properties"
    | "heldSkills"
    | "treasures"
    | "jinnangHandCount"
  >
>;

type SeatPlayerDetails = WarlordDetails & { readonly jinnangHand: readonly string[] };

/** 从已投影的座位数据按席查阅；公开玩家资料与本席牌面各有明确读口。 */
export function readSeatDetails(players: readonly SeatPlayerDetails[], seat: number) {
  const warlords: WarlordDetails[] = players.map(
    ({
      id,
      guohao,
      colorIndex,
      cash,
      position,
      capitalIndex,
      isBankrupt,
      properties,
      heldSkills,
      treasures,
      jinnangHandCount,
    }) => ({
      id,
      guohao,
      colorIndex,
      cash,
      position,
      capitalIndex,
      isBankrupt,
      properties,
      heldSkills,
      treasures,
      jinnangHandCount,
    }),
  );
  return { warlords, hand: players[seat].jinnangHand };
}

export type SeatBoardMap = Pick<LoadedMap, "board" | "catalog">;

export type BoardSeat = Readonly<
  Pick<
    WarlordDetails,
    "id" | "guohao" | "colorIndex" | "position" | "capitalIndex" | "isBankrupt" | "cash"
  >
>;

type CitySeat = Pick<BoardSeat, "guohao" | "colorIndex"> & { readonly seat: number };

type CityOwner = CitySeat &
  Readonly<Pick<HoldingRecord, "level" | "defense" | "shield" | "burning" | "damageRanking">> & {
    readonly fullDefense: number;
    readonly trade: ReturnType<typeof cityTradeTermsOf>;
    /** 按当前等级结算的每轮守城收益或每次都城补给。 */
    readonly currentIncome: number;
  };

export interface SeatCity {
  readonly tile: TileDef;
  readonly property: PropertyDef;
  readonly capital: CitySeat | null;
  readonly owner: CityOwner | null;
  /** 购入后以 1 级持有时的每轮守城收益。 */
  readonly income: number;
}

export type OwnedSeatCity = SeatCity & { readonly owner: CityOwner };

export interface SeatBoard {
  readonly seats: BoardSeat[];
  /** 按行军顺序排列，索引即城格号。 */
  readonly cities: readonly SeatCity[];
}

/** 把本座已收到的公开座位状态与本局地图合成棋盘和查城资料。 */
export function readSeatBoard(
  players: readonly (BoardSeat & Pick<SeatPlayer, "properties">)[],
  { board, catalog }: SeatBoardMap,
): SeatBoard {
  const capitals = new Map<number, CitySeat>();
  const holdings = new Map<string, { holder: CitySeat; holding: HoldingRecord }>();
  const seats = players.map(
    ({ id, guohao, colorIndex, position, capitalIndex, isBankrupt, cash, properties }, seat) => {
      const holder = { seat, guohao, colorIndex };
      if (capitalIndex >= 0) capitals.set(capitalIndex, holder);
      for (const holding of properties) {
        if (holdings.has(holding.propertyId))
          throw new Error(`城池 ${holding.propertyId} 有多个持有记录`);
        holdings.set(holding.propertyId, { holder, holding });
      }
      return { id, guohao, colorIndex, position, capitalIndex, isBankrupt, cash };
    },
  );
  const cities = board.tiles.map((tile): SeatCity => {
    const property = catalog.get(tile.propertyId);
    if (property === null) throw new Error(`棋盘城格 ${tile.index} 缺少城池定义`);
    const record = holdings.get(property.id);
    const capital = capitals.get(tile.index) ?? null;
    const income = cityIncomeOf(property, INITIAL_CITY_LEVEL);
    if (record === undefined) return { tile, property, capital, owner: null, income };
    const {
      holder,
      holding: { level, defense, shield, burning, damageRanking },
    } = record;
    return {
      tile,
      property,
      capital,
      income,
      owner: {
        ...holder,
        level,
        defense,
        fullDefense: fullDefenseOf(level),
        ...(shield === undefined ? {} : { shield }),
        burning,
        damageRanking,
        currentIncome:
          capital?.seat === holder.seat
            ? capitalSupplyAmountOf(property, level)
            : cityIncomeOf(property, level),
        trade: cityTradeTermsOf(property, level),
      },
    };
  });
  return { seats, cities };
}

/** 已持有的城池沿用棋盘行军顺序。 */
export function readOwnedCities(board: SeatBoard, seat: number): OwnedSeatCity[] {
  return board.cities.filter((city): city is OwnedSeatCity => city.owner?.seat === seat);
}

type MarchRoute = Extract<GameEvent, { kind: "marchArrived" | "capitalHalt" }>;

/** 实际已走路线由公开到达事件交付，依批内出现的顺序返回。 */
export function readMarchRoutes(events: readonly GameEvent[]): readonly MarchRoute[] {
  return events.filter((event) => event.kind === "marchArrived" || event.kind === "capitalHalt");
}

const WAR_CATEGORIES: ReadonlySet<LogEvent["category"]> = new Set(GAMEPLAY_LOG_CATEGORIES);

export interface WarReportEntry {
  /** 该条目在已投影对局日志中的序位，与回执和日志尾段使用同一坐标。 */
  readonly offset: number;
  readonly round: number;
  readonly player: string | null;
  readonly brief: string;
  readonly protection?: { readyRound: number; burning: CityBurning | null };
}

/** 同一席的增量战报。返回的列表随座位日志一同追加，行号仍取完整公开日志的偏移。 */
export class WarReportReader {
  private entries: WarReportEntry[] = [];
  private broadcasts: number[] = [];
  private victory: number | null = null;
  private offset = 0;
  private last: LogEvent | undefined;
  // 触发事实可能记在前一条行动，城损才随本条技能简报落下。逐城配对，不读后来的持有态。
  private pending: Extract<BroadcastRecord, { kind: "skillFired" }> | undefined;

  /** 每个公开序号所在的日志行，多笔事实可以同处一行。 */
  get broadcastOffsets(): readonly number[] {
    return this.broadcasts;
  }

  get victoryOffset() {
    return this.victory;
  }

  read(log: readonly LogEvent[]): WarReportEntry[] {
    // SeatReplica 追加只换数组，已交付行的引用不变。归座替换或回退时从头配对。
    if (this.offset > 0 && log[this.offset - 1] !== this.last) {
      this.offset = 0;
      this.entries = [];
      this.broadcasts = [];
      this.victory = null;
      this.pending = undefined;
    }
    for (let offset = this.offset; offset < log.length; offset++) {
      const { category, round, player, brief, broadcast } = log[offset];
      let protection: WarReportEntry["protection"];
      if (category === "victory") this.victory = offset;
      if (broadcast !== undefined) {
        for (const fact of broadcast) {
          this.broadcasts[fact.seq] = offset;
          if (fact.kind === "skillFired" && fact.skillId === "kongchengji") this.pending = fact;
          if (fact.kind !== "propertyDamaged" || this.pending === undefined) continue;
          if (this.pending.propertyId !== fact.propertyId || this.pending.seat !== fact.seat)
            throw new Error("空城计与城损回执的城池或城主不符");
          protection = { readyRound: round + cityProtectionCooldown(), burning: fact.burning };
          this.pending = undefined;
        }
      }
      if (WAR_CATEGORIES.has(category))
        this.entries.push({ offset, round, player, brief, ...(protection && { protection }) });
    }
    this.offset = log.length;
    this.last = log.at(-1);
    return this.entries;
  }
}

/** 只读座位日志中的玩法条目，保留其公开行号。 */
export function readWarReport(log: readonly LogEvent[]): WarReportEntry[] {
  return new WarReportReader().read(log);
}
