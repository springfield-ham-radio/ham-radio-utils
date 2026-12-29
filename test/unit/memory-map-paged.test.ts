import { describe, expect, it } from 'vitest';
import { type RadioMemoryConfig, type RadioMemoryMap, RadioToneType } from '@springfield/ham-radio-api';
import { decodeMemoryMap, encodeMemoryMap, structInstanceAddress } from '../../src/memory/memory-map-codec.js';
import { bindingsToChannels } from '../../src/memory/memory-map-channels.js';
import { MemoryMapRadioCodec } from '../../src/memory/memory-map-radio-codec.js';

const PAGE_SIZE = 4096;
const SEGMENT_BYTES = 200 * PAGE_SIZE;

const dm32MemoryConfig: RadioMemoryConfig = {
  chunkSize: PAGE_SIZE,
  addressSize: 3,
  addressEndianness: 'little',
  segments: {
    mainConfig: { startAddress: 0x1000, endAddress: 0x1000 + SEGMENT_BYTES - 1 },
  },
};

function packedDm32Image(): Uint8Array {
  return new Uint8Array(SEGMENT_BYTES).fill(0xff);
}

function placePage(image: Uint8Array, physicalIndex: number, tag: number, body?: Uint8Array): void {
  const start = physicalIndex * PAGE_SIZE;
  if (body) {
    image.set(body, start);
  }
  image[start + PAGE_SIZE - 1] = tag;
}

