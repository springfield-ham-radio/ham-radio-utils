import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const minimal = {
  description: 'firmware schema tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  minApiVersion: '18.8.0',
  memoryConfig: {
    addressEndianness: 'little',
    addressSize: 2,
    chunkSize: 128,
    segments: { eeprom: { startAddress: 0, endAddress: 255 } },
  },
  serialConfig: { baudRate: 38400 },
  settingsSchema: { channelSchema: {}, model: 'test-radio', settingsSchema: {} },
  firmware: {
    variable: 'firmwareVersion',
    label: 'Stock',
    match: { prefix: 'k5_2.01.' },
  },
};

describe('protocol schema firmware gate', () => {
  it('requires extract before first read step', () => {
    const validator = new SchemaValidator();

    const missing = validator.validateRadioProtocol({
      ...minimal,
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B'],
            expect: ['$data'],
          },
        },
      ],
      writeMemory: [],
    });

    expect(missing.valid).toBe(false);
    expect(missing.errors).toContain(
      '/readMemory: firmware.variable firmwareVersion must be extracted by exactly one exchange before the first memory step',
    );

    const ok = validator.validateRadioProtocol({
      ...minimal,
      readMemory: [
        {
          send: ['0x14'],
          expect: { prefix: ['0x15'] },
          extract: { firmwareVersion: { offset: 4, type: 'ascii', trim: 'nul' } },
        },
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B'],
            expect: ['$data'],
          },
        },
      ],
      writeMemory: [],
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0xAB'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
        ],
      },
    });

    expect(ok.valid).toBe(true);
  });

  it('rejects regex semver without version group', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...minimal,
      firmware: {
        ...minimal.firmware,
        match: { regex: 'F4HWN v(\\d+\\.\\d+\\.\\d+)', semver: '>=7.0.0 <7.1.0' },
      },
      readMemory: [
        {
          send: ['0x14'],
          extract: { firmwareVersion: { offset: 0, type: 'ascii' } },
          expect: { bytes: 40 },
        },
      ],
      writeMemory: [],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/firmware/match/regex: semver match requires a (?<version>...) named group');
  });
});
