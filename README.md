# play-console-mcp-server

[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-blue.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-stdio-purple.svg)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A fast, security-hardened **Model Context Protocol (MCP)** server (`v1.0.0`) for **Google Play Console**. Designed for Android and Flutter developers to discover apps, inspect release tracks, ship `.aab`/`.apk` builds atomically, manage closed testing groups, maintain localized store listings, audit Gradle/Manifest compliance offline, monitor Android Vitals, and reply to user reviews directly from AI coding clients.

---

## Table of Contents

- [Key Capabilities & Architecture](#key-capabilities--architecture)
- [Quick Start](#quick-start)
  - [Option 1: One-Click Windows Installer](#option-1-one-click-windows-installer)
  - [Option 2: CLI Setup (Antigravity, Claude Desktop, Cursor)](#option-2-cli-setup-antigravity-claude-desktop-cursor)
  - [Option 3: Manual MCP Configuration](#option-3-manual-mcp-configuration)
  - [Option 4: MCPB Desktop Extension (`manifest.json`)](#option-4-mcpb-desktop-extension-manifestjson)
- [Google Cloud & Play Console Setup](#google-cloud--play-console-setup)
- [Tool Reference (12 Tools)](#tool-reference-12-tools)
  - [App Discovery & Track Inspection](#app-discovery--track-inspection)
  - [Atomic Releases & Track Promotion](#atomic-releases--track-promotion)
  - [Closed Testing Management](#closed-testing-management)
  - [Store Listings & Graphic Assets](#store-listings--graphic-assets)
  - [Offline Policy & Target SDK Preflight](#offline-policy--target-sdk-preflight)
  - [Android Vitals & User Reviews](#android-vitals--user-reviews)
- [Security Model & Environment Variables](#security-model--environment-variables)
- [Diagnostics, Benchmarking & Verification](#diagnostics-benchmarking--verification)
- [Official Google Play API Guardrails](#official-google-play-api-guardrails)
- [Project Structure](#project-structure)
- [License](#license)

---

## Key Capabilities & Architecture

- **Sub-Second Startup & Tool Listing:** Imports only `@modelcontextprotocol/sdk` and `zod` at startup; Google API packages (`@googleapis/androidpublisher` and `@googleapis/playdeveloperreporting`) are lazy-loaded via dynamic `import()` on first online tool call.
- **Shared JWT Client Caching:** Validates the Service Account JSON once per `(realpath, mtimeMs, size)`, caches a shared OAuth2 JWT client across both Google Play APIs, applies `30s` API / `120s` upload timeouts, and enables automatic retries on safe idempotent requests.
- **Transactional Edits & Dry Runs:** Write operations run inside a Play Console `edits` transaction (`insert` → modify → `validate` or `commit`), automatically deleting abandoned edits on failure or `dry_run: true`.
- **Defense-in-Depth Validation:** Strict Zod schemas prevent path-parameter injection on package names, tracks, language tags, and review IDs; runtime `service_account_path` overrides are confined to authorized key directories; errors and logs automatically scrub OAuth tokens and private keys.
- **Linear-Time Offline Audits:** `play_preflight_audit` checks `build.gradle(.kts)`, `AndroidManifest.xml`, and `pubspec.yaml` using ReDoS-free linear scanners and bounded file reads.

```mermaid
flowchart LR
  Client["MCP Client (Antigravity / Claude / Cursor)"] -->|stdio JSON-RPC| Server["McpServer (src/index.ts)"]
  Server -->|Offline, 0 API loads| Preflight["play_preflight_audit"]
  Server -->|Lazy import + cached JWT| PlayClient["playClient.ts + security.ts"]
  PlayClient -->|edits, tracks, listings, reviews| Publisher["Google Play Android Publisher v3"]
  PlayClient -->|apps.search, anomalies, vitals| Reporting["Google Play Developer Reporting v1beta1"]
```

---

## Quick Start

**Prerequisites:** Node.js `>= 20.0.0` and a Google Cloud Service Account JSON key linked to your Google Play Console account.

### Option 1: One-Click Windows Installer

Double-click **`Install-PlayConsoleMCP.cmd`** in the repository root (or run from PowerShell):

```powershell
.\scripts\install.ps1
```

The installer automatically:
1. Verifies Node.js `v20+`.
2. Installs dependencies and builds `dist/` if missing.
3. Auto-detects an existing key from your Antigravity config or opens a native file picker to select your Service Account `.json` key.
4. Writes the absolute `node.exe` and `dist/index.js` paths into `mcp_config.json` (backing up any existing file to `.bak`).
5. Runs `--doctor` live diagnostics to confirm Google Play API connectivity.

### Option 2: CLI Setup (Antigravity, Claude Desktop, Cursor)

```bash
git clone https://github.com/inov8ing/play-console-mcp-server.git
cd play-console-mcp-server
npm install
npm run build

# Configure Antigravity (default) and run live API diagnostics:
npm run setup -- --key "C:\path\to\service-account.json"

# Or target Claude Desktop, Cursor, or all detected clients:
npm run setup -- --key "C:\path\to\service-account.json" --client all
```

### Option 3: Manual MCP Configuration

Add the following entry to your client's MCP configuration (`~/.gemini/antigravity/mcp_config.json`, `claude_desktop_config.json`, or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "google-play-console": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\path\\to\\play-console-mcp-server\\dist\\index.js"
      ],
      "env": {
        "GOOGLE_PLAY_SERVICE_ACCOUNT_KEY": "C:\\path\\to\\service-account.json"
      }
    }
  }
}
```

> **Tip:** Using the full path to `node` (e.g., `C:\Program Files\nodejs\node.exe` on Windows or `/usr/local/bin/node` on macOS/Linux) avoids `PATH` resolution issues in desktop GUI apps. Restart or reload MCP servers after saving.

### Option 4: MCPB Desktop Extension (`manifest.json`)

The repository includes an MCPB-compatible [`manifest.json`](./manifest.json) declaring `user_config.service_account_key` (`type: "file"`) and all 12 tool definitions for one-step desktop extension packaging.

---

## Google Cloud & Play Console Setup

1. **Enable Google Cloud APIs** in the Google Cloud project linked to Play Console:
   - **Google Play Android Developer API** (`androidpublisher.googleapis.com`)
   - **Google Play Developer Reporting API** (`playdeveloperreporting.googleapis.com`) — required for `play_list_apps` and `play_check_vitals`
2. **Create a Service Account** in Google Cloud Console → **IAM & Admin → Service Accounts**, and generate a JSON key file.
3. **Grant Play Console Access** in **Google Play Console → Users and permissions → Invite new users**:
   - Paste the service account email (`...@...gserviceaccount.com`).
   - Grant the permissions required for your workflow:

| Permission in Play Console | Required By |
| :--- | :--- |
| **View app information and download bulk reports (read-only)** | `play_list_apps`, `play_get_app_status`, `play_check_vitals`, `play_get_listings` |
| **Release to testing tracks / Manage testing track releases** | `play_release_build` (testing), `play_promote_release` (testing), `play_get_closed_testers`, `play_manage_closed_testers` |
| **Release to production, exclude devices, and use Play App Signing** | `play_release_build` (`production`), `play_promote_release` (`production`) |
| **Manage store presence** | `play_update_listing` |
| **Reply to reviews** | `play_list_reviews`, `play_reply_review` |

> Note: Google Play Console API permission changes can take a few minutes to propagate after saving.

---

## Tool Reference (12 Tools)

All tools support `response_format: "markdown" | "json"` (default: `"markdown"`), return both `content` text and typed `structuredContent`, and cap text output cleanly at `25,000` characters.

### App Discovery & Track Inspection

#### `play_list_apps`
Lists apps accessible to the Service Account via Play Developer Reporting (`apps.search`), with optional search filtering and active track summaries.
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `page_size` (1–100, default `50`), `page_token`, `query`, `include_tracks` (boolean, default `false`), `service_account_path`, `response_format`

```json
{
  "include_tracks": true,
  "response_format": "json"
}
```

#### `play_get_app_status`
Inspects active releases, `versionCode`s, release names, statuses, and staged rollout percentages across tracks (`internal`, `alpha`, `beta`, `production`, or custom closed tracks).
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `track`, `service_account_path`, `response_format`

```json
{
  "package_name": "com.example.myapp",
  "track": "production"
}
```

---

### Atomic Releases & Track Promotion

#### `play_release_build`
Atomically creates an edit, uploads an `.aab` or `.apk` (plus optional ProGuard/R8 `mapping.txt`), sets release notes and rollout status, and commits—or validates and discards when `dry_run: true`.
- **Annotations:** `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`
- **Parameters:** `package_name` *(required)*, `artifact_path` *(required)*, `track` (default `"internal"`), `status` (`"draft" | "inProgress" | "halted" | "completed"`, default `"completed"`), `release_name`, `user_fraction` (required when `status: "inProgress"`), `mapping_file_path`, `release_notes` (`[{ language, text }]`), `dry_run` (default `false`)

```json
{
  "package_name": "com.example.myapp",
  "artifact_path": "build/app/outputs/bundle/release/app-release.aab",
  "mapping_file_path": "build/app/outputs/mapping/release/mapping.txt",
  "track": "internal",
  "status": "completed",
  "release_notes": [
    { "language": "en-US", "text": "Stability fixes and startup performance improvements." }
  ],
  "dry_run": true
}
```

#### `play_promote_release`
Promotes a build from one track to another (for example `internal` → `alpha` → `production`) or adjusts a staged rollout fraction (`inProgress`).
- **Annotations:** `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`
- **Parameters:** `package_name` *(required)*, `from_track` *(required)*, `to_track` *(required)*, `version_code`, `status`, `user_fraction`, `release_notes`, `dry_run`

```json
{
  "package_name": "com.example.myapp",
  "from_track": "alpha",
  "to_track": "production",
  "status": "inProgress",
  "user_fraction": 0.1
}
```

---

### Closed Testing Management

#### `play_get_closed_testers`
Reads the Google Group email lists assigned to a testing track (`alpha`, `beta`, or a custom closed track). Assigned groups are not evidence of individual opt-ins, continuous days, tester engagement, or production-access approval. Verify those gates in the Play Console UI.
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `track` (default `"alpha"`), `service_account_path`, `response_format`

#### `play_manage_closed_testers`
Adds, removes, or replaces Google Group emails assigned to a testing track.
- **Annotations:** `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `track` (default `"alpha"`), `google_groups` *(required, email[])*, `mode` (`"add" | "remove" | "replace"`, default `"add"`), `dry_run`

```json
{
  "package_name": "com.example.myapp",
  "track": "alpha",
  "mode": "add",
  "google_groups": ["beta-testers@googlegroups.com"]
}
```

---

### Store Listings & Graphic Assets

#### `play_get_listings`
Fetches localized store listing metadata (`title`, `shortDescription`, `fullDescription`, `video`).
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `language`, `service_account_path`, `response_format`

#### `play_update_listing`
Patches localized text fields (`title` ≤ 30 chars, `short_description` ≤ 80 chars, `full_description` ≤ 4000 chars, YouTube `video` URL) and optionally uploads a PNG/JPEG graphic (`featureGraphic`, `icon`, `phoneScreenshots`, `sevenInchScreenshots`, `tenInchScreenshots`, `tvBanner`, `tvScreenshots`, `wearScreenshots`).
- **Annotations:** `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `language` *(required)*, `title`, `short_description`, `full_description`, `video`, `image_type`, `image_path`, `dry_run`

---

### Offline Policy & Target SDK Preflight

#### `play_preflight_audit`
Runs a fast offline check on an Android or Flutter project root without calling Google APIs:
- Validates a statically resolved `targetSdk` against `required_target_sdk` (default `36` for standard mobile new apps and updates) and reports `compileSdk` / `minSdk` / `versionCode` / `versionName` (including `pubspec.yaml` where applicable).
- The default reflects [Google Play's target API policy](https://support.google.com/googleplay/android-developer/answer/11926878), effective August 31, 2026. Existing-app availability is a separate policy. Wear OS and Android Automotive OS submissions can use `35`; Android TV and Android XR submissions can use `34`. Set an explicit override only for the applicable policy context; the tool does not infer form factor. The compile SDK baseline recommendation is API 36, not a separate Play submission policy threshold.
- A pass means no errors were found by this static scan; it does not prove the final app bundle, policy compliance, testing eligibility or production-access approval. Resolve dynamic SDK values and verify the actual bundle and Console requirements before submission.
- Checks `AndroidManifest.xml` for missing `android:exported` on components with `<intent-filter>`, `android:debuggable="true"`, `android:usesCleartextTraffic="true"`, and high-scrutiny restricted permissions (`MANAGE_EXTERNAL_STORAGE`, `REQUEST_INSTALL_PACKAGES`, `QUERY_ALL_PACKAGES`, `ACCESS_BACKGROUND_LOCATION`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `USE_EXACT_ALARM`).
- Checks `signingConfigs` for an explicit `release` block.
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`
- **Parameters:** `project_path` *(required)*, `required_target_sdk` (30–40, default `36`, explicit override for applicable policy contexts), `response_format`

```json
{
  "project_path": "C:/projects/my-flutter-app"
}
```

---

### Android Vitals & User Reviews

#### `play_check_vitals`
Queries Play Developer Reporting (`v1beta1`) in parallel for active anomalies, daily `crashRate` / `userPerceivedCrashRate`, and `anrRate` / `userPerceivedAnrRate`.
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `days_back` (1–30, default `7`), `service_account_path`, `response_format`

#### `play_list_reviews`
Fetches recent user reviews (with star rating, device, app version, existing reply, and pagination `page_token`).
- **Annotations:** `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `max_results` (1–100, default `20`), `page_token`, `translation_language`, `service_account_path`, `response_format`

#### `play_reply_review`
Posts or edits a public developer reply (`1–350` characters) on a user review.
- **Annotations:** `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`
- **Parameters:** `package_name` *(required)*, `review_id` *(required)*, `reply_text` *(required, max 350 chars)*, `service_account_path`, `response_format`

---

## Security Model & Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY` | Primary path to your Google Cloud Service Account JSON key |
| `GOOGLE_APPLICATION_CREDENTIALS` | Fallback path if `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY` is unset |
| `PLAY_MCP_ALLOWED_KEY_DIRS` | Optional delimiter-separated list (`;` on Windows, `:` on POSIX) of directories allowed for runtime `service_account_path` overrides |
| `PLAY_MCP_ALLOW_ANY_KEY_PATH` | Set to `1` only if you intentionally need unrestricted runtime `service_account_path` overrides |
| `PLAY_MCP_WORKSPACE_ROOT` | Optional root directory confining `play_preflight_audit` filesystem scans |

**Built-in Hardening:**
- **Credential Isolation:** Runtime `service_account_path` overrides are rejected unless they resolve inside the baseline key directory or `PLAY_MCP_ALLOWED_KEY_DIRS`. Keys must be regular `.json` files (`<= 64 KB`) with `"type": "service_account"`, `client_email`, and a PEM `private_key`.
- **Upload & Scan Bounds:** Regular-file checks and extension/size limits protect against unexpected file types or oversized reads (`15 MB` images, `100 MB` mapping files, `2 GB` AAB/APK, `2 MB` Gradle/Manifest/Pubspec files).
- **Path-Parameter Validation:** Strict Zod regexes on `package_name`, `track`, `language`, and `review_id` prevent path traversal (`../`, `?`, `#`).
- **Token & Key Scrubbing:** `redactSensitiveText()` masks Bearer headers, `ya29.*` OAuth tokens, PEM private key blocks, and sensitive query parameters from errors.
- **Stdout Isolation:** Server logs go exclusively to `stderr` so stdio JSON-RPC frames remain uncorrupted.

---

## Diagnostics, Benchmarking & Verification

Run the built-in CLI commands at any time:

```bash
# Build TypeScript output
npm run build

# Run offline MCP protocol, latency, preflight, and security verification suite
npm run verify

# Verify Node.js, Service Account JSON, and live Google Play API access
npm run doctor

# Check dependency security audit status
npm audit
```

**Measured Local Benchmarks** (Node.js v24.15.0 on Windows, stdio transport):
- Cold CLI boot (`--help`): `~376 ms`
- MCP `connect` + `tools/list` (all 12 tools): `~438 ms` total (`tools/list` ~`17 ms`)
- Offline `play_preflight_audit`: `~13 ms`

---

## Official Google Play API Guardrails

- **Brand-New Apps:** Google Play requires creating the app shell and manually uploading the very first `.aab`/`.apk` in the Play Console web UI before the `edits` API can access that `packageName`.
- **Personal Account 12-Tester / 14-Day Rule:** For personal developer accounts created after Nov 13, 2023, the API cannot bypass the 12-tester / 14-consecutive-day closed test requirement or submit the production access questionnaire.
- **Policy Status & Inbox:** Google does not expose a public REST API for Play Console *Policy status* or *Inbox* tabs; run `play_preflight_audit` locally before releases and monitor your developer email for policy notices.
- **Reviews Window:** Google Play's `reviews.list` endpoint only returns reviews created or modified within roughly the last 7 days.

---

## Project Structure

```text
play-console-mcp-server/
├── Install-PlayConsoleMCP.cmd   # One-click Windows installer launcher
├── LICENSE                      # MIT License
├── README.md                    # Documentation
├── manifest.json                # MCPB desktop extension manifest
├── package.json                 # Dependencies & scripts
├── tsconfig.json                # Strict TypeScript configuration
├── scripts/
│   └── install.ps1              # Interactive/automated Windows PowerShell setup
└── src/
    ├── index.ts                 # Stdio MCP server entrypoint & lazy CLI routing
    ├── constants.ts             # Server metadata, scopes, limits, and timeouts
    ├── types.ts                 # Shared TypeScript interfaces
    ├── verify.ts                # End-to-end stdio, schema, and security verification
    ├── cli/
    │   └── setupAndDoctor.ts    # --setup and --doctor implementation
    ├── schemas/
    │   └── common.ts            # Reusable hardened Zod schemas
    ├── services/
    │   ├── playClient.ts        # Lazy client loader, shared JWT cache, edit wrappers
    │   ├── security.ts          # File/path boundaries, key validation, secret scrubbing
    │   ├── errors.ts            # Actionable, redacted Google Play error formatting
    │   └── formatters.ts        # Dual Markdown/JSON responses + 25k truncation
    └── tools/
        ├── apps.ts              # play_list_apps
        ├── releases.ts          # play_get_app_status, play_release_build, play_promote_release
        ├── testers.ts           # play_get_closed_testers, play_manage_closed_testers
        ├── listings.ts          # play_get_listings, play_update_listing
        ├── preflight.ts         # play_preflight_audit
        └── vitalsAndReviews.ts  # play_check_vitals, play_list_reviews, play_reply_review
```

---

## License

[MIT](./LICENSE)
