import { describe, expect, it } from 'vitest';
import type { RadioMemoryConfig, RadioMemoryMap } from '@springfield/ham-radio-api';
import {
  buildPagedLogicalImage,
  decodeMemoryMap,
  encodeMemoryMap,
  structInstanceAddress,
} from '../../src/memory/memory-map-codec.js';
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

describe('paged memory maps', () => {
  const map = dm32ChannelMap();

  it('places grouped channels across the 84/85 page boundary', () => {
    const struct = map.structs[0];
    expect(structInstanceAddress(struct, 0)).toBe(0x12010);
    expect(structInstanceAddress(struct, 83)).toBe(0x12fa0);
    expect(structInstanceAddress(struct, 84)).toBe(0x13000);
    expect(structInstanceAddress(struct, 169)).toBe(0x14000);
    expect(structInstanceAddress(struct, 3999)).toBe(0x410f0);
  });

  it('decodes shuffled pages and bcd tones', () => {
    const image = packedDm32Image();
    const page12 = new Uint8Array(PAGE_SIZE).fill(0xff);
    page12[0] = 0x05;
    page12[1] = 0x00;
    const rec0 = 0x10;
    for (const [index, char] of [...'CH-1'].entries()) {
      page12[rec0 + index] = char.codePointAt(0) ?? 0xff;
    }
    writeLbcdMhz(page12, rec0, 0x10, 146.52);
    writeLbcdMhz(page12, rec0, 0x14, 146.52);
    page12[rec0 + 0x21] = 0x00;
    page12[rec0 + 0x22] = 0x10;
    page12[rec0 + 0x23] = 0x23;
    page12[rec0 + 0x24] = 0x80;

    placePage(image, 5, 0x12, page12);
    placePage(image, 2, 0x13);

    const settings = decodeMemoryMap(map, image, dm32MemoryConfig);
    const row = (settings.channels as Record<string, unknown>[])[0];
    expect(row.name).toBe('CH-1');
    expect(row.rxFreq).toBe(146_520_000);
    expect(row.rxTone).toEqual({ mode: 'ctcss', value: 1000 });
    expect(row.txTone).toEqual({ mode: 'dcs', code: 23, polarity: 'N' });
  });

  it('honors countFrom, gap emptyWhen bytes, and all-0xFF names', () => {
    const image = packedDm32Image();
    const page12 = new Uint8Array(PAGE_SIZE).fill(0xff);
    page12[0] = 0x02;
    page12[1] = 0x00;
    writeLbcdMhz(page12, 0x10, 0x10, 146.52);
    const rec1 = 0x10 + 48;
    writeLbcdMhz(page12, rec1, 0x10, 446.0);
    page12[rec1 + 0x13] = 0x00;
    placePage(image, 0, 0x12, page12);
    placePage(image, 1, 0x13);

    const channels = bindingsToChannels(map, decodeMemoryMap(map, image, dm32MemoryConfig));
    expect(channels).toHaveLength(1);
    expect(channels[0].channelNumber).toBe(0);
    expect(channels[0].radioChannel.name).toBe('');
  });

  it('rejects duplicate used page tags and invalid tagOffset', () => {
    const image = packedDm32Image();
    placePage(image, 0, 0x12);
    placePage(image, 1, 0x12);
    expect(() => decodeMemoryMap(map, image, dm32MemoryConfig)).toThrow(/duplicate page tag/);

    expect(() =>
      buildPagedLogicalImage(
        { ...map, pageTable: { segment: 'mainConfig', pageSize: PAGE_SIZE, tagOffset: PAGE_SIZE } },
        image,
        dm32MemoryConfig,
      ),
    ).toThrow(/tagOffset/);
  });

  it('returns the raw image unchanged from encode and swallows duplicate-tag decode in the codec class', () => {
    const image = packedDm32Image();
    placePage(image, 0, 0x12);
    placePage(image, 1, 0x12);
    const copy = new Uint8Array(image);
    encodeMemoryMap(map, {}, copy, dm32MemoryConfig);
    expect(copy).toEqual(image);

    const codec = new MemoryMapRadioCodec({
      radioModel: 'baofeng-dm32uv' as never,
      memoryMap: map,
      memoryConfig: dm32MemoryConfig,
    });
    expect(codec.decode({ contents: image, radioModel: 'baofeng-dm32uv' as never }).channels).toEqual([]);
  });

  it('throws when paged-only fields appear without pageTable', () => {
    const bad = { ...map, pageTable: undefined };
    expect(() => decodeMemoryMap(bad, packedDm32Image(), dm32MemoryConfig)).toThrow(/without pageTable/);
  });

  it('keeps groupSize without groupPad for ordinary grouped structs', () => {
    const plain: RadioMemoryMap = {
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 4,
          stride: 4,
          groupSize: 2,
          fields: [{ id: 'v', type: 'u32', value: { kind: 'integer' } }],
        },
      ],
    };
    const contents = new Uint8Array(64);
    encodeMemoryMap(plain, { channels: [{ v: 1 }, { v: 2 }, { v: 3 }, { v: 4 }] }, contents, {
      chunkSize: 16,
      addressSize: 2,
      addressEndianness: 'little',
      segments: { image: { startAddress: 0, endAddress: 63 } },
    });
    expect(contents[8]).toBe(3);
  });
});