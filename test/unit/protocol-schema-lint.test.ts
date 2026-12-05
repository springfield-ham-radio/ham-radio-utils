import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const base = {
  description: 'lint rule tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  memoryConfig: {
    addressEndianness: 'little' as const,
    addressSize: 2,
    chunkSize: 128,
    segments: { eeprom: { startAddress: 0, endAddress: 255 } },
  },
  readMemory: [{ send: ['0x01'], expect: { bytes: 1 } }],
  writeMemory: [{ send: ['0x02'], expect: '0x06' }],
  serialConfig: { baudRate: 38400 },
  settingsSchema: { channelSchema: {}, model: 'test-radio', settingsSchema: {} },
};

const framingWithLength = {
  layout: [
    { id: 'h', type: 'const', bytes: ['0xAB'] },
    { id: 'len', type: 'length', size: 1, counts: ['p'] },
    { id: 'p', type: 'payload' },
  ],
};

describe('protocol schema semantic lint', () => {
  it('rejects duplicate framing field id', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'dup', type: 'const', bytes: ['0x01'] },
          { id: 'dup', type: 'const', bytes: ['0x02'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
        ],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout/1/id: duplicate id dup');
  });

  it('rejects unknown length counts and checksum covers', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0xAB'] },
          { id: 'len', type: 'length', size: 1, counts: ['missing'] },
          { id: 'p', type: 'payload' },
          { id: 'c', type: 'checksum', algorithm: 'sum8', covers: ['ghost'] },
        ],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout/1/counts: unknown field id missing');
    expect(result.errors).toContain('/framing/layout/3/covers: unknown field id ghost');
  });

  it('rejects unknown transform covers', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0xAB'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
        ],
        transforms: [{ type: 'xor', covers: ['nope'], key: ['0x16'] }],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/transforms/0/covers: unknown field id nope');
  });

  it('rejects layout without a length field', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0xAB'] },
          { id: 'p', type: 'payload' },
          { id: 'e', type: 'const', bytes: ['0xCD'] },
        ],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout: layout must include a length field');
  });

  it('rejects $session without session config', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: framingWithLength,
      readMemory: [{ send: ['$session'], expect: { bytes: 1 } }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory/0: $session requires session config');
  });

  it('rejects $var used before extract in a later step', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: framingWithLength,
      readMemory: [
        { send: ['0x14'], expect: { bytes: 8 } },
        { send: ['$var.fw'], expect: '0x06' },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory/1: $var.fw used before extract');
  });

  it('rejects $var used in the same step as its extract', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: framingWithLength,
      readMemory: [
        {
          send: ['$var.fw', '0x14'],
          expect: { bytes: 8 },
          extract: { fw: { offset: 0, type: 'ascii' } },
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory/0: $var.fw used before extract');
  });

  it('requires config-level framing when prefix expect runs framed', () => {
    const validator = new SchemaValidator();

    const explicitFramed = validator.validateRadioProtocol({
      ...base,
      readMemory: [{ send: ['0x01'], expect: { prefix: ['0x02'] }, framed: true }],
    });
    expect(explicitFramed.valid).toBe(false);
    expect(explicitFramed.errors).toContain('/readMemory/0/expect: prefix expect requires config-level framing');

    const withConfig = validator.validateRadioProtocol({
      ...base,
      framing: framingWithLength,
      readMemory: [{ send: ['0x01'], expect: { prefix: ['0x02'] } }],
    });
    expect(withConfig.valid).toBe(true);
  });

  it('allows prefix expect when read.framed is false', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: framingWithLength,
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B'],
            expect: { prefix: ['0x1C'] },
            framed: false,
          },
        },
      ],
    });

    expect(result.valid).toBe(true);
  });

  it('rejects placeholders in layout const bytes, transform key, expect prefix and failWhen prefix', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['$session'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
        ],
        transforms: [{ type: 'xor', covers: ['p'], key: ['$data'] }],
      },
      session: { token: { length: 4, value: 'random' } },
      readMemory: [
        {
          send: ['0x14'],
          expect: { prefix: ['$address'] },
          failWhen: [{ prefix: ['$length'], message: 'bad' }],
        },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout/0/bytes/0: layout const bytes must be literal, not placeholders');
    expect(result.errors).toContain('/framing/transforms/0/key/0: transform key must be literal bytes, not placeholders');
    expect(result.errors).toContain('/readMemory/0/expect/prefix/0: prefix expect must use literal bytes, not placeholders');
    expect(result.errors).toContain('/readMemory/0/failWhen/0/prefix/0: prefix expect must use literal bytes, not placeholders');
  });
});