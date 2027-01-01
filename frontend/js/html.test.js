// @vitest-environment jsdom
// table() and tableRow(): what a phone's cards and a screen reader need from a table.
import { expect, it } from 'vitest';
import { table, tableRow } from './html.js';

it('names each value by its column, and says it is a table when it is not displayed as one', () => {
  const headers = ['Device', 'Expires', ''];
  const wrap = table(headers, [['Laptop', 'Monday', 'Revoke']], { id: 'devices', class: 'small' });
  const made = wrap.querySelector('table');
  expect([made.id, made.className, made.getAttribute('role')]).toEqual(['devices', 'small cards', 'table']);
  expect([...made.querySelectorAll('tbody td')].map(cell => [cell.dataset.label, cell.textContent, cell.getAttribute('role')]))
    .toEqual([['Device', 'Laptop', 'cell'], ['Expires', 'Monday', 'cell'], ['', 'Revoke', 'cell']]);
  expect([...made.querySelectorAll('th')].every(th => th.getAttribute('role') === 'columnheader')).toBe(true);
  expect([...made.querySelectorAll('tr')].every(tr => tr.getAttribute('role') === 'row')).toBe(true);
});

it('keeps two columns side by side on a phone', () => {
  expect(table(['Job', 'Use'], [['CI', 'A token']]).querySelector('table').hasAttribute('class')).toBe(false);
});

it('takes rows made already, with what they carry', () => {
  const headers = ['Action', 'Gates', 'Kinds'];
  const row = tableRow(headers, ['notes:read', 'none', 'any'], { dataset: { key: 'notes:read' } });
  const body = table(headers, [row, ['notes:write', 'none', 'any']]).querySelector('tbody');
  expect(body.firstChild).toBe(row);
  expect(row.dataset.key).toBe('notes:read');
  expect(body.children).toHaveLength(2);
});
