# Nexus API server as a container (Railway, Render, Fly.io, any Docker host). Build context: this folder.
#   docker build -t nexus-api server
#   docker run -p 8000:8000 -e NEXUS_SECRET=... -e TURSO_DATABASE_URL=... -e TURSO_AUTH_TOKEN=... nexus-api
# The built-in AI models are a Windows build and stay off on Linux: an admin picks a provider (e.g. Gemini)
# on AI Settings. Data: Turso when TURSO_DATABASE_URL is set, else nexus.db inside the container (lost on
# every redeploy unless a volume is mounted at /app/data and NEXUS_DB=/app/data/nexus.db).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# faster-whisper is the built-in speech model (Windows installs only; here speech uses the provider chosen
# on AI Settings), and pytest is for the tests: both are left out, which saves about 500 MB.
COPY requirements.txt .
RUN grep -v -E "^(faster-whisper|pytest)" requirements.txt > requirements.container.txt \
 && pip install -r requirements.container.txt

COPY app ./app
COPY demo-users.json ./
COPY runtime/manifest.json ./runtime/manifest.json

RUN useradd --create-home --uid 10001 nexus && mkdir -p /app/data && chown -R nexus /app
USER nexus

EXPOSE 8000
# Railway and Render set PORT; --proxy-headers so client addresses come from their HTTPS proxy
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
