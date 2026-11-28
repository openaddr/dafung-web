// 组件收口:诸侯详情的城池正文，城池卡用 Base UI Button 与共用 TileThumb。
import { Button } from "@base-ui/react/button";
import { cityAccessibleDescription, citySceneOf } from "@app/components/board/city-scene";
import { SealEmpty } from "@app/screens/shared/ArtifactEmpty";
import { formatMoney } from "@dafung/core/engine/money";
import type { OwnedSeatCity } from "@dafung/core/protocol/seat-queries";
import { TileThumb } from "./TileThumb";
import { TESTIDS } from "./testids";

export function CityLedger({
  rows,
  onInspectCity,
}: {
  rows: readonly OwnedSeatCity[];
  onInspectCity: (tileIndex: number) => void;
}) {
  return (
    <div data-testid={TESTIDS.cityLedger}>
      {rows.length === 0 ? (
        <div className="zl-empty" data-testid={TESTIDS.cityLedgerEmpty}>
          <SealEmpty char="城" note="名下暂无城池" title="名下暂无城池" />
        </div>
      ) : (
        <div className="zl-estates">
          {rows.map((city) => {
            const { tile, owner, property, capital, income } = city;
            const isCapital = capital?.seat === owner.seat;
            return (
              <Button
                key={property.id}
                type="button"
                className="zl-estate"
                data-testid={TESTIDS.cityLedgerRow(property.id)}
                data-capital={isCapital || undefined}
                aria-label={`查看${tile.name}，${cityAccessibleDescription(citySceneOf(city))}`}
                aria-haspopup="dialog"
                onClick={() => onInspectCity(tile.index)}
              >
                <TileThumb city={city} className="zl-estate-thumb" />
                <span className="zl-estate-facts">
                  <span>{owner.level} 级</span>
                  <span>
                    <small>{isCapital ? "都城补给" : "每轮守城收益"}</small>
                    <strong>{formatMoney(isCapital ? property.resupply : income)}</strong>
                  </span>
                  {!isCapital && (
                    <span>
                      <small>变卖价</small>
                      <strong>{formatMoney(owner.sellValue)}</strong>
                    </span>
                  )}
                </span>
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
