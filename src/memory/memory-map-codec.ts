import type {
  RadioMemoryConfig,
  RadioMemoryMap,
  RadioMemoryMapCountFrom,
  RadioMemoryMapField,
  RadioMemoryMapStruct,
  RadioMemoryMapToneValue,
  RadioMemoryMapValueKind,
  RadioSettings,
  RadioSettingValue,
} from '@springfield/ham-radio-api';

const DEFAULT_DTMF_CHARSET = '0123456789 *#ABCD';

/**
 * Parse a seek address from a number or hex/decimal string.
 */
export function parseSeekAddress(seek: number | string): number {
  if (typeof seek === 'number') {
    return seek;
  }

  const trimmed = seek.trim();

  if (/^0x/i.test(trimmed)) {
    return Number.parseInt(trimmed, 16);
  }

  return Number.parseInt(trimmed, 10);
}

/**
 * Map a radio EEPROM address to an offset in the memory buffer.
 *
 * Packed buffers (driver read) concatenate segments in config order.
 * Sparse buffers that cover the highest segment end address use absolute offsets.
 */
export function radioAddressToBufferOffset(
  radioAddress: number,
  memoryConfig: RadioMemoryConfig,
  bufferLength: number,
): number {
  const segments = Object.values(memoryConfig.segments);
  const maxEndAddress = Math.max(...segments.map((segment) => segment.endAddress));

  if (bufferLength >= maxEndAddress + 1) {
    return radioAddress;
  }

  let offset = 0;

  for (const segment of segments) {
    if (radioAddress >= segment.startAddress && radioAddress <= segment.endAddress) {
      return offset + (radioAddress - segment.startAddress);
    }

    offset += segment.endAddress - segment.startAddress + 1;
  }

  throw new Error(`Radio address 0x${radioAddress.toString(16)} is not in any memory segment`);
}

function bufferOffsetFor(radioAddress: number, memoryConfig: RadioMemoryConfig, contents: Uint8Array): number {
  return radioAddressToBufferOffset(radioAddress, memoryConfig, contents.length);
}

function readByte(contents: Uint8Array, offset: number): number {
  if (offset < 0 || offset >= contents.length) {
    throw new RangeError(`Memory-map read out of bounds at offset ${offset}`);
  }

  return contents[offset];
}

function writeByte(contents: Uint8Array, offset: number, value: number): void {
  if (offset < 0 || offset >= contents.length) {
    throw new RangeError(`Memory-map write out of bounds at offset ${offset}`);
  }

  contents[offset] = value & 0xff;
}

function decodeInteger(raw: number | number[]): number {
  if (typeof raw === 'number') {
    return raw;
  }

  let value = 0;

  for (let index = 0; index < raw.length; index += 1) {
    value += raw[index] * 256 ** index;
  }

  return value;
}

function encodeInteger(value: RadioSettingValue, byteLength: number): number[] {
  let numeric = typeof value === 'number' ? value : 0;
  const bytes: number[] = [];

  for (let index = 0; index < byteLength; index += 1) {
    bytes.push(numeric & 0xff);
    numeric = Math.floor(numeric / 256);
  }

  return bytes;
}

/**
 * Radio address of repeated-struct instance `index`, including Kenwood-style
 * grouped stride (N records + pad bytes per clone block).
 */
export function structInstanceAddress(struct: RadioMemoryMapStruct, instanceIndex: number): number {
  const seek = parseSeekAddress(struct.seek);
  const stride = struct.stride ?? 0;
  const groupSize = struct.groupSize;

  if (struct.firstGroup && groupSize) {
    const { size, pad } = struct.firstGroup;

    if (instanceIndex < size) {
      return seek + instanceIndex * stride;
    }

    const rest = instanceIndex - size;
    const groupPad = struct.groupPad ?? 0;

    return (
      seek +
      size * stride +
      pad +
      Math.floor(rest / groupSize) * (stride * groupSize + groupPad) +
      (rest % groupSize) * stride
    );
  }

  if (!groupSize) {
    return seek + instanceIndex * stride;
  }

  const groupPad = struct.groupPad ?? 0;
  const groupIndex = Math.floor(instanceIndex / groupSize);
  const indexInGroup = instanceIndex % groupSize;

  return seek + groupIndex * (stride * groupSize + groupPad) + indexInGroup * stride;
}

