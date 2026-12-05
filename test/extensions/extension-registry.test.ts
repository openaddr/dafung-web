// 扩展注册面单测(#378,ADR-0022):注册进既有注册面(SKILLS/EFFECTS)的提交/冲突/
// 引用校验/精确卸载。零兜底口径的镜像:任一冲突当场炸。每个用例自清理(卸载),
// 不向同进程其他测试文件泄漏全局注册态。
import { describe, it, expect, expectTypeOf, afterEach } from "bun:test";
import { SKILLS, type SkillDef } from "@dafung/core/engine/skills";
import { EFFECTS } from "@dafung/core/engine/effects";
import {
  registerExtensionAuthorityModule,
  unregisterExtensionPackage,
  registeredExtensionPackages,
} from "@dafung/core/engine/extension-registry";
import type { ExtensionAuthorityModule } from "@dafung/core/engine/extension-contract";

/** 最小合法贡献工厂:唯一 id 的技能(挂内置 gainCash 效果) + 唯一 id 的效果。 */
function makeModule(overrides?: Partial<ExtensionAuthorityModule>): ExtensionAuthorityModule {
  const seq = Math.random().toString(36).slice(2, 8);
  return {
    manifest: {
      id: `test-pkg-${seq}`,
      name: `测试包 ${seq}`,
      version: "0.0.1",
      entry: "index.js",
    },
    skills: [
      {
        id: `test-skill-${seq}`,
        name: "测试技",
        desc: "单测用技效",
        when: "DieRolled",
        stage: "during",
        effect: "gainCash", // 复用内置效果(引用合法:内置表命中即可,不必包自带)
      },
    ],
    effects: {
      [`test-effect-${seq}`]: () => true,
    },
    ...overrides,
  };
}

const loadedIds: string[] = [];
function track(mod: ExtensionAuthorityModule): void {
  registerExtensionAuthorityModule(mod);
  loadedIds.push(mod.manifest.id);
}

afterEach(() => {
  while (loadedIds.length > 0) unregisterExtensionPackage(loadedIds.pop()!);
});

describe("扩展注册面(#378)", () => {
  it("合法贡献注册进既有注册面:技表/效果表/台账可见,卸载精确还原", () => {
    const skillsBefore = SKILLS.length;
    const mod = makeModule();
    track(mod);
    expect(SKILLS.map((s) => s.id)).toContain(mod.skills![0]!.id);
    expect(SKILLS.length).toBe(skillsBefore + 1);
    const effectId = Object.keys(mod.effects!)[0]!;
    expect(EFFECTS[effectId]).toBe(mod.effects![effectId]);
    expect(registeredExtensionPackages().map((m) => m.id)).toContain(mod.manifest.id);
    // 卸载(afterEach 也会走,这里显式断言还原语义)
    unregisterExtensionPackage(mod.manifest.id);
    loadedIds.pop();
    expect(SKILLS.length).toBe(skillsBefore);
    expect(EFFECTS[effectId]).toBeUndefined();
    expect(registeredExtensionPackages().map((m) => m.id)).not.toContain(mod.manifest.id);
  });

  it("包 id 重复装载 → 炸", () => {
    const mod = makeModule();
    track(mod);
    expect(() =>
      registerExtensionAuthorityModule({ ...makeModule(), manifest: mod.manifest }),
    ).toThrow(/重复装载/);
  });

  it("效果 id 与内置效果注册表冲突 → 炸", () => {
    const mod = makeModule({ effects: { gainCash: () => true } });
    expect(() => registerExtensionAuthorityModule(mod)).toThrow(/与效果注册表冲突/);
  });

  it("与已装包的效果 id 冲突 → 炸(已装贡献并入注册面,同表校验)", () => {
    const first = makeModule();
    track(first);
    const effectId = Object.keys(first.effects!)[0]!;
    expect(() =>
      registerExtensionAuthorityModule(makeModule({ effects: { [effectId]: () => true } })),
    ).toThrow(new RegExp(`效果 id「${effectId}」与效果注册表冲突`));
  });

  it("技能挂未登记时机 / 引用不可解析效果 → 炸(装载期提前暴露派发期数据 bug)", () => {
    const badMoment: SkillDef = {
      id: "s1",
      name: "技",
      desc: "技效",
      when: "NoSuchMoment" as never,
      stage: "during",
      effect: "gainCash",
    };
    expect(() => registerExtensionAuthorityModule(makeModule({ skills: [badMoment] }))).toThrow(
      /未登记时机/,
    );
    const badEffect: SkillDef = {
      id: "s2",
      name: "技",
      desc: "技效",
      when: "DieRolled",
      stage: "during",
      effect: "no-such-effect",
    };
    expect(() => registerExtensionAuthorityModule(makeModule({ skills: [badEffect] }))).toThrow(
      /不可解析效果/,
    );
  });

  it("扩展效果同步返回布尔，引用原生待决效果须沿用其时机", () => {
    type ExtensionEffect = NonNullable<ExtensionAuthorityModule["effects"]>[string];
    expectTypeOf<ReturnType<ExtensionEffect>>().toEqualTypeOf<boolean>();
    const skill: SkillDef = {
      id: "test-choice-moment",
      name: "测试技",
      desc: "测试引用行殇效果",
      when: "CashGained",
      stage: "during",
      effect: "xingshangOffer",
    };
    expect(() => track(makeModule({ skills: [skill] }))).toThrow(/xingshangOffer.*TurnSkipImposed/);

    track(makeModule({ skills: [{ ...skill, when: "TurnSkipImposed" }] }));
  });

  it("技缺描述 / 主动技缺描述 → 炸(#604:浮字/卡面数据依赖,装载点提前暴露)", () => {
    expect(() =>
      registerExtensionAuthorityModule(
        makeModule({
          skills: [
            {
              id: "s3",
              name: "技",
              desc: "",
              when: "DieRolled",
              stage: "during",
              effect: "gainCash",
            },
          ],
        }),
      ),
    ).toThrow(/缺技效描述/);
    expect(() =>
      registerExtensionAuthorityModule(
        makeModule({
          skills: [
            {
              id: "a1",
              name: "主动",
              cooldown: 1,
              desc: "",
              target: "none" as const,
              kind: "warDrum" as const,
            },
          ],
        }),
      ),
    ).toThrow(/缺技效描述/);
  });

  it("技能 id 与内置表冲突 / 与已装包冲突 → 炸(注册面全局唯一)", () => {
    expect(() =>
      registerExtensionAuthorityModule(
        makeModule({
          skills: [
            {
              id: "jixing",
              name: "撞疾行",
              desc: "技效",
              when: "DieRolled",
              stage: "during",
              effect: "gainCash",
            },
          ],
        }),
      ),
    ).toThrow(/与技能表冲突/);
    const first = makeModule();
    track(first);
    const skillId = first.skills![0]!.id;
    expect(() =>
      registerExtensionAuthorityModule(
        makeModule({
          skills: [
            {
              id: skillId,
              name: "撞技",
              desc: "技效",
              when: "DieRolled",
              stage: "during",
              effect: "gainCash",
            },
          ],
        }),
      ),
    ).toThrow(new RegExp(`技能 id「${skillId}」与技能表冲突`));
  });

  it("卸载未装载的包 → 炸", () => {
    expect(() => unregisterExtensionPackage("never-loaded")).toThrow(/未装载/);
  });
});
