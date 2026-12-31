// The workspace index: symbol tables, inheritance, type inference and the symbol-under-cursor resolver.
import { analyze, FileInfo, Full, FnScope, NsScope, Sym, TYPE_KINDS, MEMBER_KINDS, SCALAR_TYPES, callableParams, resolveName, resolveTypeString, shortName, splitTop } from './analyzer';
import { eloquentMembers } from './eloquent';
import { Token, tokenIndexAt, prevSignificant, nextSignificant, matchingClose, matchingOpen, isNameToken, isTrivia, OBJECT_OPS, walk } from './php';

export type Target =
  | { kind: 'symbol'; syms: Sym[]; start: number; end: number }
  | { kind: 'variable'; name: string; start: number; end: number; scope?: FnScope };

export interface Ref {
  uri: string;
  start: number;
  end: number;
}

type MemberWant = 'method' | 'property' | 'constant' | 'any';

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};

export class Workspace {
  readonly files = new Map<string, FileInfo>();
  readonly open = new Set<string>();
  private top = new Map<string, Sym[]>();
  private members = new Map<string, Sym[]>();
  private children = new Map<string, Set<string>>();
  private fullCache: string[] = [];
  /** Bumped on every file change, so derived data such as Eloquent members can be cached. */
  version = 0;

  set(uri: string, text: string, isStub = false): FileInfo {
    this.remove(uri);
    this.version++;
    const f = analyze(uri, text, { keepFull: this.open.has(uri), isStub });
    this.files.set(uri, f);
    for (const s of f.symbols) {
      if (MEMBER_KINDS.has(s.kind)) push(this.members, s.container!.toLowerCase(), s);
      else push(this.top, s.fqn.toLowerCase(), s);
      if (TYPE_KINDS.has(s.kind)) {
        for (const sup of [...(s.extends ?? []), ...(s.implements ?? [])]) {
          const k = sup.toLowerCase();
          if (!this.children.has(k)) this.children.set(k, new Set());
          this.children.get(k)!.add(s.fqn);
        }
      }
    }
    return f;
  }

  remove(uri: string): void {
    const f = this.files.get(uri);
    if (!f) return;
    this.version++;
    this.files.delete(uri);
    for (const s of f.symbols) {
      const map = MEMBER_KINDS.has(s.kind) ? this.members : this.top;
      const key = (MEMBER_KINDS.has(s.kind) ? s.container! : s.fqn).toLowerCase();
      const rest = map.get(key)?.filter((x) => x.uri !== uri);
      if (rest?.length) map.set(key, rest);
      else map.delete(key);
      if (TYPE_KINDS.has(s.kind)) {
        for (const sup of [...(s.extends ?? []), ...(s.implements ?? [])]) this.children.get(sup.toLowerCase())?.delete(s.fqn);
      }
    }
  }

  /** Tokens, AST and function scopes, re-parsing closed files on demand and caching a few. */
  full(f: FileInfo): Full {
    if (f.full) return f.full;
    f.full = analyze(f.uri, f.doc.getText(), { keepFull: true }).full!;
    if (!this.open.has(f.uri)) {
      this.fullCache.push(f.uri);
      while (this.fullCache.length > 40) {
        const old = this.fullCache.shift()!;
        const of = this.files.get(old);
        if (of && !this.open.has(old)) of.full = undefined;
      }
    }
    return f.full;
  }

  // ---- Symbol tables -------------------------------------------------------

  *topLevel(): Iterable<Sym> {
    for (const syms of this.top.values()) yield* syms;
  }

  types(fqn: string): Sym[] {
    return (this.top.get(fqn.toLowerCase()) ?? []).filter((s) => TYPE_KINDS.has(s.kind));
  }

  type(fqn: string): Sym | undefined {
    return this.types(fqn)[0];
  }

