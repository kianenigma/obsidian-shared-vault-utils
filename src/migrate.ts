/**
 * Pure migration planning: given vault file paths / link evidence and a shared
 * folder rule, produce move plans. Obsidian I/O stays in main.ts so this stays
 * unit-testable.
 */

import {
	attachmentFolderAbsolute,
	isSharedInnerAttachment,
	lowercasePathSet,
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

/** One migratable attachment and the shared-folder notes that link to it. */
export interface MigratableAttachment {
	path: string;
	/** Where the move will put it (same as the executed plan, collisions included). */
	to?: string;
	/** Notes under the shared folder that reference this file (may be empty). */
	notePaths: string[];
}

export type MigratableGroupKind = "note" | "unlinked" | "multi";

/** UI grouping for the migrate picker modal. */
export interface MigratableGroup {
	kind: MigratableGroupKind;
	/** Stable key: note path, or a sentinel for unlinked / multi. */
	key: string;
	label: string;
	items: MigratableAttachment[];
}

export const MULTI_REF_GROUP_KEY = "__multi__";
export const UNLINKED_GROUP_KEY = "__unlinked__";

/**
 * Group migratable paths by the notes that reference them.
 *
 * - Exactly one note → under that note
 * - No notes (in-tree orphan) → "Not linked from any note"
 * - Two or more notes → final "Referenced by multiple notes" category
 */
export function groupMigratableAttachments(
	paths: string[],
	attachmentToNotes: Map<string, string[]>,
	destinations?: Map<string, string>,
): MigratableGroup[] {
	const byNote = new Map<string, MigratableAttachment[]>();
	const unlinked: MigratableAttachment[] = [];
	const multi: MigratableAttachment[] = [];

	const sortedPaths = [...paths].sort((a, b) => a.localeCompare(b));
	for (const path of sortedPaths) {
		const notes = uniqueSorted(
			(attachmentToNotes.get(path) ?? []).map((n) => normalizeFolderPath(n)),
		);
		const item: MigratableAttachment = { path, to: destinations?.get(path), notePaths: notes };
		if (notes.length === 0) {
			unlinked.push(item);
		} else if (notes.length === 1) {
			const note = notes[0]!;
			const list = byNote.get(note) ?? [];
			list.push(item);
			byNote.set(note, list);
		} else {
			multi.push(item);
		}
	}

	const groups: MigratableGroup[] = [...byNote.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([note, items]) => ({
			kind: "note" as const,
			key: note,
			label: note,
			items,
		}));

	if (unlinked.length > 0) {
		groups.push({
			kind: "unlinked",
			key: UNLINKED_GROUP_KEY,
			label: "Not linked from any note",
			items: unlinked,
		});
	}
	if (multi.length > 0) {
		groups.push({
			kind: "multi",
			key: MULTI_REF_GROUP_KEY,
			label: "Referenced by multiple notes",
			items: multi,
		});
	}

	return groups;
}

function uniqueSorted(values: string[]): string[] {
	return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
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
	rules: SharedFolderRule[] = [rule],
): MigrationPlan {
	const destFolder = attachmentFolderAbsolute(rule);
	const existing = lowercasePathSet(allFilePaths);
	const linked = new Set(
		[...linkedAttachmentPaths].map((p) => normalizeFolderPath(p)),
	);
	const moves: MigrationMove[] = [];

	const candidates = allFilePaths
		.filter((p) =>
			shouldMigrateAttachment(p, rule, linked.has(normalizeFolderPath(p)), rules),
		)
		.sort((a, b) => a.localeCompare(b));

	for (const from of candidates) {
		const filename = from.includes("/")
			? from.slice(from.lastIndexOf("/") + 1)
			: from;
		const to = uniquePathInFolder(destFolder, filename, existing);
		existing.add(to.toLowerCase());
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
	const existing = lowercasePathSet(allFilePaths);
	const moves: MigrationMove[] = [];

	const candidates = allFilePaths
		.filter((p) => isSharedInnerAttachment(p, rule))
		.sort((a, b) => a.localeCompare(b));

	for (const from of candidates) {
		const filename = from.includes("/")
			? from.slice(from.lastIndexOf("/") + 1)
			: from;
		const to = uniquePathInFolder(destFolder, filename, existing);
		existing.add(to.toLowerCase());
		moves.push({ from, to });
	}

	return { moves, count: moves.length };
}

/** One link occurrence to replace, by character offsets into the note. */
export interface LinkEdit {
	start: number;
	end: number;
	/** Text expected at [start, end); the edit is skipped if it differs. */
	original: string;
	replacement: string;
}

/**
 * Apply link edits (from Obsidian's metadata cache positions) to note text.
 *
 * Offset-based instead of regex-based so every link form Obsidian resolves —
 * relative markdown links, `../`, aliases, sizes, headings — is handled the
 * same way Obsidian's own rename updater does. Edits whose `original` no
 * longer matches the text (note changed since it was indexed) are skipped
 * rather than corrupting the note.
 */
export function applyLinkEdits(
	content: string,
	edits: LinkEdit[],
): { content: string; applied: number; skipped: number } {
	const sorted = [...edits].sort((a, b) => b.start - a.start);
	let out = content;
	let applied = 0;
	let skipped = 0;
	let lastStart = Number.POSITIVE_INFINITY;
	for (const edit of sorted) {
		if (
			edit.end > lastStart ||
			out.slice(edit.start, edit.end) !== edit.original
		) {
			skipped += 1;
			continue;
		}
		out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
		lastStart = edit.start;
		applied += 1;
	}
	return { content: out, applied, skipped };
}
