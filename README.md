# Radial for Mac

The open-source editor for marketing sites. Run Claude Code, Codex or Cursor beside a live preview of your site, edit the page directly, and publish to GitHub.

![Selecting a section in Radial, asking Claude Code to add a pricing section, editing a price by hand, and checking it at phone width](.github/demo.webp)

This repository is Radial for Mac, the editor that runs on your Mac. It's free and open source under the Apache License 2.0. Radial Cloud, the hosted product for teams, is a separate service and isn't part of this repository.

## Download

Get the official app at [radial.to/download](https://radial.to/download). It's signed, it updates itself, and it's the quickest way to start.

## What you need

- A Mac with Apple silicon.
- An agent you're signed in to on the command line: Claude Code, Codex or Cursor.
- A site to work on, from a folder on your Mac or a GitHub repository.

## Build from source

You need Node 20 or newer and the Xcode command line tools (`xcode-select --install`).

```sh
git clone https://github.com/Radial-to/radial.git
cd radial
npm ci
npm start
```

`npm start` runs the app straight from the source. Run the tests with `npm test`.

To make an app you can open from Finder:

```sh
npm run pack    # an unsigned app in dist/mac-arm64
npm run dist    # an unsigned .dmg and .zip in dist
```

If `npm ci` fails while it builds native modules, point it at the system Python: `PYTHON=/usr/bin/python3 npm ci`.

### How builds from source differ

Apps you build yourself are called Radial Dev and have a plain icon, so they're easy to tell apart from the official app, and they keep their own settings. They don't update themselves and they don't send usage data.

## Run Radial without a window

Radial also runs without its window, as `radial serve`, so a coding agent in a VM, a container or a Linux server can use it: open a site and run its dev server, change text and images, take screenshots, leave comments, publish, and start agent sessions. It's the same Radial as the Mac app, from the same code, and it runs on Linux and macOS.

If you have Radial for Mac, you don't need this: the app's own `radial` command does the same with the app.

### Install

You need Node 22.18 or newer and git. Your sites need Node for their dev servers anyway.

```sh
npm install -g radial-cli
radial setup
```

`radial setup` starts `radial serve` in the background, adds Radial's MCP server to Claude Code and Codex when they're installed, and ends with `radial doctor`, which lists what else this machine needs and what to run for each. Running it again changes nothing that's already set up.

### Duplicate a literal item (CLI and MCP)

With the project open, run `radial fields ./site /pricing`, then
`radial edit duplicate ./site --field <id> --tag article`. In MCP, call
`list_fields` then `duplicate_element` with `{"project":"./site","field":"<id>","tag":"article"}`.
Use the exact ID the listing returned (`f3-1a2b3c4d`). Each listing gets its
own IDs: a newer listing of the project or a successful duplicate makes older
ones stale, and after 15 minutes the reply says the ID is older than that and
to list again. A stale ID is refused rather than applied to another page. The optional tag (any case) chooses the nearest matching element
on the field's path; omit it to copy the field itself. Refresh the listing
after an edit.

Like Duplicate in Layers and on the canvas, this copies the exact HTML, Astro
or JSX/TSX markup right after the original, with its indentation and line
endings. The result names the source file, line and zero-based `[start,end)`
UTF-16 range of the copy. `radial undo` or `undo_edit` reverses it byte for
byte, and `redo` puts it back.

Radial copies only what it can prove is one literal element in source. It
won't copy, and says why: the MCP reason is the first word of the reply, and
the message ends with where it looked, like `(rendered by plans.map in
app/b/page.tsx:12)`.

- `template`: something that repeats, conditionally renders or replaces
  content, on the item, inside it or on any element above it: `x-for`, `x-if`,
  `x-html`, `x-text`, `v-for`, `v-if`, `v-else`, `v-else-if`, `v-html`,
  `v-text`, `ng-repeat`, `*ngFor`, `*ngIf`, `ng-if`, `ng-switch`,
  `[innerHTML]`, `dangerouslySetInnerHTML`, `set:html`, `set:text`,
  `data-bind` with `foreach`, `if`, `ifnot`, `with`, `template`, `component`,
  `html` or `text`, a `<template>` element, or template syntax (`{{`, `{%`,
  `<%`, `<?php`). An htmx request (`hx-get`, `hx-post`, `hx-put`,
  `hx-patch`, `hx-delete`) on the item or above it is refused too: the copy
  would fire the same request. A component around it that isn't a plain
  layout, or that can't be verified, is `template` as well.
  State, styling and event attributes are fine: Alpine `x-data`, `x-init`,
  `x-show`, `x-cloak`, `x-transition`, `:class`, `:style`, `@event`,
  `x-on:…`; Vue `v-show`, `:class`, `:style`, `@event`; Angular `(event)`,
  `[class]`, `[style]`.
- `data`: the item sits in a `.map()`, loop, conditional or expression, holds
  one, or a component that renders it elsewhere does so from one. Desktop stages an agent request to add one record or item
  to the data. It never asks the agent to copy the template.
- `identity`: the item or anything inside it carries `id`, `key`, `name`,
  `for`/`htmlFor`, `ref`, `x-ref`, `x-id`, `#ref`, a bound form of any of them
  (`:id`, `:key`, `[id]`, `[attr.for]`, `v-bind:for`, `x-bind:id`), `list`,
  `form`, `headers`, `itemref`, `popovertarget`, `commandfor`,
  `aria-describedby`, `aria-labelledby`, `aria-controls`, `aria-owns`,
  `aria-activedescendant`, `aria-errormessage`, `aria-details`,
  `aria-flowto`, a `usemap` or `href` that starts with `#` (also when written
  as an entity such as `&#035;`), or a `url(#…)` reference. A copy would
  duplicate it, so it is never created silently. Add the copy's own in source.
- `encoding`: the file can't be rewritten byte for byte as UTF-8.
- `stale`: the ID is older than 15 minutes or not from the latest listing, or
  the file or the element changed since the page was read. A text that differs
  because an expression renders it is never `stale`: it is `data`.
- `ambiguous`: more than one source element could be the item, the page's
  path doesn't match its source, or Radial can't prove where a component
  renders.

When two reasons apply, the first of these wins: where the component renders
(every file that renders it must do so once, literally), then what the item
and the elements around it are (`template`, then `data`, then `identity`),
then where the page's path puts it (structure first: tags, classes, position,
count), and `stale` last, only when the structure agrees and no expression
could explain the text.

