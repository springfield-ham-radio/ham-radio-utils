import { describe, expect, it } from 'vitest';
import type { RadioMemoryConfig, RadioMemoryMap } from '@springfield/ham-radio-api';
import { decodeMemoryMap, encodeMemoryMap } from '../../src/memory/memory-map-codec.js';
import {
  collectChannelMemoryMapUiFields,
  collectMemoryMapUiFields,
  collectMemoryMapUiGroups,
  displayUnitsToStored,
  formatMemoryMapFieldValue,
  memoryMapStorageOffset,
  storedUnitsToDisplay,
} from '../../src/memory/memory-map-ui.js';

const sampleMap: RadioMemoryMap = {
  version: '1.0.0',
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
      count: 2,
      stride: 16,
      fields: [
        {
          id: 'rxfreq',
          type: 'u8',
          value: { kind: 'lbcd', length: 4 },
        },
        {
          id: 'lowpower',
          type: 'bits',
          width: 2,
          value: { kind: 'integer', min: 0, max: 3 },
          ui: { group: 'channel', label: 'Power', widget: 'select' },
        },
        {
          id: 'wide',
          type: 'bits',
          width: 1,
          value: { kind: 'boolean' },
          ui: { group: 'channel', label: 'Mode', widget: 'switch' },
        },
        {
          id: 'scode',
          type: 'bits',
          width: 4,
          value: { kind: 'integer', min: 0, max: 15 },
          ui: { group: 'channel', label: 'PTT ID', widget: 'integer' },
        },
      ],
    },
    {
      id: 'names',
      seek: '0x1000',
      count: 2,
      stride: 16,
      fields: [{ id: 'name', type: 'u8', value: { kind: 'ascii', length: 7 } }],
    },
    {
      id: 'settings',
      seek: '0x0E20',
      fields: [
        {
          id: 'squelch',
          type: 'u8',
          value: { kind: 'integer', min: 0, max: 9 },
          ui: { group: 'basic', label: 'Squelch', widget: 'integer', subgroup: 'receive' },
        },
        {
          id: 'timeout',
          type: 'u8',
          value: { kind: 'integer', min: 0, max: 10 },
          ui: { group: 'basic', label: 'Timeout', widget: 'integer', subgroup: 'timer' },
        },
        {
          id: 'calibration',
          type: 'u8',
          value: { kind: 'integer', min: 0, max: 255 },
          ui: { group: 'service', label: 'Calibration', widget: 'integer' },
        },
      ],
    },
  ],
};

describe('collectMemoryMapUiFields', () => {
  it('skips channel-bound structs', () => {
    const fields = collectMemoryMapUiFields(sampleMap);
    expect(fields.map((field) => field.fieldId)).toEqual(['squelch', 'timeout', 'calibration']);
  });

  it('tags profiled struct fields, keeps dot paths, and omits the index label suffix', () => {
    const memoryMap: RadioMemoryMap = {
      structs: [
        {
          id: 'pm0',
          seek: 0,
          count: 6,
          fields: [
            {
              id: 'pf1key',
              type: 'u8',
              value: { kind: 'integer', min: 0, max: 20 },
              ui: { group: 'pm', label: 'PF1 key', widget: 'select' },
            },
          ],
        },
        {
          id: 'pttid',
          seek: '0x1000',
          count: 2,
          fields: [
            {
              id: 'code',
              type: 'u8',
              value: { kind: 'integer', min: 0, max: 9 },
              ui: { group: 'ptt', label: 'PTT ID', widget: 'integer' },
            },
          ],
        },
      ],
      profiles: [
        {
          id: 'pm',
          label: 'Programmable Memory',
          structs: ['pm0'],
          slots: ['PM0 (OFF)', 'PM1', 'PM2', 'PM3', 'PM4', 'PM5'],
        },
      ],
    };

    const fields = collectMemoryMapUiFields(memoryMap);
    const profiled = fields.filter((field) => field.structId === 'pm0');
    const other = fields.filter((field) => field.structId === 'pttid');

    expect(profiled.map((field) => field.path)).toEqual([
      'pm0.0.pf1key',
      'pm0.1.pf1key',
      'pm0.2.pf1key',
      'pm0.3.pf1key',
      'pm0.4.pf1key',
      'pm0.5.pf1key',
    ]);
    expect(profiled.every((field) => field.profileId === 'pm')).toBe(true);
    expect(profiled.map((field) => field.ui.label)).toEqual([
      'PF1 key',
      'PF1 key',
      'PF1 key',
      'PF1 key',
      'PF1 key',
      'PF1 key',
    ]);

    expect(other.map((field) => field.path)).toEqual(['pttid.0.code', 'pttid.1.code']);
    expect(other.every((field) => field.profileId === undefined)).toBe(true);
    expect(other.map((field) => field.ui.label)).toEqual(['PTT ID 1', 'PTT ID 2']);
  });

  it('keeps the index label suffix and omits profileId when profiles are absent', () => {
    const memoryMap: RadioMemoryMap = {
      structs: [
        {
          id: 'pm0',
          seek: 0,
          count: 2,
          fields: [
            {
              id: 'pf1key',
              type: 'u8',
              value: { kind: 'integer', min: 0, max: 20 },
              ui: { group: 'pm', label: 'PF1 key', widget: 'select' },
            },
          ],
        },
      ],
    };

    const fields = collectMemoryMapUiFields(memoryMap);

    expect(fields.map((field) => field.path)).toEqual(['pm0.0.pf1key', 'pm0.1.pf1key']);
    expect(fields.every((field) => field.profileId === undefined)).toBe(true);
    expect(fields.map((field) => field.ui.label)).toEqual(['PF1 key 1', 'PF1 key 2']);
  });
});

