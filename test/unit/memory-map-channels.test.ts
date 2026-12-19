import { describe, expect, it } from 'vitest';
import {
  Frequency,
  type RadioMemoryConfig,
  type RadioMemoryMap,
  type RadioProgram,
  RadioToneType,
} from '@springfield/ham-radio-api';
import {
  bindingsToChannels,
  decodeRadioProgram,
  decodeSplitTone,
  encodeRadioProgram,
  encodeSplitTone,
  programToChannelSettings,
  radioToneToMapTone,
  toneToRadioTone,
} from '../../src/memory/memory-map-channels.js';
import { decodeMemoryMap, encodeMemoryMap } from '../../src/memory/memory-map-codec.js';

const memoryConfig: RadioMemoryConfig = {
  chunkSize: 64,
  addressSize: 2,
  addressEndianness: 'big',
  segments: {
    channels: { startAddress: 0, endAddress: 6143 },
    settings: { startAddress: 7872, endAddress: 8191 },
  },
};

const dcsValues = [23, 25, 26, 31];

const channelMap: RadioMemoryMap = {
  channelBindings: {
    records: 'channels',
    names: 'names',
    nameField: 'name',
    receiveFrequency: 'rxfreq',
    transmitFrequency: 'txfreq',
    receiveTone: 'rxtone',
    transmitTone: 'txtone',
  },
  structs: [
    {
      id: 'channels',
      seek: 0,
      count: 4,
      stride: 16,
      emptyWhen: { equals: 0xff },
      clearEmpty: true,
      fields: [
        { id: 'rxfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
        { id: 'txfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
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
        { id: '_unused1', type: 'bits', width: 3, reserved: true },
        { id: 'isuhf', type: 'bits', width: 1, value: { kind: 'boolean' } },
        { id: 'scode', type: 'bits', width: 4, value: { kind: 'integer', min: 0, max: 15 } },
        { id: '_unknown1', type: 'bits', width: 7, reserved: true },
        { id: '_txtoneicon', type: 'bits', width: 1, reserved: true },
        { id: '_mailicon', type: 'bits', width: 3, reserved: true },
        { id: '_unknown2', type: 'bits', width: 3, reserved: true },
        { id: 'lowpower', type: 'bits', width: 2, value: { kind: 'integer', min: 0, max: 3 } },
        { id: '_unknown3', type: 'bits', width: 1, reserved: true },
        { id: 'wide', type: 'bits', width: 1, value: { kind: 'boolean' } },
        { id: '_unknown4', type: 'bits', width: 2, reserved: true },
        { id: 'bcl', type: 'bits', width: 1, value: { kind: 'boolean' } },
        { id: 'scan', type: 'bits', width: 1, value: { kind: 'boolean' } },
        {
          id: 'pttid',
          type: 'bits',
          width: 2,
          value: { kind: 'enum', values: ['Off', 'BOT', 'EOT', 'Both'] },
        },
      ],
    },
    {
      id: 'names',
      seek: '0x1000',
      count: 4,
      stride: 16,
      emptyWhen: { equals: 0xff },
      clearEmpty: true,
      fields: [{ id: 'name', type: 'u8', value: { kind: 'ascii', length: 7 } }],
    },
    {
      id: 'settings',
      seek: '0x0E20',
      fields: [{ id: 'squelch', type: 'u8', value: { kind: 'integer', min: 0, max: 9 } }],
    },
  ],
};

describe('decodeRadioProgram / encodeRadioProgram', () => {
  it('round-trips a channel into RadioChannel core plus settings extras', () => {
    const contents = new Uint8Array(8192).fill(0xff);
    contents[0x0e20] = 4;

    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: 'TEST',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 885, type: RadioToneType.CTCSS },
            transmitTone: { tone: 23, type: RadioToneType.DCS },
          },
          settings: {
            transmitPower: 5,
            mode: 'FM',
            skip: '',
            bcl: true,
            scode: 2,
            pttid: 'Off',
          },
        },
      ],
      settings: {
        settings: { squelch: 4 },
      },
    };

    encodeRadioProgram(channelMap, program, contents, memoryConfig);
    const decoded = decodeRadioProgram(channelMap, contents, memoryConfig);

    expect(decoded.channels).toHaveLength(1);
    expect(decoded.channels[0].channelNumber).toBe(0);

    const channel = decoded.channels[0].radioChannel;
    expect(typeof channel).toBe('object');

    if (typeof channel === 'object') {
      expect(channel.name).toBe('TEST');
      expect(channel.receiveFrequency).toBe(146_520_000);
      expect(channel.transmitFrequency).toBe(146_520_000);
      expect(channel.receiveTone).toEqual({ tone: 885, type: RadioToneType.CTCSS });
      expect(channel.transmitTone).toEqual({ tone: 23, type: RadioToneType.DCS });
    }

    expect(decoded.channels[0].settings?.transmitPower).toBe(5);
    expect(decoded.channels[0].settings?.mode).toBe('FM');
    expect(decoded.channels[0].settings?.skip).toBe('');
    expect(decoded.channels[0].settings?.bcl).toBe(true);
    expect((decoded.settings.settings as { squelch: number }).squelch).toBe(4);
    expect(decoded.settings.channels).toBe(undefined);
  });

  it('clears slots missing from the program when clearEmpty is set', () => {
    const contents = new Uint8Array(8192).fill(0xff);
    let word = Number.parseInt((146_520_000 / 10).toString(10), 16);
    for (let index = 0; index < 4; index += 1) {
      contents[16 + index] = word & 0xff;
      word >>= 8;
    }

    encodeRadioProgram(
      channelMap,
      { channels: [], settings: {} },
      contents,
      memoryConfig,
    );

    expect(contents[16]).toBe(0xff);
  });
});

