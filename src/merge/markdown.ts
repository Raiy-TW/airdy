export function mergeMarkdown(
  existing: string,
  marker: string,
  section: string,
): string {
  const start = `<!-- ${marker}:start -->`;
  const end = `<!-- ${marker}:end -->`;
  const block = `${start}\n${section}\n${end}`;
  const pattern = new RegExp(
    `${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}`,
  );
  if (pattern.test(existing)) {
    return existing.replace(pattern, block);
  }
  const prefix =
    existing.length === 0 || existing.endsWith("\n")
      ? existing
      : existing + "\n";
  return `${prefix}${existing.length === 0 ? "" : "\n"}${block}\n`;
}

// Body between the marker comments, exactly as mergeMarkdown wrote it
// (the single structural newline after :start and before :end is stripped).
// null when the marker pair is absent.
export function extractMarkerBody(
  existing: string,
  marker: string,
): string | null {
  const start = `<!-- ${marker}:start -->`;
  const end = `<!-- ${marker}:end -->`;
  const pattern = new RegExp(
    `${escapeRegExp(start)}([\\s\\S]*?)${escapeRegExp(end)}`,
  );
  const match = existing.match(pattern);
  if (!match) return null;
  return match[1].replace(/^\n/, "").replace(/\n$/, "");
}

// Removes the whole marker block and normalizes the blank lines it leaves
// behind. A document without the marker is returned unchanged.
export function removeMarkdownSection(
  existing: string,
  marker: string,
): string {
  const start = `<!-- ${marker}:start -->`;
  const end = `<!-- ${marker}:end -->`;
  const pattern = new RegExp(
    `${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}`,
  );
  if (!pattern.test(existing)) return existing;
  const removed = existing.replace(pattern, "");
  const cleaned = removed
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "\n");
  if (cleaned === "\n" || cleaned === "") return "";
  return cleaned;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
