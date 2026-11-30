import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReadStream, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';

// LAN data source: an OpenList (AList) file server that mirrors the gallery
// repositories. Catalogs are converted from the ComfyUI plugin format into the
// PoseWear item schema; images are streamed through /lan/<collection>/<path>.
const BASE = (process.env.POSEWEAR_LAN_BASE || '').replace(/\/+$/, '');
const CACHE = path.join(os.homedir(), '.cache', 'posewear-lan');
const CATALOG_TTL = Number(process.env.POSEWEAR_LAN_TTL || 6 * 3600) * 1000;
const LINK_TTL = 10 * 60 * 1000;

// Optional hand/vision-labelled style overrides (id -> {up,bang,form,st}).
// Kept out of the upstream catalogs so it can be deleted to roll back.
let STYLE_OVERRIDES = {};
try {
  STYLE_OVERRIDES = JSON.parse(readFileSync(new URL('../data/style-overrides.json', import.meta.url), 'utf8'));
} catch { STYLE_OVERRIDES = {}; }

const SOURCES = {
  costume: { repo: '/comfyui/comfyui-costume-gallery-main', lib: 'library', file: 'data/costume-zh.json' },
  portrait: { repo: '/comfyui/comfyui-portrait-gallery-main', lib: 'library', file: 'data/portrait-zh.json' },
  hair: { repo: '/comfyui/comfyui-hairstyle-gallery-main', lib: 'library', file: 'data/hairstyle-zh.json' },
  pose: { repo: '/comfyui/comfyui-pose-gallery-main', lib: 'library', file: 'data/pose-zh.json' },
  cinematic: { repo: '/comfyui/comfyui-cinematic-gallery-main', lib: 'library', file: 'catalog.json' },
  outfit: { repo: '/comfyui/Outfit-DB-20261126/Outfit-DB-20261126', lib: '', file: 'manifest.csv' },
};

export function lanCatalogNames() {
  const plural = { costume: 'costumes', portrait: 'portraits', pose: 'poses', cinematic: 'cinematics', outfit: 'outfits' };
  // Only the collections actually enabled by POSEWEAR_LAN_COLLECTIONS; a public
  // deployment therefore exposes the upstream 12 catalogs and nothing extra.
  return Object.keys(lanCollections()).map(key => plural[key] || key);
}

export function lanCollections() {  const raw = process.env.POSEWEAR_LAN_COLLECTIONS;
  const want = (raw === undefined ? 'costume,portrait,hair' : raw)
    .split(',').map(s => s.trim()).filter(Boolean);
  return Object.fromEntries(want.filter(k => SOURCES[k]).map(k => [k, SOURCES[k]]));
}

const links = new Map();

// Outfit plates are 941x1672 JPEGs; the grid needs small thumbnails.
const THUMBS = path.join(CACHE, 'thumbs');
// ImageMagick 7 ships `magick`, the Debian package (IM6) only `convert`.
let magickBin;
async function magick() {
  if (magickBin) return magickBin;
  for (const bin of ['magick', 'convert']) {
    try { await run(bin, ['-version']); magickBin = bin; return bin; } catch {}
  }
  throw new Error('ImageMagick not found (magick/convert)');
}
const thumbJobs = new Map();

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(cmd + ' exited ' + code + ': ' + err.trim()))));
  });
}

export async function lanThumb(uri) {
  const match = /^\/lan\/outfit-thumb\/([^/]+)\/(.+)$/.exec(uri);
  if (!match || !lanCollections().outfit) return null;
  const folder = decodeURIComponent(match[1]);
  const file = decodeURIComponent(match[2]);
  if (!folder || !file || /[\\/]/.test(folder) || /[\\/]/.test(file)) return null;
  const source = SOURCES.outfit;
  const out = path.join(THUMBS, 'outfit', folder + '__' + file.replace(/\.[^.]+$/, '') + '.webp');
  const ready = await fs.stat(out).then(st => st.size > 0).catch(() => false);
  if (!ready) {
    const job = thumbJobs.get(out) || (async () => {
      await fs.mkdir(path.dirname(out), { recursive: true });
      const raw = await (await fetch(await signedUrl(source.repo + '/' + folder + '/' + file), { signal: AbortSignal.timeout(60000) })).arrayBuffer();
      // Keep the source extension: alpine ImageMagick cannot sniff format from a bare temp name.
      const ext = (file.match(/\.[a-z0-9]+$/i) || ['.img'])[0];
      const tmp = out + '.' + process.pid + ext;
      await fs.writeFile(tmp, Buffer.from(raw));
      try { await run(await magick(), [tmp, '-auto-orient', '-resize', '320x', '-strip', '-quality', '72', out]); }
      finally { await fs.unlink(tmp).catch(() => {}); }
    })().finally(() => thumbJobs.delete(out));
    thumbJobs.set(out, job);
    await job;
  }
  return { status: 200, headers: { 'content-type': 'image/webp', 'cache-control': 'public, max-age=86400' },
    body: Readable.toWeb(createReadStream(out)) };
}

