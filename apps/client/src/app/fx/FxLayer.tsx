// 组件收口:器物豁免(永久)——器物件,交互收口规则不适用(细则 docs/design/组件收口.md)
// 瞬时表现层负责铜钱、印章、指示线和逐城受击读数。
// BoardView 挂载 HTML 特效层，各特效按当前沙盘布局独立投影。
// 拼点签面和历史共用沙盘上的一面玄墨幕，经 duelSignsApi 按拍播放(ADR-0030)。
// 进账铜钱经 body portal 从来源棋子格飞向席位格，避开沙盘裁切。
// 重排时只更新飞行弧线，保持原铜钱和归账回调。
import { Fragment, memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { playerColor, rgba, Theme } from "@dafung/core/engine/theme";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useGameStore } from "@app/store/gameStore";
import { TESTIDS } from "@app/screens/game/testids";
import {
  anchorPosition,
  observeBoardViewport,
  type BoardLayout,
  type CityCenters,
} from "@app/components/board/board-viewport";
import { BoardHost } from "@app/components/board/boardHost";
import {
  CITY_PLAQUE,
  cityPlaqueSize,
  visiblePlaqueBottom,
} from "@app/components/board/city-plaque-geometry";
import { pawnDiameter, pawnSlot } from "@app/components/board/pawn-geometry";
import { TILE_SCALE, type CityScene } from "@app/components/board/city-scene";
import {
  cardAimOf,
  strikeFocus,
  strikeFrames,
  type CardAim,
  type CardLine,
  type StrikeFrame,
} from "./city-strike";
import { useCityPlacement } from "./use-city-placement";
import { CityStrikeMark } from "./CityStrikeMark";
import { CityStrikePlaque } from "./CityStrikePlaque";
import { CityStrikeMotion } from "./CityStrikeMotion";
import { siegeFocus } from "./attack-motion";
import { FireWall } from "./FireWall";
import { CityRangeRejection } from "./CityRangeRejection";
import type { CityRangeRejection as RangeRejection } from "./city-range-rejection";
import { AmbushMotion, PawnCardMotion } from "./JinnangMotion";
import { pawnEffect, queuedPublicCards, visiblePublicCards } from "./public-cards";
import { useFxStore, type CashFlyFx, type SealFx, type PublicCardsFx } from "./fxStore";
import { FxViewport } from "./FxViewport";
import { BankruptcyExit } from "./BankruptcyExit";
import {
  POINT_MOTION,
  LINE_PAINT,
  CITY_RING_RADIUS,
  JINNANG_FEATHER_D,
  cashArc,
  cashRadius,
  expandEffectBox,
  jinnangRoute,
  jinnangStroke,
  pathEffectBox,
  rotatingScaleBox,
  unionEffectBoxes,
  type EffectBox,
} from "./effect-viewport";
import { DuelSignsOverlay } from "./DuelSignsOverlay";
import { highlightSeatCash, seatRail, visibleSeatAnchor } from "./seat-cash";
import { CITY_STRIKE, FX, siegeWeapon } from "./timings";

/** 破产撒币枚数上限(每枚随机落点;超过不再加密度)。 */
const COIN_BURST_MAX = 12;

/** 铜钱画笔与包络共用参数;飞行归账沿用同一素材。 */
const COIN_STYLE = {
  "--fx-coin-halo-stroke": POINT_MOTION.coin.haloStroke,
  "--fx-coin-core-stroke": POINT_MOTION.coin.coreStroke,
  "--fx-coin-font-size": POINT_MOTION.coin.fontSize,
  "--fx-coin-spin": POINT_MOTION.coin.spin + "deg",
} as CSSProperties;

/** 铜钱一枚(泉字金币):补给雨与撒币共用同一视觉件(金圆底+墨字)。
 *  x/y=锚点(SVG 逻辑单位,transform attribute 定位),dx/dy=落点(spawn 拍烤死,
 *  #1140——渲染期随机现算会随 fx 层重渲重写在飞目标);delayMs=错拍入场(#885:
 *  撒币档由消费点喂 FX.coinStaggerMs 步进,与全长 coinRainMs 同通道缩放)。 */
function Coin({
  x,
  y,
  dx,
  dy,
  delayMs,
}: {
  x: number;
  y: number;
  dx: number;
  dy: number;
  delayMs: number;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g
        className="fx-svg-coin"
        style={{
          ...COIN_STYLE,
          ["--dx" as string]: `${dx}px`,
          ["--dy" as string]: `${dy}px`,
          animationDelay: `${delayMs}ms`,
          animationDuration: `${FX.coinRainMs}ms`, // #885:keyframe 只管形,全长随通道缩放
        }}
      >
        {/* D3:铜钱雨用「泉」字(金色圆底 + 墨字),替换与水墨语言相斥的 🪙 emoji。
          金辉烤形(#1140):halo 底圈(宽低透明描边)烤死 drop-shadow——滤镜曾随
          逐帧平移的 g 每帧重跑,撒币档 N 枚 × 每帧 = 小滤镜栅格雨。 */}
        <circle className="coin-halo" r={POINT_MOTION.coin.radius} />
        <circle className="coin-core" r={POINT_MOTION.coin.radius} />
        <text y={POINT_MOTION.coin.baseline} textAnchor="middle">
          泉
        </text>
      </g>
    </g>
  );
}

