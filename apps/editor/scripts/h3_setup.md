# Run MiniMax H3 Ref2VA with the 8-step PDD distillation

`run_h3_ref2va.py` generates clips from condition bundles with MiniMax H3 Ref2VA through ComfyUI. With `--pdd` it samples in 8 steps instead of 20. This guide sets up a machine for that, checks it, and runs it.

The speed depends on three settings. ComfyUI uses its quantized CUDA kernels only with a CUDA 13.0 torch build. The model files must match the GPU. ComfyUI must start with a quantized attention backend. `check_h3_runtime.py` checks all three.

## Choose the model files

The files are in [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3). The runner's defaults are the RTX 50 row.

| GPU | Trunk, in `models/diffusion_models` | Text encoder, in `models/text_encoders` |
| --- | --- | --- |
| RTX 50 series (Blackwell) | `minimax_h3_ref2va_pruned_int8_convrot.safetensors`, 21.0 GB | `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`, 15.7 GB |
| Other NVIDIA GPUs | The same trunk | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors`, 27.1 GB |

NVFP4 has a native kernel only on Blackwell. On other GPUs, pass the INT8 text encoder with `--models clip=qwen3vl_32b_minimax_h3_int8_convrot.safetensors`.

Every machine also needs these two files in `models/vae`:

- `minimax_h3_video_vae_int8_convrot.safetensors`, 2.8 GB
- `minimax_h3_audio_vae_fp32.safetensors`, 0.6 GB

## Install

The steps assume ComfyUI in `.local/comfyui/ComfyUI` and its Python environment in `.local/comfyui/venv`. On Linux the Python is `.local/comfyui/venv/bin/python`.

1. Run `nvidia-smi` and read the driver version. A CUDA 13.0 torch build needs driver 580 or newer.
2. Install ComfyUI 0.47.0, the version of the camera baseline run:

	```sh
	git clone https://github.com/comfyanonymous/ComfyUI.git .local/comfyui/ComfyUI
	git -C .local/comfyui/ComfyUI checkout 2d06125c9
	python -m venv .local/comfyui/venv
	.local/comfyui/venv/Scripts/python -m pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu130
	.local/comfyui/venv/Scripts/python -m pip install -r .local/comfyui/ComfyUI/requirements.txt
	```

3. Install the PDD node pack. Commit `311a65d` is the one that this repository tested.

	```sh
	git clone https://github.com/Jalen-Brunson/ComfyUI-MiniMax-H3-PDD-Acc .local/comfyui/ComfyUI/custom_nodes/ComfyUI-MiniMax-H3-PDD-Acc
	git -C .local/comfyui/ComfyUI/custom_nodes/ComfyUI-MiniMax-H3-PDD-Acc checkout 311a65d
	```

4. Download the Ref2VA PDD file from [alibaba-pai/MiniMax-H3-Acc-LoRAs](https://huggingface.co/alibaba-pai/MiniMax-H3-Acc-LoRAs) into `models/pdd_acc`. The file is 1.4 GB, and its SHA-256 starts with `111c82e6`.

	```sh
	mkdir -p .local/comfyui/ComfyUI/models/pdd_acc
	curl -L -C - -o .local/comfyui/ComfyUI/models/pdd_acc/MiniMax-H3-Ref2VA-Acc-8Step.safetensors \
		https://huggingface.co/alibaba-pai/MiniMax-H3-Acc-LoRAs/resolve/main/MiniMax-H3-Ref2VA-Acc-8Step.safetensors
	```

5. Download the model files of [Choose the model files](#choose-the-model-files) into the folders that the table names. The URL of each file is `https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/<folder>/<file>`.
6. Optional. To use `--attention sage`, install a `sageattention` build that matches the Python, torch, CUDA and GPU of this environment. On an RTX 50 GPU, a wheel that was built for another architecture imports and then fails. The check in the next section runs one forward pass to find out.

## Check the machine

Run the check with the Python that runs ComfyUI. Pass the same `--models` and `--pdd` values that you will pass to the runner.

```sh
.local/comfyui/venv/Scripts/python apps/editor/scripts/check_h3_runtime.py
```

The check exits with 1 when a line starts with `FAIL`. Each line names what to change.

| Line | A failure means |
| --- | --- |
| `cuda kernels` | torch is older than cu130. ComfyUI turns its quantized CUDA kernels off, and INT8 and NVFP4 weights run through plain torch ops. |
| `attention` | Neither Comfy Kitchen INT8 attention nor SageAttention works here. ComfyUI falls back to PyTorch attention. |
| `comfyui` | ComfyUI is older than 0.33.0, which the PDD node pack needs. |
| `pdd node pack`, `pdd file` | Step 3 or step 4 of [Install](#install) is missing. |
| `unet`, `clip`, `video_vae`, `audio_vae` | The file is not in ComfyUI's model folders. Pass `--models-dir` for folders from `extra_model_paths.yaml`. |

A `WARN  trunk fits vram` line means the trunk is larger than the GPU memory. ComfyUI then offloads part of the trunk and applies the PDD LoRA to the offloaded modules again on every step. The node pack's `bake_pdd_trunk.py` merges the LoRA into the trunk file to remove that cost. The runner does not take a baked trunk yet.

## Run

Pass the attention backend that the `attention` line of the check lists as usable.

```sh
.local/comfyui/venv/Scripts/python apps/editor/scripts/run_h3_ref2va.py \
	--bundle .local/camera-baseline/bundles/*-h3-ref2va-conditions.tar --out .local/camera-baseline/runs/h3 --seeds 0 \
	--pdd MiniMax-H3-Ref2VA-Acc-8Step.safetensors --attention ck
```

- The runner writes `<shot>-h3-gray-pdd8-s<seed>.mp4` and a record with the same name. The record's `seconds` is the time of the clip.
- `--steps` takes 8, 6 or 4 with `--pdd`. The PDD heads are trained for those counts only.
- `--attention` and `--reserve-vram` apply when the runner starts ComfyUI. If ComfyUI already runs at `--server`, the runner stops with an error instead of ignoring them.
- On Windows, a full GPU spills into shared memory, and a step then takes minutes. If that happens, pass `--reserve-vram 3`. The RTX 2080 Ti needed it. The RTX 5080 did not.

## Run on the lab server

The lab server needs one-time-password login, so these steps were written without running them there (2026-12-02). The check script reports what the machine lacks.

Use the model server container of [Run the model server in Docker](photo_avatar_setup.md#run-the-model-server-in-docker). It mounts the repository at `/workspace/sceneforge` and the runtimes at `/opt/runtimes`. The pip torch build carries its own CUDA 13.0 libraries, so the container image stays as it is. The host driver must still be 580 or newer.

1. On the host, update the repository with `git pull --ff-only` in `~/sceneforge`.
2. Open a shell in the container with `docker exec -it sceneforge-models bash`.
3. Create the environment and install ComfyUI under `/opt/runtimes`:

	```sh
	conda create -y -p /opt/runtimes/envs/h3 python=3.12
	source /opt/miniforge/bin/activate /opt/runtimes/envs/h3
	git clone https://github.com/comfyanonymous/ComfyUI.git /opt/runtimes/ComfyUI
	git -C /opt/runtimes/ComfyUI checkout 2d06125c9
	pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu130
	pip install -r /opt/runtimes/ComfyUI/requirements.txt
	```

4. Follow steps 3 through 5 of [Install](#install) with `/opt/runtimes/ComfyUI` in place of `.local/comfyui/ComfyUI`. The files take about 53 GB with the INT8 text encoder.
5. Run the check from `/workspace/sceneforge`:

	```sh
	python apps/editor/scripts/check_h3_runtime.py --comfy-dir /opt/runtimes/ComfyUI \
		--models clip=qwen3vl_32b_minimax_h3_int8_convrot.safetensors
	```

6. Copy the five photoreal bundles (4.9 GB) from the RTX 5080 PC, then check them in the container. The container sees `~/sceneforge/.local` as `/workspace/sceneforge/.local`.

	```sh
	# on the RTX 5080 PC, from the repository root
	scp .local/camera-baseline/bundles-photoreal/*-h3-ref2va-conditions.tar <lab-host>:sceneforge/.local/camera-baseline/bundles-photoreal/
	# in the container
	cd /workspace/sceneforge/.local/camera-baseline && sha256sum -c ../../artifacts/h3-a5/bundles-photoreal.sha256
	```

	These are the bundles every 2026-12 clip was made from. A bundle exported again with `export_conditions.mjs` renders on another GPU and may differ by pixels. Its floors are then measured again, and its clips are not compared with the 5080 clips.

7. Install the estimator environment for the measurements:

	```sh
	SF_CAM=/opt/runtimes/sf-cam bash apps/editor/scripts/setup_estimators.sh
	```

8. Generate a queue with the ComfyUI environment of step 3. `h3_queue.py` starts one runner process per clip and skips clips already on disk. Run it again after a stop.

	```sh
	python apps/editor/scripts/h3_queue.py generate artifacts/h3-lab/queue-facing.json --runs .local/camera-baseline/runs/h3-lab \
		--comfy-dir /opt/runtimes/ComfyUI --models clip=qwen3vl_32b_minimax_h3_int8_convrot.safetensors
	```

	A queue makes one clip at a time. To use several GPUs, start one queue file on each, with its own GPU and its own ComfyUI port. The runners share ComfyUI's `input` folder and stage each file under another name first, so none reads a file that another is still writing. Two ComfyUI servers started from one folder on two ports on the lab PC (2026-12-12). No two clips have been generated at once yet.

	```sh
	CUDA_VISIBLE_DEVICES=1 python apps/editor/scripts/h3_queue.py generate artifacts/h3-lab/queue-proxy-prompt.json --runs .local/camera-baseline/runs/h3-lab \
		--comfy-dir /opt/runtimes/ComfyUI --models clip=qwen3vl_32b_minimax_h3_int8_convrot.safetensors --server http://127.0.0.1:8191
	```

	Do not start one queue file twice. Both processes would make the same clips.

9. Measure with the estimator environment, then judge:

	```sh
	/opt/runtimes/sf-cam/env/bin/python apps/editor/scripts/h3_queue.py measure artifacts/h3-lab/queue-facing.json \
		--runs .local/camera-baseline/runs/h3-lab --metrics artifacts/h3-lab/metrics --camera-models /opt/runtimes/sf-cam/models
	python apps/editor/scripts/joint_pass.py artifacts/h3-lab/metrics
	/opt/runtimes/sf-cam/env/bin/python apps/editor/scripts/contact_sheet.py --bundle .local/camera-baseline/bundles-photoreal/eval-h-cross-h3-ref2va-conditions.tar \
		--out artifacts/h3-lab/sheets/eval-h-cross-facing.jpg .local/camera-baseline/runs/h3-lab/eval-h-cross-*.mp4
	```

10. Commit `artifacts/h3-lab/metrics` and the sheets. The clips stay in `.local`.

### Compare with the RTX 5080 results

The lab server runs the INT8 text encoder where the 5080 ran NVFP4, on another GPU. The same seed then gives another clip. The 5080 clips were the same bit for bit when run again, but only on that machine.

- Compare two recipes only with clips from one machine. `queue-facing.json` runs both arms on the lab for that reason.
- Seed 0 of `R3s1` and `R3s1face` also ran on the 5080, and their results are in `artifacts/h3-a5/metrics` and `artifacts/h3-probes/metrics`. The difference between the two machines on those clips is the machine gap. The seed gap on the 5080 was 0.015–0.030 m of camera and at most 0.002 of body PCK. While the machine gap stays inside it, 5080 and lab results can share a table.
- Keep the INT8 trunk, PDD 8 steps and `--attention pytorch`. Another trunk or attention changes the clips again.
- Do not compare the time per clip between machines.

## Generate video from the editor

**Generate video** in the editor renders the shot's h3-ref2va bundle from the open viewport and sends it to `/api/h3/jobs` ([h3Jobs.ts](../server/h3Jobs.ts)). These are the frames that the world view previews. An editor with `MODEL_SERVER_URL` forwards the request to the lab's editor. The lab's editor stores the bundle and runs `h3_queue.py generate` on it. The queue holds one clip and uses the recipe of [editor-recipe.json](../../../artifacts/h3-lab/editor-recipe.json), R2g5pf. Jobs run one at a time. Each job keeps its folder under `.local/h3-jobs/<job>`: the bundle, `cast.json`, `queue.json`, `runner.log`, the runner's `<recipe>.log` and the clip.

Set these in `.env.local` of the editor that runs H3:

```dotenv
H3_PYTHON=/opt/runtimes/envs/h3/bin/python
H3_COMFY_DIR=/opt/runtimes/ComfyUI
H3_MODELS=clip=qwen3vl_32b_minimax_h3_int8_convrot.safetensors
H3_GPU=<gpu>
```

Without `H3_PYTHON` and `H3_COMFY_DIR`, Generate video leaves a `stubbed` receipt that gives the reason. `curl -s http://127.0.0.1:4173/api/h3/jobs` prints the same reason and the jobs.

The cast is read from the scene, not from the request. Each visible actor's pictures are the entry of its asset pin (`assetRef.assetId`) in [cast-registry.json](../../../artifacts/h3-lab/cast-registry.json). The room's picture is the entry of the shot's world. A job whose actor or world has no entry stops before the GPU and names the actor. To use a new actor, add its pictures under its asset id. A picture's expression ends up on the actor: the default pictures smile, and so do clips whose text never says so. `H3_CAST_REGISTRY=artifacts/crew-room/cast/registry.json` uses the same people with neutral faces.

The editor checks that the bundle is the shot state of the receipt (`generateHash`). It refuses a bundle that was rendered while the shot changed, during playback or recording, or before the idle clips of an ambient actor loaded. Spoken lines come from the production room. Voice references (`--voice`) and performance videos are not yet in the scene state, so the editor's jobs don't use them.

### Claude for the review and the production room

The proxy review ([clip_review.py](clip_review.py)) and the production room ([server/crew](../server/crew)) ask Claude from the lab's editor. Set one of these in the same `.env.local`:

- `ANTHROPIC_API_KEY=<key>`: the Anthropic API. Use this for an editor that other people open. After `ant auth login`, set `LAB_REVIEW=1` and `LAB_CLAUDE=api` instead.
- `LAB_CLAUDE=code`: the Claude Code that is installed and signed in on this machine (`claude -p`). Use this to try the editor on your own computer.

The production room uses `claude-opus-5-6`, which needs 30-day data retention. An organization with zero data retention sets `LAB_CREW_MODEL=claude-opus-5-5`. Grading, upscaling and mastering ([finish.py](finish.py)) run in `H3_PYTHON` and need no Claude, except for the colour and grain values.

An open editor page uses about 1 GB of VRAM, and a clip then takes about twice as long on a 16 GB card. The page can be closed while the lab works. The production room puts the clip on the shot when it opens again in the same browser.

## Run the K1 probe

The probe runs one shot at three details of the actors' condition bodies (H3 adapter plan, unit K1). It runs on the RTX 5080 PC (decided 2026-12-12). H3 is installed there, and the 2026-12-08 controls of this shot ran there. These steps were written on the lab PC. They ran on the 5080 on 2026-12-13: 10 clips in 2 hours 43 minutes, no VRAM failure ([results](../../../docs/research/2026-12-13-k1-probe.md)).

1. Export the three bundles, from the repository root. A bundle took 90 seconds on the lab PC and 87–94 seconds on the 5080, and is about 1 GB. The script needs `playwright-core`. On the 5080 it is unpacked in `.local/phase2-tools/package`, so `PLAYWRIGHT_MODULE` names that folder.

	```sh
	PLAYWRIGHT_MODULE="$(pwd)/.local/phase2-tools/package" node apps/editor/scripts/export_conditions.mjs --shots eval-k1-low,eval-k1-mid,eval-k1-high --specs h3-ref2va --out .local/k1/bundles
	```

	Export all three on one machine. `artifacts/moat-units/k1/bundles-k1.sha256` lists the lab PC's export of 2026-12-12. It does not match another export, because the checksum of a bundle changes every time.

2. Generate. The queue makes seed 0 of every arm first: `R2` on low, `R3s1` on mid and high, and `R2` on high. By the 2026-12-03 times of `R2` and `R3s1`, seed 0 takes about 55 minutes and all 10 clips about 2 hours 20 minutes.

	```sh
	.local/comfyui/venv/Scripts/python apps/editor/scripts/h3_queue.py generate artifacts/h3-lab/queue-k1-probe.json \
		--bundles .local/k1/bundles --runs .local/k1/runs
	```

3. Look at each clip under what the model got. Steps 3 and 4 run with the estimator environment, which is `~/sf-cam` in WSL on the 5080.

	```sh
	~/sf-cam/env/bin/python apps/editor/scripts/contact_sheet.py --bundle .local/k1/bundles/eval-k1-low-h3-ref2va-conditions.tar \
		--out artifacts/moat-units/k1/sheets/eval-k1-low-clips.jpg .local/k1/runs/eval-k1-low-*.mp4
	```

4. Measure the camera of every arm, and the pose of mid and high. A low bundle locks no joints, so its pose numbers say how far the model went from the preview, not how well it followed.

	```sh
	~/sf-cam/env/bin/python apps/editor/scripts/h3_queue.py measure artifacts/h3-lab/queue-k1-probe.json --bundles .local/k1/bundles \
		--runs .local/k1/runs --metrics artifacts/moat-units/k1/metrics
	```

5. Commit `artifacts/moat-units/k1/metrics` and the sheets. The clips stay in `.local`.

On the lab server, the same steps run in the container with the `--comfy-dir`, `--models` and `/opt/runtimes/sf-cam` paths of [Run on the lab server](#run-on-the-lab-server).

## Machines

| Machine | State on 2026-12-02 |
| --- | --- |
| RTX 2080 Ti 11 GB, driver 560.94 | The check fails on `cuda kernels` and `attention`. The driver supports CUDA 12.6 at most. Do not run H3 here. |
| RTX 5080 16 GB | Not checked. The camera baseline ran with the INT8 trunk and the NVFP4 text encoder, without `--pdd` and without an attention flag. |
| RTX 5080 16 GB, 2026-12-06 | The A5 and probe clips ran with the INT8 trunk, the NVFP4 text encoder, `--pdd` and `--attention pytorch`, one runner process per clip. A second clip in one ComfyUI process failed on VRAM 4 times out of 14. |
| Lab server | Not installed. |
| Lab server `cgmark15`, 2026-12-18 | 8 × RTX A6000 48 GB, driver 525.147.05, read with `nvidia-smi` in the dev container. The driver is older than 580, so the cu130 torch build of [Install](#install) does not run. H3 is not installed for this repository. |
