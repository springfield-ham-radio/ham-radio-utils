import { describe, expect, it } from 'vitest';
import { SchemaValidator } from '../../src/utils/schema-validator.js';

const base = {
  description: 'adr 0014 lint tests',
  id: { manufacturer: 'Test', model: 'test-radio', name: 'Test' },
  version: '1.0.0',
  memoryConfig: {
    addressEndianness: 'little' as const,
    addressSize: 2,
    chunkSize: 16,
    segments: { eeprom: { startAddress: 0, endAddress: 255 } },
  },
  readMemory: [{ send: ['0x01'], expect: { bytes: 1 } }],
  writeMemory: [{ send: ['0x02'], expect: '0x06' }],
  serialConfig: { baudRate: 38400 },
  settingsSchema: { channelSchema: {}, model: 'test-radio', settingsSchema: {} },
};

const footerFraming = {
  layout: [
    { id: 'h', type: 'const', bytes: ['0xFE'] },
    { id: 'p', type: 'payload' },
    { id: 'footer', type: 'const', bytes: ['0xFD'] },
  ],
};

describe('protocol schema ADR 0014 lint', () => {
  it('accepts lengthless framing when framed steps use fixed-length token array expects', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0xAB'] },
          { id: 'p', type: 'payload' },
          { id: 'c', type: 'checksum', algorithm: 'sum8', covers: ['p'] },
        ],
      },
      readMemory: [
        {
          read: {
            segments: ['eeprom'],
            send: ['0x1B'],
            expect: ['0x06', '$address:u16le'],
          },
        },
      ],
    });

    expect(result.valid).toBe(true);
  });

  it('accepts footer-terminated framing without a length field', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: footerFraming,
    });

    expect(result.valid).toBe(true);
  });

  it('rejects checksum self-coverage', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0x01'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
          { id: 'c', type: 'checksum', algorithm: 'sum8', covers: ['p', 'c'] },
        ],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/layout/3/covers: checksum covers must not include the checksum field id');
  });

  it('rejects non-contiguous xor covers', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0x01'] },
          { id: 'len', type: 'length', size: 1, counts: ['p', 't'] },
          { id: 'p', type: 'payload' },
          { id: 'g', type: 'const', bytes: ['0x02'] },
          { id: 't', type: 'const', bytes: ['0x03'] },
        ],
        transforms: [{ type: 'xor', covers: ['p', 't'], key: ['0xaa'] }],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/framing/transforms/0/covers: xor covers must be contiguous in layout order');
  });

  it('validates custom crc hex width and catalogue check', () => {
    const validator = new SchemaValidator();

    const badPoly = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0x01'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
          {
            id: 'c',
            type: 'checksum',
            algorithm: {
              crc: {
                width: 16,
                poly: '0x110221',
                init: '0x0000',
                refIn: false,
                refOut: false,
                xorOut: '0x0000',
              },
            },
            covers: ['p'],
          },
        ],
      },
    });
    expect(badPoly.valid).toBe(false);
    expect(badPoly.errors).toContain('/framing/layout/3/algorithm/crc/poly: hex value does not fit in 16 bits');

    const badCheck = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: {
        layout: [
          { id: 'h', type: 'const', bytes: ['0x01'] },
          { id: 'len', type: 'length', size: 1, counts: ['p'] },
          { id: 'p', type: 'payload' },
          {
            id: 'c',
            type: 'checksum',
            algorithm: {
              crc: {
                width: 16,
                poly: '0x1021',
                init: '0x0000',
                refIn: false,
                refOut: false,
                xorOut: '0x0000',
                check: '0x0000',
              },
            },
            covers: ['p'],
          },
        ],
      },
    });
    expect(badCheck.valid).toBe(false);
    expect(badCheck.errors).toContain('/framing/layout/3/algorithm/crc/check: custom crc check value failed catalogue self-test');
  });

  it('rejects until expect on framed steps', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: footerFraming,
      readMemory: [{ send: ['0x01'], expect: { until: '0x0D' } }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory/0/expect: until expect is not allowed on framed steps');
  });

  it('rejects firmware variable extracted more than once', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      firmware: { variable: 'fw', label: 'Stock', match: { prefix: 'fw' } },
      readMemory: [
        { send: ['0x01'], expect: { bytes: 4 }, extract: { fw: { offset: 0, type: 'u8' } } },
        { send: ['0x02'], expect: { bytes: 4 }, extract: { fw: { offset: 0, type: 'u8' } } },
        { read: { segments: ['eeprom'], send: ['0x1b'], expect: ['$data'] } },
      ],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory: firmware.variable fw must be extracted by exactly one exchange before the first memory step');
  });

  it('rejects invalid firmware regex and semver range', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      firmware: {
        variable: 'fw',
        label: 'Stock',
        match: { regex: '[unclosed', semver: 'not-a-range' },
      },
      readMemory: [{ send: ['0x01'], expect: { bytes: 8 }, extract: { fw: { offset: 0, type: 'ascii' } } }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/firmware/match/regex: invalid regular expression');
    expect(result.errors).toContain('/firmware/match/semver: invalid semver range');
  });

  it('rejects retry attempts outside 1..10', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: footerFraming,
      readMemory: [{ send: ['0x01'], expect: { bytes: 1 }, retry: { attempts: 11 } }],
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/readMemory/0/attempts: retry attempts must be an integer between 1 and 10');
  });

  it('rejects protect ranges outside defined segments', () => {
    const validator = new SchemaValidator();
    const result = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      memoryConfig: {
        ...base.memoryConfig,
        protect: [{ startAddress: 300, endAddress: 350, reason: 'oob' }],
      },
    });

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('/memoryConfig/protect/0: range 0x12c–0x15e is not within a defined segment');
  });

  it('enforces minApiVersion floor for ADR features and keeps legacy configs valid', () => {
    const validator = new SchemaValidator();

    const missing = validator.validateRadioProtocol({
      ...base,
      framing: footerFraming,
    });
    expect(missing.valid).toBe(false);
    expect(missing.errors).toContain('/minApiVersion: required and must be >= 18.8.0 when using ADR 0014 features');

    const tooOld = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.7.0',
      framing: footerFraming,
    });
    expect(tooOld.valid).toBe(false);
    expect(tooOld.errors).toContain('/minApiVersion: must be >= 18.8.0 when using ADR 0014 features');

    const floor = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.8.0',
      framing: footerFraming,
    });
    expect(floor.valid).toBe(true);

    const newer = validator.validateRadioProtocol({
      ...base,
      minApiVersion: '18.9.1',
      framing: footerFraming,
    });
    expect(newer.valid).toBe(true);

    const legacy = validator.validateRadioProtocol({
      description: 'legacy uv5r style',
      id: { manufacturer: 'Test', model: 'uv5r', name: 'UV-5R' },
      version: '1.0.0',
      memoryConfig: base.memoryConfig,
      readMemory: [{ send: ['0x01'], expect: { bytes: 1 } }],
      writeMemory: [{ send: ['0x02'], expect: '0x06' }],
      serialConfig: { baudRate: 38400 },
      settingsSchema: { channelSchema: {}, model: 'uv5r', settingsSchema: {} },
    });
    expect(legacy.valid).toBe(true);
  });
});
