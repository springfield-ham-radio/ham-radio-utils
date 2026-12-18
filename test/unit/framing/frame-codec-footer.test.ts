import { describe, expect, it } from "vitest";
import type { RadioFraming } from "@springfield/ham-radio-api";
import { createFrameCodec } from "../../../src/framing/frame-codec.js";

const civFraming: RadioFraming = {
  layout: [
    { id: "header", type: "const", bytes: ["0xFE", "0xFE"] },
    { id: "payload", type: "payload" },
    { id: "cs", type: "checksum", algorithm: "sum8", covers: ["payload"] },
    { id: "footer", type: "const", bytes: ["0xFD"] },
  ],
  decode: { resync: "header", maxFrameBytes: 64, verifyChecksum: true },
};

const sum8 = (bytes: number[]): number => bytes.reduce((sum, byte) => (sum + byte) & 0xff, 0);

describe("framing/frame-codec footer-delimited", () => {
  const codec = createFrameCodec(civFraming);

  it("round-trips a CI-V style header/payload/checksum/footer frame", () => {
    const payload = Uint8Array.from([0x01, 0x02, 0x03]);
    const wire = codec.encode(payload);
    expect([...wire]).toEqual([0xfe, 0xfe, 0x01, 0x02, 0x03, sum8([0x01, 0x02, 0x03]), 0xfd]);

    const decoded = codec.createDecoder().push(wire);
    expect(decoded.error).toBeUndefined();
    expect(decoded.frames).toHaveLength(1);
    expect([...decoded.frames[0]!.payload]).toEqual([...payload]);
  });

  it("decodes when bytes arrive one at a time", () => {
    const payload = Uint8Array.from([0x10, 0x20]);
    const wire = codec.encode(payload);
    const decoder = codec.createDecoder();
    for (let index = 0; index < wire.length; index++) {
      const part = wire.subarray(index, index + 1);
      const { frames, error } = decoder.push(part);
      if (index < wire.length - 1) {
        expect(frames).toHaveLength(0);
        expect(error).toBeUndefined();
      } else {
        expect(error).toBeUndefined();
        expect(frames).toHaveLength(1);
        expect([...frames[0]!.payload]).toEqual([...payload]);
      }
    }
  });

  it("resyncs to the header by default and honours resync none", () => {
    const payload = Uint8Array.from([0xaa]);
    const wire = codec.encode(payload);
    const garbage = Uint8Array.from([0x00, 0x11, ...wire]);

    const resyncDecoder = codec.createDecoder();
    const resynced = resyncDecoder.push(garbage);
    expect(resynced.error).toBeUndefined();
    expect(resynced.frames).toHaveLength(1);

    const noResyncCodec = createFrameCodec({ ...civFraming, decode: { resync: "none", verifyChecksum: true } });
    const noResync = noResyncCodec.createDecoder().push(garbage);
    expect(noResync.frames).toHaveLength(0);
    expect(noResync.error).toBeDefined();
  });

  it("discards echoed frames when discardEcho is enabled", () => {
    const echoCodec = createFrameCodec({ ...civFraming, decode: { ...civFraming.decode, discardEcho: true } });
    const decoder = echoCodec.createDecoder() as ReturnType<typeof echoCodec.createDecoder> & {
      noteSentFrame: (frame: Uint8Array) => void;
    };
    const sent = echoCodec.encode(Uint8Array.from([0x01]));
    decoder.noteSentFrame(sent);
    expect(decoder.push(sent).frames).toHaveLength(0);

    const reply = echoCodec.encode(Uint8Array.from([0x02]));
    const decoded = decoder.push(reply);
    expect(decoded.frames).toHaveLength(1);
    expect([...decoded.frames[0]!.payload]).toEqual([0x02]);
  });

  it("fails immediately when maxFrameBytes would be exceeded", () => {
    const strict = createFrameCodec({ ...civFraming, decode: { verifyChecksum: true, resync: "header", maxFrameBytes: 6 } });
    const decoder = strict.createDecoder();
    const oversized = Uint8Array.from([0xfe, 0xfe, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);
    const { error } = decoder.push(oversized);
    expect(error).toBeDefined();
    expect(error?.message).toMatch(/maxFrameBytes/);
  });

  it("reports checksum mismatch and can skip verification", () => {
    const wire = codec.encode(Uint8Array.from([0x05]));
    const bad = Uint8Array.from(wire);
    bad[bad.length - 2] = 0x00;

    const strict = codec.createDecoder().push(bad);
    expect(strict.frames).toHaveLength(0);
    expect(strict.error).toBeDefined();

    const laxCodec = createFrameCodec({ ...civFraming, decode: { verifyChecksum: false, resync: "header" } });
    const lax = laxCodec.createDecoder().push(bad);
    expect(lax.error).toBeUndefined();
    expect(lax.frames).toHaveLength(1);
  });
});
