/**
 * GPU Cloud templates. Each image was read from its registry on CHECKED: entrypoint, start script, SSH and web log-in.
 * `has` lists only what is inside the image or installed by `setup`. Nothing else may be implied anywhere.
 * `verified` records a test of exactly this image and boot script on a real machine. isVerified() in machine.ts says
 * whether it still matches what would run.
 */
export const CHECKED = "25 Nov 2026";

export type WebApp = { id: "jupyter" | "comfyui"; label: string; port: number; env: string; user: string | null };
export type Template = {
  id: string;
  name: string;
  use: string;
  image: string;
  digest: string;
  imageGb: number;
  has: string[];
  not: string;
  /** Runs once the machine is up, in the background, as the renter. Shown to the user as "installs at start". */
  setup?: { what: string; minutes: string; script: string };
  /** The image's own entrypoint and command, as read from its registry. SOREYA's boot replaces the start script. */
  entry: string[];
  /** How SOREYA's boot runs this image (boot.ts), and what must run before it (the image's own wrapper). */
  boot: "pytorch" | "comfyui" | "axolotl";
  pre: string[];
  mount: string;
  diskGb: number;
  volume: { min: number; def: number; max: number };
  minVram: number;
  cuda: string;
  web: WebApp[];
  envOff?: Record<string, string>;
  where: string;
  /**
   * The real-machine test this template passed, and exactly what ran: the image digest and the sha256 of SOREYA's boot
   * script, and of its own install script where it has one. It counts as tested only while all still match (isVerified in machine.ts). Change any and it must pass
   * a real test again.
   */
  verified?: Verified;
};
export type Verified = { on: string; gpu: string; cloud: "COMMUNITY" | "SECURE"; digest: string; boot: string; setup?: string; checks: number; cost: string };

/** sha256 of the boot script (boot.ts) that the real tests of 28 Dec 2026 ran. */
const BOOT_TESTED = "5a162b9cf6e204079d900267e835d6afe5203c3f618c8daf5ab5e5b878c36814";

const JUPYTER: WebApp = { id: "jupyter", label: "JupyterLab", port: 8888, env: "JUPYTER_PASSWORD", user: null };
const COMFY: WebApp = { id: "comfyui", label: "ComfyUI", port: 8188, env: "COMFYUI_PASSWORD", user: "soreya" };
const PYTORCH = { image: "runpod/pytorch:2.2.0-cu1281-torch291-ubuntu2404", digest: "sha256:2baa0023341a6250219362f449603b39eaec85628f9ed551e72bf87a2fdbdd4f", imageGb: 10.8, entry: ["/opt/nvidia/nvidia_entrypoint.sh", "/start.sh"], boot: "pytorch" as const, pre: ["/opt/nvidia/nvidia_entrypoint.sh"], cuda: "12.8" };
const COMFYUI = { image: "runpod/comfyui:2.5.0-comfyuiv0.45.0-cuda12.8", digest: "sha256:b95ef0537aee05bd134b31dcb2aac9900c705cfc7372818489dadcc84011316d", imageGb: 5.9, entry: ["/start.sh"], boot: "comfyui" as const, pre: [] as string[], cuda: "12.8" };

const BLENDER = "5.2.5";
const BLENDER_SHA = "6a93f1316ea794dec3027129fbc05f48b368184be25a8f993dd0301a6020a204";
/**
 * Official release, refused unless its checksum matches the one Blender publishes. blender.org answers some addresses with a
 * browser check, so public mirrors of the same file follow. Runs as the renter, into the renter's
 * storage; its system libraries are installed by SOREYA's boot as root from a fixed list. Safe to run again after a pause.
 */
const BLENDER_SETUP = [
  "set -e",
  "S=/workspace/.soreya-setup; echo installing > $S; trap 'echo failed > $S' ERR",
  "D=/workspace/blender; F=/workspace/blender.tar.xz",
  "for i in $(seq 1 60); do command -v xz >/dev/null && break; sleep 5; done",
  `ok() { echo "${BLENDER_SHA}  $F" | sha256sum -c -; }`,
  `if [ ! -x $D/blender ]; then for u in download.blender.org mirrors.dotsrc.org/blender mirror.clarkson.edu/blender; do curl -fsSL --connect-timeout 20 --speed-limit 200000 --speed-time 30 -o $F https://$u/release/Blender5.2/blender-${BLENDER}-linux-x64.tar.xz && ok && break; done; ok; rm -rf $D; mkdir -p $D; tar -xJf $F -C $D --strip-components=1; rm -f $F; fi`,
  "$D/blender --version",
  "echo ready > $S",
].join("\n");

