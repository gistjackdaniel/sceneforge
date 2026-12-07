#!/usr/bin/env bash
# Estimator environment for camera_metrics.py (VGGT), pose_metrics.py (RTMW), leak_probe.py, first_frame.py and
# h3_queue.py measure. The versions are the ones of the RTX 5080 WSL environment that measured the 2026-12 results.
# torch cu128 needs NVIDIA driver 570 or newer. RTMW runs on the CPU and downloads its ONNX files on first use.
#
#   bash apps/editor/scripts/setup_estimators.sh            # into ~/sf-cam
#   SF_CAM=/opt/runtimes/sf-cam bash apps/editor/scripts/setup_estimators.sh
#
# camera_metrics.py looks for the model in ~/sf-cam/models. With another SF_CAM, pass
# `--models $SF_CAM/models` to it, or `--camera-models $SF_CAM/models` to h3_queue.py measure.
set -euo pipefail
ROOT=${SF_CAM:-$HOME/sf-cam}
PY=${PYTHON:-python3.11}
mkdir -p "$ROOT/src" "$ROOT/models"
[ -d "$ROOT/env" ] || "$PY" -m venv "$ROOT/env"
ENV_PY="$ROOT/env/bin/python"
"$ENV_PY" -m pip install --upgrade pip
"$ENV_PY" -m pip install "torch==2.7.1" "torchvision==0.22.1" --index-url https://download.pytorch.org/whl/cu128
"$ENV_PY" -m pip install "numpy==2.4.6" "pillow==13.0.0" "scipy==1.17.1" "opencv-python-headless==4.10.0.84" \
  "einops==0.8.2" "safetensors==0.8.0" "huggingface_hub==2.5.0" "rtmlib==0.0.16" "onnxruntime==1.32.0"
if [ ! -d "$ROOT/src/vggt" ]; then
  git clone https://github.com/facebookresearch/vggt "$ROOT/src/vggt"
  git -C "$ROOT/src/vggt" checkout a288dd0
fi
"$ENV_PY" -m pip install -e "$ROOT/src/vggt" --no-deps
"$ENV_PY" - "$ROOT/models/VGGT-1B" <<'PY'
import sys
from huggingface_hub import snapshot_download
print(snapshot_download("facebook/VGGT-1B", local_dir=sys.argv[1]))
PY
"$ENV_PY" -c "import torch, vggt, rtmlib, cv2; print('ok', torch.__version__, torch.cuda.get_device_name(0))"
