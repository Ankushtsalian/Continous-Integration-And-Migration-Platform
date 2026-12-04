const UTF16_MARK = Buffer.from([0xff, 0xfe]);
const UTF8_MARK = Buffer.from([0xef, 0xbb, 0xbf]);

/** Windows PowerShell 5.1 redirection writes UTF-16, which is common for .nvmrc. */
export function decodeText(content: Buffer): string {
  if (startsWith(content, UTF16_MARK)) {
    return content.subarray(UTF16_MARK.length).toString("utf16le");
  }
  return content.subarray(startsWith(content, UTF8_MARK) ? UTF8_MARK.length : 0).toString("utf8");
}

/**
 * Encodes text the way the original file was encoded. Returns undefined if the
 * original uses another encoding, because its other characters would be damaged.
 */
export function encodeLike(original: Buffer, text: string): Buffer | undefined {
  const encode = (value: string): Buffer => {
    if (startsWith(original, UTF16_MARK)) {
      return Buffer.concat([UTF16_MARK, Buffer.from(value, "utf16le")]);
    }
    const content = Buffer.from(value, "utf8");
    return startsWith(original, UTF8_MARK) ? Buffer.concat([UTF8_MARK, content]) : content;
  };
  return encode(decodeText(original)).equals(original) ? encode(text) : undefined;
}

function startsWith(content: Buffer, mark: Buffer): boolean {
  return content.subarray(0, mark.length).equals(mark);
}
