import { browser, expect } from "@wdio/globals";
import { describe, it, beforeEach } from "mocha";
import { obsidianPage } from "wdio-obsidian-service";

/**
 * End-to-end smoke tests against a real Obsidian binary.
 *
 * 1. Notes under a configured shared folder resolve attachments into the
 *    inner attachment folder.
 * 2. Notes outside shared folders keep Obsidian's default attachment path.
 * 3. Migration moves existing attachments and updates wikilinks.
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

	it("routes new attachments for shared notes into the inner folder", async function () {
		const path = await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			return await plugin.resolveSharedAttachmentPath("Pasted image.png", {
				folderPath: "Shared/Family",
				attachmentFolder: "vkphomeagent_attachments",
			});
		});

		expect(path).toBe("Shared/Family/vkphomeagent_attachments/Pasted image.png");

		const viaFileManager = await browser.executeObsidian(async ({ app }) => {
			return await app.fileManager.getAvailablePathForAttachment(
				"drop.png",
				"Shared/Family/Trip.md",
			);
		});
		expect(viaFileManager).toBe("Shared/Family/vkphomeagent_attachments/drop.png");
	});

	it("leaves non-shared notes on the vault default attachment path", async function () {
		const path = await browser.executeObsidian(async ({ app }) => {
			return await app.fileManager.getAvailablePathForAttachment(
				"solo.png",
				"Private/Solo.md",
			);
		});
		// test-vault app.json sets attachmentFolderPath to "attachments"
		expect(path).toBe("attachments/solo.png");
	});

	it("migrates existing attachments and rewrites links", async function () {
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
			return { before, migrated, body, movedExists, oldGone };
		});

		expect(result.before).toBeGreaterThanOrEqual(1);
		expect(result.migrated.moved).toBeGreaterThanOrEqual(1);
		expect(result.movedExists).toBe(true);
		expect(result.oldGone).toBe(true);
		expect(result.body).toContain("vkphomeagent_attachments/beach.png");
	});
});
