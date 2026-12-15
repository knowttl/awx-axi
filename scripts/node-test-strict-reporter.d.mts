export function strictViolations(
  event: { type: string; data: Record<string, unknown> },
  options?: { nameFiltered?: boolean },
): string[];
export default function strictReporter(source: AsyncIterable<{ type: string; data: Record<string, unknown> }>): AsyncGenerator<unknown>;
