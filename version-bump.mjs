// Copies package.json's version into manifest.json and records its
// minAppVersion in versions.json. Run by `npm version` (as the "version"
// lifecycle script) and by `npm run release`.
import { readFileSync, writeFileSync } from "node:fs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, data) =>
	writeFileSync(path, JSON.stringify(data, null, "\t") + "\n");

const targetVersion =
	process.env.npm_package_version ?? readJson("package.json").version;

const manifest = readJson("manifest.json");
manifest.version = targetVersion;
writeJson("manifest.json", manifest);

const versions = readJson("versions.json");
versions[targetVersion] = manifest.minAppVersion;
writeJson("versions.json", versions);

console.log(`manifest.json and versions.json set to ${targetVersion}`);