/**
 * ASCII fields stop at NUL or 0xFF, then drop trailing spaces. The bytes after
 * the visible text are not part of the setting value.
 */
function decodeAscii(bytes: readonly number[]): string {
  let text = '';

  for (const byte of bytes) {
    if (byte === 0xff || byte === 0x00) {
      break;
    }

    text += String.fromCodePoint(byte);
  }

  return text.trimEnd();
}

/**
 * Clone images mix space, NUL, and 0xFF padding in one ASCII field. Re-encoding
 * an unchanged value with the single declared pad rewrites those bytes (a
 * TH-D74 power-on message ending in spaces came back NUL-padded; a D-STAR memo
 * ending in NUL came back space-padded). When the text still matches what
 * decode would return, keep the stored bytes. Edited text uses `kind.pad`.
 */
function encodeAscii(
  kind: Extract<RadioMemoryMapValueKind, { kind: 'ascii' }>,
  value: RadioSettingValue,
  byteLength: number,
  originalBytes: readonly number[] | undefined,
): number[] {
  const text = typeof value === 'string' ? value : '';

  if (originalBytes && originalBytes.length === byteLength && decodeAscii(originalBytes) === text) {
    return [...originalBytes];
  }

  const pad = kind.pad ?? 0xff;
  const bytes: number[] = [];

  for (let index = 0; index < byteLength; index += 1) {
    bytes[index] = index < text.length ? (text.codePointAt(index) ?? pad) : pad;
  }

  return bytes;
}

function isBcdDigit(digit: number): boolean {
  return digit <= 9;
}

/**
 * Low byte first, from the field's bytes in memory order. High byte `< 0x80` is
 * CTCSS (4 BCD digits, tenths of a Hz); `0x80–0xBF` DCS normal and `0xC0–0xFE`
 * DCS inverted, hundreds digit `hi & 0x0F`. Anything else decodes as none.
 */
function decodeBcdTone(raw: number | number[]): RadioMemoryMapToneValue {
  if (typeof raw === 'number' || raw.length < 2) {
    return { mode: 'none' };
  }

  const [lo, hi] = raw;
  const digits = [hi >> 4, hi & 0x0f, lo >> 4, lo & 0x0f];

  if ((lo === 0 && hi === 0) || hi === 0xff) {
    return { mode: 'none' };
  }

  if (hi < 0x80) {
    if (!digits.every(isBcdDigit)) {
      return { mode: 'none' };
    }

    return { mode: 'ctcss', value: digits[0] * 1000 + digits[1] * 100 + digits[2] * 10 + digits[3] };
  }

  const [, hundreds, tens, ones] = digits;

  if (![hundreds, tens, ones].every(isBcdDigit)) {
    return { mode: 'none' };
  }

  return { mode: 'dcs', code: hundreds * 100 + tens * 10 + ones, polarity: hi >= 0xc0 ? 'R' : 'N' };
}

function pagedOnlyFeature(struct: RadioMemoryMapStruct): string | undefined {
  if (struct.firstGroup) {
    return 'firstGroup';
  }

  if (struct.countFrom !== undefined) {
    return 'countFrom';
  }

  if (struct.emptyWhen && 'offset' in struct.emptyWhen) {
    return 'emptyWhen.offset';
  }

  if (Array.isArray(struct.emptyWhen?.equals)) {
    return 'a list emptyWhen.equals';
  }

  if (struct.fields.some((field) => field.value?.kind === 'bcd-tone')) {
    return 'bcd-tone';
  }

  if (struct.fields.some((field) => field.count !== undefined)) {
    return 'field count';
  }

  return undefined;
}

function assertPagedFeaturesAllowed(memoryMap: RadioMemoryMap): void {
  if (memoryMap.zoneBindings && !memoryMap.pageTable) {
    throw new Error('zoneBindings without pageTable');
  }

  for (const struct of memoryMap.structs) {
    if (struct.firstGroup && !struct.groupSize) {
      throw new Error(`struct "${struct.id}" firstGroup requires groupSize`);
    }

    const feature = memoryMap.pageTable ? undefined : pagedOnlyFeature(struct);

    if (feature) {
      throw new Error(`struct "${struct.id}" uses ${feature} without pageTable`);
    }
  }
}

