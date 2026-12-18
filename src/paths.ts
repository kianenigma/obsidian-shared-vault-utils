/**
 * Pure path helpers for matching shared folders and building default
 * attachment folder names. Kept free of Obsidian types so unit tests can run
 * in Node without mocking the app.
 */

/** One shared folder and the attachment subfolder used inside it. */
export interface SharedFolderRule {
	/** Vault-relative path of the shared folder (no trailing slash). */
	folderPath: string;
	/**
	 * Attachment folder relative to `folderPath`. New attachments for notes
	 * under the shared folder land here.
	 */
	attachmentFolder: string;
}

export interface SharedVaultSettings {
	sharedFolders: SharedFolderRule[];
}

export const DEFAULT_SETTINGS: SharedVaultSettings = {
	sharedFolders: [],
};

/** Common markdown extensions we never treat as attachments. */
const MARKDOWN_EXTENSIONS = new Set(["md", "mdown", "markdown"]);

/**
 * Normalize a vault-relative folder path: trim, strip leading/trailing
 * slashes, collapse duplicate separators. Empty string means vault root.
 */
export function normalizeFolderPath(path: string): string {
	return path
		.trim()
		.replace(/\\/g, "/")
		.replace(/\/+/g, "/")
		.replace(/^\/+/, "")
		.replace(/\/+$/, "");
}

/**
 * True when `filePath` is inside `folderPath` (or is the folder itself).
 * Matching is path-segment aware so `Share` does not match `Shared/...`.
 */
export function isPathInsideFolder(filePath: string, folderPath: string): boolean {
	const file = normalizeFolderPath(filePath);
	const folder = normalizeFolderPath(folderPath);
	if (!folder) return true; // vault root covers everything
	if (!file) return false;
	return file === folder || file.startsWith(`${folder}/`);
}

/**
 * Pick the most specific (longest) shared-folder rule that covers `notePath`.
 * Returns null when the note is outside every configured shared folder.
 */
export function matchSharedFolder(
	notePath: string | null | undefined,
	rules: SharedFolderRule[],
): SharedFolderRule | null {
	if (!notePath) return null;
	let best: SharedFolderRule | null = null;
	let bestLen = -1;
	for (const rule of rules) {
		const folder = normalizeFolderPath(rule.folderPath);
		if (!folder) continue;
		if (!isPathInsideFolder(notePath, folder)) continue;
		if (folder.length > bestLen) {
			best = {
				folderPath: folder,
				attachmentFolder: normalizeFolderPath(rule.attachmentFolder),
			};
			bestLen = folder.length;
		}
	}
	return best;
}

/**
 * Absolute (vault-relative) destination folder for attachments of a matched rule.
 */
export function attachmentFolderAbsolute(rule: SharedFolderRule): string {
	const folder = normalizeFolderPath(rule.folderPath);
	const inner = normalizeFolderPath(rule.attachmentFolder);
	if (!inner) return folder;
	return `${folder}/${inner}`;
}

/**
 * Extract a usable folder basename from Obsidian's `attachmentFolderPath`
 * setting. Values look like `/attachments`, `./attachments`, or empty
 * (same folder as the note).
 */