  /** Functions or constants named `fqn`, falling back to the global one like PHP does. */
  callables(fqn: string, written: string, kind: 'function' | 'constant'): Sym[] {
    const found = (this.top.get(fqn.toLowerCase()) ?? []).filter((s) => s.kind === kind);
    if (found.length || written.includes('\\')) return found;
    return (this.top.get(written.toLowerCase()) ?? []).filter((s) => s.kind === kind);
  }

  ownMembers(fqn: string): Sym[] {
    return this.members.get(fqn.toLowerCase()) ?? [];
  }

  /** Direct supertypes: parent class and interfaces. */
  supers(fqn: string): string[] {
    const s = this.type(fqn);
    return s ? [...(s.extends ?? []), ...(s.implements ?? [])] : [];
  }

  parentOf(fqn: string | undefined): string | undefined {
    return fqn ? this.type(fqn)?.extends?.[0] : undefined;
  }

  subtypes(fqn: string): string[] {
    return [...(this.children.get(fqn.toLowerCase()) ?? [])];
  }

  allSubtypes(fqn: string): string[] {
    const out = new Set<string>();
    const queue = [fqn];
    while (queue.length) {
      for (const c of this.subtypes(queue.shift()!)) {
        if (!out.has(c)) {
          out.add(c);
          queue.push(c);
        }
      }
    }
    return [...out];
  }

  isSubtypeOf(a: string, b: string, seen = new Set<string>()): boolean {
    const la = a.toLowerCase();
    if (la === b.toLowerCase()) return true;
    if (seen.has(la)) return false;
    seen.add(la);
    const s = this.type(a);
    const ups = s ? [...(s.extends ?? []), ...(s.implements ?? []), ...(s.traits ?? [])] : [];
    return ups.some((u) => this.isSubtypeOf(u, b, seen));
  }

  /** All members visible on a type, nearest declaration first. */
  membersOf(fqn: string): Sym[] {
    const out: Sym[] = [];
    const keys = new Set<string>();
    const seen = new Set<string>();
    const visit = (c: string) => {
      const lc = c.toLowerCase();
      if (seen.has(lc)) return;
      seen.add(lc);
      for (const m of [...this.ownMembers(c), ...eloquentMembers(this, c)]) {
        const key = memberKey(m);
        if (!keys.has(key)) {
          keys.add(key);
          out.push(m);
        }
      }
      const s = this.type(c);
      if (!s) return;
      for (const t of s.traits ?? []) visit(t);
      for (const e of s.extends ?? []) visit(e);
      for (const i of s.implements ?? []) visit(i);
      for (const m of s.mixins ?? []) visit(m);
    };
    visit(fqn);
    return out;
  }

  findMember(fqn: string, name: string, want: MemberWant): Sym | undefined {
    return this.membersOf(fqn).find((m) => memberMatches(m, name, want));
  }

  // ---- Scopes --------------------------------------------------------------

  nsAt(f: FileInfo, offset: number): NsScope {
    return f.namespaces.find((n) => offset >= n.start && offset <= n.end) ?? f.namespaces[0];
  }

  classAt(f: FileInfo, offset: number): string | undefined {
    let best: { fqn: string; start: number } | undefined;
    for (const c of f.classes) if (offset >= c.start && offset <= c.end && (!best || c.start > best.start)) best = c;
    return best?.fqn;
  }

  fnAt(f: FileInfo, offset: number): FnScope | undefined {
    let best: FnScope | undefined;
    for (const s of this.full(f).fns) if (offset >= s.start && offset <= s.end && (!best || s.start > best.start)) best = s;
    return best;
  }

  resolveClassRef(f: FileInfo, name: string, offset: number): string {
    const lower = name.toLowerCase();
    if (lower === 'self' || lower === 'static') return this.classAt(f, offset) ?? '';
    if (lower === 'parent') return this.parentOf(this.classAt(f, offset)) ?? '';
    return resolveName(this.nsAt(f, offset), name, 'class');
  }

