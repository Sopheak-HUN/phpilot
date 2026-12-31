// End-to-end test of Eloquent model members: starts the language server over stdio against a small Laravel-shaped
// project it writes to a temp folder. Run with `npm test`.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const rpc = require('vscode-jsonrpc/node');
const { pathToUri } = require('../out/server/uri');

const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'phpilot-eloquent-'));
const FILES = {
  // vendor/ holds Model (as in a real app); Illuminate\Foundation\Auth\User is left out to cover a missing vendor class.
  'vendor/laravel/framework/src/Illuminate/Database/Eloquent/Model.php': `<?php
namespace Illuminate\\Database\\Eloquent;

abstract class Model
{
    public static function all($columns = ['*']) {}
    public function getAttribute($key) {}
}
`,
  'database/migrations/2014_10_12_000000_create_users_table.php': `<?php
use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('email')->unique();
            $table->timestamp('email_verified_at')->nullable();
            $table->boolean('is_admin')->default(false);
            $table->string('legacy');
            $table->rememberToken();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('users');
    }
};
`,
  'database/migrations/2024_01_01_000000_update_users_table.php': `<?php
use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

class UpdateUsersTable extends Migration
{
    public function up()
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropColumn('legacy');
            $table->renameColumn('name', 'full_name');
            $table->json('settings')->nullable();
        });
    }

    public function down()
    {
        Schema::table('users', function (Blueprint $table) {
            $table->string('legacy');
        });
    }
}
`,
  'database/migrations/2024_02_01_000000_create_blog_posts_table.php': `<?php
use App\\Models\\User;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Illuminate\\Database\\Migrations\\Migration {
    public function up(): void
    {
        Schema::create('blog_posts', function (Blueprint $table) {
            $table->id();
            $table->foreignIdFor(User::class);
            $table->string('title');
            $table->text('body')->nullable();
            $table->softDeletes();
            $table->timestamps();
        });
    }
};
`,
  'app/Models/User.php': `<?php
namespace App\\Models;

use Illuminate\\Database\\Eloquent\\Relations\\HasMany;
use Illuminate\\Foundation\\Auth\\User as Authenticatable;

class User extends Authenticatable
{
    protected $casts = [
        'email_verified_at' => 'datetime',
        'is_admin' => 'boolean',
        'settings' => 'array',
    ];

    public function posts(): HasMany
    {
        return $this->hasMany(BlogPost::class);
    }

    public function getDisplayNameAttribute(): string
    {
        return $this->full_name;
    }

    public function scopeAdmins($query, bool $active = true)
    {
        return $query->where('is_admin', $active);
    }
}
`,
  'app/Models/BlogPost.php': `<?php
namespace App\\Models;

use Illuminate\\Database\\Eloquent\\Model;

class BlogPost extends Model
{
    public function author()
    {
        return $this->belongsTo(User::class, 'user_id');
    }
}
`,
  'app/Models/Tag.php': `<?php
namespace App\\Models;

use Illuminate\\Database\\Eloquent\\Model;

/**
 * @property string $label The text shown
 * @property-read int $uses
 * @method static Tag popular(int $limit = 5)
 */
class Tag extends Model
{
    protected $table = 'labels';
    protected $fillable = ['label', 'color'];
}
`,
  'app/Plain.php': `<?php
namespace App;

class Plain
{
}
`,
};
for (const [rel, text] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const fileUri = (rel) => pathToUri(path.join(root, rel));

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push([true, name]);
  } catch (e) {
    results.push([false, name, e]);
  }
}

