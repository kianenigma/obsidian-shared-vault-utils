# Shared Vault Utils — agent notes

This file documents the **user journeys** and invariants later agents must
double-check before changing behavior. Prefer extending these journeys over
inventing parallel ones.

## Product intent

Part of a vault is co-located with someone else (e.g. shared iCloud folder).
Attachments for notes **inside** those shared folders must land in an **inner**
attachment folder under the shared tree, so the other person can see them.
Everything else keeps Obsidian’s vault-default attachment setting.

## Critical implementation fact (do not regress)

Obsidian paste/drop does **not** call `FileManager.getAvailablePathForAttachment`
first. The real path is:

```
app.saveAttachment(basename, ext, bytes)
  → vault.getAvailablePathForAttachments(basename, ext, activeFile)
  → vault.createBinary(path, bytes)
```

`FileManager.getAvailablePathForAttachment` is a public helper some plugins use.
**Both** must be patched. Patching FileManager alone looks fine in unit/API
tests and still fails for real pastes (regression that shipped once).

Verify with Obsidian CLI from `test-vault/`:

```bash
obsidian open path="Shared/Family/Trip.md"
obsidian eval code="(async()=>{const n=app.vault.getAbstractFileByPath('Shared/Family/Trip.md'); return app.vault.getAvailablePathForAttachments('Pasted image','png',n)})()"
# expect: Shared/Family/vkphomeagent_attachments/Pasted image.png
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

### UJ2 — New attachment in a shared note

1. Open a note under a configured shared folder.
2. Paste or drop an image/file.
3. File is created under `{shared}/{attachmentFolder}/…`.
4. Markdown embed/link points at that path.

**Check (automated):** e2e `routes vault.getAvailablePathForAttachments`.  
**Check (manual/CLI):** call `vault.getAvailablePathForAttachments` with the note
as the third argument; must **not** return the vault-default `attachments/…`.

### UJ3 — New attachment outside shared folders

1. Open a note under `Private/` (or any non-shared path).
2. Paste/drop.
3. File uses Obsidian’s normal attachment setting unchanged.

**Check:** e2e `leaves non-shared notes on the vault default attachment path`.

### UJ4 — Migrate existing attachments into the shared inner folder

Settings shows a count and **Migrate N attachments** when either:

- An attachment file sits **under the shared folder** but **outside** the inner
  attachment folder, **or**
- An attachment is **linked from a note in the shared folder** but currently
  lives elsewhere (especially the vault-default `attachments/` folder).

This second case covers:

- Pastes that happened before the plugin worked / while it was disabled.
- Manual moves from the shared inner folder back to the vault default folder.

Migrate moves files into the inner folder and rewrites links.

**Check:** after moving `beach.png` from
`Shared/Family/vkphomeagent_attachments/` to `attachments/` while
`Trip.md` still embeds it, reopening settings must show Migrate again.

### UJ5 — Remove (unshare) a folder

1. Settings → **Remove shared folder**.
2. Modal asks to confirm.
3. If the inner attachment folder has files, offer:
   - **Merge attachments back** to the vault default attachment folder, then remove; or
   - **Remove, leave attachments where they are**.
4. After remove, new pastes in that folder use the vault default again.

**Check:** `countSharedInnerAttachments` drives the merge-back option; merge uses
`planMergeBack` → vault default folder from `attachmentFolderPath`.

### UJ6 — Nested shared folders

Longest matching `folderPath` prefix wins (path-segment aware).

## Test vault layout (keep this demonstrative)

```
test-vault/
  attachments/                 # vault-default attachment folder
    private-demo.png           # demo file for non-shared notes
    (may also hold mis-routed / manually moved shared attachments)
  Private/
    Solo.md                    # embeds private-demo.png — NOT shared
  Shared/
    Family/                    # configured as shared
      Trip.md                  # embeds beach.png (+ any paste demos)
      beach.png                # OR under vkphomeagent_attachments/ after migrate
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
