import type { ValidationResult } from './schema-validator.js';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pathError(path: string, message: string): string {
  return `${path}: ${message}`;
}

const PRESET_ALGORITHMS = new Set([
  'crc16-xmodem',
  'crc16-ibm-3740',
  'crc16-kermit',
  'crc16-modbus',
  'crc16-arc',
  'crc8-smbus',
  'sum8',
  'xor8',
]);

const PLACEHOLDER_PATTERN =
  /^\$(address|block|chunkSize|length)(:(u8|u16le|u16be|u24le|u24be|u32le|u32be))?([+-][0-9]+)?$/;
const VAR_PATTERN = /^\$var\.[A-Za-z0-9_]+(:u8|u16le|u16be|u24le|u24be|u32le|u32be)?$/;

function collectStringTokens(value: unknown, into: string[]): void {
  if (typeof value === 'string') {
    into.push(value);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringTokens(item, into);
    }
    return;
  }

  if (!isRecord(value)) {
    return;
  }

  for (const nested of Object.values(value)) {
    collectStringTokens(nested, into);
  }
}

function tokensInStep(step: unknown): string[] {
  const tokens: string[] = [];
  if (!isRecord(step)) {
    return tokens;
  }

  collectStringTokens(step.send, tokens);
  collectStringTokens(step.expect, tokens);
  collectStringTokens(step.failWhen, tokens);

  if (isRecord(step.read)) {
    collectStringTokens(step.read.send, tokens);
    collectStringTokens(step.read.expect, tokens);
    collectStringTokens(step.read.ack, tokens);
    collectStringTokens(step.read.verify, tokens);
  }

  if (isRecord(step.write)) {
    collectStringTokens(step.write.send, tokens);
    collectStringTokens(step.write.expect, tokens);
    collectStringTokens(step.write.verify, tokens);
  }

  return tokens;
}

function expectsPrefix(expect: unknown): boolean {
  return isRecord(expect) && 'prefix' in expect;
}

function stepUsesPrefixExpect(step: unknown): boolean {
  if (!isRecord(step)) {
    return false;
  }

  if (expectsPrefix(step.expect)) {
    return true;
  }

  if (isRecord(step.read) && expectsPrefix(step.read.expect)) {
    return true;
  }

  if (isRecord(step.write) && expectsPrefix(step.write.expect)) {
    return true;
  }

  return false;
}

function isMemoryStep(step: unknown): boolean {
  return isRecord(step) && ('read' in step || 'write' in step || 'catRead' in step || 'catWrite' in step);
}

function isExchangeStep(step: unknown): boolean {
  if (!isRecord(step)) {
    return false;
  }

  return (
    !('read' in step) &&
    !('write' in step) &&
    !('catRead' in step) &&
    !('catWrite' in step) &&
    ('send' in step || 'expect' in step || 'setBaudRate' in step)
  );
}

function extractNamesFromExchange(step: unknown): string[] {
  if (!isRecord(step) || !isRecord(step.extract)) {
    return [];
  }

  return Object.keys(step.extract);
}

