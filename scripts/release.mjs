#!/usr/bin/env node
/**
 * Bump the plugin version everywhere, commit, and tag.
 *
 * Usage: npm run release -- <patch|minor|major|x.y.z>
 *
 * Updates package.json, package-lock.json, manifest.json and versions.json,
 * commits them as "<version>" and creates the tag "<version>" (no "v" prefix,
 * as Obsidian requires). It does not push; it prints the command to do so.
 *
 * Unlike plain `npm version`, this works even when npm lifecycle scripts are
 * disabled (`ignore-scripts=true`), which would otherwise skip the manifest.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const bump = process.argv[2];
if (!bump) {
	console.error("Usage: npm run release -- <patch|minor|major|x.y.z>");
	process.exit(2);
}

const run = (cmd, args, opts = {}) =>
	execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts }).trim();

if (run("git", ["status", "--porcelain"]) !== "") {
	console.error("Working tree is not clean. Commit or stash your changes first.");
	process.exit(1);
}

// Let npm compute and write the new version (package.json + lockfile) only.
run("npm", ["version", bump, "--no-git-tag-version", "--ignore-scripts"]);
const version = JSON.parse(readFileSync("package.json", "utf8")).version;

run("node", ["version-bump.mjs"], { env: { ...process.env, npm_package_version: version } });
run("node", ["scripts/check-versions.mjs"]);

const message = `${version}

Co-authored-by: Kian Paimani <5588131+kianenigma@users.noreply.github.com>
`;

run("git", ["add", "package.json", "package-lock.json", "manifest.json", "versions.json"]);
run("git", ["commit", "-m", message]);
run("git", ["tag", "-a", version, "-m", version]);

const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
console.log(`\n✓ Committed and tagged ${version}. To publish:\n\n  git push origin ${branch} ${version}\n`);
