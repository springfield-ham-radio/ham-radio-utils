import { crcRocksoft, resolveCrcParameters } from '../framing/checksums.js';
import { compareDriverVersions, assertStrictSemver } from '../pack/driver-semver.js';
import type { ValidationResult } from './schema-validator.js';

const MIN_ADR_API_VERSION = '18.8.0';
const MIN_VARIABLE_LENGTH_API_VERSION = '18.14.0';
const CATALOGUE_TEST = new TextEncoder().encode('123456789');
const CRC_HEX = /^0x[0-9a-f]+$/i;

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

function hasTypedLengthToken(value: unknown): boolean {
  if (typeof value === 'string') {
    return value === '$length' || value.startsWith('$length:');
  }

  if (Array.isArray(value)) {
    return value.some((item) => hasTypedLengthToken(item));
  }

  if (isRecord(value)) {
    return Object.values(value).some((nested) => hasTypedLengthToken(nested));
  }

  return false;
}

function isFixedLengthExpect(expect: unknown): boolean {
  if (expect === undefined) {
    return false;
  }

  if (typeof expect === 'string') {
    return isLiteralByteToken(expect);
  }

  if (Array.isArray(expect)) {
    return expect.length > 0 && !hasTypedLengthToken(expect);
  }

  if (isRecord(expect)) {
    if ('until' in expect) {
      return false;
    }

    if ('bytes' in expect && typeof expect.bytes === 'number') {
      return true;
    }
  }

  return false;
}

function allFramedStepsHaveFixedExpect(config: JsonRecord): boolean {
  const hasConfigFraming = isRecord(config.framing);
  if (!hasConfigFraming) {
    return false;
  }

  let ok = true;

  const checkExpect = (expect: unknown, framed: unknown): void => {
    if (!runsFramed(hasConfigFraming, framed)) {
      return;
    }

    if (!isFixedLengthExpect(expect)) {
      ok = false;
    }
  };

  const visitSteps = (steps: unknown[]): void => {
    for (const step of steps) {
      if (!isRecord(step)) {
        continue;
      }

      if (isExchangeStep(step)) {
        checkExpect(step.expect, step.framed);
      } else if (isRecord(step.read)) {
        const read = step.read;
        checkExpect(read.expect, fallbackFramed(read.framed, step.framed));
        if (isRecord(read.ack)) {
          checkExpect(read.ack.expect, fallbackFramed(read.ack.framed, fallbackFramed(read.framed, step.framed)));
        }
      } else if (isRecord(step.write)) {
        const write = step.write;
        checkExpect(write.expect, fallbackFramed(write.framed, step.framed));
        if (isRecord(write.verify)) {
          checkExpect(write.verify.expect, fallbackFramed(write.framed, step.framed));
        }
      }
    }
  };

  visitSteps(Array.isArray(config.readMemory) ? config.readMemory : []);
  visitSteps(Array.isArray(config.writeMemory) ? config.writeMemory : []);

  const onError = config.onError;
  if (isRecord(onError)) {
    visitSteps(Array.isArray(onError.readMemory) ? onError.readMemory : []);
    visitSteps(Array.isArray(onError.writeMemory) ? onError.writeMemory : []);
  }

  return ok;
}

function parseCrcHexValue(path: string, field: string, value: unknown, width: number, errors: string[]): bigint | undefined {
  if (typeof value !== 'string' || !CRC_HEX.test(value)) {
    errors.push(pathError(`${path}/${field}`, 'must be a 0x-prefixed hex value'));
    return undefined;
  }

  const parsed = BigInt(value);
  const max = (1n << BigInt(width)) - 1n;
  if (parsed < 0n || parsed > max) {
    errors.push(pathError(`${path}/${field}`, `hex value does not fit in ${width} bits`));
    return undefined;
  }

  return parsed;
}