function lintFraming(framing: unknown, errors: string[], warnings: string[]): void {
  if (!isRecord(framing) || !Array.isArray(framing.layout)) {
    return;
  }

  const layout = framing.layout;
  const allIds = new Set<string>();

  for (const field of layout) {
    if (isRecord(field) && typeof field.id === 'string') {
      allIds.add(field.id);
    }
  }

  const ids = new Set<string>();
  let payloadCount = 0;
  let hasLength = false;

  for (const [index, field] of layout.entries()) {
    if (!isRecord(field) || typeof field.id !== 'string' || typeof field.type !== 'string') {
      errors.push(pathError(`/framing/layout/${index}`, 'invalid field'));
      continue;
    }

    if (ids.has(field.id)) {
      errors.push(pathError(`/framing/layout/${index}/id`, `duplicate id ${field.id}`));
    }

    ids.add(field.id);

    if (field.type === 'payload') {
      payloadCount += 1;
    }

    if (field.type === 'length') {
      hasLength = true;
    }

    if (field.type === 'checksum' && isRecord(field.algorithm)) {
      if ('crc' in field.algorithm && isRecord(field.algorithm.crc)) {
        const width = field.algorithm.crc.width;
        if (typeof width === 'number' && width % 8 !== 0) {
          errors.push(pathError(`/framing/layout/${index}/algorithm/crc/width`, 'width must be a multiple of 8'));
        }
      } else if ('sum8' in field.algorithm) {
        // ok
      } else if (typeof field.algorithm === 'string' && !PRESET_ALGORITHMS.has(field.algorithm)) {
        errors.push(pathError(`/framing/layout/${index}/algorithm`, `unknown preset ${field.algorithm}`));
      }
    }

    if (field.type === 'checksum' && typeof field.algorithm === 'string' && !PRESET_ALGORITHMS.has(field.algorithm)) {
      errors.push(pathError(`/framing/layout/${index}/algorithm`, `unknown preset ${field.algorithm}`));
    }

    if (Array.isArray(field.covers)) {
      for (const coverId of field.covers) {
        if (typeof coverId === 'string' && !ids.has(coverId) && field.type === 'checksum') {
          // covers may reference fields defined later in layout order during lint - collect all ids first pass
        }
      }
    }

  }

  for (const [index, field] of layout.entries()) {
    if (!isRecord(field) || field.type !== 'length' || !Array.isArray(field.counts)) {
      continue;
    }

    for (const counted of field.counts) {
      if (typeof counted === 'string' && !allIds.has(counted)) {
        errors.push(pathError(`/framing/layout/${index}/counts`, `unknown field id ${counted}`));
      }
    }
  }

  if (payloadCount !== 1) {
    errors.push(pathError('/framing/layout', `expected exactly one payload field, found ${payloadCount}`));
  }

  for (const [index, field] of layout.entries()) {
    if (!isRecord(field) || !Array.isArray(field.covers)) {
      continue;
    }

    for (const coverId of field.covers) {
      if (typeof coverId === 'string' && !allIds.has(coverId)) {
        errors.push(pathError(`/framing/layout/${index}/covers`, `unknown field id ${coverId}`));
      }
    }
  }

  if (!hasLength) {
    const last = layout[layout.length - 1];
    if (!isRecord(last) || last.type !== 'const') {
      errors.push(
        pathError('/framing/layout', 'layout without length must end with a const field or use framed expect sizing'),
      );
    }
  }

  if (Array.isArray(framing.transforms)) {
    for (const [index, transform] of framing.transforms.entries()) {
      if (!isRecord(transform) || transform.type !== 'xor' || !Array.isArray(transform.covers)) {
        continue;
      }

      for (const coverId of transform.covers) {
        if (typeof coverId === 'string' && !allIds.has(coverId)) {
          errors.push(pathError(`/framing/transforms/${index}/covers`, `unknown field id ${coverId}`));
        }
      }
    }
  }

  void warnings;
}

function rangesOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA <= endB && startB <= endA;
}

function lintWriteSafety(config: JsonRecord, errors: string[]): void {
  const memoryConfig = config.memoryConfig;
  if (!isRecord(memoryConfig) || !isRecord(memoryConfig.segments)) {
    return;
  }

  const segments = memoryConfig.segments as JsonRecord;
  const protect = Array.isArray(memoryConfig.protect) ? memoryConfig.protect : [];

  const writeMemory = Array.isArray(config.writeMemory) ? config.writeMemory : [];

  for (const [stepIndex, step] of writeMemory.entries()) {
    if (!isRecord(step) || !isRecord(step.write)) {
      continue;
    }

    const write = step.write;
    const chunkSize =
      typeof write.chunkSize === 'number' ? write.chunkSize : typeof memoryConfig.chunkSize === 'number' ? memoryConfig.chunkSize : 0;
    const alignment = typeof write.alignment === 'number' ? write.alignment : undefined;
    const segmentNames = Array.isArray(write.segments) ? write.segments : [];

    for (const segmentName of segmentNames) {
      if (typeof segmentName !== 'string') {
        continue;
      }

      const segment = segments[segmentName];
      if (!isRecord(segment) || typeof segment.startAddress !== 'number' || typeof segment.endAddress !== 'number') {
        continue;
      }

      const { startAddress, endAddress } = segment;

      if (alignment !== undefined && alignment > 1) {
        if (startAddress % alignment !== 0 || (endAddress - startAddress + 1) % alignment !== 0) {
          errors.push(
            pathError(
              `/writeMemory/${stepIndex}/write/segments`,
              `segment ${segmentName} span must be a multiple of alignment ${alignment}`,
            ),
          );
        }
      }

      for (let address = startAddress; address <= endAddress; address += chunkSize) {
        const chunkEnd = Math.min(address + chunkSize - 1, endAddress);

        if (alignment !== undefined && alignment > 1) {
          const length = chunkEnd - address + 1;
          if (address % alignment !== 0 || length % alignment !== 0) {
            errors.push(
              pathError(
                `/writeMemory/${stepIndex}/write`,
                `chunk at 0x${address.toString(16)} length ${length} violates alignment ${alignment}`,
              ),
            );
          }
        }

        for (const [protectIndex, range] of protect.entries()) {
          if (!isRecord(range) || typeof range.startAddress !== 'number' || typeof range.endAddress !== 'number') {
            continue;
          }

          if (rangesOverlap(address, chunkEnd, range.startAddress, range.endAddress)) {
            errors.push(
              pathError(
                `/memoryConfig/protect/${protectIndex}`,
                `write plan touches protected range 0x${range.startAddress.toString(16)}–0x${range.endAddress.toString(16)}`,
              ),
            );
          }
        }
      }
    }
  }
}

