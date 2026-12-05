import { describe, expect, it } from "vitest";
import { parseLiteralByte } from "../../../src/framing/byte-tokens.js";

describe("byte-tokens", () => {
  describe("parseLiteralByte()", () => {
    it("parses numbers, hex strings, and ASCII opcodes", () => {
      expect(parseLiteralByte(6)).toBe(6);
      expect(parseLiteralByte("0x06")).toBe(6);
      expect(parseLiteralByte("0xBB")).toBe(0xbb);
      expect(parseLiteralByte("S")).toBe(0x53);
      expect(parseLiteralByte("X")).toBe(0x58);
    });

    it("returns undefined for placeholders", () => {
      expect(parseLiteralByte("$address")).toBeUndefined();
      expect(parseLiteralByte("$data")).toBeUndefined();
    });
  });
});