  lookupFunction(f: FileInfo, name: string, offset: number): Sym | undefined {
    return this.callables(resolveName(this.nsAt(f, offset), name, 'function'), name, 'function')[0];
  }

  // ---- Types ---------------------------------------------------------------

  /** Class names in a type string, with self/static/$this replaced by `ctx`. */
  classesOfType(type: string, ctx?: string): string[] {
    const out: string[] = [];
    for (let part of splitTop(type, '|').flatMap((p) => splitTop(p, '&'))) {
      part = part.trim().replace(/^\?/, '');
      const lower = part.toLowerCase();
      if (!part || part.endsWith('[]') || part.includes('(') || SCALAR_TYPES.has(lower)) continue;
      const c = lower === 'self' || lower === 'static' || lower === '$this' ? ctx : lower === 'parent' ? this.parentOf(ctx) : part;
      if (c && !out.includes(c)) out.push(c);
    }
    return out;
  }

  /** The type a member evaluates to when reached through `receiver`. */
  memberType(m: Sym, receiver: string): string {
    if (m.kind === 'enumcase') return m.container!;
    if (m.kind === 'classconstant') return '';
    return (m.type ?? '').replace(/(^|[|?])(static|\$this)\b/gi, `$1${receiver}`).replace(/(^|[|?])self\b/gi, `$1${m.container}`);
  }

  varType(f: FileInfo, name: string, offset: number, depth = 0): string {
    if (depth > 6) return '';
    if (name === 'this') return this.classAt(f, offset) ?? '';
    const toks = this.full(f).tokens;
    const scope = this.fnAt(f, offset);
    const from = scope ? scope.start : 0;
    const want = `$${name}`;
    for (let j = tokenIndexAt(toks, offset); j >= 0 && toks[j].start >= from; j--) {
      const t = toks[j];
      if ((t.type === 'T_DOC_COMMENT' || t.type === 'T_COMMENT') && t.text.includes(want)) {
        const m = new RegExp(`@var\\s+(\\S+)\\s+\\$${name}\\b`).exec(t.text);
        if (m) return resolveTypeString(this.nsAt(f, t.start), m[1]);
        continue;
      }
      if (t.type !== 'T_VARIABLE' || t.text !== want || t.start > offset) continue;
      const n = nextSignificant(toks, j);
      if (n >= 0 && toks[n].type === '=') {
        const end = expressionEnd(toks, n + 1);
        if (offset > toks[n].start && offset <= (end < toks.length ? toks[end].start : Infinity)) continue;
        const ty = this.evalTokens(f, n + 1, end, depth + 1);
        if (ty) return ty;
        continue;
      }
      const p = prevSignificant(toks, j);
      if (p < 0) continue;
      const prev = toks[p];
      if (isNameToken(prev) && prev.type !== 'T_STATIC') {
        const pp = prevSignificant(toks, p);
        if (pp < 0 || !(OBJECT_OPS.has(toks[pp].type) || toks[pp].type === 'T_DOUBLE_COLON')) {
          return this.resolveClassRef(f, prev.text, prev.start);
        }
      }
      if (prev.type === 'T_AS' || prev.type === 'T_DOUBLE_ARROW') {
        let as = p;
        if (prev.type === 'T_DOUBLE_ARROW') {
          const k = prevSignificant(toks, p);
          as = k >= 0 ? prevSignificant(toks, k) : -1;
          if (as < 0 || toks[as].type !== 'T_AS') continue;
        }
        let open = as;
        while (open >= 0 && !(toks[open].type === '(' && toks[prevSignificant(toks, open)]?.type === 'T_FOREACH')) open--;
        if (open < 0) continue;
        const ty = this.evalTokens(f, open + 1, as, depth + 1);
        const elem = ty.split('|').filter((x) => x.endsWith('[]')).map((x) => x.slice(0, -2)).join('|');
        if (elem) return elem;
      }
    }
    const param = scope?.params.find((p) => p.name === name);
    if (param && !param.type && scope && (scope.kind === 'closure' || scope.kind === 'arrowfunc')) return this.closureParamType(f, scope, name, depth + 1);
    return param?.type ?? '';
  }

