# Clanker desktop

The desktop app is the same app as the phone app. The Expo web build of `src/` runs in a Tauri window, and a Rust host does what a browser can't: file access, the shell, the keychain, dialogs and talking to other devices. A feature added in `src/` reaches both apps. The only desktop-specific code is the host here and a few shims.

## Layout

| Path | What it is |
| --- | --- |
| `host/` | The host library (axum). It serves two APIs (see below). |
| `p2p/`, `p2p-android/` | Reaching devices from any network with iroh, and the same for the phone app (experimental; see "Devices"). |
| `whatsapp/`, `whatsapp-android/` | The user's own WhatsApp as a linked device: the client, its messages and the rules for sending. The host serves it at `/local/whatsapp/<what>`, and `../modules/clanker-whatsapp/` has the same on an Android phone, which links by a typed code instead of a scanned one. Each device has its own link. The phone needs `npm run build:p2p` before the Android build; without that it says to link on a computer. |
| `app/` | The Tauri shell. It starts the host, passes its address and token to the page in `window.__CLANKER_DESKTOP__`, and adds the tray icon. Closing the window exits the app or only hides it, as set in Settings → Desktop (see below). |
| `headless/` | `clanker-host`: the host without a window, for a computer that only lends its files, and for tests. |
| `../src/platform/` | The web side: `desktop.ts` talks to the host, and `web/*` stands in for native modules (expo-file-system, secure store, pickers, WebView, …). `metro.config.js` swaps them in for web builds only, so the phone build is unchanged. |
| `../src/components/desktop/workbench/` | The workbench: files, viewers, browsers and terminals on the right (see below). |
| `../src/lib/devices/` | Devices: the signed client, the agent's device tools, pairing, syncing, chats that run on another device, and what this one answers others (`rpc.ts`). See "Devices" below. |
| `../modules/clanker-host/` | The same device API on Android, without files or a shell (Kotlin). |

### The two APIs

- **Local API** (`/local/*`, 127.0.0.1 only, a token made at each launch). The page's file system, secrets, shell, dialogs and host settings. Its synchronous parts (expo-file-system's `exists`, `writeSync`, …) use synchronous XHR, which takes well under a millisecond over loopback.
- **Device API** (`/v1/*`, on the LAN once a device is paired, port 8790 by default). Paired devices sign every request with HMAC, as the remote bridge's clients do: signed method, path, time, nonce and body hash, a replay cache, and signed answers to `/v1/info`. A device with full access reaches only the shared folders. A sync-only one reaches no files and no shell. `/v1/pair` and `/v1/app/*` are forwarded to the app itself and answered by `src/lib/devices/pairing.ts` and `rpc.ts`. Everything in `/v1/app/*` is also encrypted (AES-256-GCM, `seal.ts`) with a key made from the pair's token, as it carries chats and API keys.

## Computer use

Computer use works in the desktop app on Windows and macOS; the macOS section below covers the permissions it needs there.

Use `/computeruse` followed by a task. Moving the pointer, clicking, scrolling and typing do not pause the agent. You share the pointer and keyboard focus, so your input can change where an action lands. Use **Stop** or press **Esc Esc** for an immediate stop. You can also ask the agent to exit computer use. It calls `computer_stop` in chat or dictation and `stop` in live mode. This ends the session without changing your computer use settings. Start another task with `/computeruse`.

**Hide Clanker while working** applies to chat, dictation and live mode. When enabled, only the main window minimizes to the taskbar (the Dock on macOS). The orb stays on screen either way. If the orb cannot open, the main window stays available.

`computer_window` tries to bring an existing window for the executable to the front before launching it. If the launcher uses a different process name or a dialog blocks focus, list the windows and focus the intended window by ID. During a computer task the owning chat cannot run shell commands or delegate to agents. End the session with `/computeruse off` before switching to shell work.

Run `npm run test:computer` and `cargo test --manifest-path desktop/host/Cargo.toml --lib computer_tests` from the repository root. On Windows, for an interactive check with Excel installed and closed, run `cargo test --manifest-path desktop/host/Cargo.toml --lib open_excel_twice -- --ignored --nocapture`. Leave the mouse and keyboard idle. The test opens Excel, checks that both requests foreground the same window and leaves it open for inspection. To check reuse when Windows may deny focus, minimize the single Excel window and run the same command with `reuse_minimized_excel` in place of `open_excel_twice`. This checks that both requests keep the same window handle, including when Windows refuses activation.

## The window, the background and the web version

