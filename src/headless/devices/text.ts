/**
 * Text that came from a server or another program, made safe to print: every control character (C0, DEL and C1,
 * which includes the escape that starts terminal commands such as a clipboard write or clearing the screen) is
 * removed, whitespace is collapsed to single spaces, and the length is capped. Letters outside ASCII are kept.
 */
export function plain(value: unknown, max = 300): string {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