function lintCustomCrcAlgorithm(path: string, crc: JsonRecord, errors: string[]): void {
  const width = crc.width;
  if (typeof width !== 'number' || width <= 0 || width % 8 !== 0) {
    return;
  }

  const poly = parseCrcHexValue(path, 'poly', crc.poly, width, errors);
  const init = parseCrcHexValue(path, 'init', crc.init, width, errors);
  const xorOut = parseCrcHexValue(path, 'xorOut', crc.xorOut, width, errors);

  if (crc.check !== undefined) {
    const check = parseCrcHexValue(path, 'check', crc.check, width, errors);
    if (poly !== undefined && init !== undefined && xorOut !== undefined && check !== undefined) {
      const params = resolveCrcParameters({ crc: crc as never });
      if (params?.check !== undefined) {
        const expected = Number.parseInt(params.check, 16);
        const actual = crcRocksoft(CATALOGUE_TEST, params);
        if (actual !== expected) {
          errors.push(pathError(`${path}/check`, 'custom crc check value failed catalogue self-test'));
        }
      }
    }
  }
}

function lintFraming(framing: unknown, errors: string[], config: JsonRecord): void {
  if (!isRecord(framing) || !Array.isArray(framing.layout)) {
    return;
  }

  const layout = framing.layout;
  const layoutIds = layout
    .map((field, index) => (isRecord(field) && typeof field.id === 'string' ? { id: field.id, index } : undefined))
    .filter((entry): entry is { id: string; index: number } => entry !== undefined);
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
    const last = layout[layout.length - 1];
    const endsWithConst = isRecord(last) && last.type === 'const';
    if (!endsWithConst && !allFramedStepsHaveFixedExpect(config)) {
      errors.push(
        pathError(
          '/framing/layout',
          'layout without a length field must end in a const terminator or use only fixed-length expects on framed steps',
        ),
      );
    }
  }

  for (const [index, field] of layout.entries()) {
    if (!isRecord(field) || !Array.isArray(field.covers)) {
      continue;
    }

    if (field.type === 'checksum' && typeof field.id === 'string' && field.covers.includes(field.id)) {
      errors.push(pathError(`/framing/layout/${index}/covers`, 'checksum covers must not include the checksum field id'));
    }

    for (const coverId of field.covers) {
      if (typeof coverId === 'string' && !allIds.has(coverId)) {
        errors.push(pathError(`/framing/layout/${index}/covers`, `unknown field id ${coverId}`));
      }
    }

    if (field.type === 'checksum' && isRecord(field.algorithm) && isRecord(field.algorithm.crc)) {
      lintCustomCrcAlgorithm(`/framing/layout/${index}/algorithm/crc`, field.algorithm.crc, errors);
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

      const coverIds = transform.covers.filter((coverId): coverId is string => typeof coverId === 'string');
      if (coverIds.length < 2) {
        continue;
      }

      const positions = coverIds.map((coverId) => layoutIds.findIndex((entry) => entry.id === coverId));
      if (positions.some((position) => position < 0)) {
        continue;
      }

      for (let i = 1; i < positions.length; i++) {
        if (positions[i] !== (positions[i - 1] ?? -1) + 1) {
          errors.push(pathError(`/framing/transforms/${index}/covers`, 'xor covers must be contiguous in layout order'));
          break;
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

const SEMVER_RANGE_PART = /^(\^|~|>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)$/;

function isValidSemverRange(range: string): boolean {
  const trimmed = range.trim();
  if (trimmed.length === 0) {
    return false;
  }

  for (const clause of trimmed.split('||').map((part) => part.trim())) {
    if (clause.length === 0) {
      return false;
    }

    const parts = clause.split(/\s+/).filter(Boolean);
    for (const part of parts) {
      if (!SEMVER_RANGE_PART.test(part)) {
        return false;
      }
    }
  }

  return true;
}

function expectUsesUntil(expect: unknown): boolean {
  return isRecord(expect) && 'until' in expect;
}

function lintUntilOnFramedSteps(config: JsonRecord, errors: string[]): void {
  const hasConfigFraming = isRecord(config.framing);
  if (!hasConfigFraming) {
    return;
  }

  const visit = (steps: unknown[], phasePrefix: string): void => {
    for (const [stepIndex, step] of steps.entries()) {
      if (!isRecord(step)) {
        continue;
      }

      const base = `${phasePrefix}/${stepIndex}`;

      if (isExchangeStep(step) && runsFramed(hasConfigFraming, step.framed) && expectUsesUntil(step.expect)) {
        errors.push(pathError(`${base}/expect`, 'until expect is not allowed on framed steps'));
      } else if (isRecord(step.read)) {
        const read = step.read;
        const readFramed = fallbackFramed(read.framed, step.framed);
        if (runsFramed(hasConfigFraming, readFramed) && expectUsesUntil(read.expect)) {
          errors.push(pathError(`${base}/read/expect`, 'until expect is not allowed on framed steps'));
        }
        if (isRecord(read.ack)) {
          const ackFramed = fallbackFramed(read.ack.framed, readFramed);
          if (runsFramed(hasConfigFraming, ackFramed) && expectUsesUntil(read.ack.expect)) {
            errors.push(pathError(`${base}/read/ack/expect`, 'until expect is not allowed on framed steps'));
          }
        }
      } else if (isRecord(step.write)) {
        const write = step.write;
        const writeFramed = fallbackFramed(write.framed, step.framed);
        if (runsFramed(hasConfigFraming, writeFramed) && expectUsesUntil(write.expect)) {
          errors.push(pathError(`${base}/write/expect`, 'until expect is not allowed on framed steps'));
        }
        if (isRecord(write.verify) && runsFramed(hasConfigFraming, writeFramed) && expectUsesUntil(write.verify.expect)) {
          errors.push(pathError(`${base}/write/verify/expect`, 'until expect is not allowed on framed steps'));
        }
      }
    }
  };

  visit(Array.isArray(config.readMemory) ? config.readMemory : [], '/readMemory');
  visit(Array.isArray(config.writeMemory) ? config.writeMemory : [], '/writeMemory');

  const onError = config.onError;
  if (isRecord(onError)) {
    visit(Array.isArray(onError.readMemory) ? onError.readMemory : [], '/onError/readMemory');
    visit(Array.isArray(onError.writeMemory) ? onError.writeMemory : [], '/onError/writeMemory');
  }
}

function lintRetryAttempts(config: JsonRecord, errors: string[]): void {
  const checkRetry = (retry: unknown, path: string): void => {
    if (!isRecord(retry) || !('attempts' in retry)) {
      return;
    }

    const attempts = retry.attempts;
    if (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1 || attempts > 10) {
      errors.push(pathError(`${path}/attempts`, 'retry attempts must be an integer between 1 and 10'));
    }
  };

  const visit = (steps: unknown[], phasePrefix: string): void => {
    for (const [stepIndex, step] of steps.entries()) {
      if (!isRecord(step)) {
        continue;
      }

      const base = `${phasePrefix}/${stepIndex}`;
      checkRetry(step.retry, base);

      if (isRecord(step.read)) {
        checkRetry(step.read.retry, `${base}/read`);
        if (isRecord(step.read.ack)) {
          checkRetry(step.read.ack.retry, `${base}/read/ack`);
        }
      }

      if (isRecord(step.write)) {
        checkRetry(step.write.retry, `${base}/write`);
        if (isRecord(step.write.verify)) {
          checkRetry(step.write.verify.retry, `${base}/write/verify`);
        }
      }
    }
  };

  visit(Array.isArray(config.readMemory) ? config.readMemory : [], '/readMemory');
  visit(Array.isArray(config.writeMemory) ? config.writeMemory : [], '/writeMemory');

  const onError = config.onError;
  if (isRecord(onError)) {
    visit(Array.isArray(onError.readMemory) ? onError.readMemory : [], '/onError/readMemory');
    visit(Array.isArray(onError.writeMemory) ? onError.writeMemory : [], '/onError/writeMemory');
  }
}

function protectRangeInsideSegment(
  start: number,
  end: number,
  segments: JsonRecord,
): boolean {
  for (const segment of Object.values(segments)) {
    if (!isRecord(segment) || typeof segment.startAddress !== 'number' || typeof segment.endAddress !== 'number') {
      continue;
    }

    if (start >= segment.startAddress && end <= segment.endAddress && start <= end) {
      return true;
    }
  }

  return false;
}

function lintProtectRangesInSegments(config: JsonRecord, errors: string[]): void {
  const memoryConfig = config.memoryConfig;
  if (!isRecord(memoryConfig) || !isRecord(memoryConfig.segments) || !Array.isArray(memoryConfig.protect)) {
    return;
  }

  const segments = memoryConfig.segments as JsonRecord;

  for (const [index, range] of memoryConfig.protect.entries()) {
    if (!isRecord(range) || typeof range.startAddress !== 'number' || typeof range.endAddress !== 'number') {
      continue;
    }

    if (!protectRangeInsideSegment(range.startAddress, range.endAddress, segments)) {
      errors.push(
        pathError(
          `/memoryConfig/protect/${index}`,
          `range 0x${range.startAddress.toString(16)}–0x${range.endAddress.toString(16)} is not within a defined segment`,
        ),
      );
    }
  }
}

function stepUsesAdrFeature(step: unknown): boolean {
  if (!isRecord(step)) {
    return false;
  }

  if ('extract' in step || 'retry' in step || 'failWhen' in step || 'framed' in step) {
    return true;
  }

  if (isRecord(step.read)) {
    const read = step.read;
    if ('retry' in read || 'framed' in read || 'alignment' in read || 'failWhen' in read) {
      return true;
    }
    if (isRecord(read.ack) && ('retry' in read.ack || 'framed' in read.ack || 'failWhen' in read.ack)) {
      return true;
    }
  }

  if (isRecord(step.write)) {
    const write = step.write;
    if ('retry' in write || 'framed' in write || 'alignment' in write || 'verify' in write || 'failWhen' in write) {
      return true;
    }
    if (isRecord(write.verify) && ('retry' in write.verify || 'framed' in write.verify || 'failWhen' in write.verify)) {
      return true;
    }
  }

  return false;
}

function usesAdr0014Features(config: JsonRecord): boolean {
  if (config.framing !== undefined || config.session !== undefined || config.firmware !== undefined) {
    return true;
  }

  if (isRecord(config.memoryConfig) && Array.isArray(config.memoryConfig.protect)) {
    return true;
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    if (steps.some((step) => stepUsesAdrFeature(step))) {
      return true;
    }
  }

  const onError = config.onError;
  if (isRecord(onError)) {
    for (const phase of ['readMemory', 'writeMemory'] as const) {
      const steps = Array.isArray(onError[phase]) ? onError[phase] : [];
      if (steps.some((step) => stepUsesAdrFeature(step))) {
        return true;
      }
    }
  }

  return false;
}

function isVariableLengthUnframedExchange(expect: unknown, framed: unknown, hasConfigFraming: boolean): boolean {
  if (runsFramed(hasConfigFraming, framed)) {
    return false;
  }

  if (!Array.isArray(expect) || expect.length < 3) {
    return false;
  }

  if (expect[expect.length - 1] !== '$data' || expect[expect.length - 2] !== '$length') {
    return false;
  }

  const literals = expect.slice(0, -2);

  if (literals.length === 0) {
    return false;
  }

  if (!literals.every(isLiteralByteToken)) {
    return false;
  }

  for (const token of literals) {
    if (hasTypedLengthToken(token)) {
      return false;
    }
  }

  return true;
}

function visitTopLevelExchangeSteps(config: JsonRecord, visitor: (step: JsonRecord, path: string) => void): void {
  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];

    for (const [stepIndex, step] of steps.entries()) {
      if (isRecord(step) && isExchangeStep(step)) {
        visitor(step, `/${phase}/${stepIndex}`);
      }
    }
  }
}

function configUsesVariableLengthExchange(config: JsonRecord): boolean {
  const hasConfigFraming = isRecord(config.framing);
  let found = false;

  visitTopLevelExchangeSteps(config, (step) => {
    if (isVariableLengthUnframedExchange(step.expect, step.framed, hasConfigFraming)) {
      found = true;
    }
  });

  return found;
}

function checkMinApiVersionFloor(
  config: JsonRecord,
  floor: string,
  whenMessage: string,
  errors: string[],
): void {
  const minApiVersion = config.minApiVersion;

  if (typeof minApiVersion !== 'string' || minApiVersion.length === 0) {
    errors.push(pathError('/minApiVersion', `required and must be >= ${floor} ${whenMessage}`));
    return;
  }

  try {
    assertStrictSemver(minApiVersion, 'minApiVersion');
  } catch {
    errors.push(pathError('/minApiVersion', 'must be strict major.minor.patch'));
    return;
  }

  if (compareDriverVersions(minApiVersion, floor) < 0) {
    errors.push(pathError('/minApiVersion', `must be >= ${floor} ${whenMessage}`));
  }
}

function lintMinApiVersion(config: JsonRecord, errors: string[]): void {
  if (usesAdr0014Features(config)) {
    checkMinApiVersionFloor(config, MIN_ADR_API_VERSION, 'when using ADR 0014 features', errors);
  }

  if (configUsesVariableLengthExchange(config)) {
    checkMinApiVersionFloor(
      config,
      MIN_VARIABLE_LENGTH_API_VERSION,
      'when using variable-length unframed exchange replies',
      errors,
    );
  }
}

function lintFirmwareAndExtract(config: JsonRecord, errors: string[]): void {
  const firmware = config.firmware;
  if (!isRecord(firmware) || typeof firmware.variable !== 'string') {
    return;
  }

  const variable = firmware.variable;
  const match = firmware.match;
  if (isRecord(match)) {
    if (typeof match.regex === 'string') {
      try {
        RegExp(match.regex);
      } catch {
        errors.push(pathError('/firmware/match/regex', 'invalid regular expression'));
      }

      if (typeof match.semver === 'string' && !match.regex.includes('(?<version>')) {
        errors.push(pathError('/firmware/match/regex', 'semver match requires a (?<version>...) named group'));
      }
    }

    if (typeof match.semver === 'string' && !isValidSemverRange(match.semver)) {
      errors.push(pathError('/firmware/match/semver', 'invalid semver range'));
    }
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    if (steps.length === 0) {
      continue;
    }

    let sawMemoryStep = false;
    let extractCount = 0;

    for (const step of steps) {
      if (!sawMemoryStep && isExchangeStep(step)) {
        for (const name of extractNamesFromExchange(step)) {
          if (name === variable) {
            extractCount += 1;
          }
        }
      }

      if (isMemoryStep(step)) {
        if (extractCount === 0) {
          errors.push(
            pathError(
              `/${phase}`,
              `firmware.variable ${variable} must be extracted by exactly one exchange before the first memory step`,
            ),
          );
        } else if (extractCount > 1) {
          errors.push(
            pathError(
              `/${phase}`,
              `firmware.variable ${variable} must be extracted by exactly one exchange before the first memory step`,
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

  lintMinApiVersion(config, errors);

  if (isRecord(config.framing)) {
    lintFraming(config.framing, errors, config);
  }

  walkProtocolSteps(config, errors);
  lintPhaseTokens(config, 'readMemory', errors);
  lintPhaseTokens(config, 'writeMemory', errors);
  lintOnErrorSession(config, errors);
  lintUntilOnFramedSteps(config, errors);
  lintRetryAttempts(config, errors);
  lintProtectRangesInSegments(config, errors);
  lintFirmwareAndExtract(config, errors);
  lintWriteSafety(config, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true };
}
