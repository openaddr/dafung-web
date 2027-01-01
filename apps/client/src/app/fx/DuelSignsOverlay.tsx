// 竞赛和决胜共用一面玄墨幕。每轮点数在提取时定格，胜负印、播报和声音同拍揭晓。
import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import type { SeatBoard } from "@dafung/core/protocol/seat-queries";
import { SIGN_FACES } from "@dafung/core/engine/constants";
import { PINDIAN_BONUS_CARD } from "@dafung/core/engine/jinnang";
import type { MatchStatistics } from "@dafung/core/engine/match-statistics";
import { pindianValue, type PindianRoll } from "@dafung/core/engine/pindian";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import { TESTIDS } from "@app/screens/game/testids";
import { JINNANG_STORY_ART } from "@app/components/card/jinnang-art";
import { prefersReducedMotion } from "@app/hooks/use-media-query";
import { getAudio } from "./audio";
import { useFxStore } from "./fxStore";
import {
  duelSide,
  duelTitle,
  settledDuelSides,
  isBlowout,
  type DuelSignsEvent,
  type DuelSide,
} from "./presentation";
import { DUEL, holdReadout, nextFrame } from "./timings";

// 仅保留当前演出的幕与等待句柄。终局、离局和前后台切换立即撤销当前拍。
interface DuelCurtain {
  overlay: HTMLDivElement;
  turn: number;
  contest: DuelSignsEvent["contest"];
  table: HTMLDivElement;
  signs: SignHandle[];
  playback: AbortController;
}

const useCurtain = create<DuelCurtain | null>(() => null);

/** 明细挂入正在演出的同一面幕，换签不重建，撤幕立即离场。 */
export const useDuelOverlay = () => useCurtain();

export function finishDuelSigns(): void {
  const active = useCurtain.getState();
  active?.playback.abort();
  active?.overlay.remove();
  useCurtain.setState(null, true);
}

async function hold(curtain: DuelCurtain, ms: number, readable = false): Promise<boolean> {
  const { signal } = curtain.playback;
  // 定时器在两次绘制之间也会到期。原骰齐、加点、判词都先留一帧，再计各自的可读时间。
  if (readable) await nextFrame(signal);
  await holdReadout(ms, signal);
  return !signal.aborted;
}

/** 单枚签面的 DOM 手柄:根签卡 + 签身字面(摇签轮换写面、落定写真面)。 */
interface SignHandle {
  root: HTMLDivElement;
  face: HTMLDivElement;
  side: DuelSide;
}

/** 骨牌大字签面(签头=玩家色底+国号,签身=毛笔大字虚位)。字面内容摇签期由
 *  轮换句柄驱动,此处留空;空签身底纹=自绘墨旋 SVG(#769,摇签段旋转、落定即撤
 *  ——显隐门纯 CSS(.duel-sign-shaking),DOM 常驻不增删)。DOM 序在 face 之后
 *  =墨旋浮在轮换虚影字上(虚影字净透明度 ~0.3,墨旋衬其上才读得出转);轮换句柄
 *  写 face.textContent 不触墨旋。 */
