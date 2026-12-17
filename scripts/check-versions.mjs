#!/usr/bin/env node
/**
 * Fails if package.json, manifest.json and versions.json disagree about the
 * plugin version, or (when a tag is given) if the tag doesn't match.
 *
 * Usage: node scripts/check-versions.mjs [tag]
 */
import { readFileSync } from "node:fs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const pkg = readJson("package.json");
const manifest = readJson("manifest.json");
const versions = readJson("versions.json");
const tag = process.argv[2];

const problems = [];
if (pkg.version !== manifest.version) {
	problems.push(
		`package.json is ${pkg.version} but manifest.json is ${manifest.version}`,
	);
}
if (versions[manifest.version] !== manifest.minAppVersion) {
	problems.push(
		`versions.json must map "${manifest.version}" to "${manifest.minAppVersion}" (manifest minAppVersion)`,
	);
}
if (tag !== undefined && tag !== manifest.version) {
	problems.push(`tag ${tag} does not match manifest.json version ${manifest.version}`);
}

if (problems.length > 0) {
	for (const p of problems) console.error(`✗ ${p}`);
	console.error(
		"\nBump versions with `npm run release -- patch` (or minor/major/x.y.z), which updates all three files.",
	);
	process.exit(1);
}
console.log(`✓ versions in sync: ${manifest.version}${tag ? ` (tag ${tag})` : ""}`);
