// Runs once per test file (vite.config.ts, setupFiles). A dialog or menu that closes keeps one
// timer of 0 ms: radix-ui's focus scope hands the focus back in it. When the last test of a file
// closes one, vitest may take the page away before that timer runs. The timer then fails outside
// every test, and a run in which all tests passed ends red ("parameter 1 is not of type 'Event'").
// So each file waits for one timer after its last test, while its page is still there.
import { afterAll } from "vitest";

// The real one, taken before a test can put a fake clock in its place.
const realSetTimeout = globalThis.setTimeout;

afterAll(() => new Promise<void>((done) => { realSetTimeout(done, 0); }));
