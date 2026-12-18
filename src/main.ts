import {
	Plugin,
	TAbstractFile,
	TFile,
	TFolder,
	normalizePath,
	type App,
} from "obsidian";

import {
	groupMigratableAttachments,
	planMergeBack,
	planMigration,
	rewriteLinksForMove,
	type MigratableGroup,
} from "./migrate";
import {
	DEFAULT_SETTINGS,
	attachmentFolderAbsolute,
	isAttachmentExtension,
	isPathInsideFolder,
	matchSharedFolder,
	normalizeFolderPath,
	resolveVaultDefaultAttachmentFolder,
	ruleForAutoRelocateOnCreate,
	splitFilename,
	uniquePathInFolder,
	type SharedFolderRule,
	type SharedVaultSettings,
} from "./paths";
import {
	SharedVaultSettingTab,
	openMigratePicker,
	readVaultAttachmentFolderPath,
} from "./settings";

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

type SaveAttachment = (
	filename: string,
	extension: string,
	data: ArrayBuffer,
) => Promise<TFile>;

export default class SharedVaultUtilsPlugin extends Plugin {
	settings: SharedVaultSettings = { ...DEFAULT_SETTINGS, sharedFolders: [] };

	private originalGetAvailablePathForAttachment:
		| GetAvailablePathForAttachment
		| null = null;
	private originalGetAvailablePathForAttachments:
		| GetAvailablePathForAttachments
		| null = null;
	private originalSaveAttachment: SaveAttachment | null = null;