(async () => {
  const proc = spawn(process.execPath, [process.env.PHPILOT_SERVER || path.join(__dirname, '..', 'out', 'server', 'server.js'), '--stdio']);
  proc.stderr.on('data', (d) => process.stderr.write(d));
  const conn = rpc.createMessageConnection(new rpc.StreamMessageReader(proc.stdout), new rpc.StreamMessageWriter(proc.stdin));
  const indexed = new Promise((resolve) => conn.onNotification('phpilot/indexed', resolve));
  for (const m of ['window/workDoneProgress/create', 'workspace/configuration', 'client/registerCapability', 'workspace/inlayHint/refresh']) conn.onRequest(m, () => (m === 'workspace/configuration' ? [{}] : null));
  conn.onNotification(() => undefined);
  conn.listen();
  await conn.sendRequest('initialize', { processId: process.pid, rootUri: pathToUri(root), workspaceFolders: [{ uri: pathToUri(root), name: 'p' }], capabilities: {} });
  conn.sendNotification('initialized', {});
  await indexed;

  // A scratch controller whose method body is `body`; `|` marks the cursor.
  let n = 0;
  const at = (body) => {
    const text = `<?php\nnamespace App\\Http\\Controllers;\n\nuse App\\Models\\User;\nuse App\\Models\\BlogPost;\nuse App\\Models\\Tag;\n\nclass Probe${++n}\n{\n    public function go(Tag $tag)\n    {\n${body.replace('|', '')}\n    }\n}\n`;
    const uri = fileUri(`app/Http/Controllers/Probe${n}.php`);
    conn.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'php', version: 1, text } });
    const i = text.indexOf(body.split('|')[0]) + body.indexOf('|');
    const lines = text.slice(0, i).split('\n');
    return { uri, position: { line: lines.length - 1, character: lines[lines.length - 1].length } };
  };
  const complete = async (body) => {
    const c = at(body);
    const r = await conn.sendRequest('textDocument/completion', { textDocument: { uri: c.uri }, position: c.position });
    return (Array.isArray(r) ? r : r.items).map((i) => i.label);
  };
  const hover = async (body) => {
    const c = at(body);
    const r = await conn.sendRequest('textDocument/hover', { textDocument: { uri: c.uri }, position: c.position });
    return r?.contents?.value ?? '';
  };
  const has = (list, want, not = []) => {
    for (const w of want) assert.ok(list.includes(w), `missing ${w} in ${list.join(', ')}`);
    for (const w of not) assert.ok(!list.includes(w), `unexpected ${w}`);
  };

  await test('columns: every migration applies in order (create, rename, drop, add) and relations, accessors are properties', async () => {
    const l = await complete('$u = User::find(1);\n$u->|');
    has(l, ['id', 'full_name', 'email', 'email_verified_at', 'is_admin', 'settings', 'remember_token', 'created_at', 'updated_at', 'posts', 'display_name'], ['legacy', 'name']);
  });
  await test('types: $casts beat column types, nullable columns allow null, relations are collections', async () => {
    assert.match(await hover('$u = User::find(1);\n$u->email_verified|_at;'), /Carbon\|null/);
    assert.match(await hover('$u = User::find(1);\n$u->is_ad|min;'), /bool/);
    assert.match(await hover('$u = User::find(1);\n$u->sett|ings;'), /array\|null/);
    assert.match(await hover('$u = User::find(1);\n$u->pos|ts;'), /Collection\|BlogPost\[\]/);
    assert.match(await hover('$u = User::find(1);\n$u->ema|il;'), /users\.email[\s\S]*2014_10_12_000000_create_users_table/);
  });
  await test('relations: foreach over a hasMany, then belongsTo back to the model', async () => {
    has(await complete('foreach (User::findOrFail(1)->posts as $p) {\n    $p->|\n}'), ['id', 'user_id', 'title', 'body', 'deleted_at', 'author']);
    has(await complete('$p = BlogPost::first();\n$p->author->|'), ['full_name', 'email']);
  });
  await test('statics: scopes drop their $query parameter; finders and where()->first() give back the model', async () => {
    has(await complete('User::|'), ['admins', 'find', 'where', 'create']);
    has(await complete('BlogPost::|'), ['all', 'find'], ['admins']);
    has(await complete("User::where('email', 'a')->first()->|"), ['email', 'posts']);
    const c = at('User::admins(|);');
    const sig = await conn.sendRequest('textDocument/signatureHelp', { textDocument: { uri: c.uri }, position: c.position });
    assert.match(sig.signatures[0].label, /admins\(bool \$active = true\)/);
  });
  await test('PHPDoc @property and @method, and $fillable without a migration', async () => {
    has(await complete('$tag->|'), ['label', 'uses', 'color']);
    has(await complete('Tag::|'), ['popular']);
    assert.match(await hover('$tag->lab|el;'), /The text shown/);
  });
  await test('go to definition: a column opens its migration line, a relation its method', async () => {
    const def = async (body) => {
      const c = at(body);
      const r = await conn.sendRequest('textDocument/definition', { textDocument: { uri: c.uri }, position: c.position });
      const l = Array.isArray(r) ? r[0] : r;
      return `${decodeURIComponent(l.uri).split('/').pop()}:${l.range.start.line + 1}`;
    };
    assert.equal(await def('$u = User::find(1);\n$u->ema|il;'), '2014_10_12_000000_create_users_table.php:12');
    assert.equal(await def('$u = User::find(1);\n$u->full_na|me;'), '2024_01_01_000000_update_users_table.php:12');
    assert.equal(await def('$u = User::find(1);\n$u->pos|ts;'), 'User.php:15');
  });
  await test('rename: a column is refused instead of editing the migration', async () => {
    const c = at('$u = User::find(1);\n$u->ema|il;');
    await assert.rejects(conn.sendRequest('textDocument/rename', { textDocument: { uri: c.uri }, position: c.position, newName: 'mail' }), /added by Laravel/);
  });
  await test('editing a migration updates the columns', async () => {
    const rel = 'database/migrations/2024_02_01_000000_create_blog_posts_table.php';
    const text = FILES[rel].replace("$table->string('title');", "$table->string('title');\n            $table->string('slug');");
    conn.sendNotification('textDocument/didOpen', { textDocument: { uri: fileUri(rel), languageId: 'php', version: 2, text } });
    has(await complete('$p = BlogPost::first();\n$p->|'), ['slug', 'title']);
  });
  await test('classes that are not models get nothing extra', async () => {
    has(await complete('$x = new \\App\\Plain();\n$x->|'), [], ['id', 'find']);
    has(await complete('\\App\\Plain::|'), [], ['find', 'where']);
  });

  proc.kill();
  let failed = 0;
  for (const [ok, name, err] of results) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(err?.message ?? err).split('\n').join('\n      ')}`}`);
    if (!ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