function dm32ChannelMap(): RadioMemoryMap {
  return {
    pageTable: { segment: 'mainConfig', pageSize: PAGE_SIZE, tagOffset: PAGE_SIZE - 1 },
    channelBindings: {
      records: 'channels',
      receiveFrequency: 'rxFreq',
      transmitFrequency: 'txFreq',
      receiveTone: 'rxTone',
      transmitTone: 'txTone',
      nameField: 'name',
    },
    structs: [
      {
        id: 'channels',
        seek: '0x12010',
        count: 4000,
        stride: 48,
        firstGroup: { size: 84, pad: 48 },
        groupSize: 85,
        groupPad: 16,
        countFrom: '0x12000',
        emptyWhen: { offset: 19, equals: [0, 255] },
        fields: [
          { id: 'name', type: 'u8', value: { kind: 'ascii', length: 16 } },
          { id: 'rxFreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
          { id: 'txFreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
          {
            id: 'channelMode',
            type: 'bits',
            width: 4,
            value: { kind: 'enum', values: ['Analog', 'Digital', 'Fixed Analog', 'Fixed Digital'] },
          },
          { id: 'txForbid', type: 'bits', width: 1, value: { kind: 'boolean' } },
          { id: 'powerLevel', type: 'bits', width: 2, value: { kind: 'enum', values: ['Low', 'Medium', 'High'] } },
          { id: '_modePad', type: 'bits', width: 1, reserved: true },
          { id: 'bandwidth', type: 'bits', width: 1, value: { kind: 'enum', values: ['12.5 kHz', '25 kHz'] } },
          { id: '_bwPad', type: 'bits', width: 7, reserved: true },
          { id: '_mid', type: 'u8', reserved: true, value: { kind: 'bbcd', length: 3 } },
          { id: '_tsPad', type: 'bits', width: 3, reserved: true },
          { id: 'timeslot', type: 'bits', width: 1, value: { kind: 'enum', values: ['TS1', 'TS2'] } },
          { id: 'colorCode', type: 'bits', width: 4, value: { kind: 'integer', min: 0, max: 15 } },
          { id: '_preTone', type: 'u8', reserved: true, value: { kind: 'bbcd', length: 3 } },
          { id: 'rxTone', type: 'u16', value: { kind: 'bcd-tone' } },
          { id: 'txTone', type: 'u16', value: { kind: 'bcd-tone' } },
          { id: '_tail', type: 'u8', reserved: true, value: { kind: 'bbcd', length: 11 } },
        ],
      },
    ],
  };
}

function writeLbcdMhz(body: Uint8Array, recordOffset: number, fieldOffset: number, mhz: number): void {
  const scaled = Math.round((mhz * 1_000_000) / 10);
  let word = Number.parseInt(scaled.toString(10), 16);
  const base = recordOffset + fieldOffset;
  for (let index = 0; index < 4; index += 1) {
    body[base + index] = word & 0xff;
    word = Math.floor(word / 256);
  }
}

function writeName(body: Uint8Array, recordOffset: number, name: string): void {
  for (const [index, char] of [...name].entries()) {
    body[recordOffset + index] = char.codePointAt(0) ?? 0xff;
  }
}

function writeTone(body: Uint8Array, recordOffset: number, fieldOffset: number, lo: number, hi: number): void {
  body[recordOffset + fieldOffset] = lo;
  body[recordOffset + fieldOffset + 1] = hi;
}

describe('paged memory maps', () => {
  const map = dm32ChannelMap();
  const struct = map.structs[0];
  const recordInPage = (index: number): number => structInstanceAddress(struct, index) % PAGE_SIZE;

  it('places records across the 84/85 page boundary', () => {
    expect(structInstanceAddress(struct, 0)).toBe(0x12010);
    expect(structInstanceAddress(struct, 83)).toBe(0x12fa0);
    expect(structInstanceAddress(struct, 84)).toBe(0x13000);
    expect(structInstanceAddress(struct, 169)).toBe(0x14000);
    expect(structInstanceAddress(struct, 3999)).toBe(0x410f0);
  });

  it('decodes shuffled pages with count, gaps, leftovers and all-0xFF names', () => {
    const image = packedDm32Image();
    const page12 = new Uint8Array(PAGE_SIZE).fill(0xff);
    const page13 = new Uint8Array(PAGE_SIZE).fill(0xff);
    page12[0] = 86;
    page12[1] = 0;

    writeName(page12, recordInPage(0), 'ALPHA 1');
    writeLbcdMhz(page12, recordInPage(0), 0x10, 146.52);
    writeLbcdMhz(page12, recordInPage(0), 0x14, 146.52);
    writeTone(page12, recordInPage(0), 0x21, 0x00, 0x10);
    writeTone(page12, recordInPage(0), 0x23, 0x54, 0xc7);
    writeLbcdMhz(page12, recordInPage(1), 0x10, 446.0);
    page12[recordInPage(1) + 0x13] = 0x00;
    writeLbcdMhz(page12, recordInPage(83), 0x10, 145.5);
    writeLbcdMhz(page13, recordInPage(84), 0x10, 433.5);
    writeLbcdMhz(page13, recordInPage(86), 0x10, 439.0);

    placePage(image, 150, 0x12, page12);
    placePage(image, 7, 0x13, page13);
    placePage(image, 3, 0x00, new Uint8Array(PAGE_SIZE));
    placePage(image, 4, 0x00, new Uint8Array(PAGE_SIZE));

    const channels = bindingsToChannels(map, decodeMemoryMap(map, image, dm32MemoryConfig));
    expect(channels.map((channel) => channel.channelNumber)).toEqual([0, 83, 84]);

    const first = channels[0].radioChannel;
    expect(typeof first !== 'string' && first.name).toBe('ALPHA 1');
    expect(typeof first !== 'string' && first.receiveTone).toEqual({ tone: 1000, type: RadioToneType.CTCSS });
    expect(typeof first !== 'string' && first.transmitTone).toEqual({ tone: 754, type: RadioToneType.DCS, polarity: 'R' });
    expect(typeof channels[1].radioChannel !== 'string' && channels[1].radioChannel.name).toBe('');
  });

  it.each([
    [[0xff, 0xff], { mode: 'none' }],
    [[0x00, 0x00], { mode: 'none' }],
    [[0x85, 0x08], { mode: 'ctcss', value: 885 }],
    [[0x0a, 0x10], { mode: 'none' }],
    [[0x23, 0x80], { mode: 'dcs', code: 23, polarity: 'N' }],
    [[0x23, 0xb0], { mode: 'dcs', code: 23, polarity: 'N' }],
    [[0x54, 0xc7], { mode: 'dcs', code: 754, polarity: 'R' }],
    [[0x23, 0xff], { mode: 'none' }],
  ])('decodes bcd-tone bytes %j low byte first', (bytes, expected) => {
    const toneMap: RadioMemoryMap = {
      pageTable: { segment: 'mainConfig', pageSize: PAGE_SIZE, tagOffset: PAGE_SIZE - 1 },
      structs: [{ id: 'tone', seek: '0x12000', fields: [{ id: 'tone', type: 'u16', value: { kind: 'bcd-tone' } }] }],
    };
    const page = new Uint8Array(PAGE_SIZE).fill(0xff);
    page.set(bytes, 0);
    const image = packedDm32Image();
    placePage(image, 0, 0x12, page);

    expect(decodeMemoryMap(toneMap, image, dm32MemoryConfig).tone).toEqual({ tone: expected });
  });

  it('rejects duplicate used tags, including pages reached by a multi-byte bit group', () => {
    const image = packedDm32Image();
    placePage(image, 0, 0x12);
    placePage(image, 1, 0x12);
    expect(() => decodeMemoryMap(map, image, dm32MemoryConfig)).toThrow(/0x12 appears on more than one page/);

    const spanning: RadioMemoryMap = {
      pageTable: map.pageTable,
      structs: [
        {
          id: 'flags',
          seek: PAGE_SIZE * 0x20 - 1,
          fields: [
            { id: 'flags', type: 'bits', width: 8 },
            { id: 'more', type: 'bits', width: 8 },
          ],
        },
      ],
    };
    const twoPages = packedDm32Image();
    placePage(twoPages, 0, 0x20);
    placePage(twoPages, 1, 0x20);
    expect(() => decodeMemoryMap(spanning, twoPages, dm32MemoryConfig)).toThrow(/0x20/);
  });

  it('rejects a tagOffset outside the page', () => {
    const badMap = { ...map, pageTable: { segment: 'mainConfig', pageSize: PAGE_SIZE, tagOffset: PAGE_SIZE } };
    expect(() => decodeMemoryMap(badMap, packedDm32Image(), dm32MemoryConfig)).toThrow(/tagOffset/);
  });

  it('leaves the image untouched on encode and keeps codec catch-and-warn on decode errors', () => {
    const image = packedDm32Image();
    placePage(image, 0, 0x12);
    placePage(image, 1, 0x12);
    const before = new Uint8Array(image);
    const program = { channels: [], settings: { channels: [{ name: 'X', rxFreq: 146_520_000 }] } };

    expect(encodeMemoryMap(map, program.settings, image, dm32MemoryConfig)).toBe(image);
    expect(image).toEqual(before);

    const codec = new MemoryMapRadioCodec({ radioModel: 'baofeng-dm32uv' as never, memoryMap: map, memoryConfig: dm32MemoryConfig });
    expect(codec.encode(program, { contents: image, radioModel: 'baofeng-dm32uv' as never }).contents).toEqual(before);
    expect(codec.decode({ contents: image, radioModel: 'baofeng-dm32uv' as never }).channels).toEqual([]);
  });

  it('throws for paged-only fields without pageTable and firstGroup without groupSize', () => {
    const unpaged = { ...map, pageTable: undefined };
    expect(() => decodeMemoryMap(unpaged, packedDm32Image(), dm32MemoryConfig)).toThrow(/without pageTable/);
    expect(() => encodeMemoryMap(unpaged, {}, packedDm32Image(), dm32MemoryConfig)).toThrow(/without pageTable/);

    const noGroupSize = { ...map, structs: [{ ...struct, groupSize: undefined }] };
    expect(() => decodeMemoryMap(noGroupSize, packedDm32Image(), dm32MemoryConfig)).toThrow(/requires groupSize/);
  });

  it('treats a missing groupPad as 0 with or without firstGroup', () => {
    const grouped = { id: 'g', seek: 0, count: 6, stride: 4, groupSize: 2, fields: [] };
    expect(structInstanceAddress(grouped, 2)).toBe(8);
    expect(structInstanceAddress({ ...grouped, firstGroup: { size: 1, pad: 4 } }, 3)).toBe(16);
  });
});
