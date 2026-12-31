// Laravel project data: artisan output parsing and static scans of route, config, view and .env files.
// Nothing here depends on VS Code, so it can be tested with plain Node.
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface Route {
  method: string;
  uri: string;
  name: string;
  action: string;
  middleware: string[];
  file?: string;
  line?: number;
}
export interface Migration {
  name: string;
  /** Undefined when the database could not be asked. */
  ran?: boolean;
  batch?: string;
}
export interface Command {
  name: string;
  description: string;
}
export interface AppData {
  root: string;
  name: string;
  version?: string;
  routes: Route[];
  routesSource: 'artisan' | 'files';
  routesError?: string;
  models: string[];
  migrations: Migration[];
  migrationsError?: string;
  commands: Command[];
  commandsError?: string;
  /** PHP deprecation and warning lines artisan printed, deduplicated. */
  warnings: string[];
}
export interface Located {
  key: string;
  file: string;
  line: number;
  detail?: string;
}

// ---------------------------------------------------------------- detection

/** True when `root` holds a Laravel application: an artisan file and laravel/framework in composer.json or vendor. */
export function isLaravelRoot(root: string): boolean {
  if (!fs.existsSync(path.join(root, 'artisan'))) return false;
  if (fs.existsSync(path.join(root, 'vendor', 'laravel', 'framework'))) return true;
  const composer = readJson(path.join(root, 'composer.json'));
  return !!(composer?.require?.['laravel/framework'] || composer?.['require-dev']?.['laravel/framework']);
}

// ---------------------------------------------------------------- artisan

export interface ArtisanResult {
  ok: boolean;
  /** Output without PHP warning lines. */
  output: string;
  warnings: string[];
}

const WARNING = /^\s*(?:PHP )?(?:Deprecated|Warning|Notice|Strict Standards):.*$/gim;

/** Splits PHP deprecation and warning lines from the rest of a command's output. */
export function splitWarnings(text: string): { output: string; warnings: string[] } {
  const warnings = [...new Set((text.match(WARNING) ?? []).map((w) => w.trim()))];
  return { output: text.replace(WARNING, '').replace(/\r\n?/g, '\n').replace(/^[ \t]*\n/gm, ''), warnings };
}

/** Runs `<artisanCommand> <args>` in `root`. Never rejects. */
export function artisan(root: string, artisanCommand: string, args: string[], timeout = 120_000): Promise<ArtisanResult> {
  const cmd = `${artisanCommand} ${args.map(quoteArg).join(' ')}`;
  return new Promise((resolve) => {
    cp.exec(cmd, { cwd: root, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
      const { output, warnings } = splitWarnings(`${stdout}\n${stderr}`);
      resolve({ ok: !err, output: output.trim(), warnings });
    });
  });
}

