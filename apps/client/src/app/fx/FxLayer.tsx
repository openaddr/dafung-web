// 组件收口:器物豁免(永久)——器物件,交互收口规则不适用(细则 docs/design/组件收口.md)
// 瞬时表现层:浮动金额(+/− 与铜钱雨)、朱砂印章、技能浮字两档(#850 施展升档/被动小签)。
// D1/D4 改造沿革:浮字/印章/铜钱曾从 HTML 覆盖层 + getScreenCTM 换算迁入棋盘 SVG 的
// #bv-fx 层;ADR-0045 起再迁 HTML 宿主(BoardFxLayer,BoardView 挂载,逐件 mini-svg)
// ——坐标系与棋盘天然一致,布局/换图随宿主矩阵跟随,字号随视图比例、按当前比例设
// 12px 等效下限。#1024:字号缩放读数并入 boardHost 单源缓存(失效拍共用同一套),
// 渲染期不再 gBCR 强制同步布局;首挂由 commit 拍取真值修正,svg 缺席炸出不回退。
// #732:屏幕级知会(回合横幅/都城停条带)迁顶中知会横幅槽(screens/game/NoticeBanner),
// 本件只剩拼点签面演出桥(DuelSignsOverlay 渲染 null,仅在挂载期绑定 duelSignsApi
// 模块桥——签面 overlay 自行 append 到 body,ADR-0030)。
// #764:屏幕级再添两件(经 body portal 出 .board-area 的 overflow 裁切与几何让位,
// 坐标换算只在起飞拍做一次——飞行全程 450ms 级,中途布局变化不重定向):
//   ① 出牌窗聚光(开关态 fxStore.spotlight,HandRack 窗态选中挂摘);
//   ② 金钱飞行归账(fxStore.cashFlies,进账铜钱从来源棋子格飞向席位格,抵达 bump)。
// 席位现金 count-up 订阅(seat-cash.ts)也随本件挂载/卸载。
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { playerColor, rgba, Theme } from "@dafung/core/engine/theme";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { useGameStore } from "@app/store/gameStore";
import { TESTIDS } from "@app/screens/game/testids";
import { BoardHost, boardPxPerUnit, ensureBoardPxPerUnit } from "@app/components/board/boardHost";
import type { ViewBox } from "@app/components/board/board-viewport";
import { TILE_SCALE } from "@app/components/board/city-scene";
import { useFxStore, type CashFlyFx, type FloaterFx, type SealFx } from "./fxStore";
import { FxViewport } from "./FxViewport";
import {
  POINT_MOTION,
  LINE_PAINT,
  JINNANG_FEATHER_D,
  expandEffectBox,
  jinnangEffectBox,
  pathEffectBox,
  rotatingScaleBox,
  translatedScaleBox,
  unionEffectBoxes,
  type EffectBox,
} from "./effect-viewport";
import { DuelSignsOverlay } from "./DuelSignsOverlay";
import { formatFloater } from "./orchestrator";
import { bumpSeatCash, startSeatCashCount } from "./seat-cash";
import { FX } from "./timings";
import "./fx.css";

/** 浮字基准字号(SVG 逻辑单位;总览(1 unit≈0.4px)下约等于旧版 26px 屏幕字的观感)。 */
const FLOATER_BASE_UNITS = 26;
/** 金额与事件浮字等效屏幕像素下限。 */
const FLOATER_MIN_PX = 12;
/** 同锚点浮字垂直错位的最小步长(逻辑单位)。 */
const FLOATER_STAGGER_UNITS = 36;
/** 事件浮字的墨底内边距，以实际字号为单位。 */
const MESSAGE_PADDING_EM = 0.25;
/** 破产撒币枚数上限(每枚随机落点;超过不再加密度)。 */
const COIN_BURST_MAX = 12;

/** 浮字字号(逻辑单位):基准 26,但保证屏幕等效 ≥12px。缩放读 boardHost 单源缓存
 *  (#1024):渲染期零 DOM 触碰(gBCR 在刚写过 DOM 后布局必脏,强制整页同步布局);
 *  null = 缓存未烤定,只出现在首挂渲染期(底板 svg 尚未入 DOM 的正常时序)——取
 *  基准字号作初始渲染,commit 拍(BoardFxLayer 的 useLayoutEffect)取真值修正。 */
