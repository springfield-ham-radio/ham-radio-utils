import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { memoryMapSpecialsConsistencyErrors } from '../memory/memory-map-specials.js';
import radioProtocolSchema from '../schemas/radio-protocol-schema.json' with { type: 'json' };
import radioMemoryMapSchema from '../schemas/radio-memory-map-schema.json' with { type: 'json' };
import { protocolLintErrors } from './protocol-lint.js';

export interface ValidationResult {
  valid: boolean;
  errors?: string[];
}

interface AjvError {
  instancePath?: string;
  message?: string;
}

export class SchemaValidator {
  private ajv: Ajv;

  constructor() {
    this.ajv = new Ajv({
      allErrors: true,
      verbose: true,
    });
    (addFormats as unknown as (ajv: Ajv) => Ajv)(this.ajv);
  }

  validateRadioProtocol(config: unknown): ValidationResult {
    const schemaResult = this.validateAgainst(radioProtocolSchema, config);

    if (!schemaResult.valid) {
      return schemaResult;
    }

    const baudRateErrors = baudRateMembershipErrors(config);
    if (baudRateErrors.length > 0) {
      return { valid: false, errors: baudRateErrors };
    }

    const lintResult = protocolLintErrors(config);
    if (!lintResult.valid) {
      return lintResult;
    }

    return schemaResult;
  }

  validateMemoryMap(memoryMap: unknown): ValidationResult {
    const schemaResult = this.validateAgainst(radioMemoryMapSchema, memoryMap);

    if (!schemaResult.valid) {
      return schemaResult;
    }

    const specialsErrors = memoryMapSpecialsConsistencyErrors(memoryMap);
    const profileErrors = memoryMapProfilesConsistencyErrors(memoryMap);
    const pageTableErrors = memoryMapPageTableConsistencyErrors(memoryMap);
    const errors = [...specialsErrors, ...profileErrors, ...pageTableErrors];

    if (errors.length === 0) {
      return schemaResult;
    }

    return {
      valid: false,
      errors,
    };
  }

  private validateAgainst(schema: object, data: unknown): ValidationResult {
    const validate = this.ajv.compile(schema);
    const valid = validate(data);

    if (valid) {
      return { valid: true };
    }

    let errors: string[] = [];

    if (validate.errors && validate.errors.length > 0) {
      errors = validate.errors.map((error: AjvError) => {
        const path = error.instancePath || 'root';
        return `${path}: ${error.message}`;
      });
    }

    return {
      errors,
      valid: false,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * `baudRate` is the default open speed. When a radio lists `baudRates`, that
 * default must be one of the accepted values so the UI can preselect it.
 */
function baudRateMembershipErrors(config: unknown): string[] {
  if (!isRecord(config) || !isRecord(config.serialConfig)) {
    return [];
  }

  const serialConfig = config.serialConfig;
  const baudRate = serialConfig.baudRate;
  const baudRates = serialConfig.baudRates;

  if (!Array.isArray(baudRates) || typeof baudRate !== 'number') {
    return [];
  }

  if (baudRates.includes(baudRate)) {
    return [];
  }

  return ['/serialConfig/baudRate: must be included in baudRates'];
}

/**
 * Semantic checks for `profiles`: unique ids and struct ids that exist on the map.
 */
function memoryMapProfilesConsistencyErrors(memoryMap: unknown): string[] {
  if (!isRecord(memoryMap) || !Array.isArray(memoryMap.profiles) || !Array.isArray(memoryMap.structs)) {
    return [];
  }

  const structIds = new Set<string>();

  for (const struct of memoryMap.structs) {
    if (isRecord(struct) && typeof struct.id === 'string') {
      structIds.add(struct.id);
    }
  }

  const seenIds = new Set<string>();
  const errors: string[] = [];

  for (let index = 0; index < memoryMap.profiles.length; index += 1) {
    const profile = memoryMap.profiles[index];

    if (!isRecord(profile) || typeof profile.id !== 'string' || !Array.isArray(profile.structs)) {
      continue;
    }

    if (seenIds.has(profile.id)) {
      errors.push(`/profiles/${index}/id: duplicate profile id "${profile.id}"`);
    } else {
      seenIds.add(profile.id);
    }

    for (let structIndex = 0; structIndex < profile.structs.length; structIndex += 1) {
      const structId = profile.structs[structIndex];

      if (typeof structId === 'string' && !structIds.has(structId)) {
        errors.push(`/profiles/${index}/structs/${structIndex}: struct "${structId}" not found`);
      }
    }
  }

  return errors;
}

function memoryMapPageTableConsistencyErrors(memoryMap: unknown): string[] {
  if (!isRecord(memoryMap) || !isRecord(memoryMap.pageTable)) {
    return [];
  }

  const pageTable = memoryMap.pageTable;
  const pageSize = pageTable.pageSize;
  const tagOffset = pageTable.tagOffset;

  if (typeof pageSize !== 'number' || typeof tagOffset !== 'number') {
    return [];
  }

  if (tagOffset >= pageSize) {
    return [`/pageTable/tagOffset: must be less than pageSize (${pageSize})`];
  }

  return [];
}
