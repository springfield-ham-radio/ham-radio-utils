import { describe, expect, it } from 'vitest';
import type { RadioMemoryConfig, RadioMemoryMap } from '@springfield/ham-radio-api';
import {
  decodeMemoryMap,
  encodeMemoryMap,
  parseSeekAddress,
  radioAddressToBufferOffset,
} from '../../src/memory/memory-map-codec.js';

const uv5rMemoryConfig: RadioMemoryConfig = {
  chunkSize: 64,
  addressSize: 2,
  addressEndianness: 'big',
  segments: {
    channels: { startAddress: 0, endAddress: 6143 },
    settings: { startAddress: 7872, endAddress: 8191 },
  },
};

describe('parseSeekAddress', () => {
  it('parses hex strings and numbers', () => {
    expect(parseSeekAddress('0x0E20')).toBe(0x0e20);
    expect(parseSeekAddress(0x0e20)).toBe(0x0e20);
    expect(parseSeekAddress('3616')).toBe(3616);
  });
});

describe('radioAddressToBufferOffset', () => {
  it('maps main-block addresses 1:1 in a packed buffer', () => {
    const packedSize = 6144 + 320;
    expect(radioAddressToBufferOffset(0x0e20, uv5rMemoryConfig, packedSize)).toBe(0x0e20);
  });

  it('maps aux addresses into the packed tail', () => {
    const packedSize = 6144 + 320;
    // radio 0x1EE0 → segment settings starts 0x1EC0 → packed offset 6144 + 0x20
    expect(radioAddressToBufferOffset(0x1ee0, uv5rMemoryConfig, packedSize)).toBe(6144 + 0x20);
  });

  it('uses absolute addressing for a sparse full-size image', () => {
    expect(radioAddressToBufferOffset(0x1ee0, uv5rMemoryConfig, 8192)).toBe(0x1ee0);
  });
});

