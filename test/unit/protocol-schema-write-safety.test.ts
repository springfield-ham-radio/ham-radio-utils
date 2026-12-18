import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const base = {
  description: 'write safety tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  minApiVersion: '18.8.0',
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
  it('rejects write plan overlapping protect with one error per range', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...base,
      memoryConfig: { ...base.memoryConfig, chunkSize: 8 },
      writeMemory: [
        {
          write: {
            segments: ['channels'],
            send: ['0x1D', '$data'],
            expect: ['0x1E'],
          },
        },
      ],
    });

    expect(result.valid).toBe(false);
    const protectErrors = result.errors?.filter((e) => e.startsWith('/writeMemory/0:')) ?? [];
    expect(protectErrors).toHaveLength(1);
    expect(protectErrors[0]).toBe(
      '/writeMemory/0: chunk at 0xf30 overlaps protected range 0xf30–0xf3f',
    );
  });

  it('accepts write when skip covers the protected range', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...base,
      memoryConfig: {
        ...base.memoryConfig,
        chunkSize: 16,
        segments: { all: { startAddress: 0, endAddress: 0x1fff } },
        protect: [{ startAddress: 0x1e00, endAddress: 0x1fff, reason: 'cal' }],
      },
      writeMemory: [
        {
          write: {
            segments: ['all'],
            send: ['0x1D', '$data'],
            expect: ['0x1E'],
            skip: [{ startAddress: 0x1e00, endAddress: 0x1fff }],
          },
        },
      ],
    });

    expect(result.valid).toBe(true);
  });

  it('rejects non-skipped chunk violating alignment', () => {
    const validator = new SchemaValidator();

    const result = validator.validateRadioProtocol({
      ...base,
      memoryConfig: {
        ...base.memoryConfig,
        protect: [],
        chunkSize: 16,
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
    expect(result.errors).toContain('/writeMemory/0/write: chunk at 0x50 length 1 violates alignment 8');
  });
});
