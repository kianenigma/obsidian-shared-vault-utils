import {
	FuzzySuggestModal,
	Modal,
	Notice,
	PluginSettingTab,
	TFolder,
	setIcon,
	type App,
	type Setting,
	type SettingDefinitionItem,
} from "obsidian";

import type SharedVaultUtilsPlugin from "./main";
import type { MigratableGroup } from "./migrate";
import {
	DEFAULT_SETTINGS,
	attachmentFolderAbsolute,
	defaultAttachmentFolderName,
	detectOsUsername,
	normalizeFolderPath,
	resolveVaultDefaultAttachmentFolder,
	type SharedFolderRule,
} from "./paths";

/**
 * Read Obsidian's vault-level attachment folder setting. Uses the internal
 * `vault.getConfig` seam when present; otherwise falls back to `"attachments"`.
 */
export function readVaultAttachmentFolderPath(app: App): string {
	const vault = app.vault as App["vault"] & {
		getConfig?: (key: string) => unknown;
	};
	const value = vault.getConfig?.("attachmentFolderPath");
	return typeof value === "string" ? value : "attachments";
}

export function suggestDefaultAttachmentFolder(app: App): string {
	return defaultAttachmentFolderName(
		detectOsUsername(),
		readVaultAttachmentFolderPath(app),
	);
}

class SharedFolderSuggestModal extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private readonly folders: string[],
		private readonly onChoose: (folderPath: string) => void,
	) {
		super(app);
		this.setPlaceholder("Which folder do you share?");
	}

	getItems(): string[] {
		return this.folders;
	}

	getItemText(item: string): string {
		return item;
	}

	onChooseItem(item: string): void {
		this.onChoose(item);
	}
}

