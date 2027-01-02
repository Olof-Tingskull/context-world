const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;
const block = (indent: string, body: string) => `${indent}$$\n${body.trim().split("\n").map((l) => indent + l.trim()).join("\n")}\n${indent}$$`;

/**
 * Writes all mathematics the one way remark-math reads, and escapes the dollar signs that are money. As in Pandoc, a formula in the
 * text has no space just inside its dollar signs and no digit after the last: "$5 and $10" is no formula.
 */
export function mathText(text: string): string {
  return text
    .split(CODE)
    .map((s, i) =>
      i % 2
        ? s
        : s
            .replace(/^([ \t]*)\\\[([\s\S]+?)\\\][ \t]*$/gm, (_, indent: string, body: string) => block(indent, body))
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, body: string) => `$$$$${body.trim()}$$$$`)
            .replace(/\\\((.+?)\\\)/g, (_, body: string) => `$${body.trim()}$`)
            .replace(/^([ \t]*)\$\$(?!\$)([^$\n]+)\$\$[ \t]*$/gm, (_, indent: string, body: string) => block(indent, body))
            .replace(/\\\$|\$\$[\s\S]+?\$\$|\$(?![\s$])(?:\\.|[^$\\\n])*?(?<!\s)\$(?!\d)|\$/g, (m) => (m === "$" ? "\\$" : m)),
    )
    .join("");
}