/** Bytes one instance spans: `stride`, or the fields laid out the way decode reads them. */
function structRecordByteLength(struct: RadioMemoryMapStruct): number {
  if (struct.stride !== undefined) {
    return struct.stride;
  }

  let length = 0;
  let bits = 0;

  for (const field of struct.fields) {
    if (field.type === 'bits') {
      bits += field.width ?? 1;
      continue;
    }

    length += Math.ceil(bits / 8) + fieldByteLength(field);
    bits = 0;
  }

  return length + Math.ceil(bits / 8);
}

function usedLogicalPages(memoryMap: RadioMemoryMap, pageSize: number): Set<number> {
  const pages = new Set<number>();

  const addRange = (start: number, end: number): void => {
    for (let page = Math.floor(start / pageSize); page <= Math.floor((end - 1) / pageSize); page += 1) {
      pages.add(page);
    }
  };

  for (const struct of memoryMap.structs) {
    const lastInstance = structInstanceAddress(struct, (struct.count ?? 1) - 1);
    addRange(structInstanceAddress(struct, 0), lastInstance + Math.max(1, structRecordByteLength(struct)));

    if (struct.countFrom !== undefined) {
      const { address, byteLength } = countFromSpec(struct.countFrom);
      addRange(address, address + byteLength);
    }
  }

  return pages;
}

/**
 * Copy the page tagged `t` in the `pageTable` segment to logical address `t * pageSize`.
 * Untagged logical pages read as 0xFF. Returns a config under which every logical
 * address is its own buffer offset.
 */
function pagedLogicalImage(
  memoryMap: RadioMemoryMap,
  pageTable: NonNullable<RadioMemoryMap['pageTable']>,
  contents: Uint8Array,
  memoryConfig: RadioMemoryConfig,
): { contents: Uint8Array; memoryConfig: RadioMemoryConfig } {
  const { segment: segmentName, pageSize, tagOffset } = pageTable;
  const segment = memoryConfig.segments[segmentName];

  if (!segment) {
    throw new Error(`pageTable segment "${segmentName}" is not in memoryConfig.segments`);
  }

  if (tagOffset >= pageSize) {
    throw new Error(`pageTable tagOffset ${tagOffset} is outside the ${pageSize}-byte page`);
  }

  const segmentOffset = radioAddressToBufferOffset(segment.startAddress, memoryConfig, contents.length);
  const segmentLength = segment.endAddress - segment.startAddress + 1;

  if (segmentOffset + segmentLength > contents.length) {
    throw new Error(`pageTable segment "${segmentName}" extends past the memory image`);
  }

  if (segmentLength % pageSize !== 0) {
    throw new Error(`pageTable segment "${segmentName}" is not a whole number of ${pageSize}-byte pages`);
  }

  const usedPages = usedLogicalPages(memoryMap, pageSize);
  const pageByTag = new Map<number, number>();

  for (let pageStart = segmentOffset; pageStart < segmentOffset + segmentLength; pageStart += pageSize) {
    const tag = contents[pageStart + tagOffset];

    if (!usedPages.has(tag)) {
      continue;
    }

    if (pageByTag.has(tag)) {
      throw new Error(`page tag 0x${tag.toString(16)} appears on more than one page in segment "${segmentName}"`);
    }

    pageByTag.set(tag, pageStart);
  }

  const logical = new Uint8Array(256 * pageSize).fill(0xff);

  for (const [tag, pageStart] of pageByTag) {
    logical.set(contents.subarray(pageStart, pageStart + pageSize), tag * pageSize);
  }

  return {
    contents: logical,
    memoryConfig: { ...memoryConfig, segments: { [segmentName]: { startAddress: 0, endAddress: logical.length - 1 } } },
  };
}