One page does all the work: the desktop window's. It runs the chats, keeps the data and answers other devices. Everything else is a view of it.

- **Closing the window** (Settings → Desktop → When the window closes) either exits, or minimizes to the tray: the window is hidden and its page goes on at full speed, so replies, background jobs, sync and the web version carry on. Until you choose, closing minimizes while paired devices may use the computer, and exits otherwise.
- **Starting** (When Clanker starts) opens the window, or starts in the background with only the tray icon. Click the icon, or start Clanker again, to open the window. Its menu has Open Clanker, Open in browser and Quit.
- **The web version** is the same build in a browser on the same computer, at `http://127.0.0.1:8791` (another free port if that one is taken). Open it from Settings → Desktop or the tray icon. It works while the window is hidden, and stops when Clanker quits.

How the web version works:

| File | What it does |
| --- | --- |
| `host/src/web.rs` | Serves the build on a port of its own and lets browsers in. A link carries a code that works once, for 10 minutes; the browser trades it for a key it keeps, and the key for the local API's token at each load. |
| `host/src/link.rs` | Carries messages between the window's page (the *engine*) and the browsers' pages (*clients*). |
| `../src/platform/link.ts` | Both ends of it. A function wrapped in `engineSync` or `engineAsync` runs in the engine wherever it's called from. |
| `../src/lib/mirror.ts` | Keeps a client's stores the same as the engine's. A store passed to `mirror` has its actions run by the engine, and its changes sent to every client as small patches (`patch.ts`). Chats go without their messages until one is opened (`chatWire.ts`). |

So only the engine writes to disk, and there's nothing to merge. Keep to that in new code: a new store that's saved needs `mirror`, and a function that starts work, or keeps something in memory that other calls need (a reply's controller, a waiting question), needs `engineSync` or `engineAsync`. What each page has for itself (the chat on screen, the model picked, the workbench's layout) isn't mirrored, and goes along with each call (`../src/lib/view.ts`).

`npm run test:mirror` checks the mirroring with both pages in one process.

## Running it

You need Rust (rustup) and the repo's npm packages. Tauri on Windows also needs WebView2, which Windows 11 includes.

The workspace uses a local copy of `ort-sys` 2.0.0-rc.12 from crates.io. The only source change is in `vendor/ort-sys/build/dynamic_link.rs` so Cargo's nested build paths put DirectML.dll beside the executable. Remove the Cargo patch and local copy together once `transcribe-rs` supports an ONNX Runtime wrapper with the upstream path fix.

```powershell
npm run desktop:dev      # the app with live reload, served by the Expo web dev server on :8081
npm run desktop:build    # installer: desktop/target/release/bundle/nsis/Clanker_<version>_x64-setup.exe
npm run desktop:host -- --data C:\clanker-host --name "Home PC" --share D:\Projects --lan --pair
```

`npm run build:all` builds the Android APKs and the desktop installer of the computer it runs on, puts them in `builds/<version>/`, and uploads them to the release of that version. The rest comes from [.github/workflows/release.yml](../.github/workflows/release.yml), which the same command starts: the Mac dmg and updater archive on a `macos-15` runner, and the Windows installer cross-built on Linux with cargo-xwin (it builds the signed APKs too). On a Mac, `--only macos` builds the dmg and updater archive here instead of waiting for a runner; on Windows it asks the runner for them.

The scripts take the version from `app.json`, so both apps carry the same one. `desktop:dev` keeps its data in a `dev` subfolder and uses the "Clanker Dev" keychain service, so it never touches the installed app's chats. It also has its own app identifier (`com.danie4588e.clanker.dev`) and is called "Clanker Dev", so both can run at the same time. If both share with paired devices, give one of them another port in Settings → Devices, as both start with 8790.

In development the web version is the dev server's page, let in by the same link.

Keep `desktop:dev` running while editing the frontend. If the window stops reflecting saved edits, focus **Clanker Dev** and press **Ctrl+R** once. This reloads the page and reconnects Expo Fast Refresh without restarting Metro or the Rust host. Rust host changes still need a rebuild, which Tauri's dev watcher handles.

To try it without the app, build the web version with `npx expo export --platform web --output-dir desktop/dist`, run the host with `--web desktop/dist --local-port 8955 --local-token test`, and open `http://127.0.0.1:8791/?desktop=8955:test` as the engine. The host prints a link for the clients.

Host tests: `cd desktop; cargo test -p clanker-host -p clanker-p2p -p clanker-whatsapp`. `cargo test -p clanker-p2p -- --ignored --nocapture` also connects two over the internet.

