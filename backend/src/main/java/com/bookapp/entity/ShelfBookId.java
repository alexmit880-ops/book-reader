package com.bookapp.entity;

import java.io.Serializable;
import java.util.Objects;

public class ShelfBookId implements Serializable {
    private Long shelfId;
    private Long bookId;

    public ShelfBookId() {}
    public ShelfBookId(Long shelfId, Long bookId) {
        this.shelfId = shelfId;
        this.bookId = bookId;
    }

    @Override
    public boolean equals(Object o) {
        if (this == o) return true;
        if (!(o instanceof ShelfBookId)) return false;
        ShelfBookId that = (ShelfBookId) o;
        return Objects.equals(shelfId, that.shelfId) && Objects.equals(bookId, that.bookId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(shelfId, bookId);
    }
}
