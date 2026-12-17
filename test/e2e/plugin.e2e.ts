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

	it("routes app.saveAttachment (editor paste entry point)", async function () {
		const path = await browser.executeObsidian(async ({ app }) => {
			const note = app.vault.getAbstractFileByPath("Shared/Family/Trip.md");
			if (!note || !("extension" in note)) throw new Error("missing Trip.md");
			await app.workspace.getLeaf(false).openFile(note as any);
			// Minimal 1x1 PNG
			const bytes = Uint8Array.from([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
				0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
				0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
				0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
				0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0xd4, 0xef, 0x00, 0x00,
				0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
			]);
			const created = await (app as any).saveAttachment(
				"e2e-save-attachment",
				"png",
				bytes.buffer,
			);
			return created.path;
		});
		expect(path).toBe(
			"Shared/Family/vkphomeagent_attachments/e2e-save-attachment.png",
		);
	});

	it("auto-relocates a file created in the vault-default folder while a shared note is active", async function () {
		const path = await browser.executeObsidian(async ({ app }) => {
			const note = app.vault.getAbstractFileByPath("Shared/Family/Trip.md");
			if (!note || !("extension" in note)) throw new Error("missing Trip.md");
			await app.workspace.getLeaf(false).openFile(note as any);
			const bytes = Uint8Array.from([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
				0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
				0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
				0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
				0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0xd4, 0xef, 0x00, 0x00,
				0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
			]);
			// Simulate a bypass write into the vault-default folder.
			await app.vault.createBinary("attachments/e2e-bypass.png", bytes.buffer);
			// Allow the create safety net a tick to rename.
			await new Promise((r) => setTimeout(r, 250));
			const relocated = app.vault.getAbstractFileByPath(
				"Shared/Family/vkphomeagent_attachments/e2e-bypass.png",
			);
			const stillGlobal = app.vault.getAbstractFileByPath(
				"attachments/e2e-bypass.png",
			);
			return {
				relocated: !!relocated,
				stillGlobal: !!stillGlobal,
			};
		});
		expect(path.relocated).toBe(true);
		expect(path.stillGlobal).toBe(false);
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
