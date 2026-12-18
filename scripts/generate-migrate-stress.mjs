#!/usr/bin/env node
/**
 * Seed a few thousand migratable attachments + notes for the migrate picker.
 * Output is gitignored under test-vault attachments/stress and Shared/Family/stress.
 *
 * Usage: node scripts/generate-migrate-stress.mjs [count=3500]
 */
import { mkdir, writeFile, copyFile, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vault = join(root, "test-vault");
const count = Math.max(100, Number(process.argv[2] || 3500));

const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

const attachDir = join(vault, "attachments", "stress");
const noteDir = join(vault, "Shared", "Family", "stress");
const seedPng = join(vault, "attachments", "beach.png");

await mkdir(attachDir, { recursive: true });
await mkdir(noteDir, { recursive: true });

let proto = TINY_PNG;
try {
	await access(seedPng);
	proto = seedPng;
} catch {
	/* use tiny buffer */
}

const noteCount = 40;
const notes = Array.from({ length: noteCount }, (_, i) => ({
	path: join(noteDir, `Note-${String(i).padStart(2, "0")}.md`),
	embeds: /** @type {string[]} */ ([]),
}));

const multiNote = join(noteDir, "Multi-ref.md");
const multiEmbeds = [];

async function writePng(dest) {
	if (typeof proto === "string") await copyFile(proto, dest);
	else await writeFile(dest, proto);
}

for (let i = 0; i < count; i++) {
	const name = `stress-${String(i).padStart(4, "0")}.png`;
	const wiki = `attachments/stress/${name}`;
	if (i % 17 === 0) {
		await writePng(join(attachDir, name));
		multiEmbeds.push(`![[${wiki}]]`);
		notes[i % noteCount].embeds.push(`![[${wiki}]]`);
	} else if (i % 11 === 0) {
		// in-tree orphan under the shared folder (not linked)
		await writePng(join(noteDir, name));
	} else {
		await writePng(join(attachDir, name));
		notes[i % noteCount].embeds.push(`![[${wiki}]]`);
	}
}

for (const note of notes) {
	const body = [
		`# ${note.path.split("/").pop()?.replace(/\.md$/, "")}`,
		"",
		...note.embeds,
		"",
	].join("\n");
	await writeFile(note.path, body);
}

await writeFile(
	multiNote,
	["# Multi-ref", "", ...multiEmbeds.slice(0, 200), ""].join("\n"),
);

console.log(
	JSON.stringify(
		{
			attachments: count,
			notes: noteCount + 1,
			attachDir: "attachments/stress/",
			noteDir: "Shared/Family/stress/",
		},
		null,
		2,
	),
);