/** 全程外包络只消费spawn烤定的scatter;halo方盒的旋转外接圆包住全程。 */
function Coins({
  x,
  y,
  scatter,
  burst,
}: {
  x: number;
  y: number;
  scatter: ReadonlyArray<{ dx: number; dy: number }>;
  burst: boolean;
}) {
  const haloRadius = POINT_MOTION.coin.radius + POINT_MOTION.coin.haloStroke / 2;
  const radius = Math.hypot(haloRadius, haloRadius);
  const boxes = scatter.map(({ dx, dy }) => ({
    x: x + Math.min(0, dx) - radius,
    y: y + Math.min(0, dy) - radius,
    width: Math.abs(dx) + radius * 2,
    height: Math.abs(dy) + radius * 2,
  }));
  const box = unionEffectBoxes(boxes[0], ...boxes.slice(1));
  return (
    <FxViewport box={box}>
      <g className={burst ? "fx-burst-coins" : "fx-supply-coins"}>
        {scatter.map((s, c) => (
          <Coin
            key={c}
            x={x}
            y={y}
            dx={s.dx}
            dy={s.dy}
            delayMs={burst ? (c % 4) * FX.coinStaggerMs : 0}
          />
        ))}
      </g>
    </FxViewport>
  );
}

/** 圆形点状件:描边/滤镜先栅格,再随本体scale,全程用最大尺度包络。
 * drop-shadow的CSS模糊标准差为blur/2,取6σ覆盖可栅格辉光。 */
function pointCircleBox(x: number, y: number, radius: number): EffectBox {
  return {
    x: x - radius,
    y: y - radius,
    width: radius * 2,
    height: radius * 2,
  };
}

