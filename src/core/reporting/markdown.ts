export function section(lines: string[], title: string, items: readonly string[]): void {
  lines.push("", `## ${title}`, "", ...(items.length > 0 ? items.map((item) => `- ${item}`) : ["None found."]));
}

export function inline(values: readonly string[]): string {
  return values.length > 0 ? values.map(escapeMarkdown).join(", ") : "none";
}

/** References of imported rules can be any text. */
export function isWebLink(text: string): boolean {
  return /^https:\/\/[\w.-]+(?:\/[\w.~:/?#@!$&*+,;=%-]*)?$/.test(text);
}

/** Project-controlled text must not become links, images, HTML or table cells. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>|!#&]/g, "\\$&");
}
