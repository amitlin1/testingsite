import { test } from "node:test";
import assert from "node:assert/strict";
import { concurrencyLimit } from "../async";

test("concurrencyLimit runs at most `limit` tasks at once, in arrival order", async () => {
  const gate = concurrencyLimit(3);
  let running = 0;
  let peak = 0;
  const started: number[] = [];
  const task = (i: number) => gate(async () => {
    started.push(i);
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return i * 2;
  });
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => task(i)));
  assert.equal(peak, 3);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(results, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
});

test("concurrencyLimit: a task arriving as a slot frees waits behind the queue", async () => {
  const gate = concurrencyLimit(1);
  const order: string[] = [];
  let running = 0;
  let peak = 0;
  const task = (name: string) => gate(async () => {
    order.push(name);
    running++;
    peak = Math.max(peak, running);
    await Promise.resolve();
    running--;
  });
  const first = task("first");
  const queued = task("queued");
  // Arrives in the same microtask batch in which `first` finishes.
  const late = first.then(() => task("late"));
  await Promise.all([first, queued, late]);
  assert.equal(peak, 1);
  assert.deepEqual(order, ["first", "queued", "late"]);
});

test("concurrencyLimit frees the slot of a task that throws", async () => {
  const gate = concurrencyLimit(1);
  await assert.rejects(gate(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await gate(async () => "next"), "next");
});
