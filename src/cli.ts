#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { BOOT, BOOT_SHA, checkImages, isVerified, rateFor, request, runpod, templateById, TEMPLATES, type Cloud } from "./index.js";

const USAGE = `soreya-compute

  templates                          list the templates and whether their test record still holds
  boot                               print the boot script
  images                             compare every pinned image with its registry
  plan <template> <public key file>  print the request that would start a machine. Sends nothing
  stock <template>                   GPUs free now that can run it. Needs RUNPOD_API_KEY; reads only`;

const [cmd, a, b] = process.argv.slice(2);
const usage = (): never => {
  console.error(USAGE);
  process.exit(2);
};
const template = () => templateById(a) ?? usage();

if (cmd === "templates") {
  console.log(`boot ${BOOT_SHA}`);
  console.table(Object.fromEntries(TEMPLATES.map((t) => [t.id, { image: t.image, "min GB": t.minVram, tested: isVerified(t) ? `${t.verified!.gpu}, ${t.verified!.on}` : "no" }])));
} else if (cmd === "boot") process.stdout.write(BOOT);
else if (cmd === "images") {
  const r = await checkImages();
  for (const x of r) console.log(x.wrong.length ? `CHANGED  ${x.image}: ${x.wrong.join("; ")}` : `same     ${x.image}`);
  if (r.some((x) => x.wrong.length)) process.exitCode = 1;
} else if (cmd === "plan" && b) {
  const t = template();
  const machine = { id: "example", sshKey: readFileSync(b, "utf8").trim(), web: false, secret: randomBytes(24).toString("hex") };
  const r = request(t, machine, { name: "example", gpuId: "NVIDIA GeForce RTX 4090", cloud: "SECURE", volumeGb: t.volume.def, maxSeconds: 3_600 });
  console.log(JSON.stringify({ ...r, entry: r.entry.map((x) => (x === BOOT ? `<boot script ${BOOT_SHA.slice(0, 12)}>` : x)) }, null, 2));
} else if (cmd === "stock" && a) {
  const t = template();
  const rows = (await Promise.all((["SECURE", "COMMUNITY"] as Cloud[]).map(async (cloud) => (await runpod.catalog(cloud, t.cuda)).map((g) => ({ g, cloud, rate: rateFor(g, cloud, t.diskGb + t.volume.def) }))))).flat();
  console.table(rows.filter((x) => x.rate !== null && x.g.memory >= t.minVram && x.g.availability && x.g.availability !== "NONE").sort((x, y) => Number(x.rate! - y.rate!)).map((x) => ({ gpu: x.g.name, GB: x.g.memory, cloud: x.cloud, stock: x.g.availability, "USD/h with disks": (Number(x.rate) / 1e6).toFixed(3) })));
} else usage();
