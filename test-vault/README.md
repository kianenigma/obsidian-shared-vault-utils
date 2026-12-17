# Test vault

Used by manual QA and `npm run test:e2e`.

| Path | Role |
|------|------|
| `Shared/Family/` | Configured shared folder |
| `Shared/Family/Trip.md` | Shared note; embeds files that currently live in `attachments/` |
| `Shared/Family/local-orphan.png` | Attachment beside the note (migrate candidate) |
| `attachments/beach.png` | Vault-default copy linked from Trip (migrate candidate) |
| `attachments/misrouted-shared.png` | Simulates a paste that missed the shared folder |
| `attachments/private-demo.png` | Non-shared demo attachment |
| `Private/Solo.md` | Outside shared folders; uses vault default attachment path |

Vault attachment setting: `attachments`.
Plugin data preconfigures `Shared/Family` → `vkphomeagent_attachments`.
