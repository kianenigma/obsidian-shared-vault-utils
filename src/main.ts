import {
	Notice,
	Plugin,
	TFile,
	TFolder,
	normalizePath,
	type App,
} from "obsidian";

import { planMigration, rewriteLinksForMove } from "./migrate";
import {
	DEFAULT_SETTINGS,
	attachmentFolderAbsolute,
	matchSharedFolder,
	normalizeFolderPath,
	uniquePathInFolder,
	type SharedFolderRule,
	type SharedVaultSettings,
} from "./paths";
import { SharedVaultSettingTab } from "./settings";

type GetAvailablePathForAttachment = (
	filename: string,
	sourcePath?: string,
) => Promise<string>;

export default class SharedVaultUtilsPlugin extends Plugin {
	settings: SharedVaultSettings = { ...DEFAULT_SETTINGS, sharedFolders: [] };

	private originalGetAvailablePathForAttachment:
		| GetAvailablePathForAttachment
		| null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.patchAttachmentPathResolver();
		this.addSettingTab(new SharedVaultSettingTab(this.app, this));

		this.addCommand({
			id: "migrate-attachments-in-active-shared-folder",
			name: "Migrate attachments in active note's shared folder",
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				const rule = matchSharedFolder(file.path, this.settings.sharedFolders);
				if (!rule) return false;
				if (!checking) {
					void this.migrateAttachments(rule).then((result) => {
						new Notice(
							`Shared Vault Utils: migrated ${result.moved} attachment${result.moved === 1 ? "" : "s"}`,
						);
					});
				}
				return true;
			},
		});
	}

	onunload(): void {
		this.restoreAttachmentPathResolver();
	}

	// ----------------------------------------------------------- attachment patch

	/**
	 * Intercept Obsidian's attachment destination resolver. Only notes under a
	 * configured shared folder are redirected; everything else uses the stock
	 * path. Cost is a few path-prefix checks per paste/drop — no vault scans.
	 */
	private patchAttachmentPathResolver(): void {
		const fm = this.app.fileManager;
		this.originalGetAvailablePathForAttachment =
			fm.getAvailablePathForAttachment.bind(fm);

		fm.getAvailablePathForAttachment = async (
			filename: string,
			sourcePath?: string,
		): Promise<string> => {
			const notePath =
				sourcePath ?? this.app.workspace.getActiveFile()?.path ?? null;
			const rule = matchSharedFolder(notePath, this.settings.sharedFolders);
			if (!rule) {
				return this.originalGetAvailablePathForAttachment!(filename, sourcePath);
			}
			return this.resolveSharedAttachmentPath(filename, rule);
		};
	}

	private restoreAttachmentPathResolver(): void {
		if (this.originalGetAvailablePathForAttachment) {
			this.app.fileManager.getAvailablePathForAttachment =
				this.originalGetAvailablePathForAttachment;
			this.originalGetAvailablePathForAttachment = null;
		}
	}

	/**
	 * Ensure the shared attachment folder exists and return a unique path for
	 * `filename` inside it.
	 */
	async resolveSharedAttachmentPath(
		filename: string,
		rule: SharedFolderRule,
	): Promise<string> {
		const destFolder = attachmentFolderAbsolute(rule);
		await ensureFolder(this.app, destFolder);

		const existing = this.app.vault
			.getFiles()
			.map((f) => f.path)
			.filter((p) => p.startsWith(`${destFolder}/`) || p === destFolder);

		return uniquePathInFolder(destFolder, filename, existing);
	}

	// --------------------------------------------------------------- settings io

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<SharedVaultSettings> | null;
		const folders = Array.isArray(stored?.sharedFolders)
			? stored.sharedFolders
					.filter(
						(r): r is SharedFolderRule =>
							!!r &&
							typeof r.folderPath === "string" &&
							typeof r.attachmentFolder === "string",
					)
					.map((r) => ({
						folderPath: normalizeFolderPath(r.folderPath),
						attachmentFolder: normalizeFolderPath(r.attachmentFolder),
					}))
					.filter((r) => r.folderPath && r.attachmentFolder)
			: [];
		this.settings = { sharedFolders: folders };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	async addSharedFolder(rule: SharedFolderRule): Promise<void> {
		this.settings.sharedFolders.push({
			folderPath: normalizeFolderPath(rule.folderPath),
			attachmentFolder: normalizeFolderPath(rule.attachmentFolder),
		});
		await this.saveSettings();
	}

	async updateSharedFolder(index: number, rule: SharedFolderRule): Promise<void> {
		if (index < 0 || index >= this.settings.sharedFolders.length) return;
		this.settings.sharedFolders[index] = {
			folderPath: normalizeFolderPath(rule.folderPath),
			attachmentFolder: normalizeFolderPath(rule.attachmentFolder),
		};
		await this.saveSettings();
	}

	async removeSharedFolder(index: number): Promise<void> {
		if (index < 0 || index >= this.settings.sharedFolders.length) return;
		this.settings.sharedFolders.splice(index, 1);
		await this.saveSettings();
	}

	// ----------------------------------------------------------------- migration

	/** Fast in-memory index: count migratable attachments for a rule. */
	countMigratableAttachments(rule: SharedFolderRule): number {
		return planMigration(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
		).count;
	}

	/**
	 * Move migratable attachments into the rule's attachment folder and rewrite
	 * links in notes that referenced them. Uses `fileManager.renameFile` so
	 * Obsidian's own link updater also runs when enabled.
	 */
	async migrateAttachments(
		rule: SharedFolderRule,
	): Promise<{ moved: number; failed: number }> {
		const allPaths = this.app.vault.getFiles().map((f) => f.path);
		const plan = planMigration(allPaths, rule);
		if (plan.count === 0) return { moved: 0, failed: 0 };

		await ensureFolder(this.app, attachmentFolderAbsolute(rule));

		let moved = 0;
		let failed = 0;

		for (const { from, to } of plan.moves) {
			const file = this.app.vault.getAbstractFileByPath(from);
			if (!(file instanceof TFile)) {
				failed += 1;
				continue;
			}
			try {
				// Pre-rewrite links in markdown that point at this file, using
				// paths relative to each note. renameFile also updates links when
				// the vault setting is on; the explicit rewrite covers relative
				// forms renameFile might miss across folder boundaries.
				await this.rewriteReferencingNotes(from, to);
				await this.app.fileManager.renameFile(file, to);
				moved += 1;
			} catch (err) {
				console.error("[shared-vault-utils] failed to migrate", from, "→", to, err);
				failed += 1;
			}
		}

		return { moved, failed };
	}

	private async rewriteReferencingNotes(from: string, to: string): Promise<void> {
		const markdownFiles = this.app.vault.getMarkdownFiles();
		for (const note of markdownFiles) {
			const cache = this.app.metadataCache.getFileCache(note);
			const embeds = cache?.embeds ?? [];
			const links = cache?.links ?? [];
			const mentions = [...embeds, ...links];
			const hits = mentions.some((l) => {
				const dest = this.app.metadataCache.getFirstLinkpathDest(
					l.link,
					note.path,
				);
				return dest?.path === from;
			});
			if (!hits) continue;

			const noteDir = note.parent?.path === "/" ? "" : (note.parent?.path ?? "");
			await this.app.vault.process(note, (data) =>
				rewriteLinksForMove(data, from, to, noteDir),
			);
		}
	}
}

/** Create every missing segment of a vault-relative folder path. */
async function ensureFolder(app: App, folderPath: string): Promise<TFolder | null> {
	const path = normalizePath(normalizeFolderPath(folderPath));
	if (!path) return app.vault.getRoot();

	const existing = app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFolder) return existing;

	const parts = path.split("/");
	let current = "";
	let folder: TFolder | null = app.vault.getRoot();
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const found = app.vault.getAbstractFileByPath(current);
		if (found instanceof TFolder) {
			folder = found;
			continue;
		}
		if (found) {
			throw new Error(`Cannot create folder "${current}": a file is in the way`);
		}
		folder = await app.vault.createFolder(current);
	}
	return folder;
}
