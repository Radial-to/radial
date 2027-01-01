# Components and patterns

Source paths are relative to the repo root. The HTML examples in the live library use these classes; no undocumented variants are supported.

## Buttons

Use `.btn` for actions; use a link for navigation to a URL. Use `.btn.icon-btn` for a compact icon action and provide `aria-label`.

Variants: `.btn` (default), `.btn-primary` (one dominant action), `.btn-danger` (destructive confirmation), `.btn-mini` (quiet inline secondary). Dense canvas actions use existing `.tp-cta` / `.tp-ghost-btn`, not a new global variant.

```html
<!-- Correct: index.html Home action -->
<button id="hgNew" class="btn">Open project</button>
<!-- Incorrect: the previous Home action promoted a routine action -->
<button id="hgNew" class="btn btn-primary">Open project</button>
```

```text
Action or navigation?
├─ URL navigation → <a>
└─ Action
   ├─ Destructive confirmation → .btn.btn-danger
   ├─ Dominant action → .btn.btn-primary
   ├─ Quiet inline secondary → .btn-mini
   └─ Default → .btn
```

Compatibility consumers `.set-connect`, `.pm-action`, and `.psr-act` retain context geometry. They are not permission to introduce new palettes.

## Fields

Use `.field` for compact input and `.text-input` for forms. Use `.field--edit` for inline rename. Command-palette search deliberately remains borderless.

Variants: default and `field--edit` only. Native `disabled` and `aria-invalid` carry state; placeholder text is not a label.

```html
<!-- Correct: Home search has an accessible name -->
<input id="hgSearch" class="text-input" aria-label="Search projects or paste a GitHub link">
<!-- Incorrect: previous Home search relied on placeholder text -->
<input id="hgSearch" class="text-input" placeholder="Search, or paste a GitHub link">
```

## Segmented choices and navigation

The selected canvas tool uses a light tint of `--text` and a 1px inset edge. Keep the icon in the same color family as the other tools. Hover only changes the icon.

Use `.theme-seg` for independent small choices, `.qa-seg` for dense instrument choices, and a nav with `aria-current` for settings pages. Do not declare `role="tablist"` without its arrow-key behavior.

Variants: `.theme-seg button.active`, `.qa-seg button.on`, settings nav `[aria-current="page"]`. Selection must also be represented in `aria-pressed` or `aria-current`.

```html
<!-- Correct: updated settings renderer -->
<button data-theme="dark" class="active" aria-pressed="true">Dark</button>
<!-- Incorrect: previous selected state was visual only -->
<button data-theme="dark" class="active">Dark</button>
```

## Surface

Use `.menu` for transient actions, `.modal-card` for a blocking decision, `.set-card` for settings groups, `.tool-panel` for canvas instruments. Size and placement stay with the host; color/elevation come from shared tokens.

Variants: app panel, grouped card, blocking dialog, always-dark canvas instrument. These roles intentionally differ.

```css
/* Correct: styles.css shared menu base */
.menu, .branch-menu { box-shadow: var(--shadow-panel); }
/* Incorrect: former URL menu made a separate shadow family */
.nav-url-menu { box-shadow: 0 8px 24px oklch(0 0 0 / 0.35); }
```

```text
What is the container doing?
├─ Blocking decision → .modal-card
├─ Transient app actions → .menu / .branch-menu
├─ Preferences grouped by intent → .set-card
└─ Instrument over site content → .tool-panel
```

## Settings row

Use `.set-item` within `.set-card` for title, optional description, and one action group. Use a project row, not a settings row, when clicking opens a project. `setItem` renders detected connection states; `renderGlobalSettings` owns preferences.

Variants: preference, connection. Layout is shared through `#settingsView` / `.settings-pattern` in `workspace.css`.

```html
<!-- Correct: current shared grouping -->
<div class="set-card"><div class="set-item"><div class="set-item-main">…</div><div class="set-item-act">…</div></div></div>
<!-- Incorrect: the former page concatenated every category in one undifferentiated scroll -->
<!-- themeHtml + previewHtml + privacyHtml -->
```

## Publish

The current topbar menu uses `refreshPublishSurface` / `togglePublishMenu`. The native panel uses `buildPublishBody`. The old `mountPublishSurface` helper exists but the panel registry no longer uses it. Do not mistake that helper for a shared live implementation. Do not bypass production confirmation or create a third publish implementation for a restyle.

Variants: popover and native panel; setup, ready, publishing, success, and failure are state-driven. Their separate compositions are tracked audit debt, not verified parity. The library uses safe static data; app status must remain real.

```js
// Correct: refresh the existing topbar surface.
refreshPublishSurface(true);
// Incorrect: do not copy buildPublishBody into another stateful wizard.
```

## Confirmations and composers

