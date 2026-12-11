#!/usr/bin/env bash
# Environment and models for performance_mask.py and gnm_head.py: one estimator's runtime and weights, MediaPipe's face
# landmarker model (Apache 2.0), which expression_landmarker.mjs reads, and GNM Head's OpenXR model (Apache 2.0).
#
#   bash apps/editor/scripts/setup_performance_mask.sh                 # Sapiens2 normal 1B into .local/face
#   SAPIENS2_SIZE=0.4b bash apps/editor/scripts/setup_performance_mask.sh
#   bash apps/editor/scripts/setup_performance_mask.sh david
#   PYTHON=python SF_FACE=/data/face bash apps/editor/scripts/setup_performance_mask.sh
#
# sapiens2 (default): torch and transformers, and the Sapiens2 normal model (Sapiens2 License) of SAPIENS2_SIZE, one of
#   0.4b, 0.8b and 1b. `render` looks for 1b. For another size pass `--model $SF_FACE/sapiens2/normal-0.4b`.
#   TORCH_INDEX names the wheel index. The default is CUDA 12.6, which needs NVIDIA driver 560 or newer.
# david: onnxruntime on CUDA 12 and DAViD's multi-task model (MIT). onnxruntime-gpu 1.22.0 is the version DAViD's
#   requirements name. Version 1.32 is built for CUDA 13, which driver 560 does not run. cuDNN stays at 9.3: with 9.29,
#   onnxruntime 1.22 did not find cuDNN's newer libraries.
#
# On Linux, set up the two in different SF_FACE folders. torch pins its own nvidia-cudnn-cu12 there, and david pins 9.3.
# On Windows the torch wheel carries its own CUDA libraries, and one folder held both on the RTX 2080 Ti PC
# (driver 560.94) that rendered the 2026-12-11 masks.
set -euo pipefail
SURFACE=${1:-sapiens2}
ROOT=${SF_FACE:-$(cd "$(dirname "$0")/../../.." && pwd)/.local/face}
PY=${PYTHON:-python3.12}
mkdir -p "$ROOT"
[ -d "$ROOT/venv" ] || "$PY" -m venv "$ROOT/venv"
ENV_PY="$ROOT/venv/bin/python"
[ -x "$ENV_PY" ] || ENV_PY="$ROOT/venv/Scripts/python.exe"
"$ENV_PY" -m pip install --quiet --upgrade pip
"$ENV_PY" -m pip install --quiet "numpy==2.5.5" "opencv-python-headless==5.1.0.95"

fetch() {  # URL FILE SHA256
  [ -s "$2" ] || curl -L --fail -o "$2" "$1"
  echo "$3 *$2" | sha256sum -c -
}

case "$SURFACE" in
  sapiens2)
    SIZE=${SAPIENS2_SIZE:-1b}
    case "$SIZE" in  # Hugging Face revision, then the SHA-256 of config.json and of model.safetensors.
      0.4b) set -- 52886591372f049acd4d59ae6d0a792ae1a61ac5 0b4dce5063955fa92dbcff4ebf770cd32724d6ea67b438c20440b3a29047de52 \
              d2f20e8df7186772b7710546416db0752be224c68003c7f18ccbbf8b980ef1fd ;;
      0.8b) set -- 39eed53b04bea3e7e53e4d74e764af7555135719 667b66d21988b52193385860981ce8cb8b754bf799a53c411e8921527100f8eb \
              11e56697dea4137349b837e36e5e4e3f0fa746e467ae6856f3744e79016e7e81 ;;
      1b) set -- 3480505c6690732dfdc91e7078213dba14844ab3 bf2f959c8e6f1c0a12ea42008857d828709a64073e6bd302516519382948d830 \
              74283c838275d30022149e14b1512797c35c95b971f74a43fc010f1dd15ea012 ;;
      *) echo "SAPIENS2_SIZE is one of 0.4b, 0.8b and 1b." >&2; exit 2 ;;
    esac
    "$ENV_PY" -m pip install --quiet "torch==2.14.1" --index-url "${TORCH_INDEX:-https://download.pytorch.org/whl/cu126}"
    "$ENV_PY" -m pip install --quiet "transformers==5.24.1" "safetensors==0.8.0"
    FROM="https://huggingface.co/facebook/sapiens2-normal-$SIZE/resolve/$1"
    INTO="$ROOT/sapiens2/normal-$SIZE"
    mkdir -p "$INTO"
    fetch "$FROM/config.json" "$INTO/config.json" "$2"
    fetch "$FROM/preprocessor_config.json" "$INTO/preprocessor_config.json" 680b7a391a611be5999f961c99226daa3d79c2f9081d43ec50746d4830728506
    fetch "$FROM/model.safetensors" "$INTO/model.safetensors" "$3"
    "$ENV_PY" -c "import cv2, torch, transformers; from transformers import Sapiens2ForNormalEstimation; print('ok', torch.__version__, 'cuda', torch.cuda.is_available(), 'transformers', transformers.__version__)"
    ;;
  david)
    "$ENV_PY" -m pip install --quiet "onnxruntime-gpu==1.22.0" \
      "nvidia-cuda-runtime-cu12==12.6.77" "nvidia-cublas-cu12==12.6.4.1" "nvidia-cufft-cu12==11.4.1.4" \
      "nvidia-curand-cu12==10.3.10.19" "nvidia-cuda-nvrtc-cu12==12.6.85" "nvidia-cudnn-cu12==9.3.0.75"
    mkdir -p "$ROOT/david"
    fetch https://facesyntheticspubwedata.z6.web.core.windows.net/iccv-2025/models/multi-task-model-vitl16_384.onnx \
      "$ROOT/david/multi-task-model-vitl16_384.onnx" cf993e33ac7d6acac642c59b1512bdf97cd576975e93fe5c9697f3425023b6c1
    "$ENV_PY" -c "import cv2, onnxruntime; onnxruntime.preload_dlls(); print('ok', onnxruntime.__version__, onnxruntime.get_available_providers())"
    ;;
  *) echo "The estimator is sapiens2 or david." >&2; exit 2 ;;
esac
fetch https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task \
  "$ROOT/face_landmarker.task" 64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff
mkdir -p "$ROOT/gnm"
fetch https://huggingface.co/google/gnm-v3/resolve/afc26f4d4708f14e66ab9dcb22f6a2ad9678ff3a/v3_0/gnm_openxr_head.npz \
  "$ROOT/gnm/gnm_openxr_head.npz" fdf022ef1563306ac274e455a76b3b5e7b7b009cefe4f85909271c850275055a
