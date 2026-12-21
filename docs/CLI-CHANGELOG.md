# radial-cli changelog

What changes in the `radial-cli` npm package, the `radial` command and `radial mcp` you run without the Mac app. The Mac app has its own version.

## 1.1.0

### Devices

- New `radial devices pair <code>`, `start`, `status` and `remove`: pair this computer once, and requests made in Radial can run here, with the Claude Code or Codex you are already signed in to. Each request runs in a fresh checkout in the CLI's cache folder, with the agent held to that folder, and sends back only the change. Your sign-in never leaves this computer. `devices pair --url <address>` pairs with a non-production Radial. `radial devices` needs Node 22.18 or newer. A request is capped at 15 minutes in all, a running fetch is stopped with it, closing the terminal stops the CLI cleanly, and a forced exit leaves no agent running. The CLI keeps to Radial's message limits (about 100 at once, then 2 a second; close code 4429 reconnects with the usual wait) and waits after an HTTP 429 on connect. See [Run Radial requests on your own computer](devices.md).

## 1.0.1

Changes since 1.0.0.

### Duplicate

- New `radial edit duplicate <project> --field <id> [--tag <ancestor>]` and MCP tool `duplicate_element` copy one literal item (a card, row or tier) right after itself in HTML, Astro or JSX/TSX source, without an agent. Field ids from `radial fields` and `list_fields` now carry their listing's stamp (`f1-1a2b3c4d`); a bare `f3` still names the latest listing for `edit text` and `edit image`, and `edit duplicate` refuses it.

### Browser on Linux

- `radial browser install` now starts the browser it downloaded and closes it again. A browser that can't run no longer counts as installed.
- When system libraries are missing, `radial browser install`, `radial doctor`, `radial fields`, `radial shot` and the MCP tools name the libraries that are actually missing (found with `ldd`, so as a user without root and offline) and print the command for an admin or a container build, with the distro's own package names: Ubuntu 24.04 and Debian 13 use the `t64` names (`libasound2t64`, `libatk1.0-0t64`…), Ubuntu 22.04 and Debian 12 don't. Radial still never changes system packages itself; as root, `radial browser install` runs Playwright's installer for them as before.
- On Linux with no font installed, the browser starts but lays inline text out with no width, so `radial fields` silently leaves out, say, a link inside a paragraph. `radial browser install` and `radial doctor` now warn about it, with `fonts-liberation` as the package on Debian and Ubuntu.
- One browser choice for `radial doctor`, `radial fields`, `radial shot` and MCP: `RADIAL_BROWSER_PATH` when it's set (an invalid path is an error, with no fallback), else the downloaded browser, else a Chrome or Chromium at a few fixed system paths owned by root or the current user. Nothing is looked up on `PATH` or in a project.
- `radial doctor` starts the chosen browser and closes it, and reports the executable, where it came from (`env`, `managed` or `system`), and why an earlier choice wasn't used. `--json` adds `executable`, `source`, `missing` and `packages` to its browser and libraries checks.
- `radial browser` says which browser `radial serve` would use.

### Missing routes

- `radial fields` and the MCP tool `list_fields` read the HTTP status of the page's own document. For a route that answers 404 or 410 (a site's custom "not found" page) they say so with the route and the status, in text and in JSON (`status`, `missing`). The fields they list are labeled as the error page's (`errorPage`), with ids that start with `e`, and no edit takes them. Listing a route replaces the last listing, so an id from an earlier page can't be used on it by mistake. A failing image or script doesn't count. Pages that load are unchanged.
- `radial shot` reports `status` in JSON, and on stderr in text, for a route that answers with an error.

### Package

- This release includes the Linux browser fixes and the missing-route fixes above. The official package is made with `--official`, as before, and its version is set with `--version 1.0.1`.
