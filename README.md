# BetterChat

A Tauri 2 desktop app with a ChatGPT webview and an independent project workspace. On Windows, it uses Microsoft Edge WebView2 rather than shipping Chromium.

## Run

Prerequisites: Node.js 24 LTS, Rust stable (MSVC on Windows), the Visual Studio **Desktop development with C++** workload, and WebView2. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for other platforms.

```sh
npm install
npm run dev
```

The development command also detects a project-local Rust installation in `.tools/`, if present. Other machines can use a standard Rust installation on PATH.

Click **Log in** in ChatGPT and sign in using the website's normal flow. No API key is needed. Cookies and website storage use Tauri's persistent application profile, so closing and reopening the app retains your session until the website expires it or you log out. On Windows the profile is under `%LOCALAPPDATA%\com.betterchat.desktop\`. Treat that folder as private; it is separate from your normal browser profile.

Authentication popups are enabled for HTTPS pages and `about:blank`. Some identity providers may refuse sign-in in an embedded browser. If a provider rejects the webview, use another sign-in method offered by ChatGPT; the app does not bypass provider restrictions. Authentication still needs to be verified with your account.

## Projects and Turso

The sidebar shows the current project at the top. Click its name to switch projects; **New project** is at the bottom of the dropdown. The last chosen project is remembered on this device, and the workspace loads automatically at startup. Below the project name is a layer-style tree: every level lists its child folders first, followed by its tasks and chats. Expand a folder to see its contents; clicking a chat opens it in ChatGPT. Use the arrow keys to move through, expand, or collapse the tree, and Enter to open an item.

Click **Project files** to browse the current project's root, or use its **+** button to create a root folder. Open a folder to rename it, move it, delete it, or create a nested folder. Moves carry the whole subtree; deletion requires confirmation. Names must be unique within the same parent (ASCII case-insensitive). Use **Refresh** to load changes from other sessions. The compact ChatGPT control at the bottom returns to the website without reloading your conversation.

These are BetterChat's own projects and do not mirror ChatGPT's native projects. To organise an existing conversation, right-click its entry in ChatGPT's sidebar history and choose **Move to BetterChat project…**. Select a project, then select a folder (nested folders are shown as full paths) or the project root. Saved chats appear under **Chats** in the destination and open in the existing ChatGPT webview. Moving the same chat again updates its single saved placement.

BetterChat stores only the conversation ID, title, link, and destination in Turso. The conversation itself stays in ChatGPT and remains in its native history. Deleting a BetterChat folder returns its saved chats to the project root; deleting a BetterChat project removes its saved placements without deleting conversations in ChatGPT. Hold Shift while right-clicking to use the ordinary browser context menu. The context-menu integration recognises sidebar conversation links and uses event delegation so it also works after ChatGPT updates its history without reloading the page. It may need adjustment if ChatGPT changes its sidebar markup or conversation URL format.

Use an existing **Turso libSQL database**, with a database-scoped read/write token. Copy `.env.example` to `.env` in the repository root and fill in:

```dotenv
TURSO_DATABASE_URL=libsql://your-database-your-org.turso.io
TURSO_AUTH_TOKEN=your-database-token
```

Run `npm run dev` to read `.env` during development. If you add the file after opening the app, click **Retry**. For the release executable, run `npm start` from this repository to launch it with `.env`; restart the app after editing this file. When launching an installed app directly, use the same environment variables or put these settings in `%APPDATA%\com.betterchat.desktop\database.env` on Windows. Environment variables take precedence over configuration files. No token is embedded in the build or sent to the website.

On first connection, the backend applies the repeatable schema in `src-tauri/migrations/001_projects.sql`. It creates only `betterchat_` tables, indexes, and triggers. SQL constraints enforce valid parents, project boundaries, duplicate-name checks, and cycle prevention. All project and folder reads/writes go to Turso; this version requires a network connection and has no offline queue. On a failed write, refresh before retrying because the server may already have committed it.

The database token is for a personal installation. A shared public distribution would need individual user authentication and appropriately scoped database access instead of bundling a shared token.

To explicitly verify your configured database, run `node scripts/cargo.mjs test turso_round_trip -- --ignored`. This live test creates one uniquely named temporary project, checks nested-folder persistence, rename, move, and cycle rejection, then removes that exact test project. Normal tests do not contact Turso.

## Contextual tasks and MCP

BetterChat now includes an MCP server that starts with the app. An AI connected to it can save tasks with planning context, decisions, acceptance criteria, dependencies, and progress in Turso. Tasks appear under their project/folder in the sidebar. Open a task and choose **Start task** to send its saved brief in a separate ChatGPT window, or **Open as draft** to review it first. The planning conversation stays open.

The Windows app includes the official tunnel client inside its executable. First-run setup (or the **MCP** button) guides you through authorizing a tunnel, saving its details securely, and enabling it in ChatGPT. No separate client download, terminal, or tunnel `.env` configuration is needed. The helper starts and stops with BetterChat; saved keys are encrypted for your Windows account. See [connection setup and task workflow](docs/MCP.md) for account requirements and verification.

## Automatic updates

The updater-enabled version is **0.1.3**. Installed apps check GitHub Releases automatically, download newer versions in the background, and offer **Restart and update** when the signed package is ready. Users can keep chatting until they choose to restart. The **Updates** control in the sidebar provides a manual check and progress. Existing 0.1.0 users need to install 0.1.3 once.

Version tags trigger the Windows release workflow. See [publisher setup and release instructions](docs/UPDATES.md) for the signing key, GitHub secret, version bump command, and publishing process. Update packages include the bundled tunnel helper. Ordinary local edits and untagged commits do not publish a release.

## Build and check

```sh
npm run check
npm run fmt:check
npm test
npm run test:ui
npm run build:app
npm start
npm run build
```

On Windows, `build:app` produces `src-tauri/target/release/betterchat.exe`; `build` additionally creates a per-user NSIS installer in `src-tauri/target/release/bundle/nsis/`. The installer provisions WebView2 if needed. Other platforms should pass the appropriate bundle target, for example `npm run tauri -- build --bundles dmg` on macOS.

## Project layout

- `src-tauri/tauri.conf.json`: starting URL, window options, popup policy, and packaging.
- `src-tauri/src/main.rs`: native application entry point.
- `src-tauri/src/store.rs`: Turso connection, configuration, and project/folder commands.
- `src-tauri/migrations/`: database schema and tree integrity rules.
- `web/`: bundled sidebar, project explorer, dialogs, and styling.
- `tests/`: schema tests and browser interaction tests. UI tests use an isolated in-memory SQLite database behind a simulated native bridge, not your Turso database. They run in installed Microsoft Edge.
- `assets/icon.svg`: editable application icon; regenerate with `npm run tauri -- icon assets/icon.svg`.

The app uses Tauri's `unstable` multiwebview feature to place ChatGPT beside the bundled workspace. The ChatGPT view remains mounted when you switch to Projects, preserving the current conversation. Project/database commands are restricted to the local `main` webview. The exact `https://chatgpt.com` origin in the `chatgpt` webview has one narrow command: request the trusted local move-chat picker with a validated conversation URL and title. It cannot read projects, select a destination, write placements, or access credentials. Authentication popups have no workspace permissions. The app identifier and browser data directory remain unchanged from the original wrapper. A custom plugin system and UI themes are future work.

## Manual smoke check

1. Start the app and confirm ChatGPT loads.
2. Click Log in and complete your preferred sign-in flow.
3. Close every BetterChat window, reopen it, and confirm the session is retained.
4. Confirm typing, file selection, drag-and-drop uploads, and downloads work for your account.
5. Configure Turso, create a project from the header dropdown and add nested folders, then close and reopen the app and confirm the project selection and tree reload.
6. Move a folder to the project root, verify its children moved with it, then test rename and the delete confirmation.
7. Right-click a recent ChatGPT chat, select a project and a nested folder, and confirm it appears under Chats at that destination. Move it again and confirm there is only one saved placement. Open it from the project explorer.

BetterChat is an independent wrapper and is not affiliated with OpenAI. ChatGPT's service and sign-in requirements still apply.
