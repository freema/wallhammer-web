// Worker script of affine=1: the cells of `generatePlacementCell` (placements.ts), handed back as encoded bytes.
import { serveCellGenerator } from 'wallhammer-web/runtime';
import { generatePlacementCell } from './placements.ts';

serveCellGenerator(generatePlacementCell);
