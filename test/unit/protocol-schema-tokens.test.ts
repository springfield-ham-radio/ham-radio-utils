import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const minimal = {
  description: 'token schema tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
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

  it('rejects invalid placeholder via lint', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...minimal,
      readMemory: [
        {
          send: ['$length:u12'],
          expect: '0x06',
        },
      ],
    });

    expect(result.valid).toBe(false);
  });
});