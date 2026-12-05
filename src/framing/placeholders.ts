import type { RadioIntegerType } from "@springfield/ham-radio-api";
import { PlaceholderRangeError } from "./errors.js";

export type ParsedPlaceholder =
  | { kind: "literal"; name: "$data" | "$session" }
  | {
      kind: "integer";
      name: "address" | "block" | "chunkSize" | "length";
      type?: RadioIntegerType;
      offset: number;
    }
  | { kind: "var"; name: string; type?: RadioIntegerType };

const PLACEHOLDER =
  /^\$(address|block|chunkSize|length|data|session|var\.([A-Za-z0-9_]+))(?::(u8|u16le|u16be|u24le|u24be|u32le|u32be))?([+-]\d+)?$/;

const INTEGER_WIDTH: Record<RadioIntegerType, number> = {
  u8: 1,
  u16le: 2,
  u16be: 2,
  u24le: 3,
  u24be: 3,
  u32le: 4,
  u32be: 4,
};

export const integerTypeWidth = (type: RadioIntegerType): number => INTEGER_WIDTH[type];

export const parsePlaceholderToken = (token: string): ParsedPlaceholder | undefined => {
  if (token === "$data" || token === "$session") {
    return { kind: "literal", name: token };
  }

  const match = PLACEHOLDER.exec(token);
  if (!match) {
    return undefined;
  }

  const [, rawName, varName, type, offsetText] = match;
  const offset = offsetText ? Number.parseInt(offsetText, 10) : 0;

  if (rawName === "data" || rawName === "session") {
    return { kind: "literal", name: `$${rawName}` };
  }

  if (rawName?.startsWith("var.")) {
    return { kind: "var", name: varName ?? "", type: type as RadioIntegerType | undefined };
  }

  return {
    kind: "integer",
    name: rawName as "address" | "block" | "chunkSize" | "length",
    type: type as RadioIntegerType | undefined,
    offset,
  };
};

export const encodeInteger = (value: number, type: RadioIntegerType): number[] => {
  const width = integerTypeWidth(type);
  const max = width === 4 ? 0xffffffff : width === 3 ? 0xffffff : width === 2 ? 0xffff : 0xff;
  const min = type.startsWith("u") ? 0 : -max - 1;

  if (value < min || value > max) {
    throw new PlaceholderRangeError(`$value`, `value ${value} does not fit ${type}`);
  }

  const unsigned = value >>> 0;
  const bytes: number[] = [];
  const little = type.endsWith("le") || type === "u8";

  if (little) {
    for (let i = 0; i < width; i++) {
      bytes.push((unsigned >> (8 * i)) & 0xff);
    }
  } else {
    for (let i = width - 1; i >= 0; i--) {
      bytes.push((unsigned >> (8 * i)) & 0xff);
    }
  }

  return bytes;
};

export const decodeInteger = (data: Uint8Array, offset: number, type: RadioIntegerType): number => {
  const width = integerTypeWidth(type);
  if (offset + width > data.length) {
    throw new Error(`Cannot decode ${type} at offset ${offset}: not enough bytes`);
  }

  const little = type.endsWith("le") || type === "u8";
  let value = 0;

  if (little) {
    for (let i = 0; i < width; i++) {
      value |= (data[offset + i] ?? 0) << (8 * i);
    }
  } else {
    for (let i = 0; i < width; i++) {
      value = (value << 8) | (data[offset + i] ?? 0);
    }
  }

  return value;
};