#### Shared and local components

When the item sits in a component, Radial copies it only when every place that
renders that component does so exactly once, literally: not inside a `.map()`,
a conditional or an expression. Props and children passed to it are fine,
because the item is literal markup that doesn't depend on them (only an item
inside a `<slot>`'s fallback content is page content: any page that passes
children makes it `data`). It searches every JS, TS, JSX, TSX, Astro, MDX, Markdown, Vue, Svelte and HTML
file in the project (not `node_modules` or build output) for anything that
could name the component: static imports, `export … from` and `export *`
barrels followed through their chain, `import()`, `next/dynamic` and
`React.lazy`, with or without the extension, through `index` files, in any case
and through `tsconfig`/`jsconfig` `paths` and `baseUrl`. A reference proven to
render it from a `.map()`, loop or conditional is `data`, naming the file and
line. A reference that can't be read or proven (a file that doesn't parse, a
namespace import, a `require()`, an MDX, Vue, Svelte or Markdown file, a file
too large to read, more than 5,000 files, or a search that takes more than a few
seconds) is `ambiguous`, naming the file. Test, spec and story files are not
part of the page and are skipped.

Globs load every file they match, so each one is resolved: `import.meta.glob`
(a string or an array of patterns, with `!` exclusions and options),
`Astro.glob` and `require.context(dir, recursive, regex)`. A component a glob
matches is rendered dynamically by the file that holds the glob, and a copy into
it is `ambiguous`: `Shared is loaded by import.meta.glob in
src/pages/globlist.astro:3, so Radial can't tell how many times it shows.` A glob
that matches only content (`.md`, `.json`) changes nothing. A computed
`import(x)` or `require(x)` (a variable, a concatenation, a template that starts
with a variable) could load any component, so while one exists in a file that can
render pages, every copy into a shared component is `ambiguous`, naming that file
and line. Root `*.config.*` files, `scripts/`, `tests/`, test files,
`node_modules` and build output can't render pages and are skipped. A template
with a static directory prefix counts everything under that prefix, but only
when the prefix names a directory after its `./` and `../` segments:
`` import(`../../${n}/Cards`) `` is a computed load. Every use of `import.meta` is
read: `.glob`, `?.glob`, `['glob']` and a glob split over lines are globs;
`.env`, `.url`, `.dirname`, `.filename`, `.resolve`, `.hot` and `.main` are safe;
any other use (assigned, passed, spread, a computed key) is a computed load.
Scripts in `.mdx`, `.html` (`<script type="module">`), `.vue` and `.svelte` files
are searched too; the project root's `public/` and `static/` are not.

