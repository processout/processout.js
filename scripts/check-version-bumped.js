/* eslint-disable */

// Files whose changes alter what ships in dist/processout.js or dist/modal.js.
// PRs that only touch tooling, tests, docs or CI don't need a version bump.
const SHIPPED_PATHS = [
  /^src\//,
  /^scripts\/append-script-metadata\.js$/,
  /^yarn\.lock$/, // e.g. a typescript or uglify-js bump can change the output
];

// The package.json script that produces the shipped bundle. It and every script
// it calls (directly or through other scripts) count as shipped code.
const SHIPPED_BUILD_SCRIPT = 'build';

const isShippedPath = path => SHIPPED_PATHS.some(re => re.test(path));

// A rename reports the new path in `filename` and the old one in `previous_filename`:
// moving a file out of src/ still changes the bundle.
const isShippedFile = file => isShippedPath(file.filename) || (file.previous_filename && isShippedPath(file.previous_filename));

async function readPackageScripts(github, context, ref) {
  const {data} = await github.rest.repos.getContent({
    owner: context.repo.owner,
    repo: context.repo.repo,
    path: 'package.json',
    ref,
  });
  return JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')).scripts || {};
}

// Names of `scripts` reachable from `name` through `yarn <script>` / `npm run <script>`.
function collectBuildScripts(scripts, name, seen = new Set()) {
  if (seen.has(name) || !(name in scripts)) return seen;
  seen.add(name);
  for (const match of scripts[name].matchAll(/\b(?:yarn(?: run)?|npm run)\s+([\w:.-]+)/g)) {
    collectBuildScripts(scripts, match[1], seen);
  }
  return seen;
}

async function changedBuildScripts(github, context) {
  const pr = context.payload.pull_request;
  const [base, head] = await Promise.all([
    readPackageScripts(github, context, pr.base.sha),
    readPackageScripts(github, context, pr.head.sha),
  ]);
  const names = new Set([...collectBuildScripts(base, SHIPPED_BUILD_SCRIPT), ...collectBuildScripts(head, SHIPPED_BUILD_SCRIPT)]);
  return [...names].filter(name => base[name] !== head[name]);
}

module.exports = async ({core, github, context}) => {
  if (context.eventName !== 'pull_request') {
    core.info('This action is only applicable for pull_request event.');
    return;
  }

  const files = await github.paginate(github.rest.pulls.listFiles, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    pull_number: context.payload.pull_request.number,
    per_page: 100,
  });

  const shippedChanges = files.filter(isShippedFile).map(file => file.filename);
  const packageJsonDiff = files.find(file => file.filename === 'package.json');
  if (packageJsonDiff) {
    const scripts = await changedBuildScripts(github, context);
    shippedChanges.push(...scripts.map(name => `package.json scripts.${name}`));
  }

  if (shippedChanges.length === 0) {
    core.info('No shipped code changed in this Pull Request, so no version bump is needed.');
    return;
  }
  core.info(`Shipped code changed: ${shippedChanges.join(', ')}`);

  if (!packageJsonDiff || !packageJsonDiff.patch) {
    core.setFailed('Shipped code changed but package.json was not modified. Bump the version using `yarn bump-version` command.');
    return;
  }

  const versionChangeRegex = /^[-+]\s*"version":\s*"(.+)"/;
  const lines = packageJsonDiff.patch.split('\n');
  const oldVersionMatch = lines.map(line => line.startsWith('-') && versionChangeRegex.exec(line)).find(Boolean);
  const newVersionMatch = lines.map(line => line.startsWith('+') && versionChangeRegex.exec(line)).find(Boolean);

  if (!oldVersionMatch || !newVersionMatch || oldVersionMatch[1] === newVersionMatch[1]) {
    core.setFailed('Shipped code changed but the version in package.json has not been modified. Bump the version using `yarn bump-version` command.');
    return;
  }

  core.info(`Version check passed (${oldVersionMatch[1]} -> ${newVersionMatch[1]}).`);
}
