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
- The Python tool can't open some files that are in the project folder. It said an APK in `builds/` didn't exist, but the shell could open it fine. The Python tool probably works on a copy of the folder that skips big files. Fix: let it open those files too, or at least say "this file was skipped" instead of "file not found".
- The file-search tool's name pattern doesn't ignore letter case. Searching for `**/[Tt][Oo][Dd][Oo]*.md` found nothing even though `TODO.md` sits in the folder, while a shell search found it. A case-insensitive pattern should match regardless of how the file is named on disk.
- The file-search tool's `glob` filter fails on brace patterns that contain slashes, such as `{src/lib/**,src/components/**}/*.ts`. It answered "No matches in 0 files" (so nothing was searched at all) instead of matching or saying the pattern isn't supported. Fix: support braces with paths, or report a bad pattern.
- Expo Router's typed routes (`.expo/types/router.d.ts`) only update while `npx expo start` runs, so new screens fail `npx tsc --noEmit` with route-type errors until the dev server has run once. Agents adding routes need to know to start it briefly (e.g. `npx expo start --port 8099`, then stop it).
- With the desktop dev server running (`npm run desktop:dev`, Metro on port 8081), adding non-route files under `src/` made it rewrite `.expo/types/router.d.ts` with bogus routes such as `/../lib/schedules/cron` and without the new `/schedules` screen. `npx tsc --noEmit` then failed on correct code. Starting a fresh `npx expo start --port 8099` for ~40 s regenerated the file correctly. Restart the dev server after adding screens, or regenerate before typechecking.
- `edit_file` changed `package.json` although it hadn't been read in the chat, even though the tool says it refuses unread files. The read-before-edit check doesn't seem to apply to every file.
- Two chats in the same project can edit the same files at the same time without knowing it. While the Kanban board was being planned, another chat (building schedules) was changing `src/lib/chat.ts`, `store/chats.ts`, `tools/index.ts` and others; it only showed because line numbers moved between two reads. Fix: show in the context note (or refuse with a clear message) when another chat in the project has a reply running that writes files, or when a file changed since the agent last read it because of another chat.
- Shell output shows `%TEMP%` as the app's own folder (`C:/Users/Dani/AppData/Local/com.danie4588e.clanker/shell-tmp`), not the usual Windows temp folder. Fine, but surprising when a script prints paths; worth saying in the shell tool's description.