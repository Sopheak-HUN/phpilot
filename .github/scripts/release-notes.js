// Prints the release notes for tag `v<version>` (argument 1): the matching `## <version>` section of CHANGELOG.md,
// followed by install instructions. Fails when the tag and package.json disagree or the section is missing, so a
// release never goes out with the wrong version or without notes.
const fs = require('fs');
const path = require('path');

const tag = process.argv[2] ?? '';
// The project to release is the current directory, which need not be the checkout this script came from.
const root = process.cwd();
const version = tag.replace(/^v/, '');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
if (version !== pkg) {
  console.error(`Tag ${tag} does not match package.json version ${pkg}. Bump the version first, or tag v${pkg}.`);
  process.exit(1);
}

const lines = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split(/\r?\n/);
const start = lines.findIndex((l) => l.trim() === `## ${version}`);
if (start < 0) {
  console.error(`CHANGELOG.md has no "## ${version}" section.`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
if (end < 0) end = lines.length;
const body = lines.slice(start + 1, end).join('\n').trim();

console.log(`${body}

**Install:** search for PHPilot in the VS Code Extensions view, or download \`phpilot-${version}.vsix\` below and run **Extensions: Install from VSIX...**.`);