describe('Kenwood-style offset duplex and tone-mode bits', () => {
  const kenwoodTones = [670, 693, 719, 744, 770, 797, 825, 854, 885];
  const kenwoodMap: RadioMemoryMap = {
    channelBindings: {
      records: 'channels',
      nameField: 'name',
      receiveFrequency: 'freq',
      transmitFrequency: 'offset',
      receiveTone: 'ctone',
      transmitTone: 'rtone',
    },
    structs: [
      {
        id: 'channels',
        seek: 0,
        count: 2,
        stride: 32,
        emptyWhen: { equals: 0xff },
        clearEmpty: true,
        fields: [
          { id: 'freq', type: 'u32', value: { kind: 'integer' } },
          { id: 'offset', type: 'u32', value: { kind: 'integer' } },
          { id: 'duplex', type: 'u8', value: { kind: 'enum', values: ['', '+', '-'] } },
          { id: 'tone_mode', type: 'u8', value: { kind: 'boolean' } },
          { id: 'ctcss_mode', type: 'u8', value: { kind: 'boolean' } },
          { id: 'dtcs_mode', type: 'u8', value: { kind: 'boolean' } },
          { id: 'rtone', type: 'u8', value: { kind: 'ctcss-index', values: kenwoodTones } },
          { id: 'ctone', type: 'u8', value: { kind: 'ctcss-index', values: kenwoodTones } },
          { id: 'mode', type: 'u8', value: { kind: 'enum', values: ['FM', 'AM'] } },
          { id: 'name', type: 'u8', value: { kind: 'ascii', length: 8, pad: 0 } },
        ],
      },
    ],
  };

  const kenwoodMemory: RadioMemoryConfig = {
    chunkSize: 32,
    addressSize: 2,
    addressEndianness: 'big',
    segments: {
      image: { startAddress: 0, endAddress: 63 },
    },
  };

  it('round-trips simplex TX as RX and encode-tone CTCSS without an extras table', () => {
    const contents = new Uint8Array(64).fill(0xff);
    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: 'CALL',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 0, type: RadioToneType.CTCSS },
            transmitTone: { tone: 885, type: RadioToneType.CTCSS },
          },
          settings: {
            mode: 'AM',
            duplex: '',
          },
        },
      ],
      settings: {},
    };

    encodeRadioProgram(kenwoodMap, program, contents, kenwoodMemory);
    const decoded = decodeRadioProgram(kenwoodMap, contents, kenwoodMemory);
    const channel = decoded.channels[0].radioChannel;

    expect(decoded.channels).toHaveLength(1);

    if (typeof channel === 'object') {
      expect(channel.name).toBe('CALL');
      expect(channel.receiveFrequency).toBe(146_520_000);
      expect(channel.transmitFrequency).toBe(146_520_000);
      expect(channel.transmitTone).toEqual({ tone: 885, type: RadioToneType.CTCSS });
    }

    expect(decoded.channels[0].settings?.mode).toBe('AM');
  });
});