### macOS

macOS 13 or newer. You need the Xcode Command Line Tools (`xcode-select --install`), Rust (rustup), Node 22, and the repo's npm packages (`npm install`).

macOS 14 or newer is recommended. On macOS 13, WebKit ignores the hidden-window background policy (background throttling), so replies and sync can slow down while the window is closed to the menu bar.

```sh
npm run desktop:dev      # the app with live reload, as on Windows
npm run desktop:build    # Clanker.app, its dmg and the updater archive
```

`npm run desktop:build` writes three things:

- `desktop/target/release/bundle/macos/Clanker.app`
- `desktop/target/release/bundle/dmg/Clanker_<version>_<arch>.dmg` (`aarch64` on an M-series Mac, `x64` on an Intel one)
- `desktop/target/release/bundle/macos/Clanker_<version>_<arch>.app.tar.gz`, which is the auto-update asset

Making the dmg has Tauri drive Finder through AppleScript. The first time, macOS may ask whether your terminal may control Finder (System Settings → Privacy & Security → Automation); allow it and rerun the build.

Dictation needs Microphone, and computer use needs Screen Recording and Accessibility. Grant them under System Settings → Privacy & Security: macOS asks for Microphone when dictation first records, and Settings → Computer lists whichever permissions are still missing, each row opening its pane. Clanker must be restarted after granting Accessibility (the Esc Esc stop key is set up at launch). If a pane doesn't list Clanker yet, add it there with the + button. Dictation and notifications are set up by the app; computer use needs Accessibility as well as Screen Recording.

Reply notifications show as banners when a reply finishes while Clanker isn't in front (hidden, minimized or behind another app); clicking one brings Clanker back and opens the chat. Allow Clanker under System Settings → Notifications to see them.

The build isn't signed with a Developer ID or notarized. An app built on this Mac opens normally. One copied from GitHub or downloaded in a browser is quarantined. On macOS 15 (Sequoia) and newer, right-click → Open no longer works: try to open the app, then allow it in System Settings → Privacy & Security → Open Anyway, or run `xattr -dr com.apple.quarantine /Applications/Clanker.app`.

For macOS auto-update to find a release, attach the `.app.tar.gz` to it, under the name the build gives it (and the dmg for new installs): `npm run build:all` uploads the ones built here, and its [.github/workflows/release.yml](../.github/workflows/release.yml) run (or pushing the tag) uploads the ones built on a runner. The app installs its updates from the archive, and looks for the Apple Silicon `Clanker_<version>_aarch64.app.tar.gz` or the universal `Clanker_<version>_universal.app.tar.gz`, so a release with only an Intel (`_x64.app.tar.gz`) build isn't offered as an update.

## Plugin sign-ins

A plugin that signs in on its provider's own page opens that page in the default browser and waits for the browser to bring its code back (the flow itself is in [../README.md](../README.md)):

| Piece | What it does |
| --- | --- |
| `../src/platform/web/expo-web-browser.ts` | Stands in for `expo-web-browser` in the web build. `openAuthSessionAsync` posts the authorize URL, its return address and its `state` to `POST /local/oauth/begin`, then holds `POST /local/oauth/wait` open until the redirect arrives, the person gives up, or ten minutes pass. |
| `host/src/oauth.rs` | Holds the sign-in open: points the system's handler for the return scheme at this app, opens the browser, matches the redirect to the sign-in it started (same return address, same `state`), and hands the whole URL back to the page. Nothing about the sign-in is written to the log. |
| `app/src/main.rs` | Brings the link in. On Windows and Linux the redirect starts a second process with the link among its arguments, and the single-instance plugin passes them to the app already running; on macOS the running app is handed an event. The schemes come from the Expo config, which `../scripts/desktop.mjs` writes into the Tauri config. |
| `../src/lib/plugins/browserSignIn.ts` | Keeps which page is waiting. Only the one that started the sign-in takes the link — the window's page, or one page of the web version — so its row offers **Cancel**. The page then checks the state again and redeems the code with its own PKCE verifier (`../src/lib/plugins/auth.ts`), exactly as on a phone. |

Windows and Linux let a running app claim a URL scheme, so the app can take the redirect back for a client ID typed into it, Google's included, with no rebuild — and the claim is kept: whichever of Clanker and Clanker Dev signed in last is the one the browser returns to afterwards. macOS settles that when an app is installed, so a Mac build only takes back the schemes it was built with, and says so instead of opening a browser it could never hear back from.

