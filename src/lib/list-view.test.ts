import assert from 'node:assert/strict'
import test from 'node:test'
import { applyListView, nextSort, type ListConfig } from './list-view.ts'

type Row = { name: string; on: boolean; at: number }
const rows: Row[] = Array.from({ length: 45 }, (_, i) => ({ name: `Item ${i + 1}`, on: i % 2 === 0, at: i }))
const config: ListConfig<Row> = {
  search: (row) => [row.name, null],
  filters: { status: (row, value) => row.on === (value === 'on') },
  sorts: { name: (row) => row.name, at: (row) => row.at },
}
const state = { q: '', filters: {}, sort: '-at', page: 1 }

test('sorts, paginates and clamps an out-of-range page', () => {
  const first = applyListView(rows, config, state)
  assert.equal(first.rows[0].name, 'Item 45')
  assert.deepEqual([first.total, first.pageCount, first.rows.length], [45, 3, 20])
  const last = applyListView(rows, config, { ...state, page: 99 })
  assert.deepEqual([last.page, last.rows.length], [3, 5])
  assert.equal(applyListView(rows, config, { ...state, page: Number.NaN }).page, 1)
})

test('search ignores case, needs every word, and combines with filters', () => {
  assert.equal(applyListView(rows, config, { ...state, q: 'ITEM 45' }).total, 1)
  assert.equal(applyListView(rows, config, { ...state, filters: { status: 'on' } }).total, 23)
  assert.equal(applyListView(rows, config, { ...state, q: '45', filters: { status: 'off' } }).total, 0)
})

test('unknown filters and sorts from the URL are ignored', () => {
  const view = applyListView(rows, config, { ...state, sort: 'nope', filters: { nope: 'x' } })
  assert.equal(view.total, 45)
  assert.equal(view.rows[0].name, 'Item 1')
})

test('names sort with numbers in natural order, and headers toggle direction', () => {
  assert.equal(applyListView(rows, config, { ...state, sort: 'name' }).rows[1].name, 'Item 2')
  assert.equal(nextSort('-at', 'name'), 'name')
  assert.equal(nextSort('name', 'name'), '-name')
  assert.equal(nextSort('-name', 'name'), 'name')
})
