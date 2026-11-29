// 核对锦囊陈列数据、珍宝画心文件和技能书实例约束。
import { describe, it, expect } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { JINNANG_CARDS } from "@dafung/core/engine/jinnang";
import { makeSkillBook, TREASURES } from "@dafung/core/engine/treasures";
import { treasureArtOf } from "@app/components/card/treasure-art";
import {
  jinnangAliasSplit,
  JINNANG_FAMILY,
  JINNANG_TARGET_LABEL,
} from "@app/components/card/jinnang-face-data";

describe("jinnangAliasSplit(笺脚别称剥离)", () => {
  it("常规牌的四字计名别称切分后可无损还原原文", () => {
    for (const def of JINNANG_CARDS) {
      const { alias, body } = jinnangAliasSplit(def.text);
      if (def.targetDomain === "reaction") continue; // 反应牌照票面无别称前缀(#281)
      expect(alias).not.toBeNull();
      expect(alias!.length).toBe(4); // 冒号前是四字计名别称(牌面用语规范)
      expect(body.length).toBeGreaterThan(0);
      expect(`${alias}:${body}`).toBe(def.text); // 无损:alias + 冒号 + body = 原文
      expect(body.includes(":")).toBe(false); // 按第一个冒号切,正文不再含冒号
    }
  });

  it("已知牌抽检:连环计=「二虎竞食」、求贤令=「张榜求贤」,正文自冒号后起", () => {
    const lianhuan = JINNANG_CARDS.find((c) => c.id === "连环计")!;
    expect(jinnangAliasSplit(lianhuan.text)).toEqual({
      alias: "二虎竞食",
      body: "指定两名其他诸侯拼点,胜者得 300 两,败者向你赔 400 两;平局则此计作废。",
    });
    const qiuxian = JINNANG_CARDS.find((c) => c.id === "求贤令")!;
    expect(jinnangAliasSplit(qiuxian.text).alias).toBe("张榜求贤");
  });

  it("无冒号:alias=null,body=全文", () => {
    expect(jinnangAliasSplit("至你的下回合开始")).toEqual({
      alias: null,
      body: "至你的下回合开始",
    });
  });
});

describe("JINNANG_FAMILY(五标签映射:一标签一族)", () => {
  it("谋/攻/守/援/即时 五标签齐全,章字与族色对应", () => {
    expect(new Set(Object.keys(JINNANG_FAMILY))).toEqual(new Set(["谋", "攻", "守", "援", "即时"]));
    expect(JINNANG_FAMILY["谋"]).toEqual({
      token: "--color-seal-qing",
      label: "谋",
      faceClass: "f-mou",
    });
    expect(JINNANG_FAMILY["攻"]).toEqual({
      token: "--color-danger",
      label: "攻",
      faceClass: "f-gong",
    });
    expect(JINNANG_FAMILY["守"]).toEqual({
      token: "--color-road-side",
      label: "守",
      faceClass: "f-shou",
    });
    expect(JINNANG_FAMILY["援"]).toEqual({
      token: "--color-money",
      label: "援",
      faceClass: "f-yuan",
    });
    // 即时族(#281 正式):靛青(--color-jishi),章字=即时
    expect(JINNANG_FAMILY["即时"]).toEqual({
      token: "--color-jishi",
      label: "即时",
      faceClass: "f-shi",
    });
  });

  it("族 token 全部存在于 tokens.css(与配色单源核对,防漂移)", () => {
    const tokens = readFileSync(
      new URL("../apps/client/src/app/styles/tokens.css", import.meta.url),
      "utf8",
    );
    for (const fam of Object.values(JINNANG_FAMILY)) {
      expect(tokens.includes(`\n  ${fam.token}: `)).toBe(true);
    }
  });

  it("每张真实牌的每个标签都有族映射(牌面族色=tags[0] 也不会落空)", () => {
    for (const def of JINNANG_CARDS) {
      for (const t of def.tags) expect(JINNANG_FAMILY[t]).toBeDefined();
    }
  });
});

