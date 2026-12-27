import type { Board } from "@dafung/core/engine/board";
import {
  fireWallSplashTiles,
  isFireWallCityImmune,
  isSkillOption,
  jinnangTargetOk,
  ownedJinnangCityTargets,
  skillCityTargets,
  type ChoiceOption,
} from "@dafung/core/engine/choices";
import { jinnangCardOf } from "@dafung/core/engine/jinnang";
import { activeSkillById } from "@dafung/core/engine/skills";
import type { BoardSeat, SeatBoard } from "@dafung/core/protocol/seat-queries";
import type { SeatView } from "@app/store/gameStore";

/** 牌文、确认按钮和读屏共用本席草选。尚未选定时，候选清单只供读屏。 */
export interface JinnangScope {
  label: string;
  summary?: string;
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
  if (jinnang === null) return {};
  const { pendingJinnang, pendingSkill, targets } = jinnang;
  const selectedOption = held === undefined ? jinnang.selectedOption : held;
  const available = targets?.available.map(({ id }) => id);
  const picked = targets?.selected[0];
  const chosen = picked !== undefined;
  const listed = (ids: readonly number[]) =>
    chosen ? [picked] : ids.length <= LIST_LIMIT ? ids : [];
  const cityObject = (id: number) => {
    const { tile, owner } = seatBoard.cities[id];
    if (owner === null) throw new Error(`候选城池 ${tile.name} 缺少城主`);
    return { id, player: owner, city: tile.name };
  };
  const cityPreview = (ids: readonly number[], attack: boolean): JinnangPreview => ({
    cityReadoutTiles: attack ? new Set(ids) : undefined,
    scope: {
      label: chosen ? "目标城池" : attack ? "可攻击城池" : "可选城池",
      summary: chosen ? "目标" : `${attack ? "可攻击" : "可选"} ${ids.length} 城`,
      objects: listed(ids).map(cityObject),
      confirmation:
        chosen && pendingJinnang !== null
          ? {
              kind: "single",
              action: (attack ? "攻" : pendingJinnang.cardId) + seatBoard.cities[picked].tile.name,
            }
          : undefined,
    },
  });
  if (pendingSkill !== null) {
    if (targets?.domain !== "city" || available === undefined)
      throw new Error(`主动技 ${pendingSkill.skillId} 缺少城池选项`);
    return cityPreview(available, true);
  }
  const publicBoard = { board, players: snapshot.players };
  if (selectedOption !== null && isSkillOption(selectedOption)) {
    const skill = activeSkillById(selectedOption.skillId);
    const cities = skillCityTargets(publicBoard, seat, skill);
    return cityPreview(
      cities.map(({ tileIndex }) => tileIndex),
      true,
    );
  }
  let cardId: string;
  if (pendingJinnang !== null) cardId = pendingJinnang.cardId;
  else if (selectedOption !== null) cardId = selectedOption.id;
  else return {};
  const { effect, targetDomain } = jinnangCardOf(cardId);
  if (effect.kind === "fireWall") {
    if (available === undefined) return {};
    const sourceTileIndex = picked;
    if (sourceTileIndex === undefined)
      return { scope: { label: "可选城池", summary: `可选 ${available.length} 城`, objects: [] } };
    const affected = new Set<number>();
    const own = new Set<number>();
    for (const { index } of fireWallSplashTiles(board, sourceTileIndex)) {
      const { owner, capital } = seatBoard.cities[index];
      if (
        owner === null ||
        isFireWallCityImmune(owner.level, owner.defense, capital?.seat === owner.seat)
      )
        continue;
      affected.add(index);
      if (owner.seat === seat) own.add(index);
    }
    const origin = seatBoard.cities[sourceTileIndex].tile.name;
    const result = affected.size === 0 ? "无城受击" : `${affected.size} 城受击`;
    return {
      cityReadoutTiles: affected,
      fireWallPreview: { sourceTileIndex, own, affected },
      scope: {
        label: "受击城池",
        summary: `${origin}起 · ${result}`,
        confirmation:
          own.size === 0
            ? { kind: "range" }
            : { kind: "own", cities: Array.from(own, (id) => seatBoard.cities[id].tile.name) },
        objects: Array.from(affected, cityObject),
      },
    };
  }
  if (targetDomain === "one-city") {
    const ids =
      available === undefined
        ? ownedJinnangCityTargets(publicBoard, seat, effect).map(({ tileIndex }) => tileIndex)
        : available;
    return cityPreview(ids, effect.kind === "cityDamage");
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
