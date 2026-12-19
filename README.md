<img src="assets/icon.svg" width="64" height="64" alt="">

# Shared Vault Utils

[![CI](https://github.com/kianenigma/obsidian-shared-vault-utils/actions/workflows/ci.yml/badge.svg)](https://github.com/kianenigma/obsidian-shared-vault-utils/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Keep attachments inside the folders you actually share.** When part of your
[Obsidian](https://obsidian.md) vault is co-located with someone else (iCloud,
Syncthing, a shared drive, …), images and files pasted into those notes should
land *inside* that shared tree, not in your private vault-wide attachment
folder where the other person can't see them.

| Before: the shared note's images live in your private `attachments/` | After: they move into `Shared/Family/attachments_kian/`, links updated |
|:---:|:---:|
| ![File explorer: beach, sunset and tram-28 sit in the private attachments folder while "Trip to Lisbon" in Shared/Family embeds them](docs/before.png) | ![File explorer: beach, from-phone, sunset and tram-28 now sit in Shared/Family/attachments_kian; the private sketch stays in attachments](docs/after.png) |

## Features

- **Shared folders in settings.** Add any vault folder that another person can
  see.
- **Per-folder attachment folder.** Defaults to
  `{vault-attachment-folder}_{your-username}` inside the shared folder (for
  example `attachments_kian`), so everyone sharing the folder keeps their own.
- **Routing for new attachments.** Paste, editor drag-drop, `app.saveAttachment`
  and the public FileManager helper all land in the shared folder's attachment
  folder. Everything else keeps your vault setting. A safety net also catches
  files written by other tools, but only once a shared note links them, so
  private attachments arriving via sync are never pulled into a shared folder.
- **Review and move.** Finds attachments under the shared tree **and**
  attachments elsewhere that shared notes link to. Pick which to move in a
  note-grouped list that shows each file's current and new path (fast with
  thousands of files). Links are updated without Obsidian's per-file
  "Update links?" prompt. The other person's own `attachments_{name}` folder is
  never touched.
- **Unshare with merge-back.** Stopping sharing can move the inner attachments
  back to wherever Obsidian's own setting would put them.
- **Desktop and mobile.** Tested on Obsidian 1.5.8 and latest, and under
  Obsidian's mobile emulation.

<p align="center">
  <img src="docs/settings-ui.png" alt="Plugin settings: the Shared/Family card shows the route Shared/Family/attachments_kian/ with the folder name editable in place, and a strip listing four attachments still outside the shared folder" width="720">
</p>

<p align="center">
  <img src="docs/settings-list-modal.png" alt="Review and move picker: attachments grouped by the note that links them, each showing its current path and, underneath, its new path in Shared/Family/attachments_kian" width="720">
</p>

## Install

- **Community plugins:** search for **Shared Vault Utils** in Settings →
  Community plugins → Browse, install and enable.
- **BRAT:** add `kianenigma/obsidian-shared-vault-utils`.
- **Manually:** download `main.js`, `manifest.json` and `styles.css` from the
  [latest release](https://github.com/kianenigma/obsidian-shared-vault-utils/releases/latest)
  into `<vault>/.obsidian/plugins/shared-vault-utils/`, then enable the plugin.

## Quick start

1. Open **Settings → Shared Vault Utils → Choose a shared folder**.
2. Pick the folder you share (for example `Shared/Family`).
3. Edit the attachment folder name right in the route line if you like.
4. If attachments are listed as outside the shared folder, use
   **Review and move…** to pull them in. The command
   **Move attachments into the current note's shared folder** does the same
   from a note.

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
npm run screenshots    # regenerate the README screenshots in docs/
```

`OBSIDIAN_MOBILE=1 npm run test:e2e` runs the e2e suite under Obsidian's mobile
emulation (CI does this too).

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
`styles.css` (what Obsidian / BRAT download) and an installable zip. Check
the draft and publish it: Obsidian only sees published releases.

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
