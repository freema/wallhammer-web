// The result of one case of check:render.

export interface Result {
  ok: boolean;
  detail: string;
}

export const pass = (detail: string): Result => ({ ok: true, detail });
export const fail = (detail: string): Result => ({ ok: false, detail });
