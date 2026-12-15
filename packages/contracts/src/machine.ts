/**
 * What kind of Mac a core runs on, as it found once at its start (packages/core/src/machine.ts): a
 * laptop (an internal battery), a desktop, a server (Linux). Drawn beside a Computer's name.
 */
export const MACHINE_KINDS = ["laptop", "desktop", "server"] as const;
export type MachineKind = (typeof MACHINE_KINDS)[number];
