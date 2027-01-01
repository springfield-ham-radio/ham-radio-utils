import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const fixtureDirectory = join(dirname(fileURLToPath(import.meta.url)), '../fixtures');

describe('memory-map schema groups', () => {
  it('accepts a memory map that declares settings groups', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      version: '1.0.0',
      description: 'Example',
      groups: [
        {
          id: 'basic',
          label: 'Basic Settings',
          icon: 'i-lucide-sliders-horizontal',
          groups: [{ id: 'receive', label: 'Receive' }],
        },
        {
          id: 'service',
          label: 'Service Settings',
          warning: {
            title: 'Service calibration values',
            description: 'Change only with appropriate test equipment.',
          },
        },
      ],
      structs: [
        {
          id: 'settings',
          seek: '0x0E20',
          fields: [
            {
              id: 'squelch',
              type: 'u8',
              value: { kind: 'integer', min: 0, max: 9 },
              ui: {
                group: 'basic',
                subgroup: 'receive',
                label: 'Squelch',
                widget: 'integer',
                description: 'How strong a signal must be before the speaker opens.',
                menu: { number: 0, code: 'SQL' },
              },
            },
          ],
        },
      ],
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects a settings group that is missing a label', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [{ id: 'squelch', type: 'u8' }],
        },
      ],
      groups: [{ id: 'basic' }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toBeInstanceOf(Array);
    expect(result.errors!.some((error) => error.includes('label'))).toBe(true);
  });

  it('accepts an optional ui.section radio menu group name', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [
            {
              id: 'beep',
              type: 'u8',
              ui: {
                group: 'basic',
                section: 'Sound',
                label: 'Beep',
                widget: 'switch',
              },
            },
          ],
        },
      ],
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects an empty ui.section', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [
            {
              id: 'beep',
              type: 'u8',
              ui: {
                group: 'basic',
                section: '',
                label: 'Beep',
                widget: 'switch',
              },
            },
          ],
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toBeInstanceOf(Array);
    expect(result.errors!.some((error) => error.includes('section'))).toBe(true);
  });

  it('accepts an optional ui.sectionOrder of zero or greater', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [
            {
              id: 'beep',
              type: 'u8',
              ui: {
                group: 'basic',
                section: 'Sound',
                sectionOrder: 0,
                label: 'Beep',
                widget: 'switch',
              },
            },
          ],
        },
      ],
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects a negative ui.sectionOrder', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [
            {
              id: 'beep',
              type: 'u8',
              ui: {
                group: 'basic',
                sectionOrder: -1,
                label: 'Beep',
                widget: 'switch',
              },
            },
          ],
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toBeInstanceOf(Array);
    expect(result.errors!.some((error) => error.includes('sectionOrder'))).toBe(true);
  });

  it('accepts ascii and dtmf choices that store the character string', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'aprs',
          seek: '0x1367',
          fields: [
            {
              id: 'symbol',
              type: 'u8',
              value: {
                kind: 'ascii',
                length: 2,
                pad: 0,
                choices: [
                  { label: 'Radio', value: '\\Y' },
                  { label: 'RV', value: '/R' },
                ],
              },
              ui: { group: 'aprs', label: 'Icon', widget: 'select' },
            },
            {
              id: 'code',
              type: 'u8',
              value: {
                kind: 'dtmf',
                length: 5,
                choices: [{ label: 'None', value: '' }],
              },
            },
          ],
        },
      ],
    });

    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects an empty choice list, a blank label, and an extra choice property', () => {
    const validator = new SchemaValidator();
    const field = (choices: unknown) => ({
      structs: [
        {
          id: 'aprs',
          seek: 0,
          fields: [
            {
              id: 'symbol',
              type: 'u8',
              value: { kind: 'ascii', length: 2, choices },
            },
          ],
        },
      ],
    });

    expect(validator.validateMemoryMap(field([])).valid).toBe(false);
    expect(validator.validateMemoryMap(field([{ label: '', value: '\\Y' }])).valid).toBe(false);
    expect(validator.validateMemoryMap(field([{ label: 'Radio', value: '\\Y', code: 1 }])).valid).toBe(false);
  });

  it('validates the TH-D74 settings map, including menu 501 icon choices', () => {
    const validator = new SchemaValidator();
    const memoryMap = JSON.parse(readFileSync(join(fixtureDirectory, 'th-d74-settings.json'), 'utf8')) as {
      structs: Array<{ id: string; fields: Array<{ id: string; value?: { choices?: Array<{ label: string; value: string }> } }> }>;
    };

    const result = validator.validateMemoryMap(memoryMap);

    expect(result.valid, result.errors?.join('; ')).toBe(true);

    const icon = memoryMap.structs.find((struct) => struct.id === 'aprsIcon')?.fields.find((field) => field.id === 'symbol');
    expect(icon?.value?.choices?.find((choice) => choice.label === 'Radio')?.value).toBe('\\Y');
    expect(icon?.value?.choices?.find((choice) => choice.label === 'RV')?.value).toBe('/R');
  });

  it('accepts optional ui scale, unit, and step for display formatting', () => {
    const validator = new SchemaValidator();

    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [
            {
              id: 'rxFreq',
              type: 'u32',
              value: { kind: 'integer', min: 0, max: 999_999_999 },
              ui: {
                group: 'basic',
                label: 'Receive frequency',
                widget: 'integer',
                scale: 1_000_000,
                unit: 'MHz',
                step: 0.1,
              },
            },
          ],
        },
      ],
    });

    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('accepts optional ui storageOffset for display formatting', () => {
    const validator = new SchemaValidator();

    for (const storageOffset of [-1_000_000, 0, 1_000_000]) {
      const result = validator.validateMemoryMap({
        structs: [
          {
            id: 'settings',
            seek: 0,
            fields: [
              {
                id: 'upperLimitHz',
                type: 'u32',
                value: { kind: 'integer', min: 0, max: 999_999_999 },
                ui: {
                  group: 'basic',
                  label: 'Upper limit',
                  widget: 'integer',
                  scale: 1_000_000,
                  unit: 'MHz',
                  storageOffset,
                },
              },
            ],
          },
        ],
      });

      expect(result.valid, result.errors?.join('; ')).toBe(true);
    }
  });

  it('rejects invalid ui scale, unit, step, and unknown ui keys', () => {
    const validator = new SchemaValidator();
    const baseUi = {
      group: 'basic',
      label: 'Receive frequency',
      widget: 'integer' as const,
    };
    const field = (ui: Record<string, unknown>) => ({
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: [{ id: 'rxFreq', type: 'u32', ui: { ...baseUi, ...ui } }],
        },
      ],
    });

    expect(validator.validateMemoryMap(field({ scale: 0 })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ scale: -1 })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ step: 0 })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ step: -0.1 })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ unit: '' })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ scale: '1000000' })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ storageOffset: '-1000000' })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ extra: true })).valid).toBe(false);
  });
});

