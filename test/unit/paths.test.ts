import { describe, expect, it } from "vitest";

import {
	attachmentFolderAbsolute,
	defaultAttachmentFolderName,
	detectOsUsername,
	isAttachmentExtension,
	isMigratableAttachment,
	isPathInsideFolder,
	isSharedInnerAttachment,
	matchSharedFolder,
	normalizeFolderPath,
	resolveVaultDefaultAttachmentFolder,
	isInsidePeerAttachmentFolder,
	isPeerAttachmentFolderName,
	ruleForLinkedNewAttachment,
	shouldMigrateAttachment,
	uniquePathInFolder,
	vaultAttachmentFolderBasename,
} from "../../src/paths";

describe("normalizeFolderPath", () => {
	it("strips slashes and collapses separators", () => {
		expect(normalizeFolderPath(" /Shared//Family/ ")).toBe("Shared/Family");
	});
});

describe("isPathInsideFolder", () => {
	it("matches the folder itself and descendants", () => {
		expect(isPathInsideFolder("Shared/Family", "Shared/Family")).toBe(true);
		expect(isPathInsideFolder("Shared/Family/note.md", "Shared/Family")).toBe(
			true,
		);
	});

	it("does not match a path-prefix sibling", () => {
		expect(isPathInsideFolder("Shared/FamilyTree/x.md", "Shared/Family")).toBe(
			false,
		);
	});
});

describe("matchSharedFolder", () => {
	const rules = [
		{ folderPath: "Shared", attachmentFolder: "attachments_a" },
		{ folderPath: "Shared/Family", attachmentFolder: "attachments_b" },
	];

	it("picks the longest matching rule", () => {
		const hit = matchSharedFolder("Shared/Family/trip.md", rules);
		expect(hit?.folderPath).toBe("Shared/Family");
		expect(hit?.attachmentFolder).toBe("attachments_b");
	});

	it("returns null outside shared folders", () => {
		expect(matchSharedFolder("Private/note.md", rules)).toBeNull();
	});
});

describe("default attachment folder naming", () => {
	it("uses the vault attachment basename with a username suffix", () => {
		expect(vaultAttachmentFolderBasename("/attachments")).toBe("attachments");
		expect(vaultAttachmentFolderBasename("./assets")).toBe("assets");
		expect(defaultAttachmentFolderName("vkphomeagent", "/attachments")).toBe(
			"attachments_vkphomeagent",
		);
	});

	it("falls back when the vault uses same-folder attachments", () => {
		expect(defaultAttachmentFolderName("alice", "./")).toBe("attachments_alice");
	});
});

describe("resolveVaultDefaultAttachmentFolder", () => {
	it("resolves absolute vault attachment folders", () => {
		expect(resolveVaultDefaultAttachmentFolder("/attachments", "Shared/Family/a.md")).toBe(
			"attachments",
		);
	});

	it("resolves relative-to-note attachment folders", () => {
		expect(resolveVaultDefaultAttachmentFolder("./assets", "Shared/Family/a.md")).toBe(
			"Shared/Family/assets",
		);
	});
});

describe("attachmentFolderAbsolute", () => {
	it("joins shared folder and inner attachment folder", () => {
		expect(
			attachmentFolderAbsolute({
				folderPath: "Shared/Family",
				attachmentFolder: "attachments_vkphomeagent",
			}),
		).toBe("Shared/Family/attachments_vkphomeagent");
	});
});

describe("uniquePathInFolder", () => {
	it("dedupes with a numeric suffix", () => {
		const existing = [
			"Shared/Family/attachments_vkphomeagent/Pasted image.png",
		];
		expect(
			uniquePathInFolder(
				"Shared/Family/attachments_vkphomeagent",
				"Pasted image.png",
				existing,
			),
		).toBe("Shared/Family/attachments_vkphomeagent/Pasted image 1.png");
	});
});

describe("isMigratableAttachment / shouldMigrateAttachment", () => {
	const rule = {
		folderPath: "Shared/Family",
		attachmentFolder: "attachments_vkphomeagent",
	};

	it("includes images sitting beside notes", () => {
		expect(isMigratableAttachment("Shared/Family/photo.png", rule)).toBe(true);
	});

	it("skips files already in the attachment folder", () => {
		expect(
			isMigratableAttachment(
				"Shared/Family/attachments_vkphomeagent/photo.png",
				rule,
			),
		).toBe(false);
	});

	it("skips markdown", () => {
		expect(isMigratableAttachment("Shared/Family/note.md", rule)).toBe(false);
	});

	it("includes vault-default attachments linked from a shared note", () => {
		expect(
			shouldMigrateAttachment("attachments/beach.png", rule, true),
		).toBe(true);
		expect(
			shouldMigrateAttachment("attachments/beach.png", rule, false),
		).toBe(false);
	});

	it("detects files inside the shared inner folder for merge-back", () => {
		expect(
			isSharedInnerAttachment(
				"Shared/Family/attachments_vkphomeagent/beach.png",
				rule,
			),
		).toBe(true);
		expect(isSharedInnerAttachment("Shared/Family/beach.png", rule)).toBe(false);
	});
});

