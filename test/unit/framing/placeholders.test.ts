import { describe, expect, it } from "vitest";
import { encodeInteger, parsePlaceholderToken } from "../../../src/framing/placeholders.js";
import { PlaceholderRangeError } from "../../../src/framing/errors.js";

describe("typed placeholders", () => {
  it("parses typed placeholder tokens", () => {
    expect(parsePlaceholderToken("$length:u16le+8")).toMatchObject({ kind: "integer", type: "u16le", offset: 8 });
    expect(parsePlaceholderToken("$var.firmwareVersion")).toMatchObject({ kind: "var", name: "firmwareVersion" });
  });

  it("throws when a typed value does not fit", () => {
    expect(() => encodeInteger(256, "u8")).toThrow(PlaceholderRangeError);
  });
});