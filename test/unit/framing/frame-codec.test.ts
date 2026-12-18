import { describe, expect, it } from "vitest";
import type { RadioFraming } from "@springfield/ham-radio-api";
import { createFrameCodec } from "../../../src/framing/frame-codec.js";

const quanshengFraming: RadioFraming = {
  layout: [
    { id: "header", type: "const", bytes: ["0xAB", "0xCD"] },
    { id: "len", type: "length", size: 2, endianness: "little", counts: ["payload"] },
    { id: "payload", type: "payload" },
    { id: "crc", type: "checksum", algorithm: "crc16-xmodem", endianness: "little", covers: ["payload"] },
    { id: "footer", type: "const", bytes: ["0xDC", "0xBA"] },
  ],
  transforms: [
    {
      type: "xor",
      covers: ["payload", "crc"],
      key: [
        "0x16",
        "0x6C",
        "0x14",
        "0xE6",
        "0x2E",
        "0x91",
        "0x0D",
        "0x40",
        "0x21",
        "0x35",
        "0xD5",
        "0x40",
        "0x13",
        "0x03",
        "0xE9",
        "0x80",
      ],
    },
  ],
  decode: { verifyChecksum: false, resync: "header", maxFrameBytes: 256 },
};

const hex = (string: string): number[] => string.trim().split(/\s+/).map((part) => Number.parseInt(part, 16));

