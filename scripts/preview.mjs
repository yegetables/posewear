import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { catalogIndex, catalogNames, publishedSite, readCatalog } from './catalog-source.mjs';
import { onRequest } from '../functions/api/proxy.js';
import { localEngine, localRequest } from './local-engine.mjs';
import { lanCatalogNames, lanCatalogText, lanImage, lanThumb } from './lan-data.mjs';
import { updateReport } from './updates.mjs';
import { createMcp } from './mcp.mjs';
const engine = localEngine(process.env);

const root = fileURLToPath(new URL('../src/', import.meta.url));
const stagedPages = process.env.POSEWEAR_STAGING || fileURLToPath(new URL('../dist/', import.meta.url));
const release = new URL(publishedSite).origin;
// POSEWEAR_MEDIA_URL='-' keeps image paths relative so the LAN /lan/ routes serve them.
const media = process.env.POSEWEAR_MEDIA_URL === undefined ? 'https://pwimg.0vo.pro'
  : (process.env.POSEWEAR_MEDIA_URL === '-' ? '' : process.env.POSEWEAR_MEDIA_URL);
const port = Number(process.env.PORT || 8787);
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
  '.png':'image/png','.webmanifest':'application/manifest+json','.json':'application/json'};
const catalogs = catalogNames;
const LIB_LABELS = { poses:'姿势库', depths:'深度姿势', costumes:'服装库', outfits:'服装集', anime:'动画服装',
  portraits:'人像库', expressions:'表情库', hair:'发型库', dynasties:'历代服饰', scenes:'场景库',
  lights:'光影库', props:'道具库', furniture:'家具库', cinematics:'摄影与运镜' };
async function catalogItems(name) {
  // Upstream catalogs are bare JSON arrays; the LAN converters wrap them as {items}.
  const asItems = text => {
    if (!text) return null;
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : parsed.items || [];
  };
  let items = null;
  const lan = await lanCatalogText(name).catch(() => null);
  if (lan) { try { items = asItems(lan); } catch {} }
  if (!items) {
    const { data } = await publishedSnapshot();
    try { items = asItems(data.get(name)); } catch { items = null; }
  }
  // 18+ entries are hidden by the UI; keep the same rule for API consumers.
  return (items || []).filter(item => item && !item.a);
}
const mcp = createMcp({
  version: '1.0.0',
  loadLibraries: async () => {
    const lan = new Set(lanCatalogNames());
    const names = [...new Set([...catalogs, ...lan])];
    return Promise.all(names.map(async name => {
      const items = await catalogItems(name).catch(() => []);
      return { id: name, label: LIB_LABELS[name] || name, count: items.length, source: lan.has(name) ? 'local' : 'cdn', items };
    }));
  },
});
const servable = new Set([...catalogs, ...lanCatalogNames()]);
let snapshot;
const statNames = {poses:'pose',depths:'depth',costumes:'cos',anime:'ani',portraits:'por',expressions:'exp',
  hair:'hair',dynasties:'dyn',scenes:'scene',lights:'light',props:'prop',furniture:'furn'};