describe('decodeMemoryMap / encodeMemoryMap', () => {
  const basicMap: RadioMemoryMap = {
    structs: [
      {
        id: 'settings',
        seek: '0x0E20',
        fields: [
          {
            id: 'squelch',
            type: 'u8',
            value: { kind: 'integer', min: 0, max: 9 },
            ui: { group: 'basic', label: 'Carrier Squelch Level', widget: 'integer' },
          },
          { id: '_pad1', type: 'u8', reserved: true },
          {
            id: 'save',
            type: 'u8',
            value: { kind: 'enum', values: ['Off', '1:1', '1:2', '1:3', '1:4'] },
            ui: { group: 'basic', label: 'Battery Saver', widget: 'select' },
          },
          {
            id: 'tdr',
            type: 'u8',
            value: { kind: 'boolean' },
            ui: { group: 'advanced', label: 'Dual Watch', widget: 'switch' },
          },
        ],
      },
    ],
  };

  it('decodes integer, enum, and boolean fields at radio 0x0E20', () => {
    const contents = new Uint8Array(8192);
    contents[0x0e20] = 3;
    contents[0x0e21] = 0xff;
    contents[0x0e22] = 2; // 1:2
    contents[0x0e23] = 1; // true

    const settings = decodeMemoryMap(basicMap, contents, uv5rMemoryConfig);

    expect(settings.settings).toEqual({
      squelch: 3,
      save: '1:2',
      tdr: true,
    });
  });

  it('encodes settings back into the same offsets without wiping other bytes', () => {
    const contents = new Uint8Array(8192);
    contents[0x0e20] = 1;
    contents[0x0e21] = 0xaa;
    contents[0x0e22] = 0;
    contents[0x0e23] = 0;
    contents[0x1000] = 0x42;

    encodeMemoryMap(
      basicMap,
      { settings: { squelch: 5, save: '1:4', tdr: true } },
      contents,
      uv5rMemoryConfig,
    );

    expect(contents[0x0e20]).toBe(5);
    expect(contents[0x0e21]).toBe(0xaa);
    expect(contents[0x0e22]).toBe(4);
    expect(contents[0x0e23]).toBe(1);
    expect(contents[0x1000]).toBe(0x42);
  });

  it('decodes MSB-first bitfields within a byte (Chirp style)', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'wmchannel',
          seek: '0x0E76',
          fields: [
            { id: '_unused1', type: 'bits', width: 1, reserved: true },
            {
              id: 'mrcha',
              type: 'bits',
              width: 7,
              value: { kind: 'integer', min: 0, max: 127 },
              ui: { group: 'workmode', label: 'MR A Channel', widget: 'integer' },
            },
            { id: '_unused2', type: 'bits', width: 1, reserved: true },
            {
              id: 'mrchb',
              type: 'bits',
              width: 7,
              value: { kind: 'integer', min: 0, max: 127 },
              ui: { group: 'workmode', label: 'MR B Channel', widget: 'integer' },
            },
          ],
        },
      ],
    };

    const contents = new Uint8Array(8192);
    // unused=0, mrcha=42 → 0b0_0101010 = 0x2A
    contents[0x0e76] = 0x2a;
    // unused=0, mrchb=7 → 0b0_0000111 = 0x07
    contents[0x0e77] = 0x07;

    const settings = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    expect(settings.wmchannel).toEqual({ mrcha: 42, mrchb: 7 });
  });

  it('decodes ASCII and digit arrays', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'poweron_msg',
          seek: '0x1EE0',
          fields: [
            {
              id: 'line1',
              type: 'u8',
              value: { kind: 'ascii', length: 7 },
              ui: { group: 'other', label: 'Power-On Message 1', widget: 'text', writable: true },
            },
          ],
        },
        {
          id: 'vfoa',
          seek: '0x0F08',
          fields: [
            {
              id: 'freq',
              type: 'u8',
              value: { kind: 'digits', length: 8, scale: 10 },
              ui: { group: 'workmode', label: 'VFO A Frequency', widget: 'number' },
            },
          ],
        },
      ],
    };

    const contents = new Uint8Array(8192);
    const line = 'BAOFENG';
    for (let index = 0; index < line.length; index += 1) {
      contents[0x1ee0 + index] = line.charCodeAt(index);
    }

    // 146.52000 MHz → 14652000 / 10 = 1465200 → digits 01465200
    const digits = [0, 1, 4, 6, 5, 2, 0, 0];
    for (let index = 0; index < 8; index += 1) {
      contents[0x0f08 + index] = digits[index];
    }

    const settings = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    expect((settings.poweron_msg as { line1: string }).line1).toBe('BAOFENG');
    expect((settings.vfoa as { freq: number }).freq).toBe(14_652_000);
  });

  it('decodes repeated structs with stride (PTT-ID codes)', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'pttid',
          seek: '0x0B00',
          count: 2,
          stride: 16,
          fields: [
            {
              id: 'code',
              type: 'u8',
              value: { kind: 'dtmf', length: 5, charset: '0123456789 *#ABCD' },
              ui: { group: 'dtmf', label: 'PTT ID Code', widget: 'text' },
            },
          ],
        },
      ],
    };

    const contents = new Uint8Array(8192);
    // code "12" → indices 1, 2, then 0xFF
    contents[0x0b00] = 1;
    contents[0x0b01] = 2;
    contents[0x0b02] = 0xff;
    contents[0x0b10] = 3;
    contents[0x0b11] = 0xff;

    const settings = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    expect(settings.pttid).toEqual([{ code: '12' }, { code: '3' }]);
  });

  it('decodes from a packed driver buffer for aux addresses', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'firmware_msg',
          seek: '0x1EF0',
          fields: [
            {
              id: 'line1',
              type: 'u8',
              value: { kind: 'ascii', length: 7 },
              ui: {
                group: 'other',
                label: 'Firmware Message 1',
                widget: 'text',
                writable: false,
              },
            },
          ],
        },
      ],
    };

    const packed = new Uint8Array(6144 + 320);
    const packedOffset = 6144 + (0x1ef0 - 7872);
    const text = 'BFB291';
    for (let index = 0; index < text.length; index += 1) {
      packed[packedOffset + index] = text.charCodeAt(index);
    }

    const settings = decodeMemoryMap(map, packed, uv5rMemoryConfig);
    expect((settings.firmware_msg as { line1: string }).line1).toBe('BFB291');
  });

  it('round-trips encode then decode for mixed field types', () => {
    const contents = new Uint8Array(8192).fill(0xff);
    const settings = {
      settings: { squelch: 7, save: '1:1', tdr: false },
    };

    encodeMemoryMap(basicMap, settings, contents, uv5rMemoryConfig);
    const decoded = decodeMemoryMap(basicMap, contents, uv5rMemoryConfig);
    expect(decoded.settings).toEqual(settings.settings);
  });

  it('decodes and encodes Chirp lbcd frequencies', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 2,
          stride: 16,
          fields: [
            { id: 'rxfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
            { id: 'txfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
          ],
        },
      ],
    };

    const contents = new Uint8Array(8192).fill(0xff);
    // 146520000 Hz → 14652000 → hex as decimal digits packed LE
    const hz = 146_520_000;
    let word = Number.parseInt((hz / 10).toString(10), 16);
    for (let index = 0; index < 4; index += 1) {
      contents[index] = word & 0xff;
      word >>= 8;
    }
    for (let index = 0; index < 4; index += 1) {
      contents[4 + index] = contents[index];
    }

    const decoded = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    expect((decoded.channels as { rxfreq: number }[])[0].rxfreq).toBe(hz);

    encodeMemoryMap(map, { channels: [{ rxfreq: hz, txfreq: hz }, null] }, contents, uv5rMemoryConfig);
    const again = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    expect((again.channels as { rxfreq: number; txfreq: number }[])[0]).toEqual({
      rxfreq: hz,
      txfreq: hz,
    });
  });

  it('decodes Chirp-style tone words (CTCSS and DCS)', () => {
    const dcsValues = [23, 25, 26, 31];
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 2,
          stride: 16,
          fields: [
            {
              id: 'rxtone',
              type: 'u16',
              value: { kind: 'tone', values: dcsValues, ctcssMin: 0x0258, reverseOffset: 0x69 },
            },
            {
              id: 'txtone',
              type: 'u16',
              value: { kind: 'tone', values: dcsValues, ctcssMin: 0x0258, reverseOffset: 0x69 },
            },
          ],
        },
      ],
    };

    const contents = new Uint8Array(8192).fill(0xff);
    // CTCSS 88.5 → 885
    contents[0] = 885 & 0xff;
    contents[1] = (885 >> 8) & 0xff;
    // DCS 23 index 0 → raw 1
    contents[2] = 1;
    contents[3] = 0;

    const decoded = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    const channel = (decoded.channels as Record<string, unknown>[])[0];
    expect(channel.rxtone).toEqual({ mode: 'ctcss', value: 885 });
    expect(channel.txtone).toEqual({ mode: 'dcs', code: 23, polarity: 'N' });
  });

  it('skips empty slots via emptyWhen and clears them when clearEmpty is set', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 2,
          stride: 16,
          emptyWhen: { equals: 0xff },
          clearEmpty: true,
          fields: [{ id: 'rxfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } }],
        },
      ],
    };

    const contents = new Uint8Array(8192).fill(0xff);
    let word = Number.parseInt((146_520_000 / 10).toString(10), 16);
    for (let index = 0; index < 4; index += 1) {
      contents[index] = word & 0xff;
      word >>= 8;
    }

    const decoded = decodeMemoryMap(map, contents, uv5rMemoryConfig);
    expect(decoded.channels).toEqual([
      { rxfreq: 146_520_000 },
      null,
    ]);

    contents[16] = 0x12;
    encodeMemoryMap(map, { channels: [{ rxfreq: 146_520_000 }, null] }, contents, uv5rMemoryConfig);
    expect(contents[16]).toBe(0xff);
  });
});

