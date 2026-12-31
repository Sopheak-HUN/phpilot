// Refactoring and code-insight features: rename, folding, navigation, code actions, lenses, hierarchy, hints and links.
import * as fs from 'fs';
import * as path from 'path';
import {
  CodeAction, CodeActionKind, CodeActionParams, CodeLens, DocumentLink, FoldingRange, FoldingRangeKind, InlayHint,
  InlayHintKind, Location, Range, RenameFile, ResponseError, SelectionRange, SymbolKind, TextDocumentEdit, TextEdit, TypeHierarchyItem, WorkspaceEdit,
} from 'vscode-languageserver';
import { FileInfo, Sym, TYPE_KINDS, nsOf, shortName } from './analyzer';
import { walk, prevSignificant, nextSignificant, tokenIndexAt, matchingClose, NAME_TOKENS } from './php';
import { Workspace } from './workspace';
import { PhpdocOptions, importFor, locations, paramText, phpdocLines, range, symLocation, symbolKind } from './features';
import { pathToUri, uriToPath } from './uri';

// ---- Rename --------------------------------------------------------------------

export function prepareRename(ws: Workspace, f: FileInfo, offset: number): Range | null {
  const ns = namespaceAt(ws, f, offset);
  if (ns) return range(f, ns.start, ns.end);
  const t = ws.resolveAt(f, offset);
  if (!t) return null;
  if (t.kind === 'variable') {
    if (SUPERGLOBAL.test(t.name)) throw new ResponseError(0, 'Superglobals cannot be renamed.');
    return range(f, t.start, t.end);
  }
  const s = t.syms[0];
  if (ws.files.get(s.uri)?.isStub) throw new ResponseError(0, 'Built-in PHP symbols cannot be renamed.');
  if (s.kind === 'method' && s.name.startsWith('__')) throw new ResponseError(0, 'Magic methods cannot be renamed.');
  return range(f, t.start, t.end);
}

const SUPERGLOBAL = /^(GLOBALS|_SERVER|_GET|_POST|_FILES|_COOKIE|_SESSION|_REQUEST|_ENV|this)$/;

/** `canRenameFiles`: the client accepts file renames in a workspace edit. */
export function rename(ws: Workspace, f: FileInfo, offset: number, newName: string, canRenameFiles = false): WorkspaceEdit | null {
  const ns = namespaceAt(ws, f, offset);
  if (ns) return renameNamespace(ws, ns.name, newName, canRenameFiles);
  const t = ws.resolveAt(f, offset);
  if (!t) return null;
  const v = t.kind === 'symbol' ? t.syms.find((s) => s.virtual) : undefined;
  if (v) throw new ResponseError(0, `'${v.name}' is added by Laravel (${(v.doc ?? '').split(/\.(?:\s|$)|,/)[0].replace(/`/g, '')}), not declared in PHP, so it can't be renamed here.`);
  const bare = newName.replace(/^\$/, '');
  if (!/^[A-Za-z_\x80-￿][\w\x80-￿]*$/.test(bare)) throw new ResponseError(0, `'${newName}' is not a valid PHP name.`);
  const changes: Record<string, TextEdit[]> = {};
  const oldName = t.kind === 'variable' ? t.name : t.syms[0].name;
  for (const r of ws.references(f, t, true)) {
    const file = ws.files.get(r.uri);
    if (!file || file.isStub) continue;
    const written = file.doc.getText().slice(r.start, r.end);
    let text = bare;
    if (t.kind === 'variable') text = `$${bare}`;
    else if (written.toLowerCase() !== oldName.toLowerCase()) continue; // reached through an alias
    (changes[r.uri] ??= []).push(TextEdit.replace(range(file, r.start, r.end), text));
  }
  // A class in a file named after it (PSR-4) takes its file with it.
  const s = t.kind === 'symbol' ? t.syms[0] : undefined;
  const file = s && TYPE_KINDS.has(s.kind) ? uriToPath(s.uri) : undefined;
  const alone = s && ws.files.get(s.uri)?.symbols.filter((x) => TYPE_KINDS.has(x.kind)).length === 1;
  if (!canRenameFiles || !file || !alone || path.basename(file, '.php') !== s!.name || bare === s!.name) return { changes };
  // Rename first, then edit the file at its new path: VS Code's client applies file operations before text edits.
  const newUri = pathToUri(path.join(path.dirname(file), `${bare}.php`));
  return {
    documentChanges: [
      RenameFile.create(s!.uri, newUri),
      ...Object.entries(changes).map(([uri, edits]) => TextDocumentEdit.create({ uri: uri === s!.uri ? newUri : uri, version: null }, edits)),
    ],
  };
}

const IDENT = /^[A-Za-z_\x80-￿][\w\x80-￿]*$/;

/**
 * Edits for a `.php` file the user renamed or moved, when it holds one class (PSR-4). A new file name named after
 * nothing else renames the class; a new folder gives the class that folder's namespace. Undefined when neither applies.
 */