function lintFirmwareAndExtract(config: JsonRecord, errors: string[]): void {
  const firmware = config.firmware;
  if (!isRecord(firmware) || typeof firmware.variable !== 'string') {
    return;
  }

  const variable = firmware.variable;
  const match = firmware.match;
  if (isRecord(match) && typeof match.regex === 'string' && typeof match.semver === 'string') {
    if (!match.regex.includes('(?<version>')) {
      errors.push(pathError('/firmware/match/regex', 'semver match requires a (?<version>...) named group'));
    }
  }

  if (isRecord(firmware.onMismatch) && firmware.onMismatch.write !== undefined && firmware.onMismatch.write !== 'refuse') {
    errors.push(pathError('/firmware/onMismatch/write', 'only refuse is allowed for write'));
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    if (steps.length === 0) {
      continue;
    }

    const extractedBeforeMemory = new Set<string>();
    let sawMemoryStep = false;
    let variableExtracted = false;

    for (const step of steps) {
      if (!sawMemoryStep && isExchangeStep(step)) {
        for (const name of extractNamesFromExchange(step)) {
          extractedBeforeMemory.add(name);
          if (name === variable) {
            variableExtracted = true;
          }
        }
      }

      if (isMemoryStep(step)) {
        if (!variableExtracted) {
          errors.push(
            pathError(
              `/${phase}`,
              `firmware.variable ${variable} must be extracted by an exchange before the first memory step`,
            ),
          );
        }

        sawMemoryStep = true;
      }
    }
  }
}

function lintPhaseTokens(
  config: JsonRecord,
  phase: 'readMemory' | 'writeMemory',
  errors: string[],
): void {
  const hasSession = isRecord(config.session);
  const extracted = new Set<string>();
  const steps = Array.isArray(config[phase]) ? config[phase] : [];

  for (const [stepIndex, step] of steps.entries()) {
    if (isExchangeStep(step)) {
      for (const name of extractNamesFromExchange(step)) {
        extracted.add(name);
      }
    }

    const tokens = tokensInStep(step);

    for (const token of tokens) {
      if (token === '$session' && !hasSession) {
        errors.push(pathError(`/${phase}/${stepIndex}`, '$session requires session config'));
      }

      if (VAR_PATTERN.test(token) || token.startsWith('$var.')) {
        const varName = token.slice('$var.'.length).split(':')[0] ?? '';
        if (!extracted.has(varName)) {
          errors.push(pathError(`/${phase}/${stepIndex}`, `$var.${varName} used before extract`));
        }
      }

      if (token.startsWith('$') && token !== '$data' && token !== '$session' && !token.startsWith('$var.')) {
        if (!PLACEHOLDER_PATTERN.test(token)) {
          errors.push(pathError(`/${phase}/${stepIndex}`, `invalid placeholder ${token}`));
        }
      }
    }

    const framedConfig = isRecord(config.framing);
    const stepFramed = isRecord(step)
      ? step.framed === true ||
        (isRecord(step.read) && step.read.framed === true) ||
        (isRecord(step.write) && step.write.framed === true) ||
        (step.framed !== false && framedConfig)
      : false;

    if (stepUsesPrefixExpect(step) && !stepFramed) {
      errors.push(pathError(`/${phase}/${stepIndex}`, 'prefix expect requires framing'));
    }
  }
}

function lintTokensAndSession(config: JsonRecord, errors: string[], warnings: string[]): void {
  lintPhaseTokens(config, 'readMemory', errors);
  lintPhaseTokens(config, 'writeMemory', errors);

  if (!isRecord(config.session) || typeof config.session.idleTimeoutMs !== 'number') {
    return;
  }

  const idle = config.session.idleTimeoutMs;
  const steps = [...(Array.isArray(config.readMemory) ? config.readMemory : []), ...(Array.isArray(config.writeMemory) ? config.writeMemory : [])];

  for (const step of steps) {
    if (!isRecord(step) || !isRecord(step.retry) || typeof step.retry.attempts !== 'number') {
      continue;
    }

    const attempts = step.retry.attempts;
    const delayMs = typeof step.retry.delayMs === 'number' ? step.retry.delayMs : 0;
    const timeout = typeof step.timeout === 'number' ? step.timeout : 5000;
    const budget = attempts * (timeout + delayMs);

    if (budget > idle) {
      warnings.push(`retry budget ${budget}ms may exceed session.idleTimeoutMs ${idle}ms`);
    }
  }
}

/**
 * Semantic checks for the radio protocol DSL that JSON Schema cannot express.
 */
export function protocolLintErrors(config: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isRecord(config)) {
    return { valid: false, errors: ['root: config must be an object'] };
  }

  if (isRecord(config.framing)) {
    lintFraming(config.framing, errors, warnings);
  }

  lintTokensAndSession(config, errors, warnings);
  lintFirmwareAndExtract(config, errors);
  lintWriteSafety(config, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  void warnings;
  return { valid: true };
}