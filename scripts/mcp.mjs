// Minimal Streamable-HTTP MCP server (JSON-RPC 2.0), no dependencies.
// Endpoint: POST /mcp  — works with any MCP client that supports "http" transport.
// Tools are read-only: browse libraries, search items, fetch details, assemble a
// reference brief that can be pasted into any image model / ComfyUI workflow.
import { randomUUID } from 'node:crypto';

const PROTOCOL = '2025-06-18';

const TOOLS = [
  {
    name: 'list_libraries',
    description: '列出本站可用的素材库（含条数与来源：本地素材源或官方 CDN）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'search_items',
    description: '在某个素材库里按关键词与筛选条件搜索条目，返回精简结果（含缩略图绝对地址）。',
    inputSchema: {
      type: 'object',
      properties: {
        library: { type: 'string', description: '库 id，例如 portraits / costumes / poses / hair / outfits / cinematics / scenes' },
        query: { type: 'string', description: '关键词，匹配标题、分类、标签与提示词' },
        filters: {
          type: 'object',
          description: '精确筛选，键名同条目字段，例如 {"st":"空气刘海","len":"中长发","cat":"街头"}',
          additionalProperties: { type: 'string' },
        },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
      required: ['library'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_item',
    description: '按 id 取单条素材的完整信息：标题、分类、提示词、可复制标签、全部图片地址、多角度/分栏等。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '条目 id，可直接用 search_items 返回的 id' },
        library: { type: 'string', description: '可选，限定在某个库内查找' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_filters',
    description: '列出某个库可用的筛选键、可选值与计数，便于构造 search_items 的 filters。',
    inputSchema: {
      type: 'object',
      properties: { library: { type: 'string' } },
      required: ['library'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'build_brief',
    description: '把选中的素材拼成一份可直接喂给图像模型的参考简报（人物 / 服装 / 姿势 / 表情 / 发型 / 场景 / 画面语言 + 图片顺序）。',
    inputSchema: {
      type: 'object',
      properties: {
        portrait: { type: 'string', description: '人像条目 id（脸、肤色、身材的基准）' },
        garment: { type: 'string', description: '服装条目 id（costumes / outfits / anime / dynasties）' },
        pose: { type: 'string', description: '姿势条目 id' },
        expression: { type: 'string', description: '表情条目 id' },
        hair: { type: 'string', description: '发型条目 id（会覆盖人像自带发型）' },
        scene: { type: 'string', description: '场景条目 id' },
        cinematic: { type: 'string', description: '摄影/画面语言条目 id' },
        extra: { type: 'array', items: { type: 'string' }, description: '其他参考条目 id（光影、道具、家具等）' },
        note: { type: 'string', description: '额外的自然语言要求' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

const plural = { costume: 'costumes', portrait: 'portraits', pose: 'poses', hair: 'hair', cinematic: 'cinematics', outfit: 'outfits' };
const singular = Object.fromEntries(Object.entries(plural).map(([k, v]) => [v, k]));

// Text fields worth searching; everything else in an item is an id or an URL.
const TEXT_FIELDS = ['ti', 'zh', 'en', 'ja', 'kw', 'cat', 'sec', 'len', 'st', 'bang', 'form', 'up', 'col', 'emo', 'int', 'parts', 'formula', 'styles'];
const FILTER_LABELS = {
  cat: '分类', sec: '类型', len: '发长', st: '发型', bang: '刘海', form: '外形', up: '束发',
  col: '发色', emo: '情绪', int: '强度', item: '单品', line: '场景线', gender: '性别',
};

const textOf = value => (value == null ? '' : Array.isArray(value) ? value.join(' ') : typeof value === 'object' ? Object.values(value).join(' ') : String(value));

function matches(item, filters) {
  for (const [key, want] of Object.entries(filters || {})) {
    if (!want) continue;
    if (!textOf(item[key]).includes(String(want))) return false;
  }
  return true;
}

const pick = (item, origin) => ({
  id: item.id,
  no: item.no,
  title: item.ti || item.zh || item.id,
  type: item.cat || item.sec || item.emo || '',
  tags: [item.len, item.st, item.bang, item.form, item.up, item.col, item.formula].filter(Boolean).join(' · '),
  prompt_zh: item.zh || '',
  thumb: absolute(item.t || item.m || '', origin),
  image: absolute(item.i || item.o || item.t || '', origin),
});

const absolute = (url, origin) => (!url ? '' : url.startsWith('http') ? url : origin + url);

function callTool(name, args, ctx) {
  switch (name) {
    case 'list_libraries':
      return ctx.libraries();
    case 'search_items': {
      const { library, query = '', filters = {}, limit = 20, offset = 0 } = args || {};
      const items = ctx.items(library);
      if (!items) throw new Error('unknown library: ' + library + '（可用：' + ctx.names().join(', ') + '）');
      const needle = String(query).trim().toLowerCase();
      const hits = items.filter(item =>
        matches(item, filters) && (!needle || TEXT_FIELDS.some(key => textOf(item[key]).toLowerCase().includes(needle))));
      return {
        library, total: items.length, matched: hits.length, offset, limit,
        items: hits.slice(offset, offset + limit).map(item => pick(item, ctx.origin)),
      };
    }
    case 'get_item': {
      const { id, library } = args || {};
      const names = library ? [library] : ctx.names();
      for (const name of names) {
        const found = (ctx.items(name) || []).find(item => item.id === id || item.no === id);
        if (!found) continue;
        const angles = Array.isArray(found.angles) ? found.angles.map(a => ({ label: a.l || a.label || '', image: absolute(a.i || a.o || a.t || '', ctx.origin) })) : [];
        return {
          library: name,
          id: found.id,
          no: found.no,
          title: found.ti || found.zh || found.id,
          category: found.cat || found.sec || '',
          prompt_zh: found.zh || '',
          prompt_en: found.en || '',
          tags: found.kw || '',
          style: found.formula || '',
          parts: found.parts || undefined,
          thumb: absolute(found.t || found.m || '', ctx.origin),
          image: absolute(found.i || found.o || '', ctx.origin),
          angles,
        };
      }
      throw new Error('item not found: ' + id);
    }
    case 'list_filters': {
      const items = ctx.items(args?.library);
      if (!items) throw new Error('unknown library: ' + args?.library);
      const out = {};
      for (const key of Object.keys(FILTER_LABELS)) {
        const counter = new Map();
        for (const item of items) for (const value of String(textOf(item[key])).split(/[ ，,·]+/).filter(Boolean)) counter.set(value, (counter.get(value) || 0) + 1);
        if (counter.size > 1) out[key] = { label: FILTER_LABELS[key], values: Object.fromEntries([...counter].sort((a, b) => b[1] - a[1])) };
      }
      return { library: args.library, total: items.length, filters: out };
    }
    case 'build_brief': {
      const roles = [
        ['portrait', '人物'], ['garment', '服装'], ['pose', '姿势'], ['expression', '表情'],
        ['hair', '发型'], ['scene', '场景'], ['cinematic', '画面语言'],
      ];
      const lines = [];
      const used = [];
      let index = 1;
      const take = (label, id) => {
        if (!id) return;
        const hit = ctx.find(id);
        if (!hit) throw new Error('item not found: ' + id);
        used.push({ label, key: plural[hit.library] || hit.library, item: hit.item });
        lines.push(`${index++}. ${label}：${hit.item.ti || hit.item.zh || hit.item.id}${hit.item.zh && hit.item.zh !== hit.item.ti ? ' — ' + hit.item.zh : ''}`);
      };
      for (const [key, label] of roles) take(label, args?.[key]);
      for (const id of args?.extra || []) take('其他参考', id);
      if (!used.length) throw new Error('至少要给一个素材 id');
      const hasHair = used.some(row => row.key === 'hair');
      const brief = [
        '## 参考素材（按顺序作为 Image 1..N）',
        ...lines,
        '',
        '## 要求',
        `- 保持人物面部、身份特征${hasHair ? '' : '、发型'}、肤色与身材比例不变，服装、姿态、场景按上述参考图迁移。`,
        '- 只迁移指定属性：表情参考只迁移神态，保留五官与脸型；服装参考只迁移款式与材质。',
        '- 输出为单张高质量照片级图像，构图与画面语言参考最后一张。',
        args?.note ? '- ' + args.note : '',
        '',
        '## 图片顺序',
        used.map((row, i) => `${i + 1}. ${row.label} ${row.item.id} ${absolute(row.item.i || row.item.o || row.item.t || '', ctx.origin)}`).join('\n'),
      ].filter(Boolean).join('\n');
      return { brief, items: used.map(row => ({ role: row.label, library: row.key, id: row.item.id, title: row.item.ti || row.item.zh || '' })) };
    }
    default:
      throw new Error('unknown tool: ' + name);
  }
}

export function createMcp({ version = 'dev', loadLibraries }) {
  // loadLibraries() -> [{id,label,count,source}] and must also expose item arrays.
  const cache = { at: 0, libraries: null, items: new Map() };

  async function refresh() {
    if (Date.now() - cache.at < 60000) return cache;
    const libraries = await loadLibraries();
    cache.libraries = libraries;
    cache.items = new Map(libraries.map(lib => [lib.id, lib.items || []]));
    cache.at = Date.now();
    return cache;
  }

  function itemsOf(name) {
    if (!name) return null;
    const key = plural[name] || name;
    return cache.items.has(key) ? cache.items.get(key) : (cache.items.has(name) ? cache.items.get(name) : null);
  }

  async function handle(method, params, origin) {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: params?.protocolVersion || PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'posewear', version },
          instructions: 'PoseWear 素材库：先 list_libraries 看有哪些库，再 search_items 找条目，最后 build_brief 拼参考简报；图片地址可直接传给生图模型。',
        };
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: TOOLS };
      case 'tools/call': {
        const name = params?.name;
        await refresh();
        const ctx = {
          origin,
          libraries: () => ({ libraries: cache.libraries.map(({ id, label, count, source }) => ({ id, label, count, source })) }),
          names: () => cache.libraries.map(lib => lib.id),
          items: itemsOf,
          find: id => {
            for (const lib of cache.libraries) {
              const item = (lib.items || []).find(row => row.id === id || row.no === id);
              if (item) return { library: lib.id, item };
            }
            return null;
          },
        };
        const result = await callTool(name, params?.arguments || {}, ctx);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
      case 'resources/list':
        return { resources: [] };
      case 'prompts/list':
        return { prompts: [] };
      default: {
        const error = new Error('method not found: ' + method);
        error.code = -32601;
        throw error;
      }
    }
  }

  return {
    async fetch(req, res) {
      const origin = (process.env.POSEWEAR_PUBLIC_URL || (req.headers['x-forwarded-proto'] ? req.headers['x-forwarded-proto'] + '://' : 'http://') + (req.headers['x-forwarded-host'] || req.headers.host || 'localhost')).replace(/\/+$/, '');
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', 'content-type, mcp-session-id, accept, authorization');
      res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
      if (req.method === 'GET') {
        // No server-initiated SSE stream: clients can stay on POST-only mode.
        res.writeHead(405, { allow: 'POST', 'content-type': 'text/plain' }).end('POST JSON-RPC to /mcp');
        return;
      }
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }).end(); return; }
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 1e6) { res.writeHead(413).end(); return; } }
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
      const batch = Array.isArray(payload);
      const calls = batch ? payload : [payload];
      const replies = [];
      for (const call of calls) {
        const { id, method, params } = call || {};
        const notification = id === undefined || id === null;
        try {
          if (notification) {
            // notifications/initialized and friends: acknowledge silently.
            continue;
          }
          const result = await handle(method, params, origin);
          replies.push({ jsonrpc: '2.0', id, result });
        } catch (error) {
          if (notification) continue;
          replies.push({ jsonrpc: '2.0', id, error: { code: error.code || -32603, message: error.message } });
        }
      }
      if (!replies.length) { res.writeHead(202).end(); return; }
      if (!batch) {
        res.setHeader('mcp-session-id', req.headers['mcp-session-id'] || randomUUID());
      }
      json(res, 200, batch ? replies : replies[0]);
    },
  };
}

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
}
