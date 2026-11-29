package com.agentsystem.travel.service.impl;

import com.agentsystem.travel.dto.TravelMemoryDto;
import com.agentsystem.travel.entity.TravelMemory;
import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.repository.TravelMemoryRepository;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.agentsystem.travel.service.TravelMemoryService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TravelMemoryServiceImplTest {

    @Mock TravelMemoryRepository memories;
    @Mock TravelRecordRepository trips;

    TravelMemoryServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new TravelMemoryServiceImpl(memories, trips);
    }

    private void ownedBy(String owner) {
        TravelRecord t = new TravelRecord();
        t.setId("t1");
        t.setOwnerUuid(owner);
        when(trips.findById("t1")).thenReturn(Optional.of(t));
    }

    private Map<String, Object> body() {
        Map<String, Object> b = new HashMap<>();
        b.put("originalObjectId", "o1");
        b.put("originalFilename", "IMG_0001.HEIC");
        b.put("originalContentType", "image/heic");
        b.put("originalSize", 1000);
        return b;
    }

    private TravelMemory existing() {
        TravelMemory m = new TravelMemory();
        m.setId("m1"); m.setTripId("t1"); m.setOwnerUuid("alice");
        m.setOriginalObjectId("o1"); m.setOriginalFilename("a.jpg"); m.setOriginalContentType("image/jpeg");
        m.setTakenDate("2026-12-26");
        return m;
    }

    @Test
    void create_otherUsersTrip_notFound() {
        ownedBy("alice");
        assertThatThrownBy(() -> service.create("t1", "mallory", body()))
                .isInstanceOf(IllegalArgumentException.class);
        verify(memories, never()).save(any());
    }

    @Test
    void create_doesNotDefaultTakenDate() {
        ownedBy("alice");
        when(memories.save(any())).thenAnswer(i -> i.getArgument(0));

        TravelMemoryDto dto = service.create("t1", "alice", body());

        assertThat(dto.takenDate()).isNull();
        assertThat(dto.takenTime()).isNull();
        assertThat(dto.originalFilename()).isEqualTo("IMG_0001.HEIC");
    }

    @Test
    void create_atLimit_rejected() {
        ownedBy("alice");
        when(memories.countByTripIdAndOwnerUuid("t1", "alice"))
                .thenReturn((long) TravelMemoryService.MAX_MEMORIES_PER_TRIP);
        assertThatThrownBy(() -> service.create("t1", "alice", body()))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void update_validFields_sanitised() {
        when(memories.findByIdAndTripIdAndOwnerUuid("m1", "t1", "alice")).thenReturn(Optional.of(existing()));
        when(memories.save(any())).thenAnswer(i -> i.getArgument(0));

        TravelMemoryDto dto = service.update("t1", "m1", "alice", Map.of(
                "caption", "  Sunset\nat the Colosseum‮ ",
                "location", " Rome,\n Italy ",
                "takenDate", "2026-12-27",
                "takenTime", "18:45"));

        assertThat(dto.caption()).isEqualTo("Sunset\nat the Colosseum");
        assertThat(dto.location()).isEqualTo("Rome, Italy");
        assertThat(dto.takenDate()).isEqualTo("2026-12-27");
        assertThat(dto.takenTime()).isEqualTo("18:45");
    }

    @Test
    void update_blankDate_clearsIt() {
        when(memories.findByIdAndTripIdAndOwnerUuid("m1", "t1", "alice")).thenReturn(Optional.of(existing()));
        when(memories.save(any())).thenAnswer(i -> i.getArgument(0));
        assertThat(service.update("t1", "m1", "alice", Map.of("takenDate", "")).takenDate()).isNull();
    }

    @Test
    void update_invalidDateOrTime_rejected() {
        when(memories.findByIdAndTripIdAndOwnerUuid("m1", "t1", "alice")).thenReturn(Optional.of(existing()));
        assertThatThrownBy(() -> service.update("t1", "m1", "alice", Map.of("takenDate", "2026-02-30")))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> service.update("t1", "m1", "alice", Map.of("takenTime", "25:00")))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> service.update("t1", "m1", "alice", Map.of("takenDate", "'; DROP")))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void delete_otherUsersMemory_notFound() {
        when(memories.findByIdAndTripIdAndOwnerUuid("m1", "t1", "mallory")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.delete("t1", "m1", "mallory"))
                .isInstanceOf(IllegalArgumentException.class);
        verify(memories, never()).delete(any());
    }
}
