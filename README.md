# PHPilot

Free, open source code intelligence for PHP and Laravel in VS Code. Every feature is included; there is no paid edition and no licence key.

## Getting started

1. Install PHPilot and open a folder with PHP files. It indexes the workspace, including `vendor/`, and is ready when the status bar spinner stops.
2. Turn off other PHP code intelligence, or you will get every suggestion twice: disable extensions such as Intelephense or PHP IntelliSense for the workspace, and set `"php.suggest.basic": false` to turn off VS Code's built-in PHP suggestions.
3. In a Laravel project, open the **Laravel** panel next to the terminal, or click **Laravel** in the status bar.

PHPilot needs no PHP installation for code intelligence. PHP is only used to run artisan in the Laravel panel.

## Features

| Editing and navigation | Refactoring and insight |
| --- | --- |
| Code completion, with auto-import of classes; right-click **Import Class** | Rename; renaming a class renames its file and renaming its file renames the class, moving a file to another folder updates its namespace (from composer.json PSR-4 or the folder's other files) and every `use`, and renaming a namespace (F2 on its `namespace` line) moves its folder |
| Signature help | Code folding, including heredocs and `#region` |
| Go to definition | Find all implementations |
| Find all references | Go to type definition |
| Document and workspace symbol search | Go to declaration |
| Diagnostics: syntax errors, undefined classes, unused imports | Smart select |
| Formatting | Code actions: import class, remove unused import, add PHPDoc, implement missing methods |
| | Type `/**` above a function, method or property for a PHPDoc with params, inferred return type and `@throws` |
| HTML completion and hover in PHP files | Code lens: references, implementations, trait usages, parent method and overrides |
| Hover | Type hierarchy |
| Highlight | Inlay hints: parameter names, inferred return types, closure parameter types |
| Type inference from `new`, parameters, return types, `@var`, `@param`, `@return`, `callable(Type): Type` and `foreach` over `Type[]` | Document links for `include` and `require` |
| | `@mixin`, `@property` and `@method` support |

## Laravel

When a workspace folder (or a folder inside it) has an `artisan` file and `laravel/framework`, PHPilot adds:

- A **Laravel** panel next to the terminal: routes, models, migrations with pending ones marked, and artisan commands, each searchable and clickable. Its toolbar has **Start Server**, **Migrate**, **Run Artisan Command**, **Make…** (opens the new file), **Route Search** and **Clear Caches**. The same actions are in the command palette under "Laravel".
- Completion and go to definition for route names in `route()`, view names in `view()` and `@include`/`@extends`, config keys in `config()`, and `.env` variables in `env()`, in PHP and Blade files.
- Eloquent model members: database columns read from your migrations (create, add, rename and drop, in order) and typed by `$casts`; accessors; relations as properties (`$user->posts` is `Collection|Post[]`); scopes as static methods; and finders such as `find`, `first` and `where()->first()` that return the model. Go to definition on a column opens its migration line.
- A status bar item with the Laravel version that opens the panel.

PHP deprecation warnings that artisan prints are ignored instead of breaking the panel. When `route:list` fails (for example when a service provider throws on boot), routes are read from `routes/` and `Modules/*/Routes/` instead, following `prefix`, `name`, `middleware` and resource routes.

## Settings

- `phpilot.laravel.artisanCommand`: how to run artisan (default `php artisan`), such as `./vendor/bin/sail artisan` or `docker compose exec -T app php artisan`. `phpilot.laravel.enable` turns Laravel support off.
- `phpilot.files.exclude`: glob patterns that are not indexed.
- `phpilot.files.maxSize`: larger files are skipped (default 1 MB).
- `phpilot.phpdoc.returnVoid` adds `@return void` to generated PHPDoc; `phpilot.phpdoc.useFullyQualifiedNames` writes `\App\Models\User` instead of `User`.
- `phpilot.format.enable` and `phpilot.diagnostics.enable` turn those features off.

## Limitations

- Type inference follows simple expressions and does not track array shapes, generics or conditional types.
- Member references are found by name and filtered by the receiver's type where it can be inferred, so dynamic calls can add extra results.
- The formatter re-indents and trims trailing whitespace. It leaves files with inline HTML and files with syntax errors alone.
- The bundled stubs in `stubs/builtin.php` cover the most common PHP functions and classes, not the whole standard library.
