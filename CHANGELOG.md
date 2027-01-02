# Changelog

## 0.1.4

- Deleting or checking out a large folder, such as `vendor`, no longer stalls completion and hover while PHPilot updates its index. Deletes in one batch now share a single pass over the index, and nested folders that appear together are read once.

## 0.1.3

- Files that other tools write, such as AI agents, git or a formatter, now update open files right away. An open file used to keep errors like "Undefined type" and old inlay hints until you edited it.
- Folders that are created, moved or deleted in one go, for example by `git checkout`, are now indexed or dropped with all their PHP files.

## 0.1.2

- Completion after `->` and `::` now lists the class's members first. VS Code's built-in PHP suggestions (`$_COOKIE`, `$_ENV` and other globals) used to sort above them, so PHPilot now turns `php.suggest.basic` off by default. Set it back to `true` to get them again.

## 0.1.1

No changes to the extension. The project now runs its tests on every pull request.

## 0.1.0

First release.

- PHP code intelligence: completion with auto-import, signature help, hover, go to definition, type definition, declaration and implementations, find all references, workspace and document symbols, highlights, diagnostics, formatting, folding, smart select, code lens, inlay hints, type hierarchy and document links.
- Refactoring: rename symbols; renaming a class renames its file and the other way round; moving a file updates its namespace and every `use`; renaming a namespace moves its folder.
- Code actions: import class, remove unused imports, add PHPDoc, implement missing methods. Typing `/**` writes a PHPDoc with inferred return type and `@throws`.
- PHPDoc types: `@var`, `@param`, `@return`, `callable(Type): Type`, `@mixin`, `@property` and `@method`.
- Laravel: a panel with routes, models, migrations and artisan commands, plus server, migrate, make and cache tools; completion and go to definition for route, view, config and env names; Eloquent columns from migrations, casts, accessors, relations, scopes and finders.
