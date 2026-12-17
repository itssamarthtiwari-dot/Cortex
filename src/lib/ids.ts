import { randomUUID } from "node:crypto";

/** Generates a prefixed, unguessable identifier such as `ws_3f0c…`. */
export function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}