async function signedUrl(sourcePath) {
  const hit = links.get(sourcePath);
  if (hit && hit.until > Date.now()) return hit.url;
  const response = await fetch(BASE + '/api/fs/get', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: sourcePath, password: process.env.POSEWEAR_LAN_PASS || '' }),
    signal: AbortSignal.timeout(20000),
  });
  const payload = await response.json().catch(() => null);
  const url = payload?.data?.raw_url;
  if (!url) throw new Error('LAN source ' + (payload?.message || 'HTTP ' + response.status) + ': ' + sourcePath);
  links.set(sourcePath, { url, until: Date.now() + LINK_TTL });
  return url;
}

async function listDir(sourcePath) {
  const response = await fetch(BASE + '/api/fs/list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: sourcePath, password: process.env.POSEWEAR_LAN_PASS || '', page: 1, per_page: 500 }),
    signal: AbortSignal.timeout(20000),
  });
  const payload = await response.json().catch(() => null);
  const rows = payload?.data?.content;
  if (!Array.isArray(rows)) throw new Error('LAN list failed: ' + sourcePath);
  return rows.map(row => ({ name: row.name, dir: !!row.is_dir }));
}

async function sourceText(sourcePath) {
  const file = path.join(CACHE, sourcePath.replace(/[^a-z0-9.-]+/gi, '_'));
  if (Date.now() - (await fs.stat(file).catch(() => ({ mtimeMs: 0 }))).mtimeMs < CATALOG_TTL) {
    return fs.readFile(file, 'utf8');
  }
  const text = await (await fetch(await signedUrl(sourcePath), { signal: AbortSignal.timeout(120000) })).text();
  await fs.mkdir(CACHE, { recursive: true });
  await fs.writeFile(file, text);
  return text;
}

const join = (...parts) => parts.filter(Boolean).join('，');
const joinEn = (...parts) => parts.filter(Boolean).join(', ');
const list = value => (Array.isArray(value) ? value : []);

function convertCostume(item, index) {
  const kw = list(item['关键词']);
  const en = item['英文关键词'] || kw.join(' ');
  const label = kw.slice(0, 3).join(' + ') || item.id;
  return {
    id: item.id,
    no: 'C' + String(index + 1).padStart(4, '0'),
    cat: item['分类'] || '',
    catEn: '',
    ti: label,
    zh: join(item['分类'], kw.join('，')),
    en: joinEn(item['分类'], en),
    kw: [en, colorKw(item['分类'], label)].filter(Boolean).join(' '),
    t: '/lan/costume/' + (item['缩略图'] || item['预览图'] || ''),
    m: '/lan/costume/' + (item['预览图'] || item['缩略图'] || ''),
    i: '/lan/costume/' + (item['预览图'] || item['缩略图'] || ''),
    o: '/lan/costume/' + (item['原图'] || item['预览图'] || ''),
  };
}

// Hair colour only lives in the Chinese style text, so pull it out into the
// English kw tokens that the shared colour filter understands.
const COLOR_RULES = [
  [/酒红/, 'burgundy'],
  [/樱桃|红/, 'red'],
  [/黑/, 'black'],
  [/白/, 'white'],
  [/茶|棕|栗|咖/, 'brown'],
  [/米|亚麻/, 'beige'],
  [/灰/, 'grey'],
  [/金/, 'gold'],
  [/粉/, 'pink'],
  [/蓝/, 'blue'],
  [/绿/, 'green'],
  [/紫/, 'purple'],
  [/橙/, 'orange'],
  [/银/, 'silver'],
];
function colorKw(...texts) {
  const text = texts.filter(Boolean).join(' ');
  const found = new Set();
  for (const [re, en] of COLOR_RULES) if (re.test(text)) found.add(en);
  return [...found].join(' ');
}