describe('Kenwood TM-D710 chmap band extras', () => {
  const map: RadioMemoryMap = {
    channelBindings: {
      extras: 'flags',
      records: 'channels',
      nameField: 'name',
      receiveFrequency: 'freq',
      transmitFrequency: 'offset',
      receiveTone: 'ctone',
      transmitTone: 'rtone',
    },
    structs: [
      {
        id: 'flags',
        seek: 0,
        count: 2,
        stride: 2,
        emptyWhen: { equals: 255 },
        clearEmpty: true,
        fields: [
          { id: 'band', type: 'u8', value: { kind: 'integer', min: 0, max: 9 } },
          { id: 'lockout', type: 'u8', value: { kind: 'boolean' } },
        ],
      },
      {
        id: 'channels',
        seek: 4,
        count: 2,
        stride: 8,
        emptyWhen: { equals: 255 },
        clearEmpty: true,
        fields: [
          { id: 'freq', type: 'u32', value: { kind: 'integer' } },
          { id: 'offset', type: 'u32', value: { kind: 'integer' } },
        ],
      },
    ],
  };

  const memory: RadioMemoryConfig = {
    chunkSize: 8,
    addressSize: 2,
    addressEndianness: 'big',
    segments: {
      image: { startAddress: 0, endAddress: 19 },
    },
  };

  it('writes 2m memories as chmap band 5', () => {
    const contents = new Uint8Array(20).fill(0xff);
    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: '',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 0, type: RadioToneType.CTCSS },
            transmitTone: { tone: 0, type: RadioToneType.CTCSS },
          },
        },
      ],
      settings: {},
    };

    encodeRadioProgram(map, program, contents, memory);

    expect(contents[0]).toBe(5);
    expect(contents[1]).toBe(0);
  });
});

