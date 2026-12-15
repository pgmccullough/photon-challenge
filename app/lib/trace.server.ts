// Records each Claude and Photon call made while a case is being worked on, so the timeline can show
// exactly what was sent and received. Never records credentials: the Photon token travels in a header,
// and only the GraphQL query and variables are kept.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApiCall } from "./types";

const store = new AsyncLocalStorage<ApiCall[]>();

/** Runs fn with its own call recorder; calls made inside it are collected until the next log entry. */
export const withTrace = <T>(fn: () => Promise<T>) => store.run([], fn);

export const traceCall = (call: ApiCall) => {
  store.getStore()?.push(call);
};

/** Takes the calls made since the last log entry. */
export const takeCalls = (): ApiCall[] | undefined => {
  const calls = store.getStore();
  return calls?.length ? calls.splice(0) : undefined;
};
