import { AsyncLocalStorage } from "node:async_hooks";

const operationSignal = new AsyncLocalStorage<AbortSignal>();

/** Makes Effect cancellation visible to lower-level adapters without coupling them to Effect. */
export function withOperationSignal<A>(signal: AbortSignal, run: () => Promise<A>): Promise<A> {
  return operationSignal.run(signal, run);
}

export function currentOperationSignal(): AbortSignal | undefined {
  return operationSignal.getStore();
}

/** Adds a deadline to the caller's own signal. Does not start work that is already cancelled. */
export async function withTimeLimit<A>(limitMs: number, run: () => Promise<A>): Promise<A> {
  const operation = currentOperationSignal();
  operation?.throwIfAborted();
  const deadline = AbortSignal.timeout(limitMs);
  return withOperationSignal(operation ? AbortSignal.any([operation, deadline]) : deadline, run);
}