describe('memory-map schema struct ui', () => {
  const validator = new SchemaValidator();
  const structWithUi = (ui: Record<string, unknown>) => ({
    structs: [
      {
        id: 'settings',
        seek: 0,
        ui,
        fields: [{ id: 'squelch', type: 'u8' }],
      },
    ],
  });

  it('accepts a struct with ui.label and ui.group', () => {
    const result = validator.validateMemoryMap(structWithUi({ label: 'Programmable Memory', group: 'pm' }));

    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects an empty ui.label, a non-string label or group, and an unknown ui key', () => {
    expect(validator.validateMemoryMap(structWithUi({ label: '' })).valid).toBe(false);
    expect(validator.validateMemoryMap(structWithUi({ label: 1 })).valid).toBe(false);
    expect(validator.validateMemoryMap(structWithUi({ group: 1 })).valid).toBe(false);
    expect(validator.validateMemoryMap(structWithUi({ extra: true })).valid).toBe(false);
  });
});

describe('memory-map schema integer value scale', () => {
  const validator = new SchemaValidator();
  const baseStruct = {
    structs: [
      {
        id: 'channels',
        seek: 0,
        fields: [
          {
            id: 'rxFreq',
            type: 'u32',
            value: { kind: 'integer', min: 0, max: 999_999_999 },
          },
        ],
      },
    ],
  };

  it('accepts positive numeric scale on integer value kind', () => {
    for (const scale of [10, 0.5]) {
      const map = {
        ...baseStruct,
        structs: [
          {
            ...baseStruct.structs[0],
            fields: [
              {
                ...baseStruct.structs[0].fields[0],
                value: { kind: 'integer', min: 0, scale },
              },
            ],
          },
        ],
      };
      const result = validator.validateMemoryMap(map);
      expect(result.valid, result.errors?.join('; ')).toBe(true);
    }
  });

  it('rejects invalid integer scale and unknown integer value keys', () => {
    const field = (value: Record<string, unknown>) => ({
      structs: [
        {
          id: 'channels',
          seek: 0,
          fields: [{ id: 'rxFreq', type: 'u32', value: { kind: 'integer', min: 0, ...value } }],
        },
      ],
    });

    expect(validator.validateMemoryMap(field({ scale: 0 })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ scale: -1 })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ scale: '10' })).valid).toBe(false);
    expect(validator.validateMemoryMap(field({ extra: true })).valid).toBe(false);
  });
});

