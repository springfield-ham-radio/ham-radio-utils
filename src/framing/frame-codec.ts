import type { RadioByteToken, RadioFrameField, RadioFraming } from "@springfield/ham-radio-api";
import { FrameDecodeError } from "./errors.js";
import { parseLiteralByte } from "./byte-tokens.js";
import { applyTransformsDecode, applyTransformsEncode } from "./transforms.js";
import { checksumByteSize, computeChecksum, resolveCrcParameters, selfTestChecksum } from "./checksums.js";

export interface FrameCodec {
  encode(payload: Uint8Array): Uint8Array;
  createDecoder(): FrameDecoder;
}

export interface DecodedFrame {
  payload: Uint8Array;
  raw: Uint8Array;
}

export interface FrameDecoder {
  push(bytes: Uint8Array): { frames: DecodedFrame[]; error?: FrameDecodeError };
  reset(): void;
  takePendingBytes(): Uint8Array;
  noteSentFrame?(frame: Uint8Array): void;
}

const resolveConstBytes = (bytes: RadioByteToken[]): Uint8Array => {
  const out: number[] = [];
  for (const token of bytes) {
    const literal = parseLiteralByte(token);
    if (literal === undefined) {
      throw new FrameDecodeError(`Invalid const byte token: ${String(token)}`);
    }
    out.push(literal);
  }
  return Uint8Array.from(out);
};

const encodeLength = (value: number, size: 1 | 2 | 3 | 4, endianness: "little" | "big"): Uint8Array => {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const shift = endianness === "little" ? 8 * i : 8 * (size - 1 - i);
    out[i] = (value >> shift) & 0xff;
  }
  return out;
};

const decodeLength = (bytes: Uint8Array, size: number, endianness: "little" | "big"): number => {
  let value = 0;
  for (let i = 0; i < size; i++) {
    if (endianness === "little") {
      value |= (bytes[i] ?? 0) << (8 * i);
    } else {
      value = (value << 8) | (bytes[i] ?? 0);
    }
  }
  return value;
};

const fieldEncodedSize = (field: RadioFrameField, fields: Map<string, Uint8Array>, payloadBytes = 0): number => {
  switch (field.type) {
    case "const":
      return field.bytes.length;
    case "length":
      return field.size;
    case "payload":
      return fields.get(field.id)?.length ?? payloadBytes;
    case "checksum":
      return checksumByteSize(field.algorithm);
    default:
      return 0;
  }
};

const findPayloadField = (layout: RadioFrameField[]): Extract<RadioFrameField, { type: "payload" }> => {
  const field = layout.find((entry): entry is Extract<RadioFrameField, { type: "payload" }> => entry.type === "payload");
  if (!field) {
    throw new FrameDecodeError("Framing layout must contain exactly one payload field");
  }
  return field;
};

const orderChecksumBytes = (checksum: Uint8Array, endianness: "little" | "big" | undefined): Uint8Array => {
  if (endianness !== "big" || checksum.length <= 1) {
    return checksum;
  }

  return Uint8Array.from(checksum).reverse();
};

const trailingLayoutBytes = (layout: RadioFrameField[], afterPayloadFieldId: string): number => {
  const start = layout.findIndex((field) => field.id === afterPayloadFieldId);
  if (start < 0) {
    return 0;
  }

  let size = 0;
  for (let index = start + 1; index < layout.length; index++) {
    size += fieldEncodedSize(layout[index]!, new Map());
  }
  return size;
};

const payloadSizeFromLength = (
  lengthField: Extract<RadioFrameField, { type: "length" }>,
  layout: RadioFrameField[],
  fields: Map<string, Uint8Array>,
  payloadFieldId: string,
): number => {
  const lengthValue = decodeLength(
    fields.get(lengthField.id) ?? new Uint8Array(),
    lengthField.size,
    lengthField.endianness ?? "little",
  );
  let fixed = lengthField.adjust ?? 0;

  for (const id of lengthField.counts) {
    if (id === payloadFieldId) {
      continue;
    }

    if (id === lengthField.id) {
      fixed += lengthField.size;
      continue;
    }

    const counted = layout.find((entry) => entry.id === id);
    if (!counted) {
      continue;
    }

    fixed += fields.get(id)?.length ?? fieldEncodedSize(counted, fields);
  }

  return lengthValue - fixed;
};

