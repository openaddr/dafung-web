import { expect, it } from "bun:test";
import { cityPlacement } from "@app/fx/city-placement";

// 关中图 844×390 的投影。临淄在最右一列，襄平在正上方，受禅台在左侧。
const bounds = { left: 0, top: 52, width: 560, height: 338 };
const cities = new Map([
  [4, { left: 479, top: 115, width: 66, height: 68 }],
  [5, { left: 479, top: 180, width: 66, height: 68 }],
  [24, { left: 402, top: 180, width: 66, height: 68 }],
]);
const receipt = { width: 172, height: 40 };
const delta = { width: 36, height: 16 };
// 取景缩放后会有亚像素。不能因为浮点误差把恰好留边的特写送回右栏。
const linzi = { tile: 5, delta, closeup: { width: 166.1, height: 22.2 } };

it("投石临淄的特写贴城朝内放，避开受禅台读数。受禅台也受击时原城保留实扣，对照交给右栏", () => {
  const board = {
    bounds,
    cities,
    occupied: [
      { left: 386, top: 56, width: 168, height: 92 }, // 公开牌
      { left: 476, top: 250, width: 40, height: 40 }, // 圆棋入口
    ],
  };
  const { closeup } = cityPlacement(board, [linzi], receipt);
  expect(closeup).not.toBeNull();
  expect(closeup!.left + closeup!.width).toBeLessThan(479);
  expect(closeup!.top + closeup!.height).toBeLessThan(214);

  // 左边再出现一枚棋子时，撤下重复台基仍能在临淄旁读到原值与新等级。
  board.occupied.push({ left: 324, top: 182, width: 28, height: 28 });
  const compact = { width: 124, height: 18 };
  const tight = cityPlacement(board, [{ ...linzi, compact }], receipt);
  expect(tight.closeup?.width).toBe(compact.width);
  expect(tight.closeup!.left).toBeGreaterThan(352);

  const group = cityPlacement(
    board,
    [
      { ...linzi, compact },
      { tile: 24, delta },
    ],
    receipt,
  );
  expect(group.closeup).toBeNull();
  expect(group.receipt).toBeNull();
  expect(group.deltas.size).toBe(2);
});
