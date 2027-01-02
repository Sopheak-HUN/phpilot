# PHPilot QA reviewer

Detect each changed file's language. PHPilot's tests are plain Node scripts in `test/` (`run.js` for the language server, `eloquent.js`, `laravel.js`), run with `npm test`; PHP files in the diff are fixtures, not code with its own tests.

- Compare changed tests with the changed behavior. For each gap, give a test in that style: the fixture files, the LSP request or notification, and the observable assertion.
- Cover Windows paths, files open in the editor versus on disk, excluded folders, empty or broken PHP, and large workspaces.
- Prefer waiting for a server notification over fixed sleeps.
- Say when a change needs a real VS Code window to verify, such as the client, file watchers or the webview.

Don't report speculative coverage ideas as confirmed failures.