/** Ask whether to merge shared-inner attachments back to the vault default. */
class UnshareConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly folderPath: string,
		private readonly innerCount: number,
		private readonly onChoice: (mergeBack: boolean) => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle("Stop sharing this folder?");
		const n = this.innerCount;

		const intro = contentEl.createEl("p");
		intro.appendText("New attachments for notes in ");
		intro.createEl("code", { text: this.folderPath });
		intro.appendText(" will go to your normal attachment folder again.");

		if (n > 0) {
			contentEl.createEl("p", {
				text: `Its shared attachment folder holds ${n} file${n === 1 ? "" : "s"}. Move ${n === 1 ? "it" : "them"} back to your normal attachment folder, or leave ${n === 1 ? "it" : "them"} where the other person can still see ${n === 1 ? "it" : "them"}.`,
				cls: "shared-vault-utils-muted",
			});
		}

		const row = contentEl.createDiv({ cls: "modal-button-container" });
		const button = (text: string, onClick: () => void, cta = false) => {
			const btn = row.createEl("button", { text });
			if (cta) btn.addClass("mod-cta");
			btn.addEventListener("click", onClick);
			return btn;
		};
		button("Cancel", () => this.close());
		if (n > 0) {
			button("Leave files, stop sharing", () => {
				this.close();
				this.onChoice(false);
			});
			button(
				`Move ${n} back, stop sharing`,
				() => {
					this.close();
					this.onChoice(true);
				},
				true,
			);
		} else {
			button(
				"Stop sharing",
				() => {
					this.close();
					this.onChoice(false);
				},
				true,
			).addClass("mod-warning");
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

type ListRow =
	| { kind: "header"; group: MigratableGroup; height: number }
	| { kind: "item"; groupKey: string; path: string; to?: string; height: number };

/** Selectable, note-grouped migrate picker — filterable + windowed for large sets. */
class MigratableAttachmentsModal extends Modal {
	private filter = "";
	private rows: ListRow[] = [];
	private readonly selected = new Set<string>();
	private statusEl: HTMLElement | null = null;
	private scroller: HTMLElement | null = null;
	private spacer: HTMLElement | null = null;
	private windowEl: HTMLElement | null = null;
	private migrateBtnEl: HTMLButtonElement | null = null;
	private readonly itemHeight = 50;
	private readonly headerHeight = 38;
	private readonly overscan = 6;
	private readonly totalCount: number;

	constructor(
		app: App,
		private readonly folderPath: string,
		private readonly destFolder: string,
		private readonly groups: MigratableGroup[],
		private readonly onMigrate: (paths: string[]) => void | Promise<void>,
	) {
		super(app);
		this.totalCount = groups.reduce((n, g) => n + g.items.length, 0);
		for (const group of groups) {
			for (const item of group.items) this.selected.add(item.path);
		}
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		contentEl.empty();
		modalEl.addClass("shared-vault-utils-migrate-modal");
		this.setTitle("Move into the shared folder");

		const intro = contentEl.createEl("p", { cls: "shared-vault-utils-muted" });
		intro.appendText("These attachments belong to notes in ");
		intro.createEl("code", { text: this.folderPath });
		intro.appendText(
			" but sit where the other person can't see them. Selected files move into ",
		);
		intro.createEl("code", { text: this.destFolder + "/" });
		intro.appendText(" and links are updated.");

		const toolbar = contentEl.createDiv({ cls: "shared-vault-utils-picker-toolbar" });
		const search = toolbar.createEl("input", {
			type: "search",
			placeholder: "Filter by file or note…",
			cls: "shared-vault-utils-picker-filter",
		});
		search.addEventListener("input", () => {
			this.filter = search.value.trim().toLowerCase();
			this.applyFilter();
		});
		const bulk = toolbar.createDiv({ cls: "shared-vault-utils-picker-bulk" });
		const link = (text: string, onClick: () => void) => {
			const a = bulk.createEl("button", { text, cls: "clickable-icon" });
			a.addEventListener("click", onClick);
		};
		link("Select all", () => {
			for (const group of this.groups) {
				for (const item of group.items) this.selected.add(item.path);
			}
			this.refreshSelectionUi();
			this.renderWindow();
		});
		link("Select none", () => {
			this.selected.clear();
			this.refreshSelectionUi();
			this.renderWindow();
		});

		this.scroller = contentEl.createDiv({
			cls: "shared-vault-utils-attachment-list",
		});
		this.spacer = this.scroller.createDiv({
			cls: "shared-vault-utils-list-spacer",
		});
		this.windowEl = this.scroller.createDiv({
			cls: "shared-vault-utils-list-window",
		});
		this.scroller.addEventListener("scroll", () => this.renderWindow());

		const footer = contentEl.createDiv({ cls: "shared-vault-utils-picker-footer" });
		this.statusEl = footer.createDiv({
			cls: "shared-vault-utils-muted shared-vault-utils-migrate-status",
		});
		const buttons = footer.createDiv({ cls: "modal-button-container" });
		const cancel = buttons.createEl("button", { text: "Cancel" });
		cancel.addEventListener("click", () => this.close());
		this.migrateBtnEl = buttons.createEl("button", { cls: "mod-cta" });
		this.migrateBtnEl.addEventListener("click", () => {
			const paths = [...this.selected];
			if (paths.length === 0) return;
			this.close();
			void this.onMigrate(paths);
		});

		this.applyFilter();
		window.setTimeout(() => search.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
		this.statusEl = null;
		this.scroller = null;
		this.spacer = null;
		this.windowEl = null;
		this.migrateBtnEl = null;
	}

	private applyFilter(): void {
		const q = this.filter;
		this.rows = [];
		for (const group of this.groups) {
			const items = q
				? group.items.filter(
						(item) =>
							item.path.toLowerCase().includes(q) ||
							(item.to?.toLowerCase().includes(q) ?? false) ||
							group.label.toLowerCase().includes(q) ||
							item.notePaths.some((n) => n.toLowerCase().includes(q)),
					)
				: group.items;
			if (items.length === 0) continue;
			this.rows.push({
				kind: "header",
				group: { ...group, items },
				height: this.headerHeight,
			});
			for (const item of items) {
				this.rows.push({
					kind: "item",
					groupKey: group.key,
					path: item.path,
					to: item.to,
					height: this.itemHeight,
				});
			}
		}

		if (this.scroller) this.scroller.scrollTop = 0;
		this.refreshSelectionUi();
		window.requestAnimationFrame(() => this.renderWindow());
	}

	private refreshSelectionUi(): void {
		const selected = this.selected.size;
		const total = this.totalCount;
		if (this.statusEl) {
			const visible = this.rows.filter((r) => r.kind === "item").length;
			this.statusEl.setText(
				this.filter
					? `${visible} of ${total} shown · ${selected} selected`
					: `${selected} of ${total} selected`,
			);
		}
		if (this.migrateBtnEl) {
			this.migrateBtnEl.setText(
				selected === 0
					? "Nothing selected"
					: `Move ${selected} file${selected === 1 ? "" : "s"}`,
			);
			this.migrateBtnEl.disabled = selected === 0;
		}
	}

	private groupSelectionState(group: MigratableGroup): {
		all: boolean;
		some: boolean;
	} {
		let selected = 0;
		for (const item of group.items) {
			if (this.selected.has(item.path)) selected += 1;
		}
		return {
			all: selected === group.items.length && group.items.length > 0,
			some: selected > 0 && selected < group.items.length,
		};
	}

	private toggleGroup(group: MigratableGroup, checked: boolean): void {
		for (const item of group.items) {
			if (checked) this.selected.add(item.path);
			else this.selected.delete(item.path);
		}
		this.refreshSelectionUi();
		this.renderWindow();
	}

	private toggleItem(path: string, checked: boolean): void {
		if (checked) this.selected.add(path);
		else this.selected.delete(path);
		this.refreshSelectionUi();
		this.renderWindow();
	}

	/** Binary-search the first visible row given cumulative heights. */
	private rowIndexAtOffset(offset: number): number {
		let y = 0;
		for (let i = 0; i < this.rows.length; i++) {
			const h = this.rows[i]!.height;
			if (y + h > offset) return i;
			y += h;
		}
		return Math.max(0, this.rows.length - 1);
	}

	private totalHeight(): number {
		let h = 0;
		for (const row of this.rows) h += row.height;
		return h;
	}

	private offsetOfRow(index: number): number {
		let y = 0;
		for (let i = 0; i < index; i++) y += this.rows[i]!.height;
		return y;
	}

	/** Render only the visible slice so thousands of rows stay responsive. */
	private renderWindow(): void {
		if (!this.scroller || !this.spacer || !this.windowEl) return;
		const totalH = this.totalHeight();
		const viewport = this.scroller.clientHeight || 320;
		const scrollTop = this.scroller.scrollTop;
		let start = this.rowIndexAtOffset(Math.max(0, scrollTop));
		start = Math.max(0, start - this.overscan);
		let end = start;
		let covered = this.offsetOfRow(start);
		while (end < this.rows.length && covered < scrollTop + viewport) {
			covered += this.rows[end]!.height;
			end += 1;
		}
		end = Math.min(this.rows.length, end + this.overscan);

		this.spacer.setCssStyles({ height: `${totalH}px` });
		this.windowEl.setCssStyles({
			transform: `translateY(${this.offsetOfRow(start)}px)`,
		});
		this.windowEl.empty();

		for (let i = start; i < end; i++) {
			const row = this.rows[i];
			if (!row) continue;
			if (row.kind === "header") {
				this.renderHeaderRow(row.group);
			} else {
				this.renderItemRow(row.path, row.to);
			}
		}
	}

	private renderHeaderRow(group: MigratableGroup): void {
		if (!this.windowEl) return;
		const row = this.windowEl.createEl("label", {
			cls: "shared-vault-utils-list-row is-group-header",
		});
		row.setCssStyles({ height: `${this.headerHeight}px` });

		const state = this.groupSelectionState(group);
		const input = row.createEl("input", { type: "checkbox" });
		input.checked = state.all;
		input.indeterminate = state.some;
		input.addEventListener("change", () => {
			this.toggleGroup(group, input.checked);
		});

		const icon = row.createSpan({ cls: "shared-vault-utils-row-icon" });
		setIcon(
			icon,
			group.kind === "note" ? "file-text" : group.kind === "multi" ? "files" : "unlink",
		);
		const title = row.createSpan({ cls: "shared-vault-utils-group-title" });
		if (group.kind === "note") {
			renderPath(title, group.label.replace(/\.md$/i, ""));
		} else {
			title.setText(group.label);
		}
		row.createSpan({
			cls: "shared-vault-utils-group-count",
			text: String(group.items.length),
		});
	}

	/** One file: its current path, and underneath where it will be moved to. */
	private renderItemRow(path: string, to: string | undefined): void {
		if (!this.windowEl) return;
		const row = this.windowEl.createEl("label", {
			cls: "shared-vault-utils-list-row is-item",
		});
		row.setCssStyles({ height: `${this.itemHeight}px` });
		const input = row.createEl("input", { type: "checkbox" });
		input.checked = this.selected.has(path);
		input.addEventListener("change", () => {
			this.toggleItem(path, input.checked);
		});
		const paths = row.createDiv({ cls: "shared-vault-utils-move-paths" });
		renderPath(paths.createDiv({ cls: "shared-vault-utils-path" }), path);
		if (to) {
			const dest = paths.createDiv({ cls: "shared-vault-utils-path is-dest" });
			setIcon(dest.createSpan({ cls: "shared-vault-utils-dest-icon" }), "corner-down-right");
			renderPath(dest, to);
		}
		row.setAttr("title", to ? `${path}\n→ ${to}` : path);
	}
}

/** Render `dir/name` with the directory muted so the file name reads first. */
function renderPath(el: HTMLElement, path: string): void {
	const slash = path.lastIndexOf("/");
	if (slash >= 0) {
		el.createSpan({ cls: "shared-vault-utils-path-dir", text: path.slice(0, slash + 1) });
	}
	el.createSpan({ cls: "shared-vault-utils-path-name", text: path.slice(slash + 1) });
}

/** Open the selectable migrate picker (used by settings + CLI/commands). */
export function openMigratePicker(
	app: App,
	plugin: SharedVaultUtilsPlugin,
	rule: SharedFolderRule,
	onDone?: () => void,
): void {
	const groups = plugin.listMigratableAttachmentGroups(rule);
	new MigratableAttachmentsModal(
		app,
		rule.folderPath,
		attachmentFolderAbsolute(rule),
		groups,
		async (selected) => {
			const notice = new Notice(`Moving ${selected.length} attachment${selected.length === 1 ? "" : "s"}…`, 0);
			try {
				const result = await plugin.migrateAttachments(rule, selected);
				notice.hide();
				new Notice(
					`Moved ${result.moved} attachment${result.moved === 1 ? "" : "s"} into ${attachmentFolderAbsolute(rule)}.${
						result.failed ? ` ${result.failed} could not be moved; see the developer console.` : ""
					}`,
				);
				onDone?.();
			} catch (err) {
				notice.hide();
				console.error("[shared-vault-utils] migration failed", err);
				new Notice("Moving attachments failed; see the developer console.");
			}
		},
	).open();
}

export class SharedVaultSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: SharedVaultUtilsPlugin,
	) {
		super(app, plugin);
	}

	/** Element the card UI currently renders into (see {@link refresh}). */
	private root: HTMLElement | null = null;

	/**
	 * Obsidian 1.13+: one custom-rendered item, so the tab shows up in settings
	 * search while keeping the card UI. Older versions call {@link display}.
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: "Shared folders",
				desc: "Folders you share with someone else, and where their attachments go.",
				aliases: ["attachments", "attachment folder", "shared", "iCloud", "move attachments"],
				render: (setting: Setting) => {
					setting.settingEl.empty();
					setting.settingEl.addClass("shared-vault-utils-host");
					this.root = setting.settingEl;
					this.refresh();
				},
			},
		];
	}

	display(): void {
		this.containerEl.empty();
		this.root = this.containerEl.createDiv();
		this.refresh();
	}

	/** Re-render the card UI in place (works for both rendering paths). */
	private refresh(): void {
		const containerEl = this.root;
		if (!containerEl) return;
		containerEl.empty();
		containerEl.addClass("shared-vault-utils-settings");

		const intro = containerEl.createDiv({ cls: "shared-vault-utils-intro" });
		intro.createEl("p", {
			text: "For folders you share with someone else, new attachments go into a folder inside the shared one, so they can see them too.",
		});
		const fallback = intro.createEl("p", { cls: "shared-vault-utils-muted" });
		const vaultDefault = resolveVaultDefaultAttachmentFolder(
			readVaultAttachmentFolderPath(this.app),
			null,
		);
		fallback.appendText("Everywhere else keeps your normal attachment folder: ");
		fallback.createEl("code", {
			text: vaultDefault ? `${vaultDefault}/` : "next to the note",
		});

		const rules = this.plugin.settings.sharedFolders;
		const list = containerEl.createDiv({ cls: "shared-vault-utils-rules" });
		if (rules.length === 0) {
			const empty = list.createDiv({ cls: "shared-vault-utils-empty" });
			setIcon(empty.createDiv({ cls: "shared-vault-utils-empty-icon" }), "folder-symlink");
			empty.createEl("p", { text: "No shared folders yet." });
			empty.createEl("p", {
				text: "Pick the folder you share, for example over iCloud, to start routing its attachments.",
				cls: "shared-vault-utils-muted",
			});
		}
		for (let i = 0; i < rules.length; i++) {
			this.renderRule(list, i);
		}

		const add = containerEl.createDiv({ cls: "shared-vault-utils-add" });
		const addBtn = add.createEl("button", {
			text: rules.length === 0 ? "Choose a shared folder" : "Add another shared folder",
			cls: rules.length === 0 ? "mod-cta" : "",
		});
		addBtn.prepend(createSpan({ cls: "shared-vault-utils-btn-icon" }, (s) => setIcon(s, "plus")));
		addBtn.addEventListener("click", () => this.promptAddFolder());
	}

	private renderRule(parent: HTMLElement, index: number): void {
		const rule = this.plugin.settings.sharedFolders[index];
		if (!rule) return;

		const card = parent.createDiv({ cls: "shared-vault-utils-rule" });

		// Header: the shared folder and a quiet remove action.
		const head = card.createDiv({ cls: "shared-vault-utils-rule-head" });
		setIcon(head.createSpan({ cls: "shared-vault-utils-rule-icon" }), "folder-sync");
		head.createSpan({ cls: "shared-vault-utils-rule-name", text: rule.folderPath });
		const remove = head.createEl("button", {
			cls: "clickable-icon shared-vault-utils-rule-remove",
			attr: { "aria-label": "Stop sharing this folder" },
		});
		setIcon(remove, "trash-2");
		remove.addEventListener("click", () => this.promptRemoveFolder(index));

		// Route: the final vault path, with the inner folder editable in place.
		const route = card.createDiv({ cls: "shared-vault-utils-route" });
		route.createDiv({ cls: "shared-vault-utils-route-label", text: "New attachments go to" });
		const path = route.createEl("label", { cls: "shared-vault-utils-route-path" });
		path.createSpan({ cls: "shared-vault-utils-path-dir", text: `${rule.folderPath}/` });
		const input = path.createEl("input", {
			type: "text",
			value: rule.attachmentFolder,
			attr: {
				"aria-label": "Attachment folder inside the shared folder",
				spellcheck: "false",
				placeholder: suggestDefaultAttachmentFolder(this.app),
			},
		});
		path.createSpan({ cls: "shared-vault-utils-path-dir", text: "/" });
		const hint = route.createDiv({ cls: "shared-vault-utils-route-hint" });
		const sizeInput = () => {
			input.setCssStyles({ width: `calc(${Math.max(input.value.length, 8)}ch + 4px)` });
		};
		sizeInput();
		const showHint = (error: string | null) => {
			hint.toggleClass("is-error", !!error);
			hint.setText(
				error ??
					"Named after you, so each person sharing the folder keeps their own.",
			);
		};
		showHint(null);
		input.addEventListener("input", () => {
			sizeInput();
			const next = normalizeFolderPath(input.value);
			if (!next) return showHint("Enter a folder name.");
			if (/[\\:*?"<>|]/.test(next)) {
				return showHint("Folder names can't contain \\ : * ? \" < > |");
			}
			showHint(null);
			void this.plugin.updateSharedFolder(index, { ...rule, attachmentFolder: next });
		});
		// Re-scan once editing is done: a new name changes what counts as outside.
		input.addEventListener("change", () => this.refresh());

		this.renderStatus(card, rule);
	}

	private renderStatus(card: HTMLElement, rule: SharedFolderRule): void {
		const groups = this.plugin.listMigratableAttachmentGroups(rule);
		const paths = groups.flatMap((g) => g.items.map((i) => i.path));
		const status = card.createDiv({ cls: "shared-vault-utils-status" });

		if (paths.length === 0) {
			status.addClass("is-clean");
			setIcon(status.createSpan({ cls: "shared-vault-utils-status-icon" }), "check");
			status.createSpan({
				text: "All attachments of these notes are in the shared folder.",
			});
			return;
		}

		status.addClass("is-pending");
		const top = status.createDiv({ cls: "shared-vault-utils-status-top" });
		setIcon(top.createSpan({ cls: "shared-vault-utils-status-icon" }), "image-off");
		const n = paths.length;
		top.createSpan({
			cls: "shared-vault-utils-status-text",
			text: `${n} attachment${n === 1 ? " is" : "s are"} outside the shared folder`,
		});
		const open = () =>
			openMigratePicker(this.app, this.plugin, rule, () => this.refresh());
		const cta = top.createEl("button", { text: "Review and move…", cls: "mod-cta" });
		cta.addEventListener("click", open);

		const examples = status.createDiv({ cls: "shared-vault-utils-examples" });
		for (const p of paths.slice(0, 5)) {
			const chip = examples.createSpan({ cls: "shared-vault-utils-chip", attr: { title: p } });
			renderPath(chip, p);
		}
		if (n > 5) {
			const more = examples.createEl("button", {
				cls: "shared-vault-utils-chip is-more",
				text: `+${n - 5} more`,
			});
			more.addEventListener("click", open);
		}
	}

	private promptRemoveFolder(index: number): void {
		const rule = this.plugin.settings.sharedFolders[index];
		if (!rule) return;
		const innerCount = this.plugin.countSharedInnerAttachments(rule);
		new UnshareConfirmModal(this.app, rule.folderPath, innerCount, (mergeBack) => {
			void this.finishRemove(index, mergeBack);
		}).open();
	}

	private async finishRemove(index: number, mergeBack: boolean): Promise<void> {
		const rule = this.plugin.settings.sharedFolders[index];
		if (!rule) return;
		try {
			if (mergeBack) {
				const result = await this.plugin.mergeAttachmentsBack(rule);
				new Notice(
					`Moved ${result.moved} attachment${result.moved === 1 ? "" : "s"} back to your normal attachment folder.`,
				);
			}
			await this.plugin.removeSharedFolder(index);
			this.refresh();
		} catch (err) {
			console.error("[shared-vault-utils] unshare failed", err);
			new Notice("Could not stop sharing the folder; see the developer console.");
		}
	}

	private promptAddFolder(): void {
		const already = new Set(
			this.plugin.settings.sharedFolders.map((r) =>
				normalizeFolderPath(r.folderPath),
			),
		);
		const folders = this.app.vault
			.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder)
			.map((f) => f.path)
			.filter((p) => p && p !== "/" && !already.has(normalizeFolderPath(p)))
			.sort((a, b) => a.localeCompare(b));

		if (folders.length === 0) {
			new Notice(
				"Every folder is already shared. Create a folder first.",
			);
			return;
		}

		new SharedFolderSuggestModal(this.app, folders, (picked) => {
			void this.addFolder(picked);
		}).open();
	}

	private async addFolder(picked: string): Promise<void> {
		const folderPath = normalizeFolderPath(picked);
		if (!folderPath) {
			new Notice("Folder path cannot be empty.");
			return;
		}

		const abstract = this.app.vault.getAbstractFileByPath(folderPath);
		if (!(abstract instanceof TFolder)) {
			new Notice(
				`"${folderPath}" is not an existing folder.`,
			);
			return;
		}

		if (
			this.plugin.settings.sharedFolders.some(
				(r) => normalizeFolderPath(r.folderPath) === folderPath,
			)
		) {
			new Notice("That folder is already shared.");
			return;
		}

		const rule: SharedFolderRule = {
			folderPath,
			attachmentFolder: suggestDefaultAttachmentFolder(this.app),
		};
		await this.plugin.addSharedFolder(rule);
		this.refresh();

		const count = this.plugin.countMigratableAttachments(rule);
		if (count > 0) {
			new Notice(
				`${count} attachment${count === 1 ? "" : "s"} of ${folderPath} ${count === 1 ? "is" : "are"} outside the shared folder. Use "Review and move" to bring ${count === 1 ? "it" : "them"} in.`,
			);
		}
	}

}

export { DEFAULT_SETTINGS };
export type { SharedFolderRule };