function decodeRawValue(kind: RadioMemoryMapValueKind | undefined, raw: number | number[]): RadioSettingValue {
  if (!kind) {
    return typeof raw === 'number' ? raw : raw;
  }

  switch (kind.kind) {
    case 'integer': {
      const scale = kind.scale ?? 1;
      return decodeInteger(raw) * scale;
    }
    case 'boolean':
      return (typeof raw === 'number' ? raw : raw[0]) !== 0;
    case 'enum': {
      const index = typeof raw === 'number' ? raw : raw[0];
      return kind.values[index] ?? kind.values[0] ?? '';
    }
    case 'ascii': {
      const bytes = typeof raw === 'number' ? [raw] : raw;
      return decodeAscii(bytes);
    }
    case 'digits': {
      const bytes = typeof raw === 'number' ? [raw] : raw;
      let value = 0;

      for (const digit of bytes) {
        value = value * 10 + (digit & 0x0f);
      }

      return value * (kind.scale ?? 1);
    }
    case 'dtmf': {
      const bytes = typeof raw === 'number' ? [raw] : raw;
      const charset = kind.charset ?? DEFAULT_DTMF_CHARSET;
      let text = '';

      for (const byte of bytes) {
        if (byte >= 0x1f) {
          break;
        }

        if (byte < charset.length) {
          text += charset[byte];
        }
      }

      return text;
    }
    case 'bbcd': {
      const bytes = typeof raw === 'number' ? [raw] : raw;
      let value = 0;

      for (const byte of bytes) {
        value = value * 100 + ((byte >> 4) & 0x0f) * 10 + (byte & 0x0f);
      }

      return value;
    }
    case 'lbcd': {
      const bytes = typeof raw === 'number' ? [raw] : raw;
      let word = 0;

      for (let index = 0; index < bytes.length; index += 1) {
        word |= bytes[index] << (8 * index);
      }

      if (word === 0xff_ff_ff_ff || bytes.every((byte) => byte === 0xff)) {
        return null;
      }

      return Number.parseInt(word.toString(16), 10) * (kind.scale ?? 10);
    }
    case 'tone': {
      let rawValue = typeof raw === 'number' ? raw : raw[0] | (raw[1] << 8);
      const ctcssMin = kind.ctcssMin ?? 0x0258;
      const reverseOffset = kind.reverseOffset ?? 0x69;

      if (rawValue === 0 || rawValue === 0xffff) {
        return { mode: 'none' };
      }

      if (rawValue >= ctcssMin) {
        return { mode: 'ctcss', value: rawValue };
      }

      let polarity: 'N' | 'R' = 'N';

      if (rawValue > reverseOffset) {
        rawValue -= reverseOffset;
        polarity = 'R';
      }

      const index = rawValue - 1;

      const code = kind.values[index] ?? 0;
      return { mode: 'dcs', code, polarity };
    }
    case 'ctcss-index': {
      const index = decodeInteger(raw);
      const tenths = kind.values[index] ?? kind.values[0] ?? 0;
      return { mode: 'ctcss', value: tenths };
    }
    case 'dcs-index': {
      const index = decodeInteger(raw);
      const code = kind.values[index] ?? 0;
      return { mode: 'dcs', code, polarity: 'N' };
    }
    case 'bcd-tone':
      return decodeBcdTone(raw);
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function encodeRawValue(
  kind: RadioMemoryMapValueKind | undefined,
  value: RadioSettingValue,
  byteLength: number,
  originalBytes?: readonly number[],
): number[] {
  const bytes = Array.from({ length: byteLength }, () => 0xff);

  if (!kind) {
    if (typeof value === 'number') {
      bytes[0] = value & 0xff;
    }

    return bytes;
  }

  switch (kind.kind) {
    case 'integer': {
      const scale = kind.scale ?? 1;
      return encodeInteger(typeof value === 'number' ? Math.round(value / scale) : value, byteLength);
    }
    case 'boolean': {
      bytes[0] = value ? 1 : 0;
      return bytes;
    }
    case 'enum': {
      const index = typeof value === 'string' ? kind.values.indexOf(value) : -1;
      bytes[0] = index >= 0 ? index : 0;
      return bytes;
    }
    case 'ascii':
      return encodeAscii(kind, value, byteLength, originalBytes);
    case 'digits': {
      const scale = kind.scale ?? 1;
      let numeric = typeof value === 'number' ? Math.round(value / scale) : 0;

      for (let index = byteLength - 1; index >= 0; index -= 1) {
        bytes[index] = numeric % 10;
        numeric = Math.floor(numeric / 10);
      }

      return bytes;
    }
    case 'dtmf': {
      const text = typeof value === 'string' ? value : '';
      const charset = kind.charset ?? DEFAULT_DTMF_CHARSET;

      for (let index = 0; index < byteLength; index += 1) {
        if (index < text.length) {
          const charIndex = charset.indexOf(text[index]);
          bytes[index] = charIndex >= 0 ? charIndex : 0xff;
        } else {
          bytes[index] = 0xff;
        }
      }

      return bytes;
    }
    case 'bbcd': {
      let numeric = typeof value === 'number' ? value : 0;
      const digits: number[] = [];

      for (let index = 0; index < byteLength * 2; index += 1) {
        digits.unshift(numeric % 10);
        numeric = Math.floor(numeric / 10);
      }

      for (let index = 0; index < byteLength; index += 1) {
        bytes[index] = ((digits[index * 2] & 0x0f) << 4) | (digits[index * 2 + 1] & 0x0f);
      }

      return bytes;
    }
    case 'lbcd': {
      if (value === null || value === undefined) {
        return Array.from({ length: byteLength }, () => 0xff);
      }

      const scale = kind.scale ?? 10;
      const hz = typeof value === 'number' ? value : 0;
      let word = Number.parseInt(Math.round(hz / scale).toString(10), 16);

      for (let index = 0; index < byteLength; index += 1) {
        bytes[index] = word & 0xff;
        word >>= 8;
      }

      return bytes;
    }
    case 'tone': {
      const ctcssMin = kind.ctcssMin ?? 0x0258;
      const reverseOffset = kind.reverseOffset ?? 0x69;
      let rawValue = 0;

      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const tone = value as { mode?: string; value?: number; code?: number; polarity?: string };

        if (tone.mode === 'ctcss' && typeof tone.value === 'number') {
          rawValue = tone.value;
        } else if (tone.mode === 'dcs' && typeof tone.code === 'number') {
          const index = kind.values.indexOf(tone.code);
          rawValue = index >= 0 ? index + 1 : 0;

          if (tone.polarity === 'R') {
            rawValue += reverseOffset;
          }
        }
      }

      if (rawValue >= ctcssMin || rawValue === 0) {
        // CTCSS or none: write LE u16
      }

      bytes[0] = rawValue & 0xff;
      bytes[1] = (rawValue >> 8) & 0xff;
      return bytes;
    }
    case 'ctcss-index': {
      const tone = value && typeof value === 'object' && !Array.isArray(value) ? (value as { mode?: string; value?: number }) : undefined;
      const tenths = tone?.mode === 'ctcss' && typeof tone.value === 'number' ? tone.value : 0;
      const index = kind.values.indexOf(tenths);
      return encodeInteger(index >= 0 ? index : 0, byteLength);
    }
    case 'dcs-index': {
      const tone = value && typeof value === 'object' && !Array.isArray(value) ? (value as { mode?: string; code?: number }) : undefined;
      const code = tone?.mode === 'dcs' && typeof tone.code === 'number' ? tone.code : 0;
      const index = kind.values.indexOf(code);
      return encodeInteger(index >= 0 ? index : 0, byteLength);
    }
    case 'bcd-tone':
      throw new Error('bcd-tone encode is not supported');
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function fieldElementByteLength(field: RadioMemoryMapField): number {
  if (field.type === 'u32') {
    return 4;
  }

  if (field.type === 'u16') {
    return 2;
  }

  if (field.type === 'bits') {
    return 0;
  }

  if (
    field.value?.kind === 'ascii' ||
    field.value?.kind === 'digits' ||
    field.value?.kind === 'dtmf' ||
    field.value?.kind === 'bbcd' ||
    field.value?.kind === 'lbcd'
  ) {
    return field.value.length;
  }

  if (field.value?.kind === 'tone') {
    return 2;
  }

  return 1;
}

function fieldByteLength(field: RadioMemoryMapField): number {
  return fieldElementByteLength(field) * (field.count ?? 1);
}

/**
 * Chirp-style bitfields: declaration order is MSB → LSB within each byte.
 */
class BitfieldCursor {
  private radioAddress: number;
  private bitIndex = -1;
  private currentByte = 0;
  private dirty = false;

  constructor(
    private readonly contents: Uint8Array,
    private readonly memoryConfig: RadioMemoryConfig,
    startRadioAddress: number,
  ) {
    this.radioAddress = startRadioAddress;
  }

  private load(): void {
    if (this.bitIndex >= 0) {
      return;
    }

    this.currentByte = readByte(this.contents, bufferOffsetFor(this.radioAddress, this.memoryConfig, this.contents));
    this.bitIndex = 7;
    this.dirty = false;
  }

  private flushByte(): void {
    if (this.dirty) {
      writeByte(this.contents, bufferOffsetFor(this.radioAddress, this.memoryConfig, this.contents), this.currentByte);
      this.dirty = false;
    }
  }

  read(width: number): number {
    let result = 0;

    for (let bit = 0; bit < width; bit += 1) {
      this.load();
      result = (result << 1) | ((this.currentByte >> this.bitIndex) & 1);
      this.bitIndex -= 1;

      if (this.bitIndex < 0) {
        this.radioAddress += 1;
      }
    }

    return result;
  }

  write(width: number, value: number): void {
    for (let bit = width - 1; bit >= 0; bit -= 1) {
      this.load();
      const mask = 1 << this.bitIndex;

      if ((value >> bit) & 1) {
        this.currentByte |= mask;
      } else {
        this.currentByte &= ~mask;
      }

      this.dirty = true;
      this.bitIndex -= 1;

      if (this.bitIndex < 0) {
        this.flushByte();
        this.radioAddress += 1;
      }
    }
  }

  /**
   * Absolute radio address of the next unused byte after this bitfield group.
   */
  nextRadioAddress(): number {
    this.flushByte();

    if (this.bitIndex >= 0) {
      return this.radioAddress + 1;
    }

    return this.radioAddress;
  }
}

function decodeStruct(
  struct: RadioMemoryMapStruct,
  contents: Uint8Array,
  memoryConfig: RadioMemoryConfig,
  instanceIndex: number,
): Record<string, RadioSettingValue> {
  const base = structInstanceAddress(struct, instanceIndex);
  const result: Record<string, RadioSettingValue> = {};
  let radioAddress = base;
  let bitCursor: BitfieldCursor | undefined;

  for (const field of struct.fields) {
    if (field.type === 'bits') {
      if (!bitCursor) {
        bitCursor = new BitfieldCursor(contents, memoryConfig, radioAddress);
      }

      const raw = bitCursor.read(field.width ?? 1);

      if (!field.reserved) {
        result[field.id] = decodeRawValue(field.value ?? { kind: 'integer' }, raw);
      }

      continue;
    }

    if (bitCursor) {
      radioAddress = bitCursor.nextRadioAddress();
      bitCursor = undefined;
    }

    const length = fieldByteLength(field);
    const bytes: number[] = [];

    for (let index = 0; index < length; index += 1) {
      bytes.push(readByte(contents, bufferOffsetFor(radioAddress + index, memoryConfig, contents)));
    }

    if (!field.reserved) {
      if ((field.type === 'u16' || field.type === 'u32' || field.type === 'u8') && field.count !== undefined) {
        const elementWidth = fieldElementByteLength(field);
        const kind = field.value ?? { kind: 'integer' };
        const items: number[] = [];

        for (let element = 0; element < field.count; element += 1) {
          const offset = element * elementWidth;
          const slice =
            elementWidth === 1 ? bytes[offset] : bytes.slice(offset, offset + elementWidth);
          items.push(decodeRawValue(kind, slice) as number);
        }

        result[field.id] = items;
      } else if (field.type === 'u16' || field.type === 'u32') {
        result[field.id] = decodeRawValue(field.value ?? { kind: 'integer' }, bytes);
      } else {
        result[field.id] = decodeRawValue(field.value, length === 1 ? bytes[0] : bytes);
      }
    }

    radioAddress += length;
  }

  return result;
}

function encodeStruct(
  struct: RadioMemoryMapStruct,
  values: Record<string, RadioSettingValue>,
  contents: Uint8Array,
  memoryConfig: RadioMemoryConfig,
  instanceIndex: number,
): void {
  const base = structInstanceAddress(struct, instanceIndex);
  let radioAddress = base;
  let bitCursor: BitfieldCursor | undefined;
  let bitStartAddress = base;

  for (const field of struct.fields) {
    if (field.type === 'bits') {
      if (!bitCursor) {
        bitStartAddress = radioAddress;
        bitCursor = new BitfieldCursor(contents, memoryConfig, bitStartAddress);
      }

      const width = field.width ?? 1;

      if (field.reserved) {
        // Advance by reading existing bits (preserves memory)
        bitCursor.read(width);
      } else {
        const encoded = encodeRawValue(field.value ?? { kind: 'integer' }, values[field.id] ?? 0, 1);
        bitCursor.write(width, encoded[0]);
      }

      continue;
    }

    if (bitCursor) {
      radioAddress = bitCursor.nextRadioAddress();
      bitCursor = undefined;
    }

    const length = fieldByteLength(field);

    if (field.reserved) {
      radioAddress += length;
      continue;
    }

    const settingValue = values[field.id];
    const originalBytes: number[] | undefined = field.value?.kind === 'ascii' ? [] : undefined;

    if (originalBytes) {
      for (let index = 0; index < length; index += 1) {
        originalBytes.push(readByte(contents, bufferOffsetFor(radioAddress + index, memoryConfig, contents)));
      }
    }

    if (field.type === 'u16' || field.type === 'u32') {
      const encoded = encodeRawValue(field.value ?? { kind: 'integer' }, settingValue ?? 0, length, originalBytes);

      for (let index = 0; index < length; index += 1) {
        writeByte(contents, bufferOffsetFor(radioAddress + index, memoryConfig, contents), encoded[index] ?? 0);
      }
    } else {
      const encoded = encodeRawValue(
        field.value,
        settingValue ?? (field.value?.kind === 'ascii' ? '' : 0),
        length,
        originalBytes,
      );

      for (let index = 0; index < length; index += 1) {
        writeByte(contents, bufferOffsetFor(radioAddress + index, memoryConfig, contents), encoded[index]);
      }
    }

    radioAddress += length;
  }

  if (bitCursor) {
    bitCursor.nextRadioAddress();
  }
}

function emptyWhenMatches(byte: number, equals: number | number[]): boolean {
  if (Array.isArray(equals)) {
    return equals.includes(byte);
  }

  return byte === equals;
}

function countFromSpec(countFrom: RadioMemoryMapCountFrom): { address: number; byteLength: number } {
  if (typeof countFrom === 'object' && countFrom !== null && 'seek' in countFrom) {
    return {
      address: parseSeekAddress(countFrom.seek),
      byteLength: countFrom.type === 'u8' ? 1 : 2,
    };
  }

  return { address: parseSeekAddress(countFrom), byteLength: 2 };
}

/** Slots in use at `countFrom` (u8 or little-endian u16), clamped to `count`. */
function usedSlotCount(struct: RadioMemoryMapStruct, contents: Uint8Array, memoryConfig: RadioMemoryConfig): number {
  const count = struct.count ?? 1;

  if (struct.countFrom === undefined) {
    return count;
  }

  const { address, byteLength } = countFromSpec(struct.countFrom);
  const lo = readByte(contents, bufferOffsetFor(address, memoryConfig, contents));

  if (byteLength === 1) {
    return Math.min(count, lo);
  }

  const hi = readByte(contents, bufferOffsetFor(address + 1, memoryConfig, contents));

  return Math.min(count, lo | (hi << 8));
}

function isStructInstanceEmpty(
  struct: RadioMemoryMapStruct,
  contents: Uint8Array,
  memoryConfig: RadioMemoryConfig,
  instanceIndex: number,
): boolean {
  if (!struct.emptyWhen) {
    return false;
  }

  const base = structInstanceAddress(struct, instanceIndex);
  const offset = struct.emptyWhen.offset ?? 0;
  const probeByte = readByte(contents, bufferOffsetFor(base + offset, memoryConfig, contents));

  return emptyWhenMatches(probeByte, struct.emptyWhen.equals);
}

function clearStructInstance(
  struct: RadioMemoryMapStruct,
  contents: Uint8Array,
  memoryConfig: RadioMemoryConfig,
  instanceIndex: number,
): void {
  const base = structInstanceAddress(struct, instanceIndex);
  const length = struct.stride ?? 16;

  for (let index = 0; index < length; index += 1) {
    writeByte(contents, bufferOffsetFor(base + index, memoryConfig, contents), 0xff);
  }
}

function channelBoundStructIds(memoryMap: RadioMemoryMap): Set<string> {
  const bindings = memoryMap.channelBindings;

  if (!bindings) {
    return new Set();
  }

  const ids = new Set<string>([bindings.records]);

  if (bindings.names) {
    ids.add(bindings.names);
  }

  if (bindings.extras) {
    ids.add(bindings.extras);
  }

  return ids;
}

/**
 * Repeated and channel-bound structs decode/encode as arrays; radio-wide
 * singleton structs stay a plain object so settings bags stay unchanged.
 */
function structUsesArrayShape(memoryMap: RadioMemoryMap, struct: RadioMemoryMapStruct): boolean {
  const count = struct.count ?? 1;

  if (count > 1) {
    return true;
  }

  if (memoryMap.zoneBindings?.records === struct.id) {
    return true;
  }

  return channelBoundStructIds(memoryMap).has(struct.id);
}

/**
 * Decode radio-wide settings from a memory image using a JSON memory map.
 * With `pageTable`, every `seek` and `countFrom` is a logical address.
 */
export function decodeMemoryMap(memoryMap: RadioMemoryMap, contents: Uint8Array, memoryConfig: RadioMemoryConfig): RadioSettings {
  assertPagedFeaturesAllowed(memoryMap);

  const { contents: decodeContents, memoryConfig: decodeConfig } = memoryMap.pageTable ? pagedLogicalImage(memoryMap, memoryMap.pageTable, contents, memoryConfig) : { contents, memoryConfig };

  const settings: RadioSettings = {};

  for (const struct of memoryMap.structs) {
    const count = struct.count ?? 1;

    if (structUsesArrayShape(memoryMap, struct)) {
      const items: RadioSettingValue[] = [];
      const used = usedSlotCount(struct, decodeContents, decodeConfig);

      for (let index = 0; index < count; index += 1) {
        if (index >= used || isStructInstanceEmpty(struct, decodeContents, decodeConfig, index)) {
          items.push(null);
        } else {
          items.push(decodeStruct(struct, decodeContents, decodeConfig, index));
        }
      }

      settings[struct.id] = items;
    } else {
      settings[struct.id] = decodeStruct(struct, decodeContents, decodeConfig, 0);
    }
  }

  return settings;
}

/**
 * Encode radio-wide settings into an existing memory image in place.
 * Returns the same buffer for convenience. With `pageTable` the image is returned unchanged.
 */
export function encodeMemoryMap(
  memoryMap: RadioMemoryMap,
  settings: RadioSettings,
  contents: Uint8Array,
  memoryConfig: RadioMemoryConfig,
): Uint8Array {
  assertPagedFeaturesAllowed(memoryMap);

  if (memoryMap.pageTable) {
    return contents;
  }

  for (const struct of memoryMap.structs) {
    const count = struct.count ?? 1;
    const value = settings[struct.id];

    if (structUsesArrayShape(memoryMap, struct)) {
      const items = Array.isArray(value) ? value : [];

      for (let index = 0; index < count; index += 1) {
        const item = items[index];

        if (item === null || item === undefined) {
          if (struct.clearEmpty) {
            clearStructInstance(struct, contents, memoryConfig, index);
          }

          continue;
        }

        const record =
          item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, RadioSettingValue>) : {};
        encodeStruct(struct, record, contents, memoryConfig, index);
      }
    } else {
      const record =
        value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, RadioSettingValue>) : {};
      encodeStruct(struct, record, contents, memoryConfig, 0);
    }
  }

  return contents;
}