describe('memory-map schema splitTones bindings', () => {
  const validator = new SchemaValidator();
  const splitTones = {
    receive: { mode: 'rxToneType', code: 'rxToneCode' },
    transmit: { mode: 'txToneType', code: 'txToneCode' },
    ctcss: [670, 693, 719],
    dcs: [23, 25, 26],
  };
  const baseMap = {
    structs: [
      {
        id: 'channels',
        seek: 0,
        fields: [{ id: 'rxFreq', type: 'u32', value: { kind: 'integer', scale: 10 } }],
      },
    ],
    channelBindings: {
      records: 'channels',
      receiveFrequency: 'rxFreq',
      transmitFrequency: 'txFreq',
      receiveTone: 'rxToneCode',
      transmitTone: 'txToneCode',
      splitTones,
    },
  };

  it('accepts splitTones with optional mode overrides', () => {
    expect(validator.validateMemoryMap(baseMap).valid, 'splitTones without overrides').toBe(true);

    const result = validator.validateMemoryMap({
      ...baseMap,
      channelBindings: {
        ...baseMap.channelBindings,
        splitTones: {
          ...splitTones,
          noneMode: 0,
          ctcssMode: 1,
          dcsMode: 2,
          reverseDcsMode: 3,
        },
      },
    });
    expect(result.valid, result.errors?.join('; ')).toBe(true);
  });

  it('rejects missing splitTones parts, invalid modes, and unknown keys', () => {
    const withoutReceive = { ...splitTones };
    delete (withoutReceive as { receive?: unknown }).receive;
    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: { ...baseMap.channelBindings, splitTones: withoutReceive },
      }).valid,
    ).toBe(false);

    const withoutDcs = { ...splitTones };
    delete (withoutDcs as { dcs?: unknown }).dcs;
    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: { ...baseMap.channelBindings, splitTones: withoutDcs },
      }).valid,
    ).toBe(false);

    for (const key of ['transmit', 'ctcss'] as const) {
      const without = { ...splitTones };
      delete (without as Record<string, unknown>)[key];
      expect(
        validator.validateMemoryMap({
          ...baseMap,
          channelBindings: { ...baseMap.channelBindings, splitTones: without },
        }).valid,
      ).toBe(false);
    }

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: { ...splitTones, ctcss: [88.5] },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: { ...splitTones, ctcssMode: 1.5 },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: { ...splitTones, dcs: [] },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: {
            ...splitTones,
            receive: { mode: '', code: 'rxToneCode' },
          },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: { ...splitTones, noneMode: -1 },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: { ...splitTones, receive: { mode: 'rxToneType', code: 'rxToneCode', extra: true } },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: {
          ...baseMap.channelBindings,
          splitTones: { ...splitTones, unknown: true },
        },
      }).valid,
    ).toBe(false);

    expect(
      validator.validateMemoryMap({
        ...baseMap,
        channelBindings: { ...baseMap.channelBindings, unknownBinding: true },
      }).valid,
    ).toBe(false);
  });
});

