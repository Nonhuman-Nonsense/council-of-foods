/**
 * Builds the production images on this machine and pushes them to Docker Hub.
 *
 *   npm run release                      all images
 *   npm run release -- logiqs forest     only these
 *   npm run release -- --no-push         build only, publish nothing
 *
 * The source comes from GitHub, not from this checkout: each image is always built from its
 * own branch, whatever is checked out here, and only code that has been pushed can ship.
 * Nothing is pushed unless every build succeeds.
 */

import { spawnSync } from 'node:child_process';

const PROTO = 'prototype/Dockerfile';

const IMAGES = {
  'foods': { repo: 'council-of-foods', branch: 'main', tag: 'latest' },
  'foods-proto': { repo: 'council-of-foods', branch: 'main', tag: 'proto', dockerfile: PROTO },
  'asilomar': { repo: 'council-of-foods', branch: 'asilomar', tag: 'asilomar' },
  'logiqs': { repo: 'council-of-foods', branch: 'logiqs', tag: 'logiqs' },
  'forest': { repo: 'council-of-forest', branch: 'main', tag: 'latest' },
  'forest-proto': { repo: 'council-of-forest', branch: 'main', tag: 'proto', dockerfile: PROTO },
};

function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

const gitUrl = (repo) => `https://github.com/Nonhuman-Nonsense/${repo}.git`;

/** The branch's commit on GitHub, so what gets built is known and can be printed. */
function latestCommit({ repo, branch }) {
  const { status, stdout } = spawnSync('git', ['ls-remote', gitUrl(repo), `refs/heads/${branch}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const commit = stdout?.split('\t')[0];
  if (status !== 0 || !commit) fail(`Could not find branch ${branch} of ${repo} on GitHub.`);
  return commit;
}

const docker = (...args) => spawnSync('docker', args, { stdio: 'inherit' }).status === 0;

const args = process.argv.slice(2);
const push = !args.includes('--no-push');
const names = args.filter((arg) => arg !== '--no-push');
const unknown = names.filter((name) => !Object.hasOwn(IMAGES, name));
if (unknown.length > 0) {
  fail(`Unknown: ${unknown.join(', ')}. Choose from: ${Object.keys(IMAGES).join(', ')}, --no-push`);
}

const images = (names.length > 0 ? names : Object.keys(IMAGES)).map((name) => {
  const image = IMAGES[name];
  return { ...image, ref: `nonhumannonsense/${image.repo}:${image.tag}`, commit: latestCommit(image) };
});

console.log(push ? 'Building and pushing:' : 'Building, not pushing:');
for (const { ref, branch, commit } of images) console.log(`  ${ref}  from ${branch} (${commit.slice(0, 8)})`);

for (const { ref, repo, commit, dockerfile = 'Dockerfile' } of images) {
  console.log(`\nBuilding ${ref}`);
  // --pull picks up security updates to the Node base image.
  if (!docker('build', `${gitUrl(repo)}#${commit}`, '-f', dockerfile, '-t', ref, '--pull', '--platform', 'linux/amd64')) {
    fail(`Building ${ref} failed. Nothing was pushed.`);
  }
}

if (push) {
  for (const { ref } of images) {
    console.log(`\nPushing ${ref}`);
    if (!docker('push', ref)) fail(`Pushing ${ref} failed; it and any after it were not published. Run the release again.`);
  }
}

console.log(push ? '\nReleased to Docker Hub.' : '\nBuilt. Nothing was pushed.');
