export type DbcErrorCode =
  | 'BAD_MAGIC'
  | 'TRUNCATED'
  | 'BAD_HEADER'
  | 'BAD_DBD'
  | 'NO_DEFINITION'
  | 'SCHEMA_MISMATCH'
  | 'SCHEMA_REQUIRED'
  | 'BAD_STRING'
  | 'BAD_VALUE'
  | 'BAD_INPUT'
  | 'UNSUPPORTED';

export class DbcError extends Error {
  readonly code: DbcErrorCode;

  constructor(code: DbcErrorCode, message: string) {
    super(message);
    this.name = 'DbcError';
    this.code = code;
  }
}
