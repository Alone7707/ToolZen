# AToolBox Requirements Audit

This file maps the project document requirements to current implementation evidence.

Status values:

- Done: implemented and verified by current files or commands.
- Partial: implemented but verification is incomplete or scope is narrower than the document.
- Missing: no current implementation evidence.

## V1.0 Core Scope

| Requirement | Current evidence | Status | Remaining proof or work |
| --- | --- | --- | --- |
| Guest mode local-first access | Renderer no longer blocks workspace behind login; guest can use search, links, builtin plugins, clipboard, commands and local settings; plugin import and sync require login | Done | Smoke passed: rtk npm run smoke:guest. |
| Launcher-style UI without uTools visual copy | Renderer uses AToolBox-specific light launcher layout with oversized search input, grouped icon grid, icon-style search results, real local application icons, hidden app type/path metadata, recent/pinned/featured sections and module sidebar | Done | Typecheck/build, guest smoke, browser preview and packaged desktop smoke passed after application icon refresh. |
| User register and login | server/src/main.ts auth APIs are the only account authority; desktop-client/src/main/index.ts auth IPC calls POST /api/auth/register + /api/auth/login and only caches the returned profile plus token; desktop-client/src/renderer/src/App.vue auth form | Done | Endpoint smoke passed: rtk npm run smoke:server. |
| Password hashing | server/src/main.ts uses bcrypt and is the only place passwords are stored or verified; the desktop client keeps no password hash at all, and packaged desktop smoke asserts the local data file contains no passwordHash/salt field | Done | Server endpoint smoke and packaged desktop local-data smoke passed. |
| Legacy local accounts discarded | desktop-client/src/main/index.ts hasLegacyLocalAccounts detects pre-server-auth records (passwordHash/salt) on read and clears users, currentUserId, pinnedLaunchers and serverToken so re-registration against the server is required | Done | Packaged desktop local-data smoke asserts the wipe and that no credentials are left on disk. |
| User profile query and update | Server profile API is authoritative; desktop auth update profile IPC calls PUT /api/user/profile and mirrors the response into the local cache; renderer profile settings; packaged desktop smoke persists a local profile update | Done | Server endpoint smoke and packaged desktop local-data smoke passed. |
| Change password | Server password API is authoritative; desktop auth update password IPC calls PUT /api/user/password then re-logs in to refresh the token; renderer password form; server endpoint smoke verifies a bad old password fails and the new password replaces the old one | Done | Server endpoint smoke and packaged desktop local-data smoke passed. |
| Global shortcut launches main window | desktop-client/src/main/index.ts registers settings shortcut with globalShortcut; scripts/smoke-desktop.mjs asserts shortcutRegistered | Done | Desktop smoke passed: window visible and global shortcut registered. |
| Tray background behavior | desktop-client/src/main/index.ts creates tray and hide/show menu; scripts/smoke-desktop.mjs asserts trayReady and tray menu labels | Done | Desktop smoke passed: tray initialized with Show / Hide and Quit menu items in packaged app. |
| Global search across plugins, quick links, commands, history and local apps | desktop-client/src/renderer/src/App.vue buildSearchResults; local apps via application list IPC; result groups keep plugin > link > command > history > app priority and rank exact, prefix, fuzzy, usage and recency inside each group | Done | Desktop smoke confirms local application scan runs; desktop-client typecheck/build passed after ranking update. |
| Local application list and open | desktop-client/src/main/index.ts scans Start Menu and Desktop shortcuts, filters uninstall/help/documentation shortcuts, reads shortcut targets and IconLocation, batch extracts PNG icons through Windows Shell, deduplicates repeated shortcuts; renderer has icon-only single-line application view and search results; application:open reports shell.openPath errors | Done | Desktop smoke confirms application scan runs, uninstall entries are excluded, native icon extraction returns PNG data, exact QQ results are not duplicated, QQ has a PNG system icon when present, and rendered DOM uses image icons instead of letter icons. |
| Quick link CRUD, search, open count | Main IPC quick-link handlers; renderer links view; server quick-links APIs | Done | Endpoint smoke passed: rtk npm run smoke:server. |
| Plugin list, enable/disable, config, delete, keyword search | Main IPC plugin handlers; renderer plugin center; server plugin APIs; packaged desktop smoke reads a local plugin manifest and persists permissions/config/logs | Done | Server smoke and packaged desktop plugin smoke passed. |
| Builtin plugins: JSON, Base64, URL, timestamp, QR code, text, calculator, color picker | Renderer plugin runner implements all listed plugin codes; color picker uses EyeDropper with fallback output | Done | Static implementation verified in App.vue. |
| Clipboard watcher and history | Main process clipboard polling; renderer clipboard view; server clipboard APIs; scripts/smoke-desktop.mjs asserts clipboardWatcherReady | Done | Server sensitive filtering smoke passed; desktop smoke confirms clipboard watcher initialized. |
| Clipboard privacy switches | Settings include enable, filter, cleanup and max count; main watcher respects settings; packaged desktop smoke verifies sensitive filtering predicate and cleanup keeps favorites while removing expired records | Done | Packaged desktop local-data smoke passed. |
| Custom command CRUD and execution statistics | Main IPC command handlers; renderer command view; server command APIs; renderer reports command execution failures in the status bar | Done | Script command block smoke passed: rtk npm run smoke:server; desktop-client typecheck/build passed after renderer error handling update. |
| Settings page: shortcut, theme, auto launch, clipboard, search history, max history, opacity, auto update | Renderer settings view; main settings save handler; server user settings; system theme resolves to effective light/dark class; max search history is configurable | Done | Guest smoke checks theme/max history UI; packaged desktop local-data smoke verifies search history retention limit. |
| Operation logs | Main appendLog, server logs, renderer logs view; packaged desktop smoke verifies local operation logs persist | Done | Server smoke and packaged desktop local-data smoke passed. |
| Search history | Main search-history IPC; renderer records executed search result; server APIs; local search history retention uses settings.maxSearchHistory | Done | Packaged desktop local-data smoke verifies maxSearchHistory trims old records. |
| Local data import/export | Main data export/import handlers; preload exportData/importData APIs; renderer settings actions; packaged desktop smoke exports a backup file, imports it back and rejects an invalid backup | Done | Packaged desktop backup smoke passed; native file picker is a shell-provided UI wrapper around verified file logic. |
| Server sync settings and pull | Main sync handlers; renderer sync controls; server auth and data APIs | Done | JSON fallback API smoke passed; full MySQL business smoke passed with storage=mysql against 10.0.0.1 on 2026-07-06. |
| Windows desktop package | desktop-client/release-final-shortcut-filter installer and portable exe; desktop-client/release-final-shortcut-filter-zip zip package and unpacked smoke exe | Done | Final installer, portable and zip targets generated with latest shortcut filtering and renderer icon smoke. |

