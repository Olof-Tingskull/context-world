import { describe, expect, it } from "vitest";
import { codePath, linkCodePaths, wrapSpacedPaths } from "./chat-links";
import { mathText } from "./math";

describe("mathText", () => {
  it("keeps formulas and turns LaTeX's own signs into dollar signs", () => {
    expect(mathText("so $q_j(x)$ and \\(a_b\\).")).toBe("so $q_j(x)$ and $a_b$.");
    expect(mathText("\\[ x^2 \\]")).toBe("$$\nx^2\n$$");
    expect(mathText("$$x^2$$")).toBe("$$\nx^2\n$$");
    expect(mathText("  $$\n  x\n  $$")).toBe("  $$\n  x\n  $$");
  });
  it("leaves money and code alone", () => {
    expect(mathText("costs $5 and $10")).toBe("costs \\$5 and \\$10");
    expect(mathText("already \\$5")).toBe("already \\$5");
    expect(mathText("`$HOME` and\n```sh\necho $A $B\n```")).toBe("`$HOME` and\n```sh\necho $A $B\n```");
  });
  it("shows a formula that is still being written as text", () => {
    expect(mathText("so $q_j(")).toBe("so \\$q_j(");
  });
});

describe("links to tree paths", () => {
  it("puts paths with spaces in <> and links a path alone in <>", () => {
    expect(wrapSpacedPaths("[a](/olof/a b.md)")).toBe("[a](</olof/a b.md>)");
    expect(wrapSpacedPaths("at </olof/uploads/a b.png>.")).toBe("at [a b.png](</olof/uploads/a b.png>).");
    expect(wrapSpacedPaths("[a](</olof/a b.md>) and </div>")).toBe("[a](</olof/a b.md>) and </div>");
  });
  it("links code in place and leaves other nodes as they are", () => {
    const math = { type: "inlineMath", value: "x" };
    const tree = { type: "root", children: [math, { type: "inlineCode", value: "/olof/a b.pdf" }] };
    linkCodePaths({ handle: "olof" })(tree);
    expect(tree.children[0]).toEqual(math);
    expect("children" in tree.children[0]!).toBe(false);
    expect(tree.children[1]).toMatchObject({ type: "link", url: "/f/olof/a%20b.pdf" });
  });
  it("finds paths written as code", () => {
    expect(codePath("/olof/a b.pdf", "olof")).toBe("/olof/a b.pdf");
    expect(codePath("/etc/hosts", "olof")).toBeNull();
    expect(codePath("/olof/*.md", "olof")).toBeNull();
  });
});