  /** The function, method or constructor a `call` or `new` AST node invokes. */
  calleeOf(f: FileInfo, node: any): Sym | undefined {
    const what = node.what;
    if (node.kind === 'new') {
      return what?.kind === 'name' ? this.findMember(this.resolveClassRef(f, what.name, what.loc.start.offset), '__construct', 'method') : undefined;
    }
    if (what?.kind === 'name') return this.lookupFunction(f, what.name, what.loc.start.offset);
    if (what?.offset?.loc) {
      const t = this.resolveAt(f, what.offset.loc.start.offset);
      return t?.kind === 'symbol' && t.syms[0].kind === 'method' ? t.syms[0] : undefined;
    }
    return undefined;
  }

  /** Type of an untyped closure parameter, from the `callable(...)` type of the parameter the closure is passed to. */
  closureParamType(f: FileInfo, scope: FnScope, name: string, depth = 0): string {
    if (depth > 6) return '';
    let found = '';
    walk(this.full(f).ast, (node) => {
      if (found || (node.kind !== 'call' && node.kind !== 'new')) return;
      const args: any[] = node.arguments ?? [];
      const k = args.findIndex((a) => (a?.kind === 'closure' || a?.kind === 'arrowfunc') && a.loc?.start.offset === scope.start);
      if (k < 0) return;
      const params = this.calleeOf(f, node)?.params ?? [];
      const p = params[Math.min(k, params.length - 1)];
      const types = p && callableParams(p.type);
      const i = scope.params.findIndex((x) => x.name === name);
      found = types?.[i] ?? '';
      return false;
    });
    return found;
  }

  /** Type of an expression AST node, or '' when it cannot be told. */
  exprType(f: FileInfo, node: any, depth = 0): string {
    if (!node || depth > 6) return '';
    switch (node.kind) {
      case 'string':
      case 'encapsed':
      case 'nowdoc':
        return 'string';
      case 'number':
        return /[.eE]/.test(String(node.value)) && !/^0x/i.test(String(node.value)) ? 'float' : 'int';
      case 'boolean':
        return 'bool';
      case 'nullkeyword':
        return 'null';
      case 'array':
        return 'array';
      case 'cast':
        return ({ int: 'int', integer: 'int', float: 'float', double: 'float', string: 'string', bool: 'bool', boolean: 'bool', array: 'array', object: 'object' } as Record<string, string>)[String(node.type).toLowerCase()] ?? '';
      case 'unary':
        return node.type === '!' ? 'bool' : this.exprType(f, node.what, depth + 1);
      case 'isset':
      case 'empty':
        return 'bool';
      case 'retif':
        return unionOf([this.exprType(f, node.trueExpr ?? node.test, depth + 1), this.exprType(f, node.falseExpr, depth + 1)]);
      case 'bin': {
        const op = String(node.type);
        if (op === '.') return 'string';
        if (['==', '===', '!=', '!==', '<>', '<', '>', '<=', '>=', '&&', '||', 'and', 'or', 'xor', 'instanceof'].includes(op)) return 'bool';
        if (op === '<=>') return 'int';
        if (op === '??') return unionOf([this.exprType(f, node.left, depth + 1).replace(/^\?/, '').split('|').filter((t) => t !== 'null').join('|'), this.exprType(f, node.right, depth + 1)]);
        if (['+', '-', '*', '%', '**'].includes(op)) {
          const l = this.exprType(f, node.left, depth + 1);
          const r = this.exprType(f, node.right, depth + 1);
          return l === 'int' && r === 'int' ? 'int' : l && r && /^(int|float)$/.test(l) && /^(int|float)$/.test(r) ? 'float' : '';
        }
        return op === '/' ? 'int|float' : '';
      }
      case 'new':
        if (node.what?.kind === 'name') return this.resolveClassRef(f, node.what.name, node.what.loc.start.offset);
        return '';
      case 'variable':
      case 'call':
      case 'propertylookup':
      case 'nullsafepropertylookup':
      case 'staticlookup':
      case 'offsetlookup': {
        if (!node.loc) return '';
        const toks = this.full(f).tokens;
        return this.evalTokens(f, tokenIndexAt(toks, node.loc.start.offset), tokenIndexAt(toks, node.loc.end.offset - 1) + 1, depth + 1);
      }
      default:
        return '';
    }
  }