function buildSign(side: DuelSide): SignHandle {
  const root = document.createElement("div");
  root.className = "duel-sign";
  root.setAttribute("data-testid", TESTIDS.duelSign(side.seat));
  // 摇签轮换的字是虚影，读屏只在真面和加点实际出现时更新。
  root.setAttribute("role", "img");
  root.setAttribute("aria-label", `${side.guohao}，待开签`);
  const { fill, ink } = playerSealPaint(side.colorIndex);
  root.style.setProperty("--player-color", rgba(fill));
  root.style.setProperty("--player-ink", rgba(ink));
  const surface = document.createElement("div");
  surface.className = "duel-sign-surface";
  surface.setAttribute("aria-hidden", "true");
  surface.innerHTML = `
    <svg class="duel-sign-grain" viewBox="-70 -86 140 172" preserveAspectRatio="none"
         aria-hidden="true" focusable="false">
      <g fill="none" stroke-linecap="round">
        <path stroke="var(--color-lacquer)" stroke-width=".7" opacity=".26"
              d="M-82 -54q41 -5 61 10t59 14 45 8M-83 -49q33 -4 60 9t58 16 47 9M-82 -44q29 -3 46 5t37 11M41 -19q27 1 44 10
                 M-82 57q42 15 71 4t48 -6 44 1M-82 64q45 14 73 2t43 -7 48 4M-83 69q21 7 43 5m42 -8q23 -10 79 0
                 M-83 18q11 7 21 5m116 -5q18 -2 28 5m-141 42 7 5 9 -2 5 3 6 -2m96 -103 -4 8 -9 2 -6 5" />
        <path stroke="var(--color-paper)" stroke-width="1" opacity=".56"
              d="M-85 -47q41 -8 70 9t58 15 42 10M-78 63q32 9 66 .5t96 -1M-86 56q37 14 69 7t44 -9 55 -2
                 M-65 -2l4 3.7 4 -1.3m114 50 -3 5 -5 .5m-114 20 19 -.5m95 -115 10 1" />
      </g>
    </svg>`;
  const head = document.createElement("div");
  head.className = "duel-sign-head";
  head.textContent = side.guohao;
  const swirl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  swirl.setAttribute("viewBox", "0 0 72 72");
  swirl.classList.add("duel-sign-swirl");
  swirl.setAttribute("aria-hidden", "true");
  // 墨旋本体:交替半圆旋出三匝墨涡(零位图,stroke 吃 --color-paper,fx.css)
  swirl.innerHTML =
    '<path d="M 36 36 a 4 4 0 0 1 -8 0 a 6 6 0 0 1 12 0 a 8 8 0 0 1 -16 0 ' +
    'a 10 10 0 0 1 20 0 a 12 12 0 0 1 -24 0" fill="none" stroke-width="5" ' +
    'stroke-linecap="round"/>';
  const face = document.createElement("div");
  face.className = "duel-sign-face";
  surface.append(head, face, swirl);
  root.appendChild(surface);
  return { root, face, side };
}

/** 签后一笔只在大胜判词挂入，显隐与二次波共用现役延迟和时长。 */
function addBlowoutStroke(sign: HTMLDivElement): void {
  sign.insertAdjacentHTML(
    "afterbegin",
    `<svg class="duel-blowout-stroke" viewBox="-178 -141 356 282" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="duel-brush-fill" x1="-148" y1="71" x2="115" y2="-130" gradientUnits="userSpaceOnUse">
          <stop stop-color="var(--color-gold-wash)" stop-opacity=".07" />
          <stop offset=".29" stop-color="var(--color-gold-wash)" stop-opacity=".78" />
          <stop offset=".64" stop-color="var(--color-lacquer)" />
          <stop offset="1" stop-color="var(--color-gold)" stop-opacity=".3" />
        </linearGradient>
        <linearGradient id="duel-brush-edge" x1="-151" y1="81" x2="125" y2="-125" gradientUnits="userSpaceOnUse">
          <stop stop-color="var(--color-gold-wash)" stop-opacity="0" />
          <stop offset=".36" stop-color="var(--color-gold-deep)" stop-opacity=".75" />
          <stop offset=".7" stop-color="var(--color-gold-bright)" />
          <stop offset="1" stop-color="var(--color-gold)" stop-opacity=".24" />
        </linearGradient>
      </defs>
      <path fill="url(#duel-brush-fill)"
            d="M-166 91C-157 56 -130 13 -99 -23C-56 -72 9 -111 78 -126C100 -132 117 -131 132 -129
               C115 -126 101 -122 88 -115C81 -114 76 -111 65 -108C16 -88 -24 -56 -54 -21
               C-85 13 -113 55 -144 79C-150 83 -158 87 -168 99Z" />
      <g fill="none" stroke="url(#duel-brush-edge)" stroke-linecap="round">
        <path d="M-164 86Q-134 10 -84 -37T39 -117Q93 -137 132 -129" stroke-width="2.4" />
        <path d="M-170 96Q-153 50 -122 16T-53 -56Q-1 -102 69 -123
                 M-159 89Q-110 53 -67 -7T49 -106Q86 -120 118 -126" stroke-width="1.3" opacity=".69" />
        <path d="M-165 86Q-147 59 -128 44m242 -173 18 -2" stroke-width=".55" />
      </g>
    </svg>`,
  );
}

