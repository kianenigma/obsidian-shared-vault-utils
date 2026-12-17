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
  <img src="docs/settings.png" alt="Plugin settings listing a Shared/Family folder with an inner vkphomeagent_attachments path and a Migrate button" width="640">
</p>

- **Shared folders in settings.** Add any vault folder that another person can
  see.
- **Per-folder attachment path.** Defaults to
  `{os-username}_{vault-attachment-folder}` inside the shared folder (for
  example `vkphomeagent_attachments`).
- **Cheap routing.** Covers paste, editor drag-drop, `app.saveAttachment`, the
  public FileManager helper, and a create-event safety net for file-explorer /
  OS drops that bypass path resolution. Shared notes go to the inner folder;
  everything else keeps your vault setting.
- **One-click migrate.** Indexes attachments under the shared tree **and**
  vault-default attachments linked from shared notes (e.g. after a manual move).
- **Unshare with merge-back.** Removing a shared folder can move its inner
  attachments back to the vault default attachment folder.

## Quick start

1. Install **Shared Vault Utils** (Community plugins / BRAT / copy
   `main.js` + `manifest.json` into
   `.obsidian/plugins/shared-vault-utils/`) and enable it.
2. Open **Settings → Shared Vault Utils → Add folder**.
3. Enter the vault-relative path of the shared folder (for example
   `Shared/Family`).
4. Confirm or edit the inner attachment folder name.
5. If the migrate button appears, use it to pull existing attachments in.

| Before | After |
|:---:|:---:|
| ![Attachment beside the note in the shared folder](docs/before.png) | ![Attachment moved under vkphomeagent_attachments with updated wikilink](docs/after.png) |

<p align="center">
  <img src="docs/routing.png" alt="Shared notes resolve into the inner attachment folder; private notes keep the vault default" width="560">
</p>

## How routing works

Obsidian asks `FileManager.getAvailablePathForAttachment(filename, sourcePath)`
whenever you paste or drop an attachment. This plugin wraps that method:

1. Resolve `sourcePath` (or the active file).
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

Pushing the tag runs `.github/workflows/release.yml`, which builds and opens a
**draft** GitHub release with `main.js` + `manifest.json` attached (what
Obsidian / BRAT download).

### Obsidian CLI checks

With Obsidian running and CLI enabled (**Settings → General → Command line
interface**), from `test-vault/`:

```bash
obsidian plugins:restrict off
obsidian plugin:reload id=shared-vault-utils
obsidian eval code="app.fileManager.getAvailablePathForAttachment('x.png','Shared/Family/Trip.md').then(p=>p)"
# → Shared/Family/vkphomeagent_attachments/x.png
obsidian eval code="app.fileManager.getAvailablePathForAttachment('x.png','Private/Solo.md').then(p=>p)"
# → attachments/x.png
```

## License

MIT
