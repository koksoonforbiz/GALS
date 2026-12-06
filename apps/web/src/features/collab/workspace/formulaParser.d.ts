/** The parts of FortuneSheet's formula parser (MIT, no bundled types) used by sheetFormulas.ts. */
declare module '@fortune-sheet/formula-parser' {
  export interface CellCoord {
    label: string;
    row: { index: number; isAbsolute: boolean };
    column: { index: number; isAbsolute: boolean };
    sheetName?: string | null;
  }
  export class Parser {
    constructor();
    on(
      event: 'callCellValue',
      cb: (coord: CellCoord, options: { sheetId?: string }, done: (v: unknown) => void) => void,
    ): void;
    on(
      event: 'callRangeValue',
      cb: (
        start: CellCoord,
        end: CellCoord,
        options: { sheetId?: string },
        done: (v: unknown[][]) => void,
      ) => void,
    ): void;
    parse(
      expression: string,
      options?: { sheetId?: string },
    ): { result: unknown; error: string | null };
  }
  export const ERROR_REF: string;
}
