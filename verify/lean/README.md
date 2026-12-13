# Fewest same-club neighbours, proved in Lean

Lean 4 + Mathlib proof of the minimum that `apps/edge/src/draw/soft.ts`
draws: over every order of a class, the fewest adjacent runners from the
same club is max(0, 2·M − n − 1) (`MinAdj/Basic.lean`), and with fixed
clubs before and after the block max(0, maxₐ(2·cₐ + [before = a] +
[after = a] − n − 1)) (`MinAdj/Seams.lean`). It proves the formula, not
the TypeScript; `soft.verify.test.ts` checks the code against it.

Runs in Docker (not in CI), from the repo root:

```bash
docker build --build-arg UID=$(id -u) --build-arg GID=$(id -g) -t lool-lean verify/lean
docker run --rm --user $(id -u):$(id -g) \
  -v "$PWD/verify/lean":/work -v lool-lean-elan:/home/lean/.elan -w /work \
  lool-lean sh -c 'lake exe cache get && lake build && lake env lean Axioms.lean'
```

`Axioms.lean` prints the axioms behind each theorem: only `propext`,
`Classical.choice` and `Quot.sound`, no `sorry`.
