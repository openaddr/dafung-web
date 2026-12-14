import { describe, it, expect } from "bun:test";
import guanzhongData from "../packages/core/maps/guanzhong.json";
import { loadMap } from "@dafung/core/engine/board-loader";
import { createBoard, tileIndexOfProperty, type TileDef } from "@dafung/core/engine/board";

const loaded = loadMap(guanzhongData);
const board = loaded.board;
const idx = (name: string) => board.tiles.find((t) => t.name === name)!.index;

describe("棋盘路径(单环)", () => {
  it("主环闭合:走 N 步回起点", () => {
    let cur = 0;
    for (let i = 0; i < board.count; i++) cur = board.next(cur);
    expect(cur).toBe(0);
  });

  it("computePath 简单移动", () => {
    const from = idx("长安");
    const p = board.computePath(from, 3, -1);
    expect(p.traversed).toEqual([from + 1, from + 2, from + 3]);
    expect(p.landIndex).toBe(from + 3);
    expect(p.from).toBe(from);
  });

  it("从成都沿最左列经剑阁、街亭回到凉州，下一步向东到咸阳", () => {
    const p = board.computePath(idx("成都"), 4, -1);
    expect(p.traversed.map((i) => board.at(i).name)).toEqual(["剑阁", "街亭", "凉州", "咸阳"]);
    expect(p.landIndex).toBe(idx("咸阳"));
  });

  it("经过都城触发 passedCapital,落点为都城则不触发驻跸", () => {
    const from = idx("长安");
    const cap = from + 3;
    const p1 = board.computePath(from, 5, cap);
    expect(p1.passedCapital).toBe(true);
    const p2 = board.computePath(from, 3, cap);
    expect(p2.passedCapital).toBe(true);
    expect(p2.landIndex).toBe(p2.capitalIndex);
  });

  it("驿道恒直线(#928/ADR-0044):行走序列只含城心,短长边一视同仁", () => {
    // 双城合成板:任意边长的行走序列都只装落位中心,无避城弧线途经点
    const tile = (i: number, x: number): TileDef => ({
      index: i,
      name: i === 0 ? "甲" : "乙",
      position: { x, y: 0 },
      propertyId: `p${i}`,
    });
    const short = createBoard([tile(0, 0), tile(1, 200)]);
    const long = createBoard([tile(0, 0), tile(1, 400)]);
    for (const b of [short, long]) {
      const p = b.computePath(0, 1, -1);
      expect(p.waypoints).toEqual([b.positionOf(1)]);
    }
    // 在役环游图同样恒直线:整条路径只含 tile 中心(环游图全边 ≥320,旧弧线时代全弯);
    // 期望锚取 tiles 数组序后继(独立于引擎 next/normalize 推进,防半同义反复)
    const huiji = idx("会稽");
    const p = board.computePath(huiji, 1, -1);
    expect(p.waypoints).toEqual([board.tiles[huiji + 1].position]);
  });
});

describe("tileIndexOfProperty(propertyId 反查单源)", () => {
  it("命中返回格 index(关中图任一城往返)", () => {
    const from = idx("长安");
    const pid = board.tiles[from].propertyId;
    expect(tileIndexOfProperty(board, pid)).toBe(from);
  });

  it("缺城响亮炸(零兜底回归锁:五消费面统一契约,「静默回退 id 冒充城名」旧病不复活)", () => {
    expect(() => tileIndexOfProperty(board, "不存在的城")).toThrow(/不在棋盘/);
  });
});

describe("距离谓词(#1386:默认「距离」=双向最短,单向必写「前方距离」)", () => {
  const from = idx("凉州");

  it("自己格距离为 0(拷问 Q3:玩家所落格=距离 0)", () => {
    expect(board.distance(from, from)).toBe(0);
    expect(board.forwardDistance(from, from)).toBe(0);
  });

  it("相邻格距离为 1", () => {
    expect(board.distance(from, from + 1)).toBe(1);
    expect(board.forwardDistance(from, from + 1)).toBe(1);
  });

  it("从凉州到剑阁按反向两格算距离，向前走则要绕过大半圈", () => {
    expect(board.forwardDistance(from, idx("剑阁"))).toBe(22);
    expect(board.distance(from, idx("剑阁"))).toBe(2);
  });

  it("咸阳在长安正上方，沿环道相距九步", () => {
    expect(board.distance(idx("咸阳"), idx("长安"))).toBe(9);
  });

  it("从凉州到襄阳两侧等长，距离为半环", () => {
    expect(board.distance(from, idx("襄阳"))).toBe(12);
  });

  it("反向格正向数要跨尾:前方距离=正向步数(火烧连营溅射语义)", () => {
    const last = board.count - 1;
    expect(board.forwardDistance(last, 0)).toBe(1);
    expect(board.distance(from - 2, from)).toBe(2); // 负差跨环同样归一
  });
});
