import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { getDb } from '../db/index.js';
import { games, monthlyHonors, nickAliases, playerComments, playerRatings, tournaments } from '../db/schema.js';
import { creditedNames } from './award-names.js';

// 仅游戏 ID 映射忽略大小写和装饰字符，比赛与荣誉始终按完整昵称匹配。
export const aliasNorm = (v: string) => v.normalize('NFKC').toLowerCase().replace(/[\s丿丶丨㇏亻彳·\-_]+/g, '');

export class MergeError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function readName(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 80 || /[\u0000-\u001f]/.test(raw)) {
    throw new MergeError('昵称应为 1–80 字，不能包含换行或制表符。');
  }
  return raw.trim();
}

function mergeOptions(body: Record<string, unknown>) {
  const { scope = 'all', remember = false, confirm = false } = body;
  if (scope !== 'all' && scope !== 'games' && scope !== 'tournaments') throw new MergeError('请选择合并范围。');
  if (typeof confirm !== 'boolean' || typeof remember !== 'boolean' || (remember && scope !== 'all')) {
    throw new MergeError('仅合并全部历史时可设置旧昵称映射。');
  }
  if (!Array.isArray(body.names) || !body.names.length || body.names.length > 30) {
    throw new MergeError('请选择 1–30 个旧昵称。');
  }
  const to = readName(body.to);
  const names = [...new Set(body.names.map(readName))].filter(n => n !== to);
  if (!names.length) throw new MergeError('旧昵称和保留昵称相同，无需合并。');
  return { names, to, scope, remember, confirm };
}

type Award = { title: string; names: string[]; creditedNames?: string[] };
type Cup = typeof tournaments.$inferSelect;
type Alias = Pick<typeof nickAliases.$inferSelect, 'id' | 'alias' | 'nickname'>;
const changed = () => new MergeError('相关数据已变化，请重新预览后再确认。', 409);

function planAliases(rows: Alias[], names: string[], to: string, remember: boolean, conflicts: string[]) {
  const sources = new Set(names);
  const key = aliasNorm(to);
  const add = new Map<string, string>();
  const equivalent: string[] = [];
  const remove: Alias[] = [], retarget: Alias[] = [];
  if (remember) {
    for (const name of names) {
      const from = aliasNorm(name);
      if (!from || !key || /[、,，;；]/.test(name)) {
        conflicts.push(`「${name}」无法登记为游戏 ID，请取消勾选旧昵称映射。`);
      } else if (from === key) equivalent.push(name);
      else if (!add.has(from)) add.set(from, name);
    }
  }
  // 不能把其他人的 ID 转过来。反向映射只允许在选中的这组人内部解除。
  const touched = new Set([key, ...add.keys()]);
  for (const row of rows) {
    if (sources.has(row.nickname)) touched.add(aliasNorm(row.alias));
  }
  for (const row of rows) {
    const id = aliasNorm(row.alias);
    if (touched.has(id)) {
      if (row.nickname !== to && !sources.has(row.nickname)) {
        conflicts.push(`游戏 ID「${row.alias}」已指向「${row.nickname}」，请先核对选手 ID 映射。`);
        continue;
      }
      add.delete(id);
    }
    if (id === key && sources.has(row.nickname)) remove.push(row);
    else if (sources.has(row.nickname)) retarget.push(row);
  }
  return { remove, retarget, insert: [...add.values()].map(alias => ({ alias, nickname: to })), equivalent };
}