export function vaultAttachmentFolderBasename(
	attachmentFolderPath: string | null | undefined,
): string {
	const raw = (attachmentFolderPath ?? "").trim();
	if (!raw || raw === "./" || raw === ".") return "attachments";
	const cleaned = normalizeFolderPath(raw.replace(/^\.\//, ""));
	if (!cleaned) return "attachments";
	const parts = cleaned.split("/");
	return parts[parts.length - 1] || "attachments";
}

/**
 * Resolve the vault-relative folder Obsidian would use as the default
 * attachment destination for a note, given the vault's attachmentFolderPath
 * setting (`/attachments`, `./foo`, `.`, …).
 */
export function resolveVaultDefaultAttachmentFolder(
	attachmentFolderPath: string | null | undefined,
	notePath: string | null | undefined,
): string {
	const raw = (attachmentFolderPath ?? "").trim();
	const noteDir = notePath
		? normalizeFolderPath(notePath).includes("/")
			? normalizeFolderPath(notePath).slice(
					0,
					normalizeFolderPath(notePath).lastIndexOf("/"),
				)
			: ""
		: "";

	if (!raw || raw === "." || raw === "./") {
		return noteDir;
	}
	if (raw.startsWith("./")) {
		const rel = normalizeFolderPath(raw.slice(2));
		return noteDir ? (rel ? `${noteDir}/${rel}` : noteDir) : rel;
	}
	return normalizeFolderPath(raw.replace(/^\//, ""));
}

/**
 * Default inner attachment folder: OS username + "_" + vault attachment basename.
 * Example: user `vkphomeagent`, vault setting `/attachments` → `vkphomeagent_attachments`.
 */
export function defaultAttachmentFolderName(
	username: string,
	vaultAttachmentFolderPath: string | null | undefined,
): string {
	const user = sanitizePathSegment(username) || "user";
	const base = sanitizePathSegment(
		vaultAttachmentFolderBasename(vaultAttachmentFolderPath),
	);
	return `${user}_${base}`;
}

/** Strip characters that are illegal in a single path segment. */
export function sanitizePathSegment(value: string): string {
	return value
		.trim()
		.replace(/[\\/:*?"<>|]+/g, "_")
		.replace(/\s+/g, "_")
		.replace(/^_+|_+$/g, "");
}

/**
 * Resolve a unique path under `destFolder` for `filename`, given the set of
 * paths that already exist. Mirrors Obsidian's "Pasted image", "Pasted image 1"
 * style when collisions happen.
 *
 * Prefer passing a `Set` of already-normalized, lowercased paths when calling
 * this in a loop — rebuilding from an iterable on every call is O(n) and makes
 * bulk migrate O(n²).
 */
export function uniquePathInFolder(
	destFolder: string,
	filename: string,
	existingPaths: Set<string> | Iterable<string>,
): string {
	const folder = normalizeFolderPath(destFolder);
	const existing =
		existingPaths instanceof Set
			? existingPaths
			: new Set(
					[...existingPaths].map((p) =>
						normalizeFolderPath(p).toLowerCase(),
					),
				);
	const lastDot = filename.lastIndexOf(".");
	const hasExt = lastDot > 0;
	const basename = hasExt ? filename.slice(0, lastDot) : filename;
	const ext = hasExt ? filename.slice(lastDot) : "";

	const candidate = (n: number): string => {
		const name = n === 0 ? `${basename}${ext}` : `${basename} ${n}${ext}`;
		return folder ? `${folder}/${name}` : name;
	};

	let n = 0;
	let path = candidate(0);
	while (existing.has(path.toLowerCase()) || existing.has(path)) {
		n += 1;
		path = candidate(n);
	}
	return path;
}

/** Build a lowercase path set for repeated `uniquePathInFolder` calls. */
export function lowercasePathSet(paths: Iterable<string>): Set<string> {
	return new Set(
		[...paths].map((p) => normalizeFolderPath(p).toLowerCase()),
	);
}

/** Split `name.ext` into basename + extension (no leading dot on ext). */
export function splitFilename(filename: string): { basename: string; extension: string } {
	const lastDot = filename.lastIndexOf(".");
	if (lastDot <= 0) return { basename: filename, extension: "" };
	return {
		basename: filename.slice(0, lastDot),
		extension: filename.slice(lastDot + 1),
	};
}

/** True when a file extension looks like an attachment (not markdown). */
export function isAttachmentExtension(extension: string): boolean {
	const ext = extension.toLowerCase().replace(/^\./, "");
	if (!ext) return false;
	return !MARKDOWN_EXTENSIONS.has(ext);
}

/**
 * Decide whether a vault file path counts as a "migratable attachment" for a
 * shared folder by location alone: under the shared folder, not markdown, and
 * not already inside the configured attachment subfolder.
 */
export function isMigratableAttachment(
	filePath: string,
	rule: SharedFolderRule,
): boolean {
	const folder = normalizeFolderPath(rule.folderPath);
	const file = normalizeFolderPath(filePath);
	if (!isPathInsideFolder(file, folder)) return false;

	const lastDot = file.lastIndexOf(".");
	if (lastDot < 0) return false;
	const ext = file.slice(lastDot + 1);
	if (!isAttachmentExtension(ext)) return false;

	const dest = attachmentFolderAbsolute(rule);
	if (isPathInsideFolder(file, dest)) return false;

	return true;
}

/**
 * True when an attachment should be pulled into the shared attachment folder:
 * either it sits under the shared folder outside the inner folder, or it is
 * linked from a shared note and currently lives elsewhere (e.g. the vault
 * default `attachments/` folder after a manual move).
 */
export function shouldMigrateAttachment(
	filePath: string,
	rule: SharedFolderRule,
	linkedFromSharedNote: boolean,
): boolean {
	const file = normalizeFolderPath(filePath);
	const lastDot = file.lastIndexOf(".");
	if (lastDot < 0) return false;
	if (!isAttachmentExtension(file.slice(lastDot + 1))) return false;

	const dest = attachmentFolderAbsolute(rule);
	if (isPathInsideFolder(file, dest)) return false;

	if (isMigratableAttachment(file, rule)) return true;
	return linkedFromSharedNote;
}

/**
 * Attachments currently inside the shared inner folder (candidates to merge
 * back to the vault default when unsharing).
 */
export function isSharedInnerAttachment(
	filePath: string,
	rule: SharedFolderRule,
): boolean {
	const file = normalizeFolderPath(filePath);
	const dest = attachmentFolderAbsolute(rule);
	if (!isPathInsideFolder(file, dest) || file === dest) return false;
	const lastDot = file.lastIndexOf(".");
	if (lastDot < 0) return false;
	return isAttachmentExtension(file.slice(lastDot + 1));
}

/**
 * Decide whether a newly created vault file should be auto-relocated into a
 * shared inner attachment folder.
 *
 * Used as a safety net for entry points that bypass the path resolvers
 * (file-explorer drops into the shared tree, downloads into the vault-default
 * attachment folder while a shared note is active, etc.).
 *
 * Returns the matching rule when relocation should happen, otherwise null.
 */
export function ruleForAutoRelocateOnCreate(
	filePath: string,
	activeNotePath: string | null | undefined,
	rules: SharedFolderRule[],
	vaultDefaultAttachmentFolder: string,
): SharedFolderRule | null {
	const rule = matchSharedFolder(activeNotePath, rules);
	if (!rule) return null;

	const file = normalizeFolderPath(filePath);
	const lastDot = file.lastIndexOf(".");
	if (lastDot < 0) return null;
	if (!isAttachmentExtension(file.slice(lastDot + 1))) return null;

	const dest = attachmentFolderAbsolute(rule);
	if (isPathInsideFolder(file, dest)) return null;

	const vaultDefault = normalizeFolderPath(vaultDefaultAttachmentFolder);
	const inVaultDefault =
		!!vaultDefault &&
		(file === vaultDefault || file.startsWith(`${vaultDefault}/`));
	const inSharedTree = isPathInsideFolder(file, rule.folderPath);

	if (!inVaultDefault && !inSharedTree) return null;
	return rule;
}

/**
 * Best-effort OS username for default folder naming. Works in Electron /
 * Node; falls back to `"user"` when nothing is available (e.g. some mobile
 * runtimes).
 */
export function detectOsUsername(
	env: NodeJS.ProcessEnv = typeof process !== "undefined" ? process.env : {},
): string {
	const fromEnv = env.USER || env.USERNAME || env.LOGNAME;
	if (fromEnv && fromEnv.trim()) return fromEnv.trim();
	return "user";
}
