import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { DEMO_BOOKS } from "../lib/demoBooks";
import { registerOpenedFile } from "../lib/library";

export default function Catalog() {
  const [books, setBooks] = useState<any[]>([]);
  const [q, setQ] = useState("");
  const [backendUp, setBackendUp] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  async function load() {
    try {
      const res = await fetch(`http://localhost:8080/api/books?q=${encodeURIComponent(q)}`);
      if (res.ok) {
        setBackendUp(true);
        const data = await res.json();
        setBooks(Array.isArray(data) ? data : data.content || []);
      } else {
        setBackendUp(false);
      }
    } catch {
      setBackendUp(false);
    }
  }

  useEffect(() => { load(); }, []);

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) {
      void registerOpenedFile(f).catch(() => { /* shelf registration is best-effort here */ });
      navigate("/reader/open", { state: { file: f } });
    }
    e.target.value = "";
  }

  return (
    <div style={{ padding: 24, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        <h2 style={{ margin: 0 }}>Каталог</h2>
        <button
          onClick={() => fileRef.current?.click()}
          style={{ padding: "8px 16px", background: "#1976d2", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", fontSize: 15 }}
        >
          📂 Открыть книгу с компьютера…
        </button>
        <input ref={fileRef} type="file" accept=".epub,.mobi,.azw,.azw3,.kf8,.cbr,.cb7,.doc,.pdf,.djvu,.djv,.fb2,.txt,.md,.cbz,.cbt,.docx,.pptx,.rtf,.html,.htm,.xhtml,.xml,.mhtml,.mht" onChange={onPickFile} style={{ display: "none" }} />
      </div>
      <p style={{ color: "#555" }}>
        EPUB, PDF, DJVU, FB2, TXT, CBZ, DOCX, PPTX, RTF, HTML — файл открывается локально в читалке, на сервер не отправляется.
      </p>

      <div style={{ display: "flex", gap: 8, margin: "16px 0" }}>
        <input placeholder="Поиск по серверному каталогу" value={q} onChange={(e) => setQ(e.target.value)} style={{ padding: 6, minWidth: 260 }} />
        <button onClick={load}>Найти</button>
      </div>
      {!backendUp && (
        <p style={{ color: "#888", fontSize: 13 }}>
          Серверный каталог недоступен (бэкенд не запущен) — ниже встроенные книги, они работают без сервера.
        </p>
      )}
      {books.length > 0 && (
        <ul>
          {books.map((b) => (
            <li key={b.id}>
              <Link to={`/books/${b.id}`}>{b.title}</Link>
            </li>
          ))}
        </ul>
      )}

      <h3>Встроенные книги</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))", gap: 16 }}>
        {DEMO_BOOKS.map((b) => (
          <div key={b.id} style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
            <h4 style={{ marginTop: 0 }}>{b.title}</h4>
            <p style={{ color: "#666", margin: "4px 0" }}>{b.author} · {b.year}</p>
            <p style={{ fontSize: 14 }}>{b.description}</p>
            <Link to={`/reader/${b.id}`} style={{ display: "inline-block", padding: "6px 12px", background: "#1976d2", color: "#fff", borderRadius: 6, textDecoration: "none" }}>
              Читать →
            </Link>
          </div>
        ))}
      </div>
    </div>
  );
}
