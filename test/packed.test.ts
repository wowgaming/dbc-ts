import { describe, expect, it } from 'vitest';
import { packSchemas, schemaFromDbd, unpackSchemas } from '../src/index.js';

const DBD = `COLUMNS
int ID
locstring Name_lang // with # and : in it
int<Map::ID> MapID?
float Pos
int Big
string Path
int Parent

LAYOUT 0BADF00D, 12345678
BUILD 8.0.1.1
$noninline,id$ID<32>
Name_lang
MapID<u16>
Pos[3]
Big<u64>
Path
$noninline,relation$Parent<32>
`;

describe('packed schemas', () => {
  it('expand to what schemaFromDbd gives', () => {
    const schema = schemaFromDbd(DBD, '8.0.1.1', { name: 'Test' });
    const packed = packSchemas({
      Test: schema,
      Plain: { name: 'Plain', build: '8.0.1.1', locales: 1, fields: [] },
    });
    expect(packed[0]).toEqual([
      'Test',
      '0BADF00D,12345678',
      '!~ID:i32',
      'Name_lang:l#with # and : in it',
      '?MapID:u16>Map.ID',
      'Pos:f[3]',
      'Big:u64',
      'Path:s',
      '^~Parent:i32',
    ]);
    expect(unpackSchemas('8.0.1.1', 1, packed)).toEqual({
      Test: schema,
      Plain: { name: 'Plain', build: '8.0.1.1', locales: 1, fields: [] },
    });
  });

  it('rejects invalid fields', () => {
    expect(() => unpackSchemas('1.0.0.1', 1, [['T', '', 'A:x32']])).toThrow(
      expect.objectContaining({ code: 'BAD_INPUT' }),
    );
    expect(() => unpackSchemas('1.0.0.1', 1, [['T', '', 'nothing']])).toThrow(/Invalid packed/);
  });
});
