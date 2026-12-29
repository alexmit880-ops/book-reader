package com.bookapp.controller;

import com.bookapp.dto.ShelfDto;
import com.bookapp.entity.Shelf;
import com.bookapp.repository.ShelfRepository;
import com.bookapp.repository.UserRepository;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/shelves")
public class ShelfController {
    private final ShelfRepository shelfRepository;
    private final UserRepository userRepository;

    public ShelfController(ShelfRepository shelfRepository, UserRepository userRepository) {
        this.shelfRepository = shelfRepository;
        this.userRepository = userRepository;
    }

    @GetMapping
    public List<ShelfDto> list(Authentication auth) {
        Long userId = userRepository.findByEmail(auth.getName()).orElseThrow().getId();
        return shelfRepository.findByUserId(userId).stream()
                .map(s -> new ShelfDto(s.getId(), s.getName(), s.isDefault()))
                .toList();
    }

    @PostMapping
    public ShelfDto create(Authentication auth, @RequestBody ShelfDto req) {
        Long userId = userRepository.findByEmail(auth.getName()).orElseThrow().getId();
        Shelf s = new Shelf();
        s.setUserId(userId);
        s.setName(req.name());
        s.setDefault(req.isDefault());
        shelfRepository.save(s);
        return new ShelfDto(s.getId(), s.getName(), s.isDefault());
    }
}
