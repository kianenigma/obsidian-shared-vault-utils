import {
	FuzzySuggestModal,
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
				"No attachments outside the inner attachment folder were found in a quick index.",
			);
		} else {
			migration
				.setDesc(
					`In this folder there are already ${count} attachment${count === 1 ? "" : "s"} outside the inner attachment folder.`,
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

		new Setting(containerEl).addButton((btn) =>
			btn.setButtonText("Remove shared folder").onClick(async () => {
				await this.plugin.removeSharedFolder(index);
				this.display();
			}),
		);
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
				`Shared Vault Utils: found ${count} existing attachment${count === 1 ? "" : "s"} in ${folderPath}. Use Migrate in settings.`,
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
