'use strict';
(()=>{
  const $ = s => document.querySelector(s);
  const list = $('#updList'), btn = $('#updCheck'), hint = $('#updHint'), time = $('#updTime');
  if (!list || !btn) return;

  const BADGE = {
    new: ['有新提交', 'bad'],
    current: ['已是最新', 'ok'],
    unknown: ['无法检测', 'warn'],
    local: ['本地打包', 'dim'],
    cdn: ['CDN 实时', 'dim'],
  };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const day = iso => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getMonth() + 1}/${d.getDate()}`;
  };
  const link = (url, text) =>
    url ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(text || url)}</a>` : esc(text || '');

  function detail(item) {
    const s = item.source || {};
    const rows = [
      ['来源站点', (s.site ? link(s.site) : '') + (s.siteNote ? ` <i class="upd-dim">${esc(s.siteNote)}</i>` : '')],
      ['来源项目', link(s.project)],
      ['作者 / 版权', [s.author, s.license].filter(Boolean).map(esc).join(' · ')],
      ['条目', esc(s.count)],
      ['本地快照', s.snapshot ? `<code>${esc(s.snapshot)}</code>` : '不落本地'],
      ['说明', esc(s.note)],
    ].filter(([, value]) => value);
    if (!rows.length) return '';
    return `<details class="upd-more"><summary>查看详情</summary><dl class="upd-dl">` +
      rows.map(([key, value]) => `<dt>${esc(key)}</dt><dd>${value}</dd>`).join('') +
      `</dl></details>`;
  }

  function row(item) {
    const [text, tone] = BADGE[item.status] || ['未知', 'warn'];
    const bits = [];
    if (item.localAt) bits.push('本地 ' + day(item.localAt));
    if (item.remoteAt) bits.push('上游 ' + day(item.remoteAt) + (item.sha ? ' · ' + item.sha : ''));
    if (!bits.length && item.note) bits.push(item.note);
    const title = [item.message, item.upstream, item.note].filter(Boolean).join('\n');
    const body = `<b>${esc(item.label)}</b><span class="upd-meta">${esc(bits.join(' '))}</span><em class="upd-st ${tone}">${text}</em>`;
    const head = item.url
      ? `<a class="upd-row" href="${esc(item.url)}" target="_blank" rel="noreferrer" title="${esc(title)}">${body}</a>`
      : `<span class="upd-row" title="${esc(title)}">${body}</span>`;
    return `<section class="upd-item">${head}${detail(item)}</section>`;
  }

  async function run(force) {
    btn.disabled = true;
    hint.textContent = '正在比对…';
    try {
      const response = await fetch('/api/updates' + (force ? '?force=1' : ''), {cache: 'no-store'});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const report = await response.json();
      const items = report.items || [];
      list.innerHTML = items.map(row).join('');
      list.hidden = false;
      const c = report.counts || {};
      const parts = [];
      if (c.new) parts.push(`${c.new} 个有更新`);
      if (c.current) parts.push(`${c.current} 个已最新`);
      if (c.unknown) parts.push(`${c.unknown} 个无法检测`);
      const cdnN = (c.cdn || 0) + (c.local || 0);
      if (cdnN) parts.push(`${cdnN} 个不走仓库`);
      hint.textContent = parts.length ? parts.join(' · ') : '没有结果';
      time.textContent = '检测于 ' + new Date(report.checkedAt).toLocaleTimeString();
      time.hidden = false;
    } catch (error) {
      hint.textContent = '检测失败：' + error.message;
    } finally {
      btn.disabled = false;
    }
  }

  btn.addEventListener('click', () => run(true));
  document.getElementById('updateMenu')?.addEventListener('toggle', e => {
    if (e.target.open && list.hidden) run(false);
  });
})();