  /** Return type inferred from a function's return statements, or '' when any of them cannot be told. */
  inferReturnType(f: FileInfo, fn: any): string {
    if (fn.kind === 'arrowfunc') return this.exprType(f, fn.body);
    if (!fn.body) return '';
    const types: string[] = [];
    let unknown = false;
    let generator = false;
    walk(fn.body, (n) => {
      if (['function', 'closure', 'arrowfunc', 'class', 'method'].includes(n.kind)) return false;
      if (n.kind === 'yield' || n.kind === 'yieldfrom') generator = true;
      if (n.kind !== 'return') return;
      if (!n.expr) types.push('void');
      else {
        const t = this.exprType(f, n.expr);
        if (t) types.push(t);
        else unknown = true;
      }
    });
    if (generator) return 'Generator';
    if (unknown) return '';
    if (!types.length) return 'void';
    const nonVoid = types.filter((t) => t !== 'void');
    return nonVoid.length && nonVoid.length < types.length ? unionOf([...nonVoid, 'null']) : unionOf(types);
  }

  /** Evaluates the type of a simple expression such as `new A`, `$a->b()->c` or `A::make()`. */
  evalTokens(f: FileInfo, from: number, to: number, depth = 0): string {
    if (depth > 6) return '';
    const all = this.full(f).tokens;
    const S: Token[] = [];
    for (let i = from; i < to && i < all.length; i++) if (!isTrivia(all[i])) S.push(all[i]);
    return this.evalSig(f, S, depth);
  }

  private evalSig(f: FileInfo, S: Token[], depth: number): string {
    const close = (k: number) => matchingClose(S, k);
    const t = S[0];
    if (!t) return '';
    let type = '';
    let k = 1;
    if (t.type === '(') {
      const c = close(0);
      if (c < 0) return '';
      type = this.evalSig(f, S.slice(1, c), depth + 1);
      k = c + 1;
    } else if (t.type === 'T_NEW') {
      const n = S[1];
      if (!isNameToken(n)) return '';
      type = this.resolveClassRef(f, n.text, n.start);
      k = 2;
      if (S[k]?.type === '(') k = close(k) + 1;
    } else if (t.type === 'T_CLONE') {
      return this.evalSig(f, S.slice(1), depth + 1);
    } else if (t.type === 'T_VARIABLE') {
      type = this.varType(f, t.text.slice(1), t.start, depth + 1);
    } else if (isNameToken(t)) {
      if (S[1]?.type === 'T_DOUBLE_COLON') type = this.resolveClassRef(f, t.text, t.start);
      else if (S[1]?.type === '(') {
        type = this.lookupFunction(f, t.text, t.start)?.type ?? '';
        k = close(1) + 1;
      } else return '';
    } else return '';

    const ctx = this.classAt(f, t.start);
    while (k > 0 && k < S.length && type) {
      const op = S[k];
      if (OBJECT_OPS.has(op.type) || op.type === 'T_DOUBLE_COLON') {
        const m = S[k + 1];
        if (!m) break;
        if (m.type === 'T_CLASS') return 'string';
        const isCall = S[k + 2]?.type === '(';
        const name = m.type === 'T_VARIABLE' ? m.text.slice(1) : m.text;
        const want: MemberWant = isCall ? 'method' : op.type === 'T_DOUBLE_COLON' && m.type !== 'T_VARIABLE' ? 'constant' : 'property';
        let next = '';
        for (const c of this.classesOfType(type, ctx)) {
          const mem = this.findMember(c, name, want);
          if (mem) {
            next = this.memberType(mem, c);
            break;
          }
        }
        type = next;
        k += 2;
        if (isCall) k = close(k) + 1;
      } else if (op.type === '[') {
        type = type.split('|').filter((x) => x.endsWith('[]')).map((x) => x.slice(0, -2)).join('|');
        k = close(k) + 1;
      } else break;
    }
    return type;
  }

