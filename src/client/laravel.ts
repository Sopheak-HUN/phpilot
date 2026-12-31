// Laravel support: detects Laravel apps in the workspace, shows the Laravel panel and its commands, and completes
// and resolves route, view, config and env names in PHP and Blade files.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as L from './laravelData';
import { dashboardHtml } from './laravelView';

const VIEW_ID = 'phpilot.laravel.dashboard';

interface App {
  root: string;
  name: string;
  data?: L.AppData;
  loading?: Promise<void>;
  error?: string;
  config?: L.Located[];
  views?: L.Located[];
  env?: L.Located[];
  fileRoutes?: L.Route[];
}

export function activateLaravel(context: vscode.ExtensionContext): void {
  new Laravel(context);
}

class Laravel {
  private apps = new Map<string, App>();
  private active: string | undefined;
  private view: vscode.WebviewView | undefined;
  private servers = new Map<string, vscode.Terminal>();
  private terminals = new Map<string, vscode.Terminal>();
  private readonly output = vscode.window.createOutputChannel('PHPilot: Laravel');
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);

  constructor(private readonly context: vscode.ExtensionContext) {
    const cmd = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(`phpilot.laravel.${id}`, fn);
    const selector: vscode.DocumentSelector = [{ language: 'php' }, { language: 'blade' }, { pattern: '**/*.blade.php' }];
    context.subscriptions.push(
      this.output,
      this.status,
      vscode.window.registerWebviewViewProvider(VIEW_ID, { resolveWebviewView: (v) => this.resolve(v) }, { webviewOptions: { retainContextWhenHidden: true } }),
      cmd('refresh', () => this.withApp((a) => this.load(a, true))),
      cmd('serve', () => this.withApp((a) => this.toggleServer(a))),
      cmd('migrate', () => this.withApp((a) => this.migrate(a))),
      cmd('artisan', (name?: string) => this.withApp((a) => this.runArtisan(a, typeof name === 'string' ? name : undefined))),
      cmd('make', () => this.withApp((a) => this.make(a))),
      cmd('routeSearch', () => this.withApp((a) => this.routeSearch(a))),
      cmd('clearCaches', () => this.withApp((a) => this.clearCaches(a))),
      cmd('openDashboard', () => vscode.commands.executeCommand(`${VIEW_ID}.focus`)),
      vscode.languages.registerCompletionItemProvider(selector, { provideCompletionItems: (d, p) => this.complete(d, p) }, "'", '"', '.', ':'),
      vscode.languages.registerDefinitionProvider(selector, { provideDefinition: (d, p) => this.definition(d, p) }),
      vscode.window.onDidCloseTerminal((t) => {
        for (const map of [this.servers, this.terminals]) for (const [k, v] of map) if (v === t) map.delete(k);
        this.post();
      }),
      vscode.workspace.onDidSaveTextDocument((d) => this.invalidate(d.uri)),
      vscode.workspace.onDidCreateFiles((e) => e.files.forEach((f) => this.invalidate(f))),
      vscode.workspace.onDidDeleteFiles((e) => e.files.forEach((f) => this.invalidate(f))),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.detect()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('phpilot.laravel')) void this.detect().then(() => this.withApp((a) => this.load(a, true), false));
      }),
      vscode.window.onDidChangeActiveTextEditor((e) => {
        const app = e && this.appFor(e.document.uri);
        if (app && app.root !== this.active) {
          this.active = app.root;
          void this.load(app);
        }
      }),
    );
    void this.detect();
  }

  // ---------------------------------------------------------------- detection and loading

  private get artisanCommand(): string {
    return vscode.workspace.getConfiguration('phpilot.laravel').get<string>('artisanCommand') || 'php artisan';
  }

  private async detect(): Promise<void> {
    const enabled = vscode.workspace.getConfiguration('phpilot.laravel').get<boolean>('enable', true);
    const roots = new Set<string>();
    if (enabled) {
      for (const f of vscode.workspace.workspaceFolders ?? []) if (f.uri.scheme === 'file') roots.add(f.uri.fsPath);
      const found = await vscode.workspace.findFiles('**/artisan', '{**/vendor/**,**/node_modules/**,**/storage/**}', 50);
      for (const u of found) roots.add(path.dirname(u.fsPath));
    }
    const laravel = [...roots].filter(L.isLaravelRoot).sort();
    for (const root of [...this.apps.keys()]) if (!laravel.includes(root)) this.apps.delete(root);
    for (const root of laravel) if (!this.apps.has(root)) this.apps.set(root, { root, name: path.basename(root) });
    if (!this.active || !this.apps.has(this.active)) {
      const editor = vscode.window.activeTextEditor;
      this.active = (editor && this.appFor(editor.document.uri)?.root) ?? laravel[0];
    }
    await vscode.commands.executeCommand('setContext', 'phpilot.isLaravel', this.apps.size > 0);
    this.updateStatus();
    this.post();
    const app = this.current();
    if (app && this.view) void this.load(app);
  }

  private current(): App | undefined {
    return this.active ? this.apps.get(this.active) : undefined;
  }

  private appFor(uri: vscode.Uri): App | undefined {
    if (uri.scheme !== 'file') return undefined;
    const p = uri.fsPath.toLowerCase();
    let best: App | undefined;
    for (const a of this.apps.values()) {
      const r = a.root.toLowerCase();
      if ((p === r || p.startsWith(r + path.sep.toLowerCase())) && (!best || r.length > best.root.length)) best = a;
    }
    return best;
  }

  private async withApp(fn: (a: App) => unknown, warn = true): Promise<void> {
    const app = this.current();
    if (!app) {
      if (warn) vscode.window.showInformationMessage('PHPilot: no Laravel application in this workspace.');
      return;
    }
    await fn(app);
  }

  private load(app: App, force = false): Promise<void> {
    if (app.loading) return app.loading;
    if (app.data && !force) return Promise.resolve();
    app.loading = (async () => {
      this.post();
      try {
        app.data = await L.loadApp(app.root, this.artisanCommand);
        app.error = undefined;
        for (const w of app.data.warnings) this.output.appendLine(`[${app.name}] ${w}`);
      } catch (e: any) {
        app.error = e?.message ?? String(e);
      } finally {
        app.loading = undefined;
        this.updateStatus();
        this.post();
      }
    })();
    this.post();
    return app.loading;
  }

  private invalidate(uri: vscode.Uri): void {
    const app = this.appFor(uri);
    if (!app) return;
    const rel = path.relative(app.root, uri.fsPath).split(path.sep).join('/').toLowerCase();
    if (rel.startsWith('config/')) app.config = undefined;
    if (rel.endsWith('.blade.php') || rel.includes('/views/')) app.views = undefined;
    if (rel.startsWith('.env')) app.env = undefined;
    if (rel.startsWith('routes/') || /^modules\/[^/]+\/routes\//.test(rel)) {
      app.fileRoutes = undefined;
      if (app.data?.routesSource === 'files') {
        app.data.routes = L.scanRoutes(app.root);
        this.post();
      }
    }
    if (app.data && (rel.startsWith('database/migrations/') || rel.startsWith('app/models/'))) {
      app.data.models = L.findModels(app.root);
      if (!app.data.migrationsError) void this.load(app, true);
      else this.post();
    }
  }

  private updateStatus(): void {
    const app = this.current();
    if (!app) return this.status.hide();
    this.status.text = `$(layers) Laravel${app.data?.version ? ' ' + app.data.version.replace(/^(\d+\.\d+).*/, '$1') : ''}`;
    this.status.tooltip = `${app.name}: open the Laravel panel`;
    this.status.command = 'phpilot.laravel.openDashboard';
    this.status.show();
  }

  // ---------------------------------------------------------------- dashboard

  private resolve(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = dashboardHtml({ cspSource: view.webview.cspSource, nonce: crypto.randomBytes(16).toString('base64') });
    view.onDidDispose(() => (this.view = undefined));
    view.webview.onDidReceiveMessage((msg) => this.onMessage(msg));
  }

  private post(): void {
    if (!this.view) return;
    const app = this.current();
    const state = app && {
      apps: [...this.apps.values()].map((a) => ({ root: a.root, name: a.name })),
      active: app.root,
      loading: !!app.loading,
      data: app.data,
      error: app.error,
      server: this.servers.has(app.root) ? 'http://127.0.0.1:8000' : undefined,
    };
    void this.view.webview.postMessage({ type: 'state', state: state ?? null });
  }

  private async onMessage(msg: any): Promise<void> {
    const app = this.current();
    if (msg.type === 'ready') {
      this.post();
      if (app) void this.load(app);
      return;
    }
    if (msg.type === 'select' && this.apps.has(msg.root)) {
      this.active = msg.root;
      this.updateStatus();
      this.post();
      void this.load(this.apps.get(msg.root)!);
      return;
    }
    if (!app) return;
    if (msg.type === 'openRoute') {
      const r = app.data?.routes[msg.index];
      if (r) await this.openRoute(app, r);
    } else if (msg.type === 'openFile') {
      await this.open(path.join(app.root, msg.path), 0);
    } else if (msg.type === 'openMigration') {
      const f = await vscode.workspace.findFiles(new vscode.RelativePattern(app.root, `{database/migrations,Modules/*/Database/Migrations,Modules/*/database/migrations}/${msg.name}.php`), null, 1);
      if (f[0]) await this.open(f[0].fsPath, 0);
      else vscode.window.showInformationMessage(`PHPilot: ${msg.name} comes from a package, not from this app.`);
    } else if (msg.type === 'command') {
      const commands: Record<string, () => unknown> = {
        refresh: () => this.load(app, true),
        serve: () => this.toggleServer(app),
        migrate: () => this.migrate(app),
        artisan: () => this.runArtisan(app, msg.name),
        make: () => this.make(app),
        routes: () => this.routeSearch(app),
        clear: () => this.clearCaches(app),
        settings: () => vscode.commands.executeCommand('workbench.action.openSettings', 'phpilot.laravel'),
      };
      await commands[msg.command]?.();
    }
  }

  // ---------------------------------------------------------------- commands

  private terminal(app: App): vscode.Terminal {
    let t = this.terminals.get(app.root);
    if (!t) {
      t = vscode.window.createTerminal({ name: `Laravel: ${app.name}`, cwd: app.root });
      this.terminals.set(app.root, t);
    }
    return t;
  }

  private toggleServer(app: App): void {
    const running = this.servers.get(app.root);
    if (running) {
      running.dispose();
      this.servers.delete(app.root);
    } else {
      const t = vscode.window.createTerminal({ name: `Laravel serve: ${app.name}`, cwd: app.root });
      t.sendText(`${this.artisanCommand} serve`);
      t.show(true);
      this.servers.set(app.root, t);
    }
    this.post();
  }

  /** Runs artisan without a terminal, logs the output, and reports it in a notification. */
  private async exec(app: App, args: string[], title: string): Promise<L.ArtisanResult> {
    const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `${title}…` }, () => L.artisan(app.root, this.artisanCommand, [...args, '--no-ansi']));
    this.output.appendLine(`[${app.name}] $ ${this.artisanCommand} ${args.map(L.quoteArg).join(' ')}`);
    this.output.appendLine(r.output || '(no output)');
    const last = r.output.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
    if (r.ok) void vscode.window.showInformationMessage(`${title}: ${last || 'done'}`);
    else void vscode.window.showErrorMessage(`${title} failed: ${L.errorSummary(r.output)}`, 'Show Output').then((c) => c && this.output.show(true));
    return r;
  }

  private async migrate(app: App): Promise<void> {
    await this.exec(app, ['migrate'], 'Migrate database');
    await this.load(app, true);
  }

  private async clearCaches(app: App): Promise<void> {
    await this.exec(app, ['optimize:clear'], 'Clear caches');
  }

  private async commandsOf(app: App): Promise<L.Command[]> {
    await this.load(app);
    return app.data?.commands ?? [];
  }

  private async runArtisan(app: App, name?: string): Promise<void> {
    if (!name) {
      const cmds = await this.commandsOf(app);
      const pick = await vscode.window.showQuickPick(
        cmds.map((c) => ({ label: c.name, detail: c.description })),
        { placeHolder: cmds.length ? 'Artisan command to run' : 'artisan list failed: type a command name', matchOnDetail: true },
      );
      name = pick?.label;
    }
    if (!name) return;
    const args = await vscode.window.showInputBox({ prompt: `Arguments and options for artisan ${name} (optional)`, placeHolder: '--help' });
    if (args === undefined) return;
    const t = this.terminal(app);
    t.show();
    t.sendText(`${this.artisanCommand} ${name}${args.trim() ? ' ' + args.trim() : ''}`);
  }

  private async make(app: App): Promise<void> {
    const cmds = (await this.commandsOf(app)).filter((c) => c.name.startsWith('make:'));
    const list = cmds.length ? cmds : ['model', 'controller', 'migration', 'request', 'resource', 'seeder', 'factory', 'middleware'].map((n) => ({ name: `make:${n}`, description: '' }));
    const pick = await vscode.window.showQuickPick(
      list.map((c) => ({ label: c.name.slice(5), description: c.description, name: c.name })),
      { placeHolder: 'What to make?', matchOnDescription: true },
    );
    if (!pick) return;
    const what = pick.label;
    const value = await vscode.window.showInputBox({
      prompt: `Name for the new ${what}, for example ${what === 'migration' ? 'create_posts_table' : 'Admin/Post'}. Options such as -m may follow.`,
      validateInput: (v) => (/^[\w\\/]+(\s+-{1,2}[\w-]+(=\S+)?)*$/.test(v.trim()) ? undefined : 'Use letters, numbers, _ and /, then optional options.'),
    });
    if (!value) return;
    const [name, ...opts] = value.trim().split(/\s+/);
    const started = Date.now();
    const r = await this.exec(app, [pick.name, name, ...opts], `artisan ${pick.name} ${name}`);
    if (!r.ok) return;
    // Laravel 9+ prints the path in brackets; older versions do not, so find the newest file with that name.
    const printed = /\[([^\]]+\.php)\]/.exec(r.output)?.[1];
    let file = printed && (path.isAbsolute(printed) ? printed : path.join(app.root, printed));
    if (!file || !fs.existsSync(file)) {
      const base = name.split(/[\\/]/).pop()!;
      const found = await vscode.workspace.findFiles(new vscode.RelativePattern(app.root, `**/*${base}.php`), '{**/vendor/**,**/node_modules/**}', 50);
      file = found.map((u) => u.fsPath).filter((f) => fs.statSync(f).mtimeMs >= started - 2000).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    }
    if (file) await this.open(file, 0);
    void this.load(app, true);
  }

  private async routeSearch(app: App, query?: string): Promise<void> {
    await this.load(app);
    const routes = app.data?.routes ?? L.scanRoutes(app.root);
    const pick = await vscode.window.showQuickPick(
      routes.map((r) => ({ label: `${r.method.replace('|HEAD', '')}  /${r.uri.replace(/^\//, '')}`, description: r.name, detail: r.action, route: r })),
      { placeHolder: query ?? 'Search routes by URI, name or controller', matchOnDescription: true, matchOnDetail: true },
    );
    if (pick) await this.openRoute(app, pick.route);
  }

  /** Opens a route's controller method, or the route file line for closures. */
  private async openRoute(app: App, r: L.Route): Promise<void> {
    const target = await this.routeTarget(app, r);
    if (target) await this.open(target.file, target.line);
    else vscode.window.showInformationMessage(`PHPilot: ${r.action || 'this route'} has no source in this app.`);
  }

  private async routeTarget(app: App, r: L.Route): Promise<{ file: string; line: number } | undefined> {
    const m = /^\\?([\w\\]+?)(?:@(\w+))?$/.exec(r.action);
    if (m && r.action !== 'Closure') {
      const [cls, method = '__invoke'] = [m[1], m[2]];
      let file = L.classFile(app.root, cls);
      if (!file) {
        const found = await vscode.workspace.findFiles(new vscode.RelativePattern(app.root, `**/${cls.split('\\').pop()}.php`), '**/node_modules/**', 1);
        file = found[0]?.fsPath;
      }
      if (file) return { file, line: L.methodLine(file, method) };
    }
    if (r.file) return { file: r.file, line: r.line ?? 0 };
    // route:list gives no file for closures; find the declaration in the route files by URI.
    const declared = this.routesFromFiles(app).find((x) => x.uri === r.uri && x.method === r.method);
    return declared?.file ? { file: declared.file, line: declared.line ?? 0 } : undefined;
  }

  private routesFromFiles(app: App): L.Route[] {
    return (app.fileRoutes ??= app.data?.routesSource === 'files' ? app.data.routes : L.scanRoutes(app.root));
  }

  private async open(file: string, line: number): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(file);
    const pos = new vscode.Position(line, 0);
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos), preview: false });
  }

  // ---------------------------------------------------------------- completion and definition

  /** The Laravel name the string literal at `position` holds, when it is an argument of route(), view(), config() or env(). */
  private literalAt(document: vscode.TextDocument, position: vscode.Position, partialOnly: boolean): { kind: Kind; value: string; range: vscode.Range } | undefined {
    const line = document.lineAt(position.line).text;
    const ch = position.character;
    // The opening quote: the last quote before the cursor that starts a literal (quotes alternate on simple lines).
    let open = -1;
    let quote = '';
    for (let i = 0; i < ch; i++) {
      const c = line[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === "'" || c === '"') {
        quote = c;
        open = i;
      }
    }
    if (!quote) return undefined;
    const kind = KINDS.find((k) => k.before.test(line.slice(0, open)));
    if (!kind) return undefined;
    let close = line.indexOf(quote, ch);
    if (close < 0) close = partialOnly ? ch : line.length;
    const range = new vscode.Range(position.line, open + 1, position.line, close);
    return { kind: kind.kind, value: line.slice(open + 1, partialOnly ? ch : close), range };
  }

  private entries(app: App, kind: Kind): L.Located[] {
    if (kind === 'config') return (app.config ??= L.scanConfig(app.root));
    if (kind === 'view') return (app.views ??= L.scanViews(app.root));
    if (kind === 'env') return (app.env ??= L.scanEnv(app.root));
    const routes = app.data?.routes.some((r) => r.name) ? app.data.routes : this.routesFromFiles(app);
    const seen = new Set<string>();
    return routes
      .filter((r) => r.name && !seen.has(r.name) && seen.add(r.name))
      .map((r) => ({ key: r.name, file: r.file ?? '', line: r.line ?? 0, detail: `${r.method.replace('|HEAD', '')} /${r.uri.replace(/^\//, '')}` }));
  }

  private complete(document: vscode.TextDocument, position: vscode.Position): vscode.CompletionItem[] | undefined {
    const app = this.appFor(document.uri);
    const lit = app && this.literalAt(document, position, false);
    if (!app || !lit) return undefined;
    const kindIcon = { route: vscode.CompletionItemKind.Reference, view: vscode.CompletionItemKind.File, config: vscode.CompletionItemKind.Property, env: vscode.CompletionItemKind.Constant }[lit.kind];
    return this.entries(app, lit.kind).map((e) => {
      const item = new vscode.CompletionItem(e.key, kindIcon);
      item.range = lit.range;
      item.detail = lit.kind === 'route' || lit.kind === 'env' ? e.detail : e.file && path.relative(app.root, e.file).split(path.sep).join('/') + (e.line ? `:${e.line + 1}` : '');
      item.sortText = `${e.key.split('.').length}`.padStart(3, '0') + e.key;
      return item;
    });
  }

  private async definition(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Location | undefined> {
    const app = this.appFor(document.uri);
    const lit = app && this.literalAt(document, position, false);
    if (!app || !lit || !lit.value) return undefined;
    if (lit.kind === 'route') {
      const routes = app.data?.routes ?? this.routesFromFiles(app);
      const r = routes.find((x) => x.name === lit.value);
      const target = r && (await this.routeTarget(app, r));
      return target && new vscode.Location(vscode.Uri.file(target.file), new vscode.Position(target.line, 0));
    }
    const e = this.entries(app, lit.kind).find((x) => x.key === lit.value);
    return e?.file ? new vscode.Location(vscode.Uri.file(e.file), new vscode.Position(e.line, 0)) : undefined;
  }
}

type Kind = 'route' | 'view' | 'config' | 'env';
const KINDS: { kind: Kind; before: RegExp }[] = [
  { kind: 'route', before: /(?:\b(?:route|to_route)|->\s*(?:route|routeIs)|\b(?:Route|URL)::(?:has|route|is))\s*\(\s*(?:\[\s*)?$/ },
  { kind: 'view', before: /(?:\bview|\bView::(?:make|exists|first)|->\s*view|\bview\(\)\s*->\s*make|@(?:extends|include|includeIf|includeWhen|includeFirst|includeUnless|component|each))\s*\(\s*(?:[^'"()]*,\s*)?$/ },
  { kind: 'config', before: /(?:\bconfig|\bConfig::(?:get|has|set|string|integer|boolean|array)|\bconfig\(\)\s*->\s*get)\s*\(\s*$/ },
  { kind: 'env', before: /\benv\s*\(\s*$/ },
];