export function fileRenameEdits(ws: Workspace, oldUri: string, newUri: string, roots: string[]): Record<string, TextEdit[]> | undefined {
  const f = ws.files.get(oldUri);
  const oldPath = uriToPath(oldUri);
  const newPath = uriToPath(newUri);
  if (!f || !oldPath || !newPath || !/\.php$/i.test(newPath)) return undefined;
  const types = f.symbols.filter((s) => TYPE_KINDS.has(s.kind));
  if (types.length !== 1) return undefined;
  const sym = types[0];
  const oldBase = path.basename(oldPath, '.php');
  const newBase = path.basename(newPath, '.php');
  const renamed = oldBase !== newBase && sym.name === oldBase && IDENT.test(newBase);
  const newName = renamed ? newBase : sym.name;
  const oldNs = nsOf(sym.fqn);
  const moved = path.dirname(oldPath).toLowerCase() !== path.dirname(newPath).toLowerCase();
  const declared = f.namespaces.some((n) => n.name && n.declEnd >= 0);
  const newNs = moved && declared ? namespaceForDir(ws, f, path.dirname(newPath), path.dirname(oldPath), oldNs, roots) : undefined;
  if (newNs === undefined || newNs.toLowerCase() === oldNs.toLowerCase()) return renamed ? rename(ws, f, sym.nameStart, newName, false)?.changes : undefined;
  return moveClass(ws, f, sym, newNs, newName);
}

/** The namespace PSR-4 gives a folder: from composer.json, else from PHP files already there, else from where the file came from. */
function namespaceForDir(ws: Workspace, f: FileInfo, dir: string, oldDir: string, oldNs: string, roots: string[]): string | undefined {
  const under = (child: string, parent: string) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) ? rel : undefined;
  };
  const join = (base: string[], rel: string) => {
    const segs = [...base, ...(rel ? rel.split(path.sep) : [])].filter(Boolean);
    return segs.every((s) => IDENT.test(s)) ? segs.join('\\') : undefined;
  };

  let best: { ns: string | undefined; len: number } | undefined;
  for (const root of roots) {
    let composer: any;
    try {
      composer = JSON.parse(fs.readFileSync(path.join(root, 'composer.json'), 'utf8'));
    } catch {
      continue;
    }
    const maps = { ...composer?.autoload?.['psr-4'], ...composer?.['autoload-dev']?.['psr-4'] } as Record<string, string | string[]>;
    for (const [prefix, dirs] of Object.entries(maps)) {
      for (const d of Array.isArray(dirs) ? dirs : [dirs]) {
        const abs = path.resolve(root, d);
        const rel = under(dir, abs);
        if (rel !== undefined && (!best || abs.length > best.len)) best = { ns: join(prefix.split('\\').filter(Boolean), rel), len: abs.length };
      }
    }
  }
  if (best) return best.ns;

  const counts = new Map<string, number>();
  for (const other of ws.files.values()) {
    const p = other !== f && !other.isStub ? uriToPath(other.uri) : undefined;
    const ns = p && path.dirname(p).toLowerCase() === dir.toLowerCase() ? other.namespaces.find((n) => n.name)?.name : undefined;
    if (ns) counts.set(ns, (counts.get(ns) ?? 0) + 1);
  }
  if (counts.size) return [...counts].sort((a, b) => b[1] - a[1])[0][0];

  // Match the old folder names against the old namespace from the end: src/Models + App\Models puts App at src.
  const nsSegs = oldNs.split('\\');
  const dirs = oldDir.split(path.sep);
  let k = 0;
  while (k < nsSegs.length && k < dirs.length && nsSegs[nsSegs.length - 1 - k].toLowerCase() === dirs[dirs.length - 1 - k].toLowerCase()) k++;
  const rel = under(dir, dirs.slice(0, dirs.length - k).join(path.sep));
  return rel === undefined ? undefined : join(nsSegs.slice(0, nsSegs.length - k), rel);
}

