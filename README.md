# Rubik's Cube solver

A two-phase (Kociemba) solver for the make.fun "Build the best Rubik's Cube
solver" bounty, written from scratch in a single dependency-free `main.ts`
(Node 22, plain JavaScript that Node's type stripping runs as-is).

For every instance in the input directory it reads `cube.txt` (the 54-letter
facelet string, faces U R F D L B) and writes `solution.txt` with a solving
move string in the half-turn metric.

How it works:

- Cubie model (8 corners, 12 edges) with the standard two-phase coordinates:
  twist, flip and slice position in phase 1; corner permutation, U/D-edge
  permutation and slice permutation in phase 2.
- Pruning tables for the coordinate pairs are built by breadth-first search
  at startup (about a second); nothing is read from disk or the network.
- Phase 1 enumerates prefixes by increasing depth; phase 2 completes them
  with IDA*. After a first solution, the search keeps going for strictly
  shorter ones — on the cube and on its inverse — and a reducer merges
  adjacent same-face turns (also across a commuting opposite face).
- All effort is budgeted in search nodes, never by the clock, so two runs on
  the same input produce byte-identical output.
