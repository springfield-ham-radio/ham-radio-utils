import type { ValidationResult } from './schema-validator.js';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pathError(path: string, message: string): string {
  return `${path}: ${message}`;
}

const VAR_PATTERN =
  /^\$var\.[A-Za-z0-9_]+(:(u8|u16le|u16be|u24le|u24be|u32le|u32be))?$/;

function framedEffective(explicit: unknown, hasConfigFraming: boolean): boolean {
  if (explicit === false) {
    return false;
  }
  if (explicit === true) {
    return true;
  }
  return hasConfigFraming;
}

function substepFramed(explicit: unknown, parentFramed: boolean, hasConfigFraming: boolean): boolean {
  if (!parentFramed) {
    return false;
  }
  return framedEffective(explicit, hasConfigFraming);
}

function isPlaceholderToken(token: unknown): token is string {
  return typeof token === 'string' && token.startsWith('$');
}

function collectLiteralByteTokens(value: unknown, into: string[]): void {
  if (typeof value === 'string') {
    into.push(value);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectLiteralByteTokens(item, into);
    }
  }
}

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

function collectFailWhenPrefixTokens(step: unknown, into: string[]): void {
  if (!isRecord(step) || !Array.isArray(step.failWhen)) {
    return;
  }

  for (const rule of step.failWhen) {
    if (isRecord(rule)) {
      collectLiteralByteTokens(rule.prefix, into);
    }
  }
}

function tokensInStep(step: unknown): string[] {
  const tokens: string[] = [];
  if (!isRecord(step)) {
    return tokens;
  }

  collectStringTokens(step.send, tokens);
  collectStringTokens(step.expect, tokens);
  collectFailWhenPrefixTokens(step, tokens);

  if (isRecord(step.read)) {
    collectStringTokens(step.read.send, tokens);
    collectStringTokens(step.read.expect, tokens);
    if (isRecord(step.read.ack)) {
      collectStringTokens(step.read.ack.send, tokens);
      collectStringTokens(step.read.ack.expect, tokens);
    }
    if (isRecord(step.read.verify)) {
      collectStringTokens(step.read.verify.send, tokens);
      collectStringTokens(step.read.verify.expect, tokens);
    }
  }

  if (isRecord(step.write)) {
    collectStringTokens(step.write.send, tokens);
    collectStringTokens(step.write.expect, tokens);
    if (isRecord(step.write.verify)) {
      collectStringTokens(step.write.verify.send, tokens);
      collectStringTokens(step.write.verify.expect, tokens);
    }
  }

  return tokens;
}

function expectsPrefix(expect: unknown): boolean {
  return isRecord(expect) && 'prefix' in expect;
}

type PrefixSite = { path: string; runsFramed: boolean };

function pushPrefixSite(sites: PrefixSite[], path: string, expect: unknown, runsFramed: boolean): void {
  if (expectsPrefix(expect)) {
    sites.push({ path, runsFramed });
  }
}

function prefixSitesInExchangeStep(step: unknown, path: string, hasConfigFraming: boolean): PrefixSite[] {
  const sites: PrefixSite[] = [];
  if (!isRecord(step)) {
    return sites;
  }

  pushPrefixSite(sites, `${path}/expect`, step.expect, framedEffective(step.framed, hasConfigFraming));
  return sites;
}

function prefixSitesInReadWriteStep(step: unknown, path: string, hasConfigFraming: boolean): PrefixSite[] {
  const sites: PrefixSite[] = [];
  if (!isRecord(step)) {
    return sites;
  }

  if (isRecord(step.read)) {
    const readFramed = framedEffective(step.read.framed, hasConfigFraming);
    pushPrefixSite(sites, `${path}/read/expect`, step.read.expect, readFramed);
    if (isRecord(step.read.ack)) {
      pushPrefixSite(
        sites,
        `${path}/read/ack/expect`,
        step.read.ack.expect,
        substepFramed(step.read.ack.framed, readFramed, hasConfigFraming),
      );
    }
    if (isRecord(step.read.verify)) {
      pushPrefixSite(
        sites,
        `${path}/read/verify/expect`,
        step.read.verify.expect,
        substepFramed(step.read.verify.framed, readFramed, hasConfigFraming),
      );
    }
  }

  if (isRecord(step.write)) {
    const writeFramed = framedEffective(step.write.framed, hasConfigFraming);
    pushPrefixSite(sites, `${path}/write/expect`, step.write.expect, writeFramed);
    if (isRecord(step.write.verify)) {
      pushPrefixSite(
        sites,
        `${path}/write/verify/expect`,
        step.write.verify.expect,
        substepFramed(step.write.verify.framed, writeFramed, hasConfigFraming),
      );
    }
  }

  return sites;
}

function lintPrefixExpectSites(config: JsonRecord, errors: string[]): void {
  const hasConfigFraming = isRecord(config.framing);

  const reportSites = (sites: PrefixSite[]): void => {
    for (const site of sites) {
      if (site.runsFramed && !hasConfigFraming) {
        errors.push(pathError(site.path, 'prefix expect requires config-level framing'));
      }
    }
  };

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    for (const [stepIndex, step] of steps.entries()) {
      const base = `/${phase}/${stepIndex}`;
      const sites = isExchangeStep(step)
        ? prefixSitesInExchangeStep(step, base, hasConfigFraming)
        : prefixSitesInReadWriteStep(step, base, hasConfigFraming);
      reportSites(sites);
    }
  }

  const onError = config.onError;
  if (!isRecord(onError)) {
    return;
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(onError[phase]) ? onError[phase] : [];
    for (const [stepIndex, step] of steps.entries()) {
      reportSites(prefixSitesInExchangeStep(step, `/onError/${phase}/${stepIndex}`, hasConfigFraming));
    }
  }
}

