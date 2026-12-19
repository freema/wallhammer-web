// Types of plan.mjs for the checks that import it (tools/render/shot-plan-cases.ts).

export function pageCalls(shot: { view: object | null; tod: number | null; time: number; timeGiven: boolean; tick: number | null }): [string, unknown][];
export function missingViews(wanted: readonly string[], names: readonly string[]): string[];
export function comparePages(counts: Readonly<Record<string, number>>, discovered: readonly string[], variantNames: readonly string[], variants: boolean): { missing: string[]; unlisted: string[] };