The hand-off was checked on Windows with a stand-in sign-in page rather than a provider's own, and the link was handed over by Windows (the same path a browser's redirect takes) rather than by clicking through a real sign-in. macOS and Linux, and a real provider sign-in end to end, weren't run.

## Updates

The installed app looks for new versions on GitHub releases, like the phone app (Settings → Updates, `../src/lib/updates.ts`). A release reaches it only if the build for its system is attached under the name the build gives it: `Clanker_<version>_x64-setup.exe` on Windows, `Clanker_<version>_aarch64.app.tar.gz` or `Clanker_<version>_universal.app.tar.gz` on macOS. The window's page downloads it, and `app/src/update.rs` checks it against the SHA-256 GitHub lists, then on Windows runs the installer and quits (the installer opens the new version), or on macOS extracts the `.app.tar.gz`, swaps `Clanker.app` for the new one and relaunches. Neither the installer nor the macOS app is signed with a Developer ID (the Mac app is only ad-hoc signed), so the checksum catches a bad download but not a release someone else put on the repo. Development builds check, but refuse to install. On macOS Clanker updates only a copy in a writable folder such as Applications: one running from a read-only quarantine copy (opened from where it was downloaded) says to move it to Applications and update again, and an app in a read-only folder says to download the new version from GitHub.

## Projects and the workbench

The desktop sidebar puts Schedules, Library, Skills, Plugins and Usage below Search. Use Ctrl+Shift+S (Cmd+Shift+S on macOS) or the sidebar button to collapse or expand it. Search includes individual schedules.

