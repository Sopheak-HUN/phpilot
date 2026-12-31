// Core editing features. Each handler takes the index, the file and an offset and returns LSP results.
import {
  CompletionItem, CompletionItemKind, CompletionList, Diagnostic, DiagnosticSeverity, DiagnosticTag, DocumentHighlight,
  DocumentSymbol, FormattingOptions, Hover, InsertTextFormat, Location, MarkupKind, ParameterInformation, Range,
  SignatureHelp, SymbolInformation, SymbolKind, TextEdit,
} from 'vscode-languageserver';
import { FileInfo, Sym, TYPE_KINDS, MEMBER_KINDS, SCALAR_TYPES, analyze, cleanDoc, nsOf, shortName, splitTop } from './analyzer';
import { Token, tokenIndexAt, prevSignificant, isTrivia, isNameToken, OBJECT_OPS, walk } from './php';
import { Workspace, Ref, chainStart } from './workspace';

// ---- Shared helpers ----------------------------------------------------------

export function range(f: FileInfo, start: number, end: number): Range {
  return { start: f.doc.positionAt(start), end: f.doc.positionAt(end) };
}

export function locations(ws: Workspace, refs: Ref[]): Location[] {
  return refs.flatMap((r) => {
    const f = ws.files.get(r.uri);
    return f && !f.isStub ? [{ uri: r.uri, range: range(f, r.start, r.end) }] : [];
  });
}

export function symLocation(ws: Workspace, s: Sym): Location | undefined {
  return locations(ws, [{ uri: s.uri, start: s.nameStart, end: s.nameEnd }])[0];
}

const SYMBOL_KINDS: Record<string, SymbolKind> = {
  class: SymbolKind.Class, interface: SymbolKind.Interface, trait: SymbolKind.Class, enum: SymbolKind.Enum,
  function: SymbolKind.Function, constant: SymbolKind.Constant, method: SymbolKind.Method, property: SymbolKind.Property,
  classconstant: SymbolKind.Constant, enumcase: SymbolKind.EnumMember,
};
export const symbolKind = (s: Sym) => (s.kind === 'method' && s.name.toLowerCase() === '__construct' ? SymbolKind.Constructor : SYMBOL_KINDS[s.kind]);

const COMPLETION_KINDS: Record<string, CompletionItemKind> = {
  class: CompletionItemKind.Class, interface: CompletionItemKind.Interface, trait: CompletionItemKind.Module, enum: CompletionItemKind.Enum,
  function: CompletionItemKind.Function, constant: CompletionItemKind.Constant, method: CompletionItemKind.Method,
  property: CompletionItemKind.Property, classconstant: CompletionItemKind.Constant, enumcase: CompletionItemKind.EnumMember,
};

export function paramText(p: { name: string; type: string; variadic: boolean; byref: boolean; defaultText?: string }): string {
  return `${p.type ? p.type + ' ' : ''}${p.byref ? '&' : ''}${p.variadic ? '...' : ''}$${p.name}${p.defaultText ? ' = ' + p.defaultText : ''}`;
}

export function signature(s: Sym): string {
  const mods = [s.isAbstract && s.kind !== 'interface' && !MEMBER_KINDS.has(s.kind) ? 'abstract' : '', MEMBER_KINDS.has(s.kind) && s.kind !== 'enumcase' ? s.visibility : '', s.isStatic && s.kind !== 'classconstant' && s.kind !== 'enumcase' ? 'static' : '']
    .filter(Boolean)
    .join(' ');
  const pre = mods ? mods + ' ' : '';
  switch (s.kind) {
    case 'class':
    case 'interface':
    case 'trait':
    case 'enum': {
      const ext = s.extends?.length ? ` extends ${s.extends.map(shortName).join(', ')}` : '';
      const impl = s.implements?.length ? ` implements ${s.implements.map(shortName).join(', ')}` : '';
      const ns = nsOf(s.fqn);
      return `${ns ? `namespace ${ns};\n\n` : ''}${pre}${s.kind} ${s.name}${ext}${impl}`;
    }
    case 'function':
    case 'method':
      return `${pre}function ${s.name}(${(s.params ?? []).map(paramText).join(', ')})${s.type ? ': ' + s.type.split('|').map(displayType).join('|') : ''}`;
    case 'property':
      return `${pre}${s.type ? s.type.split('|').map(displayType).join('|') + ' ' : ''}$${s.name}`;
    case 'classconstant':
    case 'constant':
      return `${pre}const ${s.name}${s.type ? ' = ' + s.type : ''}`;
    case 'enumcase':
      return `case ${s.name}`;
  }
}