describe('collectChannelMemoryMapUiFields', () => {
  it('returns channel settings fields with ui, not RadioChannel-bound fields', () => {
    const fields = collectChannelMemoryMapUiFields(sampleMap);
    expect(fields.map((field) => field.fieldId)).toEqual(['lowpower', 'wide', 'scode']);
    expect(fields[0]?.ui.label).toBe('Power');
  });
});

describe('formatMemoryMapFieldValue', () => {
  it('formats power, mode, and scode for display', () => {
    const [power, mode, scode] = collectChannelMemoryMapUiFields(sampleMap);

    expect(formatMemoryMapFieldValue(0, power!)).toBe('High');
    expect(formatMemoryMapFieldValue(1, power!)).toBe('Low');
    expect(formatMemoryMapFieldValue(true, mode!)).toBe('Wide');
    expect(formatMemoryMapFieldValue(false, mode!)).toBe('Narrow');
    expect(formatMemoryMapFieldValue(0, scode!)).toBe('1');
    expect(formatMemoryMapFieldValue(15, scode!)).toBe('16');
  });
});

describe('collectMemoryMapUiGroups', () => {
  it('uses declared group metadata and order, skipping empty groups', () => {
    const grouped = collectMemoryMapUiGroups({
      ...sampleMap,
      groups: [
        {
          id: 'service',
          label: 'Service Settings',
          icon: 'i-lucide-wrench',
          warning: {
            title: 'Service calibration values',
            description: 'Change only with appropriate test equipment.',
          },
        },
        { id: 'basic', label: 'Basic Settings', icon: 'i-lucide-sliders-horizontal' },
        { id: 'empty', label: 'Unused' },
      ],
    });

    expect(grouped.map((group) => group.id)).toEqual(['service', 'basic']);
    expect(grouped[0]?.label).toBe('Service Settings');
    expect(grouped[0]?.icon).toBe('i-lucide-wrench');
    expect(grouped[0]?.warning?.title).toBe('Service calibration values');
    expect(grouped[0]?.fields.map((field) => field.fieldId)).toEqual(['calibration']);
    expect(grouped[0]?.groups).toEqual([]);
    expect(grouped[1]?.fields.map((field) => field.fieldId)).toEqual(['squelch', 'timeout']);
    expect(grouped[1]?.groups.map((subgroup) => subgroup.id)).toEqual(['receive', 'timer']);
  });

  it('title-cases undeclared group ids when no groups are declared', () => {
    const grouped = collectMemoryMapUiGroups(sampleMap);
    expect(grouped.map((group) => ({ id: group.id, label: group.label }))).toEqual([
      { id: 'basic', label: 'Basic' },
      { id: 'service', label: 'Service' },
    ]);
  });

  it('uses declared sub-groups as panel sections and title-cases undeclared ones', () => {
    const grouped = collectMemoryMapUiGroups({
      ...sampleMap,
      groups: [
        {
          id: 'basic',
          label: 'Basic Settings',
          groups: [{ id: 'timer', label: 'Timers' }],
        },
      ],
    });

    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.groups.map((subgroup) => ({ id: subgroup.id, label: subgroup.label }))).toEqual([
      { id: 'timer', label: 'Timers' },
      { id: 'receive', label: 'Receive' },
    ]);
    expect(grouped[0]?.groups[0]?.fields.map((field) => field.fieldId)).toEqual(['timeout']);
    expect(grouped[0]?.groups[1]?.fields.map((field) => field.fieldId)).toEqual(['squelch']);
  });

  it('sorts section fields by ui.order without changing declaration order as the default', () => {
    const grouped = collectMemoryMapUiGroups({
      version: '1.0.0',
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [
            {
              id: 'vhf_enable',
              type: 'u8',
              value: { kind: 'boolean' },
              ui: { group: 'other', label: 'VHF TX Enabled', widget: 'switch', subgroup: 'limits', order: 1 },
            },
            {
              id: 'vhf_lower',
              type: 'u8',
              value: { kind: 'integer' },
              ui: { group: 'other', label: 'VHF Lower', widget: 'integer', subgroup: 'limits', order: 3 },
            },
            {
              id: 'uhf_enable',
              type: 'u8',
              value: { kind: 'boolean' },
              ui: { group: 'other', label: 'UHF TX Enabled', widget: 'switch', subgroup: 'limits', order: 2 },
            },
          ],
        },
      ],
      groups: [{ id: 'other', label: 'Other Settings', groups: [{ id: 'limits', label: 'Band Limits' }] }],
    } as RadioMemoryMap);

    expect(grouped[0]?.groups[0]?.fields.map((field) => field.fieldId)).toEqual([
      'vhf_enable',
      'uhf_enable',
      'vhf_lower',
    ]);
  });
});

