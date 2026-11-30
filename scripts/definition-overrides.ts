// Local corrections applied on top of WoWDBDefs by scripts/update-definitions.ts, per build,
// table and column. Keep this list short: a fix that WoWDBDefs accepts belongs there instead.
import type { TableSchema, ValueType } from '../src/index.js';

export type DefinitionOverrides = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, ValueType>>>>>
>;

// WoWDBDefs writes every 3.3.5 and 4.3.4 integer as signed <32>, because these old clients carry
// no column metadata to say otherwise (later clients declare even their bit masks as signed).
// Read as int32, a mask or colour with bit 31 set comes out negative, e.g. Spell Attributes
// 0x80000000 as -2147483648. The columns below are bit masks, packed ARGB colours or MD5 words,
// so they are read as uint32. Each was checked against the real client files of its build, and
// for 3.3.5 against AzerothCore's src/server/shared/DataStores/DBCStructure.h, which reads them
// as uint32 too.
//
// Columns whose negative values are numbers stay signed: -1 meaning "any" or "none" (such as
// Spell EquippedItemSubclass), PowerType -2 for health, offsets and coordinates. A mask whose -1
// means "all" is still a mask (SkillRaceClassInfo RaceMask) and is read as uint32. ScreenEffect
// Param stays signed because its meaning depends on the effect.
//
// One override is a type fix rather than a sign fix: 3.3.5 VehicleSeat, see below. It belongs
// upstream and stays here until WoWDBDefs fixes the type.
// 1.12.1 and 2.4.3 have no overrides: there are no client files at hand to check them against.
const uint32 = (...names: string[]): Record<string, ValueType> =>
  Object.fromEntries(names.map((name) => [name, 'uint32']));

const SPELL_ATTRIBUTES = [
  'Attributes',
  'AttributesEx',
  'AttributesExB',
  'AttributesExC',
  'AttributesExD',
  'AttributesExE',
  'AttributesExF',
  'AttributesExG',
];

// Colours are 0xAARRGGBB: an opaque colour has bit 31 set.
const COLOURS = {
  LightIntBand: uint32('Data'),
  ParticleColor: uint32('Start', 'MID', 'End'),
};

// Bit masks (race masks among them) and MD5 words, in the same columns in 3.3.5 and 4.3.4.
const MASKS = {
  BannedAddons: uint32('NameMD5', 'VersionMD5'),
  HelmetGeosetVisData: uint32('HideGeoset'),
  SkillRaceClassInfo: uint32('RaceMask', 'ClassMask'),
  Talent: uint32('CategoryMask'),
  TotemCategory: uint32('TotemCategoryMask'),
  Vehicle: uint32('Flags'),
};

export const overrides: DefinitionOverrides = {
  '3.3.5.12340': {
    ...COLOURS,
    ...MASKS,
    Spell: uint32(
      ...SPELL_ATTRIBUTES,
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
      // An item ID for most effects, a mask for a few; DBCStructure.h reads it as uint32.
      'EffectItemType',
    ),
    // DBCStructure.h skips RaceMask but reads ClassMask as uint32.
    TalentTab: uint32('RaceMask', 'ClassMask'),
    // m_flags and m_flagsB in DBCStructure.h, which WoWDBDefs types as float.
    VehicleSeat: uint32('Field_3_3_5_12213_001', 'Field_3_3_5_12213_043'),
  },
  // Cataclysm moved most Spell columns into tables of their own.
  '4.3.4.15595': {
    ...COLOURS,
    ...MASKS,
    AreaTable: uint32('Flags'),
    ItemNameDescription: uint32('Color'),
    // Complements such as 0xfffffffe, "all but the first faction", on Baradin Hold items.
    JournalEncounter: uint32('DifficultyMask'),
    JournalEncounterItem: uint32('DifficultyMask', 'FactionMask'),
    JournalEncounterSection: uint32('DifficultyMask'),
    Spell: uint32(
      ...SPELL_ATTRIBUTES,
      'AttributesExH',
      'AttributesExI',
      'AttributesExJ',
      'SchoolMask',
    ),
    SpellActivationOverlay: uint32('Color', 'IconHighlightSpellClassMask'),
    SpellAuraOptions: uint32('ProcTypeMask'),
    SpellCastingRequirements: uint32('FacingCasterFlags'),
    SpellClassOptions: uint32('SpellClassMask'),
    SpellEffect: uint32('EffectSpellClassMask', 'EffectItemType'),
    SpellFlyout: uint32('RaceMask', 'ClassMask'),
    SpellInterrupts: uint32('InterruptFlags', 'AuraInterruptFlags', 'ChannelInterruptFlags'),
    SpellShapeshift: uint32('ShapeshiftMask', 'ShapeshiftExclude'),
    SpellTargetRestrictions: uint32('Targets', 'TargetCreatureType'),
    TalentTab: uint32('ClassMask'),
    UnitPowerBar: uint32('Color'),
    VehicleSeat: uint32('Flags', 'FlagsB'),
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