/** Edits that move class `sym` to namespace `newNs` (and name `newName`) and keep every reference to it resolving. */
function moveClass(ws: Workspace, f: FileInfo, sym: Sym, newNs: string, newName: string): Record<string, TextEdit[]> {
  const oldFqn = sym.fqn;
  const oldL = oldFqn.toLowerCase();
  const oldNs = nsOf(oldFqn);
  const newFqn = newNs ? `${newNs}\\${newName}` : newName;
  const renamed = newName !== sym.name;
  const changes: Record<string, TextEdit[]> = {};
  const replace = (file: FileInfo, s: number, e: number, t: string) => (changes[file.uri] ??= []).push(TextEdit.replace(range(file, s, e), t));
  const imports = new Map<FileInfo, Set<string>>();
  const addImport = (file: FileInfo, fqn: string) => {
    if (!imports.has(file)) imports.set(file, new Set());
    imports.get(file)!.add(fqn);
  };

  const decl = f.namespaces.find((n) => n.name && n.declEnd >= 0)!;
  const fText = f.doc.getText();
  const at = fText.indexOf(decl.name, decl.start);
  replace(f, at, at + decl.name.length, newNs);
  if (renamed) replace(f, sym.nameStart, sym.nameEnd, newName);

  const docRef = new RegExp(`\\\\${oldFqn.replace(/\\/g, '\\\\')}(?![\\w\\\\])`, 'gi');
  for (const file of ws.files.values()) {
    if (file.isStub) continue;
    const text = file.doc.getText();
    for (const o of file.occs) {
      if (o.kind !== 'name' || o.call || o.cls?.toLowerCase() !== oldL) continue;
      const written = text.slice(o.start, o.end);
      const bare = written.replace(/^\\/, '');
      if (bare.toLowerCase() === oldL) {
        replace(file, o.start, o.end, written.slice(0, written.length - bare.length) + newFqn);
      } else if (bare.includes('\\')) {
        replace(file, o.start, o.end, `\\${newFqn}`);
      } else {
        const ns = ws.nsAt(file, o.start);
        const imported = ns.uses.find((u) => u.kind === 'class' && u.fqn.toLowerCase() === oldL);
        if (!imported && file !== f && ns.name.toLowerCase() !== newNs.toLowerCase()) addImport(file, newFqn);
        if (renamed && (!imported || imported.alias.toLowerCase() === sym.name.toLowerCase())) replace(file, o.start, o.end, newName);
      }
    }
    if (text.toLowerCase().includes(oldL)) {
      for (const t of ws.full(file).tokens) {
        if (t.type !== 'T_DOC_COMMENT') continue;
        for (const m of t.text.matchAll(docRef)) replace(file, t.start + m.index!, t.start + m.index! + m[0].length, `\\${newFqn}`);
      }
    }
  }

  // Short names in the moved file that resolved through its old namespace now need imports.
  for (const o of f.occs) {
    if (o.kind !== 'name' || o.call || !o.cls) continue;
    const written = fText.slice(o.start, o.end);
    if (written.includes('\\') || /^(self|static|parent)$/i.test(written)) continue;
    if (nsOf(o.cls).toLowerCase() !== oldNs.toLowerCase() || o.cls.toLowerCase() === oldL || !ws.types(o.cls).length) continue;
    if (ws.nsAt(f, o.start).uses.some((u) => u.kind === 'class' && u.alias.toLowerCase() === written.toLowerCase())) continue;
    addImport(f, o.cls);
  }

  for (const [file, fqns] of imports) {
    const ns = file.namespaces.find((n) => n.name) ?? file.namespaces[0];
    const stmts = [...fqns].map((x) => `use ${x};`).join('\n');
    const last = ns.uses.reduce((m, u) => Math.max(m, u.statementEnd), -1);
    let pos: number;
    let insert: string;
    if (last >= 0) [pos, insert] = [last, `\n${stmts}`];
    else if (ns.declEnd >= 0) [pos, insert] = [ns.declEnd, `\n\n${stmts}`];
    else continue;
    (changes[file.uri] ??= []).push(TextEdit.insert(file.doc.positionAt(pos), insert));
  }
  return changes;
}

/** The name in a `namespace X\Y;` declaration under the cursor. */
function namespaceAt(ws: Workspace, f: FileInfo, offset: number): { name: string; start: number; end: number } | undefined {
  const toks = ws.full(f).tokens;
  let i = tokenIndexAt(toks, offset);
  if (i > 0 && !NAME_TOKENS.has(toks[i]?.type) && toks[i - 1].end === offset) i--;
  const t = toks[i];
  if (!t || !NAME_TOKENS.has(t.type) || toks[prevSignificant(toks, i)]?.type !== 'T_NAMESPACE') return undefined;
  return { name: t.text.replace(/^\\/, ''), start: t.start, end: t.end };
}

/**
 * Renames namespace `old` and every namespace under it: declarations, `use` statements, fully qualified names and
 * PHPDoc references. When the client allows it, the folder that holds the namespace moves as well.
 */
