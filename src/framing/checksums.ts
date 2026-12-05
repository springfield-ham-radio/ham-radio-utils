import type { RadioChecksumAlgorithm, RadioCrcParameters } from "@springfield/ham-radio-api";
import { FrameDecodeError } from "./errors.js";

const parseHex = (value: string): number => Number.parseInt(value, 16);

const reflectBits = (value: number, width: number): number => {
  let result = 0;
  for (let i = 0; i < width; i++) {
    if ((value >> i) & 1) {
      result |= 1 << (width - 1 - i);
    }
  }
  return result >>> 0;
};

export const crcRocksoft = (data: Uint8Array, params: RadioCrcParameters): number => {
  const width = params.width;
  const mask = width === 32 ? 0xffffffff : (1 << width) - 1;
  const poly = parseHex(params.poly) & mask;
  let crc = parseHex(params.init) & mask;
  const xorOut = parseHex(params.xorOut) & mask;
  const highBit = 1 << (width - 1);

  for (let i = 0; i < data.length; i++) {
    let byte = data[i] ?? 0;
    if (params.refIn) {
      byte = reflectBits(byte, 8);
    }

    if (width === 8) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) {
        crc = crc & 0x80 ? ((crc << 1) ^ poly) & 0xff : (crc << 1) & 0xff;
      }
    } else {
      crc ^= byte << (width - 8);
      for (let bit = 0; bit < 8; bit++) {
        crc = crc & highBit ? ((crc << 1) ^ poly) & mask : (crc << 1) & mask;
      }
    }
  }

  if (params.refOut) {
    crc = reflectBits(crc, width);
  }

  return (crc ^ xorOut) & mask;
};

const PRESETS: Record<string, RadioCrcParameters> = {
  "crc16-xmodem": { width: 16, poly: "0x1021", init: "0x0000", refIn: false, refOut: false, xorOut: "0x0000", check: "0x31C3" },
  "crc16-ibm-3740": { width: 16, poly: "0x1021", init: "0xFFFF", refIn: false, refOut: false, xorOut: "0x0000", check: "0x29B1" },
  "crc16-kermit": { width: 16, poly: "0x1021", init: "0x0000", refIn: true, refOut: true, xorOut: "0x0000", check: "0x2189" },
  "crc16-modbus": { width: 16, poly: "0x8005", init: "0xFFFF", refIn: true, refOut: true, xorOut: "0x0000", check: "0x4B37" },
  "crc16-arc": { width: 16, poly: "0x8005", init: "0x0000", refIn: true, refOut: true, xorOut: "0x0000", check: "0xBB3D" },
  "crc8-smbus": { width: 8, poly: "0x07", init: "0x00", refIn: false, refOut: false, xorOut: "0x00", check: "0xF4" },
};

const CATALOGUE_TEST = new TextEncoder().encode("123456789");

export const resolveCrcParameters = (algorithm: RadioChecksumAlgorithm): RadioCrcParameters | undefined => {
  if (typeof algorithm === "string") {
    return PRESETS[algorithm];
  }

  if ("crc" in algorithm) {
    return algorithm.crc;
  }

  return undefined;
};

export const checksumByteSize = (algorithm: RadioChecksumAlgorithm): number => {
  if (typeof algorithm === "string") {
    if (algorithm === "sum8" || algorithm === "xor8") {
      return 1;
    }

    const preset = PRESETS[algorithm];
    return preset ? preset.width / 8 : 0;
  }

  if ("sum8" in algorithm) {
    return 1;
  }

  if ("crc" in algorithm) {
    return algorithm.crc.width / 8;
  }

  return 0;
};

export const computeChecksum = (data: Uint8Array, algorithm: RadioChecksumAlgorithm): Uint8Array => {
  if (typeof algorithm === "string" && algorithm === "sum8") {
    let sum = 0;
    for (const byte of data) {
      sum = (sum + byte) & 0xff;
    }
    return new Uint8Array([sum]);
  }

  if (typeof algorithm === "object" && "sum8" in algorithm) {
    let sum = 0;
    for (const byte of data) {
      sum = (sum + byte) & 0xff;
    }
  const complement = algorithm.sum8.complement;
    if (complement === "ones") {
      sum = (~sum) & 0xff;
    } else if (complement === "twos") {
      sum = ((~sum) + 1) & 0xff;
    }
    return new Uint8Array([sum]);
  }

  if (typeof algorithm === "string" && algorithm === "xor8") {
    let value = 0;
    for (const byte of data) {
      value ^= byte;
    }
    return new Uint8Array([value]);
  }

  const params = resolveCrcParameters(algorithm);
  if (!params) {
    throw new FrameDecodeError(`Unknown checksum algorithm: ${JSON.stringify(algorithm)}`);
  }

  const crc = crcRocksoft(data, params);
  const size = params.width / 8;
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    out[i] = (crc >> (8 * i)) & 0xff;
  }
  return out;
};

export const selfTestChecksum = (algorithm: RadioChecksumAlgorithm): void => {
  const params = resolveCrcParameters(algorithm);
  if (params?.check === undefined) {
    return;
  }

  const expected = parseHex(params.check);
  const actual = crcRocksoft(CATALOGUE_TEST, params);
  if (actual !== expected) {
    throw new FrameDecodeError(
      `Checksum self-test failed for algorithm (expected ${params.check}, got 0x${actual.toString(16)})`,
    );
  }
};

export const selfTestAllPresets = (): void => {
  for (const name of Object.keys(PRESETS)) {
    selfTestChecksum(name as RadioChecksumAlgorithm);
  }

  const expected: Record<string, number> = {
    "crc16-xmodem": 0x31c3,
    "crc16-ibm-3740": 0x29b1,
    "crc16-kermit": 0x2189,
    "crc16-modbus": 0x4b37,
    "crc16-arc": 0xbb3d,
    "crc8-smbus": 0xf4,
  };

  for (const [name, check] of Object.entries(expected)) {
    const params = PRESETS[name]!;
    const actual = crcRocksoft(CATALOGUE_TEST, params);
    if (actual !== check) {
      throw new FrameDecodeError(`Preset ${name} catalogue check failed`);
    }
  }

  const sum8 = computeChecksum(CATALOGUE_TEST, "sum8")[0]!;
  if (sum8 !== 0xdd) {
    throw new FrameDecodeError("sum8 catalogue check failed");
  }

  const xor8 = computeChecksum(CATALOGUE_TEST, "xor8")[0]!;
  if (xor8 !== 0x31) {
    throw new FrameDecodeError("xor8 catalogue check failed");
  }
};