package com.agentsystem.travel.service.impl;

import com.agentsystem.travel.dto.TravelFileDto;
import com.agentsystem.travel.entity.TravelFile;
import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.repository.TravelFileRepository;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.agentsystem.travel.service.TravelFileService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TravelFileServiceImplTest {

    @Mock TravelFileRepository files;
    @Mock TravelRecordRepository trips;

    TravelFileServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new TravelFileServiceImpl(files, trips);
    }

    private TravelRecord trip(String id, String owner) {
        TravelRecord r = new TravelRecord();
        r.setId(id);
        r.setOwnerUuid(owner);
        return r;
    }

    private Map<String, Object> body() {
        Map<String, Object> b = new HashMap<>();
        b.put("objectId", "obj-1");
        b.put("filename", "../../etc/ticket.pdf");
        b.put("contentType", "application/pdf");
        b.put("sizeBytes", 1234);
        b.put("category", "  Flight   tickets ");
        return b;
    }

    @Test
    void list_tripOwnedByOtherUser_isNotFound() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip("t1", "alice")));
        assertThatThrownBy(() -> service.list("t1", "mallory"))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(files);
    }

    @Test
    void create_otherUsersTrip_isNotFound_andNothingSaved() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip("t1", "alice")));
        assertThatThrownBy(() -> service.create("t1", "mallory", body()))
                .isInstanceOf(IllegalArgumentException.class);
        verify(files, never()).save(any());
    }

    @Test
    void create_sanitisesFilenameAndCategory() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip("t1", "alice")));
        when(files.countByTripIdAndOwnerUuid("t1", "alice")).thenReturn(0L);
        when(files.save(any())).thenAnswer(inv -> inv.getArgument(0));

        TravelFileDto dto = service.create("t1", "alice", body());

        assertThat(dto.filename()).isEqualTo("ticket.pdf");
        assertThat(dto.category()).isEqualTo("Flight tickets");
        assertThat(dto.tripId()).isEqualTo("t1");
    }

    @Test
    void create_atLimit_isRejected() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip("t1", "alice")));
        when(files.countByTripIdAndOwnerUuid("t1", "alice"))
                .thenReturn((long) TravelFileService.MAX_FILES_PER_TRIP);
        assertThatThrownBy(() -> service.create("t1", "alice", body()))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void update_blankCategory_clearsIt() {
        TravelFile f = new TravelFile();
        f.setId("f1"); f.setTripId("t1"); f.setOwnerUuid("alice");
        f.setFilename("a.txt"); f.setCategory("Hotel"); f.setContentType("text/plain");
        when(files.findByIdAndTripIdAndOwnerUuid("f1", "t1", "alice")).thenReturn(Optional.of(f));
        when(files.save(any())).thenAnswer(inv -> inv.getArgument(0));

        TravelFileDto dto = service.update("t1", "f1", "alice", Map.of("category", "   "));

        assertThat(dto.category()).isNull();
    }

    @Test
    void delete_otherUsersFile_isNotFound() {
        when(files.findByIdAndTripIdAndOwnerUuid("f1", "t1", "mallory")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.delete("t1", "f1", "mallory"))
                .isInstanceOf(IllegalArgumentException.class);
        verify(files, never()).delete(any());
    }

    @Test
    void cleanFilename_stripsControlAndBidiChars() {
        assertThat(TravelFileServiceImpl.cleanFilename("evil\u202Efdp.txt")).isEqualTo("evilfdp.txt");
        assertThat(TravelFileServiceImpl.cleanFilename("C:\\x\\..")).isNull();
        assertThat(TravelFileServiceImpl.cleanFilename("a\nb.md")).isEqualTo("ab.md");
    }

    @Test
    void categories_delegatesToOwnerScopedQuery() {
        when(files.findDistinctCategoriesByOwnerUuid("alice")).thenReturn(List.of("Hotel"));
        assertThat(service.categories("alice")).containsExactly("Hotel");
    }
}
