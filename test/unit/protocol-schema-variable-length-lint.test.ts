import { describe, expect, it } from 'vitest';
import { protocolLintErrors } from '../../src/utils/protocol-lint.js';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const base = {
  description: 'variable-length lint',
  id: { manufacturer: 'Test', model: 'test', name: 'Test' },
  version: '1.0.0',
  memoryConfig: {
    addressEndianness: 'little' as const,
    addressSize: 2,
    chunkSize: 64,
    segments: { eeprom: { startAddress: 0, endAddress: 255 } },
  },
  readMemory: [{ send: ['0x01'], expect: { bytes: 1 } }],
  writeMemory: [{ send: ['0x02'], expect: '0x06' }],
  serialConfig: { baudRate: 38400 },
  settingsSchema: { channelSchema: {}, model: 'test', settingsSchema: {} },
};

describe('protocol schema variable-length exchange lint', () => {
  const variableLengthStep = {
    send: ['V', '0x01'],
    expect: ['V', '0x01', '$length', '$data'],
    extract: { firmwareVersion: { offset: 0, type: 'ascii' } },
  };

  it('requires minApiVersion 18.14.0 for the unframed pattern', () => {
    const config = {
      ...base,
      readMemory: [variableLengthStep, ...base.readMemory],
    };
    expect(protocolLintErrors({ ...config, minApiVersion: '18.13.0' }).valid).toBe(false);
    expect(protocolLintErrors({ ...config, minApiVersion: '18.14.0' }).valid).toBe(true);
    expect(
      new SchemaValidator().validateRadioProtocol({
        ...base,
        minApiVersion: '18.14.0',
        readMemory: [variableLengthStep],
      }).valid,
    ).toBe(true);
  });

  it('ignores onError and read ack exchanges', () => {
    const withOnError = {
      ...base,
      minApiVersion: '18.8.0',
      onError: {
        readMemory: [{ send: ['V'], expect: ['V', '0x01', '$length', '$data'] }],
      },
    };
    expect(protocolLintErrors(withOnError).valid).toBe(true);

    const withAck = {
      ...base,
      minApiVersion: '18.8.0',
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x01'],
            expect: ['0x02', '$data'],
            ack: { send: ['0x03'], expect: ['V', '$length', '$data'] },
          },
        },
      ],
      writeMemory: base.writeMemory,
    };
    expect(protocolLintErrors(withAck).valid).toBe(true);
  });

  it('requires at least one literal before $length', () => {
    const noLiterals = {
      ...base,
      minApiVersion: '18.13.0',
      readMemory: [{ send: ['V'], expect: ['$length', '$data'] }],
    };
    expect(protocolLintErrors(noLiterals).valid).toBe(true);
  });
});