  /** Type of the expression to the left of the `->`, `?->` or `::` at token index op. */
  typeBefore(f: FileInfo, op: number): string {
    const toks = this.full(f).tokens;
    const start = chainStart(toks, op);
    // Include the operator so `Name::` is read as a class reference rather than a constant.
    return start < 0 ? '' : this.evalTokens(f, start, op + 1);
  }

  receiverClasses(f: FileInfo, op: number): string[] {
    return this.classesOfType(this.typeBefore(f, op), this.classAt(f, this.full(f).tokens[op].start));
  }

  // ---- Symbol under the cursor ---------------------------------------------

  resolveAt(f: FileInfo, offset: number): Target | undefined {
    const toks = this.full(f).tokens;
    let i = tokenIndexAt(toks, offset);
    if (i < 0) return undefined;
    if (!isWord(toks[i]) && i > 0 && toks[i - 1].end === offset && isWord(toks[i - 1])) i--;
    const t = toks[i];
    if (!t) return undefined;

    const decl = f.symbols.find((s) => offset >= s.nameStart - 1 && offset <= s.nameEnd && t.start <= s.nameStart && t.end >= s.nameEnd);
    if (decl) return { kind: 'symbol', syms: [decl], start: decl.nameStart, end: decl.nameEnd };

    if (t.type === 'T_DOC_COMMENT') {
      const word = wordAt(t.text, offset - t.start, /[\w\\]/);
      if (!word) return undefined;
      const syms = this.types(this.resolveClassRef(f, word.text, t.start));
      return syms.length ? { kind: 'symbol', syms, start: t.start + word.start, end: t.start + word.end } : undefined;
    }
    if (!isWord(t)) return undefined;

    const p = prevSignificant(toks, i);
    const prev = p >= 0 ? toks[p] : undefined;
    const isMember = !!prev && (OBJECT_OPS.has(prev.type) || prev.type === 'T_DOUBLE_COLON');

    if (t.type === 'T_VARIABLE' && !isMember) {
      const name = t.text.slice(1);
      if (name === 'this') {
        const syms = this.types(this.classAt(f, t.start) ?? '');
        return syms.length ? { kind: 'symbol', syms, start: t.start, end: t.end } : undefined;
      }
      return { kind: 'variable', name, start: t.start, end: t.end, scope: this.fnAt(f, t.start) };
    }

    if (isMember) {
      const n = nextSignificant(toks, i);
      const isCall = n >= 0 && toks[n].type === '(';
      const isStaticProp = t.type === 'T_VARIABLE';
      const name = isStaticProp ? t.text.slice(1) : t.text;
      const want: MemberWant = isCall ? 'method' : prev!.type === 'T_DOUBLE_COLON' && !isStaticProp ? 'constant' : 'property';
      for (const c of this.receiverClasses(f, p)) {
        const m = this.findMember(c, name, want);
        if (m) return { kind: 'symbol', syms: [m], start: isStaticProp ? t.start + 1 : t.start, end: t.end };
      }
      return undefined;
    }

    const occ = f.occs.find((o) => o.start === t.start && o.kind === 'name');
    if (!occ) return undefined;
    const range = { start: t.end - shortName(t.text).length, end: t.end };
    let syms: Sym[] = [];
    if (occ.call) syms = this.callables(occ.fn!, t.text, 'function');
    if (!syms.length && !occ.call) syms = this.types(occ.cls!);
    if (!syms.length && !occ.call) syms = this.callables(occ.fn!, t.text, 'constant');
    if (!syms.length && prev?.type === 'T_USE') syms = this.callables(occ.cls!, occ.cls!, 'function');
    return syms.length ? { kind: 'symbol', syms, ...range } : undefined;
  }

