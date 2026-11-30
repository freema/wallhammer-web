// Generates neon city cells off the main thread.
import { serveCellGenerator } from 'wallhammer-web/runtime';
import { generateCell } from './cell.ts';

serveCellGenerator(generateCell);
