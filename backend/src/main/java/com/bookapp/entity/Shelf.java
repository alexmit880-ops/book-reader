package com.bookapp.entity;

import jakarta.persistence.*;
import lombok.*;

@Entity
@Table(name = "shelves")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class Shelf {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private Long userId;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private boolean isDefault = false;
}
