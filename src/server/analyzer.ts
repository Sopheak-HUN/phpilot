// Turns one PHP file into symbols, name occurrences and scopes that the workspace index can query.
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Token, tokenize, parse, walk, isTrivia, NAME_TOKENS, OBJECT_OPS, prevSignificant, nextSignificant } from './php';

export type SymKind =
  | 'class' | 'interface' | 'trait' | 'enum'
  | 'function' | 'constant'
  | 'method' | 'property' | 'classconstant' | 'enumcase';

export const TYPE_KINDS = new Set<SymKind>(['class', 'interface', 'trait', 'enum']);
export const MEMBER_KINDS = new Set<SymKind>(['method', 'property', 'classconstant', 'enumcase']);

export interface Param {
  name: string;
  type: string;
  optional: boolean;
  variadic: boolean;
  byref: boolean;
  defaultText?: string;
}

export interface Sym {
  name: string;
  /** Namespaced name for top-level symbols, `Class::member` for members. */
  fqn: string;
  kind: SymKind;
  uri: string;
  start: number;
  end: number;
  nameStart: number;
  nameEnd: number;
  container?: string;
  params?: Param[];
  /** Property, constant or enum case type, or method/function return type. Class names are fully qualified. */
  type?: string;
  doc?: string;
  visibility?: string;
  isStatic?: boolean;
  isAbstract?: boolean;
  extends?: string[];
  /** Classes named by @mixin, whose members this type also exposes. */
  mixins?: string[];
  implements?: string[];
  traits?: string[];
  /** Not declared in PHP: a database column, relation or other member Laravel adds at runtime. */
  virtual?: boolean;
}

export interface UseItem {
  alias: string;
  fqn: string;
  kind: 'class' | 'function' | 'const';
  start: number;
  end: number;
  statementStart: number;
  statementEnd: number;
}

export interface NsScope {
  name: string;
  start: number;
  end: number;
  /** Offset just after the `namespace X;` statement, or -1 for the global scope. */
  declEnd: number;
  uses: UseItem[];
}

export interface Occ {
  name: string;
  kind: 'name' | 'member' | 'variable';
  start: number;
  end: number;
  /** Name resolved as a class. */
  cls?: string;
  /** Name resolved as a namespaced function or constant (PHP falls back to the global one). */
  fn?: string;
  call?: boolean;
}

export interface FnScope {
  start: number;
  end: number;
  params: Param[];
  classFqn?: string;
  kind: string;
}

export interface ClassScope {
  fqn: string;
  start: number;
  end: number;
}

export interface Full {
  ast: any;
  tokens: Token[];
  fns: FnScope[];
}

export interface FileInfo {
  uri: string;
  doc: TextDocument;
  isStub: boolean;
  symbols: Sym[];
  occs: Occ[];
  namespaces: NsScope[];
  classes: ClassScope[];
  errors: { message: string; offset: number }[];
  full?: Full;
}

export const SCALAR_TYPES = new Set([
  'int', 'integer', 'float', 'double', 'string', 'bool', 'boolean', 'array', 'iterable', 'callable', 'object',
  'mixed', 'void', 'null', 'never', 'false', 'true', 'resource', 'number', 'scalar', 'list', 'class-string',
]);
const RELATIVE_TYPES = new Set(['self', 'static', '$this', 'parent']);

export function joinNs(ns: string, name: string): string {
  return ns ? `${ns}\\${name}` : name;
}

export function shortName(fqn: string): string {
  const i = fqn.lastIndexOf('\\');
  return i < 0 ? fqn : fqn.slice(i + 1);
}

export function nsOf(fqn: string): string {
  const i = fqn.lastIndexOf('\\');
  return i < 0 ? '' : fqn.slice(0, i);
}

export function resolveName(ns: NsScope, name: string, kind: 'class' | 'function' | 'const'): string {
  if (name.startsWith('\\')) return name.slice(1);
  if (name.toLowerCase().startsWith('namespace\\')) return joinNs(ns.name, name.slice(10));
  const parts = name.split('\\');
  if (parts.length > 1 || kind === 'class') {
    const first = parts[0].toLowerCase();
    const u = ns.uses.find((u) => u.kind === 'class' && u.alias.toLowerCase() === first);
    if (u) return [u.fqn, ...parts.slice(1)].join('\\');
  } else {
    const u = ns.uses.find((u) => u.kind === kind && u.alias.toLowerCase() === name.toLowerCase());
    if (u) return u.fqn;
  }
  return joinNs(ns.name, name);
}

