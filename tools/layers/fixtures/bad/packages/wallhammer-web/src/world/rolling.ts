// Known-bad: a file of EXACT_ARITHMETIC_FILES with inexact arithmetic. Math.exp in a comment is fine.
export const length = (x: number, z: number): number => Math.hypot(x, z);
export const wave = (x: number): number => Math.sin(x);
export const square = (x: number): number => x ** 2;
const { tan } = Math;
export const slope = tan;
export const exact = (x: number): number => Math.sqrt(Math.abs(x)) * Math.PI;