/** 各签按座位错开虚影，首摇与重掷沿用同一换字节奏。 */
function startShaking(sign: SignHandle): () => void {
  sign.root.classList.add("duel-sign-shaking");
  let swaps = 0;
  const shuffler = window.setInterval(
    () => {
      swaps += 1;
      sign.face.textContent = SIGN_FACES[(swaps + sign.side.seat * 2 + 1) % SIGN_FACES.length];
      sign.face.style.rotate = `${(Math.random() - 0.5) * 12}deg`;
    },
    Math.max(1, Math.round(DUEL.shakeMs / 10)),
  );
  return () => {
    window.clearInterval(shuffler);
    sign.face.style.rotate = "";
  };
}

function revealRoll({ root, face, side: { guohao, roll } }: SignHandle): void {
  face.textContent = SIGN_FACES[roll - 1];
  root.setAttribute("aria-label", `${guohao}，原骰 ${roll} 点`);
}

/** 落定:真面 outBack 钤落 + diceLand 音(音画同拍,同掷骰签面落定口径);蓄势位移
 *  (#746 条目 2)同拍松开,transition 80ms 回中与钤落弹跳叠合——落锤把蓄势吃掉。 */
function landSign(sign: SignHandle): void {
  sign.root.classList.remove("duel-sign-shaking", "duel-sign-windup");
  sign.root.classList.add("duel-sign-land");
  sign.root.style.animationDuration = `${DUEL.landMs}ms`; // #849 棒3:keyframe 只管形,钤落弧时长随通道缩放
  revealRoll(sign);
  getAudio().play("diceLand");
}

/** 判词只在签身与落印处强调。旁观与平局共用中性磬声。 */
function applyVerdict(
  ev: DuelSignsEvent,
  { signs, seal, status }: ReturnType<typeof setRound>,
  overlay: HTMLDivElement,
): void {
  // 大胜看最高点与次高点的差值。同点重掷时低于最高点的签面沉暗。
  const [highest, second] = ev.sides
    .map(({ roll, bonus }) => pindianValue(roll, bonus))
    .sort((a, b) => b - a);
  const blowout = ev.winnerSeat !== null && isBlowout(highest, second);
  if (blowout) overlay.classList.add("duel-blowout");
  if (ev.winnerSeat == null) {
    seal.dataset.verdict = "tie";
    seal.textContent = "平";
  } else seal.dataset.verdict = "win";

  const leaders: string[] = [];
  for (const sign of signs) {
    const { roll, bonus } = sign.side;
    if (sign.side.seat === ev.winnerSeat) {
      sign.root.classList.add("duel-sign-win");
      if (ev.contest === null) status.textContent = `${sign.side.guohao}获胜`;
      else {
        seal.textContent = "奖";
        status.textContent = `${sign.side.guohao}赢得${ev.contest}竞赛`;
      }
      if (blowout) addBlowoutStroke(sign.root);
    } else if (pindianValue(roll, bonus) < highest) {
      sign.root.classList.add("duel-sign-dim");
    } else leaders.push(sign.side.guohao);
  }
  if (ev.winnerSeat === null) status.textContent = `平局，${leaders.join("、")}重掷`;
  const mySeat = ev.selfSeat;
  const self = signs.find((s) => s.side.seat === mySeat);
  if (self != null && !blowout) {
    overlay.classList.add("duel-self-weighted");
    self.root.classList.add("duel-sign-self");
    if (ev.winnerSeat === mySeat) overlay.classList.add("duel-self-win");
  }
  seal.classList.remove("duel-seal-slam");
  seal.classList.add("duel-seal-pulse");
  useFxStore.setState(({ pendingDuels }) => ({
    pendingDuels: pendingDuels.filter((pending) => pending !== ev),
  }));
  // 判词音(#769 双音高):己方视角拆胜/败两音高,旁观局与平局保持中性单音。
  getAudio().play(
    self == null || ev.winnerSeat == null
      ? "verdictChime"
      : ev.winnerSeat === mySeat
        ? "verdictChimeWin"
        : "verdictChimeLose",
  );
}