export async function mergeNames(db: ReturnType<typeof getDb>, body: Record<string, unknown>) {
  const { names, to, scope, remember, confirm } = mergeOptions(body);
  const selected = [to, ...names];
  const stats = new Map(names.map(name => [name, {
    name, games: 0, tournamentRecords: 0, podium: 0, mvp: 0, honors: 0, ratings: 0, comments: 0, aliases: 0,
  }]));
  const conflicts: string[] = [];
  const nickname = (name: string) => stats.has(name) ? to : name;

  // 预览和确认共用同一套计划。确认时重新读取并比对，只有整个计划一致才在本事务内写入。
  return db.transaction(async tx => {
    const regular = scope === 'tournaments' ? [] : await tx.select({
      id: games.id, date: games.date, roundNumber: games.roundNumber, nickname: games.nickname,
    }).from(games).where(inArray(games.nickname, selected)).orderBy(games.id);
    const rounds = new Map<string, string[]>();
    let unnumbered = 0;
    for (const row of regular) {
      const source = stats.get(row.nickname);
      if (source) source.games++;
      if (row.roundNumber == null) {
        if (source) unnumbered++;
        continue;
      }
      const round = `${row.date} 第 ${row.roundNumber} 场`;
      const group = rounds.get(round) ?? [];
      group.push(row.nickname);
      rounds.set(round, group);
    }
    for (const [round, group] of rounds) {
      if (group.length > 1) conflicts.push(`常规赛 ${round} 同场出现了${group.join('、')}。`);
    }

    const cups = scope === 'games' ? [] : await tx.select().from(tournaments).orderBy(tournaments.id);
    const updates: Cup[] = [];
    const affected = [];
    for (const cup of cups) {
      const hits = cup.records.filter(row => stats.has(row.nickname));
      const roster = cup.podium.flat().filter(name => stats.has(name));
      const mvp = stats.get(cup.mvp);
      if (!hits.length && !roster.length && !mvp) continue;
      for (const row of hits) stats.get(row.nickname)!.tournamentRecords++;
      for (const name of roster) stats.get(name)!.podium++;
      if (mvp) mvp.mvp++;
      const byRound = new Map<number, string[]>();
      for (const row of cup.records) {
        if (nickname(row.nickname) !== to) continue;
        const group = byRound.get(row.roundNumber) ?? [];
        group.push(row.nickname);
        byRound.set(row.roundNumber, group);
      }
      for (const [number, group] of byRound) {
        if (group.length > 1) conflicts.push(`「${cup.name}」第 ${number} 场同时出现了${group.join('、')}。`);
      }
      const places = cup.podium.flatMap((team, i) => team.filter(n => nickname(n) === to)
        .map(n => `${['冠军', '亚军', '季军', '殿军'][i]}「${n}」`));
      if (places.length > 1) conflicts.push(`「${cup.name}」名次名单重复，${places.join('、')}。`);
      affected.push({ id: cup.id, name: cup.name, date: cup.date, records: hits.length, podium: roster.length, mvp: mvp ? 1 : 0 });
      updates.push(cup);
    }

    // 只变更归属。原始名单、奖项、数值和参赛场数固定，连续合并也可追溯颁奖时的名字。
    const archives = scope === 'tournaments' ? [] : await tx.select().from(monthlyHonors).orderBy(monthlyHonors.month);
    const awardUpdates: { month: string; awards: Award[] }[] = [];
    const honors: string[] = [];
    for (const archive of archives) {
      const start = honors.length;
      const awards = (archive.awards as Award[]).map(award => {
        const credits = creditedNames(archive.month, award);
        if (!credits.some(name => stats.has(name))) return award;
        for (const name of credits) {
          const source = stats.get(name);
          if (source) source.honors++;
        }
        honors.push(`${archive.month} · ${award.title}`);
        return { ...award, creditedNames: credits.map(nickname) };
      });
      if (honors.length > start) awardUpdates.push({ month: archive.month, awards });
    }

    // 评分、留言和游戏 ID 属于球员本身，只在全范围合并时迁移。
    const ratings = scope !== 'all' ? [] : await tx.select({
      id: playerRatings.id, nickname: playerRatings.nickname, device: playerRatings.deviceHash,
      month: playerRatings.month, updated: playerRatings.updatedAt,
    }).from(playerRatings).where(inArray(playerRatings.nickname, selected))
      .orderBy(desc(playerRatings.updatedAt), desc(playerRatings.id));
    const ratingKey = (row: typeof ratings[number]) => row.month + '|' + row.device;
    const kept = new Set(ratings.filter(r => r.nickname === to).map(ratingKey));
    const ratingDrops: number[] = [];
    for (const row of ratings) {
      const source = stats.get(row.nickname);
      if (!source) continue;
      source.ratings++;
      const key = ratingKey(row);
      if (kept.has(key)) ratingDrops.push(row.id);
      else kept.add(key);
    }
    const comments = scope !== 'all' ? [] : await tx.select({ id: playerComments.id, nickname: playerComments.nickname })
      .from(playerComments).where(inArray(playerComments.nickname, names)).orderBy(playerComments.id);
    for (const row of comments) stats.get(row.nickname)!.comments++;
    const aliases = scope !== 'all' ? [] : await tx.select({ id: nickAliases.id, alias: nickAliases.alias, nickname: nickAliases.nickname })
      .from(nickAliases).orderBy(nickAliases.id);
    for (const row of aliases) {
      const source = stats.get(row.nickname);
      if (source) source.aliases++;
    }
    const aliasPlan = planAliases(aliases, names, to, remember, conflicts);
    const sources = [...stats.values()];
    for (const s of sources) {
      if (s.games || s.tournamentRecords || s.podium || s.mvp || s.honors || s.ratings || s.comments || s.aliases) continue;
      const linked = aliases.find(r => aliasNorm(r.alias) === aliasNorm(s.name) && r.nickname === to);
      if (linked) throw new MergeError(`「${s.name}」已映射到「${to}」，没有独立记录需要合并。`);
      throw new MergeError(`所选范围没有「${s.name}」的独立记录。请核对完整昵称和范围，若只需今后识别，请使用「选手ID映射」。`);
    }
    const totals = {
      games: sources.reduce((sum, s) => sum + s.games, 0), unnumbered,
      tournamentRecords: affected.reduce((sum, t) => sum + t.records, 0),
      podium: affected.reduce((sum, t) => sum + t.podium, 0),
      mvp: affected.reduce((sum, t) => sum + t.mvp, 0), honors: honors.length,
      ratings: sources.reduce((sum, s) => sum + s.ratings, 0),
      ratingDrops: ratingDrops.length, comments: comments.length,
      aliases: aliasPlan.remove.length + aliasPlan.retarget.length + aliasPlan.insert.length,
    };
    const plan = { scope, names, to, remember, sources, totals, tournaments: affected, honors, aliasPlan, conflicts };
    const previewKey = createHash('sha256').update(JSON.stringify({
      plan, regular, versions: updates.map(t => [t.id, t.revision]), awardUpdates, ratings, comments,
    })).digest('hex');
    if (!confirm) return { ...plan, preview: true, previewKey };
    if (conflicts.length) throw new MergeError('存在同场、名次或 ID 映射冲突，未合并。请先核对。', 409);
    if (body.previewKey !== previewKey) throw changed();

    if (totals.games) await tx.update(games).set({ nickname: to }).where(inArray(games.nickname, names));
    for (const cup of updates) {
      const saved = await tx.update(tournaments).set({
        records: cup.records.map(r => stats.has(r.nickname) ? { ...r, nickname: to } : r),
        podium: cup.podium.map(team => team.map(nickname)), mvp: nickname(cup.mvp),
        revision: sql`${tournaments.revision} + 1`,
      }).where(and(eq(tournaments.id, cup.id), eq(tournaments.revision, cup.revision))).returning({ id: tournaments.id });
      if (!saved.length) throw changed();
    }
    for (const update of awardUpdates) {
      await tx.update(monthlyHonors).set({ awards: update.awards }).where(eq(monthlyHonors.month, update.month));
    }
    if (ratingDrops.length) await tx.delete(playerRatings).where(inArray(playerRatings.id, ratingDrops));
    if (totals.ratings) await tx.update(playerRatings).set({ nickname: to }).where(inArray(playerRatings.nickname, names));
    if (totals.comments) await tx.update(playerComments).set({ nickname: to }).where(inArray(playerComments.nickname, names));
    if (aliasPlan.remove.length) await tx.delete(nickAliases).where(inArray(nickAliases.id, aliasPlan.remove.map(r => r.id)));
    if (aliasPlan.retarget.length) await tx.update(nickAliases).set({ nickname: to }).where(inArray(nickAliases.id, aliasPlan.retarget.map(r => r.id)));
    if (aliasPlan.insert.length) await tx.insert(nickAliases).values(aliasPlan.insert);
    return { ...plan, saved: true };
  }, { isolationLevel: 'serializable', accessMode: confirm ? 'read write' : 'read only' });
}
