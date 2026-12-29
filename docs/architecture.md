# Архитектура book-reader

## 1. Структура монорепо
(см. результат архитектора)

## 2. Модель данных
User, Book, Author, Genre, FileAsset, Shelf, ShelfBook, ReadingProgress, Bookmark, Note, Rating, SyncEvent.

## 3. REST API
Auth, Catalog, Shelves, Reading, Sync — см. разговор.

## 4. ADR
ADR-1 Monorepo+OpenAPI, ADR-2 JWT, ADR-3 S3/MinIO, ADR-4 Offline-first, ADR-5 единая модель прогресса, ADR-6 Capacitor/Tauri.

## 5. План MVP
Sprint 1 Auth+Catalog+Shelves, Sprint 2 Reader, Sprint 3 Offline+Sync, Sprint 4 FB2+Android, Sprint 5 Tauri+полировка.

## 6. Риски
Лицензирование, производительность PDF, конфликты sync, CFI-совместимость, безопасность загрузок, стоимость S3.
