package com.bookapp.entity;

import jakarta.persistence.*;
import lombok.*;

@Entity
@Table(name = "shelf_books")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
@IdClass(ShelfBookId.class)
public class ShelfBook {
    @Id
    private Long shelfId;

    @Id
    private Long bookId;

    @Column(nullable = false)
    @Enumerated(EnumType.STRING)
    private Status status = Status.TO_READ;

    public enum Status { TO_READ, READING, FINISHED, DROPPED }
}