// Derive coarse bang/form/up tags from the upstream Chinese style names, so the
// ~744 records that already had a name are filterable in the same taxonomy as
// the vision-labelled overrides.
function deriveStyle(text) {
  const t = text || '';
  if (!t) return null;
  let bang = '';
  if (/无刘海/.test(t)) bang = '无刘海';
  else if (/齐刘海/.test(t)) bang = '齐刘海';
  else if (/空气刘海/.test(t)) bang = '空气刘海';
  else if (/碎刘海|碎剪|碎发/.test(t)) bang = '碎刘海';
  else if (/斜分/.test(t)) bang = '斜分';
  else if (/侧分/.test(t)) bang = '侧分';
  else if (/中分/.test(t)) bang = '中分';
  const up = /盘发|丸子|马尾|扎发|发髻|低盘/.test(t);
  let form;
  if (/狼尾/.test(t)) form = '狼尾';
  else if (up) form = '扎发';
  else if (/内卷|内扣/.test(t)) form = '直发';
  else if (/大波浪|波浪|螺旋|卷发棒|微卷|卷/.test(t)) form = '卷发';
  else form = '直发';
  return { bang, form, up };
}

function convertPortraitish(item, index, collection, prefix) {
  const title = item.title || item.name_zh || item.id;
  const ov = STYLE_OVERRIDES[item.id] || null;
  const der = deriveStyle(item.style_zh);
  const tags = (der || ov) ? { ...(der || {}), ...(ov || {}) } : null;
  return {
    id: item.id,
    no: prefix + String(index + 1).padStart(4, '0'),
    sec: item.section_zh || '',
    len: item.hair_zh || '',
    st: item.style_zh || (ov && ov.st) || '',
    bang: (tags && tags.bang) || '',
    form: (tags && tags.form) || '',
    up: tags ? (tags.up ? '扎发' : '散发') : '',
    ti: title,
    zh: join(item.section_zh, item.hair_zh, item.style_zh),
    en: joinEn(item.section, item.hair, item.style),
    ja: item.hair || '',
    kw: [list(item.tags).join(' '), colorKw(item.style_zh, item.name_zh, item.title)].filter(Boolean).join(' '),
    t: '/lan/' + collection + '/' + (item.thumb || item.preview || ''),
    m: '/lan/' + collection + '/' + (item.thumb || item.preview || ''),
    i: '/lan/' + collection + '/' + (item.full || ''),
    o: '/lan/' + collection + '/' + (item.full || ''),
    w: item.w || 0,
    h: item.h || 0,
  };
}

// cinematic catalog.json is { categories, records }; each record points at an
// image under library/images/<image>.
function convertCinematic(payload) {
  const cats = new Map((payload.categories || []).map(c => [c.id, c.name_zh || c.name_en || c.id]));
  const image = file => (file ? '/lan/cinematic/images/' + file : '');
  return (payload.records || []).map((row, index) => {
    const t = image(row.image);
    return {
      id: row.id,
      no: 'K' + String(index + 1).padStart(3, '0'),
      cat: cats.get(row.category) || row.category || '',
      ti: row.name_zh || row.name_en || row.id,
      zh: row.description_zh || row.prompt_zh || '',
      en: row.prompt_en || row.description_en || '',
      ja: '',
      kw: [row.prompt_en, row.name_en].filter(Boolean).join(' '),
      t, m: t, i: t, o: t,
    };
  });
}

const CONVERT = {
  costume: convertCostume,
  portrait: (item, index) => convertPortraitish(item, index, 'portrait', 'P'),
  hair: (item, index) => convertPortraitish(item, index, 'hair', 'H'),
};

