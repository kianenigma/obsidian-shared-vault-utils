import { browser } from "@wdio/globals";
import { before, describe, it } from "mocha";
import { obsidianPage } from "wdio-obsidian-service";
import { writeFileSync } from "node:fs";
import * as path from "node:path";

/**
 * Regenerates the README screenshots in docs/ from a real Obsidian window.
 *
 *   npm run screenshots
 *
 * Builds a small, realistic demo on top of a throwaway copy of test-vault
 * (the fixtures themselves are never modified).
 */

const DOCS = path.resolve("docs");
const INNER = "attachments_kian";

/**
 * Capture a window. `prepare` runs in the same call. Obsidian 1.15+ opens
 * Settings in its own window, so settings shots capture that window.
 */
async function shot(name: string, prepare = "", which: "main" | "settings" = "main"): Promise<void> {
	const b64 = await browser.execute(
		async (prepare: string, which: string) => {
			const w = window as any;
			const { remote } = w.require("electron");
			if (prepare) await new Function("app", `return (async () => { ${prepare} })()`)(w.app);
			await new Promise((r) => setTimeout(r, 900));
			const target =
				which === "settings"
					? remote.BrowserWindow.getAllWindows().find((b: any) => b.getTitle().startsWith("Settings"))
					: remote.getCurrentWindow();
			if (!target) throw new Error(`no ${which} window`);
			let img = await target.webContents.capturePage();
			if (which === "settings") {
				// Drop the title bar (it shows the throwaway vault's random name).
				// crop() works in physical pixels; the title bar is ~30 CSS px.
				const { width, height } = img.getSize();
				const scale = width / target.getContentSize()[0];
				const top = Math.round(30 * scale);
				img = img.crop({ x: 0, y: top, width, height: height - top });
			}
			return img.toPNG().toString("base64") as string;
		},
		prepare,
		which,
	);
	writeFileSync(path.join(DOCS, name), Buffer.from(b64, "base64"));
}

const OPEN_SETTINGS = `
	app.setting.open();
	app.setting.openTabById("shared-vault-utils");
	const { remote } = window.require("electron");
	const win = remote.BrowserWindow.getAllWindows().find((b) => b.getTitle().startsWith("Settings"));
	if (win) win.setContentSize(1100, 760);`;

