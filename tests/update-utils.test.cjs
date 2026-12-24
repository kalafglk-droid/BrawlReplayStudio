'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseGitHubRepository, compareVersions, extractSha256, isTrustedGitHubReleaseUrl
} = require('../src/update-utils.cjs');

test('parses a GitHub repository shorthand or URL', () => {
  assert.deepEqual(parseGitHubRepository('octocat/BrawlReplayStudio'), { owner: 'octocat', repo: 'BrawlReplayStudio' });
  assert.deepEqual(parseGitHubRepository('https://github.com/octocat/BrawlReplayStudio/'), { owner: 'octocat', repo: 'BrawlReplayStudio' });
  assert.deepEqual(parseGitHubRepository('git@github.com:octocat/BrawlReplayStudio.git'), { owner: 'octocat', repo: 'BrawlReplayStudio' });
  assert.equal(parseGitHubRepository('https://evil.example/octocat/repo'), null);
  assert.equal(parseGitHubRepository('octocat/repo/extra'), null);
  assert.equal(parseGitHubRepository('../octocat/repo'), null);
});

test('compares update versions numerically', () => {
  assert.equal(compareVersions('0.6.0', '0.5.9'), 1);
  assert.equal(compareVersions('v1.2.0', '1.2'), 0);
  assert.equal(compareVersions('1.1.9', '1.2.0'), -1);
});

test('reads GitHub release digests and checksum manifests', () => {
  const hash = 'a'.repeat(64);
  assert.equal(extractSha256(`sha256:${hash}`), hash);
  assert.equal(extractSha256(`${hash}  BrawlReplayStudio-update.zip`), hash);
  assert.equal(extractSha256(`${hash} *BrawlReplayStudio-update.zip`), hash);
  assert.equal(extractSha256(`${hash}  other.zip`), null);
});

test('accepts only HTTPS release URLs from the configured repository', () => {
  assert.equal(isTrustedGitHubReleaseUrl('https://github.com/octocat/BrawlReplayStudio/releases/download/v1.0.0/file.zip', 'octocat', 'BrawlReplayStudio'), true);
  assert.equal(isTrustedGitHubReleaseUrl('https://evil.example/octocat/BrawlReplayStudio/releases/download/v1/file.zip', 'octocat', 'BrawlReplayStudio'), false);
  assert.equal(isTrustedGitHubReleaseUrl('http://github.com/octocat/BrawlReplayStudio/releases/download/v1/file.zip', 'octocat', 'BrawlReplayStudio'), false);
});