A glob pattern must start with `.`, `/`, or a prefix Radial can resolve:
tsconfig/jsconfig `paths`, `resolve.alias` written as plain string literals in
`astro.config.*` or `vite.config.*`, or `#` imports in `package.json`. Any other
prefix is `ambiguous`, naming the file and line. The same goes for imports: a
specifier that isn't relative, isn't a readable alias and isn't an installed or
declared package counts as importing every file whose name matches its last
segment, so the usual `.map()` and conditional checks apply.

A search that runs into a cap (5,000 files) or the time limit is final for that
attempt: it refuses, and nothing else is tried with what it left behind.

#### Layouts and where a copy shows

A nav link, a footer column or a header button usually lives in a layout or a
shared component, and the rule is the same one. The copy goes into that file, so
it shows on every page that uses it. The reply says so with the count: Desktop
and the CLI say `Added to Footer, so it shows on all 4 pages that use it.` (or
`Added to the layout, …` for a layout), and MCP and the core carry
`pageCount: 4`, `component: "Footer"` and `layout: true` for layouts. A route that makes several pages (`[slug]`, `[...slug]`, `[[...slug]]`, `getStaticPaths`, `generateStaticParams`) is never counted as one: it is named in `dynamicRoutes`, and the notice says `shows on 3 pages and on every page made by src/pages/blog/[...slug].astro.` Layouts
are Astro files with a `<slot>` (named slots included), React components that
place `children`, and Next's `app/layout.tsx` and nested `layout.tsx` files,
which are shared by every route beneath them (`@slot` folders aren't routes).

#### A component written more than once on a page

When a page writes the same component several times (`<Card />` three times),
an item inside it is part of every instance, so Radial won't copy it by itself.
The refusal says so in plain words: `This is part of Card, which appears 3 times
on this page (app/page.tsx), so Radial can't add it here by itself.` The result
is `ambiguous` with an `instance` (component, count, page, file, pageLine when the DOM
path singles one out, and whether the selection is an instance's root); the CLI's `--json` reply and the MCP refusal (`pageLine` is the line in the page, never in the component file) (as an `Instance: {…}` line after the message) both carry it. Desktop
then stages an agent request: for a root, to add one more `<Card>` right after
the selected one, copying its props; for an item inside, naming the instance and
saying that a change in the component file shows in every instance. Copying the
instance itself is not built yet.

A helper component in the page's own file (`function Header()` rendered in the
same file) follows the same rule: it must be rendered exactly once, literally,
and if it is exported, every file that imports it must pass the
shared-component rule. If it is mapped or conditional it is `data`;
if Radial can't prove it (passed as a value, rendered inside itself, wrapped
in another component) it is `ambiguous` or `template`, naming the component.
Components wrapped in `memo()` or `forwardRef()`, class components and
components declared inside other functions are not followed.

