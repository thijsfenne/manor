/** A parsed entry: whether it reads the value it replaces, and the new value for a given one. */
type Entry = { relative: boolean; at: (current: number) => number }

const constant = (value: number): Entry => ({ relative: false, at: () => value })

const operators = {
  '+': (left: number, right: number) => left + right,
  '-': (left: number, right: number) => left - right,
  '*': (left: number, right: number) => left * right,
  '/': (left: number, right: number) => left / right,
}

/** Folds two absolute operands into one number at parse time, so `at` stays cheap and constant mistakes show up at once. */
function combine(left: Entry, right: Entry, operator: keyof typeof operators): Entry {
  const apply = operators[operator]
  if (!left.relative && !right.relative) return constant(apply(left.at(0), right.at(0)))
  return { relative: true, at: (current) => apply(left.at(current), right.at(current)) }
}

/** A plain decimal with an optional exponent, such as `12`, `.5`, `1.5` or `1.5e2`. */
const numberPattern = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i

/** Longer than any number edit; the cap keeps a pasted run of brackets from exhausting the parser's recursion. */
const MAX_ENTRY = 64

function parse(text: string): Entry | null {
  if (text.length > MAX_ENTRY) return null
  const source = text.replace(/\s+/g, '').replace(/,/g, '.').replace(/(?:px|°)$/i, '')
  if (source === '') return null
  let index = 0
  // A leading `+`, `*` or `/` has the current value as its left operand, read as the first primary.
  let implicitCurrent = source[0] === '+' || source[0] === '*' || source[0] === '/'

  const primary = (): Entry | null => {
    if (implicitCurrent) {
      implicitCurrent = false
      return { relative: true, at: (current) => current }
    }
    if (source[index] === '(') {
      index++
      const inner = expression()
      if (inner === null || source[index] !== ')') return null
      index++
      return inner
    }
    const match = numberPattern.exec(source.slice(index))
    if (match === null) return null
    index += match[0].length
    return constant(Number(match[0]))
  }
  const percent = (): Entry | null => {
    const base = primary()
    if (base === null || source[index] !== '%') return base
    index++
    return { relative: true, at: (current) => (current * base.at(current)) / 100 }
  }
  const unary = (): Entry | null => {
    if (source[index] !== '-') return percent()
    index++
    const operand = unary()
    return operand === null ? null : { relative: operand.relative, at: (current) => -operand.at(current) }
  }
  const term = (): Entry | null => {
    let left = unary()
    while (left !== null && (source[index] === '*' || source[index] === '/')) {
      const operator = source[index] === '*' ? '*' : '/'
      index++
      const right = unary()
      if (right === null || (operator === '/' && !right.relative && right.at(0) === 0)) return null
      left = combine(left, right, operator)
    }
    return left
  }
  const expression = (): Entry | null => {
    let left = term()
    while (left !== null && (source[index] === '+' || source[index] === '-')) {
      const operator = source[index] === '+' ? '+' : '-'
      index++
      const right = term()
      if (right === null) return null
      left = combine(left, right, operator)
    }
    return left
  }

  const entry = expression()
  if (entry === null || index !== source.length) return null
  if (!entry.relative && !Number.isFinite(entry.at(0))) return null
  return entry
}

/**
 * Reads what the user types into a number field as a change to the value it holds. The result
 * takes a layer's current value and gives its new one, so one entry can change several layers,
 * each from its own value. Null when the entry cannot be read.
 *
 * - A number or an expression sets the value: `12`, `10+5`, `(2+3)*4`, `1,5`, `1.5e2`.
 * - A leading `+`, `*` or `/` works on the current value with normal precedence after it:
 *   `+10` adds ten, `*2` doubles, `/2` halves, `+10*2` adds twenty.
 * - A leading `-` is a negative number, never a subtraction: `-10` sets minus ten.
 * - `%` after a number or a bracket is that share of the current value: `50%` halves,
 *   `50%+10` halves and adds ten.
 * - Whitespace and one trailing `px` or `°` are ignored. Letters, a division by zero and a result
 *   that is not finite give null. A relative entry that is not finite for one particular value,
 *   such as `/50%` on zero, leaves that value as it is.
 */
export function parseFieldInput(text: string): ((current: number) => number) | null {
  const entry = parse(text)
  if (entry === null) return null
  if (!entry.relative) {
    const value = entry.at(0)
    return () => value
  }
  return (current) => {
    const value = entry.at(current)
    return Number.isFinite(value) ? value : current
  }
}

/** Whether an entry reads the value it replaces, such as `+10` or `50%`, so it needs each layer's own value. */
export function isRelative(text: string) {
  return parse(text)?.relative ?? false
}