	/**
	 * Paths we are currently creating/moving ourselves. The create safety net
	 * must ignore these to avoid feedback loops.
	 */
	private readonly selfManagedPaths = new Set<string>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.patchAttachmentEntryPoints();
		this.registerEvent(this.app.vault.on("create", (f) => this.onVaultCreate(f)));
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
					openMigratePicker(this.app, this, rule);
				}
				return true;
			},
		});
	}

	onunload(): void {
		this.restoreAttachmentEntryPoints();
	}

	// ---------------------------------------------------- attachment entry points

	/**
	 * Cover every Obsidian path that resolves "where should this new attachment
	 * go?" before the file is written:
	 *
	 * 1. `vault.getAvailablePathForAttachments` — used by `app.saveAttachment`
	 *    (paste) and editor drag-drop into a note.
	 * 2. `fileManager.getAvailablePathForAttachment` — public helper other
	 *    plugins / commands call.
	 * 3. `app.saveAttachment` — belt-and-suspenders wrapper around (1).
	 *
	 * Entry points that *bypass* path resolution (file-explorer drop into a
	 * folder, OS download into the vault) are handled by {@link onVaultCreate}.
	 */
	private patchAttachmentEntryPoints(): void {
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

		const appAny = this.app as App & { saveAttachment?: SaveAttachment };
		if (typeof appAny.saveAttachment === "function") {
			this.originalSaveAttachment = appAny.saveAttachment.bind(this.app);
			appAny.saveAttachment = async (filename, extension, data) => {
				const active = this.app.workspace.getActiveFile();
				const rule = matchSharedFolder(
					active?.path,
					this.settings.sharedFolders,
				);
				if (!rule) {
					return this.originalSaveAttachment!(filename, extension, data);
				}
				const fullName = extension ? `${filename}.${extension}` : filename;
				const path = await this.resolveSharedAttachmentPath(fullName, rule);
				this.markSelfManaged(path);
				try {
					return await this.app.vault.createBinary(path, data);
				} finally {
					this.clearSelfManaged(path);
				}
			};
		}
	}

	private restoreAttachmentEntryPoints(): void {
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
		if (this.originalSaveAttachment) {
			(this.app as App & { saveAttachment?: SaveAttachment }).saveAttachment =
				this.originalSaveAttachment;
			this.originalSaveAttachment = null;
		}
	}

	/**
	 * Safety net for attachment entry points that write a file without asking
	 * the path resolvers (file-explorer drop into the shared tree, OS/share
	 * download into the vault-default attachment folder while a shared note is
	 * focused). Relocates the file into the shared inner folder and rewrites
	 * links.
	 */
	private onVaultCreate(file: TAbstractFile): void {
		if (!(file instanceof TFile)) return;
		if (this.selfManagedPaths.has(file.path)) return;
		if (!isAttachmentExtension(file.extension)) return;

		const active = this.app.workspace.getActiveFile();
		const vaultDefault = resolveVaultDefaultAttachmentFolder(
			readVaultAttachmentFolderPath(this.app),
			null,
		);
		const rule = ruleForAutoRelocateOnCreate(
			file.path,
			active?.path,
			this.settings.sharedFolders,
			vaultDefault || "attachments",
		);
		if (!rule) return;

		void this.relocateCreatedAttachment(file, rule);
	}

	private async relocateCreatedAttachment(
		file: TFile,
		rule: SharedFolderRule,
	): Promise<void> {
		try {
			const destFolder = attachmentFolderAbsolute(rule);
			await ensureFolder(this.app, destFolder);
			const existing = this.app.vault.getFiles().map((f) => f.path);
			const to = uniquePathInFolder(destFolder, file.name, existing);
			if (to === file.path) return;

			this.markSelfManaged(to);
			try {
				await this.rewriteReferencingNotes(file.path, to);
				await this.app.fileManager.renameFile(file, to);
			} finally {
				this.clearSelfManaged(to);
			}
		} catch (err) {
			console.error(
				"[shared-vault-utils] auto-relocate failed",
				file.path,
				err,
			);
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

	private markSelfManaged(path: string): void {
		this.selfManagedPaths.add(normalizeFolderPath(path));
	}

	private clearSelfManaged(path: string): void {
		this.selfManagedPaths.delete(normalizeFolderPath(path));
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
	 * Map attachment vault paths → notes under the shared folder that link to
	 * them. Used for migrate grouping and for finding vault-default attachments
	 * that were linked after a bypass / manual move.
	 */
	collectAttachmentNoteRefs(rule: SharedFolderRule): Map<string, string[]> {
		const folder = normalizeFolderPath(rule.folderPath);
		const map = new Map<string, Set<string>>();
		for (const note of this.app.vault.getMarkdownFiles()) {
			if (!isPathInsideFolder(note.path, folder)) continue;
			const cache = this.app.metadataCache.getFileCache(note);
			const refs = [...(cache?.embeds ?? []), ...(cache?.links ?? [])];
			for (const ref of refs) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(
					ref.link,
					note.path,
				);
				if (!(dest instanceof TFile)) continue;
				const set = map.get(dest.path) ?? new Set<string>();
				set.add(note.path);
				map.set(dest.path, set);
			}
		}
		const out = new Map<string, string[]>();
		for (const [path, notes] of map) {
			out.set(path, [...notes].sort((a, b) => a.localeCompare(b)));
		}
		return out;
	}

	/**
	 * Collect vault paths of attachments linked from notes under the shared
	 * folder. Used so migrate still finds files that live in the vault-default
	 * attachment folder (or elsewhere) after a manual move / failed paste route.
	 */
	collectLinkedAttachmentsForSharedFolder(rule: SharedFolderRule): string[] {
		return [...this.collectAttachmentNoteRefs(rule).keys()];
	}

	/** Vault paths of attachments that would be migrated for a rule (sorted). */
	listMigratableAttachments(rule: SharedFolderRule): string[] {
		return planMigration(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
			this.collectLinkedAttachmentsForSharedFolder(rule),
		).moves.map((m) => m.from);
	}

	/** Migratable attachments grouped by referencing note for the picker UI. */
	listMigratableAttachmentGroups(rule: SharedFolderRule): MigratableGroup[] {
		const refs = this.collectAttachmentNoteRefs(rule);
		const paths = planMigration(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
			refs.keys(),
		).moves.map((m) => m.from);
		return groupMigratableAttachments(paths, refs);
	}

	/** Fast in-memory index: count migratable attachments for a rule. */
	countMigratableAttachments(rule: SharedFolderRule): number {
		return this.listMigratableAttachments(rule).length;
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
	 *
	 * When `onlyPaths` is provided, only those vault paths are moved (still
	 * subject to the usual migrate eligibility rules).
	 */
	async migrateAttachments(
		rule: SharedFolderRule,
		onlyPaths?: Iterable<string>,
	): Promise<{ moved: number; failed: number }> {
		const allPaths = this.app.vault.getFiles().map((f) => f.path);
		const plan = planMigration(
			allPaths,
			rule,
			this.collectLinkedAttachmentsForSharedFolder(rule),
		);
		if (!onlyPaths) return this.applyMovePlan(plan);

		const allow = new Set(
			[...onlyPaths].map((p) => normalizeFolderPath(p)),
		);
		const filtered = {
			moves: plan.moves.filter((m) => allow.has(normalizeFolderPath(m.from))),
			count: 0,
		};
		filtered.count = filtered.moves.length;
		return this.applyMovePlan(filtered);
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
				this.markSelfManaged(to);
				try {
					await this.rewriteReferencingNotes(from, to);
					await this.app.fileManager.renameFile(file, to);
				} finally {
					this.clearSelfManaged(to);
				}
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

export { splitFilename };
