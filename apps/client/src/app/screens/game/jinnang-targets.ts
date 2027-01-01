import {
  cityAttackDamage,
  estimateAttack,
  type CityAttack,
} from "@dafung/core/engine/attack-estimate";
import {
  fireWallArea,
  fireWallSources,
  isSkillOption,
  jinnangTargetOk,
  ownedJinnangCityTargets,
  skillCityTargets,
  type ChoiceOption,
} from "@dafung/core/engine/choices";
import { CITY_JINNANG_RANGE, jinnangCardOf, playedCardId } from "@dafung/core/engine/jinnang";
import { ramRange } from "@dafung/core/engine/trend-range";
import type { RamApproach } from "@app/components/board/city-scene";
import { activeSkillById } from "@dafung/core/engine/skills";
import type { BoardSeat, SeatBoard, SeatBoardMap } from "@dafung/core/protocol/seat-queries";
import type { SeatView } from "@app/store/gameStore";
import {
  cityAttackPreviews,
  type CityAttackPreview,
} from "@app/components/board/city-attack-preview";

/** 牌文、确认按钮和读屏共用本席草选。尚未选定时，候选清单只供读屏。 */
export interface JinnangScope {
  estimate?: {
    sourceTileIndex: number;
    seatBoard: SeatBoard;
    result: ReturnType<typeof estimateAttack>;
    cityAttacks: ReadonlyMap<number, CityAttackPreview>;
  };
  label: string;
  summary?: string;
  attack?: { base: number; bonus: number; wind: number; perCity: boolean };
  objects: { id: number; player: Pick<BoardSeat, "guohao" | "colorIndex">; city?: string }[];
  confirmation?:
    | { kind: "single"; action: string }
    | { kind: "range" }
    | { kind: "own"; cities: string[] };
}

interface JinnangPreview {
  scope?: JinnangScope;
  previewPawns?: ReadonlySet<string>;
  cityReadoutTiles?: ReadonlySet<number>;
  ramApproaches?: ReadonlyMap<number, RamApproach>;
  fireWallPreview?: {
    sourceTileIndex: number;
    own: ReadonlySet<number>;
    affected: ReadonlySet<number>;
  };
}

const LIST_LIMIT = 3;

