#!/usr/bin/env node
/**
 * Copy the freshly-built `main.js` + `manifest.json` (+ optional `styles.css`)
 * into a target vault's `.obsidian/plugins/shared-vault-utils/` directory.
 *
 * Usage:
 *   node scripts/install-in-vault.mjs <path-to-vault>
 */
import { mkdir, copyFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
if (args.length === 0) {
	console.error("Usage: node scripts/install-in-vault.mjs <path-to-vault>");
	process.exit(2);
}

const vaultPath = resolve(args[0].replace(/^~(?=$|\/)/, homedir()));
const pluginDir = join(vaultPath, ".obsidian", "plugins", "shared-vault-utils");

const repoRoot = resolve(new URL("..", import.meta.url).pathname);

const mainJs = join(repoRoot, "main.js");
if (!existsSync(mainJs)) {
	console.error("main.js not found — run `npm run build` first.");
	process.exit(1);
}

const vaultStat = await stat(vaultPath).catch(() => null);
if (!vaultStat?.isDirectory()) {
	console.error(`vault path is not a directory: ${vaultPath}`);
	process.exit(1);
}

await mkdir(pluginDir, { recursive: true });
await copyFile(mainJs, join(pluginDir, "main.js"));
await copyFile(join(repoRoot, "manifest.json"), join(pluginDir, "manifest.json"));

const stylesPath = join(repoRoot, "styles.css");
if (existsSync(stylesPath)) {
	await copyFile(stylesPath, join(pluginDir, "styles.css"));
}

console.log(`✓ installed shared-vault-utils into ${pluginDir}`);
console.log("  Enable it: Settings → Community plugins → Shared Vault Utils");
