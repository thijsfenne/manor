import { describe, expect, it } from 'vitest'
import { isRelative, parseFieldInput } from './fieldMath'

/** The value an entry gives for a layer that holds `current`, or null when it cannot be read. */
const result = (text: string, current = 100) => parseFieldInput(text)?.(current) ?? null

describe('parseFieldInput', () => {
  it('refuses a pasted entry far longer than any number edit instead of throwing', () => {
    expect(parseFieldInput(`${'('.repeat(5000)}1${')'.repeat(5000)}`)).toBeNull()
    expect(parseFieldInput('((((1))))')?.(0)).toBe(1)
  })

  it('sets plain numbers whatever the current value', () => {
    expect(result('12')).toBe(12)
    expect(result(' 12 ', 7)).toBe(12)
    expect(result('1.5')).toBe(1.5)
    expect(result('.5')).toBe(0.5)
    expect(result('1.5e2')).toBe(150)
    expect(isRelative('12')).toBe(false)
  })

  it('takes a comma as the decimal point', () => {
    expect(result('1,5')).toBe(1.5)
    expect(result('2,5*2')).toBe(5)
  })

  it('follows precedence and brackets', () => {
    expect(result('10+5')).toBe(15)
    expect(result('2+3*4')).toBe(14)
    expect(result('(2+3)*4')).toBe(20)
    expect(result('10-4-3')).toBe(3)
    expect(result('8/2/2')).toBe(2)
    expect(result('2*-3')).toBe(-6)
  })

  it('reads a leading plus, times or divide as a change of the current value', () => {
    expect(result('+10', 100)).toBe(110)
    expect(result('*2', 100)).toBe(200)
    expect(result('/2', 100)).toBe(50)
    expect(result('+10*2', 100)).toBe(120)
    expect(result('*2+1', 100)).toBe(201)
    expect(isRelative('+10')).toBe(true)
  })

  it('reads a percentage as a share of the current value', () => {
    expect(result('50%', 80)).toBe(40)
    expect(result('50%+10', 80)).toBe(50)
    expect(isRelative('50%')).toBe(true)
  })

  it('reads a leading minus as a negative number', () => {
    expect(result('-4', 100)).toBe(-4)
    expect(result('-(2+3)', 100)).toBe(-5)
    expect(isRelative('-10')).toBe(false)
  })

  it('refuses a division by zero', () => {
    expect(parseFieldInput('1/0')).toBeNull()
    expect(parseFieldInput('/0')).toBeNull()
    expect(parseFieldInput('4/(2-2)')).toBeNull()
  })

  it('leaves a value whose relative result is not finite as it is', () => {
    expect(result('/50%', 0)).toBe(0)
  })

  it('refuses what is not a number', () => {
    for (const text of ['', ' ', 'abc', '12a', '1..2', '(1+2', '1+', '*', '50%%', '1e', '2^3', 'px']) {
      expect(parseFieldInput(text), text).toBeNull()
    }
  })

  it('ignores a trailing px or degree sign', () => {
    expect(result('12px')).toBe(12)
    expect(result('12 PX')).toBe(12)
    expect(result('45°')).toBe(45)
    expect(result('+10px', 5)).toBe(15)
  })
})
