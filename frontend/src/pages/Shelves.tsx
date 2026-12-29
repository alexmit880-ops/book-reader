import React, { useEffect, useState } from "react";

export default function Shelves() {
  const [shelves, setShelves] = useState<any[]>([]);
  const [name, setName] = useState("");

  async function load() {
    const token = localStorage.getItem("token");
    const res = await fetch("http://localhost:8080/api/shelves", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) setShelves(await res.json());
  }

  useEffect(() => { load(); }, []);

  async function create() {
    const token = localStorage.getItem("token");
    await fetch("http://localhost:8080/api/shelves", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name, isDefault: false }),
    });
    setName("");
    load();
  }

  return (
    <div style={{ padding: 24 }}>
      <h2>Полки</h2>
      <input placeholder="Название полки" value={name} onChange={e => setName(e.target.value)} />
      <button onClick={create}>Создать</button>
      <ul>
        {shelves.map(s => <li key={s.id}>{s.name}</li>)}
      </ul>
    </div>
  );
}
