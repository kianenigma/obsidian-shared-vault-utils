import { describe, expect, it } from "vitest";

import {
	attachmentFolderAbsolute,
	defaultAttachmentFolderName,
	detectOsUsername,
	isMigratableAttachment,
	isPathInsideFolder,
	matchSharedFolder,
	normalizeFolderPath,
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
		{ folderPath: "Shared", attachmentFolder: "a_attachments" },
		{ folderPath: "Shared/Family", attachmentFolder: "b_attachments" },
	];

	it("picks the longest matching rule", () => {
		const hit = matchSharedFolder("Shared/Family/trip.md", rules);
		expect(hit?.folderPath).toBe("Shared/Family");
		expect(hit?.attachmentFolder).toBe("b_attachments");
	});

	it("returns null outside shared folders", () => {
		expect(matchSharedFolder("Private/note.md", rules)).toBeNull();
	});
});

describe("default attachment folder naming", () => {
	it("uses the vault attachment basename with username prefix", () => {
		expect(vaultAttachmentFolderBasename("/attachments")).toBe("attachments");
		expect(vaultAttachmentFolderBasename("./assets")).toBe("assets");
		expect(defaultAttachmentFolderName("vkphomeagent", "/attachments")).toBe(
			"vkphomeagent_attachments",
		);
	});

	it("falls back when the vault uses same-folder attachments", () => {
		expect(defaultAttachmentFolderName("alice", "./")).toBe("alice_attachments");
	});
});

describe("attachmentFolderAbsolute", () => {
	it("joins shared folder and inner attachment folder", () => {
		expect(
			attachmentFolderAbsolute({
				folderPath: "Shared/Family",
				attachmentFolder: "vkphomeagent_attachments",
			}),
		).toBe("Shared/Family/vkphomeagent_attachments");
	});
});

describe("uniquePathInFolder", () => {
	it("dedupes with a numeric suffix", () => {
		const existing = [
			"Shared/Family/vkphomeagent_attachments/Pasted image.png",
		];
		expect(
			uniquePathInFolder(
				"Shared/Family/vkphomeagent_attachments",
				"Pasted image.png",
				existing,
			),
		).toBe("Shared/Family/vkphomeagent_attachments/Pasted image 1.png");
	});
});

describe("isMigratableAttachment", () => {
	const rule = {
		folderPath: "Shared/Family",
		attachmentFolder: "vkphomeagent_attachments",
	};

	it("includes images sitting beside notes", () => {
		expect(isMigratableAttachment("Shared/Family/photo.png", rule)).toBe(true);
	});

	it("skips files already in the attachment folder", () => {
		expect(
			isMigratableAttachment(
				"Shared/Family/vkphomeagent_attachments/photo.png",
				rule,
			),
		).toBe(false);
	});

	it("skips markdown", () => {
		expect(isMigratableAttachment("Shared/Family/note.md", rule)).toBe(false);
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
