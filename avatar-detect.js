// 头像提取与感知哈希（浏览器端）：边框自动定位 + 自适应行定位 + 面部裁切 + dHash 多候选
// 结算图布局：左右两队各 5 行，头像框贴两侧边缘。行中心 Y 比例在标准截图里稳定，
// 但微信转存/带底部工具栏的图比例会变，所以先按「边框纹理强度」实测 5 行位置，测不到才回退默认比例。
const ANALYZE_WIDTH = 1200; // 分析画布宽度（与图库指纹的计算口径一致，改动会使已标注指纹失效）
const ROWS_Y = [0.478, 0.594, 0.712, 0.829, 0.946]; // 标准布局回退值
const AV_W = 0.055, AV_H = 0.100; // 头像框宽高占分析画布的比例
// 裁切框的搜索范围：dHash 对位移极敏感（偏 2px 距离就从 31 跳到 58），
// 因此同一张脸要按「尺度 × 偏移」搜索最佳对齐。有图库摘要时在本机直接搜到最优（只发 1 个指纹），
// 没有图库时退回按距离排序的一小簇候选（交给服务端挑）。
const SCALES = [1, 0.92, 1.08, 1.16];
const SHIFTS = [-8, -6, -4, -2, 0, 2, 4, 6, 8];
const CLUSTER_OFFSETS = [-4, -2, 0, 2, 4];

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法读取图片')); };
    img.src = url;
  });
}

// 在指定 Y 行从一侧扫描"亮且饱和"的边框列（洋红/金/蓝框 vs 暗色背景）
function findBoxX(pixels, W, H, y, fromLeft) {
  const at = (x, yy) => {
    if (x < 0 || x >= W || yy < 0 || yy >= H) return false;
    const o = (yy * W + x) * 4;
    const r = pixels[o], g = pixels[o + 1], b = pixels[o + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return mx - mn > 55 && mx > 90;
  };
  // 行中心可能差几像素：上下小幅试找，避开该行文字与背景干扰
  for (const dy of [0, -4, 4, -8, 8]) {
    const yy = y + dy;
    if (fromLeft) {
      for (let x = 2; x < W * 0.16; x++) if (at(x, yy) && at(x + 1, yy) && at(x + 2, yy)) return x - 1;
    } else {
      for (let x = W - 3; x > W * 0.84; x--) if (at(x, yy) && at(x - 1, yy) && at(x - 2, yy)) return x + 1; // 框右缘
    }
  }
  return null;
}

// 自适应行定位：头像框内部纹理强，在左右边缘条带逐行算横向梯度，
// 取成片的强纹理带作为行；不足 5 行时按等差行号做最小二乘拟合补齐（缺行/水印行不影响其余）。
function detectRowCenters(pixels, W, H) {
  const strips = [[Math.round(W * 0.006), Math.round(W * 0.045)], [W - Math.round(W * 0.045), W - Math.round(W * 0.006)]];
  const score = new Float64Array(H);
  for (const [x0, x1] of strips) {
    const xEnd = Math.min(x1, W - 2);
    for (let y = 0; y < H; y++) {
      let sum = 0, count = 0;
      for (let x = Math.max(0, x0); x < xEnd; x++) {
        const o = (y * W + x) * 4, o2 = o + 4;
        sum += Math.abs(pixels[o2] - pixels[o]) + Math.abs(pixels[o2 + 1] - pixels[o + 1]) + Math.abs(pixels[o2 + 2] - pixels[o + 2]);
        count++;
      }
      if (count) score[y] = Math.max(score[y], sum / count);
    }
  }
  const smooth = new Float64Array(H);
  for (let y = 0; y < H; y++) {
    let sum = 0, n = 0;
    for (let k = -2; k <= 2; k++) { const yy = y + k; if (yy >= 0 && yy < H) { sum += score[yy]; n++; } }
    smooth[y] = sum / n;
  }
  const sorted = Array.from(smooth).sort((a, b) => a - b);
  const threshold = sorted[Math.floor(H * 0.55)];
  const bands = [];
  let start = -1;
  for (let y = 0; y < H; y++) {
    if (smooth[y] > threshold) { if (start < 0) start = y; }
    else if (start >= 0) { bands.push([start, y - 1]); start = -1; }
  }
  if (start >= 0) bands.push([start, H - 1]);
  let found = bands.filter(([a, b]) => b - a >= H * 0.06).map(([a, b]) => ({ c: (a + b) / 2, h: b - a }));
  if (found.length > 5) found = found.sort((a, b) => b.h - a.h).slice(0, 5);
  const centers = found.map(o => o.c).sort((a, b) => a - b);
  if (centers.length < 2) return ROWS_Y.slice();
  const gaps = centers.slice(1).map((c, i) => c - centers[i]);
  const base = Math.min(...gaps);
  const index = [0];
  for (const gap of gaps) index.push(index[index.length - 1] + Math.max(1, Math.round(gap / base)));
  // 最小二乘拟合 centers = a + b*index，再按 0..4 行号推出 5 行位置
  const n = index.length;
  const sx = index.reduce((a, b) => a + b, 0), sy = centers.reduce((a, b) => a + b, 0);
  const sxx = index.reduce((a, b) => a + b * b, 0), sxy = index.reduce((a, b, i) => a + b * centers[i], 0);
  const denom = n * sxx - sx * sx;
  const slope = denom ? (n * sxy - sx * sy) / denom : base;
  const intercept = (sy - slope * sx) / n;
  const grid = [0, 1, 2, 3, 4].map(k => intercept + slope * k);
  // 拟合结果明显离谱（越界/行距过小）时退回默认比例
  if (grid.some(v => v < 0 || v > H) || slope < H * 0.05) return ROWS_Y.slice();
  return grid.map(v => v / H);
}

// 17x16 灰度 dHash → 64 位十六进制（256bit）。单张图要做上千次裁切哈希，复用同一张离屏画布避免频繁建元素
let hashCanvas = null;
function dHashHex(sourceCanvas, sx, sy, sw, sh) {
  if (!hashCanvas) {
    hashCanvas = document.createElement('canvas');
    hashCanvas.width = 17; hashCanvas.height = 16;
  }
  const ctx = hashCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, 17, 16);
  const d = ctx.getImageData(0, 0, 17, 16).data;
  const gray = [];
  for (let i = 0; i < 17 * 16; i++) gray.push(d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114);
  let hex = '';
  let nibble = 0, count = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    nibble = (nibble << 1) | (gray[y * 17 + x] > gray[y * 17 + x + 1] ? 1 : 0);
    if (++count === 4) { hex += nibble.toString(16); nibble = 0; count = 0; }
  }
  return hex;
}

