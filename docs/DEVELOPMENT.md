# Development

BetterChat uses Tauri 2, Node.js 24 LTS, and Rust stable. Windows builds also need the Visual Studio **Desktop development with C++** workload and WebView2. See the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for platform setup.

```sh
npm install
npm run dev
```

The scripts support a standard Rust installation on PATH or a project-local installation in `.tools/`.

## Workspace storage

Use a Turso libSQL database with a database-scoped read/write token. Copy `.env.example` to `.env` and set:

```dotenv
TURSO_DATABASE_URL=libsql://your-database-your-org.turso.io
TURSO_AUTH_TOKEN=your-database-token
```

Users can open **Setup** in the sidebar at any time to edit tunnel and Turso credentials. Saving Turso credentials refreshes the workspace immediately. The token is encrypted for the Windows account in the app configuration directory; saved in-app credentials take precedence over environment configuration.

For development, `npm run dev` and `npm start` read the repository’s `.env`. Installed Windows apps can read `%APPDATA%\com.betterchat.desktop\database.env`. Environment variables take precedence over `.env` files; credentials saved in Setup take precedence over both.

The schema is applied on first connection. Workspace storage requires a network connection. BetterChat projects are separate from ChatGPT’s own projects. Chat placements store the conversation ID, title, link, and destination. Conversations stay in ChatGPT.

Database credentials are for a personal installation. Public distribution needs individual user authentication and scoped database access. Never bundle a shared database token.

## Checks and builds

```sh
npm run check
npm run fmt:check
npm test
npm run test:ui
npm run build
```

Browser tests use installed Microsoft Edge and an isolated database. Normal tests do not contact Turso. To test your configured database explicitly:

```sh
node scripts/cargo.mjs test turso_round_trip -- --ignored
```

This test creates and removes a temporary project.

On Windows, `npm run build:app` produces `src-tauri/target/release/betterchat.exe`. `npm run build` also creates an installer in `src-tauri/target/release/bundle/nsis/`. `npm start` launches the release executable.

See [MCP setup](MCP.md) and [signed releases](UPDATES.md) for those workflows.

## Source layout

- `web/`: sidebar, project explorer, dialogs, and styling.
- `src-tauri/src/`: native app, storage, MCP, and updates.
- `src-tauri/migrations/`: workspace schema.
- `tests/`: schema and browser tests.
- `assets/icon.svg`: editable app icon.

ChatGPT keeps its own persistent sign-in profile. Workspace commands are restricted to the local app UI. The website can request the move-chat picker but cannot access database credentials.