/** 选牌时仅以本席可用选项和公开城况查询。进入目标段后直接用房间交付的候选。 */
export function jinnangPreview(
  { jinnang, snapshot, seat }: SeatView,
  { board, catalog }: SeatBoardMap,
  seatBoard: SeatBoard,
  held?: ChoiceOption,
): JinnangPreview {
  if (jinnang === null || jinnang.stage === "exchange") return {};
  const { pendingJinnang, pendingSkill, targets } = jinnang;
  const selectedOption = held === undefined ? jinnang.selectedOption : held;
  const available = targets?.available.map(({ id }) => id);
  const picked = targets?.selected[0];
  const chosen = picked !== undefined;
  const listed = (ids: readonly number[]) =>
    chosen ? [picked] : ids.length <= LIST_LIMIT ? ids : [];
  const estimate = (attack: CityAttack, sourceTileIndex: number) => {
    const result = estimateAttack({ ...snapshot, board, catalog }, attack, sourceTileIndex);
    // 连营波及免伤都城时，仍可能有处变不惊的收入。
    if (
      result.cities.length === 0 &&
      result.cashAfter.every((cash, seat) => cash === seatBoard.seats[seat].cash)
    )
      return;
    const cityAttacks = cityAttackPreviews(result.cities, seatBoard, seat, {
      ...cityAttackDamage(attack, snapshot.trend),
      bonus: snapshot.cityDamageBonus,
    });
    return { sourceTileIndex, seatBoard, result, cityAttacks };
  };
  const cityObject = (id: number) => {
    const { tile, owner } = seatBoard.cities[id];
    if (owner === null) throw new Error(`候选城池 ${tile.name} 缺少城主`);
    return { id, player: owner, city: tile.name };
  };
  // 先列出牌面伤害和加成。选城后另按本击可扣的护盾和防御值预估。
  const attackPreview = (attack: CityAttack) => {
    const { base, origin, wind } = cityAttackDamage(attack, snapshot.trend);
    const bonus = snapshot.cityDamageBonus;
    if (bonus + wind === 0) return;
    if (origin === "fireBlast" && chosen && seatBoard.cities[picked].owner!.defense === 0) return;
    return { base, bonus, wind, perCity: origin === "fireWall" };
  };
  const cityPreview = (ids: readonly number[], attack?: CityAttack): JinnangPreview => ({
    cityReadoutTiles: attack ? new Set(ids) : undefined,
    scope: {
      label: chosen ? "目标城池" : attack ? "可攻击城池" : "可选城池",
      summary: chosen ? "目标" : `${attack ? "可攻击" : "可选"} ${ids.length} 城`,
      estimate: chosen && attack ? estimate(attack, picked) : undefined,
      objects: listed(ids).map(cityObject),
      attack: attack && attackPreview(attack),
      confirmation:
        chosen && pendingJinnang !== null
          ? {
              kind: "single",
              action:
                (attack ? "攻" : playedCardId(pendingJinnang)) + seatBoard.cities[picked].tile.name,
            }
          : undefined,
    },
  });
  const publicBoard = { board, players: snapshot.players, trend: snapshot.trend };
  const skillPlay =
    pendingSkill ?? (selectedOption && isSkillOption(selectedOption) ? selectedOption : null);
  if (skillPlay !== null) {
    const skill = activeSkillById(skillPlay.skillId);
    if (skill.target === "hand") return {};
    if (pendingSkill !== null && (targets?.domain !== "city" || available === undefined))
      throw new Error(`主动技 ${pendingSkill.skillId} 缺少城池选项`);
    const ids =
      available === undefined
        ? skillCityTargets(publicBoard, seat, skill).map(({ tileIndex }) => tileIndex)
        : available;
    return cityPreview(ids, skill);
  }
  let cardId: string;
  if (pendingJinnang !== null) cardId = playedCardId(pendingJinnang);
  else if (selectedOption !== null) cardId = playedCardId(selectedOption);
  else return {};
  const { effect, targetDomain } = jinnangCardOf(cardId);
  if (effect.kind === "fireWall") {
    const sourceTileIndex = picked;
    const attack = attackPreview(effect);
    if (sourceTileIndex === undefined) {
      const count =
        available === undefined ? fireWallSources(publicBoard, seat).length : available.length;
      return {
        scope: {
          label: "可选城池",
          summary: `可选 ${count} 城`,
          objects: [],
          attack,
        },
      };
    }
    const { affectedTiles, ownTiles } = fireWallArea(publicBoard, seat, sourceTileIndex);
    const affected = new Set(affectedTiles);
    const origin = seatBoard.cities[sourceTileIndex].tile.name;
    const result = affectedTiles.length === 0 ? "无城受击" : `${affectedTiles.length} 城受击`;
    return {
      cityReadoutTiles: affected,
      fireWallPreview: { sourceTileIndex, own: new Set(ownTiles), affected },
      scope: {
        label: "受击城池",
        attack: affected.size > 0 ? attack : undefined,
        summary: `${origin}起 · ${result}`,
        confirmation:
          ownTiles.length === 0
            ? { kind: "range" }
            : { kind: "own", cities: ownTiles.map((id) => seatBoard.cities[id].tile.name) },
        objects: affectedTiles.map(cityObject),
        estimate: estimate(effect, sourceTileIndex),
      },
    };
  }
  if (targetDomain === "one-city") {
    const ids =
      available === undefined
        ? ownedJinnangCityTargets(publicBoard, seat, effect).map(({ tileIndex }) => tileIndex)
        : available;
    const preview = cityPreview(ids, effect.kind === "cityDamage" ? effect : undefined);
    if (
      effect.kind === "cityDamage" &&
      effect.range === "ram" &&
      ramRange(snapshot.trend) > CITY_JINNANG_RANGE
    ) {
      // 只给本席确实可攻的远城标出额外一段。沿最短路向前或向后绕过首格。
      const origin = snapshot.players[seat].position;
      const roads = new Map<number, RamApproach>();
      for (const id of ids) {
        const distance = board.distance(origin, id);
        if (distance <= CITY_JINNANG_RANGE) continue;
        const direction = board.forwardDistance(origin, id) === distance ? 1 : -1;
        roads.set(id, { from: board.at(id - direction).index, distance });
      }
      preview.ramApproaches = roads;
    }
    return preview;
  }
  if (targetDomain === "one" || selectedOption?.levy !== undefined) {
    const levy = selectedOption?.levy;
    const ids =
      levy !== undefined
        ? levy.affectedSeats
        : available === undefined
          ? snapshot.players.flatMap((_, id) =>
              jinnangTargetOk(snapshot, seat, id, effect).ok ? [id] : [],
            )
          : available;
    return {
      scope: {
        label: chosen || levy ? "目标玩家" : "可选玩家",
        summary: chosen ? "目标" : levy ? undefined : `可选 ${ids.length} 人`,
        objects: listed(ids).map((id) => ({ id, player: seatBoard.seats[id] })),
        confirmation: chosen
          ? { kind: "single", action: `对${seatBoard.seats[picked].guohao}用计` }
          : undefined,
      },
      ...(levy && { previewPawns: new Set(ids.map((id) => seatBoard.seats[id].id)) }),
    };
  }
  return {};
}
