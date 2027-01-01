// Local command results stay out of the transcript and the next model prompt.
const ChatCommandUI = (() => {
  function panel(title: string) {
    const dialog = document.createElement('dialog');
    dialog.className = 'chat-capabilities';
    dialog.setAttribute('aria-label', title);
    const heading = document.createElement('h3'); heading.textContent = title;
    const body = document.createElement('div'); body.className = 'chat-command-body';
    const close = window.RadialChatResponses.button('Done', () => dialog.close());
    dialog.append(heading, body, close);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog); dialog.showModal(); close.focus();
    function note(text: string) {
      const p = document.createElement('p'); p.textContent = text; body.append(p);
      return p;
    }
    function row(label: string, value: string) {
      const line = document.createElement('div'); line.className = 'chat-command-row';
      const name = document.createElement('span'); name.textContent = label;
      const detail = document.createElement('strong'); detail.textContent = value;
      line.append(name, detail); body.append(line);
    }
    function meter(label: string, percent: number, detail: string) {
      row(label, detail);
      const bar = document.createElement('progress'); bar.setAttribute('aria-label', label);
      bar.max = 100; bar.value = percent; body.append(bar);
    }
    function choice(label: string, action: () => void) {
      body.append(window.RadialChatResponses.button(label, () => { dialog.close(); action(); }));
    }
    return { dialog, body, close, note, row, meter, choice };
  }

  function help(provider: string, commands: ChatCommand[]) {
    const { note, row } = panel(provider + ' in Radial');
    note('Type / to find a command. Use @ to add project files.');
    for (const cmd of commands) row('/' + [cmd.name, ...(cmd.aliases || []).filter(alias => !alias.includes(' '))].join(' or /'), cmd.detail);
    note(provider === 'Codex' ? 'Conversations are saved. Queued messages pause when you quit.' :
      'Reopen Radial to reconnect to the same native session.');
  }

  function usage(kind: 'usage' | 'context' | 'status', engine: ChatEngine, provider: string,
      context: NativeChatContext, chat: ChatSession | null, files: string[], model: string, effort: string, access: string) {
    const { dialog, note, row, meter } = panel({usage: 'Usage', context: 'Context', status: 'Chat status'}[kind]);
    row('Provider', provider);
    if (model && model !== provider) row('Model', model);
    if (kind === 'status') {
      if (effort) row('Effort', effort);
      row('Permissions', access);
      row('Project', context.home ? 'Home' : context.name);
      row('State', chat?.state === 'approval' ? 'Waiting for approval' : chat?.state === 'working' ? 'Working' : chat?.state === 'error' ? 'Error' : 'Idle');
      row('Queued', String(chat?.queue?.length || 0));
      if (chat?.pendingSettings) note('Settings changes apply to the next message.');
    }
    if (kind === 'context') {
      row('Messages', String(chat?.messages.filter(m => m.role !== 'tool').length || 0));
      row('Attached to next message', String(files.length));
      for (const name of files) note(name);
    }
    if (!context.repoDir) return;
    const pending = note('Checking usage…'); pending.setAttribute('role', 'status');
    const number = (n: number) => n.toLocaleString();
    const time = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    void window.radial.nativeChatUsage(context.repoDir, engine, chat?.id, kind !== 'context').then(data => {
      if (!dialog.open) return;
      pending.remove();
      if (kind !== 'context') {
        for (const [i, limit] of data.limits.entries()) {
          const min = limit.minutes;
          const label = !min ? (i ? 'Secondary limit' : 'Account limit') : min % 1440 === 0 ? min / 1440 + '-day limit'
            : min % 60 === 0 ? min / 60 + '-hour limit' : min + '-minute limit';
          meter(label, 100 - limit.percent, number(100 - limit.percent) + '% left');
          if (limit.resetsAt) note('Resets ' + time(limit.resetsAt * 1000));
        }
        if (!data.limits.length) note(provider + ' hasn’t reported account limits for this chat.');
        if (data.asOf) note('Last reported ' + time(data.asOf));
      }
      if (data.context !== undefined && data.capacity) {
        const percent = data.context / data.capacity * 100;
        meter('Context', percent, number(data.context) + ' of ' + number(data.capacity) + ' tokens');
      } else if (data.context !== undefined) row('Context', number(data.context) + ' tokens');
      else note(chat?.messages.length ? 'No context count available.' : 'No messages yet.');
      if (kind === 'context') return;
      if (data.total !== undefined) row('Chat tokens', number(data.total));
      if (data.input !== undefined) row('Input', number(data.input));
      if (data.cached !== undefined) row('Cached input', number(data.cached));
      if (data.output !== undefined) row('Output', number(data.output));
      if (data.cost !== undefined) {
        row('Estimated API cost', data.cost.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }));
        note('Claude’s estimate can differ from your subscription bill.');
      }
    }).catch(() => { if (dialog.open) pending.textContent = 'Couldn’t read usage. Try again.'; });
  }
  return { panel, help, usage };
})();
