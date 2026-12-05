import type { RadioByteToken } from "@springfield/ham-radio-api";

const HEX_BYTE = /^0x[0-9a-fA-F]{1,2}$/i;

export const numberToBytes = (value: number, size: number, endianness: "big" | "little"): number[] => {
  const bytes: number[] = [];
  if (endianness === "big") {
    for (let i = size - 1; i >= 0; i--) {
      bytes.push((value >> (i * 8)) & 0xff);
    }
  } else {
    for (let i = 0; i < size; i++) {
      bytes.push((value >> (i * 8)) & 0xff);
    }
  }
  return bytes;
};

export const parseLiteralByte = (token: RadioByteToken): number | undefined => {
  if (typeof token === "number") {
    if (token < 0 || token > 255) {
      throw new Error(`Byte out of range: ${token}`);
    }
    return token;
  }

  if (HEX_BYTE.test(token)) {
    return Number.parseInt(token, 16);
  }

  if (token.length === 1 && !token.startsWith("$")) {
    return token.charCodeAt(0);
  }

  return undefined;
};