describe('integer scale', () => {
  const memoryConfig: RadioMemoryConfig = {
    chunkSize: 256,
    addressSize: 2,
    addressEndianness: 'big',
    segments: {
      image: { startAddress: 0, endAddress: 255 },
    },
  };

  const map: RadioMemoryMap = {
    structs: [
      {
        id: 'channel',
        seek: 0,
        fields: [{ id: 'rxFreq', type: 'u32', value: { kind: 'integer', scale: 10, min: 0 } }],
      },
    ],
  };

  it('decodes scaled u32 from little-endian raw words', () => {
    const contents = new Uint8Array(16);
    contents[0] = 0x60;
    contents[1] = 0x92;
    contents[2] = 0xdf;
    contents[3] = 0x00;

    const decoded = decodeMemoryMap(map, contents, memoryConfig);
    expect(decoded.channel).toEqual({ rxFreq: 146_520_000 });
  });

  it('round-trips scaled integers with rounding on encode', () => {
    const contents = new Uint8Array(16).fill(0xff);
    encodeMemoryMap(map, { channel: { rxFreq: 146_520_000 } }, contents, memoryConfig);
    expect(contents[0]).toBe(0x60);
    expect(contents[1]).toBe(0x92);
    expect(contents[2]).toBe(0xdf);
    expect(contents[3]).toBe(0x00);

    encodeMemoryMap(map, { channel: { rxFreq: 146_520_004 } }, contents, memoryConfig);
    expect(contents[0]).toBe(0x60);
    expect(contents[1]).toBe(0x92);
    expect(contents[2]).toBe(0xdf);
    expect(contents[3]).toBe(0x00);

    encodeMemoryMap(map, { channel: { rxFreq: 146_520_006 } }, contents, memoryConfig);
    expect(contents[0]).toBe(0x61);
    expect(contents[1]).toBe(0x92);
    expect(contents[2]).toBe(0xdf);
    expect(contents[3]).toBe(0x00);
  });
});

