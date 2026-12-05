import type { ExtensionAuthorityContribution } from "../../../src/engine/extension-contract";

// 「破阵」直接登记入全场技能池，沿用擂鼓的行军结算。
const contribution: ExtensionAuthorityContribution = {
  skills: [
    {
      id: "taishici-pozhen",
      name: "破阵",
      cooldown: 3,
      desc: "擂鼓突阵:本回合你的下一次掷骰步数 +1(签面不变)。",
      target: "none",
      kind: "warDrum",
      params: { bonus: 1 },
    },
  ],
};

export default contribution;