### Installation notes

Agent sessions run in terminals that need node-pty, a native module. The package carries ready-made builds of it for macOS, and for Linux on x64 and arm64. Anywhere else, Alpine included, it's built on install, which needs python3, make and g++ (`sudo apt-get install -y python3 make g++` on Debian and Ubuntu). npm 12 runs a package's install steps only when you allow them, so there install it with `npm install -g radial-cli --allow-scripts=radial-cli`. With the ready-made builds that step has nothing to do, so npm 12's note that it blocked it is fine to ignore. `radial doctor` says whether node-pty works, and what to run when it doesn't.

To install without root, give npm a folder of your own for global packages first: `npm config set prefix ~/.npm-global`, then add `~/.npm-global/bin` to your PATH.

Screenshots, page fields and migration compares need a browser. `radial browser install` downloads Chrome Headless Shell, then starts it once and closes it, so a browser that can't run says why right there.

On Linux the browser needs some system libraries. As root, `radial browser install` installs them. Anyone else gets the libraries that are actually missing by name, and the command an admin runs, with the package names of that distro: on Ubuntu 24.04 and Debian 13 several carry a `t64` suffix (`libasound2t64`, `libatk1.0-0t64`, `libglib2.0-0t64`…). In a container, run that command as root in the image build, before the `USER` line. Radial never changes system packages by itself, and a browser that fails to start later (`radial fields`, `radial shot`, MCP) gives the same libraries and the same command. Where Radial has no package names for the distro, it lists the libraries and leaves the packages to you. A machine with no font at all starts the browser but gives inline text no width, so `radial fields` quietly leaves out links inside paragraphs: `radial browser install` and `radial doctor` say so, with the package to add (`fonts-liberation` on Debian and Ubuntu).

Radial picks the browser the same way for `radial doctor`, `radial fields`, `radial shot` and MCP:

1. `RADIAL_BROWSER_PATH`, when it's set: the full path of a Chrome or Chromium executable. Only that one is tried, and a path that doesn't exist, isn't a file or isn't executable is an error, not a reason to use another browser. Set it for the process that runs the browser, `radial serve`.
2. The browser `radial browser install` downloaded.
3. A Chrome or Chromium already on the machine, when the downloaded one is missing or won't start: `/usr/bin/google-chrome-stable`, `/usr/bin/google-chrome`, `/opt/google/chrome/chrome`, `/usr/bin/chromium`, `/usr/lib/chromium/chromium`, `/usr/bin/chromium-browser` or `/usr/lib/chromium-browser/chromium-browser` on Linux, and Chrome's or Chromium's app in `/Applications` on a Mac. Only a regular executable that root or the current user owns, and that nobody else can write to, counts. Radial looks nowhere else for a browser: not on `PATH`, and never in a project. (Only `ldd`, which it uses to name missing libraries, is found on `PATH` when `/usr/bin/ldd` is missing.)

A browser counts when it starts and closes, not when its file exists. `radial doctor` starts the one Radial would use and says which executable it was and where it came from (the variable, the download, or the system), and when the first choice failed, why. Chrome runs with its sandbox where the machine allows it, and `radial doctor` says when it doesn't.

A route the site doesn't have usually answers with a custom 404 page, which has text and links of its own. When the page's HTTP status is 404 or 410, `radial fields` and the MCP tool `list_fields` say so, naming the route and the status (`--json` has `route`, `status` and `missing`), and label what they list as the error page's own: its ids start with `e`, each field carries `errorPage`, and no edit takes them. The listing also replaces the last one, so an id from an earlier page can't be used by mistake. List a route that exists to edit its fields. `radial shot` reports the status in its JSON, and on stderr in text. Only the page's own document counts: an image or script that fails with a 404 doesn't make the page a missing one.

