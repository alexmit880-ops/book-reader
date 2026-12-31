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

## English

Desktop and Android book reader (Tauri + React + TypeScript): EPUB (foliate-js,
reflowable and fixed-layout), MOBI/KF8, PDF, DJVU, FB2, TXT, CBZ/CBT, DOCX/PPTX/RTF/HTML.
Highlights and notes, full-text search, dictionary/translation/speech plugins,
OPDS client and built-in OPDS server, WebDAV/S3 sync backup, page-turn animations.

### Download (Windows)
Grab `book-reader_0.1.1_x64-setup.exe` from the [v0.1.1 release](https://github.com/alexmit880-ops/book-reader/releases/tag/v0.1.1).
The installer offers English/Russian. The app UI is currently in Russian;
full English localization is planned.

### Run (dev)
```bash
cd infra && docker compose up -d
cd backend && ./mvnw spring-boot:run
cd frontend && npm install && npm run dev
```
