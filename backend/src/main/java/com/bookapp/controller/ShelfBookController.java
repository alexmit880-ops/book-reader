package com.bookapp.controller;

import com.bookapp.entity.ShelfBook;
import com.bookapp.repository.ShelfBookRepository;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/shelves/{shelfId}/books")
public class ShelfBookController {
    private final ShelfBookRepository repo;

    public ShelfBookController(ShelfBookRepository repo) {
        this.repo = repo;
    }

    @PostMapping
    public ShelfBook add(@PathVariable Long shelfId, @RequestBody ShelfBook body) {
        body.setShelfId(shelfId);
        return repo.save(body);
    }

    @PatchMapping("/{bookId}")
    public ShelfBook update(@PathVariable Long shelfId, @PathVariable Long bookId, @RequestBody ShelfBook body) {
        ShelfBook sb = repo.findById(new com.bookapp.entity.ShelfBookId(shelfId, bookId)).orElseThrow();
        if (body.getStatus() != null) sb.setStatus(body.getStatus());
        return repo.save(sb);
    }
}
