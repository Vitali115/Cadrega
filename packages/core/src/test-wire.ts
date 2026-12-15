/**
 * A check's other wire integer (`CADREGA_TEST_WIRE`, scripts/connect/guscio-check.mjs): what the core
 * says it speaks in place of its own `WIRE_VERSION`, so a paired Mac sees a Computer of another
 * version on one Mac. Only a whole number from 0 to a million counts; anything else is no switch.
 * Honoured in a repository's run only: a bundle's shell never passes it on (apps/shell/src/
 * installation.rs, REPOSITORY_ONLY).
 */
export function testWire(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,7}$/.test(value)) return undefined;
  const wire = Number(value);
  return wire <= 1_000_000 ? wire : undefined;
}
