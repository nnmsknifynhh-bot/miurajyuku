// 合宿の収支報告書（会計報告）を A4 縦1枚の Excel で出す
import type { AppData, Camp } from './types';
import { campReport, type ReportLine } from './camp';

const YEN = '"¥"#,##0';

export async function campReportXlsx(d: AppData, c: Camp): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const r = campReport(d, c);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('会計報告', {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1, margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } },
  });
  // 確認欄を同じ幅の4マスにするため、A:B・C:D・E・F:H の幅の合計をそろえる（各25）
  ws.columns = [14, 11, 7, 18, 25, 9, 6, 10].map((width) => ({ width }));
  const thin = { style: 'thin' as const, color: { argb: 'FF333333' } };
  const dashed = { style: 'dashed' as const, color: { argb: 'FF333333' } };
  const box = { top: thin, left: thin, bottom: thin, right: thin };
  let n = 1;
  const row = () => ws.getRow(n);
  const cell = (col: number) => row().getCell(col);

  // タイトル
  ws.mergeCells(n, 1, n, 8);
  cell(1).value = '会計報告';
  cell(1).font = { bold: true, size: 16 };
  cell(1).alignment = { horizontal: 'center' };
  n++;
  ws.mergeCells(n, 1, n, 8);
  cell(1).value = r.title;
  cell(1).font = { bold: true, size: 14 };
  cell(1).alignment = { horizontal: 'center' };
  cell(1).border = { top: { style: 'medium' }, bottom: { style: 'medium' } };
  row().height = 22;
  n += 2;
  for (const [k, v] of [['日程', r.dates], ['会場', r.venue], ['宿泊', r.lodging]] as const) {
    if (!v && k !== '日程') continue;
    ws.mergeCells(n, 1, n, 8);
    cell(1).value = `${k}：${v}`;
    n++;
  }
  n++;

  const table = (head: string, left: ReportLine[], right: ReportLine[], leftTotal: number, rightTotal: number, leftQty: string) => {
    ws.mergeCells(n, 1, n, 8);
    cell(1).value = head;
    cell(1).font = { bold: true };
    n++;
    ws.mergeCells(n, 1, n, 4);
    ws.mergeCells(n, 5, n, 8);
    cell(1).value = '収入';
    cell(5).value = '支出';
    for (let j = 1; j <= 8; j++) Object.assign(cell(j), { alignment: { horizontal: 'center' }, font: { bold: true }, border: box, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F0F0' } } });
    cell(4).border = { ...box, right: dashed };
    n++;
    ['項目', '単価', leftQty, '合計額', '項目', '単価', '数', '合計額'].forEach((v, j) => {
      const x = cell(j + 1);
      x.value = v;
      x.alignment = { horizontal: 'center' };
      x.font = { bold: true, size: 10 };
      x.border = j === 3 ? { ...box, right: dashed } : box;
      x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F0F0' } };
    });
    n++;
    const rows = Math.max(left.length, right.length, 3);
    for (let i = 0; i < rows; i++) {
      const put = (l: ReportLine | undefined, c0: number) => {
        if (l) {
          cell(c0).value = l.item;
          cell(c0 + 1).value = l.unit;
          cell(c0 + 2).value = l.qty;
          cell(c0 + 3).value = l.amount;
        }
        cell(c0).alignment = { wrapText: true, vertical: 'middle' };
        cell(c0 + 1).numFmt = YEN;
        cell(c0 + 1).alignment = { vertical: 'middle' };
        cell(c0 + 2).alignment = { horizontal: 'center', vertical: 'middle' };
        cell(c0 + 3).numFmt = YEN;
        cell(c0 + 3).alignment = { vertical: 'middle' };
      };
      put(left[i], 1);
      put(right[i], 5);
      for (let j = 1; j <= 8; j++) cell(j).border = j === 4 ? { ...box, right: dashed } : box;
      n++;
    }
    ws.mergeCells(n, 1, n, 3);
    ws.mergeCells(n, 5, n, 7);
    cell(1).value = '収入合計';
    cell(4).value = leftTotal;
    cell(5).value = '支出合計';
    cell(8).value = rightTotal;
    for (const j of [1, 5]) Object.assign(cell(j), { alignment: { horizontal: 'center' }, font: { bold: true } });
    for (const j of [4, 8]) Object.assign(cell(j), { numFmt: YEN, font: { bold: true } });
    for (let j = 1; j <= 8; j++) cell(j).border = { ...box, top: { style: 'medium' }, bottom: { style: 'medium' }, ...(j === 4 ? { right: dashed } : {}) };
    n++;
  };

  const summary = (inc: number, out: number) => {
    const lines: [string, number][] = [['収入合計', inc], ['支出合計', out], ['差引残高', inc - out]];
    lines.forEach(([k, v], i) => {
      ws.mergeCells(n, 6, n, 7);
      cell(6).value = k;
      cell(8).value = v;
      cell(6).alignment = { horizontal: 'center' };
      cell(6).font = { bold: true };
      cell(8).numFmt = YEN;
      cell(8).font = { bold: true };
      const b = { ...box, ...(i === 2 ? { top: dashed } : {}), ...(i === 1 ? { bottom: dashed } : {}) };
      cell(6).border = b;
      cell(7).border = b;
      cell(8).border = b;
      n++;
    });
  };

  table('【集金】', r.income, r.costs, r.incomeTotal, r.costTotal, '人数');
  for (const t of r.notes) {
    ws.mergeCells(n, 1, n, 8);
    cell(1).value = t;
    cell(1).font = { size: 9 };
    cell(1).alignment = { wrapText: true };
    n++;
  }
  n++;
  summary(r.incomeTotal, r.costTotal);
  n++;

  if (r.club.length) {
    table('【部費】', [{ item: '部費', unit: r.clubTotal, qty: 1, amount: r.clubTotal }], r.club, r.clubTotal, r.clubTotal, '数');
    n++;
    summary(r.clubTotal, r.clubTotal);
    n++;
  }

  ws.mergeCells(n, 5, n, 8);
  cell(5).value = `会計：　${r.accountant}`;
  cell(5).alignment = { horizontal: 'right' };
  n += 2;

  // 確認欄（参加した家庭）
  ws.mergeCells(n, 1, n, 8);
  cell(1).value = '★上記報告を確認していただけましたらチェックして、未チェックの方にお渡しください。';
  cell(1).font = { size: 10 };
  n++;
  const per = 4; // 1行に4人。A:B・C:D・E・F:H は同じ幅
  const spans: [number, number][] = [[1, 2], [3, 4], [5, 5], [6, 8]];
  for (let i = 0; i < r.checkNames.length; i += per) {
    for (let j = 0; j < per; j++) {
      const name = r.checkNames[i + j];
      const [a, b] = spans[j];
      if (b > a) ws.mergeCells(n, a, n, b);
      cell(a).value = name ? `${name}　□` : '';
      cell(a).alignment = { horizontal: 'center', vertical: 'middle' };
      for (let k = a; k <= b; k++) cell(k).border = box;
    }
    row().height = 22;
    n++;
  }
  ws.mergeCells(n, 4, n, 8);
  cell(4).value = `※最後にチェックをつけた方は${r.accountant || '会計'}まで`;
  cell(4).alignment = { horizontal: 'right' };
  cell(4).font = { size: 10, underline: true };

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