// 汉明距离（十六进制串按半字节异或，与原服务端口径一致）
const POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
function hammingHex(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POPCOUNT[(parseInt(a[i], 16) ^ parseInt(b[i], 16)) & 15];
  return d;
}

// 从一张结算截图提取 10 个头像（左队 5 + 右队 5，按行序）
// digest：图库摘要 [{cardName, phash}]，有值时在本机搜索最佳对齐位置，只回最优指纹；
// 没有时回一簇候选，由服务端挑最接近的。定位失败的位置为 null（按序取用，不影响其它行）。
export async function extractAvatars(file, digest = []) {
  const img = await loadImage(file);
  const scale = Math.min(1, ANALYZE_WIDTH / img.naturalWidth);
  const W = Math.round(img.naturalWidth * scale), H = Math.round(img.naturalHeight * scale);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, W, H);
  let pixels;
  try { pixels = ctx.getImageData(0, 0, W, H).data; } catch { return []; }
  const centers = detectRowCenters(pixels, W, H);
  const bw = Math.max(8, Math.round(AV_W * W)), bh = Math.max(8, Math.round(AV_H * H));
  const library = Array.isArray(digest) ? digest.filter(entry => entry && typeof entry.cardName === 'string' && /^[0-9a-f]{64}$/.test(entry.phash)) : [];
  // 无图库时的候选顺序：离原始位置越近越靠前，服务端截断时优先保留最可能的几个
  const cluster = [];
  for (const s of SCALES) for (const dy of CLUSTER_OFFSETS) for (const dx of CLUSTER_OFFSETS) cluster.push({ s, dx, dy, rank: Math.abs(dx) + Math.abs(dy) + Math.abs(s - 1) * 60 });
  cluster.sort((a, b) => a.rank - b.rank);
  const distanceTo = hash => {
    let best = 999;
    for (const entry of library) { const d = hammingHex(hash, entry.phash); if (d < best) best = d; }
    return best;
  };
  const out = [];
  for (const side of ['L', 'R']) {
    for (let row = 0; row < 5; row++) {
      const cy = Math.round(centers[row] * H);
      const bx = findBoxX(pixels, W, H, cy, side === 'L');
      if (bx == null) { out.push(null); continue; }
      const left = side === 'L' ? bx : bx - bw;
      const top = cy - Math.round(bh / 2);
      if (left < 0 || top < 0 || left + bw > W || top + bh > H) { out.push(null); continue; }
      // 框内面部区：左队角标在左上、右队在右上，避开
      const fx = side === 'L' ? left + Math.round(bw * 0.24) : left + Math.round(bw * 0.16);
      const fw = Math.round(bw * 0.60), ft = top + Math.round(bh * 0.26), fh = Math.round(bh * 0.70);
      const seen = new Set();
      const baseHash = dHashHex(canvas, fx, ft, fw, fh);
      let chosen = baseHash;
      let hashes = [baseHash];
      if (library.length) {
        // 基准位置已经很贴合（距离够小）就不必再搜，省时间
        let bestD = distanceTo(baseHash);
        if (bestD > 40) {
          search: for (const s of SCALES) for (const oy of SHIFTS) for (const ox of SHIFTS) {
            const w = fw * s, h = fh * s;
            const x = fx + (fw - w) / 2 + ox, y = ft + (fh - h) / 2 + oy;
            if (x < 0 || y < 0 || x + w > W || y + h > H) continue;
            if (s === 1 && ox === 0 && oy === 0) continue;
            const hash = dHashHex(canvas, x, y, w, h);
            if (seen.has(hash)) continue;
            seen.add(hash);
            const d = distanceTo(hash);
            if (d < bestD) { bestD = d; chosen = hash; }
            if (bestD <= 20) break search; // 已经非常贴合，提前收工
          }
        }
        hashes = [chosen];
      } else {
        for (const cand of cluster) {
          const w = fw * cand.s, h = fh * cand.s;
          const x = fx + (fw - w) / 2 + cand.dx, y = ft + (fh - h) / 2 + cand.dy;
          if (x < 0 || y < 0 || x + w > W || y + h > H) continue;
          const hash = dHashHex(canvas, x, y, w, h);
          if (seen.has(hash)) continue;
          seen.add(hash);
          hashes.push(hash);
          if (hashes.length >= 40) break;
        }
      }
      // 待标注用小图（96px，jpeg 0.72）
      const thumb = document.createElement('canvas');
      thumb.width = 96; thumb.height = Math.round(96 * fh / fw);
      thumb.getContext('2d').drawImage(canvas, fx, ft, fw, fh, 0, 0, thumb.width, thumb.height);
      out.push({ phash: hashes[0], alts: hashes.slice(1), crop: thumb.toDataURL('image/jpeg', 0.72) });
    }
  }
  return out.some(Boolean) ? out : [];
}
