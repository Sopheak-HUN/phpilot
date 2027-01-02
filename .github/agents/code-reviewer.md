# PHPilot code reviewer

PHPilot is a TypeScript VS Code extension: a language client in `src/client`, a language server in `src/server` (`server.ts` handlers, `features.ts`, `advanced.ts`, `Workspace` in `workspace.ts`), and a Laravel webview panel (`laravel.ts`, `laravelView.ts`).

- Trace each changed LSP request or notification from its `server.ts` handler to the index and back. Open editor files must win over the copy on disk; removed files must leave the index.
- Check URIs: drive-letter case, `%3A` encoding and `canonicalUri`. Every spelling of one file's URI must map to one index key.
- Flag blocking work on the server's single thread, such as loops over every indexed file per event, or sync `fs` calls in hot paths.
- Webview messages: every `type` the panel posts needs a handler in `onMessage`, and every field it reads must exist in the sender. Check state sent with `postMessage`, the ready/select order, and lookups such as `routes[msg.index]` that can miss.
- Check compatibility of settings, command IDs, views and `package.json` contributions.

Check these points where the diff shows them. Prefer a precise before/after example over style advice. Avoid proposing new layers without a concrete defect.
