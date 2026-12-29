# book-reader

Приложение для чтения и трекинга книг (аналог book-project), с нативными сборками под Android (Capacitor) и Windows (Tauri).

## Стек
- Backend: Spring Boot (Java 21) + PostgreSQL
- Frontend: React 18 + TypeScript + Vite
- Mobile: Capacitor (Android)
- Desktop: Tauri (Rust + web assets)

## Запуск (dev)
```bash
cd infra && docker compose up -d
cd backend && ./mvnw spring-boot:run
cd frontend && npm install && npm run dev
```

## Документация
- Архитектура и ADR: `docs/`
- OpenAPI: `docs/openapi.yaml`
