// Members Laravel adds to Eloquent models at runtime: database columns from migrations (typed by $casts),
// accessors, relations, local scopes and the static finders that return the model.
import { FileInfo, Sym, significant, shortName } from './analyzer';
import { Token } from './php';
import type { Workspace } from './workspace';

const MODEL = 'Illuminate\\Database\\Eloquent\\Model';
/** Base classes that are models even when vendor/ is not indexed. */
const BASES = new Set([MODEL, 'Illuminate\\Foundation\\Auth\\User', 'Illuminate\\Database\\Eloquent\\Relations\\Pivot', 'Illuminate\\Database\\Eloquent\\Relations\\MorphPivot'].map((s) => s.toLowerCase()));
const CARBON = 'Illuminate\\Support\\Carbon';
const COLLECTION = 'Illuminate\\Database\\Eloquent\\Collection';
const BUILDER = 'Illuminate\\Database\\Eloquent\\Builder';

interface Column {
  name: string;
  type: string;
  nullable: boolean;
  uri: string;
  start: number;
  end: number;
  migration: string;
}

interface Cache {
  version: number;
  models: Map<string, Sym[]>;
  migrations?: { files: FileInfo[]; tables: Map<string, Map<string, Column>> };
}
const caches = new WeakMap<Workspace, Cache>();

/** Synthesized members of `fqn` when it is an Eloquent model, else none. Cached until a file changes. */
export function eloquentMembers(ws: Workspace, fqn: string): Sym[] {
  let c = caches.get(ws);
  if (!c || c.version !== ws.version) {
    c = { version: ws.version, models: new Map(), migrations: c?.migrations };
    caches.set(ws, c);
  }
  const key = fqn.toLowerCase();
  let syms = c.models.get(key);
  if (!syms) {
    c.models.set(key, []); // build() asks for members of this class; it must not recurse into here.
    const cls = ws.type(fqn);
    syms = cls && cls.kind === 'class' && !cls.isAbstract && !BASES.has(key) && isModel(ws, fqn) ? build(ws, cls, tables(ws, c)) : [];
    c.models.set(key, syms);
  }
  return syms;
}

export function isModel(ws: Workspace, fqn: string): boolean {
  let c: string | undefined = fqn;
  for (let i = 0; c && i < 12; i++) {
    if (BASES.has(c.toLowerCase())) return true;
    c = ws.type(c)?.extends?.[0];
  }
  return false;
}

// ---------------------------------------------------------------- migrations

const MIGRATION_PATH = /\/(?:database\/migrations|modules\/[^/]+\/database\/migrations)\/[^/]+\.php$/i;

function tables(ws: Workspace, c: Cache): Map<string, Map<string, Column>> {
  const files = [...ws.files.values()]
    .filter((f) => !f.isStub && MIGRATION_PATH.test(decodeURIComponent(f.uri)))
    .sort((a, b) => base(a.uri).localeCompare(base(b.uri)));
  const prev = c.migrations;
  if (prev && prev.files.length === files.length && prev.files.every((f, i) => f === files[i])) return prev.tables;
  const result = new Map<string, Map<string, Column>>();
  for (const f of files) readMigration(ws, f, result);
  c.migrations = { files, tables: result };
  return result;
}

const base = (uri: string) => decodeURIComponent(uri).split('/').pop()!.replace(/\.php$/i, '');
const str = (t: Token | undefined) => (t?.type === 'T_CONSTANT_ENCAPSED_STRING' ? t.text.slice(1, -1) : undefined);

function close(toks: Token[], i: number): number {
  const open = toks[i].text;
  const shut = open === '(' ? ')' : open === '[' ? ']' : '}';
  let depth = 0;
  for (let k = i; k < toks.length; k++) {
    const t = toks[k].text;
    if (t === open || (open === '{' && (t === '{' || t === '${' || toks[k].type === 'T_CURLY_OPEN' || toks[k].type === 'T_DOLLAR_OPEN_CURLY_BRACES'))) depth++;
    else if (t === shut && --depth === 0) return k;
  }
  return toks.length - 1;
}

