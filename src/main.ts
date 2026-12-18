import {
	Plugin,
	TAbstractFile,
	TFile,
	TFolder,
	getLinkpath,
	normalizePath,
	parseLinktext,
	type App,
	type ReferenceCache,
} from "obsidian";

import {
	applyLinkEdits,
	groupMigratableAttachments,
	planMigration,
	type LinkEdit,
	type MigratableGroup,
	type MigrationMove,
} from "./migrate";
import {
	DEFAULT_SETTINGS,
	attachmentFolderAbsolute,
	isAttachmentExtension,
	isSharedInnerAttachment,
	lowercasePathSet,
	matchSharedFolder,
	normalizeFolderPath,
	ruleForLinkedNewAttachment,
	splitFilename,
	uniquePathInFolder,
	type SharedFolderRule,
	type SharedVaultSettings,
} from "./paths";
import { SharedVaultSettingTab, openMigratePicker } from "./settings";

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
	 * Attachments created outside every shared folder recently, by path →
	 * creation time. The create safety net relocates one only once a shared
	 * note links to it (see {@link relocateLinkedNewAttachments}).
	 */
	private readonly recentCreates = new Map<string, number>();
	private relocateTimer: number | null = null;
	private static readonly CREATE_WINDOW_MS = 60_000;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.patchAttachmentEntryPoints();
		// Obsidian emits `create` for every existing file while the vault loads;
		// only listen once the layout is ready so startup never moves anything.
		this.app.workspace.onLayoutReady(() => {
			this.registerEvent(this.app.vault.on("create", (f) => this.onVaultCreate(f)));
			this.registerEvent(
				this.app.metadataCache.on("resolve", (f) => this.onNoteResolved(f)),
			);
		});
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
		if (this.relocateTimer !== null) window.clearTimeout(this.relocateTimer);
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
	 * Files written without asking these resolvers are handled by the create
	 * safety net ({@link onVaultCreate}).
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
				return await this.app.vault.createBinary(path, data);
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
	 * Create safety net, part 1: remember attachments that appear outside every
	 * shared folder. Nothing moves here — a file appearing while a shared note
	 * is open may just as well be a private attachment arriving via sync.
	 */
	private onVaultCreate(file: TAbstractFile): void {
		if (!(file instanceof TFile)) return;
		const rules = this.settings.sharedFolders;
		if (rules.length === 0) return;
		if (!isAttachmentExtension(file.extension)) return;
		if (matchSharedFolder(file.path, rules)) return;
		this.recentCreates.set(file.path, Date.now());
		this.scheduleRelocateCheck();
	}

	/** Part 2: a shared note's links changed — maybe it now embeds a new file. */
	private onNoteResolved(file: TFile): void {
		if (this.recentCreates.size === 0) return;
		if (!matchSharedFolder(file.path, this.settings.sharedFolders)) return;
		this.scheduleRelocateCheck();
	}

	private scheduleRelocateCheck(): void {
		if (this.relocateTimer !== null) window.clearTimeout(this.relocateTimer);
		this.relocateTimer = window.setTimeout(() => {
			this.relocateTimer = null;
			void this.relocateLinkedNewAttachments();
		}, 400);
	}

	/**
	 * Part 3: move recently created attachments that a shared note links to
	 * into that folder's inner attachment folder. Unlinked files are dropped
	 * from tracking after {@link CREATE_WINDOW_MS}.
	 */
	private async relocateLinkedNewAttachments(): Promise<void> {
		const rules = this.settings.sharedFolders;
		const now = Date.now();
		const backlinks = this.backlinkIndex(new Set(this.recentCreates.keys()));
		const byRule = new Map<string, { rule: SharedFolderRule; files: TFile[] }>();

		for (const [path, created] of [...this.recentCreates]) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || now - created > SharedVaultUtilsPlugin.CREATE_WINDOW_MS) {
				this.recentCreates.delete(path);
				continue;
			}
			const rule = ruleForLinkedNewAttachment(path, backlinks.get(path) ?? [], rules);
			if (!rule) continue;
			this.recentCreates.delete(path);
			const entry = byRule.get(rule.folderPath) ?? { rule, files: [] };
			entry.files.push(file);
			byRule.set(rule.folderPath, entry);
		}

		for (const { rule, files } of byRule.values()) {
			try {
				const dest = attachmentFolderAbsolute(rule);
				const existing = lowercasePathSet(this.app.vault.getFiles().map((f) => f.path));
				const moves = files.map((f) => {
					const to = uniquePathInFolder(dest, f.name, existing);
					existing.add(to.toLowerCase());
					return { from: f.path, to };
				});
				await this.moveFilesUpdatingLinks(moves);
			} catch (err) {
				console.error("[shared-vault-utils] auto-relocate failed", err);
			}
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
	 * Map each link target → source notes that link to it, restricted to
	 * `targets`. Uses Obsidian's resolved-link index, so it costs one pass over
	 * notes' (few) outgoing links rather than re-resolving every link.
	 */
	private backlinkIndex(targets: Set<string>): Map<string, string[]> {
		const out = new Map<string, string[]>();
		if (targets.size === 0) return out;
		const resolved = this.app.metadataCache.resolvedLinks;
		for (const source in resolved) {
			const dests = resolved[source];
			if (!dests) continue;
			for (const dest in dests) {
				if (!targets.has(dest)) continue;
				const list = out.get(dest) ?? [];
				list.push(source);
				out.set(dest, list);
			}
		}
		return out;
	}

	/**
	 * Map attachment vault paths → notes of this shared folder that link to
	 * them (notes in a nested shared folder belong to that rule instead).
	 */
	collectAttachmentNoteRefs(rule: SharedFolderRule): Map<string, string[]> {
		const rules = this.settings.sharedFolders;
		const folder = normalizeFolderPath(rule.folderPath);
		const out = new Map<string, string[]>();
		const resolved = this.app.metadataCache.resolvedLinks;
		for (const source in resolved) {
			if (matchSharedFolder(source, rules)?.folderPath !== folder) continue;
			const dests = resolved[source];
			if (!dests) continue;
			for (const dest in dests) {
				if (!isAttachmentExtension(dest.slice(dest.lastIndexOf(".") + 1))) continue;
				const list = out.get(dest) ?? [];
				list.push(source);
				out.set(dest, list);
			}
		}
		for (const list of out.values()) list.sort((a, b) => a.localeCompare(b));
		return out;
	}

	private planFor(rule: SharedFolderRule, refs = this.collectAttachmentNoteRefs(rule)) {
		return planMigration(
			this.app.vault.getFiles().map((f) => f.path),
			rule,
			refs.keys(),
			this.rulesIncluding(rule),
		);
	}

	/** Configured rules, plus `rule` itself if it is not saved yet. */
	private rulesIncluding(rule: SharedFolderRule): SharedFolderRule[] {
		const rules = this.settings.sharedFolders;
		return rules.some((r) => r.folderPath === normalizeFolderPath(rule.folderPath))
			? rules
			: [...rules, rule];
	}

	/** Vault paths of attachments that would be migrated for a rule (sorted). */
	listMigratableAttachments(rule: SharedFolderRule): string[] {
		return this.planFor(rule).moves.map((m) => m.from);
	}

	/** Migratable attachments grouped by referencing note for the picker UI. */
	listMigratableAttachmentGroups(rule: SharedFolderRule): MigratableGroup[] {
		const refs = this.collectAttachmentNoteRefs(rule);
		const paths = this.planFor(rule, refs).moves.map((m) => m.from);
		return groupMigratableAttachments(paths, refs);
	}

	/** Count migratable attachments for a rule (in-memory index only). */
	countMigratableAttachments(rule: SharedFolderRule): number {
		return this.listMigratableAttachments(rule).length;
	}

	/** Count files currently in the shared inner attachment folder. */
	countSharedInnerAttachments(rule: SharedFolderRule): number {
		return this.app.vault.getFiles().filter((f) => isSharedInnerAttachment(f.path, rule))
			.length;
	}

	/**
	 * Move migratable attachments into the rule's attachment folder and update
	 * links to them. When `onlyPaths` is given, only those are moved (still
	 * subject to the usual eligibility rules).
	 */
	async migrateAttachments(
		rule: SharedFolderRule,
		onlyPaths?: Iterable<string>,
	): Promise<{ moved: number; failed: number }> {
		const plan = this.planFor(rule);
		if (!onlyPaths) return this.moveFilesUpdatingLinks(plan.moves);
		const allow = new Set([...onlyPaths].map((p) => normalizeFolderPath(p)));
		return this.moveFilesUpdatingLinks(
			plan.moves.filter((m) => allow.has(normalizeFolderPath(m.from))),
		);
	}

	/**
	 * Move shared-inner attachments back to wherever Obsidian's own setting
	 * would put them (used when unsharing). Asks Obsidian's original resolver,
	 * so `/attachments`, `./` and `./sub` vault settings all behave natively.
	 */
	async mergeAttachmentsBack(
		rule: SharedFolderRule,
	): Promise<{ moved: number; failed: number }> {
		const files = this.app.vault
			.getFiles()
			.filter((f) => isSharedInnerAttachment(f.path, rule))
			.sort((a, b) => a.path.localeCompare(b.path));
		const backlinks = this.backlinkIndex(new Set(files.map((f) => f.path)));
		const existing = lowercasePathSet(this.app.vault.getFiles().map((f) => f.path));
		const moves: MigrationMove[] = [];
		for (const file of files) {
			const notePath = backlinks.get(file.path)?.[0];
			const note = notePath ? this.app.vault.getAbstractFileByPath(notePath) : null;
			const suggested = this.originalGetAvailablePathForAttachments
				? await this.originalGetAvailablePathForAttachments(
						file.basename,
						file.extension,
						note instanceof TFile ? note : null,
					)
				: `attachments/${file.name}`;
			const folder = suggested.includes("/")
				? suggested.slice(0, suggested.lastIndexOf("/"))
				: "";
			const to = uniquePathInFolder(folder, file.name, existing);
			existing.add(to.toLowerCase());
			moves.push({ from: file.path, to });
		}
		return this.moveFilesUpdatingLinks(moves);
	}

	/**
	 * Move files and update every link to them, without Obsidian's "Update
	 * links?" prompt (which `fileManager.renameFile` shows once per file when
	 * "Automatically update internal links" is off — the default).
	 *
	 * Link occurrences are captured from the metadata cache *before* moving,
	 * then replaced by offset, one `vault.process` per affected note.
	 */
	private async moveFilesUpdatingLinks(
		moves: MigrationMove[],
	): Promise<{ moved: number; failed: number }> {
		if (moves.length === 0) return { moved: 0, failed: 0 };

		const fromSet = new Set(moves.map((m) => m.from));
		const pendingByNote = new Map<string, { ref: ReferenceCache; from: string }[]>();
		const sourceNotes = new Set([...this.backlinkIndex(fromSet).values()].flat());
		for (const notePath of sourceNotes) {
			const note = this.app.vault.getAbstractFileByPath(notePath);
			if (!(note instanceof TFile)) continue;
			const cache = this.app.metadataCache.getFileCache(note);
			const refs: ReferenceCache[] = [...(cache?.embeds ?? []), ...(cache?.links ?? [])];
			for (const ref of refs) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(
					getLinkpath(ref.link),
					notePath,
				);
				if (!dest || !fromSet.has(dest.path)) continue;
				const list = pendingByNote.get(notePath) ?? [];
				list.push({ ref, from: dest.path });
				pendingByNote.set(notePath, list);
			}
		}

		let moved = 0;
		let failed = 0;
		const movedFiles = new Map<string, TFile>();
		for (const { from, to } of moves) {
			const file = this.app.vault.getAbstractFileByPath(from);
			if (!(file instanceof TFile)) {
				failed += 1;
				continue;
			}
			try {
				const parent = to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : "";
				if (parent) await ensureFolder(this.app, parent);
				await this.app.vault.rename(file, to);
				movedFiles.set(from, file);
				moved += 1;
			} catch (err) {
				console.error("[shared-vault-utils] failed to move", from, "→", to, err);
				failed += 1;
			}
		}

		for (const [notePath, pending] of pendingByNote) {
			const note = this.app.vault.getAbstractFileByPath(notePath);
			if (!(note instanceof TFile)) continue;
			const edits: LinkEdit[] = [];
			for (const { ref, from } of pending) {
				const file = movedFiles.get(from);
				if (!file) continue;
				edits.push({
					start: ref.position.start.offset,
					end: ref.position.end.offset,
					original: ref.original,
					replacement: this.buildLink(file, notePath, ref),
				});
			}
			if (edits.length === 0) continue;
			try {
				await this.app.vault.process(note, (data) => {
					const result = applyLinkEdits(data, edits);
					if (result.skipped > 0) {
						console.warn(
							`[shared-vault-utils] ${result.skipped} link(s) in ${notePath} changed while moving; left as-is`,
						);
					}
					return result.content;
				});
			} catch (err) {
				console.error("[shared-vault-utils] failed to update links in", notePath, err);
			}
		}

		return { moved, failed };
	}

	/**
	 * Re-create a link to `file` from `sourcePath`, keeping the original's
	 * embed flag, style (wiki vs markdown), heading/block subpath, and alias.
	 */
	private buildLink(file: TFile, sourcePath: string, ref: ReferenceCache): string {
		const original = ref.original;
		const isEmbed = original.startsWith("!");
		const isWiki = original.slice(isEmbed ? 1 : 0).startsWith("[[");
		const { subpath } = parseLinktext(ref.link);

		let alias: string | undefined;
		if (isWiki) {
			const bar = original.indexOf("|");
			alias = bar >= 0 ? original.slice(bar + 1, -2) : undefined;
		} else {
			alias = ref.displayText ?? "";
		}

		const vault = this.app.vault as App["vault"] & {
			getConfig?: (key: string) => unknown;
		};
		const prefersMarkdown = vault.getConfig?.("useMarkdownLinks") === true;
		let link: string;
		if (isWiki !== prefersMarkdown) {
			link = this.app.fileManager.generateMarkdownLink(file, sourcePath, subpath, alias);
		} else {
			const linktext = this.app.metadataCache.fileToLinktext(file, sourcePath, false);
			link = isWiki
				? `[[${linktext}${subpath}${alias !== undefined ? `|${alias}` : ""}]]`
				: `[${alias ?? ""}](${encodeURI(linktext)}${subpath ? `#${encodeURI(subpath.slice(1))}` : ""})`;
		}
		return (isEmbed ? "!" : "") + link.replace(/^!/, "");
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
