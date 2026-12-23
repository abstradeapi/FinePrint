// Thin loader that exposes the z3-solver JS API in the shape model.js expects.
export async function loadZ3(timeoutMs = 5000) {
  const { init } = await import('z3-solver');
  const { Z3, Context } = await init();
  const ctx = new Context('main');
  // z3-solver exposes constants on the Context instance (not Z3).
  const z3 = {
    Int: ctx.Int,
    Bool: ctx.Bool,
    BitVec: ctx.BitVec,
    And: ctx.And,
    Or: ctx.Or,
    Not: ctx.Not,
    If: ctx.If,
    Implies: ctx.Implies,
    Eq: ctx.Eq,
    Solver: ctx.Solver,
    sat: 'sat',
    unsat: 'unsat',
    unknown: 'unknown',
    TIMEOUT_MS: timeoutMs,
    _ctx: ctx,
  };
  return z3;
}