describe('UV-K5 split tone fields', () => {
  const ctcssList = [670, 885, 1000];
  const dcsList = [23, 25, 26];
  const splitTones = {
    receive: { mode: 'rxToneType', code: 'rxToneCode' },
    transmit: { mode: 'txToneType', code: 'txToneCode' },
    ctcss: ctcssList,
    dcs: dcsList,
  };
  const uvk5Map: RadioMemoryMap = {
    channelBindings: {
      records: 'channels',
      receiveFrequency: 'rxFreq',
      transmitFrequency: 'offset',
      receiveTone: 'rxToneCode',
      transmitTone: 'txToneCode',
      splitTones,
    },
    structs: [
      {
        id: 'channels',
        seek: 0,
        count: 2,
        stride: 16,
        emptyWhen: { equals: 0xff },
        fields: [
          { id: 'rxFreq', type: 'u32', value: { kind: 'integer', scale: 10, min: 0 } },
          { id: 'offset', type: 'u32', value: { kind: 'integer', scale: 10, min: 0 } },
          { id: 'rxToneCode', type: 'u8', value: { kind: 'integer', min: 0 } },
          { id: 'txToneCode', type: 'u8', value: { kind: 'integer', min: 0 } },
          { id: 'txToneType', type: 'bits', width: 4, value: { kind: 'integer' } },
          { id: 'rxToneType', type: 'bits', width: 4, value: { kind: 'integer' } },
          { id: '_pad', type: 'bits', width: 4, reserved: true },
          { id: 'duplex', type: 'bits', width: 4, value: { kind: 'enum', values: ['', '+', '-'] } },
        ],
      },
    ],
  };
  const uvk5Memory: RadioMemoryConfig = {
    chunkSize: 16,
    addressSize: 2,
    addressEndianness: 'little',
    segments: {
      image: { startAddress: 0, endAddress: 31 },
    },
  };

  function channelRecordBytes(options: {
    rxMode: number;
    rxCode: number;
    txMode: number;
    txCode: number;
  }): Uint8Array {
    const contents = new Uint8Array(32).fill(0xff);
    contents[0] = 0x60;
    contents[1] = 0x92;
    contents[2] = 0xdf;
    contents[3] = 0x00;
    contents[4] = 0;
    contents[5] = 0;
    contents[6] = 0;
    contents[7] = 0;
    contents[8] = options.rxCode;
    contents[9] = options.txCode;
    contents[10] = ((options.txMode & 0x0f) << 4) | (options.rxMode & 0x0f);
    contents[11] = 0;
    return contents;
  }

  it('round-trips 146.520 MHz with CTCSS receive and DCS transmit tones', () => {
    const contents = channelRecordBytes({ rxMode: 1, rxCode: 1, txMode: 2, txCode: 0 });
    const decoded = decodeRadioProgram(uvk5Map, contents, uvk5Memory);

    expect(decoded.channels).toHaveLength(1);
    const channel = decoded.channels[0].radioChannel;
    expect(typeof channel).toBe('object');

    if (typeof channel === 'object') {
      expect(channel.receiveFrequency).toBe(146_520_000);
      expect(channel.transmitFrequency).toBe(146_520_000);
      expect(channel.receiveTone).toEqual({ tone: 885, type: RadioToneType.CTCSS });
      expect(channel.transmitTone).toEqual({ tone: 23, type: RadioToneType.DCS });
    }

    expect(decoded.channels[0].settings?.rxToneType).toBeUndefined();
    expect(decoded.channels[0].settings?.rxToneCode).toBeUndefined();

    const roundTrip = new Uint8Array(contents);
    encodeRadioProgram(
      uvk5Map,
      {
        channels: decoded.channels,
        settings: {},
      },
      roundTrip,
      uvk5Memory,
    );

    expect(roundTrip.slice(0, 16)).toEqual(contents.slice(0, 16));
  });

  it('decodes tone modes 0 through 3 on receive and transmit sides', () => {
    const expectations: Array<{
      mode: number;
      code: number;
      tone: { tone: number; type: RadioToneType };
    }> = [
      { mode: 0, code: 0, tone: { tone: 0, type: RadioToneType.CTCSS } },
      { mode: 1, code: 1, tone: { tone: 885, type: RadioToneType.CTCSS } },
      { mode: 2, code: 0, tone: { tone: 23, type: RadioToneType.DCS } },
      { mode: 3, code: 0, tone: { tone: 23, type: RadioToneType.DCS, polarity: 'R' as const } },
    ];

    for (const rx of expectations) {
      for (const tx of expectations) {
        const contents = channelRecordBytes({
          rxMode: rx.mode,
          rxCode: rx.code,
          txMode: tx.mode,
          txCode: tx.code,
        });
        const decoded = decodeRadioProgram(uvk5Map, contents, uvk5Memory);
        const channel = decoded.channels[0].radioChannel;

        if (typeof channel !== 'object') {
          throw new Error('expected object channel');
        }

        expect(channel.receiveTone).toEqual(rx.tone);
        expect(channel.transmitTone).toEqual(tx.tone);

        const encoded = new Uint8Array(contents);
        encodeRadioProgram(uvk5Map, { channels: decoded.channels, settings: {} }, encoded, uvk5Memory);
        expect(encoded[8]).toBe(rx.code);
        expect(encoded[9]).toBe(tx.code);
        expect(encoded[10]).toBe(((tx.mode & 0x0f) << 4) | (rx.mode & 0x0f));
      }
    }
  });

  it('decodes reverse DCS polarity before RadioTone binding', () => {
    const record = { rxToneType: 3, rxToneCode: 0 };
    expect(decodeSplitTone(record, splitTones.receive, splitTones)).toEqual({
      mode: 'dcs',
      code: 23,
      polarity: 'R',
    });
    expect(encodeSplitTone({ mode: 'dcs', code: 23, polarity: 'R' }, splitTones)).toEqual({
      mode: 3,
      code: 0,
    });
  });

  it('honors custom mode constants and rejects unknown modes and out-of-range codes', () => {
    const customSplit = {
      ...splitTones,
      noneMode: 10,
      ctcssMode: 11,
      dcsMode: 12,
      reverseDcsMode: 13,
    };
    expect(
      decodeSplitTone({ rxToneType: 11, rxToneCode: 1 }, splitTones.receive, customSplit),
    ).toEqual({ mode: 'ctcss', value: 885 });

    expect(decodeSplitTone({ rxToneType: 7, rxToneCode: 0 }, splitTones.receive, splitTones)).toEqual({ mode: 'none' });
    expect(decodeSplitTone({ rxToneType: 1, rxToneCode: 255 }, splitTones.receive, splitTones)).toEqual({
      mode: 'none',
    });
    expect(decodeSplitTone({ rxToneType: 2, rxToneCode: 200 }, splitTones.receive, splitTones)).toEqual({
      mode: 'none',
    });

    expect(decodeSplitTone({ rxToneType: 10, rxToneCode: 1 }, splitTones.receive, customSplit)).toEqual({
      mode: 'none',
    });
    expect(decodeSplitTone({ rxToneType: 12, rxToneCode: 0 }, splitTones.receive, customSplit)).toEqual({
      mode: 'dcs',
      code: 23,
      polarity: 'N',
    });
    expect(decodeSplitTone({ rxToneType: 13, rxToneCode: 0 }, splitTones.receive, customSplit)).toEqual({
      mode: 'dcs',
      code: 23,
      polarity: 'R',
    });
    expect(decodeSplitTone({ rxToneType: 1, rxToneCode: 1 }, splitTones.receive, customSplit)).toEqual({
      mode: 'none',
    });

    expect(encodeSplitTone({ mode: 'none' }, customSplit)).toEqual({ mode: 10, code: 0 });
    expect(encodeSplitTone({ mode: 'ctcss', value: 885 }, customSplit)).toEqual({ mode: 11, code: 1 });
    expect(encodeSplitTone({ mode: 'dcs', code: 23, polarity: 'N' }, customSplit)).toEqual({
      mode: 12,
      code: 0,
    });
    expect(encodeSplitTone({ mode: 'dcs', code: 23, polarity: 'R' }, customSplit)).toEqual({
      mode: 13,
      code: 0,
    });
    expect(encodeSplitTone({ mode: 'ctcss', value: 9999 }, splitTones)).toEqual({ mode: 0, code: 0 });
    expect(encodeSplitTone({ mode: 'dcs', code: 754, polarity: 'N' }, splitTones)).toEqual({
      mode: 0,
      code: 0,
    });
  });
});

