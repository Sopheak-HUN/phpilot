// End-to-end test: starts the compiled language server over stdio against test/fixtures/project.
// Run with `npm test`.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const rpc = require('vscode-jsonrpc/node');
const { pathToUri } = require('../out/server/uri');

// The test writes its own project so edits to test/fixtures/project (a playground for F5) cannot break it.
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'phpilot-test-'));
const FILES = {
  'src/Contracts/HasName.php': `<?php
namespace App\\Contracts;

interface HasName
{
    /** The display name. */
    public function getName(): string;
}
`,
  'src/Models/Base.php': `<?php
namespace App\\Models;

abstract class Base
{
    protected int $id = 0;

    public function getId(): int
    {
        return $this->id;
    }

    public static function make(): static
    {
        return new static();
    }
}
`,
  'src/Models/Address.php': `<?php
namespace App\\Models;

class Address
{
    public string $city = '';

    public function format(): string
    {
        return $this->city;
    }
}
`,
  'src/Models/User.php': `<?php
namespace App\\Models;

use App\\Contracts\\HasName;

/**
 * A registered user.
 */
class User extends Base implements HasName
{
    private string $name;

    public function __construct(string $name, private ?Address $address = null)
    {
        $this->name = $name;
    }

    public function getName(): string
    {
        return $this->name;
    }

    public function address(): ?Address
    {
        return $this->address;
    }

    public function rename(string $newName, bool $notify = false): self
    {
        $this->name = $newName;
        return $this;
    }
}
`,
  'src/Services/UserService.php': `<?php
namespace App\\Services;

use App\\Models\\User;
use App\\Contracts\\HasName;
use App\\Models\\Address as Unused;

class UserService
{
    public function run(): string
    {
        $user = new User('ann');
        $user->rename('bob', true);
        $city = $user->address()->format();
        $made = User::make();
        $total = helper_fn(3, 'items');
        return $user->getName() . $city;
    }
}
`,
  'src/Models/Sub/Tag.php': `<?php
namespace App\\Models\\Sub;

class Tag
{
}
`,
  'src/Services/Report.php': `<?php
namespace App\\Services;

class Report extends Base
{
}
`,
  'src/helpers.php': `<?php
function helper_fn(int $count, string $label): string
{
    return $label . $count;
}
`,
  'index.php': `<?php
require __DIR__ . '/src/helpers.php';

echo helper_fn(1, 'x');
`,
  'broken.php': `<?php
function broken( {
`,
};
for (const [rel, text] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const fileUri = (rel) => pathToUri(path.join(root, rel));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function pos(text, needle, delta = 0) {
  const i = text.indexOf(needle);
  if (i < 0) throw new Error(`marker not found: ${needle}`);
  const before = text.slice(0, i + delta).split('\n');
  return { line: before.length - 1, character: before[before.length - 1].length };
}

async function startServer() {
  const proc = spawn(process.execPath, [process.env.PHPILOT_SERVER || path.join(__dirname, '..', 'out', 'server', 'server.js'), '--stdio']);
  proc.stderr.on('data', (d) => process.stderr.write(d));
  const conn = rpc.createMessageConnection(new rpc.StreamMessageReader(proc.stdout), new rpc.StreamMessageWriter(proc.stdin));
  const indexed = new Promise((resolve) => conn.onNotification('phpilot/indexed', resolve));
  conn.onNotification('textDocument/publishDiagnostics', (p) => diagnostics.set(p.uri, p.diagnostics));
  conn.onRequest('window/workDoneProgress/create', () => null);
  conn.onRequest('workspace/configuration', () => [{}]);
  conn.onRequest('client/registerCapability', () => null);
  conn.onRequest('workspace/inlayHint/refresh', () => null);
  conn.onNotification(() => undefined);
  const diagnostics = new Map();
  conn.listen();
  const init = await conn.sendRequest('initialize', {
    processId: process.pid,
    rootUri: pathToUri(root),
    workspaceFolders: [{ uri: pathToUri(root), name: 'project' }],
    capabilities: { workspace: { configuration: true, workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] } } },
  });
  conn.sendNotification('initialized', {});
  await indexed;
  const open = (uri, text) => conn.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'php', version: 1, text } });
  const req = (method, uri, position, extra = {}) => conn.sendRequest(method, { textDocument: { uri }, position, ...extra });
  return { conn, proc, init, diagnostics, open, req, stop: () => proc.kill() };
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push([true, name]);
  } catch (e) {
    results.push([false, name, e]);
  }
}
const labels = (r) => (Array.isArray(r) ? r : r.items).map((i) => i.label);