const validateLayout = (layout: RadioFrameField[]): void => {
  const ids = new Set<string>();
  let payloadCount = 0;

  for (const field of layout) {
    if (ids.has(field.id)) {
      throw new FrameDecodeError(`Duplicate frame field id: ${field.id}`);
    }
    ids.add(field.id);
    if (field.type === "payload") {
      payloadCount += 1;
    }
    if (field.type === "checksum") {
      selfTestChecksum(field.algorithm);
      const params = resolveCrcParameters(field.algorithm);
      if (params && params.width % 8 !== 0) {
        throw new FrameDecodeError(`CRC width must be a whole number of bytes: ${field.id}`);
      }
    }
  }

  if (payloadCount !== 1) {
    throw new FrameDecodeError("Framing layout must contain exactly one payload field");
  }

  const hasLength = layout.some((field) => field.type === "length");
  if (!hasLength) {
    const last = layout[layout.length - 1];
    if (last?.type !== "const") {
      throw new FrameDecodeError(
        "Framing layout without a length field must end in a const terminator field",
      );
    }
  }
};

const countedFieldSize = (
  id: string,
  layout: RadioFrameField[],
  fields: Map<string, Uint8Array>,
): number => {
  const bytes = fields.get(id);
  if (bytes) {
    return bytes.length;
  }

  const field = layout.find((entry) => entry.id === id);
  if (!field) {
    return 0;
  }

  return fieldEncodedSize(field, fields);
};

const computeLengthValue = (
  field: Extract<RadioFrameField, { type: "length" }>,
  layout: RadioFrameField[],
  fields: Map<string, Uint8Array>,
): number => {
  let sum = field.adjust ?? 0;
  for (const id of field.counts) {
    if (id === field.id) {
      sum += field.size;
      continue;
    }
    sum += countedFieldSize(id, layout, fields);
  }
  return sum;
};

const cleartextBytesBeforeCovers = (layout: RadioFrameField[], covers: string[], fields: Map<string, Uint8Array>): number => {
  let size = 0;
  for (const field of layout) {
    if (covers.includes(field.id)) {
      break;
    }
    size += fields.get(field.id)?.length ?? fieldEncodedSize(field, fields);
  }
  return size;
};

