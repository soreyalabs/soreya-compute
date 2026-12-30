/** Runpod REST API v2. The key stays on the server and is never logged or returned. */

const BASE = () => process.env.RUNPOD_API_BASE || "https://api.runpod.io";
export type Cloud = "SECURE" | "COMMUNITY";
type Util = { util?: number };
export type Pod = {
  id: string;
  name: string;
  status: "PROVISIONING" | "STARTING" | "RUNNING" | "EXITED" | "ERROR" | "TERMINATED";
  cost: number;
  startedAt: string | null;
  ssh?: { direct: { host: string; port: number; username: string; command: string } | null; proxy?: { command: string } | null } | null;
  runtime?: { uptime?: number; gpus?: { util?: number; memoryUtil?: number }[]; cpu?: Util; memory?: Util } | null;
};
export type CatalogGpu = { id: string; name: string; memory: number; secure: boolean; community: boolean; price: { secure?: number | null; community?: number | null }; availability?: "NONE" | "LOW" | "MEDIUM" | "HIGH" };
export type Create = { name: string; gpuId: string; cloud: Cloud; image: string; diskGb: number; volumeGb: number; mount: string; cuda: string; ports: string[]; env: Record<string, string>; entry: string[]; maxSeconds: number };

/** `unknown` means the request may or may not have taken effect, so the caller must reconcile and not assume. */
export class RunpodError extends Error {
  constructor(
    public status: number,
    public kind: "auth" | "balance" | "capacity" | "missing" | "conflict" | "rate" | "invalid" | "unknown",
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${BASE()}${path}`, { method, headers: { authorization: `Bearer ${process.env.RUNPOD_API_KEY}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25_000), cache: "no-store" });
  } catch {
    throw new RunpodError(0, "unknown", "The provider didn't answer.");
  }
  if (r.ok) return (r.status === 204 ? undefined : await r.json().catch(() => undefined)) as T;
  const kind = r.status === 401 || r.status === 403 ? "auth" : r.status === 402 ? "balance" : r.status === 404 ? "missing" : r.status === 400 ? "capacity" : r.status === 409 ? "conflict" : r.status === 422 || r.status === 413 ? "invalid" : r.status === 429 ? "rate" : "unknown";
  throw new RunpodError(r.status, kind, `Provider returned ${r.status}.`);
}

/** One raw request for the operator check. It can only read, or name one thing that doesn't exist; it can never create anything. */
export async function probe(method: "GET" | "DELETE" | "POST", path: string, withKey = true, body?: { action: "stop" }): Promise<{ status: number; json: unknown }> {
  if (method !== "GET" && !/^\/v2\/(pods\/zz[0-9a-f]{18}(\/action)?|templates\/zz[0-9a-f]{18})$/.test(path)) throw new Error("not a probe");
  try {
    const r = await fetch(`${BASE()}${path}`, { method, headers: { ...(withKey ? { authorization: `Bearer ${process.env.RUNPOD_API_KEY}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000), cache: "no-store", redirect: "error" });
    return { status: r.status, json: (r.headers.get("content-type") ?? "").includes("json") ? await r.json().catch(() => null) : (await r.body?.cancel(), null) };
  } catch {
    return { status: 0, json: null };
  }
}

export const catalogPath = (cloud: Cloud, cuda?: string) => `/v2/catalog/gpus?include=AVAILABILITY&product=POD&cloud=${cloud}${cuda ? `&minCudaVersion=${cuda}` : ""}`;
const pod = (id: string) => `/v2/pods/${encodeURIComponent(id)}`;

export const runpod = {
  /** Stock is per cloud, and the provider means SECURE unless told. The driver floor narrows it to hosts that can run the image. */
  catalog: async (cloud: Cloud, cuda?: string) => (await call<{ gpus: CatalogGpu[] }>("GET", catalogPath(cloud, cuda))).gpus,
  balance: async () => (await call<{ balanceAmount: number }>("GET", "/v2/billing/balance")).balanceAmount,
  create: (o: Create) =>
    call<Pod>("POST", "/v2/pods", {
      name: o.name,
      image: o.image,
      gpu: { id: o.gpuId, count: 1, minCudaVersion: o.cuda },
      cloud: o.cloud,
      disk: o.diskGb,
      mounts: { persistent: { size: o.volumeGb, path: o.mount } },
      ports: o.ports,
      env: o.env,
      globalNetworking: false,
      // The provider puts a key that controls this machine into its environment. The renter must never see it.
      // The timer only ends the workload; it is not what shuts a machine down.
      entrypoint: ["/usr/bin/env", "-u", "RUNPOD_API_KEY", "timeout", "--signal=TERM", "--kill-after=20", String(o.maxSeconds)],
      cmd: o.entry,
    }),
  get: (id: string) => call<Pod>("GET", pod(id)),
  list: async () => {
    const r = await call<{ pods?: Pod[] } | Pod[]>("GET", "/v2/pods?limit=1000");
    return Array.isArray(r) ? r : (r.pods ?? []);
  },
  action: (id: string, action: "start" | "stop") => call<Pod>("POST", `${pod(id)}/action`, { action }),
  billed: (id: string) => call<{ records?: { amounts?: object; podId?: string }[]; metadata?: object }>("GET", `/v2/billing/pods?lastN=2&bucketSize=day&podId=${encodeURIComponent(id)}`),
  /** True once the pod is gone, whether we removed it now or it was already missing. */
  terminate: async (id: string): Promise<boolean> => {
    try {
      await call<void>("DELETE", pod(id));
      return true;
    } catch (e) {
      if (e instanceof RunpodError && e.kind === "missing") return true;
      throw e;
    }
  },
};
