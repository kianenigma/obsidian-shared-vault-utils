/**
 * Pure migration planning: given vault file paths / link evidence and a shared
 * folder rule, produce move plans. Obsidian I/O stays in main.ts so this stays
 * unit-testable.
 */

import {
	attachmentFolderAbsolute,
	isSharedInnerAttachment,
	normalizeFolderPath,
	shouldMigrateAttachment,
	uniquePathInFolder,
	type SharedFolderRule,
} from "./paths";

export interface MigrationMove {
	from: string;
	to: string;
}

export interface MigrationPlan {
	moves: MigrationMove[];
	/** Count of migratable attachments (same as moves.length before execution). */
	count: number;
}

/**
 * Build a conflict-free move plan into the shared inner attachment folder.
 *
 * `linkedAttachmentPaths` are vault paths of attachments referenced by notes
 * inside the shared folder (resolved via the metadata cache). That catches
 * files that live in the vault-default `attachments/` folder after a paste
 * bypass or a manual move — not only files physically under the shared tree.
 */
export function planMigration(
	allFilePaths: string[],
	rule: SharedFolderRule,
	linkedAttachmentPaths: Iterable<string> = [],
): MigrationPlan {
	const destFolder = attachmentFolderAbsolute(rule);
	const existing = new Set(allFilePaths.map((p) => normalizeFolderPath(p)));
	const linked = new Set(
		[...linkedAttachmentPaths].map((p) => normalizeFolderPath(p)),
	);
	const moves: MigrationMove[] = [];

	const candidates = allFilePaths
		.filter((p) => shouldMigrateAttachment(p, rule, linked.has(normalizeFolderPath(p))))
		.sort((a, b) => a.localeCompare(b));

	for (const from of candidates) {
		const filename = from.includes("/")
			? from.slice(from.lastIndexOf("/") + 1)
			: from;
		const to = uniquePathInFolder(destFolder, filename, existing);
		existing.add(to);
		moves.push({ from, to });
	}

	return { moves, count: moves.length };
}

/**
 * Plan moves from the shared inner attachment folder back into the vault's
 * default attachment folder (used when unsharing a folder).
 */
export function planMergeBack(
	allFilePaths: string[],
	rule: SharedFolderRule,
	vaultDefaultAttachmentFolder: string,
): MigrationPlan {
	const destFolder = normalizeFolderPath(vaultDefaultAttachmentFolder);
	const existing = new Set(allFilePaths.map((p) => normalizeFolderPath(p)));
	const moves: MigrationMove[] = [];

	const candidates = allFilePaths
		.filter((p) => isSharedInnerAttachment(p, rule))
		.sort((a, b) => a.localeCompare(b));

	for (const from of candidates) {
		const filename = from.includes("/")
			? from.slice(from.lastIndexOf("/") + 1)
			: from;
		const to = uniquePathInFolder(destFolder, filename, existing);
		existing.add(to);
		moves.push({ from, to });
	}

	return { moves, count: moves.length };
}

/**
 * Rewrite markdown/wiki links that pointed at a moved attachment.
 * Handles:
 * - `[[old.png]]` / `[[folder/old.png]]` / `[[old.png|alias]]`
 * - `![[...]]` embeds
 * - `[text](old.png)` / `[text](folder/old.png)` markdown links
 *
 * Relative and vault-absolute path forms of `from` are rewritten to a path
 * relative to `noteDir` when possible, otherwise the vault-absolute `to`.
 */
export function rewriteLinksForMove(
	content: string,
	from: string,
	to: string,
	noteDir: string,
): string {
	const fromNorm = normalizeFolderPath(from);
	const toNorm = normalizeFolderPath(to);
	const fromName = basename(fromNorm);
	const toRelative = relativePath(noteDir, toNorm);

	const candidates = linkTargetsFor(fromNorm);

	let result = content;

	// Wikilinks / embeds: [[path]] or [[path|alias]]
	result = result.replace(
		/(!?\[\[)([^\]|#]+)((?:#[^\]|]*)?)((?:\|[^\]]*)?)(\]\])/g,
		(match, open: string, target: string, hash: string, alias: string, close: string) => {
			const cleaned = normalizeFolderPath(target.trim());
			if (!candidates.has(cleaned) && cleaned !== fromName) return match;
			const newTarget = toRelative.includes("/") ? toRelative : basename(toNorm);
			return `${open}${newTarget}${hash}${alias}${close}`;
		},
	);

	// Markdown links: [text](path) — skip external URLs
	result = result.replace(
		/(!?\[[^\]]*\])\(([^)]+)\)/g,
		(match, label: string, url: string) => {
			const raw = url.trim();
			if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return match; // http:, app:, etc.
			const cleaned = normalizeFolderPath(decodeURIComponent(raw.split("#")[0] ?? raw));
			if (!candidates.has(cleaned) && cleaned !== fromName) return match;
			const encoded = encodeURI(toRelative.includes("/") ? toRelative : basename(toNorm));
			return `${label}(${encoded})`;
		},
	);

	return result;
}

function basename(path: string): string {
	const i = path.lastIndexOf("/");
	return i >= 0 ? path.slice(i + 1) : path;
}

function relativePath(fromDir: string, toPath: string): string {
	const from = normalizeFolderPath(fromDir);
	const to = normalizeFolderPath(toPath);
	if (!from) return to;

	const fromParts = from.split("/");
	const toParts = to.split("/");

	let common = 0;
	while (
		common < fromParts.length &&
		common < toParts.length &&
		fromParts[common] === toParts[common]
	) {
		common += 1;
	}

	const ups = fromParts.length - common;
	const downs = toParts.slice(common);
	if (ups === 0) return downs.join("/");
	const prefix: string[] = [];
	for (let i = 0; i < ups; i++) prefix.push("..");
	return prefix.concat(downs).join("/");
}

/** Path forms a note might use to refer to `from`. */
function linkTargetsFor(from: string): Set<string> {
	const set = new Set<string>();
	const norm = normalizeFolderPath(from);
	set.add(norm);
	set.add(basename(norm));
	return set;
}
