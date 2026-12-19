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
					attachmentFolder: "attachments_vkphomeagent",
				},
			];
			await plugin.saveSettings();
		});
	});

	it("renders the settings card (declarative path on 1.13+, display() before)", async function () {
		const info = await browser.executeObsidian(async ({ app }) => {
			const setting = (app as any).setting;
			setting.open();
			setting.openTabById("shared-vault-utils");
			await new Promise((r) => setTimeout(r, 500));
			const el = setting.activeTab.containerEl as HTMLElement;
			const out = {
				cards: el.querySelectorAll(".shared-vault-utils-rule").length,
				input: (el.querySelector(".shared-vault-utils-route input") as HTMLInputElement | null)?.value,
			};
			setting.close();
			return out;
		});
		expect(info.cards).toBe(1);
		expect(info.input).toBe("attachments_vkphomeagent");
	});

	it("routes FileManager attachment paths for shared notes", async function () {
		const viaFileManager = await browser.executeObsidian(async ({ app }) => {
			return await app.fileManager.getAvailablePathForAttachment(
				"drop.png",
				"Shared/Family/Trip.md",
			);
		});
		expect(viaFileManager).toBe("Shared/Family/attachments_vkphomeagent/drop.png");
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
			"Shared/Family/attachments_vkphomeagent/cli-paste-probe.png",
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
			"Shared/Family/attachments_vkphomeagent/e2e-save-attachment.png",
		);
	});

	it("relocates a bypass-written file once a shared note links it", async function () {
		const result = await browser.executeObsidian(async ({ app }) => {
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
			// A writer that skips our resolvers (another plugin, a sync client)…
			await app.vault.createBinary("attachments/e2e-bypass.png", bytes.buffer);
			// …and then the shared note embeds it.
			await app.vault.process(note as any, (d) => `${d}\n![[e2e-bypass.png]]\n`);
			await new Promise((r) => setTimeout(r, 1500));
			return {
				relocated: !!app.vault.getAbstractFileByPath(
					"Shared/Family/attachments_vkphomeagent/e2e-bypass.png",
				),
				stillGlobal: !!app.vault.getAbstractFileByPath("attachments/e2e-bypass.png"),
			};
		});
		expect(result.relocated).toBe(true);
		expect(result.stillGlobal).toBe(false);
	});

	it("never moves an unlinked file that appears while a shared note is open (sync safety)", async function () {
		const result = await browser.executeObsidian(async ({ app }) => {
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
			// E.g. a private paste from another device arriving via iCloud.
			await app.vault.createBinary("attachments/e2e-synced-private.png", bytes.buffer);
			await new Promise((r) => setTimeout(r, 1500));
			return !!app.vault.getAbstractFileByPath("attachments/e2e-synced-private.png");
		});
		expect(result).toBe(true);
	});

	it("migrates without link prompts and fixes relative markdown links", async function () {
		const result = await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			const review = await app.vault.create(
				"Shared/Family/Review.md",
				"rel: ![x](../../attachments/extra-a.png)\nalias: ![[attachments/extra-a.png|200]]\n",
			);
			await new Promise((r) => setTimeout(r, 800));
			const res = await plugin.migrateAttachments(plugin.settings.sharedFolders[0], [
				"attachments/extra-a.png",
			]);
			await new Promise((r) => setTimeout(r, 500));
			const prompts = [...document.querySelectorAll(".modal-container")].filter((m) =>
				(m as HTMLElement).innerText.includes("update internal links"),
			).length;
			return { res, prompts, body: await app.vault.read(review) };
		});
		expect(result.res.moved).toBe(1);
		expect(result.prompts).toBe(0);
		expect(result.body).not.toContain("../../attachments/extra-a.png");
		expect(result.body).toContain("![[extra-a.png|200]]");
	});

	it("migrates vault-default attachments linked from shared notes", async function () {
		const result = await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			const before = plugin.countMigratableAttachments({
				folderPath: "Shared/Family",
				attachmentFolder: "attachments_vkphomeagent",
			});
			const migrated = await plugin.migrateAttachments({
				folderPath: "Shared/Family",
				attachmentFolder: "attachments_vkphomeagent",
			});
			const note = app.vault.getAbstractFileByPath("Shared/Family/Trip.md");
			const body =
				note && "extension" in note ? await app.vault.read(note as any) : null;
			const movedExists = !!app.vault.getAbstractFileByPath(
				"Shared/Family/attachments_vkphomeagent/beach.png",
			);
			const oldGone = !app.vault.getAbstractFileByPath("Shared/Family/beach.png");
			const globalGone = !app.vault.getAbstractFileByPath("attachments/beach.png");
			return { before, migrated, body, movedExists, oldGone, globalGone };
		});

		expect(result.before).toBeGreaterThanOrEqual(1);
		expect(result.migrated.moved).toBeGreaterThanOrEqual(1);
		expect(result.movedExists).toBe(true);
		// Links still resolve to the moved file (Obsidian's shortest form).
		expect(result.body).toContain("![[beach.png]]");
	});

	it("merges inner attachments back to the vault default when unsharing", async function () {
		const result = await browser.executeObsidian(async ({ app }) => {
			const plugin = (app as any).plugins.plugins["shared-vault-utils"];
			const rule = plugin.settings.sharedFolders[0];
			await plugin.migrateAttachments(rule, ["attachments/beach.png"]);
			await new Promise((r) => setTimeout(r, 500));
			const inner = !!app.vault.getAbstractFileByPath(
				"Shared/Family/attachments_vkphomeagent/beach.png",
			);
			const res = await plugin.mergeAttachmentsBack(rule);
			await new Promise((r) => setTimeout(r, 500));
			const note = app.vault.getAbstractFileByPath("Shared/Family/Trip.md");
			return {
				inner,
				res,
				back: !!app.vault.getAbstractFileByPath("attachments/beach.png"),
				prompts: [...document.querySelectorAll(".modal-container")].filter((m) =>
					(m as HTMLElement).innerText.includes("update internal links"),
				).length,
				resolves:
					app.metadataCache.getFirstLinkpathDest("beach.png", "Shared/Family/Trip.md")
						?.path,
				hasNote: !!note,
			};
		});
		expect(result.inner).toBe(true);
		expect(result.res.moved).toBeGreaterThanOrEqual(1);
		expect(result.back).toBe(true);
		expect(result.prompts).toBe(0);
		expect(result.resolves).toBe("attachments/beach.png");
	});
});
