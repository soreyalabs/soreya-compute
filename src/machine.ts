import { createHash, createHmac } from "node:crypto";
import { BOOT } from "./boot.js";
import type { CatalogGpu, Cloud, Create } from "./runpod.js";
import { DISK_HOUR, type Template } from "./templates.js";

/** Pure functions: what a machine is started with, whether its template is still the tested one, and what it costs. */

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** sha256 of the boot script every machine would start with now. */
export const BOOT_SHA = sha256(BOOT);
/** sha256 of a template's own install script, if it has one. */
export const setupSha = (t: Template) => (t.setup ? sha256(t.setup.script) : undefined);
/** A template's real-machine test still describes what would run: same image digest, boot script and install script. */
export const isVerified = (t: Template) => !!t.verified && t.verified.digest === t.digest && t.verified.boot === BOOT_SHA && t.verified.setup === setupSha(t);

// ── access ──
/** A web log-in derived per machine and app: nothing to store, and worthless once the machine is gone. */
export function accessKey(secret: string, machine: string, app: string) {
  if (secret.length < 24) throw new Error("the access secret needs at least 24 characters");
  return createHmac("sha256", secret).update(`${app}:${machine}`).digest("hex").slice(0, 40);
}

/** Whole lines the boot script would accept. The provider expands {{ … }}, so braces are refused outright. */
const SSH_KEY = /^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)) [A-Za-z0-9+/=]+( [^\r\n{}]*)?$/;

export type Machine = { id: string; sshKey: string; web: boolean; secret: string };
export function podEnv(t: Template, m: Machine): Record<string, string> {
  if (!SSH_KEY.test(m.sshKey)) throw new Error("not one OpenSSH public key");
  // The provider puts a key into every machine's environment, and the container's first process keeps it whatever our
  // command does. Setting the name ourselves replaced it there on a real machine.
  const env: Record<string, string> = { PUBLIC_KEY: m.sshKey, RUNPOD_API_KEY: "removed" };
  for (const a of t.web)
    // ComfyUI won't start without a password, so it always gets one. Jupyter starts only when asked for.
    if (m.web || a.id === "comfyui") env[a.env] = accessKey(m.secret, m.id, a.id);
  if (!m.web) Object.assign(env, t.envOff ?? {});
  return env;
}
export const podPorts = (t: Template, web: boolean) => ["22/tcp", ...(web ? t.web.map((a) => `${a.port}/http`) : [])];
/** The image's own wrapper runs first where it has one; its start script does not run as root. */
export const podEntry = (t: Template) => [...t.pre, "/bin/bash", "-c", BOOT, "soreya-boot", t.boot, t.mount, ...(t.setup ? [t.id, t.setup.script] : [])];

/** Everything runpod.create() needs. The image goes by tag, as in the real-machine tests; checkImage() says if the tag has moved. */
export function request(t: Template, m: Machine, o: { name: string; gpuId: string; cloud: Cloud; volumeGb: number; maxSeconds: number }): Create {
  if (!Number.isInteger(o.volumeGb) || o.volumeGb < t.volume.min || o.volumeGb > t.volume.max) throw new Error(`${t.name} takes a ${t.volume.min} to ${t.volume.max} GB volume`);
  if (!Number.isInteger(o.maxSeconds) || o.maxSeconds < 60) throw new Error("maxSeconds must be a whole number, 60 or more");
  return { ...o, image: t.image, diskGb: t.diskGb, mount: t.mount, cuda: t.cuda, ports: podPorts(t, m.web), env: podEnv(t, m), entry: podEntry(t) };
}

// ── price, in millionths of a dollar ──
export const micro = (usd: number) => BigInt(Math.ceil(usd * 1_000_000 - 1e-6));
export const withMarkup = (v: bigint, bps: bigint) => (v * (10_000n + bps) + 9_999n) / 10_000n;
/** Price of a running hour: provider price, disks and any markup. Null where that cloud doesn't offer the GPU. */
export const rateFor = (g: CatalogGpu, cloud: Cloud, gb: number, markupBps = 0n): bigint | null => {
  const p = cloud === "SECURE" ? (g.secure ? g.price.secure : null) : g.community ? g.price.community : null;
  return typeof p === "number" && p > 0 ? withMarkup(micro(p) + DISK_HOUR * BigInt(gb), markupBps) : null;
};
/** Cost of `seconds` at an hourly rate, rounded up once. */
export const costFor = (rate: bigint, seconds: number) => (rate * BigInt(Math.max(0, Math.ceil(seconds))) + 3_599n) / 3_600n;

export type Usage = { rate: bigint; idleRate: bigint; runSeconds: number; idleSeconds: number; runningSince: Date | null; idleSince: Date | null };
/** Seconds running and paused up to `until`, and what they cost. Start `runningSince` when SSH answers, not when the provider says running. */
export function meter(u: Usage, until = new Date()) {
  const since = (d: Date | null) => (d ? Math.max(0, (until.getTime() - d.getTime()) / 1000) : 0);
  const run = u.runSeconds + since(u.runningSince), idle = u.idleSeconds + since(u.idleSince);
  return { run, idle, cost: costFor(u.rate, run) + costFor(u.idleRate, idle) };
}
/** The most a session can cost, to reserve before asking for a machine. */
export const ceiling = (rate: bigint, seconds: number, idleRate = 0n, idleSeconds = 0) => costFor(rate, seconds) + costFor(idleRate, idleSeconds);
