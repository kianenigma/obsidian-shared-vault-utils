import {
	Notice,
	Plugin,
	TFile,
	TFolder,
	normalizePath,
	type App,
} from "obsidian";

import { planMergeBack, planMigration, rewriteLinksForMove } from "./migrate";
import {
	DEFAULT_SETTINGS,
	attachmentFolderAbsolute,
	isPathInsideFolder,
	matchSharedFolder,
	normalizeFolderPath,
	resolveVaultDefaultAttachmentFolder,
	splitFilename,
	uniquePathInFolder,
	type SharedFolderRule,
	type SharedVaultSettings,
} from "./paths";
import { SharedVaultSettingTab, readVaultAttachmentFolderPath } from "./settings";

type GetAvailablePathForAttachment = (
	filename: string,
	sourcePath?: string,
) => Promise<string>;

/** Obsidian internal: (basename, extension, sourceFile) → vault path. */
type GetAvailablePathForAttachments = (
	filename: string,
	extension: string,
	file: TFile | null,
) => Promise<string>;

export default class SharedVaultUtilsPlugin extends Plugin {
	settings: SharedVaultSettings = { ...DEFAULT_SETTINGS, sharedFolders: [] };

	private originalGetAvailablePathForAttachment:
		| GetAvailablePathForAttachment
		| null = null;
	private originalGetAvailablePathForAttachments:
		| GetAvailablePathForAttachments
		| null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.patchAttachmentPathResolvers();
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
		this.restoreAttachmentPathResolvers();
	}

	// ----------------------------------------------------------- attachment patch

	/**
	 * Intercept both the public FileManager helper and the internal Vault method
	 * that Obsidian paste/drop actually calls (`app.saveAttachment` →
	 * `vault.getAvailablePathForAttachments`). FileManager alone is not enough.
	 */
	private patchAttachmentPathResolvers(): void {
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

		const vault = this.app.vault as App["vault"] & {
			getAvailablePathForAttachments: GetAvailablePathForAttachments;
		};
		this.originalGetAvailablePathForAttachments =
			vault.getAvailablePathForAttachments.bind(vault);

		vault.getAvailablePathForAttachments = async (
			filename: string,
			extension: string,
			file: TFile | null,
		): Promise<string> => {
			const notePath =
				file?.path ?? this.app.workspace.getActiveFile()?.path ?? null;
			const rule = matchSharedFolder(notePath, this.settings.sharedFolders);
			if (!rule) {
				return this.originalGetAvailablePathForAttachments!(
					filename,
					extension,
					file,
				);
			}
			const fullName = extension ? `${filename}.${extension}` : filename;
			return this.resolveSharedAttachmentPath(fullName, rule);
		};
	}

	private restoreAttachmentPathResolvers(): void {
		if (this.originalGetAvailablePathForAttachment) {
			this.app.fileManager.getAvailablePathForAttachment =
				this.originalGetAvailablePathForAttachment;
			this.originalGetAvailablePathForAttachment = null;
		}
		if (this.originalGetAvailablePathForAttachments) {
			const vault = this.app.vault as App["vault"] & {
				getAvailablePathForAttachments: GetAvailablePathForAttachments;
			};
			vault.getAvailablePathForAttachments =
				this.originalGetAvailablePathForAttachments;
			this.originalGetAvailablePathForAttachments = null;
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

	/**
	 * Collect vault paths of attachments linked from notes under the shared
	 * folder. Used so migrate still finds files that live in the vault-default
	 * attachment folder (or elsewhere) after a manual move / failed paste route.
	 */
	collectLinkedAttachmentsForSharedFolder(rule: SharedFolderRule): string[] {
		const folder = normalizeFolderPath(rule.folderPath);
		const found = new Set<string>();
		for (const note of this.app.vault.getMarkdownFiles()) {
			if (!isPathInsideFolder(note.path, folder)) continue;
			const cache = this.app.metadataCache.getFileCache(note);
			const refs = [...(cache?.embeds ?? []), ...(cache?.links ?? [])];
			for (const ref of refs) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(
					ref.link,
					note.path,
				);
				if (dest instanceof TFile) found.add(dest.path);
			}
		}
		return [...found];
	}

	/** Fast in-memory index: count migratable attachments for a rule. */
	countMigratableAttachments(rule: SharedFolderRule): number {
		return planMigration(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
			this.collectLinkedAttachmentsForSharedFolder(rule),
		).count;
	}

	/** Count files currently in the shared inner attachment folder. */
	countSharedInnerAttachments(rule: SharedFolderRule): number {
		return planMergeBack(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
			"attachments",
		).count;
	}

	/**
	 * Move migratable attachments into the rule's attachment folder and rewrite
	 * links in notes that referenced them.
	 */
	async migrateAttachments(
		rule: SharedFolderRule,
	): Promise<{ moved: number; failed: number }> {
		const allPaths = this.app.vault.getFiles().map((f) => f.path);
		const plan = planMigration(
			allPaths,
			rule,
			this.collectLinkedAttachmentsForSharedFolder(rule),
		);
		return this.applyMovePlan(plan);
	}

	/**
	 * Move shared-inner attachments back to the vault default attachment folder
	 * (used when unsharing a folder).
	 */
	async mergeAttachmentsBack(
		rule: SharedFolderRule,
	): Promise<{ moved: number; failed: number }> {
		const vaultDefault = resolveVaultDefaultAttachmentFolder(
			readVaultAttachmentFolderPath(this.app),
			null,
		);
		const dest = vaultDefault || "attachments";
		await ensureFolder(this.app, dest);
		const plan = planMergeBack(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
			dest,
		);
		return this.applyMovePlan(plan);
	}

	private async applyMovePlan(
		plan: ReturnType<typeof planMigration>,
	): Promise<{ moved: number; failed: number }> {
		if (plan.count === 0) return { moved: 0, failed: 0 };

		let moved = 0;
		let failed = 0;

		for (const { from, to } of plan.moves) {
			const file = this.app.vault.getAbstractFileByPath(from);
			if (!(file instanceof TFile)) {
				failed += 1;
				continue;
			}
			try {
				const parent = to.includes("/")
					? to.slice(0, to.lastIndexOf("/"))
					: "";
				if (parent) await ensureFolder(this.app, parent);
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

// Re-export for tests / settings that may need splitFilename through the plugin surface.
export { splitFilename };
