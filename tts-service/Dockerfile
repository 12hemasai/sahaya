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
RUN pip install --no-cache-dir torch --index-url "${TORCH_INDEX_URL}"
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py .

RUN useradd --create-home tts && mkdir -p /models && chown tts:tts /models
USER tts
# The model (several GB) is downloaded on first start and kept in this volume.
ENV HF_HOME=/models PYTHONUNBUFFERED=1

# Listens inside the container only. docker-compose.yml never publishes this port to the host, so only
# the SAHAYA app container (on the same Compose network) can reach it. Without Docker, run it with
# --host 127.0.0.1 so it stays private to this computer.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1"]