/** 只给重掷席换签。其余签保留最后一次公开的点数，不再参加起摇、判定和发声。 */
function setRound(
  overlay: HTMLDivElement,
  sides: DuelSide[],
  prior: SignHandle[],
  table = overlay,
) {
  const signs = sides.map(buildSign);
  const settled = prior.filter(({ side }) => !sides.some(({ seat }) => seat === side.seat));
  for (const { root, side } of settled) {
    root.classList.remove("duel-sign-land", "duel-sign-self");
    root.classList.add("duel-sign-open", "duel-sign-dim");
    root.setAttribute(
      "aria-description",
      side.bonus === undefined ? "未参与本次重掷" : `${PINDIAN_BONUS_CARD}，未参与本次重掷`,
    );
  }
  const all = [...settled, ...signs].sort((a, b) => a.side.seat - b.side.seat);
  overlay.className = "duel-overlay";
  if (all.length > 2) {
    overlay.classList.add("duel-multi");
    if (all.length > 4) overlay.classList.add("duel-two-rows");
    const columns = all.length > 4 ? Math.ceil(all.length / 2) : all.length;
    overlay.style.setProperty("--duel-columns", String(columns));
  }
  overlay.setAttribute("data-testid", TESTIDS.duelOverlay);
  overlay.style.setProperty("--duel-wave-ms", `${DUEL.blowoutWaveMs}ms`);
  overlay.style.setProperty("--duel-wave-delay", `${DUEL.blowoutWaveDelayMs}ms`);
  const row = document.createElement("div");
  row.className = "duel-signs";
  const seal = document.createElement("div");
  seal.className = "duel-seal duel-seal-slam";
  seal.setAttribute("data-testid", TESTIDS.duelVerdict);
  seal.setAttribute("aria-hidden", "true");
  seal.dataset.verdict = "pending";
  seal.textContent = "拼";
  const status = document.createElement("span");
  status.className = "sr-only";
  status.setAttribute("role", "status");
  status.textContent = "拼点";
  row.append(...all.map(({ root }) => root));
  table.replaceChildren(seal, row, status);
  return { signs, all, seal, status };
}

function showRoll(sign: SignHandle): void {
  sign.root.classList.add("duel-sign-open");
  revealRoll(sign);
}

function showBonus({ face, root, side: { guohao, roll, bonus } }: SignHandle): void {
  if (bonus === undefined) return;
  const tally = document.createElement("span");
  tally.className = "duel-sign-bonus";
  const points = pindianValue(roll, bonus);
  tally.textContent = `+${bonus} = ${points}`;
  const card = document.createElement("img");
  card.src = JINNANG_STORY_ART.get(PINDIAN_BONUS_CARD)!.src;
  card.alt = "";
  card.className = "inline-block size-[1em] rounded-xs object-cover align-bottom";
  tally.prepend(card);
  root.setAttribute("aria-label", `${guohao}，原骰 ${roll} 点，加 ${bonus}，拼点值 ${points} 点`);
  root.setAttribute("aria-description", PINDIAN_BONUS_CARD);
  face.after(tally);
}

function previousSigns(sides: readonly DuelSide[]) {
  return sides.map((side) => {
    const sign = buildSign(side);
    showRoll(sign);
    showBonus(sign);
    return sign;
  });
}

/** 活窗只亮本轮原骰和此前公开的结算，重连也不起摇、不提示旧判词。 */
export function AwaitingDuel({
  rolls,
  board,
  ties,
}: {
  rolls: readonly PindianRoll[];
  board: SeatBoard;
  ties: MatchStatistics["duels"];
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const overlay = host.current!;
    const { signs } = setRound(
      overlay,
      rolls.map((roll) => duelSide(roll, board.seats)),
      previousSigns(settledDuelSides(rolls, ties, board.seats)),
    );
    overlay.classList.add("duel-awaiting");
    signs.forEach(showRoll);
  }, [rolls, board, ties]);
  return <div ref={host} />;
}

