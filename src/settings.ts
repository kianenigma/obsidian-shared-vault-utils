import {
	FuzzySuggestModal,
	Modal,
	Notice,
	PluginSettingTab,
	Setting,
	TFolder,
	type App,
} from "obsidian";

import type SharedVaultUtilsPlugin from "./main";
import type { MigratableGroup } from "./migrate";
import {
	DEFAULT_SETTINGS,
	attachmentFolderAbsolute,
	defaultAttachmentFolderName,
	detectOsUsername,
	normalizeFolderPath,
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
		this.setPlaceholder("Pick a folder to mark as shared…");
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
		contentEl.createEl("h2", { text: "Remove shared folder?" });
		contentEl.createEl("p", {
			text: `"${this.folderPath}" will no longer route new attachments into its inner folder.`,
		});

		if (this.innerCount > 0) {
			contentEl.createEl("p", {
				text: `There ${this.innerCount === 1 ? "is" : "are"} ${this.innerCount} attachment${this.innerCount === 1 ? "" : "s"} in the shared attachment folder. Merge ${this.innerCount === 1 ? "it" : "them"} back into your vault's default attachment folder?`,
			});
		}

		const row = contentEl.createDiv({ cls: "modal-button-container" });
		if (this.innerCount > 0) {
			new Setting(row).addButton((btn) =>
				btn
					.setButtonText(
						this.innerCount === 1
							? "Merge 1 attachment back & remove"
							: `Merge ${this.innerCount} attachments back & remove`,
					)
					.setCta()
					.onClick(() => {
						this.close();
						this.onChoice(true);
					}),
			);
			new Setting(row).addButton((btn) =>
				btn.setButtonText("Remove, leave attachments where they are").onClick(() => {
					this.close();
					this.onChoice(false);
				}),
			);
		} else {
			new Setting(row).addButton((btn) =>
				btn
					.setButtonText("Remove shared folder")
					.setCta()
					.onClick(() => {
						this.close();
						this.onChoice(false);
					}),
			);
		}
		new Setting(row).addButton((btn) =>
			btn.setButtonText("Cancel").onClick(() => {
				this.close();
			}),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

type ListRow =
	| { kind: "header"; group: MigratableGroup; height: number }
	| { kind: "item"; groupKey: string; path: string; height: number };

/** Selectable, note-grouped migrate picker — filterable + windowed for large sets. */
class MigratableAttachmentsModal extends Modal {
	private filter = "";
	private rows: ListRow[] = [];
	private readonly selected = new Set<string>();
	private headingEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private scroller: HTMLElement | null = null;
	private spacer: HTMLElement | null = null;
	private windowEl: HTMLElement | null = null;
	private migrateBtnEl: HTMLButtonElement | null = null;
	private readonly itemHeight = 30;
	private readonly headerHeight = 34;
	private readonly overscan = 6;
	private readonly totalCount: number;

	constructor(
		app: App,
		private readonly folderPath: string,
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
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("shared-vault-utils-migrate-modal");

		this.headingEl = contentEl.createEl("h2", {
			text: `Migrate attachments (${this.totalCount})`,
		});
		contentEl.createEl("p", {
			text: `Outside the inner attachment folder for "${this.folderPath}", or linked from notes there. Grouped by the note that references each file.`,
			cls: "setting-item-description",
		});

		new Setting(contentEl)
			.setName("Filter")
			.setDesc("Narrow by attachment path or note name.")
			.addText((text) =>
				text.setPlaceholder("e.g. Trip.md or .png").onChange((value) => {
					this.filter = value.trim().toLowerCase();
					this.applyFilter();
				}),
			);

		const bulk = contentEl.createDiv({
			cls: "shared-vault-utils-migrate-bulk",
		});
		new Setting(bulk)
			.setName("Selection")
			.addButton((btn) =>
				btn.setButtonText("Select all").onClick(() => {
					for (const group of this.groups) {
						for (const item of group.items) this.selected.add(item.path);
					}
					this.refreshSelectionUi();
					this.renderWindow();
				}),
			)
			.addButton((btn) =>
				btn.setButtonText("Select none").onClick(() => {
					this.selected.clear();
					this.refreshSelectionUi();
					this.renderWindow();
				}),
			);

		this.statusEl = contentEl.createEl("p", {
			cls: "setting-item-description shared-vault-utils-migrate-status",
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

		const actions = new Setting(contentEl);
		actions.addButton((btn) => {
			btn.setButtonText("Migrate selected")
				.setCta()
				.onClick(() => {
					const paths = [...this.selected];
					this.close();
					void this.onMigrate(paths);
				});
			this.migrateBtnEl = btn.buttonEl;
		});
		actions.addButton((btn) =>
			btn.setButtonText("Cancel").onClick(() => this.close()),
		);

		this.applyFilter();
	}

	onClose(): void {
		this.contentEl.empty();
		this.headingEl = null;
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
		const visibleItems = this.rows.filter((r) => r.kind === "item").length;
		if (this.headingEl) {
			this.headingEl.setText(
				`Migrate attachments (${selected} of ${this.totalCount} selected)`,
			);
		}
		if (this.statusEl) {
			this.statusEl.setText(
				this.filter
					? `Showing ${visibleItems} of ${this.totalCount} (filtered). ${selected} selected.`
					: `${this.totalCount} attachment${this.totalCount === 1 ? "" : "s"} in ${this.groups.length} group${this.groups.length === 1 ? "" : "s"}. ${selected} selected.`,
			);
		}
		if (this.migrateBtnEl) {
			this.migrateBtnEl.textContent =
				selected === 0
					? "Migrate selected"
					: selected === 1
						? "Migrate 1 selected"
						: `Migrate ${selected} selected`;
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
				this.renderItemRow(row.path);
			}
		}
	}

	private renderHeaderRow(group: MigratableGroup): void {
		if (!this.windowEl) return;
		const row = this.windowEl.createDiv({
			cls: "shared-vault-utils-list-row is-group-header",
		});
		row.setCssStyles({ height: `${this.headerHeight}px` });

		const state = this.groupSelectionState(group);
		const label = row.createEl("label", {
			cls: "shared-vault-utils-list-check",
		});
		const input = label.createEl("input", { type: "checkbox" });
		input.checked = state.all;
		input.indeterminate = state.some;
		input.addEventListener("change", () => {
			this.toggleGroup(group, input.checked);
		});

		const title = row.createSpan({ cls: "shared-vault-utils-group-title" });
		if (group.kind === "note") {
			title.createEl("code", { text: group.label });
		} else {
			title.setText(group.label);
		}
		row.createSpan({
			cls: "shared-vault-utils-group-count",
			text: String(group.items.length),
		});
	}

	private renderItemRow(path: string): void {
		if (!this.windowEl) return;
		const row = this.windowEl.createDiv({
			cls: "shared-vault-utils-list-row is-item",
		});
		row.setCssStyles({ height: `${this.itemHeight}px` });

		const label = row.createEl("label", {
			cls: "shared-vault-utils-list-check",
		});
		const input = label.createEl("input", { type: "checkbox" });
		input.checked = this.selected.has(path);
		input.addEventListener("change", () => {
			this.toggleItem(path, input.checked);
		});
		row.createEl("code", { text: path });
	}
}

function vaultPathDescription(rule: SharedFolderRule): DocumentFragment {
	const absolute = attachmentFolderAbsolute(rule);
	return createFragment((f) => {
		f.appendText("Vault path: ");
		f.createEl("code", { text: absolute || "(vault root)" });
	});
}

function existingAttachmentsDescription(
	paths: string[],
	exampleLimit = 5,
): DocumentFragment {
	return createFragment((f) => {
		const n = paths.length;
		f.appendText(
			n === 1
				? "1 attachment outside the inner folder (or linked from notes in this shared folder):"
				: `${n} attachments outside the inner folder (or linked from notes in this shared folder):`,
		);
		const list = f.createEl("ul", {
			cls: "shared-vault-utils-attachment-examples",
		});
		for (const path of paths.slice(0, exampleLimit)) {
			list.createEl("li").createEl("code", { text: path });
		}
		if (n > exampleLimit) {
			f.createEl("p", {
				text: `…and ${n - exampleLimit} more.`,
				cls: "setting-item-description",
			});
		}
	});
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
		groups,
		async (selected) => {
			if (selected.length === 0) {
				new Notice("Shared Vault Utils: no attachments selected.");
				return;
			}
			try {
				const result = await plugin.migrateAttachments(rule, selected);
				new Notice(
					`Shared Vault Utils: migrated ${result.moved} attachment${result.moved === 1 ? "" : "s"}${
						result.failed ? ` (${result.failed} failed — see console)` : ""
					}.`,
				);
				onDone?.();
			} catch (err) {
				console.error("[shared-vault-utils] migration failed", err);
				new Notice("Shared Vault Utils: migration failed (see console).");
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

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("p", {
			text: "Mark folders that are shared with someone else (for example via iCloud). New attachments for notes inside those folders go into an inner attachment folder they can see too.",
			cls: "setting-item-description",
		});

		new Setting(containerEl)
			.setName("Add shared folder")
			.setDesc("Pick a vault folder to treat as shared.")
			.addButton((btn) =>
				btn
					.setButtonText("Add folder")
					.setCta()
					.onClick(() => {
						this.promptAddFolder();
					}),
			);

		if (this.plugin.settings.sharedFolders.length === 0) {
			containerEl.createEl("p", {
				text: "No shared folders yet.",
				cls: "setting-item-description",
			});
			return;
		}

		for (let i = 0; i < this.plugin.settings.sharedFolders.length; i++) {
			this.renderRule(containerEl, i);
		}
	}

	private renderRule(containerEl: HTMLElement, index: number): void {
		const rule = this.plugin.settings.sharedFolders[index];
		if (!rule) return;

		new Setting(containerEl).setName(rule.folderPath).setHeading();

		const attachmentSetting = new Setting(containerEl)
			.setName("Attachment folder")
			.setDesc(vaultPathDescription(rule));

		attachmentSetting.addText((text) =>
			text
				.setPlaceholder(suggestDefaultAttachmentFolder(this.app))
				.setValue(rule.attachmentFolder)
				.onChange(async (value) => {
					const next = normalizeFolderPath(value);
					if (!next) return;
					const updated = { ...rule, attachmentFolder: next };
					await this.plugin.updateSharedFolder(index, updated);
					attachmentSetting.setDesc(vaultPathDescription(updated));
				}),
		);

		const groups = this.plugin.listMigratableAttachmentGroups(rule);
		const paths = groups.flatMap((g) => g.items.map((i) => i.path));
		const migration = new Setting(containerEl).setName("Existing attachments");

		if (paths.length === 0) {
			migration.setDesc(
				"No attachments outside the inner attachment folder were found (including vault-default attachments linked from notes in this folder).",
			);
		} else {
			migration.setDesc(existingAttachmentsDescription(paths, 5));
			const openPicker = () => {
				openMigratePicker(this.app, this.plugin, rule, () => this.display());
			};
			if (paths.length > 5) {
				migration.addButton((btn) =>
					btn.setButtonText(`Show all ${paths.length}`).onClick(openPicker),
				);
			} else {
				migration.addButton((btn) =>
					btn.setButtonText("Show list").onClick(openPicker),
				);
			}
			migration.addButton((btn) =>
				btn
					.setButtonText(
						paths.length === 1
							? "Migrate 1 attachment"
							: `Migrate ${paths.length} attachments`,
					)
					.setCta()
					.onClick(openPicker),
			);
		}

		new Setting(containerEl)
			.setName("Remove")
			.setDesc(
				"Stop routing new attachments here. You can merge existing shared attachments back to the vault default folder.",
			)
			.addButton((btn) =>
				btn.setButtonText("Remove shared folder").onClick(() => {
					this.promptRemoveFolder(index);
				}),
			);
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
					`Shared Vault Utils: merged ${result.moved} attachment${result.moved === 1 ? "" : "s"} back to the vault default folder.`,
				);
			}
			await this.plugin.removeSharedFolder(index);
			this.display();
		} catch (err) {
			console.error("[shared-vault-utils] unshare failed", err);
			new Notice("Shared Vault Utils: failed to remove shared folder (see console).");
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
				"Shared Vault Utils: no remaining folders to add (create one first).",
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
			new Notice("Shared Vault Utils: folder path cannot be empty.");
			return;
		}

		const abstract = this.app.vault.getAbstractFileByPath(folderPath);
		if (!(abstract instanceof TFolder)) {
			new Notice(
				`Shared Vault Utils: "${folderPath}" is not an existing folder.`,
			);
			return;
		}

		if (
			this.plugin.settings.sharedFolders.some(
				(r) => normalizeFolderPath(r.folderPath) === folderPath,
			)
		) {
			new Notice("Shared Vault Utils: that folder is already listed.");
			return;
		}

		const rule: SharedFolderRule = {
			folderPath,
			attachmentFolder: suggestDefaultAttachmentFolder(this.app),
		};
		await this.plugin.addSharedFolder(rule);
		this.display();

		const count = this.plugin.countMigratableAttachments(rule);
		if (count > 0) {
			new Notice(
				`Shared Vault Utils: found ${count} existing attachment${count === 1 ? "" : "s"} for ${folderPath}. Use Migrate in settings.`,
			);
		}
	}

}

export { DEFAULT_SETTINGS };
export type { SharedFolderRule };