describe("framing/frame-codec", () => {
  const codec = createFrameCodec(quanshengFraming);

  it("encodes doc vectors", () => {
    expect([...codec.encode(Uint8Array.from(hex("14 05 04 00 6a 39 57 64")))]).toEqual(hex("AB CD 08 00 02 69 10 E6 44 A8 5A 24 B9 A9 DC BA"));
    expect([...codec.encode(Uint8Array.from(hex("DD 05 00 00")))]).toEqual(hex("AB CD 04 00 CB 69 14 E6 5B EB DC BA"));
    expect([...codec.encode(Uint8Array.from(hex("1B 05 08 00 70 0E 60 00 6A 39 57 64")))]).toEqual(
      hex("AB CD 0C 00 0D 69 1C E6 5E 9F 6D 40 4B 0C 82 24 EA E5 DC BA"),
    );
    expect([...codec.encode(Uint8Array.from(hex("1B 05 08 00 00 00 10 00 6A 39 57 64")))]).toEqual(
      hex("AB CD 0C 00 0D 69 1C E6 2E 91 1D 40 4B 0C 82 24 F2 22 DC BA"),
    );
    expect([
      ...codec.encode(
        Uint8Array.from(
          hex("1D 05 18 00 00 00 10 00 6A 39 57 64 60 92 DF 00 00 00 00 00 00 00 00 00 08 00 00 00"),
        ),
      ),
    ]).toEqual(hex("AB CD 1C 00 0B 69 0C E6 2E 91 1D 40 4B 0C 82 24 73 91 36 80 16 6C 14 E6 2E 91 0D 40 29 35 D5 40 17 25 DC BA"));
  });

  it("decodes the worked reply with verifyChecksum disabled", () => {
    const decoder = codec.createDecoder();
    const wire = Uint8Array.from(
      hex(
        "AB CD 18 00 0A 69 00 E6 2E 91 1D 40 41 A7 0A 40 13 03 E9 80 16 6C 14 E6 26 91 0D 40 DE CA DC BA",
      ),
    );
    const { frames, error } = decoder.push(wire);
    expect(error).toBeUndefined();
    expect(frames).toHaveLength(1);
    expect([...frames[0]!.payload]).toEqual(
      hex("1C 05 14 00 00 00 10 00 60 92 DF 00 00 00 00 00 00 00 00 00 08 00 00 00"),
    );
  });

  it("rejects replies when verifyChecksum is enabled", () => {
    const strict = createFrameCodec({ ...quanshengFraming, decode: { verifyChecksum: true, resync: "header" } });
    const decoder = strict.createDecoder();
    const wire = Uint8Array.from(
      hex(
        "AB CD 18 00 0A 69 00 E6 2E 91 1D 40 41 A7 0A 40 13 03 E9 80 16 6C 14 E6 26 91 0D 40 DE CA DC BA",
      ),
    );
    const { error } = decoder.push(wire);
    expect(error).toBeDefined();
  });

  it("streams bytes and keeps leftover residue", () => {
    const decoder = codec.createDecoder();
    const wire = Uint8Array.from(hex("AB CD 08 00 02 69 10 E6 44 A8 5A 24 B9 A9 DC BA FF 00"));
    const first = decoder.push(wire.subarray(0, 1));
    expect(first.frames).toHaveLength(0);
    const second = decoder.push(wire.subarray(1));
    expect(second.frames).toHaveLength(1);
    expect([...decoder.takePendingBytes()]).toEqual(hex("FF 00"));
  });

  it("resyncs after a bad footer and decodes the following frame", () => {
    const decoder = codec.createDecoder();
    const good = Uint8Array.from(hex("AB CD 08 00 02 69 10 E6 44 A8 5A 24 B9 A9 DC BA"));
    const bad = Uint8Array.from(good);
    bad[bad.length - 1] = 0x00;
    const pushed = decoder.push(Uint8Array.from([...bad, ...good]));
    expect(pushed.error).toBeUndefined();
    expect(pushed.frames).toHaveLength(1);
  });

  it("supports alternate payload field ids and length counts on encode/decode", () => {
    const custom: RadioFraming = {
      layout: [
        { id: "header", type: "const", bytes: ["0xAA"] },
        { id: "len", type: "length", size: 1, counts: ["len", "body", "tail"] },
        { id: "body", type: "payload" },
        { id: "tail", type: "const", bytes: ["0x55"] },
      ],
      decode: { verifyChecksum: false },
    };
    const customCodec = createFrameCodec(custom);
    const wire = customCodec.encode(Uint8Array.from([0x01, 0x02, 0x03]));
    const decoded = customCodec.createDecoder().push(wire);
    expect(decoded.error).toBeUndefined();
    expect([...decoded.frames[0]!.payload]).toEqual([1, 2, 3]);
  });

  it("rejects layouts without a length field or footer terminator", () => {
    expect(() =>
      createFrameCodec({
        layout: [
          { id: "header", type: "const", bytes: ["0x57"] },
          { id: "payload", type: "payload" },
          { id: "sum", type: "checksum", algorithm: "sum8", covers: ["payload"] },
        ],
      } as RadioFraming),
    ).toThrow(/const terminator/);
  });

  it("returns only one frame per push so a second frame stays buffered", () => {
    const decoder = codec.createDecoder();
    const payload1 = hex("14 05 04 00 6a 39 57 64");
    const payload2 = hex("dd 05 00 00");
    const wire = Uint8Array.from([...codec.encode(Uint8Array.from(payload1)), ...codec.encode(Uint8Array.from(payload2))]);
    const first = decoder.push(wire);
    expect(first.frames).toHaveLength(1);
    expect([...first.frames[0]!.payload]).toEqual(payload1);
    const second = decoder.push(new Uint8Array(0));
    expect(second.frames).toHaveLength(1);
    expect([...second.frames[0]!.payload]).toEqual(payload2);
  });

  it("rejects oversized declared lengths before waiting for the full frame", () => {
    const strict = createFrameCodec({ ...quanshengFraming, decode: { verifyChecksum: false, resync: "header", maxFrameBytes: 32 } });
    const decoder = strict.createDecoder();
    const validPayload = Uint8Array.from(hex("15 05 00 00 41"));
    const validFrame = strict.encode(validPayload);

    const oversized = decoder.push(Uint8Array.from(hex("AB CD FF 7F")));
    expect(oversized.frames).toHaveLength(0);
    expect(oversized.error).toBeUndefined();

    const recovered = decoder.push(validFrame);
    expect(recovered.error).toBeUndefined();
    expect(recovered.frames).toHaveLength(1);
    expect([...recovered.frames[0]!.payload]).toEqual([...validPayload]);
  });

  it("discards an echoed wire frame when discardEcho is enabled", () => {
    const echoCodec = createFrameCodec({ ...quanshengFraming, decode: { verifyChecksum: false, discardEcho: true, resync: "header" } });
    const decoder = echoCodec.createDecoder() as ReturnType<typeof echoCodec.createDecoder> & { noteSentFrame: (f: Uint8Array) => void };
    const echoPayload = Uint8Array.from(hex("14 05 04 00 6a 39 57 64"));
    const echoWire = echoCodec.encode(echoPayload);
    const replyPayload = Uint8Array.from(hex("15 05 00 00 41"));
    const replyWire = echoCodec.encode(replyPayload);

    decoder.noteSentFrame(echoWire);
    const { frames } = decoder.push(echoWire);
    expect(frames).toHaveLength(0);

    const reply = decoder.push(replyWire);
    expect(reply.error).toBeUndefined();
    expect(reply.frames).toHaveLength(1);
    expect([...reply.frames[0]!.payload]).toEqual([...replyPayload]);
  });

  it("honours checksum endianness on encode", () => {
    const bigEndian: RadioFraming = {
      layout: [
        { id: "h", type: "const", bytes: ["0xAA"] },
        { id: "len", type: "length", size: 1, counts: ["payload"] },
        { id: "payload", type: "payload" },
        { id: "crc", type: "checksum", algorithm: "crc16-xmodem", endianness: "big", covers: ["payload"] },
      ],
    };
    const encoded = createFrameCodec(bigEndian).encode(new TextEncoder().encode("123456789"));
    expect([...encoded.slice(-2)]).toEqual([0x31, 0xc3]);
  });
});