function displayType(t: string): string {
  const nullable = t.startsWith('?');
  const core = nullable ? t.slice(1) : t;
  return (nullable ? '?' : '') + (core.includes('\\') ? shortName(core) : core);
}

export function hoverMarkdown(s: Sym): string {
  const owner = s.container ? `${shortName(s.container)}::` : '';
  const head = '```php\n<?php\n' + (owner && s.kind !== 'enumcase' ? `// ${owner}${s.name}\n` : '') + signature(s) + '\n```';
  const doc = cleanDoc(s.doc);
  return doc ? `${head}\n\n---\n\n${formatDoc(doc)}` : head;
}

function formatDoc(doc: string): string {
  return doc
    .split('\n')
    .map((l) => l.replace(/^@(\w+)\s*(.*)$/, (_m, tag, rest) => `_@${tag}_ ${rest.replace(/(\$\w+)/, '`$1`')}`))
    .join('  \n');
}

/** How to write class `fqn` at `offset`: the name to insert, plus a `use` statement edit when one is needed. */
export function importFor(ws: Workspace, f: FileInfo, offset: number, fqn: string, kind: 'class' | 'function' = 'class'): { text: string; edit?: TextEdit } {
  const ns = ws.nsAt(f, offset);
  const short = shortName(fqn);
  if (nsOf(fqn).toLowerCase() === ns.name.toLowerCase()) return { text: short };
  const same = ns.uses.find((u) => u.kind === kind && u.fqn.toLowerCase() === fqn.toLowerCase());
  if (same) return { text: same.alias };
  if (kind === 'function' && !nsOf(fqn)) return { text: short };
  const clash =
    ns.uses.some((u) => u.kind === kind && u.alias.toLowerCase() === short.toLowerCase()) ||
    (kind === 'class' && ws.types(ns.name ? `${ns.name}\\${short}` : short).length > 0);
  if (clash) return { text: `\\${fqn}` };
  if (!ns.name && !nsOf(fqn)) return { text: short };
  const stmt = `use ${kind === 'function' ? 'function ' : ''}${fqn};`;
  const last = ns.uses.reduce((m, u) => Math.max(m, u.statementEnd), -1);
  let at: number;
  let insert: string;
  if (last >= 0) {
    at = last;
    insert = `\n${stmt}`;
  } else if (ns.declEnd >= 0) {
    at = ns.declEnd;
    insert = `\n\n${stmt}`;
  } else {
    const open = ws.full(f).tokens.find((t) => t.type === 'T_OPEN_TAG');
    if (!open) return { text: `\\${fqn}` };
    at = open.end;
    insert = open.text.endsWith('\n') ? `\n${stmt}\n` : `\n\n${stmt}\n`;
  }
  const pos = f.doc.positionAt(at);
  return { text: short, edit: TextEdit.insert(pos, insert) };
}

// ---- PHPDoc ------------------------------------------------------------------------

export interface PhpdocOptions {
  /** Add `@return void` for functions that return nothing. */
  returnVoid: boolean;
  /** Write class names fully qualified instead of as imported. */
  fullyQualified: boolean;
}

/** A type written the way the docblock at `offset` should show it. */
function docType(ws: Workspace, f: FileInfo, offset: number, type: string, opts: PhpdocOptions): string {
  const ns = ws.nsAt(f, offset);
  return splitTop(type, '|')
    .flatMap((p) => (p.startsWith('?') ? [p.slice(1), 'null'] : [p]))
    .map((p) => {
      const core = p.replace(/(\[\])+$/, '');
      const suffix = p.slice(core.length);
      if (!core.includes('\\') && !ws.types(core).length) return p;
      if (opts.fullyQualified) return `\\${core}${suffix}`;
      if (nsOf(core).toLowerCase() === ns.name.toLowerCase()) return shortName(core) + suffix;
      const used = ns.uses.find((u) => u.kind === 'class' && u.fqn.toLowerCase() === core.toLowerCase());
      return (used ? used.alias : `\\${core}`) + suffix;
    })
    .join('|');
}

