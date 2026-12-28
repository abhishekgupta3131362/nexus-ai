# Verification Script for NEXUS AI Phase 2 Infrastructure (PowerShell)
$ErrorActionPreference = 'Stop'

Write-Host "1. Checking Node.js Backend Health..."
try {
    $backend = Invoke-RestMethod -Uri "http://localhost:4000/api/v1/health" -TimeoutSec 5
    $backend | ConvertTo-Json -Depth 5
} catch {
    Write-Warning "Backend health endpoint returned error or is not running: $($_.Exception.Message)"
}

Write-Host "`n2. Checking Python AI Service Health..."
try {
    $ai = Invoke-RestMethod -Uri "http://localhost:8000/health" -TimeoutSec 5
    $ai | ConvertTo-Json -Depth 5
} catch {
    Write-Warning "AI service health endpoint returned error or is not running: $($_.Exception.Message)"
}

Write-Host "`n3. Checking Docker Compose Containers (if Docker installed)..."
if (Get-Command docker -ErrorAction SilentlyContinue) {
    docker compose ps
    Write-Host "`nVerifying pgvector extension inside PostgreSQL container..."
    docker compose exec -T postgres psql -U $env:POSTGRES_USER -d $env:POSTGRES_DB -c "SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';"
    Write-Host "`nVerifying Redis PING..."
    docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping'
} else {
    Write-Warning "Docker is not installed on this host."
}
