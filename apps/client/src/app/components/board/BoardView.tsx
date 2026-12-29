// 棋盘装配：城楼贴图和驿道同层，触达和燃烧走独立 SVG，棋子与特效走独立宿主。
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { flushSync } from "react-dom";
import type { Board } from "@dafung/core/engine/board";
import { fireWallSplashTiles } from "@dafung/core/engine/choices";
import type { JinnangReactionView } from "@dafung/core/engine/reaction-window";
import { playerSealPaint, rgba } from "@dafung/core/engine/theme";
import type { BoardSeat, SeatBoard } from "@dafung/core/protocol/seat-queries";
import { Sym } from "@app/screens/shared/Sym";
import { AmbientLayer } from "./AmbientLayer";
import { computeBoardLayout } from "./board-viewport";
import { CanvasBoard, SeatLocationOutline } from "./CanvasBoard";
import { BoardHost } from "./boardHost";
import { citySceneOf, TILE_SCALE, type CityScene, type TileVisualState } from "./city-scene";
import { TokenLayer, type PawnAction, type PawnTargets } from "./TokenLayer";
import { CityGroupPicker } from "./CityGroupPicker";
import {
  finalStrikeFrame,
  strikeFrames,
  strikePlaque,
  tokenAnchorOf,
  type StrikeFrame,
} from "@app/fx/city-strike";
import { useFxStore } from "@app/fx/fxStore";
import { CITY_STRIKE } from "@app/fx/timings";
import { usePrefersReducedMotion } from "@app/hooks/use-media-query";
import { marchPos, useMarchSteps } from "@app/fx/useMarch";
import { BoardFxLayer, FxLayer } from "@app/fx/FxLayer";

export type BoardPlayer = BoardSeat;

function LocationSeal({
  seat,
  pawn = false,
}: {
  seat: Pick<BoardSeat, "guohao" | "colorIndex">;
  pawn?: boolean;
}) {
  const { fill, ink } = playerSealPaint(seat.colorIndex);
  return (
    <span
      className="bv-location-seal"
      data-pawn={pawn || undefined}
      data-long={seat.guohao.length > 1 || undefined}
      style={{ backgroundColor: rgba(fill), color: rgba(ink) }}
    >
      {seat.guohao}
    </span>
  );
}

interface BoardViewProps {
  board: Board;
  /** 应答接管棋子和城格，沙盘上的公开叠牌仍可由读屏查阅。 */
  inert?: boolean;
  /** 选择拦停城池时只开放候选。换窗后合并入口也要撤掉旧触点。 */
  marchChoiceScope?: string | null;
  mapId: string | null;
  seatBoard: SeatBoard;
  /** 当前视角玩家 id(L47:自己棋子加玩家色微光圈;未开局不传)。 */
  viewSeat?: string;
  /** 点击城池回调(索引)。 */
  onTileClick?: (index: number) => void;
  onFirstPaint?: (error?: string) => void;
  /** 本席当前可选的都城或出牌目标城。 */
  cityTargetTiles?: ReadonlySet<number>;
  /** 本席当前需要比较防御值和护盾的城池。与命中范围、可点城格分别投影。 */
  cityReadoutTiles?: ReadonlySet<number>;
  /** 草选补防或布防时，只给点中的城预览实际前后值。 */
  cityChangePreview?: string;
  /** 已草选的都城或目标城。 */
  cityPickedTileIndex?: number | null;
  /** 全席按权威顺序看到的选都候选，用于绘制金环和序号印。 */
  candidateTiles?: readonly number[];
  /** 当前回合玩家所在城池索引(金描边高亮:Tile bv-tile-border 的 isActive 态)。 */
  activeTileIndex?: number | null;
  /** 选都阶段标记(已选城标灰、未选都玩家隐藏棋子)。 */
  isSetupPhase?: boolean;
  /** 行军动画接管中的棋子(阶段 6):从声明式定位中剔除。 */
  skipTokenIds?: ReadonlySet<string>;
  /** 目标段的候选棋子、草选与点按动作。 */
  pawnTargets?: PawnTargets;
  /** 无需选目标的牌只标明影响范围，棋子仍可按原方式查阅。 */
  previewPawns?: ReadonlySet<string>;
  /** 左翼席位在沙盘上的定位。 */
  locatedSeat?: number;
  /** 同城国号与左翼共用定位和再次查人。 */
  onLocateSeat?: (seat: number) => void;
  onInspectSeat?: (seat: number) => void;
  /** 本席指定的城格与当前范围内实际会受击的城池。 */
  fireWallPreview?: {
    sourceTileIndex: number;
    own: ReadonlySet<number>;
    affected: ReadonlySet<number>;
  };
  /** 结算时火源仍是原格，受击与归属改读逐城回执。 */
  fireWallResult?: StrikeFrame;
  /** 公告中的锦囊目标城与拦检暂驻城。 */
  announcedCities?: Extract<JinnangReactionView["targets"], { kind: "city" }>;
  inspectionTile?: number;
  /** 行人未到达前，已指定的拦停城池只对本人标记。 */
  marchTargetTileIndex?: number | null;
  /** 本席正在快查的城池，与拦检和草选分别标记。 */
  quickLookTile?: number;
  /** #762 当前回合方玩家 id(棋子金呼吸环,「谁在打」的棋盘锚;透传 TokenLayer)。 */
  activePlayerId?: string;
  className?: string;
}

