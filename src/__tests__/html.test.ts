import { expect, it } from "vitest";
import { htmlToText, truncate } from "../html.js";

it("turns post HTML into readable text", () => {
  expect(htmlToText('<h2>Fri &amp; Sat</h2><p>8&Prime; at 20&#176;F,&nbsp;<a href="https://x.example">more</a><br/>Next</p><ul><li>A</li><li>B</li></ul><script>alert(1)</script>')).toBe(
    "Fri & Sat\n8″ at 20°F, more\nNext\n\n- A\n- B",
  );
});
it("keeps text that only looks like markup", () => {
  expect(htmlToText("gusts < 30 mph and > 10 &bogus; &#0;")).toBe("gusts < 30 mph and > 10 &bogus; &#0;");
  // Decoded once, not twice.
  expect(htmlToText("&amp;lt;b&amp;gt;")).toBe("&lt;b&gt;");
});
it("stays fast on hostile input", () => {
  const started = performance.now();
  htmlToText("<".repeat(200_000));
  htmlToText("<script>".repeat(5_000));
  expect(performance.now() - started).toBeLessThan(2_000);
});
it("truncates on a word", () => {
  expect(truncate("one two three four", 14)).toEqual({ text: "one two three…", truncated: true });
  expect(truncate("short", 14)).toEqual({ text: "short", truncated: false });
  expect(truncate("x".repeat(20), 10)).toEqual({ text: `${"x".repeat(10)}…`, truncated: true });
});