describe('u32 and grouped stride', () => {
  const memoryConfig: RadioMemoryConfig = {
    chunkSize: 256,
    addressSize: 2,
    addressEndianness: 'big',
    segments: {
      image: { startAddress: 0, endAddress: 1023 },
    },
  };

  it('round-trips little-endian u32 frequencies', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'channel',
          seek: 0,
          fields: [
            { id: 'freq', type: 'u32', value: { kind: 'integer' } },
            { id: 'offset', type: 'u32', value: { kind: 'integer' } },
          ],
        },
      ],
    };

    const contents = new Uint8Array(1024);
    const encoded = encodeMemoryMap(map, { channel: { freq: 146_520_000, offset: 600_000 } }, contents, memoryConfig);

    expect(encoded[0]).toBe(0xc0);
    expect(encoded[1]).toBe(0xb7);
    expect(encoded[2]).toBe(0xbb);
    expect(encoded[3]).toBe(0x08);

    const decoded = decodeMemoryMap(map, encoded, memoryConfig);
    expect(decoded.channel).toEqual({
      freq: 146_520_000,
      offset: 600_000,
    });
  });

  it('places grouped records with pad bytes between groups', () => {
    const map: RadioMemoryMap = {
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 8,
          stride: 4,
          groupSize: 6,
          groupPad: 8,
          fields: [{ id: 'freq', type: 'u32', value: { kind: 'integer' } }],
        },
      ],
    };

    const contents = new Uint8Array(1024);
    const items = Array.from({ length: 8 }, (_, index) => ({ freq: index + 1 }));
    encodeMemoryMap(map, { channels: items }, contents, memoryConfig);

    expect(contents[0]).toBe(1);
    expect(contents[4 * 5]).toBe(6);
    expect(contents[4 * 6]).toBe(0);
    expect(contents[4 * 6 + 8]).toBe(7);
  });
});

