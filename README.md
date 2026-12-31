# liri-browser-mcp

Host-neutral Browser MCP Server (`browser` + `browser_vision`) for Liri and other MCP hosts.

## Packages

- `packages/browser-mcp` — MCP Server wrapping PlaywrightDriver
- `packages/shared-*` — small shared workspace types/constants required by the vendor bundle

## Tools

- `browser` — `open_tab | click | fill_form | navigate | screenshot | get_tabs | get_content | back | reload | close`
- `browser_vision` — capture the current page as a workspace artifact for host-side vision analysis
- Resource: `browser://capabilities`; Prompt: `browser-task`

Screenshots are written to `<workspace>/artifacts/` (or `BROWSER_MCP_ARTIFACTS_DIR`
inside the workspace) and returned as paths; never base64.
The underlying PlaywrightDriver enforces URL/SSRF policy and per-session browser contexts.

## Host-injected browser ports (env)

| Env | Effect |
|---|---|
| `BROWSER_MCP_WORKSPACE_ROOT` | workspace root for artifacts and relative paths |
| `BROWSER_MCP_ARTIFACTS_DIR` | screenshot artifact dir; must stay inside workspace (`workspace_escape` otherwise) |
| `BROWSER_ALLOWED_DOMAINS` | comma-separated allowlist (driver) |
| `BROWSER_ALLOW_PRIVATE` | allow loopback/private networks (default false) |
| `BROWSER_ALLOW_LOCAL_FILES` + `BROWSER_LOCAL_FILE_ROOTS` | allow `file:` only under listed roots (default false) |
| `BROWSER_HEADLESS` | headless mode (default false) |
| `BROWSER_TIMEOUT_MS` | action timeout |

Host owns permissions, approvals, credentials, sandbox and network policy.
Browser profile persistence, downloads and uploads are intentionally **not** exposed by the driver
(`acceptDownloads: false`; no profile/upload port) — host must not assume these capabilities.

## Run

```bash
bun install --frozen-lockfile
bun run typecheck
bun test
bun run smoke

# stdio
bun run packages/browser-mcp/src/server.ts

# Streamable HTTP (default 127.0.0.1:3335/mcp)
MCP_HTTP_AUTH_TOKEN=dev-token \
  bun run packages/browser-mcp/src/httpServer.ts
```

## Contracts

Tool names/schema are pinned by `openliri/liri-mcp-contracts` (`browser-mcp.json`);
CI runs the shared reusable gate (`kind: browser`).
