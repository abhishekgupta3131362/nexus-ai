#!/usr/bin/env bash
set -euo pipefail

echo "1. Checking Node.js Backend Health..."
curl -fsS http://localhost:4000/api/v1/health || echo "Backend unavailable"

echo -e "\n2. Checking Python AI Service Health..."
curl -fsS http://localhost:8000/health || echo "AI service unavailable"

echo -e "\n3. Checking Docker Compose & pgvector..."
if command -v docker >/dev/null 2>&1; then
  docker compose ps
  docker compose exec -T postgres psql -U "${POSTGRES_USER:-nexus_user}" -d "${POSTGRES_DB:-nexus_ai}" \
    -c "SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';"
  docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'
else
  echo "Docker is not installed."
fi