describe('ascii field padding', () => {
  const memoryConfig: RadioMemoryConfig = {
    chunkSize: 64,
    addressSize: 2,
    addressEndianness: 'big',
    segments: {
      image: { startAddress: 0, endAddress: 63 },
    },
  };

  const map: RadioMemoryMap = {
    structs: [
      {
        id: 'messages',
        seek: 0,
        fields: [
          { id: 'powerOn', type: 'u8', value: { kind: 'ascii', length: 8, pad: 0x00 } },
          { id: 'memo', type: 'u8', value: { kind: 'ascii', length: 8, pad: 0x20 } },
          { id: 'mixed', type: 'u8', value: { kind: 'ascii', length: 8, pad: 0xff } },
          { id: 'blank', type: 'u8', value: { kind: 'ascii', length: 4, pad: 0x00 } },
        ],
      },
    ],
  };

  function bytes(text: string, ...padding: number[]): number[] {
    return [...text].map((character) => character.charCodeAt(0)).concat(padding);
  }

  const powerOn = bytes('TH-D74  ');
  const memo = bytes('MEMO', 0x00, 0x00, 0x00, 0x00);
  const mixed = bytes('AB', 0x20, 0x00, 0xff, 0x20, 0x00, 0xff);
  const blank = [0xff, 0xff, 0xff, 0xff];

  function image(): Uint8Array {
    const contents = new Uint8Array(64).fill(0xa5);
    contents.set(powerOn, 0);
    contents.set(memo, 8);
    contents.set(mixed, 16);
    contents.set(blank, 24);
    return contents;
  }

  it('keeps mixed space, NUL, and 0xFF padding when decoded text is unchanged', () => {
    const contents = image();
    const before = contents.slice();
    const decoded = decodeMemoryMap(map, contents, memoryConfig);

    expect(decoded.messages).toEqual({
      powerOn: 'TH-D74',
      memo: 'MEMO',
      mixed: 'AB',
      blank: '',
    });

    encodeMemoryMap(map, decoded, contents, memoryConfig);
    expect(Array.from(contents)).toEqual(Array.from(before));
  });

  it('fills an edited ASCII field with its declared pad and leaves other fields untouched', () => {
    const contents = image();
    const decoded = decodeMemoryMap(map, contents, memoryConfig);
    const messages = decoded.messages as { powerOn: string; memo: string; mixed: string; blank: string };
    messages.memo = 'DSTAR';

    encodeMemoryMap(map, decoded, contents, memoryConfig);

    expect(Array.from(contents.subarray(8, 16))).toEqual(bytes('DSTAR', 0x20, 0x20, 0x20));
    expect(Array.from(contents.subarray(0, 8))).toEqual(powerOn);
    expect(Array.from(contents.subarray(16, 24))).toEqual(mixed);
    expect(Array.from(contents.subarray(24, 28))).toEqual(blank);
    expect(contents[28]).toBe(0xa5);

    const powerOnImage = image();
    const powerOnSettings = decodeMemoryMap(map, powerOnImage, memoryConfig);
    (powerOnSettings.messages as { powerOn: string }).powerOn = 'HELLO';
    encodeMemoryMap(map, powerOnSettings, powerOnImage, memoryConfig);

    expect(Array.from(powerOnImage.subarray(0, 8))).toEqual(bytes('HELLO', 0x00, 0x00, 0x00));
    expect(Array.from(powerOnImage.subarray(8, 28))).toEqual([...memo, ...mixed, ...blank]);

    const blankImage = image();
    const blankSettings = decodeMemoryMap(map, blankImage, memoryConfig);
    (blankSettings.messages as { blank: string }).blank = 'X';
    encodeMemoryMap(map, blankSettings, blankImage, memoryConfig);
    expect(Array.from(blankImage.subarray(24, 28))).toEqual(['X'.charCodeAt(0), 0x00, 0x00, 0x00]);
  });
});
