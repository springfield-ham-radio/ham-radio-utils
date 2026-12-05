import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const base = {
  description: 'write safety tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  memoryConfig: {
    addressEndianness: 'little',
    addressSize: 2,
    chunkSize: 128,
    segments: {
      channels: { startAddress: 0, endAddress: 3903 },
      calibration: { startAddress: 7424, endAddress: 8191 },
    },
    protect: [{ startAddress: 3888, endAddress: 3903, reason: 'AES key' }],
  },
  readMemory: [],
  serialConfig: { baudRate: 38400 },
  settingsSchema: { channelSchema: {}, model: 'test-radio', settingsSchema: {} },
};

describe('protocol schema write safety', () => {
  it('rejects write plan overlapping protect', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...base,
      writeMemory: [
        {
          write: {
            segments: ['channels'],
            send: ['0x1D', '$data'],
            expect: ['0x1E'],
            alignment: 8,
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors?.some((e) => e.includes('protect'))).toBe(true);
  });

  it('rejects segment span not multiple of alignment', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...base,
      memoryConfig: {
        ...base.memoryConfig,
        protect: [],
        segments: { data: { startAddress: 0, endAddress: 80 } },
      },
      writeMemory: [
        {
          write: {
            segments: ['data'],
            send: ['0x1D', '$data'],
            expect: ['0x1E'],
            alignment: 8,
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
  });
});