/** TileVisualState 值等(#1023 链 A):键循环浅等,全字段皆原始值——引擎每次 sync
 *  产出新 players 数组,按引用算必然 44 城全新对象、逐城击穿 Tile 的 React.memo;
 *  值等判定让「内容没变的城」复用上一份对象引用,memo 不再被击穿。键循环而非手抄
 *  字段表:类型增字段自动纳入比较,手抄会在类型增长时静默漏比(评审修复)。 */
function tileStateEqual(a: TileVisualState, b: TileVisualState): boolean {
  for (const key in a) {
    if (a[key as keyof TileVisualState] !== b[key as keyof TileVisualState]) {
      return false;
    }
  }
  return true;
}

/** 只决定哪几座城需要显数。数值由 strikePlaque 随退盾、见底、降级和交割逐拍提供。 */
function useDamageReadout(frame: StrikeFrame | null) {
  const reduced = usePrefersReducedMotion();
  const [expired, setExpired] = useState<StrikeFrame | null>(null);
  const result = frame?.loss && (!frame.aligned || reduced) ? frame : null;
  useEffect(() => {
    // 保旗、接城后还可能有飞钱。只从最终一拍计时，途中不能先消失再闪回。
    if (!result || result.stage !== finalStrikeFrame(result).stage) return;
    const id = window.setTimeout(() => setExpired(result), CITY_STRIKE.readoutMs);
    return () => window.clearTimeout(id);
  }, [result]);
  return result === expired ? null : result;
}