describe("JINNANG_TARGET_LABEL(目标域中文)", () => {
  it("六域齐全,文案与牌面用语规范一致", () => {
    expect(JINNANG_TARGET_LABEL).toEqual({
      self: "自身",
      one: "指定一名其他诸侯",
      "two-others": "指定两名其他诸侯",
      "all-others": "其余所有诸侯",
      "one-city": "指定任意一座城",
      reaction: "反应窗打出",
    });
  });

  it("每张真实牌的 targetDomain 都有中文", () => {
    for (const def of JINNANG_CARDS) {
      expect(JINNANG_TARGET_LABEL[def.targetDomain].length).toBeGreaterThan(0);
    }
  });
});

describe("牌面 ↔ CSS 镜像钉(格式鲁棒:规则体匹配,不看排版)", () => {
  const css = () =>
    readFileSync(
      new URL("../apps/client/src/app/components/card/jinnang-card.css", import.meta.url),
      "utf8",
    );

  it("FAM 族色镜像:JINNANG_FAMILY.faceClass ↔ CSS .f-* 的 --fam token 一一对应", () => {
    // 组件不再自备第二份映射(face-data 单源),这里把「数据类名 → CSS token」钉死
    for (const fam of Object.values(JINNANG_FAMILY)) {
      const rule = css().match(new RegExp(`\\.${fam.faceClass}\\s*\\{[^}]*\\}`, "s"));
      expect(rule, `.${fam.faceClass} 规则块缺失`).not.toBeNull();
      expect(rule![0]).toMatch(new RegExp(`--fam:\\s*var\\(${fam.token}\\)`));
    }
  });
});

describe("treasureArtOf(珍宝画心)", () => {
  it("全部 16 项目录都有可呈现的画心文件", () => {
    expect(TREASURES).toHaveLength(16);
    for (const t of TREASURES) {
      const { image } = treasureArtOf(t);
      expect(image, t.id).toStartWith("/assets/treasures/");
      expect(existsSync(new URL(`../apps/client/public${image}`, import.meta.url)), t.id).toBe(
        true,
      );
    }
  });

  it("同一装订册承载不同技名", () => {
    const jixing = treasureArtOf(makeSkillBook("jixing"));
    expect(jixing.bookTitle).toBe("疾行");
    expect(existsSync(new URL(`../apps/client/public${jixing.image}`, import.meta.url))).toBe(true);

    const longTitle = treasureArtOf(makeSkillBook("taoguangyanghui"));
    expect(longTitle.bookTitle).toBe("韬光养晦");
    expect(longTitle.image).toBe(jixing.image);
  });

  it("技能书实例缺少 kind 时抛错", () => {
    expect(() => treasureArtOf({ id: "skillbook-jixing", skillId: "jixing" })).toThrow(/kind/);
  });

  it("技能书实例缺少 skillId 时抛错", () => {
    expect(() => treasureArtOf({ id: "skillbook-jixing", kind: "book" })).toThrow(/skillId/);
  });

  it("技能书拒绝与实例 id 不符或不存在的技能", () => {
    expect(() => treasureArtOf({ ...makeSkillBook("jixing"), id: "skillbook-yuzi" })).toThrow(
      "jixing",
    );
    expect(() =>
      treasureArtOf({ id: "skillbook-unknown", kind: "book", skillId: "unknown" }),
    ).toThrow("unknown");
  });

  it("实例 id(「目录 id-序号」)与裸目录 id 都能查到;目录外 id 抛错(零兜底)", () => {
    expect(treasureArtOf({ id: "seal" }).image).toBe("/assets/treasures/treasure-seal.webp");
    expect(treasureArtOf({ id: "seal-3" })).toEqual(treasureArtOf({ id: "seal" }));
    expect(() => treasureArtOf({ id: "seal-invalid" })).toThrow(/TREASURES/);
  });
});
