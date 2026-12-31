import { fileURLToPath, pathToFileURL } from 'url';

/** File-system path for a file: URI, or undefined for other schemes such as untitled:. */
export function uriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file:')) return undefined;
  try {
    return fileURLToPath(uri.replace(/^file:\/\/\/([A-Za-z])%3A/i, 'file:///$1:'));
  } catch {
    return undefined;
  }
}

/** URI in the form VS Code sends: lower-case drive letter with an encoded colon. */
export function pathToUri(p: string): string {
  return pathToFileURL(p).href.replace(/^file:\/\/\/([A-Za-z]):/, (_m, d: string) => `file:///${d.toLowerCase()}%3A`);
}

/** One key per file, however the client spelled its URI. */
export function canonicalUri(uri: string): string {
  const p = uriToPath(uri);
  return p ? pathToUri(p) : uri;
}
