/** What to ask the agent for, by why Radial didn't copy the markup itself. Every request names the reason and where. */
export function duplicateRequest(selector: string, kind: string, generated: boolean, detail: string, instance?: { component: string; count: number; page: string; file: string; pageLine?: number; root: boolean }): string {
  if (instance) {
    const at = instance.pageLine ? `${instance.page}:${instance.pageLine}` : instance.page;
    const n = instance.count;
    if (instance.root) {
      return `The item at \`${selector}\` is the root of one <${instance.component}> (${instance.pageLine ? `the instance at ${at}` : `one of ${n} on ${at}`}). Add one more <${instance.component}> right after the selected one, copying its props. Keep keys, IDs and names unique.`;
    }
    return `The item at \`${selector}\` is inside one of the ${n} <${instance.component}> instances on ${instance.page}${instance.pageLine ? ` (the one at ${at})` : ''}. <${instance.component}> is defined in ${instance.file}, and a change inside it shows in every instance. Duplicate the element there if it belongs in all of them; if it belongs in this instance only, pass it in as a prop or as children instead. Keep keys, IDs and names unique.`;
  }
  const why = detail ? ` (${detail})` : '';
  const unique = 'Keep IDs, keys and names unique.';
  // Generated items: the markup is a template for many items. Copying it changes nothing, or changes them all.
  if (kind === 'data' || generated) return `The item at \`${selector}\` is rendered from data or a loop${why}. Add one more record or item to the source that produces it. Don't copy the template markup. ${unique}`;
  const copy = `insert a copy immediately after it in the source. Keep classes and structure`;
  if (kind === 'template') return `The item at \`${selector}\` is part of a template, component or framework directive${why}. Duplicate it the way that template needs: ${copy}, and carry its directives over correctly. ${unique}`;
  if (kind === 'identity') return `The item at \`${selector}\` has an ID, key, name or reference a plain copy would duplicate${why}. Duplicate it: ${copy}, and give the copy its own IDs, keys and names, with the references to them. `;
  if (kind === 'stale') return `Radial's view of \`${selector}\` is out of date with the source${why}. Re-read the source, then duplicate that element: ${copy}. ${unique}`;
  if (kind === 'encoding') return `The file that holds \`${selector}\` can't be rewritten byte for byte by Radial${why}. Duplicate the element: ${copy}, and keep the file's encoding and line endings. ${unique}`;
  if (kind === 'ambiguous') return `Radial couldn't prove which source node is \`${selector}\`, or where it renders${why}. Find it, then duplicate it: ${copy}. ${unique}`;
  return `Duplicate the element \`${selector}\`: ${copy}. Make IDs, keys, names and the references to them unique.`;
}

/** What a copy that went into a shared file tells people: where it shows up. */
export function sharedNotice(r: { pageCount?: number; component?: string; layout?: true; dynamicRoutes?: string[] }): string {
  if (r.pageCount == null) return '';
  const where = r.layout ? 'the layout' : r.component || 'the shared file';
  const dyn = r.dynamicRoutes ?? [];
  if (!dyn.length) return `Added to ${where}, so it shows on ${r.pageCount === 1 ? 'the 1 page' : `all ${r.pageCount} pages`} that use${r.pageCount === 1 ? 's' : ''} it.`;
  const made = dyn.length === 1 ? dyn[0] : `${dyn.slice(0, -1).join(', ')} and ${dyn[dyn.length - 1]}`;
  // A route that makes pages from data can't be counted, so it is named, and the total isn't claimed.
  return `Added to ${where}, so it shows on ${r.pageCount ? `${r.pageCount} page${r.pageCount === 1 ? '' : 's'} and on ` : ''}every page made by ${made}.`;
}