describe('memory-map schema profiles', () => {
  const validator = new SchemaValidator();
  const baseStructs = [
    {
      id: 'pm0',
      seek: 0,
      count: 6,
      fields: [
        {
          id: 'pf1key',
          type: 'u8',
          ui: { group: 'pm', label: 'PF1 key', widget: 'select', profileId: 'pm' },
        },
      ],
    },
    {
      id: 'pmNames',
      seek: '0x1000',
      count: 5,
      fields: [{ id: 'pmname', type: 'u8', value: { kind: 'ascii', length: 8 } }],
    },
  ];

  it('accepts a minimal profiles array and ui.profileId', () => {
    const result = validator.validateMemoryMap({
      structs: baseStructs,
      profiles: [
        {
          id: 'pm',
          label: 'Programmable Memory',
          structs: ['pm0'],
          slots: ['PM0 (OFF)', 'PM1', 'PM2', 'PM3', 'PM4', 'PM5'],
        },
      ],
    });

    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('accepts a full profile with activeField and nameSource', () => {
    const result = validator.validateMemoryMap({
      structs: baseStructs,
      profiles: [
        {
          id: 'pm',
          label: 'Programmable Memory',
          structs: ['pm0', 'pmNames'],
          slots: ['PM0 (OFF)', 'PM1', 'PM2', 'PM3', 'PM4', 'PM5'],
          activeField: 'block1.pmrecall',
          nameSource: { struct: 'pmNames', field: 'pmname', startIndex: 1 },
        },
      ],
    });

    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects invalid profile shapes', () => {
    const withProfile = (profile: Record<string, unknown>) => ({
      structs: baseStructs,
      profiles: [profile],
    });
    const validProfile = {
      id: 'pm',
      label: 'Programmable Memory',
      structs: ['pm0'],
      slots: ['PM0 (OFF)'],
    };

    expect(validator.validateMemoryMap(withProfile({ ...validProfile, id: undefined })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, label: undefined })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, structs: undefined })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, slots: undefined })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, id: '' })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, structs: [] })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, slots: [] })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, structs: [''] })).valid).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, extra: true })).valid).toBe(false);
    expect(
      validator.validateMemoryMap(
        withProfile({
          ...validProfile,
          nameSource: { struct: 'pmNames', field: 'pmname' },
        }),
      ).valid,
    ).toBe(false);
    expect(
      validator.validateMemoryMap(
        withProfile({
          ...validProfile,
          nameSource: { struct: 'pmNames', field: 'pmname', startIndex: -1 },
        }),
      ).valid,
    ).toBe(false);
    expect(
      validator.validateMemoryMap(
        withProfile({
          ...validProfile,
          nameSource: { struct: 'pmNames', field: 'pmname', startIndex: 1.5 },
        }),
      ).valid,
    ).toBe(false);
    expect(
      validator.validateMemoryMap(
        withProfile({
          ...validProfile,
          nameSource: { struct: '', field: 'pmname', startIndex: 0 },
        }),
      ).valid,
    ).toBe(false);
    expect(
      validator.validateMemoryMap(
        withProfile({
          ...validProfile,
          nameSource: { struct: 'pmNames', field: 'pmname', startIndex: 1, extra: true },
        }),
      ).valid,
    ).toBe(false);
    expect(validator.validateMemoryMap(withProfile({ ...validProfile, activeField: '' })).valid).toBe(false);
  });

  it('rejects an empty ui.profileId', () => {
    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'pm0',
          seek: 0,
          fields: [
            {
              id: 'pf1key',
              type: 'u8',
              ui: { group: 'pm', label: 'PF1 key', widget: 'select', profileId: '' },
            },
          ],
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors!.some((error) => error.includes('profileId'))).toBe(true);
  });

  it('rejects duplicate profile ids and unknown struct ids', () => {
    const duplicate = validator.validateMemoryMap({
      structs: baseStructs,
      profiles: [
        {
          id: 'pm',
          label: 'Programmable Memory',
          structs: ['pm0'],
          slots: ['PM0 (OFF)'],
        },
        {
          id: 'pm',
          label: 'Other',
          structs: ['pmNames'],
          slots: ['PM1'],
        },
      ],
    });

    expect(duplicate.valid).toBe(false);
    expect(duplicate.errors!.some((error) => error.includes('duplicate profile id'))).toBe(true);

    const unknown = validator.validateMemoryMap({
      structs: baseStructs,
      profiles: [
        {
          id: 'pm',
          label: 'Programmable Memory',
          structs: ['missing'],
          slots: ['PM0 (OFF)'],
        },
      ],
    });

    expect(unknown.valid).toBe(false);
    expect(unknown.errors!.some((error) => error.includes('struct "missing" not found'))).toBe(true);
  });
});