/** Docblock body lines (without the comment markers) for a declaration. `summary` fills the first line. */
export function phpdocLines(ws: Workspace, f: FileInfo, s: Sym, opts: PhpdocOptions, summary: string): string[] {
  const t = (type: string) => docType(ws, f, s.start, type, opts);
  if (s.kind === 'property') return [summary, '', `@var ${s.type ? t(s.type) : 'mixed'}`];
  if (s.kind !== 'function' && s.kind !== 'method') return [summary];
  const node = findNode(ws.full(f).ast, s.start, ['function', 'method']);
  const tags = (s.params ?? []).map((p) => `@param ${p.type ? t(p.type) : 'mixed'} ${p.variadic ? '...' : ''}$${p.name}`);
  if (s.name.toLowerCase() !== '__construct') {
    const ret = s.type || (node && !s.isAbstract ? ws.inferReturnType(f, node) : '') || 'mixed';
    if (ret !== 'void' || opts.returnVoid) tags.push(`@return ${t(ret)}`);
  }
  const thrown = new Set<string>();
  if (node?.body) {
    walk(node.body, (n) => {
      if (['function', 'closure', 'arrowfunc', 'class'].includes(n.kind)) return false;
      if (n.kind === 'throw' && n.what?.kind === 'new' && n.what.what?.kind === 'name') thrown.add(ws.resolveClassRef(f, n.what.what.name, n.what.what.loc.start.offset));
    });
  }
  for (const x of thrown) tags.push(`@throws ${t(x)}`);
  return tags.length ? [summary, '', ...tags] : [summary];
}

function findNode(ast: any, start: number, kinds: string[]): any {
  let found: any;
  walk(ast, (n) => {
    if (found) return false;
    if (kinds.includes(n.kind) && n.loc?.start.offset === start) found = n;
  });
  return found;
}

const snippetEscape = (s: string) => s.replace(/[\\$}]/g, '\\$&');