async function discover() {
  const index = await catalogIndex(process.env.POSEWEAR_CATALOG_URL || publishedSite);
  const data = new Map(), counts = {};
  for (let i = 0; i < catalogs.length; i += 4) {
    await Promise.all(catalogs.slice(i,i+4).map(async name => {
      let text, items;
      try {
        ({text, items} = await readCatalog(index,name));
      } catch (error) {
        // A catalog the upstream site does not publish (e.g. fork-only ones in
        // public mode) must not take the whole snapshot down.
        console.error('posewear: catalog ' + name + ' unavailable: ' + error.message);
        text = '{"items":[]}'; items = [];
      }
      const publicItems = items.filter(item => !item.a);
      const key = statNames[name];
      if (key) counts[key] = [publicItems.length, items.length];
      data.set(name,text);
    }));
  }
  return {data,counts};
}
function publishedSnapshot() {
  snapshot ??= discover().catch(error => { snapshot = undefined; throw error; });
  return snapshot;
}
function streamOut(res, body) {
  const stream = Readable.fromWeb(body);
  // Drop only the aborted response when upstream resets mid-stream instead of crashing the preview process.
  stream.on('error', () => { if (!res.writableEnded) res.destroy(); });
  res.on('error', () => {});
  stream.pipe(res);
}
async function remote(res, url, method, successStatus) {
  const r = await fetch(url, { method });
  const headers = {};
  for (const key of ['content-type','cache-control']) if (r.headers.has(key)) headers[key] = r.headers.get(key);
  res.writeHead(r.ok && successStatus ? successStatus : r.status, headers);
  if (r.body) streamOut(res, r.body); else res.end();
  return r.status;
}
const server = http.createServer(async (req,res) => {
  try {
    const currentPort = server.address().port;
    // LAN mode: POSEWEAR_HOSTS lists extra hostnames/IPs that may address this preview.
    const hostsRaw = (process.env.POSEWEAR_HOSTS || '').trim();
    const anyHost = hostsRaw === '*';
    const extraHosts = hostsRaw.split(',').map(h => h.trim()).filter(h => h && h !== '*')
      .flatMap(h => [h+':'+currentPort, h]);
    const allowedHosts = ['127.0.0.1:'+currentPort,'localhost:'+currentPort, ...extraHosts];
    if (!anyHost && !allowedHosts.includes(req.headers.host)) return res.writeHead(400).end();
    const u = new URL(req.url, 'http://'+req.headers.host);
    if (u.pathname === '/mcp') { await mcp.fetch(req, res); return; }
    if (u.pathname.startsWith('/api/local/')) {
      const controller = new AbortController();
      res.once('close',()=>{ if(!res.writableEnded) controller.abort(); });
      const request = new Request(u,{method:req.method,headers:req.headers,signal:controller.signal,
        ...(req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})});
      const reply = await localRequest(engine,request);
      res.writeHead(reply.status,Object.fromEntries(reply.headers));
      if(reply.body) streamOut(res, reply.body); else res.end();
      return;
    }
    if (u.pathname === '/api/proxy') {
      const request = new Request(u,{method:req.method,headers:req.headers,
        ...(req.method === 'POST' ? {body:Readable.toWeb(req),duplex:'half'} : {})});
      const response = await onRequest({request,env:process.env});
      res.writeHead(response.status,Object.fromEntries(response.headers));
      if (response.body) streamOut(res, response.body); else res.end();
      return;
    }
    if (u.pathname === '/api/updates') {
      const report = await updateReport(u.searchParams.get('force') === '1');
      res.writeHead(200, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
      res.end(JSON.stringify(report));
      return;
    }
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
    if (u.pathname.startsWith('/lan/outfit-thumb/')) {
      const thumb = await lanThumb(u.pathname).catch(error => {
        console.error('posewear: outfit thumb failed:', error.message);
        return null;
      });
      if (!thumb) return res.writeHead(404).end();
      res.writeHead(thumb.status, thumb.headers);
      streamOut(res, thumb.body);
      return;
    }
    if (u.pathname.startsWith('/lan/')) {
      const image = await lanImage(u.pathname);
      if (!image) return res.writeHead(404).end();
      if (!image.body) return res.writeHead(image.status || 404).end();
      res.writeHead(image.status, image.headers);
      streamOut(res, image.body);
      return;
    }
    const name = u.pathname.slice(1).replace(/\.json$/,'');
    if (u.pathname === '/'+name+'.json' && servable.has(name)) {
      const lan = await lanCatalogText(name).catch(error => {
        console.error('LAN catalog ' + name + ': ' + error.message);
        return null;
      });
      if (lan) { res.writeHead(200,{'content-type':mime['.json'],'cache-control':'no-cache'}).end(lan); return; }
      const {data} = await publishedSnapshot();
      res.writeHead(200,{'content-type':mime['.json'],'cache-control':'no-cache'}).end(data.get(name));
      return;
    }
    const forkOnly = new Set(['cinematics','outfits']);
    if (u.pathname === '/'+name+'.json' && !servable.has(name) && forkOnly.has(name)) {
      // Public mode keeps the upstream catalog set: fork-only collections are empty, not 404.
      return res.writeHead(200,{'content-type':mime['.json'],'cache-control':'no-cache'}).end('{"items":[]}');
    }
    const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    if (/^[a-zA-Z0-9.-]+$/.test(rel) && rel !== '.' && rel !== '..') {
      try {
        let content = await fs.readFile(path.join(root,rel));
        if (rel === 'index.html') {
          const {counts} = await publishedSnapshot().catch(() => ({counts: null}));
          if (counts) content = content.toString().replace(/<b data-stat="(\w+)"[^>]*>[^<]*<\/b>/g, (_,key) => {
            const [visible,total] = counts[key] || [0,0];
            return `<b data-stat="${key}" data-n="${visible}" data-na="${total}">${visible.toLocaleString('en-US')}</b>`;
          });
        }
        if (rel === 'index.html') {
          // Fork-only tabs (cinematic / outfit) only exist when their LAN source is enabled.
          const lanNames = new Set(lanCatalogNames());
          if (!lanNames.has('cinematics')) content = content.toString().replace(/<button[^>]*data-tab="cinematic"[\s\S]*?<\/button>/,'');
          if (!lanNames.has('outfits')) content = content.toString().replace(/<button[^>]*data-tab="outfit"[\s\S]*?<\/button>/,'');
        }
        if (rel === 'index.html' && engine) {
          const preset = engine.preset ? ' data-local-preset="1"' : '';
          content = content.toString().replace('<html ',`<html data-local-engine="${engine.name}"${preset} `);
        }
        if (rel === 'app.js' && media) content = content.toString().replace("const AH='';","const AH='"+media+"/';");
        if (rel === 'studio.js') {
          // Container deployments point the workbench at their own ComfyUI; empty keeps the field blank.
          const engineDefault = (process.env.POSEWEAR_DEFAULT_ENGINE || '').replace(/['\\]/g, '');
          content = content.toString().replace(/engineUrl: '[^']*'/, "engineUrl: '"+engineDefault+"'");
        }
        res.writeHead(200,{'content-type':mime[path.extname(rel)] || 'application/octet-stream','cache-control':'no-store'}).end(content);
        return;
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    // Static pages use the theme asset from the same build as their HTML.
    if (/^\/assets\/theme\.[0-9a-f]{10}\.js$/.test(u.pathname)) {
      try {
        const script = await fs.readFile(path.join(stagedPages,u.pathname));
        return res.writeHead(200,{'content-type':mime['.js']}).end(script);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await remote(res,release+u.pathname,req.method);
      return;
    }
    const seoRoute = /^\/(?:en|pose|costume|anime|portrait|tag)\/[\w/-]*$/.test(u.pathname);
    if (seoRoute) {
      try {
        const html = await fs.readFile(path.join(stagedPages,u.pathname,'index.html'));
        return res.writeHead(200,{'content-type':mime['.html'],'cache-control':'no-cache'}).end(html);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      }
    }
    if (seoRoute || /^\/[pcareysltf]\/(?:m|i)\/[\w.%-]+\.webp$/.test(u.pathname)) {
      await remote(res,release+u.pathname,req.method);
      return;
    }
    if ((req.headers.accept || '').includes('text/html')) {
      try {
        const html = await fs.readFile(path.join(stagedPages,'404.html'));
        return res.writeHead(404,{'content-type':mime['.html']}).end(html);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      // The published 404 document itself returns 200. Keep the unknown route a 404.
      await remote(res,release+'/404.html',req.method,404);
      return;
    }
    res.writeHead(404).end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(502,{'content-type':'text/plain; charset=utf-8'});
    res.end('Preview unavailable: '+error.message);
  }
});
server.listen(port,process.env.POSEWEAR_BIND || '127.0.0.1',() => console.log('PoseWear: http://'+((process.env.POSEWEAR_BIND||'127.0.0.1')==='0.0.0.0'?'<lan-ip>':(process.env.POSEWEAR_BIND||'127.0.0.1'))+':'+server.address().port+'/'));