const assembleFrame = (layout: RadioFrameField[], fields: Map<string, Uint8Array>): Uint8Array => {
  const parts: Uint8Array[] = [];
  for (const field of layout) {
    const bytes = fields.get(field.id);
    if (!bytes) {
      throw new FrameDecodeError(`Missing encoded field: ${field.id}`);
    }
    parts.push(bytes);
  }

  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const buildCleartextFields = (layout: RadioFrameField[], payload: Uint8Array): Map<string, Uint8Array> => {
  const payloadField = findPayloadField(layout);
  const fields = new Map<string, Uint8Array>();
  fields.set(payloadField.id, new Uint8Array(payload));

  for (const field of layout) {
    if (field.type === "const") {
      fields.set(field.id, resolveConstBytes(field.bytes));
    }
  }

  for (const field of layout) {
    if (field.type === "length") {
      const value = computeLengthValue(field, layout, fields);
      fields.set(field.id, encodeLength(value, field.size, field.endianness ?? "little"));
    } else if (field.type === "checksum") {
      const covered = concatCovers(layout, fields, field.covers);
      const checksum = orderChecksumBytes(computeChecksum(covered, field.algorithm), field.endianness);
      fields.set(field.id, checksum);
    }
  }

  return fields;
};

const concatCovers = (_layout: RadioFrameField[], fields: Map<string, Uint8Array>, covers: string[]): Uint8Array => {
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

const headerBytes = (layout: RadioFrameField[]): Uint8Array | undefined => {
  const header = layout.find((field) => field.type === "const" && field.id === "header");
  if (header?.type === "const") {
    return resolveConstBytes(header.bytes);
  }

  const firstConst = layout.find((field) => field.type === "const");
  if (firstConst?.type === "const") {
    return resolveConstBytes(firstConst.bytes);
  }

  return undefined;
};

type InternalFrameDecoder = FrameDecoder & { noteSentFrame(frame: Uint8Array): void };

const createFrameDecoder = (framing: RadioFraming): InternalFrameDecoder => {
  const { layout, transforms, decode } = framing;
  const payloadField = findPayloadField(layout);
  const payloadFieldId = payloadField.id;
  const lengthField = layout.find((entry): entry is Extract<RadioFrameField, { type: "length" }> => entry.type === "length");
  const verifyChecksum = decode?.verifyChecksum !== false;
  const resync = decode?.resync ?? "header";
  const maxFrameBytes = decode?.maxFrameBytes;
  const header = headerBytes(layout);
  let buffer: Uint8Array = new Uint8Array(0);
  let lastSentFrame: Uint8Array | undefined;

  const discardEcho = decode?.discardEcho === true;
  const transformCovers = transforms?.[0]?.covers ?? [payloadFieldId];

  const tryParseFooterDelimitedPayload = (
    prefixFields: Map<string, Uint8Array>,
    payloadOffset: number,
  ): { frame?: DecodedFrame; error?: FrameDecodeError; consumed: number; fields?: Map<string, Uint8Array>; frameLen?: number } => {
    const suffixSize = trailingLayoutBytes(layout, payloadFieldId);
    const maxPayloadByBuffer = buffer.length - payloadOffset - suffixSize;
    if (maxPayloadByBuffer < 0) {
      return { consumed: 0 };
    }

    let footerMatched = false;

    for (let payloadLen = 0; payloadLen <= maxPayloadByBuffer; payloadLen++) {
      const frameLen = payloadOffset + payloadLen + suffixSize;
      if (maxFrameBytes !== undefined && frameLen > maxFrameBytes) {
        return {
          consumed: 0,
          error: new FrameDecodeError(`Frame exceeds maxFrameBytes (${maxFrameBytes})`),
        };
      }

      const fields = new Map(prefixFields);
      fields.set(payloadFieldId, new Uint8Array(buffer.subarray(payloadOffset, payloadOffset + payloadLen)));
      let offset = payloadOffset + payloadLen;
      const payloadIndex = layout.findIndex((entry) => entry.type === "payload");
      let trailOk = true;

      for (let index = payloadIndex + 1; index < layout.length; index++) {
        const trailField = layout[index]!;
        if (trailField.type === "const") {
          const expected = resolveConstBytes(trailField.bytes);
          if (offset + expected.length > buffer.length) {
            trailOk = false;
            break;
          }
          const actual = buffer.subarray(offset, offset + expected.length);
          if (!bytesEqual(actual, expected)) {
            trailOk = false;
            break;
          }
          fields.set(trailField.id, new Uint8Array(actual));
          offset += expected.length;
        } else if (trailField.type === "checksum") {
          const size = checksumByteSize(trailField.algorithm);
          if (offset + size > buffer.length) {
            trailOk = false;
            break;
          }
          fields.set(trailField.id, new Uint8Array(buffer.subarray(offset, offset + size)));
          offset += size;
        }
      }

      if (!trailOk || offset !== frameLen) {
        continue;
      }

      footerMatched = true;
      const raw = buffer.subarray(0, frameLen);
      const frameCleartextOffset = cleartextBytesBeforeCovers(layout, transformCovers, fields);
      applyTransformsDecode(fields, transforms, frameCleartextOffset);

      if (verifyChecksum) {
        let checksumOk = true;
        for (const field of layout) {
          if (field.type !== "checksum") {
            continue;
          }

          const expected = orderChecksumBytes(
            computeChecksum(concatCovers(layout, fields, field.covers), field.algorithm),
            field.endianness,
          );
          const actual = fields.get(field.id);
          if (!actual || !bytesEqual(actual, expected)) {
            checksumOk = false;
            break;
          }
        }

        if (!checksumOk) {
          continue;
        }
      }

      const payload = fields.get(payloadFieldId);
      if (!payload) {
        continue;
      }

      if (discardEcho && lastSentFrame && bytesEqual(raw, lastSentFrame)) {
        return { consumed: frameLen, frame: undefined, fields, frameLen };
      }

      return {
        consumed: frameLen,
        frame: { payload: new Uint8Array(payload), raw: new Uint8Array(raw) },
        fields,
        frameLen,
      };
    }

    if (maxFrameBytes !== undefined && buffer.length > maxFrameBytes) {
      return {
        consumed: 0,
        error: new FrameDecodeError(`Frame exceeds maxFrameBytes (${maxFrameBytes})`),
      };
    }

    if (footerMatched && verifyChecksum) {
      return { consumed: 0, error: new FrameDecodeError("Checksum mismatch") };
    }

    return { consumed: 0 };
  };

  const tryParseFrame = (): { frame?: DecodedFrame; error?: FrameDecodeError; consumed: number } => {
    if (buffer.length === 0) {
      return { consumed: 0 };
    }

    if (header && resync === "header") {
      const index = findSubarray(buffer, header);
      if (index < 0) {
        if (buffer.length > header.length) {
          buffer = buffer.subarray(buffer.length - header.length + 1);
        }
        return { consumed: 0 };
      }
      if (index > 0) {
        buffer = buffer.subarray(index);
      }
    }

    const fields = new Map<string, Uint8Array>();
    let offset = 0;

    for (const field of layout) {
      if (field.type === "const") {
        const expected = resolveConstBytes(field.bytes);
        if (offset + expected.length > buffer.length) {
          return { consumed: 0 };
        }
        const actual = buffer.subarray(offset, offset + expected.length);
        if (!bytesEqual(actual, expected)) {
          if (resync === "header" && header) {
            buffer = buffer.subarray(1);
            return tryParseFrame();
          }
          return { consumed: 0, error: new FrameDecodeError(`Const field ${field.id} mismatch`) };
        }
        fields.set(field.id, new Uint8Array(actual));
        offset += expected.length;
      } else if (field.type === "length") {
        if (offset + field.size > buffer.length) {
          return { consumed: 0 };
        }
        const raw = buffer.subarray(offset, offset + field.size);
        fields.set(field.id, new Uint8Array(raw));
        offset += field.size;
      } else if (field.type === "payload") {
        if (lengthField) {
          let payloadSize = payloadSizeFromLength(lengthField, layout, fields, payloadFieldId);
          if (payloadSize < 0) {
            if (resync === "header" && header) {
              buffer = buffer.subarray(1);
              return tryParseFrame();
            }
            return { consumed: 0, error: new FrameDecodeError("Invalid payload length") };
          }

          if (maxFrameBytes !== undefined) {
            const projected = offset + payloadSize + trailingLayoutBytes(layout, payloadFieldId);
            if (projected > maxFrameBytes) {
              if (resync === "header" && header) {
                buffer = buffer.subarray(1);
                return tryParseFrame();
              }
              return { consumed: 0, error: new FrameDecodeError(`Frame exceeds maxFrameBytes (${maxFrameBytes})`) };
            }
          }

          if (offset + payloadSize > buffer.length) {
            return { consumed: 0 };
          }
          fields.set(field.id, new Uint8Array(buffer.subarray(offset, offset + payloadSize)));
          offset += payloadSize;
        } else {
          const footerResult = tryParseFooterDelimitedPayload(fields, offset);
          if (footerResult.error) {
            return footerResult;
          }
          if (footerResult.frame === undefined && footerResult.consumed === 0) {
            return { consumed: 0 };
          }
          if (footerResult.consumed > 0) {
            buffer = buffer.subarray(footerResult.consumed);
            return footerResult.frame
              ? { consumed: footerResult.consumed, frame: footerResult.frame }
              : { consumed: footerResult.consumed };
          }
          return { consumed: 0 };
        }
      } else if (field.type === "checksum") {
        const size = checksumByteSize(field.algorithm);
        if (offset + size > buffer.length) {
          return { consumed: 0 };
        }
        fields.set(field.id, new Uint8Array(buffer.subarray(offset, offset + size)));
        offset += size;
      }
    }

    const raw = buffer.subarray(0, offset);
    if (maxFrameBytes !== undefined && raw.length > maxFrameBytes) {
      if (resync === "header" && header) {
        buffer = buffer.subarray(1);
        return tryParseFrame();
      }
      return { consumed: 0, error: new FrameDecodeError(`Frame exceeds maxFrameBytes (${maxFrameBytes})`) };
    }

    const frameOffset = cleartextBytesBeforeCovers(layout, transformCovers, fields);
    applyTransformsDecode(fields, transforms, frameOffset);

    for (const field of layout) {
      if (field.type !== "checksum") {
        continue;
      }

      const expected = orderChecksumBytes(
        computeChecksum(concatCovers(layout, fields, field.covers), field.algorithm),
        field.endianness,
      );
      const actual = fields.get(field.id);
      if (!actual || !bytesEqual(actual, expected)) {
        if (!verifyChecksum) {
          break;
        }
        buffer = buffer.subarray(1);
        return { consumed: 0, error: new FrameDecodeError(`Checksum mismatch on field ${field.id}`) };
      }
    }

    const payload = fields.get(payloadFieldId);
    if (!payload) {
      return { consumed: 0, error: new FrameDecodeError("Decoded frame has no payload") };
    }

    if (discardEcho && lastSentFrame && bytesEqual(raw, lastSentFrame)) {
      buffer = buffer.subarray(offset);
      return { consumed: offset, frame: undefined };
    }

    buffer = buffer.subarray(offset);
    return { consumed: offset, frame: { payload: new Uint8Array(payload), raw: new Uint8Array(raw) } };
  };

  return {
    reset: () => {
      buffer = new Uint8Array(0);
    },
    takePendingBytes: () => {
      const pending = buffer;
      buffer = new Uint8Array(0);
      return new Uint8Array(pending);
    },
    push: (bytes: Uint8Array): { frames: DecodedFrame[]; error?: FrameDecodeError } => {
      buffer = append(buffer, new Uint8Array(bytes));
      const frames: DecodedFrame[] = [];

      while (buffer.length > 0) {
        const result = tryParseFrame();
        if (result.error) {
          return { frames, error: result.error };
        }
        if (!result.frame && result.consumed === 0) {
          break;
        }
        if (result.frame) {
          frames.push(result.frame);
          break;
        }
      }

      return { frames };
    },
    noteSentFrame: (frame: Uint8Array) => {
      lastSentFrame = new Uint8Array(frame);
    },
  };
};

const findSubarray = (haystack: Uint8Array, needle: Uint8Array): number => {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        continue outer;
      }
    }
    return i;
  }
  return -1;
};

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((byte, index) => byte === right[index]);

const append = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  if (left.length === 0) {
    return new Uint8Array(right);
  }
  const out = new Uint8Array(left.length + right.length);
  out.set(left);
  out.set(right, left.length);
  return out;
};

export const createFrameCodec = (framing: RadioFraming): FrameCodec => {
  validateLayout(framing.layout);

  return {
    encode: (payload: Uint8Array): Uint8Array => {
      const fields = buildCleartextFields(framing.layout, payload);
      const payloadFieldId = findPayloadField(framing.layout).id;
      const covers = framing.transforms?.[0]?.covers ?? [payloadFieldId];
      const frameOffset = cleartextBytesBeforeCovers(framing.layout, covers, fields);
      applyTransformsEncode(fields, framing.transforms, frameOffset);

      const frame = assembleFrame(framing.layout, fields);
      if (framing.decode?.maxFrameBytes !== undefined && frame.length > framing.decode.maxFrameBytes) {
        throw new FrameDecodeError(`Encoded frame exceeds maxFrameBytes (${framing.decode.maxFrameBytes})`);
      }
      return frame;
    },
    createDecoder: () => createFrameDecoder(framing),
  };
};
