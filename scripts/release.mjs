#!/usr/bin/env node
/**
 * Bump version, rebuild, and print release checklist.
 * Usage: node scripts/release.mjs [patch|minor|major]
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const bump = process.argv[2] ?? "patch";
if (!["patch", "minor", "major"].includes(bump)) {
	console.error("Usage: node scripts/release.mjs [patch|minor|major]");
	process.exit(2);
}

const run = (cmd, args) => {
	const r = spawnSync(cmd, args, { stdio: "inherit" });
	if (r.status !== 0) process.exit(r.status ?? 1);
};

run("npm", ["version", bump, "--no-git-tag-version"]);
run("npm", ["run", "build"]);

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
console.log(`
Release ${version} ready.
- Commit manifest.json, versions.json, package.json, package-lock.json
- Tag v${version} and push
- Attach main.js + manifest.json to the GitHub release
`);
