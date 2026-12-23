import { describe, expect, it } from "vitest";
import { findByClass, findElements, getAttribute, hasClass, parseHtml, textOf } from "@/lib/html";
import { parseSubstitutionPage } from "@/lib/parser";

describe("html helpers", () => {
  it("finds elements in document order, also with missing end tags", () => {
    const page = parseHtml('<table class="mon list"><tr><th>A<td>x &amp; ü<td>B<br>C</table>');
    const [table] = findElements(page, "table");

    expect(findElements(table, "td", "th").map((cell) => textOf(cell, " "))).toEqual(["A", "x & ü", "B C"]);
    expect(hasClass(table, "list")).toBe(true);
    expect(hasClass(table, "lis")).toBe(false);
    expect(findByClass(page, "mon")).toBe(table);
    expect(findByClass(page, "missing")).toBeNull();
    expect(getAttribute(table, "id")).toBeUndefined();
  });

  it("leaves comments out of the text", () => {
    expect(textOf(parseHtml("<p>a<!-- hidden -->b</p>"))).toBe("ab");
  });

  it("reads a very deeply nested page without a stack overflow", () => {
    const page = parseSubstitutionPage(`${"<div>".repeat(20_000)}Stand: 08.10.2026 07:30`, 1);
    expect(page.entries).toEqual([]);
    expect(page.meta.sourceUpdatedAt).not.toBeNull();
  });
});
