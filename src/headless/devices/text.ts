/**
 * Text that came from a server or another program, made safe to print: control characters (Unicode Cc: C0, DEL and
 * C1, which includes the escape that starts terminal commands such as a clipboard write or clearing the screen) and
 * invisible format characters (Cf: the bidirectional controls that make text read backwards, zero-width characters,
 * the byte order mark) are removed. Line breaks and the line and paragraph separators become spaces, whitespace is
 * collapsed, and the length is capped. Letters, accents and emoji are kept (an emoji joined with a zero-width joiner
 * may come apart into its pieces).
 */
export function plain(value: unknown, max = 300): string {
  return String(value ?? '')
    .replace(/[\t\n\v\f\r\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}
