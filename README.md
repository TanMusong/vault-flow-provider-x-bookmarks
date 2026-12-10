# X Bookmarks Download

[简体中文](README_ZH.md) | English

Convert X bookmarks into a download task flow — the X data-source provider for [Vault Flow](https://github.com/TanMusong/vault-flow).

## What is this

Periodically fetches the X (Twitter) bookmarks list and describes every tweet's images/videos as download requests for the Vault Flow core to fetch and archive; successfully downloaded items are automatically unbookmarked. Filenames are built from the item ID.

The core handles transfer, concurrency, retries, download records and preview; this package only collects and describes.

## Install

- **Web UI (recommended)**: open the Vault Flow "Providers" page and install/update "X Bookmarks Download".
- **Manual**: download `provider.zip` from [Releases](https://github.com/TanMusong/vault-flow-provider-x-bookmarks/releases) and import it on the Providers page.

## Login & configuration

| Field | Description |
|-------|-------------|
| Cookie | Paste x.com web cookies |
| Task Name | Used as the `{task}` variable in the download path |
| Download Path Template | Storage path relative to the download directory; variables: `{type}/{task}/{author}/{author_id}` |
| Proxy | Optional; SOCKS5 / HTTP supported |

Login state lives in the task's browser context (`BrowserContext`), never in config. When it expires the task is marked "login expired" and its schedule pauses until the user logs in again.

## Development

```bash
npm ci
npm run build
```

Implements the `VaultProvider` interface from `@vault-flow/provider-api`;
see [vault-flow-provider-api](https://github.com/TanMusong/vault-flow-provider-api) for the API reference.

## License

MIT
