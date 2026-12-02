import { describe, expect, it } from 'vitest'
import words from './data/cloze-words.json'

describe('Cloze vocabulary list', () => {
  it('retains all 1067 unique entries from the imported checklist', () => {
    expect(words).toHaveLength(1067)
    expect(new Set(words.map(([word]) => word)).size).toBe(1067)
    expect(words.every(row => row.length === 2 && row.every(value => typeof value === 'string' && value.trim().length > 0))).toBe(true)
    expect(words[0][0]).toBe('above')
    expect(words[words.length - 1][0]).toBe('yield to')
  })
})
