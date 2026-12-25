// Loaded before Manor in a run whose case names a `clock`: shifts the current time by EVAL_CLOCK_SHIFT ms.
const shift = Number(process.env.EVAL_CLOCK_SHIFT ?? 0)
const Real = Date
globalThis.Date = class Date extends Real {
  constructor(...given) { if (given.length === 0) super(Real.now() + shift); else super(...given) }
  static now() { return Real.now() + shift }
}
