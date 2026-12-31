// Tests for the Laravel parsers in out/client/laravelData.js. Run with `node test/laravel.js` after compiling.
const assert = require('assert');
const d = require('../out/client/laravelData.js');

const results = [];
const test = (name, fn) => {
  try {
    fn();
    results.push([true, name]);
  } catch (e) {
    results.push([false, name, e]);
  }
};

test('artisan output: PHP deprecations are split off and JSON after them still parses', () => {
  const raw = 'PHP Deprecated:  Logger::__construct(): Implicitly marking parameter $dispatcher as nullable is deprecated in /x.php on line 43\r\n' +
    'Deprecated: same thing again\r\n{"application":{"version":"8.83.29"},"commands":[]}';
  const { output, warnings } = d.splitWarnings(raw);
  assert.equal(warnings.length, 2);
  assert.equal(d.parseJsonOutput(output).application.version, '8.83.29');
});

test('artisan failure: summary is the exception and its location, without the code excerpt', () => {
  const out = d.splitWarnings('\r\n   InvalidArgumentException \r\n\r\n  Bot [] not configured.\r\n\r\n  at vendor/x/BotsManager.php:66\r\n     62▕ \r\n').output;
  assert.equal(d.errorSummary(out), 'InvalidArgumentException: Bot [] not configured. (vendor/x/BotsManager.php:66)');
});

test('migrate:status: Laravel 8 table and Laravel 9+ list', () => {
  const v8 = '| Ran? | Migration | Batch |\n| Yes  | 2014_10_12_000000_create_users_table | 1     |\n| No   | 2020_01_01_000000_create_posts_table |       |';
  assert.deepEqual(d.parseMigrateStatus(v8), [
    { name: '2014_10_12_000000_create_users_table', ran: true, batch: '1' },
    { name: '2020_01_01_000000_create_posts_table', ran: false, batch: undefined },
  ]);
  const v11 = '  Migration name .... Batch / Status\n  0001_01_01_000000_create_users_table .......... [2] Ran\n  2024_05_01_000000_add_x ................... Pending';
  assert.deepEqual(d.parseMigrateStatus(v11), [
    { name: '0001_01_01_000000_create_users_table', ran: true, batch: '2' },
    { name: '2024_05_01_000000_add_x', ran: false, batch: undefined },
  ]);
});

const ROUTES = `<?php
use App\\Http\\Controllers\\PostController;
use App\\Http\\Controllers\\Admin\\UserController as Users;
use Illuminate\\Support\\Facades\\Route;

// Route::get('/commented', [PostController::class, 'nope']);
Route::get('/', function () { return view('welcome'); })->name('home');
Route::middleware('auth:api')->post('/me', 'ProfileController@show');

Route::prefix('admin')->name('admin.')->middleware(['auth', 'admin'])->group(function () {
    Route::get('/users/{id}', [Users::class, 'show'])->name('users.show');
    Route::group(['prefix' => 'shop', 'as' => 'shop.'], function () {
        Route::apiResource('orders', \\App\\Http\\Controllers\\OrderController::class)->except(['destroy']);
    });
});
Route::match(['get', 'post'], '/search', PostController::class);
Route::resource('photos', PostController::class)->only(['index', 'edit']);
`;

test('route files: groups, names, middleware, resources and imports', () => {
  const routes = d.parseRouteFile(ROUTES, 'api').map((r) => [r.method, r.uri, r.name, r.action, r.middleware.join(','), r.line + 1]);
  assert.deepEqual(routes, [
    ['GET|HEAD', 'api', 'home', 'Closure', '', 7],
    ['POST', 'api/me', '', 'ProfileController@show', 'auth:api', 8],
    ['GET|HEAD', 'api/admin/users/{id}', 'admin.users.show', 'App\\Http\\Controllers\\Admin\\UserController@show', 'auth,admin', 11],
    ['GET|HEAD', 'api/admin/shop/orders', 'admin.shop.orders.index', 'App\\Http\\Controllers\\OrderController@index', 'auth,admin', 13],
    ['POST', 'api/admin/shop/orders', 'admin.shop.orders.store', 'App\\Http\\Controllers\\OrderController@store', 'auth,admin', 13],
    ['GET|HEAD', 'api/admin/shop/orders/{order}', 'admin.shop.orders.show', 'App\\Http\\Controllers\\OrderController@show', 'auth,admin', 13],
    ['PUT|PATCH', 'api/admin/shop/orders/{order}', 'admin.shop.orders.update', 'App\\Http\\Controllers\\OrderController@update', 'auth,admin', 13],
    ['GET|POST', 'api/search', '', 'App\\Http\\Controllers\\PostController', '', 16],
    ['GET|HEAD', 'api/photos', 'photos.index', 'App\\Http\\Controllers\\PostController@index', '', 17],
    ['GET|HEAD', 'api/photos/{photo}/edit', 'photos.edit', 'App\\Http\\Controllers\\PostController@edit', '', 17],
  ]);
});

test('config files: nested keys with their lines; list items and call arguments are not keys', () => {
  const src = `<?php
return [
    'name' => env('APP_NAME', 'Laravel'), // 'fake' => 1
    'providers' => ['A', 'B'],
    'connections' => array(
        'mysql' => [
            'host' => env('DB_HOST', '127.0.0.1'),
        ],
    ),
    'fn' => fn () => ['inner' => 1],
];`;
  assert.deepEqual(d.configKeys(src, 'app'), [
    { key: 'app.name', line: 2 },
    { key: 'app.providers', line: 3 },
    { key: 'app.connections', line: 4 },
    { key: 'app.connections.mysql', line: 5 },
    { key: 'app.connections.mysql.host', line: 6 },
    { key: 'app.fn', line: 9 },
  ]);
});

let failed = 0;
for (const [ok, name, err] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${String(err?.message ?? err).split('\n').join('\n      ')}`}`);
  if (!ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