/** 静态真实字形只在挂载/内容/字号/字体就绪拍测量,不读取动画帧布局。 */
function useGlyphBox(text: string, size: number, font: "brush" | "title" | "wenkai") {
  const ref = useRef<SVGTextElement>(null);
  const [box, setBox] = useState<EffectBox | null>(null);
  const [sealScale, setSealScale] = useState<number | null>(null);
  useLayoutEffect(() => {
    let active = true;
    const measure = () => {
      if (!active) return;
      const b = ref.current!.getBBox();
      setBox({ x: b.x, y: b.y, width: b.width, height: b.height });
      if (font === "title") {
        const scale = Number(
          getComputedStyle(ref.current!.parentElement!).getPropertyValue("--fx-seal-start-scale"),
        );
        if (!(scale > 0)) throw new Error("印章落章弧最大尺度缺失");
        setSealScale(scale);
      }
    };
    // 静态节点已入DOM,按真实内容请求对应字体切片,避免尚未触发布局时
    // fonts.status仍为loaded却量到了后备字体。只有就绪字形才开启实际绘制。
    const ready = async () => {
      const family = getComputedStyle(ref.current!).fontFamily;
      await document.fonts.load(`${size}px ${family}`, text);
      await document.fonts.ready;
      measure();
    };
    void ready();
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      active = false;
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [text, size, font]);
  return { ref, box, sealScale };
}

const SEAL_LIFT_PX = 20;

function Seal({ seal, centers }: { seal: SealFx; centers: CityCenters }) {
  const exploring = useFxStore((s) => s.treasureExploration?.sealId === seal.id);
  const delay = exploring && !seal.aligned ? FX.sealSlamMs : 0;
  const { x, y } = centers[seal.tileIndex];
  const shape = POINT_MOTION.seal;
  const glyph = useGlyphBox(seal.char, shape.fontSize, "title");
  const local =
    glyph.box &&
    unionEffectBoxes(
      {
        x: -shape.side / 2,
        y: -shape.side / 2,
        width: shape.side,
        height: shape.side,
      },
      { ...glyph.box, y: glyph.box.y + shape.baseline },
    );
  const box =
    local &&
    glyph.sealScale != null &&
    rotatingScaleBox(
      expandEffectBox(
        { ...local, x: local.x + x, y: local.y + y - SEAL_LIFT_PX },
        shape.stroke / 2,
      ),
      glyph.sealScale,
    );
  const visible = Boolean(box);
  const { onLanding, aligned } = seal;
  useLayoutEffect(() => {
    // 减少动态时直接显示钤定静帧，CSS 不发动画结束事件。
    if (visible && aligned) onLanding?.();
  }, [visible, aligned, onLanding]);
  const style = { "--fx-seal-stroke": shape.stroke } as CSSProperties;
  return (
    <>
      <svg
        className="fx-glyph-measure fx-seal-measure"
        width={shape.fontSize}
        height={shape.fontSize}
        aria-hidden="true"
      >
        <text
          ref={glyph.ref}
          fontSize={shape.fontSize}
          textAnchor="middle"
          style={{ fontFamily: "var(--font-title)" }}
        >
          {seal.char}
        </text>
      </svg>
      {box && (
        <FxViewport box={box} style={style}>
          <g transform={`translate(${x} ${y - SEAL_LIFT_PX})`}>
            <g
              className={`fx-svg-seal${seal.tone === "gold" ? " fx-svg-seal-gold" : ""}`}
              data-aligned={aligned || undefined}
              data-testid={TESTIDS.fxSeal(seal.char)}
              style={{
                animationDelay: `${delay}ms`,
                animationDuration: `${FX.sealSlamMs}ms, ${seal.lingerMs - delay}ms`,
              }}
              onAnimationEnd={(event) => {
                if (event.animationName === "fx-seal-slam") onLanding?.();
              }}
            >
              <rect
                x={-shape.side / 2}
                y={-shape.side / 2}
                width={shape.side}
                height={shape.side}
                rx={shape.corner}
              />
              <text y={shape.baseline} textAnchor="middle" fontSize={shape.fontSize}>
                {seal.char}
              </text>
            </g>
          </g>
        </FxViewport>
      )}
    </>
  );
}

const jline = LINE_PAINT.jinnang;
const RING_STROKE = 8;

/** 在棋面和城匾读数处断笔，保持指示线的原始方向、端点与播放进度。 */
function lineClip({ centers, fit, projection }: BoardLayout, cities: readonly CityScene[]) {
  const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}Z`;
  let path = rect(fit.x, fit.y, fit.w, fit.h);
  if (projection === null) return path;
  const { plaque } = projection;
  const unit = plaque.scale * TILE_SCALE;
  const pad = 2 * unit;
  for (const { tile, state } of cities) {
    const { x, y } = centers[tile.index];
    // 横征等多目标线可能穿过第三枚棋。按实际驻留座次逐枚留空，棋缝仍可见线。
    for (let index = 0; index < state.occupantCount; index++) {
      const slot = pawnSlot(index, state.occupantCount);
      const d = pawnDiameter(state.occupantCount);
      const r = d / 2;
      path += `M${x + slot.x - r} ${y + slot.y}a${r} ${r} 0 1 0 ${d} 0a${r} ${r} 0 1 0 ${-d} 0Z`;
    }
    const owned = state.level !== null;
    const width = cityPlaqueSize(tile.name, plaque.width, owned).width * unit;
    const height = (visiblePlaqueBottom(plaque.scale, state) - CITY_PLAQUE.y) * TILE_SCALE;
    path += rect(
      x - width / 2 - pad,
      y + CITY_PLAQUE.y * TILE_SCALE - pad,
      width + 2 * pad,
      height + 2 * pad,
    );
  }
  return path;
}

function JinnangLine({
  line,
  mode,
  growMs,
  waitMs = 0,
  entering = false,
}: {
  line: ReturnType<typeof jinnangRoute>;
  mode: "preview" | "pending" | "strike" | "trace" | "transient" | "withdraw" | "collect";
  growMs: number;
  waitMs?: number;
  entering?: boolean;
}) {
  const { box, angle, d } = jinnangStroke(line);
  const pathLength =
    mode === "pending" || mode === "preview" || mode === "withdraw" ? undefined : 1;
  const stroke = (
    <FxViewport
      className={`fx-jline fx-jline-${mode}${entering ? " fx-jline-enter" : ""}`}
      box={box}
      style={
        {
          "--fx-line-ms": `${growMs}ms`,
          ...(mode === "withdraw" && {
            transformOrigin: `${line.from.x - box.x}px ${line.from.y - box.y}px`,
          }),
          "--fx-line-wait": `${waitMs}ms`,
          "--fx-jline-stroke": jline.stroke,
          "--fx-jline-halo-stroke": jline.haloStroke,
          "--fx-jline-feather-stroke": jline.featherStroke,
          "--fx-line-miter-limit": LINE_PAINT.miterLimit,
        } as CSSProperties
      }
    >
      <g clipPath="url(#fx-line-clip)" fill="none">
        <path className="fx-svg-jline-halo" d={d} pathLength={pathLength} />
        <path
          className="fx-svg-jline-stroke"
          data-fx-jinnang-line=""
          d={d}
          pathLength={pathLength}
        />
        <circle
          className="fx-svg-jline-anchor"
          cx={line.from.x}
          cy={line.from.y}
          r={jline.anchorRadius}
        />
        <path
          className="fx-svg-jline-feather"
          d={JINNANG_FEATHER_D}
          transform={`translate(${line.to.x} ${line.to.y}) rotate(${angle})`}
        />
      </g>
    </FxViewport>
  );
  if (mode !== "withdraw") return stroke;
  // 原计收线时朱笔只截一次，笔锋留在原来的箭尖。沿用指示线的棋面与城匾裁切。
  return (
    <>
      {stroke}
      <FxViewport box={pointCircleBox(line.to.x, line.to.y, 152)}>
        <g clipPath="url(#fx-line-clip)">
          <g transform={`translate(${line.to.x} ${line.to.y}) rotate(${angle - 20})`}>
            <g className="fx-counter-cut" style={{ animationDuration: `${growMs}ms` }}>
              <path
                d="M-107 94L-71 21L-85 26L-44 -27L14 -102L-8 -36L23 -54L-26 13L-14 12Z"
                fill="var(--color-danger)"
                stroke="var(--color-bg-deep)"
                strokeWidth={9}
                strokeLinejoin="round"
              />
              <path d="M-91 71L-55 6L-63 7L-11 -59L-43 2L-36 1Z" fill="var(--color-paper)" />
              <path
                d="M-79 -23L-133 -50L-100 -47Z M-14 23L53 32L25 45Z"
                fill="var(--color-card-gold)"
                stroke="var(--color-bg-deep)"
                strokeWidth={5}
              />
            </g>
          </g>
        </g>
      </FxViewport>
    </>
  );
}

function AimRing({ x, y, radius, stage }: { x: number; y: number; radius: number; stage: string }) {
  return (
    <FxViewport box={pointCircleBox(x, y, radius + RING_STROKE / 2)}>
      <circle
        className="fx-strike-ring"
        data-stage={stage}
        style={stage === "voided" ? { animationDuration: `${FX.sealSlamMs}ms` } : undefined}
        cx={x}
        cy={y}
        r={radius}
        fill="none"
        strokeWidth={RING_STROKE}
      />
    </FxViewport>
  );
}

/** 首拍亮棋，待定虚线跨环保留。终判收线或改实线，落定后只留上一组起止。 */
function CardDirection({
  layout,
  aim,
  current,
  frame,
  siege,
  pending,
  fireWall,
  spreadMs,
}: {
  layout: BoardLayout;
  aim: CardAim;
  current: PublicCardsFx | null;
  frame: StrikeFrame | null;
  siege: ReturnType<typeof siegeFocus>;
  pending: boolean;
  fireWall: boolean;
  spreadMs: number;
}) {
  const { centers } = layout;
  const stage = frame?.stage;
  const effect = current && pawnEffect(current)?.kind;
  // 同一张牌的宣布与汇总款共用冻结指向。排队中的下一笔不能提前点亮付款人。
  const levy = useFxStore(({ cashFlies }) =>
    effect === "levyAll" ? cashFlies.find((fly) => fly.levy?.aim === aim)?.levy : undefined,
  );
  if (effect === "levyAll" && !levy && current?.enter !== "root") return null;
  if (effect === "stealTreasure" && current?.enter !== "root") return null;
  if (
    stage === "voided" ||
    current?.table.stage === "voided" ||
    current?.table.stage === "failed"
  ) {
    // 识破收回的是原计指向，不能复用从识破者发出的拆牌线。落空、吸附与恢复静摆直接收线。
    if (
      current?.table.stage !== "voided" ||
      !current.verdict ||
      current.aligned ||
      frame?.aligned ||
      aim.seatRadii !== null
    )
      return null;
    return aim.lines.map((anchors, index) => (
      <Fragment key={index}>
        <JinnangLine
          line={jinnangRoute(layout, anchors, aim.radius, CITY_RING_RADIUS)}
          mode="withdraw"
          growMs={FX.sealSlamMs}
        />
        <AimRing
          {...anchorPosition(centers, anchors.to)}
          radius={CITY_RING_RADIUS}
          stage="voided"
        />
      </Fragment>
    ));
  }
  const starting = stage === "source" || stage === "card";
  const showSource = siege === null ? starting : siege === "source";
  const grow =
    !frame?.aligned &&
    !current?.aligned &&
    ((stage === "target" && frame?.loss === null) ||
      (frame === null && current?.enter === "root") ||
      (current?.table.stage === "restored" && frame === null));
  const mode = pending ? "pending" : grow ? "strike" : "trace";
  const waitMs =
    frame === null && current?.enter === "root"
      ? CITY_STRIKE.source(aim.nearby) + CITY_STRIKE.card(aim.nearby)
      : 0;
  return (
    <>
      <AimRing
        {...anchorPosition(centers, aim.from)}
        radius={aim.radius + RING_STROKE}
        stage={showSource ? "source" : siege ? "trace" : mode}
      />
      {aim.lines.map((anchors, index) => {
        if (siege === "source") return null;
        if (
          levy &&
          current?.table.kind === "jinnang" &&
          current.table.targets.kind === "seat" &&
          !levy.payers.has(current.table.targets.ids[index])
        )
          return null;
        const radius =
          aim.seatRadii === null ? CITY_RING_RADIUS : aim.seatRadii[index] + RING_STROKE;
        return (
          <Fragment key={index}>
            <JinnangLine
              line={jinnangRoute(layout, anchors, aim.radius, radius)}
              mode={levy ? "collect" : starting ? "pending" : mode}
              growMs={
                levy ? FX.cashFlyMs : CITY_STRIKE.line(aim.nearby, frame?.strike.cardId) - spreadMs
              }
              waitMs={waitMs}
              entering={!frame && current?.enter === "root"}
            />
            {!levy &&
              !siege &&
              (starting || (!fireWall && (aim.seatRadii !== null || frame === null))) && (
                <AimRing
                  {...anchorPosition(centers, anchors.to)}
                  radius={radius}
                  stage={starting ? "pending" : mode}
                />
              )}
          </Fragment>
        );
      })}
    </>
  );
}

/** 棋盘特效分开绘制，避免印章、铜钱雨等动画让底板与城池一起重绘。 */
export const BoardFxLayer = memo(function BoardFxLayer({
  board,
  layout,
  cities,
  fireTiles,
  draftLine,
  rangeRejection,
}: {
  cities: readonly CityScene[];
  fireTiles: readonly number[];
  draftLine?: CardLine;
  rangeRejection?: RangeRejection;
  layout: BoardLayout;
  board: import("@dafung/core/engine/board").Board;
}) {
  const { centers } = layout;
  const coinRains = useFxStore((s) => s.coinRains);
  const seals = useFxStore((s) => s.seals);
  // 牌与指示线一起让位给新窗，包括播放器还未追上的时段。
  const live = useGameStore((s) =>
    s.snapshot?.turnPhase === "AwaitingReaction" ? s.snapshot : null,
  );
  const cards = useFxStore((s) => s.publicCards);
  const visible = live === null ? null : visiblePublicCards(live, cards);
  const current = visible === null ? cards : visible.frame;
  const table = visible === null ? current?.table : visible.table;
  const queued = useFxStore((s) =>
    live === null
      ? undefined
      : queuedPublicCards(s.pendingPublicCards, live.gameId, table, current),
  );
  const queuedLines = useFxStore((s) => s.jinnangLines);
  const lines = live !== null && current === null ? [] : queuedLines;
  const frame = useFxStore((s) =>
    live !== null && (current ?? queued)?.strike !== s.strike.frame?.strike ? null : s.strike.frame,
  );
  const strike = frame && frame.stage !== "source" && frame.stage !== "card" ? frame.strike : null;
  const siege = siegeFocus(frame, table?.stage);
  const results = useFxStore((s) => s.siegeResults);
  const target = siege === "approach" || siege === "waiting" ? strike : null;
  const pending = table?.stage === "waiting" || table?.stage === "settling";
  const focus = frame && strikeFocus(frame);
  const marks = useCityPlacement(frame);
  const hits =
    frame && strike && frame.stage !== "voided" && (!siege || siege === "result")
      ? strikeFrames(frame)
      : [];
  const spreadMs =
    fireTiles.length > 0 && frame?.stage === "target" && !frame.aligned && current?.enter === "root"
      ? CITY_STRIKE.line(frame.strike.nearby) / 2
      : 0;
  // 新活窗先于旧队列。只有没有在播或排队事件的活窗（重连、吸附）才从公开摘要静摆。
  const aim =
    live !== null && table?.kind === "jinnang" && !current && !queued
      ? cardAimOf(board, live.players, table)
      : frame !== null
        ? frame.strike.fireSource
          ? frame.strike.fireSource.aim
          : frame.strike.aim
        : live === null && siegeWeapon(current?.strike?.cardId)
          ? undefined
          : current?.aim;
  const pulses = useFxStore((s) => s.pulses);
  const inkBlots = useFxStore((s) => s.inkBlots);
  const coinBursts = useFxStore((s) => s.coinBursts);
  const ownFlashes = useFxStore((s) => s.ownFlashes);
  const pulse = POINT_MOTION.pulse;
  const ink = POINT_MOTION.ink;
  const own = LINE_PAINT.own;
  return (
    <BoardHost id="bv-fx">
      {/* 墨渍径向渐变(破产仪式第二拍):单例 defs,实例经 fill=url(#) 跨 svg 同文档
          引用(氛围层 capital-glow 同法先例) */}
      <svg className="bv-fx-defs" width={0} height={0} aria-hidden="true">
        <defs>
          {(draftLine || rangeRejection || aim || lines.length > 0) && (
            <clipPath id="fx-line-clip">
              <path clipRule="evenodd" d={lineClip(layout, cities)} />
            </clipPath>
          )}
          <radialGradient id="fx-ink-grad">
            <stop offset="0%" stopColor="var(--color-bg-deep)" stopOpacity="0.95" />
            <stop offset="55%" stopColor="var(--color-bg-deep)" stopOpacity="0.7" />
            <stop offset="100%" stopColor="var(--color-bg-deep)" stopOpacity="0" />
          </radialGradient>
        </defs>
      </svg>
      {coinRains.map(({ id, at, coinScatter }) => (
        <Coins key={id} {...anchorPosition(centers, at)} scatter={coinScatter} burst={false} />
      ))}
      {/* 技能施展金圈(#850,landPulse 通道唯一生产者;S7 落格定音原产者随 #826 退役)。
          #849 棒3:keyframe 只管形,
          全长 FX.pulseRingMs 内联注入(随 e2e/追帧通道缩放,清理窗 landPulseMs 同源) */}
      {pulses.map(({ id, at }) => {
        const { x, y } = anchorPosition(centers, at);
        return (
          <FxViewport
            key={id}
            box={pointCircleBox(
              x,
              y,
              (pulse.radius + pulse.stroke / 2 + pulse.shadowBlur * 3) * pulse.peakScale,
            )}
            style={
              {
                "--fx-pulse-stroke": pulse.stroke,
                "--fx-pulse-shadow-blur": pulse.shadowBlur + "px",
                "--fx-pulse-start-scale": pulse.startScale,
                "--fx-pulse-peak-scale": pulse.peakScale,
              } as CSSProperties
            }
          >
            <circle
              className="fx-svg-pulse"
              cx={x}
              cy={y}
              r={pulse.radius}
              style={{ animationDuration: `${FX.pulseRingMs}ms` }}
            />
          </FxViewport>
        );
      })}
      {/* 朱砂印章(漆金档见 .fx-svg-seal-gold):坐标即逻辑坐标。#849 棒3:双动画
          各自时长(FX.sealSlamMs/sealLingerMs)按列表序逗号内联注入 */}
      {seals.map((s) => (
        <Seal key={s.id} seal={s} centers={centers} />
      ))}
      {/* 易主流光(架构体检 B 批出底板):铭牌顶缘横穿流光一次——原 Tile 内 SVG 线的
          逐帧动画在底板栅格空间重绘城区,现 mini-svg 挂 fx 宿主(合成层隔离)。
          几何/虚线/描边=Tile 局部值 × TILE_SCALE 世界化(单源不落死值),流光色随件
          内联(null=回无主转金),动画时长走 fx.css --dur-fx/2 token,TTL=ownFlashMs。 */}
      {ownFlashes.map((f) => {
        // 严格 loadMap 下 tileIndex 必在册(#826 全城池制),查无=上游 bug,直接炸
        const center = centers[f.tileIndex];
        const start = {
          x: center.x - own.halfLength * TILE_SCALE,
          y: center.y + own.y * TILE_SCALE,
        };
        const end = { x: center.x + own.halfLength * TILE_SCALE, y: start.y };
        return (
          <FxViewport key={f.id} box={pathEffectBox([start, end], (own.stroke * TILE_SCALE) / 2)}>
            <line
              className="fx-ownflash-line"
              x1={start.x}
              y1={start.y}
              x2={end.x}
              y2={end.y}
              stroke={f.colorIndex != null ? rgba(playerColor(f.colorIndex)) : rgba(Theme.gold)}
              strokeWidth={own.stroke * TILE_SCALE}
              strokeDasharray={`${own.dash * TILE_SCALE} ${own.gap * TILE_SCALE}`}
              style={{
                ["--of-from" as string]: `${own.dash * TILE_SCALE}`,
                ["--of-to" as string]: `${own.dashEnd * TILE_SCALE}`,
              }}
            />
          </FxViewport>
        );
      })}
      <BankruptcyExit layout={layout} cities={cities} />
      {/* 破产仪式(S7):铭牌墨渍晕开 + 铜钱撒落(8–12 枚一次性径向抛散)。
          #885 时长收口:墨渍全长 FX.inkBloomMs 内联注入(清理窗 inkBlotMs 同通道);
          撒币错拍步长 FX.coinStaggerMs(c%4 三步封顶,随通道缩放)。 */}
      {inkBlots.map(({ id, at }) => {
        const { x, y } = anchorPosition(centers, at);
        return (
          <FxViewport
            key={id}
            box={pointCircleBox(x, y, ink.radius * ink.peakScale)}
            style={
              {
                "--fx-ink-start-scale": ink.startScale,
                "--fx-ink-peak-scale": ink.peakScale,
              } as CSSProperties
            }
          >
            <circle
              className="fx-svg-inkblot"
              cx={x}
              cy={y}
              r={ink.radius}
              fill="url(#fx-ink-grad)"
              style={{ animationDuration: `${FX.inkBloomMs}ms` }}
            />
          </FxViewport>
        );
      })}
      {coinBursts.map((b) => (
        <Coins
          key={b.id}
          {...anchorPosition(centers, b.at)}
          scatter={b.scatter.slice(0, COIN_BURST_MAX)}
          burst={true}
        />
      ))}
      {/* 活窗先于在播牌面到达时，城主已可应答。原牌尚未落线前不抢先闪出整条驿道。 */}
      {fireTiles.length > 0 && queued?.enter !== "root" && (frame === null || strike !== null) && (
        <FireWall
          layout={layout}
          cities={cities}
          tiles={fireTiles}
          pending={pending}
          focus={focus}
          hits={frame?.loss?.origin === "fireWall" && !frame.aligned ? hits : []}
          spreadMs={spreadMs}
        />
      )}
      {draftLine && (
        <JinnangLine
          line={jinnangRoute(
            layout,
            draftLine,
            pawnDiameter(cities[draftLine.from.tileIndex].state.occupantCount) / 2,
            CITY_RING_RADIUS,
          )}
          mode="preview"
          growMs={0}
        />
      )}
      {aim && (
        <CardDirection
          key={
            table?.kind === "jinnang" && table.rootSeq !== null
              ? `root-${table.rootSeq}`
              : current?.id
          }
          layout={layout}
          aim={aim}
          frame={frame}
          siege={siege}
          current={current}
          pending={pending}
          fireWall={fireTiles.length > 0}
          spreadMs={spreadMs}
        />
      )}
      {lines.map(({ id, ...line }) => (
        <JinnangLine
          key={id}
          line={{ from: anchorPosition(centers, line.from), to: anchorPosition(centers, line.to) }}
          mode="transient"
          growMs={FX.jinnangLineMs}
        />
      ))}
      <AmbushMotion centers={centers} />
      <CityStrikeMotion board={board} centers={centers} target={target} />
      {results.map(({ id, strike, loss, stage, yielded }) => {
        const { tileIndex } = strike;
        const { state } = cities[tileIndex];
        if (
          yielded ||
          !layout.projection ||
          state.defenseReadout !== "result" ||
          (loss === null && state.voidedStrike !== strike) ||
          hits.some((hit) => hit.strike.tileIndex === tileIndex)
        )
          return null;
        return (
          <div key={id} data-siege-result={tileIndex}>
            <CityStrikePlaque
              center={centers[tileIndex]}
              plaque={layout.projection.plaque}
              state={state}
              stage={stage}
              loss={loss}
            />
          </div>
        );
      })}
      {current && <PawnCardMotion key={`motion-${current.id}`} card={current} layout={layout} />}
      <div ref={marks} className="contents">
        {hits.map((city) => {
          const { tileIndex } = city.strike;
          return (
            <Fragment key={tileIndex}>
              {fireTiles.length === 0 && (
                <AimRing
                  {...centers[tileIndex]}
                  radius={CITY_RING_RADIUS}
                  stage={pending ? "pending" : city.stage}
                />
              )}
              {city.loss && (
                <CityStrikeMark
                  layout={layout}
                  frame={city}
                  loss={city.loss}
                  cities={cities}
                  focus={city.strike === focus}
                />
              )}
            </Fragment>
          );
        })}
      </div>
      {rangeRejection && layout.projection && (
        <CityRangeRejection
          key={rangeRejection.id}
          event={rangeRejection}
          layout={layout}
          cities={cities}
        />
      )}
    </BoardHost>
  );
});

/** 显示城心 → 屏幕像素(起飞与重排时换算):
 *  矩阵换算自带 preserveAspectRatio letterboxing 与现行取景,比手拆 viewBox 稳。 */
function boardToScreen(svg: SVGSVGElement, x: number, y: number): { x: number; y: number } {
  const ctm = svg.getScreenCTM();
  if (!ctm) throw new Error("cash-fly:#board getScreenCTM 不可用");
  const p = new DOMPoint(x, y).matrixTransform(ctm);
  return { x: p.x, y: p.y };
}

/** 屏外和减动都直接交接，只有真飞抵的铜钱点亮余额。旧动画结束时不能重复认领。 */
function settleCashFly(id: number, visibleSeat?: number): void {
  const arrived = useFxStore.getState().removeCashFly(id);
  if (!arrived) return;
  if (visibleSeat !== undefined) highlightSeatCash(visibleSeat);
  arrived.onArrival?.();
}

/** 从发生城飞到收款席旁。提前收起与重排沿用同一笔归账。 */
function FlyCoin({ fly, centers }: { fly: CashFlyFx; centers: CityCenters }) {
  const snap = useGameStore((s) => s.snapshot);
  // 快照缺位 = 对局屏接线 bug(本件只在对局屏挂载),炸出不兜底(零兜底)。
  if (snap == null) throw new Error("cash-fly:快照缺位(接线 bug)");
  const seat = snap.players.findIndex((p) => p.id === fly.playerId);
  // 收账玩家不在快照 = 提取/投影接线 bug,炸出不兜底(零兜底)。
  if (seat < 0) throw new Error(`cash-fly:收账玩家 ${fly.playerId} 不在快照(接线 bug)`);
  const [duration] = useState(() => FX.cashFlyMs);
  const [path, setPath] = useState<string | null>(null);
  useLayoutEffect(() => {
    const svg = document.getElementById("board") as SVGSVGElement | null;
    if (!svg) throw new Error("cash-fly:#board 不在文档(对局屏接线 bug)");
    const rail = seatRail();
    const city = anchorPosition(centers, fly.from);
    const place = () => {
      const el = rail.querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`);
      if (!el) throw new Error(`cash-fly:席位 #${seat} 的现金数字元素不存在(接线 bug)`);
      const r = visibleSeatAnchor(rail, el);
      if (r === null) return settleCashFly(fly.id);
      const bounds = svg.getBoundingClientRect();
      const cashY = r.top + r.height / 2;
      const { x, y, cx, cy, endX, endY } = cashArc(
        fly.from.nearSeat
          ? { x: bounds.left + 3 * cashRadius, y: cashY }
          : fly.from.afterHit
            ? boardToScreen(svg, city.x - CITY_RING_RADIUS, city.y - CITY_RING_RADIUS / 2)
            : boardToScreen(svg, city.x, city.y),
        bounds,
        cashY,
      );
      setPath(`path('M ${x} ${y} Q ${cx} ${cy} ${endX} ${endY}')`);
    };
    place();
    // 安全区换边和席位条滚动都可能只改变屏幕坐标。仍可见时只换弧线。
    const stop = observeBoardViewport(svg, place);
    window.addEventListener("dafung-safe-area", place);
    window.addEventListener("resize", place);
    rail.addEventListener("scroll", place);
    return () => {
      stop();
      window.removeEventListener("dafung-safe-area", place);
      window.removeEventListener("resize", place);
      rail.removeEventListener("scroll", place);
    };
  }, [fly.id, fly.from, centers, seat]);
  if (!path) return null;
  return (
    <svg
      className="fx-cash-fly"
      data-after-hit={fly.from.afterHit}
      data-testid={TESTIDS.cashFly(seat)}
      viewBox={`-${cashRadius} -${cashRadius} ${cashRadius * 2} ${cashRadius * 2}`}
      width={cashRadius * 2}
      height={cashRadius * 2}
      aria-hidden="true"
      style={{
        ...COIN_STYLE,
        offsetPath: path,
        animationDuration: `${duration}ms`,
      }}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        settleCashFly(fly.id, seat);
      }}
    >
      {/* 铜钱雨同款素材语言:泉字金币(金圆底+墨字,#764 复用,色吃 token);
          金辉烤形同 Coin(#1140):halo 底圈替代 drop-shadow(飞行逐帧重跑滤镜)。 */}
      <circle className="coin-halo" r={POINT_MOTION.coin.radius} />
      <circle className="coin-core" r={POINT_MOTION.coin.radius} />
      <text y={POINT_MOTION.coin.baseline} textAnchor="middle">
        泉
      </text>
    </svg>
  );
}

/** 沙盘覆盖层与 BoardView 同拍挂载，铜钱另经 body portal 飞向席位。 */
export function FxLayer({ centers }: { centers: CityCenters }) {
  const cashFlies = useFxStore((s) => s.cashFlies);
  const reduced = usePrefersReducedMotion();
  useLayoutEffect(() => {
    // 中途切换时不再等 CSS 抵达。和正常抵达共用按 id 认领的出口，校准已撤回的铜钱不补响。
    if (!reduced) return;
    for (const { id } of cashFlies) settleCashFly(id);
  }, [cashFlies, reduced]);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" data-fx-layer>
      <DuelSignsOverlay />
      {!reduced &&
        createPortal(
          cashFlies.map((f) => <FlyCoin key={f.id} fly={f} centers={centers} />),
          document.body,
        )}
    </div>
  );
}