const megahertzScale = 1_000_000;
const upperOffsetHz = -1_000_000;

describe('memory map display storage offset helpers', () => {
  it('should convert Kenwood-style upper limits for display and encode', () => {
    expect(storedUnitsToDisplay(174_000_000, megahertzScale, upperOffsetHz)).toBe(173);
    expect(storedUnitsToDisplay(470_000_000, megahertzScale, upperOffsetHz)).toBe(469);
    expect(displayUnitsToStored(173, megahertzScale, upperOffsetHz)).toBe(174_000_000);
    expect(displayUnitsToStored(469, megahertzScale, upperOffsetHz)).toBe(470_000_000);
  });

  it('should round fractional megahertz steps in stored hertz', () => {
    expect(displayUnitsToStored(173.1, megahertzScale, upperOffsetHz)).toBe(174_100_000);

    const display = 173 + 0.1;
    expect(displayUnitsToStored(display, megahertzScale, upperOffsetHz)).toBe(174_100_000);
  });

  it('should shift stored min and max into display bounds', () => {
    const minStored = 136_000_000;
    const maxStored = 174_000_000;

    expect(storedUnitsToDisplay(minStored, megahertzScale, 0)).toBe(136);
    expect(storedUnitsToDisplay(maxStored, megahertzScale, upperOffsetHz)).toBe(173);
  });

  it('should treat a zero offset like plain scale division', () => {
    expect(storedUnitsToDisplay(88_100_000, megahertzScale, 0)).toBe(88.1);
    expect(displayUnitsToStored(88.1, megahertzScale, 0)).toBe(88_100_000);
    expect(storedUnitsToDisplay(88_100_000, megahertzScale, memoryMapStorageOffset({}))).toBe(88.1);
  });

  it('should default scale to 1 when only storageOffset is set', () => {
    expect(storedUnitsToDisplay(10, undefined, 2)).toBe(12);
    expect(displayUnitsToStored(12, undefined, 2)).toBe(10);
  });
});

describe('collectMemoryMapUiFields storageOffset', () => {
  it('should copy storageOffset on the collected ui object', () => {
    const memoryMap: RadioMemoryMap = {
      structs: [
        {
          id: 'progVfo',
          seek: 0,
          fields: [
            {
              id: 'upperLimitHz',
              type: 'u32',
              value: { kind: 'integer', min: 136_000_000, max: 174_000_000 },
              ui: {
                group: 'other',
                label: 'VHF upper',
                widget: 'integer',
                scale: megahertzScale,
                unit: 'MHz',
                storageOffset: upperOffsetHz,
              },
            },
          ],
        },
      ],
    };

    const [field] = collectMemoryMapUiFields(memoryMap);

    expect(field?.ui.storageOffset).toBe(upperOffsetHz);
    expect(field?.ui.scale).toBe(megahertzScale);
  });
});

describe('memory map codec with ui.storageOffset', () => {
  const memoryConfig: RadioMemoryConfig = {
    chunkSize: 64,
    addressSize: 2,
    addressEndianness: 'little',
    segments: { settings: { startAddress: 0, endAddress: 255 } },
  };

  const offsetMap: RadioMemoryMap = {
    structs: [
      {
        id: 'progVfo',
        seek: 0,
        fields: [
          {
            id: 'upperLimitHz',
            type: 'u32',
            value: { kind: 'integer', min: 0, max: 999_999_999 },
            ui: {
              group: 'other',
              label: 'Upper',
              widget: 'integer',
              scale: megahertzScale,
              storageOffset: upperOffsetHz,
            },
          },
        ],
      },
    ],
  };

  it('should leave u32 EEPROM bytes unchanged when ui carries storageOffset', () => {
    const contents = new Uint8Array(256);
    const stored = 174_000_000;

    encodeMemoryMap(offsetMap, { progVfo: { upperLimitHz: stored } }, contents, memoryConfig);

    const before = contents.slice(0, 4);
    const decoded = decodeMemoryMap(offsetMap, contents, memoryConfig);

    encodeMemoryMap(offsetMap, decoded, contents, memoryConfig);

    expect(contents.slice(0, 4)).toEqual(before);
    expect(decoded.progVfo).toEqual({ upperLimitHz: stored });
  });
});
