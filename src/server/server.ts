// Language server entry point: wires LSP requests to the index and feature handlers.
import * as fs from 'fs';
import * as path from 'path';
import {
  CodeActionKind, createConnection, DidChangeConfigurationNotification, FileChangeType, InitializeResult, ProposedFeatures,
  ResponseError, ServerCapabilities, TextDocuments, TextDocumentSyncKind, TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { FileInfo } from './analyzer';
import * as core from './features';
import * as adv from './advanced';
import { canonicalUri, pathToUri, uriToPath } from './uri';
import { Workspace } from './workspace';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const ws = new Workspace();
const STUBS_URI = 'phpilot-stubs:///builtin.php';

interface Settings {
  exclude: string[];
  maxSize: number;
  format: boolean;
  diagnostics: boolean;
  phpdoc: core.PhpdocOptions;
}
let settings: Settings = { exclude: ['**/.git/**', '**/node_modules/**'], maxSize: 1_000_000, format: true, diagnostics: true, phpdoc: { returnVoid: true, fullyQualified: false } };
let folders: string[] = [];
let canConfigure = false;
let canRenameFiles = false;

connection.onInitialize((params): InitializeResult => {
  folders = (params.workspaceFolders ?? []).map((f) => uriToPath(f.uri)).filter((p): p is string => !!p);
  if (!folders.length && params.rootUri) {
    const p = uriToPath(params.rootUri);
    if (p) folders.push(p);
  }
  canConfigure = !!params.capabilities.workspace?.configuration;
  const edits = params.capabilities.workspace?.workspaceEdit;
  canRenameFiles = !!edits?.documentChanges && !!edits.resourceOperations?.includes('rename');
  const stubs = path.join(__dirname, '..', '..', 'stubs', 'builtin.php');
  if (fs.existsSync(stubs)) ws.set(STUBS_URI, fs.readFileSync(stubs, 'utf8'), true);

  const capabilities: ServerCapabilities = {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: { triggerCharacters: ['$', '>', ':', '\\', '@', '*'] },
    signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [','] },
    definitionProvider: true,
    referencesProvider: true,
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    hoverProvider: true,
    documentHighlightProvider: true,
    documentFormattingProvider: true,
    renameProvider: { prepareProvider: true },
    foldingRangeProvider: true,
    implementationProvider: true,
    typeDefinitionProvider: true,
    declarationProvider: true,
    selectionRangeProvider: true,
    codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix, CodeActionKind.RefactorRewrite] },
    codeLensProvider: { resolveProvider: true },
    typeHierarchyProvider: true,
    inlayHintProvider: true,
    documentLinkProvider: { resolveProvider: false },
    workspace: { fileOperations: { willRename: { filters: [{ scheme: 'file', pattern: { glob: '**/*.php', matches: 'file' } }] } } },
  };
  return { capabilities, serverInfo: { name: 'PHPilot', version: '0.1.0' } };
});

connection.onInitialized(async () => {
  if (canConfigure) connection.client.register(DidChangeConfigurationNotification.type, undefined);
  await loadSettings();
  void indexWorkspace();
});

async function loadSettings(): Promise<void> {
  if (!canConfigure) return;
  const c = (await connection.workspace.getConfiguration('phpilot')) ?? {};
  settings = {
    exclude: c.files?.exclude ?? settings.exclude,
    maxSize: c.files?.maxSize ?? settings.maxSize,
    format: c.format?.enable ?? true,
    diagnostics: c.diagnostics?.enable ?? true,
    phpdoc: { returnVoid: c.phpdoc?.returnVoid ?? true, fullyQualified: c.phpdoc?.useFullyQualifiedNames ?? false },
  };
}

connection.onDidChangeConfiguration(async () => {
  await loadSettings();
  for (const d of documents.all()) scheduleDiagnostics(d.uri);
});

// ---- Workspace indexing ----------------------------------------------------------

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

function excluded(file: string): boolean {
  const norm = file.replace(/\\/g, '/');
  const rel = folders.map((f) => path.relative(f, file).replace(/\\/g, '/'));
  return settings.exclude.some((g) => {
    const re = globToRegExp(g);
    return re.test(norm) || rel.some((r) => re.test(r) || re.test(r + '/'));
  });
}

function collect(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!excluded(p + path.sep)) collect(p, out);
    } else if (e.isFile() && /\.php$/i.test(e.name) && !excluded(p)) out.push(p);
  }
}

function indexFile(file: string): void {
  const uri = pathToUri(file);
  if (ws.open.has(uri)) return;
  try {
    if (fs.statSync(file).size > settings.maxSize) return;
    ws.set(uri, fs.readFileSync(file, 'utf8'));
  } catch {
    ws.remove(uri);
  }
}

