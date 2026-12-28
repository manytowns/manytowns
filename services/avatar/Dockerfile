# Build context is the REPO ROOT (see docker-compose.yml) so the service consumes
# the shared avatar-media implementation and tracked catalog without owning copies.
FROM python:3.12-slim
WORKDIR /app
COPY services/avatar/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
COPY packages/avatar-media/tools/lpc2woka.py /app/lpc2woka.py
COPY packages/avatar-media/tools/game_parts.py /app/game_parts.py
COPY packages/avatar-media/tools/process-undead-pack.py /app/process-undead-pack.py
COPY packages/avatar-media/generated/lpc-catalog.json /app/lpc-catalog.json
COPY services/avatar/server.py /app/server.py
EXPOSE 8080
CMD ["python", "server.py"]
