import * as path from "node:path";
import { parseObsidianVersions } from "wdio-obsidian-service";
import { env } from "node:process";

const cacheDir = path.resolve(".obsidian-cache");

const versions = await parseObsidianVersions(
	env.OBSIDIAN_VERSIONS ?? "latest/latest",
	{ cacheDir },
);

if (env.CI) {
	console.log("obsidian-cache-key:", JSON.stringify(versions));
}

export const config: WebdriverIO.Config = {
	runner: "local",
	framework: "mocha",

	specs: ["./test/e2e/**/*.e2e.ts"],

	maxInstances: Number(env.WDIO_MAX_INSTANCES ?? 1),

	capabilities: versions.map<WebdriverIO.Capabilities>(
		([appVersion, installerVersion]) => ({
			browserName: "obsidian",
			"wdio:obsidianOptions": {
				appVersion,
				installerVersion,
				plugins: ["."],
				vault: "test-vault",
				// OBSIDIAN_MOBILE=1 runs the suite under Obsidian's mobile emulation.
				emulateMobile: env.OBSIDIAN_MOBILE === "1",
			},
		}),
	),

	services: ["obsidian"],
	reporters: ["obsidian"],

	mochaOpts: {
		ui: "bdd",
		timeout: 60 * 1000,
	},

	waitforInterval: 250,
	waitforTimeout: 10_000,
	logLevel: "warn",

	cacheDir,
	injectGlobals: false,
};
