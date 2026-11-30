// Worker script of this check: the cells of grid-cells.ts (declared grids, format 3).

import { serveCellGenerator } from '../../packages/wallhammer-web/src/runtime/worker-cells.ts';
import { gridCell } from './grid-cells.ts';

serveCellGenerator(gridCell);