let indexing: Promise<void> | undefined;
/** Until the first index finishes, classes not yet read would be reported as undefined. */
let indexed = false;
function indexWorkspace(): Promise<void> {
  indexing ??= (async () => {
    const progress = await connection.window.createWorkDoneProgress();
    progress.begin('PHPilot', 0, 'Indexing', false);
    const files: string[] = [];
    for (const f of folders) collect(f, files);
    for (let i = 0; i < files.length; i++) {
      indexFile(files[i]);
      if (i % 50 === 49) {
        progress.report(Math.round((i / files.length) * 100), `Indexing ${i + 1}/${files.length}`);
        await new Promise((r) => setImmediate(r));
      }
    }
    progress.done();
    indexed = true;
    connection.sendNotification('phpilot/indexed', { files: files.length });
    for (const d of documents.all()) scheduleDiagnostics(d.uri);
    void connection.languages.inlayHint.refresh().catch(() => undefined);
  })().finally(() => (indexing = undefined));
  return indexing;
}

connection.onRequest('phpilot/reindex', async () => {
  for (const uri of [...ws.files.keys()]) if (!ws.open.has(uri) && uri !== STUBS_URI) ws.remove(uri);
  await indexWorkspace();
  return { files: ws.files.size - 1 };
});

/** `uri` itself, then each parent folder URI up to the drive or root. */
function* selfAndParents(uri: string): Generator<string> {
  for (let u = uri, i = u.length; i > 'file:///'.length; i = u.lastIndexOf('/', i - 1)) yield u.slice(0, i);
}

// Files written by other tools, such as AI agents, git or a formatter. A folder that is created, moved or deleted
// arrives as one event for the folder, so its PHP files are read or dropped here. One batch can hold thousands of
// events (deleting vendor, a checkout), so deletes share one scan of the index and each file is read once.
connection.onDidChangeWatchedFiles(({ changes }) => {
  // The position of each path's last delete and last create in the batch; a later delete of the path or a parent
  // folder cancels a create.
  const deleted = new Map<string, number>();
  const createdAt = new Map<string, number>();
  changes.forEach((c, i) => {
    const uri = canonicalUri(c.uri);
    if (ws.open.has(uri)) return;
    if (c.type === FileChangeType.Deleted || !uriToPath(uri)) deleted.set(uri, i);
    else createdAt.set(uri, i);
  });
  const created = new Set<string>();
  for (const [uri, i] of createdAt) {
    let cancelled = false;
    for (const u of selfAndParents(uri)) if ((deleted.get(u) ?? -1) > i) cancelled = true;
    if (!cancelled) created.add(uri);
  }
  let changed = false;
  if (deleted.size) {
    for (const key of [...ws.files.keys()]) {
      if (ws.open.has(key) || key === STUBS_URI) continue;
      for (const u of selfAndParents(key)) {
        if (!deleted.has(u)) continue;
        ws.remove(key);
        changed = true;
        break;
      }
    }
  }
  const toIndex = new Set<string>();
  for (const uri of created) {
    // A created parent folder reads this path already.
    let covered = false;
    for (const u of selfAndParents(uri)) if (u !== uri && created.has(u)) covered = true;
    if (covered) continue;
    const file = uriToPath(uri)!;
    if (/\.php$/i.test(file)) {
      if (!excluded(file)) toIndex.add(file);
      continue;
    }
    let dir = false;
    try {
      dir = fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
    } catch {
      // An unreadable path must not stop the rest of the batch.
    }
    if (dir && !excluded(file + path.sep)) {
      const files: string[] = [];
      collect(file, files);
      for (const f of files) toIndex.add(f);
    }
  }
  toIndex.forEach(indexFile);
  changed ||= toIndex.size > 0;
  if (!changed) return;
  // Open files may use what changed: recheck their errors and redraw hints and code lens.
  for (const d of documents.all()) scheduleDiagnostics(d.uri);
  void connection.languages.inlayHint.refresh().catch(() => undefined);
  void connection.sendRequest('workspace/codeLens/refresh').catch(() => undefined);
});

// ---- Open documents ------------------------------------------------------------------

documents.onDidChangeContent((e) => {
  const uri = canonicalUri(e.document.uri);
  ws.open.add(uri);
  ws.set(uri, e.document.getText());
  scheduleDiagnostics(e.document.uri);
});

documents.onDidClose((e) => {
  const uri = canonicalUri(e.document.uri);
  ws.open.delete(uri);
  const file = uriToPath(uri);
  if (file && fs.existsSync(file) && !excluded(file)) indexFile(file);
  else ws.remove(uri);
  connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
});

const pending = new Map<string, NodeJS.Timeout>();
function scheduleDiagnostics(uri: string): void {
  clearTimeout(pending.get(uri));
  pending.set(uri, setTimeout(() => {
    pending.delete(uri);
    const f = ws.files.get(canonicalUri(uri));
    if (!f || !documents.get(uri)) return;
    connection.sendDiagnostics({ uri, diagnostics: settings.diagnostics ? core.diagnostics(ws, f, indexed) : [] });
  }, 250));
}

