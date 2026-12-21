/**
 * Text that came from a server or another program, made safe to print: control characters (Unicode Cc: C0, DEL and
 * C1, which includes the escape that starts terminal commands such as a clipboard write or clearing the screen) and
 * invisible format characters (Cf: the bidirectional controls that make text read backwards, zero-width characters,
 * the byte order mark) are removed. The two joiners (U+200C, U+200D) stay when they sit between two letters, marks or
 * emoji, where words and emoji need them, and go anywhere else. Line breaks and the line and paragraph separators
 * become spaces, whitespace is collapsed, and the length is capped without cutting a character (a whole grapheme)
 * in half.
 */
const SIDE = '[\\p{L}\\p{M}\\p{Extended_Pictographic}\\p{Emoji_Modifier}]';
const LONE_JOINER = new RegExp(`(?<!${SIDE})[\\u200c\\u200d]|[\\u200c\\u200d](?!${SIDE})`, 'gu');

export function plain(value: unknown, max = 300): string {
  const text = String(value ?? '')
    .replace(/[\t\n\v\f\r\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}]/gu, '')
    .replace(LONE_JOINER, '')
    .replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  let out = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (out.length + segment.length > max) break;
    out += segment;
  }
  return out.trimEnd();
}