/** Completion that expands `/**` above a declaration into a full docblock. */
function phpdocCompletion(ws: Workspace, f: FileInfo, docStart: number, offset: number, opts: PhpdocOptions): CompletionItem | undefined {
  const text = f.doc.getText();
  const after = text.slice(offset);
  const close = /^[ \t]*\*\/[ \t]*(?=\r?\n|$)/.exec(after);
  const source = close ? text : text.slice(0, offset) + ' */' + after;
  const target = close ? f : analyze(f.uri, source, { keepFull: true });
  const commentEnd = close ? offset + close[0].length : offset + 3;
  const next = target.symbols.filter((s) => s.start >= commentEnd).sort((a, b) => a.start - b.start)[0];
  if (!next || !/^\s*(#\[[^\]]*\]\s*)*$/.test(source.slice(commentEnd, next.start))) return undefined;
  const lines = phpdocLines(ws, target, next, opts, '\u0000');
  const body = lines.map((l) => (l === '\u0000' ? ' * ${1}' : l ? ` * ${snippetEscape(l)}` : ' *')).join('\n');
  const end = close ? commentEnd : offset;
  return {
    label: '/** */',
    kind: CompletionItemKind.Snippet,
    detail: 'PHPDoc',
    filterText: text.slice(docStart, end),
    textEdit: TextEdit.replace(range(f, docStart, end), `/**\n${body}\n */`),
    insertTextFormat: InsertTextFormat.Snippet,
    sortText: '0',
  };
}

// ---- Completion ----------------------------------------------------------------

const KEYWORDS = [
  'abstract', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class', 'clone', 'const', 'continue', 'declare', 'default', 'do',
  'echo', 'else', 'elseif', 'empty', 'enum', 'extends', 'false', 'final', 'finally', 'fn', 'for', 'foreach', 'function', 'global',
  'if', 'implements', 'include', 'include_once', 'instanceof', 'insteadof', 'interface', 'isset', 'list', 'match', 'namespace',
  'new', 'null', 'print', 'private', 'protected', 'public', 'readonly', 'require', 'require_once', 'return', 'self', 'static',
  'switch', 'throw', 'trait', 'true', 'try', 'unset', 'use', 'while', 'yield', 'parent',
];
const SUPERGLOBALS = ['GLOBALS', '_SERVER', '_GET', '_POST', '_FILES', '_COOKIE', '_SESSION', '_REQUEST', '_ENV'];
const DOC_TAGS = ['param', 'return', 'var', 'throws', 'deprecated', 'see', 'since', 'template', 'property', 'method', 'inheritDoc', 'internal', 'author'];
const MAX_ITEMS = 300;

function fuzzy(label: string, prefix: string): boolean {
  if (!prefix) return true;
  const l = label.toLowerCase();
  const p = prefix.toLowerCase();
  if (l[0] !== p[0]) return false;
  let i = 0;
  for (const c of l) if (c === p[i] && ++i === p.length) return true;
  return false;
}

function visibleFrom(ws: Workspace, m: Sym, ctx: string | undefined): boolean {
  if (!m.visibility || m.visibility === 'public') return true;
  if (!ctx) return false;
  if (m.visibility === 'private') return ctx.toLowerCase() === m.container!.toLowerCase();
  return ws.isSubtypeOf(ctx, m.container!) || ws.isSubtypeOf(m.container!, ctx);
}

function memberItem(m: Sym, insertDollar: boolean): CompletionItem {
  const isMethod = m.kind === 'method';
  const label = m.kind === 'property' && insertDollar ? `$${m.name}` : m.name;
  return {
    label,
    kind: COMPLETION_KINDS[m.kind],
    detail: signature(m),
    documentation: m.doc ? { kind: MarkupKind.Markdown, value: formatDoc(cleanDoc(m.doc)) } : undefined,
    insertText: isMethod ? (m.params?.length ? `${m.name}($0)` : `${m.name}()`) : label,
    insertTextFormat: isMethod ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    command: isMethod && m.params?.length ? { title: 'Parameter hints', command: 'editor.action.triggerParameterHints' } : undefined,
    sortText: (m.kind === 'property' ? '0' : m.kind === 'method' ? '1' : '2') + m.name.toLowerCase(),
  };
}

export function completion(ws: Workspace, f: FileInfo, offset: number, phpdoc: PhpdocOptions = { returnVoid: true, fullyQualified: false }): CompletionList {
  const empty: CompletionList = { isIncomplete: false, items: [] };
  const text = f.doc.getText();
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const docOpen = /^\s*(\/\*\*)\s*$/.exec(text.slice(lineStart, offset));
  if (docOpen) {
    const item = phpdocCompletion(ws, f, lineStart + docOpen.index + docOpen[0].indexOf('/**'), offset, phpdoc);
    return { isIncomplete: false, items: item ? [item] : [] };
  }
  const toks = ws.full(f).tokens;
  const here = toks[tokenIndexAt(toks, offset - 1)];
  if (here && offset > here.start && offset <= here.end) {
    if (here.type === 'T_DOC_COMMENT' && /@\w*$/.test(text.slice(here.start, offset))) {
      return { isIncomplete: false, items: DOC_TAGS.map((t) => ({ label: `@${t}`, kind: CompletionItemKind.Keyword, insertText: t, filterText: t })) };
    }
    if (['T_COMMENT', 'T_DOC_COMMENT', 'T_CONSTANT_ENCAPSED_STRING', 'T_ENCAPSED_AND_WHITESPACE', 'T_INLINE_HTML'].includes(here.type)) return empty;
    if (here.type === 'T_CLOSE_TAG' && offset > here.start + 1) return empty;
  }
  if (!toks.some((t) => t.type === 'T_OPEN_TAG' || t.type === 'T_OPEN_TAG_WITH_ECHO')) return empty;

  const prefix = /[\w\\$]*$/.exec(text.slice(Math.max(0, offset - 256), offset))![0];
  const prefixStart = offset - prefix.length;
  let j = tokenIndexAt(toks, prefixStart - 1);
  while (j >= 0 && (isTrivia(toks[j]) || toks[j].start >= prefixStart)) j--;
  const before = j >= 0 ? toks[j] : undefined;
  const ctx = ws.classAt(f, offset);
  const replace = range(f, prefixStart, offset);
  const items: CompletionItem[] = [];
  let incomplete = false;
  const addItem = (it: CompletionItem) => {
    if (items.length >= MAX_ITEMS) {
      incomplete = true;
      return;
    }
    items.push(it);
  };
  const bare = prefix.replace(/^\$/, '');

  // $obj-> and Class::
  if (before && (OBJECT_OPS.has(before.type) || before.type === 'T_DOUBLE_COLON')) {
    const isStatic = before.type === 'T_DOUBLE_COLON';
    const start = chainStart(toks, j);
    const recv = start >= 0 ? toks[start] : undefined;
    const viaParent = isStatic && recv && isNameToken(recv) && ['parent', 'self', 'static'].includes(recv.text.toLowerCase()) && start === prevSignificant(toks, j);
    const seen = new Set<string>();
    for (const c of ws.receiverClasses(f, j)) {
      for (const m of ws.membersOf(c)) {
        if (!visibleFrom(ws, m, ctx)) continue;
        if (isStatic) {
          const ok = m.kind === 'classconstant' || m.kind === 'enumcase' || m.isStatic || (viaParent && m.kind === 'method');
          if (!ok) continue;
        } else if (m.kind !== 'method' && m.kind !== 'property') continue;
        else if (m.isStatic && m.kind === 'property') continue;
        const it = memberItem(m, isStatic);
        if (seen.has(it.label) || !fuzzy(it.label.replace(/^\$/, ''), bare)) continue;
        seen.add(it.label);
        addItem({ ...it, textEdit: TextEdit.replace(replace, it.insertText ?? it.label), insertText: undefined });
      }
      if (isStatic && !seen.has('class')) addItem({ label: 'class', kind: CompletionItemKind.Keyword, sortText: '3class' });
    }
    return { isIncomplete: incomplete, items };
  }

  // Variables
  if (prefix.startsWith('$')) {
    const scope = ws.fnAt(f, offset);
    const from = scope?.start ?? 0;
    const to = scope?.end ?? text.length;
    const names = new Set<string>();
    if (ctx && scope && scope.kind !== 'function') names.add('this');
    for (const p of scope?.params ?? []) names.add(p.name);
    for (const o of f.occs) if (o.kind === 'variable' && o.start >= from && o.end <= to && o.start !== prefixStart) names.add(o.name);
    for (const g of SUPERGLOBALS) names.add(g);
    for (const n of names) {
      if (!fuzzy(n, bare)) continue;
      const type = n === 'this' ? ctx ?? '' : scope?.params.find((p) => p.name === n)?.type ?? '';
      addItem({ label: `$${n}`, kind: CompletionItemKind.Variable, detail: type || undefined, textEdit: TextEdit.replace(replace, `$${n}`), sortText: SUPERGLOBALS.includes(n) ? `1${n}` : `0${n}` });
    }
    return { isIncomplete: incomplete, items };
  }

  const prevType = before?.type ?? '';
  const qualified = prefix.includes('\\');
  const onlyTypes = ['T_NEW', 'T_EXTENDS', 'T_IMPLEMENTS', 'T_INSTANCEOF', 'T_USE', 'T_CATCH'].includes(prevType) || (prevType === '(' && toks[prevSignificant(toks, j)]?.type === 'T_CATCH');
  const importing = prevType === 'T_USE' && !ctx;
  const typeOk = (s: Sym) =>
    prevType === 'T_NEW' ? s.kind === 'class' && !s.isAbstract : prevType === 'T_IMPLEMENTS' ? s.kind === 'interface' : prevType === 'T_USE' && ctx ? s.kind === 'trait' : prevType === 'T_EXTENDS' ? s.kind === 'class' || s.kind === 'interface' : true;

  if (!onlyTypes && !qualified) {
    for (const k of KEYWORDS) if (fuzzy(k, prefix)) addItem({ label: k, kind: CompletionItemKind.Keyword, sortText: `9${k}` });
  }
  for (const s of ws.topLevel()) {
    const isType = TYPE_KINDS.has(s.kind);
    if (onlyTypes && (!isType || !typeOk(s))) continue;
    const matchOn = qualified || importing ? s.fqn : s.name;
    if (!fuzzy(matchOn, prefix.replace(/^\\/, ''))) continue;
    const label = importing ? s.fqn : s.name;
    let insert = label;
    let extra: TextEdit[] | undefined;
    if (qualified) insert = (prefix.startsWith('\\') ? '\\' : '') + s.fqn;
    else if (isType && !importing) {
      const imp = importFor(ws, f, offset, s.fqn);
      insert = imp.text;
      extra = imp.edit ? [imp.edit] : undefined;
    } else if (s.kind === 'function') {
      const imp = importFor(ws, f, offset, s.fqn, 'function');
      insert = imp.text;
      extra = imp.edit ? [imp.edit] : undefined;
    }
    const isFn = s.kind === 'function';
    if (isFn && !importing) insert += s.params?.length ? '($0)' : '()';
    if (prevType === 'T_NEW') insert += '($0)';
    addItem({
      label,
      kind: COMPLETION_KINDS[s.kind],
      detail: isFn ? signature(s) : s.fqn,
      labelDetails: isType && !importing && nsOf(s.fqn) ? { description: nsOf(s.fqn) } : undefined,
      documentation: s.doc ? { kind: MarkupKind.Markdown, value: formatDoc(cleanDoc(s.doc)) } : undefined,
      textEdit: TextEdit.replace(replace, insert),
      insertTextFormat: insert.includes('$0') ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
      additionalTextEdits: extra,
      command: insert.includes('($0)') && (s.params?.length || prevType === 'T_NEW') ? { title: 'Parameter hints', command: 'editor.action.triggerParameterHints' } : undefined,
      sortText: (f.isStub ? '5' : '4') + s.name.toLowerCase(),
    });
  }
  return { isIncomplete: incomplete, items };
}

// ---- Signature help ------------------------------------------------------------

export function signatureHelp(ws: Workspace, f: FileInfo, offset: number): SignatureHelp | null {
  const toks = ws.full(f).tokens;
  let depth = 0;
  let commas = 0;
  let open = -1;
  for (let j = tokenIndexAt(toks, offset - 1); j >= 0; j--) {
    const t = toks[j];
    if (t.start >= offset) continue;
    if (t.type === ')' || t.type === ']' || t.type === '}') depth++;
    else if (t.type === '(' || t.type === '[' || t.type === '{' || t.type === 'T_CURLY_OPEN') {
      if (depth > 0) depth--;
      else if (t.type === '(') {
        open = j;
        break;
      } else if (t.type === '[') commas = 0;
      else return null;
    } else if (depth === 0 && t.type === ',') commas++;
    else if (depth === 0 && t.type === ';') return null;
  }
  if (open < 0) return null;
  const fn = calleeAt(ws, f, toks, open);
  if (!fn) return null;
  const params = fn.params ?? [];
  const parts = params.map(paramText);
  let label = `${fn.name}(`;
  const info: ParameterInformation[] = [];
  parts.forEach((p, k) => {
    if (k) label += ', ';
    info.push({ label: [label.length, label.length + p.length] });
    label += p;
  });
  label += ')' + (fn.type ? `: ${fn.type.split('|').map(displayType).join('|')}` : '');
  const last = params.length - 1;
  return {
    signatures: [{ label, parameters: info, documentation: fn.doc ? { kind: MarkupKind.Markdown, value: formatDoc(cleanDoc(fn.doc)) } : undefined }],
    activeSignature: 0,
    activeParameter: last >= 0 && params[last].variadic ? Math.min(commas, last) : commas,
  };
}

/** The function, method or constructor called by the `(` at token index open. */
export function calleeAt(ws: Workspace, f: FileInfo, toks: Token[], open: number): Sym | undefined {
  const p = prevSignificant(toks, open);
  if (p < 0) return undefined;
  const t = toks[p];
  const pp = prevSignificant(toks, p);
  if (isNameToken(t) && pp >= 0 && toks[pp].type === 'T_NEW') {
    return ws.findMember(ws.resolveClassRef(f, t.text, t.start), '__construct', 'method');
  }
  if (!isNameToken(t)) return undefined;
  if (pp >= 0 && (OBJECT_OPS.has(toks[pp].type) || toks[pp].type === 'T_DOUBLE_COLON')) {
    for (const c of ws.receiverClasses(f, pp)) {
      const m = ws.findMember(c, t.text, 'method');
      if (m) return m;
    }
    return undefined;
  }
  return ws.lookupFunction(f, t.text, t.start);
}

// ---- Hover, definition, references, highlights -------------------------------

export function hover(ws: Workspace, f: FileInfo, offset: number): Hover | null {
  const target = ws.resolveAt(f, offset);
  if (!target) return null;
  if (target.kind === 'variable') {
    const type = ws.varType(f, target.name, target.start);
    return { contents: { kind: MarkupKind.Markdown, value: '```php\n<?php\n' + (type ? type.split('|').map(displayType).join('|') + ' ' : '') + `$${target.name}\n\`\`\`` }, range: range(f, target.start, target.end) };
  }
  return { contents: { kind: MarkupKind.Markdown, value: hoverMarkdown(target.syms[0]) }, range: range(f, target.start, target.end) };
}

export function definition(ws: Workspace, f: FileInfo, offset: number): Location[] {
  const target = ws.resolveAt(f, offset);
  if (!target) return [];
  if (target.kind === 'variable') {
    const first = ws.references(f, target, true)[0];
    return first ? locations(ws, [first]) : [];
  }
  return target.syms.flatMap((s) => symLocation(ws, s) ?? []);
}

export function references(ws: Workspace, f: FileInfo, offset: number, includeDeclaration: boolean): Location[] {
  const target = ws.resolveAt(f, offset);
  return target ? locations(ws, ws.references(f, target, includeDeclaration)) : [];
}

export function highlights(ws: Workspace, f: FileInfo, offset: number): DocumentHighlight[] {
  const target = ws.resolveAt(f, offset);
  if (!target) return [];
  return ws.references(f, target, true, f.uri).map((r) => ({ range: range(f, r.start, r.end) }));
}

// ---- Symbols -------------------------------------------------------------------

export function documentSymbols(f: FileInfo): DocumentSymbol[] {
  const top: DocumentSymbol[] = [];
  const byFqn = new Map<string, DocumentSymbol>();
  const make = (s: Sym): DocumentSymbol => ({
    name: s.kind === 'property' ? `$${s.name}` : s.name,
    kind: symbolKind(s),
    detail: s.kind === 'method' || s.kind === 'function' ? `(${(s.params ?? []).map(paramText).join(', ')})` : undefined,
    range: range(f, s.start, s.end),
    selectionRange: range(f, s.nameStart, s.nameEnd),
    children: TYPE_KINDS.has(s.kind) ? [] : undefined,
  });
  for (const s of f.symbols) {
    if (MEMBER_KINDS.has(s.kind)) continue;
    const d = make(s);
    if (TYPE_KINDS.has(s.kind)) byFqn.set(s.fqn, d);
    top.push(d);
  }
  for (const s of f.symbols) if (MEMBER_KINDS.has(s.kind)) byFqn.get(s.container!)?.children!.push(make(s));
  return top;
}

export function workspaceSymbols(ws: Workspace, query: string): SymbolInformation[] {
  const out: SymbolInformation[] = [];
  const q = query.replace(/^\$/, '');
  for (const f of ws.files.values()) {
    if (f.isStub) continue;
    for (const s of f.symbols) {
      if (!fuzzy(s.name, q)) continue;
      out.push({ name: s.kind === 'property' ? `$${s.name}` : s.name, kind: symbolKind(s), containerName: s.container ?? nsOf(s.fqn), location: { uri: f.uri, range: range(f, s.nameStart, s.nameEnd) } });
      if (out.length >= 1000) return out;
    }
  }
  return out;
}

// ---- Diagnostics ---------------------------------------------------------------

/** Name nodes the AST uses as class references: `new X`, `extends X`, `X::`, `instanceof X`, `catch (X)`, type hints and trait uses. */
function classNameNodes(ast: any): any[] {
  const out: any[] = [];
  const types = (t: any): void => {
    if (!t) return;
    if (t.kind === 'name') out.push(t);
    else if (t.kind === 'uniontype' || t.kind === 'intersectiontype') (t.types ?? []).forEach(types);
  };
  walk(ast, (n) => {
    switch (n.kind) {
      case 'new':
      case 'staticlookup':
        if (n.what?.kind === 'name') out.push(n.what);
        break;
      case 'class':
      case 'interface':
      case 'enum':
        for (const x of [...(Array.isArray(n.extends) ? n.extends : n.extends ? [n.extends] : []), ...(n.implements ?? [])]) types(x);
        break;
      case 'bin':
        if (n.type === 'instanceof') types(n.right);
        break;
      case 'catch':
        (n.what ?? []).forEach(types);
        break;
      case 'traituse':
        (n.traits ?? []).forEach(types);
        break;
      case 'parameter':
      case 'property':
      case 'method':
      case 'function':
      case 'closure':
      case 'arrowfunc':
        types(n.type);
        break;
    }
  });
  return out;
}

/** `checkTypes` reports classes that do not exist; leave it off until the workspace index is complete. */
export function diagnostics(ws: Workspace, f: FileInfo, checkTypes = true): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (checkTypes && !f.errors.length) {
    for (const n of classNameNodes(ws.full(f).ast)) {
      const lower = String(n.name).toLowerCase();
      if (lower === 'self' || lower === 'static' || lower === 'parent' || SCALAR_TYPES.has(lower) || !n.loc) continue;
      const fqn = ws.resolveClassRef(f, n.name, n.loc.start.offset);
      if (!fqn || ws.types(fqn).length) continue;
      // A global name may be a built-in class the stubs lack; only report it when a namespaced class of that name exists.
      if (!fqn.includes('\\') && !hasTypeNamed(ws, fqn)) continue;
      out.push({ range: range(f, n.loc.start.offset, n.loc.end.offset), severity: DiagnosticSeverity.Error, message: `Undefined type '${fqn}'.`, source: 'phpilot', code: 'undefinedType' });
    }
  }
  const seen = new Set<number>();
  for (const e of f.errors) {
    if (seen.has(e.offset) || seen.size >= 5) continue;
    seen.add(e.offset);
    out.push({ range: range(f, e.offset, e.offset + 1), severity: DiagnosticSeverity.Error, message: e.message, source: 'phpilot', code: 'syntax' });
  }
  const text = f.doc.getText();
  const docText = ws.full(f).tokens.filter((t) => t.type === 'T_DOC_COMMENT').map((t) => t.text).join('\n');
  for (const ns of f.namespaces) {
    for (const u of ns.uses) {
      const alias = u.alias.toLowerCase();
      const used = f.occs.some((o) => {
        if (o.kind !== 'name' || o.start < ns.start || o.end > ns.end || (o.start >= u.statementStart && o.end <= u.statementEnd)) return false;
        const written = text.slice(o.start, o.end);
        return written.split('\\')[0].toLowerCase() === alias;
      });
      if (used || (u.kind === 'class' && new RegExp(`(^|[^\\w\\\\$])${u.alias}\\b`).test(docText))) continue;
      out.push({
        range: range(f, u.start, u.end),
        severity: DiagnosticSeverity.Hint,
        tags: [DiagnosticTag.Unnecessary],
        message: `'${u.fqn}' is imported but not used.`,
        source: 'phpilot',
        code: 'unusedImport',
      });
    }
  }
  return out;
}

function hasTypeNamed(ws: Workspace, name: string): boolean {
  const lower = name.toLowerCase();
  for (const s of ws.topLevel()) if (TYPE_KINDS.has(s.kind) && s.name.toLowerCase() === lower) return true;
  return false;
}

// ---- Formatting ----------------------------------------------------------------

const OPENERS = new Set(['(', '[', '{', 'T_CURLY_OPEN', 'T_DOLLAR_OPEN_CURLY_BRACES']);
const CLOSERS = new Set([')', ']', '}']);
const OPAQUE = new Set(['T_WHITESPACE', 'T_OPEN_TAG']);

/** Re-indents PHP code by bracket depth and trims trailing whitespace. Files with inline HTML only get trailing whitespace trimmed. */
export function format(ws: Workspace, f: FileInfo, options: FormattingOptions): TextEdit[] {
  const text = f.doc.getText();
  const toks = ws.full(f).tokens;
  if (f.errors.length) return [];
  const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  const hasHtml = toks.some((t) => t.type === 'T_INLINE_HTML' && t.text.trim());
  const lines = text.split(/\r?\n/);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const out: string[] = [];

  let ti = 0;
  const stack: number[] = []; // line number of each open bracket
  const caseLevels: number[] = [];
  let offset = 0;
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln];
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + (text.startsWith('\r\n', lineEnd) ? 2 : 1);

    // Bracket stack state at the start of this line.
    while (ti < toks.length && toks[ti].end <= lineStart) {
      const t = toks[ti];
      if (OPENERS.has(t.type)) stack.push(f.doc.positionAt(t.start).line);
      else if (CLOSERS.has(t.type)) stack.pop();
      ti++;
    }
    const at = toks[ti];
    const inside = at && at.start < lineStart && !OPAQUE.has(at.type);
    const endTok = toks[tokenIndexAt(toks, Math.max(lineEnd - 1, lineStart))];
    const endsInside = endTok && endTok.end > lineEnd && !OPAQUE.has(endTok.type);
    const trimmedEnd = endsInside ? line : line.replace(/[ \t]+$/, '');
    if (hasHtml || (inside && at.type !== 'T_DOC_COMMENT' && !(at.type === 'T_COMMENT' && at.text.startsWith('/*')))) {
      out.push(trimmedEnd);
      continue;
    }
    const content = trimmedEnd.trimStart();
    if (!content) {
      out.push('');
      continue;
    }
    // Leading closers on this line dedent it.
    const local = [...stack];
    let k = ti;
    if (!inside) {
      while (k < toks.length && toks[k].start < lineEnd && (toks[k].type === 'T_WHITESPACE' || CLOSERS.has(toks[k].type))) {
        if (CLOSERS.has(toks[k].type)) local.pop();
        k++;
      }
    }
    let depth = new Set(local).size;
    const first = toks[k];
    const startsCase = !inside && first && (first.type === 'T_CASE' || first.type === 'T_DEFAULT') && first.start < lineEnd;
    // Case bodies indent one level deeper than their `case`. Levels are open-bracket counts, so closing the switch ends them.
    const open = local.length;
    while (caseLevels.length && caseLevels[caseLevels.length - 1] > open) caseLevels.pop();
    if (startsCase && caseLevels[caseLevels.length - 1] !== open) caseLevels.push(open);
    depth += caseLevels.filter((l) => l < open || (l === open && !startsCase)).length;
    if (!inside && first && OBJECT_OPS.has(first.type)) depth++;
    if (inside) {
      out.push(unit.repeat(depth) + (content.startsWith('*') ? ' ' : '') + content);
      continue;
    }
    if (first?.type === 'T_OPEN_TAG' || first?.type === 'T_CLOSE_TAG') {
      out.push(content);
      continue;
    }
    out.push(unit.repeat(depth) + content);
  }
  let result = out.join(eol);
  if (options.insertFinalNewline && !result.endsWith(eol)) result += eol;
  if (result === text) return [];
  return [TextEdit.replace(range(f, 0, text.length), result)];
}
