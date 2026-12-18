import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const base = {
  description: 'lint rule tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  minApiVersion: '18.8.0',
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

  it('rejects layout without a length field or footer terminator', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0xAB'] },
          { id: 'p', type: 'payload' },
          { id: 'c', type: 'checksum', algorithm: 'sum8', covers: ['p'] },
        ],
      },
      readMemory: [{ send: ['0x01'], expect: { prefix: ['0xAB'] } }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      '/framing/layout: layout without a length field must end in a const terminator or use only fixed-length expects on framed steps',
    );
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

  it('rejects prefix expect without framing when it would run unframed', () => {
    const validator = new SchemaValidator();

    const noFraming = validator.validateRadioProtocol({
      ...base,
      readMemory: [{ send: ['0x01'], expect: { prefix: ['0x02'] } }],
    });
    expect(noFraming.valid).toBe(false);
    expect(noFraming.errors).toContain('/readMemory/0/expect: prefix expect requires framing');

    const withConfig = validator.validateRadioProtocol({
      ...base,
      framing: framingWithLength,
      readMemory: [{ send: ['0x01'], expect: { prefix: ['0x02'] } }],
    });
    expect(withConfig.valid).toBe(true);
  });

  it('rejects prefix expect when read.framed is false', () => {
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

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory/0/read/expect: prefix expect requires framing');
  });

  it('rejects read.ack, write.verify and onError prefix expect without framing', () => {
    const validator = new SchemaValidator();
    const readAck = validator.validateRadioProtocol({
      ...base,
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B'],
            expect: ['$data'],
            ack: { send: ['0x06'], expect: { prefix: ['0x06'] } },
          },
        },
      ],
    });
    expect(readAck.valid).toBe(false);
    expect(readAck.errors).toContain('/readMemory/0/read/ack/expect: prefix expect requires framing');

    const writeVerify = validator.validateRadioProtocol({
      ...base,
      writeMemory: [
        {
          write: {
            segments: ['eeprom'],
            send: ['$data'],
            expect: '0x06',
            verify: { send: ['0x1B'], expect: { prefix: ['0x1C'] } },
          },
        },
      ],
    });
    expect(writeVerify.valid).toBe(false);
    expect(writeVerify.errors).toContain('/writeMemory/0/write/verify/expect: prefix expect requires framing');

    const onError = validator.validateRadioProtocol({
      ...base,
      onError: { readMemory: [{ send: ['E'], expect: { prefix: ['0x06'] } }] },
    });
    expect(onError.valid).toBe(false);
    expect(onError.errors).toContain('/onError/readMemory/0/expect: prefix expect requires framing');
  });

  it('rejects non-literal bytes in layout const, transform key, expect prefix and failWhen prefix', () => {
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
    expect(result.errors).toContain('/framing/layout/0/bytes/0: layout const bytes must be literal bytes');
    expect(result.errors).toContain('/framing/transforms/0/key/0: transform key must be literal bytes');
    expect(result.errors).toContain('/readMemory/0/expect/prefix/0: prefix expect must use literal bytes');
    expect(result.errors).toContain('/readMemory/0/failWhen/0/prefix/0: failWhen prefix must be literal bytes');
  });

  it('rejects multi-character and out-of-range hex literals like the driver', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['PR'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
        ],
      },
      readMemory: [{ send: ['0x14'], expect: { prefix: ['PR', '0x1FF'] } }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout/0/bytes/0: layout const bytes must be literal bytes');
    expect(result.errors).toContain('/readMemory/0/expect/prefix/0: prefix expect must use literal bytes');
    expect(result.errors).toContain('/readMemory/0/expect/prefix/1: prefix expect must use literal bytes');
  });

  it('allows $var in onError when extracted earlier in readMemory', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      readMemory: [{ send: ['0x14'], expect: { bytes: 2 }, extract: { fw: { offset: 0, type: 'u8' } } }],
      onError: { readMemory: [{ send: ['$var.fw'] }] },
    });

    expect(result.valid).toBe(true);
  });
});
