import { browser, expect } from "@wdio/globals";
import { describe, it, beforeEach } from "mocha";
import { obsidianPage } from "wdio-obsidian-service";

/**
 * End-to-end smoke tests against a real Obsidian binary.
 *
 * Paste/drop in Obsidian goes through vault.getAvailablePathForAttachments
 * (via app.saveAttachment), not FileManager — both must be covered.
 */
describe("shared-vault-utils plugin end-to-end", function () {
	beforeEach(async function () {
		await obsidianPage.resetVault("test-vault");

		await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			if (!plugin) throw new Error("shared-vault-utils plugin not loaded");
			plugin.settings.sharedFolders = [
				{
					folderPath: "Shared/Family",
					attachmentFolder: "vkphomeagent_attachments",
				},
			];
			await plugin.saveSettings();
		});
	});

	it("routes FileManager attachment paths for shared notes", async function () {
		const viaFileManager = await browser.executeObsidian(async ({ app }) => {
			return await app.fileManager.getAvailablePathForAttachment(
				"drop.png",
				"Shared/Family/Trip.md",
			);
		});
		expect(viaFileManager).toBe("Shared/Family/vkphomeagent_attachments/drop.png");
	});

	it("routes vault.getAvailablePathForAttachments (paste/saveAttachment path)", async function () {
		const path = await browser.executeObsidian(async ({ app }) => {
			const note = app.vault.getAbstractFileByPath("Shared/Family/Trip.md");
			const vault = app.vault as any;
			return await vault.getAvailablePathForAttachments(
				"cli-paste-probe",
				"png",
				note,
			);
		});
		expect(path).toBe(
			"Shared/Family/vkphomeagent_attachments/cli-paste-probe.png",
		);
	});

	it("leaves non-shared notes on the vault default attachment path", async function () {
		const path = await browser.executeObsidian(async ({ app }) => {
			const note = app.vault.getAbstractFileByPath("Private/Solo.md");
			const vault = app.vault as any;
			return await vault.getAvailablePathForAttachments("solo-probe", "png", note);
		});
		expect(path).toBe("attachments/solo-probe.png");
	});

	it("migrates vault-default attachments linked from shared notes", async function () {
		const result = await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			const before = plugin.countMigratableAttachments({
				folderPath: "Shared/Family",
				attachmentFolder: "vkphomeagent_attachments",
			});
			const migrated = await plugin.migrateAttachments({
				folderPath: "Shared/Family",
				attachmentFolder: "vkphomeagent_attachments",
			});
			const note = app.vault.getAbstractFileByPath("Shared/Family/Trip.md");
			const body =
				note && "extension" in note ? await app.vault.read(note as any) : null;
			const movedExists = !!app.vault.getAbstractFileByPath(
				"Shared/Family/vkphomeagent_attachments/beach.png",
			);
			const oldGone = !app.vault.getAbstractFileByPath("Shared/Family/beach.png");
			const globalGone = !app.vault.getAbstractFileByPath("attachments/beach.png");
			return { before, migrated, body, movedExists, oldGone, globalGone };
		});

		expect(result.before).toBeGreaterThanOrEqual(1);
		expect(result.migrated.moved).toBeGreaterThanOrEqual(1);
		expect(result.movedExists).toBe(true);
		expect(result.body).toContain("vkphomeagent_attachments/beach.png");
	});
});