/** Resolves every class name in a type string such as `?Foo|Bar[]|int`. Keeps self/static/$this as written. */
export function resolveTypeString(ns: NsScope, type: string): string {
  return splitTop(type, '|')
    .map((part) => {
      let p = part.trim();
      const nullable = p.startsWith('?');
      if (nullable) p = p.slice(1);
      if (CALLABLE_RE.test(p)) return (nullable ? '?' : '') + resolveCallable(ns, p);
      const generic = p.indexOf('<');
      if (generic > 0) p = p.slice(0, generic);
      let suffix = '';
      while (p.endsWith('[]')) {
        suffix += '[]';
        p = p.slice(0, -2);
      }
      const lower = p.toLowerCase();
      const resolved = !p || SCALAR_TYPES.has(lower) || RELATIVE_TYPES.has(lower) ? (SCALAR_TYPES.has(lower) ? lower : p) : resolveName(ns, p, 'class');
      return (nullable ? '?' : '') + resolved + suffix;
    })
    .filter((p) => p)
    .join('|');
}

const CALLABLE_RE = /^\\?(callable|closure)\s*\(/i;

/** Splits on `sep` outside brackets, so `callable(A|B): C|null` splits into two parts. */
export function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if ('(<{['.includes(c)) depth++;
    else if (')>}]'.includes(c)) depth--;
    if (c === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** `callable(User $u, int): bool` with every class name resolved. */
function resolveCallable(ns: NsScope, p: string): string {
  const open = p.indexOf('(');
  let depth = 0;
  let close = -1;
  for (let i = open; i < p.length; i++) {
    if (p[i] === '(') depth++;
    else if (p[i] === ')' && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return p;
  const head = /closure/i.test(p.slice(0, open)) ? 'Closure' : 'callable';
  const params = splitTop(p.slice(open + 1, close), ',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const m = /^(.*?)(\s+(?:\.\.\.)?&?\$\w+)?$/.exec(x)!;
      return resolveTypeString(ns, m[1].trim()) + (m[2] ?? '');
    });
  const rest = p.slice(close + 1).trim();
  const ret = rest.startsWith(':') ? resolveTypeString(ns, rest.slice(1).trim()) : '';
  return `${head}(${params.join(', ')})${ret ? ': ' + ret : ''}`;
}

/** Parameter types of the first callable in a type string, or undefined when it has none. */
export function callableParams(type: string): string[] | undefined {
  for (const part of splitTop(type, '|')) {
    const p = part.trim().replace(/^\?/, '');
    if (!CALLABLE_RE.test(p)) continue;
    const open = p.indexOf('(');
    const close = p.lastIndexOf(')', p.includes('):') ? p.indexOf('):') : p.length);
    return splitTop(p.slice(open + 1, close), ',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => x.replace(/\s+(?:\.\.\.)?&?\$\w+$/, ''));
  }
  return undefined;
}

function typeNode(t: any, ns: NsScope): string {
  if (!t) return '';
  switch (t.kind) {
    case 'typereference':
      return (t.raw || t.name || '').toLowerCase();
    case 'name': {
      const lower = String(t.name).toLowerCase();
      if (SCALAR_TYPES.has(lower)) return lower;
      if (RELATIVE_TYPES.has(lower)) return lower;
      return t.resolution === 'fqn' ? String(t.name).replace(/^\\/, '') : resolveName(ns, t.name, 'class');
    }
    case 'uniontype':
      return (t.types || []).map((x: any) => typeNode(x, ns)).join('|');
    case 'intersectiontype':
      return (t.types || []).map((x: any) => typeNode(x, ns)).join('&');
    case 'selfreference':
    case 'parentreference':
    case 'staticreference':
      return String(t.raw ?? '').toLowerCase();
    default:
      return t.name ? String(t.name) : '';
  }
}

function typeOf(t: any, nullable: boolean, ns: NsScope): string {
  const s = typeNode(t, ns);
  return s && nullable && !s.includes('|') ? `?${s}` : s;
}

export function docOf(node: any): string | undefined {
  const comments = node?.leadingComments;
  if (!comments?.length) return undefined;
  const last = comments[comments.length - 1];
  return typeof last.value === 'string' && last.value.startsWith('/**') ? last.value : undefined;
}

/** Docblock text without the comment markers. */
export function cleanDoc(doc: string | undefined): string {
  if (!doc) return '';
  return doc
    .replace(/^\/\*\*/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\* ?/, ''))
    .join('\n')
    .trim();
}

function docTag(doc: string | undefined, tag: string, varName?: string): string | undefined {
  if (!doc) return undefined;
  const re = new RegExp(`@${tag}\\s+`, 'g');
  while (re.exec(doc)) {
    const [type, end] = readDocType(doc, re.lastIndex);
    if (!type) continue;
    if (!varName) return type;
    const v = /^\s+(?:\.\.\.)?&?\$(\w+)/.exec(doc.slice(end));
    if (v?.[1] === varName) return type;
  }
  return undefined;
}

/** Reads a PHPDoc type starting at i, keeping brackets and `callable(...): ret` together. Returns it and the end index. */
function readDocType(s: string, i: number): [string, number] {
  let depth = 0;
  let out = '';
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '*' && s[i + 1] === '/') break;
    if ('(<{['.includes(c)) depth++;
    else if (')>}]'.includes(c)) depth--;
    else if (/\s/.test(c) && depth <= 0) {
      if (out.endsWith(':')) continue;
      break;
    }
    if (c === '\n') break;
    out += c;
  }
  return [out, i];
}

/** Every value of a tag, such as all `@mixin` classes. */
function docTags(doc: string | undefined, tag: string): string[] {
  if (!doc) return [];
  const out: string[] = [];
  const re = new RegExp(`@${tag}\\s+`, 'g');
  while (re.exec(doc)) {
    const [type] = readDocType(doc, re.lastIndex);
    if (type) out.push(type);
  }
  return out;
}

/** The PHPDoc type when the declared one is missing or too general to say more (rray, callable, mixed...). */
function pickType(declared: string, doc: string): string {
  if (!declared) return doc;
  return doc && /^\??(array|iterable|callable|closure|mixed|object)$/i.test(shortName(declared)) ? doc : declared;
}

function params(node: any, ns: NsScope, text: string, doc?: string): Param[] {
  return (node.arguments || []).map((p: any) => {
    const name = p.name?.name ?? '';
    const declared = typeOf(p.type, !!p.nullable, ns);
    const fromDoc = docTag(doc, 'param', name);
    return {
      name,
      type: pickType(declared, fromDoc ? resolveTypeString(ns, fromDoc) : ''),
      optional: !!p.value || !!p.variadic,
      variadic: !!p.variadic,
      byref: !!p.byref,
      defaultText: p.value?.loc ? text.slice(p.value.loc.start.offset, p.value.loc.end.offset) : undefined,
    };
  });
}

const DECL_KEYWORDS = new Set(['T_FUNCTION', 'T_CONST', 'T_CLASS', 'T_INTERFACE', 'T_TRAIT', 'T_ENUM', 'T_NAMESPACE', 'T_GOTO']);

export function analyze(uri: string, text: string, opts: { keepFull: boolean; isStub?: boolean }): FileInfo {
  const doc = TextDocument.create(uri, 'php', 0, text);
  const ast = parse(text, uri);
  const tokens = tokenize(text);
  const file: FileInfo = {
    uri,
    doc,
    isStub: !!opts.isStub,
    symbols: [],
    occs: [],
    namespaces: [],
    classes: [],
    errors: (ast.errors || []).map((e: any) => ({
      message: String(e.message || 'Syntax error').replace(/^Parse Error : /, '').replace(/ on line \d+$/, ''),
      offset: e.loc?.start?.offset ?? 0,
    })),
  };

  // Pass 1: namespaces and their use statements.
  const global: NsScope = { name: '', start: 0, end: text.length, declEnd: -1, uses: [] };
  const collectUses = (children: any[], scope: NsScope) => {
    for (const c of children || []) {
      if (c.kind !== 'usegroup') continue;
      const prefix = c.name ? String(c.name).replace(/^\\/, '') : '';
      for (const item of c.items || []) {
        const fqn = (prefix ? `${prefix}\\${item.name}` : String(item.name)).replace(/^\\/, '');
        const kind = (item.type || c.type) === 'function' ? 'function' : (item.type || c.type) === 'const' ? 'const' : 'class';
        scope.uses.push({
          alias: item.alias?.name ?? shortName(fqn),
          fqn,
          kind,
          start: item.loc.start.offset,
          end: item.loc.end.offset,
          statementStart: c.loc.start.offset,
          statementEnd: text[c.loc.end.offset] === ';' ? c.loc.end.offset + 1 : c.loc.end.offset,
        });
      }
    }
  };
  for (const c of ast.children || []) {
    if (c.kind === 'namespace') {
      const name = String(c.name || '').replace(/^\\/, '');
      const semi = text.indexOf(c.withBrackets ? '{' : ';', c.loc.start.offset);
      const scope: NsScope = { name, start: c.loc.start.offset, end: c.loc.end.offset, declEnd: semi < 0 ? c.loc.start.offset : semi + 1, uses: [] };
      collectUses(c.children, scope);
      file.namespaces.push(scope);
    }
  }
  collectUses(ast.children, global);
  if (!file.namespaces.length) file.namespaces.push(global);
  else if (file.namespaces[0].end >= text.length - 1) file.namespaces[file.namespaces.length - 1].end = text.length;
  const nsAt = (offset: number) => file.namespaces.find((n) => offset >= n.start && offset <= n.end) ?? global;

  // Pass 2: declarations.
  const add = (s: Omit<Sym, 'uri'>) => file.symbols.push({ ...s, uri });
  const declareMembers = (cls: any, fqn: string, ns: NsScope) => {
    for (const m of cls.body || []) {
      const mdoc = docOf(m);
      if (m.kind === 'method') {
        const name = m.name?.name ?? '';
        add({
          name, fqn: `${fqn}::${name}`, kind: 'method', container: fqn,
          start: m.loc.start.offset, end: m.loc.end.offset, nameStart: m.name.loc.start.offset, nameEnd: m.name.loc.end.offset,
          params: params(m, ns, text, mdoc), type: pickType(typeOf(m.type, !!m.nullable, ns), resolveTypeString(ns, docTag(mdoc, 'return') ?? '')),
          doc: mdoc, visibility: m.visibility || 'public', isStatic: !!m.isStatic, isAbstract: !!m.isAbstract || cls.kind === 'interface',
        });
        if (name.toLowerCase() === '__construct') {
          for (const p of m.arguments || []) {
            if (!p.flags) continue;
            const pname = p.name?.name ?? '';
            add({
              name: pname, fqn: `${fqn}::${pname}`, kind: 'property', container: fqn,
              start: p.loc.start.offset, end: p.loc.end.offset, nameStart: p.name.loc.start.offset + (text[p.name.loc.start.offset] === '$' ? 1 : 0), nameEnd: p.name.loc.end.offset,
              type: typeOf(p.type, !!p.nullable, ns), visibility: p.flags & 4 ? 'private' : p.flags & 2 ? 'protected' : 'public',
            });
          }
        }
      } else if (m.kind === 'propertystatement') {
        for (const p of m.properties || []) {
          const pname = p.name?.name ?? '';
          add({
            name: pname, fqn: `${fqn}::${pname}`, kind: 'property', container: fqn,
            start: m.loc.start.offset, end: m.loc.end.offset, nameStart: p.name.loc.start.offset + (text[p.name.loc.start.offset] === '$' ? 1 : 0), nameEnd: p.name.loc.end.offset,
            type: pickType(typeOf(p.type, !!p.nullable, ns), resolveTypeString(ns, docTag(mdoc, 'var') ?? '')),
            doc: mdoc, visibility: m.visibility || 'public', isStatic: !!m.isStatic,
          });
        }
      } else if (m.kind === 'classconstant') {
        for (const c of m.constants || []) {
          const cname = c.name?.name ?? '';
          add({
            name: cname, fqn: `${fqn}::${cname}`, kind: 'classconstant', container: fqn,
            start: m.loc.start.offset, end: m.loc.end.offset, nameStart: c.name.loc.start.offset, nameEnd: c.name.loc.end.offset,
            doc: mdoc, visibility: m.visibility || 'public', isStatic: true,
            type: c.value?.loc ? text.slice(c.value.loc.start.offset, c.value.loc.end.offset) : undefined,
          });
        }
      } else if (m.kind === 'enumcase') {
        const cname = m.name?.name ?? '';
        add({
          name: cname, fqn: `${fqn}::${cname}`, kind: 'enumcase', container: fqn,
          start: m.loc.start.offset, end: m.loc.end.offset, nameStart: m.name.loc.start.offset, nameEnd: m.name.loc.end.offset,
          doc: mdoc, isStatic: true, type: fqn,
        });
      }
    }
  };

  // `@property Type $name` and `@method [static] Type name(Type $a)` in a class docblock declare magic members.
  // A real member with the same name wins, since it is added first.
  const declareDocMembers = (doc: string | undefined, fqn: string, ns: NsScope, classStart: number) => {
    if (!doc) return;
    const docAt = text.lastIndexOf(doc.slice(0, 40), classStart);
    const at = (needle: string, from: number) => {
      const i = docAt >= 0 ? text.indexOf(needle, docAt + from) : -1;
      return i >= 0 && i < classStart ? i : classStart;
    };
    for (const m of doc.matchAll(/@property(?:-read|-write)?\s+/g)) {
      const [type, end] = readDocType(doc, m.index! + m[0].length);
      const name = /^\s*\$(\w+)/.exec(doc.slice(end))?.[1];
      if (!name) continue;
      const i = at(`$${name}`, m.index!) + 1;
      add({ name, fqn: `${fqn}::${name}`, kind: 'property', container: fqn, start: i - 1, end: i + name.length, nameStart: i, nameEnd: i + name.length,
        type: resolveTypeString(ns, type), doc: `@property ${type} $${name}${doc.slice(end).match(/^\s*\$\w+([^\n]*)/)?.[1] ?? ''}`.trim(), visibility: 'public' });
    }
    for (const m of doc.matchAll(/@method\s+(static\s+)?/g)) {
      let i = m.index! + m[0].length;
      let [type, end] = readDocType(doc, i);
      // `@method name()` has no return type: what was read as the type is the name.
      if (/^\w+\(/.test(type)) [type, end] = ['', i];
      const sig = /^\s*(\w+)\s*\(([^)]*)\)/.exec(doc.slice(end));
      if (!sig) continue;
      const name = sig[1];
      const pos = at(`${name}(`, m.index!);
      add({ name, fqn: `${fqn}::${name}`, kind: 'method', container: fqn, start: pos, end: pos + name.length, nameStart: pos, nameEnd: pos + name.length,
        type: resolveTypeString(ns, type), doc: `@method ${m[1] ?? ''}${type} ${sig[0].trim()}`.replace(/\s+/g, ' '), visibility: 'public', isStatic: !!m[1],
        params: sig[2].split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
          const pm = /^(?:(\S+)\s+)?(\.\.\.)?&?\$(\w+)(?:\s*=\s*(.+))?$/.exec(p);
          return { name: pm?.[3] ?? p, type: pm?.[1] ? resolveTypeString(ns, pm[1]) : '', optional: !!pm?.[4] || !!pm?.[2], variadic: !!pm?.[2], byref: p.includes('&$'), defaultText: pm?.[4] };
        }) });
    }
  };

  const fns: FnScope[] = [];
  walk(ast, (node) => {
    const ns = nsAt(node.loc?.start?.offset ?? 0);
    switch (node.kind) {
      case 'class':
      case 'interface':
      case 'trait':
      case 'enum': {
        if (node.isAnonymous || !node.name) return;
        const name = node.name.name;
        const fqn = joinNs(ns.name, name);
        const res = (n: any) => typeOf(n, false, ns);
        const ext = node.extends ? (Array.isArray(node.extends) ? node.extends : [node.extends]) : [];
        const traits = (node.body || []).filter((b: any) => b.kind === 'traituse').flatMap((b: any) => (b.traits || []).map(res));
        add({
          name, fqn, kind: node.kind, start: node.loc.start.offset, end: node.loc.end.offset,
          nameStart: node.name.loc.start.offset, nameEnd: node.name.loc.end.offset, doc: docOf(node),
          extends: ext.map(res), implements: (node.implements || []).map(res), traits, isAbstract: !!node.isAbstract,
          mixins: docTags(docOf(node), 'mixin').map((m) => resolveTypeString(ns, m)),
        });
        file.classes.push({ fqn, start: node.loc.start.offset, end: node.loc.end.offset });
        declareMembers(node, fqn, ns);
        declareDocMembers(docOf(node), fqn, ns, node.loc.start.offset);
        return;
      }
      case 'function': {
        const d = docOf(node);
        const name = node.name?.name ?? '';
        add({
          name, fqn: joinNs(ns.name, name), kind: 'function', start: node.loc.start.offset, end: node.loc.end.offset,
          nameStart: node.name.loc.start.offset, nameEnd: node.name.loc.end.offset, doc: d,
          params: params(node, ns, text, d), type: pickType(typeOf(node.type, !!node.nullable, ns), resolveTypeString(ns, docTag(d, 'return') ?? '')),
        });
        return;
      }
      case 'constantstatement':
        for (const c of node.constants || []) {
          add({
            name: c.name.name, fqn: joinNs(ns.name, c.name.name), kind: 'constant', start: node.loc.start.offset, end: node.loc.end.offset,
            nameStart: c.name.loc.start.offset, nameEnd: c.name.loc.end.offset, doc: docOf(node),
            type: c.value?.loc ? text.slice(c.value.loc.start.offset, c.value.loc.end.offset) : undefined,
          });
        }
        return;
      case 'call': {
        const a = node.arguments?.[0];
        if (node.what?.kind === 'name' && String(node.what.name).toLowerCase() === 'define' && a?.kind === 'string') {
          add({
            name: a.value, fqn: a.value, kind: 'constant', start: node.loc.start.offset, end: node.loc.end.offset,
            nameStart: a.loc.start.offset + 1, nameEnd: a.loc.end.offset - 1,
          });
        }
        return;
      }
    }
  });

  const classAt = (offset: number) => {
    let best: ClassScope | undefined;
    for (const c of file.classes) if (offset >= c.start && offset <= c.end && (!best || c.start > best.start)) best = c;
    return best;
  };

  // Function scopes, for variables and parameters.
  walk(ast, (node) => {
    if (['function', 'method', 'closure', 'arrowfunc'].includes(node.kind) && node.loc) {
      const ns = nsAt(node.loc.start.offset);
      fns.push({ start: node.loc.start.offset, end: node.loc.end.offset, params: params(node, ns, text, docOf(node)), classFqn: classAt(node.loc.start.offset)?.fqn, kind: node.kind });
    }
  });

  // Pass 3: every name, member and variable occurrence, from the tokens.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const isName = NAME_TOKENS.has(t.type);
    if (!isName && t.type !== 'T_VARIABLE') continue;
    const p = prevSignificant(tokens, i);
    const prev = p >= 0 ? tokens[p] : undefined;
    const prevType = prev?.type ?? '';
    if (t.type === 'T_VARIABLE') {
      const name = t.text.slice(1);
      if (prevType === 'T_DOUBLE_COLON') file.occs.push({ name, kind: 'member', start: t.start + 1, end: t.end });
      else file.occs.push({ name, kind: 'variable', start: t.start, end: t.end });
      continue;
    }
    if (OBJECT_OPS.has(prevType) || prevType === 'T_DOUBLE_COLON') {
      file.occs.push({ name: t.text, kind: 'member', start: t.start, end: t.end });
      continue;
    }
    if (DECL_KEYWORDS.has(prevType)) continue;
    const n = nextSignificant(tokens, i);
    const next = n >= 0 ? tokens[n] : undefined;
    if (next?.type === ':' && (prevType === '(' || prevType === ',')) continue; // named argument
    const lower = t.text.toLowerCase();
    if (lower === 'true' || lower === 'false' || lower === 'null') continue;
    const ns = nsAt(t.start);
    let cls: string;
    if (prevType === 'T_USE' && !classAt(t.start)) cls = t.text.replace(/^\\/, '');
    else if (lower === 'self' || lower === 'static') cls = classAt(t.start)?.fqn ?? t.text;
    else if (lower === 'parent') {
      const c = classAt(t.start);
      cls = (c && file.symbols.find((s) => s.fqn === c.fqn)?.extends?.[0]) || t.text;
    } else cls = resolveName(ns, t.text, 'class');
    file.occs.push({
      name: shortName(t.text),
      kind: 'name',
      start: t.start,
      end: t.end,
      cls,
      fn: prevType === 'T_USE' ? cls : resolveName(ns, t.text, 'function'),
      call: next?.type === '(' && prevType !== 'T_NEW',
    });
  }

  if (opts.keepFull) file.full = { ast, tokens, fns };
  return file;
}

export function significant(tokens: Token[]): Token[] {
  return tokens.filter((t) => !isTrivia(t));
}