/** Applies the schema changes in a migration's up() method to `tables`. */
function readMigration(ws: Workspace, f: FileInfo, tables: Map<string, Map<string, Column>>): void {
  const toks = significant(ws.full(f).tokens);
  let from = 0;
  let to = toks.length;
  for (let i = 0; i < toks.length - 2; i++) {
    if (toks[i].type === 'T_FUNCTION' && toks[i + 1].text.toLowerCase() === 'up') {
      const open = toks.findIndex((t, k) => k > i && t.text === '{');
      if (open > 0) [from, to] = [open, close(toks, open)];
      break;
    }
  }
  const migration = base(f.uri);
  for (let i = from; i < to - 3; i++) {
    if (!/(?:^|\\)Schema$/.test(toks[i].text) || toks[i + 1].type !== 'T_DOUBLE_COLON' || toks[i + 3]?.text !== '(') continue;
    const op = toks[i + 2].text.toLowerCase();
    const argsEnd = close(toks, i + 3);
    const name = str(toks[i + 4]);
    if (!name) continue;
    if (op === 'drop' || op === 'dropifexists') tables.delete(name.toLowerCase());
    else if (op === 'rename') {
      const to2 = str(toks[i + 6]);
      const t = tables.get(name.toLowerCase());
      if (to2 && t) tables.delete(name.toLowerCase()), tables.set(to2.toLowerCase(), t);
    } else if (op === 'create' || op === 'table') {
      const fn = toks.findIndex((t, k) => k > i + 4 && k < argsEnd && (t.type === 'T_FUNCTION' || t.type === 'T_FN'));
      const varTok = fn > 0 ? toks.slice(fn, argsEnd).find((t) => t.type === 'T_VARIABLE') : undefined;
      const body = fn > 0 ? toks.findIndex((t, k) => k > fn && t.text === '{') : -1;
      if (!varTok || body < 0) continue;
      const cols = tables.get(name.toLowerCase()) ?? new Map<string, Column>();
      tables.set(name.toLowerCase(), cols);
      readBlueprint(toks, body, close(toks, body), varTok.text, cols, f.uri, migration);
      i = argsEnd;
    }
  }
}

const INT = new Set(['id', 'increments', 'bigincrements', 'smallincrements', 'tinyincrements', 'mediumincrements', 'integer', 'biginteger', 'smallinteger', 'tinyinteger', 'mediuminteger',
  'unsignedinteger', 'unsignedbiginteger', 'unsignedsmallinteger', 'unsignedtinyinteger', 'unsignedmediuminteger', 'foreignid', 'year']);
const STRING = new Set(['string', 'char', 'text', 'tinytext', 'mediumtext', 'longtext', 'uuid', 'ulid', 'foreignuuid', 'foreignulid', 'ipaddress', 'macaddress', 'enum', 'set', 'binary',
  'date', 'datetime', 'datetimetz', 'time', 'timetz', 'timestamp', 'timestamptz', 'json', 'jsonb']);
const FLOAT = new Set(['float', 'double', 'decimal', 'unsigneddecimal', 'unsignedfloat', 'unsigneddouble']);

function readBlueprint(toks: Token[], from: number, to: number, v: string, cols: Map<string, Column>, uri: string, migration: string): void {
  for (let k = from; k < to; k++) {
    if (toks[k].text !== v || toks[k + 1]?.type !== 'T_OBJECT_OPERATOR' || toks[k + 3]?.text !== '(') continue;
    const mtok = toks[k + 2];
    const method = mtok.text.toLowerCase();
    const argsEnd = close(toks, k + 3);
    const args = toks.slice(k + 4, argsEnd);
    const mods: string[] = [];
    let j = argsEnd + 1;
    while (toks[j]?.type === 'T_OBJECT_OPERATOR' && toks[j + 2]?.text === '(') {
      mods.push(toks[j + 1].text.toLowerCase());
      j = close(toks, j + 2) + 1;
    }
    const nullable = mods.includes('nullable');
    const first = args.find((t) => t.type === 'T_CONSTANT_ENCAPSED_STRING');
    const add = (name: string, type: string, isNull: boolean, at: Token) => cols.set(name, { name, type, nullable: isNull, uri, start: at.start, end: at.end, migration });
    const named = (fallback: string, type: string) => add(first ? str(first)! : fallback, type, nullable, first ?? mtok);

    if (INT.has(method)) named('id', 'int');
    else if (STRING.has(method)) first && named('', 'string');
    else if (FLOAT.has(method)) first && named('', 'float');
    else if (method === 'boolean') first && named('', 'bool');
    else if (method === 'timestamps' || method === 'timestampstz' || method === 'nullabletimestamps') {
      add('created_at', CARBON, true, mtok);
      add('updated_at', CARBON, true, mtok);
    } else if (method === 'softdeletes' || method === 'softdeletestz') named('deleted_at', CARBON);
    else if (method === 'remembertoken') add('remember_token', 'string', true, mtok);
    else if (/^(nullable|uuid|ulid)?morphs$/.test(method) && first) {
      const isNull = method.startsWith('nullable');
      add(`${str(first)}_id`, method.includes('uuid') || method.includes('ulid') ? 'string' : 'int', isNull, first);
      add(`${str(first)}_type`, 'string', isNull, first);
    } else if (method === 'foreignidfor') {
      const strs = args.filter((t) => t.type === 'T_CONSTANT_ENCAPSED_STRING');
      const cls = args.find((t) => /^T_(STRING|NAME_)/.test(t.type));
      const name = strs[0] ? str(strs[0])! : cls ? `${snake(shortName(cls.text))}_id` : '';
      if (name) add(name, 'int', nullable, strs[0] ?? cls ?? mtok);
    } else if (method === 'dropcolumn' || method === 'dropifexists') {
      for (const t of args) if (str(t)) cols.delete(str(t)!);
    } else if (method === 'renamecolumn') {
      const [ta, tb] = args.filter((t) => str(t));
      const [a, b] = [str(ta), str(tb)];
      const col = a && b ? cols.get(a) : undefined;
      if (col) cols.delete(a!), cols.set(b!, { ...col, name: b!, uri, start: tb.start, end: tb.end, migration });
    } else if (method === 'droptimestamps' || method === 'droptimestampstz') {
      cols.delete('created_at');
      cols.delete('updated_at');
    } else if (method === 'dropsoftdeletes' || method === 'dropsoftdeletestz') cols.delete('deleted_at');
    else if (method === 'dropremembertoken') cols.delete('remember_token');
    k = j - 1;
  }
}