## Database And Backend

| Requirement | Current evidence | Status | Remaining proof or work |
| --- | --- | --- | --- |
| MySQL 5.7 storage for users, settings, quick links, plugins, plugin config, search history, clipboard, commands, logs | server/src/main.ts table creation; scripts/init.sql | Done | Full MySQL business smoke passed against 10.0.0.1:3306 using personal_tools_smoke_codex_20260706. |
| JSON fallback for local development | server/src/main.ts storage mode fallback | Done | Smoke script added and passing: scripts/smoke-server.mjs. |
| JWT authentication | Server login/register returns token; auth middleware checks Bearer token; server smoke verifies invalid token receives 401 | Done | JSON fallback server smoke passed with invalid token check. |
| User data isolation | Server user ownership filters; scripts/smoke-server.mjs multi-user checks | Done | Multi-user isolation smoke passed: quick links, clipboard, plugins. |
| Email uniqueness and avatar field | server/src/main.ts, scripts/init.sql, previous smoke output | Done | Keep regression test. |
| Docker deployment | Dockerfile, docker-compose.yml; scripts/smoke-docker-config.mjs | Partial | Docker config smoke passed; compose build/run remains unverified because Docker CLI is not available on PATH and Docker Desktop/service/install entries were not found on this machine. |

## Security Requirements

| Requirement | Current evidence | Status | Remaining proof or work |
| --- | --- | --- | --- |
| Sensitive clipboard filtering | Main isSensitiveClipboard; server clipboard filter | Done | Password-like clipboard payload smoke passed; broaden pattern corpus later if needed. |
| Unknown plugin cannot execute system commands directly | Local plugin import only reads manifest; command script execution blocked; renderer shows local/remote plugin trust note | Done | Guest smoke checks trust note; server smoke verifies script command block. |
| Plugin permissions declaration | Plugin model/import supports permissions; renderer displays permission list; packaged desktop smoke verifies local plugin permissions persist | Done | Guest smoke checks permission list; packaged desktop plugin smoke passed. |
| Local plugin trust visibility | Renderer plugin center shows non-builtin trust note; packaged desktop smoke logs local plugin import/config operations | Done | Guest smoke and packaged desktop plugin smoke passed. |

## Verification Commands

Latest known passing commands:

- rtk npm run typecheck
- rtk npm run build
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-verified
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-local-smoke
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-local-smoke-auth
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-settings-smoke
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-plugin-smoke
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-backup-smoke
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-tray-smoke
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-ui-refresh-2
- rtk npm run package:dir -w desktop-client -- --config.directories.output=release-shortcut-filter-check
- rtk npm run package -w desktop-client -- --config.directories.output=release-final-shortcut-filter
- rtk npm run package:zip -w desktop-client -- --config.directories.output=release-final-shortcut-filter-zip
- rtk npm run package:zip -w desktop-client -- --config.directories.output=release-zip
- rtk npm run package -w desktop-client -- --config.directories.output=release-verified
- rtk npm run smoke:server
- rtk npm run smoke:desktop
- rtk npm run smoke:guest
- rtk npm run smoke:docker-config
- MySQL health probe: storage=mysql connected to personal_tools_smoke_probe
- MySQL full smoke: storage=mysql connected to personal_tools_smoke_codex_20260706 on 10.0.0.1:3306 and completed business suite
- Browser preview smoke: search results render as .search-results-panel.icon-result-grid with .icon-result-tile entries and zero legacy .result-item rows
- Packaged exe launch smoke: desktop-client/release-final-shortcut-filter-zip/win-unpacked/AToolBox.exe started AToolBox process and passed local auth/data/settings/plugin/backup/tray/native-app-icon/QQ-dedupe/QQ-png-icon/renderer-image-icon/uninstall-filter smoke; sample status showed applicationCount=77, uninstallApplicationCount=0, applicationImageCount=77, applicationLetterIconCount=0, qqImageCount=1, qqLetterIconCount=0, iconTitleWhiteSpace=nowrap
- Docker config smoke passed; compose runtime skipped because docker binary is not available on PATH and Docker Desktop/service/install entries were not found on 2026-07-06

## High Priority Remaining Work

1. Docker compose build/run requires Docker CLI, which is not installed in this environment; Docker config smoke is passing.
