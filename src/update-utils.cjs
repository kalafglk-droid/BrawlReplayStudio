'use strict';

function parseGitHubRepository(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value) return null;
  value = value.replace(/^git@github\.com:/i, '').replace(/\.git$/i, '');
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname.toLowerCase() !== 'github.com' || url.search || url.hash) return null;
      value = url.pathname.replace(/^\/+|\/+$/g, '');
    } catch { return null; }
  }
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  const valid = (part) => /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/.test(part) && !part.includes('..');
  if (!valid(owner) || !valid(repo)) return null;
  return { owner, repo };
}

function compareVersions(left, right) {
  const parse = (value) => String(value).replace(/^v/i, '').split(/[+-]/, 1)[0].split('.').map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left), b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length, 3); index += 1) {
    const av = a[index] || 0, bv = b[index] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

function extractSha256(source, assetName = 'BrawlReplayStudio-update.zip') {
  if (typeof source !== 'string' || !source) return null;
  const digest = source.match(/^sha256:([a-f0-9]{64})$/i);
  if (digest) return digest[1].toLowerCase();
  const escaped = String(assetName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`^([a-f0-9]{64})\\s+\\*?${escaped}$`, 'im'));
  return match ? match[1].toLowerCase() : null;
}

function isTrustedGitHubReleaseUrl(value, owner, repo) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com') return false;
    const expectedPrefix = `/${owner}/${repo}/releases/download/`;
    return url.pathname.startsWith(expectedPrefix) && url.pathname.length > expectedPrefix.length;
  } catch { return false; }
}

module.exports = { parseGitHubRepository, compareVersions, extractSha256, isTrustedGitHubReleaseUrl };
