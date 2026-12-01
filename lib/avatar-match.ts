// 球员卡面头像：感知哈希（dHash）匹配与历史回填。服务端 api 与每小时定时任务共用。
import { inArray, isNotNull } from 'drizzle-orm';
import { avatars, games } from '../db/schema.js';

// 客户端裁切并计算 dHash（64 位十六进制 = 256bit），服务端只比较哈希、不做图像处理
export const AVATAR_MATCH_THRESHOLD = 45; // 256bit 中允许的差异位数（严格，宁缺毋滥，认不出的进待标注）
const POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
export const hammingHex = (a: string, b: string): number => {
  if (a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    const x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    d += POPCOUNT[x & 15];
  }
  return d;
};
export const AVATAR_MATCH_MARGIN = 12; // 最佳必须领先次佳（不同卡面）12 位，否则视为歧义，交人工确认
export const AVATAR_SUGGEST_THRESHOLD = 60; // 60 位以内仍给「疑似 XX」建议，管理员一键确认
export const validPhash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
export type AvatarMatch = { cardName: string | null; suggestion: string | null; distance: number; second: number; confident: boolean; hash: string };
// 同一张脸在不同截图里会因裁切框位移/缩放差几个像素，而 dHash 对位移极敏感（偏 2px 距离就从 31 跳到 58）。
// 前端因此给出多个候选指纹（不同偏移×尺度），这里取距离最小的候选；且「最佳必须领先次佳」才敢自动挂名，
// 否则只给建议、进待标注由管理员点一次确认——宁可少认，也不给比赛记录挂错卡面。
export function matchAvatarDetailed(library: { cardName: string; phash: string }[], hashes: unknown[]): AvatarMatch {
  const pool = (Array.isArray(hashes) ? hashes : []).filter(validPhash).slice(0, 48);
  const candidates: { cardName: string; d: number; hash: string }[] = [];
  for (const hash of pool) {
    const perCard = new Map<string, number>();
    for (const entry of library) {
      const d = hammingHex(hash, entry.phash);
      const prev = perCard.get(entry.cardName);
      if (prev === undefined || d < prev) perCard.set(entry.cardName, d);
    }
    for (const [cardName, d] of perCard) candidates.push({ cardName, d, hash });
  }
  if (!candidates.length) return { cardName: null, suggestion: null, distance: 999, second: 999, confident: false, hash: pool[0] ?? '' };
  candidates.sort((a, b) => a.d - b.d);
  const best = candidates[0];
  const rival = candidates.find(c => c.cardName !== best.cardName);
  const second = rival ? rival.d : 999;
  const confident = best.d <= AVATAR_MATCH_THRESHOLD && second - best.d >= AVATAR_MATCH_MARGIN;
  return {
    cardName: confident ? best.cardName : null,
    suggestion: best.d <= AVATAR_SUGGEST_THRESHOLD ? best.cardName : null,
    distance: best.d, second, confident, hash: best.hash,
  };
}
export const matchAvatar = (library: { cardName: string; phash: string }[], phash: string): string | null => matchAvatarDetailed(library, [phash]).cardName;

export type BackfillResult = { updated: number; librarySize: number; poolSize: number };
// 用当前图库重算所有已存指纹的历史记录：补标注新卡面后自动补齐旧场次；定时任务与手动触发共用
export async function backfillCards(db: any): Promise<BackfillResult> {
  try {
    const library = await db.select({ cardName: avatars.cardName, phash: avatars.phash }).from(avatars);
    if (!library.length) return { updated: 0, librarySize: 0, poolSize: 0 };
    const rows = await db.select({ id: games.id, cardPhash: games.cardPhash, card: games.card }).from(games).where(isNotNull(games.cardPhash));
    const byCard = new Map<string, number[]>();
    for (const row of rows) {
      const best = matchAvatar(library, String(row.cardPhash));
      if (!best || best === row.card) continue;
      if (!byCard.has(best)) byCard.set(best, []);
      byCard.get(best)!.push(Number(row.id));
    }
    let updated = 0;
    for (const [cardName, ids] of byCard) {
      for (let i = 0; i < ids.length; i += 400) {
        const chunk = ids.slice(i, i + 400);
        await db.update(games).set({ card: cardName }).where(inArray(games.id, chunk));
        updated += chunk.length;
      }
    }
    return { updated, librarySize: library.length, poolSize: rows.length };
  } catch { return { updated: 0, librarySize: 0, poolSize: 0 }; }
}
