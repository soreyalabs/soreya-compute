<p align="center">
  <a href="https://soreya.run/compute"><img src=".github/assets/banner.png" alt="SOREYA Compute. Five workloads, tested on real GPUs. Templates and a hardened boot script." width="100%"></a>
</p>

<p align="center">
  <a href="https://github.com/soreyalabs/soreya-compute/actions/workflows/test.yml"><img src="https://github.com/soreyalabs/soreya-compute/actions/workflows/test.yml/badge.svg" alt="Test status"></a>
  <a href="src/templates.ts"><img src="https://img.shields.io/badge/Templates-5_tested-55E6A5?style=flat-square&labelColor=171717" alt="Templates: 5 tested"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-20%2B-F5F5F5?style=flat-square&labelColor=171717" alt="Node.js: 20%2B"></a>
</p>


GPU workload templates, the boot script that makes a rented machine safe to hand over, and the maths that bills it by the second. [SOREYA GPU Cloud](https://soreya.run/compute) starts its machines with this code, on Runpod.

[Templates](#templates) · [Boot script](#the-boot-script) · [Try it](#try-it) · [Start a machine](#start-a-machine) · [Billing](#billing) · [Limits](#what-this-does-not-do)

## Templates

Each one passed a full run on a rented GPU: SSH, the real workload, isolation checks, pause, resume and deletion.

| Template | Inside | GPU memory | Tested on | Checks |
|---|---|---|---|---|
| PyTorch | PyTorch 2.9.1, CUDA 12.8, JupyterLab | 8 GB | RTX 3070, 28 Dec 2026 | 22 |
| ComfyUI | ComfyUI 0.45, Manager, JupyterLab | 12 GB | RTX A4000, 28 Dec 2026 | 25 |
| AI video | ComfyUI with a larger disk | 24 GB | RTX PRO 4000, 28 Dec 2026 | 27 |
| Blender | Blender 5.2.5 LTS, installed at start | 8 GB | RTX 2000 Ada, 30 Dec 2026 | 24 |
| Model training | Axolotl 0.21.1, PyTorch 2.14.1, CUDA 13.0 | 16 GB | RTX 2000 Ada, 28 Dec 2026 | 23 |

No model weights or datasets are included. The images belong to their publishers and keep their own licences.

A record counts only while it describes what would run. `isVerified()` compares the image digest, the sha256 of the boot script and that of the install script. Change one character of any and the template is untested again.

## The boot script

The images start their apps as root and leave the provider's API key where the renter can read it. [`src/boot.ts`](src/boot.ts) replaces that start:

```mermaid
flowchart TD
    A[Container starts as root] --> B[Keep the renter's SSH key and app passwords, drop every other secret]
    B --> C[Create an ordinary user, lock root]
    C --> D[Strip setuid bits and file capabilities]
    D --> E{Can the renter write to storage?}
    E -- no, after 6 tries --> F[Exit. SSH never opens, so nothing is billed]
    E -- yes --> G[SSH for that user only, by key only]
    G --> H[Start the apps as the renter, with no capabilities]
    H --> I[Root only sleeps]
```

CI runs it in a fresh Ubuntu container and signs in over SSH as the renter: see [`test/boot.sh`](test/boot.sh).

## Try it

```bash
git clone https://github.com/soreyalabs/soreya-compute
cd soreya-compute
npm install
npx soreya-compute templates
```

| Command | Does |
|---|---|
| `templates` | Lists the templates and whether each test record still holds |
| `images` | Compares every image with its registry. Downloads none |
| `plan <template> <public key file>` | Prints the request that would start a machine. Sends nothing |
| `boot` | Prints the boot script |
| `stock <template>` | GPUs free now that can run it. Needs `RUNPOD_API_KEY`, only reads |

No command here starts a machine.

## Start a machine

```bash
npm install https://github.com/soreyalabs/soreya-compute/releases/download/v0.1.0/soreya-compute-0.1.0.tgz
```

This spends money on your own Runpod account:

```ts
import { request, runpod, templateById } from "soreya-compute";

const template = templateById("pytorch")!;
const machine = { id: "job-1", sshKey: process.env.SSH_PUBLIC_KEY!, web: false, secret: process.env.ACCESS_SECRET! };
const pod = await runpod.create(
  request(template, machine, { name: "job-1", gpuId: "NVIDIA RTX 2000 Ada Generation", cloud: "SECURE", volumeGb: 30, maxSeconds: 3_600 }),
);
// Sign in as "renter". When done:
await runpod.terminate(pod.id);
```

`maxSeconds` ends the workload, not the machine. Runpod keeps billing until the machine is deleted, so run something that deletes it even if your program dies.

| Variable | Meaning |
|---|---|
| `RUNPOD_API_KEY` | Your key. Read by `runpod` calls only, never logged |
| `RUNPOD_API_BASE` | Another address for the API, for tests |

## Billing

Amounts are whole millionths of a dollar, held as `bigint` and rounded up once.

| Function | Gives |
|---|---|
| `rateFor` | Hourly price with disks and an optional markup |
| `ceiling` | The most a session can cost, to reserve first |
| `meter` | Seconds running and paused so far, and their cost |

[`examples/session.ts`](examples/session.ts) works through one session. It needs no key.

## What this does not do

- **It is not a full rental service.** Accounts, payments, admission limits and the jobs that end overdue machines aren't here.
- **The provider can still reach the machine.** It operates the host. Don't put secrets on one that you can't rotate.
- **Images are named by tag, as in the tests.** Run `images` before relying on one; it reports a tag that has moved.

## Security

Report a vulnerability privately through this repository's Security tab, not in an issue.

## Links

[soreya.run](https://soreya.run) · [Documentation](https://github.com/soreyalabs/soreya-docs) · [App source](https://github.com/soreyalabs/soreya-app) · [x.com/soreyarun](https://x.com/soreyarun)

No licence is granted for this code. All rights reserved.
