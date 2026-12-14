// 站点运行配置（数据库 app_settings 优先，环境变量兜底）
// 目的：改配置不用发版——后台「运行配置」或直接改库即可生效。
// 新增配置项只改这里：加一条 spec，接口与后台面板自动出现。
export type ConfigType = 'bool' | 'int' | 'text';

export type ConfigSpec = {
  key: string;
  label: string;
  type: ConfigType;
  fallback: string;   // 库和环境变量都没配时的默认值
  min?: number;
  max?: number;
  secret?: boolean;   // 密钥类：后台不回明文
  public?: boolean;   // 随 /api/public 下发（必须是非敏感项）
  help?: string;
};

export const CONFIG_SPECS: readonly ConfigSpec[] = [
  { key: 'FEATURE_AVATAR_LIBRARY', label: '卡面头像库', type: 'bool', fallback: '0', public: true,
    help: '1=开启（后台显示头库、识别时提取头像、定时匹配）；0=关闭（全部停掉，历史数据保留）' },
  { key: 'avatar_auto_match', label: '头像自动匹配任务', type: 'bool', fallback: '0',
    help: '每小时自动确认相似头像并回填卡面，仅在卡面头像库开启时运行' },
  { key: 'MVP_DEF_WEIGHTS', label: '月度 MVP 防守权重', type: 'text', fallback: '0.5,0.5', public: true,
    help: '抢断,盖帽（0–3）' },
  { key: 'MVP_SCORE_WEIGHTS', label: '月度 MVP 计分权重', type: 'text', fallback: '60,40', public: true,
    help: '胜率%,综合产出%（两项相加建议 100）' },
  { key: 'TOURNAMENT_MVP_WEIGHTS', label: '锦标赛 MVP 权重', type: 'text', fallback: '40,30,25,30,16,8,2', public: true,
    help: '胜率,场均产出,产出封顶分,冠军,亚军,季军,殿军' },
  { key: 'SEASON_RESET_DAY', label: '赛季切换日', type: 'int', fallback: '11', min: 1, max: 28, public: true,
    help: '每月几号起算新赛季（周期=该日至次月前一日）' },
  { key: 'PUBLIC_CACHE_SECONDS', label: '公开接口缓存秒数', type: 'int', fallback: '120', min: 0, max: 3600,
    help: '边缘 CDN 缓存时间，0=不缓存（数据更新要立刻可见时改小）' },
  { key: 'IMPORT_BATCH_LIMIT', label: '批量导入单批上限', type: 'int', fallback: '200', min: 1, max: 1000,
    help: '一次 /api/admin/import 最多接受的记录条数' },
  { key: 'ALT_ORIGINS', label: '备用访问域名', type: 'text', fallback: '',
    help: '逗号分隔；主域边缘故障时前端自动换线' },
];

export const CONFIG_KEYS = CONFIG_SPECS.map(spec => spec.key as string);
export const specOf = (key: string) => CONFIG_SPECS.find(spec => spec.key === key);

/** 库值优先、环境变量兜底、最后用 spec 默认值 */
export function rawSetting(map: Map<string, string>, key: string): string {
  const fromDb = String(map.get(key) ?? '').trim();
  if (fromDb) return fromDb;
  const fromEnv = String((process.env as Record<string, string | undefined>)[key] ?? '').trim();
  if (fromEnv) return fromEnv;
  return specOf(key)?.fallback ?? '';
}

export function getBool(map: Map<string, string>, key: string): boolean {
  return ['1', 'true', 'on', 'yes'].includes(rawSetting(map, key).toLowerCase());
}

export function getInt(map: Map<string, string>, key: string): number {
  const spec = specOf(key);
  const fallback = Number(spec?.fallback ?? 0);
  const n = Number(rawSetting(map, key));
  if (!Number.isFinite(n)) return fallback;
  const min = spec?.min ?? -Infinity, max = spec?.max ?? Infinity;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** 逗号/空格分隔的数字列表，非法项回落到 fallback 对应位 */
export function getNumbers(map: Map<string, string>, key: string, fallback: number[]): number[] {
  const raw = rawSetting(map, key);
  const parts = raw.split(/[,，/\s]+/).filter(Boolean);
  return fallback.map((def, index) => {
    if (index >= parts.length) return def;
    const n = Number(parts[index]);
    return Number.isFinite(n) && n >= 0 ? n : def;
  });
}

/** 月度 MVP 防守权重：兼容 "0.5,0.5" 与 {"stl":0.5,"blk":0.5} */
export function parseDefWeights(map: Map<string, string>): { stl: number; blk: number } {
  const raw = rawSetting(map, 'MVP_DEF_WEIGHTS');
  let stl: unknown, blk: unknown;
  if (raw.startsWith('{')) {
    try { const obj = JSON.parse(raw); stl = obj?.stl; blk = obj?.blk; } catch { stl = undefined; blk = undefined; }
  } else {
    const parts = raw.split(/[,，/\s]+/).filter(Boolean);
    stl = parts[0]; blk = parts[1];
  }
  const norm = (value: unknown, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 3 ? n : fallback;
  };
  return { stl: norm(stl, 0.5), blk: norm(blk, 0.5) };
}

/** 下发给前端的非敏感配置（/api/public 的 config 字段） */
export function publicConfig(map: Map<string, string>) {
  const [winRate, output] = getNumbers(map, 'MVP_SCORE_WEIGHTS', [60, 40]);
  const [rate, outputScore, outputScale, first, second, third, fourth] = getNumbers(map, 'TOURNAMENT_MVP_WEIGHTS', [40, 30, 25, 30, 16, 8, 2]);
  return {
    features: { avatarLibrary: getBool(map, 'FEATURE_AVATAR_LIBRARY') },
    mvpDefWeights: parseDefWeights(map),
    mvpScoreWeights: { winRate, output },
    tournamentMvpWeights: { rate, output: outputScore, outputScale, bonus: [first, second, third, fourth] },
    seasonResetDay: getInt(map, 'SEASON_RESET_DAY'),
  };
}

/** 后台「运行配置」面板用的元数据 */
export const configMeta = () => CONFIG_SPECS.map(spec => ({
  key: spec.key, label: spec.label, type: spec.type, help: spec.help ?? '',
  fallback: spec.fallback, min: spec.min ?? null, max: spec.max ?? null, public: !!spec.public,
}));
