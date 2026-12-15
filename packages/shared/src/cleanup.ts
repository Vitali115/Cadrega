/** Independent cleanup still runs when an earlier resource fails to close. */
export async function cleanup(steps: Array<() => void | Promise<unknown>>) {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, "Some resources could not be closed");
}
