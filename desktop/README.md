# Clanker desktop

The desktop app is the same app as the phone app. The Expo web build of `src/` runs in a Tauri window, and a Rust host does what a browser can't: file access, the shell, the keychain, dialogs and talking to other devices. A feature added in `src/` reaches both apps. The only desktop-specific code is the host here and a few shims.

## Layout

| Path | What it is |
| --- | --- |
| `host/` | The host library (axum). It serves two APIs (see below). |
| `app/` | The Tauri shell. It starts the host, passes its address and token to the page in `window.__CLANKER_DESKTOP__`, and adds the tray icon. Closing the window keeps the app in the tray while paired devices may use the computer. |
| `headless/` | `clanker-host`: the host without a window, for a computer that only lends its files, and for tests. |
| `../src/platform/` | The web side: `desktop.ts` talks to the host, and `web/*` stands in for native modules (expo-file-system, secure store, pickers, WebView, …). `metro.config.js` swaps them in for web builds only, so the phone build is unchanged. |
| `../src/components/desktop/workbench/` | The workbench: files, viewers, browsers and terminals on the right (see below). |
| `../src/lib/devices/` | Devices: the signed client, the agent's device tools, pairing, chat sync, turn hand-off, and the desktop's answers to other devices (`rpc.ts`). |

### The two APIs

- **Local API** (`/local/*`, 127.0.0.1 only, a token made at each launch). The page's file system, secrets, shell, dialogs and host settings. Its synchronous parts (expo-file-system's `exists`, `writeSync`, …) use synchronous XHR, which takes well under a millisecond over loopback.
- **Device API** (`/v1/*`, on the LAN when "Let paired devices use this computer" is on, port 8790 by default). Paired devices sign every request with HMAC, as the remote bridge's clients do: signed method, path, time, nonce and body hash, a replay cache, and signed answers to `/v1/info`. A device reaches only the shared folders. A read-only device can't write or run commands. `/v1/app/*` is forwarded to the app itself (chat sync, turns) and answered by `src/lib/devices/rpc.ts`.

## Running it

You need Rust (rustup) and the repo's npm packages. Tauri on Windows also needs WebView2, which Windows 11 includes.

```powershell
npm run desktop:dev      # the app with live reload, served by the Expo web dev server on :8081
npm run desktop:build    # installer: desktop/target/release/bundle/nsis/Clanker_<version>_x64-setup.exe
npm run desktop:host -- --data C:\clanker-host --name "Home PC" --share D:\Projects --lan --pair
```

The scripts take the version from `app.json`, so both apps carry the same one. `desktop:dev` keeps its data in a `dev` subfolder and uses the "Clanker Dev" keychain service, so it never touches the installed app's chats.

Host tests: `cd desktop; cargo test -p clanker-host`.

## Projects and the workbench

- **Project folders.** In the desktop app a project lives in a real folder on the computer, chosen with the project (New project → Folder → Choose folder…; the picker can also make a new folder). The project's chats read and write files there, and `run_shell` and terminals start there. New project and Edit project open as a popup. The folder is stored per computer (`Project.folders[deviceId]`), so a synced project keeps each computer's own folder, and phones keep using the app's storage. A project from before, or from another device, shows "Choose a folder for this project" on its page and in the Files pane; choosing one moves the files its chats made into it. Deleting a project never deletes its folder, and "Delete all files" isn't offered for one. The agent lists such a folder the way git would (`/local/fs/glob`): ignored and hidden files such as `node_modules` and `.git` are left out.
- **The workbench** is the sidebar on the right (`src/components/desktop/workbench/`, web build only). It's closed by default. Open it with the button at the right of the chat's top bar or with Ctrl+Alt+B. It holds tabs in panes that split right or down (drag a divider to resize it, double-click it to even out):
  - **Files**: the folder of the chat or project on screen, as a tree that refreshes as the agent writes. Right-click for new file or folder, rename, delete, copy path, open with the default app, or show in Explorer.
  - **Files opened from it**: PDFs in WebView2's own viewer, HTML pages live with their scripts, styles and images (served from a host URL scoped to their folder), Markdown rendered, images, video and audio (the host answers Range requests, so players can seek), and text and code in an editor (Ctrl+S saves). Views reload when the file changes on disk; an editor with unsaved changes asks first.
  - **Browser**: a real WebView2 view laid over the pane (`app/src/browser.rs`, Tauri's multiwebview API), so any site loads and stays signed in. The page places it every frame it moves and hides it while a menu or dialog is over it. Only the app's own page may call its commands.
  - **Terminals**: PowerShell, Command Prompt and Bash (Git Bash, or WSL's bash), in a pseudo-console in the host (`host/src/terminal.rs`) and xterm.js in the page. Ctrl+` goes to a terminal. A shell keeps running while its tab is hidden or the sidebar is closed. Its last 512 KB of output are replayed when a view reattaches, including after the page reloads. Ctrl+C copies when text is selected; Ctrl+Shift+C / V copy and paste.
- The layout is saved per window (`localStorage`). Terminals end when the app quits.

## Devices

- **Pairing.** On the computer, open Settings → Devices, turn on "Let paired devices use this computer", share folders, then tap "Pair a device". Scan the QR code with the phone (Settings → Devices → Scan a pairing code), or paste the link into another computer. A code works once, for 30 minutes. New devices start on "Ask first".
- **Access** is set on the computer for each device:
  - Read only: read and search the shared folders.
  - Ask first: changes and commands need a yes on the device using them.
  - Full access: everything above without asking, and the device can run chats here.
- **The agent** writes paths on other devices as `handle:path` (for example `home-pc:D:/Projects/app/README.md`). read_file, write_file, edit_file, list_files, search_files, move_path and delete_path all take them. run_shell takes `device`. transfer_file copies between any two places: two paired computers send to each other directly when they can reach each other, and otherwise through the device running the chat. In the desktop app, the computer itself is a device too, with its own handle, so the agent can reach any path on it.
- **Chat sync** runs on its own between paired devices:
  - When: at launch, on coming back to the app, a few seconds after a reply, and every 5 minutes.
  - What: chats (with attachments) and projects, in both directions. A chat changed on both sides is kept twice. A deletion carries over unless the other side changed the chat in the meantime.
  - Not synced: workspace files, settings, API keys, memories, and chats with a remote backend.
- **Running replies on a computer.** Use the chat's menu → "Run on…" (it needs full access). The computer writes the reply with its own model, keys, files and tools, and the phone shows it as it comes in. Stop stops it there.
- **Away from home.** Both devices must be able to reach each other. Outside the LAN, a VPN such as Tailscale works: the pairing code lists every address of the computer, the VPN's included.

## Limits

- Phones use computers but don't host. Chat sync and hand-off always go through a computer, so two phones don't sync with each other directly.
- Sign-ins that use the system browser (OAuth subscriptions, Google plugins) aren't supported in the desktop app yet. API keys work.
- The desktop app has no on-device models (llama.rn), notifications or haptics.
- During a hand-off, questions the agent asks (`ask_user`) and plan approvals show on the computer, not on the phone.