// pose-zh.json is one row per angle; group by pose so the studio shows a single
// card with its angle variants, like the published catalog does.
function convertPoseList(rows) {
  const groups = new Map();
  for (const row of rows) {
    const id = String(row.id || '');
    if (!id) continue;
    const base = id.replace(/_[^_]+$/, '');
    const angle = {
      zh: row['角度'] || '',
      t: '/lan/pose/' + (row['缩略图'] || ''),
      i: '/lan/pose/' + (row['原图'] || row['缩略图'] || ''),
      o: '/lan/pose/' + (row['原图'] || row['缩略图'] || ''),
    };
    const hit = groups.get(base);
    if (hit) hit.angles.push(angle);
    else groups.set(base, {
      id: base,
      no: row['姿势编号'] || '',
      line: row['体系'] || '',
      cat: row['分类'] || '',
      ti: row['姿势名称'] || base,
      zh: join(row['体系'], row['分类'], row['姿势名称']),
      en: '',
      ja: '',
      kw: row['检索'] || '',
      t: angle.t,
      m: angle.i,
      i: angle.i,
      o: angle.o,
      angles: [angle],
    });
  }
  return [...groups.values()];
}

// Outfit-DB: one folder per design. 01_board.jpg is the spec sheet,
// 02_look.jpg.. are the try-on shots, prompt_zh.txt is the sectioned prompt.
function parseCsv(text) {
  const rows = [];
  let row = []; let cell = ''; let quoted = false;
  const body = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim()));
}

// Outfit prompt files split the description into 【外套】【上装】… sections;
// the reference site exposes those slots plus the style formula as facets.
function parseOutfitParts(text) {
  const parts = {};
  const re = /【([^】]+)】\s*([\s\S]*?)(?=【|$)/g;
  let hit;
  while ((hit = re.exec(text))) {
    const key = hit[1].trim();
    const body = hit[2].trim();
    if (key && body) parts[key] = body;
  }
  return parts;
}

// The reference site groups designs by broad style families, so the raw
// three-part formulas are folded into a short curated vocabulary that stays
// usable as a filter row.
const STYLE_RULES = [
  ['街头', /STREET|URBAN|SKATE/],
  ['学院', /COLLEGE|PREPPY|VARSITY/],
  ['性感', /SEXY|GLAM|BIKINI|LINGERIE/],
  ['哥特朋克', /GOTHIC|PUNK/],
  ['运动', /SPORT|RACING|ATHLE/],
  ['户外度假', /OUTDOOR|RESORT|MARINE|ESCAPE/],
  ['复古', /RETRO|VINTAGE|HEISEI|Y2K|DISCO|POP/],
  ['优雅', /TAILOR|LUXURY|MODE|CHIC|FRENCH|ELEGANT/],
  ['针织', /KNIT|COZY|WOOL/],
  ['机能', /INDUSTRIAL|UTILITY|TECH|MILITARY/],
  ['晚装', /NIGHT|EVENING|DISCO/],
  ['秋冬', /WINTER|AUTUMN|PRE-WINTER/],
];

function styleLabels(formula) {
  const raw = String(formula || '').toUpperCase();
  const hit = STYLE_RULES.filter(([, re]) => re.test(raw)).map(([label]) => label);
  if (hit.length) return [...new Set(hit)];
  const first = String(formula || '').split(/\s*×\s*/)[0].trim();
  return first && first.length > 1 ? [first] : [];
}

function parseStyleFormula(formula) {
  return [...new Set(String(formula || '')
    .split(/\s*×\s*/)
    .map(part => part.trim())
    .filter(part => part.length > 1))];
}

