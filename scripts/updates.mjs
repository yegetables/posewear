import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Compares each local snapshot (mirrored on the LAN file server) with the
// upstream repository's newest commit. Results are cached for ten minutes so
// repeated clicks don't burn GitHub's anonymous rate limit.
import { lanCollections, lanJoin, lanSource, lanStat } from './lan-source.mjs';

const BASE = (process.env.POSEWEAR_LAN_BASE || '').replace(/\/+$/, '');

// The snapshot path is derived from the adapter map, so moving the files on the
// server only requires POSEWEAR_LAN_MAP, not an edit here.
function snapshotOf(entry) {
  if (entry.id === 'outfit') {
    const source = lanSource('outfit');
    return source && lanCollections().outfit ? lanJoin(source.repo, source.lib, source.file) : entry.snapshot;
  }
  const source = entry.id && lanSource(entry.id);
  return source && lanCollections()[entry.id] ? lanJoin(source.repo, source.lib, source.file) : entry.snapshot;
}
const CACHE = path.join(os.homedir(), '.cache', 'posewear-lan', 'updates.json');
const TTL = 10 * 60 * 1000;

const GALLERIES = [
  { id: 'pose', label: '姿势库', owner: 'wangweihong', repo: 'comfyui-pose-gallery',
    snapshot: '/comfyui/comfyui-pose-gallery-main/library/data/pose-zh.json',
    site: BASE + '/comfyui/comfyui-pose-gallery-main',
    count: '288 组 · 1,439 张（5 视角）',
    note: 'ComfyUI 画廊插件自带素材，界面改编自 ai-pose-gallery-zh。' },
  { id: 'costume', label: '服装库', owner: 'wangweihong', repo: 'comfyui-costume-gallery',
    snapshot: '/comfyui/comfyui-costume-gallery-main/library/data/costume-zh.json',
    site: BASE + '/comfyui/comfyui-costume-gallery-main',
    count: '1,407 套 · 8 分类 · 4,221 张',
    note: '内置 WebP 缩略图、预览图与 PNG 原图，约 1.42 GiB。' },
  { id: 'portrait', label: '人像库', owner: 'wangweihong', repo: 'comfyui-portrait-gallery',
    snapshot: '/comfyui/comfyui-portrait-gallery-main/library/data/portrait-zh.json',
    site: BASE + '/comfyui/comfyui-portrait-gallery-main',
    count: '1,499 张（893 正脸 / 606 造型）',
    note: 'PNG 原图 + WebP 缩略图，50 种风格筛选。' },
  { id: 'hairstyle', label: '发型库', owner: 'wangweihong', repo: 'comfyui-hairstyle-gallery',
    snapshot: '/comfyui/comfyui-hairstyle-gallery-main/library/data/hairstyle-zh.json',
    site: BASE + '/comfyui/comfyui-hairstyle-gallery-main',
    count: '893 张 · 54 类名称',
    note: '由人像库的 893 张正脸提取，原图/预览/缩略图共 2,679 个资源。' },
  { id: 'cinematic', label: '摄影与运镜', owner: 'wangweihong', repo: 'comfyui-cinematic-gallery',
    snapshot: '/comfyui/comfyui-cinematic-gallery-main/library/catalog.json',
    site: BASE + '/comfyui/comfyui-cinematic-gallery-main',
    count: '110 张摄影（10 类）',
    note: '上游另有 173 条电影参考（99 镜头 + 74 风格），本地包只含摄影 110 条。' },
  { id: 'outfit', label: '服装集', owner: '', repo: '',
    snapshot: '/comfyui/Outfit-DB-20261126/Outfit-DB-20261126/manifest.csv',
    site: 'https://sleepyzone.online/outfit-db-cn/',
    siteNote: '该页面目前已下线，仅保留在搜索结果快照里',
    project: 'Outfit-DB-20261126',
    author: 'ChiHAL @chihal_ai0509 · SQZKaicho @SQZKaicho',
    license: '提示词版权归作者所有，本地仅作参考',
    count: '39 套 / 126 张（ChiHAL 29 · SQZKaicho 10）',
    note: '每套含设计板、试穿图、分栏提示词；线上站已扩到 48 套。' },
];