  // ---- References ----------------------------------------------------------

  references(f: FileInfo, target: Target, includeDeclaration: boolean, onlyUri?: string): Ref[] {
    if (target.kind === 'variable') return this.variableRefs(f, target);
    const out: Ref[] = [];
    const seen = new Set<string>();
    const files = onlyUri ? [this.files.get(onlyUri)!].filter(Boolean) : [...this.files.values()];
    const add = (uri: string, start: number, end: number) => {
      const k = `${uri}#${start}`;
      if (onlyUri && uri !== onlyUri) return;
      if (!seen.has(k)) {
        seen.add(k);
        out.push({ uri, start, end });
      }
    };
    const sym = target.syms[0];

    if (MEMBER_KINDS.has(sym.kind)) {
      const related = (c: string) => this.isSubtypeOf(c, sym.container!) || this.isSubtypeOf(sym.container!, c);
      const want: MemberWant = sym.kind === 'method' ? 'method' : sym.kind === 'property' ? 'property' : 'constant';
      if (includeDeclaration) {
        for (const c of [sym.container!, ...this.allSubtypes(sym.container!)]) {
          for (const m of this.ownMembers(c)) if (memberMatches(m, sym.name, want)) add(m.uri, m.nameStart, m.nameEnd);
        }
        for (const s of this.topLevel()) {
          if (!TYPE_KINDS.has(s.kind) || !this.isSubtypeOf(sym.container!, s.fqn)) continue;
          for (const m of this.ownMembers(s.fqn)) if (memberMatches(m, sym.name, want)) add(m.uri, m.nameStart, m.nameEnd);
        }
      }
      for (const file of files) {
        if (file.isStub) continue;
        const cands = file.occs.filter((o) => o.kind === 'member' && (sym.kind === 'method' ? o.name.toLowerCase() === sym.name.toLowerCase() : o.name === sym.name));
        if (!cands.length) continue;
        const toks = this.full(file).tokens;
        for (const o of cands) {
          const op = prevSignificant(toks, tokenIndexAt(toks, o.start));
          const classes = this.receiverClasses(file, op);
          if (!classes.length || classes.some(related)) add(file.uri, o.start, o.end);
        }
      }
      return out;
    }

    const fqn = sym.fqn.toLowerCase();
    const global = !sym.fqn.includes('\\');
    if (includeDeclaration) for (const s of target.syms) if (!this.files.get(s.uri)?.isStub) add(s.uri, s.nameStart, s.nameEnd);
    for (const file of files) {
      if (file.isStub) continue;
      for (const o of file.occs) {
        if (o.kind !== 'name') continue;
        let hit = false;
        if (TYPE_KINDS.has(sym.kind)) hit = o.cls!.toLowerCase() === fqn;
        else if (sym.kind === 'function' && (o.call || o.fn === o.cls)) {
          hit = o.fn!.toLowerCase() === fqn || (global && o.name.toLowerCase() === fqn && !this.callables(o.fn!, o.fn!, 'function').length);
        } else if (sym.kind === 'constant' && !o.call) {
          hit = o.fn!.toLowerCase() === fqn || (global && o.name === sym.fqn && !this.callables(o.fn!, o.fn!, 'constant').length);
        }
        if (hit) add(file.uri, o.end - o.name.length, o.end);
      }
    }
    return out;
  }

