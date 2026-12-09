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

Click **Projects** in the left sidebar to load the BetterChat workspace. Create projects, add folders at the project root or inside other folders, and use the breadcrumbs or expandable sidebar tree to navigate. Open a folder to rename, move, or delete it. Moves carry the whole subtree; deletion requires confirmation and permanently removes nested folders. Names must be unique within the same parent (ASCII case-insensitive). Use **Refresh** to load changes from other sessions.

These are BetterChat's own projects. They do not mirror ChatGPT projects or organise ChatGPT conversations yet.

Use an existing **Turso libSQL database**, with a database-scoped read/write token. Copy `.env.example` to `.env` in the repository root and fill in:

```dotenv
TURSO_DATABASE_URL=libsql://your-database-your-org.turso.io
TURSO_AUTH_TOKEN=your-database-token
```

Run `npm run dev` to read `.env` during development. If you add the file after opening Projects, click **Retry**. For the release executable, run `npm start` from this repository to launch it with `.env`; restart the app after editing this file. When launching an installed app directly, use the same environment variables or put these settings in `%APPDATA%\com.betterchat.desktop\database.env` on Windows. Environment variables take precedence over configuration files. No token is embedded in the build or sent to the website.

On first connection, the backend applies the repeatable schema in `src-tauri/migrations/001_projects.sql`. It creates only `betterchat_` tables, indexes, and triggers. SQL constraints enforce valid parents, project boundaries, duplicate-name checks, and cycle prevention. All project and folder reads/writes go to Turso; this version requires a network connection and has no offline queue. On a failed write, refresh before retrying because the server may already have committed it.

The database token is for a personal installation. A shared public distribution would need individual user authentication and appropriately scoped database access instead of bundling a shared token.

To explicitly verify your configured database, run `node scripts/cargo.mjs test turso_round_trip -- --ignored`. This live test creates one uniquely named temporary project, checks nested-folder persistence, rename, move, and cycle rejection, then removes that exact test project. Normal tests do not contact Turso.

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

The app uses Tauri's `unstable` multiwebview feature to place ChatGPT beside the bundled workspace. The ChatGPT view remains mounted when you switch to Projects, preserving the current conversation. Command permissions are restricted to the local `main` webview; the ChatGPT view and authentication popups cannot access project commands or database credentials. The app identifier and browser data directory remain unchanged from the original wrapper. A custom plugin system and UI themes are future work.

## Manual smoke check

1. Start the app and confirm ChatGPT loads.
2. Click Log in and complete your preferred sign-in flow.
3. Close every BetterChat window, reopen it, and confirm the session is retained.
4. Confirm typing, file selection, drag-and-drop uploads, and downloads work for your account.
5. Configure Turso, open Projects, create a project and nested folders, then close and reopen the app and confirm they reload.
6. Move a folder to the project root, verify its children moved with it, then test rename and the delete confirmation.

BetterChat is an independent wrapper and is not affiliated with OpenAI. ChatGPT's service and sign-in requirements still apply.
