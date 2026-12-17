// 項目別の収入収支を Excel（.xlsx）で出す。セルの結合・列の幅・色を Excel の帳簿に合わせる。
// ExcelJS は大きいので、ボタンを押したときだけ読み込む。
import type { AppData, Side } from './types';
import { itemizedTable, type CashCount } from './itemized';

const COLS = 12; // A〜L
const YEN = '#,##0';
const GREEN = 'FFD9EAD3';
const YELLOW = 'FFFFF2CC';

export async function itemizedXlsx(full: AppData, sides: Side[], from: string, to: string, cash: CashCount[] = []): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const { rows, kinds } = itemizedTable(full, sides, from, to, cash);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('項目別', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }, views: [{ state: 'frozen', ySplit: 3 }] });
  ws.columns = [6, 5, 5, 11, 10, 10, 10, 11, 10, 10, 12, 44].map((width) => ({ width }));
  const thin = { style: 'thin' as const, color: { argb: 'FF999999' } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  rows.forEach((r, i) => {
    const k = kinds[i];
    const n = i + 1;
    const row = ws.getRow(n);
    r.forEach((v, j) => {
      if (v !== '' && v !== undefined && v !== null) row.getCell(j + 1).value = v as string | number;
    });
    const cells = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, j) => row.getCell(from + j));
    if (k === 'title') {
      ws.mergeCells(n, 1, n, 9);
      row.getCell(1).font = { bold: true, size: 14 };
      row.getCell(10).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: YELLOW } };
      row.getCell(10).font = { bold: true };
      row.getCell(11).font = { bold: true, size: 13 };
      row.getCell(11).numFmt = YEN;
      row.height = 24;
    }
    if (k === 'head') {
      ws.mergeCells(n, 2, n, 3); // 令和〇年
      for (const c of [1, 4, 5, 6, 7, 8, 9, 10, 11, 12]) ws.mergeCells(n, c, n + 1, c);
    }
    if (k === 'head' || k === 'head2') {
      for (const c of cells(1, COLS)) {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
        c.font = { bold: true };
        c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        c.border = border;
      }
    }
    if (k === 'open' || k === 'data' || k === 'total') {
      for (const c of cells(1, COLS)) c.border = border;
      for (const c of cells(4, 11)) c.numFmt = YEN;
      row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: YELLOW } }; // 収入の列
      for (const c of cells(1, COLS)) c.alignment = { vertical: 'middle' };
      for (const c of cells(1, 3)) c.alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(12).alignment = { wrapText: true, vertical: 'middle' };
    }
    if (k === 'total') {
      ws.mergeCells(n, 1, n, 3);
      for (const c of cells(1, COLS)) c.font = { bold: true };
    }
    if (k === 'section') {
      ws.mergeCells(n, 1, n, COLS);
      row.getCell(1).font = { bold: true };
    }
    if (k === 'summary' || k === 'summary2') {
      if (k === 'summary') ws.mergeCells(n, 1, n, 3);
      for (const c of cells(4, 12)) c.numFmt = YEN;
      row.getCell(1).font = { bold: true };
      row.getCell(10).font = { bold: true };
    }
    if (k === 'cashTitle') {
      ws.mergeCells(n, 1, n, COLS);
      row.getCell(1).font = { bold: true };
    }
    if (k === 'cashHead') {
      for (const c of cells(4, 6)) {
        c.font = { bold: true };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN } };
        c.border = border;
      }
    }
    if (k === 'cash') {
      for (const c of cells(4, 6)) {
        c.border = border;
        c.numFmt = YEN;
      }
    }
  });
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
