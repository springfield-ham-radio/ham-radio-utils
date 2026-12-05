import { describe, expect, it } from "vitest";
import { FrameDecodeError, PlaceholderRangeError } from "../../../src/framing/errors.js";

describe("framing/errors", () => {
  it("pins FrameDecodeError name, code and message", () => {
    const error = new FrameDecodeError("Checksum mismatch on field crc");
    expect(error.name).toBe("FrameDecodeError");
    expect(error.code).toBe("FRAME_DECODE");
    expect(error.message).toBe("Checksum mismatch on field crc");
  });

  it("pins PlaceholderRangeError name, code and message", () => {
    const error = new PlaceholderRangeError("$value", "value 256 does not fit u8");
    expect(error.name).toBe("PlaceholderRangeError");
    expect(error.code).toBe("PLACEHOLDER_RANGE");
    expect(error.message).toBe("Placeholder $value: value 256 does not fit u8");
  });
});