  private variableRefs(f: FileInfo, v: Extract<Target, { kind: 'variable' }>): Ref[] {
    const fns = this.full(f).fns;
    const start = v.scope?.start ?? 0;
    const end = v.scope?.end ?? f.doc.getText().length;
    const inner = fns.filter((s) => s !== v.scope && s.start > start && s.end <= end && (s.kind === 'function' || s.kind === 'method' || !v.scope));
    return f.occs
      .filter((o) => o.kind === 'variable' && o.name === v.name && o.start >= start && o.end <= end && !inner.some((s) => o.start >= s.start && o.end <= s.end))
      .map((o) => ({ uri: f.uri, start: o.start, end: o.end }));
  }
}

/** Joins types into one union without duplicates, or '' if any part is unknown. */
function unionOf(types: string[]): string {
  if (types.some((t) => !t)) return '';
  const parts = [...new Set(types.flatMap((t) => (t.startsWith('?') ? [t.slice(1), 'null'] : t.split('|'))))];
  return parts.join('|');
}

export function memberKey(m: Sym): string {
  return m.kind === 'method' ? `m:${m.name.toLowerCase()}` : m.kind === 'property' ? `p:${m.name}` : `c:${m.name}`;
}

export function memberMatches(m: Sym, name: string, want: MemberWant): boolean {
  if (m.kind === 'method') return (want === 'method' || want === 'any') && m.name.toLowerCase() === name.toLowerCase();
  if (m.kind === 'property') return (want === 'property' || want === 'any') && m.name === name;
  return (want === 'constant' || want === 'any') && m.name === name;
}

export function isWord(t: Token | undefined): boolean {
  return !!t && (isNameToken(t) || t.type === 'T_VARIABLE' || t.type === 'T_CLASS' || /^T_[A-Z_]+$/.test(t.type) && /^\w+$/.test(t.text));
}

function wordAt(s: string, i: number, re: RegExp): { text: string; start: number; end: number } | undefined {
  let a = i;
  let b = i;
  while (a > 0 && re.test(s[a - 1])) a--;
  while (b < s.length && re.test(s[b])) b++;
  return b > a ? { text: s.slice(a, b), start: a, end: b } : undefined;
}

/** Index just past the end of the expression starting at `from` (stops at `;`, `,` or a closing bracket at depth 0). */
function expressionEnd(toks: Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < toks.length; i++) {
    const t = toks[i].type;
    if (t === '(' || t === '[' || t === '{' || t === 'T_CURLY_OPEN') depth++;
    else if (t === ')' || t === ']' || t === '}') {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (t === ';' || t === ',' || t === 'T_CLOSE_TAG')) return i;
  }
  return toks.length;
}

/** Token index where the receiver chain ending just before the operator at op starts. */
export function chainStart(toks: Token[], op: number): number {
  let j = prevSignificant(toks, op);
  for (let guard = 0; guard < 200; guard++) {
    if (j < 0) return -1;
    const t = toks[j];
    if (t.type === ')' || t.type === ']') {
      const o = matchingOpen(toks, j);
      if (o < 0) return -1;
      const p = prevSignificant(toks, o);
      if (p >= 0 && (isNameToken(toks[p]) || toks[p].type === 'T_VARIABLE' || toks[p].type === ']' || toks[p].type === ')')) {
        j = p;
        continue;
      }
      return o;
    }
    if (!(isNameToken(t) || t.type === 'T_VARIABLE' || t.type === 'T_CLASS')) return -1;
    const p = prevSignificant(toks, j);
    if (p >= 0 && (OBJECT_OPS.has(toks[p].type) || toks[p].type === 'T_DOUBLE_COLON')) {
      j = prevSignificant(toks, p);
      continue;
    }
    if (p >= 0 && toks[p].type === 'T_NEW') return p;
    return j;
  }
  return -1;
}
