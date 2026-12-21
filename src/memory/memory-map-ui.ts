import type {
  RadioMemoryMap,
  RadioMemoryMapFieldUi,
  RadioMemoryMapGroup,
  RadioMemoryMapGroupWarning,
  RadioMemoryMapValueKind,
  RadioSettingValue,
} from '@springfield/ham-radio-api';

/** `RadioMemoryMapFieldUi` plus optional display offset until ham-radio-api publishes it. */
export type RadioMemoryMapFieldUiWithStorage = RadioMemoryMapFieldUi & {
  storageOffset?: number;
};

function positiveDisplayScale(scale: number | undefined): number {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * Stored-unit offset applied before `scale` divides for display (default 0).
 */
export function memoryMapStorageOffset(ui: Pick<RadioMemoryMapFieldUiWithStorage, 'storageOffset'>): number {
  const offset = ui.storageOffset;

  if (typeof offset === 'number' && Number.isFinite(offset)) {
    return offset;
  }

  return 0;
}

/**
 * Convert a stored EEPROM integer to display units: (stored + storageOffset) / scale.
 */
export function storedUnitsToDisplay(stored: number, scale: number | undefined, storageOffset: number): number {
  return (stored + storageOffset) / positiveDisplayScale(scale);
}

/**
 * Convert display units back to stored EEPROM units: round(display × scale) - storageOffset.
 */
export function displayUnitsToStored(display: number, scale: number | undefined, storageOffset: number): number {
  return Math.round(display * positiveDisplayScale(scale)) - storageOffset;
}

/**
 * Flattened field descriptor for schema-driven settings UI.
 */
export interface RadioMemoryMapUiField {
  /** Dot path into decoded settings, e.g. settings.squelch or pttid.0.code */
  path: string;
  structId: string;
  fieldId: string;
  arrayIndex?: number;
  /** Profile id when this field's struct is listed in `memoryMap.profiles`. */
  profileId?: string;
  ui: RadioMemoryMapFieldUiWithStorage;
  value?: RadioMemoryMapValueKind;
}

function profileIdsByStructId(memoryMap: RadioMemoryMap): Map<string, string> {
  const ids = new Map<string, string>();

  for (const profile of memoryMap.profiles ?? []) {
    for (const structId of profile.structs) {
      if (!ids.has(structId)) {
        ids.set(structId, profile.id);
      }
    }
  }

  return ids;
}

function channelBoundFieldIds(memoryMap: RadioMemoryMap): Set<string> {
  const bindings = memoryMap.channelBindings;
  const ids = new Set<string>();

  if (!bindings) {
    return ids;
  }

  for (const key of [
    bindings.receiveFrequency,
    bindings.transmitFrequency,
    bindings.receiveTone,
    bindings.transmitTone,
    bindings.nameField,
  ]) {
    if (key) {
      ids.add(key);
    }
  }

  return ids;
}

/**
 * Collect writable UI fields from a memory map, in declaration order.
 * Channel-bound structs are skipped (use {@link collectChannelMemoryMapUiFields}).
 */
export function collectMemoryMapUiFields(memoryMap: RadioMemoryMap): RadioMemoryMapUiField[] {
  const fields: RadioMemoryMapUiField[] = [];
  const channelStructIds = new Set<string>();
  const profileIds = profileIdsByStructId(memoryMap);

  if (memoryMap.channelBindings) {
    channelStructIds.add(memoryMap.channelBindings.records);

    if (memoryMap.channelBindings.names) {
      channelStructIds.add(memoryMap.channelBindings.names);
    }

    if (memoryMap.channelBindings.extras) {
      channelStructIds.add(memoryMap.channelBindings.extras);
    }
  }

  for (const struct of memoryMap.structs) {
    if (channelStructIds.has(struct.id)) {
      continue;
    }

    const count = struct.count ?? 1;
    const profileId = profileIds.get(struct.id);

    for (let index = 0; index < count; index += 1) {
      for (const field of struct.fields) {
        if (field.reserved || !field.ui) {
          continue;
        }

        const path =
          count > 1 ? `${struct.id}.${index}.${field.id}` : `${struct.id}.${field.id}`;

        const label =
          count > 1 && !profileId && field.ui.label.indexOf('%') === -1
            ? `${field.ui.label} ${index + 1}`
            : field.ui.label;

        fields.push({
          path,
          structId: struct.id,
          fieldId: field.id,
          arrayIndex: count > 1 ? index : undefined,
          ...(profileId ? { profileId } : {}),
          ui: { ...field.ui, label },
          value: field.value,
        });
      }
    }
  }

  return fields;
}

/**
 * Collect per-channel UI fields from the `channelBindings.records` struct.
 * Skips reserved fields, fields without `ui`, and fields bound onto RadioChannel.
 */
export function collectChannelMemoryMapUiFields(memoryMap: RadioMemoryMap): RadioMemoryMapUiField[] {
  const bindings = memoryMap.channelBindings;

  if (!bindings) {
    return [];
  }

  const struct = memoryMap.structs.find((entry) => entry.id === bindings.records);
  const extrasStruct = bindings.extras ? memoryMap.structs.find((entry) => entry.id === bindings.extras) : undefined;

  if (!struct) {
    return [];
  }

  const boundIds = channelBoundFieldIds(memoryMap);
  const fields: RadioMemoryMapUiField[] = [];

  for (const source of [struct, extrasStruct]) {
    if (!source) {
      continue;
    }

    for (const field of source.fields) {
      if (field.reserved || !field.ui || boundIds.has(field.id)) {
        continue;
      }

      fields.push({
        path: field.id,
        structId: source.id,
        fieldId: field.id,
        ui: field.ui,
        value: field.value,
      });
    }
  }

  return fields;
}

/**
 * Format a decoded memory-map field value for read-only display (e.g. channel table).
 */
export function formatMemoryMapFieldValue(
  value: RadioSettingValue | undefined,
  field: Pick<RadioMemoryMapUiField, 'value' | 'fieldId'>,
): string {
  if (value === undefined || value === null) {
    return '';
  }

  if (field.value?.kind === 'enum' && typeof value === 'string') {
    return value;
  }

  if (field.value?.kind === 'boolean' || typeof value === 'boolean') {
    if (field.fieldId === 'wide') {
      return value ? 'Wide' : 'Narrow';
    }

    if (field.fieldId === 'scan') {
      return value ? 'On' : 'Off';
    }

    return value ? 'On' : 'Off';
  }

  if (field.fieldId === 'lowpower' && typeof value === 'number') {
    return value === 0 ? 'High' : 'Low';
  }

  if (field.fieldId === 'scode' && typeof value === 'number') {
    return String(value + 1);
  }

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return '';
}

/**
 * Group UI fields by their ui.group key, preserving first-seen group order.
 */
export function groupMemoryMapUiFields(fields: RadioMemoryMapUiField[]): Map<string, RadioMemoryMapUiField[]> {
  const groups = new Map<string, RadioMemoryMapUiField[]>();

  for (const field of fields) {
    const existing = groups.get(field.ui.group);

    if (existing) {
      existing.push(field);
    } else {
      groups.set(field.ui.group, [field]);
    }
  }

  return groups;
}

/**
 * Flattened settings group for schema-driven forms (left navigation).
 */
export interface RadioMemoryMapUiGroup {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  warning?: RadioMemoryMapGroupWarning;
  fields: RadioMemoryMapUiField[];
  /** Panel sections. Empty when the group has no sub-groups in use. */
  groups: RadioMemoryMapUiSubgroup[];
}

/**
 * Flattened panel section inside a settings group.
 */
export interface RadioMemoryMapUiSubgroup {
  id: string;
  label: string;
  description?: string;
  fields: RadioMemoryMapUiField[];
}

function fallbackGroupLabel(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function fieldUiOrder(field: RadioMemoryMapUiField): number | undefined {
  const extra = field.ui as RadioMemoryMapUiField['ui'] & { order?: number };
  return typeof extra.order === 'number' && Number.isFinite(extra.order) ? extra.order : undefined;
}

function sortUiFields(fields: RadioMemoryMapUiField[]): RadioMemoryMapUiField[] {
  return fields
    .map((field, index) => ({ field, index }))
    .sort((left, right) => {
      const leftOrder = fieldUiOrder(left.field) ?? Number.POSITIVE_INFINITY;
      const rightOrder = fieldUiOrder(right.field) ?? Number.POSITIVE_INFINITY;

      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }

      return left.index - right.index;
    })
    .map((entry) => entry.field);
}

function collectUiSubgroups(
  declared: RadioMemoryMapGroup | undefined,
  fields: RadioMemoryMapUiField[],
): RadioMemoryMapUiSubgroup[] {
  const grouped = new Map<string, RadioMemoryMapUiField[]>();

  for (const field of fields) {
    const subgroupId = field.ui.subgroup;

    if (!subgroupId) {
      continue;
    }

    const existing = grouped.get(subgroupId);

    if (existing) {
      existing.push(field);
    } else {
      grouped.set(subgroupId, [field]);
    }
  }

  if (grouped.size === 0) {
    return [];
  }

  const result: RadioMemoryMapUiSubgroup[] = [];
  const seen = new Set<string>();

  for (const subgroup of declared?.groups ?? []) {
    const subgroupFields = grouped.get(subgroup.id);

    if (!subgroupFields || subgroupFields.length === 0) {
      continue;
    }

    seen.add(subgroup.id);
    result.push({
      id: subgroup.id,
      label: subgroup.label,
      description: subgroup.description,
      fields: sortUiFields(subgroupFields),
    });
  }

  for (const [id, subgroupFields] of grouped) {
    if (seen.has(id)) {
      continue;
    }

    result.push({
      id,
      label: fallbackGroupLabel(id),
      fields: sortUiFields(subgroupFields),
    });
  }

  return result;
}

function toUiGroup(
  id: string,
  label: string,
  fields: RadioMemoryMapUiField[],
  declared?: RadioMemoryMapGroup,
): RadioMemoryMapUiGroup {
  return {
    id,
    label,
    description: declared?.description,
    icon: declared?.icon,
    warning: declared?.warning,
    fields: sortUiFields(fields),
    groups: collectUiSubgroups(declared, fields),
  };
}

/**
 * Collect radio-wide UI fields grouped for display.
 * Declared `memoryMap.groups` set label, icon, warning, and order for the left nav.
 * Nested `groups` plus field `ui.subgroup` become panel sections.
 * `ui.order` sorts fields within a group or section; EEPROM layout stays declaration order.
 * Groups with no fields are omitted. Fields whose `ui.group` is not declared
 * still appear, in first-seen order, after declared groups.
 */
export function collectMemoryMapUiGroups(memoryMap: RadioMemoryMap): RadioMemoryMapUiGroup[] {
  const grouped = groupMemoryMapUiFields(collectMemoryMapUiFields(memoryMap));
  const result: RadioMemoryMapUiGroup[] = [];
  const seen = new Set<string>();

  for (const group of memoryMap.groups ?? []) {
    const fields = grouped.get(group.id);

    if (!fields || fields.length === 0) {
      continue;
    }

    seen.add(group.id);
    result.push(toUiGroup(group.id, group.label, fields, group));
  }

  for (const [id, fields] of grouped) {
    if (seen.has(id)) {
      continue;
    }

    result.push(toUiGroup(id, fallbackGroupLabel(id), fields));
  }

  return result;
}
