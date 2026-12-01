// 球员卡面头像：感知哈希（dHash）匹配与历史回填。服务端 api 与每小时定时任务共用。
import { eq, inArray, isNotNull } from 'drizzle-orm';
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

// 待标注自动确认：判据不是「距离够近」一条，而是「够近」或「够决断」二者其一。
// dHash 对裁切位移/缩放极敏感（同一张脸偏 2px，距离就从 31 跳到 58），所以同一球员的不同截图
// 落在 46~70 很常见；此时只要最像的卡面大幅领先第二名，照样能放心确认。
// 领先幅度不够的（塔图姆/碎骨机/艾萨克这类撞脸组）留在待标注，交人工点一次。
export const AUTO_CONFIRM_NEAR = 45;        // 近距离：与识别阈值一致
export const AUTO_CONFIRM_NEAR_MARGIN = 12;
export const AUTO_CONFIRM_FAR = 70;         // 远距离：必须领先够多才认
export const AUTO_CONFIRM_FAR_MARGIN = 25;
export const isDecisive = (distance: number, margin: number) =>
  (distance <= AUTO_CONFIRM_NEAR && margin >= AUTO_CONFIRM_NEAR_MARGIN) ||
  (distance <= AUTO_CONFIRM_FAR && margin >= AUTO_CONFIRM_FAR_MARGIN);
export type AutoConfirmResult = { confirmed: number; names: string[]; pendingLeft: number; rescored: number };
// 并发读取待标注（每条都要取一次 blob 元数据+小图）：串行读上百条会把标注接口拖到十几秒，
// 分批并发把网络往返叠起来，CPU 部分（哈希比对）随后同步完成。
async function fetchPendings(store: any, blobs: { key: string }[], concurrency = 16) {
  const out: { key: string; metadata: any; data: unknown }[] = [];
  for (let i = 0; i < blobs.length; i += concurrency) {
    const chunk = await Promise.all(blobs.slice(i, i + concurrency).map(async blob => {
      const item = await store.getWithMetadata(blob.key).catch(() => null);
      return { key: blob.key, metadata: (item as any)?.metadata ?? {}, data: (item as any)?.data };
    }));
    out.push(...chunk);
  }
  return out;
}
export async function autoConfirmPending(db: any, store: any): Promise<AutoConfirmResult> {
  try {
    const library = await db.select({ cardName: avatars.cardName, phash: avatars.phash }).from(avatars);
    const { blobs } = await store.list({ prefix: 'avatar-pending:' });
    if (!library.length) return { confirmed: 0, names: [], pendingLeft: blobs.length, rescored: 0 };
    const loaded = await fetchPendings(store, blobs);
    let confirmed = 0, rescored = 0;
    const names: string[] = [];
    const rescoreQueue: { key: string; data: unknown; metadata: any }[] = [];
    for (const { key, metadata, data } of loaded) {
      const phash = typeof metadata.phash === 'string' && validPhash(metadata.phash)
        ? metadata.phash
        : key.slice('avatar-pending:'.length);
      if (!validPhash(phash)) continue;
      // 关键：必须用「当前图库」重算。待标注里存的 suggest/distance 是入库当天的结论，
      // 管理员之后每标一个新卡面，老待标注的真实距离就变了；读旧值会永远认不出来，
      // 于是同一张脸被反复推回来要求重新标注。
      const perCard = new Map<string, number>();
      for (const entry of library) {
        const d = hammingHex(phash, entry.phash);
        const prev = perCard.get(entry.cardName);
        if (prev === undefined || d < prev) perCard.set(entry.cardName, d);
      }
      const ranked = [...perCard].sort((a, b) => a[1] - b[1]);
      if (!ranked.length) continue;
      const [bestName, distance] = ranked[0];
      const rival = ranked.find(r => r[0] !== bestName);
      const margin = rival ? rival[1] - distance : 999;
      if (!isDecisive(distance, margin)) {
        // 没到确认线：把最新结论写回元数据，界面上的「疑似卡面」才是当前图库的真实判断
        const nextSuggest = distance <= AVATAR_SUGGEST_THRESHOLD ? bestName : '';
        if (typeof data === 'string'
          && (nextSuggest !== String(metadata.suggest ?? '') || Number(metadata.distance) !== distance)) {
          rescoreQueue.push({ key, data, metadata: { ...metadata, phash, suggest: nextSuggest, distance } });
        }
        continue;
      }
      // 幂等：同一指纹已在图库就只改名/补图，不重复建行
      const dup = await db.select().from(avatars).where(eq(avatars.phash, phash)).catch(() => []);
      let blobKey = dup[0]?.blobKey ?? null;
      if (!blobKey && typeof data === 'string' && data.length <= 40000 && /^data:image\//.test(data)) {
        blobKey = 'avatar-lib:' + phash.slice(0, 24) + ':' + Date.now();
        await store.set(blobKey, data).catch(() => { blobKey = null; });
      }
      if (dup.length) await db.update(avatars).set({ cardName: bestName, blobKey }).where(eq(avatars.id, dup[0].id));
      else await db.insert(avatars).values({ cardName: bestName, phash, blobKey });
      await store.delete(key).catch(() => null);
      confirmed++;
      if (!names.includes(bestName)) names.push(bestName);
    }
    // 元数据回写分批并发；失败不影响确认结果
    for (let i = 0; i < rescoreQueue.length; i += 16) {
      await Promise.all(rescoreQueue.slice(i, i + 16).map(r =>
        store.set(r.key, r.data, { metadata: r.metadata }).then(() => { rescored++; }).catch(() => null)));
    }
    const rest = await store.list({ prefix: 'avatar-pending:' }).catch(() => ({ blobs: [] }));
    return { confirmed, names, pendingLeft: rest.blobs.length, rescored };
  } catch { return { confirmed: 0, names: [], pendingLeft: -1, rescored: 0 }; }
}
