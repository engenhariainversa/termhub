/**
 * The text of an uploaded text file: UTF-8, or UTF-16 when it opens with a byte-order mark (TER-1214:
 * Xcode's older `.strings` files are UTF-16). Throws on a bad byte, and on a NUL in UTF-8, which marks a
 * binary file named like text. Linear in the upload, which is capped at the text limit.
 */
export function decodeTextFile(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  if (bytes.includes(0)) throw new TypeError('NUL in a UTF-8 text file');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