export const BoardView = memo(function BoardView({
  board,
  inert,
  marchChoiceScope,
  mapId,
  seatBoard,
  viewSeat,
  onTileClick,
  onFirstPaint,
  cityTargetTiles,
  cityReadoutTiles,
  cityChangePreview,
  cityPickedTileIndex,
  candidateTiles,
  activeTileIndex,
  isSetupPhase = false,
  skipTokenIds,
  pawnTargets,
  previewPawns,
  locatedSeat,
  onLocateSeat,
  onInspectSeat,
  fireWallPreview,
  fireWallResult,
  announcedCities,
  inspectionTile,
  marchTargetTileIndex,
  quickLookTile,
  activePlayerId,
  className,
}: BoardViewProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const locatedPlayer = locatedSeat === undefined ? undefined : seatBoard.seats[locatedSeat];
  const locatedTile = useFxStore(({ marching }) => {
    if (!locatedPlayer || (isSetupPhase && locatedPlayer.capitalIndex < 0)) return undefined;
    if (!marching.has(locatedPlayer.id)) return locatedPlayer.position;
    return marchPos.get(locatedPlayer.id)!.tileIndex;
  });
  const moving = useFxStore(({ marchReadout, marching }) =>
    locatedPlayer &&
    marching.has(locatedPlayer.id) &&
    marchReadout?.stage === "moving" &&
    marchReadout.seat === locatedSeat
      ? marchReadout
      : undefined,
  );
  const waiting = useFxStore(({ marchReadout, marching }) => {
    if (!locatedPlayer) return false;
    if (marching.has(locatedPlayer.id))
      return marchPos.get(locatedPlayer.id)!.atInspection === true;
    return (
      marchReadout?.stage === "inspection" &&
      marchReadout.seat === locatedSeat &&
      marchReadout.tileIndex === locatedTile
    );
  });
  const timeline = moving?.timeline;
  const selectedPawns = pawnTargets?.selected ?? previewPawns;
  // 读屏与同城入口只列驻留棋子，行军中不提前读出副本终点。
  const stationed = useMemo(
    () =>
      seatBoard.seats.filter(
        (player) =>
          !player.isBankrupt &&
          (!isSetupPhase || player.capitalIndex >= 0) &&
          !skipTokenIds?.has(player.id),
      ),
    [seatBoard.seats, isSetupPhase, skipTokenIds],
  );
  const seatLocations = useMemo(() => {
    const indexes = new Set<number>();
    if (locatedTile !== undefined) indexes.add(locatedTile);
    for (const player of stationed) {
      if (selectedPawns?.has(player.id)) indexes.add(player.position);
    }
    return indexes;
  }, [stationed, locatedTile, selectedPawns]);
  const announcedFire = announcedCities?.fireWall;
  const sourceTileIndex = fireWallResult
    ? fireWallResult.strike.fireSource!.tileIndex
    : announcedFire === undefined
      ? fireWallPreview?.sourceTileIndex
      : announcedFire.sourceTileIndex;
  const announcedCityIds = announcedCities?.ids;
  // 保持驿道顺序，经过环路末格后仍从真正的火源向前展开。
  const fireTiles = useMemo(
    () =>
      sourceTileIndex === undefined
        ? []
        : fireWallSplashTiles(board, sourceTileIndex).map(({ index }) => index),
    [board, sourceTileIndex],
  );
  // 中栏已扣两翼及窗口遮挡。保留分数像素，直接用这次测量布置静态底板、触区和动态宿主。
  const [area, setArea] = useState<{ width: number; height: number; dpr: number }>();
  useLayoutEffect(() => {
    const svg = svgRef.current!;
    let measuredDpr: number;
    const measure = () => {
      const { width, height } = svg.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      const dpr = window.devicePixelRatio;
      measuredDpr = dpr;
      setArea((last) =>
        last?.width === width && last.height === height && last.dpr === dpr
          ? last
          : { width, height, dpr },
      );
    };
    measure();
    // ResizeObserver 在出帧前通知。同拍切换城心、底板与棋子宿主，避免旧底板被拉伸一帧。
    const resize = new ResizeObserver(() => flushSync(measure));
    resize.observe(svg);
    const density = new ResizeObserver(() => {
      if (measuredDpr !== window.devicePixelRatio) flushSync(measure);
    });
    density.observe(svg, { box: "device-pixel-content-box" });
    return () => {
      resize.disconnect();
      density.disconnect();
    };
  }, []);
  const layout = useMemo(
    () => computeBoardLayout(board, area && { mapId, ...area }),
    [board, mapId, area],
  );
  const outline = useMarchSteps(timeline, layout.centers);
  const cityLabel = useMarchSteps(timeline);

  // X4(#23) 候选序号表:滚出顺序 → 1 基序号(Tile 内读作 壹/贰/叁 印)。
  const candidateOrder = useMemo(() => {
    const m = new Map<number, number>();
    candidateTiles?.forEach((idx, i) => m.set(idx, i + 1));
    return m;
  }, [candidateTiles]);

  // 城池的绘制输入值等时复用原对象，银两等变化不会触发棋盘重新绘制。
  const strike = useFxStore((s) => s.strike);
  const damage = useDamageReadout(strike.frame);
  const previousCities = useRef<CityScene[]>([]);
  const cities = useMemo(() => {
    const previous = previousCities.current;
    const hits = fireWallResult && strikeFrames(fireWallResult);
    const opening =
      strike.frame?.stage === "source" || strike.frame?.stage === "card"
        ? strike.frame.strike.readoutTiles
        : undefined;
    // 逐城看实扣。火源可能只退盾（没有破防判词），同批邻城仍会扣防。
    const damaged =
      damage &&
      strikeFrames(damage).flatMap(({ strike, loss, stage }) => {
        if (
          !loss ||
          (loss.origin !== "fireBlast" &&
            !loss.protected &&
            loss.shieldLoss === 0 &&
            loss.defenseLoss === 0)
        )
          return [];
        // 退盾拍不提前读出下一拍的扣防，无盾城也等到自己受击。
        const shielding = stage === "shield";
        const waiting = shielding && (loss.defenseLoss > 0 || loss.shieldLoss === 0);
        return [
          {
            tile: strike.tileIndex,
            burning:
              loss.origin === "burning" && (!shielding || loss.shieldLoss > 0) ? loss : undefined,
            shieldLoss: shielding && loss.shieldLoss === 0 ? undefined : loss.shieldLoss,
            defenseLoss: waiting ? undefined : loss.defenseLoss,
            trendBonus: waiting ? undefined : loss.trendBonus,
            protectedBy: loss.protected && !waiting ? loss.ownerGuohao : undefined,
            loweredLevel: loss.impact === "demolished" ? loss.level : undefined,
          },
        ];
      });
    const next = seatBoard.cities.map((seatCity, index) => {
      const { tile, tier, state: holding } = citySceneOf(seatCity);
      const { owner } = seatCity;
      const targeted = announcedCityIds?.includes(tile.index) === true;
      let firePreview: TileVisualState["firePreview"] = null;
      if (fireTiles.includes(tile.index)) {
        // 草选按当前城况预览。公布后沿用原计的受击清单和归属，不受批末易主影响。
        if (hits) {
          const hit = hits.find(({ strike }) => strike.tileIndex === tile.index);
          firePreview = !hit
            ? "range"
            : hit.loss!.owner === hit.loss!.sourceSeat
              ? "own"
              : "affected";
        } else if (announcedFire !== undefined) {
          firePreview = !targeted
            ? "range"
            : announcedFire.ownTiles.includes(tile.index)
              ? "own"
              : "affected";
        } else if (fireWallPreview !== undefined) {
          firePreview = !fireWallPreview.affected.has(tile.index)
            ? "range"
            : fireWallPreview.own.has(tile.index)
              ? "own"
              : "affected";
        }
      }
      const occupants = stationed.filter((player) => player.position === tile.index);
      let reactionTarget: TileVisualState["reactionTarget"] = null;
      if (tile.index === marchTargetTileIndex) reactionTarget = "ambush";
      else if (tile.index === inspectionTile) reactionTarget = "march";
      else if (targeted) reactionTarget = announcedFire === undefined ? "city" : "fire";
      const preview =
        targeted || cityReadoutTiles?.has(tile.index) || opening?.includes(tile.index);
      const result = preview ? undefined : damaged?.find((hit) => hit.tile === tile.index);
      const visible = {
        ...holding,
        isSeatHolding: locatedSeat !== undefined && owner?.seat === locatedSeat,
        ...strikePlaque(strike, tile.index, locatedSeat),
      };
      // 破防已熄火时也只读本击的施火席。无来源的城损不能借城主或回合方补位。
      const sourceSeat = result?.burning ? result.burning.sourceSeat : visible.fireSourceSeat;
      const source = sourceSeat === null ? null : seatBoard.seats[sourceSeat];
      const state: TileVisualState = {
        ...visible,
        burningDue: result?.burning !== undefined,
        fireSourceGuohao: source?.guohao,
        fireSourceColorIndex: source?.colorIndex,
        isActive: activeTileIndex === tile.index,
        isTaken: isSetupPhase && seatCity.capital !== null,
        capitalCandidateOrder: candidateOrder.get(tile.index) ?? null,
        isCityTarget: cityTargetTiles?.has(tile.index) ?? false,
        // 公开后各环沿用原计实际影响的城池，无主火源和免伤城只标范围。
        defenseReadout: preview ? "preview" : result ? "result" : null,
        shieldLoss: result?.shieldLoss,
        defenseLoss: result?.defenseLoss,
        trendBonus: result?.trendBonus,
        protectedBy: result?.protectedBy,
        loweredLevel: result?.loweredLevel,
        cityChangePreview: cityPickedTileIndex === tile.index ? cityChangePreview : undefined,
        isCityPicked:
          cityPickedTileIndex === tile.index ||
          sourceTileIndex === tile.index ||
          reactionTarget === "ambush",
        isSeatLocation: seatLocations.has(tile.index),
        occupants: occupants.map((player) => player.guohao).join("、"),
        occupantCount: occupants.length,
        firePreview,
        reactionTarget,
      };
      const stable = previous[index];
      return stable?.tile === tile && stable.tier === tier && tileStateEqual(stable.state, state)
        ? stable
        : { tile, tier, state };
    });
    if (previous.length === next.length && next.every((city, index) => city === previous[index]))
      return previous;
    previousCities.current = next;
    return next;
  }, [
    seatBoard.cities,
    seatBoard.seats,
    damage,
    strike,
    activeTileIndex,
    isSetupPhase,
    candidateOrder,
    cityTargetTiles,
    cityReadoutTiles,
    cityChangePreview,
    cityPickedTileIndex,
    locatedSeat,
    seatLocations,
    stationed,
    fireWallPreview,
    fireTiles,
    announcedCityIds,
    announcedFire,
    fireWallResult,
    sourceTileIndex,
    inspectionTile,
    marchTargetTileIndex,
  ]);

  function locationAt(tileIndex: number) {
    // 城匾按公开交接逐城换主，不能提前读出座位副本的批末归属。
    const { tile, state } = cities[tileIndex];
    if (waiting) return { position: `暂驻${tile.name}`, owner: null };
    // 续行的第零格可能是刚离开的拦检城。只把整次行军的起点和本段末格当作停留。
    if (moving && tileIndex !== moving.origin && tileIndex !== timeline?.stops.at(-1)!.tileIndex)
      return { position: `经过${tile.name}`, owner: null };
    return {
      position: `在${tile.name}`,
      owner:
        state.ownerGuohao === null
          ? null
          : { guohao: state.ownerGuohao, colorIndex: state.ownerColorIndex! },
    };
  }
  const location = locatedTile === undefined ? null : locationAt(locatedTile);
  // 逐格文字也只生成到当前步，不能把前方拦停城预先排进可见行下方。
  const locationSteps = moving?.timeline?.stops
    .slice(0, moving.walked - moving.approach.length + 1)
    .map(({ tileIndex }) => locationAt(tileIndex).position)
    .join("\n");

  const viewport = layout.projection?.viewport;
  // 关中图首排靠近左上定位提示。同城时收紧提示与上折角，棋子仍按原槽位放置。
  const tightLocation =
    mapId === "guanzhong" &&
    locatedTile !== undefined &&
    cities[locatedTile].state.occupantCount > 1 &&
    layout.centers.every(({ y }) => y >= layout.centers[locatedTile].y);
  // 只在本席攻城草选时指向实际指定格。即便火烧范围全免伤，指定格也不变。
  const draftLine =
    cityPickedTileIndex != null && cityReadoutTiles !== undefined
      ? {
          from: tokenAnchorOf(
            seatBoard.seats,
            seatBoard.seats.findIndex(({ id }) => id === viewSeat),
          ),
          to: { tileIndex: cityPickedTileIndex },
        }
      : undefined;
  const pawnAction = useMemo<PawnAction | undefined>(
    () =>
      pawnTargets ??
      (onLocateSeat &&
        onInspectSeat && {
          focusedId: locatedPlayer?.id,
          onBrowse: (player) => {
            const seat = seatBoard.seats.indexOf(player);
            if (seat === locatedSeat) onInspectSeat(seat);
            else onLocateSeat(seat);
          },
        }),
    [pawnTargets, onLocateSeat, onInspectSeat, locatedPlayer, seatBoard.seats, locatedSeat],
  );
  const matrix =
    viewport &&
    ({
      "--bv-world-scale": viewport.scale,
      "--bv-world-transform": `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
    } as CSSProperties);
  const targetsOnly = marchChoiceScope != null;
  const groupScope = targetsOnly ? marchChoiceScope : pawnTargets ? pawnTargets.scope : "browse";
  const stack = (
    <div
      className={`bv-stack ${className ?? ""}`}
      style={matrix}
      inert={inert}
      data-location-tight={tightLocation || undefined}
    >
      <CanvasBoard
        svgRef={svgRef}
        pixelRatio={area?.dpr}
        layout={layout}
        cities={cities}
        seatLocation={
          locatedTile === undefined
            ? undefined
            : { tileIndex: locatedTile, moving: timeline !== undefined }
        }
        quickLookTile={quickLookTile}
        targetsOnly={targetsOnly}
        onTileClick={onTileClick}
        onFirstPaint={onFirstPaint}
      >
        {onTileClick &&
          layout.projection?.groups.map((group) => {
            const tiles = targetsOnly
              ? group.tiles.filter((index) => cities[index].state.isCityTarget)
              : group.tiles;
            if (tiles.length === 0) return null;
            return (
              <CityGroupPicker
                key={`${groupScope}:${tiles.join("-")}`}
                group={{ ...group, tiles }}
                cities={cities}
                onTileClick={onTileClick}
                action={pawnAction}
                players={stationed.filter((player) => tiles.includes(player.position))}
              />
            );
          })}
      </CanvasBoard>
      {timeline && (
        <BoardHost id="bv-locate">
          <span ref={outline} className="bv-march-location">
            <svg width={148 * TILE_SCALE} height={100 * TILE_SCALE} viewBox="-74 -50 148 100">
              <SeatLocationOutline locating />
            </svg>
          </span>
        </BoardHost>
      )}
      {/* 路迹落在棋子和起印下方。 */}
      <BoardHost id="bv-flow" />
      {/* 棋子 HTML 宿主与底板 viewBox 同拍，外层 transform 由行军逐段接管。 */}
      <TokenLayer
        centers={layout.centers}
        cities={cities}
        players={seatBoard.seats}
        setupUnselected={isSetupPhase}
        skipTokenIds={skipTokenIds}
        action={pawnAction}
        previewPawns={previewPawns}
        projection={layout.projection}
        focusedId={locatedPlayer?.id}
        activeId={activePlayerId}
        onTileClick={onTileClick}
      />
      {/* 印章、铜钱雨和指示线位于棋子上方，随沙盘投影更新。 */}
      <BoardFxLayer
        board={board}
        layout={layout}
        cities={cities}
        fireTiles={fireTiles}
        draftLine={draftLine}
      />
      {/* 把回合金环与本席微光叠在定位描边上，两种状态可同时读出。 */}
      <AmbientLayer
        centers={layout.centers}
        players={seatBoard.seats}
        activePlayerId={activePlayerId}
        mineId={viewSeat}
        skipTokenIds={skipTokenIds}
        setupUnselected={isSetupPhase}
      />
      <p
        id="bv-seat-location"
        className={location === null ? "sr-only" : "bv-seat-location"}
        data-map-id={mapId}
        role="status"
      >
        {location !== null && (
          <>
            <span className="bv-location-position">
              <Sym name="watch" size={12} />
              <LocationSeal seat={locatedPlayer!} pawn />
              {timeline ? (
                <span className="bv-location-window">
                  <span className="bv-location-current">{location.position}</span>
                  <span
                    ref={cityLabel}
                    aria-hidden="true"
                    className="march-step-strip"
                    data-steps={locationSteps}
                  />
                </span>
              ) : (
                location.position
              )}
            </span>
            {location.owner && (
              <span className="bv-location-owner">
                {" · 城主为"}
                <LocationSeal seat={location.owner} />
              </span>
            )}
          </>
        )}
      </p>
    </div>
  );
  return (
    <>
      {stack}
      <FxLayer centers={layout.centers} />
    </>
  );
});
