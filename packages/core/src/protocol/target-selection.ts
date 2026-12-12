import type { ChoiceOption } from "../engine/choices";
import type { SingleTargetSelection } from "../engine/jinnang";

export interface TargetCandidate {
  readonly id: number;
  readonly label: string;
  readonly available: boolean;
  readonly reason?: string;
}

export interface TargetStep extends SingleTargetSelection {
  readonly candidates: readonly TargetCandidate[];
}

/** 座位号和城格号独立编号，缺失或混用编号的下行选项直接暴露。 */
export function targetCandidates(
  choices: readonly ChoiceOption[],
  domain: TargetStep["domain"],
): TargetCandidate[] {
  return choices.flatMap((choice) => {
    const { targetTileIndex, targetSeat } = choice;
    if (choice.id === "cancel" && targetTileIndex == null && targetSeat == null) return [];
    const [id, foreignId] =
      domain === "city" ? [targetTileIndex, targetSeat] : [targetSeat, targetTileIndex];
    if (
      choice.id === "cancel" ||
      id == null ||
      !Number.isInteger(id) ||
      id < 0 ||
      foreignId != null
    )
      throw new Error(`目标选项 ${choice.id} 的 ${domain} 编号无效`);
    const { label, available, reason } = choice;
    return [{ id, label, available, reason }];
  });
}

export interface TargetDraft {
  readonly id?: number;
  readonly unavailableReason?: string;
}

export interface TargetSelection {
  readonly available: readonly TargetCandidate[];
  readonly selected: readonly number[];
  readonly selectedLabels: readonly string[];
  readonly canConfirm: boolean;
  readonly unavailableReason?: string;
}

export function targetSelection(step: TargetStep, draft: TargetDraft | null): TargetSelection {
  const available = step.candidates.filter((candidate) => candidate.available);
  const picked = available.find((candidate) => candidate.id === draft?.id);
  return {
    available,
    selected: picked === undefined ? [] : [picked.id],
    selectedLabels: picked === undefined ? [] : [picked.label],
    canConfirm: picked !== undefined,
    unavailableReason: draft?.unavailableReason,
  };
}

export function toggleTarget(
  step: TargetStep,
  selected: number | undefined,
  id: number,
): TargetDraft {
  const candidate = step.candidates.find((choice) => choice.id === id);
  if (candidate === undefined) return { id: selected, unavailableReason: "不在本次影响范围" };
  if (!candidate.available) {
    const reason = candidate.reason;
    if (reason === undefined) throw new Error(`目标 ${id} 缺少不可用原因`);
    return { id: selected, unavailableReason: `${candidate.label} · ${reason}` };
  }
  return { id: selected === id ? undefined : id };
}