function renameNamespace(ws: Workspace, old: string, newName: string, canRenameFiles: boolean): WorkspaceEdit {
  const target = newName.trim().replace(/^\\/, '');
  if (!/^[A-Za-z_\x80-￿][\w\x80-￿]*(\\[A-Za-z_\x80-￿][\w\x80-￿]*)*$/.test(target)) throw new ResponseError(0, `'${newName}' is not a valid namespace.`);
  const oldL = old.toLowerCase();
  const under = (n: string) => n.toLowerCase() === oldL || n.toLowerCase().startsWith(oldL + '\\');
  const swap = (n: string) => target + n.slice(old.length);
  const docRef = new RegExp(`\\\\${old.replace(/\\/g, '\\\\')}(?=\\\\|[^\\w\\\\]|$)`, 'gi');
  const changes: Record<string, TextEdit[]> = {};
  const moved: { uri: string; ns: string }[] = [];

  for (const file of ws.files.values()) {
    if (file.isStub) continue;
    const text = file.doc.getText();
    if (!text.toLowerCase().includes(oldL)) continue;
    const edits: TextEdit[] = [];
    for (const n of file.namespaces) {
      if (!n.name || !under(n.name)) continue;
      const at = text.indexOf(n.name, n.start);
      if (at >= 0) edits.push(TextEdit.replace(range(file, at, at + n.name.length), swap(n.name)));
      moved.push({ uri: file.uri, ns: n.name });
    }
    for (const o of file.occs) {
      if (o.kind !== 'name') continue;
      const written = text.slice(o.start, o.end);
      const bare = written.replace(/^\\/, '');
      // Only names written out in full; relative names still resolve once their namespace or import is renamed.
      const full = bare.toLowerCase() === o.cls?.toLowerCase() || bare.toLowerCase() === o.fn?.toLowerCase();
      if (full && bare.includes('\\') ? under(bare) : full && bare.toLowerCase() === oldL) {
        edits.push(TextEdit.replace(range(file, o.start, o.end), written.slice(0, written.length - bare.length) + swap(bare)));
      }
    }
    for (const t of ws.full(file).tokens) {
      if (t.type !== 'T_DOC_COMMENT') continue;
      for (const m of t.text.matchAll(docRef)) {
        const at = t.start + m.index!;
        edits.push(TextEdit.replace(range(file, at + 1, at + 1 + old.length), target));
      }
    }
    if (edits.length) changes[file.uri] = edits;
  }

  const ops = canRenameFiles ? namespaceMoves(old, target, moved) : undefined;
  if (!ops) return { changes };
  const remap = (uri: string) => {
    for (const [from, to] of ops.map) if (uri.toLowerCase().startsWith(from.toLowerCase())) return to + uri.slice(from.length);
    return uri;
  };
  return {
    documentChanges: [...ops.renames, ...Object.entries(changes).map(([uri, edits]) => TextDocumentEdit.create({ uri: remap(uri), version: null }, edits))],
  };
}

/**
 * The folder moves for a namespace rename, read off where its files live: a file in `App\Models\Sub` at
 * `src/Models/Sub/X.php` puts `App\Models` at `src/Models`. Returns undefined when the files disagree.
 */
function namespaceMoves(old: string, target: string, files: { uri: string; ns: string }[]): { renames: RenameFile[]; map: [string, string][] } | undefined {
  const oldSegs = old.split('\\');
  const newSegs = target.split('\\');
  let common = 0;
  while (common < Math.min(oldSegs.length, newSegs.length) && oldSegs[common].toLowerCase() === newSegs[common].toLowerCase()) common++;
  const oldTail = oldSegs.slice(common);
  const newTail = newSegs.slice(common);
  if (!oldTail.length || !newTail.length || !files.length) return undefined;
  let oldFolder: string | undefined;
  for (const f of files) {
    const p = uriToPath(f.uri);
    if (!p) return undefined;
    const dirs = path.dirname(p).split(path.sep);
    const nsSegs = f.ns.split('\\');
    const extra = nsSegs.length - oldSegs.length;
    // The folder names must spell the namespace segments being renamed plus any below them.
    const need = nsSegs.slice(nsSegs.length - extra - oldTail.length);
    const have = dirs.slice(dirs.length - need.length);
    if (have.length !== need.length || have.some((d, k) => d.toLowerCase() !== need[k].toLowerCase())) return undefined;
    const folder = dirs.slice(0, dirs.length - extra).join(path.sep);
    if (oldFolder && oldFolder.toLowerCase() !== folder.toLowerCase()) return undefined;
    oldFolder = folder;
  }
  const base = oldFolder!.split(path.sep).slice(0, -oldTail.length);
  const newFolder = [...base, ...newTail].join(path.sep);
  if (!fs.existsSync(newFolder)) {
    const from = pathToUri(oldFolder!);
    const to = pathToUri(newFolder);
    return { renames: [RenameFile.create(from, to)], map: [[from + '/', to + '/']] };
  }
  // The target folder already exists: move the files one by one.
  const renames: RenameFile[] = [];
  const map: [string, string][] = [];
  for (const f of files) {
    const to = pathToUri(path.join(newFolder, path.relative(oldFolder!, uriToPath(f.uri)!)));
    renames.push(RenameFile.create(f.uri, to));
    map.push([f.uri, to]);
  }
  return { renames, map };
}

// ---- Folding -------------------------------------------------------------------

