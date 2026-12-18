import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const minimal = {
  description: 'framing schema tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  minApiVersion: '18.8.0',
  memoryConfig: {
    addressEndianness: 'little',
    addressSize: 2,
    chunkSize: 128,
    segments: { eeprom: { startAddress: 0, endAddress: 255 } },
  },
  readMemory: [{ send: ['0x01'], expect: { bytes: 1 } }],
  writeMemory: [{ send: ['0x02'], expect: '0x06' }],
  serialConfig: { baudRate: 38400 },
  settingsSchema: { channelSchema: {}, model: 'test-radio', settingsSchema: {} },
};

const quanshengFraming = {
  layout: [
    { id: 'header', type: 'const', bytes: ['0xAB', '0xCD'] },
    { id: 'len', type: 'length', size: 2, endianness: 'little', counts: ['payload'] },
    { id: 'payload', type: 'payload' },
    {
      id: 'crc',
      type: 'checksum',
      algorithm: 'crc16-xmodem',
      endianness: 'little',
      covers: ['payload'],
    },
    { id: 'footer', type: 'const', bytes: ['0xDC', '0xBA'] },
  ],
  transforms: [
    {
      type: 'xor',
      covers: ['payload', 'crc'],
      key: ['0x16', '0x6C'],
    },
  ],
  decode: { verifyChecksum: false, resync: 'header', maxFrameBytes: 256 },
};

describe('protocol schema framing', () => {
  it('accepts Quansheng framing layout', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...minimal,
      framing: quanshengFraming,
      session: { token: { length: 4, value: 'random' } },
    });

    expect(result.valid).toBe(true);
  });

  it('rejects two payload fields via lint', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...minimal,
      framing: {
        layout: [
          { id: 'len', type: 'length', size: 1, counts: ['a'] },
          { id: 'a', type: 'payload' },
          { id: 'b', type: 'payload' },
        ],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout: expected exactly one payload field, found 2');
  });

  it('rejects extract on read ack at schema layer', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...minimal,
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B'],
            expect: ['0x1C', '$data'],
            ack: {
              send: ['0x06'],
              expect: '0x06',
              extract: { foo: { offset: 0, type: 'ascii' } },
            },
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors?.some((e) => e.includes('/readMemory/0/read/ack'))).toBe(true);
  });
});
