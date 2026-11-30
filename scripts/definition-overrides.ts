// Local corrections applied on top of WoWDBDefs by scripts/update-definitions.ts, per build,
// table and column. Keep this list short: a fix that WoWDBDefs accepts belongs there instead.
import type { TableSchema, ValueType } from '../src/index.js';

export type DefinitionOverrides = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, ValueType>>>>>
>;

// WoWDBDefs writes every 3.3.5 integer as signed <32>, because these old clients carry no
// column metadata to say otherwise (later clients declare even their bit masks as signed). Read
// as int32, a Spell.dbc mask with bit 31 set comes out negative, e.g. Attributes 0x80000000 as
// -2147483648. AzerothCore and TrinityCore (src/server/shared/DataStores/DBCStructure.h) read
// all of these as uint32; they keep int32 only for columns with real negative values, such as
// EquippedItemSubclass and EquippedItemInvTypes, whose -1 means "any" and stay signed here.
const SPELL_335_MASKS = [
  'Attributes',
  'AttributesEx',
  'AttributesExB',
  'AttributesExC',
  'AttributesExD',
  'AttributesExE',
  'AttributesExF',
  'AttributesExG',
  'ShapeshiftMask',
  'ShapeshiftExclude',
  'Targets',
  'TargetCreatureType',
  'FacingCasterFlags',
  'InterruptFlags',
  'AuraInterruptFlags',
  'ChannelInterruptFlags',
  'ProcTypeMask',
  'EffectSpellClassMaskA',
  'EffectSpellClassMaskB',
  'EffectSpellClassMaskC',
  'SpellClassMask',
  'SchoolMask',
];

export const overrides: DefinitionOverrides = {
  '3.3.5.12340': {
    Spell: Object.fromEntries(SPELL_335_MASKS.map((name) => [name, 'uint32'])),
  },
};

/**
 * Returns the schema with the overrides for its build and table applied. Throws when an override
 * names a column the schema lacks, so a WoWDBDefs rename cannot silently drop a fix.
 */
export function applyOverrides(
  schema: TableSchema,
  build: string,
  table: string,
  list: DefinitionOverrides = overrides,
): TableSchema {
  const columns = list[build]?.[table];
  if (!columns) return schema;
  const fields = schema.fields.map((f) =>
    f.name in columns ? { ...f, type: columns[f.name]! } : f,
  );
  const missing = Object.keys(columns).filter((name) => !fields.some((f) => f.name === name));
  if (missing.length > 0) {
    throw new Error(`${table} ${build} has no column ${missing.join(', ')} to override`);
  }
  return { ...schema, fields };
}