### Docker

Build the images from a checkout of this repository:

```sh
npm ci
npm run pack:cli
docker build -f docker/Dockerfile -t radial dist/cli
docker build -f docker/Dockerfile --target browser -t radial-browser dist/cli
```

Then run one and make a token for it:

```sh
docker run -d --name radial -p 4000-4020:4000-4020 -v radial-data:/data -v "$PWD":/work radial
docker exec radial radial token create laptop
```

The container runs `radial serve --listen 0.0.0.0:4000 --allow-remote` as the `node` user (uid 1000), with tini as its init process. Port 4000 takes MCP, the CLI and events, and each open project's preview gets a port of its own from 4001 up, so publish the range one to one. `/data` keeps Radial's state, its tokens included, and `/work` holds your sites. On Linux, the folder you mount at `/work` has to be writable by uid 1000. Until you make a token, the container refuses every request.

The `browser` image adds Chrome Headless Shell. Docker's default security settings leave Chrome no room for its sandbox, so it runs without it there.

### Reach it from another machine

`radial serve --listen 127.0.0.1:4000` takes HTTP beside the local socket: MCP at `/mcp`, the CLI at `/rpc` and events at `/events`. Every request needs a token. `radial token create <name>` makes one and shows it once.

On the other machine:

```sh
export RADIAL_URL=http://<the machine>:4000
export RADIAL_TOKEN=<the token>
radial ls
claude mcp add --transport http radial "$RADIAL_URL/mcp" --header "Authorization: Bearer $RADIAL_TOKEN"
```

`radial setup --listen 127.0.0.1:4000` does all of this in one go and prints those lines with the token in them.

Radial listens only on the machine's own address unless you pass `--allow-remote`. Rather than open it to a network, put SSH (`ssh -L 4000:127.0.0.1:4000 <the machine>`) or Tailscale in front: a token lets whoever holds it do anything Radial can, agent sessions included. `radial url` prints a project's preview address, and `radial url --share` makes a link a browser on another machine can open.

### Agents that run unattended

Agent sessions use whatever their CLI is signed in to on that machine, so run `claude` or `codex` once and sign in. For agents that run unattended, a fleet of VMs for one, use an API key: set `ANTHROPIC_API_KEY` for Claude Code in the environment `radial serve` starts from (its agent sessions get the same environment), and sign Codex in with `codex login --with-api-key`. `radial doctor` says whether each CLI is installed and signed in, without showing any key.

## Usage data

The official app sends anonymous usage events and error reports, so we can see what to fix and improve. They never include your site's content. You can turn them off in Settings. Builds from source send nothing.

The `radial-cli` package from npm sends anonymous usage events: which commands and features ran, and errors in Radial's own code (what kind, and where in its code), with the app version and OS. They never include content: no files, page text, prompts, paths, addresses or tokens. The first `radial serve` says so once.

Turn them off with `radial telemetry off`, or set `DO_NOT_TRACK=1`. They're also off whenever `CI` is set. `radial telemetry status` shows whether they're on, and where the local log of every event sent is. The list of events is at [radial.to/docs/usage-data](https://radial.to/docs/usage-data). Copies built from source send nothing.

## Issues

Found a bug or have an idea? [Open an issue](https://github.com/Radial-to/radial/issues/new/choose). For now we're not taking pull requests: describe the problem or the idea in an issue instead. [CONTRIBUTING.md](CONTRIBUTING.md) has the details.

Please don't report security problems in public issues. See [SECURITY.md](SECURITY.md).

## License

Radial for Mac is open source under the [Apache License 2.0](LICENSE). You can use, change and share the code, including in commercial work.

The Radial name, logo and app icon aren't covered by the license. If you share your own version of the app, give it your own name and icon. See [TRADEMARKS.md](TRADEMARKS.md).

Code and fonts from other projects keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