// ---------------------------------------------------------------- the model

const MANY = new Set(['hasmany', 'belongstomany', 'morphmany', 'morphtomany', 'morphedbymany', 'hasmanythrough']);
const ONE = new Set(['hasone', 'belongsto', 'morphone', 'hasonethrough']);

/** Static calls Laravel forwards to the query builder, typed so the model comes back out. */
const FINDERS: [name: string, type: string, params: string][] = [
  ['find', 'static|null', 'mixed $id, array $columns = [\'*\']'],
  ['findOrFail', 'static', 'mixed $id, array $columns = [\'*\']'],
  ['findMany', `${COLLECTION}|static[]`, 'array $ids, array $columns = [\'*\']'],
  ['first', 'static|null', 'array $columns = [\'*\']'],
  ['firstOrFail', 'static', 'array $columns = [\'*\']'],
  ['firstWhere', 'static|null', 'string $column, mixed $operator = null, mixed $value = null'],
  ['create', 'static', 'array $attributes = []'],
  ['firstOrCreate', 'static', 'array $attributes = [], array $values = []'],
  ['firstOrNew', 'static', 'array $attributes = [], array $values = []'],
  ['updateOrCreate', 'static', 'array $attributes, array $values = []'],
  ['get', `${COLLECTION}|static[]`, 'array $columns = [\'*\']'],
  ['where', `${BUILDER}|static`, 'string $column, mixed $operator = null, mixed $value = null'],
  ['whereIn', `${BUILDER}|static`, 'string $column, array $values'],
  ['orderBy', `${BUILDER}|static`, 'string $column, string $direction = \'asc\''],
  ['latest', `${BUILDER}|static`, 'string $column = null'],
  ['oldest', `${BUILDER}|static`, 'string $column = null'],
  ['paginate', 'Illuminate\\Contracts\\Pagination\\LengthAwarePaginator', 'int $perPage = null'],
  ['pluck', 'Illuminate\\Support\\Collection', 'string $column, string $key = null'],
  ['count', 'int', 'string $columns = \'*\''],
  ['exists', 'bool', ''],
];

