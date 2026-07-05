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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
