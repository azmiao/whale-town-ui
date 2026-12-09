FROM python:3.13-alpine

WORKDIR /app
COPY server.py ./
COPY public/ ./public/

USER 65534:65534
EXPOSE 8787
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=3 \
    CMD ["python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8787/', timeout=2).close()"]

STOPSIGNAL SIGINT
CMD ["python", "-u", "server.py", "--host", "0.0.0.0", "--port", "8787"]