describe("isAttachmentExtension", () => {
	it("treats Obsidian documents as non-attachments", () => {
		for (const ext of ["md", "canvas", "base"]) {
			expect(isAttachmentExtension(ext)).toBe(false);
		}
		expect(isAttachmentExtension("png")).toBe(true);
		expect(isAttachmentExtension("pdf")).toBe(true);
	});

	it("never migrates a canvas sitting in the shared folder", () => {
		const rule = { folderPath: "Shared/Family", attachmentFolder: "attachments_kian" };
		expect(isMigratableAttachment("Shared/Family/Board.canvas", rule)).toBe(false);
	});
});

describe("peer attachment folders", () => {
	const rule = { folderPath: "Shared/Family", attachmentFolder: "attachments_kian" };

	it("recognizes another person's {base}_{user} folder", () => {
		expect(isPeerAttachmentFolderName("attachments_alice", rule)).toBe(true);
		expect(isPeerAttachmentFolderName("attachments_kian", rule)).toBe(false);
		expect(isPeerAttachmentFolderName("attachments", rule)).toBe(false);
		expect(isPeerAttachmentFolderName("Photos", rule)).toBe(false);
	});

	it("still recognizes peers on the older {user}_{base} naming", () => {
		expect(isPeerAttachmentFolderName("alice_attachments", rule)).toBe(true);
		const legacy = { folderPath: "Shared/Family", attachmentFolder: "kian_attachments" };
		expect(isPeerAttachmentFolderName("alice_attachments", legacy)).toBe(true);
		expect(isPeerAttachmentFolderName("attachments_alice", legacy)).toBe(true);
		expect(isPeerAttachmentFolderName("kian_attachments", legacy)).toBe(false);
	});

	it("never migrates files out of a peer's folder", () => {
		const peerFile = "Shared/Family/attachments_alice/sunset.png";
		expect(isInsidePeerAttachmentFolder(peerFile, rule)).toBe(true);
		expect(isMigratableAttachment(peerFile, rule)).toBe(false);
		// Even when one of my shared notes embeds it.
		expect(shouldMigrateAttachment(peerFile, rule, true)).toBe(false);
	});
});

describe("nested and sibling shared folders", () => {
	const outer = { folderPath: "Shared", attachmentFolder: "attachments_kian" };
	const inner = { folderPath: "Shared/Family", attachmentFolder: "attachments_kian" };
	const work = { folderPath: "Work", attachmentFolder: "attachments_kian" };
	const rules = [outer, inner, work];

	it("leaves a nested shared folder's files to that folder's rule", () => {
		expect(isMigratableAttachment("Shared/Family/pic.png", outer, rules)).toBe(false);
		expect(isMigratableAttachment("Shared/Family/pic.png", inner, rules)).toBe(true);
		expect(isMigratableAttachment("Shared/pic.png", outer, rules)).toBe(true);
	});

	it("does not pull a linked file out of another shared folder", () => {
		expect(shouldMigrateAttachment("Work/chart.png", inner, true, rules)).toBe(false);
		expect(shouldMigrateAttachment("attachments/chart.png", inner, true, rules)).toBe(
			true,
		);
	});
});

describe("ruleForLinkedNewAttachment (create safety net)", () => {
	const family = { folderPath: "Shared/Family", attachmentFolder: "attachments_kian" };
	const work = { folderPath: "Work", attachmentFolder: "attachments_kian" };
	const rules = [family, work];

	it("relocates a new vault-default file once a shared note links it", () => {
		expect(
			ruleForLinkedNewAttachment("attachments/drop.png", ["Shared/Family/Trip.md"], rules)
				?.folderPath,
		).toBe("Shared/Family");
	});

	it("ignores a new file nobody links (e.g. a private paste arriving via sync)", () => {
		expect(ruleForLinkedNewAttachment("attachments/drop.png", [], rules)).toBeNull();
	});

	it("ignores a new file only private notes link", () => {
		expect(
			ruleForLinkedNewAttachment("attachments/drop.png", ["Private/Solo.md"], rules),
		).toBeNull();
	});

	it("ignores files already inside a shared tree (peer files, explorer drops)", () => {
		expect(
			ruleForLinkedNewAttachment(
				"Shared/Family/attachments_alice/x.png",
				["Shared/Family/Trip.md"],
				rules,
			),
		).toBeNull();
		expect(
			ruleForLinkedNewAttachment("Shared/Family/drop.png", ["Shared/Family/Trip.md"], rules),
		).toBeNull();
	});

	it("does nothing when notes of two different shared folders link it", () => {
		expect(
			ruleForLinkedNewAttachment(
				"attachments/x.png",
				["Shared/Family/Trip.md", "Work/Plan.md"],
				rules,
			),
		).toBeNull();
	});
});

describe("detectOsUsername", () => {
	it("reads USER from the environment", () => {
		expect(detectOsUsername({ USER: "vkphomeagent" })).toBe("vkphomeagent");
	});

	it("falls back to user", () => {
		expect(detectOsUsername({})).toBe("user");
	});
});
