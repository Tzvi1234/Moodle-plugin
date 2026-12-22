import type { Env } from "./env";
import { catalog } from "./moodle/catalog";

/** Counts which Moodle functions are popular. Only the function's public name: no user, site or arguments. */
export function count(env: Env, fn: string): void {
  env.STATS?.writeDataPoint({ indexes: [fn in catalog ? fn : "other"], doubles: [1] });
}
