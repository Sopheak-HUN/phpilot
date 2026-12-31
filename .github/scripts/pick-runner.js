// Picks the machines the test jobs run on: GitHub-hosted runners, or Blacksmith runners once the account's
// included GitHub Actions minutes are nearly used up. Writes `provider`, `linux` and `windows` to $GITHUB_OUTPUT.
//
// Inputs (environment):
//   CI_RUNNER            "github" or "blacksmith" forces a provider (repository variable).
//   REPO_PRIVATE         "true" for a private repository. Public repositories use GitHub: their minutes are free.
//   OWNER, OWNER_TYPE    The repository owner and "User" or "Organization".
//   GH_TOKEN             A token that can read the owner's billing usage (the BILLING_TOKEN secret).
//   MINUTES_LIMIT        Private-repository minutes this month after which Blacksmith is used (default 1800,
//                        90% of the 2,000 included in GitHub Free).
const { execFileSync } = require('child_process');
const fs = require('fs');

const RUNNERS = {
  github: { linux: 'ubuntu-latest', windows: 'windows-latest' },
  blacksmith: { linux: 'blacksmith-2vcpu-ubuntu-2604', windows: 'blacksmith-2vcpu-windows-2025' },
};

const gh = (path) => JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

function decide(env) {
  const forced = (env.CI_RUNNER || '').trim().toLowerCase();
  if (forced) {
    if (!RUNNERS[forced]) throw new Error(`CI_RUNNER must be "github" or "blacksmith", not "${env.CI_RUNNER}".`);
    return { provider: forced, reason: `the CI_RUNNER variable is "${forced}"` };
  }
  if (env.REPO_PRIVATE !== 'true') return { provider: 'github', reason: 'the repository is public, so GitHub-hosted minutes are free' };
  if (!env.GH_TOKEN) return { provider: 'github', reason: 'there is no BILLING_TOKEN secret to check usage with' };

  const org = env.OWNER_TYPE === 'Organization';
  const now = new Date();
  const base = org ? `/organizations/${env.OWNER}` : `/users/${env.OWNER}`;
  const usage = gh(`${base}/settings/billing/usage?year=${now.getUTCFullYear()}&month=${now.getUTCMonth() + 1}`).flatMap((p) => p.usageItems ?? []);
  const repos = gh(org ? `/orgs/${env.OWNER}/repos?type=private&per_page=100` : '/user/repos?visibility=private&affiliation=owner&per_page=100').flat();
  const priv = new Set(repos.map((r) => r.name.toLowerCase()));
  const minutes = usage
    .filter((i) => i.product === 'actions' && i.unitType === 'Minutes' && priv.has(String(i.repositoryName).toLowerCase()))
    .reduce((n, i) => n + i.quantity, 0);
  const paid = usage.filter((i) => i.product === 'actions' && i.unitType === 'Minutes').reduce((n, i) => n + i.netAmount, 0);
  const limit = Number(env.MINUTES_LIMIT) || 1800;
  const used = `${Math.round(minutes)} of ${limit} private-repository minutes used this month`;
  if (paid > 0) return { provider: 'blacksmith', reason: `GitHub is charging for Actions minutes ($${paid.toFixed(2)}); ${used}` };
  if (minutes >= limit) return { provider: 'blacksmith', reason: used };
  return { provider: 'github', reason: used };
}

let result;
try {
  result = decide(process.env);
} catch (e) {
  // A failed usage check must not block CI: GitHub's runners are the safe default.
  if (/CI_RUNNER must be/.test(e.message)) throw e;
  result = { provider: 'github', reason: `usage could not be checked (${e.message.split('\n')[0]})` };
}
const r = RUNNERS[result.provider];
console.log(`Using ${result.provider} runners (${r.linux}, ${r.windows}): ${result.reason}.`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `provider=${result.provider}\nlinux=${r.linux}\nwindows=${r.windows}\n`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**Runners:** ${result.provider} (${r.linux}, ${r.windows}), because ${result.reason}.\n`);
