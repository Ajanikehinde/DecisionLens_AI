FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UPLOAD_DIR=/var/lib/decisionlens/uploads

WORKDIR /app

RUN groupadd --system --gid 10001 decisionlens \
    && useradd --system --uid 10001 --gid decisionlens --home-dir /app decisionlens \
    && mkdir -p /var/lib/decisionlens/uploads \
    && chown -R decisionlens:decisionlens /app /var/lib/decisionlens

COPY requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

COPY --chown=decisionlens:decisionlens server.py ./server.py

USER 10001:10001
EXPOSE 8000
VOLUME ["/var/lib/decisionlens/uploads"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=3)" || exit 1

CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000"]