export function quoteArg(a: string): string {
  return /^[\w:./\\=@,+-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`;
}

/** Parses JSON that may be preceded by other output, such as PHP warnings that slipped through. */
export function parseJsonOutput(text: string): any {
  const start = text.search(/^\s*[[{]/m);
  if (start < 0) throw new Error('no JSON in output');
  return JSON.parse(text.slice(start));
}

/** The first lines of an artisan failure, enough to say what went wrong: "InvalidArgumentException: Bot [] not configured." */
export function errorSummary(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const at = lines.findIndex((l) => /^at \S/.test(l));
  const head = (at >= 0 ? lines.slice(0, at) : lines.slice(0, 3)).join(': ');
  const where = at >= 0 ? ` (${lines[at].slice(3)})` : '';
  return (head || 'artisan failed').slice(0, 400) + where;
}

export function routesFromJson(json: any): Route[] {
  const list = Array.isArray(json) ? json : [];
  return list.map((r) => ({
    method: String(r.method ?? ''),
    uri: String(r.uri ?? ''),
    name: String(r.name ?? ''),
    action: String(r.action ?? ''),
    middleware: Array.isArray(r.middleware) ? r.middleware.map(String) : String(r.middleware ?? '').split(/\r?\n|,/).filter(Boolean),
  }));
}

/** Reads both `migrate:status` layouts: the Laravel 8 table and the Laravel 9+ dotted list. */
export function parseMigrateStatus(output: string): Migration[] {
  const out: Migration[] = [];
  for (const line of output.split(/\r?\n/)) {
    let m = /^\|\s*(Yes|No|Y|N)\s*\|\s*(\S+)\s*\|\s*(\S*)\s*\|/.exec(line);
    if (m) {
      out.push({ name: m[2], ran: /^Y/.test(m[1]), batch: m[3] || undefined });
      continue;
    }
    m = /^\s*(\d{4}_\S+)\s+\.*\s*(?:\[(\d+)\]\s+)?(Ran|Pending)\s*$/.exec(line);
    if (m) out.push({ name: m[1], ran: m[3] === 'Ran', batch: m[2] });
  }
  return out;
}

// ---------------------------------------------------------------- loading everything

/** Loads what the dashboard shows. Artisan calls run in parallel; each falls back to reading files when it fails. */
export async function loadApp(root: string, artisanCommand: string): Promise<AppData> {
  const [routesRun, migrateRun, listRun] = await Promise.all([
    artisan(root, artisanCommand, ['route:list', '--json', '--no-ansi']),
    artisan(root, artisanCommand, ['migrate:status', '--no-ansi']),
    artisan(root, artisanCommand, ['list', '--format=json', '--no-ansi']),
  ]);
  const warnings = [...new Set([...routesRun.warnings, ...migrateRun.warnings, ...listRun.warnings])];
  const data: AppData = {
    root,
    name: path.basename(root),
    routes: [],
    routesSource: 'artisan',
    models: findModels(root),
    migrations: [],
    commands: [],
    warnings,
  };

  try {
    if (!routesRun.ok) throw new Error(errorSummary(routesRun.output));
    data.routes = routesFromJson(parseJsonOutput(routesRun.output));
  } catch (e: any) {
    data.routesError = e.message;
    data.routesSource = 'files';
    data.routes = scanRoutes(root);
  }

  const files = migrationFiles(root);
  const status = migrateRun.ok ? parseMigrateStatus(migrateRun.output) : [];
  if (status.length) {
    const known = new Set(status.map((m) => m.name));
    data.migrations = [...status, ...files.filter((f) => !known.has(f)).map((name) => ({ name, ran: false }))];
  } else {
    data.migrationsError = migrateRun.ok ? undefined : errorSummary(migrateRun.output);
    data.migrations = files.map((name) => ({ name }));
  }

  try {
    if (!listRun.ok) throw new Error(errorSummary(listRun.output));
    const json = parseJsonOutput(listRun.output);
    data.version = json?.application?.version;
    data.commands = (json?.commands ?? [])
      .filter((c: any) => !c.hidden && !String(c.name).startsWith('_'))
      .map((c: any) => ({ name: String(c.name), description: String(c.description ?? '') }));
  } catch (e: any) {
    data.commandsError = e.message;
  }
  data.version ??= frameworkVersion(root);
  return data;
}

function frameworkVersion(root: string): string | undefined {
  const lock = readJson(path.join(root, 'composer.lock'));
  return lock?.packages?.find((p: any) => p.name === 'laravel/framework')?.version?.replace(/^v/, '');
}

export function migrationFiles(root: string): string[] {
  const dirs = [path.join(root, 'database', 'migrations'), ...moduleDirs(root, ['Database', 'Migrations'], ['database', 'migrations'])];
  return dirs.flatMap((d) => listFiles(d, false).filter((f) => f.endsWith('.php')).map((f) => path.basename(f, '.php'))).sort();
}

/** Model files, relative to the root: app/Models (or app/ itself in older apps) and module Entities/Models folders. */
export function findModels(root: string): string[] {
  const out: string[] = [];
  const modelsDir = path.join(root, 'app', 'Models');
  if (fs.existsSync(modelsDir)) out.push(...listFiles(modelsDir, true).filter((f) => f.endsWith('.php')));
  else for (const f of listFiles(path.join(root, 'app'), false)) if (f.endsWith('.php') && /extends\s+(?:\\?[\w\\]*\\)?(?:Model|Authenticatable|Pivot)\b/.test(read(f))) out.push(f);
  for (const d of [...moduleDirs(root, ['Entities']), ...moduleDirs(root, ['Models'], ['app', 'Models'])]) {
    out.push(...listFiles(d, true).filter((f) => f.endsWith('.php')));
  }
  return [...new Set(out)].map((f) => rel(root, f)).sort();
}

// ---------------------------------------------------------------- PHP source helpers

/** A copy of PHP source with comments and string contents blanked (quotes kept), so offsets match the original. */
export function mask(src: string): string {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (src[k] !== '\n') out[k] = ' ';
  };
  while (i < n) {
    const c = src[i];
    if ((c === '/' && src[i + 1] === '/') || (c === '#' && src[i + 1] !== '[')) {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      blank(i, stop);
      i = stop;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(j, n));
      i = j + 1;
    } else i++;
  }
  return out.join('');
}

/** The value of the string literal whose opening quote is at `i`. */
function literal(src: string, m: string, i: number): { value: string; end: number } {
  const end = m.indexOf(src[i], i + 1);
  const raw = src.slice(i + 1, end < 0 ? src.length : end);
  return { value: src[i] === "'" ? raw.replace(/\\(['\\])/g, '$1') : raw, end: end < 0 ? src.length : end + 1 };
}

/** Index of the bracket that closes the one at `i`, in masked source. */
function closing(m: string, i: number): number {
  let depth = 0;
  for (let k = i; k < m.length; k++) {
    const c = m[k];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') if (--depth === 0) return k;
  }
  return m.length;
}

/** End of the statement starting at `i`: its `;`, or the end of the enclosing block. */
function statementEnd(m: string, i: number, limit: number): number {
  let depth = 0;
  for (let k = i; k < limit; k++) {
    const c = m[k];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth < 0) return k;
    } else if (c === ';' && depth === 0) return k;
  }
  return limit;
}

function lineAt(src: string, i: number): number {
  let line = 0;
  for (let k = src.indexOf('\n'); k >= 0 && k < i; k = src.indexOf('\n', k + 1)) line++;
  return line;
}

function stringsIn(src: string, m: string, from: number, to: number): string[] {
  const out: string[] = [];
  for (let k = from; k < to; k++) {
    if (m[k] !== "'" && m[k] !== '"') continue;
    const l = literal(src, m, k);
    out.push(l.value);
    k = l.end - 1;
  }
  return out;
}

// ---------------------------------------------------------------- routes from route files

/** Route files and the URI prefix their service provider gives them. */
export function routeFiles(root: string): { file: string; prefix: string }[] {
  const dirs = [path.join(root, 'routes'), ...moduleDirs(root, ['Routes'], ['routes'])];
  const out: { file: string; prefix: string }[] = [];
  for (const d of dirs) {
    for (const f of listFiles(d, true)) {
      const base = path.basename(f);
      if (!f.endsWith('.php') || base === 'channels.php' || base === 'console.php') continue;
      out.push({ file: f, prefix: base === 'api.php' ? 'api' : '' });
    }
  }
  return out;
}

export function scanRoutes(root: string): Route[] {
  return routeFiles(root).flatMap(({ file, prefix }) => parseRouteFile(read(file), prefix, file));
}

const VERB = /(?:::|->)\s*(get|post|put|patch|delete|options|any|match|resource|apiResource|view|redirect|permanentRedirect)\s*\(/i;

/** Routes a route file declares, following prefix() and name() groups. Best effort: no runtime is involved. */
export function parseRouteFile(src: string, basePrefix: string, file?: string): Route[] {
  const m = mask(src);
  const uses = new Map<string, string>();
  for (const u of src.matchAll(/^\s*use\s+\\?([\w\\]+)(?:\s+as\s+(\w+))?\s*;/gm)) uses.set((u[2] ?? u[1].split('\\').pop()!).toLowerCase(), u[1]);
  const resolve = (name: string) => {
    const bare = name.replace(/^\\/, '');
    const [head, ...rest] = bare.split('\\');
    const fqn = uses.get(head.toLowerCase());
    return fqn ? [fqn, ...rest].join('\\') : bare;
  };
  const out: Route[] = [];

  const walk = (start: number, end: number, prefix: string, namePrefix: string, middleware: string[]) => {
    let i = start;
    for (;;) {
      const k = m.indexOf('Route::', i);
      if (k < 0 || k >= end) return;
      const stop = statementEnd(m, k, end);
      const st = m.slice(k, stop);
      const group = /(?:->|::)\s*group\s*\(/.exec(st);
      const verb = VERB.exec(st);
      if (group && (!verb || group.index < verb.index)) {
        const open = m.indexOf('{', k + group.index);
        if (open >= 0 && open < stop) {
          const header = src.slice(k, open);
          const hm = m.slice(k, open);
          walk(open + 1, closing(m, open), joinUri(prefix, ...groupValues(header, hm, 'prefix')), namePrefix + groupValues(header, hm, 'as').join(''), [
            ...middleware,
            ...groupValues(header, hm, 'middleware'),
          ]);
        }
      } else if (verb) {
        out.push(...routeStatement(src, m, k, stop, verb, prefix, namePrefix, middleware, resolve, file));
      }
      i = stop + 1;
    }
  };
  walk(0, m.length, basePrefix, '', []);
  return out;
}

/** prefix/name/middleware values in a group header: `->prefix('x')`, `Route::name('x.')`, `['prefix' => 'x']`. */
function groupValues(header: string, hm: string, key: 'prefix' | 'as' | 'middleware'): string[] {
  const out: string[] = [];
  const call = key === 'as' ? 'name' : key;
  for (const c of hm.matchAll(new RegExp(`(?:->|::)\\s*${call}\\s*\\(`, 'g'))) {
    const open = c.index! + c[0].length - 1;
    out.push(...stringsIn(header, hm, open, closing(hm, open)));
  }
  // Array options: 'prefix' => 'admin'. In masked text a key looks like '      ', so find keys in the original.
  for (const a of header.matchAll(new RegExp(`['"]${key}['"]\\s*=>\\s*`, 'g'))) {
    const at = a.index! + a[0].length;
    if (hm[at] === "'" || hm[at] === '"') out.push(literal(header, hm, at).value);
    else if (hm[at] === '[') out.push(...stringsIn(header, hm, at, closing(hm, at)));
  }
  return out;
}

function routeStatement(
  src: string,
  m: string,
  k: number,
  stop: number,
  verb: RegExpExecArray,
  prefix: string,
  namePrefix: string,
  middleware: string[],
  resolve: (n: string) => string,
  file?: string,
): Route[] {
  const kind = verb[1].toLowerCase();
  const open = k + verb.index + verb[0].length - 1;
  const close = closing(m, open);
  const args = src.slice(open + 1, close);
  const am = m.slice(open + 1, close);
  const strs = stringsIn(args, am, 0, args.length);
  const after = src.slice(close, stop);
  const am2 = m.slice(close, stop);
  const line = lineAt(src, k);
  prefix = joinUri(prefix, ...groupValues(src.slice(k, open), m.slice(k, open), 'prefix'));
  const named = /->\s*name\s*\(\s*(['"])(.*?)\1/.exec(after)?.[2];
  const mw = [...middleware];
  // Middleware before the verb (Route::middleware('auth')->get(...)) or after it (->middleware('auth')).
  for (const [text, tm] of [[src.slice(k, open), m.slice(k, open)], [after, am2]]) {
    for (const c of tm.matchAll(/(?:->|::)\s*middleware\s*\(/g)) {
      const o = c.index! + c[0].length - 1;
      mw.push(...stringsIn(text, tm, o, closing(tm, o)));
    }
  }

  let action = 'Closure';
  const arr = /\[\s*\\?([\w\\]+)::class\s*,\s*(['"])(\w+)\2\s*\]/.exec(args);
  const at = strs.find((s) => /^[\w\\]+@\w+$/.test(s));
  const invokable = /(?:^|,)\s*\\?([\w\\]+)::class\s*$/.exec(args);
  if (arr) action = `${resolve(arr[1])}@${arr[3]}`;
  else if (at) action = resolve(at);
  else if (invokable) action = resolve(invokable[1]);
  else if (kind === 'view') action = `view: ${strs[1] ?? ''}`;
  else if (kind === 'redirect' || kind === 'permanentredirect') action = `redirect: ${strs[1] ?? ''}`;

  if (kind === 'resource' || kind === 'apiresource') {
    const ctrl = /\\?([\w\\]+)::class/.exec(args)?.[1] ?? strs[1]?.replace(/@.*/, '');
    return resourceRoutes(strs[0] ?? '', ctrl ? resolve(ctrl) : '', kind === 'apiresource', after, prefix, namePrefix, mw, file, line);
  }

  let method = kind === 'any' ? 'ANY' : kind === 'get' || kind === 'view' || kind === 'redirect' || kind === 'permanentredirect' ? 'GET|HEAD' : kind.toUpperCase();
  let uri = strs[0] ?? '';
  if (kind === 'match') {
    const list = /^\s*\[([^\]]*)\]/.exec(args);
    method = list ? stringsIn(list[1], mask(list[1]), 0, list[1].length).map((s) => s.toUpperCase()).join('|') : 'MATCH';
    uri = list ? (stringsIn(args.slice(list[0].length), am.slice(list[0].length), 0, args.length - list[0].length)[0] ?? '') : (strs[1] ?? '');
  }
  return [{ method, uri: joinUri(prefix, uri), name: named ? namePrefix + named : '', action, middleware: mw, file, line }];
}

function resourceRoutes(res: string, ctrl: string, api: boolean, after: string, prefix: string, namePrefix: string, mw: string[], file: string | undefined, line: number): Route[] {
  const only = /->\s*only\s*\(\s*\[([^\]]*)\]/.exec(after)?.[1];
  const except = /->\s*except\s*\(\s*\[([^\]]*)\]/.exec(after)?.[1];
  const list = (s: string) => [...s.matchAll(/['"](\w+)['"]/g)].map((x) => x[1]);
  const segs = res.split('.');
  const param = singular(segs[segs.length - 1].split('/').pop() ?? '');
  const base = segs.map((s, i) => (i < segs.length - 1 ? `${s}/{${singular(s)}}` : s)).join('/');
  const all: [string, string, string][] = [
    ['index', 'GET|HEAD', base],
    ['create', 'GET|HEAD', `${base}/create`],
    ['store', 'POST', base],
    ['show', 'GET|HEAD', `${base}/{${param}}`],
    ['edit', 'GET|HEAD', `${base}/{${param}}/edit`],
    ['update', 'PUT|PATCH', `${base}/{${param}}`],
    ['destroy', 'DELETE', `${base}/{${param}}`],
  ];
  return all
    .filter(([a]) => !(api && (a === 'create' || a === 'edit')))
    .filter(([a]) => (only ? list(only).includes(a) : except ? !list(except).includes(a) : true))
    .map(([a, method, uri]) => ({ method, uri: joinUri(prefix, uri), name: `${namePrefix}${res.replace(/\//g, '.')}.${a}`, action: ctrl ? `${ctrl}@${a}` : '', middleware: mw, file, line }));
}

function singular(s: string): string {
  return s.replace(/-/g, '_').replace(/ies$/, 'y').replace(/(ss|us)$/, '$1').replace(/s$/, '');
}

function joinUri(...parts: string[]): string {
  const p = parts.map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
  return p || '/';
}

// ---------------------------------------------------------------- config, views, env

/** Dotted keys a config file returns, with their lines: `app.name`, `database.connections.mysql.host`. */
export function configKeys(src: string, fileKey: string): { key: string; line: number }[] {
  const m = mask(src);
  const ret = /\breturn\s*(\[|array\s*\()/.exec(m);
  if (!ret) return [];
  const out: { key: string; line: number }[] = [];
  const stack: { key: string | null; array: boolean }[] = [];
  let pending: { key: string; line: number } | undefined;
  for (let i = ret.index + ret[0].length - 1; i < m.length; i++) {
    const c = m[i];
    if (c === "'" || c === '"') {
      const l = literal(src, m, i);
      const arrow = /^\s*=>/.exec(m.slice(l.end, l.end + 40));
      if (arrow && stack.length && stack[stack.length - 1].array) {
        const line = lineAt(src, i);
        const path = keyPath(stack);
        if (path !== undefined) out.push({ key: [fileKey, ...path, l.value].join('.'), line });
        // Only an array right after `=>` belongs to this key; one inside a closure or call does not.
        pending = /^\s*(?:\[|array\s*\()/i.test(m.slice(l.end + arrow[0].length, l.end + arrow[0].length + 40)) ? { key: l.value, line } : undefined;
        i = l.end + arrow[0].length - 1;
      } else i = l.end - 1;
    } else if (c === '[' || (c === '(' && /array\s*$/i.test(m.slice(Math.max(0, i - 8), i)))) {
      stack.push({ key: pending?.key ?? null, array: true });
      pending = undefined;
    } else if (c === '(' || c === '{') {
      stack.push({ key: null, array: false });
    } else if (c === ']' || c === ')' || c === '}') {
      stack.pop();
      if (!stack.length) break;
    } else if (c === ',') pending = undefined;
  }
  return out;
}

/** Keys of the enclosing arrays below the returned one, or undefined inside a list or a function call. */
function keyPath(stack: { key: string | null; array: boolean }[]): string[] | undefined {
  const keys: string[] = [];
  for (const s of stack.slice(1)) {
    if (!s.array || s.key === null) return undefined;
    keys.push(s.key);
  }
  return keys;
}

export function scanConfig(root: string): Located[] {
  const dir = path.join(root, 'config');
  return listFiles(dir, true)
    .filter((f) => f.endsWith('.php'))
    .flatMap((f) => {
      const fileKey = path.relative(dir, f).replace(/\.php$/, '').split(path.sep).join('.');
      return [{ key: fileKey, file: f, line: 0 }, ...configKeys(read(f), fileKey).map((k) => ({ ...k, file: f }))];
    });
}

/** Blade and PHP views by the name view() takes: `users.index`, and `module::name` for nwidart modules. */
export function scanViews(root: string): Located[] {
  const out: Located[] = [];
  const seen = new Set<string>();
  const add = (dir: string, ns: string) => {
    for (const f of listFiles(dir, true)) {
      const m = /^(.*?)(\.blade)?\.php$/.exec(path.relative(dir, f));
      const key = m && ns + m[1].split(path.sep).join('.');
      // Resources/views and resources/views are the same folder on Windows and macOS.
      if (key && !seen.has(key.toLowerCase())) out.push({ key, file: f, line: 0 }), seen.add(key.toLowerCase());
    }
  };
  add(path.join(root, 'resources', 'views'), '');
  for (const mod of listDirs(path.join(root, 'Modules'))) {
    for (const v of [['Resources', 'views'], ['resources', 'views']]) add(path.join(mod, ...v), `${path.basename(mod).toLowerCase()}::`);
  }
  return out;
}

const SECRET = /PASS|SECRET|KEY|TOKEN|PRIVATE/i;

/** Variables in .env (or .env.example when there is no .env). Secret-looking values are hidden. */
export function scanEnv(root: string): Located[] {
  const file = [path.join(root, '.env'), path.join(root, '.env.example')].find((f) => fs.existsSync(f));
  if (!file) return [];
  const out: Located[] = [];
  read(file)
    .split(/\r?\n/)
    .forEach((l, line) => {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(l);
      if (m) out.push({ key: m[1], file, line, detail: SECRET.test(m[1]) && m[2].trim() ? '••••••' : m[2].trim() });
    });
  return out;
}

// ---------------------------------------------------------------- classes

/** The file for class `fqn` from composer.json PSR-4 mappings. */
export function classFile(root: string, fqn: string): string | undefined {
  const composer = readJson(path.join(root, 'composer.json'));
  const maps = { ...composer?.autoload?.['psr-4'], ...composer?.['autoload-dev']?.['psr-4'] } as Record<string, string | string[]>;
  const name = fqn.replace(/^\\/, '');
  for (const [prefix, dirs] of Object.entries(maps).sort((a, b) => b[0].length - a[0].length)) {
    if (!name.startsWith(prefix)) continue;
    for (const d of Array.isArray(dirs) ? dirs : [dirs]) {
      const f = path.join(root, d, ...name.slice(prefix.length).split('\\')) + '.php';
      if (fs.existsSync(f)) return f;
    }
  }
  return undefined;
}

/** Zero-based line of `function name(` in a PHP file, or 0. */
export function methodLine(file: string, method: string): number {
  const lines = read(file).split(/\r?\n/);
  const re = new RegExp(`function\\s+&?${method.replace(/\W/g, '')}\\s*\\(`, 'i');
  const i = lines.findIndex((l) => re.test(l));
  return i < 0 ? 0 : i;
}

// ---------------------------------------------------------------- files

function moduleDirs(root: string, ...variants: string[][]): string[] {
  return listDirs(path.join(root, 'Modules')).flatMap((mod) => variants.map((v) => path.join(mod, ...v)).filter((d) => fs.existsSync(d)));
}

function listDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

function listFiles(dir: string, deep: boolean): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? (deep ? listFiles(p, true) : []) : [p];
  });
}

function read(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function rel(root: string, f: string): string {
  return path.relative(root, f).split(path.sep).join('/');
}
