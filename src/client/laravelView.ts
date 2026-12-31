// HTML of the Laravel dashboard webview. The page renders state the extension posts to it and posts back the
// buttons and rows the user clicks. Kept free of VS Code imports so it can be previewed in a browser.

export interface DashboardOptions {
  cspSource: string;
  nonce: string;
  /** State to render before the first message arrives, for previews. */
  initial?: unknown;
}

const ICONS: Record<string, string> = {
  refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"/>',
  play: '<path d="M5 3.5v9l7-4.5z"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1"/>',
  db: '<ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',
  terminal: '<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M5 7l2 1.5L5 10M8.5 10.5H11"/>',
  wand: '<path d="M3 13l7-7M9 3v2M12 6h2M11.5 3.5l1-1M5 3l.5 1.5M3 5.5l1.5.5"/>',
  search: '<circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/>',
  broom: '<path d="M10 2l-3 6M4 9h6l1 5H3z"/>',
  gear: '<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
};
const icon = (n: string) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[n]}</svg>`;

export function dashboardHtml(o: DashboardOptions): string {
  const initial = o.initial === undefined ? 'null' : JSON.stringify(o.initial).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${o.cspSource} 'nonce-${o.nonce}'; script-src 'nonce-${o.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${o.nonce}">
  :root { --border: var(--vscode-panel-border, #8884); --muted: var(--vscode-descriptionForeground, #999); }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 0 12px 16px; font: var(--vscode-font-size, 13px)/1.45 var(--vscode-font-family, system-ui, sans-serif); color: var(--vscode-foreground, #ccc); background: var(--vscode-panel-background, #1e1e1e); }
  svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  button { font: inherit; color: inherit; background: none; border: 1px solid transparent; border-radius: 3px; padding: 3px 7px; display: inline-flex; align-items: center; gap: 5px; cursor: pointer; white-space: nowrap; }
  button:hover { background: var(--vscode-toolbar-hoverBackground, #ffffff1a); }
  button:focus-visible, input:focus-visible, select:focus-visible, tr:focus-visible, .card:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }
  button:disabled { opacity: .5; cursor: default; }
  header { display: flex; align-items: center; gap: 10px; padding: 8px 0 6px; flex-wrap: wrap; }
  header h1 { font-size: 13px; font-weight: 600; margin: 0; display: flex; align-items: center; gap: 6px; }
  header h1 .logo { color: #f05340; }
  header .version { color: var(--muted); font-weight: 400; }
  select, input { font: inherit; color: var(--vscode-input-foreground, inherit); background: var(--vscode-input-background, #3c3c3c); border: 1px solid var(--vscode-input-border, transparent); border-radius: 2px; padding: 3px 6px; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 2px; padding: 2px 0 10px; border-bottom: 1px solid var(--border); }
  .toolbar .spacer { flex: 1; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; margin: 12px 0; }
  .card { border: 1px solid var(--border); border-radius: 4px; padding: 8px 10px; text-align: left; display: block; width: 100%; }
  .card .label { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
  .card .value { font-size: 20px; font-weight: 600; margin: 2px 0; }
  .card .sub { font-size: 12px; color: var(--muted); }
  .card.active { border-color: var(--vscode-focusBorder, #007fd4); }
  .warn { color: var(--vscode-editorWarning-foreground, #cca700); }
  .err { color: var(--vscode-errorForeground, #f48771); }
  .ok { color: var(--vscode-testing-iconPassed, #73c991); }
  .notice { border: 1px solid var(--border); border-left: 3px solid var(--vscode-editorWarning-foreground, #cca700); border-radius: 3px; padding: 6px 10px; margin: 0 0 12px; }
  .notice.error { border-left-color: var(--vscode-errorForeground, #f48771); }
  .notice code, td code { font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; }
  .tabs { display: flex; gap: 14px; border-bottom: 1px solid var(--border); margin-bottom: 8px; }
  .tabs button { border-radius: 0; padding: 4px 0; border-bottom: 2px solid transparent; }
  .tabs button:hover { background: none; color: var(--vscode-foreground); }
  .tabs button[aria-selected="true"] { border-bottom-color: var(--vscode-panelTitle-activeBorder, #e7e7e7); }
  .tabs .count { color: var(--muted); }
  .filter { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
  .filter input { flex: 1; max-width: 420px; }
  .filter .muted { color: var(--muted); font-size: 12px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); padding: 4px 8px; border-bottom: 1px solid var(--border); }
  td { padding: 3px 8px; vertical-align: top; overflow-wrap: anywhere; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }
  .method { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; font-weight: 600; white-space: nowrap; }
  .m-GET { color: #4fc1ff; } .m-POST { color: #73c991; } .m-PUT, .m-PATCH { color: #cca700; } .m-DELETE { color: #f48771; } .m-ANY { color: #c586c0; }
  .muted { color: var(--muted); }
  .empty { color: var(--muted); padding: 24px 0; text-align: center; }
  .loading { color: var(--muted); padding: 32px 0; text-align: center; }
  ul.plain { list-style: none; margin: 0; padding: 0; }
  ul.plain li { padding: 3px 8px; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; }
</style>
</head>
<body>
<div id="app"><div class="loading">Loading Laravel application…</div></div>
<script nonce="${o.nonce}">
(() => {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage() {}, getState() {}, setState() {} };
  const ICON = ${JSON.stringify(Object.fromEntries(Object.keys(ICONS).map((k) => [k, icon(k)])))};
  const LIMIT = 300;
  let state = ${initial};
  let ui = Object.assign({ tab: 'routes', query: '' }, vscode.getState() || {});
  const app = document.getElementById('app');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const post = (msg) => vscode.postMessage(msg);
  const save = () => vscode.setState(ui);

  function btn(cmd, ic, label, title, disabled) {
    return '<button data-cmd="' + cmd + '"' + (title ? ' title="' + esc(title) + '"' : '') + (disabled ? ' disabled' : '') + '>' + ICON[ic] + '<span>' + esc(label) + '</span></button>';
  }
  function card(tab, label, value, sub, cls) {
    return '<button class="card' + (ui.tab === tab ? ' active' : '') + '" data-tab="' + tab + '"><div class="label">' + label + '</div><div class="value">' + esc(value) + '</div><div class="sub ' + (cls || '') + '">' + sub + '</div></button>';
  }

  function render() {
    if (!state) return;
    const d = state.data;
    const busy = state.loading;
    let h = '<header><h1><span class="logo">' + LOGO + '</span>' + esc(d ? d.name : 'Laravel') + (d && d.version ? ' <span class="version">Laravel ' + esc(d.version) + '</span>' : '') + '</h1>';
    if (state.apps.length > 1) {
      h += '<select id="app-select" aria-label="Laravel application">' + state.apps.map((a) => '<option value="' + esc(a.root) + '"' + (a.root === state.active ? ' selected' : '') + '>' + esc(a.name) + '</option>').join('') + '</select>';
    }
    h += '</header><div class="toolbar">';
    h += btn('refresh', 'refresh', busy ? 'Refreshing…' : 'Refresh', 'Reload routes, migrations and commands', busy);
    h += state.server ? btn('serve', 'stop', 'Stop Server', 'Stop php artisan serve') : btn('serve', 'play', 'Start Server', 'Run php artisan serve in a terminal');
    h += btn('migrate', 'db', 'Migrate', 'php artisan migrate');
    h += btn('artisan', 'terminal', 'Run Artisan Command…');
    h += btn('make', 'wand', 'Make…', 'Generate a model, controller, migration…');
    h += btn('routes', 'search', 'Route Search…');
    h += btn('clear', 'broom', 'Clear Caches', 'php artisan optimize:clear');
    h += '<span class="spacer"></span>' + btn('settings', 'gear', 'Settings', 'Laravel settings (artisan command, PHP binary, Sail…)');
    h += '</div>';

    if (!d) {
      app.innerHTML = h + '<div class="loading">' + (state.error ? '<span class="err">' + esc(state.error) + '</span>' : 'Loading Laravel application…') + '</div>';
      return;
    }

    const pending = d.migrations.filter((m) => m.ran === false).length;
    const migSub = d.migrationsError ? '<span class="warn">database unavailable</span>' : pending ? '<span class="warn">' + pending + ' pending, click Migrate</span>' : '<span class="ok">all ran</span>';
    h += '<div class="cards">';
    h += card('routes', 'Routes', d.routes.length, d.routesSource === 'files' ? 'read from route files' : 'from route:list');
    h += card('models', 'Models', d.models.length, esc(modelDirs(d.models)));
    h += card('migrations', 'Migrations', d.migrations.length, migSub);
    h += card('commands', 'Artisan commands', d.commandsError ? 'n/a' : d.commands.length, d.commandsError ? '<span class="err">artisan failed</span>' : 'run a command');
    h += '<button class="card" data-cmd="serve"><div class="label">Server</div><div class="value">' + (state.server ? 'Running' : 'Stopped') + '</div><div class="sub">' + (state.server ? esc(state.server) : 'php artisan serve') + '</div></button>';
    h += '</div>';

    const problems = [];
    if (d.routesError) problems.push(['error', '<b>route:list failed</b>, so routes were read from the route files instead. ' + esc(d.routesError)]);
    if (d.migrationsError) problems.push(['error', '<b>migrate:status failed</b>, so migration status is unknown. ' + esc(d.migrationsError)]);
    if (d.commandsError) problems.push(['error', '<b>artisan list failed.</b> ' + esc(d.commandsError) + ' Check the <code>phpilot.laravel.artisanCommand</code> setting (a different PHP binary or Sail).']);
    if (d.warnings.length) problems.push(['', '<b>PHP printed ' + d.warnings.length + ' warning' + (d.warnings.length > 1 ? 's' : '') + '</b> (ignored, see the Warnings tab). Your PHP may be newer than this Laravel version supports.']);
    h += problems.map(([cls, html]) => '<div class="notice ' + cls + '">' + html + '</div>').join('');

    const tabs = [['routes', 'Routes', d.routes.length], ['migrations', 'Migrations', d.migrations.length], ['models', 'Models', d.models.length], ['commands', 'Commands', d.commands.length]];
    if (d.warnings.length) tabs.push(['warnings', 'Warnings', d.warnings.length]);
    if (!tabs.some((t) => t[0] === ui.tab)) ui.tab = 'routes';
    h += '<div class="tabs" role="tablist">' + tabs.map(([id, label, n]) => '<button role="tab" data-tab="' + id + '" aria-selected="' + (ui.tab === id) + '">' + label + ' <span class="count">' + n + '</span></button>').join('') + '</div>';
    h += '<div id="tab">' + tabBody(d) + '</div>';
    app.innerHTML = h;
    const q = document.getElementById('q');
    if (q && ui.focusQuery) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  }

  function modelDirs(models) {
    const dirs = [...new Set(models.map((m) => m.split('/').slice(0, -1).join('/')))];
    return dirs.length === 1 ? dirs[0] : dirs.length ? dirs.length + ' folders' : 'none found';
  }

  function matches(text, query) {
    const words = query.toLowerCase().split(/\\s+/).filter(Boolean);
    const t = text.toLowerCase();
    return words.every((w) => t.includes(w));
  }

  function filterBox(placeholder, shown, total) {
    return '<div class="filter"><input id="q" type="search" placeholder="' + placeholder + '" value="' + esc(ui.query) + '" aria-label="' + placeholder + '"><span class="muted">' + (shown < total ? shown + ' of ' + total : total) + '</span></div>';
  }

  function tabBody(d) {
    if (ui.tab === 'routes') {
      const hits = [];
      d.routes.forEach((r, i) => { if (matches(r.method + ' ' + r.uri + ' ' + r.name + ' ' + r.action, ui.query)) hits.push(i); });
      let h = filterBox('Filter by URI, name, method or controller', hits.length, d.routes.length);
      if (!hits.length) return h + '<div class="empty">No routes match.</div>';
      h += '<table><thead><tr><th>Method</th><th>URI</th><th>Name</th><th>Action</th></tr></thead><tbody>';
      for (const i of hits.slice(0, LIMIT)) {
        const r = d.routes[i];
        const m = r.method.split('|')[0];
        h += '<tr tabindex="0" data-route="' + i + '"><td class="method m-' + esc(m) + '">' + esc(r.method.replace('|HEAD', '')) + '</td><td><code>' + esc(r.uri) + '</code></td><td>' + esc(r.name) + '</td><td class="muted">' + esc(shortAction(r.action)) + '</td></tr>';
      }
      h += '</tbody></table>';
      if (hits.length > LIMIT) h += '<div class="empty">Showing the first ' + LIMIT + '. Type to narrow the list.</div>';
      return h;
    }
    if (ui.tab === 'migrations') {
      if (!d.migrations.length) return '<div class="empty">No migrations in database/migrations.</div>';
      let h = '<table><thead><tr><th>Status</th><th>Migration</th><th>Batch</th></tr></thead><tbody>';
      for (const m of [...d.migrations].reverse()) {
        const st = m.ran === undefined ? '<span class="muted">unknown</span>' : m.ran ? '<span class="ok">Ran</span>' : '<span class="warn">Pending</span>';
        h += '<tr tabindex="0" data-migration="' + esc(m.name) + '"><td>' + st + '</td><td><code>' + esc(m.name) + '</code></td><td class="muted">' + esc(m.batch || '') + '</td></tr>';
      }
      return h + '</tbody></table>';
    }
    if (ui.tab === 'models') {
      const hits = d.models.filter((m) => matches(m, ui.query));
      let h = filterBox('Filter models', hits.length, d.models.length);
      h += '<table><thead><tr><th>Model</th><th>File</th></tr></thead><tbody>';
      for (const m of hits.slice(0, LIMIT)) h += '<tr tabindex="0" data-model="' + esc(m) + '"><td>' + esc(m.split('/').pop().replace(/\\.php$/, '')) + '</td><td class="muted"><code>' + esc(m) + '</code></td></tr>';
      return h + '</tbody></table>';
    }
    if (ui.tab === 'commands') {
      if (d.commandsError) return '<div class="empty">artisan list failed.</div>';
      const hits = d.commands.filter((c) => matches(c.name + ' ' + c.description, ui.query));
      let h = filterBox('Filter commands', hits.length, d.commands.length);
      h += '<table><thead><tr><th>Command</th><th>Description</th></tr></thead><tbody>';
      for (const c of hits.slice(0, LIMIT)) h += '<tr tabindex="0" data-command="' + esc(c.name) + '"><td><code>' + esc(c.name) + '</code></td><td class="muted">' + esc(c.description) + '</td></tr>';
      return h + '</tbody></table>';
    }
    return '<ul class="plain">' + d.warnings.map((w) => '<li class="warn">' + esc(w) + '</li>').join('') + '</ul>';
  }

  function shortAction(a) {
    const at = a.lastIndexOf('@');
    const cls = (at >= 0 ? a.slice(0, at) : a).split('\\\\').pop();
    return at >= 0 ? cls + '@' + a.slice(at + 1) : cls;
  }

  const LOGO = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4l4-2 4 2v5l4-2V5l-4-2M6 2v9l4 2 4-2M2 4v7l4 2M6 6L2 4M10 9l-4-2"/></svg>';

  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-cmd],[data-tab],[data-route],[data-model],[data-migration],[data-command]');
    if (!el) return;
    if (el.dataset.tab) { ui.tab = el.dataset.tab; ui.query = ''; ui.focusQuery = false; save(); render(); return; }
    if (el.dataset.cmd) post({ type: 'command', command: el.dataset.cmd });
    else if (el.dataset.route) post({ type: 'openRoute', index: Number(el.dataset.route) });
    else if (el.dataset.model) post({ type: 'openFile', path: el.dataset.model });
    else if (el.dataset.migration) post({ type: 'openMigration', name: el.dataset.migration });
    else if (el.dataset.command) post({ type: 'command', command: 'artisan', name: el.dataset.command });
  });
  app.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('tr[tabindex]')) e.target.click();
  });
  app.addEventListener('input', (e) => {
    if (e.target.id !== 'q') return;
    ui.query = e.target.value; ui.focusQuery = true; save();
    document.getElementById('tab').innerHTML = tabBody(state.data);
    const q = document.getElementById('q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
  });
  app.addEventListener('change', (e) => {
    if (e.target.id === 'app-select') post({ type: 'select', root: e.target.value });
  });
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'state') { state = e.data.state; render(); }
    if (e.data && e.data.type === 'search') { ui.tab = 'routes'; ui.query = e.data.query || ''; ui.focusQuery = true; save(); render(); }
  });
  render();
  post({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
