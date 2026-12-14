/** Bounded content sniff shared by host staging and the Gmail send gate. */
export const ATTACHMENT_SNIFF_BYTES = 8192;

export function sniffAttachment(data: Buffer): 'html' | 'zip' | null {
  const head = data.subarray(0, ATTACHMENT_SNIFF_BYTES);
  if (head.length >= 4 && [0x04034b50, 0x06054b50, 0x08074b50].includes(head.readUInt32LE(0))) return 'zip';
  let text: string;
  if (head[0] === 0xff && head[1] === 0xfe) {
    text = head.subarray(2).toString('utf16le');
  } else if (head[0] === 0xfe && head[1] === 0xff) {
    text = Buffer.from(head.subarray(2, head.length & ~1))
      .swap16()
      .toString('utf16le');
  } else {
    text = head.toString('utf8');
  }
  let prefix = text.replace(/^\ufeff/, '').trimStart();
  while (prefix.startsWith('<!--') || prefix.startsWith('<?xml')) {
    const end = prefix.startsWith('<!--') ? '-->' : '?>';
    const i = prefix.indexOf(end);
    if (i < 0) return head.length === ATTACHMENT_SNIFF_BYTES ? 'html' : null;
    prefix = prefix.slice(i + end.length).trimStart();
  }
  if (!prefix && head.length === ATTACHMENT_SNIFF_BYTES) return 'html';
  return /^(?:<!doctype\s+html(?=[\s>])|<(?:html|head|body|title|meta|script|style|iframe|div|p|table|h[1-6])(?=[\s/>]))/i.test(
    prefix,
  )
    ? 'html'
    : null;
}
