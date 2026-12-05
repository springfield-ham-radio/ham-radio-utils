import type { ValidationResult } from './schema-validator.js';

type JsonRecord = Record<string, unknown>;

const HEX_BYTE = /^0x[0-9a-f]{1,2}$/i;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pathError(path: string, message: string): string {
  return `${path}: ${message}`;
}

/** Matches driver `parseLiteralByte`: number 0–255, 0xHH hex, or one non-$ character. */
function isLiteralByteToken(token: unknown): boolean {
  if (typeof token === 'number') {
    return token >= 0 && token <= 255;
  }
  if (typeof token !== 'string') {
    return false;
  }
  if (HEX_BYTE.test(token)) {
    return true;
  }
  return token.length === 1 && !token.startsWith('$');
}

function fallbackFramed(primary: unknown, fallback: unknown): unknown {
  return primary !== undefined ? primary : fallback;
}

/** Driver PR 56: framed only when config has `framing` and effective `framed !== false`. */
function runsFramed(hasConfigFraming: boolean, effectiveFramed: unknown): boolean {
  return hasConfigFraming && effectiveFramed !== false;
}

function expectsPrefix(expect: unknown): boolean {
  return isRecord(expect) && 'prefix' in expect;
}

function prefixArray(expect: unknown): unknown[] | undefined {
  return isRecord(expect) && Array.isArray(expect.prefix) ? expect.prefix : undefined;
}

type ByteSiteKind = 'layout-const' | 'transform-key' | 'expect-prefix' | 'failWhen-prefix';

function lintByteTokens(tokens: unknown, path: string, kind: ByteSiteKind, errors: string[]): void {
  if (!Array.isArray(tokens)) {
    return;
  }

  const message =
    kind === 'layout-const'
      ? 'layout const bytes must be literal bytes'
      : kind === 'transform-key'
        ? 'transform key must be literal bytes'
        : kind === 'failWhen-prefix'
          ? 'failWhen prefix must be literal bytes'
          : 'prefix expect must use literal bytes';

  for (const [index, token] of tokens.entries()) {
    if (!isLiteralByteToken(token)) {
      errors.push(pathError(`${path}/${index}`, message));
    }
  }
}

type PrefixVisit = { expectPath: string; expect: unknown; framed: unknown };

function prefixVisitsForExchange(step: JsonRecord, base: string): PrefixVisit[] {
  return [{ expectPath: `${base}/expect`, expect: step.expect, framed: step.framed }];
}

function prefixVisitsForReadWrite(step: JsonRecord, base: string): PrefixVisit[] {
  const visits: PrefixVisit[] = [];

  if (isRecord(step.read)) {
    const read = step.read;
    visits.push({ expectPath: `${base}/read/expect`, expect: read.expect, framed: read.framed });
    if (isRecord(read.ack)) {
      visits.push({
        expectPath: `${base}/read/ack/expect`,
        expect: read.ack.expect,
        framed: fallbackFramed(read.ack.framed, read.framed),
      });
    }
  }

  if (isRecord(step.write)) {
    const write = step.write;
    visits.push({ expectPath: `${base}/write/expect`, expect: write.expect, framed: write.framed });
    if (isRecord(write.verify)) {
      visits.push({ expectPath: `${base}/write/verify/expect`, expect: write.verify.expect, framed: write.framed });
    }
  }

  return visits;
}

function lintPrefixAndLiteralSites(step: unknown, base: string, hasConfigFraming: boolean, errors: string[]): void {
  if (!isRecord(step)) {
    return;
  }

  const visits = isExchangeStep(step)
    ? prefixVisitsForExchange(step, base)
    : prefixVisitsForReadWrite(step, base);

  for (const visit of visits) {
    if (expectsPrefix(visit.expect)) {
      if (!runsFramed(hasConfigFraming, visit.framed)) {
        errors.push(pathError(visit.expectPath, 'prefix expect requires framing'));
      }
      lintByteTokens(prefixArray(visit.expect), `${visit.expectPath}/prefix`, 'expect-prefix', errors);
    }
  }

  if (Array.isArray(step.failWhen)) {
    for (const [ruleIndex, rule] of step.failWhen.entries()) {
      if (isRecord(rule)) {
        lintByteTokens(rule.prefix, `${base}/failWhen/${ruleIndex}/prefix`, 'failWhen-prefix', errors);
      }
    }
  }
}

