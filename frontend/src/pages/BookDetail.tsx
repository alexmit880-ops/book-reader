import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";

export default function BookDetail() {
  const { id } = useParams();
  const [book, setBook] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setBook(null);
    fetch(`http://localhost:8080/api/books/${id}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((b) => { if (!cancelled) setBook(b); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [id, reloadKey]);

  if (error) {
    return (
      <div style={{ padding: 24 }}>
        <p>Не удалось загрузить книгу: {error}</p>
        <p style={{ color: "#666" }}>Проверьте, что сервер каталога запущен (http://localhost:8080).</p>
        <button onClick={() => setReloadKey((k) => k + 1)}>Повторить</button>
      </div>
    );
  }

  if (!book) return <div style={{ padding: 24 }}>Загрузка...</div>;

  return (
    <div style={{ padding: 24 }}>
      <h2>{book.title}</h2>
      <p>ISBN: {book.isbn}</p>
      <p>Язык: {book.language}</p>
      <p>Год: {book.publishedYear}</p>
      <a href={`/reader/${book.id}`}>Читать</a>
    </div>
  );
}
