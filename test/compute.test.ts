import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { accessKey, BOOT, ceiling, costFor, isVerified, meter, podEntry, podEnv, podPorts, probe, rateFor, request, runpod, RunpodError, templateById, TEMPLATES, withMarkup, type CatalogGpu, type Template } from "../src/index.js";

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIexample me@laptop", secret = "x".repeat(32);
const m = { id: "m1", sshKey: KEY, web: true, secret };
const comfy = templateById("comfyui")!, torch = templateById("pytorch")!, blender = templateById("blender")!, train = templateById("training")!;

test("every template's test record matches what would run", () => {
  for (const t of TEMPLATES) assert.ok(isVerified(t), t.id);
});
test("a change to the image, boot script or install script voids the record", () => {
  const changed: Template[] = [{ ...torch, digest: "sha256:0" }, { ...torch, verified: { ...torch.verified!, boot: "0" } }, { ...blender, setup: { ...blender.setup!, script: `${blender.setup!.script} ` } }, { ...torch, verified: undefined }];
  for (const t of changed) assert.ok(!isVerified(t));
});
test("the boot script parses as bash", () => {
  const r = spawnSync("bash", ["-n"], { input: BOOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("the provider's key is replaced, and web log-ins differ per machine and app", () => {
  const e = podEnv(comfy, m);
  assert.equal(e.RUNPOD_API_KEY, "removed");
  assert.notEqual(e.COMFYUI_PASSWORD, e.JUPYTER_PASSWORD);
  assert.notEqual(e.COMFYUI_PASSWORD, podEnv(comfy, { ...m, id: "m2" }).COMFYUI_PASSWORD);
  assert.throws(() => accessKey("short", "m1", "jupyter"));
});
test("with the web closed there is no Jupyter log-in and only SSH is open", () => {
  assert.equal(podEnv(torch, { ...m, web: false }).JUPYTER_PASSWORD, undefined);
  assert.equal(podEnv(train, { ...m, web: false }).JUPYTER_DISABLE, "1");
  assert.ok(podEnv(comfy, { ...m, web: false }).COMFYUI_PASSWORD, "ComfyUI never runs without a password");
  assert.deepEqual(podPorts(torch, false), ["22/tcp"]);
  assert.deepEqual(podPorts(comfy, true), ["22/tcp", "8188/http", "8888/http"]);
});
test("only one plain public key is accepted", () => {
  for (const k of ["", "hello", `${KEY}\n${KEY}`, `command="id" ${KEY}`, "ssh-ed25519 AAAA {{ RUNPOD_SECRET_x }}", "-----BEGIN OPENSSH PRIVATE KEY-----"]) assert.throws(() => podEnv(torch, { ...m, sshKey: k }), k);
});

const gpu: CatalogGpu = { id: "g", name: "G", memory: 24, secure: true, community: false, price: { secure: 0.5, community: 0.3 } };
test("prices include disks and markup, and a cloud that doesn't offer the GPU has none", () => {
  assert.equal(rateFor(gpu, "SECURE", 60), 508_340n);
  assert.equal(rateFor(gpu, "SECURE", 60, 2_500n), 635_425n);
  assert.equal(rateFor(gpu, "COMMUNITY", 60), null);
  assert.equal(withMarkup(1n, 1n), 2n, "rounds up");
});
test("time is billed by the second and never passes the reserved amount", () => {
  assert.equal(costFor(3_600_000n, 1), 1_000n);
  assert.equal(costFor(1n, 1), 1n);
  const at = (s: number) => new Date(s * 1000), rate = 508_340n;
  const u = { rate, idleRate: 8_340n, runSeconds: 600, idleSeconds: 0, runningSince: at(1_000), idleSince: null };
  assert.deepEqual(meter(u, at(1_300)), { run: 900, idle: 0, cost: costFor(rate, 900) });
  assert.deepEqual(meter(u, at(500)).run, 600, "a clock behind the start adds nothing");
  assert.ok(meter(u, at(4_000)).cost <= ceiling(rate, 3_600));
});

test("the request names the tested image and refuses a volume outside the template's range", () => {
  const o = { name: "n", gpuId: "g", cloud: "SECURE" as const, volumeGb: 30, maxSeconds: 600 };
  assert.equal(request(torch, m, o).image, torch.image);
  assert.throws(() => request(torch, m, { ...o, volumeGb: 9_999 }));
  assert.throws(() => request(torch, m, { ...o, maxSeconds: 0 }));
  assert.deepEqual(podEntry(blender).slice(-2), ["blender", blender.setup!.script]);
});

// ── the provider client, against a stand-in on this computer ──
const seen: { method?: string; url?: string; body: any }[] = [];
const reply: Record<string, [number, unknown]> = { "DELETE /v2/pods/gone": [404, {}], "DELETE /v2/pods/broken": [500, {}], "POST /v2/pods": [201, { id: "p1", status: "PROVISIONING" }], "GET /v2/billing/balance": [402, {}] };
const s = createServer((req, res) => {
  let b = "";
  req.on("data", (d) => (b += d)).on("end", () => {
    seen.push({ method: req.method, url: req.url, body: b && JSON.parse(b) });
    const [status, body] = reply[`${req.method} ${req.url}`] ?? [404, {}];
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
});
await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
process.env.RUNPOD_API_BASE = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
process.env.RUNPOD_API_KEY = "test";
after(() => (s.close(), s.closeAllConnections()));

test("creating a machine unsets the provider's key and sets a time limit", async () => {
  await runpod.create(request(torch, m, { name: "n", gpuId: "g", cloud: "SECURE", volumeGb: 30, maxSeconds: 600 }));
  const { body } = seen.at(-1)!;
  assert.deepEqual(body.entrypoint.slice(0, 4), ["/usr/bin/env", "-u", "RUNPOD_API_KEY", "timeout"]);
  assert.equal(body.entrypoint.at(-1), "600");
  assert.equal(body.gpu.minCudaVersion, torch.cuda);
});
test("deleting a missing machine counts as done; a failure never does", async () => {
  assert.equal(await runpod.terminate("gone"), true);
  await assert.rejects(runpod.terminate("broken"), (e: RunpodError) => e.kind === "unknown");
  await assert.rejects(runpod.balance(), (e: RunpodError) => e.kind === "balance");
});
test("a probe can't touch a real machine", async () => {
  const n = seen.length;
  await assert.rejects(probe("DELETE", "/v2/pods/abc123def456"));
  assert.equal(seen.length, n);
});