function walkProtocolSteps(config: JsonRecord, errors: string[]): void {
  const hasConfigFraming = isRecord(config.framing);

  if (isRecord(config.framing)) {
    const framing = config.framing;
    if (Array.isArray(framing.layout)) {
      for (const [index, field] of framing.layout.entries()) {
        if (isRecord(field) && field.type === 'const' && Array.isArray(field.bytes)) {
          lintByteTokens(field.bytes, `/framing/layout/${index}/bytes`, 'layout-const', errors);
        }
      }
    }
    if (Array.isArray(framing.transforms)) {
      for (const [index, transform] of framing.transforms.entries()) {
        if (isRecord(transform) && Array.isArray(transform.key)) {
          lintByteTokens(transform.key, `/framing/transforms/${index}/key`, 'transform-key', errors);
        }
      }
    }
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    for (const [stepIndex, step] of steps.entries()) {
      lintPrefixAndLiteralSites(step, `/${phase}/${stepIndex}`, hasConfigFraming, errors);
    }
  }

  const onError = config.onError;
  if (isRecord(onError)) {
    for (const phase of ['readMemory', 'writeMemory'] as const) {
      const steps = Array.isArray(onError[phase]) ? onError[phase] : [];
      for (const [stepIndex, step] of steps.entries()) {
        lintPrefixAndLiteralSites(step, `/onError/${phase}/${stepIndex}`, hasConfigFraming, errors);
      }
    }
  }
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

function collectStepStrings(step: unknown, into: string[]): void {
  if (!isRecord(step)) {
    return;
  }

  const pushStrings = (value: unknown): void => {
    if (typeof value === 'string') {
      into.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') {
          into.push(item);
        }
      }
    }
  };

  pushStrings(step.send);
  if (isRecord(step.read)) {
    pushStrings(step.read.send);
  }
  if (isRecord(step.write)) {
    pushStrings(step.write.send);
  }
}

function lintFraming(framing: unknown, errors: string[]): void {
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

  if (!hasLength) {
    errors.push(pathError('/framing/layout', 'layout must include a length field'));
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
}

function rangesOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA <= endB && startB <= endA;
}

type SkipRange = { startAddress: number; endAddress: number };

function isChunkSkipped(address: number, chunkEnd: number, skip: SkipRange[] | undefined): boolean {
  if (!skip?.length) {
    return false;
  }

  return skip.some((range) => rangesOverlap(address, chunkEnd, range.startAddress, range.endAddress));
}

