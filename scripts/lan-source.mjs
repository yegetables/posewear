// LAN data source adapter: the only place that knows how to talk to an
// OpenList / AList server. Everything above it works with the abstract
// { repo, lib, file } map below, so pointing the site at a different file
// server or a different folder layout is a configuration change, not a patch.
//
// POSEWEAR_LAN_MAP overrides any collection, e.g.
//   {"costume":{"repo":"/photos/costume","lib":"","file":"catalog.json"}}
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BASE = (process.env.POSEWEAR_LAN_BASE || '').replace(/\/+$/, '');
const CACHE = path.join(os.homedir(), '.cache', 'posewear-lan');
const CATALOG_TTL = Number(process.env.POSEWEAR_LAN_TTL || 6 * 3600) * 1000;
const LINK_TTL = 10 * 60 * 1000;

// Default layout: the wangweihong gallery repositories plus Outfit-DB, as
// mirrored on the author's file server. Only `repo`, `lib` and `file` matter.
export const DEFAULT_MAP = {
  costume: { repo: '/comfyui/comfyui-costume-gallery-main', lib: 'library', file: 'data/costume-zh.json' },
  portrait: { repo: '/comfyui/comfyui-portrait-gallery-main', lib: 'library', file: 'data/portrait-zh.json' },
  hair: { repo: '/comfyui/comfyui-hairstyle-gallery-main', lib: 'library', file: 'data/hairstyle-zh.json' },
  pose: { repo: '/comfyui/comfyui-pose-gallery-main', lib: 'library', file: 'data/pose-zh.json' },
  cinematic: { repo: '/comfyui/comfyui-cinematic-gallery-main', lib: 'library', file: 'catalog.json' },
  outfit: { repo: '/comfyui/Outfit-DB-20261126/Outfit-DB-20261126', lib: '', file: 'manifest.csv' },
};

// Per-collection overrides from POSEWEAR_LAN_MAP (shallow merge on top of the defaults).
export function lanMap() {
  let extra = {};
  try { extra = JSON.parse(process.env.POSEWEAR_LAN_MAP || '{}'); } catch (error) {
    console.error('posewear: POSEWEAR_LAN_MAP is not valid JSON: ' + error.message);
  }
  const map = {};
  for (const key of Object.keys(DEFAULT_MAP)) {
    map[key] = { ...DEFAULT_MAP[key], ...(extra[key] || {}) };
  }
  return map;
}

export function lanSource(collection) {
  return lanMap()[collection] || null;
}

export function lanCollections() {
  const map = lanMap();
  const raw = process.env.POSEWEAR_LAN_COLLECTIONS;
  const want = (raw === undefined ? 'costume,portrait,hair' : raw)
    .split(',').map(entry => entry.trim()).filter(Boolean);
  return Object.fromEntries(want.filter(key => map[key]).map(key => [key, map[key]]));
}

export const lanJoin = (...parts) => parts.filter(Boolean).join('/');

const links = new Map();

export async function lanSignedUrl(sourcePath) {
  if (!BASE) throw new Error('POSEWEAR_LAN_BASE is not configured');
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

// Metadata of one file/folder (mtime is what the update checker compares).
export async function lanStat(sourcePath) {
  if (!BASE || !sourcePath) return null;
  const response = await fetch(BASE + '/api/fs/get', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: sourcePath, password: process.env.POSEWEAR_LAN_PASS || '' }),
    signal: AbortSignal.timeout(20000),
  });
  const payload = await response.json().catch(() => null);
  return payload?.data?.modified || null;
}

export async function lanListDir(sourcePath) {
  if (!BASE) throw new Error('POSEWEAR_LAN_BASE is not configured');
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

export async function lanText(sourcePath) {
  const file = path.join(CACHE, sourcePath.replace(/[^a-z0-9.-]+/gi, '_'));
  if (Date.now() - (await fs.stat(file).catch(() => ({ mtimeMs: 0 }))).mtimeMs < CATALOG_TTL) {
    return fs.readFile(file, 'utf8');
  }
  const text = await (await fetch(await lanSignedUrl(sourcePath), { signal: AbortSignal.timeout(120000) })).text();
  await fs.mkdir(CACHE, { recursive: true });
  await fs.writeFile(file, text);
  return text;
}