describe('DCS polarity through memory map channels', () => {
  it('toneToRadioTone omits polarity for N and preserves R', () => {
    expect(toneToRadioTone({ mode: 'dcs', code: 23, polarity: 'N' })).toEqual({
      tone: 23,
      type: RadioToneType.DCS,
    });
    expect(toneToRadioTone({ mode: 'dcs', code: 23 })).toEqual({
      tone: 23,
      type: RadioToneType.DCS,
    });
    expect(toneToRadioTone({ mode: 'dcs', code: 23, polarity: 'R' })).toEqual({
      tone: 23,
      type: RadioToneType.DCS,
      polarity: 'R',
    });
  });

  it('radioToneToMapTone maps omitted or N polarity to N and R to R', () => {
    expect(radioToneToMapTone({ tone: 23, type: RadioToneType.DCS })).toEqual({
      mode: 'dcs',
      code: 23,
      polarity: 'N',
    });
    expect(radioToneToMapTone({ tone: 23, type: RadioToneType.DCS, polarity: 'N' })).toEqual({
      mode: 'dcs',
      code: 23,
      polarity: 'N',
    });
    expect(radioToneToMapTone({ tone: 23, type: RadioToneType.DCS, polarity: 'R' })).toEqual({
      mode: 'dcs',
      code: 23,
      polarity: 'R',
    });
  });

  it('round-trips normal and reverse DCS through UV-5R tone words (reverseOffset 0x69)', () => {
    const map = singleRecordChannelMap();
    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: 'DCS',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 23, type: RadioToneType.DCS },
            transmitTone: { tone: 23, type: RadioToneType.DCS, polarity: 'R' },
          },
        },
      ],
      settings: {},
    };

    const contents = new Uint8Array(8192).fill(0xff);
    encodeRadioProgram(map, program, contents, memoryConfig);
    const decoded = decodeRadioProgram(map, contents, memoryConfig);
    const channel = decoded.channels[0].radioChannel;
    expect(typeof channel).toBe('object');
    if (typeof channel !== 'object') {
      return;
    }

    expect(channel.receiveTone).toEqual({ tone: 23, type: RadioToneType.DCS });
    expect(channel.transmitTone).toEqual({ tone: 23, type: RadioToneType.DCS, polarity: 'R' });

    const roundTrip = new Uint8Array(contents);
    encodeRadioProgram(map, { channels: decoded.channels, settings: {} }, roundTrip, memoryConfig);
    expect(roundTrip[8]).toBe(contents[8]);
    expect(roundTrip[9]).toBe(contents[9]);
    expect(roundTrip[10]).toBe(contents[10]);
    expect(roundTrip[11]).toBe(contents[11]);

    const again = decodeRadioProgram(map, roundTrip, memoryConfig);
    const againChannel = again.channels[0].radioChannel;
    if (typeof againChannel === 'object') {
      expect(againChannel.receiveTone).toEqual({ tone: 23, type: RadioToneType.DCS });
      expect(againChannel.transmitTone).toEqual({ tone: 23, type: RadioToneType.DCS, polarity: 'R' });
    }
  });

  it('round-trips normal and reverse DCS through UV-K5 split tone modes', () => {
    const ctcssList = [670, 885];
    const dcsList = [23, 25];
    const splitTones = {
      receive: { mode: 'rxToneType', code: 'rxToneCode' },
      transmit: { mode: 'txToneType', code: 'txToneCode' },
      ctcss: ctcssList,
      dcs: dcsList,
    };
    const uvk5Map: RadioMemoryMap = {
      channelBindings: {
        records: 'channels',
        receiveFrequency: 'rxFreq',
        transmitFrequency: 'offset',
        receiveTone: 'rxToneCode',
        transmitTone: 'txToneCode',
        splitTones,
      },
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 1,
          stride: 16,
          emptyWhen: { equals: 0xff },
          fields: [
            { id: 'rxFreq', type: 'u32', value: { kind: 'integer', scale: 10, min: 0 } },
            { id: 'offset', type: 'u32', value: { kind: 'integer', scale: 10, min: 0 } },
            { id: 'rxToneCode', type: 'u8', value: { kind: 'integer', min: 0 } },
            { id: 'txToneCode', type: 'u8', value: { kind: 'integer', min: 0 } },
            { id: 'txToneType', type: 'bits', width: 4, value: { kind: 'integer' } },
            { id: 'rxToneType', type: 'bits', width: 4, value: { kind: 'integer' } },
          ],
        },
      ],
    };
    const uvk5Memory: RadioMemoryConfig = {
      chunkSize: 16,
      addressSize: 2,
      addressEndianness: 'little',
      segments: { image: { startAddress: 0, endAddress: 15 } },
    };

    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: '',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 23, type: RadioToneType.DCS },
            transmitTone: { tone: 23, type: RadioToneType.DCS, polarity: 'R' },
          },
        },
      ],
      settings: {},
    };

    const contents = new Uint8Array(16).fill(0xff);
    encodeRadioProgram(uvk5Map, program, contents, uvk5Memory);
    expect(contents[8]).toBe(0);
    expect(contents[9]).toBe(0);
    expect(contents[10]).toBe((3 << 4) | 2);

    const decoded = decodeRadioProgram(uvk5Map, contents, uvk5Memory);
    const channel = decoded.channels[0].radioChannel;
    if (typeof channel !== 'object') {
      throw new Error('expected object channel');
    }
    expect(channel.receiveTone).toEqual({ tone: 23, type: RadioToneType.DCS });
    expect(channel.transmitTone).toEqual({ tone: 23, type: RadioToneType.DCS, polarity: 'R' });

    const roundTrip = new Uint8Array(contents);
    encodeRadioProgram(uvk5Map, decoded, roundTrip, uvk5Memory);
    expect(roundTrip).toEqual(contents);
  });

  it('Kenwood dcs-index encodes reverse polarity as normal without throwing', () => {
    const dcsList = [23, 25, 26];
    const kenwoodMap: RadioMemoryMap = {
      channelBindings: {
        records: 'channels',
        nameField: 'name',
        receiveFrequency: 'freq',
        transmitFrequency: 'offset',
        receiveTone: 'ctone',
        transmitTone: 'rtone',
      },
      structs: [
        {
          id: 'channels',
          seek: 0,
          count: 1,
          stride: 32,
          emptyWhen: { equals: 0xff },
          clearEmpty: true,
          fields: [
            { id: 'freq', type: 'u32', value: { kind: 'integer' } },
            { id: 'offset', type: 'u32', value: { kind: 'integer' } },
            { id: 'duplex', type: 'u8', value: { kind: 'enum', values: ['', '+', '-'] } },
            { id: 'tone_mode', type: 'u8', value: { kind: 'boolean' } },
            { id: 'ctcss_mode', type: 'u8', value: { kind: 'boolean' } },
            { id: 'dtcs_mode', type: 'u8', value: { kind: 'boolean' } },
            { id: 'dtcs_code', type: 'u8', value: { kind: 'dcs-index', values: dcsList } },
            { id: 'rtone', type: 'u8', value: { kind: 'ctcss-index', values: [885] } },
            { id: 'ctone', type: 'u8', value: { kind: 'ctcss-index', values: [885] } },
            { id: 'name', type: 'u8', value: { kind: 'ascii', length: 8, pad: 0 } },
          ],
        },
      ],
    };
    const kenwoodMemory: RadioMemoryConfig = {
      chunkSize: 32,
      addressSize: 2,
      addressEndianness: 'big',
      segments: { image: { startAddress: 0, endAddress: 31 } },
    };

    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: 'DCS',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 23, type: RadioToneType.DCS, polarity: 'R' },
            transmitTone: { tone: 23, type: RadioToneType.DCS, polarity: 'R' },
          },
        },
      ],
      settings: {},
    };

    const contents = new Uint8Array(32).fill(0xff);
    expect(() => encodeRadioProgram(kenwoodMap, program, contents, kenwoodMemory)).not.toThrow();

    const bag = programToChannelSettings(kenwoodMap, program);
    const record = (bag.channels as Record<string, unknown>[])[0] as { dtcs_code: unknown };
    expect(record.dtcs_code).toEqual({ mode: 'dcs', code: 23, polarity: 'R' });
  });
});

