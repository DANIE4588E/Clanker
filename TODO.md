Make remote backend streaming faster.
Add ability to sync skills between remote backends.
Make remote backend commands work in app.
Add MCP server support.
Add permissions for projects.
Allow community plugins.
Optimise chat loading.
Desktop app.
~~KanBan.~~ Done: task board in the desktop side panel (1.3.0-beta.24). Still to do: a board on phones.

## Harness issues
- [x] Python now flags snapshot exclusions and checks missing paths against the workspace. Ignored builds still need the shell.
- [x] File globs support character classes such as `[Tt]` and paths inside braces, including zero-directory `**/` matches.
- [x] `npm run typecheck` refreshes stale or polluted route declarations before checking. The SDK 58 Windows watcher can still reintroduce bogus routes; see AGENTS.md.
- [x] Shell diffs, moves of unread files and replayed job results no longer grant edit permission. Active chats in a shared project trigger a warning.
- [x] The Windows shell description explains `TEMP` and `TMP`.
- [x] Sync tests no longer need `--test-force-exit`; a regression check detects lingering timers.
