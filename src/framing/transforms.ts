import type { RadioByteToken, RadioFrameTransform, RadioFrameTransformXor } from "@springfield/ham-radio-api";
import { parseLiteralByte } from "./byte-tokens.js";

const resolveKeyBytes = (key: RadioByteToken[]): number[] =>
  key.map((token) => {
    const literal = parseLiteralByte(token);
    if (literal === undefined) {
      throw new Error(`Invalid XOR key byte: ${String(token)}`);
    }
    return literal;
  });

const concatFieldBytes = (fields: Map<string, Uint8Array>, covers: string[]): Uint8Array => {
  const total = covers.reduce((sum, id) => sum + (fields.get(id)?.length ?? 0), 0);
  const out = new Uint8Array(total);
  let offset = 0;

  for (const id of covers) {
    const bytes = fields.get(id);
    if (!bytes) {
      continue;
    }

    out.set(bytes, offset);
    offset += bytes.length;
  }

  return out;
};

const applyXorToSpan = (target: Uint8Array, key: number[], keyStart: "span" | "frame", frameOffset: number): void => {
  for (let i = 0; i < target.length; i++) {
    const keyIndex = keyStart === "frame" ? (frameOffset + i) % key.length : i % key.length;
    target[i] = (target[i] ?? 0) ^ (key[keyIndex] ?? 0);
  }
};

const splitSpanBack = (span: Uint8Array, fields: Map<string, Uint8Array>, covers: string[]): void => {
  let offset = 0;
  for (const id of covers) {
    const existing = fields.get(id);
    if (!existing) {
      continue;
    }

    fields.set(id, span.slice(offset, offset + existing.length));
    offset += existing.length;
  }
};

export const applyTransformsEncode = (
  fields: Map<string, Uint8Array>,
  transforms: RadioFrameTransform[] | undefined,
  framePlainBytesBeforePayload: number,
): void => {
  if (!transforms?.length) {
    return;
  }

  for (const transform of transforms) {
    if (transform.type !== "xor") {
      continue;
    }

    applyXorTransform(fields, transform, framePlainBytesBeforePayload, true);
  }
};

export const applyTransformsDecode = (
  fields: Map<string, Uint8Array>,
  transforms: RadioFrameTransform[] | undefined,
  framePlainBytesBeforePayload: number,
): void => {
  if (!transforms?.length) {
    return;
  }

  for (let i = transforms.length - 1; i >= 0; i--) {
    const transform = transforms[i];
    if (transform?.type !== "xor") {
      continue;
    }

    applyXorTransform(fields, transform, framePlainBytesBeforePayload, false);
  }
};

const applyXorTransform = (
  fields: Map<string, Uint8Array>,
  transform: RadioFrameTransformXor,
  frameOffsetBeforeCovered: number,
  encode: boolean,
): void => {
  const span = concatFieldBytes(fields, transform.covers);
  const key = resolveKeyBytes(transform.key);
  const keyStart = transform.keyStart ?? "span";

  if (keyStart === "frame") {
    applyXorToSpan(span, key, "frame", frameOffsetBeforeCovered);
  } else {
    applyXorToSpan(span, key, "span", 0);
  }

  splitSpanBack(span, fields, transform.covers);

  if (!encode) {
    // XOR is symmetric; same operation for decode when using splitSpanBack above
  }
};