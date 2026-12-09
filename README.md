# BetterChat

A small Tauri 2 desktop app that loads the real ChatGPT website at https://chatgpt.com/. On Windows, it uses the installed Microsoft Edge WebView2 runtime rather than shipping Chromium.

## Run

Prerequisites: Node.js LTS, Rust stable (MSVC on Windows), the Visual Studio **Desktop development with C++** workload, and WebView2. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for other platforms.

```sh
npm install
npm run dev
```

The development command also detects a project-local Rust installation in `.tools/`, if present. Other machines can use a standard Rust installation on PATH.

Click **Log in** in ChatGPT and sign in using the website's normal flow. No API key is needed. Cookies and website storage use Tauri's persistent application profile, so closing and reopening the app retains your session until the website expires it or you log out. On Windows the profile is under `%LOCALAPPDATA%\com.betterchat.desktop\`. Treat that folder as private; it is separate from your normal browser profile.

Authentication popups are enabled for HTTPS pages and `about:blank`. Some identity providers may refuse sign-in in an embedded browser. If a provider rejects the webview, use another sign-in method offered by ChatGPT; the app does not bypass provider restrictions. Authentication still needs to be verified with your account.

## Build and check

```sh
npm run check
npm run fmt:check
npm run build:app
npm run build
```

On Windows, `build:app` produces `src-tauri/target/release/betterchat.exe`; `build` additionally creates a per-user NSIS installer in `src-tauri/target/release/bundle/nsis/`. The installer provisions WebView2 if needed. Other platforms should pass the appropriate bundle target, for example `npm run tauri -- build --bundles dmg` on macOS.

## Project layout

- `src-tauri/tauri.conf.json`: starting URL, window options, popup policy, and packaging.
- `src-tauri/src/main.rs`: native application entry point.
- `web/`: minimal bundled fallback asset; the main window loads ChatGPT directly.
- `assets/icon.svg`: editable application icon; regenerate with `npm run tauri -- icon assets/icon.svg`.

This first version establishes the website wrapper and persistent login. A custom plugin system and UI themes are future work. No native commands or remote Tauri capabilities are exposed to the website. Future customisation scripts should be restricted to ChatGPT origins and should not run on identity-provider pages.

## Manual smoke check

1. Start the app and confirm ChatGPT loads.
2. Click Log in and complete your preferred sign-in flow.
3. Close every BetterChat window, reopen it, and confirm the session is retained.
4. Confirm typing, file selection, drag-and-drop uploads, and downloads work for your account.

BetterChat is an independent wrapper and is not affiliated with OpenAI. ChatGPT's service and sign-in requirements still apply.