function lintLiteralOnlyByteSites(config: JsonRecord, errors: string[]): void {
  const hasConfigFraming = isRecord(config.framing);
  const framing = hasConfigFraming ? config.framing : undefined;

  if (isRecord(framing) && Array.isArray(framing.layout)) {
    for (const [index, field] of framing.layout.entries()) {
      if (!isRecord(field) || field.type !== 'const' || !Array.isArray(field.bytes)) {
        continue;
      }
      for (const [tokenIndex, token] of field.bytes.entries()) {
        if (isPlaceholderToken(token)) {
          errors.push(
            pathError(`/framing/layout/${index}/bytes/${tokenIndex}`, 'layout const bytes must be literal, not placeholders'),
          );
        }
      }
    }
  }

  if (isRecord(framing) && Array.isArray(framing.transforms)) {
    for (const [index, transform] of framing.transforms.entries()) {
      if (!isRecord(transform) || !Array.isArray(transform.key)) {
        continue;
      }
      for (const [tokenIndex, token] of transform.key.entries()) {
        if (isPlaceholderToken(token)) {
          errors.push(
            pathError(`/framing/transforms/${index}/key/${tokenIndex}`, 'transform key must be literal bytes, not placeholders'),
          );
        }
      }
    }
  }

  const lintPrefixArray = (tokens: unknown, path: string): void => {
    if (!Array.isArray(tokens)) {
      return;
    }
    for (const [tokenIndex, token] of tokens.entries()) {
      if (isPlaceholderToken(token)) {
        errors.push(pathError(`${path}/${tokenIndex}`, 'prefix expect must use literal bytes, not placeholders'));
      }
    }
  };

  const lintStepPrefixAndFailWhen = (step: unknown, base: string): void => {
    if (!isRecord(step)) {
      return;
    }

    if (expectsPrefix(step.expect) && isRecord(step.expect)) {
      lintPrefixArray(step.expect.prefix, `${base}/expect/prefix`);
    }

    if (Array.isArray(step.failWhen)) {
      for (const [ruleIndex, rule] of step.failWhen.entries()) {
        if (isRecord(rule)) {
          lintPrefixArray(rule.prefix, `${base}/failWhen/${ruleIndex}/prefix`);
        }
      }
    }

    if (isRecord(step.read)) {
      if (expectsPrefix(step.read.expect) && isRecord(step.read.expect)) {
        lintPrefixArray(step.read.expect.prefix, `${base}/read/expect/prefix`);
      }
      if (isRecord(step.read.ack) && expectsPrefix(step.read.ack.expect) && isRecord(step.read.ack.expect)) {
        lintPrefixArray(step.read.ack.expect.prefix, `${base}/read/ack/expect/prefix`);
      }
      if (isRecord(step.read.verify) && expectsPrefix(step.read.verify.expect) && isRecord(step.read.verify.expect)) {
        lintPrefixArray(step.read.verify.expect.prefix, `${base}/read/verify/expect/prefix`);
      }
    }

    if (isRecord(step.write)) {
      if (expectsPrefix(step.write.expect) && isRecord(step.write.expect)) {
        lintPrefixArray(step.write.expect.prefix, `${base}/write/expect/prefix`);
      }
      if (isRecord(step.write.verify) && expectsPrefix(step.write.verify.expect) && isRecord(step.write.verify.expect)) {
        lintPrefixArray(step.write.verify.expect.prefix, `${base}/write/verify/expect/prefix`);
      }
    }
  };

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(config[phase]) ? config[phase] : [];
    for (const [stepIndex, step] of steps.entries()) {
      lintStepPrefixAndFailWhen(step, `/${phase}/${stepIndex}`);
    }
  }

  const onError = config.onError;
  if (isRecord(onError)) {
    for (const phase of ['readMemory', 'writeMemory'] as const) {
      const steps = Array.isArray(onError[phase]) ? onError[phase] : [];
      for (const [stepIndex, step] of steps.entries()) {
        lintStepPrefixAndFailWhen(step, `/onError/${phase}/${stepIndex}`);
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

function lintTokensInStep(
  step: unknown,
  path: string,
  extracted: Set<string>,
  hasSession: boolean,
  errors: string[],
): void {
  const tokens = tokensInStep(step);

  for (const token of tokens) {
    if (token === '$session' && !hasSession) {
      errors.push(pathError(path, '$session requires session config'));
    }

    if (VAR_PATTERN.test(token) || token.startsWith('$var.')) {
      const varName = token.slice('$var.'.length).split(':')[0] ?? '';
      if (!extracted.has(varName)) {
        errors.push(pathError(path, `$var.${varName} used before extract`));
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
    lintTokensInStep(step, `/${phase}/${stepIndex}`, extracted, hasSession, errors);

    if (isExchangeStep(step)) {
      for (const name of extractNamesFromExchange(step)) {
        extracted.add(name);
      }
    }
  }
}

function lintOnErrorTokens(config: JsonRecord, errors: string[]): void {
  const hasSession = isRecord(config.session);
  const onError = config.onError;
  if (!isRecord(onError)) {
    return;
  }

  for (const phase of ['readMemory', 'writeMemory'] as const) {
    const steps = Array.isArray(onError[phase]) ? onError[phase] : [];
    for (const [stepIndex, step] of steps.entries()) {
      lintTokensInStep(step, `/onError/${phase}/${stepIndex}`, new Set(), hasSession, errors);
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

  lintLiteralOnlyByteSites(config, errors);
  lintPrefixExpectSites(config, errors);
  lintPhaseTokens(config, 'readMemory', errors);
  lintPhaseTokens(config, 'writeMemory', errors);
  lintOnErrorTokens(config, errors);
  lintFirmwareAndExtract(config, errors);
  lintWriteSafety(config, errors);

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true };
}