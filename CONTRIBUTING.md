# Contributing to Radial Desktop

If something breaks while you’re using Radial, we’d like to hear about it. Anyone can open a pull request for a focused bug fix. A reproducible [issue](https://github.com/Radial-to/radial/issues/new/choose) is just as useful if you don’t have a fix.

**Report security problems privately.** Follow [SECURITY.md](SECURITY.md). Keep private project files, chat transcripts, credentials, and personal details out of public reports and screenshots.

## What to send

- **Bug fixes.** Search open issues and pull requests first. If you can reproduce the problem, a small fix with a regression test is welcome. You can put the reproduction steps directly in the PR.
- **Platform problems.** Windows and Linux are in beta. Tell us which build you used and what happened on your machine. A small example that works on one platform and fails on another helps a lot.
- **Docs and tests.** Corrections to setup instructions and tests that reproduce a real problem are welcome.
- **Features and design changes.** We welcome ideas. [Start with an issue](https://github.com/Radial-to/radial/issues/new?template=idea.yml) so we can discuss the feature together. Describe what you were trying to do, where you got stuck, and how you handle it today. Wait for a maintainer to agree on the scope before building it. If a maintainer already requested the work, link that conversation.

Please check with us before starting a large refactor or adding a dependency. We may close work that duplicates an existing fix or changes the product direction without prior discussion.

## How to get a fix reviewed

1. Fork the repo and create a branch from `main`. Keep the change to one problem.
2. Show how to reproduce it with a small local project. Include your OS, Radial version or commit, and, for agent problems, the provider and CLI version.
3. Explain what went wrong and why the fix works. Include a before and after screenshot for visual changes. Use sample content.
4. Run the relevant checks below. List what passed, what failed, and which platforms you couldn’t test. Testing on one OS is fine.
5. Open the PR against `main` and link any related issue. If you used a coding agent, review the diff and try the fix yourself. Be ready to explain the change.

For example, “My draft disappears when I switch projects” is a useful start. Add the steps “Open two folders, type in the first chat without sending, switch to the other project, then switch back” and we can try the same thing.

Maintainers review changes, merge PRs, and publish official releases. The Desktop workflow produces unsigned builds for testing.

## Build and test

Use Node 24. For a Mac build, use Apple silicon and the Xcode command line tools. For other systems, see [Windows and Linux](#try-windows-or-linux).

```sh
npm ci
npm start           # run the app from the source
npm run typecheck   # check TypeScript
npm test            # unit tests
npm run test:e2e    # end-to-end tests that drive the app
```

Some end-to-end tests work on a real site on your Mac and skip when it isn't there. `npm run pack` makes an unsigned app, and `npm run test:smoke` checks it.

## Check Desktop chat

After `npm ci`, run `npm run test:chat` on macOS or Linux. The tests use temporary projects and stand-ins for the local agents. They need no agent login or Radial Cloud account. On macOS, the windows stay in the background. Linux needs Xvfb, xauth, and Electron’s system libraries.

The Desktop workflow runs the same checks on Apple silicon and Linux when you push changes to the app or its tests. The Mac job also tests the update feed and release package checks using fixtures. The workflow builds an unsigned app and opens a temporary site in it. It does not sign or publish a release.

## Try Windows or Linux

The x64 beta candidates run from a folder. They are unsigned and have no installer or automatic updates. Use a temporary copy of a project for your first test. Local editing and preview need no Radial Cloud account. For agent chat, install your chosen CLI and sign in to it separately.

In [Desktop workflow runs](https://github.com/Radial-to/radial/actions/workflows/desktop.yml), choose a successful run for the commit you want. Sign in to GitHub to download an artifact. Builds expire after seven days. Extract the entire archive into a fresh folder and keep the files together.

- **Windows x64** — Extract `radial-windows-x64` and start `Radial.exe`. The bundled command is `resources\bin\radial.cmd`. Codex chats run in chat view. A separate terminal can run Codex independently.
- **Linux x64** — Extract `radial-linux-x64`, then unpack the tarball with `tar -xzf radial-linux-x64.tar.gz` in an empty directory. Start `./radial-desktop` from a graphical session. The bundled command is `resources/bin/radial`.

To build locally, install Node 24 and Git, then run `npm ci` in the checkout on the target system. Use `npm run pack:windows` for `dist/win-unpacked` or `npm run pack:linux` for `dist/linux-unpacked`. Run `node scripts/smoke.mts` to check the packaged app with a temporary project. Linux also supports `xvfb-run -a node scripts/smoke.mts` for this check.

### What the beta checks cover

The automated targets are Windows Server 2025 and Ubuntu 24.04 with Xvfb. The packaged checks exercise a local site, the bundled CLI, a Node project in a folder with spaces and an interactive terminal. Chat tests use a local agent double. Before recommending a build for everyday use, check Windows 11 and a Linux desktop under both X11 and Wayland. On each, open and reopen a project, sign in to a real agent, request and undo an edit, paste an image, switch projects, check keyboard shortcuts and quit with a server running. Confirm that the server exits.

[Report a problem](https://github.com/Radial-to/radial/issues/new/choose) with the commit, operating system, agent version and steps to reproduce it. Leave private site content and credentials out of reports.

## Where things are

- `src/main`: the app's main process: projects, agents, dev servers and publishing.
- `src/renderer`: the app's interface.
- `src/preload`: the bridge between the two.
- `bin/radial`: the `radial` command-line tool.
- `samples/static-site`: a small site to try things on.
- `test`: unit and end-to-end tests.
- `docs/design` and `DESIGN.md`: how the interface is designed.

Icons are generated into `src/renderer/icons.gen.js` by `npm run icons`, so don't edit that file by hand.
