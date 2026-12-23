import test from "node:test";
import assert from "node:assert/strict";
import {
  createProject,
  totalSeconds,
  moveShot,
  shotAt,
  resolveDims,
  validateProject,
  assetKind,
  newShot,
} from "../src/model.js";
import { validateEndpoint } from "../src/api.js";
test("sample has four valid media shots and 16 s", () => {
  const p = createProject({ sample: true });
  assert.equal(p.shots.length, 4);
  assert.equal(totalSeconds(p), 16);
  assert.equal(validateProject(p), p);
  assert.ok(p.shots.every((s) => s.assetId));
});
test("new idea creates editable placeholders without inventing AI output", () => {
  const p = createProject({ idea: "故事", duration: 30 });
  assert.equal(totalSeconds(p), 30);
  assert.equal(p.shots.length, 6);
  assert.ok(p.shots.every((s) => !s.assetId));
});
test("reorder, exact shot boundaries, and end clamp", () => {
  const p = createProject({ sample: true });
  const r = moveShot(p.shots, 0, 3);
  assert.equal(r[3], p.shots[0]);
  assert.equal(p.shots[0].assetId, "demo-0");
  assert.equal(shotAt(p, 4).index, 1);
  assert.equal(shotAt(p, 20).local, 4);
});
test("aspect ratios and even sizes", () => {
  assert.deepEqual(resolveDims("9:16", 720), [720, 1280]);
  assert.deepEqual(resolveDims("16:9", 1080), [1920, 1080]);
  assert.equal(resolveDims("2.39:1", 480)[0] % 2, 0);
});
test("invalid projects and media rejected", () => {
  assert.throws(() =>
    validateProject({
      title: "x",
      ratio: "16:9",
      shots: [newShot({ duration: 0 })],
    }),
  );
  assert.throws(() => assetKind({ type: "text/plain" }));
  assert.equal(assetKind({ type: "video/mp4" }), "video");
});
test("local controller address policy", () => {
  for (const n of [
    "http://127.0.0.1:8765",
    "http://192.168.1.8",
    "http://10.4.8.1:8765",
    "https://filmforge.lan",
    "http://[::1]:8765",
  ])
    assert.ok(validateEndpoint(n));
  for (const n of [
    "https://example.com",
    "file:///tmp/a",
    "http://user:pw@127.0.0.1",
    "http://172.32.0.1",
    "http://127.0.0.1/abc?x=1",
  ])
    assert.throws(() => validateEndpoint(n));
});
