import { describe, expect, it } from "vitest";
import { computeChecksum, crcRocksoft, resolveCrcParameters, selfTestAllPresets, selfTestChecksum } from "../../../src/framing/checksums.js";

const catalogue = new TextEncoder().encode("123456789");

describe("framing/checksums", () => {
  it("matches catalogue check values for presets", () => {
    selfTestAllPresets();

    expect(crcRocksoft(catalogue, resolveCrcParameters("crc16-xmodem")!)).toBe(0x31c3);
    expect(crcRocksoft(catalogue, resolveCrcParameters("crc16-ibm-3740")!)).toBe(0x29b1);
    expect(crcRocksoft(catalogue, resolveCrcParameters("crc16-kermit")!)).toBe(0x2189);
    expect(crcRocksoft(catalogue, resolveCrcParameters("crc16-modbus")!)).toBe(0x4b37);
    expect(crcRocksoft(catalogue, resolveCrcParameters("crc16-arc")!)).toBe(0xbb3d);
    expect(crcRocksoft(catalogue, resolveCrcParameters("crc8-smbus")!)).toBe(0xf4);
    expect(computeChecksum(catalogue, "sum8")[0]).toBe(0xdd);
    expect(computeChecksum(catalogue, { sum8: { complement: "ones" } })[0]).toBe(0x22);
    expect(computeChecksum(catalogue, { sum8: { complement: "twos" } })[0]).toBe(0x23);
    expect(computeChecksum(catalogue, "xor8")[0]).toBe(0x31);
  });

  it("handles empty input", () => {
    expect(computeChecksum(new Uint8Array(0), "sum8")[0]).toBe(0);
  });

  it("self-tests custom crc parameters", () => {
    selfTestChecksum({ crc: resolveCrcParameters("crc16-xmodem")! });
  });

  it("rejects failing custom crc check values", () => {
    expect(() =>
      selfTestChecksum({
        crc: {
          width: 16,
          poly: "0x1021",
          init: "0x0000",
          refIn: false,
          refOut: false,
          xorOut: "0x0000",
          check: "0x0001",
        },
      }),
    ).toThrow(/self-test failed/);
  });
});