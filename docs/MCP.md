# Contextual tasks and the embedded MCP

BetterChat starts its MCP server inside the desktop process. Users do not need Node, a terminal, or a separately launched server. It listens on loopback, normally port 1435, and stops with the app. If that port is occupied it chooses an available port. The sidebar's **Setup** button opens setup and connection health.

## Task workflow

1. Select a BetterChat project in the sidebar and plan work in ChatGPT.
2. With BetterChat's MCP connected and enabled in that conversation, ask: “Create tasks for this plan in my current BetterChat project. Include the relevant context, decisions, constraints, acceptance criteria, and dependencies for each task.”
3. The AI resolves the project and folders, then calls `create_tasks`. Tasks appear in the project tree; the app checks for changes every 15 seconds. Refresh loads them immediately.
4. Open a task to review its saved brief. **Start task** opens a separate ChatGPT window and sends that brief when the composer is ready. **Open as draft** prepares it for review before sending. The planning conversation stays open.
5. When ChatGPT assigns a conversation URL, BetterChat saves it against the task. **Resume chat** reopens it. Each new working chat retains a snapshot of the brief it started with.
6. Ask the working AI to call `update_task` with progress or completion, or use **Update progress** in BetterChat. A future working chat includes that progress summary.

The MCP receives tool arguments, not the conversation transcript. The planning AI must explicitly supply useful context for each task. A source-chat URL is only a reference; a new chat cannot automatically read another conversation. Task briefs are user messages, not hidden system instructions. Manual task creation and **View / copy handoff** are available even without a connected MCP.

The website integration waits for sign-in and the composer. It preserves an existing draft until you explicitly replace it. It never automatically resends after a prepared handoff is reloaded. If the website's editor changes or Send is unavailable, review/send the draft yourself or copy the handoff. Actual sign-in, sending, and MCP availability depend on your ChatGPT account and enabled connection.

## Connect ChatGPT once

The Windows app embeds the official OpenAI tunnel client and installs the verified helper automatically on first launch. There is no separate download, executable picker, terminal, or tunnel environment file to manage.

1. The connection wizard appears on first use; reopen it using **Setup** in the sidebar. **Set up later** keeps manual tasks available.
2. Choose **Open OpenAI Tunnels** to create/select a tunnel in your account, and **Create runtime key** to obtain a key with Read and Use access. Account pages open in your default browser. Tunnel access depends on your account/workspace; BetterChat cannot grant it.
3. Paste the ID and runtime key into BetterChat and choose **Save and connect**. Windows encrypts the key for the current user. It is stored locally, never returned to the UI, and never stored in Turso or sent to ChatGPT. The key field clears after saving.
4. Wait for **Tunnel ready**. BetterChat checks startup readiness and a successful authenticated poll. Key/permission failures show an error. **Retry connection** works without restarting the app.
5. Choose **Open ChatGPT settings**. This opens a separate window sharing your ChatGPT session, preserving the planning conversation. Choose **Connection: Tunnel**, select/paste your ID, and enable BetterChat in your conversation. See the [official guide](https://github.com/openai/tunnel-client/blob/v0.0.22/docs/end-user-guide.md#connect-chatgpt).
6. Ask ChatGPT to list your BetterChat projects to verify an actual tool call. Tunnel readiness alone does not prove the connection is enabled in that conversation. ChatGPT controls connection permissions and write approvals.

Later launches reconnect automatically. **Disconnect** stops the helper and keeps its settings. **Forget saved key** removes the saved credential and disables automatic reconnect; it does not revoke the key in your OpenAI account. Local MCP and manual tasks remain available.

Existing tunnel environment settings migrate once into encrypted settings. In-app settings take precedence afterward, including after disconnect/forget. The executable-path override remains available for development. Secure in-app key persistence currently targets Windows.

This is a private installation path. A public product still needs account onboarding and isolated per-user storage plus a managed relay or supported per-user tunnel provisioning. Do not distribute one shared Turso token, tunnel runtime key, or tunnel identity to customers.

## Bundling and notices

Build scripts fetch a pinned official release, verify SHA-256 against `third-party/tunnel-client/manifest.json`, and extract only the expected executable. BetterChat embeds the verified binary, extracts it to a versioned local helper directory, and verifies it before reuse. Cached archives avoid repeated build downloads. No binary is committed to Git, and there are no runtime downloads. Licenses are embedded and accessible in **Setup → Open-source notices**. The Windows installer includes the helper through the self-contained application executable. A Windows process job ensures that closing or terminating BetterChat also stops its helper tree.

## Tools and storage

| Tool | Purpose |
| --- | --- |
| `list_projects` | Resolve project IDs and the desktop's selected project. |
| `list_folders` | Resolve nested folder IDs within a project. |
| `list_tasks` | List project tasks, optionally filtered to a folder. |
| `create_tasks` | Atomically save 1–30 contextual tasks and dependencies. |
| `get_task` | Retrieve a full brief, progress, dependencies, and working-chat links. |
| `update_task` | Save status and a useful progress summary. |

Creation requires a stable `request_id`. Retry the identical payload with the same ID after a timeout; changing the payload under an existing ID is rejected. Dependencies can refer to keys in the same batch or existing task IDs in the same project. Invalid dependencies and cycles roll back the entire batch. Statuses are `todo`, `in_progress`, `blocked`, `done`, and `cancelled`.

Migration `003_tasks.sql` adds BetterChat task tables alongside existing project/chat tables. Deleting a folder moves its tasks to the project root. Deleting a project deletes its tasks and saved handoffs, without deleting ChatGPT conversations. The app stores the supplied brief and each working-chat prompt snapshot in Turso; it does not scrape or automatically upload chat transcripts.

The listener requires `X-BetterChat-Key`, generated in `%APPDATA%\com.betterchat.desktop\mcp.key`. It rejects browser Origin headers and unexpected Host headers. The tunnel receives the local header automatically. Neither Turso credentials nor the MCP key are exposed to ChatGPT's page. Each task window can claim only its own handoff; the planning view cannot read task briefs through native commands.

## Verification

```sh
npm test
npm run test:ui
node scripts/cargo.mjs test
npm run tauri -- build --debug --no-bundle
node scripts/native-task-smoke.mjs
```

The last command is an opt-in live Turso check. It starts its own app/profile, creates one temporary project, tests authenticated MCP tool calls, atomic batches/retries/dependencies, and the native handoff window, then removes that project and stops only its own app process. ChatGPT is replaced with an intercepted editor fixture: this test sends no real AI messages and does not verify a cloud ChatGPT connection.

After `npm run build:app`, pass `--release` to the smoke script to verify the release executable instead.

`node scripts/native-connection-smoke.mjs` checks the real embedded tunnel client against a local control-plane fixture with synthetic credentials. It verifies first-run setup, encrypted persistence, MCP forwarding, revoked authorization, retry, automatic reconnect, helper reuse, and shutdown/disconnect/forget. It uses its own profile/configuration directory and does not use your OpenAI account or Turso data. It also accepts `--release`.
