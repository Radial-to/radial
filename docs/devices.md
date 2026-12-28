# Run Radial requests on your own computer

`radial devices` lets a request you make in Radial run on your own computer, with Claude Code, Codex or Antigravity signed in there, so your own plan pays for it. You pair a computer once.

```
radial devices pair ABCD-EFGH     # the code Radial shows you; --name "Work Mac" to choose a name
radial devices start              # takes requests until you press Ctrl-C
radial devices status             # name, host, whether Radial can be reached, the agents found
radial devices remove             # unpairs this computer and deletes its token file
```

Needs `radial-cli` 1.1.0 or newer, and Claude Code 2.1.257 or newer, Codex or Antigravity CLI 1.6.4 or newer, signed in on this computer.

## What pairing does

`radial devices pair` sends the code, this computer's name, its operating system and the CLI's version to Radial. Radial answers with a device token. The CLI keeps it in `device.json`, readable by you alone (mode 0600, in a folder only you can open):

- Linux: `$XDG_CONFIG_HOME/radial/device.json`, or `~/.config/radial/device.json`
- Mac: `~/Library/Application Support/radial/device.json`
- Windows: `%APPDATA%\radial\device.json`

The token is sent only to Radial, as an `Authorization: Bearer` header, and the CLI never prints or logs it. `radial devices remove` deletes the file and tells Radial. If you remove the computer in Radial, the next connection ends with "This device was removed. Pair it again with a new code from Radial (Account, Devices, Add device)." and the file is deleted. If the same computer connects from a second terminal, the older one stops with "This device connected again from another place" and does not reconnect. If Radial needs a newer CLI, it says "Update radial-cli" with the command to run.

The address is `https://app.radial.to`. `radial devices pair <code> --url <address>` pairs with another Radial address (the Add device window shows the exact command), and the `RADIAL_URL` environment variable does the same; `--url` wins. It must be an https address, or http on this computer. `radial devices` needs Node 22.18 or newer.

Agents are told not to create or change binary files or write credentials into files; Radial refuses a change that does either.

## What runs where

While `radial devices start` is running, this computer keeps one connection open to Radial. It says which agents it has and whether you are signed in to them. Each one is read from the agent's own status command (`claude auth status`, `codex login status`, `agy login --status`); Radial never opens an agent's files.

For each request, on your computer:

1. It fetches the repository into a cache folder (`~/.cache/radial` on Linux, `~/Library/Caches/radial` on a Mac), at the exact commit the request starts from. It uses a short-lived read-only GitHub token that Radial sends with the request. The token is held in memory, handed to git for that one fetch, and never written to a file, a URL or the agent's environment. Your own clone of the repository is never used or touched.
2. It makes a fresh checkout for the request and runs the agent in the folder the request names, with attachments in a separate folder beside it.
3. It prints one line for the request when it starts, finishes, is stopped or fails. Pressing Ctrl-C stops a running request first, then exits.
4. It deletes the request's folder when it is done, whatever happened.

One request runs at a time. Another one that arrives meanwhile is turned away.

**Claude Code** gets only its file tools (read, edit, write, find, search), limited to the request's checkout, plus read-only access to the attachments. It runs with your own Claude Code settings and nothing a repository adds, with no shell, because Claude Code's shell sandbox limits writes but not reads, so a shell could read your other files. **Antigravity** runs with the model selected in the official Google CLI. Sign in with `agy login` first. The CLI starts in a fresh folder and receives permission to edit the site and read the attachments. It disables shell commands, MCP and web tools for the request. Sites containing symbolic links are unsupported. Google may retain the conversation under your account settings.

**Codex** runs in its `workspace-write` sandbox with the network off, and with Codex's own options that leave out `/tmp` and the `$TMPDIR` folder (`exclude_slash_tmp` and `exclude_tmpdir_env_var`; Codex 0.178 accepts them and starts). Each Codex request gets its own private temporary folder, beside the checkout in the request's cache folder (not inside it, so nothing from it can end up in the change), with `TMPDIR` pointing at it and Codex allowed to write there; it is deleted with the request. Besides the request's folder and that one, Codex can write only the small system folders it keeps itself, such as its own state under your Codex home. It can read any file your user can read, because Codex's sandbox limits writes and the network, not reads. Claude Code's file tools, by contrast, cannot read outside the request's folder. Both run with your environment, minus `GIT_CONFIG_*` and `RADIAL_*` variables.

## Your sign-in stays on your computer

The agents use their own sign-in, on your computer, as they do when you run them yourself. Radial never receives, copies or moves a credential or an agent's configuration, and the CLI never reads those files.

## What Radial receives

Only the change. When the agent finishes, the CLI turns what changed in the checkout into a patch and sends that, with a short list of the steps the agent took (what it read and edited, in paths inside the repository) and the agent's final message. Radial never gets your files, the rest of the repository from your computer, your environment, or your sign-in. The CLI refuses to send a patch that is larger than 10 MiB, has more than 500 files or a file over 5 MiB, or contains a symbolic link, a submodule, a `.git` folder or a path outside the repository.

## Limits

Radial limits how fast a connected computer may talk, and the CLI stays well inside it:

- Messages: about 100 at once, then about 2 a second. Radial closes a connection with code 4429 ("Too many messages") if one sends far more. What doesn't fit waits: answers and errors go first and are never dropped; neighbouring text steps are merged (up to 4,000 characters), and no more than 300 steps are sent for one job. Pings are not counted.
- If a connection is closed with 4429, the CLI says so in one line and reconnects with the usual wait (1 to 60 seconds, doubling, with some randomness). A running job continues.
- Connects: a device may connect about 10 times in a row, then about once every 6 seconds. Past that, Radial answers HTTP 429 with a `retry-after` of a few seconds. The CLI waits at least that long (and at least its usual wait) before it tries again.

## Time limits and stopping

A request has at most 15 minutes from start to result, whatever limit Radial asks for; that covers fetching the repository, the agent's work and sending the change. Stopping a request, or Ctrl-C, ends a running fetch as well as the agent. Closing the terminal (SIGHUP) is handled like Ctrl-C. A second Ctrl-C, or any forced exit, kills the agent's whole process group and removes the request's folder before the CLI exits, so no agent outlives it.

The CLI remembers the last 50 requests it finished. If Radial sends one of them again after its result went out, it is not run again and the CLI prints one line saying so.
