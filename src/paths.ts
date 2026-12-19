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

/**
 * Extensions that are Obsidian documents rather than attachments: markdown,
 * canvases and bases live beside notes on purpose and must never be moved
 * into an attachment folder.
 */
const NON_ATTACHMENT_EXTENSIONS = new Set([
	"md",
	"mdown",
	"markdown",
	"canvas",
	"base",
]);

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
 * Default inner attachment folder: vault attachment basename + "_" + OS username.
 * Example: user `vkphomeagent`, vault setting `/attachments` → `attachments_vkphomeagent`.
 */
export function defaultAttachmentFolderName(
	username: string,
	vaultAttachmentFolderPath: string | null | undefined,
): string {
	const user = sanitizePathSegment(username) || "user";
	const base = sanitizePathSegment(
		vaultAttachmentFolderBasename(vaultAttachmentFolderPath),
	);
	return `${base}_${user}`;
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

/** True when a file extension looks like an attachment (not a note/canvas/base). */
export function isAttachmentExtension(extension: string): boolean {
	const ext = extension.toLowerCase().replace(/^\./, "");
	if (!ext) return false;
	return !NON_ATTACHMENT_EXTENSIONS.has(ext);
}

function hasAttachmentExtension(filePath: string): boolean {
	const name = filePath.slice(filePath.lastIndexOf("/") + 1);
	const lastDot = name.lastIndexOf(".");
	if (lastDot <= 0) return false;
	return isAttachmentExtension(name.slice(lastDot + 1));
}

/**
 * True when a folder name looks like *another person's* inner attachment
 * folder: same shape as mine (`{base}_{user}`), different user.
 *
 * Example: my folder is `attachments_kian` → `attachments_alice` is a peer
 * folder. Peers' files must never be pulled into my folder: they are already
 * shared, and moving them would break the other person's vault layout.
 *
 * The older `{user}_{base}` naming (`alice_attachments`) is recognized too, so
 * a peer on an earlier version, or a mix of both, stays protected.
 */
export function isPeerAttachmentFolderName(
	segment: string,
	rule: SharedFolderRule,
): boolean {
	const inner = normalizeFolderPath(rule.attachmentFolder);
	const mine = inner.slice(inner.lastIndexOf("/") + 1).toLowerCase();
	const s = segment.toLowerCase();
	if (!s || s === mine) return false;
	const first = mine.indexOf("_");
	if (first < 0) return false;
	// Either end of my name may be the shared base (`attachments`).
	const bases = new Set([mine.slice(0, first), mine.slice(mine.lastIndexOf("_") + 1)]);
	for (const base of bases) {
		if (!base) continue;
		if (s.length > base.length + 1 && (s.startsWith(`${base}_`) || s.endsWith(`_${base}`))) {
			return true;
		}
	}
	return false;
}

/** True when `filePath` sits inside a peer attachment folder of the rule's tree. */
export function isInsidePeerAttachmentFolder(
	filePath: string,
	rule: SharedFolderRule,
): boolean {
	const folder = normalizeFolderPath(rule.folderPath);
	const file = normalizeFolderPath(filePath);
	if (!isPathInsideFolder(file, folder) || file === folder) return false;
	const rel = folder ? file.slice(folder.length + 1) : file;
	const dirs = rel.split("/").slice(0, -1);
	return dirs.some((d) => isPeerAttachmentFolderName(d, rule));
}

/**
 * Location-only check: an attachment under the shared folder, outside my
 * inner folder, not in a nested shared folder (that rule owns it), and not in
 * a peer's attachment folder.
 */
export function isMigratableAttachment(
	filePath: string,
	rule: SharedFolderRule,
	rules: SharedFolderRule[] = [rule],
): boolean {
	const folder = normalizeFolderPath(rule.folderPath);
	const file = normalizeFolderPath(filePath);
	if (!isPathInsideFolder(file, folder)) return false;
	if (!hasAttachmentExtension(file)) return false;
	if (isPathInsideFolder(file, attachmentFolderAbsolute(rule))) return false;
	if (!ownsPath(file, rule, rules)) return false;
	if (isInsidePeerAttachmentFolder(file, rule)) return false;
	return true;
}

/** True when `rule` is the most specific shared rule covering `filePath`. */
function ownsPath(
	filePath: string,
	rule: SharedFolderRule,
	rules: SharedFolderRule[],
): boolean {
	const owner = matchSharedFolder(filePath, rules);
	return (
		!!owner &&
		normalizeFolderPath(owner.folderPath) === normalizeFolderPath(rule.folderPath)
	);
}

/**
 * True when an attachment should be pulled into the shared attachment folder:
 * either it sits in the shared tree (see {@link isMigratableAttachment}), or
 * it is linked from a note of this shared folder and currently lives outside
 * every shared folder (e.g. the vault-default `attachments/` folder after a
 * manual move). Files inside *other* shared folders are left alone so they
 * stay visible to that folder's peers.
 */
export function shouldMigrateAttachment(
	filePath: string,
	rule: SharedFolderRule,
	linkedFromSharedNote: boolean,
	rules: SharedFolderRule[] = [rule],
): boolean {
	const file = normalizeFolderPath(filePath);
	if (!hasAttachmentExtension(file)) return false;
	if (isPathInsideFolder(file, attachmentFolderAbsolute(rule))) return false;
	if (isPathInsideFolder(file, rule.folderPath)) {
		return isMigratableAttachment(file, rule, rules);
	}
	if (matchSharedFolder(file, rules)) return false;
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
	return hasAttachmentExtension(file);
}

/**
 * Create safety net decision. A file that was written without asking our
 * path resolvers (another plugin, a sync client, a phone without the plugin)
 * is relocated only when *all* of these hold:
 *
 * - it is an attachment and lives outside every shared folder (anything
 *   already in a shared tree is visible to peers — leave it where the user or
 *   peer put it);
 * - notes link to it, and every linking note that is in a shared folder
 *   belongs to the same rule (ambiguous → do nothing).
 *
 * Merely *being created while a shared note is open* is not enough: that
 * would hijack private attachments arriving via sync.
 */
export function ruleForLinkedNewAttachment(
	filePath: string,
	linkingNotePaths: Iterable<string>,
	rules: SharedFolderRule[],
): SharedFolderRule | null {
	const file = normalizeFolderPath(filePath);
	if (!hasAttachmentExtension(file)) return null;
	if (matchSharedFolder(file, rules)) return null;

	let found: SharedFolderRule | null = null;
	for (const note of linkingNotePaths) {
		const rule = matchSharedFolder(note, rules);
		if (!rule) continue;
		if (found && found.folderPath !== rule.folderPath) return null;
		found = rule;
	}
	return found;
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
