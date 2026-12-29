# Contributing

Thanks for wanting to help with Radial for Mac.

## Issues, not pull requests

For now we take issues only. Report bugs and share ideas in [issues](https://github.com/Radial-to/radial/issues/new/choose); pull requests are turned off. A clear issue with the steps to reproduce helps us most.

Security problems go to [SECURITY.md](SECURITY.md), not to public issues.

## Build and test

You need a Mac with Apple silicon, Node 24 and the Xcode command line tools.

```sh
npm ci
npm start           # run the app from the source
npm test            # unit tests
npm run test:e2e    # end-to-end tests that drive the app
```

Some end-to-end tests work on a real site on your Mac and skip when it isn't there. `npm run pack` makes an unsigned app, and `npm run test:smoke` checks it.

## Check Desktop chat

After `npm ci`, run `npm run test:chat` on macOS or Linux. The tests use temporary projects and stand-ins for the local agents. They need no agent login or Radial Cloud account. On macOS, the windows stay in the background. Linux needs Xvfb, xauth, and Electron’s system libraries.

The Desktop workflow runs the same checks on Apple silicon and Linux when you push changes to the app or its tests. It also builds an unsigned app and opens a temporary site in it. It does not publish a build.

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
