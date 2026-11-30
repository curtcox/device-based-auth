/**
 * Who a request came through, carried from the Worker into Durable Object operations without
 * threading it through every call (STATUS B17 VX13): when an agent browser makes a request,
 * rpc() sends its name as the DBA-Via header and the object runs the operation in the same
 * context, so every audit row the operation writes records `via` ("ChatGPT agent").
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const context = new AsyncLocalStorage();

/** Run fn with `via` as the current context (or plainly, when there is none). */
export const runVia = (via, fn) => (via ? context.run(String(via).slice(0, 80), fn) : fn());

/** The current context's `via`, or null. */
export const currentVia = () => context.getStore() ?? null;