(async () => {
  const svcUri = fileUri('src/Services/UserService.php');
  const svc = read('src/Services/UserService.php');

  const srv = await startServer();
  await test('every feature is advertised', () => {
    const c = srv.init.capabilities;
    for (const k of ['completionProvider', 'hoverProvider', 'definitionProvider', 'documentFormattingProvider', 'renameProvider', 'foldingRangeProvider', 'implementationProvider', 'codeLensProvider', 'inlayHintProvider', 'typeHierarchyProvider', 'documentLinkProvider']) assert.ok(c[k], k);
  });

  // Opens a scratch file whose method body is `body`, with the cursor where `|` is.
  let scratchN = 0;
  const atCursor = (body) => {
    const text = `<?php\nnamespace App\\Services;\n\nuse App\\Models\\User;\n\nclass Scratch\n{\n    public function go(User $u): void\n    {\n${body.replace('|', '')}\n    }\n}\n`;
    const uri = fileUri(`src/Services/Scratch${++scratchN}.php`);
    srv.open(uri, text);
    const i = text.indexOf(body.split('|')[0]) + body.indexOf('|');
    const lines = text.slice(0, i).split('\n');
    return { uri, text, position: { line: lines.length - 1, character: lines[lines.length - 1].length } };
  };
  const complete = (body) => {
    const c = atCursor(body);
    return srv.req('textDocument/completion', c.uri, c.position);
  };

  await test('completion: members after $user-> respect visibility', async () => {
    const l = labels(await complete("$user = new User('a');\n$user->|"));
    for (const m of ['getName', 'rename', 'getId', 'address']) assert.ok(l.includes(m), `missing ${m}: ${l}`);
    assert.ok(!l.includes('id') && !l.includes('name'), `protected/private leaked: ${l}`);
  });
  await test('completion: method chain resolves return types', async () => {
    const l = labels(await complete("$user = new User('a');\n$user->address()->|"));
    assert.deepEqual(l.sort(), ['city', 'format']);
  });
  await test('completion: static return type resolves to the receiver class', async () => {
    const l = labels(await complete('User::make()->|'));
    assert.ok(l.includes('getName'), l.join());
  });
  await test('completion: typed parameter', async () => {
    const l = labels(await complete('$u->ren|'));
    assert.ok(l.includes('rename'), l.join());
  });
  await test('completion: Class:: lists static members only', async () => {
    const l = labels(await complete('$made = User::|'));
    assert.ok(l.includes('make') && l.includes('class'), l.join());
    assert.ok(!l.includes('getName'), l.join());
  });
  await test('completion: new Addr offers Address with an auto-import', async () => {
    const r = await complete('$a = new Addr|');
    const item = r.items.find((i) => i.label === 'Address');
    assert.ok(item, labels(r).join());
    assert.equal(item.additionalTextEdits?.[0]?.newText, '\nuse App\\Models\\Address;');
  });
  await test('completion: variables in scope', async () => {
    const l = labels(await complete("$user = new User('a');\n$made = 1;\nforeach ([$u] as $x) {}\n$|"));
    for (const v of ['$u', '$user', '$made', '$this', '$x', '$_GET']) assert.ok(l.includes(v), `missing ${v}: ${l}`);
  });
  await test('completion: @var docblock gives the variable a type', async () => {
    const l = labels(await complete('/** @var \\App\\Models\\Address $a */\n$a->|'));
    assert.ok(l.includes('format'), l.join());
  });
  await test('completion: foreach over a typed array', async () => {
    const l = labels(await complete('/** @var User[] $list */\nforeach ($list as $item) {\n$item->|'));
    assert.ok(l.includes('getName'), l.join());
  });
  await test('completion: auto-import goes after existing use statements', async () => {
    const r = await complete('$a = new Addr|');
    const c = atCursor('$a = new Addr|');
    const edit = r.items.find((i) => i.label === 'Address').additionalTextEdits[0];
    assert.deepEqual(edit.range.start, pos(c.text, 'use App\\Models\\User;', 'use App\\Models\\User;'.length));
  });
  await test('completion: nothing inside strings', async () => {
    const l = labels(await complete("$s = 'abc|';"));
    assert.deepEqual(l, []);
  });
  await test('signature help: active parameter and defaults', async () => {
    const c = atCursor("$user = new User('a');\n$user->rename('x', |");
    const r = await srv.req('textDocument/signatureHelp', c.uri, c.position);
    assert.equal(r.activeParameter, 1);
    assert.equal(r.signatures[0].label, 'rename(string $newName, bool $notify = false): self');
  });
  await test('signature help: built-in function', async () => {
    const text = '<?php\nstr_replace("a", ';
    const u = fileUri('sig.php');
    srv.open(u, text);
    const r = await srv.req('textDocument/signatureHelp', u, pos(text, '"a", ', 5));
    assert.equal(r.activeParameter, 1);
    assert.ok(r.signatures[0].label.startsWith('str_replace(array|string $search'), r.signatures[0].label);
  });
  await test('hover: method shows its signature', async () => {
    const r = await srv.req('textDocument/hover', svcUri, pos(svc, 'getName()', 2));
    assert.ok(r.contents.value.includes('public function getName(): string'), r.contents.value);
  });
  await test('hover: variable shows its inferred type', async () => {
    const r = await srv.req('textDocument/hover', svcUri, pos(svc, '$city', 2));
    assert.ok(r.contents.value.includes('string $city'), r.contents.value);
  });
  await test('hover: class shows docblock', async () => {
    const r = await srv.req('textDocument/hover', svcUri, pos(svc, 'new User', 5));
    assert.ok(r.contents.value.includes('class User extends Base implements HasName') && r.contents.value.includes('A registered user.'), r.contents.value);
  });
  await test('definition: class name jumps to its declaration', async () => {
    const r = await srv.req('textDocument/definition', svcUri, pos(svc, 'new User', 5));
    assert.equal(r[0].uri, fileUri('src/Models/User.php'));
    assert.deepEqual(r[0].range.start, pos(read('src/Models/User.php'), 'class User', 6));
  });
  await test('definition: inherited static method', async () => {
    const r = await srv.req('textDocument/definition', svcUri, pos(svc, 'make()', 1));
    assert.equal(r[0].uri, fileUri('src/Models/Base.php'));
  });
  await test('definition: function in another file', async () => {
    const r = await srv.req('textDocument/definition', svcUri, pos(svc, 'helper_fn', 1));
    assert.equal(r[0].uri, fileUri('src/helpers.php'));
  });
  await test('references: method across the interface, class and callers', async () => {
    const r = await srv.req('textDocument/references', svcUri, pos(svc, 'getName()', 2), { context: { includeDeclaration: true } });
    const files = r.map((l) => path.basename(decodeURIComponent(l.uri))).sort();
    assert.deepEqual(files, ['HasName.php', 'UserService.php', 'User.php'].sort());
  });
  await test('references: class across files, including use statements', async () => {
    const r = await srv.req('textDocument/references', svcUri, pos(svc, 'new User', 5), { context: { includeDeclaration: false } });
    assert.ok(r.length >= 4, JSON.stringify(r));
  });
  await test('highlight: variable occurrences in the method', async () => {
    const r = await srv.req('textDocument/documentHighlight', svcUri, pos(svc, '$user =', 2));
    assert.equal(r.length, 4);
  });
  await test('document symbols: class with members', async () => {
    const r = await srv.conn.sendRequest('textDocument/documentSymbol', { textDocument: { uri: fileUri('src/Models/User.php') } });
    assert.equal(r[0].name, 'User');
    assert.deepEqual(r[0].children.map((c) => c.name), ['$name', '__construct', '$address', 'getName', 'address', 'rename']);
  });
  await test('workspace symbols: fuzzy search', async () => {
    const r = await srv.conn.sendRequest('workspace/symbol', { query: 'usrsvc' });
    assert.ok(r.some((s) => s.name === 'UserService'), JSON.stringify(r.map((s) => s.name)));
  });
  await test('diagnostics: unused import and syntax error', async () => {
    srv.open(svcUri, svc);
    srv.open(fileUri('broken.php'), read('broken.php'));
    await new Promise((r) => setTimeout(r, 600));
    const d = srv.diagnostics.get(svcUri) ?? [];
    assert.deepEqual(d.map((x) => x.message), ["'App\\Contracts\\HasName' is imported but not used.", "'App\\Models\\Address' is imported but not used."]);
    const b = srv.diagnostics.get(fileUri('broken.php')) ?? [];
    assert.ok(b.length && b[0].severity === 1, JSON.stringify(b));
  });
  await test('diagnostics: open files are rechecked when files or folders change on disk', async () => {
    const u = fileUri('src/Services/UsesSlugger.php');
    srv.open(u, "<?php\nnamespace App\\Services;\n\nuse App\\Tools\\Slugger;\n\nclass UsesSlugger\n{\n    public function run(): Slugger\n    {\n        return new Slugger();\n    }\n}\n");
    const messages = async () => {
      await new Promise((r) => setTimeout(r, 600));
      return (srv.diagnostics.get(u) ?? []).map((x) => x.message);
    };
    const watched = (rel, type) => srv.conn.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: fileUri(rel), type }] });
    const missing = ["Undefined type 'App\\Tools\\Slugger'.", "Undefined type 'App\\Tools\\Slugger'."];
    assert.deepEqual(await messages(), missing);
    // Another tool writes the class file: the open file's error goes away without editing it.
    fs.mkdirSync(path.join(root, 'src/Tools'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/Tools/Slugger.php'), '<?php\nnamespace App\\Tools;\n\nclass Slugger\n{\n}\n');
    watched('src/Tools/Slugger.php', 1);
    assert.deepEqual(await messages(), []);
    // Deleting the folder reports only the folder, not the files in it.
    fs.rmSync(path.join(root, 'src/Tools'), { recursive: true });
    watched('src/Tools', 3);
    assert.deepEqual(await messages(), missing);
    // A folder that appears at once, as after a move or git checkout, is read in full.
    fs.mkdirSync(path.join(root, 'src/Tools'));
    fs.writeFileSync(path.join(root, 'src/Tools/Slugger.php'), '<?php\nnamespace App\\Tools;\n\nclass Slugger\n{\n}\n');
    watched('src/Tools', 1);
    assert.deepEqual(await messages(), []);
  });
  await test('diagnostics: one batch can delete, create nested folders and recreate a folder', async () => {
    const u = fileUri('src/Services/UsesBatch.php');
    srv.open(u, "<?php\nnamespace App\\Services;\n\nuse App\\Gone\\Old;\nuse App\\Fresh\\Deep\\Made;\nuse App\\Again\\Back;\n\nclass UsesBatch\n{\n    public function run(Old $o, Made $m, Back $b): void\n    {\n    }\n}\n");
    const cls = (ns, name) => `<?php\nnamespace App\\${ns};\n\nclass ${name}\n{\n}\n`;
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    const send = (changes) => srv.conn.sendNotification('workspace/didChangeWatchedFiles', { changes: changes.map(([rel, type]) => ({ uri: fileUri(rel), type })) });
    const messages = async () => {
      await new Promise((r) => setTimeout(r, 600));
      return (srv.diagnostics.get(u) ?? []).map((x) => x.message);
    };
    put('src/Gone/Old.php', cls('Gone', 'Old'));
    put('src/Again/Back.php', cls('Again', 'Old'));
    send([['src/Gone/Old.php', 1], ['src/Again/Back.php', 1]]);
    assert.deepEqual(await messages(), ["Undefined type 'App\\Fresh\\Deep\\Made'.", "Undefined type 'App\\Again\\Back'."]);
    // Old goes away; Fresh/Deep/Made arrives as a nested tree; Again is deleted and recreated with the right class.
    fs.rmSync(path.join(root, 'src/Gone'), { recursive: true });
    fs.rmSync(path.join(root, 'src/Again'), { recursive: true });
    put('src/Fresh/Deep/Made.php', cls('Fresh\\Deep', 'Made'));
    put('src/Again/Back.php', cls('Again', 'Back'));
    send([['src/Gone', 3], ['src/Again', 3], ['src/Fresh', 1], ['src/Fresh/Deep', 1], ['src/Fresh/Deep/Made.php', 1], ['src/Again', 1], ['src/Again/Back.php', 1]]);
    assert.deepEqual(await messages(), ["Undefined type 'App\\Gone\\Old'."]);
    // A create followed by a delete of the same folder in one batch leaves nothing indexed.
    put('src/Gone/Old.php', cls('Gone', 'Old'));
    fs.rmSync(path.join(root, 'src/Gone'), { recursive: true });
    send([['src/Gone', 1], ['src/Gone/Old.php', 1], ['src/Gone', 3]]);
    assert.deepEqual(await messages(), ["Undefined type 'App\\Gone\\Old'."]);
  });
  await test('diagnostics: class used without import is an error with an import fix', async () => {
    const u = fileUri('src/Services/NoImport.php');
    const t = "<?php\nnamespace App\\Services;\n\nclass NoImport\n{\n    public function run(?User $a): self\n    {\n        $u = new User('a');\n        $e = new \\Exception('x');\n        $s = User::make();\n        return $this;\n    }\n}\n";
    srv.open(u, t);
    const g = fileUri('global.php');
    srv.open(g, "<?php\n$o = new SplObjectStorage();\n$e = new Exception('x');\n$d = new User('b');\n");
    await new Promise((r) => setTimeout(r, 600));
    const d = srv.diagnostics.get(u) ?? [];
    assert.deepEqual(d.map((x) => [x.message, x.range.start.line]), [
      ["Undefined type 'App\\Services\\User'.", 5],
      ["Undefined type 'App\\Services\\User'.", 7],
      ["Undefined type 'App\\Services\\User'.", 9],
    ]);
    assert.deepEqual((srv.diagnostics.get(g) ?? []).map((x) => x.message), ["Undefined type 'User'."]);
    const r = await srv.conn.sendRequest('textDocument/codeAction', { textDocument: { uri: u }, range: d[1].range, context: { diagnostics: [d[1]] } });
    const imp = r.find((a) => a.title === "Import 'App\\Models\\User'");
    assert.ok(imp, r.map((a) => a.title).join());
    assert.equal(imp.diagnostics.length, 1);
    assert.equal(imp.edit.changes[u][1].newText, '\n\nuse App\\Models\\User;');
  });
  await test('formatting: re-indents by bracket depth', async () => {
    const messy = "<?php\nclass A {\npublic function f($x) {\nswitch ($x) {\ncase 1:\nreturn foo([\n1,\n2,\n]);\ndefault:\nbreak;\n}\n$q = $this\n->a()\n->b();   \n}\n}\n";
    const want = "<?php\nclass A {\n    public function f($x) {\n        switch ($x) {\n            case 1:\n                return foo([\n                    1,\n                    2,\n                ]);\n            default:\n                break;\n        }\n        $q = $this\n            ->a()\n            ->b();\n    }\n}\n";
    const u = fileUri('fmt.php');
    srv.open(u, messy);
    const r = await srv.conn.sendRequest('textDocument/formatting', { textDocument: { uri: u }, options: { tabSize: 4, insertSpaces: true } });
    assert.equal(r[0].newText, want);
  });
  const userUri = fileUri('src/Models/User.php');
  const user = read('src/Models/User.php');
  await test('rename: method renames interface, class and call sites', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: svcUri }, position: pos(svc, 'getName()', 2), newName: 'displayName' });
    const counts = Object.fromEntries(Object.entries(r.changes).map(([u, e]) => [path.basename(decodeURIComponent(u)), e.length]));
    assert.deepEqual(counts, { 'HasName.php': 1, 'User.php': 1, 'UserService.php': 1 });
  });
  await test('rename: variable stays in its function', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: svcUri }, position: pos(svc, '$user =', 2), newName: 'member' });
    assert.equal(r.changes[svcUri].length, 4);
    assert.ok(r.changes[svcUri].every((e) => e.newText === '$member'));
  });
  await test('rename: class skips aliased imports', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: userUri }, position: pos(user, 'Address $address', 1), newName: 'Location' });
    const edits = Object.fromEntries(r.documentChanges.filter((c) => c.textDocument).map((c) => [c.textDocument.uri, c.edits]));
    assert.equal(edits[svcUri].length, 1, JSON.stringify(edits[svcUri])); // the `use ... as Unused` name, not the alias
    assert.ok(edits[fileUri('src/Models/Location.php')]);
  });
  await test('rename: class renames its file too', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: userUri }, position: pos(user, 'Address $address', 1), newName: 'Location' });
    const ops = r.documentChanges.filter((c) => c.kind);
    assert.deepEqual(ops, [{ kind: 'rename', oldUri: fileUri('src/Models/Address.php'), newUri: fileUri('src/Models/Location.php') }]);
    assert.equal(r.documentChanges[0].kind, 'rename', 'file rename comes first');
    const moved = r.documentChanges.find((c) => c.textDocument?.uri === fileUri('src/Models/Location.php'));
    assert.equal(moved?.edits[0].newText, 'Location', 'the class declaration is edited at the new path');
  });
  await test('rename: a method does not rename files', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: svcUri }, position: pos(svc, 'getName()', 2), newName: 'label' });
    assert.ok(r.changes && !r.documentChanges);
  });

  await test('implementations: interface to class', async () => {
    const r = await srv.req('textDocument/implementation', fileUri('src/Contracts/HasName.php'), pos(read('src/Contracts/HasName.php'), 'HasName', 2));
    assert.deepEqual(r.map((l) => path.basename(decodeURIComponent(l.uri))), ['User.php']);
  });
  await test('type definition: variable to its class', async () => {
    const r = await srv.req('textDocument/typeDefinition', svcUri, pos(svc, '$user->rename', 2));
    assert.equal(r[0].uri, userUri);
  });
  await test('declaration: method to the interface it implements', async () => {
    const r = await srv.req('textDocument/declaration', svcUri, pos(svc, 'getName()', 2));
    assert.equal(r[0].uri, fileUri('src/Contracts/HasName.php'));
  });
  await test('folding: class, method and docblock ranges', async () => {
    const r = await srv.conn.sendRequest('textDocument/foldingRange', { textDocument: { uri: userUri } });
    assert.ok(r.some((f) => f.kind === 'comment') && r.length >= 5, JSON.stringify(r));
  });
  await test('smart select: expands from word to statement', async () => {
    const r = await srv.conn.sendRequest('textDocument/selectionRange', { textDocument: { uri: svcUri }, positions: [pos(svc, "'ann'", 2)] });
    let depth = 0;
    for (let s = r[0]; s; s = s.parent) depth++;
    assert.ok(depth >= 5, String(depth));
  });
  await test('inlay hints: parameter names at call sites', async () => {
    const r = await srv.conn.sendRequest('textDocument/inlayHint', { textDocument: { uri: svcUri }, range: { start: { line: 0, character: 0 }, end: { line: 100, character: 0 } } });
    const l = r.map((h) => h.label);
    for (const n of ['name:', 'newName:', 'notify:', 'count:', 'label:']) assert.ok(l.includes(n), `${n} missing: ${l}`);
  });
  await test('code lens: reference counts', async () => {
    const lenses = await srv.conn.sendRequest('textDocument/codeLens', { textDocument: { uri: userUri } });
    const getName = lenses.find((l) => l.range.start.line === pos(user, 'getName', 0).line);
    const resolved = await srv.conn.sendRequest('codeLens/resolve', getName);
    assert.equal(resolved.command.title, '1 reference');
  });
  await test('code lens: implementations on interfaces', async () => {
    const lenses = await srv.conn.sendRequest('textDocument/codeLens', { textDocument: { uri: fileUri('src/Contracts/HasName.php') } });
    const titles = await Promise.all(lenses.map((l) => srv.conn.sendRequest('codeLens/resolve', l).then((x) => x.command.title)));
    assert.ok(titles.includes('1 implementation'), titles.join());
  });
  await test('type hierarchy: supertypes and subtypes', async () => {
    const [item] = await srv.req('textDocument/prepareTypeHierarchy', userUri, pos(user, 'class User', 7));
    const sup = await srv.conn.sendRequest('typeHierarchy/supertypes', { item });
    assert.deepEqual(sup.map((s) => s.name).sort(), ['Base', 'HasName']);
    const [base] = await srv.req('textDocument/prepareTypeHierarchy', fileUri('src/Models/Base.php'), pos(read('src/Models/Base.php'), 'class Base', 7));
    const sub = await srv.conn.sendRequest('typeHierarchy/subtypes', { item: base });
    assert.deepEqual(sub.map((s) => s.name), ['User']);
  });
  await test('code action: import an unresolved class', async () => {
    const u = fileUri('src/Services/Report.php');
    const t = read('src/Services/Report.php');
    const r = await srv.conn.sendRequest('textDocument/codeAction', { textDocument: { uri: u }, range: { start: pos(t, 'Base', 1), end: pos(t, 'Base', 1) }, context: { diagnostics: [] } });
    const imp = r.find((a) => a.title === "Import 'App\\Models\\Base'");
    assert.ok(imp, r.map((a) => a.title).join());
    assert.equal(imp.edit.changes[u][1].newText, '\n\nuse App\\Models\\Base;');
  });
  await test('code action: remove unused import', async () => {
    const d = srv.diagnostics.get(svcUri) ?? [];
    const r = await srv.conn.sendRequest('textDocument/codeAction', { textDocument: { uri: svcUri }, range: d[0].range, context: { diagnostics: d } });
    const rm = r.find((a) => a.title.startsWith('Remove unused import'));
    assert.ok(rm, r.map((a) => a.title).join());
    assert.equal(rm.title, "Remove unused import 'App\\Contracts\\HasName'");
    assert.deepEqual(rm.edit.changes[svcUri][0].range, { start: pos(svc, 'use App\\Contracts'), end: pos(svc, 'use App\\Models\\Address') });
  });
  await test('code action: implement missing interface methods', async () => {
    const u = fileUri('src/Services/Named.php');
    const t = '<?php\nnamespace App\\Services;\n\nuse App\\Contracts\\HasName;\n\nclass Named implements HasName\n{\n}\n';
    srv.open(u, t);
    const r = await srv.conn.sendRequest('textDocument/codeAction', { textDocument: { uri: u }, range: { start: pos(t, 'Named', 1), end: pos(t, 'Named', 1) }, context: { diagnostics: [] } });
    const impl = r.find((a) => a.title === 'Implement 1 missing method');
    assert.ok(impl, r.map((a) => a.title).join());
    assert.ok(impl.edit.changes[u][0].newText.includes('public function getName(): string'), impl.edit.changes[u][0].newText);
  });
  await test('document link: require __DIR__ path', async () => {
    const r = await srv.conn.sendRequest('textDocument/documentLink', { textDocument: { uri: fileUri('index.php') } });
    assert.equal(r[0]?.target, fileUri('src/helpers.php'));
  });
  // A file that exercises PHPDoc, code lens, inlay hints, @mixin and closure types.
  const adminUri = fileUri('src/Services/Admin.php');
  const admin = `<?php
namespace App\\Services;

use App\\Models\\User;
use App\\Models\\Address;

trait Greets
{
    public function greet(): string { return 'hi'; }
}

/**
 * @mixin Address
 */
class Admin extends User
{
    use Greets;

    public function getName(): string { return 'admin'; }

    public function label()
    {
        if ($this->getId() > 0) {
            return 'x';
        }
        return null;
    }

    /**
     * @param callable(User $u, int): void $cb
     */
    public function each(callable $cb): void {}

    public function run()
    {
        $this->each(function ($u, $i) {
            $u->getName();
        });
        $c = $this->format();
        $text = <<<EOT
line one
line two
EOT;
    }
}
`;
  srv.open(adminUri, admin);
  await new Promise((r) => setTimeout(r, 300));

  await test('folding: heredoc', async () => {
    const r = await srv.conn.sendRequest('textDocument/foldingRange', { textDocument: { uri: adminUri } });
    const start = pos(admin, '<<<EOT').line;
    assert.ok(r.some((f) => f.startLine === start && f.endLine === start + 2), JSON.stringify(r.filter((f) => f.startLine >= start - 1)));
  });
  await test('@mixin: members of the mixin class complete on $this', async () => {
    const l = labels(await srv.req('textDocument/completion', adminUri, pos(admin, '$this->format', 7)));
    for (const m of ['format', 'city', 'getName', 'greet']) assert.ok(l.includes(m), `missing ${m}: ${l}`);
  });
  await test('closure parameter type comes from callable(User) in the PHPDoc', async () => {
    const l = labels(await srv.req('textDocument/completion', adminUri, pos(admin, '$u->getName', 4)));
    assert.ok(l.includes('rename'), l.join());
  });
  await test('inlay hints: return types and closure parameter types', async () => {
    const r = await srv.conn.sendRequest('textDocument/inlayHint', { textDocument: { uri: adminUri }, range: { start: { line: 0, character: 0 }, end: { line: 200, character: 0 } } });
    const at = (label) => r.filter((h) => h.label === label).map((h) => h.position);
    assert.deepEqual(at(': string|null'), [pos(admin, 'label()', 7)]);
    assert.deepEqual(at(': void'), [pos(admin, 'run()', 5), pos(admin, 'function ($u, $i)', 17)]);
    assert.deepEqual(at('User'), [pos(admin, '$u, $i')]);
    assert.deepEqual(at('int'), [pos(admin, '$i)')]);
  });
  await test('code lens: overrides, parent method and trait usages', async () => {
    const lenses = await srv.conn.sendRequest('textDocument/codeLens', { textDocument: { uri: adminUri } });
    const titles = await Promise.all(lenses.map((l) => (l.command ? Promise.resolve(l) : srv.conn.sendRequest('codeLens/resolve', l)).then((x) => `${x.range.start.line}:${x.command.title}`)));
    assert.ok(titles.includes(`${pos(admin, 'getName(): string').line}:overrides User::getName`), titles.join(' | '));
    assert.ok(titles.includes(`${pos(admin, 'trait Greets').line}:1 usage`), titles.join(' | '));
    const userLenses = await srv.conn.sendRequest('textDocument/codeLens', { textDocument: { uri: userUri } });
    const line = pos(user, 'getName', 0).line;
    const ut = userLenses.filter((l) => l.command && l.range.start.line === line).map((l) => l.command.title);
    assert.deepEqual(ut.sort(), ['1 override', 'implements HasName::getName']);
  });

  const finderBody = `public function find(int $id)
    {
        if ($id < 1) {
            throw new \\InvalidArgumentException('bad id');
        }
        return new User('a');
    }`;
  const finder = (doc) => `<?php\nnamespace App\\Services;\n\nuse App\\Models\\User;\n\nclass Finder\n{\n${doc}    ${finderBody}\n}\n`;
  const wantDoc = '/**\n * ${1}\n *\n * @param int \\$id\n * @return User\n * @throws \\\\InvalidArgumentException\n */';
  await test('PHPDoc: typing /** above a method fills in params, inferred return and throws', async () => {
    const u = fileUri('src/Services/Finder1.php');
    const t = finder('    /** */\n');
    srv.open(u, t);
    const r = await srv.req('textDocument/completion', u, pos(t, '/** */', 3));
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].textEdit.newText, wantDoc);
    assert.deepEqual(r.items[0].textEdit.range, { start: pos(t, '/** */'), end: pos(t, '/** */', 6) });
  });
  await test('PHPDoc: works before the comment is closed', async () => {
    const u = fileUri('src/Services/Finder2.php');
    const t = finder('    /**\n');
    srv.open(u, t);
    const r = await srv.req('textDocument/completion', u, pos(t, '/**', 3));
    assert.equal(r.items[0]?.textEdit.newText, wantDoc);
  });
  await test('PHPDoc: Add PHPDoc code action uses the same inference', async () => {
    const u = fileUri('src/Services/Finder3.php');
    const t = finder('');
    srv.open(u, t);
    const at = pos(t, 'find(', 1);
    const r = await srv.conn.sendRequest('textDocument/codeAction', { textDocument: { uri: u }, range: { start: at, end: at }, context: { diagnostics: [] } });
    const add = r.find((a) => a.title === 'Add PHPDoc');
    assert.equal(add.edit.changes[u][0].newText, '    /**\n     * find\n     *\n     * @param int $id\n     * @return User\n     * @throws \\InvalidArgumentException\n     */\n');
  });
  await test('namespace rename: prepare selects the namespace name', async () => {
    const r = await srv.req('textDocument/prepareRename', userUri, pos(user, 'App\\Models;', 5));
    assert.deepEqual(r, { start: pos(user, 'App\\Models;'), end: pos(user, 'App\\Models;', 10) });
  });
  await test('namespace rename: moves the folder and rewrites declarations, imports and PHPDoc', async () => {
    const docUri = fileUri('src/Services/Docs.php');
    const docText = "<?php\nnamespace App\\Services;\n\nclass Docs\n{\n    /** @var \\App\\Models\\User */\n    public $u;\n    public function f(): \\App\\Models\\Sub\\Tag { return new \\App\\Models\\Sub\\Tag(); }\n}\n";
    srv.open(docUri, docText);
    await new Promise((r) => setTimeout(r, 200));
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: userUri }, position: pos(user, 'App\\Models;', 5), newName: 'App\\Entities' });
    assert.deepEqual(r.documentChanges[0], { kind: 'rename', oldUri: fileUri('src/Models'), newUri: fileUri('src/Entities') });
    assert.equal(r.documentChanges.filter((c) => c.kind).length, 1);
    const edits = Object.fromEntries(r.documentChanges.filter((c) => c.textDocument).map((c) => [c.textDocument.uri, c.edits.map((e) => e.newText)]));
    assert.deepEqual(edits[fileUri('src/Entities/User.php')], ['App\\Entities']);
    assert.deepEqual(edits[fileUri('src/Entities/Sub/Tag.php')], ['App\\Entities\\Sub']);
    assert.deepEqual(edits[svcUri], ['App\\Entities\\User', 'App\\Entities\\Address']);
    assert.deepEqual(edits[docUri].sort(), ['\\App\\Entities\\Sub\\Tag', '\\App\\Entities\\Sub\\Tag', 'App\\Entities'].sort());
    assert.equal(edits[fileUri('src/Contracts/HasName.php')], undefined);
  });
  await test('namespace rename: into an existing folder moves files one by one', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: userUri }, position: pos(user, 'App\\Models;', 5), newName: 'App\\Services' });
    const ops = r.documentChanges.filter((c) => c.kind).map((c) => [path.relative(root, require('url').fileURLToPath(c.oldUri.replace('%3A', ':'))), path.relative(root, require('url').fileURLToPath(c.newUri.replace('%3A', ':')))]);
    assert.deepEqual(ops.sort(), [
      [path.join('src', 'Models', 'Address.php'), path.join('src', 'Services', 'Address.php')],
      [path.join('src', 'Models', 'Base.php'), path.join('src', 'Services', 'Base.php')],
      [path.join('src', 'Models', 'Sub', 'Tag.php'), path.join('src', 'Services', 'Sub', 'Tag.php')],
      [path.join('src', 'Models', 'User.php'), path.join('src', 'Services', 'User.php')],
    ]);
  });
  await test('namespace rename: rejects an invalid name', async () => {
    await assert.rejects(srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: userUri }, position: pos(user, 'App\\Models;', 5), newName: 'App\\9bad' }));
  });  await test('file rename: renaming User.php to Member.php renames the class and its references', async () => {
    assert.ok(srv.init.capabilities.workspace.fileOperations.willRename);
    const r = await srv.conn.sendRequest('workspace/willRenameFiles', { files: [{ oldUri: userUri, newUri: fileUri('src/Models/Member.php') }] });
    const edits = Object.fromEntries(Object.entries(r.changes).map(([u, e]) => [path.relative(root, require('url').fileURLToPath(u.replace('%3A', ':'))), e.map((x) => x.newText)]));
    assert.deepEqual(edits[path.join('src', 'Models', 'User.php')], ['Member']);
    assert.deepEqual(edits[path.join('src', 'Services', 'UserService.php')], ['Member', 'Member', 'Member']);
    const svcEdit = r.changes[svcUri].find((e) => e.range.start.line === pos(svc, 'use App\\Models\\User').line);
    assert.deepEqual(svcEdit.range, { start: pos(svc, 'User;'), end: pos(svc, 'User;', 4) });
  });
  await test('file rename: ignored when the file name does not match its class or the new name is not a valid class name', async () => {
    const none = (oldRel, newRel) => srv.conn.sendRequest('workspace/willRenameFiles', { files: [{ oldUri: fileUri(oldRel), newUri: fileUri(newRel) }] });
    assert.equal(await none('src/helpers.php', 'src/functions.php'), null);
    assert.equal(await none('src/Models/User.php', 'src/Models/my-user.php'), null);
    assert.equal(await none('src/Models/User.php', 'src/Models/User.txt'), null);
  });
  const applyMove = async (oldRel, newRel) => {
    const r = await srv.conn.sendRequest('workspace/willRenameFiles', { files: [{ oldUri: fileUri(oldRel), newUri: fileUri(newRel) }] });
    const out = {};
    for (const [u, edits] of Object.entries(r?.changes ?? {})) {
      const rel = path.relative(root, require('url').fileURLToPath(u.replace('%3A', ':'))).replace(/\\/g, '/');
      if (!fs.existsSync(path.join(root, rel))) continue; // unsaved scratch documents from earlier tests
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      const lines = text.split('\n');
      const off = (p) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
      const sorted = edits.map((e) => [off(e.range.start), off(e.range.end), e.newText]).sort((a, b) => b[0] - a[0]);
      for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i][1] <= sorted[i - 1][0], `overlapping edits in ${rel}`);
      out[rel] = sorted.reduce((t, [s, e, n]) => t.slice(0, s) + n + t.slice(e), text);
    }
    return out;
  };
  await test('file move: a folder with PHP files gives the class their namespace and references follow', async () => {
    const out = await applyMove('src/Models/User.php', 'src/Contracts/User.php');
    const moved = out['src/Models/User.php'];
    assert.match(moved, /namespace App\\Contracts;\n\nuse App\\Contracts\\HasName;\nuse App\\Models\\Base;\nuse App\\Models\\Address;\n/);
    assert.match(out['src/Services/UserService.php'], /use App\\Contracts\\User;/);
    assert.doesNotMatch(out['src/Services/UserService.php'], /App\\Models\\User/);
  });
  await test('file move: a new folder gets a namespace inferred from where the file came from', async () => {
    const out = await applyMove('src/Models/Address.php', 'src/Entities/Address.php');
    assert.match(out['src/Models/Address.php'], /^<\?php\nnamespace App\\Entities;\n/);
    assert.match(out['src/Models/User.php'], /use App\\Contracts\\HasName;\nuse App\\Entities\\Address;\n/);
    assert.match(out['src/Services/UserService.php'], /use App\\Entities\\Address as Unused;/);
  });
  await test('file move: composer.json psr-4 decides the namespace when present', async () => {
    const composer = path.join(root, 'composer.json');
    fs.writeFileSync(composer, JSON.stringify({ autoload: { 'psr-4': { 'Acme\\': 'src/' } } }));
    try {
      const out = await applyMove('src/Models/Address.php', 'src/Domain/Geo/Address.php');
      assert.match(out['src/Models/Address.php'], /namespace Acme\\Domain\\Geo;/);
    } finally {
      fs.unlinkSync(composer);
    }
  });
  await test('file move: moving and renaming together renames the class too', async () => {
    const out = await applyMove('src/Models/Address.php', 'src/Entities/Location.php');
    assert.match(out['src/Models/Address.php'], /namespace App\\Entities;\n\nclass Location\n/);
    assert.match(out['src/Models/User.php'], /use App\\Entities\\Location;/);
    assert.match(out['src/Models/User.php'], /private \?Location \$address/);
    assert.match(out['src/Services/UserService.php'], /use App\\Entities\\Location as Unused;/);
  });
  await test('file rename: skipped when the server itself renamed the file for a class rename', async () => {
    const r = await srv.conn.sendRequest('textDocument/rename', { textDocument: { uri: userUri }, position: pos(user, 'Address $address', 1), newName: 'Place' });
    const op = r.documentChanges.find((c) => c.kind === 'rename');
    assert.equal(await srv.conn.sendRequest('workspace/willRenameFiles', { files: [{ oldUri: op.oldUri, newUri: op.newUri }] }), null);
    const again = await srv.conn.sendRequest('workspace/willRenameFiles', { files: [{ oldUri: op.oldUri, newUri: op.newUri }] });
    assert.ok(again?.changes, 'a later rename by the user is handled again');
  });  srv.stop();

  let failed = 0;
  for (const [ok, name, err] of results) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(err?.message ?? err).split('\n').join('\n      ')}`}`);
    if (!ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
