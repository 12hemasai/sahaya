# SAHAYA voice service (Indic Parler-TTS).
# Started with: docker compose --profile voice up
# CPU build by default. For an NVIDIA GPU build:
#   docker compose -f docker-compose.yml -f docker-compose.gpu.yml --profile voice up --build
FROM python:3.11-slim

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg git libsndfile1 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# torch and torchaudio must come from the same build: torchaudio's last release is 2.11.x, and a
# newer torch makes torchaudio (needed by parler-tts's audio codec) fail with "Could not load
# this library: _torchaudio.so". Both are pinned here, from the CPU (or CUDA) index.
RUN pip install --no-cache-dir "torch==2.11.0" "torchaudio==2.11.1" --index-url "${TORCH_INDEX_URL}"
COPY requirements.txt .
# The pip cache and retries let a dropped connection resume instead of starting over.
RUN --mount=type=cache,target=/root/.cache/pip pip install --retries 20 --timeout 120 -r requirements.txt
# Translation toolkit (IndicTrans2). Installed without its transformers requirement: parler_tts pins 4.46.1.
RUN --mount=type=cache,target=/root/.cache/pip pip install --retries 20 --timeout 120 sacremoses==0.2.0 indic-nlp-library-itt==0.1.1
RUN --mount=type=cache,target=/root/.cache/pip pip install --retries 20 --timeout 120 --no-deps indictranstoolkit==1.1.1
COPY app.py translator.py telugu_numbers.py ./

RUN useradd --create-home tts && mkdir -p /models && chown tts:tts /models
USER tts
# The model (several GB) is downloaded on first start and kept in this volume.
# Hugging Face Xet transfers restart from zero after a dropped connection; plain downloads resume.
ENV HF_HOME=/models HF_HUB_DISABLE_XET=1 PYTHONUNBUFFERED=1

# docker-compose.yml publishes this port on 127.0.0.1 only (this computer), never on the network.
# Without Docker, run it with --host 127.0.0.1 so it stays private to this computer.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1"]
