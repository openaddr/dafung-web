import type { Board } from "@dafung/core/engine/board";
import {
  fireWallArea,
  fireWallSources,
  isSkillOption,
  jinnangTargetOk,
  ownedJinnangCityTargets,
  skillCityTargets,
  type ChoiceOption,
} from "@dafung/core/engine/choices";
import { jinnangCardOf, playedCardId } from "@dafung/core/engine/jinnang";
import { activeSkillById } from "@dafung/core/engine/skills";
import { trendDamageBonus } from "@dafung/core/engine/world-trend";
import type { BoardSeat, SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { SeatView } from "@app/store/gameStore";

/** 牌文、确认按钮和读屏共用本席草选。尚未选定时，候选清单只供读屏。 */
export interface JinnangScope {
  standings?: { seats: SeatBoard["seats"]; cities: SeatBoard["cities"] };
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
  board: Board,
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
  const standings = (ids: readonly number[]) => ({
    seats: seatBoard.seats,
    cities: ids.map((id) => seatBoard.cities[id]),
  });
  const cityObject = (id: number) => {
    const { tile, owner } = seatBoard.cities[id];
    if (owner === null) throw new Error(`候选城池 ${tile.name} 缺少城主`);
    return { id, player: owner, city: tile.name };
  };
  // 这里列出本击可用的加成。护盾、保城与实际损失由命中回执交代。
  const attackPreview = (base: number, origin: "jinnang" | "fireBlast" | "fireWall") => {
    const bonus = snapshot.cityDamageBonus;
    const wind = trendDamageBonus(snapshot.trend, origin);
    if (bonus + wind === 0) return;
    if (origin === "fireBlast" && chosen && seatBoard.cities[picked].owner!.defense === 0) return;
    return { base, bonus, wind, perCity: origin === "fireWall" };
  };
  const cityPreview = (
    ids: readonly number[],
    attack?: { base: number; origin: "jinnang" | "fireBlast" },
  ): JinnangPreview => ({
    cityReadoutTiles: attack ? new Set(ids) : undefined,
    scope: {
      label: chosen ? "目标城池" : attack ? "可攻击城池" : "可选城池",
      summary: chosen ? "目标" : `${attack ? "可攻击" : "可选"} ${ids.length} 城`,
      standings: chosen && attack ? standings([picked]) : undefined,
      objects: listed(ids).map(cityObject),
      attack: attack && attackPreview(attack.base, attack.origin),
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
    return cityPreview(ids, { base: skill.params.damage, origin: skill.kind });
  }
  let cardId: string;
  if (pendingJinnang !== null) cardId = playedCardId(pendingJinnang);
  else if (selectedOption !== null) cardId = playedCardId(selectedOption);
  else return {};
  const { effect, targetDomain } = jinnangCardOf(cardId);
  if (effect.kind === "fireWall") {
    const sourceTileIndex = picked;
    const attack = attackPreview(effect.damage, effect.kind);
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
        standings: standings(affectedTiles),
      },
    };
  }
  if (targetDomain === "one-city") {
    const ids =
      available === undefined
        ? ownedJinnangCityTargets(publicBoard, seat, effect).map(({ tileIndex }) => tileIndex)
        : available;
    return cityPreview(
      ids,
      effect.kind === "cityDamage" ? { base: effect.damage, origin: "jinnang" } : undefined,
    );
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
