import React from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import Login from "./pages/Login";
import Register from "./pages/Register";
import Shelves from "./pages/Shelves";
import Catalog from "./pages/Catalog";
import BookDetail from "./pages/BookDetail";
import Reader from "./pages/Reader";
import Library from "./pages/Library";
import SettingsPage from "./pages/Settings";
import OpdsPage from "./pages/OpdsPage";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Library />} />
        <Route path="/catalog" element={<Catalog />} />
        <Route path="/books/:id" element={<BookDetail />} />
        <Route path="/reader/:id" element={<Reader />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/shelves" element={<Shelves />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/opds" element={<OpdsPage />} />
        <Route path="*" element={<Library />} />
      </Routes>
    </BrowserRouter>
  );
}