describe('memory-map schema menu layout', () => {
  function menuLayoutMap(overrides?: { groups?: unknown[]; fields?: unknown[] }) {
    return {
      structs: [
        {
          id: 'settings',
          seek: 0,
          fields: overrides?.fields ?? [
            {
              id: 'modeA',
              type: 'u8',
              ui: {
                group: 'display',
                label: 'Mode A',
                widget: 'select',
                menu: { number: 10 },
              },
            },
            {
              id: 'modeB',
              type: 'u8',
              ui: {
                group: 'display',
                subgroup: 'modes',
                label: 'Mode B',
                widget: 'select',
                menu: { number: 10 },
              },
            },
          ],
        },
      ],
      groups: overrides?.groups ?? [
        {
          id: 'display',
          label: 'Display',
          layout: 'menu',
          menuItems: [
            { number: 10, label: 'CH Mode Display' },
            { number: 12, label: 'Language', placeholder: 'notDecoded' },
          ],
        },
      ],
    };
  }

  it('accepts a valid menu layout group', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(menuLayoutMap());
    expect(result.valid).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('rejects menuItems when layout is not menu', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(
      menuLayoutMap({
        groups: [
          {
            id: 'display',
            label: 'Display',
            menuItems: [{ number: 1, label: 'Item' }],
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors!.some((error) => error.includes('menuItems') && error.includes('layout'))).toBe(true);
  });

  it('rejects an unknown layout value', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(
      menuLayoutMap({
        groups: [
          {
            id: 'display',
            label: 'Display',
            layout: 'grid',
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors!.some((error) => error.includes('layout'))).toBe(true);
  });

  it('rejects an unknown menuItems placeholder value', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(
      menuLayoutMap({
        groups: [
          {
            id: 'display',
            label: 'Display',
            layout: 'menu',
            menuItems: [{ number: 12, label: 'Language', placeholder: 'missing' }],
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors!.some((error) => error.includes('placeholder'))).toBe(true);
  });

  it('rejects duplicate menuItems numbers in one group', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(
      menuLayoutMap({
        groups: [
          {
            id: 'display',
            label: 'Display',
            layout: 'menu',
            menuItems: [
              { number: 10, label: 'CH Mode Display' },
              { number: 10, label: 'Duplicate' },
            ],
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors!.some((error) => error.includes('display') && error.includes('duplicate menuItems number 10'))).toBe(
      true,
    );
  });

  it('rejects a placeholder menuItems number that matches a field in the group', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(
      menuLayoutMap({
        groups: [
          {
            id: 'display',
            label: 'Display',
            layout: 'menu',
            menuItems: [{ number: 10, label: 'CH Mode Display', placeholder: 'notDecoded' }],
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(
      result.errors!.some(
        (error) => error.includes('display') && error.includes('placeholder') && error.includes('number 10'),
      ),
    ).toBe(true);
  });

  it('rejects a menuItems label entry with no matching field in the group', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap(
      menuLayoutMap({
        groups: [
          {
            id: 'display',
            label: 'Display',
            layout: 'menu',
            menuItems: [{ number: 99, label: 'Orphan item' }],
          },
        ],
        fields: [
          {
            id: 'modeA',
            type: 'u8',
            ui: { group: 'display', label: 'Mode A', widget: 'select', menu: { number: 10 } },
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
    expect(
      result.errors!.some(
        (error) => error.includes('display') && error.includes('no matching field') && error.includes('number 99'),
      ),
    ).toBe(true);
  });
});

describe('memory-map schema paged fields', () => {
  const pagedMap = {
    pageTable: { segment: 'mainConfig', pageSize: 4096, tagOffset: 4095 },
    structs: [
      {
        id: 'channels',
        seek: '0x12010',
        count: 2,
        stride: 48,
        firstGroup: { size: 1, pad: 0 },
        groupSize: 2,
        groupPad: 0,
        countFrom: '0x12000',
        emptyWhen: { offset: 19, equals: [0, 255] },
        fields: [{ id: 'rxTone', type: 'u16', value: { kind: 'bcd-tone' } }],
      },
    ],
  };

  it('accepts paged-only fields when pageTable is set', () => {
    const validator = new SchemaValidator();
    expect(validator.validateMemoryMap(pagedMap).valid).toBe(true);
  });

  it.each([
    ['firstGroup', { firstGroup: { size: 1, pad: 0 }, groupSize: 2 }],
    ['countFrom', { countFrom: '0x12000' }],
    ['emptyWhen.offset', { emptyWhen: { offset: 0, equals: 255 } }],
    ['list emptyWhen.equals', { emptyWhen: { equals: [0, 255] } }],
    ['bcd-tone', { fields: [{ id: 'rxTone', type: 'u16', value: { kind: 'bcd-tone' } }] }],
    ['typed countFrom', { countFrom: { seek: '0x12000', type: 'u8' } }],
    ['field count', { fields: [{ id: 'm', type: 'u16', count: 4, value: { kind: 'integer' } }] }],
  ])('rejects %s without pageTable', (_label, extra) => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap({
      structs: [
        {
          id: 'channels',
          seek: 0,
          fields: [{ id: 'name', type: 'u8', value: { kind: 'ascii', length: 8 } }],
          ...extra,
        },
      ],
    });
    expect(result.valid).toBe(false);
  });

  it('rejects zoneBindings without pageTable', () => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap({
      structs: [{ id: 'zones', seek: 0, fields: [{ id: 'name', type: 'u8', value: { kind: 'ascii', length: 8 } }] }],
      zoneBindings: { records: 'zones', membersField: 'members', memberCountField: 'memberCount' },
    });
    expect(result.valid).toBe(false);
  });

  it.each([
    ['count on bits', { fields: [{ id: 'm', type: 'bits', width: 1, count: 2, value: { kind: 'integer' } }] }],
    ['count on enum', { fields: [{ id: 'm', type: 'u8', count: 2, value: { kind: 'enum', values: ['A'] } }] }],
    ['count without value', { fields: [{ id: 'm', type: 'u16', count: 2 }] }],
    ['countFrom type u32', { countFrom: { seek: 0, type: 'u32' } }],
  ])('rejects %s with pageTable', (_label, extra) => {
    const validator = new SchemaValidator();
    const result = validator.validateMemoryMap({
      ...pagedMap,
      structs: [{ id: 'row', seek: 0, fields: [{ id: 'n', type: 'u8' }], ...extra }],
    });
    expect(result.valid).toBe(false);
  });

  const dm32ZonesStruct = {
    id: 'zones',
    seek: '0x5C010',
    count: 250,
    stride: 145,
    firstGroup: { size: 28, pad: 20 },
    groupSize: 28,
    groupPad: 36,
    countFrom: { seek: '0x5C000', type: 'u8' },
    emptyWhen: { offset: 0, equals: [0, 255] },
    fields: [
      { id: 'name', type: 'u8', value: { kind: 'ascii', length: 11 } },
      { id: '_pad', type: 'u8', reserved: true, value: { kind: 'ascii', length: 5 } },
      { id: 'memberCount', type: 'u8', value: { kind: 'integer' } },
      { id: 'members', type: 'u16', count: 64, value: { kind: 'integer' } },
    ],
  };

  it('accepts DM-32UV zones struct, zoneBindings and displayNumberOffset', () => {
    const validator = new SchemaValidator();
    const map = {
      pageTable: { segment: 'mainConfig', pageSize: 4096, tagOffset: 4095 },
      channelBindings: {
        records: 'channels',
        receiveFrequency: 'rx',
        transmitFrequency: 'tx',
        receiveTone: 'rxt',
        transmitTone: 'txt',
        displayNumberOffset: 1,
      },
      structs: [dm32ZonesStruct, { id: 'channels', seek: 0, fields: [{ id: 'rx', type: 'u8' }] }],
      zoneBindings: {
        records: 'zones',
        nameField: 'name',
        membersField: 'members',
        memberCountField: 'memberCount',
        memberIndexBase: 1,
      },
    };
    expect(validator.validateMemoryMap(map).valid).toBe(true);
  });

  it('accepts memory-map.md banks fragment', () => {
    const validator = new SchemaValidator();
    expect(
      validator.validateMemoryMap({
        pageTable: { segment: 'main', pageSize: 4096, tagOffset: 4095 },
        structs: [
          {
            id: 'banks',
            seek: '0x6000',
            count: 12,
            stride: 40,
            fields: [
              { id: 'name', type: 'u8', value: { kind: 'ascii', length: 7 } },
              { id: 'memberCount', type: 'u8', value: { kind: 'integer' } },
              { id: 'slots', type: 'u16', count: 16, value: { kind: 'integer' } },
            ],
          },
        ],
        zoneBindings: {
          records: 'banks',
          membersField: 'slots',
          memberCountField: 'memberCount',
          memberIndexBase: 1,
        },
      }).valid,
    ).toBe(true);
  });

  it('accepts displayNumberOffset without pageTable', () => {
    const validator = new SchemaValidator();
    expect(
      validator.validateMemoryMap({
        structs: [{ id: 'channels', seek: 0, fields: [{ id: 'rx', type: 'u8' }] }],
        channelBindings: {
          records: 'channels',
          receiveFrequency: 'rx',
          transmitFrequency: 'tx',
          receiveTone: 'rxt',
          transmitTone: 'txt',
          displayNumberOffset: 1,
        },
      }).valid,
    ).toBe(true);
  });
});
