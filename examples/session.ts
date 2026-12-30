// What one session costs, without starting anything:   npx tsx examples/session.ts
import { ceiling, meter, PAUSED_HOUR, rateFor, templateById, type CatalogGpu } from "../src/index.js";

const usd = (v: bigint) => `$${(Number(v) / 1e6).toFixed(4)}`;
const t = templateById("blender")!;
// Shaped like one entry of runpod.catalog(). The price is an example.
const gpu: CatalogGpu = { id: "NVIDIA RTX 2000 Ada Generation", name: "RTX 2000 Ada", memory: 16, secure: true, community: false, price: { secure: 0.24 } };

const rate = rateFor(gpu, "SECURE", t.diskGb + t.volume.def)!;
const idleRate = PAUSED_HOUR * BigInt(t.volume.def);
console.log("an hour, with disks:        ", usd(rate));
console.log("reserved for 2 h + 1 h pause:", usd(ceiling(rate, 7_200, idleRate, 3_600)));

const answered = new Date("2026-12-30T10:00:00Z"), stopped = new Date("2026-12-30T10:25:00Z");
const used = meter({ rate, idleRate, runSeconds: 0, idleSeconds: 0, runningSince: answered, idleSince: null }, stopped);
console.log(`used for ${used.run / 60} minutes:        `, usd(used.cost));