When an assistant message leads into a command, keep its actions beside the activity summary. Show progress once. Use a short description such as “Reading index.html” for recognizable steps. Leave command arguments and absolute paths in the expanded details. The summary carries the live signal while it is last, and the standalone status returns when the conversation moves on.

Open a fresh project in Chat without starting a provider. Remember deliberate Chat and Terminal choices separately for Home and projects. If a Chat message is waiting behind a Terminal draft, show Cancel pending send while delivery can still be stopped safely. Preserve queued work and pause it. With the Terminal draft still in place, offer New chat to copy the Chat draft and leave the live session untouched.

Show the provider’s complete question and choices in Chat. Keep every choice explicit and confirm it still matches the live prompt. Leave incomplete dialogs and private text fields with the provider. A new chat with another provider copies the unsent draft, including its attachments and page selections. The original conversation, permissions and queue stay with the original provider. Add last exchange inserts editable excerpts from the latest visible request and reply. Exclude hidden context, tool output and previous attachments. Remove context keeps new text and disappears once the excerpt itself changes. Nothing sends until the user submits the draft. See the [handoff](images/chat-handoff.png) and [editable context](images/chat-context.png).

An empty chat offers editable starters for the current project or workspace. Append the prompt after any existing draft, focus the input and wait for the user to send. Keep the first Home view focused on opening a project or choosing a template. Show activity counts once something is running.

Keep the typing path independent of transcript rendering. The composer grows from two lines to nine. Typing `@` opens project files and `/` opens chat commands. Arrow keys move the highlight while focus stays in the message. Enter or Tab chooses the highlighted row. Escape dismisses the list and preserves the draft.

Run standalone slash commands in the editor before queueing a message. Keep the command list and `/help` in sync. Show account limits separately from conversation tokens and the current context window. Omit unavailable numbers. Keep resets in local time. A custom Claude status line takes precedence over Radial’s usage display.

`/clear` opens a fresh conversation. `/fork` brings visible conversation text to a new draft. `/compact` keeps the original request and excerpts from recent exchanges. Let the user inspect, edit or remove that context before sending. Keep previous files, tool output, page selections and running tasks with the original conversation. `/plan` uses read-only access in Codex and plan mode in Claude and Cursor. Ask before opening a separate plan when the live session owns permissions.

In an empty composer, Up Arrow recalls the most recent request for editing. Cancel edit restores the previous text, attachments and visual selections. Reopening a chat restores the cursor and selection for that draft. Jump to latest returns focus to the composer.

Keep page selections and image references separate from the words in a chat draft. Restore them on edit. Follow a streaming answer only while the reader is at the end. Show completed file edits with the response that produced them, and keep the project-wide changes panel separate. Compare shows the page before the request and its current appearance on the same route. Keep up to four recent captures in memory. Never send them with a prompt. When there’s no capture, Preview opens the current site. Hovering or focusing a changed file briefly outlines a unique visible match without scrolling. Show on page scrolls to the match. Undo edit asks for confirmation and leaves the file alone if the edited lines have changed.

At window widths of 1180 px or less, start with the inspector closed. Remember the inspector choice separately for each layout. When an inactive project sleeps, release its preview if the page can be restored. Keep unfinished form entries in the original page and offer a reload when its server address changes.

In Chat, keep the command and permission choices together. Only “Allow once” uses the primary button. The narrow composer uses icons for effort and permissions, with the current choice in the tooltip. Full access keeps its visible label. Show “Up next” above the draft. Quick Edit and the composer share the conversation’s queue, but keep their drafts separate. Stopping a turn leaves queued work paused until the user resumes it.

Use `confirmAction` for destructive confirmation and `promptText` for a short input request. Focus the safe action, trap focus, support Escape, and return focus. Do not bind Enter at document level to approve deletion regardless of which button is focused.

Use `.composer` + `.composer-text` + `.composer-bar` for message entry. Floating comment/quick-edit surfaces retain their canvas skin. Never turn the terminal itself into a themed app card: its colors and selection are terminal behavior.

### Project navigation

Project tabs is the default for new profiles. Keep Home and the sidebar toggle to the left of the scrolling tab list. Opening the sidebar keeps the tabs visible and aligns the Radial row with the editor header.

Keep the Radial logo, New chat and Collapse on [one fixed row](images/sidebar-header.png) above the scrolling projects. When the Mac window controls share this row, use the logo alone for Home. When project tabs are visible, keep Collapse in the tab bar.

Use the same radio group on first-run Home and in Settings → General → Appearance. Project tabs shows a single project name until a second project opens. Compact keeps project icons above the agent and shows the two most recent chat tabs. Hiding a tab keeps its conversation in history. Settings also offers the existing Sidebar layout. Each choice is local to the app profile. The sidebar remains available on Home and from the project menu.

Compare the [previous sidebar](images/project-tabs-before.png) with [the sidebar below the project tabs](images/project-tabs-sidebar.png).
