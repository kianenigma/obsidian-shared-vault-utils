# Shared Vault Utils — agent notes

This file documents the **user journeys**, **attachment entry points**, and
invariants later agents must double-check before changing behavior. Prefer
extending these journeys over inventing parallel ones.

## Product intent

Part of a vault is co-located with someone else (e.g. shared iCloud folder).
Attachments for notes **inside** those shared folders must land in an **inner**
attachment folder under the shared tree, so the other person can see them.
Everything else keeps Obsidian’s vault-default attachment setting.

## Attachment entry points (must all work)

Obsidian can introduce an attachment in several ways. Cover each:

| Entry point | How users trigger it | Obsidian mechanism | Our coverage |
|-------------|----------------------|--------------------|--------------|
| **Paste** into editor | Cmd/Ctrl-V image/file | `app.saveAttachment` → `vault.getAvailablePathForAttachments` → `createBinary` | Patch vault resolver **and** `app.saveAttachment` |
| **Drag-drop into editor** | Drop OS file onto open note | Same path resolver as paste (then embed) | Patch vault resolver |
| **Plugin / command helper** | Other plugins, “download attachment”, etc. | `fileManager.getAvailablePathForAttachment` | Patch FileManager helper |
| **File-explorer / Finder drop into vault folder** | Drop into `attachments/` or into `Shared/Family/` in the sidebar / OS | Direct `vault.create` / `createBinary` — **no** path resolver | `vault.on("create")` safety net auto-relocates when a shared note is active |
| **Manual move afterward** | User drags file out of the inner folder | N/A | **Migrate** indexes linked + in-tree attachments |

### Critical implementation fact (do not regress)

Paste/drop does **not** call `FileManager.getAvailablePathForAttachment` first.
The real path is:

```
app.saveAttachment(basename, ext, bytes)
  → vault.getAvailablePathForAttachments(basename, ext, activeFile)
  → vault.createBinary(path, bytes)
```

`FileManager.getAvailablePathForAttachment` is a public helper some plugins use.
Patching FileManager alone looks fine in unit/API tests and still fails for
real pastes (regression that shipped once).

The create safety net is the backstop for anything that writes a file without
asking those resolvers.

Verify with Obsidian CLI from `test-vault/`:

```bash
obsidian open path="Shared/Family/Trip.md"
obsidian eval code="(async()=>{const n=app.vault.getAbstractFileByPath('Shared/Family/Trip.md'); return app.vault.getAvailablePathForAttachments('Pasted image','png',n)})()"
# expect: Shared/Family/vkphomeagent_attachments/Pasted image.png

obsidian eval code="(async()=>{const b=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,2,0,0,0,144,119,83,222,0,0,0,12,73,68,65,84,8,215,99,248,207,192,0,0,0,3,0,1,0,5,254,212,239,0,0,0,0,73,69,78,68,174,66,96,130]).buffer; await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath('Shared/Family/Trip.md')); return (await app.saveAttachment('cli-save','png',b)).path})()"
# expect: Shared/Family/vkphomeagent_attachments/cli-save.png
```

## User journeys

### UJ1 — Add a shared folder

1. Settings → Shared Vault Utils → **Add folder**.
2. Pick an existing vault folder (fuzzy suggest).
3. Default inner attachment name =
   `{os-username}_{vault-attachment-folder-basename}`  
   e.g. vault setting `/attachments` → `vkphomeagent_attachments`.
4. User can edit the inner name afterward.
5. After add, if migratable attachments exist, show a Notice pointing at Migrate.

**Check:** `data.json` gains `{ folderPath, attachmentFolder }`.

### UJ2 — New attachment in a shared note (paste / editor drop / saveAttachment)

1. Open a note under a configured shared folder.
2. Paste, drag-drop into the editor, or any code path using `saveAttachment` /
   the vault attachment resolver.
3. File is created under `{shared}/{attachmentFolder}/…`.
4. Markdown embed/link points at that path.

**Check (automated):** e2e cases for vault resolver, FileManager, and
`app.saveAttachment`.

### UJ3 — New attachment outside shared folders

1. Open a note under `Private/` (or any non-shared path).
2. Paste/drop.
3. File uses Obsidian’s normal attachment setting unchanged.

### UJ4 — Bypass write into vault-default / shared tree (create safety net)

1. Shared note is active.
2. A new attachment file appears in the vault-default attachment folder **or**
   under the shared folder outside the inner folder (e.g. file-explorer drop).
3. Plugin auto-moves it into the inner attachment folder and rewrites links.

**Check (automated):** e2e `auto-relocates a file created in the vault-default folder`.

### UJ5 — Migrate existing attachments into the shared inner folder

Settings shows a count and **Migrate N attachments** when either:

- An attachment file sits **under the shared folder** but **outside** the inner
  attachment folder, **or**
- An attachment is **linked from a note in the shared folder** but currently
  lives elsewhere (especially the vault-default `attachments/` folder).

This second case covers pastes that happened before routing worked, and manual
moves from the shared inner folder back to the vault default folder.

The migrate picker lists attachments with checkboxes (all selected by default),
grouped by the shared note that references them. Files linked from multiple
notes land in a final **Referenced by multiple notes** group; in-tree orphans
use **Not linked from any note**. Filter + windowed rendering keep long lists
responsive.

**Check:** after moving a linked image back to `attachments/`, reopening
settings must show Migrate again.

### UJ6 — Remove (unshare) a folder

1. Settings → **Remove shared folder**.
2. Modal asks to confirm.
3. If the inner attachment folder has files, offer:
   - **Merge attachments back** to the vault default attachment folder, then remove; or
   - **Remove, leave attachments where they are**.
4. After remove, new pastes in that folder use the vault default again.

### UJ7 — Nested shared folders

Longest matching `folderPath` prefix wins (path-segment aware).

### UJ8 — Mobile (deferred)

Paste / share-sheet / Files-app drops on iOS/Android. Desktop coverage above is
the source of truth; mobile must be verified separately (see GitHub issue).

## Test vault layout (keep this demonstrative)

```
test-vault/
  attachments/                 # vault-default attachment folder
    private-demo.png           # demo file for non-shared notes
    beach.png / misrouted-*.png  # linked from shared notes → Migrate demos
  Private/
    Solo.md                    # embeds private-demo.png — NOT shared
  Shared/
    Family/                    # configured as shared
      Trip.md
      local-orphan.png         # beside the note → Migrate / create-net demo
      vkphomeagent_attachments/
```

Always keep **at least one attachment in the non-shared default folder** so the
contrast with shared routing is obvious in screenshots and manual QA.

## Commands / scripts

- `npm run build` / `test:unit` / `test:e2e`
- `npm run install-in-vault -- test-vault`
- `npm run release -- patch` then `git push origin main <version>`

## Commits

Always include:

```
Co-authored-by: Kian Paimani <5588131+kianenigma@users.noreply.github.com>
```
