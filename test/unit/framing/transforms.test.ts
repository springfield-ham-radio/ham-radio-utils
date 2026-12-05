import { describe, expect, it } from "vitest";
import { applyTransformsDecode, applyTransformsEncode } from "../../../src/framing/transforms.js";

const key = ["0x16", "0x6C", "0x14", "0xE6", "0x2E", "0x91", "0x0D", "0x40", "0x21", "0x35", "0xD5", "0x40", "0x13", "0x03", "0xE9", "0x80"];

describe("framing/transforms", () => {
  it("restarts the xor key at the covered span", () => {
    const fields = new Map<string, Uint8Array>([
      ["payload", Uint8Array.from([0x1b, 0x05, 0x08, 0x00])],
      ["crc", Uint8Array.from([0xe1, 0x21])],
    ]);

    applyTransformsEncode(fields, [{ type: "xor", covers: ["payload", "crc"], key }], 0);
    expect([...fields.get("payload")!]).toEqual([0x0d, 0x69, 0x1c, 0xe6]);
    expect([...fields.get("crc")!]).toEqual([0xcf, 0xb0]);

    applyTransformsDecode(fields, [{ type: "xor", covers: ["payload", "crc"], key }], 0);
    expect([...fields.get("payload")!]).toEqual([0x1b, 0x05, 0x08, 0x00]);
    expect([...fields.get("crc")!]).toEqual([0xe1, 0x21]);
  });

  it("supports keyStart frame", () => {
    const fields = new Map<string, Uint8Array>([["payload", Uint8Array.from([0xff, 0xff])]]);
    applyTransformsEncode(fields, [{ type: "xor", covers: ["payload"], key: ["0x01", "0x02"], keyStart: "frame" }], 4);
    expect([...fields.get("payload")!]).toEqual([0xfe, 0xfd]);
  });
});