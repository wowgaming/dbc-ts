import { describe, expect, it } from 'vitest';
import * as wotlk from '../definitions/3.3.5.12340.js';
import * as cata from '../definitions/4.3.4.15595.js';
import { applyOverrides, overrides } from '../scripts/definition-overrides.js';
import { openDbc, type TableSchema } from '../src/index.js';
import { Bytes, equalBytes, wdbc } from './build.js';

const schema: TableSchema = {
  name: 'Spell',
  build: '3.3.5.12340',
  locales: 16,
  fields: [
    { name: 'ID', type: 'int32', isId: true },
    { name: 'Attributes', type: 'int32' },
    { name: 'SpellClassMask', type: 'int32', arraySize: 3 },
  ],
};
const list = {
  '3.3.5.12340': { Spell: { Attributes: 'uint32', SpellClassMask: 'uint32' } },
} as const;

describe('definition overrides', () => {
  it('changes the type of the listed columns only', () => {
    expect(applyOverrides(schema, '3.3.5.12340', 'Spell', list).fields).toEqual([
      { name: 'ID', type: 'int32', isId: true },
      { name: 'Attributes', type: 'uint32' },
      { name: 'SpellClassMask', type: 'uint32', arraySize: 3 },
    ]);
    expect(schema.fields[1]!.type).toBe('int32');
  });

  it('leaves other builds and tables alone', () => {
    expect(applyOverrides(schema, '2.4.3.8606', 'Spell', list)).toBe(schema);
    expect(applyOverrides(schema, '3.3.5.12340', 'Item', list)).toBe(schema);
  });

  it('fails when a listed column is gone', () => {
    const renamed = { ...schema, fields: schema.fields.filter((f) => f.name !== 'Attributes') };
    expect(() => applyOverrides(renamed, '3.3.5.12340', 'Spell', list)).toThrow(
      'Spell 3.3.5.12340 has no column Attributes to override',
    );
  });

  it('is applied to the bundled definitions', () => {
    const bundled: Record<string, typeof wotlk.definitions> = {
      [wotlk.build]: wotlk.definitions,
      [cata.build]: cata.definitions,
    };
    expect(Object.keys(overrides).sort()).toEqual(Object.keys(bundled).sort());
    for (const [build, tables] of Object.entries(overrides)) {
      for (const [table, columns] of Object.entries(tables)) {
        const fields = bundled[build]![table]!.fields;
        for (const [name, type] of Object.entries(columns)) {
          expect(fields.find((f) => f.name === name)?.type).toBe(type);
        }
      }
    }
  });

  it('keeps columns with meaningful negative values signed', () => {
    const type = (defs: typeof wotlk.definitions, table: string, name: string) =>
      defs[table]!.fields.find((f) => f.name === name)?.type;
    expect(type(wotlk.definitions, 'Spell', 'EquippedItemSubclass')).toBe('int32');
    expect(type(wotlk.definitions, 'Spell', 'EffectMiscValue')).toBe('int32');
    expect(type(wotlk.definitions, 'ScreenEffect', 'Param')).toBe('int32');
    expect(type(cata.definitions, 'JournalEncounterItem', 'DifficultyMask')).toBe('int32');
    expect(type(cata.definitions, 'SpellEquippedItems', 'EquippedItemSubclass')).toBe('int32');
  });

  it('leaves 1.12.1 and 2.4.3 as WoWDBDefs writes them', () => {
    expect(overrides['1.12.1.5875']).toBeUndefined();
    expect(overrides['2.4.3.8606']).toBeUndefined();
  });

  it('reads 3.3.5 Spell masks with bit 31 set as positive numbers', () => {
    const spell = wotlk.definitions.Spell!;
    // File field indexes from AzerothCore's SpellEntry in DBCStructure.h.
    const fields = new Array<number>(234).fill(0);
    fields[0] = 1;
    fields[4] = 0x80000000; // Attributes
    fields[12] = 0x80000000; // ShapeshiftMask[0]
    fields[69] = 0xffffffff; // EquippedItemSubclass, where -1 means any subclass
    const bytes = wdbc(234, 936, [new Bytes().u32(...fields).done()], new Uint8Array([0]));
    const table = openDbc(bytes, { schema: spell });
    expect(table.getValue(0, 'Attributes')).toBe(0x80000000);
    expect(table.getValue(0, 'ShapeshiftMask')).toEqual([0x80000000, 0]);
    expect(table.getValue(0, 'EquippedItemSubclass')).toBe(-1);
    expect(equalBytes(table.toBytes(), bytes)).toBe(true);
  });

  it('reads 3.3.5 ARGB colours and 4.3.4 split Spell masks as positive numbers', () => {
    // ParticleColor: ID, Start[3], MID[3], End[3].
    const colours = new Bytes().u32(1, 0xff000000, 0xffff00ff, 0, 0, 0, 0, 0, 0, 0x1e000000).done();
    const particles = wdbc(10, 40, [colours], new Uint8Array([0]));
    const particle = openDbc(particles, { schema: wotlk.definitions.ParticleColor! });
    expect(particle.getValue(0, 'Start')).toEqual([0xff000000, 0xffff00ff, 0]);
    expect(equalBytes(particle.toBytes(), particles)).toBe(true);

    // SpellInterrupts: ID, AuraInterruptFlags[2], ChannelInterruptFlags[2], InterruptFlags.
    const flags = new Bytes().u32(1, 0x80080000, 0, 0xffffffff, 0, 0x0f).done();
    const interrupts = wdbc(6, 24, [flags], new Uint8Array([0]));
    const spell = openDbc(interrupts, { schema: cata.definitions.SpellInterrupts! });
    expect(spell.getValue(0, 'AuraInterruptFlags')).toEqual([0x80080000, 0]);
    expect(spell.getValue(0, 'ChannelInterruptFlags')).toEqual([0xffffffff, 0]);
    expect(equalBytes(spell.toBytes(), interrupts)).toBe(true);
  });
});