describe("README screenshots", function () {
	this.timeout(5 * 60 * 1000);

	before(async function () {
		await obsidianPage.resetVault("test-vault");
		await browser.execute(() => {
			// WebDriver window/rect is unsupported in Obsidian's Electron.
			const { remote } = (window as any).require("electron");
			remote.getCurrentWindow().setContentSize(1280, 800);
		});

		await browser.executeObsidian(async ({ app }, inner) => {
			const vault = app.vault;
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			// No shared folders while building the demo, so the create safety
			// net doesn't relocate the "before" files.
			plugin.settings.sharedFolders = [];
			// Start from an empty demo vault.
			for (const f of [...vault.getAllLoadedFiles()].reverse()) {
				if (f.path === "/" || f.path === "") continue;
				if (vault.getAbstractFileByPath(f.path)) await vault.delete(f, true);
			}

			/** A simple "photo": sky/sea gradient with a sun or shapes. */
			const photo = async (seed: number): Promise<ArrayBuffer> => {
				const c = new OffscreenCanvas(480, 300);
				const g = c.getContext("2d")!;
				const palettes = [
					["#f6b38e", "#e77b6a", "#3a6ea5", "#1f3f66"],
					["#9fd3e6", "#5aa9c9", "#d9b98a", "#b08c5a"],
					["#f3e1a8", "#e9a86b", "#6c8f5a", "#3f5f3a"],
					["#c9b8e8", "#8e7cc3", "#2f4b7c", "#1c2b4a"],
					["#bfe3d0", "#7cbf9e", "#e6cfa0", "#c49a5e"],
				][seed % 5]!;
				const sky = g.createLinearGradient(0, 0, 0, 190);
				sky.addColorStop(0, palettes[0]!);
				sky.addColorStop(1, palettes[1]!);
				g.fillStyle = sky;
				g.fillRect(0, 0, 480, 190);
				g.fillStyle = "rgba(255,245,220,0.9)";
				g.beginPath();
				g.arc(120 + seed * 55, 110, 34, 0, Math.PI * 2);
				g.fill();
				const sea = g.createLinearGradient(0, 180, 0, 300);
				sea.addColorStop(0, palettes[2]!);
				sea.addColorStop(1, palettes[3]!);
				g.fillStyle = sea;
				g.beginPath();
				g.moveTo(0, 190);
				for (let x = 0; x <= 480; x += 40) g.lineTo(x, 182 + Math.sin(x / 40 + seed) * 8);
				g.lineTo(480, 300);
				g.lineTo(0, 300);
				g.fill();
				const blob = await c.convertToBlob({ type: "image/png" });
				return await blob.arrayBuffer();
			};

			await vault.createFolder("attachments");
			await vault.createFolder("Private");
			await vault.createFolder("Shared");
			await vault.createFolder("Shared/Family");

			await vault.createBinary("attachments/beach.png", await photo(0));
			await vault.createBinary("attachments/tram-28.png", await photo(1));
			await vault.createBinary("attachments/sunset.png", await photo(3));
			await vault.createBinary("attachments/sketch.png", await photo(2));
			await vault.createBinary("Shared/Family/from-phone.png", await photo(4));

			await vault.create(
				"Shared/Family/Trip to Lisbon.md",
				"First evening at the beach:\n\n![[beach.png|360]]\n\nRiding the old tram up to the castle:\n\n![[tram-28.png|360]]\n",
			);
			await vault.create(
				"Shared/Family/Packing list.md",
				"- [x] Sunscreen\n- [ ] Camera\n\nLast year's view, for motivation: ![[sunset.png|200]]\n\n![[tram-28.png|200]]\n",
			);
			await vault.create(
				"Private/Journal.md",
				"A private sketch that should stay in my own attachments folder:\n\n![[sketch.png|300]]\n",
			);

			plugin.settings.sharedFolders = [{ folderPath: "Shared/Family", attachmentFolder: inner }];
			await plugin.saveSettings();
			(app as any).changeTheme?.("obsidian");
		}, INNER);
	});

	async function showNote(notePath: string, reveal: string[]): Promise<void> {
		await browser.executeObsidian(async ({ app }, notePath, reveal) => {
			const file = app.vault.getAbstractFileByPath(notePath) as any;
			await app.workspace.getLeaf(false).openFile(file, { state: { mode: "preview" } });
			const explorer = app.workspace.getLeavesOfType("file-explorer")[0];
			if (explorer) {
				app.workspace.revealLeaf(explorer);
				const view = explorer.view as any;
				for (const item of Object.values(view.fileItems ?? {}) as any[]) {
					if (item.file?.children) item.setCollapsed?.(!reveal.includes(item.file.path), true);
				}
			}
			app.workspace.leftSplit.expand();
		}, notePath, reveal);
	}

	it("before: shared note embeds files from the private attachments folder", async function () {
		await showNote("Shared/Family/Trip to Lisbon.md", ["attachments", "Private", "Shared", "Shared/Family"]);
		await shot("before.png");
	});

	it("settings: shared folder card with attachments still outside", async function () {
		await shot("settings-ui.png", OPEN_SETTINGS, "settings");
	});

	it("picker: review and move, grouped by note", async function () {
		await shot(
			"settings-list-modal.png",
			`${OPEN_SETTINGS}
			await new Promise((r) => setTimeout(r, 300));
			app.setting.activeTab.containerEl.querySelector(".shared-vault-utils-status .mod-cta").click();`,
			"settings",
		);
	});

	it("after: attachments moved in, links updated", async function () {
		await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			await plugin.migrateAttachments(plugin.settings.sharedFolders[0]);
			(app as any).setting.close();
		});
		await browser.pause(800);
		await showNote("Shared/Family/Trip to Lisbon.md", ["attachments", "Private", "Shared", "Shared/Family", "Shared/Family/attachments_kian"]);
		await shot("after.png");
	});
});
