import { describe, expect, it } from "vitest";

import { planMergeBack, planMigration, rewriteLinksForMove } from "../../src/migrate";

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
