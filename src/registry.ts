import { TEMPLATES, type Template } from "./templates.js";

/** Reads an image's manifest from Docker Hub and says how it differs from its template. Downloads no image. */
const ACCEPT = "application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json,application/vnd.oci.image.manifest.v1+json";
const get = async (u: string, headers: Record<string, string> = {}) => {
  const r = await fetch(u, { headers, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(u).host}`);
  return r;
};

export async function checkImage(t: Template): Promise<string[]> {
  const [repo, tag] = t.image.split(":"), wrong: string[] = [];
  const { token } = (await (await get(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull`)).json()) as { token: string };
  const h = { authorization: `Bearer ${token}`, accept: ACCEPT }, base = `https://registry-1.docker.io/v2/${repo}`;
  const r = await get(`${base}/manifests/${tag}`, h);
  if (r.headers.get("docker-content-digest") !== t.digest) wrong.push("the tag now points at another image");
  let m = (await r.json()) as { manifests?: { digest: string; platform?: { architecture?: string } }[]; config: { digest: string } };
  if (m.manifests) {
    const amd = m.manifests.find((x) => x.platform?.architecture === "amd64");
    if (!amd) return [...wrong, "no amd64 build"];
    m = await (await get(`${base}/manifests/${amd.digest}`, h)).json() as typeof m;
  }
  const { config } = (await (await get(`${base}/blobs/${m.config.digest}`, { authorization: h.authorization })).json()) as { config: { Entrypoint?: string[]; Cmd?: string[] } };
  if (JSON.stringify([...(config.Entrypoint ?? []), ...(config.Cmd ?? [])]) !== JSON.stringify(t.entry)) wrong.push("the image starts differently now");
  return wrong;
}

/** One check per distinct image. */
export const checkImages = () =>
  Promise.all([...new Map(TEMPLATES.map((t) => [t.image, t])).values()].map(async (t) => ({ image: t.image, wrong: await checkImage(t).catch((e: Error) => [`couldn't be checked: ${e.message}`]) })));
