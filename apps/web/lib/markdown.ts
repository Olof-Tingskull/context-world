// Markdown with tables and mathematics, for chat answers and files. Pass the text through mathText first.
import "katex/dist/katex.min.css";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { Options } from "react-markdown";

export const REMARK: NonNullable<Options["remarkPlugins"]> = [remarkGfm, remarkMath];
// A formula that cannot be read is shown as it was written.
export const REHYPE: NonNullable<Options["rehypePlugins"]> = [[rehypeKatex, { throwOnError: false, errorColor: "inherit", strict: false }]];

export { mathText } from "./math";
