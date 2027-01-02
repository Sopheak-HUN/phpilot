// VS Code side: starts the language server and forwards HTML regions to VS Code's HTML support.
import * as path from 'path';
import * as vscode from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { activateLaravel } from './laravel';

const EMBEDDED = 'phpilot-embedded';
let client: LanguageClient | undefined;
const htmlDocs = new Map<string, string>();
const htmlChanged = new vscode.EventEmitter<vscode.Uri>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(
    htmlChanged,
    vscode.workspace.registerTextDocumentContentProvider(EMBEDDED, {
      onDidChange: htmlChanged.event,
      provideTextDocumentContent: (uri) => htmlDocs.get(uri.path.slice(1).replace(/\.html$/, '')) ?? '',
    }),
    vscode.commands.registerCommand('phpilot.importClass', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const actions = (await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', editor.document.uri, editor.selection)) ?? [];
      const imports = actions.filter((a) => a.title.startsWith('Import ') && a.edit);
      if (!imports.length) {
        vscode.window.showInformationMessage('PHPilot: no class to import at the cursor.');
        return;
      }
      const pick = imports.length === 1 ? imports[0] : (await vscode.window.showQuickPick(imports.map((a) => ({ label: a.title, action: a })), { placeHolder: 'Which class?' }))?.action;
      if (pick?.edit) await vscode.workspace.applyEdit(pick.edit);
    }),
    vscode.commands.registerCommand('phpilot.indexWorkspace', async () => {
      const r = await client?.sendRequest<{ files: number }>('phpilot/reindex');
      if (r) vscode.window.showInformationMessage(`PHPilot indexed ${r.files} files.`);
    }),
    vscode.commands.registerCommand('phpilot.showReferences', (uri: string, position: { line: number; character: number }, locations: any[]) => {
      if (!client) return;
      const c = client.protocol2CodeConverter;
      return vscode.commands.executeCommand('editor.action.showReferences', c.asUri(uri), c.asPosition(position), locations.map((l) => c.asLocation(l)));
    }),
  );
  // Opening a virtual HTML document starts VS Code's HTML support now, so the first forwarded request is not empty.
  void vscode.workspace.openTextDocument(vscode.Uri.parse(`${EMBEDDED}://html/warmup.html`));
  activateLaravel(context);
  await start();
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}

async function start(): Promise<void> {
  // Next to this file's folder: out/server when compiled for tests, dist/server when bundled for the package.
  const module = path.join(__dirname, '..', 'server', 'server.js');
  const serverOptions: ServerOptions = {
    run: { module, transport: TransportKind.ipc },
    debug: { module, transport: TransportKind.ipc, options: { execArgv: ['--nolazy', '--inspect=6009'] } },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'php' },
      { scheme: 'untitled', language: 'php' },
    ],
    synchronize: {
      configurationSection: 'phpilot',
      // The second watcher reports folders that are created or deleted as a whole, whose files get no events.
      fileEvents: [vscode.workspace.createFileSystemWatcher('**/*.php'), vscode.workspace.createFileSystemWatcher('**/*', false, true, false)],
    },
    middleware: {
      provideCompletionItem: async (document, position, ctx, token, next) => {
        const html = htmlUri(document, position);
        if (!html) return next(document, position, ctx, token);
        return vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', html, position, ctx.triggerCharacter);
      },
      provideHover: async (document, position, token, next) => {
        const html = htmlUri(document, position);
        if (!html) return next(document, position, token);
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', html, position);
        return hovers?.[0];
      },
    },
  };
  client = new LanguageClient('phpilot', 'PHPilot', serverOptions, clientOptions);
  await client.start();
}

/**
 * When the position is in HTML outside <?php ?> tags, returns a virtual .html document with the PHP blanked out,
 * so VS Code's own HTML, CSS and JavaScript support can answer.
 */
function htmlUri(document: vscode.TextDocument, position: vscode.Position): vscode.Uri | undefined {
  const text = document.getText();
  const offset = document.offsetAt(position);
  let html = '';
  let inPhp = false;
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('<?', i);
    if (open < 0) {
      html += text.slice(i);
      break;
    }
    html += text.slice(i, open);
    const close = text.indexOf('?>', open + 2);
    const stop = close < 0 ? text.length : close + 2;
    html += text.slice(open, stop).replace(/[^\r\n]/g, ' ');
    if (offset > open && (offset < stop || close < 0)) inPhp = true;
    i = stop;
  }
  if (inPhp) return undefined;
  const key = Buffer.from(document.uri.toString()).toString('base64url');
  const uri = vscode.Uri.parse(`${EMBEDDED}://html/${key}.html`);
  if (htmlDocs.get(key) !== html) {
    htmlDocs.set(key, html);
    htmlChanged.fire(uri);
  }
  return uri;
}
