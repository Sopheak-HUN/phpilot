// Thin wrapper around php-parser: one shared engine, tokens with offsets, and an AST walker.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Engine: any = require('php-parser');

export interface Token {
  type: string;
  text: string;
  start: number;
  end: number;
}

const engine = new Engine({
  parser: { extractDoc: true, suppressErrors: true },
  ast: { withPositions: true },
});

export function tokenize(text: string): Token[] {
  let raw: any[];
  try {
    raw = engine.tokenGetAll(text);
  } catch {
    return [];
  }
  const out: Token[] = [];
  let offset = 0;
  for (const t of raw) {
    const type = typeof t === 'string' ? t : t[0];
    const s = typeof t === 'string' ? t : t[1];
    out.push({ type, text: s, start: offset, end: offset + s.length });
    offset += s.length;
  }
  return out;
}

export function parse(text: string, fileName: string): any {
  try {
    return engine.parseCode(text, fileName);
  } catch (e: any) {
    const offset = e?.loc?.start?.offset ?? 0;
    return { kind: 'program', children: [], errors: [{ message: String(e?.message ?? e), loc: { start: { offset } } }] };
  }
}

export const NAME_TOKENS = new Set(['T_STRING', 'T_NAME_QUALIFIED', 'T_NAME_FULLY_QUALIFIED', 'T_NAME_RELATIVE']);
export const OBJECT_OPS = new Set(['T_OBJECT_OPERATOR', 'T_NULLSAFE_OBJECT_OPERATOR']);

export function isTrivia(t: Token): boolean {
  return t.type === 'T_WHITESPACE' || t.type === 'T_COMMENT' || t.type === 'T_DOC_COMMENT';
}

export function isNameToken(t: Token | undefined): boolean {
  return !!t && (NAME_TOKENS.has(t.type) || t.type === 'T_STATIC');
}

/** Visits every AST node depth first. Return false from the callback to skip a node's children. */
export function walk(node: any, cb: (node: any, parent: any) => boolean | void, parent: any = null): void {
  if (!node || typeof node !== 'object') return;
  if (cb(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c === 'object' && c.kind) walk(c, cb, node);
    } else if (v && typeof v === 'object' && v.kind) {
      walk(v, cb, node);
    }
  }
}

/** Index of the token that contains offset, or the last token that starts before it. */
export function tokenIndexAt(tokens: Token[], offset: number): number {
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid].start <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi;
}

export function prevSignificant(tokens: Token[], i: number): number {
  for (let j = i - 1; j >= 0; j--) if (!isTrivia(tokens[j])) return j;
  return -1;
}

export function nextSignificant(tokens: Token[], i: number): number {
  for (let j = i + 1; j < tokens.length; j++) if (!isTrivia(tokens[j])) return j;
  return -1;
}

/** Index of the token that closes the bracket opened at i, or -1. */
export function matchingClose(tokens: Token[], i: number): number {
  const open = tokens[i].type;
  const close = open === '(' ? ')' : open === '[' ? ']' : '}';
  let depth = 0;
  for (let j = i; j < tokens.length; j++) {
    const t = tokens[j].type;
    if (t === open || (open === '{' && (t === 'T_CURLY_OPEN' || t === 'T_DOLLAR_OPEN_CURLY_BRACES'))) depth++;
    else if (t === close && --depth === 0) return j;
  }
  return -1;
}

/** Index of the token that opens the bracket closed at i, or -1. */
export function matchingOpen(tokens: Token[], i: number): number {
  const close = tokens[i].type;
  const open = close === ')' ? '(' : close === ']' ? '[' : '{';
  let depth = 0;
  for (let j = i; j >= 0; j--) {
    const t = tokens[j].type;
    if (t === close) depth++;
    else if ((t === open || (open === '{' && (t === 'T_CURLY_OPEN' || t === 'T_DOLLAR_OPEN_CURLY_BRACES'))) && --depth === 0) return j;
  }
  return -1;
}