function parseSkipRanges(write: JsonRecord): SkipRange[] {
  if (!Array.isArray(write.skip)) {
    return [];
  }

  const ranges: SkipRange[] = [];
  for (const range of write.skip) {
    if (isRecord(range) && typeof range.startAddress === 'number' && typeof range.endAddress === 'number') {
      ranges.push({ startAddress: range.startAddress, endAddress: range.endAddress });
    }
  }
  return ranges;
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
    const skip = parseSkipRanges(write);
    const reportedProtect = new Set<number>();

    for (const segmentName of segmentNames) {
      if (typeof segmentName !== 'string') {
        continue;
      }

      const segment = segments[segmentName];
      if (!isRecord(segment) || typeof segment.startAddress !== 'number' || typeof segment.endAddress !== 'number') {
        continue;
      }

      const { startAddress, endAddress } = segment;

      for (let address = startAddress; address <= endAddress; address += chunkSize) {
        const chunkEnd = Math.min(address + chunkSize - 1, endAddress);

        if (isChunkSkipped(address, chunkEnd, skip)) {
          continue;
        }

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

          if (reportedProtect.has(protectIndex)) {
            continue;
          }

          if (rangesOverlap(address, chunkEnd, range.startAddress, range.endAddress)) {
            reportedProtect.add(protectIndex);
            errors.push(
              pathError(
                `/writeMemory/${stepIndex}`,
                `chunk at 0x${address.toString(16)} overlaps protected range 0x${range.startAddress.toString(16)}–0x${range.endAddress.toString(16)}`,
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

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    if (steps.length === 0) {
      continue;
    }

    let sawMemoryStep = false;
    let variableExtracted = false;

    for (const step of steps) {
      if (!sawMemoryStep && isExchangeStep(step)) {
        for (const name of extractNamesFromExchange(step)) {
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

function tokensInStep(step: unknown): string[] {
  const tokens: string[] = [];
  if (!isRecord(step)) {
    return tokens;
  }

  const collect = (value: unknown): void => {
    if (typeof value === 'string') {
      tokens.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        collect(item);
      }
      return;
    }
    if (isRecord(value)) {
      for (const nested of Object.values(value)) {
        collect(nested);
      }
    }
  };

  collect(step.send);
  collect(step.expect);
  if (Array.isArray(step.failWhen)) {
    for (const rule of step.failWhen) {
      if (isRecord(rule)) {
        collect(rule.prefix);
      }
    }
  }

  if (isRecord(step.read)) {
    collect(step.read.send);
    collect(step.read.expect);
    if (isRecord(step.read.ack)) {
      collect(step.read.ack.send);
      collect(step.read.ack.expect);
    }
  }

  if (isRecord(step.write)) {
    collect(step.write.send);
    collect(step.write.expect);
    if (isRecord(step.write.verify)) {
      collect(step.write.verify.send);
      collect(step.write.verify.expect);
    }
  }

  return tokens;
}

function lintPhaseTokens(config: JsonRecord, phase: 'readMemory' | 'writeMemory', errors: string[]): void {
  const hasSession = isRecord(config.session);
  const extracted = new Set<string>();
  const steps = Array.isArray(config[phase]) ? config[phase] : [];

  for (const [stepIndex, step] of steps.entries()) {
    const path = `/${phase}/${stepIndex}`;
    for (const token of tokensInStep(step)) {
      if (token === '$session' && !hasSession) {
        errors.push(pathError(path, '$session requires session config'));
      }

      if (token.startsWith('$var.')) {
        const varName = token.slice('$var.'.length).split(':')[0] ?? '';
        if (!extracted.has(varName)) {
          errors.push(pathError(path, `$var.${varName} used before extract`));
        }
      }
    }

    if (isExchangeStep(step)) {
      for (const name of extractNamesFromExchange(step)) {
        extracted.add(name);
      }
    }
  }
}

function lintOnErrorSession(config: JsonRecord, errors: string[]): void {
  if (isRecord(config.session)) {
    return;
  }

  const onError = config.onError;
  if (!isRecord(onError)) {
    return;
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(onError[phase]) ? onError[phase] : [];
    for (const [stepIndex, step] of steps.entries()) {
      const path = `/onError/${phase}/${stepIndex}`;
      const tokens: string[] = [];
      collectStepStrings(step, tokens);
      if (tokens.includes('$session')) {
        errors.push(pathError(path, '$session requires session config'));
      }
    }
  }
}

/**
 * Semantic checks for the radio protocol DSL that JSON Schema cannot express.
 */
export function protocolLintErrors(config: unknown): ValidationResult {
  const errors: string[] = [];

  if (!isRecord(config)) {
    return { valid: false, errors: ['root: config must be an object'] };
  }

  if (isRecord(config.framing)) {
    lintFraming(config.framing, errors);
  }

  walkProtocolSteps(config, errors);
  lintPhaseTokens(config, 'readMemory', errors);
  lintPhaseTokens(config, 'writeMemory', errors);
  lintOnErrorSession(config, errors);
  lintFirmwareAndExtract(config, errors);
  lintWriteSafety(config, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true };
}