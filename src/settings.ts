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
import {
	DEFAULT_SETTINGS,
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

		new Setting(containerEl)
			.setName("Attachment folder")
			.setDesc(
				`Relative to the shared folder. Default suggestion: ${suggestDefaultAttachmentFolder(this.app)}`,
			)
			.addText((text) =>
				text
					.setPlaceholder(suggestDefaultAttachmentFolder(this.app))
					.setValue(rule.attachmentFolder)
					.onChange(async (value) => {
						const next = normalizeFolderPath(value);
						if (!next) return;
						await this.plugin.updateSharedFolder(index, {
							...rule,
							attachmentFolder: next,
						});
					}),
			);

		const migration = new Setting(containerEl).setName("Existing attachments");

		const count = this.plugin.countMigratableAttachments(rule);
		if (count === 0) {
			migration.setDesc(
				"No attachments outside the inner attachment folder were found (including vault-default attachments linked from notes in this folder).",
			);
		} else {
			migration
				.setDesc(
					`Found ${count} attachment${count === 1 ? "" : "s"} outside the inner folder (in this shared tree or linked from its notes, e.g. still in the vault default attachments folder).`,
				)
				.addButton((btn) =>
					btn
						.setButtonText(
							count === 1
								? "Migrate 1 attachment"
								: `Migrate ${count} attachments`,
						)
						.setCta()
						.onClick(() => {
							void this.runMigration(index);
						}),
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

	private async runMigration(index: number): Promise<void> {
		const rule = this.plugin.settings.sharedFolders[index];
		if (!rule) return;
		try {
			const result = await this.plugin.migrateAttachments(rule);
			new Notice(
				`Shared Vault Utils: migrated ${result.moved} attachment${result.moved === 1 ? "" : "s"}${
					result.failed ? ` (${result.failed} failed — see console)` : ""
				}.`,
			);
			this.display();
		} catch (err) {
			console.error("[shared-vault-utils] migration failed", err);
			new Notice("Shared Vault Utils: migration failed (see console).");
		}
	}
}

export { DEFAULT_SETTINGS };
export type { SharedFolderRule };