function floaterFontSize(): number {
  const s = boardPxPerUnit();
  if (s == null) return FLOATER_BASE_UNITS;
  return Math.max(FLOATER_BASE_UNITS, FLOATER_MIN_PX / s);
}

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
  delayMs = 0,
}: {
  x: number;
  y: number;
  dx: number;
  dy: number;
  delayMs?: number;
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

function isMessageFloater(f: FloaterFx): boolean {
  return f.skill == null && Boolean(f.text);
}

/** 浮字渲染档(#850 技能演出补课):class/字号/玩家色变量三件随 skill 档分派——
 *  cast=施展升档(1.0× 焦墨 brush 字+玩家色细描边,--player-color 恒随件内联,
 *  CSS 侧零回退值);tag=被动技名小签(0.7× ink-dim);缺省=金额(pos/neg)或
 *  事件文案(msg，文楷，字号同金额档)。 */
function floaterLook(
  f: FloaterFx,
  fontSize: number,
  amount: number,
): { cls: string; size: number; playerColorVar: string | null } {
  if (f.skill?.kind === "cast")
    return {
      cls: "skill",
      size: fontSize,
      playerColorVar: rgba(playerColor(f.skill.colorIndex)),
    };
  if (f.skill?.kind === "tag")
    return {
      cls: "tag",
      size: Math.round(fontSize * 0.7),
      playerColorVar: null,
    };
  if (isMessageFloater(f))
    return {
      cls: "msg",
      size: fontSize,
      playerColorVar: null,
    };
  return {
    cls: amount >= 0 ? "pos" : "neg",
    size: fontSize,
    playerColorVar: null,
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

function Floater({
  f,
  amount,
  y,
  fontSize,
  fit,
}: {
  f: FloaterFx;
  amount: number;
  y: number;
  fontSize: number;
  fit: ViewBox;
}) {
  const look = floaterLook(f, fontSize, amount);
  const text = f.text ?? formatFloater(amount);
  const message = look.cls === "msg";
  const font = message ? "wenkai" : "brush";
  const glyph = useGlyphBox(text, look.size, font);
  const motion = POINT_MOTION;
  const tag = look.cls === "tag";
  const peakScale = tag ? motion.tag.peakScale : message ? 1 : motion.float.peakScale;
  const style = {
    "--fx-float-start-scale": motion.float.startScale,
    "--fx-float-peak-scale": peakScale,
    "--fx-float-peak-y": `${motion.float.peakY}px`,
    "--fx-float-end-y": `${motion.float.endY}px`,
    "--fx-float-stroke": motion.float.stroke,
    "--fx-float-miter-limit": motion.float.miterLimit,
    "--fx-tag-start-y": `${motion.tag.startY}px`,
    "--fx-tag-reveal-y": `${motion.tag.revealY}px`,
    "--fx-tag-hold-y": `${motion.tag.holdY}px`,
    "--fx-tag-end-y": `${motion.tag.endY}px`,
    ...(look.playerColorVar != null && {
      "--player-color": look.playerColorVar,
    }),
  } as CSSProperties;
  const labelPadding = look.size * MESSAGE_PADDING_EM;
  let x = f.x;
  // 长句靠近棋盘左右边缘时，墨底和字一同向内移。
  if (message && glyph.box) {
    const left = glyph.box.x - labelPadding;
    const right = glyph.box.x + glyph.box.width + labelPadding;
    x = Math.min(Math.max(x, fit.x - left), fit.x + fit.w - right);
  }
  const textBox = glyph.box && { ...glyph.box, x: glyph.box.x + x, y: glyph.box.y + y };
  const label = message && textBox ? expandEffectBox(textBox, labelPadding) : null;
  const box =
    textBox &&
    translatedScaleBox(
      label ??
        expandEffectBox(
          textBox,
          look.cls === "skill" ? (motion.float.stroke * motion.float.miterLimit) / 2 : 0,
        ),
      peakScale,
      tag ? motion.tag.endY : motion.float.endY,
      tag ? motion.tag.startY : 0,
    );
  return (
    <>
      {/* 测量载体无动画且不可绘,尺寸取真实字号;不承担特效显示或动画边界。 */}
      <svg className="fx-glyph-measure" width={look.size} height={look.size} aria-hidden="true">
        <text
          ref={glyph.ref}
          fontSize={look.size}
          textAnchor="middle"
          style={{ fontFamily: `var(--font-${font})` }}
        >
          {text}
        </text>
      </svg>
      {box && (
        <FxViewport box={box} style={style}>
          <g
            className={`fx-svg-floater ${look.cls}`}
            style={{ animationDuration: `${f.durationMs}ms` }}
          >
            {label && <rect {...label} rx={labelPadding} />}
            <text x={x} y={y} fontSize={look.size} textAnchor="middle">
              {text}
            </text>
          </g>
        </FxViewport>
      )}
      {f.coins && <Coins x={f.x} y={y} scatter={f.coinScatter} burst={false} />}
    </>
  );
}

function Seal({ seal }: { seal: SealFx }) {
  const reducedMotion = usePrefersReducedMotion();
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
      expandEffectBox({ ...local, x: local.x + seal.x, y: local.y + seal.y }, shape.stroke / 2),
      glyph.sealScale,
    );
  const visible = Boolean(box);
  const { onLanding } = seal;
  useLayoutEffect(() => {
    // 减少动态时直接显示钤定静帧，CSS 不发动画结束事件。
    if (visible && reducedMotion) onLanding?.();
  }, [visible, reducedMotion, onLanding]);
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
          <g transform={`translate(${seal.x} ${seal.y})`}>
            <g
              className={`fx-svg-seal${seal.tone === "gold" ? " fx-svg-seal-gold" : ""}`}
              data-testid={TESTIDS.fxSeal(seal.char)}
              style={{
                animationDuration: `${FX.sealSlamMs}ms, ${FX.sealLingerMs}ms`,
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

/** 棋盘特效层(ADR-0045 第三波 HTML 版,BoardView 挂载):浮字 + 铜钱雨 + 朱砂/漆金
 *  印章 + 出牌指示线 + 技能施展金圈(landPulse 通道)+ 破产墨渍/撒币(S7)。拼点演出
 *  归全屏签面(DuelSignsOverlay,ADR-0030 单通道)。
 *  前身直接渲染进顶板 SVG 的 g#bv-fx——SVG 子元素逐帧动画令整张顶板每帧失效重绘,
 *  是低端 WebView 掉帧主源;现迁 HTML 宿主(BoardHost,#bv-fx 保号),每件特效独立
 *  mini-svg(世界坐标原绘原类;点状视口依全动画包络布置),逐帧失效收敛到自身小盒。 */
export const BoardFxLayer = memo(function BoardFxLayer({
  svgRef,
  board,
  fit,
}: {
  svgRef: React.RefObject<SVGSVGElement | null>;
  /** 底板数据(易主流光按 tileIndex 查世界落位;架构体检 B 批出底板)。 */
  board: import("@dafung/core/engine/board").Board;
  fit: ViewBox;
}) {
  const floaters = useFxStore((s) => s.floaters);
  const seals = useFxStore((s) => s.seals);
  const jinnangLines = useFxStore((s) => s.jinnangLines);
  const pulses = useFxStore((s) => s.pulses);
  const inkBlots = useFxStore((s) => s.inkBlots);
  const coinBursts = useFxStore((s) => s.coinBursts);
  const ownFlashes = useFxStore((s) => s.ownFlashes);
  const fontSize = floaterFontSize();
  const pulse = POINT_MOTION.pulse;
  const ink = POINT_MOTION.ink;
  const own = LINE_PAINT.own;
  const jline = LINE_PAINT.jinnang;
  // 首挂 commit 拍修正(#1024):首挂渲染期底板 svg 未入 DOM(正常时序),上面的
  // fontSize 是基准字号初始值;此处 useLayoutEffect 在 paint 前经缓存单源取真值并
  // 触发一次修正重渲,无闪烁。svg 缺席/几何不可用在此炸出(接线 bug,零兜底);
  // 此拍之后缓存恒已烤定,后续每次重渲(特效 spawn/cleanup)读缓存即真值,缩放
  // 失效拍(RO/viewBox MO/fonts.ready)提交后的演出自动跟随新缩放。
  const [, retune] = useState(0);
  useLayoutEffect(() => {
    ensureBoardPxPerUnit(svgRef.current);
    retune((t) => t + 1);
  }, [svgRef]);

  return (
    <BoardHost id="bv-fx" svgRef={svgRef}>
      {/* 墨渍径向渐变(破产仪式第二拍):单例 defs,实例经 fill=url(#) 跨 svg 同文档
          引用(氛围层 capital-glow 同法先例) */}
      <svg className="bv-fx-defs" width={0} height={0} aria-hidden="true">
        <defs>
          <radialGradient id="fx-ink-grad">
            <stop offset="0%" stopColor="var(--color-paper)" stopOpacity="0.85" />
            <stop offset="55%" stopColor="var(--color-paper)" stopOpacity="0.55" />
            <stop offset="100%" stopColor="var(--color-paper)" stopOpacity="0" />
          </radialGradient>
        </defs>
      </svg>
      {/* 同锚点按存活序上移错位。事件浮字有墨底，间距随放大的字号增长。 */}
      {floaters.map((f, i) => {
        const previous = floaters.slice(0, i).filter((g) => g.x === f.x && g.y === f.y);
        const step =
          isMessageFloater(f) || previous.some(isMessageFloater)
            ? Math.max(FLOATER_STAGGER_UNITS, fontSize * 2)
            : FLOATER_STAGGER_UNITS;
        const y = f.y - previous.length * step;
        if (f.amount === null) {
          return <Coins key={f.id} x={f.x} y={y} scatter={f.coinScatter} burst={false} />;
        }
        return <Floater key={f.id} f={f} amount={f.amount} y={y} fontSize={fontSize} fit={fit} />;
      })}
      {/* 技能施展金圈(#850,landPulse 通道唯一生产者;S7 落格定音原产者随 #826 退役)。
          #849 棒3:keyframe 只管形,
          全长 FX.pulseRingMs 内联注入(随 e2e/追帧通道缩放,清理窗 landPulseMs 同源) */}
      {pulses.map((p) => (
        <FxViewport
          key={p.id}
          box={pointCircleBox(
            p.x,
            p.y,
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
            cx={p.x}
            cy={p.y}
            r={pulse.radius}
            style={{ animationDuration: `${FX.pulseRingMs}ms` }}
          />
        </FxViewport>
      ))}
      {/* 朱砂印章(漆金档见 .fx-svg-seal-gold):坐标即逻辑坐标。#849 棒3:双动画
          各自时长(FX.sealSlamMs/sealLingerMs)按列表序逗号内联注入 */}
      {seals.map((s) => (
        <Seal key={s.id} seal={s} />
      ))}
      {/* 易主流光(架构体检 B 批出底板):铭牌顶缘横穿流光一次——原 Tile 内 SVG 线的
          逐帧动画在底板栅格空间重绘城区,现 mini-svg 挂 fx 宿主(合成层隔离)。
          几何/虚线/描边=Tile 局部值 × TILE_SCALE 世界化(单源不落死值),流光色随件
          内联(null=回无主转金),动画时长走 fx.css --dur-fx/2 token,TTL=ownFlashMs。 */}
      {ownFlashes.map((f) => {
        // 严格 loadMap 下 tileIndex 必在册(#826 全城池制),查无=上游 bug,直接炸
        const t = board.tiles[f.tileIndex]!;
        const start = {
          x: t.position.x - own.halfLength * TILE_SCALE,
          y: t.position.y + own.y * TILE_SCALE,
        };
        const end = { x: t.position.x + own.halfLength * TILE_SCALE, y: start.y };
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
      {/* 破产仪式(S7):铭牌墨渍晕开 + 铜钱撒落(8–12 枚一次性径向抛散)。
          #885 时长收口:墨渍全长 FX.inkBloomMs 内联注入(清理窗 inkBlotMs 同通道);
          撒币错拍步长 FX.coinStaggerMs(c%4 三步封顶,随通道缩放)。 */}
      {inkBlots.map((b) => (
        <FxViewport
          key={b.id}
          box={pointCircleBox(b.x, b.y, ink.radius * ink.peakScale)}
          style={
            {
              "--fx-ink-start-scale": ink.startScale,
              "--fx-ink-peak-scale": ink.peakScale,
            } as CSSProperties
          }
        >
          <circle
            className="fx-svg-inkblot"
            cx={b.x}
            cy={b.y}
            r={ink.radius}
            fill="url(#fx-ink-grad)"
            style={{ animationDuration: `${FX.inkBloomMs}ms` }}
          />
        </FxViewport>
      ))}
      {coinBursts.map((b) => (
        <Coins
          key={b.id}
          x={b.x}
          y={b.y}
          scatter={b.scatter.slice(0, COIN_BURST_MAX)}
          burst={true}
        />
      ))}
      {/* 出牌指示线(#281 P2-E;#849 棒2 提粗三件套):「使用者→目标」水墨墨线 +
          起点小圆锚点 + 终点箭羽(棋盘驿道人字羽同语,StaticLayers ROAD_ARROW_D 同形)。
          组管生死(opacity+金晕 drop-shadow)、线管生长(dashoffset),锚点/箭羽随组同寿、
          箭羽于生长段末张羽——三条 keyframes 同长,全长单源 FX.jinnangLineMs,#849 棒3
          起由本消费点内联注入三条 animationDuration(清理窗=同一 getter,追帧压缩
          天然同步)。端点错位/零长线不设防(零兜底):坐标提取拍已烤定,错位是
          提取侧 bug 该当场露形。data-fx-jinnang-line 供 e2e 单次 evaluate 采样,仍在
          <line> 上(契约不变);fx 层内部 data 属性不进 TESTIDS 单源,同层 data-fx-layer
          先例;pathLength=1 归一化供生长动画。 */}
      {jinnangLines.map((l) => (
        /* #1140:生死淡出(fx-jline-life)上移 svg 根(HTML 盒,opacity 走合成器,
            停持后的纯淡出段零重绘);金晕 drop-shadow 烤成 halo 底线(宽·低透明,
            与主线同拍同 keyframes 生长),g 上不再挂滤镜逐帧重跑。 */
        <FxViewport
          key={l.id}
          className="fx-jline-fade"
          box={jinnangEffectBox(l)}
          style={{
            animationDuration: `${FX.jinnangLineMs}ms`,
            ["--fx-jline-stroke" as string]: jline.stroke,
            ["--fx-jline-halo-stroke" as string]: jline.haloStroke,
            ["--fx-jline-feather-stroke" as string]: jline.featherStroke,
            ["--fx-line-miter-limit" as string]: LINE_PAINT.miterLimit,
          }}
        >
          <g className="fx-svg-jline">
            <line
              className="fx-svg-jline-halo"
              x1={l.x1}
              y1={l.y1}
              x2={l.x2}
              y2={l.y2}
              pathLength={1}
              style={{ animationDuration: `${FX.jinnangLineMs}ms` }}
            />
            <line
              className="fx-svg-jline-stroke"
              data-fx-jinnang-line=""
              x1={l.x1}
              y1={l.y1}
              x2={l.x2}
              y2={l.y2}
              pathLength={1}
              style={{ animationDuration: `${FX.jinnangLineMs}ms` }}
            />
            <circle className="fx-svg-jline-anchor" cx={l.x1} cy={l.y1} r={jline.anchorRadius} />
            <path
              className="fx-svg-jline-feather"
              d={JINNANG_FEATHER_D}
              fill="none"
              transform={`translate(${l.x2} ${l.y2}) rotate(${
                (Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * 180) / Math.PI
              })`}
              style={{ animationDuration: `${FX.jinnangLineMs}ms` }}
            />
          </g>
        </FxViewport>
      ))}
    </BoardHost>
  );
});

/** 棋盘逻辑坐标 → 屏幕像素(起飞拍一次性换算,旧 getScreenCTM 方案#764 复用):
 *  矩阵换算自带 preserveAspectRatio letterboxing 与现行取景,比手拆 viewBox 稳。 */
function boardToScreen(x: number, y: number): { x: number; y: number } {
  const svg = document.getElementById("board") as SVGSVGElement | null;
  if (!svg) throw new Error("cash-fly:#board 不在文档(对局屏接线 bug)");
  const ctm = svg.getScreenCTM();
  if (!ctm) throw new Error("cash-fly:#board getScreenCTM 不可用");
  const p = new DOMPoint(x, y).matrixTransform(ctm);
  return { x: p.x, y: p.y };
}

/** 归账铜钱一枚(#764):起飞拍换算「来源格中心 → 席位现金数字中心」屏幕几何,
 *  沿上抛二次贝塞尔弧飞(FX.cashFlyMs 内联注入时长,DuelSignsOverlay 同法);
 *  抵达拍(animationend)席位现金数字 bump 一拍 + 自摘。渲染走 store→React,
 *  零直改 DOM(铜钱本体);bump 是对既有 testid span 的类挂摘,见 seat-cash.ts。 */
function FlyCoin({ fly }: { fly: CashFlyFx }) {
  const snap = useGameStore((s) => s.snapshot);
  // 快照缺位 = 对局屏接线 bug(本件只在对局屏挂载),炸出不兜底(零兜底)。
  if (snap == null) throw new Error("cash-fly:快照缺位(接线 bug)");
  const seat = snap.players.findIndex((p) => p.id === fly.playerId);
  // 收账玩家不在快照 = 提取/投影接线 bug,炸出不兜底(零兜底)。
  if (seat < 0) throw new Error(`cash-fly:收账玩家 ${fly.playerId} 不在快照(接线 bug)`);
  const [geo, setGeo] = useState<{ path: string; ms: number } | null>(null);
  useLayoutEffect(() => {
    const from = boardToScreen(fly.x, fly.y);
    const el = document.querySelector(`[data-testid="${TESTIDS.seatCash(seat)}"]`);
    if (!el) throw new Error(`cash-fly:席位 #${seat} 的现金数字元素不存在(接线 bug)`);
    const r = el.getBoundingClientRect();
    const x1 = r.left + r.width / 2;
    const y1 = r.top + r.height / 2;
    // 控制点 = 线段中点沿法线上抛:弧顶朝上(法线取 y 分量向上的一支),抬升量随
    // 距离收窄(近飞浅弧、远飞高抛,上限 90px 不出屏)。棋盘格与席位格几何上恒不
    // 重合,长度为零无防御分支(零兜底:真到了就是布局 bug,NaN 会当场炸出)。
    const dx = x1 - from.x;
    const dy = y1 - from.y;
    const len = Math.hypot(dx, dy);
    const lift = Math.min(90, 40 + len * 0.18);
    let nx = -dy / len;
    let ny = dx / len;
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    const cx = (from.x + x1) / 2 + nx * lift;
    const cy = (from.y + y1) / 2 + ny * lift;
    setGeo({
      path: `path('M ${from.x} ${from.y} Q ${cx} ${cy} ${x1} ${y1}')`,
      ms: FX.cashFlyMs,
    });
  }, [fly.id, fly.x, fly.y, seat]);
  if (!geo) return null;
  return (
    /* 盒 24→28(#1140):halo 底圈(烤形,同 Coin)外沿 r14 须在 viewBox 内 */
    <svg
      className="fx-cash-fly"
      data-fx-cash-fly=""
      data-testid={TESTIDS.cashFly(seat)}
      viewBox="-14 -14 28 28"
      width={28}
      height={28}
      aria-hidden="true"
      style={{
        ...COIN_STYLE,
        offsetPath: geo.path,
        animationDuration: `${geo.ms}ms`,
      }}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        const arrived = useFxStore.getState().removeCashFly(fly.id);
        if (arrived == null) return;
        bumpSeatCash(seat);
        arrived.onArrival?.();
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

/** 屏幕级特效覆盖层(GameScreen 挂在 board-wrap 内):拼点签面演出桥
 *  (DuelSignsOverlay 渲染 null,仅在挂载期绑定 duelSignsApi 模块桥——签面
 *  overlay 自行 append 到 body,ADR-0030)。#732 起回合横幅/都城停条带已迁
 *  顶中知会横幅槽(NoticeBanner),本层不再渲染知会件。
 *  #764:聚光层 + 金钱飞行归账经 body portal 出 .board-area(overflow:hidden
 *  裁切与右缘 104px 让位都会剪掉飞往席位格的铜钱;z 序:聚光 z-3 压盘面、让位
 *  席位/手牌/动作条,铜钱 z-8 全程可见)。席位现金 count-up 订阅随挂载起、随卸载收。 */
export function FxLayer() {
  const cashFlies = useFxStore((s) => s.cashFlies);
  const spotlight = useFxStore((s) => s.spotlight);
  // 席位现金 count-up(#764):订阅随本件挂载起、随卸载收(与对局屏同生命周期)。
  useEffect(() => startSeatCashCount(), []);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" data-fx-layer>
      <DuelSignsOverlay />
      {createPortal(
        <>
          {/* 出牌窗聚光(#764):常驻 DOM 开关态(fx-spotlight.on),opacity 过渡
              --dur-med;reduced-motion 由 app.css M-4 兜层压瞬时=直切。 */}
          <div className={"fx-spotlight" + (spotlight ? " on" : "")} data-fx-spotlight="" />
          {cashFlies.map((f) => (
            <FlyCoin key={f.id} fly={f} />
          ))}
        </>,
        document.body,
      )}
    </div>
  );
}
