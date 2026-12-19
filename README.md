<img src="assets/icon.svg" width="64" height="64" alt="">

# Shared Vault Utils

[![CI](https://github.com/vkpagenttt/obsidian-shared-vault-utils/actions/workflows/ci.yml/badge.svg)](https://github.com/vkpagenttt/obsidian-shared-vault-utils/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Keep attachments inside the folders you actually share.** When part of your
[Obsidian](https://obsidian.md) vault is co-located with someone else (iCloud,
Syncthing, a shared drive, …), new images and files pasted into those notes
should land *inside* that shared tree — not in your private vault-wide
attachment folder.

<p align="center">
  <img src="docs/settings-ui.png" alt="Plugin settings: the Shared/Family card shows the route Shared/Family/attachments_vkphomeagent/ with the inner folder editable in place, and a strip listing attachments still outside the shared folder" width="720">
</p>

- **Shared folders in settings.** Add any vault folder that another person can
  see.
- **Per-folder attachment path.** Defaults to
  `{vault-attachment-folder}_{os-username}` inside the shared folder (for
  example `attachments_vkphomeagent`).
- **Cheap routing.** Covers paste, editor drag-drop, `app.saveAttachment` and
  the public FileManager helper. A safety net catches files written by other
  tools, but only once a shared note links them, so private attachments that
  arrive via sync are never pulled into a shared folder. Everything else keeps
  your vault setting.
- **Review and move.** Finds attachments under the shared tree **and**
  vault-default attachments linked from shared notes. Pick which to move in a
  note-grouped list (fast with thousands of files); links are updated without
  Obsidian's per-file "Update links?" prompt. The other person's own
  `attachments_{name}` folder is never touched.
- **Unshare with merge-back.** Stopping sharing can move the inner attachments
  back to wherever Obsidian's own setting would put them.

## Quick start

1. Install **Shared Vault Utils** (Community plugins / BRAT / copy
   `main.js` + `manifest.json` into
   `.obsidian/plugins/shared-vault-utils/`) and enable it.
2. Open **Settings → Shared Vault Utils → Choose a shared folder**.
3. Pick the folder you share (for example `Shared/Family`).
4. Edit the inner folder name right in the route line if you like.
5. If attachments are listed as outside, use **Review and move…** to pull them in.

| Before | After |
|:---:|:---:|
| ![Attachment beside the note in the shared folder](docs/before.png) | ![Attachment moved under attachments_vkphomeagent with updated wikilink](docs/after.png) |

<p align="center">
  <img src="docs/settings-list-modal.png" alt="Review and move picker: attachments grouped by the note that links them, with checkboxes, a filter, and a Move N files button" width="720">
</p>

<p align="center">
  <img src="docs/routing.png" alt="Shared notes resolve into the inner attachment folder; private notes keep the vault default" width="560">
</p>

## How routing works

When you paste or drop a file into a note, Obsidian calls
`app.saveAttachment`, which asks `vault.getAvailablePathForAttachments(name,
ext, note)` where to write it. This plugin wraps that resolver, `saveAttachment`
itself, and the public `FileManager.getAvailablePathForAttachment` helper that
other plugins use:

1. Take the note being edited (or the active file).
2. Find the **longest** configured shared-folder prefix that contains it.
3. If none match → call the original Obsidian implementation (your vault
   default).
4. If one matches → ensure `{shared}/{attachmentFolder}/` exists and return a
   unique path there.

That is intentionally O(number of shared rules) per paste — not a vault walk.

## Development

```bash
npm install
npm run build          # typecheck + production bundle → main.js
npm run check-versions # package.json / manifest.json / versions.json in sync
npm run test:unit      # vitest
npm run test:e2e       # wdio + real Obsidian (downloads into .obsidian-cache)
npm run install-in-vault -- test-vault
```

The repo includes a `test-vault/` you can open in Obsidian. After
`install-in-vault`, enable the plugin and add `Shared/Family` as a shared
folder.

### Publish a release

Same flow as [obsidian-done-task](https://github.com/kianenigma/obsidian-done-task):

```bash
npm run release -- patch   # bumps package/manifest/versions, commits, tags
git push origin main 0.1.1 # tag name = version, no "v" prefix
```

Pushing the tag runs `.github/workflows/release.yml`, which lints, tests,
builds and opens a **draft** GitHub release with `main.js`, `manifest.json`,
`styles.css` (what Obsidian / BRAT download) and an installable zip.

For a test build, use a pre-release version such as
`npm run release -- 0.1.0-beta.1`: tags with a `-suffix` are published right
away as a GitHub **pre-release** instead of a draft.

### Obsidian CLI checks

With Obsidian running and CLI enabled (**Settings → General → Command line
interface**), from `test-vault/`:

```bash
obsidian plugins:restrict off
obsidian plugin:reload id=shared-vault-utils
obsidian eval code="app.fileManager.getAvailablePathForAttachment('x.png','Shared/Family/Trip.md').then(p=>p)"
# → Shared/Family/attachments_vkphomeagent/x.png
obsidian eval code="app.fileManager.getAvailablePathForAttachment('x.png','Private/Solo.md').then(p=>p)"
# → attachments/x.png
```

## License

MIT