function singleRecordChannelMap(options?: { omitRecordsCount?: boolean; recordsCount?: number }): RadioMemoryMap {
  const channelsStruct = {
    id: 'channels',
    seek: 0,
    stride: 16,
    emptyWhen: { equals: 0xff },
    clearEmpty: true,
    fields: [
      { id: 'rxfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
      { id: 'txfreq', type: 'u8', value: { kind: 'lbcd', length: 4, scale: 10 } },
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
  } as const;

  if (!options?.omitRecordsCount) {
    Object.assign(channelsStruct, { count: options?.recordsCount ?? 1 });
  }

  return {
    channelBindings: {
      records: 'channels',
      names: 'names',
      nameField: 'name',
      receiveFrequency: 'rxfreq',
      transmitFrequency: 'txfreq',
      receiveTone: 'rxtone',
      transmitTone: 'txtone',
    },
    structs: [
      channelsStruct,
      {
        id: 'names',
        seek: 16,
        count: 1,
        stride: 16,
        emptyWhen: { equals: 0xff },
        clearEmpty: true,
        fields: [{ id: 'name', type: 'u8', value: { kind: 'ascii', length: 7 } }],
      },
      {
        id: 'settings',
        seek: 32,
        fields: [{ id: 'squelch', type: 'u8', value: { kind: 'integer', min: 0, max: 9 } }],
      },
    ],
  };
}

function writeLbcdFrequency(contents: Uint8Array, offset: number, hz: number): void {
  let word = Number.parseInt((hz / 10).toString(10), 16);
  for (let index = 0; index < 4; index += 1) {
    contents[offset + index] = word & 0xff;
    word >>= 8;
  }
}

describe('single-record channel structs (count 1)', () => {
  it('decodes a populated count:1 records struct into one channel', () => {
    const map = singleRecordChannelMap();
    const contents = new Uint8Array(256).fill(0xff);
    writeLbcdFrequency(contents, 0, 146_520_000);
    writeLbcdFrequency(contents, 4, 146_520_000);
    const name = 'SOLO';
    for (let index = 0; index < name.length; index += 1) {
      contents[16 + index] = name.charCodeAt(index);
    }

    const decoded = decodeRadioProgram(map, contents, memoryConfig);
    expect(decoded.channels).toHaveLength(1);
    expect(decoded.channels[0].channelNumber).toBe(0);
    const channel = decoded.channels[0].radioChannel;
    expect(typeof channel).toBe('object');
    if (typeof channel === 'object') {
      expect(channel.name).toBe('SOLO');
      expect(channel.receiveFrequency).toBe(146_520_000);
    }
  });

  it('decodes populated channel structs when records count is omitted', () => {
    const map = singleRecordChannelMap({ omitRecordsCount: true });
    const contents = new Uint8Array(256).fill(0xff);
    writeLbcdFrequency(contents, 0, 146_520_000);
    writeLbcdFrequency(contents, 4, 146_520_000);

    const channels = bindingsToChannels(map, decodeMemoryMap(map, contents, memoryConfig));
    expect(channels).toHaveLength(1);
  });

  it('decodes an empty count:1 records slot into zero channels', () => {
    const map = singleRecordChannelMap();
    const contents = new Uint8Array(256).fill(0xff);

    const decoded = decodeRadioProgram(map, contents, memoryConfig);
    expect(decoded.channels).toHaveLength(0);
  });

  it('round-trips encode without zeroing populated record bytes', () => {
    const map = singleRecordChannelMap();
    const contents = new Uint8Array(256).fill(0xff);
    writeLbcdFrequency(contents, 0, 146_520_000);
    writeLbcdFrequency(contents, 4, 146_520_000);
    const before = contents.slice(0, 16);

    const program: RadioProgram = {
      channels: [
        {
          channelNumber: 0,
          radioChannel: {
            name: 'ONE',
            receiveFrequency: Frequency(146_520_000),
            transmitFrequency: Frequency(146_520_000),
            receiveTone: { tone: 0, type: RadioToneType.CTCSS },
            transmitTone: { tone: 0, type: RadioToneType.CTCSS },
          },
        },
      ],
      settings: {},
    };

    encodeRadioProgram(map, program, contents, memoryConfig);
    expect(Array.from(contents.slice(0, 16))).not.toEqual(Array(16).fill(0));
    expect(Array.from(contents.slice(0, 8))).toEqual(Array.from(before.slice(0, 8)));
  });

  it('applies clearEmpty when encoding a cleared single-record channel', () => {
    const map = singleRecordChannelMap();
    const contents = new Uint8Array(256).fill(0xaa);
    writeLbcdFrequency(contents, 0, 146_520_000);

    const bag = programToChannelSettings(map, { channels: [], settings: {} });
    encodeMemoryMap(map, bag, contents, memoryConfig);
    expect(Array.from(contents.slice(0, 16))).toEqual(Array(16).fill(0xff));
  });

  it('round-trips names struct with count:1', () => {
    const map = singleRecordChannelMap();
    const contents = new Uint8Array(256).fill(0xff);
    writeLbcdFrequency(contents, 0, 146_520_000);
    writeLbcdFrequency(contents, 4, 146_520_000);
    const name = 'ALPHA';
    for (let index = 0; index < name.length; index += 1) {
      contents[16 + index] = name.charCodeAt(index);
    }

    const decoded = decodeRadioProgram(map, contents, memoryConfig);
    expect(decoded.channels[0].radioChannel).toMatchObject({ name: 'ALPHA' });

    encodeRadioProgram(map, decoded, contents, memoryConfig);
    const again = decodeRadioProgram(map, contents, memoryConfig);
    expect(again.channels[0].radioChannel).toMatchObject({ name: 'ALPHA' });
  });
});