// ---- Requests ----------------------------------------------------------------------

function file(uri: string): FileInfo | undefined {
  return ws.files.get(canonicalUri(uri));
}

function at<T>(params: { textDocument: { uri: string }; position: { line: number; character: number } }, fn: (f: FileInfo, offset: number) => T): T | null {
  const f = file(params.textDocument.uri);
  return f ? fn(f, f.doc.offsetAt(params.position)) : null;
}

function guard<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R | null {
  return (...a) => {
    try {
      return fn(...a);
    } catch (e: any) {
      if (e instanceof ResponseError) throw e;
      connection.console.error(`PHPilot: ${e?.stack ?? e}`);
      return null;
    }
  };
}

connection.onCompletion(guard((p) => at(p, (f, o) => core.completion(ws, f, o, settings.phpdoc))));
connection.onSignatureHelp(guard((p) => at(p, (f, o) => core.signatureHelp(ws, f, o))));
connection.onHover(guard((p) => at(p, (f, o) => core.hover(ws, f, o))));
connection.onDefinition(guard((p) => at(p, (f, o) => core.definition(ws, f, o))));
connection.onReferences(guard((p) => at(p, (f, o) => core.references(ws, f, o, p.context.includeDeclaration))));
connection.onDocumentHighlight(guard((p) => at(p, (f, o) => core.highlights(ws, f, o))));
connection.onDocumentSymbol(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? core.documentSymbols(f) : null;
}));
connection.onWorkspaceSymbol(guard((p) => core.workspaceSymbols(ws, p.query)));
connection.onDocumentFormatting(guard((p) => {
  const f = file(p.textDocument.uri);
  return f && settings.format ? core.format(ws, f, p.options) : null;
}));

connection.onPrepareRename(guard((p) => at(p, (f, o) => adv.prepareRename(ws, f, o))));
// File renames this server put in a rename edit. VS Code reports them back through willRenameFiles, and renaming the
// class again there would apply the same edits twice.
const ownRenames = new Map<string, number>();
const renameKey = (oldUri: string, newUri: string) => `${canonicalUri(oldUri)} -> ${canonicalUri(newUri)}`;
connection.onRenameRequest(guard((p) => at(p, (f, o) => {
  const edit = adv.rename(ws, f, o, p.newName, canRenameFiles);
  for (const c of edit?.documentChanges ?? []) if ('kind' in c && c.kind === 'rename') ownRenames.set(renameKey(c.oldUri, c.newUri), Date.now());
  return edit;
})));
connection.workspace.onWillRenameFiles(guard((p) => {
  const changes: Record<string, TextEdit[]> = {};
  for (const { oldUri, newUri } of p.files) {
    const uri = canonicalUri(oldUri);
    const key = renameKey(oldUri, newUri);
    const own = ownRenames.get(key);
    ownRenames.delete(key);
    if (own && Date.now() - own < 60_000) continue;
    for (const [u, edits] of Object.entries(adv.fileRenameEdits(ws, uri, canonicalUri(newUri), folders) ?? {})) (changes[u] ??= []).push(...edits);
  }
  return Object.keys(changes).length ? { changes } : null;
}));
connection.onFoldingRanges(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? adv.foldingRanges(ws, f) : null;
}));
connection.onImplementation(guard((p) => at(p, (f, o) => adv.implementations(ws, f, o))));
connection.onTypeDefinition(guard((p) => at(p, (f, o) => adv.typeDefinition(ws, f, o))));
connection.onDeclaration(guard((p) => at(p, (f, o) => adv.declaration(ws, f, o))));
connection.onSelectionRanges(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? adv.selectionRanges(ws, f, p.positions.map((pos) => f.doc.offsetAt(pos))) : null;
}));
connection.onCodeAction(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? adv.codeActions(ws, f, p, settings.phpdoc) : null;
}));
connection.onCodeLens(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? adv.codeLenses(ws, f) : null;
}));
connection.onCodeLensResolve((lens) => guard(() => adv.resolveCodeLens(ws, lens))() ?? lens);
connection.languages.typeHierarchy.onPrepare(guard((p) => at(p, (f, o) => adv.prepareTypeHierarchy(ws, f, o))));
connection.languages.typeHierarchy.onSupertypes(guard((p) => adv.supertypes(ws, p.item)));
connection.languages.typeHierarchy.onSubtypes(guard((p) => adv.subtypes(ws, p.item)));
connection.languages.inlayHint.on(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? adv.inlayHints(ws, f, p.range) : null;
}));
connection.onDocumentLinks(guard((p) => {
  const f = file(p.textDocument.uri);
  return f ? adv.documentLinks(ws, f) : null;
}));

documents.listen(connection);
connection.listen();
