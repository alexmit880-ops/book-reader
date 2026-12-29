package com.bookapp.repository;

import com.bookapp.entity.ShelfBook;
import com.bookapp.entity.ShelfBookId;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ShelfBookRepository extends JpaRepository<ShelfBook, ShelfBookId> {
}