- **Project folders.** A new project is either managed by Clanker, which keeps its files and syncs it, or uses a folder on this computer (New project → A folder on this computer; the picker can also make a new folder). In a folder project, the chats read and write files there, and `run_shell` and terminals start there. New project and Edit project open as a popup. The folder is stored as `Project.folders[deviceId]`. Such a project stays on that computer, and paired devices use it there (see "Devices"). Deleting a project never deletes its folder, and "Delete all files" isn't offered for one. The agent lists such a folder the way git would (`/local/fs/glob`): ignored and hidden files such as `node_modules` and `.git` are left out.
- **The workbench** is the sidebar on the right (`src/components/desktop/workbench/`, shared with the mobile layout). A new workbench starts closed with no tabs. Saved tabs and tabs pinned across chats are restored. Open it with the button at the right of the chat's top bar or with Ctrl+Alt+B (Cmd+Alt+B on macOS). It holds tabs in panes that split right or down (drag a divider to resize it, double-click it to even out):
  - **Files**: the folder of the chat or project on screen, as a tree that refreshes as the agent writes. Right-click for new file or folder, rename, delete, copy path, open with the default app, or show in Explorer (Finder on macOS).
  - **Files opened from it**: PDFs in WebView2's own viewer (the webview's own on macOS), HTML pages live with their scripts, styles and images (served from a host URL scoped to their folder), Markdown rendered, images, video and audio (the host answers Range requests, so players can seek), and text and code in an editor (Ctrl+S saves; Cmd+S on macOS). Views reload when the file changes on disk; an editor with unsaved changes asks first.
  - **Browser**: a real WebView2 view laid over the pane (`app/src/browser.rs`, Tauri's multiwebview API; a WKWebView on macOS), so any site loads and stays signed in. The page places it every frame it moves and hides it while a menu or dialog is over it. Only the app's own page may call its commands.
  - **Terminals**: PowerShell, Command Prompt and Bash (Git Bash, or WSL's bash) on Windows; zsh, Bash and PowerShell on macOS, in a pseudo-console in the host (`host/src/terminal.rs`) and xterm.js in the page. Ctrl+` (Cmd+` on macOS) goes to a terminal. A shell keeps running while its tab is hidden or the sidebar is closed. Its last 512 KB of output are replayed when a view reattaches, including after the page reloads. Ctrl+C copies when text is selected; Ctrl+Shift+C / V copy and paste (Cmd+C, Cmd+Shift+C / V on macOS). A new terminal starts where the last one for that chat or project left off (kept in `terminals.json` in the app's folder, falling back to the chat's own folder), and the tab is named after the folder its shell is working in, which `cd` moves: cmd and bash move their process's folder, which the host reads, while PowerShell keeps its own and is pointed at a prompt that says where it is (`shell-hooks/powershell-prompt.ps1`).
- The layout is saved per window (`localStorage`). Terminals end when the app quits.

## Devices

- **Pairing.** On either device, open Settings → Devices → Add a device, and pick Full access or Sync only. It shows a QR code and a link. Scan the code or open the link on the other device, and both are paired with each other. A code works once, for 10 minutes. Any two devices can pair: phones, computers, or one of each. No token crosses the network: both sides make it from the code and their ids (`pairing.ts`).
- **Access** goes both ways when you pair. Each device can change later what the other may do on it:
  - Full access: run chats here with this device's models, and on a computer use its shared folders and commands.
  - Sync only: chats, files and settings sync, nothing else.
- **Shared folders, the port and the handle** are under Advanced. A host without the app (`desktop:host -- --pair`) prints a link and only lends its files and shell.
- **Finding each other.** Devices tell each other their addresses when they come online. Those are added to the saved ones, as is the address a device calls from once it answers there. They also look for each other with mDNS (`_clanker._tcp`), which a VPN doesn't carry. `reach.ts` checks every 15 seconds while the app is open. On a phone, "Stay reachable in background" keeps it answering while Clanker is closed. It's off by default.
- **The agent** writes paths on other devices as `handle:path` (for example `home-pc:D:/Projects/app/README.md`). read_file, write_file, edit_file, list_files, search_files, move_path and delete_path all take them. run_shell takes `device`. transfer_file copies between any two places: two paired computers send to each other directly when they can reach each other, and otherwise through the device running the chat. In the desktop app, the computer itself is a device too, with its own handle, so the agent can reach any path on it.
- **Syncing** (`sync.ts`) runs a second after a change, when a device can be reached again, every 5 minutes, and with Sync now. "Sync automatically" turns it off everywhere. "Stop syncing" in a chat's menu turns it off for that chat on all devices, until either one starts it again. An icon turns in the chat list, on the chat and on the device while something is moving.
  - What: chats with their attachments, projects, the files Clanker keeps for both, providers with their keys, agent settings, custom instructions, memories, skills, and which plugins are installed.
  - Not: files over 100 MB, projects in a folder of your own, temporary chats, side chats, subscription and plugin sign-ins, on-device models, and how the app looks.
  - A chat changed on both sides is merged (`merge.ts`). Different messages at the same place become versions of the message, as if it had been edited. The same message twice becomes versions of the reply, as if it had been regenerated. The arrows under it switch between them.
  - A file changed on both sides keeps the newest under its name and the other as `name (from Phone).ext`. For anything else the newest change wins.
  - A deletion carries over unless the other side changed the item in the meantime.
- **Chats on another device** (`runs.ts`, `hosted.ts`). Pick a paired device next to its models in the model picker, or use Run on… in the chat's menu. The chat then runs there from whichever device you write on, with that device's model, keys, files and tools. Replies, questions and plans show on both. While the device can't be reached, the chat offers to run on this one.
- **Projects in a folder** show on paired devices with full access while the computer can be reached, and run there. While it can't, they're greyed out, and chats opened before can be read as they last were.
- **Away from home.** Both devices must be able to reach each other. Outside the LAN, a VPN such as Tailscale works: the pairing code lists every address of the computer, the VPN's included.
- **From any network (experimental).** With "Connect from any network" on at both ends, `p2p/` connects the devices with [iroh](https://docs.iroh.computer) by a key each has, directly or through a relay. For every paired device it opens a port on this one's loopback that leads to the other's device API, so to `client.ts` it's one more address, and signing and sealing stay as they are. Only paired keys are let in. Devices learn each other's key when they say hello, so it has to be turned on while they can reach each other. It uses n0's public relays and lookup server, which are meant for development and hobby use: before this stops being experimental, it needs relays of our own (`Node::start` in `p2p/src/lib.rs` picks them). On a phone it needs `npm run build:p2p` before the Android build; without that the setting isn't shown.

## Limits

- There is no relay: devices sync only while they can reach each other.
- iPhones can't be reached by other devices (`modules/clanker-host` is Android only).
- A folder project's files and sources can't be browsed from another device, and chats can't be moved into or out of one from there.
- The agent's file and shell calls on other devices (`handle:path`) are signed, but not encrypted.
- Antigravity's in-app sign-in needs a WebView that can catch its redirect to a loopback address, and the desktop's WebView is an iframe that can't see one. Import its CLI credentials instead. Plugin sign-ins do work here (see "Plugin sign-ins").
- The desktop app has no on-device models (llama.rn) or haptics.
