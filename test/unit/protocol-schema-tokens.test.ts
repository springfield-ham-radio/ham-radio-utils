import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const minimal = {
  description: 'token schema tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  minApiVersion: '18.8.0',
  memoryConfig: {
    addressEndianness: 'little',
    addressSize: 2,
    chunkSize: 16,
    segments: { eeprom: { startAddress: 0, endAddress: 255 } },
  },
  readMemory: [],
  writeMemory: [],
  serialConfig: { baudRate: 9600 },
  settingsSchema: { channelSchema: {}, model: 'test-radio', settingsSchema: {} },
};

const framingWithLength = {
  layout: [
    { id: 'h', type: 'const', bytes: ['0xAB'] },
    { id: 'len', type: 'length', size: 1, counts: ['p'] },
    { id: 'p', type: 'payload' },
  ],
};

describe('protocol schema typed tokens', () => {
  it('accepts typed length and address placeholders', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...minimal,
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B', '$address:u16le', '$length:u16le+8'],
            expect: ['0x1C', '$length:u16le+4', '$data'],
          },
        },
      ],
    });

    expect(result.valid).toBe(true);
  });

  it('accepts typed $var suffix u16le after extract', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...minimal,
      framing: framingWithLength,
      readMemory: [
        {
          send: ['0x14'],
          expect: { bytes: 8 },
          extract: { fw: { offset: 0, type: 'u16le' } },
        },
        { send: ['$var.fw:u16le'], expect: '0x06' },
      ],
    });

    expect(result.valid).toBe(true);
  });

  it('rejects invalid $length type suffix at schema layer', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...minimal,
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['$length:u12'],
            expect: ['$data'],
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors?.some((e) => e.includes('/readMemory/0/read/send/0'))).toBe(true);
  });
});
