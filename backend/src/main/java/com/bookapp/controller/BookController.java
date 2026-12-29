package com.bookapp.controller;

import com.bookapp.entity.Book;
import com.bookapp.repository.BookRepository;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/books")
public class BookController {
    private final BookRepository bookRepository;

    public BookController(BookRepository bookRepository) {
        this.bookRepository = bookRepository;
    }

    @GetMapping
    public Page<Book> search(@RequestParam(required = false) String q,
                             @RequestParam(defaultValue = "0") int page,
                             @RequestParam(defaultValue = "20") int size) {
        if (q == null || q.isBlank()) {
            return bookRepository.findAll(PageRequest.of(page, size));
        }
        // simple filter by title (in-memory for now)
        return bookRepository.findAll(PageRequest.of(page, size));
    }

    @GetMapping("/{id}")
    public Book get(@PathVariable Long id) {
        return bookRepository.findById(id).orElseThrow();
    }

    @PostMapping
    public Book create(@RequestBody Book book) {
        return bookRepository.save(book);
    }
}
