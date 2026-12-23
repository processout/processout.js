/* eslint-disable */

// Files whose changes alter what ships in dist/processout.js or dist/modal.js.
// PRs that only touch tooling, tests, docs or CI don't need a version bump.
const SHIPPED_PATHS = [
  /^src\//,
  /^scripts\/append-script-metadata\.js$/,
  /^yarn\.lock$/, // e.g. a typescript or uglify-js bump can change the output
];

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

  const shippedChanges = files.filter(file => SHIPPED_PATHS.some(re => re.test(file.filename)));
  if (shippedChanges.length === 0) {
    core.info('No shipped code changed in this Pull Request, so no version bump is needed.');
    return;
  }
  core.info(`Shipped code changed: ${shippedChanges.map(file => file.filename).join(', ')}`);

  const packageJsonDiff = files.find(file => file.filename === 'package.json');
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