function build(ws: Workspace, cls: Sym, tables: Map<string, Map<string, Column>>): Sym[] {
  const f = ws.files.get(cls.uri);
  if (!f) return [];
  const fqn = cls.fqn;
  const declared = ws.membersOf(fqn);
  const ownCode = declared.filter((m) => !/\/vendor\//i.test(decodeURIComponent(m.uri)));
  const toks = significant(ws.full(f).tokens);
  const out: Sym[] = [];
  const have = new Set(declared.map((m) => `${m.kind === 'method' ? 'm' : 'p'}:${m.name.toLowerCase()}`));
  const push = (s: Omit<Sym, 'fqn' | 'container' | 'virtual' | 'visibility'>) => {
    const key = `${s.kind === 'method' ? 'm' : 'p'}:${s.name.toLowerCase()}`;
    if (have.has(key)) return;
    have.add(key);
    out.push({ ...s, fqn: `${fqn}::${s.name}`, container: fqn, visibility: 'public', virtual: true });
  };
  const range = (s: Sym) => toks.filter((t) => t.start >= s.start && t.end <= s.end);
  const prop = (name: string) => declared.find((m) => m.kind === 'property' && m.name === name && m.container?.toLowerCase() === fqn.toLowerCase());

  // $casts and casts(): column => type.
  const casts = new Map<string, string>();
  for (const s of [prop('casts'), declared.find((m) => m.kind === 'method' && m.name.toLowerCase() === 'casts' && m.container === fqn)]) {
    if (!s) continue;
    const ts = range(s);
    for (let i = 0; i < ts.length - 2; i++) {
      const key = str(ts[i]);
      if (!key || ts[i + 1].type !== 'T_DOUBLE_ARROW') continue;
      const v = ts[i + 2];
      const castTo = str(v) ?? (ts[i + 3]?.type === 'T_DOUBLE_COLON' && ts[i + 4]?.text.toLowerCase() === 'class' ? ws.resolveClassRef(f, v.text, v.start) : undefined);
      if (castTo) casts.set(key, castType(ws, castTo));
    }
  }
  for (const s of [prop('dates')]) if (s) for (const t of range(s)) if (str(t)) casts.set(str(t)!, CARBON);

  // Columns of the model's table.
  const tableName = (prop('table') && range(prop('table')!).map(str).find(Boolean)) || plural(snake(cls.name));
  const columns = tables.get(tableName.toLowerCase());
  for (const col of columns?.values() ?? []) {
    const type = casts.get(col.name) ?? col.type;
    push({
      name: col.name, kind: 'property', uri: col.uri, start: col.start, end: col.end, nameStart: col.start + 1, nameEnd: col.end - 1,
      type: col.nullable && !/null/.test(type) ? `${type}|null` : type,
      doc: `Database column \`${tableName}.${col.name}\`${casts.has(col.name) ? `, cast to \`${casts.get(col.name)}\`` : ''}.\n\nFrom migration \`${col.migration}\`.`,
    });
  }
  // Without a migration, $fillable and $casts still name attributes.
  for (const s of [prop('fillable'), prop('casts')]) {
    if (!s) continue;
    const ts = range(s);
    for (let i = 0; i < ts.length; i++) {
      const name = str(ts[i]);
      if (!name || (s.name === 'casts' && ts[i + 1]?.type !== 'T_DOUBLE_ARROW')) continue;
      if (s.name === 'casts' && ts[i - 1]?.type === 'T_DOUBLE_ARROW') continue;
      push({ name, kind: 'property', uri: s.uri, start: ts[i].start, end: ts[i].end, nameStart: ts[i].start + 1, nameEnd: ts[i].end - 1, type: casts.get(name) ?? '',
        doc: `Attribute \`${name}\` from \`$${s.name}\`${columns ? '' : ` (no migration found for table \`${tableName}\`)`}.` });
    }
  }

  for (const m of ownCode) {
    if (m.kind !== 'method' || m.isStatic) continue;
    const at = { uri: m.uri, start: m.start, end: m.end, nameStart: m.nameStart, nameEnd: m.nameEnd };
    // Accessors: getFullNameAttribute() and Laravel 9+ `fullName(): Attribute`.
    const old = /^get(\w+)Attribute$/.exec(m.name);
    if (old) {
      push({ ...at, name: snake(old[1]), kind: 'property', type: m.type, doc: `Accessor \`${m.name}()\`.` });
      continue;
    }
    if (shortName(m.type ?? '').toLowerCase() === 'attribute') {
      push({ ...at, name: snake(m.name), kind: 'property', type: '', doc: `Attribute accessor \`${m.name}()\`.` });
      continue;
    }
    // Local scopes: scopeActive($query, ...) is called as active(...).
    const scope = /^scope(\w+)$/.exec(m.name);
    if (scope) {
      const name = scope[1][0].toLowerCase() + scope[1].slice(1);
      push({ ...at, name, kind: 'method', isStatic: true, params: (m.params ?? []).slice(1), type: `${BUILDER}|static`, doc: `Local scope \`${m.name}()\`.` });
      continue;
    }
    const rel = relationOf(ws, f, toks, m);
    if (rel) push({ ...at, name: m.name, kind: 'property', type: rel.type, doc: `Relation \`${rel.kind}\`${rel.target ? ` to \`${shortName(rel.target)}\`` : ''}, loaded from \`${m.name}()\`.` });
  }

  for (const [name, type, params] of FINDERS) {
    push({
      name, kind: 'method', isStatic: true, uri: cls.uri, start: cls.nameStart, end: cls.nameEnd, nameStart: cls.nameStart, nameEnd: cls.nameEnd, type, doc: 'Forwarded to the Eloquent query builder.',
      params: params ? params.split(/,\s*(?![^[]*\])/).map((p) => {
        const pm = /^(\S+)\s+\$(\w+)(?:\s*=\s*(.+))?$/.exec(p)!;
        return { name: pm[2], type: pm[1], optional: !!pm[3], variadic: false, byref: false, defaultText: pm[3] };
      }) : [],
    });
  }
  return out;
}