async function playDuelSigns(ev: DuelSignsEvent, host: HTMLDivElement): Promise<void> {
  // 后一轮活窗已占用沙盘时，前一轮直接留在签下。静态终榜直读回执。
  const { pendingDuels } = useFxStore.getState();
  if (!pendingDuels.includes(ev)) return;
  if (document.hidden || prefersReducedMotion()) {
    finishDuelSigns();
    return;
  }
  let curtain = useCurtain.getState();
  const repeat = curtain !== null;
  const { shown, turn, contest } = ev;
  if (!curtain) {
    const signs = shown ? previousSigns(shown) : [];
    const overlay = document.createElement("div");
    const title = document.createElement("div");
    title.className = "duel-title";
    title.textContent = duelTitle(contest);
    const table = document.createElement("div");
    table.className = "duel-table";
    overlay.append(title, table);
    host.append(overlay);
    curtain = { overlay, table, signs, turn, contest, playback: new AbortController() };
    useCurtain.setState(curtain, true);
  }
  const { overlay } = curtain;
  const round = setRound(overlay, ev.sides, curtain.signs, curtain.table);
  curtain.signs = round.all;
  const { signs } = round;
  // 已在响应窗亮过原骰，换幕首帧沿用公开读数，实际加点仍等落定拍。
  if (!repeat) overlay.style.animationDuration = shown ? "0ms" : `${DUEL.curtainMs}ms`;
  if (shown) signs.forEach(showRoll);
  const shakeMs = shown ? 0 : repeat ? DUEL.rerollShakeMs : DUEL.shakeMs;
  let stopShakers: (() => void)[] = [];
  let keepCurtain = false;
  try {
    if (!repeat && !(await hold(curtain, DUEL.curtainMs))) return;
    if (shakeMs > 0) {
      const shift = round.all.length > 2 ? 3 : 8;
      for (const [i, sign] of signs.entries()) {
        const inward = i % 2 === 0 ? 1 : -1;
        sign.root.style.setProperty("--windup-x", `${inward * shift}px`);
        sign.root.style.setProperty("--windup-rot", `${inward * 1.5}deg`);
        sign.root.classList.add("duel-sign-windup");
      }
      if (!(await hold(curtain, DUEL.windupMs))) return;
      stopShakers = signs.map(startShaking);
      if (!(await hold(curtain, shakeMs))) return;
    }
    if (!shown) {
      for (const [i, sign] of signs.entries()) {
        if (i > 0 && !(await hold(curtain, DUEL.clackGapMs))) return;
        if (shakeMs > 0) stopShakers[i]();
        landSign(sign);
      }
    }
    // 原骰落定后才填加点。无加点时保留原来的判词节拍。
    const adjusted = signs.filter(({ side }) => side.bonus !== undefined);
    if (adjusted.length > 0) {
      if (!(await hold(curtain, DUEL.landMs, true))) return;
      adjusted.forEach(showBonus);
    }
    const untilVerdict = adjusted.length > 0 ? DUEL.verdictMs - DUEL.landMs : DUEL.verdictMs;
    if (!(await hold(curtain, untilVerdict, true))) return;
    applyVerdict(ev, round, overlay);
    if (!(await hold(curtain, DUEL.holdMs, true))) return;
    if (ev.winnerSeat === null && useFxStore.getState().pendingDuels.length > 0) {
      keepCurtain = true;
      return;
    }
    overlay.classList.add("duel-overlay-out");
    overlay.style.animationDuration = `${DUEL.fadeOutMs}ms`;
    await hold(curtain, DUEL.fadeOutMs);
  } finally {
    for (const stop of stopShakers) stop();
    if (!keepCurtain && useCurtain.getState() === curtain) finishDuelSigns();
  }
}

/** 拼点签面命令桥:Game 屏挂载期间绑定真实实现,卸载后回退 no-op(StrictMode
 *  双挂载安全:cleanup 先还原桥,再由 React 走下一次挂载;同 diceApi 模式)。 */
export const duelSignsApi: {
  play(ev: DuelSignsEvent): Promise<void>;
} = {
  play: () => Promise.resolve(),
};

/** 幕的定位基准与沙盘重合，安全区和两翼由对局网格一次扣除。 */
export function DuelSignsOverlay() {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    duelSignsApi.play = (ev) => playDuelSigns(ev, host.current!);
    return () => {
      finishDuelSigns();
      duelSignsApi.play = () => Promise.resolve();
    };
  }, []);
  return <div ref={host} />;
}
