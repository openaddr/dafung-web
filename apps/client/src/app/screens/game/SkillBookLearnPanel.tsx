// 组件收口：学习名将使用 Base UI ToggleGroup，拍板操作使用 TargetActionButton。
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { MatchHeroPortrait } from "@app/components/card/MatchHeroCardFace";
import { TreasureCardFace } from "@app/components/card/TreasureCardFace";
import { useGameStore, type GameSnapshot } from "@app/store/gameStore";
import { heroById } from "@dafung/core/engine/heroes";
import { formatMoney } from "@dafung/core/engine/money";
import { skillById } from "@dafung/core/engine/skills";
import { guidePriceOf, isSkillBook, type TreasureDef } from "@dafung/core/engine/treasures";
import type {
  SeatInteractionView,
  SeatIntent,
  SeatIntentResult,
} from "@dafung/core/protocol/seat-interaction";
import { JINNANG_WRONG_PHASE } from "./jinnang-play";
import { TargetActionButton } from "./TargetActionButton";
import { TESTIDS } from "./testids";
import "./skill-book-learn.css";

type Book = TreasureDef & { kind: "book"; skillId: string };
type StudySeatView = Pick<SeatInteractionView<GameSnapshot>, "jinnang" | "skillBookStudy">;

interface SkillBookLearningOptions {
  active: boolean;
  locked: boolean;
  treasures: readonly TreasureDef[];
  view: StudySeatView;
  act: (intent: SeatIntent) => SeatIntentResult;
  onStudyStarted: () => void;
  contentRef: RefObject<HTMLDivElement | null>;
}

/** 查阅只记得点过哪册书。可学名将、选将与拍板权限随座位视图回读。 */
export function useSkillBookLearning({
  active,
  locked,
  treasures,
  view,
  act,
  onStudyStarted,
  contentRef,
}: SkillBookLearningOptions) {
  const [readingId, setReadingId] = useState<string | null>(null);
  const savedScroll = useRef<number | null>(null);
  const treasure = treasures.find(({ id }) => id === readingId);
  const book = treasure !== undefined && isSkillBook(treasure) ? treasure : null;
  if (readingId !== null && book === null) setReadingId(null);

  const showBook = active && book !== null;
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!active || savedScroll.current === null || content === null) return;
    content.scrollTop = showBook ? 0 : savedScroll.current;
    if (!showBook) savedScroll.current = null;
  }, [active, contentRef, showBook]);

  const bookOption = (id: string | null) =>
    view.jinnang?.skillBooks.find(({ treasureId }) => treasureId === id);
  const option = bookOption(readingId);
  const unavailableReason =
    option === undefined
      ? JINNANG_WRONG_PHASE
      : !option.available
        ? option.reason
        : locked
          ? "本席此刻不能操作"
          : null;
  const currentStudy = view.skillBookStudy;
  const study = currentStudy?.book.treasureId === readingId ? currentStudy : null;

  const dispatch = (intent: SeatIntent) => {
    const result = act(intent);
    if (result.status === "unavailable") useGameStore.getState().pushHint(result.reason);
    return result;
  };
  const startStudy = (treasureId: string) => {
    if (dispatch({ type: "selectSkillBook", treasureId }).status !== "draft") return false;
    onStudyStarted();
    return true;
  };

  return {
    book: showBook ? book : null,
    learnerHeroIds: option?.available === true ? option.learnerHeroIds : [],
    learnerHeroId: study?.learnerHeroId ?? null,
    unavailableReason,
    canConfirm: !locked && study?.canConfirm === true,
    openBook(treasureId: string) {
      if (contentRef.current !== null) savedScroll.current = contentRef.current.scrollTop;
      setReadingId(treasureId);
      if (!locked && bookOption(treasureId)?.available === true) startStudy(treasureId);
    },
    selectLearner(heroId: string) {
      if (study === null) {
        if (book === null) throw new Error("选择学习名将时缺少技能书");
        if (!startStudy(book.id)) return;
      }
      dispatch({ type: "selectBookLearner", heroId });
    },
    confirm() {
      if (dispatch({ type: "confirm" }).status === "submitted") setReadingId(null);
    },
    cancel() {
      const scroll = savedScroll.current;
      if (study !== null) dispatch({ type: "cancel" });
      setReadingId(null);
      return scroll;
    },
  };
}

interface SkillBookLearnPanelProps {
  book: Book;
  learnerHeroIds: readonly string[];
  learnerHeroId: string | null;
  unavailableReason: string | null;
  onSelect: (heroId: string) => void;
}

export function SkillBookLearnPanel({
  book,
  learnerHeroIds,
  learnerHeroId,
  unavailableReason,
  onSelect,
}: SkillBookLearnPanelProps) {
  const skill = skillById(book.skillId);
  const learner = learnerHeroId === null ? null : heroById(learnerHeroId);

  return (
    <section
      className="skill-book-learn"
      data-testid={TESTIDS.bookLearnPanel}
      aria-label={book.name}
    >
      <TreasureCardFace treasure={book} size="detail" />
      <div className="skill-book-learn-copy">
        <p>{skill.desc}</p>
        {unavailableReason === null && learner === null && <p>请选择名将</p>}
        {learnerHeroIds.length > 0 && (
          <ToggleGroup
            className="skill-book-learn-roster"
            value={learnerHeroId === null ? [] : [learnerHeroId]}
            aria-label="选择名将"
            disabled={unavailableReason !== null}
            onValueChange={([heroId]) => {
              if (heroId !== undefined) onSelect(heroId);
            }}
          >
            {learnerHeroIds.map((heroId) => {
              const hero = heroById(heroId);
              return (
                <Toggle
                  key={heroId}
                  value={heroId}
                  className="skill-book-learner"
                  data-testid={TESTIDS.bookLearnItem(heroId)}
                  aria-label={`${hero.name}，可学习${skill.name}`}
                >
                  <span className="skill-book-learner-portrait" aria-hidden="true">
                    <MatchHeroPortrait hero={hero} />
                  </span>
                  {hero.name}
                </Toggle>
              );
            })}
          </ToggleGroup>
        )}
        {learner !== null && (
          <p className="skill-book-learn-outcome" role="status">
            {learner.name}使用后，将习得「{skill.name}」技能。
          </p>
        )}
        {unavailableReason !== null && <p role="status">{unavailableReason}</p>}
        <p className="skill-book-learn-price">指导价 {formatMoney(guidePriceOf(book.level))}</p>
      </div>
    </section>
  );
}

export function SkillBookLearnActions({
  canConfirm,
  onConfirm,
  onCancel,
}: {
  canConfirm: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="match-card-action-buttons skill-book-learn-actions">
      <TargetActionButton data-testid={TESTIDS.bookLearnCancel} onClick={onCancel}>
        取消
      </TargetActionButton>
      <TargetActionButton
        data-testid={TESTIDS.bookLearnConfirm}
        variant="commit"
        disabled={!canConfirm}
        onClick={onConfirm}
      >
        学习
      </TargetActionButton>
    </div>
  );
}
