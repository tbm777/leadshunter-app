import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultExportName, safeFileName, exportFileName, MAX_NAME } from '../public/shared/filename.js';

test('default name has the app, the leads and the date', () => {
  assert.equal(defaultExportName('Law Firms in Texas', '2026-12-16'), 'LeadsHunter - Law Firms in Texas - 2026-12-16');
  assert.equal(defaultExportName('', '2026-12-16'), 'LeadsHunter - All leads - 2026-12-16');
  assert.equal(defaultExportName('Plumbers: Austin/Dallas', '2026-12-16'), 'LeadsHunter - Plumbers- Austin-Dallas - 2026-12-16');
});

test('typed names are made safe for any computer', () => {
  assert.equal(safeFileName('  My   leads  '), 'My leads');
  assert.equal(safeFileName('a<b>c:d"e/f\\g|h?i*j'), 'a-b-c-d-e-f-g-h-i-j');
  assert.equal(safeFileName('tab\there\nnew'), 'tab here new');
  assert.equal(safeFileName('report.csv'), 'report');
  assert.equal(safeFileName('report.XLSX'), 'report');
  assert.equal(safeFileName('report.csv.xlsx'), 'report');
  assert.equal(safeFileName('...hidden...'), 'hidden');
  assert.equal(safeFileName('con'), 'con_');
  assert.equal(safeFileName('Q1 v1.2 list'), 'Q1 v1.2 list');
  assert.equal(safeFileName('x'.repeat(300)).length, MAX_NAME);
  assert.equal(safeFileName('   '), '');
});

test('download name uses the typed name, else the default, with the format extension', () => {
  assert.equal(exportFileName('Dentists Dec', 'LeadsHunter - All leads - 2026-12-16', 'csv'), 'Dentists Dec.csv');
  assert.equal(exportFileName(null, 'LeadsHunter - All leads - 2026-12-16', 'xlsx'), 'LeadsHunter - All leads - 2026-12-16.xlsx');
  assert.equal(exportFileName('  ', 'LeadsHunter - All leads - 2026-12-16', 'csv'), 'LeadsHunter - All leads - 2026-12-16.csv');
  assert.equal(exportFileName('mine.csv', 'x', 'xlsx'), 'mine.xlsx');
  assert.equal(exportFileName('', '', 'csv'), 'LeadsHunter.csv');
});