async function convertOutfit() {
  const source = SOURCES.outfit;
  const entries = (await listDir(source.repo)).filter(e => e.dir);
  let manifest = [];
  try {
    manifest = parseCsv(await sourceText(source.repo + '/' + source.file)).slice(1);
  } catch { manifest = []; }
  const meta = new Map(manifest.map(r => [String(r[2] || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim(), {
    author: r[0] || '', code: r[1] || '', en: r[2] || '', zh: r[3] || '', formula: r[5] || '', link: r[7] || '',
  }]));
  const items = [];
  for (const entry of entries) {
    const files = (await listDir(source.repo + '/' + entry.name)).filter(f => !f.dir).map(f => f.name);
    const base = entry.name.replace(/^[^_]+_/, '');
    const key = base.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    const info = meta.get(key) || {};
    const board = files.find(f => /^01_board/i.test(f)) || '';
    const looks = files.filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !/^01_board/i.test(f)).sort();
    let zh = '';
    try { zh = (await sourceText(source.repo + '/' + entry.name + '/prompt_zh.txt')).trim(); } catch { zh = ''; }
    const url = rel => '/lan/outfit/' + encodeURIComponent(entry.name) + '/' + encodeURIComponent(rel);
    const thumb = rel => '/lan/outfit-thumb/' + encodeURIComponent(entry.name) + '/' + encodeURIComponent(rel);
    const angles = [];
    if (board) angles.push({ zh: '设计板', t: thumb(board), i: url(board), o: url(board) });
    looks.forEach((file, index) => angles.push({ zh: '试穿 ' + (index + 1), t: thumb(file), i: url(file), o: url(file) }));
    const first = angles[0] || { t: '', i: '', o: '' };
    const label = [info.zh, info.en || base.replace(/-/g, ' ')].filter(Boolean).join(' · ');
    items.push({
      id: entry.name,
      no: (info.author === 'ChiHAL' ? 'CHI-' : 'SQZ-') + (info.code || ''),
      cat: info.author || (entry.name.startsWith('CHI') ? 'ChiHAL' : 'SQZKaicho'),
      ti: info.zh || base,
      zh: [info.formula, zh].filter(Boolean).join('\n'),
      en: [info.en || base.replace(/-/g, ' '), info.formula].filter(Boolean).join(' · '),
      ja: '',
      kw: [info.en, info.formula, info.zh].filter(Boolean).join(' '),
      style: styleLabels(info.formula),
      styles: parseStyleFormula(info.formula),
      formula: info.formula,
      parts: parseOutfitParts(zh),
      t: first.t, m: first.i, i: first.i, o: first.o,
      w: 941, h: 1672,
      angles,
    });
    if (label) items[items.length - 1].label = label;
  }
  return items;
}

// Catalog manifests are named costumes.json / portraits.json / hair.json.
const ALIAS = { costumes: 'costume', portraits: 'portrait', poses: 'pose', cinematics: 'cinematic', outfits: 'outfit' };
const resolve = name => (SOURCES[name] ? name : SOURCES[ALIAS[name]] ? ALIAS[name] : null);

export async function lanCatalogText(collection) {
  const key = resolve(collection);
  const source = key && SOURCES[key];
  if (!source) return null;
  // Public deployments set POSEWEAR_LAN_COLLECTIONS='' and must never touch the LAN source.
  if (!lanCollections()[key]) return null;
  if (key === 'outfit') return JSON.stringify({ items: await convertOutfit() });
  const payload = JSON.parse(await sourceText(source.repo + '/' + source.lib + '/' + source.file));
  const list2 = Array.isArray(payload) ? payload : payload.items || [];
  const converted = key === 'pose'
    ? convertPoseList(list2)
    : key === 'cinematic'
      ? convertCinematic(payload)
      : key === 'outfit'
        ? await convertOutfit()
        : list2.map((item, index) => CONVERT[key](item, index)).filter(item => item.id);
  return JSON.stringify({ items: converted });
}

export async function lanCatalogCounts(collections) {
  const counts = {};
  for (const collection of Object.keys(collections)) {
    try {
      const text = await lanCatalogText(collection);
      counts[collection] = JSON.parse(text).items.length;
    } catch (error) {
      counts[collection] = 0;
    }
  }
  return counts;
}

export async function lanImage(uri) {
  const match = /^\/lan\/([a-z]+)\/(.+)$/.exec(uri);
  const source = match && SOURCES[match[1]];
  if (!source || !lanCollections()[match[1]]) return null;
  const rest = decodeURIComponent(match[2]).replace(/\\/g, '/');
  if (rest.split('/').some(part => !part || part === '.' || part === '..')) return null;
  const target = [source.repo, source.lib, rest].filter(Boolean).join('/');
  const response = await fetch(await signedUrl(target), {
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) return { status: response.status, body: null };
  return { status: 200, headers: { 'content-type': response.headers.get('content-type') || 'application/octet-stream',
    'cache-control': 'public, max-age=86400' }, body: response.body };
}
