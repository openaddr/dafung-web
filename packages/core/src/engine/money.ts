// 货币格式化(#299 重标定):唯一单位「两」。内部 cash 即两,无换算层;
// 显示 = 裸数 + 「两」后缀(如 30000 → "30000 两";#745:千分位 grouping 退役,
// 弹层族与常驻层裸数口径归一,本作数值域 ≤6 位裸读无损);0 显「0 两」;
// 负数 = 调用方符号 bug,契约违例直接抛(2026-10-17 收紧,#566「差 0 两」的旧钳位退役——
// 静默钳零曾把符号算反掩盖成「金额显示 0」)。
export function formatMoney(cash: number): string {
  if (cash < 0) throw new Error(`formatMoney 收到负数 ${cash}:符号 bug,契约违例当场炸出`);
  if (cash === 0) return "0 两";
  return `${cash} 两`;
}

/** 按整数份数折算银两，未取整的份额也用于分池调差。先乘后除保留半两，乘积可能溢出时先除。 */
export function moneyShare(amount: number, part: number, total: number): number {
  if (part === total) return amount;
  return amount < Number.MAX_VALUE / part ? (amount * part) / total : (amount / total) * part;
}

export function roundedMoneyPercent(amount: number, percent: number): number {
  return Math.round(moneyShare(amount, percent, 100));
}

/** 现金净变动保留方向，收支相抵时标明持平。 */
export function formatCashChange(amount: number): string {
  return (amount < 0 ? "−" : amount === 0 ? "±" : "+") + formatMoney(Math.abs(amount));
}

/** 收入入账后须保有有限的现金余额。 */
export function cashAfterGain(cash: number, amount: number, description: string): number {
  const balance = cash + amount;
  if (!Number.isFinite(balance)) {
    throw new Error(`${description}入账后的余额须为有限数（已有 ${cash} 两，本次 ${amount} 两）`);
  }
  return balance;
}
