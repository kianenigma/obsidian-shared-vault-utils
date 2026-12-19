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
| **Bypass writers** | Other plugins, sync from a device without the plugin | Direct `vault.create` / `createBinary` — **no** path resolver | Create safety net: relocates a new file outside shared folders **only once a shared note links it** (UJ4) |
| **File-explorer / Finder drop into the shared folder** | Drop into `Shared/Family/` in the sidebar / OS | Direct create | Left where the user put it (already visible to peers); Migrate lists it |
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

### Invariants (do not regress)

- **Patch with `monkey-around`**, registered via `this.register(...)`, so other
  plugins wrapping the same methods (attachment managers do) unwind safely.
- **Settings tab: `getSettingDefinitions()` (1.13+) and `display()` (older)
  share one renderer** (`refresh()`); keep both paths working (e2e checks both
  on 1.5.8 and latest).

- **Never move a file just because a shared note is open.** iCloud / Obsidian
  Sync deliver files into `attachments/` all the time; hijacking them would
  expose private attachments to the other person. The safety net needs a link
  from a shared note (shipped once without this; `git checkout` of the fixture
  reproduced the leak).
- **Register `vault.on("create")` inside `onLayoutReady`.** Obsidian emits
  `create` for every existing file while the vault loads.
- **Never touch a peer's folder.** Folders under the shared tree named
  `{same-base}_{someone}` (e.g. `attachments_alice`, or the older `alice_attachments`) belong to the other
  person: excluded from Migrate and the safety net.
- **Never treat `.canvas` / `.base` as attachments.**
- **Move with `vault.rename` + our own offset-based link edits**, not
  `fileManager.renameFile`: the latter pops an "Update links?" dialog per file
  when *Automatically update internal links* is off (Obsidian's default).
  Link positions come from the metadata cache, captured before moving, and
  each edit is skipped if the text at that offset changed.
- **Nested / sibling shared folders:** a file belongs to the longest matching
  rule. Migrate for one rule never pulls files out of another shared folder.

Verify with Obsidian CLI from `test-vault/`:

```bash
obsidian open path="Shared/Family/Trip.md"
obsidian eval code="(async()=>{const n=app.vault.getAbstractFileByPath('Shared/Family/Trip.md'); return app.vault.getAvailablePathForAttachments('Pasted image','png',n)})()"
# expect: Shared/Family/attachments_vkphomeagent/Pasted image.png

obsidian eval code="(async()=>{const b=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,2,0,0,0,144,119,83,222,0,0,0,12,73,68,65,84,8,215,99,248,207,192,0,0,0,3,0,1,0,5,254,212,239,0,0,0,0,73,69,78,68,174,66,96,130]).buffer; await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath('Shared/Family/Trip.md')); return (await app.saveAttachment('cli-save','png',b)).path})()"
# expect: Shared/Family/attachments_vkphomeagent/cli-save.png
```

## User journeys

### UJ1 — Add a shared folder

1. Settings → Shared Vault Utils → **Add folder**.
2. Pick an existing vault folder (fuzzy suggest).
3. Default inner attachment name =
   `{vault-attachment-folder-basename}_{os-username}`  
   e.g. vault setting `/attachments` → `attachments_vkphomeagent`.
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

### UJ4 — Bypass write, then linked from a shared note (create safety net)

1. A new attachment appears **outside every shared folder** (e.g. vault-default
   `attachments/`) without going through our resolvers.
2. Within 60 s a note in exactly one shared folder links/embeds it.
3. Plugin moves it into that folder's inner attachment folder and updates links.
4. A new file that no shared note links (private paste synced from a phone)
   is **never** moved, regardless of which note is open.

**Check (automated):** e2e `relocates a bypass-written file once a shared note
links it` and `never moves an unlinked file … (sync safety)`.

### UJ5 — Migrate existing attachments into the shared inner folder

Settings shows "N attachments are outside the shared folder", up to 5 example
chips, and **Review and move…** (opens the picker) when either:

- An attachment file sits **under the shared folder** but **outside** the inner
  attachment folder (excluding peers' folders and nested shared folders), **or**
- An attachment is **linked from a note in the shared folder** but currently
  lives outside every shared folder (especially the vault-default
  `attachments/` folder).

This second case covers pastes that happened before routing worked, and manual
moves from the shared inner folder back to the vault default folder.

The migrate picker lists attachments with checkboxes (all selected by default),
grouped by the shared note that references them. Files linked from multiple
notes land in a final **Referenced by multiple notes** group; in-tree orphans
use **Not linked from any note**. Filter + windowed rendering keep long lists
responsive.

**Check:** after moving a linked image back to `attachments/`, reopening
settings must show the pending strip again. Migrating with *Automatically
update internal links* off must show **no** dialog and must fix relative
markdown links (e2e `migrates without link prompts…`).

### UJ6 — Remove (unshare) a folder

1. Settings → trash icon on the folder card.
2. Modal asks to confirm ("Stop sharing this folder?").
3. If the inner attachment folder has files, offer:
   - **Move N back, stop sharing** — each file goes where Obsidian's *original*
     resolver would put it (respects `/attachments`, `./`, `./sub`); or
   - **Leave files, stop sharing**.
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
      attachments_vkphomeagent/
```

Always keep **at least one attachment in the non-shared default folder** so the
contrast with shared routing is obvious in screenshots and manual QA.

## Commands / scripts

- `npm run build` / `test:unit` / `test:e2e` (`OBSIDIAN_MOBILE=1` for mobile emulation)
- `npm run screenshots` — regenerates the README images in `docs/` from a real
  Obsidian (`test/screenshots/`). Obsidian 1.15+ opens Settings in its **own
  window**, and closes it between WebDriver calls: open and capture in one call.
- `npm run install-in-vault -- test-vault`
- `npm run release -- patch` then `git push origin main <version>`

## Commits

Always include:

```
Co-authored-by: Kian Paimani <5588131+kianenigma@users.noreply.github.com>
```