// Collections that are read straight from the published CDN, so there is
// nothing on disk to compare against.
const CDN = [
  { id: 'depth', label: '深度姿势', count: '288 组', note: '与姿势库同源，输出深度图。' },
  { id: 'anime', label: '动画服装', count: '1,760 套', note: '动画/二次元服装库。' },
  { id: 'expressions', label: '表情', count: '95 张', note: '官方表情库；ComfyUI 版 expression-gallery 不含图片素材。' },
  { id: 'dynasties', label: '历代服饰', count: '57 套', note: '历代服饰参考。' },
  { id: 'scenes', label: '场景', count: '64 个', note: '场景参考。' },
  { id: 'lights', label: '光影', count: '50 个', note: '打光方案参考。' },
  { id: 'props', label: '道具', count: '32 个', note: '道具参考。' },
  { id: 'furniture', label: '家具', count: '41 个', note: '家具参考。' },
];

const CDN_SOURCE = {
  site: 'https://posewear.pages.dev/',
  project: 'https://github.com/atuizz/posewear',
  author: 'PoseWear 官方公开库',
  license: '见 pswear 仓库 LICENSE',
};

async function latestCommit(owner, repo) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'posewear-lan' };
  if (process.env.POSEWEAR_GITHUB_TOKEN) headers.authorization = 'Bearer ' + process.env.POSEWEAR_GITHUB_TOKEN;
  const response = await fetch('https://api.github.com/repos/' + owner + '/' + repo + '/commits?per_page=1', {
    headers,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status);
  const rows = await response.json();
  const commit = Array.isArray(rows) ? rows[0] : null;
  if (!commit) throw new Error('GitHub returned no commits');
  return {
    sha: commit.sha,
    short: String(commit.sha || '').slice(0, 7),
    date: commit.commit?.committer?.date || commit.commit?.author?.date || '',
    message: String(commit.commit?.message || '').split('\n')[0],
    url: commit.html_url || 'https://github.com/' + owner + '/' + repo,
  };
}

async function checkGallery(entry) {
  const result = {
    id: entry.id,
    label: entry.label,
    status: 'unknown',
    note: '',
    source: {
      site: entry.site || '',
      siteNote: entry.siteNote || '',
      project: entry.project || (entry.owner && entry.repo ? 'https://github.com/' + entry.owner + '/' + entry.repo : ''),
      author: entry.author || '',
      license: entry.license || '',
      count: entry.count || '',
      snapshot: entry.snapshot || '',
      note: entry.note || '',
    },
  };
  if (entry.owner && entry.repo) {
    result.upstream = 'https://github.com/' + entry.owner + '/' + entry.repo;
  }
  try {
    result.localAt = await lanStat(snapshotOf(entry));
  } catch (error) {
    result.note = error.message;
  }
  if (!entry.owner || !entry.repo) {
    result.status = 'local';
    result.note = '打包发布，无 git 上游';
    return result;
  }
  try {
    const commit = await latestCommit(entry.owner, entry.repo);
    Object.assign(result, { remoteAt: commit.date, sha: commit.short, message: commit.message, url: commit.url });
    if (!result.localAt) result.status = 'unknown';
    else if (commit.date && new Date(commit.date) > new Date(result.localAt)) {
      result.status = 'new';
      result.note = '上游有比本地快照更新的提交';
    } else {
      result.status = 'current';
      result.note = '本地快照不早于上游最新提交';
    }
  } catch (error) {
    result.status = 'unknown';
    result.note = error.message;
  }
  return result;
}

async function collect() {
  const items = [];
  for (const entry of GALLERIES) items.push(await checkGallery(entry));
  for (const entry of CDN) items.push({
    id: entry.id,
    label: entry.label,
    status: 'cdn',
    note: '官方 CDN 实时加载，无需本地更新',
    source: { ...CDN_SOURCE, count: entry.count || '', note: entry.note || '', snapshot: '' },
  });
  const counts = { new: 0, current: 0, unknown: 0, local: 0, cdn: 0 };
  for (const item of items) counts[item.status] = (counts[item.status] || 0) + 1;
  return { checkedAt: new Date().toISOString(), counts, items };
}

export async function updateReport(force = false) {
  if (!force) {
    const cached = await fs.readFile(CACHE, 'utf8').then(JSON.parse).catch(() => null);
    if (cached && Date.now() - Date.parse(cached.checkedAt) < TTL) return cached;
  }
  const report = await collect();
  await fs.mkdir(path.dirname(CACHE), { recursive: true });
  await fs.writeFile(CACHE, JSON.stringify(report)).catch(() => {});
  return report;
}
