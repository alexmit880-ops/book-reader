import React, { useState } from "react";

export default function Register() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("http://localhost:8080/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (res.ok) {
      const data = await res.json();
      localStorage.setItem("token", data.accessToken);
      setMsg("Регистрация успешна");
    } else {
      setMsg("Ошибка регистрации");
    }
  }

  return (
    <form onSubmit={submit} style={{ padding: 24 }}>
      <h2>Регистрация</h2>
      <input placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} /><br />
      <input type="password" placeholder="Пароль" value={password} onChange={e => setPassword(e.target.value)} /><br />
      <button type="submit">Зарегистрироваться</button>
      <p>{msg}</p>
    </form>
  );
}
