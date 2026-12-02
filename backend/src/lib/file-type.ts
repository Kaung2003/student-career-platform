/**
 * The real type of a file, read from its first bytes. The browser-supplied MIME type is only a claim
 * (anyone can upload an HTML page named resume.pdf), so uploads are checked against this instead.
 */
export function sniffFileType(buffer: Buffer): string | null {
  const starts = (bytes: number[], offset = 0) => bytes.every((b, i) => buffer[offset + i] === b);

  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x47, 0x49, 0x46, 0x38])) return "image/gif"; // GIF8
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"; // RIFF....WEBP
  return null;
}