export function foldingRanges(ws: Workspace, f: FileInfo): FoldingRange[] {
  const toks = ws.full(f).tokens;
  const line = (o: number) => f.doc.positionAt(o).line;
  const out: FoldingRange[] = [];
  const stack: number[] = [];
  const regions: number[] = [];
  const heredocs: number[] = [];
  for (const t of toks) {
    if (t.type === 'T_START_HEREDOC') heredocs.push(line(t.start));
    else if (t.type === 'T_END_HEREDOC') {
      const start = heredocs.pop();
      if (start !== undefined && line(t.start) - 1 > start) out.push({ startLine: start, endLine: line(t.start) - 1 });
    } else if (t.type === '{' || t.type === '(' || t.type === '[' || t.type === 'T_CURLY_OPEN') stack.push(line(t.start));
    else if (t.type === '}' || t.type === ')' || t.type === ']') {
      const start = stack.pop();
      const end = line(t.start) - 1;
      if (start !== undefined && end > start) out.push({ startLine: start, endLine: end });
    } else if (t.type === 'T_DOC_COMMENT' || (t.type === 'T_COMMENT' && t.text.startsWith('/*'))) {
      const a = line(t.start);
      const b = line(t.end);
      if (b > a) out.push({ startLine: a, endLine: b, kind: FoldingRangeKind.Comment });
    } else if (t.type === 'T_COMMENT') {
      if (/^(\/\/|#)\s*region\b/i.test(t.text)) regions.push(line(t.start));
      else if (/^(\/\/|#)\s*endregion\b/i.test(t.text) && regions.length) out.push({ startLine: regions.pop()!, endLine: line(t.start), kind: FoldingRangeKind.Region });
    }
  }
  for (const ns of f.namespaces) {
    if (ns.uses.length < 2) continue;
    const a = line(Math.min(...ns.uses.map((u) => u.statementStart)));
    const b = line(Math.max(...ns.uses.map((u) => u.statementEnd)));
    if (b > a) out.push({ startLine: a, endLine: b, kind: FoldingRangeKind.Imports });
  }
  return out;
}

// ---- Navigation ----------------------------------------------------------------

export function implementations(ws: Workspace, f: FileInfo, offset: number): Location[] {
  const t = ws.resolveAt(f, offset);
  if (!t || t.kind !== 'symbol') return [];
  const s = t.syms[0];
  if (TYPE_KINDS.has(s.kind)) {
    const subs = s.kind === 'trait' ? [...ws.topLevel()].filter((x) => x.traits?.some((tr) => tr.toLowerCase() === s.fqn.toLowerCase())).map((x) => x.fqn) : ws.allSubtypes(s.fqn);
    return subs.flatMap((c) => ws.types(c)).filter((c) => c.kind !== 'interface').flatMap((c) => symLocation(ws, c) ?? []);
  }
  if (s.kind === 'method') {
    return ws
      .allSubtypes(s.container!)
      .flatMap((c) => ws.ownMembers(c).filter((m) => m.kind === 'method' && m.name.toLowerCase() === s.name.toLowerCase() && !m.isAbstract))
      .flatMap((m) => symLocation(ws, m) ?? []);
  }
  return [];
}

export function typeDefinition(ws: Workspace, f: FileInfo, offset: number): Location[] {
  const t = ws.resolveAt(f, offset);
  if (!t) return [];
  let type = '';
  let ctx = ws.classAt(f, offset);
  if (t.kind === 'variable') type = ws.varType(f, t.name, t.start);
  else {
    const s = t.syms[0];
    if (TYPE_KINDS.has(s.kind)) type = s.fqn;
    else {
      ctx = s.container ?? ctx;
      type = s.container ? ws.memberType(s, s.container) : s.type ?? '';
    }
  }
  return ws.classesOfType(type, ctx).flatMap((c) => ws.types(c)).flatMap((s) => symLocation(ws, s) ?? []);
}

export function declaration(ws: Workspace, f: FileInfo, offset: number): Location[] {
  const t = ws.resolveAt(f, offset);
  if (!t || t.kind !== 'symbol') return [];
  const s = t.syms[0];
  if (s.kind !== 'method') return t.syms.flatMap((x) => symLocation(ws, x) ?? []);
  // The topmost interface or abstract method this one implements.
  let best: Sym = s;
  const seen = new Set<string>();
  const visit = (c: string) => {
    if (seen.has(c.toLowerCase())) return;
    seen.add(c.toLowerCase());
    const m = ws.ownMembers(c).find((x) => x.kind === 'method' && x.name.toLowerCase() === s.name.toLowerCase());
    if (m && (m.isAbstract || ws.type(c)?.kind === 'interface')) best = m;
    for (const up of ws.supers(c)) visit(up);
  };
  visit(s.container!);
  return [symLocation(ws, best)].filter((x): x is Location => !!x);
}

// ---- Smart select --------------------------------------------------------------

export function selectionRanges(ws: Workspace, f: FileInfo, offsets: number[]): SelectionRange[] {
  const { ast, tokens } = ws.full(f);
  return offsets.map((offset) => {
    const spans: [number, number][] = [];
    walk(ast, (node) => {
      const loc = node.loc;
      if (!loc || node.kind === 'program') return;
      if (offset < loc.start.offset || offset > loc.end.offset) return false;
      spans.push([loc.start.offset, loc.end.offset]);
    });
    const tok = tokens[tokenIndexAt(tokens, offset)];
    if (tok && tok.type !== 'T_WHITESPACE') spans.push([tok.start, tok.end]);
    spans.push([0, f.doc.getText().length]);
    const unique = [...new Map(spans.map((s) => [`${s[0]}:${s[1]}`, s])).values()].sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
    let sel: SelectionRange | undefined;
    for (const [a, b] of unique) sel = { range: range(f, a, b), parent: sel };
    return sel!;
  });
}

// ---- Code actions --------------------------------------------------------------

export function codeActions(ws: Workspace, f: FileInfo, params: CodeActionParams, phpdoc: PhpdocOptions): CodeAction[] {
  const out: CodeAction[] = [];
  const uri = params.textDocument.uri;
  const text = f.doc.getText();

  for (const d of params.context.diagnostics) {
    if (d.code !== 'unusedImport') continue;
    const at = f.doc.offsetAt(d.range.start);
    const u = f.namespaces.flatMap((n) => n.uses).find((x) => x.start === at);
    if (!u) continue;
    const siblings = f.namespaces.flatMap((n) => n.uses).filter((x) => x.statementStart === u.statementStart);
    if (siblings.length > 1) continue;
    let end = u.statementEnd;
    if (text.startsWith('\r\n', end)) end += 2;
    else if (text[end] === '\n') end += 1;
    const lineStart = f.doc.offsetAt({ line: f.doc.positionAt(u.statementStart).line, character: 0 });
    out.push({
      title: `Remove unused import '${u.fqn}'`,
      kind: CodeActionKind.QuickFix,
      diagnostics: [d],
      isPreferred: true,
      edit: { changes: { [uri]: [TextEdit.del(range(f, lineStart, end))] } },
    });
  }

  const offset = f.doc.offsetAt(params.range.start);
  const toks = ws.full(f).tokens;
  const ti = tokenIndexAt(toks, offset);
  const occ = f.occs.find((o) => o.kind === 'name' && offset >= o.start && offset <= o.end);
  if (occ && !occ.call && !ws.types(occ.cls!).length && toks[prevSignificant(toks, ti)]?.type !== 'T_USE') {
    const written = text.slice(occ.start, occ.end);
    if (!written.includes('\\')) {
      const cands = [...ws.topLevel()].filter((s) => TYPE_KINDS.has(s.kind) && s.name.toLowerCase() === written.toLowerCase());
      const fixes = params.context.diagnostics.filter((d) => d.code === 'undefinedType' && f.doc.offsetAt(d.range.start) === occ.start);
      for (const c of cands) {
        const imp = importFor(ws, f, occ.start, c.fqn);
        const edits = [TextEdit.replace(range(f, occ.start, occ.end), imp.text)];
        if (imp.edit) edits.push(imp.edit);
        out.push({ title: `Import '${c.fqn}'`, kind: CodeActionKind.QuickFix, diagnostics: fixes, isPreferred: cands.length === 1, edit: { changes: { [uri]: edits } } });
      }
    }
  }

  const line = params.range.start.line;
  const fn = f.symbols.find((s) => (s.kind === 'function' || s.kind === 'method' || s.kind === 'property') && f.doc.positionAt(s.nameStart).line === line);
  if (fn && !fn.doc) {
    const lineStart = f.doc.offsetAt({ line: f.doc.positionAt(fn.start).line, character: 0 });
    const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
    const lines = ['/**', ...phpdocLines(ws, f, fn, phpdoc, fn.name).map((l) => (l ? ` * ${l}` : ' *')), ' */'];
    out.push({
      title: 'Add PHPDoc',
      kind: CodeActionKind.RefactorRewrite,
      edit: { changes: { [uri]: [TextEdit.insert(f.doc.positionAt(lineStart), lines.map((l) => indent + l).join('\n') + '\n')] } },
    });
  }

  const cls = f.symbols.find((s) => s.kind === 'class' && !s.isAbstract && f.doc.positionAt(s.nameStart).line === line);
  if (cls) {
    const have = new Set(ws.membersOf(cls.fqn).filter((m) => m.kind === 'method' && !m.isAbstract).map((m) => m.name.toLowerCase()));
    const missing = new Map<string, Sym>();
    for (const m of ws.membersOf(cls.fqn)) {
      if (m.kind === 'method' && m.isAbstract && !have.has(m.name.toLowerCase())) missing.set(m.name.toLowerCase(), m);
    }
    if (missing.size) {
      const close = text.lastIndexOf('}', cls.end);
      const lineStart = f.doc.offsetAt({ line: f.doc.positionAt(cls.start).line, character: 0 });
      const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
      const unit = '    ';
      const typeName = (t: string) =>
        t.split('|').map((x) => {
          const nullable = x.startsWith('?') ? '?' : '';
          const core = x.replace(/^\?/, '');
          return nullable + (core.includes('\\') || ws.types(core).length ? importFor(ws, f, cls.start, core).text : core);
        }).join('|');
      const body = [...missing.values()].map((m) => {
        const ps = (m.params ?? []).map((p) => paramText({ ...p, type: p.type ? typeName(p.type) : '' })).join(', ');
        const ret = m.type ? `: ${typeName(m.type)}` : '';
        return `\n${indent}${unit}${m.visibility ?? 'public'} ${m.isStatic ? 'static ' : ''}function ${m.name}(${ps})${ret}\n${indent}${unit}{\n${indent}${unit}${unit}throw new \\Exception('Not implemented');\n${indent}${unit}}\n`;
      });
      const before = text.slice(0, close).replace(/\s*$/, '');
      const at = before.length;
      out.push({
        title: `Implement ${missing.size} missing method${missing.size > 1 ? 's' : ''}`,
        kind: CodeActionKind.QuickFix,
        edit: { changes: { [uri]: [TextEdit.replace(range(f, at, close), body.join('') + indent)] } },
      });
    }
  }
  return out;
}

// ---- Code lens -----------------------------------------------------------------

export function codeLenses(ws: Workspace, f: FileInfo): CodeLens[] {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const show = (r: Range, title: string, locs: Location[]): CodeLens => ({ range: r, command: { title, command: 'phpilot.showReferences', arguments: [f.uri, r.start, locs] } });
  return f.symbols
    .filter((s) => TYPE_KINDS.has(s.kind) || s.kind === 'function' || s.kind === 'method')
    .flatMap((s) => {
      const r = range(f, s.nameStart, s.nameEnd);
      const lenses: CodeLens[] = [{ range: r, data: { uri: f.uri, offset: s.nameStart, what: 'references' } }];
      if (s.kind === 'interface' || (s.kind === 'class' && s.isAbstract) || (s.kind === 'method' && s.isAbstract)) {
        lenses.push({ range: r, data: { uri: f.uri, offset: s.nameStart, what: 'implementations' } });
      }
      if (s.kind === 'trait') lenses.push({ range: r, data: { uri: f.uri, offset: s.nameStart, what: 'usages' } });
      if (s.kind === 'method') {
        const parent = parentMethod(ws, s);
        if (parent) {
          const verb = parent.isAbstract || ws.type(parent.container!)?.kind === 'interface' ? 'implements' : 'overrides';
          lenses.push(show(r, `${verb} ${shortName(parent.container!)}::${parent.name}`, [symLocation(ws, parent)].filter((x): x is Location => !!x)));
        }
        if (!s.isAbstract) {
          const overrides = ws
            .allSubtypes(s.container!)
            .flatMap((c) => ws.ownMembers(c).filter((m) => m.kind === 'method' && m.name.toLowerCase() === s.name.toLowerCase()))
            .flatMap((m) => symLocation(ws, m) ?? []);
          if (overrides.length) lenses.push(show(r, plural(overrides.length, 'override'), overrides));
        }
      }
      return lenses;
    });
}

/** The nearest method of the same name in a parent class, interface or trait. */
function parentMethod(ws: Workspace, s: Sym): Sym | undefined {
  const seen = new Set<string>([s.container!.toLowerCase()]);
  const queue = [...ws.supers(s.container!)];
  while (queue.length) {
    const c = queue.shift()!;
    if (seen.has(c.toLowerCase())) continue;
    seen.add(c.toLowerCase());
    const m = ws.ownMembers(c).find((x) => x.kind === 'method' && x.name.toLowerCase() === s.name.toLowerCase());
    if (m) return m;
    queue.push(...ws.supers(c));
  }
  return undefined;
}

export function resolveCodeLens(ws: Workspace, lens: CodeLens): CodeLens {
  const { uri, offset, what } = lens.data as { uri: string; offset: number; what: string };
  const f = ws.files.get(uri);
  if (!f) return { ...lens, command: { title: '', command: '' } };
  const locs = what === 'implementations' || what === 'usages' ? implementations(ws, f, offset) : (() => {
    const t = ws.resolveAt(f, offset);
    return t ? locations(ws, ws.references(f, t, false)) : [];
  })();
  const n = locs.length;
  const word = what === 'implementations' ? 'implementation' : what === 'usages' ? 'usage' : 'reference';
  const title = `${n} ${word}${n === 1 ? '' : 's'}`;
  return { ...lens, command: { title, command: n ? 'phpilot.showReferences' : '', arguments: [uri, lens.range.start, locs] } };
}

// ---- Type hierarchy ------------------------------------------------------------

function hierarchyItem(ws: Workspace, s: Sym): TypeHierarchyItem | undefined {
  const f = ws.files.get(s.uri);
  if (!f || f.isStub) return undefined;
  return {
    name: s.name,
    kind: symbolKind(s) ?? SymbolKind.Class,
    detail: nsOf(s.fqn),
    uri: s.uri,
    range: range(f, s.start, s.end),
    selectionRange: range(f, s.nameStart, s.nameEnd),
    data: { fqn: s.fqn },
  };
}

export function prepareTypeHierarchy(ws: Workspace, f: FileInfo, offset: number): TypeHierarchyItem[] | null {
  const t = ws.resolveAt(f, offset);
  if (!t || t.kind !== 'symbol') return null;
  const s = t.syms[0];
  const type = TYPE_KINDS.has(s.kind) ? s : s.container ? ws.type(s.container) : undefined;
  const item = type && hierarchyItem(ws, type);
  return item ? [item] : null;
}

export function supertypes(ws: Workspace, item: TypeHierarchyItem): TypeHierarchyItem[] {
  return ws.supers((item.data as { fqn: string }).fqn).flatMap((c) => ws.types(c)).flatMap((s) => hierarchyItem(ws, s) ?? []);
}

export function subtypes(ws: Workspace, item: TypeHierarchyItem): TypeHierarchyItem[] {
  return ws.subtypes((item.data as { fqn: string }).fqn).flatMap((c) => ws.types(c)).flatMap((s) => hierarchyItem(ws, s) ?? []);
}

// ---- Inlay hints ---------------------------------------------------------------

export function inlayHints(ws: Workspace, f: FileInfo, r: Range): InlayHint[] {
  const from = f.doc.offsetAt(r.start);
  const to = f.doc.offsetAt(r.end);
  const { ast, tokens } = ws.full(f);
  const out: InlayHint[] = [];
  const inRange = (o: number) => o >= from && o <= to;
  const show = (type: string) => type.split('|').map((t) => (t.includes('\\') && !t.includes('(') ? shortName(t.replace(/^\?/, '')) : t)).join('|');
  walk(ast, (node) => {
    const loc = node.loc;
    if (loc && (loc.end.offset < from || loc.start.offset > to)) return false;
    if (['function', 'method', 'closure', 'arrowfunc'].includes(node.kind)) {
      functionHints(node);
      return;
    }
    if (node.kind !== 'call' && node.kind !== 'new') return;
    const args: any[] = node.arguments ?? [];
    if (!args.length) return;
    const params = ws.calleeOf(f, node)?.params ?? [];
    args.forEach((a, k) => {
      if (!a?.loc || k >= params.length || a.kind === 'namedargument' || a.kind === 'variadic') return;
      const p = params[k];
      if (p.variadic && k > params.length - 1) return;
      if (a.kind === 'variable' && a.name === p.name) return;
      if (a.loc.start.offset < from || a.loc.start.offset > to) return;
      // Skip arguments whose expression already spells the name, e.g. $this->name for $name.
      const ai = tokenIndexAt(tokens, a.loc.end.offset - 1);
      if (tokens[ai]?.text === p.name && nextSignificant(tokens, ai) >= 0) return;
      out.push({ position: f.doc.positionAt(a.loc.start.offset), label: `${p.variadic ? '...' : ''}${p.name}:`, kind: InlayHintKind.Parameter, paddingRight: true });
    });
  });
  return out;

  /** Inferred return type after the parameter list, and closure parameter types taken from the callee's callable type. */
  function functionHints(node: any): void {
    const start = node.kind === 'function' || node.kind === 'method' ? node.name?.loc?.end.offset ?? node.loc.start.offset : node.loc.start.offset;
    let open = tokenIndexAt(tokens, start);
    while (open < tokens.length && tokens[open].type !== '(') open++;
    let close = open < tokens.length ? matchingClose(tokens, open) : -1;
    if (close < 0) return;
    const after = nextSignificant(tokens, close);
    if (after >= 0 && tokens[after].type === 'T_USE') {
      const useOpen = nextSignificant(tokens, after);
      if (useOpen >= 0 && tokens[useOpen].type === '(') close = matchingClose(tokens, useOpen);
      if (close < 0) return;
    }
    const isCtor = node.kind === 'method' && String(node.name?.name).toLowerCase() === '__construct';
    if (!node.type && !isCtor && !node.isAbstract && node.body !== null && inRange(tokens[close].end)) {
      const t = ws.inferReturnType(f, node);
      if (t) out.push({ position: f.doc.positionAt(tokens[close].end), label: `: ${show(t)}`, kind: InlayHintKind.Type });
    }
    if (node.kind !== 'closure' && node.kind !== 'arrowfunc') return;
    const scope = ws.full(f).fns.find((s) => s.start === node.loc.start.offset);
    if (!scope) return;
    for (const p of node.arguments ?? []) {
      if (p.type || !p.loc || !inRange(p.loc.start.offset)) continue;
      const t = ws.closureParamType(f, scope, p.name?.name ?? '');
      if (t) out.push({ position: f.doc.positionAt(p.loc.start.offset), label: show(t), kind: InlayHintKind.Type, paddingRight: true });
    }
  }
}

// ---- Document links ------------------------------------------------------------

export function documentLinks(ws: Workspace, f: FileInfo): DocumentLink[] {
  const file = uriToPath(f.uri);
  if (!file) return [];
  const dir = path.dirname(file);
  const out: DocumentLink[] = [];
  walk(ws.full(f).ast, (node) => {
    if (node.kind !== 'include') return;
    const t = node.target;
    let str: any;
    if (t?.kind === 'string') str = t;
    else if (t?.kind === 'bin' && t.type === '.' && t.right?.kind === 'string' && t.left?.kind === 'magic' && /__DIR__/i.test(t.left.raw ?? t.left.value)) str = t.right;
    else if (t?.kind === 'bin' && t.type === '.' && t.right?.kind === 'string' && t.left?.kind === 'call' && /^dirname$/i.test(t.left.what?.name) && /__FILE__/i.test(t.left.arguments?.[0]?.raw ?? '')) str = t.right;
    else return;
    const rel = t.kind === 'string' ? str.value : str.value.replace(/^[\\/]+/, '');
    const target = t.kind === 'string' && path.isAbsolute(rel) ? rel : path.resolve(dir, rel);
    if (!fs.existsSync(target)) return;
    out.push({ range: range(f, str.loc.start.offset + 1, str.loc.end.offset - 1), target: pathToUri(target), tooltip: path.basename(target) });
  });
  return out;
}
