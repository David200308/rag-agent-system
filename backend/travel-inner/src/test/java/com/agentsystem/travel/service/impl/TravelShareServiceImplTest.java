package com.agentsystem.travel.service.impl;

import com.agentsystem.travel.dto.SharedTripDto;
import com.agentsystem.travel.dto.TravelAccessDto;
import com.agentsystem.travel.dto.TravelShareDto;
import com.agentsystem.travel.entity.TravelRecord;
import com.agentsystem.travel.entity.TravelShare;
import com.agentsystem.travel.repository.TravelRecordRepository;
import com.agentsystem.travel.repository.TravelShareRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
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
class TravelShareServiceImplTest {

    @Mock TravelShareRepository  shares;
    @Mock TravelRecordRepository trips;
    TravelShareServiceImpl service;

    TravelRecord trip;

    @BeforeEach
    void setUp() {
        service = new TravelShareServiceImpl(shares, trips, new ObjectMapper());
        trip = new TravelRecord();
        trip.setId("t1");
        trip.setOwnerUuid("owner");
        trip.setTitle("Japan");
        trip.setStartDate("2026-04-01");
        trip.setEndDate("2026-04-10");
        trip.setStopsJson("[{\"city\":\"Tokyo\"}]");
        trip.setExpensesJson("[{\"secret\":1}]");
    }

    private Map<String, Object> body(String perm, boolean expense, boolean memories, boolean files) {
        Map<String, Object> b = new HashMap<>();
        b.put("granteeUuid", "friend");
        b.put("granteeEmail", " Friend@Example.com ");
        b.put("ownerEmail", "owner@example.com");
        b.put("permission", perm);
        b.put("expense", expense);
        b.put("memories", memories);
        b.put("files", files);
        return b;
    }

    @Test
    void upsert_createsShareWithNormalisedEmailAndFlags() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        when(shares.findByTripIdAndGranteeUuid("t1", "friend")).thenReturn(Optional.empty());
        when(shares.save(any())).thenAnswer(i -> i.getArgument(0));

        TravelShareDto dto = service.upsert("t1", "owner", body("write", false, false, true));

        assertThat(dto.granteeEmail()).isEqualTo("friend@example.com");
        assertThat(dto.permission()).isEqualTo("WRITE");
        assertThat(dto.files()).isTrue();
        assertThat(dto.expense()).isFalse();
        assertThat(dto.memories()).isFalse();
    }

    @Test
    void upsert_byNonOwner_isNotFound() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        assertThatThrownBy(() -> service.upsert("t1", "intruder", body("READ", true, true, true)))
                .isInstanceOf(IllegalArgumentException.class);
        verify(shares, never()).save(any());
    }

    @Test
    void upsert_withSelf_isRejected() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        Map<String, Object> b = body("READ", false, false, false);
        b.put("granteeUuid", "owner");
        assertThatThrownBy(() -> service.upsert("t1", "owner", b)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void upsert_invalidPermission_isRejected() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        when(shares.findByTripIdAndGranteeUuid("t1", "friend")).thenReturn(Optional.empty());
        when(shares.countByTripIdAndOwnerUuid("t1", "owner")).thenReturn(0L);
        assertThatThrownBy(() -> service.upsert("t1", "owner", body("ADMIN", false, false, false)))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void access_owner_getsEverything() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        TravelAccessDto a = service.access("t1", "owner");
        assertThat(a.role()).isEqualTo("OWNER");
        assertThat(a.expense() && a.memories() && a.files()).isTrue();
    }

    @Test
    void access_grantee_getsOnlyGrantedSections() {
        TravelShare s = share("READ", false, true, false);
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        when(shares.findByTripIdAndGranteeUuid("t1", "friend")).thenReturn(Optional.of(s));

        TravelAccessDto a = service.access("t1", "friend");
        assertThat(a.role()).isEqualTo("READ");
        assertThat(a.ownerUuid()).isEqualTo("owner");
        assertThat(a.memories()).isTrue();
        assertThat(a.expense()).isFalse();
        assertThat(a.files()).isFalse();
    }

    @Test
    void access_stranger_isNotFound() {
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        when(shares.findByTripIdAndGranteeUuid("t1", "stranger")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.access("t1", "stranger")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void access_staleShareFromPreviousOwner_isNotFound() {
        TravelShare s = share("WRITE", true, true, true);
        s.setOwnerUuid("someone-else");
        when(trips.findById("t1")).thenReturn(Optional.of(trip));
        when(shares.findByTripIdAndGranteeUuid("t1", "friend")).thenReturn(Optional.of(s));
        assertThatThrownBy(() -> service.access("t1", "friend")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void sharedWith_returnsBasicInfoWithoutExpenses() {
        TravelShare s = share("READ", false, false, true);
        when(shares.findByGranteeUuid("friend")).thenReturn(List.of(s));
        when(trips.findAllById(List.of("t1"))).thenReturn(List.of(trip));

        List<SharedTripDto> out = service.sharedWith("friend");
        assertThat(out).hasSize(1);
        assertThat(out.get(0).title()).isEqualTo("Japan");
        assertThat(out.get(0).stops()).hasSize(1);
        assertThat(out.get(0).ownerEmail()).isEqualTo("owner@example.com");
        assertThat(out.get(0).files()).isTrue();
    }

    @Test
    void leave_removesOwnShare() {
        TravelShare s = share("READ", false, false, false);
        when(shares.findByTripIdAndGranteeUuid("t1", "friend")).thenReturn(Optional.of(s));
        service.leave("t1", "friend");
        verify(shares).delete(s);
    }

    private TravelShare share(String perm, boolean expense, boolean memories, boolean files) {
        TravelShare s = new TravelShare();
        s.setId("s1");
        s.setTripId("t1");
        s.setOwnerUuid("owner");
        s.setOwnerEmail("owner@example.com");
        s.setGranteeUuid("friend");
        s.setGranteeEmail("friend@example.com");
        s.setPermission(perm);
        s.setShareExpense(expense);
        s.setShareMemories(memories);
        s.setShareFiles(files);
        return s;
    }
}
