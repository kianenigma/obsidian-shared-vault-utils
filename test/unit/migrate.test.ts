import { describe, expect, it } from "vitest";

import {
	MULTI_REF_GROUP_KEY,
	UNLINKED_GROUP_KEY,
	groupMigratableAttachments,
	planMergeBack,
	planMigration,
	rewriteLinksForMove,
} from "../../src/migrate";

const rule = {
	folderPath: "Shared/Family",
	attachmentFolder: "vkphomeagent_attachments",
};

describe("planMigration", () => {
	it("plans moves for attachments outside the inner folder", () => {
		const plan = planMigration(
			[
				"Shared/Family/note.md",
				"Shared/Family/old.png",
				"Shared/Family/docs/scan.pdf",
				"Shared/Family/vkphomeagent_attachments/keep.png",
				"Private/ignore.png",
			],
			rule,
		);

		expect(plan.count).toBe(2);
		expect(plan.moves).toEqual([
			{
				from: "Shared/Family/docs/scan.pdf",
				to: "Shared/Family/vkphomeagent_attachments/scan.pdf",
			},
			{
				from: "Shared/Family/old.png",
				to: "Shared/Family/vkphomeagent_attachments/old.png",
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
				to: "Shared/Family/vkphomeagent_attachments/beach.png",
			},
		]);
	});

	it("dedupes against an existing destination file", () => {
		const plan = planMigration(
			[
				"Shared/Family/old.png",
				"Shared/Family/vkphomeagent_attachments/old.png",
			],
			rule,
		);
		expect(plan.moves).toEqual([
			{
				from: "Shared/Family/old.png",
				to: "Shared/Family/vkphomeagent_attachments/old 1.png",
			},
		]);
	});
});

describe("planMergeBack", () => {
	it("moves shared-inner attachments to the vault default folder", () => {
		const plan = planMergeBack(
			[
				"Shared/Family/Trip.md",
				"Shared/Family/vkphomeagent_attachments/beach.png",
				"attachments/keep.png",
			],
			rule,
			"attachments",
		);
		expect(plan.moves).toEqual([
			{
				from: "Shared/Family/vkphomeagent_attachments/beach.png",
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
				"Shared/Family/vkphomeagent_attachments/keep.png",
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

describe("rewriteLinksForMove", () => {
	it("rewrites wikilinks and markdown links", () => {
		const from = "Shared/Family/old.png";
		const to = "Shared/Family/vkphomeagent_attachments/old.png";
		const noteDir = "Shared/Family";
		const input = [
			"See ![[old.png]] and [[Shared/Family/old.png|photo]].",
			"Also ![x](old.png) and [y](Shared/Family/old.png).",
		].join("\n");

		const out = rewriteLinksForMove(input, from, to, noteDir);
		expect(out).toContain("![[vkphomeagent_attachments/old.png]]");
		expect(out).toContain("[[vkphomeagent_attachments/old.png|photo]]");
		expect(out).toContain("![x](vkphomeagent_attachments/old.png)");
		expect(out).toContain("[y](vkphomeagent_attachments/old.png)");
	});

	it("leaves external URLs alone", () => {
		const input = "![x](https://example.com/old.png)";
		expect(
			rewriteLinksForMove(
				input,
				"Shared/Family/old.png",
				"Shared/Family/vkphomeagent_attachments/old.png",
				"Shared/Family",
			),
		).toBe(input);
	});
});
