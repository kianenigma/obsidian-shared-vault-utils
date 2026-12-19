import { describe, expect, it } from "vitest";

import {
	MULTI_REF_GROUP_KEY,
	UNLINKED_GROUP_KEY,
	groupMigratableAttachments,
	planMergeBack,
	planMigration,
	applyLinkEdits,
} from "../../src/migrate";

const rule = {
	folderPath: "Shared/Family",
	attachmentFolder: "attachments_vkphomeagent",
};

describe("planMigration", () => {
	it("plans moves for attachments outside the inner folder", () => {
		const plan = planMigration(
			[
				"Shared/Family/note.md",
				"Shared/Family/old.png",
				"Shared/Family/docs/scan.pdf",
				"Shared/Family/attachments_vkphomeagent/keep.png",
				"Private/ignore.png",
			],
			rule,
		);

		expect(plan.count).toBe(2);
		expect(plan.moves).toEqual([
			{
				from: "Shared/Family/docs/scan.pdf",
				to: "Shared/Family/attachments_vkphomeagent/scan.pdf",
			},
			{
				from: "Shared/Family/old.png",
				to: "Shared/Family/attachments_vkphomeagent/old.png",
			},
		]);
	});

	it("includes vault-default attachments linked from shared notes", () => {
		const plan = planMigration(
			[
				"Shared/Family/Trip.md",
				"attachments/beach.png",
				"attachments/unrelated.png",
			],
			rule,
			["attachments/beach.png"],
		);
		expect(plan.moves).toEqual([
			{
				from: "attachments/beach.png",
				to: "Shared/Family/attachments_vkphomeagent/beach.png",
			},
		]);
	});

	it("dedupes against an existing destination file", () => {
		const plan = planMigration(
			[
				"Shared/Family/old.png",
				"Shared/Family/attachments_vkphomeagent/old.png",
			],
			rule,
		);
		expect(plan.moves).toEqual([
			{
				from: "Shared/Family/old.png",
				to: "Shared/Family/attachments_vkphomeagent/old 1.png",
			},
		]);
	});
});

describe("planMergeBack", () => {
	it("moves shared-inner attachments to the vault default folder", () => {
		const plan = planMergeBack(
			[
				"Shared/Family/Trip.md",
				"Shared/Family/attachments_vkphomeagent/beach.png",
				"attachments/keep.png",
			],
			rule,
			"attachments",
		);
		expect(plan.moves).toEqual([
			{
				from: "Shared/Family/attachments_vkphomeagent/beach.png",
				to: "attachments/beach.png",
			},
		]);
	});
});

describe("groupMigratableAttachments", () => {
	it("groups by single note, unlinked, and multi-ref (multi last)", () => {
		const refs = new Map<string, string[]>([
			["attachments/a.png", ["Shared/Family/Trip.md"]],
			["attachments/b.png", ["Shared/Family/Trip.md"]],
			["attachments/c.png", ["Shared/Family/A.md", "Shared/Family/B.md"]],
			["Shared/Family/orphan.png", []],
		]);
		const groups = groupMigratableAttachments(
			[
				"attachments/c.png",
				"attachments/b.png",
				"Shared/Family/orphan.png",
				"attachments/a.png",
			],
			refs,
		);

		expect(groups.map((g) => g.key)).toEqual([
			"Shared/Family/Trip.md",
			UNLINKED_GROUP_KEY,
			MULTI_REF_GROUP_KEY,
		]);
		expect(groups[0]!.items.map((i) => i.path)).toEqual([
			"attachments/a.png",
			"attachments/b.png",
		]);
		expect(groups[1]!.label).toBe("Not linked from any note");
		expect(groups[1]!.items.map((i) => i.path)).toEqual([
			"Shared/Family/orphan.png",
		]);
		expect(groups[2]!.label).toBe("Referenced by multiple notes");
		expect(groups[2]!.items[0]!.notePaths).toEqual([
			"Shared/Family/A.md",
			"Shared/Family/B.md",
		]);
	});

	it("stays fast for a few thousand attachments", () => {
		const paths: string[] = [];
		const refs = new Map<string, string[]>();
		const n = 4000;
		for (let i = 0; i < n; i++) {
			const path = `attachments/stress-${String(i).padStart(4, "0")}.png`;
			paths.push(path);
			if (i % 17 === 0) {
				refs.set(path, [
					`Shared/Family/Note-${i % 40}.md`,
					`Shared/Family/Note-${(i + 3) % 40}.md`,
				]);
			} else if (i % 11 === 0) {
				refs.set(path, []);
			} else {
				refs.set(path, [`Shared/Family/Note-${i % 40}.md`]);
			}
		}
		const t0 = performance.now();
		const groups = groupMigratableAttachments(paths, refs);
		const groupMs = performance.now() - t0;
		const plan = planMigration(
			[
				...paths,
				"Shared/Family/Trip.md",
				"Shared/Family/attachments_vkphomeagent/keep.png",
			],
			rule,
			paths,
		);
		const planMs = performance.now() - t0 - groupMs;
		const total = groups.reduce((sum, g) => sum + g.items.length, 0);
		expect(total).toBe(n);
		expect(plan.count).toBe(n);
		expect(groups.some((g) => g.key === MULTI_REF_GROUP_KEY)).toBe(true);
		expect(groupMs).toBeLessThan(250);
		expect(planMs).toBeLessThan(250);
	});
});

describe("applyLinkEdits", () => {
	const note = "See ![x](../../attachments/a.png) and ![[a.png|200]].";

	it("replaces links by offset, keeping surrounding text", () => {
		const first = note.indexOf("![x]");
		const second = note.indexOf("![[");
		const out = applyLinkEdits(note, [
			{
				start: first,
				end: first + "![x](../../attachments/a.png)".length,
				original: "![x](../../attachments/a.png)",
				replacement: "![x](attachments_kian/a.png)",
			},
			{
				start: second,
				end: second + "![[a.png|200]]".length,
				original: "![[a.png|200]]",
				replacement: "![[attachments_kian/a.png|200]]",
			},
		]);
		expect(out.content).toBe(
			"See ![x](attachments_kian/a.png) and ![[attachments_kian/a.png|200]].",
		);
		expect(out.applied).toBe(2);
	});

	it("skips an edit whose text changed since indexing instead of corrupting", () => {
		const out = applyLinkEdits("edited ![[b.png]]", [
			{ start: 7, end: 21, original: "![[a.png|200]]", replacement: "![[x]]" },
		]);
		expect(out.content).toBe("edited ![[b.png]]");
		expect(out.skipped).toBe(1);
	});
});

describe("groupMigratableAttachments destinations", () => {
	it("carries each file's planned destination for the picker", () => {
		const groups = groupMigratableAttachments(
			["attachments/a.png"],
			new Map([["attachments/a.png", ["Shared/Family/Note.md"]]]),
			new Map([["attachments/a.png", "Shared/Family/attachments_kian/a 1.png"]]),
		);
		expect(groups[0]!.items[0]!.to).toBe("Shared/Family/attachments_kian/a 1.png");
	});
});