/** The relation a method returns: `return $this->hasMany(Post::class);`, or its declared HasMany return type. */
function relationOf(ws: Workspace, f: FileInfo, toks: Token[], m: Sym): { kind: string; target?: string; type: string } | undefined {
  if (m.uri !== f.uri) return undefined;
  const body = toks.filter((t) => t.start >= m.start && t.end <= m.end);
  for (let i = 0; i < body.length - 3; i++) {
    if (body[i].text !== '$this' || body[i + 1].type !== 'T_OBJECT_OPERATOR' || body[i + 3].text !== '(') continue;
    const kind = body[i + 2].text;
    const lk = kind.toLowerCase();
    if (!MANY.has(lk) && !ONE.has(lk) && lk !== 'morphto') continue;
    const a = body[i + 4];
    let target = str(a)?.replace(/\\\\/g, '\\');
    if (!target && a && /^T_(STRING|NAME_)/.test(a.type) && body[i + 5]?.type === 'T_DOUBLE_COLON') target = ws.resolveClassRef(f, a.text, a.start);
    return { kind, target, type: relationType(lk, target) };
  }
  const declared = shortName(m.type ?? '').toLowerCase();
  if (MANY.has(declared) || ONE.has(declared) || declared === 'morphto') return { kind: shortName(m.type!), type: relationType(declared, undefined) };
  return undefined;
}

function relationType(kind: string, target: string | undefined): string {
  if (kind === 'morphto') return `${MODEL}|null`;
  const t = target?.replace(/^\\/, '') || MODEL;
  return MANY.has(kind) ? `${COLLECTION}|${t}[]` : `${t}|null`;
}

function castType(ws: Workspace, cast: string): string {
  const [name] = cast.split(':');
  const l = name.toLowerCase();
  if (['int', 'integer', 'timestamp'].includes(l)) return 'int';
  if (['real', 'float', 'double'].includes(l)) return 'float';
  if (['decimal', 'string', 'encrypted', 'hashed'].includes(l)) return cast.toLowerCase().startsWith('encrypted:array') ? 'array' : 'string';
  if (['bool', 'boolean'].includes(l)) return 'bool';
  if (['array', 'json'].includes(l)) return 'array';
  if (l === 'object') return 'object';
  if (l === 'collection') return 'Illuminate\\Support\\Collection';
  if (['date', 'datetime', 'custom_datetime'].includes(l)) return CARBON;
  if (['immutable_date', 'immutable_datetime'].includes(l)) return 'Carbon\\CarbonImmutable';
  const short = shortName(name);
  if (short === 'AsCollection' || short === 'AsEnumCollection') return 'Illuminate\\Support\\Collection';
  if (short === 'AsArrayObject' || short === 'AsEncryptedArrayObject') return 'ArrayObject';
  if (short === 'AsStringable') return 'Illuminate\\Support\\Stringable';
  // Enums and value objects are the type themselves; a custom caster class says nothing about the value.
  const s = ws.type(name);
  return s && s.kind !== 'enum' && (s.implements ?? []).some((i) => /CastsAttributes$/.test(i)) ? '' : name.replace(/^\\/, '');
}

export function snake(s: string): string {
  return s.replace(/([a-z\d])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').toLowerCase();
}

/** English plural of the last word, the way Laravel names tables: user -> users, category -> categories. */
export function plural(s: string): string {
  const irregular: Record<string, string> = { person: 'people', child: 'children', man: 'men', woman: 'women', mouse: 'mice', goose: 'geese' };
  const m = /^(.*?)([a-z]+)$/.exec(s);
  if (!m) return s;
  const [, head, word] = m;
  if (irregular[word]) return head + irregular[word];
  if (/(?:[^aeiou]y)$/.test(word)) return head + word.slice(0, -1) + 'ies';
  if (/(?:s|x|z|ch|sh)$/.test(word)) return head + word + 'es';
  return head + word + 's';
}