export const TEMPLATES: Template[] = [
  {
    ...PYTORCH,
    id: "pytorch",
    name: "PyTorch",
    use: "Machine learning, notebooks, your own code",
    has: ["PyTorch 2.9.1", "CUDA 12.8", "JupyterLab", "SSH"],
    not: "No models, datasets or training libraries. Install them with pip.",
    mount: "/workspace",
    diskGb: 30,
    volume: { min: 10, def: 30, max: 200 },
    minVram: 8,
    web: [JUPYTER],
    where: "Your files live in /workspace and survive a pause.",
    verified: { on: "28 Dec 2026", gpu: "RTX 3070", cloud: "COMMUNITY", digest: PYTORCH.digest, boot: BOOT_TESTED, checks: 22, cost: "under $0.01" },
  },
  {
    ...COMFYUI,
    id: "comfyui",
    name: "ComfyUI",
    use: "Image generation from node graphs",
    has: ["ComfyUI 0.45", "ComfyUI Manager", "JupyterLab", "SSH"],
    not: "No model weights. Download the checkpoints you are licensed to use.",
    mount: "/workspace",
    diskGb: 20,
    volume: { min: 30, def: 60, max: 200 },
    minVram: 12,
    web: [COMFY, JUPYTER],
    where: "ComfyUI and its models live in /workspace/runpod-slim and survive a pause.",
    verified: { on: "28 Dec 2026", gpu: "RTX A4000", cloud: "SECURE", digest: COMFYUI.digest, boot: BOOT_TESTED, checks: 25, cost: "$0.04" },
  },
  {
    ...COMFYUI,
    id: "video",
    name: "AI video",
    use: "Video models inside ComfyUI",
    has: ["ComfyUI 0.45", "ComfyUI Manager", "JupyterLab", "SSH"],
    not: "The same image as ComfyUI with a larger disk. No video model is included; their weights are often 10 to 60 GB.",
    mount: "/workspace",
    diskGb: 20,
    volume: { min: 60, def: 150, max: 300 },
    minVram: 24,
    web: [COMFY, JUPYTER],
    where: "Put video model weights in ComfyUI's models folder under /workspace/runpod-slim.",
    verified: { on: "28 Dec 2026", gpu: "RTX PRO 4000 Blackwell", cloud: "SECURE", digest: COMFYUI.digest, boot: BOOT_TESTED, checks: 27, cost: "$0.10" },
  },
  {
    ...PYTORCH,
    id: "blender",
    name: "Blender",
    use: "Rendering from the command line with Cycles",
    has: ["JupyterLab", "SSH"],
    not: "Blender isn't in the image. There is no desktop, so it runs without a window.",
    setup: { what: `Blender ${BLENDER} LTS from blender.org or a public mirror, checked against Blender's published checksum`, minutes: "a few minutes", script: BLENDER_SETUP },
    mount: "/workspace",
    diskGb: 30,
    volume: { min: 20, def: 40, max: 200 },
    minVram: 8,
    web: [JUPYTER],
    where: "Upload your file, then: blender -b scene.blend -E CYCLES -f 1 -- --cycles-device OPTIX. Progress of the install is in /workspace/.soreya-setup.",
    verified: { on: "30 Dec 2026", gpu: "RTX 2000 Ada", cloud: "SECURE", digest: PYTORCH.digest, boot: BOOT_TESTED, setup: "5636cf40b6ff4edb6ae56b6fc1a15e9d13adf7b075105a2caad18ad65d30698e", checks: 24, cost: "$0.02" },
  },
  {
    id: "training",
    name: "Model training",
    use: "Fine-tuning language models with Axolotl",
    image: "axolotlai/axolotl-cloud:0.21.1-py3.12-cu130-2.14.1",
    digest: "sha256:f11d3f75efea6cdc94b1734c647b7e6fda34cb98735846576622333223788ded",
    imageGb: 9.2,
    entry: ["/root/cloud-entrypoint.sh", "sleep", "infinity"],
    boot: "axolotl",
    pre: [],
    has: ["Axolotl 0.21.1", "PyTorch 2.14.1", "CUDA 13.0", "JupyterLab", "SSH"],
    not: "No base models or datasets. Bring your own, with any access token they need.",
    mount: "/workspace/data",
    diskGb: 30,
    volume: { min: 30, def: 100, max: 300 },
    minVram: 16,
    cuda: "13.0",
    web: [JUPYTER],
    envOff: { JUPYTER_DISABLE: "1" },
    where: "Only /workspace/data survives a pause. Write checkpoints there.",
    verified: { on: "28 Dec 2026", gpu: "RTX 2000 Ada", cloud: "SECURE", digest: "sha256:f11d3f75efea6cdc94b1734c647b7e6fda34cb98735846576622333223788ded", boot: BOOT_TESTED, checks: 23, cost: "$0.04" },
  },
];
export const templateById = (id: unknown) => TEMPLATES.find((t) => t.id === id);

/** Provider storage prices in USDC base units per GB hour: $0.10 a month running, $0.20 a month paused, rounded up. */
export const DISK_HOUR = 139n;
export const PAUSED_HOUR = 278n;
