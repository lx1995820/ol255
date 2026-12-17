/**
 * names 保留颁奖时的原名，creditedNames 按同一顺序记录当前归属。
 * @param {string} month
 * @param {{ title: string, names: string[], creditedNames?: string[] }} award
 * @returns {string[]}
 */
export function creditedNames(month, award) {
  const { names, creditedNames: credits } = award;
  const aligned = Array.isArray(credits) && credits.length === names.length;
  return names.map((original, i) => {
    const current = aligned ? credits[i] : undefined;
    if (typeof current === 'string' && current.trim()) return current.trim();
    // 兼容尚未存储归属的旧归档，仅限这期已核实的盖帽王。
    if (month === '2026-09' && award.title === '盖帽王' && original === '王建国（国一班巴）') return '王建国';
    return original.trim();
  });
}

// 同一奖项合并后只记一次，保留全部归档原名供展示和搜索。
export function awardWinners(month, award) {
  const winners = new Map();
  creditedNames(month, award).forEach((name, i) => {
    if (!winners.has(name)) winners.set(name, new Set());
    if (award.names[i] !== name) winners.get(name).add(award.names[i]);
  });
  return winners;
}
