import { describe, expect, it } from "vitest";
import { applyExtracts } from "../../../src/framing/extract.js";
import { numberToBytes } from "../../../src/framing/byte-tokens.js";

const hex = (string: string): number[] => string.trim().split(/\s+/).map((part) => Number.parseInt(part, 16));

/** Decoded hello reply payload from ADR 0014 section 6.3 (not the wire frame). */
const helloReplyPayload = Uint8Array.from([
  ...hex("15 05 00 00"),
  ...new TextEncoder().encode("k5_2.01.31"),
  0x00,
  ...new Array(5).fill(0x00),
]);

describe("framing/extract", () => {
  it("extracts ascii with trim nul from the spec 6.3 hello reply payload", () => {
    const out = applyExtracts(helloReplyPayload, {
      firmwareVersion: { offset: 4, length: 16, type: "ascii", trim: "nul" },
    });
    expect(out.firmwareVersion).toBe("k5_2.01.31");
  });

  it("extracts hex, bytes and u16le slices", () => {
    const payload = Uint8Array.from([0x15, 0x05, 0x34, 0x12, 0xaa, 0xbb]);
    const out = applyExtracts(payload, {
      prefixHex: { offset: 0, length: 2, type: "hex" },
      midBytes: { offset: 2, length: 2, type: "bytes" },
      word: { offset: 2, length: 2, type: "u16le" },
    });
    expect(out.prefixHex).toBe("1505");
    expect(out.midBytes).toEqual([0x34, 0x12]);
    expect(out.word).toBe(0x1234);
  });

  it("returns an empty record when extract is undefined", () => {
    expect(applyExtracts(helloReplyPayload, undefined)).toEqual({});
  });
});

describe("framing/byte-tokens numberToBytes", () => {
  it("encodes big-endian multi-byte values", () => {
    expect(numberToBytes(0x1234, 2, "big")).toEqual([0x12, 0x34]);
  });

  it("encodes little-endian multi-byte values", () => {
    expect(numberToBytes(0x1234, 2, "little")).toEqual([0x34, 0x12]);
  });
});