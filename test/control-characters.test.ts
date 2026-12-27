import { describe, expect, it } from "vitest";
import { stripControlCharacters } from "@/control-characters";
import { escapeHtml } from "@/oauth-security";

const controls = [...Array.from({ length: 32 }, (_, index) => index), 127];

describe("ASCII control character boundaries", () => {
  it.each(controls)("strips ASCII control code %i", (codePoint) => {
    const value = `before${String.fromCodePoint(codePoint)}after`;

    expect(stripControlCharacters(value)).toBe("beforeafter");
    expect(escapeHtml(value)).toBe("beforeafter");
  });

  it("preserves spaces, Unicode, and surrogate code units during sanitization", () => {
    const value = " café 😀 \u0080 \uD800 \uDC00 ";

    expect(stripControlCharacters(value)).toBe(value);
    expect(escapeHtml(`<${value}>&"'`)).toBe(`&lt;${value}&gt;&amp;&quot;&#x27;`);
  });
});
