FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates fonts-liberation libseccomp2 libreoffice-calc libreoffice-impress \
    libreoffice-writer poppler-utils python3 python3-bcrypt python3-pil python3-qrcode \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server.py isolate.py poster.py logo-full.png ./
RUN chmod 0644 server.py isolate.py poster.py logo-full.png
ENV PYTHONDONTWRITEBYTECODE=1
USER 65532:65532
ENTRYPOINT ["/usr/bin/python3", "/app/server.py"]
